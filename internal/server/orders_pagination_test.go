package server

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/orders"
)

func TestOrderPaginationByRecordingTimeHasNoDuplicatesOrGaps(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"All Size","stock":80}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Uji", Phone: "081234567890"})

	now := time.Now().In(orders.WIB)
	tomorrow := time.Date(now.Year(), now.Month(), now.Day(), 23, 59, 0, 0, orders.WIB).Unix() + 24*3600
	var ids []int
	for i := 0; i < 36; i++ {
		input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 1})
		input.FulfillmentAt = tomorrow
		ids = append(ids, createMVPOrder(t, f, input, fmt.Sprintf("page-%d", i)).ID)
	}
	// Urutan catat dibalik dari urutan id dan status dicampur; beberapa
	// pesanan berbagi detik yang sama untuk menguji tie-breaker id.
	base := now.Unix()
	for i, id := range ids {
		created := base - int64(i/3)*60
		status := "keep"
		if i%3 == 0 {
			status = "completed"
		}
		if _, err := f.db.Exec("UPDATE orders SET created_at=?,status=? WHERE id=?", created, status, id); err != nil {
			t.Fatal(err)
		}
	}
	// Yang paling lama dicatat dibuat overdue: tidak boleh dipin ke atas.
	if _, err := f.db.Exec("UPDATE orders SET status='keep',keep_until=? WHERE id=?", base-3600, ids[35]); err != nil {
		t.Fatal(err)
	}

	var got []int
	var groups []orders.OrderGroup
	for cursor := ""; ; {
		url := "/api/orders"
		if cursor != "" {
			url += "?before=" + cursor
		}
		page := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, url, "", ""))
		if groups == nil {
			groups = page.Groups
			if len(page.Orders) != 30 {
				t.Fatalf("first page = %d orders, want 30", len(page.Orders))
			}
		} else if fmt.Sprint(page.Groups) != fmt.Sprint(groups) {
			t.Fatalf("group totals changed across pages: %+v vs %+v", page.Groups, groups)
		}
		for _, order := range page.Orders {
			got = append(got, order.ID)
		}
		if page.Next == "" {
			break
		}
		cursor = page.Next
	}
	// ids[0..2] sedetik: id terbesar dahulu, lalu kelompok detik berikutnya.
	var want []int
	for i := 0; i < len(ids); i += 3 {
		want = append(want, ids[i+2], ids[i+1], ids[i])
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("pagination order = %v, want %v", got, want)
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
