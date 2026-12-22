package main

import (
	"bytes"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Harga varian nol bisa membuat barang diserahkan gratis.
func TestVariantPriceZeroRejectedEverywhere(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	response := f.multipart(http.MethodPost, model+"/motifs",
		`[{"name":"","variants":[{"size":"M","price":0,"stock":2}]}]`, "")
	requireInventoryStatus(t, response, http.StatusBadRequest)
	motif := f.createMotif(model, `[{"size":"M","stock":2}]`)
	variant := motif.Variants[0]
	path := fmt.Sprintf("%s/motifs/%d/variants", model, motif.ID)
	response = f.json(http.MethodPost, path, `{"size":"L","price":0,"stock":1}`, "")
	requireInventoryStatus(t, response, http.StatusBadRequest)
	response = f.json(http.MethodPatch, fmt.Sprintf("%s/%d", path, variant.ID),
		`{"size":"M","price":0,"expected":{"size":"M","price":71000,"uses_default_price":true,"stock":2}}`, "")
	requireInventoryStatus(t, response, http.StatusBadRequest)
	// Harga null tetap mengikuti harga model.
	response = f.json(http.MethodPost, path, `{"size":"L","price":null,"stock":1}`, "")
	requireInventoryStatus(t, response, http.StatusCreated)
}

func TestLegacyZeroPriceCannotBeOrderedButHistoryStays(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	motif := f.createMotif(model, `[{"size":"M","stock":2}]`)
	variant := motif.Variants[0]
	if _, err := f.db.Exec("UPDATE variants SET price=0, uses_default_price=0 WHERE id=?", variant.ID); err != nil {
		t.Fatal(err)
	}
	customer := createMVPCustomer(t, f, CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	body := fmt.Sprintf(`{"customer_id":%d,"owner":"Kyan","channel":"btc","payment_status":"unpaid","payment_method":"cash","shipping_fee":0,"items":[{"variant_id":%d,"quantity":1}]}`, customer.ID, variant.ID)
	response := f.json(http.MethodPost, "/api/orders", body, "legacy-zero")
	requireInventoryStatus(t, response, http.StatusBadRequest)
	f.count("SELECT COUNT(*) FROM orders", 0)
	f.count(fmt.Sprintf("SELECT reserved FROM variants WHERE id=%d", variant.ID), 0)
	// Harga lama harus bisa dikembalikan ke harga bawaan.
	path := fmt.Sprintf("%s/motifs/%d/variants/%d", model, motif.ID, variant.ID)
	response = f.json(http.MethodPatch, path,
		`{"size":"M","price":null,"expected":{"size":"M","price":0,"uses_default_price":false,"stock":2}}`, "")
	requireInventoryStatus(t, response, http.StatusOK)
}

func TestStrictJSONAndContentType(t *testing.T) {
	f := newInventoryFixture(t)
	response := f.json(http.MethodPost, "/api/products", `{"name":"X","price":1000,"subtotal":1}`, "")
	requireInventoryStatus(t, response, http.StatusBadRequest)
	response = sendInventoryRequest(f.router, http.MethodPost, "/api/products", "text/plain", "",
		strings.NewReader(`{"name":"X","price":1000}`))
	requireInventoryStatus(t, response, http.StatusUnsupportedMediaType)
	if !strings.Contains(response.Body.String(), "Format permintaan harus JSON") {
		t.Fatalf("415 body = %s", response.Body)
	}
	// Parameter charset tetap sah.
	response = sendInventoryRequest(f.router, http.MethodPost, "/api/products", "application/json; charset=utf-8", "",
		strings.NewReader(`{"name":"X","price":1000}`))
	requireInventoryStatus(t, response, http.StatusCreated)
	model := f.createModel()
	response = f.json(http.MethodDelete, model, `{"force":true}`, "")
	requireInventoryStatus(t, response, http.StatusBadRequest)
	response = f.json(http.MethodGet, "/api/tidak-ada", "", "")
	requireInventoryStatus(t, response, http.StatusNotFound)
	if !strings.Contains(response.Body.String(), "Alamat tidak ditemukan") {
		t.Fatalf("404 body = %s", response.Body)
	}
	response = f.json(http.MethodPut, "/api/products", `{}`, "")
	requireInventoryStatus(t, response, http.StatusMethodNotAllowed)
}

func TestStaticCacheAndManifestMIME(t *testing.T) {
	f := newInventoryFixture(t)
	dir := t.TempDir()
	for name, content := range map[string]string{
		"index.html":               "<html></html>",
		"manifest.webmanifest":     "{}",
		"favicon.svg":              "<svg/>",
		"assets/index-AbCd1234.js": "x",
		"assets/plain.js":          "x",
		"catalog/poster.jpg":       "x",
	} {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
	}
	router := newRouter(NewProductRepository(f.db), dir)
	for _, test := range []struct {
		path, cache, contentType string
	}{
		{"/", "no-cache", ""},
		{"/assets/index-AbCd1234.js", "public, max-age=31536000, immutable", "text/javascript; charset=utf-8"},
		{"/assets/plain.js", "no-cache", "text/javascript; charset=utf-8"},
		{"/manifest.webmanifest", "no-cache", "application/manifest+json; charset=utf-8"},
		{"/favicon.svg", "no-cache", "image/svg+xml"},
	} {
		response := sendInventoryRequest(router, http.MethodGet, test.path, "", "", nil)
		requireInventoryStatus(t, response, http.StatusOK)
		if got := response.Header().Get("Cache-Control"); got != test.cache {
			t.Errorf("%s cache = %q, want %q", test.path, got, test.cache)
		}
		if test.contentType != "" && response.Header().Get("Content-Type") != test.contentType {
			t.Errorf("%s content-type = %q, want %q", test.path, response.Header().Get("Content-Type"), test.contentType)
		}
	}
}

func TestHSTSWhenPublicHTTPS(t *testing.T) {
	handler := withSecurityHeaders(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}), true)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/", nil))
	if got := response.Header().Get("Strict-Transport-Security"); got != "max-age=86400" {
		t.Fatalf("HSTS = %q, want conservative one-day rollout without includeSubDomains/preload", got)
	}
}

func TestPepperBackupRoundTrip(t *testing.T) {
	dataDir := t.TempDir()
	pepper, err := createOrReadAdminPepper(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	backup := filepath.Join(t.TempDir(), "pepper.backup")
	passphrase := "frasa sandi uji yang panjang"
	if err := backupPepper(dataDir, backup, strings.NewReader(passphrase+"\n"+passphrase+"\n")); err != nil {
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
	if err := backupPepper(dataDir, backup, strings.NewReader(passphrase+"\n"+passphrase+"\n")); err == nil {
		t.Fatal("backup overwrote existing file")
	}
	// Uji frasa sandi salah sebelum memulihkan ke direktori kosong.
	restored := t.TempDir()
	if err := restorePepper(restored, backup, strings.NewReader("frasa sandi yang salah\n")); err == nil {
		t.Fatal("restore accepted wrong passphrase")
	}
	if err := restorePepper(restored, backup, strings.NewReader(passphrase+"\n")); err != nil {
		t.Fatal(err)
	}
	got, err := readAdminPepper(restored)
	if err != nil || !bytes.Equal(got, pepper) {
		t.Fatalf("restored pepper mismatch: %v", err)
	}
	// Pemulihan tidak boleh mengganti pepper aktif.
	if err := restorePepper(restored, backup, strings.NewReader(passphrase+"\n")); err == nil {
		t.Fatal("restore overwrote active pepper")
	}
	tampered := filepath.Join(t.TempDir(), "tampered.backup")
	raw[len(raw)-1] ^= 1
	if err := os.WriteFile(tampered, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if err := restorePepper(t.TempDir(), tampered, strings.NewReader(passphrase+"\n")); err == nil {
		t.Fatal("restore accepted tampered backup")
	}
}

func TestPerClientLoginBucket(t *testing.T) {
	auth := &adminAuth{maxFailures: 5, lockout: 15 * time.Minute}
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
	auth := &adminAuth{maxFailures: 5, lockout: 15 * time.Minute, limiter: map[string]*loginBucket{}}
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
	auth := &adminAuth{trustCloudflareIP: true}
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
func TestMultipartDataFilenameContract(t *testing.T) {
	f := newInventoryFixture(t)
	// Fixture memakai nama bawaan Blob. Pastikan nama berkas sembarang ditolak.
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="data"; filename="data.json"`},
		"Content-Type":        {"application/json"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write([]byte(`{"name":"X","price":1000}`)); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	response := sendInventoryRequest(f.router, http.MethodPost, "/api/products", writer.FormDataContentType(), "bad-name", &body)
	requireInventoryStatus(t, response, http.StatusBadRequest)
	f.count("SELECT COUNT(*) FROM products", 0)
}
