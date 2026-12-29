package customers

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
)

type CustomerInput struct {
	Name    string `json:"name"`
	Phone   string `json:"phone"`
	Address string `json:"address"`
	Notes   string `json:"notes"`
}

type Customer struct {
	ID int `json:"id"`
	CustomerInput
}

type customerSummary struct {
	Customer
	OrderCount  int   `json:"order_count"`
	ActiveCount int   `json:"active_count"`
	Overdue     bool  `json:"overdue"`
	LastOrderID int   `json:"last_order_id"`
	LastOrderAt int64 `json:"last_order_at"`
}

func PhoneDigits(raw string) (string, bool) {
	var result strings.Builder
	for i, c := range strings.TrimSpace(raw) {
		switch {
		case c >= '0' && c <= '9':
			result.WriteRune(c)
		case c == '+' && i == 0, c == ' ', c == '-', c == '(', c == ')', c == '.':
		default:
			return "", false
		}
	}
	return result.String(), true
}

func normalizePhone(raw string) (string, error) {
	number, ok := PhoneDigits(raw)
	if ok {
		switch {
		case strings.HasPrefix(number, "00"):
			number = number[2:]
		case strings.HasPrefix(number, "0"):
			number = "62" + number[1:]
		case strings.HasPrefix(number, "8") && !strings.HasPrefix(strings.TrimSpace(raw), "+"):
			number = "62" + number
		}
		if len(number) >= 8 && len(number) <= 15 && number[0] != '0' &&
			(!strings.HasPrefix(number, "62") || (len(number) >= 10 && number[2] != '0')) {
			return number, nil
		}
	}
	return "", httpapi.InputError("Masukkan nomor WhatsApp yang valid, misalnya 08… atau +62…")
}

func validateCustomer(input CustomerInput) (CustomerInput, error) {
	input.Name = strings.Join(strings.Fields(input.Name), " ")
	input.Address = strings.TrimSpace(input.Address)
	input.Notes = strings.TrimSpace(input.Notes)
	if input.Name == "" || utf8.RuneCountInString(input.Name) > 120 ||
		utf8.RuneCountInString(input.Address) > 500 || utf8.RuneCountInString(input.Notes) > 500 {
		return input, httpapi.InputError("Nama wajib diisi (maks. 120 karakter). Alamat dan catatan maks. 500 karakter.")
	}
	input.Phone = strings.TrimSpace(input.Phone)
	if input.Phone == "" {
		return input, nil
	}
	phone, err := normalizePhone(input.Phone)
	input.Phone = phone
	return input, err
}

func (r *repository) customers(ctx context.Context, search string, after int) ([]customerSummary, error) {
	digits, _ := PhoneDigits(search)
	if strings.HasPrefix(digits, "0") && !strings.HasPrefix(digits, "00") {
		digits = "62" + digits[1:]
	} else {
		digits = strings.TrimPrefix(digits, "00")
	}
	rows, err := r.db.QueryContext(ctx, `WITH page AS (
		SELECT id, name, phone, address, notes FROM customers
		WHERE id > ? AND (instr(lower(name), lower(?)) > 0 OR (? != '' AND instr(phone, ?) > 0))
		ORDER BY id LIMIT 51
	), totals AS (
		SELECT p.id, count(o.id) AS orders,
			count(*) FILTER (WHERE o.status IN ('keep','prepared')) AS active,
			count(*) FILTER (WHERE o.status IN ('keep','prepared') AND o.keep_until<=unixepoch()) AS overdue,
			max(o.id) AS last_id
		FROM page p LEFT JOIN orders o ON o.customer_id=p.id GROUP BY p.id
	)
	SELECT p.id,p.name,p.phone,p.address,p.notes,t.orders,t.active,t.overdue>0,
		coalesce(t.last_id,0),coalesce(last.created_at,0)
	FROM page p JOIN totals t ON t.id=p.id LEFT JOIN orders last ON last.id=t.last_id ORDER BY p.id`, after, search, digits, digits)
	if err != nil {
		return nil, fmt.Errorf("list customers: %w", err)
	}
	defer rows.Close()
	result := []customerSummary{}
	for rows.Next() {
		var customer customerSummary
		if err := rows.Scan(&customer.ID, &customer.Name, &customer.Phone, &customer.Address, &customer.Notes,
			&customer.OrderCount, &customer.ActiveCount, &customer.Overdue, &customer.LastOrderID, &customer.LastOrderAt); err != nil {
			return nil, err
		}
		result = append(result, customer)
	}
	return result, rows.Err()
}

func (r *repository) customer(ctx context.Context, id int) (Customer, error) {
	var customer Customer
	err := r.db.QueryRowContext(ctx, "SELECT id, name, phone, address, notes FROM customers WHERE id = ?", id).
		Scan(&customer.ID, &customer.Name, &customer.Phone, &customer.Address, &customer.Notes)
	return customer, err
}

func (r *repository) saveCustomer(ctx context.Context, id int, input CustomerInput, expected *CustomerInput, op database.Operation) (Customer, error) {
	var result Customer
	err := database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		if replayed, err := op.Replay(ctx, tx, &result); replayed || err != nil {
			return err
		}
		if id != 0 {
			var current CustomerInput
			if err := tx.QueryRowContext(ctx, "SELECT name, phone, address, notes FROM customers WHERE id=?", id).
				Scan(&current.Name, &current.Phone, &current.Address, &current.Notes); err != nil {
				return err
			}
			if expected != nil && current != *expected {
				return fmt.Errorf("%w: data pelanggan berubah. Muat ulang sebelum mengedit.", database.ErrConflict)
			}
			// Nomor tersimpan sudah mencakup kode negara, termasuk 81 dan 82.
			if current.Phone != "" && input.Phone == current.Phone {
				input.Phone = "+" + input.Phone
			}
		}
		input, err := validateCustomer(input)
		if err != nil {
			return err
		}
		if input.Phone != "" {
			var exists bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM customers WHERE phone = ? AND id <> ?)", input.Phone, id).Scan(&exists); err != nil {
				return err
			}
			if exists {
				return fmt.Errorf("%w: nomor WhatsApp sudah terdaftar", database.ErrConflict)
			}
		}
		if id == 0 {
			err := tx.QueryRowContext(ctx, `INSERT INTO customers(name, phone, address, notes) VALUES (?, ?, ?, ?) RETURNING id`,
				input.Name, input.Phone, input.Address, input.Notes).Scan(&id)
			if err != nil {
				return fmt.Errorf("insert customer: %w", err)
			}
		} else {
			if err := tx.QueryRowContext(ctx, `UPDATE customers SET name=?, phone=?, address=?, notes=? WHERE id=? RETURNING id`,
				input.Name, input.Phone, input.Address, input.Notes, id).Scan(&id); err != nil {
				return err
			}
		}
		result = Customer{ID: id, CustomerInput: input}
		return op.Save(ctx, tx, result)
	})
	return result, err
}

type repository struct{ db *sql.DB }

func Register(router *gin.Engine, db *sql.DB) {
	repo := &repository{db: db}
	group := router.Group("/api/customers")
	group.GET("", func(c *gin.Context) {
		search := strings.TrimSpace(c.Query("q"))
		after, err := httpapi.QueryCursor(c.Query("after"))
		if err != nil || utf8.RuneCountInString(search) > 120 {
			httpapi.WriteError(c, httpapi.InputError("Pencarian pelanggan tidak valid."))
			return
		}
		result, err := repo.customers(c.Request.Context(), search, after)
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		next := 0
		if len(result) > 50 {
			result = result[:50]
			next = result[49].ID
		}
		c.JSON(http.StatusOK, gin.H{"customers": result, "next": next})
	})
	group.GET("/:customer", func(c *gin.Context) {
		id, ok := httpapi.EntityID(c, "customer", "pelanggan")
		if !ok {
			return
		}
		customer, err := repo.customer(c.Request.Context(), id)
		if errors.Is(err, sql.ErrNoRows) {
			err = httpapi.NotFoundError("Pelanggan tidak ditemukan.")
		}
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		c.JSON(http.StatusOK, customer)
	})
	save := func(c *gin.Context) {
		id, status := 0, http.StatusCreated
		if c.Request.Method == http.MethodPatch {
			var ok bool
			id, ok = httpapi.EntityID(c, "customer", "pelanggan")
			if !ok {
				return
			}
			status = http.StatusOK
		}
		var request struct {
			CustomerInput
			Expected *CustomerInput `json:"expected"`
		}
		if err := httpapi.ReadJSON(c, &request); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		var op database.Operation
		if id == 0 {
			var err error
			op, err = httpapi.Operation(c, "customer:create", request.CustomerInput, nil)
			if err != nil {
				httpapi.WriteError(c, err)
				return
			}
		}
		customer, err := repo.saveCustomer(c.Request.Context(), id, request.CustomerInput, request.Expected, op)
		if errors.Is(err, sql.ErrNoRows) {
			err = httpapi.NotFoundError("Pelanggan tidak ditemukan.")
		}
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		c.JSON(status, customer)
	}
	group.POST("", save)
	group.PATCH("/:customer", save)
}
