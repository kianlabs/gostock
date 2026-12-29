package server

import (
	"fmt"
	"net/http"
	"sync"
	"testing"

	"github.com/kianlabs/gostock/internal/finance"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/synergy"
)

func createStore(t *testing.T, f inventoryFixture, name string) synergy.Store {
	t.Helper()
	response := sendMVP(t, f, http.MethodPost, "/api/synergy/stores", "", synergy.StoreInput{Name: name})
	requireInventoryStatus(t, response, http.StatusCreated)
	return decodeInventoryResponse[synergy.Store](t, response)
}

func synergyAction(t *testing.T, f inventoryFixture, itemID int, key string, action synergy.ItemAction, want int) {
	t.Helper()
	response := sendMVP(t, f, http.MethodPost, fmt.Sprintf("/api/synergy/items/%d/actions", itemID), key, action)
	requireInventoryStatus(t, response, want)
}

func settlementPreview(t *testing.T, f inventoryFixture, storeID int) synergy.SettlementPreview {
	t.Helper()
	response := f.json(http.MethodGet, fmt.Sprintf("/api/synergy/stores/%d/settlement-preview", storeID), "", "")
	requireInventoryStatus(t, response, http.StatusOK)
	return decodeInventoryResponse[synergy.SettlementPreview](t, response)
}

func createSettlement(t *testing.T, f inventoryFixture, key string, input synergy.SettlementInput, want int) synergy.Settlement {
	t.Helper()
	response := sendMVP(t, f, http.MethodPost, "/api/synergy/settlements", key, input)
	requireInventoryStatus(t, response, want)
	if want != http.StatusCreated {
		return synergy.Settlement{}
	}
	return decodeInventoryResponse[synergy.Settlement](t, response)
}

func financeSummary(t *testing.T, f inventoryFixture, query string) finance.Summary {
	t.Helper()
	response := f.json(http.MethodGet, "/api/finance?"+query, "", "")
	requireInventoryStatus(t, response, http.StatusOK)
	return decodeInventoryResponse[finance.Summary](t, response)
}

func synergyOrder(customerID int, items ...orders.SynergyInput) orders.OrderInput {
	return orders.OrderInput{CustomerID: customerID, Owner: "Mama", Channel: "btc",
		PaymentStatus: "unpaid", PaymentMethod: "transfer", SynergyItems: items}
}

// Antar barang Sinergi sampai diserahkan dan lunas tunai.
func deliverSynergy(t *testing.T, f inventoryFixture, orderID, itemID int, total int64, key string) {
	t.Helper()
	synergyAction(t, f, itemID, key+"-reserve", synergy.ItemAction{Action: "reserve"}, http.StatusOK)
	synergyAction(t, f, itemID, key+"-pickup", synergy.ItemAction{Action: "pickup"}, http.StatusOK)
	detail := mvpOrderDetail(t, f, orderID)
	if detail.Status == "keep" {
		sendOrderAction(t, f, orderID, key+"-prepare", orders.OrderAction{Action: "prepare", ExpectedRevision: detail.Revision}, http.StatusOK)
	}
	detail = mvpOrderDetail(t, f, orderID)
	sendOrderAction(t, f, orderID, key+"-pay", orders.OrderAction{Action: "pay", ExpectedRevision: detail.Revision,
		ConfirmedTotal: &total, Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: total}}}, http.StatusOK)
	detail = mvpOrderDetail(t, f, orderID)
	sendOrderAction(t, f, orderID, key+"-complete", orders.OrderAction{Action: "complete", ExpectedRevision: detail.Revision}, http.StatusOK)
}

func TestMixedOrderSynergySettlementAndReturns(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	// Barang sendiri Rp70.000 agar contoh 70+100+85+ongkir10=265 persis.
	response := f.json(http.MethodPost, "/api/products", `{"name":"Model 70","price":70000}`, "")
	requireInventoryStatus(t, response, http.StatusCreated)
	product := decodeInventoryResponse[struct {
		ID int `json:"id"`
	}](t, response)
	variant := f.createMotif(fmt.Sprintf("/api/products/%d", product.ID), `[{"size":"M","stock":5}]`).Variants[0]

	storeA := createStore(t, f, "Toko A")
	storeB := createStore(t, f, "Toko B")
	shareA, shareB, deduction := int64(100000), int64(85000), int64(10000)
	input := orders.OrderInput{CustomerID: customerID, Owner: "Mama", Channel: "courier",
		Address: "Jl. Uji 1", ShippingFee: 10000, PaymentStatus: "unpaid", PaymentMethod: "transfer",
		Items: []orders.OrderSelection{{VariantID: variant.ID, Quantity: 1}},
		SynergyItems: []orders.SynergyInput{
			{StoreID: storeA.ID, ItemName: "Gamis A", VariantLabel: "L · Marun", Quantity: 1, SharePrice: &shareA, DeductionPerPcs: &deduction},
			{StoreID: storeB.ID, ItemName: "Tunik B", Quantity: 1, SharePrice: &shareB, DeductionPerPcs: &deduction},
		}}
	orderID := createMVPOrder(t, f, input, "mixed-create").ID
	detail := mvpOrderDetail(t, f, orderID)
	if detail.Subtotal != 255000 || detail.TotalAmount != 265000 || len(detail.SynergyItems) != 2 || detail.SynergyQuantity != 2 {
		t.Fatalf("mixed order = %+v synergy %+v", detail.Order, detail.SynergyItems)
	}
	itemA, itemB := detail.SynergyItems[0], detail.SynergyItems[1]
	if itemA.FulfillmentStatus != "keep" || itemA.PhysicalStatus != "at_store" ||
		itemA.PaymentStatus != "unpaid" || itemA.SettlementStatus != "unsettled" {
		t.Fatalf("empat dimensi status = %+v", itemA)
	}
	// Stok sendiri tereservasi satu, Sinergi tidak menyentuh stok.
	f.count(fmt.Sprintf("SELECT COUNT(*) FROM stock_movements WHERE order_id=%d", orderID), 1)

	for _, item := range []orders.SynergyItem{itemA, itemB} {
		synergyAction(t, f, item.ID, fmt.Sprintf("mixed-reserve-%d", item.ID), synergy.ItemAction{Action: "reserve"}, http.StatusOK)
		synergyAction(t, f, item.ID, fmt.Sprintf("mixed-pickup-%d", item.ID), synergy.ItemAction{Action: "pickup"}, http.StatusOK)
	}
	detail = mvpOrderDetail(t, f, orderID)
	sendOrderAction(t, f, orderID, "mixed-prepare", orders.OrderAction{Action: "prepare", ExpectedRevision: detail.Revision}, http.StatusOK)
	detail = mvpOrderDetail(t, f, orderID)
	if detail.Status != "prepared" {
		t.Fatalf("status setelah ambil sinergi = %s", detail.Status)
	}
	pay := orders.OrderAction{Action: "pay", ExpectedRevision: detail.Revision, ConfirmedTotal: new(int64(265000)),
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 100000}, {AccountID: 4, Amount: 165000, Reference: "BCA-MIX"}}}
	sendOrderAction(t, f, orderID, "mixed-pay", pay, http.StatusOK)
	// Retry kunci sama tidak mencatat pembayaran/buku kas dua kali.
	sendOrderAction(t, f, orderID, "mixed-pay", pay, http.StatusOK)
	summary := financeSummary(t, f, "period=all")
	if summary.TotalIn != 265000 || summary.TotalOut != 0 || len(summary.Entries) != 2 {
		t.Fatalf("buku kas mixed = %+v", summary)
	}
	detail = mvpOrderDetail(t, f, orderID)
	sendOrderAction(t, f, orderID, "mixed-complete", orders.OrderAction{Action: "complete", ExpectedRevision: detail.Revision}, http.StatusOK)
	f.count(fmt.Sprintf("SELECT COUNT(*) FROM stock_movements WHERE order_id=%d", orderID), 2)

	previewA := settlementPreview(t, f, storeA.ID)
	if previewA.GrossShare != 100000 || previewA.TotalDeduction != 10000 || previewA.TotalDue != 90000 || previewA.CashDue != 90000 {
		t.Fatalf("preview A = %+v", previewA)
	}
	settledA := createSettlement(t, f, "settle-a", synergy.SettlementInput{StoreID: storeA.ID,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 90000}}}, http.StatusCreated)
	if settledA.CashPaid != 90000 || len(settledA.Items) != 1 {
		t.Fatalf("settlement A = %+v", settledA)
	}
	// Settlement ulang barang yang sama ditolak; retry kunci sama replay.
	createSettlement(t, f, "settle-a-again", synergy.SettlementInput{StoreID: storeA.ID,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 90000}}}, http.StatusConflict)
	replay := createSettlement(t, f, "settle-a", synergy.SettlementInput{StoreID: storeA.ID,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 90000}}}, http.StatusCreated)
	if replay.ID != settledA.ID {
		t.Fatalf("replay settlement = %+v", replay)
	}

	// Settlement bersamaan toko B: hanya satu yang berhasil.
	var wg sync.WaitGroup
	statuses := make([]int, 2)
	for i := range statuses {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			response := sendMVP(t, f, http.MethodPost, "/api/synergy/settlements", fmt.Sprintf("settle-b-%d", i),
				synergy.SettlementInput{StoreID: storeB.ID, Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 75000}}})
			statuses[i] = response.Code
		}(i)
	}
	wg.Wait()
	created, conflicted := 0, 0
	for _, status := range statuses {
		switch status {
		case http.StatusCreated:
			created++
		case http.StatusConflict:
			conflicted++
		}
	}
	if created != 1 || conflicted != 1 {
		t.Fatalf("settlement bersamaan = %v", statuses)
	}
	summary = financeSummary(t, f, "period=all")
	if summary.TotalIn != 265000 || summary.TotalOut != 165000 || summary.Difference != 100000 {
		t.Fatalf("buku kas setelah settlement = %+v", summary)
	}

	// Retur B setelah settlement menjadi kredit, bukan pemasukan kas.
	synergyAction(t, f, itemB.ID, "return-b", synergy.ItemAction{Action: "return_confirm", ReturnMethod: "credit",
		Reason: "Ukuran tidak pas", Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 85000, Reference: "RET-B"}}}, http.StatusOK)
	summary = financeSummary(t, f, "period=all")
	if summary.TotalIn != 265000 || summary.TotalOut != 250000 {
		t.Fatalf("kredit retur masuk kas: %+v", summary)
	}
	previewB := settlementPreview(t, f, storeB.ID)
	if previewB.CreditBalance != 75000 || len(previewB.Items) != 0 {
		t.Fatalf("kredit B = %+v", previewB)
	}
	// Kredit dobel dari barang yang sama ditolak.
	synergyAction(t, f, itemB.ID, "return-b-again", synergy.ItemAction{Action: "return_confirm", ReturnMethod: "credit"}, http.StatusConflict)

	// Retur A setelah settlement: toko kembalikan uang aktual ke kas.
	synergyAction(t, f, itemA.ID, "return-a", synergy.ItemAction{Action: "return_confirm", ReturnMethod: "cash",
		Reason: "Cacat", Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 100000, Reference: "RET-A"}},
		StorePayments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 90000, Reference: "TOKO-A"}}}, http.StatusOK)
	summary = financeSummary(t, f, "period=all&category=store_refund")
	if summary.TotalIn != 90000 || len(summary.Entries) != 1 {
		t.Fatalf("pengembalian toko = %+v", summary)
	}
	detail = mvpOrderDetail(t, f, orderID)
	if detail.Subtotal != 70000 || detail.TotalAmount != 80000 || detail.PaymentStatus != "paid" {
		t.Fatalf("pesanan setelah retur = %+v", detail.Order)
	}
}

func TestSettlementExampleAndCredit(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Contoh")
	share, deduction := int64(130000), int64(17500)
	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Set contoh", Quantity: 2, SharePrice: &share, DeductionPerPcs: &deduction,
	}), "contoh-create").ID
	item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
	deliverSynergy(t, f, orderID, item.ID, 260000, "contoh")
	preview := settlementPreview(t, f, store.ID)
	if preview.GrossShare != 260000 || preview.TotalDeduction != 35000 || preview.TotalDue != 225000 {
		t.Fatalf("contoh 260-35=225: %+v", preview)
	}
	settled := createSettlement(t, f, "contoh-settle", synergy.SettlementInput{StoreID: store.ID,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 100000}, {AccountID: 2, Amount: 125000}}}, http.StatusCreated)
	if settled.CashPaid != 225000 || len(settled.Payments) != 2 {
		t.Fatalf("settlement kombinasi = %+v", settled)
	}

	// Kredit Rp90.000 mengurangi settlement Rp250.000 menjadi bayar Rp160.000.
	creditStore := createStore(t, f, "Toko Kredit")
	share1, deduction1 := int64(100000), int64(10000)
	firstOrder := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: creditStore.ID, ItemName: "Barang kredit", Quantity: 1, SharePrice: &share1, DeductionPerPcs: &deduction1,
	}), "kredit-1").ID
	firstItem := mvpOrderDetail(t, f, firstOrder).SynergyItems[0]
	deliverSynergy(t, f, firstOrder, firstItem.ID, 100000, "kredit1")
	createSettlement(t, f, "kredit-settle-1", synergy.SettlementInput{StoreID: creditStore.ID,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 90000}}}, http.StatusCreated)
	synergyAction(t, f, firstItem.ID, "kredit-return", synergy.ItemAction{Action: "return_confirm", ReturnMethod: "credit",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 100000, Reference: "RET-K"}}}, http.StatusOK)

	share2, deduction2 := int64(260000), int64(10000)
	secondOrder := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: creditStore.ID, ItemName: "Barang berikut", Quantity: 1, SharePrice: &share2, DeductionPerPcs: &deduction2,
	}), "kredit-2").ID
	secondItem := mvpOrderDetail(t, f, secondOrder).SynergyItems[0]
	deliverSynergy(t, f, secondOrder, secondItem.ID, 260000, "kredit2")
	preview = settlementPreview(t, f, creditStore.ID)
	if preview.TotalDue != 250000 || preview.CreditBalance != 90000 || preview.CreditApplied != 90000 || preview.CashDue != 160000 {
		t.Fatalf("preview kredit = %+v", preview)
	}
	// Bayar penuh tanpa mengurangi kredit (kelebihan) ditolak.
	createSettlement(t, f, "kredit-overpay", synergy.SettlementInput{StoreID: creditStore.ID, ExpectedTotalDue: &preview.TotalDue,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 250000}}}, http.StatusConflict)
	createSettlement(t, f, "kredit-tanpa-total", synergy.SettlementInput{StoreID: creditStore.ID,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 160000}}}, http.StatusConflict)
	settled = createSettlement(t, f, "kredit-settle-2", synergy.SettlementInput{StoreID: creditStore.ID, ExpectedTotalDue: &preview.TotalDue,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 160000}}}, http.StatusCreated)
	if settled.CreditApplied != 90000 || settled.CashPaid != 160000 {
		t.Fatalf("settlement kredit = %+v", settled)
	}
	preview = settlementPreview(t, f, creditStore.ID)
	if preview.CreditBalance != 0 {
		t.Fatalf("kredit tersisa = %+v", preview)
	}
	summary := financeSummary(t, f, "period=all&category=settlement")
	if summary.TotalOut != 225000+90000+160000 || summary.TotalIn != 0 {
		t.Fatalf("kas settlement saja uang aktual: %+v", summary)
	}
}

func TestSynergyUnknownPricePendingCancelReturn(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Lambat")
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/synergy/stores", "",
		synergy.StoreInput{Name: "toko lambat"}), http.StatusConflict)

	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Barang belum ada harga", Quantity: 1,
	}), "unknown-create").ID
	detail := mvpOrderDetail(t, f, orderID)
	item := detail.SynergyItems[0]
	if !detail.HasUnknownPrice || item.SharePrice != nil || item.DeductionPerPcs != nil {
		t.Fatalf("harga belum lengkap = %+v %+v", detail.Order, item)
	}
	sendOrderAction(t, f, orderID, "unknown-pay", orders.OrderAction{Action: "pay",
		ExpectedRevision: detail.Revision, ConfirmedTotal: new(int64(0)),
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 1}}}, http.StatusConflict)

	price := int64(50000)
	synergyAction(t, f, item.ID, "unknown-price", synergy.ItemAction{Action: "set_price", SharePrice: &price}, http.StatusOK)
	deliverSynergy(t, f, orderID, item.ID, 50000, "unknown")
	// Potongan belum ada: belum eligible settlement.
	if preview := settlementPreview(t, f, store.ID); len(preview.Items) != 0 {
		t.Fatalf("eligible tanpa potongan = %+v", preview)
	}
	response := sendMVP(t, f, http.MethodPost, "/api/synergy/items/bulk-deduction", "bulk-1",
		synergy.BulkDeductionInput{ItemIDs: []int{item.ID}, DeductionPerPcs: 10000})
	requireInventoryStatus(t, response, http.StatusOK)
	if preview := settlementPreview(t, f, store.ID); preview.TotalDue != 40000 {
		t.Fatalf("preview setelah potongan massal = %+v", preview)
	}

	// Pending satu kali berlaku juga untuk pesanan Sinergi.
	share, deduction := int64(80000), int64(10000)
	pendingOrder := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Barang pending", Quantity: 1, SharePrice: &share, DeductionPerPcs: &deduction,
	}), "pending-create").ID
	pendingDetail := mvpOrderDetail(t, f, pendingOrder)
	sendOrderAction(t, f, pendingOrder, "pending-extend", orders.OrderAction{Action: "extend_keep",
		ExpectedRevision: pendingDetail.Revision}, http.StatusOK)
	response = f.json(http.MethodGet, "/api/synergy/items?view=pending", "", "")
	requireInventoryStatus(t, response, http.StatusOK)
	pending := decodeInventoryResponse[struct {
		Items []orders.SynergyItem `json:"items"`
	}](t, response)
	if len(pending.Items) != 1 || pending.Items[0].OrderID != pendingOrder {
		t.Fatalf("daftar pending = %+v", pending.Items)
	}

	// Batal setelah disisihkan: tetap diambil lalu dikembalikan.
	pendingItem := pendingDetail.SynergyItems[0]
	synergyAction(t, f, pendingItem.ID, "cancel-reserve", synergy.ItemAction{Action: "reserve"}, http.StatusOK)
	synergyAction(t, f, pendingItem.ID, "cancel-item", synergy.ItemAction{Action: "cancel", Reason: "Pelanggan batal"}, http.StatusOK)
	detail = mvpOrderDetail(t, f, pendingOrder)
	if detail.SynergyItems[0].FulfillmentStatus != "cancelled" ||
		detail.SynergyItems[0].PhysicalStatus != "awaiting_return_pickup" || detail.Subtotal != 0 {
		t.Fatalf("batal setelah disisihkan = %+v %+v", detail.Order, detail.SynergyItems[0])
	}
	synergyAction(t, f, pendingItem.ID, "cancel-return-pickup", synergy.ItemAction{Action: "return_pickup"}, http.StatusOK)
	synergyAction(t, f, pendingItem.ID, "cancel-return-store", synergy.ItemAction{Action: "return_to_store"}, http.StatusOK)
	detail = mvpOrderDetail(t, f, pendingOrder)
	if detail.SynergyItems[0].PhysicalStatus != "returned_to_store" {
		t.Fatalf("fisik setelah kembali = %+v", detail.SynergyItems[0])
	}

	// Arsip toko menolak barang baru, histori tetap ada.
	archived := true
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPatch, fmt.Sprintf("/api/synergy/stores/%d", store.ID), "",
		synergy.StoreInput{Archived: &archived}), http.StatusOK)
	response = sendMVP(t, f, http.MethodPost, "/api/orders", "archived-create",
		synergyOrder(customerID, orders.SynergyInput{StoreID: store.ID, ItemName: "Baru", Quantity: 1, SharePrice: &share}))
	requireInventoryStatus(t, response, http.StatusConflict)
}

func TestFinanceBookSimulationAndCorrection(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Kas")
	share, deduction := int64(2350000), int64(1450000)
	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Paket besar", Quantity: 1, SharePrice: &share, DeductionPerPcs: &deduction,
	}), "kas-create").ID
	item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
	deliverSynergy(t, f, orderID, item.ID, 2350000, "kas")
	createSettlement(t, f, "kas-settle", synergy.SettlementInput{StoreID: store.ID,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 900000}}}, http.StatusCreated)

	// Pembayaran kedua Rp100.000 lalu refund Rp100.000.
	share2, deduction2 := int64(100000), int64(10000)
	secondOrder := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Barang refund", Quantity: 1, SharePrice: &share2, DeductionPerPcs: &deduction2,
	}), "kas-create-2").ID
	second := mvpOrderDetail(t, f, secondOrder)
	sendOrderAction(t, f, secondOrder, "kas-pay-2", orders.OrderAction{Action: "pay",
		ExpectedRevision: second.Revision, ConfirmedTotal: new(int64(100000)),
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 100000}}}, http.StatusOK)
	second = mvpOrderDetail(t, f, secondOrder)
	sendOrderAction(t, f, secondOrder, "kas-refund-2", orders.OrderAction{Action: "refund",
		ExpectedRevision: second.Revision, RefundReason: "Batal",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 100000, Reference: "REF-KAS"}}}, http.StatusOK)

	manual := func(key, category string, amount int64) finance.Receipt {
		response := sendMVP(t, f, http.MethodPost, "/api/finance/manual", key,
			finance.ManualInput{Category: category, Amount: amount, AccountID: 1})
		requireInventoryStatus(t, response, http.StatusCreated)
		return decodeInventoryResponse[finance.Receipt](t, response)
	}
	manual("kas-gaji", "salary", 200000)
	manual("kas-opp", "opp_plastic", 35000)
	manual("kas-lakban", "tape", 10000)

	summary := financeSummary(t, f, "period=all")
	if summary.TotalIn != 2450000 || summary.TotalOut != 1245000 || summary.Difference != 1205000 {
		t.Fatalf("simulasi buku kas = masuk %d keluar %d selisih %d", summary.TotalIn, summary.TotalOut, summary.Difference)
	}
	if summary.ByMethod["cash"].In != 2450000 || summary.ByMethod["cash"].Out != 1245000 {
		t.Fatalf("rincian tunai = %+v", summary.ByMethod)
	}
	for _, query := range []string{"period=day", "period=week", "period=month", "period=all&account_id=1", "period=all&direction=out"} {
		filtered := financeSummary(t, f, query)
		if filtered.TotalIn+filtered.TotalOut == 0 {
			t.Fatalf("filter %s kosong", query)
		}
	}
	outOnly := financeSummary(t, f, "period=all&direction=out")
	if outOnly.TotalIn != 0 || outOnly.TotalOut != 1245000 {
		t.Fatalf("filter keluar = %+v", outOnly)
	}

	// Retry manual kunci sama tidak dobel; koreksi auditable satu kali.
	receipt := manual("kas-packing", "packing", 5000)
	replay := manual("kas-packing", "packing", 5000)
	if receipt.ID != replay.ID {
		t.Fatalf("retry manual = %+v %+v", receipt, replay)
	}
	response := sendMVP(t, f, http.MethodPost, fmt.Sprintf("/api/finance/entries/%d/correction", receipt.ID),
		"kas-koreksi", finance.CorrectionInput{Reason: "Salah catat"})
	requireInventoryStatus(t, response, http.StatusCreated)
	response = sendMVP(t, f, http.MethodPost, fmt.Sprintf("/api/finance/entries/%d/correction", receipt.ID),
		"kas-koreksi-2", finance.CorrectionInput{Reason: "Lagi"})
	requireInventoryStatus(t, response, http.StatusConflict)
	summary = financeSummary(t, f, "period=all")
	if summary.Difference != 1205000 {
		t.Fatalf("selisih setelah koreksi = %+v", summary)
	}
	// Catatan otomatis tidak dikoreksi langsung.
	var autoID int
	if err := f.db.QueryRow("SELECT id FROM finance_entries WHERE source_kind='order_payment' LIMIT 1").Scan(&autoID); err != nil {
		t.Fatal(err)
	}
	response = sendMVP(t, f, http.MethodPost, fmt.Sprintf("/api/finance/entries/%d/correction", autoID),
		"kas-koreksi-auto", finance.CorrectionInput{Reason: "Coba"})
	requireInventoryStatus(t, response, http.StatusConflict)
}

func TestSynergyDirectPickupFromKeepWithoutReserve(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Langsung")
	share, deduction := int64(230000), int64(10000)
	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Dress Uji", Quantity: 1, SharePrice: &share, DeductionPerPcs: &deduction,
	}), "direct-pickup-order").ID
	item := mvpOrderDetail(t, f, orderID).SynergyItems[0]

	// Barang keep langsung muncul di checklist view=pickup tanpa langkah reserve.
	if pickupList := synergyItemsView(t, f, "view=pickup"); len(pickupList) != 1 || pickupList[0].ID != item.ID {
		t.Fatalf("view=pickup sebelum ambil = %+v, want item #%d", pickupList, item.ID)
	}
	// GET /api/orders melampirkan store_names untuk tree Hari -> Nama Toko -> Pelanggan.
	page := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders", "", ""))
	if len(page.Orders) != 1 || len(page.Orders[0].StoreNames) != 1 || page.Orders[0].StoreNames[0] != "Toko Langsung" {
		t.Fatalf("order store_names = %+v, want [Toko Langsung]", page.Orders)
	}
	// Aksi pickup langsung dari status keep harus berhasil.
	synergyAction(t, f, item.ID, "direct-pickup-act", synergy.ItemAction{Action: "pickup"}, http.StatusOK)
	got := mvpOrderDetail(t, f, orderID).SynergyItems[0]
	if got.FulfillmentStatus != "picked_up" || got.PhysicalStatus != "picked_up" {
		t.Fatalf("status pasca direct pickup = %+v, want picked_up/picked_up", got)
	}
	if pickupList := synergyItemsView(t, f, "view=pickup"); len(pickupList) != 0 {
		t.Fatalf("view=pickup pasca ambil = %+v, want kosong", pickupList)
	}
}

// Setoran yang tertutup kredit tidak punya pembayaran tunai untuk
// dicocokkan, jadi total yang ditinjau harus ikut dijaga.
func TestSettlementRejectsChangedTotalCoveredByCredit(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Guard")
	deliver := func(name string, price int64) (int, int) {
		t.Helper()
		deduction := int64(10000)
		orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
			StoreID: store.ID, ItemName: name, Quantity: 1, SharePrice: &price, DeductionPerPcs: &deduction,
		}), "guard-"+name).ID
		itemID := mvpOrderDetail(t, f, orderID).SynergyItems[0].ID
		deliverSynergy(t, f, orderID, itemID, price, "guard-"+name)
		return orderID, itemID
	}
	_, returned := deliver("retur", 200000)
	createSettlement(t, f, "guard-awal", synergy.SettlementInput{StoreID: store.ID, ExpectedTotalDue: new(int64(190000)),
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 190000}}}, http.StatusCreated)
	synergyAction(t, f, returned, "guard-kredit", synergy.ItemAction{Action: "return_confirm", ReturnMethod: "credit",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 200000, Reference: "RET-G"}}}, http.StatusOK)

	first, _ := deliver("ditinjau", 50000)
	reviewed := settlementPreview(t, f, store.ID)
	if reviewed.TotalDue != 40000 || reviewed.CashDue != 0 {
		t.Fatalf("preview = %+v", reviewed)
	}
	input := synergy.SettlementInput{StoreID: store.ID, ExpectedTotalDue: &reviewed.TotalDue}

	// Barang baru menaikkan total: ditolak tanpa memakai kredit sama sekali.
	second, _ := deliver("baru", 60000)
	createSettlement(t, f, "guard-tanpa-total", synergy.SettlementInput{StoreID: store.ID}, http.StatusConflict)
	createSettlement(t, f, "guard-berubah", input, http.StatusConflict)
	after := settlementPreview(t, f, store.ID)
	if after.TotalDue != 90000 || after.CreditBalance != 190000 || len(after.Items) != 2 {
		t.Fatalf("penolakan mengubah data: %+v", after)
	}

	// Komposisi boleh berubah selama total sama. "ditinjau" keluar dari
	// eligible, "baru" tertahan, lalu barang lain dengan setoran sama masuk.
	for _, orderID := range []int{first, second} {
		detail := mvpOrderDetail(t, f, orderID)
		sendOrderAction(t, f, orderID, fmt.Sprintf("guard-refund-%d", orderID), orders.OrderAction{Action: "refund",
			ExpectedRevision: detail.Revision, RefundReason: "koreksi", RefundKind: "correction",
			Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 5000, Reference: "RF"}}}, http.StatusOK)
	}
	deliver("pengganti", 50000)
	settled := createSettlement(t, f, "guard-sama", input, http.StatusCreated)
	if len(settled.Items) != 1 || settled.Items[0].ItemName != "pengganti" || settled.TotalDue != 40000 || settled.CreditApplied != 40000 {
		t.Fatalf("settlement = %+v", settled)
	}
	// Retry berkunci sama memutar ulang hasil pertama walau eligible berubah.
	deliver("sesudah", 70000)
	if replay := createSettlement(t, f, "guard-sama", input, http.StatusCreated); replay.ID != settled.ID {
		t.Fatalf("replay = %+v", replay)
	}
	// Tanpa total tinjauan, kredit tidak boleh terpakai diam-diam.
	createSettlement(t, f, "guard-lama", synergy.SettlementInput{StoreID: store.ID}, http.StatusConflict)
	if remaining := settlementPreview(t, f, store.ID); remaining.CreditBalance != 150000 || remaining.TotalDue != 60000 {
		t.Fatalf("permintaan lama mengubah saldo: %+v", remaining)
	}
}
