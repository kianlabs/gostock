package auth

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPepperBackupRoundTrip(t *testing.T) {
	dataDir := t.TempDir()
	pepper, err := createOrReadAdminPepper(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	backup := filepath.Join(t.TempDir(), "pepper.backup")
	passphrase := "frasa sandi uji yang panjang"
	if err := BackupPepper(dataDir, backup, strings.NewReader(passphrase+"\n"+passphrase+"\n")); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(backup)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(raw, pepper) {
		t.Fatal("backup contains plaintext pepper")
	}
	if info, _ := os.Stat(backup); info.Mode().Perm() != 0600 {
		t.Fatalf("backup mode = %v", info.Mode().Perm())
	}
	if err := BackupPepper(dataDir, backup, strings.NewReader(passphrase+"\n"+passphrase+"\n")); err == nil {
		t.Fatal("backup overwrote existing file")
	}
	// Uji frasa sandi salah sebelum memulihkan ke direktori kosong.
	restored := t.TempDir()
	if err := RestorePepper(restored, backup, strings.NewReader("frasa sandi yang salah\n")); err == nil {
		t.Fatal("restore accepted wrong passphrase")
	}
	if err := RestorePepper(restored, backup, strings.NewReader(passphrase+"\n")); err != nil {
		t.Fatal(err)
	}
	got, err := readAdminPepper(restored)
	if err != nil || !bytes.Equal(got, pepper) {
		t.Fatalf("restored pepper mismatch: %v", err)
	}
	// Pemulihan tidak boleh mengganti pepper aktif.
	if err := RestorePepper(restored, backup, strings.NewReader(passphrase+"\n")); err == nil {
		t.Fatal("restore overwrote active pepper")
	}
	tampered := filepath.Join(t.TempDir(), "tampered.backup")
	raw[len(raw)-1] ^= 1
	if err := os.WriteFile(tampered, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if err := RestorePepper(t.TempDir(), tampered, strings.NewReader(passphrase+"\n")); err == nil {
		t.Fatal("restore accepted tampered backup")
	}
}

func TestPerClientLoginBucket(t *testing.T) {
	auth := &Admin{maxFailures: 5, lockout: 15 * time.Minute}
	now := time.Now()
	for i := 0; i < 4; i++ {
		if blocked := auth.recordClientFailure("login:203.0.113.1", now); blocked != 0 {
			t.Fatalf("blocked early at %d", i)
		}
	}
	if blocked := auth.recordClientFailure("login:203.0.113.1", now); blocked <= now.Unix() {
		t.Fatal("fifth failure did not block the client")
	}
	// Batas klien lain dan perubahan PIN harus tetap terpisah.
	if auth.clientBlockedUntil("login:203.0.113.2", now) != 0 {
		t.Fatal("other client blocked")
	}
	if auth.clientBlockedUntil("pin:203.0.113.1", now) != 0 {
		t.Fatal("pin-change bucket blocked by login failures")
	}
	auth.clearClientFailures("login:203.0.113.1")
	if auth.clientBlockedUntil("login:203.0.113.1", now) != 0 {
		t.Fatal("success did not clear bucket")
	}
	// Header Cloudflare hanya berlaku jika diaktifkan.
	request := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
	request.RemoteAddr = "127.0.0.1:1234"
	request.Header.Set("CF-Connecting-IP", "203.0.113.9")
	if auth.clientKey(request) != "127.0.0.1" {
		t.Fatal("untrusted CF header honored")
	}
	auth.trustCloudflareIP = true
	if auth.clientKey(request) != "203.0.113.9" {
		t.Fatal("trusted CF header ignored")
	}
}

// Saat penuh, pencatatan dan pemeriksaan blokir harus memakai bucket bersama yang sama.
func TestLoginLimiterOverflowConsistent(t *testing.T) {
	auth := &Admin{maxFailures: 5, lockout: 15 * time.Minute, limiter: map[string]*loginBucket{}}
	now := time.Now()
	for i := 0; i < maxLoginBuckets; i++ {
		auth.limiter[fmt.Sprintf("login:10.0.%d.%d", i/256, i%256)] = &loginBucket{failures: 1, firstFailure: now.Unix()}
	}
	for i := 0; i < 5; i++ {
		auth.recordClientFailure("login:203.0.113.50", now)
	}
	if auth.clientBlockedUntil("login:203.0.113.50", now) <= now.Unix() {
		t.Fatal("new client at capacity recorded failures but is not blocked")
	}
	// Setelah penggantian bucket, kegagalan klien lama tidak boleh memblokir klien baru.
	if auth.clientBlockedUntil("login:203.0.113.51", now) != 0 {
		t.Fatal("unrelated new client blocked through shared overflow")
	}
	if len(auth.limiter) > maxLoginBuckets+1 {
		t.Fatalf("limiter unbounded: %d buckets", len(auth.limiter))
	}
	auth.clearClientFailures("login:203.0.113.50")
	if auth.clientBlockedUntil("login:203.0.113.50", now) != 0 {
		t.Fatal("success did not clear own bucket")
	}
	// Bersihkan bucket kedaluwarsa untuk membuka kapasitas.
	later := now.Add(31 * time.Minute)
	auth.recordClientFailure("login:198.51.100.7", later)
	if _, ok := auth.limiter["login:198.51.100.7"]; !ok {
		t.Fatal("expired buckets were not pruned for a new client")
	}
}

// Header Cloudflare hanya dipercaya dari koneksi loopback.
func TestClientKeyTrustedProxyBoundary(t *testing.T) {
	auth := &Admin{trustCloudflareIP: true}
	cases := []struct{ remote, header, want string }{
		{"127.0.0.1:1234", "203.0.113.9", "203.0.113.9"},
		{"[::1]:1234", "2001:db8::1", "2001:db8::1"},
		{"127.0.0.1:1234", "::ffff:203.0.113.9", "203.0.113.9"},
		{"192.168.1.20:1234", "203.0.113.9", "192.168.1.20"},
		{"203.0.113.1:1234", "198.51.100.2", "203.0.113.1"},
		{"127.0.0.1:1234", "", "127.0.0.1"},
		{"127.0.0.1:1234", "bukan-ip", "127.0.0.1"},
		{"127.0.0.1:1234", "fe80::1%eth0", "127.0.0.1"},
	}
	for _, tc := range cases {
		request := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
		request.RemoteAddr = tc.remote
		if tc.header != "" {
			request.Header.Set("CF-Connecting-IP", tc.header)
		}
		if got := auth.clientKey(request); got != tc.want {
			t.Errorf("clientKey(%s, %q) = %q, want %q", tc.remote, tc.header, got, tc.want)
		}
	}
}

// Nama berkas tak terduga pada bagian data melanggar kontrak JSON.
