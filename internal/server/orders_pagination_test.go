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

func TestOrderGroupingSortingAndPaginationOver30MixedCategories(t *testing.T) {
	// REV07-SCH02: verifikasi >30 pesanan (66 non-batal across 3 halaman + 2 batal)
	// mencakup active (keep & prepared), completed, overdue, unscheduled, today, future.
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"All Size","stock":200}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji 66", Phone: "081299998888"})

	fixedNow := time.Date(2026, 12, 25, 16, 0, 0, 0, orders.WIB)
	nowUnix := fixedNow.Unix()
	todayEnd := time.Date(2026, 12, 25, 23, 59, 0, 0, orders.WIB).Unix()
	todayLate := time.Date(2026, 12, 25, 18, 0, 0, 0, orders.WIB).Unix()
	tomorrowEnd := time.Date(2026, 12, 26, 23, 59, 0, 0, orders.WIB).Unix()
	dayAfterEnd := time.Date(2026, 12, 27, 23, 59, 0, 0, orders.WIB).Unix()
	overdueOld := time.Date(2026, 12, 24, 15, 0, 0, 0, orders.WIB).Unix()
	overdueRecent := time.Date(2026, 12, 25, 15, 0, 0, 0, orders.WIB).Unix()
	yesterdayEnd := time.Date(2026, 12, 24, 23, 59, 0, 0, orders.WIB).Unix()
	twoDaysAgoEnd := time.Date(2026, 12, 23, 23, 59, 0, 0, orders.WIB).Unix()

	realNow := time.Now().In(orders.WIB)
	seedFuture := time.Date(realNow.Year(), realNow.Month(), realNow.Day()+3, 23, 59, 0, 0, orders.WIB).Unix()
	seq := 0
	type seeded struct {
		id          int
		status      string
		fulfillment int64
		qty         int
	}
	var all []seeded
	add := func(status string, fulfillment int64, qty int) {
		t.Helper()
		seq++
		input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: qty})
		input.FulfillmentAt = seedFuture
		created := createMVPOrder(t, f, input, fmt.Sprintf("rev07-sch02-%d", seq))
		if _, err := f.db.Exec("UPDATE orders SET status=?,fulfillment_at=? WHERE id=?", status, fulfillment, created.ID); err != nil {
			t.Fatal(err)
		}
		all = append(all, seeded{id: created.ID, status: status, fulfillment: fulfillment, qty: qty})
	}

	// 6 active overdue (keep & prepared, 2 timestamps)
	for i := 0; i < 3; i++ {
		add("keep", overdueOld, 1)
		add("prepared", overdueRecent, 2)
	}
	// 5 active unscheduled (keep & prepared)
	for i := 0; i < 3; i++ {
		add("keep", 0, 1)
	}
	for i := 0; i < 2; i++ {
		add("prepared", 0, 2)
	}
	// 10 active today (2 timestamps)
	for i := 0; i < 5; i++ {
		add("keep", todayLate, 1)
		add("prepared", todayEnd, 1)
	}
	// 14 active future (tomorrow + day after)
	for i := 0; i < 8; i++ {
		add("keep", tomorrowEnd, 1)
	}
	for i := 0; i < 6; i++ {
		add("prepared", dayAfterEnd, 2)
	}
	// 31 completed across future, today, yesterday, 2 days ago, and unscheduled
	for i := 0; i < 4; i++ {
		add("completed", tomorrowEnd, 1)
		add("completed", todayEnd, 1)
	}
	for i := 0; i < 10; i++ {
		add("completed", yesterdayEnd, 1)
		add("completed", twoDaysAgoEnd, 1)
	}
	for i := 0; i < 3; i++ {
		add("completed", 0, 1)
	}
	// 2 cancelled (must be excluded from default list, present in status=cancelled)
	add("cancelled", todayEnd, 1)
	add("cancelled", tomorrowEnd, 1)

	repo := orders.New(f.db, notifications.NewEphemeral(f.db))
	walk := func(filter orders.OrderFilter) ([]orders.Order, []orders.OrderGroup, []int) {
		t.Helper()
		first, err := repo.List(t.Context(), filter)
		if err != nil {
			t.Fatalf("list first page (%+v): %v", filter, err)
		}
		seen := map[int]bool{}
		var collected []orders.Order
		var pageSizes []int
		for page := first; ; {
			if fmt.Sprint(page.Groups) != fmt.Sprint(first.Groups) {
				t.Fatalf("groups changed across pages: %+v vs %+v", page.Groups, first.Groups)
			}
			if page.ServerNow != first.ServerNow {
				t.Fatalf("server_now drifted across pages: %d vs %d", page.ServerNow, first.ServerNow)
			}
			pageSizes = append(pageSizes, len(page.Orders))
			for _, o := range page.Orders {
				if seen[o.ID] {
					t.Fatalf("duplicate order #%d across pages (filter=%+v)", o.ID, filter)
				}
				seen[o.ID] = true
				collected = append(collected, o)
			}
			if page.Next == "" {
				break
			}
			nextFilter := filter
			nextFilter.Cursor = page.Next
			// Simulasikan waktu server bergeser melewati tengah malam saat paginasi berjalan.
			nextFilter.Now = filter.Now + 10*3600
			page, err = repo.List(t.Context(), nextFilter)
			if err != nil {
				t.Fatalf("list next page (%+v): %v", nextFilter, err)
			}
		}
		return collected, first.Groups, pageSizes
	}

	gotAll, groups, pageSizes := walk(orders.OrderFilter{Now: nowUnix})
	if len(gotAll) != 66 {
		t.Fatalf("default list visited %d orders, want 66 (pageSizes=%v)", len(gotAll), pageSizes)
	}
	if fmt.Sprint(pageSizes) != "[30 30 6]" {
		t.Fatalf("pageSizes = %v, want [30 30 6]", pageSizes)
	}

	// Verifikasi urutan grup: overdue -> unscheduled -> today -> tomorrow -> +2d -> yesterday -> -2d.
	wantGroupOrder := []string{
		"overdue", "unscheduled",
		"date:2026-12-25", "date:2026-12-26", "date:2026-12-27",
		"date:2026-12-24", "date:2026-12-23",
	}
	if len(groups) != len(wantGroupOrder) {
		t.Fatalf("groups len = %d (%+v), want %d", len(groups), groups, len(wantGroupOrder))
	}
	for i, key := range wantGroupOrder {
		if groups[i].Key != key {
			t.Fatalf("groups[%d].Key = %q, want %q (all=%+v)", i, groups[i].Key, key, groups)
		}
	}

	// Verifikasi jumlah pesanan & pcs tiap grup cocok 100% dengan baris yang terpaginasi,
	// dan urutan rank/sort/id monoton tanpa kebocoran cancelled.
	groupCounts := map[string]int{}
	groupQty := map[string]int64{}
	dayStart := time.Date(2026, 12, 25, 0, 0, 0, 0, orders.WIB).Unix()
	dayEnd := dayStart + 24*3600
	rankOf := func(o orders.Order) (int, int64) {
		if o.Status != "keep" && o.Status != "prepared" {
			return 4, -o.FulfillmentAt
		}
		if o.FulfillmentAt > 0 && o.FulfillmentAt < nowUnix {
			return 0, o.FulfillmentAt
		}
		if o.FulfillmentAt == 0 {
			return 1, 0
		}
		if o.FulfillmentAt >= dayStart && o.FulfillmentAt < dayEnd {
			return 2, o.FulfillmentAt
		}
		return 3, o.FulfillmentAt
	}
	for i, o := range gotAll {
		if o.Status == "cancelled" {
			t.Fatalf("cancelled order #%d leaked into default list", o.ID)
		}
		if i > 0 {
			prevRank, prevSort := rankOf(gotAll[i-1])
			curRank, curSort := rankOf(o)
			if curRank < prevRank || (curRank == prevRank && curSort < prevSort) ||
				(curRank == prevRank && curSort == prevSort && -o.ID <= -gotAll[i-1].ID) {
				t.Fatalf("order sort regression at index %d: prev=#%d(rank=%d,sort=%d) cur=#%d(rank=%d,sort=%d)",
					i, gotAll[i-1].ID, prevRank, prevSort, o.ID, curRank, curSort)
			}
		}
		var key string
		if (o.Status == "keep" || o.Status == "prepared") && o.FulfillmentAt > 0 && o.FulfillmentAt < nowUnix {
			key = "overdue"
		} else if o.FulfillmentAt == 0 {
			key = "unscheduled"
		} else {
			key = "date:" + time.Unix(o.FulfillmentAt, 0).In(orders.WIB).Format("2006-01-02")
		}
		groupCounts[key]++
		groupQty[key] += o.Quantity
	}
	var totalCount int
	var totalQty int64
	for _, g := range groups {
		if g.Count != groupCounts[g.Key] || g.Quantity != groupQty[g.Key] {
			t.Fatalf("group %s mismatch: header=(%d,%d) vs rows=(%d,%d)",
				g.Key, g.Count, g.Quantity, groupCounts[g.Key], groupQty[g.Key])
		}
		totalCount += g.Count
		totalQty += g.Quantity
	}
	if totalCount != 66 {
		t.Fatalf("sum(group.Count) = %d, want 66", totalCount)
	}
	if totalQty != 77 {
		t.Fatalf("sum(group.Quantity) = %d, want 77", totalQty)
	}

	// Verifikasi filter active (35 -> 2 halaman), completed (31 -> 2 halaman), cancelled (2), dan date=tomorrow (12).
	activeRows, _, activePages := walk(orders.OrderFilter{Status: "active", Now: nowUnix})
	if len(activeRows) != 35 || fmt.Sprint(activePages) != "[30 5]" {
		t.Fatalf("active filter = %d rows (%v), want 35 [30 5]", len(activeRows), activePages)
	}
	completedRows, _, completedPages := walk(orders.OrderFilter{Status: "completed", Now: nowUnix})
	if len(completedRows) != 31 || fmt.Sprint(completedPages) != "[30 1]" {
		t.Fatalf("completed filter = %d rows (%v), want 31 [30 1]", len(completedRows), completedPages)
	}
	// Completed tanpa jadwal (fulfillment_at=0) harus di posisi paling akhir pada Rank 4.
	for i := len(completedRows) - 3; i < len(completedRows); i++ {
		if completedRows[i].FulfillmentAt != 0 {
			t.Fatalf("completed unscheduled order not at tail: index %d has fulfillment_at=%d", i, completedRows[i].FulfillmentAt)
		}
	}
	cancelledRows, _, _ := walk(orders.OrderFilter{Status: "cancelled", Now: nowUnix})
	if len(cancelledRows) != 2 {
		t.Fatalf("cancelled filter = %d rows, want 2", len(cancelledRows))
	}
	tomorrowStart := time.Date(2026, 12, 26, 0, 0, 0, 0, orders.WIB).Unix()
	tomorrowRows, _, _ := walk(orders.OrderFilter{DayStart: tomorrowStart, DayEnd: tomorrowStart + 24*3600, Now: nowUnix})
	if len(tomorrowRows) != 12 {
		t.Fatalf("date=2026-12-26 filter = %d rows, want 12 (8 active + 4 completed)", len(tomorrowRows))
	}
}
