package server

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/orders"
)

func TestScheduleAwareOrderPaginationKeepsOverdueAndTodayFirst(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"All Size","stock":80}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})

	now := time.Now().In(orders.WIB)
	today := time.Date(now.Year(), now.Month(), now.Day(), 23, 59, 0, 0, orders.WIB).Unix()
	tomorrow := today + 24*3600
	makeOrder := func(key string, schedule int64) int {
		t.Helper()
		input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1})
		input.FulfillmentAt = schedule
		return createMVPOrder(t, f, input, key).ID
	}
	overdue := makeOrder("page-overdue", tomorrow)
	todayOrder := makeOrder("page-today", today)
	var history []int
	for i := 0; i < 34; i++ {
		history = append(history, makeOrder(fmt.Sprintf("page-history-%d", i), tomorrow))
	}
	if _, err := f.db.Exec("UPDATE orders SET fulfillment_at=? WHERE id=?", now.Add(-time.Hour).Unix(), overdue); err != nil {
		t.Fatal(err)
	}
	for _, id := range history {
		if _, err := f.db.Exec("UPDATE orders SET status='completed' WHERE id=?", id); err != nil {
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
	if !visible[overdue] || !visible[todayOrder] {
		t.Fatalf("overdue %d or today %d missing from first page: %v", overdue, todayOrder, visible)
	}

	seen := map[int]bool{}
	var pages []orders.OrderPage
	for page := first; ; {
		pages = append(pages, page)
		for _, order := range page.Orders {
			if seen[order.ID] {
				t.Fatalf("duplicate order %d across pages", order.ID)
			}
			seen[order.ID] = true
		}
		if page.Next == "" {
			break
		}
		page = decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?before="+page.Next, "", ""))
		if len(page.Orders) == 0 {
			break
		}
	}
	if len(seen) != 36 {
		t.Fatalf("pagination visited %d orders, want 36", len(seen))
	}
	for _, group := range first.Groups {
		for _, page := range pages {
			found := false
			for _, candidate := range page.Groups {
				if candidate == group {
					found = true
				}
			}
			if !found {
				t.Fatalf("group totals changed across pages: %+v missing", group)
			}
		}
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
