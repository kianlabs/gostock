package backup

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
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
