package server

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/orders"
)

func TestOrderGroupsCoverAllFilteredOrdersAcrossPages(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"All Size","stock":20}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})

	now := time.Now().In(orders.WIB)
	today := time.Date(now.Year(), now.Month(), now.Day(), 23, 59, 0, 0, orders.WIB).Unix()
	tomorrow := today + 24*3600
	yesterday := today - 24*3600

	makeOrder := func(key string, quantity int, schedule int64) int {
		t.Helper()
		input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: quantity})
		input.FulfillmentAt = schedule
		return createMVPOrder(t, f, input, key).ID
	}
	overdue := makeOrder("group-overdue", 2, tomorrow)
	makeOrder("group-today", 1, today)
	makeOrder("group-tomorrow", 3, tomorrow)
	unscheduled := makeOrder("group-unscheduled", 1, tomorrow)
	finished := makeOrder("group-finished", 4, tomorrow)
	for _, change := range []struct {
		id    int
		field string
		value any
	}{
		{overdue, "fulfillment_at", now.Add(-time.Hour).Unix()},
		{unscheduled, "fulfillment_at", 0},
		{finished, "fulfillment_at", yesterday},
	} {
		if _, err := f.db.Exec(fmt.Sprintf("UPDATE orders SET %s=? WHERE id=?", change.field), change.value, change.id); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := f.db.Exec("UPDATE orders SET status='completed' WHERE id=?", finished); err != nil {
		t.Fatal(err)
	}

	list := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders", "", ""))
	groups := map[string]orders.OrderGroup{}
	for _, group := range list.Groups {
		groups[group.Key] = group
	}
	todayKey := "date:" + now.Format("2006-01-02")
	tomorrowKey := "date:" + now.AddDate(0, 0, 1).Format("2006-01-02")
	for key, want := range map[string][2]int{
		"overdue":     {1, 2},
		todayKey:      {1, 1},
		tomorrowKey:   {1, 3},
		"unscheduled": {1, 1},
	} {
		group := groups[key]
		if group.Count != want[0] || group.Quantity != int64(want[1]) {
			t.Fatalf("group %q = %+v, want count %d qty %d (all: %+v)", key, group, want[0], want[1], list.Groups)
		}
	}
	// Pesanan aktif terlambat tidak boleh dihitung lagi dalam grup tanggalnya.
	if group := groups[todayKey]; group.Count != 1 || group.Quantity != 1 {
		t.Fatalf("overdue order duplicated into today's group: %+v", group)
	}

	// Pergantian halaman tidak mengubah total grup.

	first := list.Orders[0]
	// Pesanan pertama terlambat. Pakai format cursor lama tanpa waktu server.
	cursor := fmt.Sprintf("0.%d.%d", first.FulfillmentAt, -first.ID)
	paged := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?before="+cursor, "", ""))
	if len(paged.Orders) >= len(list.Orders) {
		t.Fatalf("cursor did not narrow the page: %d -> %d", len(list.Orders), len(paged.Orders))
	}
	if len(paged.Groups) != len(list.Groups) {
		t.Fatalf("group totals changed with pagination: %+v vs %+v", paged.Groups, list.Groups)
	}
	for i := range list.Groups {
		if paged.Groups[i] != list.Groups[i] {
			t.Fatalf("group %q totals differ between pages: %+v vs %+v", list.Groups[i].Key, list.Groups[i], paged.Groups[i])
		}
	}

	filtered := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?status=active", "", ""))
	for _, group := range filtered.Groups {
		if group.Key == "date:"+now.AddDate(0, 0, -1).Format("2006-01-02") {
			t.Fatal("completed order leaked into active groups")
		}
	}

	preparation := decodeInventoryResponse[orders.PreparationPage](t, f.json(http.MethodGet, "/api/orders/preparation", "", ""))
	var preparedCount, preparedPieces int
	for _, group := range preparation.Groups {
		preparedCount += group.Count
		preparedPieces += int(group.Quantity)
	}
	if preparedCount != 4 || preparedPieces != 7 {
		t.Fatalf("preparation totals = %d orders / %d pcs, want 4 / 7: %+v", preparedCount, preparedPieces, preparation.Groups)
	}
}
