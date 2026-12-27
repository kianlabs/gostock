package server

import (
	"bytes"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/notifications"
	"github.com/kianlabs/gostock/internal/orders"
)

const (
	notificationDeviceA = "11111111-1111-4111-8111-111111111111"
	notificationDeviceB = "22222222-2222-4222-8222-222222222222"
)

func notificationKeys(t *testing.T) (string, string) {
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

func subscribeDevice(t *testing.T, f inventoryFixture, deviceID, endpoint string) {
	t.Helper()
	p256dh, auth := notificationKeys(t)
	body := fmt.Sprintf(`{"device_id":%q,"endpoint":%q,"keys":{"p256dh":%q,"auth":%q}}`,
		deviceID, endpoint, p256dh, auth)
	response := f.json(http.MethodPut, "/api/notifications/subscriptions", body, "")
	requireInventoryStatus(t, response, http.StatusOK)
}

func orderRequestWithDevice(t *testing.T, f inventoryFixture, path, key, deviceID string, body any) *httptest.ResponseRecorder {
	t.Helper()
	encoded, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(encoded))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Idempotency-Key", key)
	if deviceID != "" {
		request.Header.Set("X-Device-ID", deviceID)
	}
	response := httptest.NewRecorder()
	f.router.ServeHTTP(response, request)
	return response
}

// Tiga peristiwa notifikasi lahir dari mutasi pesanan sungguhan, perangkat
// sumber dikecualikan, dan replay idempoten tidak menggandakan peristiwa.
func TestNotificationEventsFromOrderMutations(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	variant := f.createMotif(model, `[{"size":"M","stock":10}]`).Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Bu Sari", Phone: "081234567890"})
	subscribeDevice(t, f, notificationDeviceA, "https://fcm.googleapis.com/fcm/send/a")
	subscribeDevice(t, f, notificationDeviceB, "https://fcm.googleapis.com/fcm/send/b")

	input := mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 2})
	response := orderRequestWithDevice(t, f, "/api/orders", "notif-create", notificationDeviceA, input)
	requireInventoryStatus(t, response, http.StatusCreated)
	order := decodeInventoryResponse[orders.OrderReceipt](t, response)
	// Replay dengan kunci dan isi yang sama tidak mencatat peristiwa lagi.
	response = orderRequestWithDevice(t, f, "/api/orders", "notif-create", notificationDeviceA, input)
	requireInventoryStatus(t, response, http.StatusCreated)
	f.count("SELECT COUNT(*) FROM notification_outbox", 1)
	f.count(`SELECT COUNT(*) FROM notification_deliveries d
		JOIN push_subscriptions p ON p.id=d.subscription_id
		WHERE p.device_id='`+notificationDeviceB+`'`, 1)
	f.count(`SELECT COUNT(*) FROM notification_deliveries d
		JOIN push_subscriptions p ON p.id=d.subscription_id
		WHERE p.device_id='`+notificationDeviceA+`'`, 0)

	actionPath := fmt.Sprintf("/api/orders/%d/actions", order.ID)
	actions := []struct {
		key  string
		body orders.OrderAction
	}{
		{"notif-add", orders.OrderAction{
			Action: "add_items", ExpectedRevision: 1,
			Items: []orders.OrderSelection{{VariantID: variant.ID, Quantity: 1}},
		}},
		{"notif-reduce", orders.OrderAction{
			Action: "reduce_item", ExpectedRevision: 2,
			ItemID: mvpOrderDetail(t, f, order.ID).Items[0].ID, RemoveQuantity: 1,
		}},
		{"notif-pay", orders.OrderAction{
			Action: "pay", ExpectedRevision: 3, PaymentMethod: "cash",
			ConfirmedTotal: new(int64(142000)),
		}},
		{"notif-cancel", orders.OrderAction{
			Action: "cancel", ExpectedRevision: 4, RefundConfirmed: true,
			ConfirmedTotal: new(int64(142000)),
		}},
	}
	for _, step := range actions {
		response := orderRequestWithDevice(t, f, actionPath, step.key, notificationDeviceA, step.body)
		requireInventoryStatus(t, response, http.StatusOK)
		// Replay tiap aksi juga tidak menggandakan peristiwa.
		response = orderRequestWithDevice(t, f, actionPath, step.key, notificationDeviceA, step.body)
		requireInventoryStatus(t, response, http.StatusOK)
	}
	rows, err := f.db.Query("SELECT event_type, payload FROM notification_outbox ORDER BY id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var types []string
	for rows.Next() {
		var eventType, payload string
		if err := rows.Scan(&eventType, &payload); err != nil {
			t.Fatal(err)
		}
		types = append(types, eventType)
		if !strings.Contains(payload, "Bu Sari") || strings.Contains(payload, "6281234567890") {
			t.Errorf("payload %s tidak aman/sesuai: %s", eventType, payload)
		}
	}
	want := []string{"order_created", "payment_received", "order_cancelled"}
	if fmt.Sprint(types) != fmt.Sprint(want) {
		t.Fatalf("peristiwa tercatat %v, seharusnya %v", types, want)
	}
	f.count("SELECT COUNT(*) FROM notification_deliveries", len(want))
	// Perubahan barang tetap tercatat tepat sekali pada histori bisnis.
	f.count("SELECT COUNT(*) FROM order_events WHERE kind='add_items'", 1)
	f.count("SELECT COUNT(*) FROM order_events WHERE kind='reduce_item'", 1)
}

// Endpoint notifikasi berada di balik autentikasi PIN yang sama.
func TestNotificationEndpointsRequireAuth(t *testing.T) {
	f := newInventoryFixture(t)
	router := buildRouter(f.db, testAdmin(t, f.db, false), nil, notifications.NewEphemeral(f.db))
	for _, probe := range []struct{ method, path, body string }{
		{http.MethodGet, "/api/notifications/config", ""},
		{http.MethodGet, "/api/notifications/status?device_id=" + notificationDeviceA, ""},
		{http.MethodPut, "/api/notifications/subscriptions", `{"device_id":"` + notificationDeviceA + `"}`},
		{http.MethodPost, "/api/notifications/subscriptions/disable", `{"device_id":"` + notificationDeviceA + `"}`},
		{http.MethodPost, "/api/notifications/test", `{"device_id":"` + notificationDeviceA + `"}`},
	} {
		response := authTestRequest(router, probe.method, probe.path, probe.body, nil, "")
		requireInventoryStatus(t, response, http.StatusUnauthorized)
	}
	session := authTestLogin(t, router, authFixturePIN)
	response := authTestRequest(router, http.MethodGet, "/api/notifications/config", "", session, "")
	requireInventoryStatus(t, response, http.StatusOK)
	if !strings.Contains(response.Body.String(), "vapid_public_key") {
		t.Fatalf("config tidak memuat kunci publik: %s", response.Body)
	}
	p256dh, auth := notificationKeys(t)
	body := fmt.Sprintf(`{"device_id":%q,"endpoint":"https://fcm.googleapis.com/fcm/send/a","keys":{"p256dh":%q,"auth":%q}}`,
		notificationDeviceA, p256dh, auth)
	response = authTestRequest(router, http.MethodPut, "/api/notifications/subscriptions", body, session, "")
	requireInventoryStatus(t, response, http.StatusOK)
	response = authTestRequest(router, http.MethodPost, "/api/notifications/subscriptions/disable",
		`{"device_id":"`+notificationDeviceA+`"}`, session, "")
	requireInventoryStatus(t, response, http.StatusOK)
	if !strings.Contains(response.Body.String(), `"enabled":false`) {
		t.Fatalf("disable tidak mengembalikan enabled=false: %s", response.Body)
	}
}

func TestPaymentMentionsSynergyQuantity(t *testing.T) {
	for _, mixed := range []bool{false, true} {
		e := newReportEnv(t, "Uji")
		input := synergyOrder(e.customer, orders.SynergyInput{StoreID: e.stores["Uji"].ID, ItemName: "Blus", Quantity: 3, SharePrice: i64(85000)})
		if mixed {
			input.Items = []orders.OrderSelection{{VariantID: e.variantID, Quantity: 2}}
		}
		id := createMVPOrder(t, e.f, input, nextKey("mixed")).ID
		e.pay(t, id)
		var payload string
		if err := e.f.db.QueryRow("SELECT payload FROM notification_outbox WHERE order_id=? AND event_type=?", id, notifications.PaymentReceived).Scan(&payload); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(payload, "Blus 3 pcs") || (mixed && !strings.Contains(payload, "5 pcs")) {
			t.Errorf("jumlah Sinergi salah, campuran=%t", mixed)
		}
	}
}
