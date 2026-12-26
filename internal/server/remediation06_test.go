package server

import (
	"fmt"
	"net/http"
	"path/filepath"
	"testing"

	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/synergy"
)

// SELF04-FIN01 legacy: migrations 013 and 014 may contain empty parents
// whose shipping refund was already recorded, but whose status remained keep.
// Versioned data repair must also work for an already-applied 014 database.
func TestRemediation06LegacyZeroNetRefundOnlyMigration(t *testing.T) {
	for _, version := range []int{13, 14} {
		t.Run(fmt.Sprintf("schema_%03d", version), func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "legacy.db")
			db, err := database.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { db.Close() })
			for i := 0; i < version; i++ {
				if _, err := db.Exec(database.Migrations[i]); err != nil {
					t.Fatalf("migration %d: %v", i+1, err)
				}
			}
			if _, err := db.Exec(fmt.Sprintf("PRAGMA user_version=%d", version)); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec(`
INSERT INTO customers(id,name,phone) VALUES(1,'Synthetic','6281234567890');
UPDATE payment_accounts SET label='Existing edited bank',holder_name='Synthetic holder' WHERE id=2;
INSERT INTO partner_stores(id,name,created_at,updated_at) VALUES(1,'Synthetic Store',1,1);
INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at,revision) VALUES
 (1,1,'Synthetic','6281234567890','Mama','courier',10000,'keep','unpaid','cash',0,2000,2000,1000,0,1300,4),
 (2,1,'Synthetic','6281234567890','Mama','courier',10000,'prepared','unpaid','cash',0,2000,2000,1000,0,1300,2),
 (3,1,'Synthetic','6281234567890','Mama','courier',10000,'keep','unpaid','cash',0,2000,2000,1000,0,1300,3),
 (4,1,'Synthetic','6281234567890','Mama','btc',0,'completed','refunded','cash',0,2000,2000,1000,0,1300,4),
 (5,1,'Synthetic','6281234567890','Mama','btc',0,'keep','unpaid','cash',0,2000,2000,1000,0,1300,1),
 (6,1,'Synthetic','6281234567890','Mama','btc',0,'cancelled','refunded','cash',0,2000,2000,1000,0,1300,5);
INSERT INTO synergy_items(id,order_id,store_id,store_name,item_name,quantity,share_price,deduction_per_pcs,fulfillment_status,physical_status,settlement_status,created_at,updated_at) VALUES
 (1,1,1,'Synthetic Store','Cancelled picked up',1,90000,10000,'cancelled','picked_up_for_return','unsettled',1000,1200),
 (2,2,1,'Synthetic Store','Cancelled reserved',1,90000,10000,'cancelled','awaiting_return_pickup','unsettled',1000,1200),
 (3,3,1,'Synthetic Store','Cancelled partial refund',1,90000,10000,'cancelled','returned_to_store','unsettled',1000,1200),
 (4,4,1,'Synthetic Store','Completed returned',1,90000,10000,'returned','returned_to_store','unsettled',1000,1200),
 (5,5,1,'Synthetic Store','Unknown price active',1,NULL,NULL,'keep','at_store','unsettled',1000,1200),
 (6,6,1,'Synthetic Store','Already cancelled',1,90000,10000,'cancelled','returned_to_store','unsettled',1000,1200);
INSERT INTO order_payments(order_id,kind,amount,account_id,account_label,method,reason,reference,created_at) VALUES
 (1,'payment',100000,1,'Kas tunai','cash','','p1',1000),
 (1,'refund',90000,1,'Kas tunai','cash','Cancelled item','r1',1100),
 (1,'refund',10000,1,'Kas tunai','cash','Cancelled shipping','r2',1200),
 (3,'payment',100000,1,'Kas tunai','cash','','p3',1000),
 (3,'refund',90000,1,'Kas tunai','cash','Cancelled item','r3',1100),
 (3,'refund',5000,1,'Kas tunai','cash','Partial shipping','r4',1200),
 (4,'payment',90000,1,'Kas tunai','cash','','p4',1000),
 (4,'refund',90000,1,'Kas tunai','cash','Completed return','r5',1100),
 (6,'payment',90000,1,'Kas tunai','cash','','p6',1000),
 (6,'refund',90000,1,'Kas tunai','cash','Cancelled','r6',1100);
INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,note,source_kind,source_id,source_key,is_historical,created_at)
  SELECT CASE WHEN kind='payment' THEN 'in' ELSE 'out' END,
  CASE WHEN kind='payment' THEN 'customer_payment' ELSE 'customer_refund' END,
  amount,account_id,account_label,method,created_at,reason,'order_payment',id,'order_payment:'||id,is_historical,created_at FROM order_payments;
INSERT INTO order_events(order_id,kind,detail,created_at) VALUES(1,'refund','Existing refund history',1200);
`); err != nil {
				t.Fatal(err)
			}
			// Compare complete source rows, not just counts or totals.
			snapshot := func(query string) string {
				t.Helper()
				var text string
				if err := db.QueryRow(query).Scan(&text); err != nil {
					t.Fatal(err)
				}
				return text
			}
			queries := []string{
				"SELECT json_group_array(json_array(id,order_id,kind,amount,account_id,account_label,method,reason,reference,is_historical,created_at)) FROM order_payments ORDER BY id",
				"SELECT json_group_array(json_array(id,direction,category,amount,account_id,account_label,method,occurred_at,source_kind,source_id,source_key,created_at)) FROM finance_entries ORDER BY id",
				"SELECT json_group_array(json_array(id,order_id,quantity,share_price,deduction_per_pcs,fulfillment_status,physical_status,settlement_status)) FROM synergy_items ORDER BY id",
				"SELECT json_group_array(json_array(id,label,bank_name,holder_name,kind,active)) FROM payment_accounts ORDER BY id",
				"SELECT json_group_array(json_array(id,order_id,kind,detail,created_at)) FROM order_events ORDER BY id",
				"SELECT COALESCE(SUM(reserved),0) FROM variants",
			}
			before := map[string]string{}
			for _, q := range queries {
				before[q] = snapshot(q)
			}
			var instanceBefore string
			if version == 14 {
				instanceBefore = snapshot("SELECT instance_id FROM db_metadata")
			}
			if err := database.Migrate(db); err != nil {
				t.Fatal(err)
			}
			if got := snapshot("PRAGMA user_version"); got != fmt.Sprint(len(database.Migrations)) {
				t.Fatalf("schema=%s", got)
			}
			for _, q := range queries {
				if got := snapshot(q); got != before[q] {
					t.Fatalf("migration modified source %s: before=%s after=%s", q, before[q], got)
				}
			}
			if version == 14 && snapshot("SELECT instance_id FROM db_metadata") != instanceBefore {
				t.Fatal("existing instance identity changed")
			}
			type state struct {
				status, payment string
				rev, liability  int64
			}
			want := map[int]state{1: {"cancelled", "refunded", 5, 0}, 2: {"cancelled", "unpaid", 3, 0}, 3: {"keep", "unpaid", 3, 5000}, 4: {"completed", "refunded", 4, 0}, 5: {"keep", "unpaid", 1, 0}, 6: {"cancelled", "refunded", 5, 0}}
			f := inventoryFixture{t: t, db: db, router: newRouter(db)}
			for id, w := range want {
				d := mvpOrderDetail(t, f, id)
				if d.Status != w.status || d.PaymentStatus != w.payment || int64(d.Revision) != w.rev || d.RefundDue != w.liability {
					t.Fatalf("order %d %+v want %+v", id, d.Order, w)
				}
			}
			dash := decodeInventoryResponse[map[string]int64](t, f.json(http.MethodGet, "/api/dashboard", "", ""))
			if dash["refund_due"] != 1 || dash["refund_due_amount"] != 5000 || dash["unpaid"] != 1 || dash["unpaid_amount"] != 0 {
				t.Fatalf("dashboard %+v", dash)
			}
			page := decodeInventoryResponse[orders.OrderPage](t, f.json(http.MethodGet, "/api/orders?payment=refund_due", "", ""))
			if len(page.Orders) != 1 || page.Orders[0].ID != 3 || page.Orders[0].RefundDue != 5000 {
				t.Fatalf("refund list %+v", page)
			}
			// Second startup must not bump revisions or fabricate additional history.
			if err := database.Migrate(db); err != nil {
				t.Fatal(err)
			}
			for id, w := range want {
				if int64(mvpOrderDetail(t, f, id).Revision) != w.rev {
					t.Fatalf("revision changed twice for %d", id)
				}
			}
			for _, q := range queries {
				if snapshot(q) != before[q] {
					t.Fatalf("second startup modified %s", q)
				}
			}
			// Existing physical work is not locked by financial normalization.
			synergyAction(t, f, 1, "rem06-return", synergy.ItemAction{Action: "return_to_store"}, http.StatusOK)
			synergyAction(t, f, 2, "rem06-return-pickup", synergy.ItemAction{Action: "return_pickup"}, http.StatusOK)
			if got := mvpOrderDetail(t, f, 1); got.Status != "cancelled" || got.PaymentStatus != "refunded" || got.SynergyItems[0].PhysicalStatus != "returned_to_store" {
				t.Fatalf("post-migration return %+v", got)
			}
			if got := mvpOrderDetail(t, f, 2); got.Status != "cancelled" || got.PaymentStatus != "unpaid" || got.SynergyItems[0].PhysicalStatus != "picked_up_for_return" {
				t.Fatalf("post-migration pickup %+v", got)
			}
		})
	}
}

// Production baseline has no Sinergi/payment ledger yet. Valid own-stock
// Keeps must retain items, prepared state, reserved stock and revision.
func TestRemediation06Production009OwnStockPreserved(t *testing.T) {
	db, err := database.Open(filepath.Join(t.TempDir(), "production-baseline-synthetic.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	for i := 0; i < 9; i++ {
		if _, err := db.Exec(database.Migrations[i]); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.Exec(`
PRAGMA user_version=9;
INSERT INTO customers(id,name,phone) VALUES(1,'Synthetic','6281234567890');
INSERT INTO products(id,name,price) VALUES(1,'Synthetic model',70000);
INSERT INTO motifs(id,product_id,name,image_url,motif_number) VALUES(1,1,'Motif 001','',1);
INSERT INTO product_motif_sequences(product_id,last_number) VALUES(1,1);
INSERT INTO variants(id,motif_id,size,price,stock,reserved) VALUES(1,1,'M',70000,5,2);
UPDATE variant_id_sequence SET last_id=1;
INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,created_at,fulfillment_at,updated_at,revision) VALUES
(1,1,'Synthetic','6281234567890','Mama','btc',0,'prepared','paid','cash',70000,2000,1000,0,1300,3),
(2,1,'Synthetic','6281234567890','Mama','btc',0,'keep','unpaid','cash',70000,2000,1000,0,1300,2);
INSERT INTO order_items(id,order_id,variant_id,model_name,motif_name,size,quantity,unit_price,prepared_quantity,created_at) VALUES
(1,1,1,'Synthetic model','Motif 001','M',1,70000,1,1000),
(2,2,1,'Synthetic model','Motif 001','M',1,70000,0,1000);
INSERT INTO order_events(order_id,kind,detail,created_at) VALUES (1,'created','Existing history',1000);
`); err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != len(database.Migrations) {
		t.Fatalf("version=%d err=%v", version, err)
	}
	f := inventoryFixture{t: t, db: db, router: newRouter(db)}
	paid := mvpOrderDetail(t, f, 1)
	unpaid := mvpOrderDetail(t, f, 2)
	if paid.Status != "prepared" || paid.PaymentStatus != "paid" || paid.Revision != 3 || paid.Quantity != 1 || paid.PreparedQuantity != 1 || paid.AmountPaid != 70000 || paid.RefundDue != 0 || len(paid.Payments) != 1 || !paid.Payments[0].IsHistorical {
		t.Fatalf("paid own stock %+v", paid)
	}
	if unpaid.Status != "keep" || unpaid.PaymentStatus != "unpaid" || unpaid.Revision != 2 || unpaid.Quantity != 1 || unpaid.PreparedQuantity != 0 || unpaid.OutstandingAmount != 70000 || unpaid.RefundDue != 0 {
		t.Fatalf("unpaid own stock %+v", unpaid)
	}
	f.count("SELECT reserved FROM variants WHERE id=1", 2)
	f.count("SELECT stock FROM variants WHERE id=1", 5)
	f.count("SELECT COUNT(*) FROM order_events", 1)
	f.count("SELECT COUNT(*) FROM finance_entries WHERE is_historical=1 AND amount=70000 AND source_kind='order_payment'", 1)
	dash := decodeInventoryResponse[map[string]int64](t, f.json(http.MethodGet, "/api/dashboard", "", ""))
	if dash["active"] != 2 || dash["prepared"] != 1 || dash["unpaid"] != 1 || dash["unpaid_amount"] != 70000 || dash["refund_due"] != 0 || dash["refund_due_amount"] != 0 {
		t.Fatalf("dashboard %+v", dash)
	}
}
