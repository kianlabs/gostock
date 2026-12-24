package server

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/synergy"
)

const extMaxAmount = int64(9_007_199_254_740_991)

func synergyItemsView(t *testing.T, f inventoryFixture, query string) []orders.SynergyItem {
	t.Helper()
	response := f.json(http.MethodGet, "/api/synergy/items?"+query, "", "")
	requireInventoryStatus(t, response, http.StatusOK)
	return decodeInventoryResponse[struct {
		Items []orders.SynergyItem `json:"items"`
	}](t, response).Items
}

// EXT-001: overflow lintas barang ditolak di preview dan konfirmasi,
// tanpa settlement/status/kredit/kas yang ter-commit.
func TestSettlementOverflowRejectedAtomically(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Overflow")
	share := extMaxAmount/2 + 1
	deduction := int64(0)
	for i := range 2 {
		orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
			StoreID: store.ID, ItemName: fmt.Sprintf("Besar %d", i), Quantity: 1,
			SharePrice: &share, DeductionPerPcs: &deduction,
		}), fmt.Sprintf("overflow-create-%d", i)).ID
		item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
		deliverSynergy(t, f, orderID, item.ID, share, fmt.Sprintf("overflow-%d", i))
	}
	response := f.json(http.MethodGet, fmt.Sprintf("/api/synergy/stores/%d/settlement-preview", store.ID), "", "")
	requireInventoryStatus(t, response, http.StatusBadRequest)
	createSettlement(t, f, "overflow-settle", synergy.SettlementInput{StoreID: store.ID}, http.StatusBadRequest)
	f.count("SELECT COUNT(*) FROM settlements", 0)
	f.count("SELECT COUNT(*) FROM settlement_items", 0)
	f.count("SELECT COUNT(*) FROM synergy_items WHERE settlement_status<>'unsettled'", 0)
	f.count("SELECT COUNT(*) FROM store_credits", 0)
	f.count("SELECT COUNT(*) FROM finance_entries WHERE category='settlement'", 0)
}

// EXT-001: total tepat batas aman tetap lolos preview dan settlement.
func TestSettlementExactlyMaxAmount(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Tepat Batas")
	share, deduction := extMaxAmount, int64(0)
	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Tepat batas", Quantity: 1,
		SharePrice: &share, DeductionPerPcs: &deduction,
	}), "exact-create").ID
	item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
	deliverSynergy(t, f, orderID, item.ID, share, "exact")
	preview := settlementPreview(t, f, store.ID)
	if preview.GrossShare != extMaxAmount || preview.TotalDue != extMaxAmount || preview.CashDue != extMaxAmount {
		t.Fatalf("preview tepat batas = %+v", preview)
	}
	settled := createSettlement(t, f, "exact-settle", synergy.SettlementInput{StoreID: store.ID,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: extMaxAmount}}}, http.StatusCreated)
	if settled.CashPaid != extMaxAmount {
		t.Fatalf("settlement tepat batas = %+v", settled)
	}
}

// EXT-002: barang sudah diambil tetap muncul di Pending sampai serah terima.
func TestPendingIncludesPickedUpUntilDelivered(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Pending")
	share, deduction := int64(80000), int64(10000)
	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Pending diambil", Quantity: 1,
		SharePrice: &share, DeductionPerPcs: &deduction,
	}), "pending-pickup-create").ID
	item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
	synergyAction(t, f, item.ID, "pending-reserve", synergy.ItemAction{Action: "reserve"}, http.StatusOK)
	synergyAction(t, f, item.ID, "pending-pickup", synergy.ItemAction{Action: "pickup"}, http.StatusOK)
	detail := mvpOrderDetail(t, f, orderID)
	sendOrderAction(t, f, orderID, "pending-extend", orders.OrderAction{
		Action: "extend_keep", ExpectedRevision: detail.Revision}, http.StatusOK)
	pending := synergyItemsView(t, f, "view=pending")
	if len(pending) != 1 || pending[0].ID != item.ID || pending[0].FulfillmentStatus != "picked_up" {
		t.Fatalf("pending setelah diambil = %+v", pending)
	}
	// Lewat batas Keep pun tetap pending selama belum diserahkan.
	if _, err := f.db.Exec("UPDATE orders SET keep_until=1 WHERE id=?", orderID); err != nil {
		t.Fatal(err)
	}
	if pending = synergyItemsView(t, f, "view=pending"); len(pending) != 1 {
		t.Fatalf("pending lewat batas = %+v", pending)
	}
	detail = mvpOrderDetail(t, f, orderID)
	if detail.Status == "keep" {
		sendOrderAction(t, f, orderID, "pending-prepare", orders.OrderAction{
			Action: "prepare", ExpectedRevision: detail.Revision}, http.StatusOK)
		detail = mvpOrderDetail(t, f, orderID)
	}
	sendOrderAction(t, f, orderID, "pending-pay", orders.OrderAction{Action: "pay",
		ExpectedRevision: detail.Revision, ConfirmedTotal: &share,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: share}}}, http.StatusOK)
	detail = mvpOrderDetail(t, f, orderID)
	sendOrderAction(t, f, orderID, "pending-complete", orders.OrderAction{
		Action: "complete", ExpectedRevision: detail.Revision}, http.StatusOK)
	if pending = synergyItemsView(t, f, "view=pending"); len(pending) != 0 {
		t.Fatalf("pending setelah serah terima = %+v", pending)
	}
	// Retur selesai juga tidak kembali ke Pending.
	synergyAction(t, f, item.ID, "pending-return", synergy.ItemAction{Action: "return_confirm",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: share, Reference: "RET-PENDING"}}}, http.StatusOK)
	if pending = synergyItemsView(t, f, "view=pending"); len(pending) != 0 {
		t.Fatalf("pending setelah retur = %+v", pending)
	}
}

// EXT-005: cash refund toko eksplisit — nominal, rekening sumber, entri kas,
// status barang, retry idempoten, dan tidak membuat kredit.
func TestStoreCashRefundExplicitAndIdempotent(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Cash Refund")
	share, deduction := int64(100000), int64(10000)
	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Cash refund", Quantity: 1,
		SharePrice: &share, DeductionPerPcs: &deduction,
	}), "cash-create").ID
	item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
	deliverSynergy(t, f, orderID, item.ID, share, "cash")
	createSettlement(t, f, "cash-settle", synergy.SettlementInput{StoreID: store.ID,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 90000}}}, http.StatusCreated)

	action := synergy.ItemAction{Action: "return_confirm", ReturnMethod: "cash", Reason: "Cacat",
		Payments:      []orders.PaymentEntryInput{{AccountID: 1, Amount: share, Reference: "RET-CASH"}},
		StorePayments: []orders.PaymentEntryInput{{AccountID: 2, Amount: 90000, Reference: "TOKO-CASH"}}}
	synergyAction(t, f, item.ID, "cash-return", action, http.StatusOK)
	// Retry kunci+payload sama replay, bukan entri kedua.
	synergyAction(t, f, item.ID, "cash-return", action, http.StatusOK)

	summary := financeSummary(t, f, "period=all&category=store_refund")
	if summary.TotalIn != 90000 || summary.TotalOut != 0 || len(summary.Entries) != 1 {
		t.Fatalf("kas cash refund = %+v", summary)
	}
	entry := summary.Entries[0]
	if entry.AccountID != 2 || entry.Amount != 90000 || entry.Direction != "in" || entry.SourceKind != "store_refund" {
		t.Fatalf("entri cash refund = %+v", entry)
	}
	detail := mvpOrderDetail(t, f, orderID)
	got := detail.SynergyItems[0]
	if got.FulfillmentStatus != "returned" || got.PhysicalStatus != "returned_to_store" ||
		got.SettlementStatus != "cash_refunded" {
		t.Fatalf("status setelah cash refund = %+v", got)
	}
	f.count("SELECT COUNT(*) FROM store_credits", 0)
	f.count("SELECT COUNT(*) FROM finance_entries WHERE category='store_refund'", 1)
}

// EXT-005: retur settled due Rp0 selesai tanpa kas/kredit, kedua metode.
func TestSettledZeroDueReturnCompletes(t *testing.T) {
	for _, method := range []string{"credit", "cash", ""} {
		t.Run("method_"+method, func(t *testing.T) {
			f, _, _, customerID := paymentFixture(t)
			store := createStore(t, f, "Toko Nol")
			share, deduction := int64(50000), int64(50000)
			orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
				StoreID: store.ID, ItemName: "Due nol", Quantity: 1,
				SharePrice: &share, DeductionPerPcs: &deduction,
			}), "zero-create").ID
			item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
			deliverSynergy(t, f, orderID, item.ID, share, "zero")
			createSettlement(t, f, "zero-settle", synergy.SettlementInput{StoreID: store.ID}, http.StatusCreated)
			synergyAction(t, f, item.ID, "zero-return", synergy.ItemAction{Action: "return_confirm",
				ReturnMethod: method,
				Payments:     []orders.PaymentEntryInput{{AccountID: 1, Amount: share, Reference: "RET-NOL"}}},
				http.StatusOK)
			got := mvpOrderDetail(t, f, orderID).SynergyItems[0]
			if got.FulfillmentStatus != "returned" || got.PhysicalStatus != "returned_to_store" {
				t.Fatalf("retur due nol = %+v", got)
			}
			f.count("SELECT COUNT(*) FROM store_credits", 0)
			f.count("SELECT COUNT(*) FROM finance_entries WHERE category='store_refund'", 0)
		})
	}
}

// EXT-003: >500 barang bisa dimuat semua lewat cursor, urutan deterministik
// toko/keep_until/id, tanpa dobel, total jujur di tiap halaman.
func TestSynergyItemsPaginationBeyond500(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	storeA := createStore(t, f, "Toko Aaa")
	storeB := createStore(t, f, "Toko Bbb")
	// Satu pesanan per keep_until agar urutan antar halaman teruji.
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	const total = 505
	for i := range total {
		store := storeA
		if i%2 == 1 {
			store = storeB
		}
		var orderID int64
		err := tx.QueryRow(`INSERT INTO orders(customer_id,customer_name,customer_phone,owner,channel,
			status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,
			fulfillment_at,updated_at) VALUES(?,'Uji','0812','Mama','btc','keep','unpaid','cash',0,?,?,1,0,1)
			RETURNING id`, customerID, 1000+i, 1000+i).Scan(&orderID)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec(`INSERT INTO synergy_items(order_id,store_id,store_name,item_name,quantity,
			fulfillment_status,physical_status,created_at,updated_at)
			VALUES(?,?,?, ?,1,'reserved','set_aside',1,1)`,
			orderID, store.ID, store.Name, fmt.Sprintf("Barang %d", i)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	for _, view := range []string{"active", "pickup"} {
		seen := map[int]bool{}
		cursor := ""
		var lastStore string
		var lastKeep int64
		var lastID int
		pages := 0
		for {
			query := fmt.Sprintf("view=%s&limit=100", view)
			if cursor != "" {
				query += "&cursor=" + cursor
			}
			response := f.json(http.MethodGet, "/api/synergy/items?"+query, "", "")
			requireInventoryStatus(t, response, http.StatusOK)
			page := decodeInventoryResponse[synergy.ItemPage](t, response)
			if page.Total != total {
				t.Fatalf("%s total halaman = %d", view, page.Total)
			}
			pages++
			for _, item := range page.Items {
				if seen[item.ID] {
					t.Fatalf("%s barang %d dobel", view, item.ID)
				}
				seen[item.ID] = true
				if item.StoreName < lastStore ||
					(item.StoreName == lastStore && item.KeepUntil < lastKeep) ||
					(item.StoreName == lastStore && item.KeepUntil == lastKeep && item.ID < lastID) {
					t.Fatalf("%s urutan mundur di %+v setelah %s/%d/%d", view, item, lastStore, lastKeep, lastID)
				}
				lastStore, lastKeep, lastID = item.StoreName, item.KeepUntil, item.ID
			}
			if page.NextCursor == "" {
				break
			}
			cursor = page.NextCursor
			if pages > 10 {
				t.Fatalf("%s halaman tidak berhenti", view)
			}
		}
		if len(seen) != total || pages != 6 {
			t.Fatalf("%s termuat %d barang dalam %d halaman", view, len(seen), pages)
		}
	}
	response := f.json(http.MethodGet, "/api/synergy/items?view=active&cursor=bukan-cursor!!", "", "")
	requireInventoryStatus(t, response, http.StatusBadRequest)
}

// EXT-010: finance dan settlement lewat cursor, unik, urut, total utuh.
// Barang/pembayaran riwayat settlement diambil batch per halaman dan
// wajib menempel ke settlement yang benar.
func TestFinanceAndSettlementPagination(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Halaman")
	tx, err := f.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	for i := range 205 {
		if _, err := tx.Exec(`INSERT INTO finance_entries(direction,category,amount,account_id,
			account_label,method,occurred_at,note,source_kind,source_id,source_key,created_at)
			VALUES('in','customer_payment',1000,1,'Kas tunai','cash',?,'','uji',?, ?,1)`,
			2000+i/3, i, fmt.Sprintf("uji:%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	var firstSettlementID, lastSettlementID int64
	for i := range 105 {
		var settlementID int64
		if err := tx.QueryRow(`INSERT INTO settlements(store_id,store_name,gross_share,total_deduction,
			total_due,credit_applied,cash_paid,created_at) VALUES(?,?,1000,0,1000,0,1000,1)
			RETURNING id`, store.ID, store.Name).Scan(&settlementID); err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			firstSettlementID = settlementID
		}
		lastSettlementID = settlementID
	}
	// Barang+pembayaran hanya di settlement pertama dan terakhir, yang
	// berada di halaman berbeda, agar pengelompokan batch teruji.
	for _, seed := range []struct {
		settlementID int64
		name         string
		payments     []int64
	}{
		{firstSettlementID, "Barang Awal", []int64{1000}},
		{lastSettlementID, "Barang Akhir", []int64{600, 400}},
	} {
		var orderID, itemID int64
		if err := tx.QueryRow(`INSERT INTO orders(customer_id,customer_name,customer_phone,owner,channel,
			status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,
			fulfillment_at,updated_at) VALUES(?,'Uji','0812','Mama','btc','keep','unpaid','cash',0,1000,1000,1,0,1)
			RETURNING id`, customerID).Scan(&orderID); err != nil {
			t.Fatal(err)
		}
		if err := tx.QueryRow(`INSERT INTO synergy_items(order_id,store_id,store_name,item_name,quantity,
			fulfillment_status,physical_status,settlement_status,created_at,updated_at)
			VALUES(?,?,?, ?,1,'delivered','with_customer','settled',1,1) RETURNING id`,
			orderID, store.ID, store.Name, seed.name).Scan(&itemID); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec(`INSERT INTO settlement_items(settlement_id,synergy_item_id,item_name,quantity,
			share_price,deduction_per_pcs,share_total,deduction_total,due_amount)
			VALUES(?,?,?,1,1000,0,1000,0,1000)`, seed.settlementID, itemID, seed.name); err != nil {
			t.Fatal(err)
		}
		for _, amount := range seed.payments {
			if _, err := tx.Exec(`INSERT INTO settlement_payments(settlement_id,account_id,account_label,
				method,amount,created_at) VALUES(?,1,'Kas tunai','cash',?,1)`,
				seed.settlementID, amount); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	seen := map[int]bool{}
	cursor := ""
	var lastOccurred int64 = 1 << 62
	var lastID = 1 << 30
	for page := 0; ; page++ {
		query := "period=all&limit=100"
		if cursor != "" {
			query += "&cursor=" + cursor
		}
		summary := financeSummary(t, f, query)
		if summary.TotalIn != 205000 || summary.Total != 205 {
			t.Fatalf("ringkasan halaman %d = masuk %d total %d", page, summary.TotalIn, summary.Total)
		}
		for _, entry := range summary.Entries {
			if seen[entry.ID] {
				t.Fatalf("entri %d dobel", entry.ID)
			}
			seen[entry.ID] = true
			if entry.OccurredAt > lastOccurred || (entry.OccurredAt == lastOccurred && entry.ID > lastID) {
				t.Fatalf("urutan kas mundur di %+v", entry)
			}
			lastOccurred, lastID = entry.OccurredAt, entry.ID
		}
		if summary.NextCursor == "" {
			break
		}
		cursor = summary.NextCursor
		if page > 5 {
			t.Fatal("halaman kas tidak berhenti")
		}
	}
	if len(seen) != 205 {
		t.Fatalf("kas termuat %d", len(seen))
	}
	response := f.json(http.MethodGet, "/api/finance?period=all&cursor=abc", "", "")
	requireInventoryStatus(t, response, http.StatusBadRequest)

	seenSettlements := map[int]bool{}
	cursor = ""
	lastID = 1 << 30
	for page := 0; ; page++ {
		path := fmt.Sprintf("/api/synergy/stores/%d/settlements?limit=50", store.ID)
		if cursor != "" {
			path += "&cursor=" + cursor
		}
		response := f.json(http.MethodGet, path, "", "")
		requireInventoryStatus(t, response, http.StatusOK)
		result := decodeInventoryResponse[synergy.SettlementPage](t, response)
		if result.Total != 105 {
			t.Fatalf("total settlement = %d", result.Total)
		}
		for _, settlement := range result.Settlements {
			if seenSettlements[settlement.ID] || settlement.ID > lastID {
				t.Fatalf("settlement dobel/mundur %+v", settlement)
			}
			seenSettlements[settlement.ID] = true
			lastID = settlement.ID
			switch int64(settlement.ID) {
			case firstSettlementID:
				if len(settlement.Items) != 1 || settlement.Items[0].ItemName != "Barang Awal" ||
					len(settlement.Payments) != 1 || settlement.Payments[0].Amount != 1000 {
					t.Fatalf("settlement awal salah kelompok %+v", settlement)
				}
			case lastSettlementID:
				if len(settlement.Items) != 1 || settlement.Items[0].ItemName != "Barang Akhir" ||
					len(settlement.Payments) != 2 || settlement.Payments[0].Amount != 600 ||
					settlement.Payments[1].Amount != 400 {
					t.Fatalf("settlement akhir salah kelompok %+v", settlement)
				}
			default:
				if len(settlement.Items) != 0 || len(settlement.Payments) != 0 {
					t.Fatalf("settlement %d ketempelan baris lain %+v", settlement.ID, settlement)
				}
			}
		}
		if result.NextCursor == "" {
			break
		}
		cursor = result.NextCursor
		if page > 5 {
			t.Fatal("halaman settlement tidak berhenti")
		}
	}
	if len(seenSettlements) != 105 {
		t.Fatalf("settlement termuat %d", len(seenSettlements))
	}
	response = f.json(http.MethodGet, fmt.Sprintf("/api/synergy/stores/%d/settlements?cursor=abc", store.ID), "", "")
	requireInventoryStatus(t, response, http.StatusBadRequest)
}

// EXT-006 backend: buat toko/rekening berkunci bisa di-retry aman.
func TestCreateStoreAndAccountIdempotentRetry(t *testing.T) {
	f, _, _, _ := paymentFixture(t)
	first := sendMVP(t, f, http.MethodPost, "/api/synergy/stores", "store-key-1",
		synergy.StoreInput{Name: "Toko Retry"})
	requireInventoryStatus(t, first, http.StatusCreated)
	second := sendMVP(t, f, http.MethodPost, "/api/synergy/stores", "store-key-1",
		synergy.StoreInput{Name: "Toko Retry"})
	requireInventoryStatus(t, second, http.StatusCreated)
	if decodeInventoryResponse[synergy.Store](t, first).ID !=
		decodeInventoryResponse[synergy.Store](t, second).ID {
		t.Fatal("retry toko membuat baris baru")
	}
	f.count("SELECT COUNT(*) FROM partner_stores WHERE name='Toko Retry'", 1)
	conflict := sendMVP(t, f, http.MethodPost, "/api/synergy/stores", "store-key-1",
		synergy.StoreInput{Name: "Toko Lain"})
	requireInventoryStatus(t, conflict, http.StatusConflict)

	account := map[string]any{"label": "Rekening Retry", "bank_name": "BCA", "holder_name": "Uji", "kind": "bank"}
	first = sendMVP(t, f, http.MethodPost, "/api/payment-accounts", "account-key-1", account)
	requireInventoryStatus(t, first, http.StatusCreated)
	second = sendMVP(t, f, http.MethodPost, "/api/payment-accounts", "account-key-1", account)
	requireInventoryStatus(t, second, http.StatusCreated)
	f.count("SELECT COUNT(*) FROM payment_accounts WHERE label='Rekening Retry'", 1)
}
