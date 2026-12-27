package orders

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kianlabs/gostock/internal/finance"
	"github.com/kianlabs/gostock/internal/httpapi"
)

type PaymentEntryInput struct {
	AccountID int    `json:"account_id"`
	Amount    int64  `json:"amount"`
	Reference string `json:"reference,omitempty"`
}

type PaymentRecord struct {
	ID           int    `json:"id"`
	Kind         string `json:"kind"`
	Amount       int64  `json:"amount"`
	AccountID    int    `json:"account_id"`
	AccountLabel string `json:"account_label"`
	Method       string `json:"method"`
	Reason       string `json:"reason,omitempty"`
	Reference    string `json:"reference,omitempty"`
	IsHistorical bool   `json:"is_historical"`
	CreatedAt    int64  `json:"created_at"`
}

func (o Order) totalAmount() int64 { return o.Subtotal + o.ShippingFee }
func (o Order) netPaid() int64     { return o.AmountPaid - o.AmountRefunded }
func (o Order) isFullyRefundedClosed() bool {
	return (o.Status == "cancelled" || o.Status == "completed") && o.AmountRefunded > 0 && o.netPaid() == 0
}
func (o Order) outstanding() int64 {
	if o.Status == "cancelled" || o.isFullyRefundedClosed() {
		return 0
	}
	return o.totalAmount() - o.netPaid() - o.CompensationAmount
}

// ClampCompensation: kompensasi tidak boleh melebihi selisih total dan dana
// bersih. Setelah retur, bagian yang sudah tertutup pengurangan tagihan gugur
// agar koreksi berikutnya tidak ikut terbebas.
func ClampCompensation(compensation, total, netPaid int64) int64 {
	return min(compensation, max(0, total-netPaid))
}

// Status pembayaran selalu turunan ledger agar sisa tagihan tidak basi.
func syncPaymentStatus(order *Order) {
	switch {
	case order.isFullyRefundedClosed():
		order.PaymentStatus = "refunded"
	case order.Status != "cancelled" && order.totalAmount() > 0 && order.outstanding() <= 0:
		order.PaymentStatus = "paid"
	default:
		order.PaymentStatus = "unpaid"
	}
}

func validatePaymentEntries(entries []PaymentEntryInput, requireReference bool) (int64, error) {
	if len(entries) == 0 || len(entries) > 10 {
		return 0, httpapi.InputError("Pilih antara 1 dan 10 penerima pembayaran.")
	}
	seen := map[int]bool{}
	var total int64
	for i := range entries {
		entry := &entries[i]
		entry.Reference = strings.TrimSpace(entry.Reference)
		if entry.AccountID <= 0 || entry.Amount <= 0 || entry.Amount > maxOrderTotal || seen[entry.AccountID] {
			return 0, httpapi.InputError("Penerima atau nominal pembayaran tidak valid.")
		}
		if utf8.RuneCountInString(entry.Reference) > 100 || (requireReference && entry.Reference == "") {
			return 0, httpapi.InputError("Referensi refund wajib diisi, maksimal 100 karakter.")
		}
		if total > maxOrderTotal-entry.Amount {
			return 0, httpapi.InputError("Total pembayaran melebihi batas.")
		}
		seen[entry.AccountID] = true
		total += entry.Amount
	}
	return total, nil
}

// entriesOrCashShorthand: tunai tanpa rincian jelas masuk kas tunai;
// transfer wajib memilih rekening agar penerimanya tidak ditebak.
func entriesOrCashShorthand(entries []PaymentEntryInput, method string, amount int64) ([]PaymentEntryInput, error) {
	if len(entries) > 0 {
		return entries, nil
	}
	if method == "cash" && amount > 0 {
		return []PaymentEntryInput{{AccountID: 1, Amount: amount}}, nil
	}
	return nil, httpapi.InputError("Pilih rekening penerima pembayaran.")
}

func recordPaymentEntries(ctx context.Context, tx *sql.Tx, orderID int, kind string, entries []PaymentEntryInput, reason string, now time.Time) (string, string, error) {
	reason = strings.TrimSpace(reason)
	if utf8.RuneCountInString(reason) > 300 {
		return "", "", httpapi.InputError("Alasan maksimal 300 karakter.")
	}
	var details []string
	methods := map[string]bool{}
	// Satu refund boleh dibagi ke beberapa akun dengan referensi yang sama;
	// hanya referensi dari pencatatan sebelumnya yang dianggap duplikat.
	checked := map[string]bool{}
	for _, entry := range entries {
		var label, accountKind string
		var active int
		err := tx.QueryRowContext(ctx, "SELECT label,kind,active FROM payment_accounts WHERE id=?", entry.AccountID).
			Scan(&label, &accountKind, &active)
		if errors.Is(err, sql.ErrNoRows) {
			return "", "", orderConflict("Rekening penerima tidak ditemukan.")
		}
		if err != nil {
			return "", "", err
		}
		if active != 1 || accountKind == "unknown" {
			return "", "", orderConflict(fmt.Sprintf("Penerima %s sudah nonaktif. Pilih penerima lain.", label))
		}
		method := "transfer"
		if accountKind == "cash" {
			method = "cash"
		}
		methods[method] = true
		if entry.Reference != "" && !checked[entry.Reference] {
			checked[entry.Reference] = true
			var exists bool
			if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM order_payments WHERE order_id=? AND kind=? AND reference=?)",
				orderID, kind, entry.Reference).Scan(&exists); err != nil {
				return "", "", err
			}
			if exists {
				return "", "", orderConflict("Referensi ini sudah tercatat untuk pesanan ini. Periksa histori pembayaran.")
			}
		}
		var paymentID int
		if err := tx.QueryRowContext(ctx, `INSERT INTO order_payments(order_id,kind,amount,account_id,account_label,method,reason,reference,created_at)
			VALUES(?,?,?,?,?,?,?,?,?) RETURNING id`, orderID, kind, entry.Amount, entry.AccountID, label, method, reason, entry.Reference, now.Unix()).Scan(&paymentID); err != nil {
			return "", "", err
		}
		// Buku kas mengikuti ledger pembayaran dalam transaksi yang sama.
		direction, category := "in", "customer_payment"
		if kind == "refund" {
			direction, category = "out", "customer_refund"
		}
		if err := finance.RecordTx(ctx, tx, finance.Entry{
			Direction: direction, Category: category, Amount: entry.Amount,
			AccountID: entry.AccountID, AccountLabel: label, Method: method,
			OccurredAt: now.Unix(), Note: reason, SourceKind: "order_payment",
			SourceID: paymentID, CreatedAt: now.Unix(),
		}); err != nil {
			return "", "", err
		}
		details = append(details, fmt.Sprintf("%s Rp%d", label, entry.Amount))
	}
	derived := "cash"
	if methods["transfer"] && methods["cash"] {
		derived = "mixed"
	} else if methods["transfer"] {
		derived = "transfer"
	}
	return strings.Join(details, "; "), derived, nil
}

func ledgerTotals(ctx context.Context, tx *sql.Tx, orderID int) (paid, refunded int64, err error) {
	err = tx.QueryRowContext(ctx, `SELECT
		COALESCE(SUM(amount) FILTER (WHERE kind='payment'),0),
		COALESCE(SUM(amount) FILTER (WHERE kind='refund'),0)
		FROM order_payments WHERE order_id=?`, orderID).Scan(&paid, &refunded)
	return paid, refunded, err
}

// Shorthand refund tunai hanya boleh dipakai bila seluruh pembayaran aktual
// di ledger terbukti all-cash, bukan berdasarkan kolom legacy payment_method (NEW15).
func ledgerIsAllCash(ctx context.Context, tx *sql.Tx, orderID int) (bool, error) {
	var totalCount, nonCashCount int
	err := tx.QueryRowContext(ctx, `SELECT
		COUNT(*),
		COALESCE(COUNT(*) FILTER (WHERE method <> 'cash'), 0)
		FROM order_payments WHERE order_id=? AND kind='payment'`, orderID).
		Scan(&totalCount, &nonCashCount)
	if err != nil {
		return false, err
	}
	return totalCount > 0 && nonCashCount == 0, nil
}

func readPayments(ctx context.Context, tx *sql.Tx, orderID int) ([]PaymentRecord, error) {
	rows, err := tx.QueryContext(ctx, `SELECT id,kind,amount,account_id,account_label,method,reason,reference,is_historical,created_at
		FROM order_payments WHERE order_id=? ORDER BY id DESC`, orderID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	records := []PaymentRecord{}
	for rows.Next() {
		var record PaymentRecord
		var historical int
		if err := rows.Scan(&record.ID, &record.Kind, &record.Amount, &record.AccountID, &record.AccountLabel,
			&record.Method, &record.Reason, &record.Reference, &historical, &record.CreatedAt); err != nil {
			return nil, err
		}
		record.IsHistorical = historical == 1
		records = append(records, record)
	}
	return records, rows.Err()
}
