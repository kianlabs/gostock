package server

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

	"github.com/kianlabs/gostock/internal/customers"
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
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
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
		"index.html":                      "<html></html>",
		"manifest.webmanifest":            "{}",
		"favicon-v2.svg":                  "<svg/>",
		"assets/index-AbCd1234.js":        "x",
		"assets/apple-touch-icon-v2.png":  "x",
		"assets/icon-maskable-512-v2.png": "x",
		"assets/plain.js":                 "x",
		"catalog/poster.jpg":              "x",
	} {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
	}
	router := newRouter(f.db, dir)
	for _, test := range []struct {
		path, cache, contentType string
	}{
		{"/", "no-cache", ""},
		{"/assets/index-AbCd1234.js", "public, max-age=31536000, immutable", "text/javascript; charset=utf-8"},
		{"/assets/plain.js", "no-cache", "text/javascript; charset=utf-8"},
		{"/manifest.webmanifest", "no-cache", "application/manifest+json; charset=utf-8"},
		{"/favicon-v2.svg", "no-cache", "image/svg+xml"},
		{"/assets/apple-touch-icon-v2.png", "no-cache", "image/png"},
		{"/assets/icon-maskable-512-v2.png", "no-cache", "image/png"},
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
	handler := SecurityHeaders(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}), true)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/", nil))
	if got := response.Header().Get("Strict-Transport-Security"); got != "max-age=86400" {
		t.Fatalf("HSTS = %q, want conservative one-day rollout without includeSubDomains/preload", got)
	}
}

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
