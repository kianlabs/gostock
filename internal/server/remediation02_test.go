package server

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/payments"
	"github.com/kianlabs/gostock/internal/synergy"
)

// NEW03: grouping & preparation NULL-safe untuk pesanan Sinergi-only dan campuran.
func TestNew03MixedAndSynergyOnlyQuantities(t *testing.T) {
	f, _, variantID, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Mixed Qty")
	share, deduction := int64(50000), int64(10000)

	// Sinergi-only 3 pcs.
	synOnlyID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Sinergi Only", Quantity: 3, SharePrice: &share, DeductionPerPcs: &deduction,
	}), "new03-syn").ID
	synItem := mvpOrderDetail(t, f, synOnlyID).SynergyItems[0]
	synergyAction(t, f, synItem.ID, "new03-res", synergy.ItemAction{Action: "reserve"}, http.StatusOK)
	synergyAction(t, f, synItem.ID, "new03-pick", synergy.ItemAction{Action: "pickup"}, http.StatusOK)

	// Mixed: own 2 pcs + Sinergi 3 pcs = 5 pcs.
	mixed := orders.OrderInput{
		CustomerID: customerID, Owner: "Mama", Channel: "btc",
		PaymentStatus: "unpaid", PaymentMethod: "cash",
		Items: []orders.OrderSelection{{VariantID: variantID, Quantity: 2}},
		SynergyItems: []orders.SynergyInput{
			{StoreID: store.ID, ItemName: "Mixed Sinergi", Quantity: 3, SharePrice: &share, DeductionPerPcs: &deduction},
		},
	}
	createMVPOrder(t, f, mixed, "new03-mixed")

	list := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders", "", ""))
	if len(list.Groups) != 1 || list.Groups[0].Count != 2 || list.Groups[0].Quantity != 8 {
		t.Fatalf("NEW03 group totals (3 + 5 = 8) = %+v", list.Groups)
	}
	prep := decodeInventoryResponse[orders.PreparationPage](t, f.json(http.MethodGet, "/api/orders/preparation", "", ""))
	if prep.TotalOrders != 2 || prep.TotalPcs != 8 || prep.PreparedPcs != 3 {
		t.Fatalf("NEW03 preparation totals (total=8, prepared=3) = %+v", prep)
	}
}

// NEW04: hapus item stok sendiri terakhir pada pesanan campuran tetap boleh
// selama masih ada barang Sinergi aktif.
func TestNew04RemoveLastOwnItemInMixedOrder(t *testing.T) {
	f, model, variantID, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Mixed Remove")
	share, deduction := int64(50000), int64(10000)

	mixed := orders.OrderInput{
		CustomerID: customerID, Owner: "Mama", Channel: "btc",
		PaymentStatus: "unpaid", PaymentMethod: "cash",
		Items: []orders.OrderSelection{{VariantID: variantID, Quantity: 1}},
		SynergyItems: []orders.SynergyInput{
			{StoreID: store.ID, ItemName: "Tetap aktif", Quantity: 1, SharePrice: &share, DeductionPerPcs: &deduction},
		},
	}
	orderID := createMVPOrder(t, f, mixed, "new04-create").ID
	detail := mvpOrderDetail(t, f, orderID)
	sendOrderAction(t, f, orderID, "new04-reduce", orders.OrderAction{
		Action: "reduce_item", ExpectedRevision: detail.Revision,
		ItemID: detail.Items[0].ID, RemoveQuantity: 1,
	}, http.StatusOK)

	after := mvpOrderDetail(t, f, orderID)
	if len(after.Items) != 0 || after.Subtotal != 50000 || after.Quantity != 1 || after.Status != "keep" {
		t.Fatalf("NEW04 after remove last own = %+v", after.Order)
	}
	assertMVPStock(t, f, model, 10, 0)
}

// NEW05: membatalkan barang Sinergi terakhir pada pesanan Sinergi-only tidak
// membuat pesanan berstatus prepared/completed kosong.
func TestNew05EmptyParentOrderBecomesCancelled(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Empty Parent")
	share, deduction := int64(80000), int64(10000)

	orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
		StoreID: store.ID, ItemName: "Satu-satunya", Quantity: 1, SharePrice: &share, DeductionPerPcs: &deduction,
	}), "new05-create").ID
	item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
	synergyAction(t, f, item.ID, "new05-res", synergy.ItemAction{Action: "reserve"}, http.StatusOK)
	synergyAction(t, f, item.ID, "new05-cancel", synergy.ItemAction{Action: "cancel", Reason: "Batal"}, http.StatusOK)

	after := mvpOrderDetail(t, f, orderID)
	if after.Status != "cancelled" {
		t.Fatalf("NEW05 empty parent status = %s, want cancelled", after.Status)
	}
	// Kewajiban fisik pengembalian toko tetap aktif.
	if active := synergyItemsView(t, f, "view=active"); len(active) != 1 || active[0].PhysicalStatus != "awaiting_return_pickup" {
		t.Fatalf("NEW05 physical return obligation lost: %+v", active)
	}
}

// NEW06: perhitungan refund otoritatif backend untuk pesanan campuran/sebagian.
// Contoh: bayar 100.000, tambah barang 30.000 (total 130.000), batal barang 50.000
// => total baru 80.000, refund wajib = 20.000 (meski payment_status unpaid).
func TestNew06AuthoritativePartialRefundOnSynergyItem(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Partial Refund")
	share1, share2, deduction := int64(50000), int64(50000), int64(10000)
	share3 := int64(30000)

	input := synergyOrder(customerID,
		orders.SynergyInput{StoreID: store.ID, ItemName: "Item A", Quantity: 1, SharePrice: &share1, DeductionPerPcs: &deduction},
		orders.SynergyInput{StoreID: store.ID, ItemName: "Item B", Quantity: 1, SharePrice: &share2, DeductionPerPcs: &deduction},
	)
	input.PaymentStatus = "paid"
	input.ConfirmedTotal = new(int64(100000))
	input.Payments = []orders.PaymentEntryInput{{AccountID: 1, Amount: 100000}}
	orderID := createMVPOrder(t, f, input, "new06-create").ID

	detail := mvpOrderDetail(t, f, orderID)
	sendOrderAction(t, f, orderID, "new06-add", orders.OrderAction{
		Action: "add_items", ExpectedRevision: detail.Revision,
		ConfirmedTotal: new(int64(130000)),
		SynergyItems:   []orders.SynergyInput{{StoreID: store.ID, ItemName: "Item C", Quantity: 1, SharePrice: &share3, DeductionPerPcs: &deduction}},
	}, http.StatusOK)

	detail = mvpOrderDetail(t, f, orderID)
	if detail.PaymentStatus != "unpaid" || detail.TotalAmount != 130000 || detail.OutstandingAmount != 30000 {
		t.Fatalf("NEW06 before cancel = %+v", detail.Order)
	}
	targetItem := detail.SynergyItems[0]
	if targetItem.CancelRefundRequired != 20000 {
		t.Fatalf("NEW06 cancel_refund_required = %d, want 20000", targetItem.CancelRefundRequired)
	}
	// Refund Rp20.000 diterima tepat sekali, bukan Rp50.000.
	synergyAction(t, f, targetItem.ID, "new06-cancel", synergy.ItemAction{
		Action:   "cancel",
		Reason:   "Batal sebagian",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 20000, Reference: "NEW06-REF"}},
	}, http.StatusOK)
	after := mvpOrderDetail(t, f, orderID)
	if after.TotalAmount != 80000 || after.AmountRefunded != 20000 || after.PaymentStatus != "paid" || after.OutstandingAmount != 0 {
		t.Fatalf("NEW06 after cancel = %+v", after.Order)
	}
}

// NEW15: batal pesanan pembayaran mixed wajib menyebutkan sumber refund; tidak
// boleh jatuh diam-diam ke kas tunai.
func TestNew15MixedCancelRejectsEmptyRefundSource(t *testing.T) {
	f, _, variantID, customerID := paymentFixture(t)
	input := mvpOrderInput(customerID, orders.OrderSelection{VariantID: variantID, Quantity: 1})
	input.PaymentStatus = "paid"
	input.ConfirmedTotal = new(int64(71000))
	input.Payments = []orders.PaymentEntryInput{
		{AccountID: 1, Amount: 21000},
		{AccountID: 2, Amount: 50000, Reference: "MIX-1"},
	}
	orderID := createMVPOrder(t, f, input, "new15-create").ID
	detail := mvpOrderDetail(t, f, orderID)
	sendOrderAction(t, f, orderID, "new15-cancel-no-src", orders.OrderAction{
		Action: "cancel", ExpectedRevision: detail.Revision,
		ConfirmedTotal: new(int64(71000)), RefundConfirmed: true,
	}, http.StatusBadRequest)
	f.count("SELECT COUNT(*) FROM order_payments WHERE kind='refund'", 0)
}

// NEW16: rename rekening tidak memecah ringkasan Buku Kas (group by account_id).
func TestNew16AccountRenameKeepsSingleSummaryRow(t *testing.T) {
	f, _, _, _ := paymentFixture(t)
	created := decodeInventoryResponse[payments.Account](t, sendMVP(t, f, http.MethodPost, "/api/payment-accounts", "new16-acc",
		payments.AccountInput{Label: "Bank Awal", Kind: "bank"}))
	sendMVP(t, f, http.MethodPost, "/api/finance/manual", "new16-m1",
		map[string]any{"category": "packing", "amount": 10000, "account_id": created.ID, "note": "Pertama"})
	sendMVP(t, f, http.MethodPatch, fmt.Sprintf("/api/payment-accounts/%d", created.ID), "",
		payments.AccountInput{Label: "Bank Baru", Kind: "bank"})
	sendMVP(t, f, http.MethodPost, "/api/finance/manual", "new16-m2",
		map[string]any{"category": "tape", "amount": 5000, "account_id": created.ID, "note": "Kedua"})

	summary := financeSummary(t, f, fmt.Sprintf("period=all&account_id=%d", created.ID))
	if len(summary.ByAccount) != 1 || summary.ByAccount[0].AccountLabel != "Bank Baru" || summary.ByAccount[0].Out != 15000 {
		t.Fatalf("NEW16 ByAccount split after rename: %+v", summary.ByAccount)
	}
	// Snapshot label historis pada entri pertama tetap utuh.
	labels := map[string]bool{}
	for _, entry := range summary.Entries {
		labels[entry.AccountLabel] = true
	}
	if !labels["Bank Awal"] || !labels["Bank Baru"] {
		t.Fatalf("NEW16 historical snapshot labels lost: %+v", summary.Entries)
	}
}

// R01 & R02: overflow agregat daftar toko ditandai eksplisit; cursor tetap
// stabil saat keep_until diperpanjang atau nama toko diubah.
func TestR01OverflowFlagAndR02StableCursor(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko R01")
	share := extMaxAmount/2 + 1
	deduction := int64(0)
	for i := range 2 {
		orderID := createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
			StoreID: store.ID, ItemName: fmt.Sprintf("Besar %d", i), Quantity: 1,
			SharePrice: &share, DeductionPerPcs: &deduction,
		}), fmt.Sprintf("r01-%d", i)).ID
		item := mvpOrderDetail(t, f, orderID).SynergyItems[0]
		deliverSynergy(t, f, orderID, item.ID, share, fmt.Sprintf("r01-d-%d", i))
	}
	res := f.json(http.MethodGet, "/api/synergy/stores", "", "")
	requireInventoryStatus(t, res, http.StatusOK)
	stores := decodeInventoryResponse[struct {
		Stores []synergy.Store `json:"stores"`
	}](t, res).Stores
	if len(stores) != 1 || !stores[0].EligibleOver || stores[0].EligibleDue != 0 {
		t.Fatalf("R01 store overflow flag = %+v", stores)
	}

	// R02: 3 barang, halaman limit=1; ubah keep_until & rename toko di antara halaman.
	store2 := createStore(t, f, "Toko Zzz")
	for i := range 3 {
		s, d := int64(50000), int64(10000)
		createMVPOrder(t, f, synergyOrder(customerID, orders.SynergyInput{
			StoreID: store2.ID, ItemName: fmt.Sprintf("R02 %d", i), Quantity: 1,
			SharePrice: &s, DeductionPerPcs: &d,
		}), fmt.Sprintf("r02-%d", i))
	}
	seen := map[int]bool{}
	cursor := ""
	for page := range 4 {
		q := fmt.Sprintf("view=active&store_id=%d&limit=1", store2.ID)
		if cursor != "" {
			q += "&cursor=" + cursor
		}
		r := f.json(http.MethodGet, "/api/synergy/items?"+q, "", "")
		requireInventoryStatus(t, r, http.StatusOK)
		out := decodeInventoryResponse[synergy.ItemPage](t, r)
		for _, item := range out.Items {
			if seen[item.ID] {
				t.Fatalf("R02 item %d duplicated", item.ID)
			}
			seen[item.ID] = true
		}
		if page == 0 {
			// Ubah nama toko dan keep_until di tengah paging.
			requireInventoryStatus(t, sendMVP(t, f, http.MethodPatch, fmt.Sprintf("/api/synergy/stores/%d", store2.ID), "",
				synergy.StoreInput{Name: "Toko Aaa"}), http.StatusOK)
			if _, err := f.db.Exec("UPDATE orders SET keep_until=keep_until+86400"); err != nil {
				t.Fatal(err)
			}
		}
		if out.NextCursor == "" {
			break
		}
		cursor = out.NextCursor
	}
	if len(seen) != 3 {
		t.Fatalf("R02 expected 3 unique items, got %d", len(seen))
	}
}
