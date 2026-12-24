package server

import (
	"fmt"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/payments"
)

func paymentFixture(t *testing.T) (inventoryFixture, string, int, int) {
	t.Helper()
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":10}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	return f, model, variant.ID, customer.ID
}

func TestPaymentAccountsSeedAddMamahAndDeactivate(t *testing.T) {
	f, _, _, _ := paymentFixture(t)
	list := decodeInventoryResponse[struct {
		Accounts []payments.Account `json:"accounts"`
	}](t, f.json(http.MethodGet, "/api/payment-accounts", "", ""))
	if len(list.Accounts) != 5 {
		t.Fatalf("seed accounts = %+v", list.Accounts)
	}
	labels := map[string]payments.Account{}
	for _, account := range list.Accounts {
		labels[account.Label] = account
	}
	for _, want := range []string{"Kas tunai", "BRI", "Mandiri", "BCA", "Rekening tidak diketahui"} {
		account, ok := labels[want]
		if !ok {
			t.Fatalf("seed %q missing: %+v", want, list.Accounts)
		}
		if account.HolderName != "" {
			t.Fatalf("seed %q must not hardcode holder_name: %+v", want, account)
		}
	}
	if labels["Rekening tidak diketahui"].Active {
		t.Fatal("unknown account must stay inactive")
	}
	// Rekening Mamah ditambah tanpa menebak bank/detail.
	created := decodeInventoryResponse[payments.Account](t, sendMVP(t, f, http.MethodPost, "/api/payment-accounts", "",
		payments.AccountInput{Label: "Rekening Mamah", Kind: "bank"}))
	if created.BankName != "" || created.HolderName != "" || !created.Active {
		t.Fatalf("mamah account = %+v", created)
	}
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPost, "/api/payment-accounts", "",
		payments.AccountInput{Label: "rekening mamah", Kind: "bank"}), http.StatusConflict)
	inactive := false
	updated := decodeInventoryResponse[payments.Account](t, sendMVP(t, f, http.MethodPatch,
		fmt.Sprintf("/api/payment-accounts/%d", created.ID), "", payments.AccountInput{Active: &inactive}))
	if updated.Active {
		t.Fatal("account not deactivated")
	}
	// Kas sistem tidak bisa dinonaktifkan, unknown tidak bisa diaktifkan.
	active := true
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPatch, "/api/payment-accounts/1", "",
		payments.AccountInput{Active: &inactive}), http.StatusConflict)
	requireInventoryStatus(t, sendMVP(t, f, http.MethodPatch, "/api/payment-accounts/5", "",
		payments.AccountInput{Active: &active}), http.StatusConflict)
}

func TestSplitPaymentOverpayAndInactiveAccount(t *testing.T) {
	f, _, variantID, customerID := paymentFixture(t)
	id := createMVPOrder(t, f, mvpOrderInput(customerID, orders.OrderSelection{VariantID: variantID, Quantity: 2}), "pay-split-create").ID
	total := new(int64(142000))
	// Kurang (cicilan) dan lebih sama-sama ditolak.
	for key, amount := range map[string]int64{"pay-under": 100000, "pay-over": 142001} {
		sendOrderAction(t, f, id, key, orders.OrderAction{Action: "pay", ExpectedRevision: 1, ConfirmedTotal: total,
			Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: amount}}}, http.StatusConflict)
	}
	// Transfer tanpa rekening ditolak, tidak ditebak.
	sendOrderAction(t, f, id, "pay-no-account", orders.OrderAction{Action: "pay", ExpectedRevision: 1,
		ConfirmedTotal: total, PaymentMethod: "transfer"}, http.StatusBadRequest)
	// Kombinasi tunai + transfer melunasi.
	sendOrderAction(t, f, id, "pay-split", orders.OrderAction{Action: "pay", ExpectedRevision: 1, ConfirmedTotal: total,
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 42000}, {AccountID: 4, Amount: 100000, Reference: "BCA-1"}}}, http.StatusOK)
	detail := mvpOrderDetail(t, f, id)
	if detail.PaymentStatus != "paid" || detail.PaymentMethod != "mixed" || detail.AmountPaid != 142000 || detail.OutstandingAmount != 0 || len(detail.Payments) != 2 {
		t.Fatalf("split payment = %+v payments %+v", detail.Order, detail.Payments)
	}
	// Bayar lagi ditolak.
	sendOrderAction(t, f, id, "pay-again", orders.OrderAction{Action: "pay", ExpectedRevision: detail.Revision,
		ConfirmedTotal: total, PaymentMethod: "cash"}, http.StatusConflict)

	// Rekening nonaktif tidak bisa menerima pembayaran baru.
	inactive := false
	sendMVP(t, f, http.MethodPatch, "/api/payment-accounts/2", "", payments.AccountInput{Active: &inactive})
	second := createMVPOrder(t, f, mvpOrderInput(customerID, orders.OrderSelection{VariantID: variantID, Quantity: 1}), "pay-inactive-create").ID
	sendOrderAction(t, f, second, "pay-inactive", orders.OrderAction{Action: "pay", ExpectedRevision: 1,
		ConfirmedTotal: new(int64(71000)), Payments: []orders.PaymentEntryInput{{AccountID: 2, Amount: 71000}}}, http.StatusConflict)
	if got := mvpOrderDetail(t, f, second); got.PaymentStatus != "unpaid" || len(got.Payments) != 0 {
		t.Fatalf("inactive account payment recorded: %+v", got.Order)
	}
}

func TestPartialRefundDuplicateAndRepay(t *testing.T) {
	f, model, variantID, customerID := paymentFixture(t)
	input := mvpOrderInput(customerID, orders.OrderSelection{VariantID: variantID, Quantity: 2})
	input.PaymentStatus = "paid"
	input.Payments = []orders.PaymentEntryInput{{AccountID: 2, Amount: 142000, Reference: "TRX-1"}}
	input.ConfirmedTotal = new(int64(142000))
	id := createMVPOrder(t, f, input, "refund-create").ID

	// Refund melebihi dana diterima ditolak.
	sendOrderAction(t, f, id, "refund-over", orders.OrderAction{Action: "refund", ExpectedRevision: 1,
		RefundReason: "Kelebihan", Payments: []orders.PaymentEntryInput{{AccountID: 2, Amount: 142001, Reference: "R-OVER"}}}, http.StatusConflict)
	// Tanpa alasan/referensi ditolak.
	sendOrderAction(t, f, id, "refund-no-reason", orders.OrderAction{Action: "refund", ExpectedRevision: 1,
		Payments: []orders.PaymentEntryInput{{AccountID: 2, Amount: 1000, Reference: "R-X"}}}, http.StatusBadRequest)
	sendOrderAction(t, f, id, "refund-no-ref", orders.OrderAction{Action: "refund", ExpectedRevision: 1,
		RefundReason: "Koreksi", Payments: []orders.PaymentEntryInput{{AccountID: 2, Amount: 1000}}}, http.StatusBadRequest)

	refund := orders.OrderAction{Action: "refund", ExpectedRevision: 1, RefundReason: "Harga koreksi",
		Payments: []orders.PaymentEntryInput{{AccountID: 2, Amount: 42000, Reference: "R-1"}}}
	sendOrderAction(t, f, id, "refund-partial", refund, http.StatusOK)
	// Retry kunci sama tidak dobel; referensi sama dengan kunci baru ditolak.
	sendOrderAction(t, f, id, "refund-partial", refund, http.StatusOK)
	detail := mvpOrderDetail(t, f, id)
	if detail.AmountRefunded != 42000 || detail.OutstandingAmount != 42000 || detail.PaymentStatus != "unpaid" {
		t.Fatalf("partial refund = %+v", detail.Order)
	}
	refund.ExpectedRevision = detail.Revision
	sendOrderAction(t, f, id, "refund-duplicate-ref", refund, http.StatusConflict)
	// Stok tidak berubah oleh refund pesanan aktif.
	assertMVPStock(t, f, model, 10, 2)
	// Sisa bisa dilunasi lagi persis sebesar kekurangan.
	sendOrderAction(t, f, id, "repay", orders.OrderAction{Action: "pay", ExpectedRevision: detail.Revision,
		ConfirmedTotal: new(int64(142000)), Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 42000}}}, http.StatusOK)
	if got := mvpOrderDetail(t, f, id); got.PaymentStatus != "paid" || got.OutstandingAmount != 0 {
		t.Fatalf("repay = %+v", got.Order)
	}
}

func TestReducePaidItemRefundsExcessAtomically(t *testing.T) {
	f, model, variantID, customerID := paymentFixture(t)
	input := mvpOrderInput(customerID, orders.OrderSelection{VariantID: variantID, Quantity: 2})
	input.PaymentStatus = "paid"
	input.PaymentMethod = "cash"
	input.ConfirmedTotal = new(int64(142000))
	id := createMVPOrder(t, f, input, "reduce-paid-create").ID
	itemID := mvpOrderDetail(t, f, id).Items[0].ID
	// Tanpa refund, pengurangan batal seluruhnya (stok tidak berubah).
	sendOrderAction(t, f, id, "reduce-no-refund", orders.OrderAction{Action: "reduce_item", ExpectedRevision: 1,
		ItemID: itemID, RemoveQuantity: 1}, http.StatusConflict)
	assertMVPStock(t, f, model, 10, 2)
	sendOrderAction(t, f, id, "reduce-refund", orders.OrderAction{Action: "reduce_item", ExpectedRevision: 1,
		ItemID: itemID, RemoveQuantity: 1, RefundReason: "Barang dikurangi",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 71000, Reference: "R-REDUCE"}}}, http.StatusOK)
	detail := mvpOrderDetail(t, f, id)
	if detail.Subtotal != 71000 || detail.AmountRefunded != 71000 || detail.PaymentStatus != "paid" || detail.OutstandingAmount != 0 {
		t.Fatalf("reduce paid = %+v", detail.Order)
	}
	assertMVPStock(t, f, model, 10, 1)
}

func TestCancelRefundsNetAtomicallyAndCompletedRefundKeepsStock(t *testing.T) {
	f, model, variantID, customerID := paymentFixture(t)
	input := mvpOrderInput(customerID, orders.OrderSelection{VariantID: variantID, Quantity: 1})
	input.PaymentStatus = "paid"
	input.Payments = []orders.PaymentEntryInput{{AccountID: 1, Amount: 31000}, {AccountID: 3, Amount: 40000, Reference: "M-1"}}
	input.ConfirmedTotal = new(int64(71000))
	id := createMVPOrder(t, f, input, "cancel-refund-create").ID
	// Refund sebagian dulu, lalu cancel wajib merefund sisa bersih saja.
	sendOrderAction(t, f, id, "cancel-partial", orders.OrderAction{Action: "refund", ExpectedRevision: 1,
		RefundReason: "Koreksi", Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 10000, Reference: "R-PART"}}}, http.StatusOK)
	sendOrderAction(t, f, id, "cancel-wrong-refund", orders.OrderAction{Action: "cancel", ExpectedRevision: 2,
		ConfirmedTotal: new(int64(71000)), Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 71000, Reference: "R-FULL"}}}, http.StatusConflict)
	assertMVPStock(t, f, model, 10, 1)
	sendOrderAction(t, f, id, "cancel-net-refund", orders.OrderAction{Action: "cancel", ExpectedRevision: 2,
		ConfirmedTotal: new(int64(71000)), RefundReason: "Pelanggan batal",
		Payments: []orders.PaymentEntryInput{{AccountID: 3, Amount: 61000, Reference: "R-NET"}}}, http.StatusOK)
	detail := mvpOrderDetail(t, f, id)
	if detail.Status != "cancelled" || detail.PaymentStatus != "refunded" || detail.AmountPaid != 71000 || detail.AmountRefunded != 71000 {
		t.Fatalf("cancel refund = %+v", detail.Order)
	}
	assertMVPStock(t, f, model, 10, 0)

	// Selesai lalu refund: stok fisik tidak kembali otomatis.
	doneInput := mvpOrderInput(customerID, orders.OrderSelection{VariantID: variantID, Quantity: 1})
	doneInput.PaymentStatus = "paid"
	doneInput.PaymentMethod = "cash"
	doneInput.ConfirmedTotal = new(int64(71000))
	doneID := createMVPOrder(t, f, doneInput, "done-refund-create").ID
	sendOrderAction(t, f, doneID, "done-prepare", orders.OrderAction{Action: "prepare", ExpectedRevision: 1}, http.StatusOK)
	sendOrderAction(t, f, doneID, "done-complete", orders.OrderAction{Action: "complete", ExpectedRevision: 2}, http.StatusOK)
	assertMVPStock(t, f, model, 9, 0)
	sendOrderAction(t, f, doneID, "done-refund", orders.OrderAction{Action: "refund", ExpectedRevision: 3,
		RefundReason: "Barang kembali belum diterima",
		Payments:     []orders.PaymentEntryInput{{AccountID: 1, Amount: 71000, Reference: "R-DONE"}}}, http.StatusOK)
	assertMVPStock(t, f, model, 9, 0)
	if got := mvpOrderDetail(t, f, doneID); got.Status != "completed" || got.PaymentStatus != "refunded" || got.OutstandingAmount != 0 {
		t.Fatalf("completed refund = %+v", got.Order)
	}
}

func TestConcurrentPaymentAndRefundOnlyOnce(t *testing.T) {
	path := filepath.Join(t.TempDir(), "orders.db")
	a, b := openInventoryFixture(t, path), openInventoryFixture(t, path)
	model := a.createModel()
	variant := a.createMotif(model, `[{"size":"M","stock":3}]`).Variants[0]
	customer := createMVPCustomer(t, a, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	id := createMVPOrder(t, a, mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1}), "race-pay-create").ID
	race := func(action orders.OrderAction, keyPrefix string) {
		t.Helper()
		ready := make(chan struct{})
		result := make(chan int, 2)
		for i, fixture := range []inventoryFixture{a, b} {
			send := prepareMVP(t, fixture, http.MethodPost, fmt.Sprintf("/api/orders/%d/actions", id),
				fmt.Sprintf("%s-%d", keyPrefix, i), action)
			go func() { <-ready; result <- send().Code }()
		}
		close(ready)
		x, y := <-result, <-result
		if !(x == 200 && y == 409 || x == 409 && y == 200) {
			t.Fatalf("concurrent %s statuses %d and %d", action.Action, x, y)
		}
	}
	race(orders.OrderAction{Action: "pay", ExpectedRevision: 1, ConfirmedTotal: new(int64(71000)), PaymentMethod: "cash"}, "race-pay")
	race(orders.OrderAction{Action: "refund", ExpectedRevision: 2, RefundReason: "Uji balapan",
		Payments: []orders.PaymentEntryInput{{AccountID: 1, Amount: 71000, Reference: "R-RACE"}}}, "race-refund")
	detail := mvpOrderDetail(t, a, id)
	if detail.AmountPaid != 71000 || detail.AmountRefunded != 71000 || len(detail.Payments) != 2 {
		t.Fatalf("concurrent ledger = %+v payments %+v", detail.Order, detail.Payments)
	}
}
