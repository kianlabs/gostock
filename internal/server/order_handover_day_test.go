package server

import (
	"net/http"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/notifications"
	"github.com/kianlabs/gostock/internal/orders"
)

func TestHandoverDayAfterKeepCutoff(t *testing.T) {
	for _, kind := range []string{"sinergi", "own", "mixed"} {
		t.Run(kind, func(t *testing.T) {
			e := newReportEnv(t, "Toko")
			repo := orders.New(e.f.db, notifications.NewEphemeral(e.f.db))
			const wed = "2026-12-30"
			const thu = "2026-12-31"
			now := time.Date(2026, 12, 30, 15, 12, 40, 0, orders.WIB)
			schedule := time.Date(2026, 12, 31, 15, 0, 0, 0, orders.WIB).Unix()
			clockAt(t, wed, 15, 12, 40)
			input := synergyOrder(e.customer)
			if kind != "own" {
				for _, name := range []string{"A", "B"} {
					input.SynergyItems = append(input.SynergyItems, orders.SynergyInput{
						StoreID: e.stores["Toko"].ID, ItemName: name, Quantity: 1,
						SharePrice: i64(85000), DeductionPerPcs: i64(10000),
					})
				}
			}
			if kind != "sinergi" {
				input.Items = []orders.OrderSelection{{VariantID: e.variantID, Quantity: 1}}
			}
			qty := int64(len(input.Items) + len(input.SynergyItems))
			receipt, err := repo.Create(t.Context(), input, database.Operation{Scope: "orders:create", Key: "create", Fingerprint: "create"}, now)
			if err != nil {
				t.Fatal(err)
			}
			id := receipt.ID
			checkActive := func(status string) {
				t.Helper()
				start := time.Date(2026, 12, 31, 0, 0, 0, 0, orders.WIB)
				page, err := repo.List(t.Context(), orders.OrderFilter{
					Now: now.Unix(), Status: status, DayStart: start.Unix(), DayEnd: start.AddDate(0, 0, 1).Unix(),
				})
				if err != nil || len(page.Groups) != 1 || page.Groups[0].Key != "date:"+thu || len(page.Orders) != 1 || page.Orders[0].FulfillmentAt != schedule {
					t.Fatalf("%s groups=%v err=%v", status, page.Groups, err)
				}
			}
			checkActive("keep")
			e.pay(t, id)
			for i, item := range mvpOrderDetail(t, e.f, id).SynergyItems {
				clockAt(t, wed, 15, 12, 45+i)
				e.pickup(t, item.ID)
			}
			detail := mvpOrderDetail(t, e.f, id)
			if detail.Status == "keep" {
				sendOrderAction(t, e.f, id, "prepare", orders.OrderAction{Action: "prepare", ExpectedRevision: detail.Revision}, http.StatusOK)
			}
			checkActive("prepared")
			preparation := func() orders.PreparationPage {
				return decodeInventoryResponse[orders.PreparationPage](t, e.f.json("GET", "/api/orders/preparation", "", ""))
			}
			if ready := preparation(); len(ready.Groups) != 1 || ready.Groups[0].Key != "date:"+thu {
				t.Fatalf("prepared groups=%v", ready.Groups)
			}
			clockAt(t, wed, 15, 12, 49)
			before := e.report(t, wed)
			action := orders.OrderAction{Action: "complete", ExpectedRevision: mvpOrderDetail(t, e.f, id).Revision}
			op := database.Operation{Scope: "orders:change", Key: "complete", Fingerprint: "complete"}
			_, err = repo.Change(t.Context(), id, action, op, now.Add(9*time.Second))
			if err != nil {
				t.Fatal(err)
			}
			if preparation().TotalOrders != 0 {
				t.Fatal("completed order still in preparation")
			}
			list := func(day string) orders.OrderPage {
				return decodeInventoryResponse[orders.OrderPage](t, e.f.json("GET", "/api/orders?status=completed&date="+day, "", ""))
			}
			page := list(wed)
			want := orders.OrderGroup{Key: "date:" + wed, Count: 1, Quantity: qty}
			if len(page.Groups) != 1 || page.Groups[0] != want || len(page.Orders) != 1 ||
				page.Orders[0].ID != id || len(list(thu).Orders) != 0 {
				t.Fatalf("completed groups=%v want Wednesday qty=%d", page.Groups, qty)
			}
			completed := mvpOrderDetail(t, e.f, id)
			if completed.HandedOverAt != now.Unix()+9 || page.Orders[0].HandedOverAt != completed.HandedOverAt || completed.FulfillmentAt != schedule || completed.KeepUntil != detail.KeepUntil {
				t.Fatal("waktu serah terima, jadwal, atau Keep tidak sesuai")
			}
			if kind != "own" {
				after := e.report(t, wed)
				if before.ReviewFingerprint != after.ReviewFingerprint || !hasLine(after, "Toko", "A", 1) || !hasLine(after, "Toko", "B", 1) || e.report(t, thu).Totals.Obligation != 0 {
					t.Fatal("rekap Sinergi bergeser")
				}
			}
		})
	}
}

// Reversed times and ties across both page boundaries exercise the cursor's time and ID.
func TestHandoverDayCursorAndLegacy(t *testing.T) {
	e := newReportEnv(t)
	start := time.Date(2026, 12, 30, 0, 0, 0, 0, orders.WIB).Unix()
	_, err := e.f.db.Exec(`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<65)
 INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at,revision)
 SELECT n,?,'Uji','','Mama','btc','completed','paid','cash',70000,0,0,?,?,?,1 FROM ids`, e.customer, start-1, start+86400, start+90000)
	if err != nil {
		t.Fatal(err)
	}
	// 63 has no history, 64 has an invalid timestamp, 65 has a revoked handover.
	_, err = e.f.db.Exec(`INSERT INTO order_events(order_id,kind,created_at)
 SELECT id,'complete',?+CASE WHEN id<=31 THEN 1 ELSE 0 END FROM orders WHERE id<=62 OR id=65`, start)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.f.db.Exec(`INSERT INTO order_events(order_id,kind,created_at) VALUES(64,'complete',0),(65,'undo_handover',?)`, start+2); err != nil {
		t.Fatal(err)
	}
	list := func(day, cursor string) orders.OrderPage {
		return decodeInventoryResponse[orders.OrderPage](t, e.f.json("GET", "/api/orders?date="+day+"&before="+cursor, "", ""))
	}
	cursor := ""
	seen := 0
	for pageNo := 1; pageNo <= 3; pageNo++ {
		page := list("2026-12-30", cursor)
		if len(page.Groups) != 1 || page.Groups[0].Count != 62 || page.Groups[0].Key != "date:2026-12-30" {
			t.Fatalf("page %d groups %v", pageNo, page.Groups)
		}
		for _, order := range page.Orders {
			want := 31 - seen
			if seen >= 31 {
				want = 62 - (seen - 31)
			}
			if order.ID != want {
				t.Fatalf("position %d got %d want %d", seen, order.ID, want)
			}
			seen++
		}
		cursor = page.Next
	}
	if seen != 62 || cursor != "" {
		t.Fatalf("seen=%d cursor=%q", seen, cursor)
	}
	legacy := list("2026-12-31", "")
	if len(legacy.Orders) != 3 {
		t.Fatalf("legacy groups %v", legacy.Groups)
	}
	for _, order := range legacy.Orders {
		if order.HandedOverAt != 0 || order.ID < 63 {
			t.Fatalf("unexpected handover for %d", order.ID)
		}
	}
}
