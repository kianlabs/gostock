// Package notifications mengelola langganan Web Push, outbox peristiwa
// pesanan, dan worker pengiriman.
//
// Batas kepercayaan: semua perangkat masuk dengan PIN bersama yang sama,
// jadi device_id bukan identitas yang terbukti. Nilai itu hanya dipakai
// untuk (a) mengecualikan perangkat sumber dari siaran peristiwa yang ia
// buat sendiri, dan hanya bila cocok dengan langganan terdaftar, dan
// (b) mengaktifkan/menonaktifkan langganan perangkat itu sendiri. Siapa pun
// yang memegang PIN dan mengetahui device_id perangkat lain dapat
// menonaktifkan notifikasinya atau menekan siaran ke perangkat itu; itu
// batas yang diterima dari model PIN bersama, bukan celah baru.
package notifications

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/SherClockHolmes/webpush-go"
	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
)

const (
	defaultSubject  = "https://stok.kianlabs.my.id"
	workerInterval  = 10 * time.Second
	workerBatchSize = 20
	maxAttempts     = 6
	stalePendingAge = time.Hour
	// retentionAge membatasi peristiwa terminal di outbox; langganan
	// nonaktif punya masa simpan sendiri yang lebih panjang di bawah.
	retentionAge     = 30 * 24 * time.Hour
	registrationBody = 4096
	// Langganan nonaktif baru dihapus setelah lewat 90 hari nonaktif;
	// tepat 90 hari masih dipertahankan (lihat cleanupRetention).
	disabledSubscriptionRetentionAge = 90 * 24 * time.Hour
	// Batas perangkat owner+Mama; mencegah fanout tak terkendali.
	// Perpanjangan perangkat yang sudah aktif dan pemindahan endpoint
	// aktif ke device_id baru tidak menambah jumlah aktif, jadi tetap
	// lolos saat batas penuh (termasuk data lama yang sudah melewatinya).
	maxActiveSubscriptions = 10
)

// retryBackoff adalah jeda setelah percobaan ke-1..ke-5 gagal; percobaan
// ke-6 yang gagal menandai pengiriman gagal permanen.
var retryBackoff = [...]time.Duration{
	time.Minute, 5 * time.Minute, 15 * time.Minute, time.Hour, 6 * time.Hour,
}

type Service struct {
	db      *sql.DB
	keys    Keys
	subject string
	sender  Sender
	now     func() time.Time

	wake    chan struct{}
	running atomic.Bool

	limiterMu     sync.Mutex
	limiterWindow int64
	limiterCount  int
	limiterMax    int

	testLimiterMu     sync.Mutex
	testLimiterWindow int64
	testLimiterCount  int
	testLimiterMax    int
}

// NewService membuat layanan dengan kunci VAPID yang sudah dimuat. Sender nil
// memakai pengirim Web Push sungguhan. Subject kosong memakai bawaan.
func NewService(db *sql.DB, keys Keys, subject string, sender Sender) *Service {
	if subject == "" {
		subject = defaultSubject
	}
	if sender == nil {
		sender = newWebPushSender(keys, subject)
	}
	return &Service{
		db: db, keys: keys, subject: subject, sender: sender,
		now: time.Now, wake: make(chan struct{}, 1), limiterMax: 60, testLimiterMax: 6,
	}
}

// NewEphemeral hanya untuk tes: kunci sementara, langganan tidak bertahan
// melewati restart proses.
func NewEphemeral(db *sql.DB) *Service {
	private, public, err := webpush.GenerateVAPIDKeys()
	keys := Keys{Public: public, Private: private}
	if err != nil {
		// Pembuatan kunci hanya gagal bila sumber acak sistem gagal; dalam
		// keadaan itu layanan tanpa kunci tetap mencatat outbox dan worker
		// menandai pengiriman gagal, bukan menjatuhkan server.
		log.Printf("notifikasi: kunci VAPID sementara gagal dibuat")
	}
	return NewService(db, keys, "", nil)
}

func (s *Service) PublicKey() string { return s.keys.Public }

// Wake meminta worker memeriksa antrean segera setelah commit mutasi
// pesanan, tanpa menunggu ticker. Aman dipanggil kapan pun.
func (s *Service) Wake() {
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

// UpsertSubscription mendaftarkan atau memperbarui langganan satu perangkat
// dan mengaktifkannya. Endpoint yang sama dari perangkat lain berpindah
// kepemilikan ke perangkat ini (baris lama dihapus beserta pengiriman
// tertundanya); perangkat yang sama dengan endpoint baru adalah perpanjangan
// langganan dan memperbarui baris yang sama.
func (s *Service) UpsertSubscription(ctx context.Context, subscription Subscription) error {
	if !validDeviceID(subscription.DeviceID) {
		return httpapi.InputError("ID perangkat tidak valid.")
	}
	endpoint, err := validateEndpoint(subscription.Endpoint)
	if err != nil {
		return err
	}
	p256dh, auth, err := validateKeys(subscription.P256dh, subscription.Auth)
	if err != nil {
		return err
	}
	deviceID := strings.ToLower(subscription.DeviceID)
	now := s.now().Unix()
	return database.Transact(ctx, s.db, func(tx *sql.Tx) error {
		// Cek batas di transaksi yang sama sebelum endpoint lama dihapus:
		// tolak hanya pendaftaran yang benar-benar menambah langganan
		// aktif melewati batas. Perpanjangan perangkat yang sudah aktif
		// dan pemindahan endpoint milik baris aktif lain (mis. pasang
		// ulang aplikasi sehingga device_id berganti) jumlah aktifnya
		// tetap, jadi tidak boleh terkunci batas, termasuk bila data
		// lama sudah melewati batas.
		var active, selfActive, endpointActiveOther int
		if err := tx.QueryRowContext(ctx, `SELECT
			(SELECT COUNT(*) FROM push_subscriptions WHERE enabled=1),
			EXISTS(SELECT 1 FROM push_subscriptions
				WHERE device_id=? AND enabled=1),
			EXISTS(SELECT 1 FROM push_subscriptions
				WHERE endpoint=? AND device_id<>? AND enabled=1)`,
			deviceID, endpoint, deviceID).Scan(&active, &selfActive, &endpointActiveOther); err != nil {
			return fmt.Errorf("hitung langganan aktif: %w", err)
		}
		if active >= maxActiveSubscriptions && selfActive == 0 && endpointActiveOther == 0 {
			return httpapi.InputError("Terlalu banyak perangkat notifikasi aktif.")
		}
		if _, err := tx.ExecContext(ctx,
			"DELETE FROM push_subscriptions WHERE endpoint=? AND device_id<>?",
			endpoint, deviceID); err != nil {
			return fmt.Errorf("pindahkan kepemilikan langganan: %w", err)
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO push_subscriptions
			(device_id,endpoint,p256dh,auth,enabled,created_at,updated_at)
			VALUES (?,?,?,?,1,?,?)
			ON CONFLICT(device_id) DO UPDATE SET
				endpoint=excluded.endpoint, p256dh=excluded.p256dh,
				auth=excluded.auth, enabled=1, updated_at=excluded.updated_at`,
			deviceID, endpoint, p256dh, auth, now, now)
		if err != nil {
			return fmt.Errorf("simpan langganan notifikasi: %w", err)
		}
		return nil
	})
}

// DisableSubscription menonaktifkan langganan perangkat. Idempoten: perangkat
// yang belum terdaftar tetap dianggap nonaktif.
func (s *Service) DisableSubscription(ctx context.Context, deviceID string) error {
	if !validDeviceID(deviceID) {
		return httpapi.InputError("ID perangkat tidak valid.")
	}
	_, err := s.db.ExecContext(ctx,
		"UPDATE push_subscriptions SET enabled=0, updated_at=? WHERE device_id=?",
		s.now().Unix(), strings.ToLower(deviceID))
	if err != nil {
		return fmt.Errorf("nonaktifkan langganan notifikasi: %w", err)
	}
	return nil
}

// EnqueueTx mencatat peristiwa dan baris pengiriman untuk setiap langganan
// aktif selain perangkat sumber, di dalam transaksi mutasi pesanan yang
// sama. Rollback mutasi berarti tidak ada peristiwa; replay idempoten tidak
// mencapai titik ini karena repository pesanan berhenti di replay.
//
// Snapshot payload dibangun dari data transaksi aktual: nama pelanggan dan
// total dibaca dari baris pesanan, ringkasan barang dari delta yang
// diberikan pemanggil atau dari stok sendiri dan Sinergi saat ini.
func (s *Service) EnqueueTx(ctx context.Context, tx *sql.Tx, event Event, now time.Time) error {
	if !event.Type.IsValid() || event.OrderID <= 0 {
		return fmt.Errorf("peristiwa notifikasi tidak valid")
	}
	// Perubahan barang tetap dicatat pada order_events, tanpa Web Push.
	if !event.Type.pushEnabled() {
		return nil
	}
	var customerName string
	var subtotal, shippingFee int64
	err := tx.QueryRowContext(ctx,
		"SELECT customer_name, subtotal, shipping_fee FROM orders WHERE id=?",
		event.OrderID).Scan(&customerName, &subtotal, &shippingFee)
	if err != nil {
		return fmt.Errorf("baca pesanan untuk notifikasi: %w", err)
	}
	if event.CustomerName == "" {
		event.CustomerName = customerName
	}
	if event.TotalAmount == 0 {
		event.TotalAmount = subtotal + shippingFee
	}
	items, err := s.resolveItems(ctx, tx, event)
	if err != nil {
		return err
	}
	event.Items = items
	payload, err := json.Marshal(buildPayload(event))
	if err != nil {
		return fmt.Errorf("susun payload notifikasi: %w", err)
	}
	source := normalizeDeviceID(event.SourceDeviceID)
	var outboxID int64
	err = tx.QueryRowContext(ctx, `INSERT INTO notification_outbox
		(order_id,event_type,source_device_id,payload,created_at)
		VALUES (?,?,?,?,?) RETURNING id`,
		event.OrderID, string(event.Type), source, string(payload), now.Unix()).Scan(&outboxID)
	if err != nil {
		return fmt.Errorf("catat outbox notifikasi: %w", err)
	}
	// Pengecualian perangkat sumber hanya berlaku bila device_id cocok
	// dengan langganan terdaftar; nilai asing tidak mengecualikan siapa pun.
	if _, err := tx.ExecContext(ctx, `INSERT INTO notification_deliveries
		(outbox_id,subscription_id,status,attempts,next_retry_at,created_at,updated_at)
		SELECT ?, id, 'pending', 0, ?, ?, ? FROM push_subscriptions
		WHERE enabled=1 AND device_id<>?`,
		outboxID, now.Unix(), now.Unix(), now.Unix(), source); err != nil {
		return fmt.Errorf("catat pengiriman notifikasi: %w", err)
	}
	return nil
}

func (s *Service) resolveItems(ctx context.Context, tx *sql.Tx, event Event) ([]ItemDelta, error) {
	if len(event.Items) == 0 {
		rows, err := tx.QueryContext(ctx, `SELECT model_name, quantity, 0 FROM order_items WHERE order_id=?
			UNION ALL
			SELECT item_name, quantity, 1 FROM synergy_items
			WHERE order_id=? AND (fulfillment_status NOT IN ('cancelled','returned') OR (? AND fulfillment_status='cancelled'))`,
			event.OrderID, event.OrderID, event.Type == OrderCancelled)
		if err != nil {
			return nil, fmt.Errorf("baca barang pesanan untuk notifikasi: %w", err)
		}
		defer rows.Close()
		var items []ItemDelta
		for rows.Next() {
			var item ItemDelta
			if err := rows.Scan(&item.ModelName, &item.Quantity, &item.Synergy); err != nil {
				return nil, err
			}
			items = append(items, item)
		}
		return items, rows.Err()
	}
	items := make([]ItemDelta, len(event.Items))
	copy(items, event.Items)
	for i := range items {
		if items[i].ModelName != "" || items[i].VariantID <= 0 {
			continue
		}
		err := tx.QueryRowContext(ctx, `SELECT p.name FROM variants v
			JOIN motifs m ON m.id=v.motif_id JOIN products p ON p.id=m.product_id
			WHERE v.id=?`, items[i].VariantID).Scan(&items[i].ModelName)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("baca nama model untuk notifikasi: %w", err)
		}
	}
	return items, nil
}

// Register memasang endpoint notifikasi. Autentikasi ditangani
// middleware auth yang melindungi semua /api/*.
func (s *Service) Register(router *gin.Engine) {
	group := router.Group("/api/notifications")
	group.GET("/config", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"vapid_public_key": s.keys.Public})
	})
	group.GET("/status", s.subscriptionStatus)
	group.PUT("/subscriptions", s.registerSubscription)
	group.POST("/subscriptions/disable", s.disableSubscription)
	group.POST("/test", s.sendTestNotification)
}

func (s *Service) subscriptionStatus(c *gin.Context) {
	deviceID := strings.TrimSpace(c.Query("device_id"))
	serverSubscribed := false
	if validDeviceID(deviceID) {
		var exists int
		err := s.db.QueryRowContext(c.Request.Context(),
			"SELECT EXISTS(SELECT 1 FROM push_subscriptions WHERE device_id=? AND enabled=1)",
			strings.ToLower(deviceID)).Scan(&exists)
		if err != nil {
			httpapi.WriteError(c, fmt.Errorf("periksa status notifikasi: %w", err))
			return
		}
		serverSubscribed = exists == 1
	}
	var activeDevices int
	if err := s.db.QueryRowContext(c.Request.Context(),
		"SELECT COUNT(*) FROM push_subscriptions WHERE enabled=1").Scan(&activeDevices); err != nil {
		httpapi.WriteError(c, fmt.Errorf("hitung perangkat notifikasi: %w", err))
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"server_subscribed": serverSubscribed,
		"active_devices":    activeDevices,
		"vapid_configured":  len(s.keys.Public) >= 20,
	})
}

func (s *Service) allowTestSend() bool {
	s.testLimiterMu.Lock()
	defer s.testLimiterMu.Unlock()
	window := s.now().Unix() / 60
	if window != s.testLimiterWindow {
		s.testLimiterWindow = window
		s.testLimiterCount = 0
	}
	if s.testLimiterCount >= s.testLimiterMax {
		return false
	}
	s.testLimiterCount++
	return true
}

func (s *Service) sendTestNotification(c *gin.Context) {
	if !s.allowTestSend() {
		c.Header("Retry-After", "60")
		c.JSON(http.StatusTooManyRequests, gin.H{"error": "Terlalu banyak notifikasi tes dalam satu menit. Tunggu sebentar lalu coba lagi."})
		return
	}
	var input struct {
		DeviceID string `json:"device_id"`
	}
	if err := readLimitedJSON(c, &input); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	if !validDeviceID(input.DeviceID) {
		httpapi.WriteError(c, httpapi.InputError("ID perangkat tidak valid."))
		return
	}
	deviceID := strings.ToLower(input.DeviceID)
	var sub Subscription
	err := s.db.QueryRowContext(c.Request.Context(),
		"SELECT id, device_id, endpoint, p256dh, auth, enabled FROM push_subscriptions WHERE device_id=? AND enabled=1",
		deviceID).Scan(&sub.ID, &sub.DeviceID, &sub.Endpoint, &sub.P256dh, &sub.Auth, &sub.Enabled)
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusConflict, gin.H{"error": "Perangkat ini belum terdaftar aktif di server. Matikan lalu aktifkan ulang notifikasi."})
		return
	}
	if err != nil {
		httpapi.WriteError(c, fmt.Errorf("baca langganan tes: %w", err))
		return
	}
	payload, err := json.Marshal(Payload{
		Title:     "Tes notifikasi GoStock",
		Body:      "Permintaan push ke perangkat ini berhasil diterima.",
		EventType: "test",
		URL:       "/#/pesanan",
	})
	if err != nil {
		httpapi.WriteError(c, fmt.Errorf("susun payload tes: %w", err))
		return
	}
	sendCtx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	status, _, sendErr := s.sender.Send(sendCtx, sub, payload)
	if sendErr != nil {
		category := sendFailureCategory(sendErr)
		c.JSON(http.StatusBadGateway, gin.H{
			"error": fmt.Sprintf("Layanan push gagal dihubungi (%s). Periksa koneksi lalu coba lagi.", category),
		})
		return
	}
	if status == http.StatusNotFound || status == http.StatusGone {
		_, _ = s.db.ExecContext(c.Request.Context(),
			"UPDATE push_subscriptions SET enabled=0, updated_at=? WHERE id=?",
			s.now().Unix(), sub.ID)
		c.JSON(http.StatusGone, gin.H{
			"error": "Langganan perangkat ini sudah kedaluwarsa. Nonaktifkan lalu aktifkan ulang notifikasi.",
		})
		return
	}
	if status < 200 || status >= 300 {
		c.JSON(http.StatusBadGateway, gin.H{
			"error": fmt.Sprintf("Layanan push menolak permintaan (HTTP %d). Coba lagi nanti.", status),
		})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"accepted": true,
		"status":   status,
		"message":  fmt.Sprintf("Permintaan notifikasi tes diterima layanan push (HTTP %d). Periksa layar perangkat ini; jika tidak muncul, cek izin & mode Fokus/Jangan Ganggu.", status),
	})
}

type subscriptionInput struct {
	DeviceID string `json:"device_id"`
	Endpoint string `json:"endpoint"`
	Keys     struct {
		P256dh string `json:"p256dh"`
		Auth   string `json:"auth"`
	} `json:"keys"`
}

func (s *Service) registerSubscription(c *gin.Context) {
	if !s.allowRegistration() {
		c.Header("Retry-After", "60")
		c.JSON(http.StatusTooManyRequests, gin.H{"error": "Terlalu banyak permintaan notifikasi. Coba lagi nanti."})
		return
	}
	var input subscriptionInput
	if err := readLimitedJSON(c, &input); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	err := s.UpsertSubscription(c.Request.Context(), Subscription{
		DeviceID: input.DeviceID, Endpoint: input.Endpoint,
		P256dh: input.Keys.P256dh, Auth: input.Keys.Auth,
	})
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"enabled": true})
}

func (s *Service) disableSubscription(c *gin.Context) {
	if !s.allowRegistration() {
		c.Header("Retry-After", "60")
		c.JSON(http.StatusTooManyRequests, gin.H{"error": "Terlalu banyak permintaan notifikasi. Coba lagi nanti."})
		return
	}
	var input struct {
		DeviceID string `json:"device_id"`
	}
	if err := readLimitedJSON(c, &input); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	if err := s.DisableSubscription(c.Request.Context(), input.DeviceID); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"enabled": false})
}

func readLimitedJSON(c *gin.Context, output any) error {
	if err := httpapi.RequireJSONContentType(c); err != nil {
		return err
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, registrationBody)
	return httpapi.DecodeJSON(c.Request.Body, output)
}

// allowRegistration adalah pembatas laju global sederhana untuk penulisan
// langganan. Alamat klien di balik tunnel adalah loopback sehingga batas
// per-IP tidak bermakna; jumlah perangkat toko kecil dan rekonsiliasi
// frontend jauh di bawah batas ini.
func (s *Service) allowRegistration() bool {
	s.limiterMu.Lock()
	defer s.limiterMu.Unlock()
	window := s.now().Unix() / 60
	if window != s.limiterWindow {
		s.limiterWindow = window
		s.limiterCount = 0
	}
	if s.limiterCount >= s.limiterMax {
		return false
	}
	s.limiterCount++
	return true
}
