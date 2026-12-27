package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/notifications"
	"github.com/kianlabs/gostock/internal/orders"
)

func TestOrderListGroupsByFulfillmentDateWIBAndPreservesHistory(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"All Size","stock":30}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})

	// Tetapkan waktu referensi: Kamis 24 Des 2026 pukul 22.00 WIB.
	// Pesanan Keep yang dicatat Kamis untuk jadwal ambil/kirim Jumat harus masuk grup Jumat.
	now := time.Now().In(orders.WIB)
	todayMidnight := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, orders.WIB)
	todayEnd := time.Date(now.Year(), now.Month(), now.Day(), 23, 59, 0, 0, orders.WIB).Unix()
	tomorrowEnd := todayEnd + 24*3600
	dayAfterEnd := todayEnd + 2*24*3600
	yesterdayEnd := todayEnd - 24*3600
	twoDaysAgoEnd := todayEnd - 2*24*3600

	makeOrder := func(key string, quantity int, schedule int64) int {
		t.Helper()
		input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: quantity})
		input.FulfillmentAt = schedule
		return createMVPOrder(t, f, input, key).ID
	}

	// Kasus UAT utama: dicatat hari ini (Kamis), jadwal besok (Jumat).
	recordedTodayForTomorrow := makeOrder("uat-thu-for-fri", 2, tomorrowEnd)
	todayActive := makeOrder("group-today", 1, todayEnd)
	overdueActive := makeOrder("group-overdue", 3, tomorrowEnd)
	unscheduledActive := makeOrder("group-unscheduled", 1, tomorrowEnd)
	completedYesterday := makeOrder("group-completed-yest", 4, tomorrowEnd)
	completedOlder := makeOrder("group-completed-older", 1, tomorrowEnd)
	cancelledOrder := makeOrder("group-cancelled", 2, tomorrowEnd)

	origCreated := mvpOrderDetail(t, f, recordedTodayForTomorrow).CreatedAt
	origKeepUntil := mvpOrderDetail(t, f, recordedTodayForTomorrow).KeepUntil

	updates := []struct {
		id     int
		fields string
		args   []any
	}{
		{overdueActive, "status='keep',payment_status='unpaid',fulfillment_at=?,keep_until=?", []any{now.Add(-time.Hour).Unix(), now.Add(-30 * time.Minute).Unix()}},
		{unscheduledActive, "status='keep',payment_status='unpaid',fulfillment_at=0", nil},
		{completedYesterday, "status='completed',payment_status='paid',fulfillment_at=?,created_at=?", []any{yesterdayEnd, todayMidnight.Unix() - 3600}},
		{completedOlder, "status='completed',payment_status='paid',fulfillment_at=?,created_at=?", []any{twoDaysAgoEnd, todayMidnight.Unix() - 2*86400}},
		{cancelledOrder, "status='cancelled',payment_status='unpaid',fulfillment_at=?", []any{todayEnd}},
	}
	for _, update := range updates {
		args := append(append([]any{}, update.args...), update.id)
		if _, err := f.db.Exec(fmt.Sprintf("UPDATE orders SET %s WHERE id=?", update.fields), args...); err != nil {
			t.Fatal(err)
		}
	}

	list := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders", "", ""))
	todayKey := "date:" + now.Format("2006-01-02")
	tomorrowKey := "date:" + now.AddDate(0, 0, 1).Format("2006-01-02")
	yesterdayKey := "date:" + now.AddDate(0, 0, -1).Format("2006-01-02")
	twoDaysAgoKey := "date:" + now.AddDate(0, 0, -2).Format("2006-01-02")

	// Urutan grup selaras dengan scheduleRankSQL: overdue -> tanpa jadwal -> hari ini & mendatang ASC -> riwayat lampau DESC.
	// Pesanan dicatat hari ini untuk besok masuk grup besok (count 1, qty 2), BUKAN hari ini.
	wantGroups := []orders.OrderGroup{
		{Key: "overdue", Count: 1, Quantity: 3},
		{Key: "unscheduled", Count: 1, Quantity: 1},
		{Key: todayKey, Count: 1, Quantity: 1},
		{Key: tomorrowKey, Count: 1, Quantity: 2},
		{Key: yesterdayKey, Count: 1, Quantity: 4},
		{Key: twoDaysAgoKey, Count: 1, Quantity: 1},
	}
	if len(list.Groups) != len(wantGroups) {
		t.Fatalf("groups = %+v, want %+v", list.Groups, wantGroups)
	}
	for i, want := range wantGroups {
		if list.Groups[i] != want {
			t.Fatalf("group[%d] = %+v, want %+v (all %+v)", i, list.Groups[i], want, list.Groups)
		}
	}

	// Urutan pesanan mengikuti prioritas jadwal: overdue, unscheduled, hari ini, besok, selesai (terbaru dahulu).
	// Pesanan batal tidak muncul di daftar default.
	wantIDs := []int{overdueActive, unscheduledActive, todayActive, recordedTodayForTomorrow, completedYesterday, completedOlder}
	if len(list.Orders) != len(wantIDs) {
		t.Fatalf("orders = %d, want %d", len(list.Orders), len(wantIDs))
	}
	for i, want := range wantIDs {
		if list.Orders[i].ID != want {
			t.Fatalf("order[%d] = %d, want %d (all %+v)", i, list.Orders[i].ID, want, list.Orders)
		}
	}

	// Filter tanggal memakai fulfillment_at WIB: filter tanggal besok menemukan pesanan yang dicatat hari ini.
	byTomorrow := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?date="+now.AddDate(0, 0, 1).Format("2006-01-02"), "", ""))
	if len(byTomorrow.Orders) != 1 || byTomorrow.Orders[0].ID != recordedTodayForTomorrow ||
		len(byTomorrow.Groups) != 1 || byTomorrow.Groups[0].Key != tomorrowKey {
		t.Fatalf("tomorrow date filter = orders %+v groups %+v", byTomorrow.Orders, byTomorrow.Groups)
	}
	// Filter tanggal hari ini tidak boleh menarik pesanan berjadwal besok (walau dicatat hari ini).
	byToday := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?date="+now.Format("2006-01-02"), "", ""))
	for _, ord := range byToday.Orders {
		if ord.ID == recordedTodayForTomorrow {
			t.Fatalf("tomorrow-scheduled order leaked into today date filter: %+v", byToday.Orders)
		}
	}

	// Reschedule memindahkan pesanan dari grup besok ke grup lusa tanpa mengubah created_at; batas Keep ikut jadwal baru.
	detail := mvpOrderDetail(t, f, recordedTodayForTomorrow)
	sendOrderAction(t, f, recordedTodayForTomorrow, "reschedule-day-after", orders.OrderAction{
		Action: "edit_info", FulfillmentAt: &dayAfterEnd, ExpectedRevision: detail.Revision,
	}, http.StatusOK)
	afterResched := mvpOrderDetail(t, f, recordedTodayForTomorrow)
	wantKeep := time.Unix(origKeepUntil, 0).In(orders.WIB).AddDate(0, 0, 1).Unix()
	if afterResched.CreatedAt != origCreated || afterResched.KeepUntil != wantKeep || afterResched.KeepInitialUntil != wantKeep {
		t.Fatalf("reschedule created_at/keep_until: got %d/%d want %d/%d",
			afterResched.CreatedAt, afterResched.KeepUntil, origCreated, wantKeep)
	}
	dayAfterKey := "date:" + now.AddDate(0, 0, 2).Format("2006-01-02")
	reschedList := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?date="+now.AddDate(0, 0, 2).Format("2006-01-02"), "", ""))
	if len(reschedList.Orders) != 1 || reschedList.Orders[0].ID != recordedTodayForTomorrow ||
		len(reschedList.Groups) != 1 || reschedList.Groups[0].Key != dayAfterKey {
		t.Fatalf("after reschedule = orders %+v groups %+v", reschedList.Orders, reschedList.Groups)
	}

	// Riwayat batal tetap bisa dibuka lewat filter eksplisit.
	cancelledList := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?status=cancelled", "", ""))
	if len(cancelledList.Orders) != 1 || cancelledList.Orders[0].ID != cancelledOrder || len(cancelledList.Groups) != 1 || cancelledList.Groups[0].Count != 1 {
		t.Fatalf("cancelled filter = %+v groups %+v", cancelledList.Orders, cancelledList.Groups)
	}
	// Pencarian bawaan juga tidak memunculkan pesanan batal.
	search := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?q=Uji", "", ""))
	for _, order := range search.Orders {
		if order.Status == "cancelled" {
			t.Fatalf("search leaked cancelled order: %+v", search.Orders)
		}
	}
	// Filter overdue khusus (berdasarkan keep_until <= now) tetap bekerja.
	overdue := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?status=overdue", "", ""))
	if len(overdue.Orders) != 1 || overdue.Orders[0].ID != overdueActive {
		t.Fatalf("overdue filter = %+v", overdue.Orders)
	}
	// Picking list tetap berdasarkan jadwal dan tidak terpengaruh.
	prep := decodeInventoryResponse[orders.PreparationPage](t, f.json(http.MethodGet, "/api/orders/preparation", "", ""))
	if prep.TotalOrders != 4 || prep.TotalPcs != 7 {
		t.Fatalf("preparation totals = %d/%d, want 4/7", prep.TotalOrders, prep.TotalPcs)
	}
	// Cursor format lama (2-part created.id) ditolak dengan 400.
	requireInventoryStatus(t, f.json(http.MethodGet, "/api/orders?before=1766590000.1", "", ""), http.StatusBadRequest)
}

func TestKeepOrderRecordedThursdayAfterCutoffForFridayEntersFridayGroup(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"All Size","stock":10}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Mamah Uji", Phone: "081234567890"})

	thursdayNight := time.Date(2026, 12, 24, 22, 0, 0, 0, orders.WIB)
	fridaySchedule := time.Date(2026, 12, 25, 23, 59, 0, 0, orders.WIB).Unix()
	repo := orders.New(f.db, notifications.NewEphemeral(f.db))

	// Kasus 1: jadwal eksplisit Jumat, dicatat Kamis malam.
	inExplicit := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 2})
	inExplicit.FulfillmentAt = fridaySchedule
	r1, err := repo.Create(t.Context(), inExplicit, database.Operation{Scope: "orders:create", Key: "thu-fri-explicit", Fingerprint: "fp1"}, thursdayNight)
	if err != nil {
		t.Fatal(err)
	}
	// Kasus 2: jadwal kosong dicatat Kamis 22.00 WIB -> cutoff Keep Jumat 15.00 WIB -> fulfillment_at Jumat 15.00 WIB.
	inDefault := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1})
	inDefault.FulfillmentAt = 0
	r2, err := repo.Create(t.Context(), inDefault, database.Operation{Scope: "orders:create", Key: "thu-fri-default", Fingerprint: "fp2"}, thursdayNight)
	if err != nil {
		t.Fatal(err)
	}

	page, err := repo.List(t.Context(), orders.OrderFilter{Now: thursdayNight.Unix()})
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Groups) != 1 || page.Groups[0] != (orders.OrderGroup{Key: "date:2026-12-25", Count: 2, Quantity: 3}) {
		t.Fatalf("groups = %+v, want single Friday group date:2026-12-25 (2 orders, 3 pcs)", page.Groups)
	}
	if len(page.Orders) != 2 {
		t.Fatalf("orders = %d, want 2", len(page.Orders))
	}
	for _, ord := range page.Orders {
		if ord.CreatedAt != thursdayNight.Unix() {
			t.Fatalf("order %d created_at = %d, want Thursday %d", ord.ID, ord.CreatedAt, thursdayNight.Unix())
		}
		if ord.KeepUntil != time.Date(2026, 12, 25, 15, 0, 0, 0, orders.WIB).Unix() {
			t.Fatalf("order %d keep_until = %d, want Friday 15:00 WIB", ord.ID, ord.KeepUntil)
		}
	}
	// Urutan di grup Jumat: r2 (15:00) sebelum r1 (23:59).
	if page.Orders[0].ID != r2.ID || page.Orders[1].ID != r1.ID {
		t.Fatalf("friday order sequence = [%d,%d], want [%d,%d]", page.Orders[0].ID, page.Orders[1].ID, r2.ID, r1.ID)
	}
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
