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

func TestOrderGroupMovesToOverdueAcrossWIBMidnight(t *testing.T) {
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
	if beforePage.RefreshAt != beforeMidnight.Unix()+1 || afterPage.RefreshAt != 0 {
		t.Fatalf("refresh jadwal = %d, sesudah = %d", beforePage.RefreshAt, afterPage.RefreshAt)
	}
	beforeKey := "date:" + beforeMidnight.Format("2006-01-02")
	if len(beforePage.Groups) != 1 || beforePage.Groups[0].Key != beforeKey {
		t.Fatalf("before midnight groups = %+v, want %q", beforePage.Groups, beforeKey)
	}
	// Pesanan aktif yang melewati jadwal ambil atau kirim masuk grup terlambat.
	if len(afterPage.Groups) != 1 || afterPage.Groups[0].Key != "overdue" {
		t.Fatalf("after midnight groups = %+v, want overdue", afterPage.Groups)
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

// Jadwal yang dipilih per tanggal berakhir 23.59, sedangkan batas Keep pukul 15.00.
// Setelah 15.00 pesanan itu harus pindah ke grup terlambat, termasuk di halaman berikutnya.
func TestKeepPastDeadlineLeavesItsDayGroup(t *testing.T) {
	f := newInventoryFixture(t)
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	cutoff := time.Date(2026, 12, 28, 15, 0, 0, 0, orders.WIB)
	dayEnd := time.Date(2026, 12, 28, 23, 59, 0, 0, orders.WIB)
	// Nomor ganjil lewat batas pukul 15.00, genap sudah Pending sampai besok.
	for id := 1; id <= 70; id++ {
		keep := cutoff
		if id%2 == 0 {
			keep = cutoff.AddDate(0, 0, 1)
		}
		if _, err := f.db.Exec(`INSERT INTO orders
			(id,customer_id,customer_name,customer_phone,owner,channel,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at,revision)
			VALUES(?,?,'Uji','6281234567890','Mama','btc','keep','unpaid','cash',70000,?,?,?,?,?,1)`,
			id, customer.ID, keep.Unix(), cutoff.Unix(), cutoff.Add(-5*time.Hour).Unix(), dayEnd.Unix(), cutoff.Unix()); err != nil {
			t.Fatal(err)
		}
	}
	// Barang Sinergi memberi jumlah pcs agar pesanan tidak dianggap tinggal refund.
	if _, err := f.db.Exec(`INSERT INTO partner_stores(id,name,created_at,updated_at) VALUES(1,'Toko',1,1);
		INSERT INTO synergy_items(order_id,store_id,store_name,item_name,quantity,share_price,created_at,updated_at)
		SELECT id,1,'Toko','Barang',1,70000,1,1 FROM orders`); err != nil {
		t.Fatal(err)
	}
	repo := orders.New(f.db, notifications.NewEphemeral(f.db))
	before, err := repo.List(t.Context(), orders.OrderFilter{Now: cutoff.Unix() - 1})
	if err != nil || len(before.Groups) != 1 || before.Groups[0].Key != "date:2026-12-28" {
		t.Fatalf("before cutoff groups = %+v, %v", before.Groups, err)
	}
	if before.RefreshAt != cutoff.Unix() {
		t.Fatalf("refresh Keep = %d", before.RefreshAt)
	}
	for status, at := range map[string]int64{"overdue": cutoff.Unix(), "expiring": cutoff.Unix() - 7200} {
		empty, err := repo.List(t.Context(), orders.OrderFilter{Now: at - 1, Status: status})
		if err != nil || len(empty.Orders) != 0 || empty.RefreshAt != at {
			t.Fatalf("refresh %s = %d, err = %v", status, empty.RefreshAt, err)
		}
	}
	filter := orders.OrderFilter{Now: cutoff.Unix()}
	seen := map[int]bool{}
	var got []int
	for {
		page, err := repo.List(t.Context(), filter)
		if err != nil {
			t.Fatal(err)
		}
		if len(page.Groups) != 2 || page.Groups[0] != (orders.OrderGroup{Key: "overdue", Count: 35, Quantity: 35}) ||
			page.Groups[1] != (orders.OrderGroup{Key: "date:2026-12-28", Count: 35, Quantity: 35}) {
			t.Fatalf("after cutoff groups = %+v", page.Groups)
		}
		for _, order := range page.Orders {
			if seen[order.ID] {
				t.Fatalf("order #%d repeated across pages", order.ID)
			}
			seen[order.ID] = true
			got = append(got, order.ID)
		}
		if page.Next == "" {
			break
		}
		filter.Cursor = page.Next
	}
	if len(got) != 70 {
		t.Fatalf("visited %d orders, want 70", len(got))
	}
	for i, id := range got {
		if (id%2 == 1) != (i < 35) {
			t.Fatalf("overdue orders must come first, got %v", got)
		}
	}
}
