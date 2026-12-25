package server

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/finance"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/synergy"
)

// TestExternalSettlementOverflow memverifikasi overflow lintas barang ditolak
// secara atomik di preview maupun konfirmasi settlement tanpa efek samping.
func TestExternalSettlementOverflow(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Ext Overflow")
	share := extMaxAmount/2 + 1
	deduction := int64(0)
	for i := range 2 {
		orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
			StoreID: store.ID, ItemName: fmt.Sprintf("Ext Overflow %d", i), Quantity: 1,
			SharePrice: &share, DeductionPerPcs: &deduction,
		}), fmt.Sprintf("ext-overflow-create-%d", i)).ID
		item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
		deliverSynergy(t, f, orderID, item.ID, share, fmt.Sprintf("ext-overflow-%d", i))
	}
	res := f.json(http.MethodGet, fmt.Sprintf("/api/synergy/stores/%d/settlement-preview", store.ID), "", "")
	requireInventoryStatus(t, res, http.StatusBadRequest)
	createSettlement(t, f, "ext-overflow-settle", synergy.SettlementInput{StoreID: store.ID}, http.StatusBadRequest)
	f.count("SELECT COUNT(*) FROM settlements", 0)
	f.count("SELECT COUNT(*) FROM synergy_items WHERE settlement_status<>'unsettled'", 0)
	f.count("SELECT COUNT(*) FROM finance_entries WHERE category='settlement'", 0)
}

// TestExternalZeroDueReturn memverifikasi retur barang Sinergi yang sudah
// disetor dengan nilai setoran Rp0 selesai tanpa kredit atau entri kas palsu.
func TestExternalZeroDueReturn(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Ext Zero")
	share, deduction := int64(75000), int64(75000)
	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Ext Zero Due", Quantity: 1,
		SharePrice: &share, DeductionPerPcs: &deduction,
	}), "ext-zero-create").ID
	item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
	deliverSynergy(t, f, orderID, item.ID, share, "ext-zero")
	createSettlement(t, f, "ext-zero-settle", synergy.SettlementInput{StoreID: store.ID}, http.StatusCreated)
	synergyAction(t, f, item.ID, "ext-zero-return", synergy.ItemAction{
		Action: "return_confirm",
		Payments: []orders.PaymentEntryInput{
			{AccountID: 1, Amount: share, Reference: "EXT-ZERO-RET"},
		},
	}, http.StatusOK)
	detail := mvpOrderDetail(t, f, orderID)
	if detail.Status != "completed" || detail.PaymentStatus != "refunded" || detail.OutstandingAmount != 0 {
		t.Fatalf("D04 completed full refund setelah retur Rp0 = %+v", detail.Order)
	}
	got := detail.SynergyItems[0]
	if got.FulfillmentStatus != "returned" || got.PhysicalStatus != "returned_to_store" {
		t.Fatalf("status retur due nol = %+v", got)
	}
	f.count("SELECT COUNT(*) FROM store_credits", 0)
	f.count("SELECT COUNT(*) FROM finance_entries WHERE category='store_refund'", 0)
}

// TestExternalPickedUpCancel memverifikasi barang Sinergi yang sudah diambil
// lalu dibatalkan (baik per item maupun lewat batal pesanan) langsung masuk
// antrean pengembalian (picked_up_for_return), tetap terlihat di tab aktif
// dan retur sampai dikembalikan ke toko, tanpa tersangkut di checklist ambil.
func TestExternalPickedUpCancel(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Ext Picked Cancel")
	share, deduction := int64(90000), int64(10000)

	// Kasus 1: batal per barang setelah pickup.
	order1 := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Ext Picked Item", Quantity: 1,
		SharePrice: &share, DeductionPerPcs: &deduction,
	}), "ext-picked-1").ID
	item1 := mvpOrderDetail(t, f, order1).SynergyItems[0]
	synergyAction(t, f, item1.ID, "ext-p1-res", synergy.ItemAction{Action: "reserve"}, http.StatusOK)
	synergyAction(t, f, item1.ID, "ext-p1-pick", synergy.ItemAction{Action: "pickup"}, http.StatusOK)
	synergyAction(t, f, item1.ID, "ext-p1-cancel", synergy.ItemAction{Action: "cancel", Reason: "Pelanggan batal"}, http.StatusOK)

	got1 := mvpOrderDetail(t, f, order1).SynergyItems[0]
	if got1.FulfillmentStatus != "cancelled" || got1.PhysicalStatus != "picked_up_for_return" {
		t.Fatalf("batal barang picked_up = %+v", got1)
	}
	// Wajib tetap terlihat di aktif dan retur, tidak di checklist ambil ulang.
	if active := synergyItemsView(t, f, "view=active"); len(active) != 1 || active[0].ID != item1.ID {
		t.Fatalf("aktif harus memuat kewajiban retur item batal: %+v", active)
	}
	if returns := synergyItemsView(t, f, "view=returns"); len(returns) != 1 || returns[0].ID != item1.ID {
		t.Fatalf("retur harus memuat item batal picked_up: %+v", returns)
	}
	if pickup := synergyItemsView(t, f, "view=pickup"); len(pickup) != 0 {
		t.Fatalf("checklist ambil tidak boleh meminta ambil ulang barang picked_up: %+v", pickup)
	}
	// Bisa langsung diselesaikan sebagai dikembalikan ke toko.
	synergyAction(t, f, item1.ID, "ext-p1-return", synergy.ItemAction{Action: "return_to_store"}, http.StatusOK)
	if active := synergyItemsView(t, f, "view=active"); len(active) != 0 {
		t.Fatalf("aktif harus kosong setelah kembali ke toko: %+v", active)
	}

	// Kasus 2: batal seluruh pesanan saat barang sudah picked_up.
	order2 := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Ext Picked Order", Quantity: 1,
		SharePrice: &share, DeductionPerPcs: &deduction,
	}), "ext-picked-2").ID
	item2 := mvpOrderDetail(t, f, order2).SynergyItems[0]
	synergyAction(t, f, item2.ID, "ext-p2-res", synergy.ItemAction{Action: "reserve"}, http.StatusOK)
	synergyAction(t, f, item2.ID, "ext-p2-pick", synergy.ItemAction{Action: "pickup"}, http.StatusOK)
	detail2 := mvpOrderDetail(t, f, order2)
	sendOrderAction(t, f, order2, "ext-p2-cancel", orders.OrderAction{
		Action: "cancel", ExpectedRevision: detail2.Revision, Reason: "Order batal",
	}, http.StatusOK)

	got2 := mvpOrderDetail(t, f, order2).SynergyItems[0]
	if got2.FulfillmentStatus != "cancelled" || got2.PhysicalStatus != "picked_up_for_return" {
		t.Fatalf("batal pesanan picked_up = %+v", got2)
	}
	// D01: pesanan batal tersembunyi dari default list, tapi kewajiban retur
	// Sinergi tetap terlihat di daftar aktif dan hitungan ActiveItems toko.
	defaultOrders := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders", "", ""))
	for _, o := range defaultOrders.Orders {
		if o.ID == order2 {
			t.Fatalf("pesanan batal bocor ke daftar default: %+v", defaultOrders.Orders)
		}
	}
	stores := decodeInventoryResponse[struct {
		Stores []synergy.Store `json:"stores"`
	}](t, f.json(http.MethodGet, "/api/synergy/stores", "", "")).Stores
	if len(stores) != 1 || stores[0].ActiveItems != 1 {
		t.Fatalf("ActiveItems toko harus menghitung kewajiban retur barang batal: %+v", stores)
	}
}

// TestExternalCorrectionActualCash memverifikasi koreksi pengeluaran manual
// membalik arus kas aktual pada periode dan rekening yang sama tanpa menghapus
// catatan asli, menolak koreksi ganda, dan menolak koreksi atas entri otomatis.
func TestExternalCorrectionActualCash(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Ext Kas")
	share, deduction := int64(100000), int64(10000)
	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Ext Kas Item", Quantity: 1,
		SharePrice: &share, DeductionPerPcs: &deduction,
	}), "ext-kas-order").ID
	item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
	deliverSynergy(t, f, orderID, item.ID, share, "ext-kas")

	occurred := time.Now().In(finance.WIB).AddDate(0, 0, -1)
	day := occurred.Format("2006-01-02")
	createRes := sendMVP(t, f, http.MethodPost, "/api/finance/manual", "ext-kas-manual",
		finance.ManualInput{Category: "packing", Amount: 25000, AccountID: 1, OccurredAt: occurred.Unix(), Note: "Salah nominal"})
	requireInventoryStatus(t, createRes, http.StatusCreated)
	manual := decodeInventoryResponse[finance.Receipt](t, createRes)

	before := financeSummary(t, f, "period=day&date="+day)
	if before.TotalOut != 25000 || before.Difference != -25000 {
		t.Fatalf("sebelum koreksi = %+v", before)
	}

	corrRes := sendMVP(t, f, http.MethodPost, fmt.Sprintf("/api/finance/entries/%d/correction", manual.ID),
		"ext-kas-corr", finance.CorrectionInput{Reason: "Salah input nominal"})
	requireInventoryStatus(t, corrRes, http.StatusCreated)
	// Replay idempoten mengembalikan koreksi yang sama.
	corrReplay := sendMVP(t, f, http.MethodPost, fmt.Sprintf("/api/finance/entries/%d/correction", manual.ID),
		"ext-kas-corr", finance.CorrectionInput{Reason: "Salah input nominal"})
	requireInventoryStatus(t, corrReplay, http.StatusCreated)
	// Koreksi kedua dengan kunci berbeda ditolak.
	corrDup := sendMVP(t, f, http.MethodPost, fmt.Sprintf("/api/finance/entries/%d/correction", manual.ID),
		"ext-kas-corr-2", finance.CorrectionInput{Reason: "Duplikat"})
	requireInventoryStatus(t, corrDup, http.StatusConflict)

	after := financeSummary(t, f, "period=day&date="+day)
	if after.TotalIn != 0 || after.TotalOut != 0 || after.Difference != 0 || len(after.Entries) != 2 {
		t.Fatalf("NEW10: koreksi tidak boleh membuat arus kas fiktif: %+v", after)
	}
	if _, hasCash := after.ByMethod["cash"]; hasCash {
		t.Fatalf("NEW10: metode kas tidak boleh memuat nominal koreksi fiktif: %+v", after.ByMethod)
	}
	// Total keseluruhan tetap sama dengan uang aktual dari pembayaran pelanggan saja.
	all := financeSummary(t, f, "period=all")
	if all.Difference != 100000 {
		t.Fatalf("selisih kas aktual keseluruhan = %+v", all)
	}

	// Catatan otomatis dari pembayaran pelanggan tidak boleh dikoreksi manual.
	var autoID int
	if err := f.db.QueryRow("SELECT id FROM finance_entries WHERE source_kind='order_payment' LIMIT 1").Scan(&autoID); err != nil {
		t.Fatal(err)
	}
	autoCorr := sendMVP(t, f, http.MethodPost, fmt.Sprintf("/api/finance/entries/%d/correction", autoID),
		"ext-kas-auto-corr", finance.CorrectionInput{Reason: "Coba ubah otomatis"})
	requireInventoryStatus(t, autoCorr, http.StatusConflict)
}
