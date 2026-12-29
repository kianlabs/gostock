package synergy

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/finance"
	"github.com/kianlabs/gostock/internal/httpapi"
	"github.com/kianlabs/gostock/internal/orders"
)

type SettlementPreview struct {
	StoreID        int                  `json:"store_id"`
	StoreName      string               `json:"store_name"`
	Items          []orders.SynergyItem `json:"items"`
	GrossShare     int64                `json:"gross_share"`
	TotalDeduction int64                `json:"total_deduction"`
	TotalDue       int64                `json:"total_due"`
	CreditBalance  int64                `json:"credit_balance"`
	CreditApplied  int64                `json:"credit_applied"`
	CashDue        int64                `json:"cash_due"`
}

type Settlement struct {
	ID             int                 `json:"id"`
	StoreID        int                 `json:"store_id"`
	StoreName      string              `json:"store_name"`
	GrossShare     int64               `json:"gross_share"`
	TotalDeduction int64               `json:"total_deduction"`
	TotalDue       int64               `json:"total_due"`
	CreditApplied  int64               `json:"credit_applied"`
	CashPaid       int64               `json:"cash_paid"`
	Note           string              `json:"note,omitempty"`
	CreatedAt      int64               `json:"created_at"`
	Items          []SettlementItem    `json:"items,omitempty"`
	Payments       []SettlementPayment `json:"payments,omitempty"`
}

type SettlementItem struct {
	ID              int    `json:"id"`
	SynergyItemID   int    `json:"synergy_item_id"`
	ItemName        string `json:"item_name"`
	Quantity        int    `json:"quantity"`
	SharePrice      int64  `json:"share_price"`
	DeductionPerPcs int64  `json:"deduction_per_pcs"`
	ShareTotal      int64  `json:"share_total"`
	DeductionTotal  int64  `json:"deduction_total"`
	DueAmount       int64  `json:"due_amount"`
}

type SettlementPayment struct {
	ID           int    `json:"id"`
	AccountID    int    `json:"account_id"`
	AccountLabel string `json:"account_label"`
	Method       string `json:"method"`
	Amount       int64  `json:"amount"`
	CreatedAt    int64  `json:"created_at"`
}

type SettlementInput struct {
	StoreID  int                        `json:"store_id"`
	Payments []orders.PaymentEntryInput `json:"payments,omitempty"`
	Note     string                     `json:"note,omitempty"`
	// Wajib untuk setoran baru yang menggunakan kredit. Tetap opsional
	// di payload agar fingerprint permintaan lama bisa diputar ulang.
	ExpectedTotalDue *int64 `json:"expected_total_due,omitempty"`
}

func eligibleItems(ctx context.Context, tx *sql.Tx, storeID int) ([]orders.SynergyItem, error) {
	rows, err := tx.QueryContext(ctx, "SELECT "+orders.SynergyColumnsForList()+
		" FROM synergy_items s JOIN orders o ON o.id=s.order_id WHERE "+eligibleWhere+" ORDER BY s.id", storeID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []orders.SynergyItem{}
	for rows.Next() {
		item, err := orders.ScanSynergyItem(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// Jumlah lintas barang wajib tetap dalam batas integer aman JavaScript.
// Lewat batas ditolak terang-terangan; memotong total diam-diam bisa
// membuat setoran terlihat lunas padahal uangnya belum dibayar.
func previewFrom(items []orders.SynergyItem, creditBalance int64) (gross, deduction, due, creditApplied, cashDue int64, err error) {
	if creditBalance < 0 || creditBalance > maxAmount {
		return 0, 0, 0, 0, 0, httpapi.InputError("Saldo kredit toko melebihi batas aman. Settlement belum dapat dicatat.")
	}
	for _, item := range items {
		if item.ShareTotal == nil || item.DeductionTotal == nil ||
			*item.ShareTotal < 0 || *item.DeductionTotal < 0 ||
			*item.ShareTotal > maxAmount-gross || *item.DeductionTotal > maxAmount-deduction {
			return 0, 0, 0, 0, 0, httpapi.InputError("Total setoran melebihi batas aman. Settlement belum dapat dicatat; tidak ada barang yang ditandai disetor.")
		}
		gross += *item.ShareTotal
		deduction += *item.DeductionTotal
	}
	due = gross - deduction
	creditApplied = creditBalance
	if creditApplied > due {
		creditApplied = due
	}
	cashDue = due - creditApplied
	return gross, deduction, due, creditApplied, cashDue, nil
}

func settlementPreview(ctx context.Context, db *sql.DB, storeID int) (SettlementPreview, error) {
	var preview SettlementPreview
	err := database.Transact(ctx, db, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, "SELECT id,name FROM partner_stores WHERE id=?", storeID).
			Scan(&preview.StoreID, &preview.StoreName)
		if errors.Is(err, sql.ErrNoRows) {
			return httpapi.NotFoundError("Toko tidak ditemukan.")
		}
		if err != nil {
			return err
		}
		preview.Items, err = eligibleItems(ctx, tx, storeID)
		if err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, "SELECT COALESCE(SUM(remaining),0) FROM store_credits WHERE store_id=?", storeID).
			Scan(&preview.CreditBalance); err != nil {
			return err
		}
		preview.GrossShare, preview.TotalDeduction, preview.TotalDue, preview.CreditApplied, preview.CashDue, err =
			previewFrom(preview.Items, preview.CreditBalance)
		return err
	})
	if preview.Items == nil {
		preview.Items = []orders.SynergyItem{}
	}
	return preview, err
}

// Settlement manual kapan saja: seluruh barang eligible saat konfirmasi
// dibayar penuh, kredit lama mengurangi uang aktual, tanpa cicilan.
func createSettlement(ctx context.Context, db *sql.DB, input SettlementInput, op database.Operation, now time.Time) (Settlement, error) {
	note := strings.TrimSpace(input.Note)
	if input.StoreID <= 0 || utf8.RuneCountInString(note) > 300 {
		return Settlement{}, httpapi.InputError("Toko atau catatan settlement tidak valid.")
	}
	var settlement Settlement
	err := database.Transact(ctx, db, func(tx *sql.Tx) error {
		replayed, err := op.Replay(ctx, tx, &settlement)
		if err != nil || replayed {
			return err
		}
		var storeName string
		err = tx.QueryRowContext(ctx, "SELECT name FROM partner_stores WHERE id=?", input.StoreID).Scan(&storeName)
		if errors.Is(err, sql.ErrNoRows) {
			return httpapi.NotFoundError("Toko tidak ditemukan.")
		}
		if err != nil {
			return err
		}
		// Revalidasi eligible di dalam transaksi yang sama agar klik
		// ganda atau settlement bersamaan tidak membayar dua kali.
		items, err := eligibleItems(ctx, tx, input.StoreID)
		if err != nil {
			return err
		}
		if len(items) == 0 {
			return conflict("Tidak ada barang eligible untuk disetor ke toko ini.")
		}
		var creditBalance int64
		if err := tx.QueryRowContext(ctx, "SELECT COALESCE(SUM(remaining),0) FROM store_credits WHERE store_id=?", input.StoreID).
			Scan(&creditBalance); err != nil {
			return err
		}
		gross, deduction, due, creditApplied, cashDue, err := previewFrom(items, creditBalance)
		if err != nil {
			return err
		}
		// Komposisi barang boleh berubah selama total sama. Tanpa guard ini
		// settlement yang tertutup kredit bisa membesar tanpa terlihat, karena
		// tidak ada uang aktual yang ikut dicocokkan.
		if creditApplied > 0 && input.ExpectedTotalDue == nil {
			return conflict("Muat ulang aplikasi dan tinjau total setoran sebelum memakai kredit toko.")
		}
		if input.ExpectedTotalDue != nil && *input.ExpectedTotalDue != due {
			return conflict(fmt.Sprintf("Total setoran berubah dari Rp%d menjadi Rp%d. Tinjau ulang rekap sebelum mengirim.", *input.ExpectedTotalDue, due))
		}
		var paid int64
		if cashDue == 0 {
			if len(input.Payments) > 0 {
				return conflict("Settlement ini tertutup kredit; tidak ada uang aktual yang dibayar.")
			}
		} else {
			paid, err = validateEntries(input.Payments, false)
			if err != nil {
				return err
			}
			if paid != cashDue {
				return conflict(fmt.Sprintf("Pembayaran settlement harus sama dengan uang aktual Rp%d setelah kredit.", cashDue))
			}
		}
		settlement = Settlement{StoreID: input.StoreID, StoreName: storeName, GrossShare: gross,
			TotalDeduction: deduction, TotalDue: due, CreditApplied: creditApplied,
			CashPaid: paid, Note: note, CreatedAt: now.Unix(), Items: []SettlementItem{}, Payments: []SettlementPayment{}}
		err = tx.QueryRowContext(ctx, `INSERT INTO settlements(store_id,store_name,gross_share,total_deduction,
			total_due,credit_applied,cash_paid,note,created_at) VALUES(?,?,?,?,?,?,?,?,?) RETURNING id`,
			input.StoreID, storeName, gross, deduction, due, creditApplied, paid, note, now.Unix()).Scan(&settlement.ID)
		if err != nil {
			return err
		}
		for _, item := range items {
			record := SettlementItem{SynergyItemID: item.ID, ItemName: item.ItemName, Quantity: item.Quantity,
				SharePrice: *item.SharePrice, DeductionPerPcs: *item.DeductionPerPcs,
				ShareTotal: *item.ShareTotal, DeductionTotal: *item.DeductionTotal, DueAmount: *item.SettlementDue}
			err = tx.QueryRowContext(ctx, `INSERT INTO settlement_items(settlement_id,synergy_item_id,item_name,
				quantity,share_price,deduction_per_pcs,share_total,deduction_total,due_amount)
				VALUES(?,?,?,?,?,?,?,?,?) RETURNING id`,
				settlement.ID, record.SynergyItemID, record.ItemName, record.Quantity, record.SharePrice,
				record.DeductionPerPcs, record.ShareTotal, record.DeductionTotal, record.DueAmount).Scan(&record.ID)
			if err != nil {
				return err
			}
			settlement.Items = append(settlement.Items, record)
			result, err := tx.ExecContext(ctx, `UPDATE synergy_items SET settlement_status='settled',updated_at=?
				WHERE id=? AND settlement_status='unsettled'`, now.Unix(), item.ID)
			if err != nil {
				return err
			}
			if changed, _ := result.RowsAffected(); changed != 1 {
				return conflict("Barang sudah disetor. Muat ulang rekap toko.")
			}
			if err := addEvent(ctx, tx, item.ID, "settled",
				fmt.Sprintf("Setoran Rp%d ke %s", record.DueAmount, storeName), now); err != nil {
				return err
			}
		}
		if creditApplied > 0 {
			if err := allocateCredits(ctx, tx, input.StoreID, settlement.ID, creditApplied, now); err != nil {
				return err
			}
		}
		for _, entry := range input.Payments {
			label, method, err := finance.AccountTx(ctx, tx, entry.AccountID)
			if err != nil {
				return err
			}
			payment := SettlementPayment{AccountID: entry.AccountID, AccountLabel: label,
				Method: method, Amount: entry.Amount, CreatedAt: now.Unix()}
			err = tx.QueryRowContext(ctx, `INSERT INTO settlement_payments(settlement_id,account_id,account_label,method,amount,created_at)
				VALUES(?,?,?,?,?,?) RETURNING id`,
				settlement.ID, entry.AccountID, label, method, entry.Amount, now.Unix()).Scan(&payment.ID)
			if err != nil {
				return err
			}
			settlement.Payments = append(settlement.Payments, payment)
			// Buku kas hanya uang aktual; bagian kredit tidak masuk kas.
			if err := finance.RecordTx(ctx, tx, finance.Entry{
				Direction: "out", Category: "settlement", Amount: entry.Amount,
				AccountID: entry.AccountID, AccountLabel: label, Method: method,
				OccurredAt: now.Unix(), Note: "Setoran ke " + storeName,
				SourceKind: "settlement_payment", SourceID: payment.ID, CreatedAt: now.Unix(),
			}); err != nil {
				return err
			}
		}
		return op.Save(ctx, tx, settlement)
	})
	return settlement, err
}

func allocateCredits(ctx context.Context, tx *sql.Tx, storeID, settlementID int, amount int64, now time.Time) error {
	rows, err := tx.QueryContext(ctx, "SELECT id,remaining FROM store_credits WHERE store_id=? AND remaining>0 ORDER BY id", storeID)
	if err != nil {
		return err
	}
	type credit struct {
		id        int
		remaining int64
	}
	var credits []credit
	for rows.Next() {
		var entry credit
		if err := rows.Scan(&entry.id, &entry.remaining); err != nil {
			rows.Close()
			return err
		}
		credits = append(credits, entry)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()
	left := amount
	for _, entry := range credits {
		if left == 0 {
			break
		}
		use := entry.remaining
		if use > left {
			use = left
		}
		result, err := tx.ExecContext(ctx, "UPDATE store_credits SET remaining=remaining-? WHERE id=? AND remaining>=?",
			use, entry.id, use)
		if err != nil {
			return err
		}
		if changed, _ := result.RowsAffected(); changed != 1 {
			return conflict("Kredit toko berubah. Muat ulang rekap toko.")
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO credit_allocations(credit_id,settlement_id,amount,created_at) VALUES(?,?,?,?)",
			entry.id, settlementID, use, now.Unix()); err != nil {
			return err
		}
		left -= use
	}
	if left != 0 {
		return conflict("Kredit toko tidak cukup. Muat ulang rekap toko.")
	}
	return nil
}

type SettlementPage struct {
	Settlements []Settlement `json:"settlements"`
	NextCursor  string       `json:"next_cursor,omitempty"`
	Total       int          `json:"total"`
}

func listSettlements(ctx context.Context, db *sql.DB, storeID, cursor, limit int) (SettlementPage, error) {
	// Snapshot sama untuk total, halaman, barang, dan pembayaran.
	conn, release, err := database.ReadSnapshot(ctx, db)
	if err != nil {
		return SettlementPage{}, err
	}
	defer release()
	var exists bool
	if err := conn.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM partner_stores WHERE id=?)", storeID).Scan(&exists); err != nil {
		return SettlementPage{}, err
	}
	if !exists {
		return SettlementPage{}, httpapi.NotFoundError("Toko tidak ditemukan.")
	}
	page := SettlementPage{Settlements: []Settlement{}}
	if err := conn.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM settlements WHERE store_id=?", storeID).Scan(&page.Total); err != nil {
		return SettlementPage{}, err
	}
	query := `SELECT id,store_id,store_name,gross_share,total_deduction,total_due,
		credit_applied,cash_paid,note,created_at FROM settlements WHERE store_id=?`
	args := []any{storeID}
	if cursor > 0 {
		query += " AND id<?"
		args = append(args, cursor)
	}
	query += " ORDER BY id DESC LIMIT ?"
	args = append(args, limit+1)
	rows, err := conn.QueryContext(ctx, query, args...)
	if err != nil {
		return SettlementPage{}, err
	}
	for rows.Next() {
		var settlement Settlement
		if err := rows.Scan(&settlement.ID, &settlement.StoreID, &settlement.StoreName, &settlement.GrossShare,
			&settlement.TotalDeduction, &settlement.TotalDue, &settlement.CreditApplied,
			&settlement.CashPaid, &settlement.Note, &settlement.CreatedAt); err != nil {
			rows.Close()
			return SettlementPage{}, err
		}
		page.Settlements = append(page.Settlements, settlement)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return SettlementPage{}, err
	}
	rows.Close()
	if len(page.Settlements) > limit {
		page.Settlements = page.Settlements[:limit]
		page.NextCursor = strconv.Itoa(page.Settlements[len(page.Settlements)-1].ID)
	}
	if len(page.Settlements) == 0 {
		return page, nil
	}
	// Barang dan pembayaran satu halaman diambil dua query batch, bukan
	// dua query per settlement. Urutan id dipertahankan dan settlement
	// tanpa baris tetap mendapat slice kosong, bukan null.
	byID := make(map[int]int, len(page.Settlements))
	placeholders := make([]string, len(page.Settlements))
	idArgs := make([]any, len(page.Settlements))
	for i := range page.Settlements {
		page.Settlements[i].Items = []SettlementItem{}
		page.Settlements[i].Payments = []SettlementPayment{}
		byID[page.Settlements[i].ID] = i
		placeholders[i] = "?"
		idArgs[i] = page.Settlements[i].ID
	}
	inClause := "(" + strings.Join(placeholders, ",") + ")"
	itemRows, err := conn.QueryContext(ctx, `SELECT settlement_id,id,synergy_item_id,item_name,quantity,share_price,
		deduction_per_pcs,share_total,deduction_total,due_amount FROM settlement_items
		WHERE settlement_id IN `+inClause+` ORDER BY id`, idArgs...)
	if err != nil {
		return SettlementPage{}, err
	}
	for itemRows.Next() {
		var settlementID int
		var item SettlementItem
		if err := itemRows.Scan(&settlementID, &item.ID, &item.SynergyItemID, &item.ItemName, &item.Quantity,
			&item.SharePrice, &item.DeductionPerPcs, &item.ShareTotal, &item.DeductionTotal, &item.DueAmount); err != nil {
			itemRows.Close()
			return SettlementPage{}, err
		}
		index := byID[settlementID]
		page.Settlements[index].Items = append(page.Settlements[index].Items, item)
	}
	if err := itemRows.Err(); err != nil {
		itemRows.Close()
		return SettlementPage{}, err
	}
	itemRows.Close()
	paymentRows, err := conn.QueryContext(ctx, `SELECT settlement_id,id,account_id,account_label,method,amount,created_at
		FROM settlement_payments WHERE settlement_id IN `+inClause+` ORDER BY id`, idArgs...)
	if err != nil {
		return SettlementPage{}, err
	}
	for paymentRows.Next() {
		var settlementID int
		var payment SettlementPayment
		if err := paymentRows.Scan(&settlementID, &payment.ID, &payment.AccountID, &payment.AccountLabel,
			&payment.Method, &payment.Amount, &payment.CreatedAt); err != nil {
			paymentRows.Close()
			return SettlementPage{}, err
		}
		index := byID[settlementID]
		page.Settlements[index].Payments = append(page.Settlements[index].Payments, payment)
	}
	if err := paymentRows.Err(); err != nil {
		paymentRows.Close()
		return SettlementPage{}, err
	}
	paymentRows.Close()
	return page, nil
}
