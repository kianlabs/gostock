package database

import (
	"database/sql"
	"testing"
	"time"
)

func TestMigrationFromV6PreservesExistingMotifNames(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("PRAGMA foreign_keys = ON"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 6; i++ {
		if _, err := db.Exec(Migrations[i]); err != nil {
			t.Fatalf("apply migration %d: %v", i+1, err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 6"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO products (id, name, price) VALUES (1, 'Virra', 70000), (2, 'Nanda', 75000);
		INSERT INTO motifs (id, product_id, name, image_url) VALUES (1, 1, 'Motif 001', ''), (2, 2, 'Motif 002', '');`); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(db); err != nil {
		t.Fatalf("Migrasi dari versi 6 gagal: %v", err)
	}
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != len(Migrations) {
		t.Fatalf("Versi skema = %d, %v; seharusnya %d", version, err, len(Migrations))
	}
	// Migrasi mempertahankan nama lama.
	var name1, name2 string
	if err := db.QueryRow("SELECT name FROM motifs WHERE id=1").Scan(&name1); err != nil || name1 != "Motif 001" {
		t.Fatalf("motif 1 name = %q, %v", name1, err)
	}
	if err := db.QueryRow("SELECT name FROM motifs WHERE id=2").Scan(&name2); err != nil || name2 != "Motif 002" {
		t.Fatalf("motif 2 name = %q, %v", name2, err)
	}
	// Urutan awal mencegah benturan dengan nomor lama.
	var seq1, seq2 int
	if err := db.QueryRow("SELECT last_number FROM product_motif_sequences WHERE product_id=1").Scan(&seq1); err != nil || seq1 != 1 {
		t.Fatalf("seq1 = %d, %v; want 1", seq1, err)
	}
	if err := db.QueryRow("SELECT last_number FROM product_motif_sequences WHERE product_id=2").Scan(&seq2); err != nil || seq2 != 2 {
		t.Fatalf("seq2 = %d, %v; want 2", seq2, err)
	}
}

func TestMigrationV7ToV8PreservesDataAndAddsNotifications(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("PRAGMA foreign_keys = ON"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 7; i++ {
		if _, err := db.Exec(Migrations[i]); err != nil {
			t.Fatalf("terapkan migrasi %d gagal: %v", i+1, err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 7"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO products(id,name,price) VALUES (1,'Virra',70000);
		INSERT INTO customers(id,name,phone) VALUES (1,'Bu Sari','6281234567890');
		INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,created_at,fulfillment_at,updated_at)
			VALUES (1,1,'Bu Sari','6281234567890','Mama','btc',0,'keep','unpaid','cash',70000,9999999999,100,9999999999,100);`); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(db); err != nil {
		t.Fatalf("migrasi v7 ke v8 gagal: %v", err)
	}
	var version, orders int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != len(Migrations) {
		t.Fatalf("versi skema = %d, %v; seharusnya %d", version, err, len(Migrations))
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM orders").Scan(&orders); err != nil || orders != 1 {
		t.Fatalf("data pesanan hilang saat migrasi: %d, %v", orders, err)
	}
	for _, table := range []string{"push_subscriptions", "notification_outbox", "notification_deliveries"} {
		var exists bool
		if err := db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)", table).Scan(&exists); err != nil || !exists {
			t.Fatalf("tabel %s tidak ada setelah migrasi v8", table)
		}
	}
	// Keunikan pengiriman per (outbox, langganan) ditegakkan skema.
	if _, err := db.Exec(`INSERT INTO push_subscriptions(id,device_id,endpoint,p256dh,auth,created_at,updated_at)
			VALUES (1,'11111111-1111-4111-8111-111111111111','https://fcm.googleapis.com/a','k','a',100,100);
		INSERT INTO notification_outbox(id,order_id,event_type,payload,created_at)
			VALUES (1,1,'order_created','{}',100);
		INSERT INTO notification_deliveries(outbox_id,subscription_id,next_retry_at,created_at,updated_at)
			VALUES (1,1,100,100,100);`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO notification_deliveries(outbox_id,subscription_id,next_retry_at,created_at,updated_at)
		VALUES (1,1,100,100,100)`); err == nil {
		t.Fatal("pengiriman ganda untuk outbox+langganan yang sama diterima")
	}
	// Menghapus langganan membersihkan pengirimannya (cascade).
	if _, err := db.Exec("DELETE FROM push_subscriptions WHERE id=1"); err != nil {
		t.Fatal(err)
	}
	var deliveries int
	if err := db.QueryRow("SELECT COUNT(*) FROM notification_deliveries").Scan(&deliveries); err != nil || deliveries != 0 {
		t.Fatalf("pengiriman tidak ikut terhapus: %d, %v", deliveries, err)
	}
}

func TestMigrationV8ToV9BackfillsPreparedPerItem(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("PRAGMA foreign_keys = ON"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 8; i++ {
		if _, err := db.Exec(Migrations[i]); err != nil {
			t.Fatalf("terapkan migrasi %d gagal: %v", i+1, err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 8"); err != nil {
		t.Fatal(err)
	}
	// Satu pesanan per status; item lama harus ikut status pesanannya.
	if _, err := db.Exec(`INSERT INTO products(id,name,price) VALUES (1,'Virra',70000);
		INSERT INTO motifs(id,product_id,name,image_url) VALUES (1,1,'Motif 001','');
		INSERT INTO variants(id,motif_id,size,price,stock) VALUES (1,1,'M',70000,20);
		INSERT INTO customers(id,name,phone) VALUES (1,'Bu Sari','6281234567890')`); err != nil {
		t.Fatal(err)
	}
	statuses := []string{"keep", "prepared", "completed", "cancelled"}
	for i, status := range statuses {
		id := i + 1
		if _, err := db.Exec(`INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,created_at,fulfillment_at,updated_at)
			VALUES (?,1,'Bu Sari','6281234567890','Mama','btc',0,?,'unpaid','cash',140000,9999999999,1000,9999999999,1000)`, id, status); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`INSERT INTO order_items(id,order_id,variant_id,model_name,motif_name,size,quantity,unit_price)
			VALUES (?,?,1,'Virra','Motif 001','M',2,70000)`, id, id); err != nil {
			t.Fatal(err)
		}
	}
	if err := Migrate(db); err != nil {
		t.Fatalf("migrasi v8 ke v9 gagal: %v", err)
	}
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != len(Migrations) {
		t.Fatalf("versi skema = %d, %v; seharusnya %d", version, err, len(Migrations))
	}
	want := map[string]int{"keep": 0, "prepared": 2, "completed": 2, "cancelled": 0}
	for i, status := range statuses {
		var prepared int
		var createdAt int64
		if err := db.QueryRow("SELECT prepared_quantity,created_at FROM order_items WHERE id=?", i+1).Scan(&prepared, &createdAt); err != nil {
			t.Fatal(err)
		}
		if prepared != want[status] || createdAt != 1000 {
			t.Fatalf("status %s: prepared_quantity=%d created_at=%d, mau %d dan 1000", status, prepared, createdAt, want[status])
		}
	}
	// Batas kesiapan ditegakkan skema.
	if _, err := db.Exec("UPDATE order_items SET prepared_quantity=3 WHERE id=1"); err == nil {
		t.Fatal("prepared_quantity melebihi quantity diterima")
	}
	// Data bisnis lain tidak berubah.
	var orders, subtotal int
	if err := db.QueryRow("SELECT COUNT(*),COALESCE(SUM(subtotal),0) FROM orders").Scan(&orders, &subtotal); err != nil || orders != 4 || subtotal != 560000 {
		t.Fatalf("data pesanan berubah saat migrasi: %d pesanan subtotal %d, %v", orders, subtotal, err)
	}
}

func TestMigrationKeepPendingPreservesExistingDeadline(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("PRAGMA foreign_keys = ON"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 9; i++ {
		if _, err := db.Exec(Migrations[i]); err != nil {
			t.Fatalf("terapkan migrasi %d gagal: %v", i+1, err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 9"); err != nil {
		t.Fatal(err)
	}
	// Batas khusus lama (bukan 15.00) tidak boleh dihitung ulang diam-diam.
	if _, err := db.Exec(`INSERT INTO customers(id,name,phone) VALUES (1,'Bu Sari','6281234567890');
		INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,created_at,fulfillment_at,updated_at)
		VALUES (1,1,'Bu Sari','6281234567890','Mama','btc',0,'keep','paid','cash',70000,1234567890,1000,1234567890,1000)`); err != nil {
		t.Fatal(err)
	}
	// Migrasi 010 sendiri tidak mengubah batas lama; normalisasi D03 ke cutoff
	// 15.00 WIB dilakukan oleh migrasi maju 013.
	if _, err := db.Exec(Migrations[9]); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("PRAGMA user_version = 10"); err != nil {
		t.Fatal(err)
	}
	var keep, initial int64
	var count int
	if err := db.QueryRow("SELECT keep_until,keep_initial_until,keep_extension_count FROM orders WHERE id=1").Scan(&keep, &initial, &count); err != nil {
		t.Fatal(err)
	}
	if keep != 1234567890 || initial != keep || count != 0 {
		t.Fatalf("keep=%d initial=%d count=%d", keep, initial, count)
	}
	if _, err := db.Exec("UPDATE orders SET keep_extension_count=2 WHERE id=1"); err == nil {
		t.Fatal("Pending kedua diterima skema")
	}
}

func TestMigrationPaymentFoundationBackfillsHistoricalUnknown(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("PRAGMA foreign_keys = ON"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 10; i++ {
		if _, err := db.Exec(Migrations[i]); err != nil {
			t.Fatalf("terapkan migrasi %d gagal: %v", i+1, err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 10"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO customers(id,name,phone) VALUES (1,'Bu Sari','6281234567890');
		INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at) VALUES
		(1,1,'Bu Sari','6281234567890','Mama','btc',0,'completed','paid','transfer',100000,2000,2000,1000,2000,1500),
		(2,1,'Bu Sari','6281234567890','Mama','btc',5000,'cancelled','refunded','cash',50000,2000,2000,1000,2000,1600),
		(3,1,'Bu Sari','6281234567890','Mama','btc',0,'keep','unpaid','transfer',70000,2000,2000,1000,2000,1000)`); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	var accounts int
	if err := db.QueryRow("SELECT COUNT(*) FROM payment_accounts").Scan(&accounts); err != nil || accounts != 5 {
		t.Fatalf("accounts = %d, %v", accounts, err)
	}
	rows, err := db.Query("SELECT order_id,kind,amount,account_label,method,is_historical FROM order_payments ORDER BY order_id,id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	type entry struct {
		orderID    int
		kind       string
		amount     int64
		label      string
		method     string
		historical int
	}
	var got []entry
	for rows.Next() {
		var e entry
		if err := rows.Scan(&e.orderID, &e.kind, &e.amount, &e.label, &e.method, &e.historical); err != nil {
			t.Fatal(err)
		}
		got = append(got, e)
	}
	want := []entry{
		{1, "payment", 100000, "Rekening tidak diketahui", "unknown", 1},
		{2, "payment", 55000, "Kas tunai", "cash", 1},
		{2, "refund", 55000, "Kas tunai", "cash", 1},
	}
	if len(got) != len(want) {
		t.Fatalf("historical entries = %+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("entry[%d] = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestMigrationSynergyFinanceBackfillsLedger(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("PRAGMA foreign_keys = ON"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 11; i++ {
		if _, err := db.Exec(Migrations[i]); err != nil {
			t.Fatalf("terapkan migrasi %d gagal: %v", i+1, err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 11"); err != nil {
		t.Fatal(err)
	}
	// Histori transfer lama tetap tidak diketahui penerimanya di buku kas.
	if _, err := db.Exec(`INSERT INTO customers(id,name,phone) VALUES (1,'Bu Sari','6281234567890');
		INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at)
		VALUES (1,1,'Bu Sari','6281234567890','Mama','btc',0,'completed','paid','transfer',100000,2000,2000,1000,2000,1500);
		INSERT INTO order_payments(order_id,kind,amount,account_id,account_label,method,reason,reference,is_historical,created_at)
		VALUES (1,'payment',100000,5,'Rekening tidak diketahui','unknown','Histori','historis',1,1500)`); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	var direction, category, method, sourceKey string
	var amount int64
	var historical int
	if err := db.QueryRow(`SELECT direction,category,amount,method,source_key,is_historical
		FROM finance_entries`).Scan(&direction, &category, &amount, &method, &sourceKey, &historical); err != nil {
		t.Fatal(err)
	}
	if direction != "in" || category != "customer_payment" || amount != 100000 ||
		method != "unknown" || sourceKey != "order_payment:1" || historical != 1 {
		t.Fatalf("finance backfill = %s %s %d %s %s %d", direction, category, amount, method, sourceKey, historical)
	}
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != len(Migrations) {
		t.Fatalf("versi skema = %d, %v; seharusnya %d", version, err, len(Migrations))
	}
}

func TestMigrationRemediationD03AndD04(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("PRAGMA foreign_keys = ON"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 12; i++ {
		if _, err := db.Exec(Migrations[i]); err != nil {
			t.Fatalf("terapkan migrasi %d gagal: %v", i+1, err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 12"); err != nil {
		t.Fatal(err)
	}
	wib := time.FixedZone("WIB", 7*60*60)
	atWib := func(day, hour int) int64 {
		return time.Date(2026, 12, day, hour, 0, 0, 0, wib).Unix()
	}
	d23_10 := atWib(23, 10)
	d23_12 := atWib(23, 12)
	d23_15 := atWib(23, 15)
	d23_16 := atWib(23, 16)
	d24_10 := atWib(24, 10)
	d24_15 := atWib(24, 15)
	d24_16 := atWib(24, 16)
	if _, err := db.Exec(`INSERT INTO customers(id,name,phone) VALUES (1,'Bu Sari','6281234567890');
		INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,keep_extended_at,keep_extension_count,created_at,fulfillment_at,updated_at) VALUES
		-- Sebelum 15.00 WIB: dipindah ke hari yang sama 15.00 WIB (tidak diperpanjang)
		(1,1,'Bu Sari','6281234567890','Mama','btc',0,'keep','unpaid','cash',70000,?,?,NULL,0,?,?,?),
		-- Tepat 15.00 WIB: tetap besok 15.00 WIB
		(2,1,'Bu Sari','6281234567890','Mama','btc',0,'keep','unpaid','cash',70000,?,?,NULL,0,?,?,?),
		-- Setelah 15.00 WIB: dipindah ke besok 15.00 WIB
		(3,1,'Bu Sari','6281234567890','Mama','btc',0,'prepared','unpaid','cash',70000,?,?,NULL,0,?,?,?),
		-- Batas lama lebih pendek daripada cutoff: tidak boleh diperpanjang otomatis
		(4,1,'Bu Sari','6281234567890','Mama','btc',0,'keep','unpaid','cash',70000,?,?,NULL,0,?,?,?),
		-- Sudah memakai Pending 1x: tidak diubah
		(5,1,'Bu Sari','6281234567890','Mama','btc',0,'keep','unpaid','cash',70000,?,?,?,?,?,?,?),
		-- Selesai dengan full refund lama (status pembayaran sempat unpaid): diubah ke refunded
		(6,1,'Bu Sari','6281234567890','Mama','btc',0,'completed','unpaid','cash',70000,?,?,NULL,0,?,?,?),
		-- Selesai tanpa refund penuh: tetap paid
		(7,1,'Bu Sari','6281234567890','Mama','btc',0,'completed','paid','cash',70000,?,?,NULL,0,?,?,?);
		INSERT INTO order_payments(order_id,kind,amount,account_id,account_label,method,reason,reference,created_at) VALUES
		(6,'payment',70000,1,'Kas tunai','cash','','p6',1000),
		(6,'refund',70000,1,'Kas tunai','cash','Retur','r6',1100),
		(7,'payment',70000,1,'Kas tunai','cash','','p7',1000);
		INSERT INTO order_events(order_id,kind,detail,created_at) VALUES (1,'created','',1000);`,
		d24_10, d24_10, d23_10, d24_10, d23_10,
		d24_15, d24_15, d23_15, d24_15, d23_15,
		d24_16, d24_16, d23_16, d24_16, d23_16,
		d23_12, d23_12, d23_10, d23_12, d23_10,
		d24_16, d23_15, d23_16, 1, d23_10, d24_16, d23_16,
		d24_10, d24_10, d23_10, d24_10, d23_10,
		d24_10, d24_10, d23_10, d24_10, d23_10,
	); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(db); err != nil {
		t.Fatalf("migrasi v12 ke v13 gagal: %v", err)
	}
	var events int
	if err := db.QueryRow("SELECT COUNT(*) FROM order_events").Scan(&events); err != nil || events != 1 {
		t.Fatalf("migrasi membuat histori fiktif: events=%d err=%v", events, err)
	}
	wantKeep := map[int]struct {
		until, initial int64
		payStatus      string
		extCount       int
	}{
		1: {d23_15, d23_15, "unpaid", 0},
		2: {d24_15, d24_15, "unpaid", 0},
		3: {d24_15, d24_15, "unpaid", 0},
		4: {d23_12, d23_12, "unpaid", 0},
		5: {d24_16, d23_15, "unpaid", 1},
		6: {d24_10, d24_10, "refunded", 0},
		7: {d24_10, d24_10, "paid", 0},
	}
	for id, want := range wantKeep {
		var until, initial int64
		var payStatus string
		var extCount int
		if err := db.QueryRow("SELECT keep_until,keep_initial_until,payment_status,keep_extension_count FROM orders WHERE id=?", id).
			Scan(&until, &initial, &payStatus, &extCount); err != nil {
			t.Fatal(err)
		}
		if until != want.until || initial != want.initial || payStatus != want.payStatus || extCount != want.extCount {
			t.Fatalf("order %d: got (%d,%d,%s,%d) want (%d,%d,%s,%d)",
				id, until, initial, payStatus, extCount, want.until, want.initial, want.payStatus, want.extCount)
		}
	}
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != len(Migrations) {
		t.Fatalf("versi skema = %d, %v; seharusnya %d", version, err, len(Migrations))
	}
}

func TestMigrationV16ToV17PreservesFinanceEntriesAndCorrections(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("PRAGMA foreign_keys = ON"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 16; i++ {
		if _, err := db.Exec(Migrations[i]); err != nil {
			t.Fatalf("terapkan migrasi %d gagal: %v", i+1, err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 16"); err != nil {
		t.Fatal(err)
	}
	// Simulasikan data eksisting termasuk pasangan catatan manual + baris koreksi (self-FK).
	if _, err := db.Exec(`
		INSERT INTO finance_entries(id,direction,category,amount,account_id,account_label,method,occurred_at,note,source_kind,source_id,source_key,correction_of,is_historical,created_at) VALUES
		(10,'in','customer_payment',150000,1,'Kas tunai','cash',1700000000,'Bayar #1','order_payment',1,'order_payment:1',NULL,0,1700000000),
		(11,'out','salary',100000,1,'Kas tunai','cash',1700000100,'Salah nominal','manual',11,'manual:k1',NULL,0,1700000100),
		(12,'in','correction',100000,1,'Kas tunai','cash',1700000100,'Koreksi: revisi','correction',11,'correction:11',11,0,1700000200);
	`); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(db); err != nil {
		t.Fatalf("migrasi v16 ke v17 gagal: %v", err)
	}
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != len(Migrations) {
		t.Fatalf("versi skema = %d, %v; seharusnya %d", version, err, len(Migrations))
	}
	// Foreign key dan integritas SQLite harus bersih.
	fkRows, err := db.Query("PRAGMA foreign_key_check")
	if err != nil {
		t.Fatal(err)
	}
	defer fkRows.Close()
	if fkRows.Next() {
		t.Fatal("PRAGMA foreign_key_check menemukan pelanggaran setelah migrasi 017")
	}
	var integrity string
	if err := db.QueryRow("PRAGMA integrity_check").Scan(&integrity); err != nil || integrity != "ok" {
		t.Fatalf("PRAGMA integrity_check = %q, %v", integrity, err)
	}
	// Pastikan seluruh baris lama dan self-FK correction_of tetap utuh.
	var count int
	if err := db.QueryRow("SELECT COUNT(*) FROM finance_entries").Scan(&count); err != nil || count != 3 {
		t.Fatalf("jumlah baris finance_entries = %d, %v; mau 3", count, err)
	}
	var corrOf int
	if err := db.QueryRow("SELECT correction_of FROM finance_entries WHERE id=12").Scan(&corrOf); err != nil || corrOf != 11 {
		t.Fatalf("correction_of baris 12 = %d, %v; mau 11", corrOf, err)
	}
	// Kategori baru diterima dan kategori ilegal tetap ditolak.
	if _, err := db.Exec(`INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,note,source_kind,source_id,source_key,created_at)
		VALUES('in','mama_order_payment',250000,1,'Kas tunai','cash',1700000300,'Pesanan WA Mamah','manual',0,'manual:m1',1700000300)`); err != nil {
		t.Fatalf("insert mama_order_payment gagal: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,note,source_kind,source_id,source_key,created_at)
		VALUES('in','unknown_category',10000,1,'Kas tunai','cash',1700000400,'','manual',0,'manual:bad',1700000400)`); err == nil {
		t.Fatal("kategori ilegal seharusnya ditolak CHECK constraint")
	}
	// Self-FK masih aktif: correction_of ke ID tidak ada harus ditolak.
	if _, err := db.Exec(`INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,note,source_kind,source_id,source_key,correction_of,created_at)
		VALUES('out','correction',10000,1,'Kas tunai','cash',1700000500,'','correction',999,'correction:999',999,1700000500)`); err == nil {
		t.Fatal("correction_of ke ID fiktif seharusnya ditolak FK constraint")
	}
}

func TestMigrationV17ToV18OptionalCustomerPhonePreservesOrdersAndIDs(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("PRAGMA foreign_keys = ON"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 17; i++ {
		if _, err := db.Exec(Migrations[i]); err != nil {
			t.Fatalf("terapkan migrasi %d gagal: %v", i+1, err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 17"); err != nil {
		t.Fatal(err)
	}
	// Simulasikan pelanggan existing ber-ID non-berurutan dan pesanan yang mereferensikannya.
	if _, err := db.Exec(`
		INSERT INTO customers(id,name,phone,address,notes) VALUES
			(10,'Bu Sari','6281234567890','Jl. Mawar','Langganan'),
			(25,'Pak Budi','6281299998888','Jl. Melati','');
		INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at) VALUES
			(101,10,'Bu Sari','6281234567890','Mama','btc',0,'keep','unpaid','cash',70000,2000,2000,1000,2000,1000),
			(102,25,'Pak Budi','6281299998888','Kyan','direct',0,'completed','paid','cash',85000,2000,2000,1000,2000,1500);
	`); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(db); err != nil {
		t.Fatalf("migrasi v17 ke v18 gagal: %v", err)
	}
	var version, fkOn int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != len(Migrations) {
		t.Fatalf("versi skema = %d, %v; mau %d", version, err, len(Migrations))
	}
	if err := db.QueryRow("PRAGMA foreign_keys").Scan(&fkOn); err != nil || fkOn != 1 {
		t.Fatalf("PRAGMA foreign_keys tidak dipulihkan: %d, %v", fkOn, err)
	}
	fkRows, err := db.Query("PRAGMA foreign_key_check")
	if err != nil {
		t.Fatal(err)
	}
	defer fkRows.Close()
	if fkRows.Next() {
		t.Fatal("PRAGMA foreign_key_check menemukan pelanggaran setelah migrasi 018")
	}
	var integrity string
	if err := db.QueryRow("PRAGMA integrity_check").Scan(&integrity); err != nil || integrity != "ok" {
		t.Fatalf("PRAGMA integrity_check = %q, %v", integrity, err)
	}
	// Pastikan ID, data pelanggan, dan relasi pesanan existing tetap utuh.
	var name10, phone10, addr10, notes10 string
	if err := db.QueryRow("SELECT name,phone,address,notes FROM customers WHERE id=10").Scan(&name10, &phone10, &addr10, &notes10); err != nil {
		t.Fatal(err)
	}
	if name10 != "Bu Sari" || phone10 != "6281234567890" || addr10 != "Jl. Mawar" || notes10 != "Langganan" {
		t.Fatalf("pelanggan 10 berubah: %q %q %q %q", name10, phone10, addr10, notes10)
	}
	var orderCount int
	if err := db.QueryRow("SELECT COUNT(*) FROM orders WHERE customer_id IN (10,25)").Scan(&orderCount); err != nil || orderCount != 2 {
		t.Fatalf("relasi pesanan hilang: %d, %v", orderCount, err)
	}
	// Beberapa pelanggan tanpa nomor harus diizinkan; duplikasi nomor terisi tetap ditolak.
	if _, err := db.Exec(`INSERT INTO customers(name,phone) VALUES ('Tanpa WA 1',''), ('Tanpa WA 2','')`); err != nil {
		t.Fatalf("insert beberapa pelanggan tanpa nomor gagal: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO customers(name,phone) VALUES ('Duplikat','6281234567890')`); err == nil {
		t.Fatal("duplikasi nomor WA terisi seharusnya ditolak partial unique index")
	}
	// Relasi FK orders -> customers tetap ditegakkan.
	if _, err := db.Exec(`INSERT INTO orders(customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at)
		VALUES (9999,'Fiktif','','Mama','btc',0,'keep','unpaid','cash',70000,2000,2000,1000,2000,1000)`); err == nil {
		t.Fatal("orders.customer_id fiktif seharusnya ditolak FK constraint")
	}
}

// Refund lama tidak boleh ditebak sebagai kompensasi oleh migrasi.
func TestMigrationV18ToV19DoesNotReclassifyRefunds(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	for i := 0; i < 18; i++ {
		if _, err := db.Exec(Migrations[i]); err != nil {
			t.Fatalf("terapkan migrasi %d gagal: %v", i+1, err)
		}
	}
	if _, err := db.Exec(`PRAGMA user_version = 18;
		INSERT INTO customers(id,name,phone,address,notes) VALUES (1,'Uji','6281234567890','','');
		INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at) VALUES
			(7,1,'Uji','6281234567890','Mama','btc',0,'completed','unpaid','cash',100000,2000,2000,1000,2000,1500);
		INSERT INTO order_payments(order_id,kind,amount,account_id,account_label,method,reason,reference,created_at) VALUES
			(7,'payment',100000,1,'Kas tunai','cash','','',1000),
			(7,'refund',5000,1,'Kas tunai','cash','kompensasi','R-1',1100);`); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	var status string
	var compensation, revision int
	if err := db.QueryRow("SELECT payment_status,compensation_amount,revision FROM orders WHERE id=7").Scan(&status, &compensation, &revision); err != nil {
		t.Fatal(err)
	}
	if status != "unpaid" || compensation != 0 || revision != 1 {
		t.Fatalf("refund lama berubah: %s %d revisi=%d", status, compensation, revision)
	}
}

func TestMigrationV21ToV22KeepFollowsSchedule(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	}()
	db.SetMaxOpenConns(1)
	for i := 0; i < 21; i++ {
		if _, err := db.Exec(Migrations[i]); err != nil {
			t.Fatalf("terapkan migrasi %d gagal: %v", i+1, err)
		}
	}
	wib := time.FixedZone("WIB", 7*3600)
	at := func(day, hour, minute int) int64 { return time.Date(2026, 12, day, hour, minute, 0, 0, wib).Unix() }
	if _, err := db.Exec("PRAGMA user_version = 21; INSERT INTO customers(id,name,phone) VALUES (1,'Uji','6281234567890')"); err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name                       string
		status                     string
		schedule, keep, initial    int64
		pending                    int
		wantKeepUntil, wantInitial int64
	}{
		{"Minggu untuk Senin", "keep", at(28, 23, 59), at(27, 15, 0), at(27, 15, 0), 0, at(28, 15, 0), at(28, 15, 0)},
		{"sudah disiapkan", "prepared", at(30, 0, 0), at(27, 15, 0), at(27, 15, 0), 0, at(30, 15, 0), at(30, 15, 0)},
		{"sudah Pending", "keep", at(28, 23, 59), at(28, 15, 0), at(27, 15, 0), 1, at(29, 15, 0), at(28, 15, 0)},
		{"jadwal hari yang sama", "keep", at(27, 23, 59), at(27, 15, 0), at(27, 15, 0), 0, at(27, 15, 0), at(27, 15, 0)},
		{"batas tidak dimajukan", "keep", at(27, 23, 59), at(28, 15, 0), at(28, 15, 0), 0, at(28, 15, 0), at(28, 15, 0)},
		{"tanpa jadwal", "keep", 0, at(27, 15, 0), at(27, 15, 0), 0, at(27, 15, 0), at(27, 15, 0)},
		{"selesai", "completed", at(28, 23, 59), at(27, 15, 0), at(27, 15, 0), 0, at(27, 15, 0), at(27, 15, 0)},
		{"batal", "cancelled", at(28, 23, 59), at(27, 15, 0), at(27, 15, 0), 0, at(27, 15, 0), at(27, 15, 0)},
	}
	for i, tc := range cases {
		var extendedAt any
		if tc.pending > 0 {
			extendedAt = at(27, 14, 0)
		}
		if _, err := db.Exec(`INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,keep_extended_at,keep_extension_count,created_at,fulfillment_at,updated_at)
			VALUES (?,1,'Uji','6281234567890','Mama','btc',0,?,'unpaid','cash',70000,?,?,?,?,?,?,?)`,
			i+1, tc.status, tc.keep, tc.initial, extendedAt, tc.pending, at(27, 13, 26), tc.schedule, at(27, 13, 26)); err != nil {
			t.Fatal(err)
		}
	}
	if err := Migrate(db); err != nil {
		t.Fatal(err)
	}
	for i, tc := range cases {
		var keep, initial, updated int64
		var pending, revision int
		if err := db.QueryRow("SELECT keep_until,keep_initial_until,keep_extension_count,updated_at,revision FROM orders WHERE id=?", i+1).
			Scan(&keep, &initial, &pending, &updated, &revision); err != nil {
			t.Fatal(err)
		}
		if keep != tc.wantKeepUntil || initial != tc.wantInitial || pending != tc.pending || updated != at(27, 13, 26) || revision != 1 {
			t.Errorf("%s: batas %d/%d pending %d revisi %d, mau %d/%d", tc.name, keep, initial, pending, revision, tc.wantKeepUntil, tc.wantInitial)
		}
	}
}
