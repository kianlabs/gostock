package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/dailyreport"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/payments"
)

func synergyRaw(t *testing.T, f inventoryFixture, path, key, body string, want int) {
	t.Helper()
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, path, key, json.RawMessage(body)), want)
}

// Dua perangkat membuka barang yang sama; simpanan kedua tidak boleh menimpa
// perubahan pertama tanpa terlihat.
func TestSynergyPriceRejectsStaleDevice(t *testing.T) {
	f, _, _, customerID := paymentFixture(t)
	store := createStore(t, f, "Toko Dua Perangkat")
	price, deduction := int64(60000), int64(10000)
	id := createMVPOrder(t, f, synergyOrder(customerID,
		orders.SynergyInput{StoreID: store.ID, ItemName: "gamis", Quantity: 1, SharePrice: &price, DeductionPerPcs: &deduction},
		orders.SynergyInput{StoreID: store.ID, ItemName: "tanpa potongan", Quantity: 1, SharePrice: &price},
	), "stale-create").ID
	items := mvpOrderDetail(t, f, id).SynergyItems
	path := fmt.Sprintf("/api/synergy/items/%d/actions", items[0].ID)
	require := func(share, cut int64) {
		t.Helper()
		got := mvpOrderDetail(t, f, id).SynergyItems[0]
		if *got.SharePrice != share || *got.DeductionPerPcs != cut {
			t.Fatalf("harga=%d potongan=%d; mau %d %d", *got.SharePrice, *got.DeductionPerPcs, share, cut)
		}
	}
	synergyRaw(t, f, path, "a-price", `{"action":"set_price","share_price":70000,"expected":{"share_price":60000,"deduction_per_pcs":10000}}`, http.StatusOK)
	synergyRaw(t, f, path, "b-price", `{"action":"set_price","share_price":65000,"expected":{"share_price":60000,"deduction_per_pcs":10000}}`, http.StatusConflict)
	require(70000, 10000)
	// Potongan tidak ikut ditolak karena hanya harganya yang berubah.
	synergyRaw(t, f, path, "a-cut", `{"action":"set_deduction","deduction_per_pcs":15000,"expected":{"share_price":60000,"deduction_per_pcs":10000}}`, http.StatusOK)
	synergyRaw(t, f, path, "b-cut", `{"action":"set_deduction","clear_deduction":true,"expected":{"share_price":70000,"deduction_per_pcs":10000}}`, http.StatusConflict)
	require(70000, 15000)
	// Kiriman ulang yang sama tetap dikenali walau nilainya sudah berubah.
	synergyRaw(t, f, path, "a-price", `{"action":"set_price","share_price":70000,"expected":{"share_price":60000,"deduction_per_pcs":10000}}`, http.StatusOK)

	bulk := "/api/synergy/items/bulk-deduction"
	body := func(cut int64, expected string) string {
		return fmt.Sprintf(`{"item_ids":[%d,%d],"deduction_per_pcs":%d,"expected_deductions":%s}`, items[0].ID, items[1].ID, cut, expected)
	}
	synergyRaw(t, f, bulk, "bulk-stale", body(5000, "[10000,null]"), http.StatusConflict)
	synergyRaw(t, f, bulk, "bulk-short", body(5000, "[15000]"), http.StatusBadRequest)
	require(70000, 15000)
	if got := mvpOrderDetail(t, f, id).SynergyItems[1]; got.DeductionPerPcs != nil {
		t.Fatalf("potongan massal tidak atomik: %+v", got)
	}
	synergyRaw(t, f, bulk, "bulk-ok", body(5000, "[15000,null]"), http.StatusOK)
	require(70000, 5000)
	// Aplikasi lama tanpa expected tetap diterima.
	synergyRaw(t, f, path, "old-client", `{"action":"set_price","share_price":80000}`, http.StatusOK)
	require(80000, 5000)
}

func TestCancelRefundSplitWithSameReference(t *testing.T) {
	f, model, variantID, customerID := paymentFixture(t)
	input := mvpOrderInput(customerID, orders.OrderSelection{VariantID: variantID, Quantity: 1})
	input.PaymentStatus = "paid"
	input.Payments = []orders.PaymentEntryInput{{AccountID: 1, Amount: 31000}, {AccountID: 3, Amount: 40000}}
	input.ConfirmedTotal = new(int64(71000))
	id := createMVPOrder(t, f, input, "split-create").ID
	sendOrderAction(t, f, id, "split-partial", orders.OrderAction{Action: "refund", ExpectedRevision: 1, RefundReason: "Koreksi",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 1000, Reference: "R-LAMA"}}}, http.StatusOK)
	cancel := func(ref string) orders.OrderAction {
		return orders.OrderAction{Action: "cancel", ExpectedRevision: 2, ConfirmedTotal: new(int64(71000)), RefundReason: "Batal",
			Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 30000, Reference: ref}, {AccountID: 3, Amount: 40000, Reference: ref}}}
	}
	// Referensi yang sudah tercatat sebelumnya tetap ditolak seluruhnya.
	sendOrderAction(t, f, id, "split-duplicate", cancel("R-LAMA"), http.StatusConflict)
	f.count("SELECT COUNT(*) FROM order_payments WHERE kind='refund'", 1)
	sendOrderAction(t, f, id, "split-cancel", cancel("R-1"), http.StatusOK)
	sendOrderAction(t, f, id, "split-cancel", cancel("R-1"), http.StatusOK)
	f.count("SELECT COUNT(*) FROM order_payments WHERE kind='refund' AND reference='R-1'", 2)
	f.count("SELECT COUNT(*) FROM finance_entries WHERE category='customer_refund'", 3)
	assertMVPStock(t, f, model, 10, 0)
	requireValidBackup(t, f)
}

func TestLockedReportIgnoresAccountRename(t *testing.T) {
	e := newReportEnv(t)
	today := time.Now().In(dailyreport.WIB).Format("2006-01-02")
	clockAt(t, today, 0, 1, 0)
	e.ownOrder(t, 1, true)
	clockAt(t, today, 17, 0, 0)
	locked := e.lock(t, today, http.StatusOK)
	var account int
	if err := e.f.db.QueryRow("SELECT account_id FROM finance_entries LIMIT 1").Scan(&account); err != nil {
		t.Fatal(err)
	}
	requireInventoryStatus(t, sendMVP(t, e.f, http.MethodPatch, fmt.Sprintf("/api/payment-accounts/%d", account), "",
		payments.AccountInput{Label: "Laci toko"}), http.StatusOK)
	again := e.report(t, today)
	if again.Locked.CashChanged || again.MessageText != locked.MessageText {
		t.Fatalf("ganti nama akun bukan perubahan kas: %+v", again.Locked)
	}
}
