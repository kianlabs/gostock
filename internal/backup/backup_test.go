package backup

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kianlabs/gostock/internal/database"
)

func TestBackupRestoresWALRowsAndPhotos(t *testing.T) {
	ctx := t.Context()
	live := filepath.Join(t.TempDir(), "live?databases", "gostock#file.db")
	db, err := database.Open(live)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, "PRAGMA wal_autocheckpoint=0"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, "INSERT INTO products(name,price) VALUES ('Fixture',60000)"); err != nil {
		t.Fatal(err)
	}
	photo := []byte{0xEF, 0xA3, 0x11, 0x08}
	if _, err := db.ExecContext(ctx, "INSERT INTO inventory_photos(id,mime_type,original,thumbnail) VALUES ('photo','image/jpeg',?,?)", photo, photo); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, "INSERT INTO admin_sessions(token_hash,revision,expires_at,last_seen) VALUES (zeroblob(32),1,100,20)"); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(live + "-wal"); err != nil || info.Size() == 0 {
		t.Fatalf("expected committed data in WAL: %v", err)
	}
	destination := filepath.Join(t.TempDir(), "inventory.db")
	if err := Create(ctx, live, destination); err != nil {
		t.Fatal(err)
	}
	if err := Verify(ctx, destination); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(destination); err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("snapshot not private: %v", err)
	}
	if err := Create(ctx, live, destination); !errors.Is(err, os.ErrExist) {
		t.Fatalf("replacing an existing backup should fail, got %v", err)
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
	var sourceSessions, restoredSessions int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM admin_sessions").Scan(&sourceSessions); err != nil || sourceSessions != 1 {
		t.Fatalf("snapshot mutated live sessions: %d, %v", sourceSessions, err)
	}
	if err := restored.QueryRowContext(ctx, "SELECT COUNT(*) FROM admin_sessions").Scan(&restoredSessions); err != nil || restoredSessions != 0 {
		t.Fatalf("snapshot retained live sessions: %d, %v", restoredSessions, err)
	}
	var name string
	if err := restored.QueryRowContext(ctx, "SELECT name FROM products").Scan(&name); err != nil || name != "Fixture" {
		t.Fatalf("restore lost data in WAL: %q, %v", name, err)
	}
	var original, thumbnail []byte
	if err := restored.QueryRowContext(ctx, "SELECT original, thumbnail FROM inventory_photos WHERE id='photo'").Scan(&original, &thumbnail); err != nil ||
		!bytes.Equal(original, photo) || !bytes.Equal(thumbnail, photo) {
		t.Fatalf("restore lost photo data: %v", err)
	}
}

func TestBackupRejectsNonSnapshotAndReservedDestination(t *testing.T) {
	ctx := context.Background()
	source := filepath.Join(t.TempDir(), "gostock.db")
	db, err := database.Open(source)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	if err := Create(ctx, source, source+"-journal"); err == nil {
		t.Fatal("backup accepted a SQLite live journal path")
	}
	if err := Verify(ctx, source); err == nil {
		t.Fatal("active WAL database accepted as standalone snapshot")
	}
	if err := Verify(ctx, filepath.Join(t.TempDir(), "missing.db")); err == nil {
		t.Fatal("missing snapshot accepted")
	}
}

func TestBackupLogicalReconciliationAndV9ToV14Restore(t *testing.T) {
	ctx := t.Context()
	// Upgrade schema 009 -> 014 pada salinan terisolasi, buat backup, verifikasi,
	// lalu uji kegagalan verifikasi untuk setiap relasi finansial yang dirusak.
	live := filepath.Join(t.TempDir(), "gostock.db")
	db, err := database.Open(live)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i := 0; i < 9; i++ {
		if _, err := db.ExecContext(ctx, database.Migrations[i]); err != nil {
			t.Fatalf("migration %d: %v", i+1, err)
		}
	}
	if _, err := db.ExecContext(ctx, "PRAGMA user_version=9"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, `
		INSERT INTO customers(id,name,phone) VALUES (1,'Uji','6281234567890');
		INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,shipping_fee,status,payment_status,payment_method,subtotal,keep_until,created_at,fulfillment_at,updated_at)
			VALUES (1,1,'Uji','6281234567890','Mama','btc',0,'completed','paid','cash',100000,1798022400,1798004400,1798022400,1798010000);
	`); err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		t.Fatalf("upgrade 009->014: %v", err)
	}
	// Seed settlement + credit valid untuk menguji rekonsiliasi penuh.
	if _, err := db.ExecContext(ctx, `
		INSERT INTO partner_stores(id,name,created_at,updated_at) VALUES (1,'Toko Uji',1,1);
		INSERT INTO synergy_items(id,order_id,store_id,store_name,item_name,quantity,share_price,deduction_per_pcs,fulfillment_status,physical_status,settlement_status,created_at,updated_at)
			VALUES (1,1,1,'Toko Uji','Gamis',1,100000,10000,'delivered','with_customer','settled',1,1);
		INSERT INTO settlements(id,store_id,store_name,gross_share,total_deduction,total_due,credit_applied,cash_paid,created_at)
			VALUES (1,1,'Toko Uji',100000,10000,90000,0,90000,1);
		INSERT INTO settlement_items(id,settlement_id,synergy_item_id,item_name,quantity,share_price,deduction_per_pcs,share_total,deduction_total,due_amount)
			VALUES (1,1,1,'Gamis',1,100000,10000,100000,10000,90000);
		INSERT INTO settlement_payments(id,settlement_id,account_id,account_label,method,amount,created_at)
			VALUES (1,1,1,'Kas tunai','cash',90000,1);
		INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,source_kind,source_id,source_key,created_at)
			VALUES ('out','settlement',90000,1,'Kas tunai','cash',1,'settlement_payment',1,'settlement_payment:1',1);
	`); err != nil {
		t.Fatal(err)
	}

	snap := filepath.Join(t.TempDir(), "valid.db")
	if err := Create(ctx, live, snap); err != nil {
		t.Fatalf("create valid backup: %v", err)
	}
	if err := Verify(ctx, snap); err != nil {
		t.Fatalf("verify valid 014 backup: %v", err)
	}

	// Restore terisolasi lalu cek counts & user_version.
	restoredPath := filepath.Join(t.TempDir(), "restored.db")
	raw, err := os.ReadFile(snap)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(restoredPath, raw, 0600); err != nil {
		t.Fatal(err)
	}
	restored, err := database.Open(restoredPath)
	if err != nil {
		t.Fatal(err)
	}
	var version, ordersCount int
	if err := restored.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version != len(database.Migrations) {
		t.Fatalf("restored schema version = %d, %v", version, err)
	}
	if err := restored.QueryRowContext(ctx, "SELECT COUNT(*) FROM orders").Scan(&ordersCount); err != nil || ordersCount != 1 {
		t.Fatalf("restored orders count = %d, %v", ordersCount, err)
	}
	restored.Close()

	// Kerusakan logis harus gagal Verify meski SQLite integrity_check ok.
	for _, tc := range []struct{ name, sql string }{
		{"orphan order_payment in cashbook", "DELETE FROM finance_entries WHERE source_kind='order_payment'"},
		{"settlement item mismatch", "UPDATE settlement_items SET due_amount=80000 WHERE id=1"},
		{"settlement payment mismatch", "UPDATE settlement_payments SET amount=80000 WHERE id=1"},
		{"missing settlement cashbook", "DELETE FROM finance_entries WHERE source_kind='settlement_payment'"},
		{"bad correction relation", "INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,source_kind,source_id,source_key,correction_of,created_at) VALUES ('in','correction',5000,1,'Kas tunai','cash',1,'correction',1,'correction:bad',1,1)"},
		{"duplicate order_payment under noncanonical key", "INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,note,source_kind,source_id,source_key,is_historical,created_at) SELECT direction,category,amount,account_id,account_label,method,occurred_at,note,source_kind,source_id,'dup:' || source_id,is_historical,created_at FROM finance_entries WHERE source_kind='order_payment'"},
		{"duplicate settlement_payment under noncanonical key", "INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,note,source_kind,source_id,source_key,is_historical,created_at) SELECT direction,category,amount,account_id,account_label,method,occurred_at,note,source_kind,source_id,'dup-settle:' || source_id,is_historical,created_at FROM finance_entries WHERE source_kind='settlement_payment'"},
		{"order_payment wrong category", "UPDATE finance_entries SET category='other_operational' WHERE source_kind='order_payment'"},
		{"order_payment wrong method", "UPDATE finance_entries SET method='transfer' WHERE source_kind='order_payment'"},
		{"order_payment wrong account_label", "UPDATE finance_entries SET account_label='Label Palsu' WHERE source_kind='order_payment'"},
		{"orphan store_refund cashbook", "INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,source_kind,source_id,source_key,created_at) VALUES ('in','store_refund',5000,1,'Kas tunai','cash',1,'store_refund',999,'store_refund:999:1',1)"},
		{"store_refund noncanonical key", "INSERT INTO finance_entries(direction,category,amount,account_id,account_label,method,occurred_at,source_kind,source_id,source_key,created_at) VALUES ('in','store_refund',5000,1,'Kas tunai','cash',1,'store_refund',1,'store_refund:bad',1)"},
		{"order_payment estimated masquerading as actual", "UPDATE finance_entries SET is_historical=0 WHERE source_kind='order_payment'"},
		{"order_payment changed occurred_at", "UPDATE finance_entries SET occurred_at=occurred_at+86400 WHERE source_kind='order_payment'"},
		{"settlement_payment changed occurred_at", "UPDATE finance_entries SET occurred_at=occurred_at+86400 WHERE source_kind='settlement_payment'"},
		{"settlement_payment marked historical", "UPDATE finance_entries SET is_historical=1 WHERE source_kind='settlement_payment'"},
		{"missing stable database metadata", "DELETE FROM db_metadata"},
		{"committed and aborted same operation", "INSERT INTO inventory_requests(scope,key,fingerprint,response) VALUES ('finance:manual','duplicate-finality','fingerprint','{}'); INSERT INTO aborted_operations(scope,key,aborted_at) VALUES ('finance:manual','duplicate-finality',1)"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			corrupt := filepath.Join(t.TempDir(), "corrupt.db")
			if err := os.WriteFile(corrupt, raw, 0600); err != nil {
				t.Fatal(err)
			}
			cdb, err := database.Open(corrupt)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := cdb.ExecContext(ctx, tc.sql); err != nil {
				cdb.Close()
				t.Fatalf("inject %s: %v", tc.name, err)
			}
			if _, err := cdb.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
				cdb.Close()
				t.Fatal(err)
			}
			cdb.Close()
			for _, suffix := range []string{"-wal", "-shm", "-journal"} {
				_ = os.Remove(corrupt + suffix)
			}
			if err := Verify(ctx, corrupt); err == nil {
				t.Fatalf("NEW11: corrupt snapshot %q should fail Verify", tc.name)
			}
		})
	}
}

func TestVerifyBackupRejectsIncompatibleOrUnsafeSnapshots(t *testing.T) {
	for _, tc := range []struct{ name, sql string }{
		{"older label", "PRAGMA user_version=6"},
		{"missing order lines", "DROP TABLE order_items"},
		{"missing receipts", "DROP TABLE inventory_requests"},
		{"missing customer index", "DROP INDEX idx_customers_name"},
		{"missing column", "ALTER TABLE customers DROP COLUMN notes"},
		{"extra column", "ALTER TABLE products ADD COLUMN extra TEXT"},
		{"future", "PRAGMA user_version=999"},
		{"session", "INSERT INTO admin_sessions(token_hash,revision,expires_at,last_seen) VALUES(zeroblob(32),1,9000000000,1)"},
		{"missing revision", "ALTER TABLE orders DROP COLUMN revision"},
		{"missing index", "DROP INDEX idx_motifs_product_number"},
		{"weak index", "DROP INDEX idx_motifs_product_number; CREATE INDEX idx_motifs_product_number ON motifs(product_id,motif_number)"},
		{"missing constraints", "DROP TABLE product_motif_sequences; CREATE TABLE product_motif_sequences(product_id INTEGER PRIMARY KEY, last_number INTEGER)"},
		{"sequence behind", "INSERT INTO products(id,name,price) VALUES(1,'A',1); INSERT INTO motifs(id,product_id,name,image_url,motif_number) VALUES(1,1,'B','',2); INSERT INTO product_motif_sequences VALUES(1,1)"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "snapshot.db")
			db, err := database.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			if err := database.Migrate(db); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec(tc.sql); err != nil {
				t.Fatal(err)
			}
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			if err := Verify(t.Context(), path); err == nil {
				t.Fatal("accepted unsafe snapshot")
			}
		})
	}
}

func TestBackupSchemaVersions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "snapshot.db")
	for i, migration := range database.Migrations {
		db, err := database.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(migration); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(fmt.Sprintf("PRAGMA user_version=%d", i+1)); err != nil {
			t.Fatal(err)
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
		before, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if err := Verify(t.Context(), path); err != nil {
			t.Fatalf("schema %d: %v", i+1, err)
		}
		after, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(before, after) {
			t.Fatalf("verification changed schema %d snapshot: %v", i+1, err)
		}
		restored := filepath.Join(t.TempDir(), "restore.db")
		if err := os.WriteFile(restored, before, 0600); err != nil {
			t.Fatal(err)
		}
		copyDB, err := database.Open(restored)
		if err != nil {
			t.Fatal(err)
		}
		if err := database.Migrate(copyDB); err != nil {
			t.Fatal(err)
		}
		if err := copyDB.Close(); err != nil {
			t.Fatal(err)
		}
		if err := Verify(t.Context(), restored); err != nil {
			t.Fatalf("upgraded schema %d: %v", i+1, err)
		}
		if i+1 == 6 {
			db, err := database.Open(path)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec("PRAGMA user_version=7"); err != nil {
				t.Fatal(err)
			}
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			if err := Verify(t.Context(), path); err == nil {
				t.Error("accepted schema 6 labeled 7")
			}
		}
	}
}

func TestSubtotalWarningExcludesOnlyCancelled(t *testing.T) {
	db, err := database.Open(filepath.Join(t.TempDir(), "check.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	_, err = db.Exec(`CREATE TABLE orders(id,status,subtotal);
 CREATE TABLE variants(id,reserved);
 CREATE TABLE order_items(order_id,variant_id,quantity,unit_price);
 CREATE TABLE synergy_items(order_id,quantity,share_price,fulfillment_status);
 INSERT INTO orders VALUES(1,'cancelled',85000),(2,'keep',1);
 INSERT INTO synergy_items VALUES(1,1,85000,'cancelled');
 INSERT INTO variants VALUES(1,2);`)
	if err != nil {
		t.Fatal(err)
	}
	var warnings bytes.Buffer
	defer log.SetOutput(log.Writer())
	log.SetOutput(&warnings)
	warnInvariantMismatch(t.Context(), db, 21)
	if !strings.Contains(warnings.String(), "1 pesanan subtotal") || !strings.Contains(warnings.String(), "1 varian reserved") {
		t.Fatal(warnings.String())
	}
}
