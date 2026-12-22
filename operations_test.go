package main

import (
	"bytes"
	"crypto/tls"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kianlabs/gostock/internal/backup"
	"github.com/kianlabs/gostock/internal/database"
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
	db, err := database.Open(filepath.Join(t.TempDir(), "gostock.db"))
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
	if err := database.Migrate(db); err != nil {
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

func TestBackupAndPepperRecoveryIsolated(t *testing.T) {
	ctx := t.Context()
	liveDir := t.TempDir()
	liveDBPath := filepath.Join(liveDir, "gostock.db")
	db, err := database.Open(liveDBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := database.Migrate(db); err != nil {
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
	if err := backup.Create(ctx, liveDBPath, backupPath); err != nil {
		t.Fatal(err)
	}
	if err := backup.Verify(ctx, backupPath); err != nil {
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
	if err := backup.Verify(ctx, truncated); err == nil {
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
	restoredDB, err := database.Open(withPepperDBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer restoredDB.Close()
	if err := database.Migrate(restoredDB); err != nil {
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
	recoveredDB, err := database.Open(withoutPepperDBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer recoveredDB.Close()
	if err := database.Migrate(recoveredDB); err != nil {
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
