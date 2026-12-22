package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
)

const authFixturePIN = "670219"

type adminFixture struct {
	db  *sql.DB
	dir string
	now time.Time
}

func newAdminFixture(t *testing.T) *adminFixture {
	t.Helper()
	for _, name := range []string{"GOSTOCK_PIN_MAX_ATTEMPTS", "GOSTOCK_PIN_LOCKOUT", "GOSTOCK_SESSION_MAX_AGE", "GOSTOCK_SESSION_IDLE"} {
		t.Setenv(name, "")
	}
	dir := t.TempDir()
	db, err := database.Open(filepath.Join(dir, "auth-test.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	return &adminFixture{db: db, dir: dir, now: time.Now().Truncate(time.Second)}
}

func (f *adminFixture) auth(t *testing.T, secure bool) *adminAuth {
	t.Helper()
	auth, err := newAdminAuth(f.db, f.dir, secure)
	if err != nil {
		t.Fatal(err)
	}
	auth.now = func() time.Time { return f.now }
	return auth
}

func (f *adminFixture) configure(t *testing.T, pin string, reset bool) {
	t.Helper()
	if err := configureAdminPIN(t.Context(), f.db, f.dir, strings.NewReader(pin+"\n"+pin+"\n"), reset); err != nil {
		t.Fatal(err)
	}
}

func authTestRequest(router http.Handler, method, path, body string, cookie *http.Cookie, origin string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	if cookie != nil {
		request.AddCookie(cookie)
	}
	if origin != "" {
		request.Header.Set("Origin", origin)
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	return response
}

func authTestServer(a *adminAuth) http.Handler {
	router := gin.New()
	router.Use(a.protect)
	a.register(router)
	router.GET("/api/orders", func(c *gin.Context) { c.Status(http.StatusNoContent) })
	router.GET("/api/photos/:photo", func(c *gin.Context) { c.Status(http.StatusNoContent) })
	router.GET("/catalog/posters/fixture.jpg", func(c *gin.Context) { c.Status(http.StatusNoContent) })
	return router
}

func authTestLogin(t *testing.T, router http.Handler, pin string) *http.Cookie {
	t.Helper()
	body, err := json.Marshal(map[string]string{"pin": pin})
	if err != nil {
		t.Fatal(err)
	}
	response := authTestRequest(router, http.MethodPost, "/api/auth/login", string(body), nil, "")
	cookies := response.Result().Cookies()
	if response.Code != http.StatusOK || len(cookies) != 1 {
		t.Fatalf("login: status=%d response=%s", response.Code, response.Body.String())
	}
	return cookies[0]
}

func TestAdminPINSetupSessionAccessAndDeviceRevocation(t *testing.T) {
	fixture := newAdminFixture(t)
	a := fixture.auth(t, true)
	router := authTestServer(a)

	res := authTestRequest(router, http.MethodGet, "/api/auth/session", "", nil, "")
	var session authStatus
	if err := json.Unmarshal(res.Body.Bytes(), &session); err != nil || res.Code != http.StatusOK || session.Configured || session.Authenticated {
		t.Fatalf("unconfigured session: status=%d body=%s err=%v", res.Code, res.Body.String(), err)
	}
	for _, path := range []string{"/api/orders", "/api/photos/fixture", "/catalog/posters/fixture.jpg"} {
		res = authTestRequest(router, http.MethodGet, path, "", nil, "")
		if res.Code != http.StatusUnauthorized || res.Header().Get("Cache-Control") != "private, no-store" {
			t.Errorf("unauthenticated %s: status=%d cache=%s", path, res.Code, res.Header().Get("Cache-Control"))
		}
	}
	fixture.configure(t, authFixturePIN, false)
	a = fixture.auth(t, true)
	router = authTestServer(a)
	file, err := os.Stat(filepath.Join(fixture.dir, adminPepperName))
	if err != nil || file.Mode().Perm() != 0600 || file.Size() != adminPepperBytes {
		t.Fatalf("pepper mode or size invalid: %v", err)
	}

	first := authTestLogin(t, router, authFixturePIN)
	second := authTestLogin(t, router, authFixturePIN)
	if first.Name != "__Host-gostock_session" || !first.Secure || !first.HttpOnly || first.SameSite != http.SameSiteStrictMode ||
		first.Path != "/" || first.Domain != "" || first.Value == second.Value {
		t.Fatal("session cookie flags or session separation invalid")
	}
	var stored []byte
	if err := fixture.db.QueryRow("SELECT token_hash FROM admin_sessions LIMIT 1").Scan(&stored); err != nil ||
		len(stored) != 32 || bytes.Equal(stored, []byte(first.Value)) {
		t.Fatal("session token was not stored as a digest")
	}
	for _, path := range []string{"/api/orders", "/api/photos/fixture", "/catalog/posters/fixture.jpg"} {
		res = authTestRequest(router, http.MethodGet, path, "", first, "")
		if res.Code != http.StatusNoContent || res.Header().Get("Cache-Control") != "private, no-store" {
			t.Errorf("authenticated %s: status=%d", path, res.Code)
		}
	}

	res = authTestRequest(router, http.MethodPost, "/api/auth/lock", "", first, "https://other.example")
	if res.Code != http.StatusForbidden {
		t.Fatalf("cross-origin lock status %d", res.Code)
	}
	res = authTestRequest(router, http.MethodPost, "/api/auth/lock", "", first, "")
	if res.Code != http.StatusNoContent {
		t.Fatalf("lock status %d", res.Code)
	}
	if got := authTestRequest(router, http.MethodGet, "/api/orders", "", first, "").Code; got != http.StatusUnauthorized {
		t.Fatalf("locked session status %d", got)
	}
	if got := authTestRequest(router, http.MethodGet, "/api/orders", "", second, "").Code; got != http.StatusNoContent {
		t.Fatalf("other device session status %d", got)
	}
	if got := authTestRequest(router, http.MethodPost, "/api/auth/logout", "", second, "").Code; got != http.StatusNoContent {
		t.Fatalf("logout status %d", got)
	}
	if got := authTestRequest(router, http.MethodGet, "/api/orders", "", second, "").Code; got != http.StatusUnauthorized {
		t.Fatalf("logged-out session status %d", got)
	}
}

func TestAdminPersistentLockoutAndSessionExpiry(t *testing.T) {
	fixture := newAdminFixture(t)
	fixture.configure(t, authFixturePIN, false)
	a := fixture.auth(t, false)
	router := authTestServer(a)
	for i := range a.maxFailures {
		response := authTestRequest(router, http.MethodPost, "/api/auth/login", `{"pin":"000000"}`, nil, "")
		want := http.StatusUnauthorized
		if i == a.maxFailures-1 {
			want = http.StatusTooManyRequests
		}
		if response.Code != want {
			t.Fatalf("attempt %d: want %d, got %d: %s", i+1, want, response.Code, response.Body.String())
		}
	}
	// Batas percobaan global harus bertahan setelah server dimulai ulang.
	a = fixture.auth(t, false)
	router = authTestServer(a)
	res := authTestRequest(router, http.MethodPost, "/api/auth/login", `{"pin":"`+authFixturePIN+`"}`, nil, "")
	if res.Code != http.StatusTooManyRequests || res.Header().Get("Retry-After") == "" {
		t.Fatalf("persistent lockout: status=%d body=%s", res.Code, res.Body.String())
	}
	fixture.now = fixture.now.Add(a.lockout)
	idle := authTestLogin(t, router, authFixturePIN)
	active := authTestLogin(t, router, authFixturePIN)
	fixture.now = fixture.now.Add(a.sessionIdle / 2)
	if got := authTestRequest(router, http.MethodGet, "/api/orders", "", idle, "").Code; got != http.StatusNoContent {
		t.Fatalf("initial read session status %d", got)
	}
	if got := authTestRequest(router, http.MethodPost, "/api/auth/activity", "", active, "").Code; got != http.StatusNoContent {
		t.Fatalf("active heartbeat status %d", got)
	}
	fixture.now = fixture.now.Add(a.sessionIdle / 2)
	if got := authTestRequest(router, http.MethodGet, "/api/orders", "", idle, "").Code; got != http.StatusUnauthorized {
		t.Fatalf("idle session with read polling status %d", got)
	}
	if got := authTestRequest(router, http.MethodGet, "/api/orders", "", active, "").Code; got != http.StatusNoContent {
		t.Fatalf("extended activity session status %d", got)
	}
	a.sessionIdle, a.sessionAge = time.Hour, time.Minute
	absolute := authTestLogin(t, router, authFixturePIN)
	fixture.now = fixture.now.Add(time.Minute)
	if got := authTestRequest(router, http.MethodGet, "/api/orders", "", absolute, "").Code; got != http.StatusUnauthorized {
		t.Fatalf("absolute-expired session status %d", got)
	}
}

func TestAdminPINChangeAndOfflineRecoveryRevokeAllSessions(t *testing.T) {
	fixture := newAdminFixture(t)
	fixture.configure(t, authFixturePIN, false)
	a := fixture.auth(t, false)
	router := authTestServer(a)
	first := authTestLogin(t, router, authFixturePIN)
	second := authTestLogin(t, router, authFixturePIN)
	const nextPIN = "789012"
	res := authTestRequest(router, http.MethodPost, "/api/auth/pin", `{"current_pin":"000000","new_pin":"`+nextPIN+`"}`, first, "")
	if res.Code != http.StatusUnauthorized || !strings.Contains(res.Body.String(), `"code":"pin"`) {
		t.Fatalf("change with incorrect PIN: %d %s", res.Code, res.Body.String())
	}
	res = authTestRequest(router, http.MethodPost, "/api/auth/pin", `{"current_pin":"`+authFixturePIN+`","new_pin":"`+nextPIN+`"}`, first, "")
	if res.Code != http.StatusNoContent {
		t.Fatalf("change PIN: %d %s", res.Code, res.Body.String())
	}
	for _, cookie := range []*http.Cookie{first, second} {
		if got := authTestRequest(router, http.MethodGet, "/api/orders", "", cookie, "").Code; got != http.StatusUnauthorized {
			t.Fatalf("session not revoked after PIN change: %d", got)
		}
	}
	if got := authTestRequest(router, http.MethodPost, "/api/auth/login", `{"pin":"`+authFixturePIN+`"}`, nil, "").Code; got != http.StatusUnauthorized {
		t.Fatalf("old PIN accepted after change: %d", got)
	}
	old := authTestLogin(t, router, nextPIN)
	fixture.configure(t, authFixturePIN, true)
	if got := authTestRequest(router, http.MethodGet, "/api/orders", "", old, "").Code; got != http.StatusUnauthorized {
		t.Fatalf("session not revoked after PIN recovery: %d", got)
	}
	authTestLogin(t, router, authFixturePIN)
	var events int
	if err := fixture.db.QueryRow("SELECT COUNT(*) FROM admin_security_events").Scan(&events); err != nil || events != 3 {
		t.Fatalf("credential events: count=%d error=%v", events, err)
	}
}

func TestAdminFailedAttemptsAreAtomicAndBounded(t *testing.T) {
	fixture := newAdminFixture(t)
	fixture.configure(t, authFixturePIN, false)
	auth := fixture.auth(t, false)
	cred, err := auth.credential(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	// Uji pembaruan SQLite terpisah dari pembatasan satu proses KDF.
	var group sync.WaitGroup
	outcomes := make(chan error, auth.maxFailures+1)
	for range cap(outcomes) {
		group.Go(func() { outcomes <- auth.failedAttempt(t.Context(), cred, fixture.now) })
	}
	group.Wait()
	close(outcomes)
	wrong, locked := 0, 0
	for err := range outcomes {
		var throttle pinThrottle
		switch {
		case errors.As(err, &throttle):
			locked++
		case errors.Is(err, errPINMismatch):
			wrong++
		default:
			t.Errorf("unexpected attempt result: %v", err)
		}
	}
	if wrong != auth.maxFailures-1 || locked != 2 {
		t.Fatalf("wrong/locked: %d/%d", wrong, locked)
	}
}

func TestAdminForwardedHeadersDoNotChangeTrust(t *testing.T) {
	f := newAdminFixture(t)
	f.configure(t, authFixturePIN, false)
	auth := f.auth(t, true)
	router := buildRouter(auth.repo, auth)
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
