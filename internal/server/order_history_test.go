package server

import (
	"github.com/kianlabs/gostock/internal/orders"
	"testing"
	"time"
)

// Sepuluh pesanan per hari, yang tertua disimpan lebih dulu.
func orderHistory(t *testing.T, n int) inventoryFixture {
	f, _, variant, customer := paymentFixture(t)
	now := time.Now().Add(-24 * time.Hour).Unix()
	_, err := f.db.Exec(`WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<?)
 INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,status,payment_status,payment_method,subtotal,keep_until,created_at,fulfillment_at,updated_at)
 SELECT i,?,'Uji','','Mama','btc','completed','unpaid','cash',71000,?,?,? - ((?-i)/10)*86400,? FROM seq`, n, customer, now, now, now, n, now)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.db.Exec(`INSERT INTO order_items(order_id,variant_id,model_name,motif_name,size,quantity,unit_price)
 SELECT id,?,'Model','Polos','M',1,71000 FROM orders`, variant)
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func TestPageDoesNotReadOtherOrdersPayments(t *testing.T) {
	f := orderHistory(t, 60)
	// Jika kolom pembayaran pesanan tertua ikut dihitung, SQLite akan menolak abs(minInt64).
	_, err := f.db.Exec(`CREATE TEMP VIEW order_payments AS SELECT id AS order_id,'payment' AS kind,'cash' AS method,abs(-9223372036854775808) AS amount FROM orders WHERE id=1`)
	if err != nil {
		t.Fatal(err)
	}
	res := f.json("GET", "/api/orders", "", "")
	requireInventoryStatus(t, res, 200)
	page := decodeInventoryResponse[orders.OrderPage](t, res)
	if len(page.Orders) != 30 || len(page.Groups) != 6 || page.Orders[0].ID != 60 || page.Next == "" {
		t.Fatal("halaman atau ringkasan tidak lengkap")
	}
}
