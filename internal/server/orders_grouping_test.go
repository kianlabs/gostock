package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/orders"
)

func TestOrderListSortsByRecordingDateNewestFirst(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"All Size","stock":20}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})

	now := time.Now().In(orders.WIB)
	midnight := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, orders.WIB).Unix()
	makeOrder := func(key string, quantity int) int {
		t.Helper()
		return createMVPOrder(t, f, mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: quantity}), key).ID
	}
	// Jadwal, status, dan pembayaran sengaja berlawanan dengan urutan catat:
	// tidak satu pun boleh mengubah urutan daftar.
	overdueOld := makeOrder("sort-overdue-old", 2)
	completed := makeOrder("sort-completed", 1)
	overdueNew := makeOrder("sort-overdue-new", 3)
	prepared := makeOrder("sort-prepared", 1)
	cancelled := makeOrder("sort-cancelled", 4)
	updates := []struct {
		id     int
		fields string
		args   []any
	}{
		{overdueOld, "created_at=?,status='keep',payment_status='unpaid',fulfillment_at=?,keep_until=?", []any{midnight - 60, midnight - 86400, now.Unix() - 3600}},
		{completed, "created_at=?,status='completed',payment_status='paid',fulfillment_at=?", []any{midnight + 60, midnight + 86400}},
		{overdueNew, "created_at=?,status='keep',payment_status='unpaid',fulfillment_at=?,keep_until=?", []any{midnight + 60, midnight - 86400, now.Unix() - 60}},
		{prepared, "created_at=?,status='prepared',payment_status='paid',fulfillment_at=?", []any{midnight + 7200, midnight + 2*86400}},
		{cancelled, "created_at=?,status='cancelled',payment_status='unpaid',fulfillment_at=?", []any{midnight - 86400 - 60, midnight}},
	}
	for _, update := range updates {
		args := append(append([]any{}, update.args...), update.id)
		if _, err := f.db.Exec(fmt.Sprintf("UPDATE orders SET %s WHERE id=?", update.fields), args...); err != nil {
			t.Fatal(err)
		}
	}

	list := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders", "", ""))
	// Sedetik yang sama: id lebih besar (dicatat belakangan) di atas.
	// Pesanan batal tidak tampil di daftar pencatatan bawaan.
	wantIDs := []int{prepared, overdueNew, completed, overdueOld}
	if len(list.Orders) != len(wantIDs) {
		t.Fatalf("orders = %d, want %d", len(list.Orders), len(wantIDs))
	}
	for i, want := range wantIDs {
		if list.Orders[i].ID != want {
			t.Fatalf("order[%d] = %d, want %d (all %+v)", i, list.Orders[i].ID, want, list.Orders)
		}
	}
	todayKey := "date:" + now.Format("2006-01-02")
	yesterdayKey := "date:" + now.AddDate(0, 0, -1).Format("2006-01-02")
	wantGroups := []orders.OrderGroup{
		{Key: todayKey, Count: 3, Quantity: 5},
		{Key: yesterdayKey, Count: 1, Quantity: 2},
	}
	if len(list.Groups) != len(wantGroups) {
		t.Fatalf("groups = %+v, want %+v", list.Groups, wantGroups)
	}
	for i, want := range wantGroups {
		if list.Groups[i] != want {
			t.Fatalf("group[%d] = %+v, want %+v", i, list.Groups[i], want)
		}
	}

	// Riwayat batal tetap bisa dibuka lewat filter eksplisit, detailnya utuh.
	cancelledList := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?status=cancelled", "", ""))
	if len(cancelledList.Orders) != 1 || cancelledList.Orders[0].ID != cancelled || len(cancelledList.Groups) != 1 || cancelledList.Groups[0].Count != 1 {
		t.Fatalf("cancelled filter = %+v groups %+v", cancelledList.Orders, cancelledList.Groups)
	}
	// Pencarian bawaan juga tidak memunculkan pesanan batal.
	search := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?q=Uji", "", ""))
	for _, order := range search.Orders {
		if order.Status == "cancelled" {
			t.Fatalf("search leaked cancelled order: %+v", search.Orders)
		}
	}
	// Filter overdue khusus: hanya yang lewat batas, tetap terbaru dahulu.
	overdue := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?status=overdue", "", ""))
	if len(overdue.Orders) != 2 || overdue.Orders[0].ID != overdueNew || overdue.Orders[1].ID != overdueOld {
		t.Fatalf("overdue filter = %+v", overdue.Orders)
	}
	// Pencarian dan filter lain tetap jalan di atas urutan yang sama.
	paid := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?q=Uji&payment=paid", "", ""))
	if len(paid.Orders) != 2 || paid.Orders[0].ID != prepared || paid.Orders[1].ID != completed {
		t.Fatalf("paid search = %+v", paid.Orders)
	}
	byDate := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?date="+now.AddDate(0, 0, -1).Format("2006-01-02"), "", ""))
	if len(byDate.Orders) != 1 || byDate.Orders[0].ID != overdueOld {
		t.Fatalf("date filter = %+v", byDate.Orders)
	}
	// Cursor lama format jadwal ditolak, bukan diam-diam salah halaman.
	requireInventoryStatus(t, f.json(http.MethodGet, "/api/orders?before=0.1.-1", "", ""), http.StatusBadRequest)
}

func TestOrderListsKeepOneSnapshotDuringWrites(t *testing.T) {
	path := filepath.Join(t.TempDir(), "orders.db")
	f, writer := openInventoryFixture(t, path), openInventoryFixture(t, path)
	v := f.createMotif(f.createModel(), `[{"size":"M","stock":3}]`).Variants[0]
	c := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	createMVPOrder(t, f, mvpOrderInput(c.ID, orders.OrderSelection{VariantID: v.ID, Quantity: 2}), "snapshot")
	stop := make(chan struct{})
	done := make(chan error, 1)
	started := make(chan struct{})
	go func() {
		for i := 0; ; i++ {
			_, err := writer.db.Exec("UPDATE orders SET status=CASE status WHEN 'keep' THEN 'prepared' ELSE 'keep' END, revision=revision+1")
			if i == 0 {
				close(started)
			}
			if err != nil {
				done <- err
				return
			}
			select {
			case <-stop:
				done <- nil
				return
			default:
			}
		}
	}()
	<-started
	defer func() {
		close(stop)
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()
	for _, url := range []string{"/api/orders?status=keep", "/api/orders/preparation?pending=1"} {
		t.Run(url, func(t *testing.T) {
			for range 60 {
				res := f.json(http.MethodGet, url, "", "")
				requireInventoryStatus(t, res, 200)
				var page struct {
					Orders []struct {
						ID     int
						Status string
					}
					Groups      []orders.OrderGroup
					TotalOrders *int   `json:"total_orders"`
					TotalPcs    *int64 `json:"total_pcs"`
				}
				if err := json.Unmarshal(res.Body.Bytes(), &page); err != nil {
					t.Fatal(err)
				}
				n := len(page.Orders)
				if n > 1 || len(page.Groups) != n || n == 1 && (page.Orders[0].Status != "keep" || page.Groups[0].Count != 1 || page.Groups[0].Quantity != 2) {
					t.Fatalf("inconsistent groups and orders: %+v", page)
				}
				if page.TotalOrders != nil && (*page.TotalOrders != n || page.TotalPcs == nil || *page.TotalPcs != int64(2*n)) {
					t.Fatalf("inconsistent totals: %+v", page)
				}
			}
		})
	}
}
