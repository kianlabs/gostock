package server

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/notifications"
	"github.com/kianlabs/gostock/internal/orders"
)

func TestScheduleAwareOrderPaginationHasNoDuplicatesOrGaps(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"All Size","stock":80}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})

	now := time.Now().In(orders.WIB)
	today := time.Date(now.Year(), now.Month(), now.Day(), 23, 59, 0, 0, orders.WIB).Unix()
	tomorrow := today + 24*3600
	yesterday := today - 24*3600
	twoDaysAgo := today - 2*24*3600
	makeOrder := func(key string, schedule int64) int {
		t.Helper()
		input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1})
		input.FulfillmentAt = schedule
		return createMVPOrder(t, f, input, key).ID
	}
	overdue := makeOrder("page-overdue", tomorrow)
	unscheduled := makeOrder("page-unscheduled", tomorrow)
	todayOrder := makeOrder("page-today", today)
	tomorrowOrder := makeOrder("page-tomorrow", tomorrow)
	var history []int
	for i := 0; i < 32; i++ {
		history = append(history, makeOrder(fmt.Sprintf("page-history-%d", i), tomorrow))
	}
	if _, err := f.db.Exec("UPDATE orders SET fulfillment_at=? WHERE id=?", now.Add(-time.Hour).Unix(), overdue); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec("UPDATE orders SET fulfillment_at=0 WHERE id=?", unscheduled); err != nil {
		t.Fatal(err)
	}
	for i, id := range history {
		sched := yesterday
		if i%2 == 0 {
			sched = twoDaysAgo
		}
		if _, err := f.db.Exec("UPDATE orders SET status='completed',fulfillment_at=? WHERE id=?", sched, id); err != nil {
			t.Fatal(err)
		}
	}

	first := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders", "", ""))
	if len(first.Orders) != 30 {
		t.Fatalf("first page = %d orders, want 30", len(first.Orders))
	}
	visible := map[int]bool{}
	for _, order := range first.Orders {
		visible[order.ID] = true
	}
	for _, mustSee := range []int{overdue, unscheduled, todayOrder, tomorrowOrder} {
		if !visible[mustSee] {
			t.Fatalf("active priority order %d missing from first page", mustSee)
		}
	}

	seen := map[int]bool{}
	var got []int
	for page := first; ; {
		if fmt.Sprint(page.Groups) != fmt.Sprint(first.Groups) {
			t.Fatalf("group totals changed across pages: %+v vs %+v", page.Groups, first.Groups)
		}
		for _, order := range page.Orders {
			if seen[order.ID] {
				t.Fatalf("duplicate order %d across pages", order.ID)
			}
			seen[order.ID] = true
			got = append(got, order.ID)
		}
		if page.Next == "" {
			break
		}
		page = decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?before="+page.Next, "", ""))
	}
	if len(seen) != 36 {
		t.Fatalf("pagination visited %d orders, want 36 (got %v)", len(seen), got)
	}
	// Empat pesanan aktif harus selalu mendahului riwayat selesai.
	wantPrefix := []int{overdue, unscheduled, todayOrder, tomorrowOrder}
	for i, want := range wantPrefix {
		if got[i] != want {
			t.Fatalf("prefix[%d] = %d, want %d (got %v)", i, got[i], want, got[:6])
		}
	}

	// P2-1: paginasi status=overdue memakai waktu cursor (effectiveNow), bukan f.Now baru.
	cutoff := time.Date(now.Year(), now.Month(), now.Day(), 15, 0, 0, 0, orders.WIB).Unix()
	if _, err := f.db.Exec("UPDATE orders SET status='keep',keep_until=?,fulfillment_at=? WHERE id=?", cutoff-60, cutoff-60, overdue); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec("UPDATE orders SET status='keep',keep_until=?,fulfillment_at=? WHERE id=?", cutoff, cutoff+3600, todayOrder); err != nil {
		t.Fatal(err)
	}
	repo := orders.New(f.db, notifications.NewEphemeral(f.db))
	beforeCutoff, err := repo.List(t.Context(), orders.OrderFilter{Status: "overdue", Now: cutoff - 1})
	if err != nil {
		t.Fatal(err)
	}
	if len(beforeCutoff.Groups) != 1 || beforeCutoff.Groups[0].Count != 1 {
		t.Fatalf("before cutoff overdue groups = %+v, want 1", beforeCutoff.Groups)
	}
	// Kirim cursor dengan Now=cutoff-1 saat server Now sudah melewati cutoff: grup tidak boleh drift.
	cursorPinned := fmt.Sprintf("0.%d.%d.%d.0", cutoff-120, -999999, cutoff-1)
	pinnedPage, err := repo.List(t.Context(), orders.OrderFilter{Status: "overdue", Now: cutoff + 10, Cursor: cursorPinned})
	if err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(pinnedPage.Groups) != fmt.Sprint(beforeCutoff.Groups) {
		t.Fatalf("overdue pagination drifted across cutoff: %+v vs %+v", pinnedPage.Groups, beforeCutoff.Groups)
	}
}

func TestPreparationPaginationTotalsAndPendingFilter(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"All Size","stock":80}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})
	now := time.Now().In(orders.WIB)
	tomorrow := time.Date(now.Year(), now.Month(), now.Day(), 23, 59, 0, 0, orders.WIB).Unix() + 24*3600
	makeOrder := func(key string, schedule int64) int {
		t.Helper()
		input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1})
		input.FulfillmentAt = schedule
		return createMVPOrder(t, f, input, key).ID
	}
	overdue := makeOrder("prep-overdue", tomorrow)
	unscheduled := makeOrder("prep-unscheduled", tomorrow)
	var ids []int
	for i := 0; i < 23; i++ {
		ids = append(ids, makeOrder(fmt.Sprintf("prep-%d", i), tomorrow))
	}
	if _, err := f.db.Exec("UPDATE orders SET fulfillment_at=? WHERE id=?", now.Add(-time.Hour).Unix(), overdue); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Exec("UPDATE orders SET fulfillment_at=0 WHERE id=?", unscheduled); err != nil {
		t.Fatal(err)
	}
	for _, id := range ids[:3] {
		if _, err := f.db.Exec("UPDATE orders SET status='prepared' WHERE id=?", id); err != nil {
			t.Fatal(err)
		}
		if _, err := f.db.Exec("UPDATE order_items SET prepared_quantity=quantity WHERE order_id=?", id); err != nil {
			t.Fatal(err)
		}
	}

	first := decodeInventoryResponse[orders.PreparationPage](t, f.json(http.MethodGet, "/api/orders/preparation", "", ""))
	if first.TotalOrders != 25 || first.TotalPcs != 25 || first.PreparedOrders != 3 || first.PreparedPcs != 3 {
		t.Fatalf("full totals = %d/%d, prepared %d/%d; want 25/25 and 3/3", first.TotalOrders, first.TotalPcs, first.PreparedOrders, first.PreparedPcs)
	}
	if len(first.Orders) != 20 {
		t.Fatalf("first preparation page = %d orders, want 20", len(first.Orders))
	}
	visible := map[int]bool{}
	for _, order := range first.Orders {
		visible[order.ID] = true
	}
	if !visible[overdue] || !visible[unscheduled] {
		t.Fatalf("overdue %d or unscheduled %d missing from first preparation page", overdue, unscheduled)
	}
	seen := map[int]bool{}
	for page := first; ; {
		for _, group := range first.Groups {
			found := false
			for _, candidate := range page.Groups {
				if candidate == group {
					found = true
				}
			}
			if !found {
				t.Fatalf("preparation group totals changed across pages: %+v", group)
			}
		}
		for _, order := range page.Orders {
			if seen[order.ID] {
				t.Fatalf("duplicate preparation order %d", order.ID)
			}
			seen[order.ID] = true
		}
		if page.Next == "" {
			break
		}
		page = decodeInventoryResponse[orders.PreparationPage](t, f.json(http.MethodGet, "/api/orders/preparation?before="+page.Next, "", ""))
		if len(page.Orders) == 0 {
			break
		}
	}
	if len(seen) != 25 {
		t.Fatalf("preparation visited %d orders, want 25", len(seen))
	}

	pending := decodeInventoryResponse[orders.PreparationPage](t, f.json(http.MethodGet, "/api/orders/preparation?pending=1", "", ""))
	if pending.TotalOrders != 22 || pending.TotalPcs != 22 || pending.PreparedOrders != 0 {
		t.Fatalf("pending totals = %d/%d prepared %d; want 22/22 and 0", pending.TotalOrders, pending.TotalPcs, pending.PreparedOrders)
	}
	for _, order := range pending.Orders {
		if order.Status == "prepared" {
			t.Fatalf("prepared order leaked into pending filter: %d", order.ID)
		}
	}
}
