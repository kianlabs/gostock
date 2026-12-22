package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/auth"
)

const authFixturePIN = "670219"

type adminFixture struct {
	db  *sql.DB
	dir string
}

func newAdminFixture(t *testing.T) adminFixture {
	return adminFixture{db: newInventoryFixture(t).db, dir: t.TempDir()}
}

func (f adminFixture) configure(t *testing.T, pin string, reset bool) {
	t.Helper()
	if err := auth.ConfigurePIN(t.Context(), f.db, f.dir, strings.NewReader(pin+"\n"+pin+"\n"), reset); err != nil {
		t.Fatal(err)
	}
}

func (f adminFixture) auth(t *testing.T, secure bool) *auth.Admin {
	t.Helper()
	a, err := auth.New(f.db, f.dir, secure)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func authTestRequest(router http.Handler, method, path, body string, cookie *http.Cookie, origin string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if cookie != nil {
		req.AddCookie(cookie)
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	return res
}

func authTestLogin(t *testing.T, router http.Handler, pin string) *http.Cookie {
	t.Helper()
	res := authTestRequest(router, "POST", "/api/auth/login", `{"pin":"`+pin+`"}`, nil, "")
	requireInventoryStatus(t, res, 200)
	return res.Result().Cookies()[0]
}

func TestAdminForwardedHeadersDoNotChangeTrust(t *testing.T) {
	f := newAdminFixture(t)
	f.configure(t, authFixturePIN, false)
	auth := f.auth(t, true)
	router := buildRouter(NewProductRepository(f.db), auth)
	router.GET("/test-client", func(c *gin.Context) { c.String(200, c.ClientIP()) })
	for _, path := range []string{"/test-client", "/api/orders", "/api/photos/invalid", "/catalog/posters/test.jpg"} {
		req := httptest.NewRequest("GET", path, nil)
		req.RemoteAddr = "127.0.0.1:40000"
		for _, name := range []string{"X-Forwarded-For", "X-Real-IP", "CF-Connecting-IP"} {
			req.Header.Set(name, "192.0.2.10")
		}
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if path == "/test-client" {
			if res.Body.String() != "127.0.0.1" {
				t.Error("untrusted client header was used")
			}
		} else if res.Code != 401 || res.Header().Get("Cache-Control") != "private, no-store" {
			t.Errorf("%s: status %d", path, res.Code)
		}
	}
}

func TestServerRouterPrivateOperations(t *testing.T) {
	admin := newAdminFixture(t)
	admin.configure(t, authFixturePIN, false)
	repo := NewProductRepository(admin.db)
	f := inventoryFixture{t, admin.db, newRouter(repo)}
	model := f.createModel()
	v := f.createMotif(model, `[{"size":"M","stock":3}]`).Variants[0]
	c := createMVPCustomer(t, f, CustomerInput{Name: "Pelanggan Uji", Phone: "081234567890"})
	body, err := json.Marshal(mvpOrderInput(c.ID, OrderSelection{VariantID: v.ID, Quantity: 2}))
	if err != nil {
		t.Fatal(err)
	}
	router := newServerRouter(repo, t.TempDir(), admin.auth(t, false))
	check := func(cookie *http.Cookie, origin string, want int) {
		t.Helper()
		req := httptest.NewRequest("POST", "/api/orders", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", "router-order")
		if cookie != nil {
			req.AddCookie(cookie)
		}
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		requireInventoryStatus(t, res, want)
	}
	private := func(cookie *http.Cookie) {
		t.Helper()
		for _, path := range []string{"/api/customers", model + "/stock", "/api/photos/fixture"} {
			method := "GET"
			if path == model+"/stock" {
				method = "POST"
			}
			res := authTestRequest(router, method, path, "", cookie, "")
			requireInventoryStatus(t, res, 401)
			if res.Header().Get("Cache-Control") != "private, no-store" {
				t.Errorf("cache %s", path)
			}
		}
	}
	private(nil)
	check(nil, "", 401)
	session := authTestLogin(t, router, authFixturePIN)
	check(session, "https://other.example", 403)
	f.count("SELECT COUNT(*) FROM orders", 0)
	assertMVPStock(t, f, model, 3, 0)
	check(session, "", 201)
	check(session, "", 201)
	requireInventoryStatus(t, authTestRequest(router, "POST", "/api/auth/lock", "", session, ""), 204)
	check(session, "", 401)
	private(session)
	f.count("SELECT COUNT(*) FROM orders", 1)
	assertMVPStock(t, f, model, 3, 2)
}
