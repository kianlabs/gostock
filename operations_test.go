package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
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
	handler := withSecurityHeaders(healthHandler(db))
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
	if w.Code != http.StatusServiceUnavailable || w.Body.String() != "Database unavailable\n" {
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
