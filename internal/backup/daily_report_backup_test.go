package backup

import (
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/dailyreport"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/reportlog"
)

func seedSchema016Healthy(t *testing.T, path string) dailyreport.Draft {
	t.Helper()
	ctx := t.Context()
	db, err := database.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	orig := reportlog.Now
	t.Cleanup(func() { reportlog.Now = orig })
	wib := time.FixedZone("WIB", 7*3600)
	t10 := time.Date(2026, 12, 23, 10, 0, 0, 0, wib)
	t17 := time.Date(2026, 12, 23, 17, 0, 0, 0, wib)
	reportlog.Now = func() time.Time { return t10 }

	_, err = db.ExecContext(ctx, `
		INSERT INTO products(id,name,price) VALUES (1,'Model DR004',70000);
		INSERT INTO product_motif_sequences(product_id,last_number) VALUES (1,1);
		INSERT INTO motifs(id,product_id,name,image_url,motif_number) VALUES (1,1,'Motif 001','',1);
		INSERT INTO variants(id,motif_id,size,stock,reserved,price,uses_default_price) VALUES (1,1,'M',10,1,70000,1);
		INSERT INTO customers(id,name,phone) VALUES (1,'Uji','6281234567890');
		INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,status,payment_status,payment_method,subtotal,keep_until,keep_initial_until,created_at,fulfillment_at,updated_at)
			VALUES (1,1,'Uji','6281234567890','Mama','btc','keep','paid','cash',70000,1798022400,1798022400,?,?,?);
		INSERT INTO order_items(id,order_id,variant_id,model_name,motif_name,size,quantity,prepared_quantity,created_at,unit_price)
			VALUES (1,1,1,'Model DR004','Motif 001','M',1,0,?,70000);
		INSERT INTO order_payments(id,order_id,kind,amount,account_id,account_label,method,created_at)
			VALUES (1,1,'payment',70000,1,'Kas tunai','cash',?);
		INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,note,source_kind,source_id,source_key,is_historical,created_at)
			VALUES ('in','customer_payment',70000,1,'Kas tunai','cash',?,'','order_payment',1,'order_payment:1',0,?);
	`, t10.Unix(), t10.Unix(), t10.Unix(), t10.Unix(), t10.Unix(), t10.Unix(), t10.Unix())
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Transact(ctx, db, func(tx *sql.Tx) error {
		_, err := reportlog.Reconcile(ctx, tx, 1, "seed")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := dailyreport.SetPhone(ctx, db, "081234567890", t10.Unix()); err != nil {
		t.Fatal(err)
	}
	reportlog.Now = func() time.Time { return t17 }
	draft, err := dailyreport.Get(ctx, db, "2026-12-23", true)
	if err != nil {
		t.Fatal(err)
	}
	locked, err := dailyreport.Lock(ctx, db, "2026-12-23", true, draft.ReviewFingerprint)
	if err != nil {
		t.Fatal(err)
	}
	return locked
}

func TestBackupDR004Schema016InvariantsHealthyDriftedRestoreAndCompat(t *testing.T) {
	ctx := t.Context()
	live := filepath.Join(t.TempDir(), "live.db")
	locked := seedSchema016Healthy(t, live)

	// 1. Backup sehat lulus Verify, dan restore mempertahankan seluruh data + snapshot terkunci.
	healthy := filepath.Join(t.TempDir(), "healthy.db")
	if err := Create(ctx, live, healthy); err != nil {
		t.Fatal(err)
	}
	if err := Verify(ctx, healthy); err != nil {
		t.Fatalf("healthy schema 016 backup rejected: %v", err)
	}

	raw, err := os.ReadFile(healthy)
	if err != nil {
		t.Fatal(err)
	}
	restoredPath := filepath.Join(t.TempDir(), "restored.db")
	if err := os.WriteFile(restoredPath, raw, 0600); err != nil {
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
	got, err := dailyreport.Get(ctx, restored, "2026-12-23", true)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != dailyreport.StatusLocked || got.MessageText != locked.MessageText {
		t.Fatalf("restored snapshot mismatch: status=%s", got.Status)
	}
	phone, err := dailyreport.GetPhone(ctx, restored)
	if err != nil || phone != "6281234567890" {
		t.Fatalf("restored phone = %q, %v", phone, err)
	}

	// 2. Kasus-kasus korup/drifted pada schema 016 wajib DITOLAK oleh Verify.
	corruptions := []struct {
		name  string
		setup func(*sql.DB) error
	}{
		{
			name: "paid_item_report_key_cleared_drift",
			setup: func(db *sql.DB) error {
				_, err := db.ExecContext(ctx, "UPDATE order_items SET report_key=NULL WHERE id=1")
				return err
			},
		},
		{
			name: "counted_item_quantity_drift",
			setup: func(db *sql.DB) error {
				_, err := db.ExecContext(ctx, "UPDATE order_items SET quantity=2 WHERE id=1")
				return err
			},
		},
		{
			name: "orphan_report_item_key",
			setup: func(db *sql.DB) error {
				_, err := db.ExecContext(ctx, "INSERT INTO report_item_keys(source,created_at) VALUES('own',1798000000)")
				return err
			},
		},
		{
			name: "non_monotonic_effective_at",
			setup: func(db *sql.DB) error {
				_, err := db.ExecContext(ctx, `INSERT INTO report_item_events(item_key,order_id,source,item_id,store_name,item_name,qty,cause,effective_at)
					VALUES(1,1,'own',1,'','Model DR004 Motif 001',1,'qty',100)`)
				return err
			},
		},
		{
			name: "corrupted_daily_report_payload_json",
			setup: func(db *sql.DB) error {
				_, err := db.ExecContext(ctx, `INSERT INTO daily_reports(report_date,window_start,window_end,include_cash,message_text,payload_json,incomplete_count,cash_in,cash_out,cash_entry_count,cash_fingerprint,finalized_at)
					VALUES('2026-12-24',1798016400,1798102800,1,'teks','{broken',0,0,0,0,'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',1798102800)`)
				return err
			},
		},
		{
			name: "mismatched_daily_report_message_text",
			setup: func(db *sql.DB) error {
				payload, _ := json.Marshal(locked)
				wib := time.FixedZone("WIB", 7*3600)
				start := time.Date(2026, 12, 23, 16, 0, 0, 0, wib).Unix()
				end := time.Date(2026, 12, 24, 16, 0, 0, 0, wib).Unix()
				_, err := db.ExecContext(ctx, `INSERT INTO daily_reports(report_date,window_start,window_end,include_cash,message_text,payload_json,incomplete_count,cash_in,cash_out,cash_entry_count,cash_fingerprint,finalized_at)
					VALUES('2026-12-24',?,?,1,'teks palsu',?,0,70000,0,1,?,?)`,
					start, end, string(payload), locked.Cash.Fingerprint, end)
				return err
			},
		},
		{
			name: "window_discontinuity_between_days",
			setup: func(db *sql.DB) error {
				// 2026-12-23 berakhir 16:00; sisipkan 2026-12-24 dengan window_start 15:00 (overlap!).
				wib := time.FixedZone("WIB", 7*3600)
				start := time.Date(2026, 12, 23, 15, 0, 0, 0, wib).Unix()
				end := time.Date(2026, 12, 24, 15, 30, 0, 0, wib).Unix()
				fake := locked
				fake.Date = "2026-12-24"
				fake.Cutoff = "15:30"
				fake.WindowStart = start
				fake.WindowEnd = end
				payload, _ := json.Marshal(fake)
				_, err := db.ExecContext(ctx, `INSERT INTO daily_reports(report_date,window_start,window_end,include_cash,message_text,payload_json,incomplete_count,cash_in,cash_out,cash_entry_count,cash_fingerprint,finalized_at)
					VALUES('2026-12-24',?,?,1,?,?,0,?,?,1,?,?)`,
					start, end, fake.MessageText, string(payload), fake.Cash.TotalIn, fake.Cash.TotalOut, fake.Cash.Fingerprint, end)
				return err
			},
		},
		{
			name: "invalid_whatsapp_phone_setting",
			setup: func(db *sql.DB) error {
				_, err := db.ExecContext(ctx, "UPDATE app_settings SET value='021-invalid' WHERE key='whatsapp_phone'")
				return err
			},
		},
	}

	for _, tc := range corruptions {
		t.Run(tc.name, func(t *testing.T) {
			copyPath := filepath.Join(t.TempDir(), tc.name+".db")
			if err := os.WriteFile(copyPath, raw, 0600); err != nil {
				t.Fatal(err)
			}
			cdb, err := database.Connect(ctx, copyPath, "rw", false)
			if err != nil {
				t.Fatal(err)
			}
			if err := tc.setup(cdb); err != nil {
				cdb.Close()
				t.Fatalf("setup %s: %v", tc.name, err)
			}
			if err := cdb.Close(); err != nil {
				t.Fatal(err)
			}
			if err := Verify(ctx, copyPath); err == nil {
				t.Fatalf("Verify accepted corrupted schema 016 snapshot (%s)", tc.name)
			}
		})
	}

	// 3. Kompatibilitas versi: snapshot schema 015 valid tetap lulus Verify.
	v15Live := filepath.Join(t.TempDir(), "v15.db")
	v15DB, err := database.Open(v15Live)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 15; i++ {
		if _, err := v15DB.ExecContext(ctx, database.Migrations[i]); err != nil {
			v15DB.Close()
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	if _, err := v15DB.ExecContext(ctx, "PRAGMA user_version=15"); err != nil {
		v15DB.Close()
		t.Fatal(err)
	}
	v15DB.Close()
	v15Snap := filepath.Join(t.TempDir(), "v15-snap.db")
	if err := Create(ctx, v15Live, v15Snap); err != nil {
		t.Fatal(err)
	}
	if err := Verify(ctx, v15Snap); err != nil {
		t.Fatalf("valid schema 015 backup must remain verifiable: %v", err)
	}
}
