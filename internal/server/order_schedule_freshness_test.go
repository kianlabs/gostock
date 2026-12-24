package server

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/notifications"
	"github.com/kianlabs/gostock/internal/orders"
)

func TestOrderGroupStaysRecordingDateAcrossWIBMidnight(t *testing.T) {
	f := newInventoryFixture(t)
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	beforeMidnight := time.Date(2026, 12, 31, 23, 59, 0, 0, orders.WIB)
	afterMidnight := beforeMidnight.Add(time.Minute)
	if _, err := f.db.Exec(`INSERT INTO products(id,name,price) VALUES(1,'Uji',70000);
		INSERT INTO motifs(id,product_id,name,image_url) VALUES(1,1,'Motif 001','');
		INSERT INTO variants(id,motif_id,size,price,stock,reserved) VALUES(1,1,'M',70000,5,0);`); err != nil {
		t.Fatal(err)
	}
	_, err := f.db.Exec(`INSERT INTO orders
		(id,customer_id,customer_name,customer_phone,owner,channel,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at,revision)
		VALUES(1,?,'Uji','6281234567890','Mama','btc','keep','unpaid','cash',70000,?,?,?,?,?,1)`,
		customer.ID, beforeMidnight.Add(time.Hour).Unix(), beforeMidnight.Add(time.Hour).Unix(), beforeMidnight.Add(-time.Hour).Unix(),
		beforeMidnight.Unix(), beforeMidnight.Unix())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec(`INSERT INTO order_items(order_id,variant_id,model_name,motif_name,size,quantity,unit_price)
		VALUES(1,1,'Uji','Motif 001','M',2,70000)`); err != nil {
		t.Fatal(err)
	}
	repo := orders.New(f.db, notifications.NewEphemeral(f.db))
	beforePage, err := repo.List(context.Background(), orders.OrderFilter{Now: beforeMidnight.Unix()})
	if err != nil {
		t.Fatal(err)
	}
	afterPage, err := repo.List(context.Background(), orders.OrderFilter{Now: afterMidnight.Unix()})
	if err != nil {
		t.Fatal(err)
	}
	beforeKey := "date:" + beforeMidnight.Format("2006-01-02")
	if len(beforePage.Groups) != 1 || beforePage.Groups[0].Key != beforeKey {
		t.Fatalf("before midnight groups = %+v, want %q", beforePage.Groups, beforeKey)
	}
	// Grup tidak berubah karena jadwal lewat; overdue hanya filter khusus.
	if len(afterPage.Groups) != 1 || afterPage.Groups[0].Key != beforeKey {
		t.Fatalf("after midnight groups = %+v, want %q", afterPage.Groups, beforeKey)
	}
	if afterPage.Groups[0].Quantity != 2 {
		t.Fatalf("group total = %d, want 2", afterPage.Groups[0].Quantity)
	}
	overduePage, err := repo.List(context.Background(), orders.OrderFilter{Status: "overdue", Now: beforeMidnight.Add(2 * time.Hour).Unix()})
	if err != nil || len(overduePage.Orders) != 1 {
		t.Fatalf("overdue filter = %+v, %v", overduePage.Orders, err)
	}
}

func TestOverdueOrderCanStillEditOtherFields(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"All Size","stock":5}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	tomorrow := time.Now().In(orders.WIB).AddDate(0, 0, 1).Unix()
	input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1})
	input.FulfillmentAt = tomorrow
	order := createMVPOrder(t, f, input, "fresh-overdue")
	past := time.Now().Add(-time.Hour).Unix()
	if _, err := f.db.Exec("UPDATE orders SET fulfillment_at=? WHERE id=?", past, order.ID); err != nil {
		t.Fatal(err)
	}
	detail := mvpOrderDetail(t, f, order.ID)
	sendOrderAction(t, f, order.ID, "overdue-note", orders.OrderAction{
		Action: "edit_info", Notes: new("catatan baru"), ExpectedRevision: detail.Revision,
	}, http.StatusOK)
	anotherExpired := past - 60
	sendOrderAction(t, f, order.ID, "overdue-expired", orders.OrderAction{
		Action: "edit_info", FulfillmentAt: &anotherExpired, ExpectedRevision: detail.Revision + 1,
	}, http.StatusBadRequest)
	sendOrderAction(t, f, order.ID, "overdue-reschedule", orders.OrderAction{
		Action: "edit_info", FulfillmentAt: new(tomorrow), ExpectedRevision: detail.Revision + 1,
	}, http.StatusOK)
	if got := mvpOrderDetail(t, f, order.ID); got.FulfillmentAt != tomorrow {
		t.Fatal(fmt.Sprintf("reschedule = %d, want %d", got.FulfillmentAt, tomorrow))
	}
}

func TestCommittedOrderRetryReplaysAfterMidnightWithoutDuplicate(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"All Size","stock":5}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	beforeMidnight := time.Date(2026, 12, 31, 23, 59, 50, 0, orders.WIB)
	afterMidnight := beforeMidnight.Add(20 * time.Second)
	input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 2})
	input.FulfillmentAt = time.Date(2026, 12, 31, 23, 59, 0, 0, orders.WIB).Unix()
	repo := orders.New(f.db, notifications.NewEphemeral(f.db))
	op := database.Operation{Scope: "orders:create", Key: "retry-after-midnight", Fingerprint: "same-body"}
	first, err := repo.Create(t.Context(), input, op, beforeMidnight)
	if err != nil {
		t.Fatal(err)
	}
	// Setelah hari WIB berganti, replay harus mengembalikan pesanan lama tanpa validasi ulang atau duplikasi.
	replay, err := repo.Create(t.Context(), input, op, afterMidnight)
	if err != nil || replay != first {
		t.Fatalf("replay = %+v err %v, want %+v", replay, err, first)
	}
	var orders, reserved int
	if err := f.db.QueryRow(`SELECT COUNT(*) FROM orders`).Scan(&orders); err != nil {
		t.Fatal(err)
	}
	if err := f.db.QueryRow(`SELECT reserved FROM variants WHERE id=?`, variant.ID).Scan(&reserved); err != nil {
		t.Fatal(err)
	}
	if orders != 1 || reserved != 2 {
		t.Fatalf("orders=%d reserved=%d, want 1 and 2 (no duplicate, no oversell)", orders, reserved)
	}
	// Jika belum tersimpan, jadwal kedaluwarsa ditolak agar formulir terbuka kembali.
	fresh := database.Operation{Scope: "orders:create", Key: "never-committed", Fingerprint: "same-body"}
	if _, err := repo.Create(t.Context(), input, fresh, afterMidnight); err == nil {
		t.Fatal("uncommitted expired schedule was accepted")
	}
	if err := f.db.QueryRow(`SELECT COUNT(*) FROM orders`).Scan(&orders); err != nil || orders != 1 {
		t.Fatalf("orders after rejection = %d err %v, want 1", orders, err)
	}
}
