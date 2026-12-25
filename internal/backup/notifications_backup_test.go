package backup

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/kianlabs/gostock/internal/database"
)

// Cadangan skema 008 lolos verifikasi, langganan perangkat ikut, tetapi
// pengiriman pending tidak: restore tidak menyiarkan ulang notifikasi lama.
func TestBackupSchemaV8DropsPendingDeliveries(t *testing.T) {
	ctx := t.Context()
	live := filepath.Join(t.TempDir(), "gostock.db")
	db, err := database.Open(live)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	statements := []string{
		`INSERT INTO customers(id,name,phone) VALUES (1,'Bu Sari','6281234567890')`,
		`INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at)
			VALUES (1,1,'Bu Sari','6281234567890','Mama','btc',0,'keep','unpaid','cash',70000,9999999999,9999999999,100,9999999999,100)`,
		`INSERT INTO push_subscriptions(id,device_id,endpoint,p256dh,auth,created_at,updated_at)
			VALUES (1,'11111111-1111-4111-8111-111111111111','https://fcm.googleapis.com/a','kunci','rahasia',100,100)`,
		`INSERT INTO notification_outbox(id,order_id,event_type,payload,created_at)
			VALUES (1,1,'order_created','{}',100),(2,1,'payment_received','{}',100)`,
		`INSERT INTO notification_deliveries(outbox_id,subscription_id,status,next_retry_at,created_at,updated_at)
			VALUES (1,1,'pending',100,100,100),(2,1,'sent',100,100,100)`,
	}
	for _, statement := range statements {
		if _, err := db.ExecContext(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	destination := filepath.Join(t.TempDir(), "cadangan.db")
	if err := Create(ctx, live, destination); err != nil {
		t.Fatalf("buat cadangan skema 008 gagal: %v", err)
	}
	if err := Verify(ctx, destination); err != nil {
		t.Fatalf("verifikasi cadangan skema 008 gagal: %v", err)
	}
	if info, err := os.Stat(destination); err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("cadangan berisi kredensial langganan tidak privat: %v", err)
	}
	// Basis data hidup tidak berubah oleh pembuatan cadangan.
	var livePending int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM notification_deliveries WHERE status='pending'").Scan(&livePending); err != nil || livePending != 1 {
		t.Fatalf("cadangan mengubah antrean hidup: %d, %v", livePending, err)
	}
	snapshot, err := os.ReadFile(destination)
	if err != nil {
		t.Fatal(err)
	}
	restoredPath := filepath.Join(t.TempDir(), "gostock.db")
	if err := os.WriteFile(restoredPath, snapshot, 0600); err != nil {
		t.Fatal(err)
	}
	restored, err := database.Open(restoredPath)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	if err := database.Migrate(restored); err != nil {
		t.Fatal(err)
	}
	var subscriptions, pending, sent int
	if err := restored.QueryRowContext(ctx, "SELECT COUNT(*) FROM push_subscriptions").Scan(&subscriptions); err != nil || subscriptions != 1 {
		t.Fatalf("langganan hilang saat restore: %d, %v", subscriptions, err)
	}
	if err := restored.QueryRowContext(ctx, "SELECT COUNT(*) FROM notification_deliveries WHERE status='pending'").Scan(&pending); err != nil || pending != 0 {
		t.Fatalf("restore membawa %d pengiriman pending, seharusnya 0", pending)
	}
	if err := restored.QueryRowContext(ctx, "SELECT COUNT(*) FROM notification_deliveries WHERE status='sent'").Scan(&sent); err != nil || sent != 1 {
		t.Fatalf("riwayat pengiriman terkirim hilang: %d, %v", sent, err)
	}
}
