package payments

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
)

type Account struct {
	ID         int    `json:"id"`
	Label      string `json:"label"`
	BankName   string `json:"bank_name"`
	HolderName string `json:"holder_name"`
	Kind       string `json:"kind"`
	Active     bool   `json:"active"`
	IsSystem   bool   `json:"is_system"`
	CreatedAt  int64  `json:"created_at"`
	UpdatedAt  int64  `json:"updated_at"`
}

type AccountInput struct {
	Label      string  `json:"label"`
	BankName   *string `json:"bank_name,omitempty"`
	HolderName *string `json:"holder_name,omitempty"`
	Kind       string  `json:"kind"`
	Active     *bool   `json:"active,omitempty"`
}

func validateAccount(input AccountInput) (label, bank, holder string, err error) {
	label = strings.Join(strings.Fields(input.Label), " ")
	if input.BankName != nil {
		bank = strings.TrimSpace(*input.BankName)
	}
	if input.HolderName != nil {
		holder = strings.TrimSpace(*input.HolderName)
	}
	if label == "" || utf8.RuneCountInString(label) > 80 ||
		utf8.RuneCountInString(bank) > 80 || utf8.RuneCountInString(holder) > 80 {
		return "", "", "", httpapi.InputError("Nama penerima wajib diisi, maksimal 80 karakter. Bank dan pemilik maksimal 80 karakter.")
	}
	if input.Kind != "bank" && input.Kind != "cash" {
		return "", "", "", httpapi.InputError("Pilih jenis penerima: rekening bank atau kas tunai.")
	}
	if input.Kind == "cash" {
		bank, holder = "", ""
	}
	return label, bank, holder, nil
}

type repository struct{ db *sql.DB }

func scanAccount(row interface{ Scan(...any) error }) (Account, error) {
	var account Account
	var active, system int
	err := row.Scan(&account.ID, &account.Label, &account.BankName, &account.HolderName, &account.Kind, &active, &system, &account.CreatedAt, &account.UpdatedAt)
	account.Active, account.IsSystem = active == 1, system == 1
	return account, err
}

const accountColumns = "id,label,bank_name,holder_name,kind,active,is_system,created_at,updated_at"

func (r *repository) list(ctx context.Context, activeOnly bool) ([]Account, error) {
	query := "SELECT " + accountColumns + " FROM payment_accounts"
	if activeOnly {
		query += " WHERE active=1"
	}
	query += " ORDER BY kind='unknown', active DESC, id"
	rows, err := r.db.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	accounts := []Account{}
	for rows.Next() {
		account, err := scanAccount(rows)
		if err != nil {
			return nil, err
		}
		accounts = append(accounts, account)
	}
	return accounts, rows.Err()
}

func (r *repository) create(ctx context.Context, input AccountInput, op database.Operation, now time.Time) (Account, error) {
	label, bank, holder, err := validateAccount(input)
	if err != nil {
		return Account{}, err
	}
	var account Account
	err = database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		replayed, err := op.Replay(ctx, tx, &account)
		if err != nil || replayed {
			return err
		}
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM payment_accounts WHERE lower(label)=lower(?))", label).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return fmt.Errorf("%w: penerima dengan nama itu sudah ada. Aktifkan kembali bila nonaktif.", database.ErrConflict)
		}
		row := tx.QueryRowContext(ctx, `INSERT INTO payment_accounts(label,bank_name,holder_name,kind,active,is_system,created_at,updated_at)
			VALUES(?,?,?,?,1,0,?,?) RETURNING `+accountColumns,
			label, bank, holder, input.Kind, now.Unix(), now.Unix())
		var scanErr error
		account, scanErr = scanAccount(row)
		if scanErr != nil {
			return scanErr
		}
		return op.Save(ctx, tx, account)
	})
	return account, err
}

func (r *repository) update(ctx context.Context, id int, input AccountInput, now time.Time) (Account, error) {
	var account Account
	err := database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		current, err := scanAccount(tx.QueryRowContext(ctx, "SELECT "+accountColumns+" FROM payment_accounts WHERE id=?", id))
		if err != nil {
			return err
		}
		// Penerima historis tidak boleh diaktifkan untuk transaksi baru.
		if current.Kind == "unknown" {
			return fmt.Errorf("%w: rekening tidak diketahui hanya untuk histori lama.", database.ErrConflict)
		}
		if input.Label == "" {
			input.Label = current.Label
		}
		if input.Kind == "" {
			input.Kind = current.Kind
		}
		if input.Kind != current.Kind {
			return fmt.Errorf("%w: jenis penerima tidak dapat diubah. Buat penerima baru bila perlu.", database.ErrConflict)
		}
		if input.BankName == nil {
			input.BankName = &current.BankName
		}
		if input.HolderName == nil {
			input.HolderName = &current.HolderName
		}
		label, bank, holder, err := validateAccount(input)
		if err != nil {
			return err
		}
		active := current.Active
		if input.Active != nil {
			active = *input.Active
		}
		if current.IsSystem && !active {
			return fmt.Errorf("%w: kas tunai tidak dapat dinonaktifkan.", database.ErrConflict)
		}
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM payment_accounts WHERE lower(label)=lower(?) AND id<>?)", label, id).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return fmt.Errorf("%w: penerima dengan nama itu sudah ada.", database.ErrConflict)
		}
		activeInt := 0
		if active {
			activeInt = 1
		}
		row := tx.QueryRowContext(ctx, `UPDATE payment_accounts SET label=?,bank_name=?,holder_name=?,kind=?,active=?,updated_at=?
			WHERE id=? RETURNING `+accountColumns, label, bank, holder, input.Kind, activeInt, now.Unix(), id)
		account, err = scanAccount(row)
		return err
	})
	return account, err
}

func Register(router *gin.Engine, db *sql.DB) {
	repo := &repository{db: db}
	group := router.Group("/api/payment-accounts")
	group.GET("", func(c *gin.Context) {
		active := c.Query("active")
		if !httpapi.OneOf(active, "", "0", "1") {
			httpapi.WriteError(c, httpapi.InputError("Filter rekening tidak valid."))
			return
		}
		accounts, err := repo.list(c.Request.Context(), active == "1")
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"accounts": accounts})
	})
	group.POST("", func(c *gin.Context) {
		var input AccountInput
		if err := httpapi.ReadJSON(c, &input); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		var op database.Operation
		var err error
		if c.GetHeader("Idempotency-Key") != "" {
			op, err = httpapi.Operation(c, "payments:account:create", input, map[int]string{})
			if err != nil {
				httpapi.WriteError(c, err)
				return
			}
		}
		account, err := repo.create(c.Request.Context(), input, op, time.Now())
		httpapi.Respond(c, http.StatusCreated, account, err)
	})
	group.PATCH("/:account", func(c *gin.Context) {
		id, ok := httpapi.EntityID(c, "account", "rekening")
		if !ok {
			return
		}
		var input AccountInput
		if err := httpapi.ReadJSON(c, &input); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		account, err := repo.update(c.Request.Context(), id, input, time.Now())
		if errors.Is(err, sql.ErrNoRows) {
			err = httpapi.NotFoundError("Rekening tidak ditemukan.")
		}
		httpapi.Respond(c, http.StatusOK, account, err)
	})
}
