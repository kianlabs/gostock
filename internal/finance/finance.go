package finance

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
)

var WIB = time.FixedZone("WIB", 7*60*60)

const maxAmount = int64(9_007_199_254_740_991)

type Entry struct {
	ID           int    `json:"id"`
	Direction    string `json:"direction"`
	Category     string `json:"category"`
	Amount       int64  `json:"amount"`
	AccountID    int    `json:"account_id"`
	AccountLabel string `json:"account_label"`
	Method       string `json:"method"`
	OccurredAt   int64  `json:"occurred_at"`
	Note         string `json:"note,omitempty"`
	SourceKind   string `json:"source_kind"`
	SourceID     int    `json:"source_id"`
	CorrectionOf int    `json:"correction_of,omitempty"`
	IsHistorical bool   `json:"is_historical"`
	IsCorrected  bool   `json:"is_corrected"`
	CreatedAt    int64  `json:"created_at"`
}

// RecordTx mencatat uang aktual sekali per sumber; kredit tidak lewat sini.
func RecordTx(ctx context.Context, tx *sql.Tx, entry Entry) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO finance_entries(direction,category,amount,account_id,
		account_label,method,occurred_at,note,source_kind,source_id,source_key,created_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
		entry.Direction, entry.Category, entry.Amount, entry.AccountID, entry.AccountLabel,
		entry.Method, entry.OccurredAt, entry.Note, entry.SourceKind, entry.SourceID,
		entry.SourceKind+":"+strconv.Itoa(entry.SourceID), entry.CreatedAt)
	return err
}

// AccountTx memvalidasi penerima aktif dan mengembalikan snapshot label/metode.
func AccountTx(ctx context.Context, tx *sql.Tx, accountID int) (label, method string, err error) {
	var kind string
	var active int
	err = tx.QueryRowContext(ctx, "SELECT label,kind,active FROM payment_accounts WHERE id=?", accountID).
		Scan(&label, &kind, &active)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", fmt.Errorf("%w: rekening tidak ditemukan.", database.ErrConflict)
	}
	if err != nil {
		return "", "", err
	}
	if active != 1 || kind == "unknown" {
		return "", "", fmt.Errorf("%w: penerima %s sudah nonaktif. Pilih penerima lain.", database.ErrConflict, label)
	}
	method = "transfer"
	if kind == "cash" {
		method = "cash"
	}
	return label, method, nil
}

type Summary struct {
	Revision   int64             `json:"revision"`
	TotalIn    int64             `json:"total_in"`
	TotalOut   int64             `json:"total_out"`
	Difference int64             `json:"difference"`
	ByMethod   map[string]Totals `json:"by_method"`
	ByAccount  []AccountTotals   `json:"by_account"`
	Days       []DayTotals       `json:"days"`
	Entries    []Entry           `json:"entries"`
	NextCursor string            `json:"next_cursor,omitempty"`
	Total      int               `json:"total_entries"`
	Period     string            `json:"period"`
	From       int64             `json:"from,omitempty"`
	To         int64             `json:"to,omitempty"`
}

type Totals struct {
	In  int64 `json:"in"`
	Out int64 `json:"out"`
}

type AccountTotals struct {
	AccountID    int    `json:"account_id"`
	AccountLabel string `json:"account_label"`
	Method       string `json:"method"`
	In           int64  `json:"in"`
	Out          int64  `json:"out"`
}

// Key berisi tanggal WIB (YYYY-MM-DD) atau "historical" untuk waktu estimasi.
type DayTotals struct {
	Key   string `json:"key"`
	Count int    `json:"count"`
	In    int64  `json:"in"`
	Out   int64  `json:"out"`
}

type Filter struct {
	Period    string
	Date      string
	AccountID int
	Direction string
	Category  string
	Limit     int
	Cursor    string
}

// Rentang periode selalu batas hari WIB; minggu mulai Senin.
func periodRange(period, date string, now time.Time) (int64, int64, error) {
	if period == "all" {
		return 0, 0, nil
	}
	day := now.In(WIB)
	if date != "" {
		parsed, err := time.ParseInLocation("2006-01-02", date, WIB)
		if err != nil {
			return 0, 0, httpapi.InputError("Tanggal filter tidak valid.")
		}
		day = parsed
	}
	start := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, WIB)
	switch period {
	case "day":
		return start.Unix(), start.AddDate(0, 0, 1).Unix(), nil
	case "week":
		offset := (int(start.Weekday()) + 6) % 7
		monday := start.AddDate(0, 0, -offset)
		return monday.Unix(), monday.AddDate(0, 0, 7).Unix(), nil
	case "month":
		first := time.Date(day.Year(), day.Month(), 1, 0, 0, 0, 0, WIB)
		return first.Unix(), first.AddDate(0, 1, 0).Unix(), nil
	}
	return 0, 0, httpapi.InputError("Periode filter tidak valid.")
}

// Cursor halaman kas: posisi terakhir (occurred_at,id) urutan menurun.
func parseEntryCursor(raw string) (int64, int, error) {
	parts := strings.Split(raw, ".")
	if len(parts) != 2 {
		return 0, 0, httpapi.InputError("Posisi halaman buku kas tidak valid.")
	}
	occurred, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil || occurred < 0 {
		return 0, 0, httpapi.InputError("Posisi halaman buku kas tidak valid.")
	}
	id, err := strconv.Atoi(parts[1])
	if err != nil || id <= 0 {
		return 0, 0, httpapi.InputError("Posisi halaman buku kas tidak valid.")
	}
	return occurred, id, nil
}

func list(ctx context.Context, db *sql.DB, filter Filter, now time.Time) (Summary, error) {
	return listWithHook(ctx, db, filter, now, nil)
}

// Ringkasan dan daftar dibaca dari snapshot yang sama agar penulis yang
// commit di antara dua query tidak membuat total dan baris tidak cocok.
// between hanya untuk test deterministik urutan itu.
func listWithHook(ctx context.Context, db *sql.DB, filter Filter, now time.Time, between func()) (Summary, error) {
	from, to, err := periodRange(filter.Period, filter.Date, now)
	if err != nil {
		return Summary{}, err
	}
	tests := []string{"1=1"}
	var args []any
	if from > 0 {
		tests = append(tests, "f.occurred_at>=? AND f.occurred_at<?")
		args = append(args, from, to)
		// Waktu pembayaran historis berasal dari updated_at, bukan event aktual:
		// jangan dimasukkan ke total periode harian/mingguan/bulanan seolah
		// tanggalnya pasti. Periode "all" tetap memuat seluruh ledger.
		tests = append(tests, "f.is_historical=0")
	}
	if filter.AccountID > 0 {
		tests = append(tests, "f.account_id=?")
		args = append(args, filter.AccountID)
	}
	if filter.Direction != "" {
		tests = append(tests, "f.direction=?")
		args = append(args, filter.Direction)
	}
	if filter.Category != "" {
		tests = append(tests, "f.category=?")
		args = append(args, filter.Category)
	}
	where := strings.Join(tests, " AND ")
	summary := Summary{ByMethod: map[string]Totals{}, ByAccount: []AccountTotals{},
		Days: []DayTotals{}, Entries: []Entry{}, Period: filter.Period, From: from, To: to}

	conn, release, err := database.ReadSnapshot(ctx, db)
	if err != nil {
		return Summary{}, err
	}
	defer release()
	if err := conn.QueryRowContext(ctx,
		// Buku kas hanya ditambah. Koreksi di luar filter pun bisa mengubah status baris.
		"SELECT COUNT(*), (SELECT COALESCE(MAX(id),0) FROM finance_entries) FROM finance_entries f WHERE "+where, args...).Scan(&summary.Total, &summary.Revision); err != nil {
		return Summary{}, err
	}
	// Ringkasan kas hanya menghitung uang aktual: catatan manual yang sudah
	// dikoreksi beserta baris pembaliknya tetap tampil di riwayat audit,
	// tetapi tidak menjadi pemasukan atau pengeluaran fiktif.
	// Pengelompokan memakai account_id stabil agar rename rekening tidak
	// memecah satu rekening menjadi dua baris ringkasan.
	const counted = `f.category <> 'correction'
		  AND NOT EXISTS (SELECT 1 FROM finance_entries c WHERE c.correction_of = f.id)`
	rows, err := conn.QueryContext(ctx, `SELECT
		CASE pa.kind WHEN 'cash' THEN 'cash' WHEN 'bank' THEN 'transfer' ELSE 'unknown' END,
		f.account_id,
		COALESCE(pa.label, MAX(f.account_label)),
		COALESCE(SUM(f.amount) FILTER (WHERE f.direction='in'),0),
		COALESCE(SUM(f.amount) FILTER (WHERE f.direction='out'),0)
		FROM finance_entries f
		LEFT JOIN payment_accounts pa ON pa.id = f.account_id
		WHERE `+where+`
		  AND `+counted+`
		GROUP BY f.account_id
		ORDER BY f.account_id`, args...)
	if err != nil {
		return Summary{}, err
	}
	for rows.Next() {
		var account AccountTotals
		if err := rows.Scan(&account.Method, &account.AccountID, &account.AccountLabel, &account.In, &account.Out); err != nil {
			rows.Close()
			return Summary{}, err
		}
		summary.TotalIn += account.In
		summary.TotalOut += account.Out
		method := summary.ByMethod[account.Method]
		method.In += account.In
		method.Out += account.Out
		summary.ByMethod[account.Method] = method
		summary.ByAccount = append(summary.ByAccount, account)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return Summary{}, err
	}
	rows.Close()
	summary.Difference = summary.TotalIn - summary.TotalOut

	// Jumlah catatan mencakup koreksi, tetapi nominalnya memakai aturan yang
	// sama dengan ringkasan. 25200 detik = selisih WIB dari UTC.
	dayRows, err := conn.QueryContext(ctx, `SELECT day,COUNT(*),
		COALESCE(SUM(amount) FILTER (WHERE counted AND direction='in'),0),
		COALESCE(SUM(amount) FILTER (WHERE counted AND direction='out'),0)
		FROM (SELECT f.amount,f.direction,
			CASE WHEN f.is_historical=1 THEN 'historical' ELSE date(f.occurred_at+25200,'unixepoch') END AS day,
			`+counted+` AS counted
			FROM finance_entries f WHERE `+where+`)
		GROUP BY day ORDER BY day='historical', day DESC`, args...)
	if err != nil {
		return Summary{}, err
	}
	for dayRows.Next() {
		var day DayTotals
		if err := dayRows.Scan(&day.Key, &day.Count, &day.In, &day.Out); err != nil {
			_ = dayRows.Close()
			return Summary{}, err
		}
		summary.Days = append(summary.Days, day)
	}
	if err := dayRows.Err(); err != nil {
		_ = dayRows.Close()
		return Summary{}, err
	}
	if err := dayRows.Close(); err != nil {
		return Summary{}, err
	}
	if between != nil {
		between()
	}

	entryTests := append([]string{}, tests...)
	entryArgs := append([]any{}, args...)
	if filter.Cursor != "" {
		occurred, id, err := parseEntryCursor(filter.Cursor)
		if err != nil {
			return Summary{}, err
		}
		entryTests = append(entryTests, "(f.occurred_at<? OR (f.occurred_at=? AND f.id<?))")
		entryArgs = append(entryArgs, occurred, occurred, id)
	}
	// Ambil satu baris ekstra hanya untuk tahu masih ada halaman berikut.
	entryArgs = append(entryArgs, filter.Limit+1)
	entryRows, err := conn.QueryContext(ctx, `SELECT f.id,f.direction,f.category,f.amount,f.account_id,f.account_label,f.method,
		f.occurred_at,f.note,f.source_kind,f.source_id,COALESCE(f.correction_of,0),f.is_historical,
		EXISTS(SELECT 1 FROM finance_entries c WHERE c.correction_of = f.id),f.created_at
		FROM finance_entries f WHERE `+strings.Join(entryTests, " AND ")+` ORDER BY f.occurred_at DESC,f.id DESC LIMIT ?`, entryArgs...)
	if err != nil {
		return Summary{}, err
	}
	defer entryRows.Close()
	for entryRows.Next() {
		var entry Entry
		var historical int
		if err := entryRows.Scan(&entry.ID, &entry.Direction, &entry.Category, &entry.Amount,
			&entry.AccountID, &entry.AccountLabel, &entry.Method, &entry.OccurredAt, &entry.Note,
			&entry.SourceKind, &entry.SourceID, &entry.CorrectionOf, &historical, &entry.IsCorrected, &entry.CreatedAt); err != nil {
			return Summary{}, err
		}
		entry.IsHistorical = historical == 1
		summary.Entries = append(summary.Entries, entry)
	}
	if err := entryRows.Err(); err != nil {
		return Summary{}, err
	}
	if len(summary.Entries) > filter.Limit {
		summary.Entries = summary.Entries[:filter.Limit]
		last := summary.Entries[len(summary.Entries)-1]
		summary.NextCursor = strconv.FormatInt(last.OccurredAt, 10) + "." + strconv.Itoa(last.ID)
	}
	return summary, nil
}

var manualCategories = map[string]string{
	"mama_order_payment": "in",
	"salary":             "out",
	"opp_plastic":        "out",
	"tape":               "out",
	"packing":            "out",
	"other_operational":  "out",
}

type ManualInput struct {
	Category   string `json:"category"`
	Amount     int64  `json:"amount"`
	AccountID  int    `json:"account_id"`
	OccurredAt int64  `json:"occurred_at"`
	Note       string `json:"note"`
}

type Receipt struct {
	ID int `json:"id"`
}

func createManual(ctx context.Context, db *sql.DB, input ManualInput, op database.Operation, now time.Time) (Receipt, error) {
	input.Note = strings.TrimSpace(input.Note)
	direction, ok := manualCategories[input.Category]
	if !ok || input.Amount <= 0 || input.Amount > maxAmount || input.AccountID <= 0 {
		return Receipt{}, httpapi.InputError("Kategori, nominal, atau rekening/kas tidak valid.")
	}
	if utf8.RuneCountInString(input.Note) > 300 {
		return Receipt{}, httpapi.InputError("Catatan maksimal 300 karakter.")
	}
	if input.OccurredAt == 0 {
		input.OccurredAt = now.Unix()
	}
	if input.OccurredAt < 0 || input.OccurredAt > now.AddDate(0, 0, 1).Unix() {
		return Receipt{}, httpapi.InputError("Tanggal transaksi tidak valid.")
	}
	var receipt Receipt
	err := database.Transact(ctx, db, func(tx *sql.Tx) error {
		replayed, err := op.Replay(ctx, tx, &receipt)
		if err != nil || replayed {
			return err
		}
		label, method, err := AccountTx(ctx, tx, input.AccountID)
		if err != nil {
			return err
		}
		err = tx.QueryRowContext(ctx, `INSERT INTO finance_entries(direction,category,amount,account_id,
			account_label,method,occurred_at,note,source_kind,source_id,source_key,created_at)
			VALUES(?,?,?,?,?,?,?,?,'manual',0,?,?) RETURNING id`,
			direction, input.Category, input.Amount, input.AccountID, label, method, input.OccurredAt,
			input.Note, "manual:"+op.Key, now.Unix()).Scan(&receipt.ID)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE finance_entries SET source_id=? WHERE id=?", receipt.ID, receipt.ID); err != nil {
			return err
		}
		return op.Save(ctx, tx, receipt)
	})
	return receipt, err
}

type CorrectionInput struct {
	Reason string `json:"reason"`
}

// Koreksi hanya untuk catatan manual; transaksi otomatis dikoreksi lewat
// sumbernya (refund dan sejenisnya) agar dua ledger tidak berpisah.
func correctManual(ctx context.Context, db *sql.DB, id int, input CorrectionInput, op database.Operation, now time.Time) (Receipt, error) {
	reason := strings.TrimSpace(input.Reason)
	if reason == "" || utf8.RuneCountInString(reason) > 300 {
		return Receipt{}, httpapi.InputError("Alasan koreksi wajib diisi, maksimal 300 karakter.")
	}
	var receipt Receipt
	err := database.Transact(ctx, db, func(tx *sql.Tx) error {
		replayed, err := op.Replay(ctx, tx, &receipt)
		if err != nil || replayed {
			return err
		}
		var original Entry
		err = tx.QueryRowContext(ctx, `SELECT direction,category,amount,account_id,account_label,method,occurred_at,source_kind
			FROM finance_entries WHERE id=?`, id).Scan(&original.Direction, &original.Category, &original.Amount,
			&original.AccountID, &original.AccountLabel, &original.Method, &original.OccurredAt, &original.SourceKind)
		if errors.Is(err, sql.ErrNoRows) {
			return httpapi.NotFoundError("Catatan kas tidak ditemukan.")
		}
		if err != nil {
			return err
		}
		if original.SourceKind != "manual" {
			return fmt.Errorf("%w: catatan otomatis dikoreksi lewat transaksi sumbernya.", database.ErrConflict)
		}
		var corrected bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM finance_entries WHERE correction_of=?)", id).Scan(&corrected); err != nil {
			return err
		}
		if corrected {
			return fmt.Errorf("%w: catatan ini sudah dikoreksi.", database.ErrConflict)
		}
		direction := "in"
		if original.Direction == "in" {
			direction = "out"
		}
		err = tx.QueryRowContext(ctx, `INSERT INTO finance_entries(direction,category,amount,account_id,
			account_label,method,occurred_at,note,source_kind,source_id,source_key,correction_of,created_at)
			VALUES(?, 'correction',?,?,?,?,?,?,'correction',?,?,?,?) RETURNING id`,
			direction, original.Amount, original.AccountID, original.AccountLabel, original.Method,
			original.OccurredAt, "Koreksi: "+reason, id, "correction:"+strconv.Itoa(id), id, now.Unix()).Scan(&receipt.ID)
		if err != nil {
			return err
		}
		return op.Save(ctx, tx, receipt)
	})
	return receipt, err
}

func Register(router *gin.Engine, db *sql.DB) {
	group := router.Group("/api/finance")
	group.GET("", func(c *gin.Context) {
		filter := Filter{Period: c.DefaultQuery("period", "month"), Date: c.Query("date"),
			Direction: c.Query("direction"), Category: c.Query("category"), Limit: 200,
			Cursor: c.Query("cursor")}
		if raw := c.Query("account_id"); raw != "" {
			id, err := strconv.Atoi(raw)
			if err != nil || id <= 0 {
				httpapi.WriteError(c, httpapi.InputError("Filter rekening tidak valid."))
				return
			}
			filter.AccountID = id
		}
		if raw := c.Query("limit"); raw != "" {
			limit, err := strconv.Atoi(raw)
			if err != nil || limit < 1 || limit > 500 {
				httpapi.WriteError(c, httpapi.InputError("Batas daftar kas tidak valid."))
				return
			}
			filter.Limit = limit
		}
		if !httpapi.OneOf(filter.Period, "day", "week", "month", "all") ||
			!httpapi.OneOf(filter.Direction, "", "in", "out") ||
			!httpapi.OneOf(filter.Category, "", "customer_payment", "customer_refund", "settlement",
				"store_refund", "mama_order_payment", "salary", "opp_plastic", "tape", "packing", "other_operational", "correction") {
			httpapi.WriteError(c, httpapi.InputError("Filter buku kas tidak valid."))
			return
		}
		result, err := list(c.Request.Context(), db, filter, time.Now())
		httpapi.Respond(c, http.StatusOK, result, err)
	})
	group.POST("/manual", func(c *gin.Context) {
		var input ManualInput
		if err := httpapi.ReadJSON(c, &input); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		if c.GetHeader("Idempotency-Key") == "" {
			httpapi.WriteError(c, httpapi.InputError("Kunci pengiriman wajib diisi."))
			return
		}
		op, err := httpapi.Operation(c, "finance:manual", input, map[int]string{})
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		result, err := createManual(c.Request.Context(), db, input, op, time.Now())
		httpapi.Respond(c, http.StatusCreated, result, err)
	})
	group.POST("/entries/:entry/correction", func(c *gin.Context) {
		id, ok := httpapi.EntityID(c, "entry", "catatan kas")
		if !ok {
			return
		}
		var input CorrectionInput
		if err := httpapi.ReadJSON(c, &input); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		if c.GetHeader("Idempotency-Key") == "" {
			httpapi.WriteError(c, httpapi.InputError("Kunci pengiriman wajib diisi."))
			return
		}
		op, err := httpapi.Operation(c, fmt.Sprintf("finance:correction:%d", id), input, map[int]string{})
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		result, err := correctManual(c.Request.Context(), db, id, input, op, time.Now())
		httpapi.Respond(c, http.StatusCreated, result, err)
	})
}
