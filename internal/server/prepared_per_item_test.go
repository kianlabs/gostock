package server

import (
	"net/http"
	"strings"
	"testing"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/orders"
)

func preparedAction(t *testing.T, f inventoryFixture, id int, key string, action orders.OrderAction, want int) {
	t.Helper()
	action.ExpectedRevision = mvpOrderDetail(t, f, id).Revision
	sendOrderAction(t, f, id, key, action, want)
}

func boolPointer(value bool) *bool { return &value }

// Skenario utama: pesanan sudah siap, pelanggan menambah barang, barang lama
// tetap siap dan hanya barang tambahan yang perlu disiapkan.
func TestPreparedPerItemAddCheckReduceAndLock(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":20}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Uji", Phone: "081234560010"})
	order := createMVPOrder(t, f, mvpOrderInput(customer.ID,
		orders.OrderSelection{VariantID: variant.ID, Quantity: 2},
	), "per-item-order")

	detail := mvpOrderDetail(t, f, order.ID)
	if len(detail.Items) != 1 || detail.Items[0].PreparedQuantity != 0 || detail.PreparedQuantity != 0 {
		t.Fatalf("barang baru harus belum disiapkan: %+v", detail.Items)
	}
	preparedAction(t, f, order.ID, "per-item-prepare", orders.OrderAction{Action: "prepare"}, http.StatusOK)
	detail = mvpOrderDetail(t, f, order.ID)
	if detail.Status != "prepared" || detail.Items[0].PreparedQuantity != 2 {
		t.Fatalf("tandai siap harus memenuhi semua barang: %+v", detail)
	}

	// Pelanggan menambah 3 pcs setelah barang lama siap.
	preparedAction(t, f, order.ID, "per-item-add", orders.OrderAction{
		Action: "add_items", Items: []orders.OrderSelection{{VariantID: variant.ID, Quantity: 3}},
	}, http.StatusOK)
	detail = mvpOrderDetail(t, f, order.ID)
	if detail.Status != "keep" || len(detail.Items) != 2 ||
		detail.Items[0].PreparedQuantity != 2 || detail.Items[1].Quantity != 3 ||
		detail.Items[1].PreparedQuantity != 0 || detail.PreparedQuantity != 2 || detail.Quantity != 5 {
		t.Fatalf("barang lama harus tetap siap, barang baru belum: %+v", detail)
	}
	if len(detail.Events) == 0 || detail.Events[0].Kind != "add_items" ||
		!strings.Contains(detail.Events[0].Detail, "+3 pcs") {
		t.Fatalf("detail histori tambah barang kosong: %+v", detail.Events)
	}
	f.count("SELECT COUNT(*) FROM notification_outbox WHERE event_type='order_items_added'", 1)

	// Ringkasan persiapan menghitung pcs yang benar-benar sudah disiapkan.
	preparation := decodeInventoryResponse[orders.PreparationPage](t,
		f.json(http.MethodGet, "/api/orders/preparation", "", ""))
	if preparation.TotalPcs != 5 || preparation.PreparedPcs != 2 || preparation.PreparedOrders != 0 {
		t.Fatalf("ringkasan persiapan salah: %+v", preparation)
	}

	newItem := detail.Items[1]
	// Centang barang baru sampai semua penuh: status kembali siap.
	check := orders.OrderAction{Action: "set_item_prepared", ItemID: newItem.ID, Prepared: boolPointer(true)}
	preparedAction(t, f, order.ID, "per-item-check", check, http.StatusOK)
	detail = mvpOrderDetail(t, f, order.ID)
	if detail.Status != "prepared" || detail.Items[1].PreparedQuantity != 3 || detail.PreparedQuantity != 5 {
		t.Fatalf("semua barang penuh harus siap: %+v", detail)
	}
	// Idempoten: kunci sama (replay) dan kunci baru dengan nilai sama.
	sendOrderAction(t, f, order.ID, "per-item-check", orders.OrderAction{
		Action: "set_item_prepared", ItemID: newItem.ID, Prepared: boolPointer(true),
		ExpectedRevision: detail.Revision - 1,
	}, http.StatusOK)
	preparedAction(t, f, order.ID, "per-item-check-again", check, http.StatusOK)
	if got := mvpOrderDetail(t, f, order.ID); got.Status != "prepared" || got.PreparedQuantity != 5 {
		t.Fatalf("centang ulang mengubah keadaan: %+v", got)
	}
	// Centang tidak menambah peristiwa notifikasi Web Push.
	f.count("SELECT COUNT(*) FROM notification_outbox", 2)

	// Lepas centang barang lama: pesanan belum siap lagi.
	preparedAction(t, f, order.ID, "per-item-uncheck", orders.OrderAction{
		Action: "set_item_prepared", ItemID: detail.Items[0].ID, Prepared: boolPointer(false),
	}, http.StatusOK)
	detail = mvpOrderDetail(t, f, order.ID)
	if detail.Status != "keep" || detail.Items[0].PreparedQuantity != 0 || detail.Items[1].PreparedQuantity != 3 {
		t.Fatalf("lepas centang harus per barang: %+v", detail)
	}
	preparedAction(t, f, order.ID, "per-item-recheck", orders.OrderAction{
		Action: "set_item_prepared", ItemID: detail.Items[0].ID, Prepared: boolPointer(true),
	}, http.StatusOK)

	// Ganti cara penerimaan tidak mengembalikan kesiapan.
	address := "Jl. Melati 10"
	fee := 10000
	preparedAction(t, f, order.ID, "per-item-channel", orders.OrderAction{
		Action: "edit_info", Channel: "courier", Address: &address, ShippingFee: &fee,
	}, http.StatusOK)
	detail = mvpOrderDetail(t, f, order.ID)
	if detail.Status != "prepared" || detail.PreparedQuantity != 5 {
		t.Fatalf("ganti penerimaan mengembalikan kesiapan: %+v", detail)
	}

	// Kurangi barang siap: kesiapan ikut turun sebatas jumlah baru,
	// sisa barang tetap siap penuh.
	preparedAction(t, f, order.ID, "per-item-reduce", orders.OrderAction{
		Action: "reduce_item", ItemID: detail.Items[1].ID, RemoveQuantity: 1,
	}, http.StatusOK)
	detail = mvpOrderDetail(t, f, order.ID)
	if detail.Status != "prepared" || detail.Items[1].Quantity != 2 || detail.Items[1].PreparedQuantity != 2 {
		t.Fatalf("kurangi barang siap salah: %+v", detail.Items)
	}

	// Nilai prepared wajib dikirim dan barang harus milik pesanan ini.
	preparedAction(t, f, order.ID, "per-item-missing-value", orders.OrderAction{
		Action: "set_item_prepared", ItemID: detail.Items[0].ID,
	}, http.StatusBadRequest)
	preparedAction(t, f, order.ID, "per-item-foreign", orders.OrderAction{
		Action: "set_item_prepared", ItemID: 99999, Prepared: boolPointer(true),
	}, http.StatusConflict)

	// Selesai terkunci untuk centang.
	total := detail.Subtotal + detail.ShippingFee
	preparedAction(t, f, order.ID, "per-item-pay", orders.OrderAction{
		Action: "pay", PaymentMethod: "cash", ConfirmedTotal: &total,
	}, http.StatusOK)
	preparedAction(t, f, order.ID, "per-item-complete", orders.OrderAction{Action: "complete"}, http.StatusOK)
	preparedAction(t, f, order.ID, "per-item-after-complete", orders.OrderAction{
		Action: "set_item_prepared", ItemID: detail.Items[0].ID, Prepared: boolPointer(false),
	}, http.StatusConflict)

	// Batal juga terkunci.
	cancelled := createMVPOrder(t, f, mvpOrderInput(customer.ID,
		orders.OrderSelection{VariantID: variant.ID, Quantity: 1},
	), "per-item-cancelled")
	cancelledDetail := mvpOrderDetail(t, f, cancelled.ID)
	preparedAction(t, f, cancelled.ID, "per-item-cancel", orders.OrderAction{Action: "cancel"}, http.StatusOK)
	preparedAction(t, f, cancelled.ID, "per-item-after-cancel", orders.OrderAction{
		Action: "set_item_prepared", ItemID: cancelledDetail.Items[0].ID, Prepared: boolPointer(true),
	}, http.StatusConflict)
}

// Pesanan belum siap tampil di atas pesanan siap dalam kelompok tanggal sama,
// walaupun pesanan siap lebih baru.
func TestPreparationListsPendingOrdersFirst(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":20}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Uji", Phone: "081234560011"})
	pending := createMVPOrder(t, f, mvpOrderInput(customer.ID,
		orders.OrderSelection{VariantID: variant.ID, Quantity: 1},
	), "pending-first-keep")
	ready := createMVPOrder(t, f, mvpOrderInput(customer.ID,
		orders.OrderSelection{VariantID: variant.ID, Quantity: 1},
	), "pending-first-ready")
	// Samakan jadwal agar hanya kesiapan yang membedakan urutan.
	if _, err := f.db.Exec("UPDATE orders SET fulfillment_at=(SELECT MAX(fulfillment_at) FROM orders)"); err != nil {
		t.Fatal(err)
	}
	preparedAction(t, f, ready.ID, "pending-first-prepare", orders.OrderAction{Action: "prepare"}, http.StatusOK)

	preparation := decodeInventoryResponse[orders.PreparationPage](t,
		f.json(http.MethodGet, "/api/orders/preparation", "", ""))
	if len(preparation.Orders) != 2 || preparation.Orders[0].ID != pending.ID ||
		preparation.Orders[1].ID != ready.ID {
		t.Fatalf("pesanan belum siap harus di atas: %+v", preparation.Orders)
	}
}
