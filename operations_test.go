package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestServeSettingsSafely(t *testing.T) {
	t.Setenv("GOSTOCK_TLS_CERT_FILE", "")
	t.Setenv("GOSTOCK_TLS_KEY_FILE", "")
	t.Setenv("GOSTOCK_SECURE_COOKIES", "")
	t.Setenv("GOSTOCK_ADDR", "localhost:9080")
	settings, err := readServerSettings()
	if err != nil || settings.addr != "127.0.0.1:9080" || settings.secureCookies {
		t.Fatalf("loopback without TLS: %+v, %v", settings, err)
	}

	t.Setenv("GOSTOCK_ADDR", "[::1]:9081")
	t.Setenv("GOSTOCK_SECURE_COOKIES", "1")
	settings, err = readServerSettings()
	if err != nil || settings.addr != "[::1]:9081" || !settings.secureCookies {
		t.Fatalf("loopback proxy config: %+v, %v", settings, err)
	}

	for _, address := range []string{":8080", "0.0.0.0:8080", "example.invalid:8080", "127.0.0.1:0", "127.0.0.1:http"} {
		t.Setenv("GOSTOCK_ADDR", address)
		if _, err := readServerSettings(); err == nil {
			t.Errorf("unsafe address %q accepted", address)
		}
	}

	t.Setenv("GOSTOCK_ADDR", "")
	t.Setenv("GOSTOCK_SECURE_COOKIES", "0")
	t.Setenv("GOSTOCK_TLS_CERT_FILE", "localhost-cert.pem")
	if _, err := readServerSettings(); err == nil {
		t.Fatal("accepted TLS without a key")
	}
	t.Setenv("GOSTOCK_TLS_KEY_FILE", "localhost-key.pem")
	settings, err = readServerSettings()
	if err != nil || !settings.secureCookies {
		t.Fatalf("direct TLS must require secure cookies: %+v, %v", settings, err)
	}
}

func TestDBAwareHealthAndSecurityHeaders(t *testing.T) {
	db, err := openDatabase(filepath.Join(t.TempDir(), "gostock.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	handler := withSecurityHeaders(healthHandler(db), false)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/health", nil))
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("empty database health = %d", w.Code)
	}
	if w.Header().Get("Strict-Transport-Security") != "" {
		t.Fatal("HSTS was sent over HTTP")
	}
	if err := migrateDatabase(db); err != nil {
		t.Fatal(err)
	}
	w = httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodHead, "/health", nil)
	request.TLS = &tls.ConnectionState{}
	handler.ServeHTTP(w, request)
	if w.Code != http.StatusOK || w.Body.Len() != 0 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("healthy HEAD status %d, body %q, cache %q", w.Code, w.Body.String(), w.Header().Get("Cache-Control"))
	}
	if !strings.Contains(w.Header().Get("Content-Security-Policy"), "frame-ancestors 'none'") ||
		w.Header().Get("Strict-Transport-Security") == "" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing security headers: %v", w.Header())
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	w = httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/health", nil))
	if w.Code != http.StatusServiceUnavailable || w.Body.String() != "Basis data belum tersedia.\n" {
		t.Fatalf("closed database health = %d %q", w.Code, w.Body.String())
	}
}

func TestBackupRestoresWALRowsAndPhotos(t *testing.T) {
	ctx := t.Context()
	live := filepath.Join(t.TempDir(), "live?databases", "gostock#file.db")
	db, err := openDatabase(live)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := migrateDatabase(db); err != nil {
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
	if err := backupDatabase(ctx, live, destination); err != nil {
		t.Fatal(err)
	}
	if err := verifyBackup(ctx, destination); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(destination); err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("snapshot not private: %v", err)
	}
	if err := backupDatabase(ctx, live, destination); !errors.Is(err, os.ErrExist) {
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
	restored, err := openDatabase(restoredPath)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	if err := migrateDatabase(restored); err != nil {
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
	db, err := openDatabase(source)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := migrateDatabase(db); err != nil {
		t.Fatal(err)
	}
	if err := backupDatabase(ctx, source, source+"-journal"); err == nil {
		t.Fatal("backup accepted a SQLite live journal path")
	}
	if err := verifyBackup(ctx, source); err == nil {
		t.Fatal("active WAL database accepted as standalone snapshot")
	}
	if err := verifyBackup(ctx, filepath.Join(t.TempDir(), "missing.db")); err == nil {
		t.Fatal("missing snapshot accepted")
	}
}

func TestRenameNoReplaceIsAtomicAndPreservesExisting(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "src")
	dst := filepath.Join(dir, "dst")
	if err := os.WriteFile(src, []byte("secret-payload"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := renameNoReplace(src, dst); err != nil {
		t.Fatalf("renameNoReplace failed: %v", err)
	}
	if _, err := os.Stat(src); !os.IsNotExist(err) {
		t.Fatalf("expected source to be removed after rename, got err=%v", err)
	}
	info, err := os.Stat(dst)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatalf("expected 0600 mode, got %o", info.Mode().Perm())
	}
	got, err := os.ReadFile(dst)
	if err != nil || string(got) != "secret-payload" {
		t.Fatalf("unexpected published contents: %q, %v", got, err)
	}
	if err := os.WriteFile(src, []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := renameNoReplace(src, dst); !errors.Is(err, os.ErrExist) {
		t.Fatalf("expected ErrExist when dst exists, got %v", err)
	}
	got, err = os.ReadFile(dst)
	if err != nil || string(got) != "secret-payload" {
		t.Fatalf("existing dst was overwritten: %q, %v", got, err)
	}
}

func TestBackupAndPepperRecoveryIsolated(t *testing.T) {
	ctx := t.Context()
	liveDir := t.TempDir()
	liveDBPath := filepath.Join(liveDir, "gostock.db")
	db, err := openDatabase(liveDBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := migrateDatabase(db); err != nil {
		t.Fatal(err)
	}
	const syntheticInitialPIN = "482913"
	const syntheticRecoveredPIN = "739205"
	if err := configureAdminPIN(ctx, db, liveDir, strings.NewReader(syntheticInitialPIN+"\n"+syntheticInitialPIN+"\n"), false); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExecContext(ctx, "INSERT INTO admin_sessions(token_hash,revision,expires_at,last_seen) VALUES (zeroblob(32),1,9999999999,100)"); err != nil {
		t.Fatal(err)
	}

	f := inventoryFixture{t, db, newRouter(NewProductRepository(db))}
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":4}]`).Variants[0]
	customer := createMVPCustomer(t, f, CustomerInput{Name: "Uji", Phone: "081234567890"})
	createMVPOrder(t, f, mvpOrderInput(customer.ID, OrderSelection{VariantID: variant.ID, Quantity: 2}), "backup-order")

	backupPath := filepath.Join(t.TempDir(), "backup.db")
	if err := backupDatabase(ctx, liveDBPath, backupPath); err != nil {
		t.Fatal(err)
	}
	if err := verifyBackup(ctx, backupPath); err != nil {
		t.Fatal(err)
	}
	backupBytes, err := os.ReadFile(backupPath)
	if err != nil {
		t.Fatal(err)
	}
	pepperBytes, err := os.ReadFile(filepath.Join(liveDir, adminPepperName))
	if err != nil {
		t.Fatal(err)
	}

	truncated := filepath.Join(t.TempDir(), "truncated.db")
	if err := os.WriteFile(truncated, backupBytes[:len(backupBytes)/2], 0600); err != nil {
		t.Fatal(err)
	}
	if err := verifyBackup(ctx, truncated); err == nil {
		t.Fatal("accepted truncated backup")
	}

	// Pepper yang cocok mempertahankan PIN, tetapi sesi lama harus dicabut.
	withPepperDir := t.TempDir()
	withPepperDBPath := filepath.Join(withPepperDir, "gostock.db")
	if err := os.WriteFile(withPepperDBPath, backupBytes, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(withPepperDir, adminPepperName), pepperBytes, 0600); err != nil {
		t.Fatal(err)
	}
	restoredDB, err := openDatabase(withPepperDBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer restoredDB.Close()
	if err := migrateDatabase(restoredDB); err != nil {
		t.Fatal(err)
	}
	var sessions int
	if err := restoredDB.QueryRowContext(ctx, "SELECT COUNT(*) FROM admin_sessions").Scan(&sessions); err != nil || sessions != 0 {
		t.Fatalf("restored sessions = %d, err=%v; want 0", sessions, err)
	}
	authWithPepper, err := newAdminAuth(restoredDB, withPepperDir, false)
	if err != nil {
		t.Fatalf("newAdminAuth with pepper failed: %v", err)
	}
	if _, err := authWithPepper.verify(ctx, syntheticInitialPIN, 0, ""); err != nil {
		t.Fatalf("verify initial PIN after restore with pepper failed: %v", err)
	}

	restored := inventoryFixture{t, restoredDB, newRouter(NewProductRepository(restoredDB))}
	assertMVPStock(t, restored, model, 4, 2)
	restored.count("SELECT COUNT(*) FROM stock_movements WHERE order_id IS NOT NULL", 1)
	restored.count("SELECT COUNT(*) FROM order_events", 1)
	wrongDir := t.TempDir()
	wrongPepper := bytes.Clone(pepperBytes)
	wrongPepper[0] ^= 1
	if err := os.WriteFile(filepath.Join(wrongDir, adminPepperName), wrongPepper, 0600); err != nil {
		t.Fatal(err)
	}
	wrong, err := newAdminAuth(restoredDB, wrongDir, false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := wrong.verify(ctx, syntheticInitialPIN, 0, ""); !errors.Is(err, errPINMismatch) {
		t.Fatalf("wrong pepper: %v", err)
	}

	// Tanpa pepper, akses ditolak sampai PIN dipulihkan.
	withoutPepperDir := t.TempDir()
	withoutPepperDBPath := filepath.Join(withoutPepperDir, "gostock.db")
	if err := os.WriteFile(withoutPepperDBPath, backupBytes, 0600); err != nil {
		t.Fatal(err)
	}
	recoveredDB, err := openDatabase(withoutPepperDBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer recoveredDB.Close()
	if err := migrateDatabase(recoveredDB); err != nil {
		t.Fatal(err)
	}
	if _, err := newAdminAuth(recoveredDB, withoutPepperDir, false); err == nil {
		t.Fatal("expected newAdminAuth to fail closed when admin-pin.pepper is missing")
	}
	if err := configureAdminPIN(ctx, recoveredDB, withoutPepperDir, strings.NewReader(syntheticRecoveredPIN+"\n"+syntheticRecoveredPIN+"\n"), true); err != nil {
		t.Fatalf("pin reset recovery failed: %v", err)
	}
	authRecovered, err := newAdminAuth(recoveredDB, withoutPepperDir, false)
	if err != nil {
		t.Fatalf("newAdminAuth after pin reset failed: %v", err)
	}
	if _, err := authRecovered.verify(ctx, syntheticRecoveredPIN, 0, ""); err != nil {
		t.Fatalf("verify recovered PIN failed: %v", err)
	}
	var recoveredEvents int
	if err := recoveredDB.QueryRowContext(ctx, "SELECT COUNT(*) FROM admin_security_events WHERE kind='pin_recovered'").Scan(&recoveredEvents); err != nil || recoveredEvents != 1 {
		t.Fatalf("expected 1 pin_recovered event, got %d (%v)", recoveredEvents, err)
	}
}

func TestVerifyBackupRejectsIncompatibleOrUnsafeSnapshots(t *testing.T) {
	for _, tc := range []struct{ name, sql string }{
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
			db, err := openDatabase(path)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			if err := migrateDatabase(db); err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec(tc.sql); err != nil {
				t.Fatal(err)
			}
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			if err := verifyBackup(t.Context(), path); err == nil {
				t.Fatal("accepted unsafe snapshot")
			}
		})
	}
}

func TestBackupSchemaVersions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "snapshot.db")
	for i, migration := range migrations {
		db, err := openDatabase(path)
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
		if err := verifyBackup(t.Context(), path); err != nil {
			t.Fatalf("schema %d: %v", i+1, err)
		}
		if i+1 == 6 {
			db, err := openDatabase(path)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := db.Exec("PRAGMA user_version=7"); err != nil {
				t.Fatal(err)
			}
			if err := db.Close(); err != nil {
				t.Fatal(err)
			}
			if err := verifyBackup(t.Context(), path); err == nil {
				t.Error("accepted schema 6 labeled 7")
			}
		}
	}
}
