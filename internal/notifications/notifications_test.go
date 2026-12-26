package notifications

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
)

const (
	deviceA = "11111111-1111-4111-8111-111111111111"
	deviceB = "22222222-2222-4222-8222-222222222222"
	deviceC = "33333333-3333-4333-8333-333333333333"
)

type mockSender struct {
	mu      sync.Mutex
	calls   []string
	handler func(subscription Subscription, payload []byte, call int) (int, time.Duration, error)
}

func (m *mockSender) Send(_ context.Context, subscription Subscription, payload []byte) (int, time.Duration, error) {
	m.mu.Lock()
	m.calls = append(m.calls, subscription.DeviceID)
	call := len(m.calls)
	handler := m.handler
	m.mu.Unlock()
	if handler == nil {
		return http.StatusCreated, 0, nil
	}
	return handler(subscription, payload, call)
}

func (m *mockSender) callsFor(deviceID string) int {
	m.mu.Lock()
	defer m.mu.Unlock()
	count := 0
	for _, call := range m.calls {
		if call == deviceID {
			count++
		}
	}
	return count
}

func newTestService(t *testing.T, sender Sender) (*Service, *sql.DB) {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "gostock.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	seedOrder(t, db)
	service := NewService(db, Keys{}, "", sender)
	return service, db
}

func seedOrder(t *testing.T, db *sql.DB) {
	t.Helper()
	statements := []string{
		`INSERT INTO customers(id,name,phone,address) VALUES (1,'Bu Sari','6281234567890','Jalan Rahasia 1')`,
		`INSERT INTO products(id,name,price) VALUES (1,'Virra',70000),(2,'Nanda',75000)`,
		`INSERT INTO motifs(id,product_id,name,image_url) VALUES (1,1,'Motif 001',''),(2,2,'Motif 001','')`,
		`INSERT INTO variants(id,motif_id,size,price,stock,reserved) VALUES (1,1,'M',70000,10,2),(2,2,'L',75000,10,3)`,
		`INSERT INTO orders(id,customer_id,customer_name,customer_phone,owner,channel,delivery_address,shipping_fee,notes,status,payment_status,payment_method,subtotal,keep_until,created_at,fulfillment_at,updated_at)
			VALUES (1,1,'Bu Sari','6281234567890','Mama','courier','Jalan Rahasia 1',8000,'','keep','unpaid','transfer',365000,9999999999,100,9999999999,100)`,
		`INSERT INTO order_items(id,order_id,variant_id,model_name,motif_name,size,quantity,unit_price)
			VALUES (1,1,1,'Virra','Motif 001','M',2,70000),(2,1,2,'Nanda','Motif 001','L',3,75000)`,
	}
	for _, statement := range statements {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("seed gagal: %v", err)
		}
	}
}

func validKeys(t *testing.T) (string, string) {
	t.Helper()
	private, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	auth := make([]byte, 16)
	if _, err := rand.Read(auth); err != nil {
		t.Fatal(err)
	}
	return base64.RawURLEncoding.EncodeToString(private.PublicKey().Bytes()),
		base64.RawURLEncoding.EncodeToString(auth)
}

func subscribe(t *testing.T, service *Service, deviceID, endpoint string) {
	t.Helper()
	p256dh, auth := validKeys(t)
	err := service.UpsertSubscription(t.Context(), Subscription{
		DeviceID: deviceID, Endpoint: endpoint, P256dh: p256dh, Auth: auth,
	})
	if err != nil {
		t.Fatalf("daftar langganan %s gagal: %v", deviceID, err)
	}
}

func enqueue(t *testing.T, service *Service, event Event) {
	t.Helper()
	err := database.Transact(t.Context(), service.db, func(tx *sql.Tx) error {
		return service.EnqueueTx(t.Context(), tx, event, service.now())
	})
	if err != nil {
		t.Fatalf("catat peristiwa gagal: %v", err)
	}
}

func countRows(t *testing.T, db *sql.DB, query string, args ...any) int {
	t.Helper()
	var count int
	if err := db.QueryRow(query, args...).Scan(&count); err != nil {
		t.Fatalf("hitung baris gagal: %v", err)
	}
	return count
}

func TestSubscriptionCreateUpdateDisableDuplicateEndpoint(t *testing.T) {
	service, db := newTestService(t, &mockSender{})
	endpoint := "https://fcm.googleapis.com/fcm/send/abc"
	subscribe(t, service, deviceA, endpoint)
	subscribe(t, service, deviceA, endpoint)
	if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions"); got != 1 {
		t.Fatalf("langganan ganda tersimpan %d baris, seharusnya 1", got)
	}
	// Perangkat sama, endpoint baru: perpanjangan memperbarui baris yang sama.
	subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/baru")
	if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions WHERE device_id=? AND endpoint LIKE '%/baru'", deviceA); got != 1 {
		t.Fatalf("perpanjangan endpoint tidak memperbarui baris perangkat")
	}
	// Endpoint sama dari perangkat lain: kepemilikan berpindah.
	subscribe(t, service, deviceB, "https://fcm.googleapis.com/fcm/send/baru")
	if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions"); got != 1 {
		t.Fatalf("endpoint yang sama dimiliki %d baris, seharusnya 1", got)
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions WHERE device_id=?", deviceB); got != 1 {
		t.Fatalf("kepemilikan endpoint tidak berpindah ke perangkat baru")
	}
	if err := service.DisableSubscription(t.Context(), deviceB); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions WHERE enabled=0"); got != 1 {
		t.Fatalf("langganan tidak nonaktif setelah disable")
	}
	// Disable perangkat tak terdaftar idempoten; daftar ulang mengaktifkan.
	if err := service.DisableSubscription(t.Context(), deviceC); err != nil {
		t.Fatalf("disable perangkat tak terdaftar seharusnya idempoten: %v", err)
	}
	subscribe(t, service, deviceB, "https://fcm.googleapis.com/fcm/send/baru")
	if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions WHERE enabled=1"); got != 1 {
		t.Fatalf("daftar ulang tidak mengaktifkan langganan")
	}
}

func TestSubscriptionValidationRejectsBadInput(t *testing.T) {
	service, _ := newTestService(t, &mockSender{})
	p256dh, auth := validKeys(t)
	badEndpoints := []string{
		"http://fcm.googleapis.com/fcm/send/abc",
		"https://localhost/push",
		"https://127.0.0.1/push",
		"https://10.0.0.5/push",
		"https://example.com/push",
		"https://fcm.googleapis.com.evil.example/push",
		"https://notify.windows.com/push",
		"https://fcm.googleapis.com:8443/push",
		"https://user:pass@fcm.googleapis.com/push",
		"https://fcm.googleapis.com/push#fragmen",
		"",
	}
	for _, endpoint := range badEndpoints {
		err := service.UpsertSubscription(t.Context(), Subscription{
			DeviceID: deviceA, Endpoint: endpoint, P256dh: p256dh, Auth: auth,
		})
		if err == nil {
			t.Errorf("endpoint %q diterima, seharusnya ditolak", endpoint)
		}
	}
	goodEndpoints := []string{
		"https://fcm.googleapis.com/fcm/send/abc",
		"https://updates.push.services.mozilla.com/wpush/v2/abc",
		"https://sin.notify.windows.com/w/?token=abc",
		"https://web.push.apple.com/abc",
		"https://fcm.googleapis.com:443/fcm/send/abc",
	}
	for _, endpoint := range goodEndpoints {
		if _, err := validateEndpoint(endpoint); err != nil {
			t.Errorf("endpoint sah %q ditolak: %v", endpoint, err)
		}
	}
	badKeys := []struct{ p256dh, auth string }{
		{"bukan-base64!!", auth},
		{base64.RawURLEncoding.EncodeToString(make([]byte, 65)), auth},
		{p256dh, base64.RawURLEncoding.EncodeToString(make([]byte, 8))},
		{p256dh, ""},
	}
	for _, keys := range badKeys {
		err := service.UpsertSubscription(t.Context(), Subscription{
			DeviceID: deviceA, Endpoint: goodEndpoints[0],
			P256dh: keys.p256dh, Auth: keys.auth,
		})
		if err == nil {
			t.Errorf("kunci tidak valid diterima: %+v", keys)
		}
	}
	if err := service.UpsertSubscription(t.Context(), Subscription{
		DeviceID: "bukan-uuid", Endpoint: goodEndpoints[0], P256dh: p256dh, Auth: auth,
	}); err == nil {
		t.Errorf("device_id bukan UUID diterima")
	}
}

func TestEnqueueBroadcastExcludesSourceAndDisabled(t *testing.T) {
	service, db := newTestService(t, &mockSender{})
	subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/a")
	subscribe(t, service, deviceB, "https://fcm.googleapis.com/fcm/send/b")
	subscribe(t, service, deviceC, "https://fcm.googleapis.com/fcm/send/c")
	if err := service.DisableSubscription(t.Context(), deviceC); err != nil {
		t.Fatal(err)
	}
	enqueue(t, service, Event{
		OrderID: 1, Type: OrderCreated, SourceDeviceID: deviceA,
		Items: []ItemDelta{{VariantID: 1, Quantity: 2}},
	})
	if got := countRows(t, db, "SELECT COUNT(*) FROM notification_outbox"); got != 1 {
		t.Fatalf("outbox berisi %d baris, seharusnya 1", got)
	}
	if got := countRows(t, db, `SELECT COUNT(*) FROM notification_deliveries d
		JOIN push_subscriptions p ON p.id=d.subscription_id WHERE p.device_id=?`, deviceB); got != 1 {
		t.Fatalf("perangkat lain tidak menerima baris pengiriman")
	}
	if got := countRows(t, db, `SELECT COUNT(*) FROM notification_deliveries d
		JOIN push_subscriptions p ON p.id=d.subscription_id WHERE p.device_id IN (?,?)`, deviceA, deviceC); got != 0 {
		t.Fatalf("perangkat sumber/nonaktif ikut menerima %d baris pengiriman", got)
	}
	// Header rusak tidak mengecualikan siapa pun yang aktif.
	enqueue(t, service, Event{
		OrderID: 1, Type: PaymentReceived, SourceDeviceID: "bukan-uuid",
	})
	if got := countRows(t, db, "SELECT COUNT(*) FROM notification_deliveries WHERE outbox_id=2"); got != 2 {
		t.Fatalf("sumber tidak valid mengecualikan perangkat: %d baris, seharusnya 2", got)
	}
}

func TestPayloadForEachEventType(t *testing.T) {
	service, db := newTestService(t, &mockSender{})
	subscribe(t, service, deviceB, "https://fcm.googleapis.com/fcm/send/b")
	events := []Event{
		{OrderID: 1, Type: OrderCreated, Items: []ItemDelta{
			{ModelName: "Virra", Quantity: 2}, {ModelName: "Nanda", Quantity: 3}}},
		{OrderID: 1, Type: OrderItemsAdded, Items: []ItemDelta{{VariantID: 1, Quantity: 1}}},
		{OrderID: 1, Type: OrderItemsReduced, Items: []ItemDelta{
			{VariantID: 2, ModelName: "Nanda", Quantity: 1}}},
		{OrderID: 1, Type: PaymentReceived},
		{OrderID: 1, Type: OrderCancelled},
	}
	for _, event := range events {
		enqueue(t, service, event)
	}
	rows, err := db.Query("SELECT event_type, payload FROM notification_outbox ORDER BY id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	wantBody := map[string][]string{
		"order_created":    {},
		"payment_received": {"Bu Sari", "lunas Rp373.000", "total 5 pcs"},
		"order_cancelled":  {"Bu Sari", "total 5 pcs"},
	}
	seen := 0
	for rows.Next() {
		var eventType, raw string
		if err := rows.Scan(&eventType, &raw); err != nil {
			t.Fatal(err)
		}
		var payload Payload
		if err := json.Unmarshal([]byte(raw), &payload); err != nil {
			t.Fatalf("payload %s bukan JSON sah: %v", eventType, err)
		}
		if payload.OrderID != 1 || payload.EventType != eventType ||
			payload.URL != "/#/pesanan/1" || payload.Title == "" {
			t.Errorf("payload %s tidak lengkap: %+v", eventType, payload)
		}
		if eventType == "order_created" &&
			(payload.Title != "Pesanan masuk atas nama Bu Sari" || payload.Body != "") {
			t.Errorf("payload pesanan masuk = %+v, seharusnya satu kalimat tanpa isi", payload)
		}
		fragments, enabled := wantBody[eventType]
		if !enabled {
			t.Fatalf("jenis push nonaktif tercatat: %s", eventType)
		}
		for _, fragment := range fragments {
			if !strings.Contains(payload.Body, fragment) {
				t.Errorf("isi payload %s = %q, seharusnya memuat %q", eventType, payload.Body, fragment)
			}
		}
		if strings.Contains(raw, "6281234567890") || strings.Contains(raw, "Jalan Rahasia") {
			t.Errorf("payload %s membocorkan telepon/alamat: %s", eventType, raw)
		}
		seen++
	}
	if seen != len(wantBody) {
		t.Fatalf("payload tercatat %d, seharusnya %d", seen, len(wantBody))
	}
}

func TestEnqueueRollbackLeavesNoEvent(t *testing.T) {
	service, db := newTestService(t, &mockSender{})
	subscribe(t, service, deviceB, "https://fcm.googleapis.com/fcm/send/b")
	err := database.Transact(t.Context(), db, func(tx *sql.Tx) error {
		if err := service.EnqueueTx(t.Context(), tx, Event{
			OrderID: 1, Type: OrderCreated,
		}, service.now()); err != nil {
			return err
		}
		return errors.New("mutasi gagal")
	})
	if err == nil {
		t.Fatal("transaksi seharusnya gagal")
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM notification_outbox"); got != 0 {
		t.Fatalf("rollback meninggalkan %d peristiwa", got)
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM notification_deliveries"); got != 0 {
		t.Fatalf("rollback meninggalkan %d pengiriman", got)
	}
}

func TestVAPIDKeysPersistAndPermissions(t *testing.T) {
	dir := t.TempDir()
	first, err := LoadOrCreateKeys(dir)
	if err != nil {
		t.Fatal(err)
	}
	second, err := LoadOrCreateKeys(dir)
	if err != nil {
		t.Fatal(err)
	}
	if first != second || first.Public == "" || first.Private == "" {
		t.Fatalf("kunci VAPID tidak persisten: %+v vs %+v", first, second)
	}
	info, err := os.Stat(filepath.Join(dir, vapidFileName))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatalf("izin berkas kunci = %o, seharusnya 600", info.Mode().Perm())
	}
	// Berkas rusak menghentikan pemuatan, bukan mengganti kunci diam-diam.
	if err := os.WriteFile(filepath.Join(dir, vapidFileName), []byte("rusak"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadOrCreateKeys(dir); err == nil {
		t.Fatal("berkas kunci rusak diterima")
	}
	// Berkas hilang: kunci baru dibuat (langganan lama menjadi tidak valid).
	if err := os.Remove(filepath.Join(dir, vapidFileName)); err != nil {
		t.Fatal(err)
	}
	third, err := LoadOrCreateKeys(dir)
	if err != nil {
		t.Fatal(err)
	}
	if third.Public == first.Public {
		t.Fatal("kunci baru seharusnya berbeda dari kunci yang hilang")
	}
}

func TestPushClientGuards(t *testing.T) {
	client := pushHTTPClient()
	if client.Timeout != 10*time.Second {
		t.Fatalf("timeout klien push = %v, seharusnya 10 detik", client.Timeout)
	}
	if err := client.CheckRedirect(nil, nil); !errors.Is(err, http.ErrUseLastResponse) {
		t.Fatalf("pengalihan push tidak ditolak: %v", err)
	}
	for _, raw := range []string{"127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1",
		"169.254.1.1", "::1", "fe80::1", "0.0.0.0"} {
		if isPublicIP(netip.MustParseAddr(raw)) {
			t.Errorf("alamat %s dianggap publik", raw)
		}
	}
	if !isPublicIP(netip.MustParseAddr("142.250.1.1")) {
		t.Error("alamat publik ditolak")
	}
	// Pengirim menolak endpoint asing sebelum jaringan disentuh.
	keys, err := LoadOrCreateKeys(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	sender := newWebPushSender(keys, "")
	p256dh, auth := validKeys(t)
	_, _, err = sender.Send(t.Context(), Subscription{
		Endpoint: "https://example.com/push", P256dh: p256dh, Auth: auth,
	}, []byte("{}"))
	if !errors.Is(err, errPermanentSend) {
		t.Fatalf("endpoint asing tidak ditolak permanen: %v", err)
	}
}

func TestNotificationHTTPContractAndLimits(t *testing.T) {
	gin.SetMode(gin.TestMode)
	service, db := newTestService(t, &mockSender{})
	keys, err := LoadOrCreateKeys(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	service.keys = keys
	router := gin.New()
	service.Register(router)

	request := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		return res
	}
	res := request(http.MethodGet, "/api/notifications/config", "")
	if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), keys.Public) {
		t.Fatalf("config = %d %s", res.Code, res.Body)
	}
	p256dh, auth := validKeys(t)
	body := `{"device_id":"` + deviceA + `","endpoint":"https://fcm.googleapis.com/fcm/send/a","keys":{"p256dh":"` + p256dh + `","auth":"` + auth + `"}}`
	res = request(http.MethodPut, "/api/notifications/subscriptions", body)
	if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), `"enabled":true`) {
		t.Fatalf("daftar langganan = %d %s", res.Code, res.Body)
	}
	res = request(http.MethodPost, "/api/notifications/subscriptions/disable",
		`{"device_id":"`+deviceA+`"}`)
	if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), `"enabled":false`) {
		t.Fatalf("nonaktifkan langganan = %d %s", res.Code, res.Body)
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions WHERE enabled=0"); got != 1 {
		t.Fatal("langganan tidak nonaktif di basis data")
	}
	// Body melebihi batas ditolak.
	res = request(http.MethodPut, "/api/notifications/subscriptions",
		`{"device_id":"`+deviceA+`","endpoint":"https://fcm.googleapis.com/`+strings.Repeat("a", 5000)+`"}`)
	if res.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("body besar = %d, seharusnya 413", res.Code)
	}
	// Batas laju registrasi.
	service.limiterMax = 1
	service.limiterCount = 0
	service.limiterWindow = 0
	if res := request(http.MethodPut, "/api/notifications/subscriptions", body); res.Code != http.StatusOK {
		t.Fatalf("registrasi pertama = %d", res.Code)
	}
	if res := request(http.MethodPut, "/api/notifications/subscriptions", body); res.Code != http.StatusTooManyRequests {
		t.Fatalf("registrasi melebihi batas = %d, seharusnya 429", res.Code)
	}
}

func TestNotificationStatusAndTestPush(t *testing.T) {
	gin.SetMode(gin.TestMode)
	sender := &mockSender{}
	service, db := newTestService(t, sender)
	keys, err := LoadOrCreateKeys(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	service.keys = keys
	router := gin.New()
	service.Register(router)

	request := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		return res
	}

	// Belum terdaftar: status false, test 409.
	statusRes := request(http.MethodGet, "/api/notifications/status?device_id="+deviceA, "")
	if statusRes.Code != http.StatusOK || !strings.Contains(statusRes.Body.String(), `"server_subscribed":false`) {
		t.Fatalf("status awal = %d %s", statusRes.Code, statusRes.Body)
	}
	res := request(http.MethodPost, "/api/notifications/test", `{"device_id":"`+deviceA+`"}`)
	if res.Code != http.StatusConflict {
		t.Fatalf("test tanpa langganan = %d, want 409", res.Code)
	}

	// Daftarkan deviceA.
	p256dh, auth := validKeys(t)
	subBody := `{"device_id":"` + deviceA + `","endpoint":"https://fcm.googleapis.com/fcm/send/secret-endpoint","keys":{"p256dh":"` + p256dh + `","auth":"` + auth + `"}}`
	if r := request(http.MethodPut, "/api/notifications/subscriptions", subBody); r.Code != http.StatusOK {
		t.Fatalf("register = %d %s", r.Code, r.Body)
	}
	statusRes = request(http.MethodGet, "/api/notifications/status?device_id="+deviceA, "")
	if statusRes.Code != http.StatusOK || !strings.Contains(statusRes.Body.String(), `"server_subscribed":true`) || !strings.Contains(statusRes.Body.String(), `"active_devices":1`) {
		t.Fatalf("status aktif = %d %s", statusRes.Code, statusRes.Body)
	}

	// Test sukses diterima push provider (201).
	res = request(http.MethodPost, "/api/notifications/test", `{"device_id":"`+deviceA+`"}`)
	if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), `"accepted":true`) || !strings.Contains(res.Body.String(), "diterima layanan push") {
		t.Fatalf("test push sukses = %d %s", res.Code, res.Body)
	}
	if sender.callsFor(deviceA) != 1 {
		t.Fatalf("expected 1 send call to deviceA, got %d", sender.callsFor(deviceA))
	}

	// Kegagalan transport tidak boleh membocorkan endpoint.
	sender.handler = func(_ Subscription, _ []byte, _ int) (int, time.Duration, error) {
		return 0, 0, &deliveryFailure{category: sendCategoryConnect, err: errors.New("https://fcm.googleapis.com/fcm/send/secret-endpoint")}
	}
	res = request(http.MethodPost, "/api/notifications/test", `{"device_id":"`+deviceA+`"}`)
	if res.Code != http.StatusBadGateway || strings.Contains(res.Body.String(), "secret-endpoint") {
		t.Fatalf("test push transport error = %d %s", res.Code, res.Body)
	}

	// HTTP 410 menonaktifkan langganan.
	sender.handler = func(_ Subscription, _ []byte, _ int) (int, time.Duration, error) {
		return http.StatusGone, 0, nil
	}
	res = request(http.MethodPost, "/api/notifications/test", `{"device_id":"`+deviceA+`"}`)
	if res.Code != http.StatusGone {
		t.Fatalf("test push 410 = %d %s", res.Code, res.Body)
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions WHERE device_id='"+deviceA+"' AND enabled=0"); got != 1 {
		t.Fatal("langganan 410 tidak dinonaktifkan di DB")
	}
	// Rate limit test send.
	service.testLimiterMax = 1
	service.testLimiterCount = 0
	service.testLimiterWindow = 0
	_ = request(http.MethodPost, "/api/notifications/test", `{"device_id":"`+deviceA+`"}`)
	if r := request(http.MethodPost, "/api/notifications/test", `{"device_id":"`+deviceA+`"}`); r.Code != http.StatusTooManyRequests {
		t.Fatalf("rate limit test push = %d, want 429", r.Code)
	}
}
