package notifications

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func deliveryStatus(t *testing.T, service *Service, deviceID string) (string, int, int64) {
	t.Helper()
	var status string
	var attempts int
	var nextRetry int64
	err := service.db.QueryRow(`SELECT d.status, d.attempts, d.next_retry_at
		FROM notification_deliveries d
		JOIN push_subscriptions p ON p.id=d.subscription_id
		WHERE p.device_id=? ORDER BY d.id DESC LIMIT 1`, deviceID).
		Scan(&status, &attempts, &nextRetry)
	if err != nil {
		t.Fatalf("baca status pengiriman %s gagal: %v", deviceID, err)
	}
	return status, attempts, nextRetry
}

func TestWorkerRetryPerDeviceDoesNotResendSuccess(t *testing.T) {
	sender := &mockSender{handler: func(subscription Subscription, _ []byte, _ int) (int, time.Duration, error) {
		if subscription.DeviceID == deviceB {
			return http.StatusInternalServerError, 0, nil
		}
		return http.StatusCreated, 0, nil
	}}
	service, _ := newTestService(t, sender)
	now := time.Unix(1_800_000_000, 0)
	service.now = func() time.Time { return now }
	subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/a")
	subscribe(t, service, deviceB, "https://fcm.googleapis.com/fcm/send/b")
	enqueue(t, service, Event{OrderID: 1, Type: OrderCreated})

	if _, err := service.processDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	if status, _, _ := deliveryStatus(t, service, deviceA); status != "sent" {
		t.Fatalf("pengiriman sukses berstatus %s", status)
	}
	status, attempts, nextRetry := deliveryStatus(t, service, deviceB)
	if status != "pending" || attempts != 1 || nextRetry != now.Add(time.Minute).Unix() {
		t.Fatalf("pengiriman gagal = %s attempts=%d next=%d, seharusnya pending/1/+1m", status, attempts, nextRetry)
	}
	// Belum jatuh tempo: tidak ada pengiriman ulang ke siapa pun.
	if _, err := service.processDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	if sender.callsFor(deviceA) != 1 || sender.callsFor(deviceB) != 1 {
		t.Fatalf("pengiriman ulang sebelum jatuh tempo: A=%d B=%d",
			sender.callsFor(deviceA), sender.callsFor(deviceB))
	}
	// Jatuh tempo dan penyedia pulih: hanya perangkat gagal yang dikirim ulang.
	sender.handler = nil
	now = now.Add(2 * time.Minute)
	if _, err := service.processDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	if sender.callsFor(deviceA) != 1 || sender.callsFor(deviceB) != 2 {
		t.Fatalf("retry mengirim ulang perangkat sukses: A=%d B=%d",
			sender.callsFor(deviceA), sender.callsFor(deviceB))
	}
	if status, attempts, _ := deliveryStatus(t, service, deviceB); status != "sent" || attempts != 2 {
		t.Fatalf("retry sukses berstatus %s attempts=%d", status, attempts)
	}
}

func TestWorkerPermanentFailureAndMaxAttempts(t *testing.T) {
	sender := &mockSender{handler: func(subscription Subscription, _ []byte, _ int) (int, time.Duration, error) {
		if subscription.DeviceID == deviceA {
			return http.StatusBadRequest, 0, nil
		}
		return 0, 0, errors.New("jaringan putus")
	}}
	service, _ := newTestService(t, sender)
	now := time.Unix(1_800_000_000, 0)
	service.now = func() time.Time { return now }
	subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/a")
	subscribe(t, service, deviceB, "https://fcm.googleapis.com/fcm/send/b")
	enqueue(t, service, Event{OrderID: 1, Type: OrderCreated})

	for attempt := 1; attempt <= maxAttempts; attempt++ {
		if _, err := service.processDue(t.Context()); err != nil {
			t.Fatal(err)
		}
		now = now.Add(24 * time.Hour)
	}
	if status, attempts, _ := deliveryStatus(t, service, deviceA); status != "failed" || attempts != 1 {
		t.Fatalf("kegagalan 400 = %s attempts=%d, seharusnya failed/1", status, attempts)
	}
	if status, attempts, _ := deliveryStatus(t, service, deviceB); status != "failed" || attempts != maxAttempts {
		t.Fatalf("kegagalan jaringan = %s attempts=%d, seharusnya failed/%d", status, attempts, maxAttempts)
	}
	if sender.callsFor(deviceA) != 1 || sender.callsFor(deviceB) != maxAttempts {
		t.Fatalf("jumlah percobaan salah: A=%d B=%d", sender.callsFor(deviceA), sender.callsFor(deviceB))
	}
}

func TestWorkerGoneSubscriptionCleanup(t *testing.T) {
	for _, status := range []int{http.StatusNotFound, http.StatusGone} {
		sender := &mockSender{handler: func(Subscription, []byte, int) (int, time.Duration, error) {
			return status, 0, nil
		}}
		service, db := newTestService(t, sender)
		subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/a")
		enqueue(t, service, Event{OrderID: 1, Type: OrderCreated})
		if _, err := service.processDue(t.Context()); err != nil {
			t.Fatal(err)
		}
		if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions"); got != 0 {
			t.Fatalf("status %d: langganan mati tidak dibersihkan", status)
		}
		if got := countRows(t, db, "SELECT COUNT(*) FROM notification_deliveries"); got != 0 {
			t.Fatalf("status %d: pengiriman langganan mati tidak ikut terhapus", status)
		}
	}
}

func TestWorkerGoneKeepsRenewedEndpoint(t *testing.T) {
	var service *Service
	sender := &mockSender{handler: func(Subscription, []byte, int) (int, time.Duration, error) {
		// Perangkat memperbarui endpoint saat pengiriman lama masih jalan.
		if _, err := service.db.Exec(
			"UPDATE push_subscriptions SET endpoint=? WHERE device_id=?",
			"https://fcm.googleapis.com/fcm/send/baru", deviceA); err != nil {
			t.Fatal(err)
		}
		return http.StatusGone, 0, nil
	}}
	service, sqlDB := newTestService(t, sender)
	subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/lama")
	enqueue(t, service, Event{OrderID: 1, Type: OrderCreated})
	if _, err := service.processDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, sqlDB, "SELECT COUNT(*) FROM push_subscriptions WHERE endpoint LIKE '%/baru'"); got != 1 {
		t.Fatalf("endpoint baru ikut terhapus oleh 410 endpoint lama")
	}
}

func TestWorkerRetryAfterRespected(t *testing.T) {
	sender := &mockSender{handler: func(Subscription, []byte, int) (int, time.Duration, error) {
		return http.StatusTooManyRequests, 30 * time.Minute, nil
	}}
	service, _ := newTestService(t, sender)
	now := time.Unix(1_800_000_000, 0)
	service.now = func() time.Time { return now }
	subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/a")
	enqueue(t, service, Event{OrderID: 1, Type: OrderCreated})
	if _, err := service.processDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	status, _, nextRetry := deliveryStatus(t, service, deviceA)
	if status != "pending" || nextRetry != now.Add(30*time.Minute).Unix() {
		t.Fatalf("Retry-After tidak dihormati: status=%s next=%d", status, nextRetry)
	}
}

func TestWorkerDisabledAfterEnqueueNotSent(t *testing.T) {
	sender := &mockSender{}
	service, _ := newTestService(t, sender)
	subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/a")
	enqueue(t, service, Event{OrderID: 1, Type: OrderCreated})
	if err := service.DisableSubscription(t.Context(), deviceA); err != nil {
		t.Fatal(err)
	}
	if _, err := service.processDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	if sender.callsFor(deviceA) != 0 {
		t.Fatal("notifikasi terkirim ke perangkat yang sudah menonaktifkan")
	}
	if status, _, _ := deliveryStatus(t, service, deviceA); status != "failed" {
		t.Fatalf("pengiriman perangkat nonaktif berstatus %s, seharusnya failed", status)
	}
}

func TestWorkerRestartRecoversPendingAndExpiresStale(t *testing.T) {
	sender := &mockSender{}
	service, db := newTestService(t, sender)
	subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/a")
	enqueue(t, service, Event{OrderID: 1, Type: OrderCreated})

	// Instance baru (restart) mengirim pending yang masih segar.
	restarted := NewService(db, Keys{}, "", sender)
	if _, err := restarted.processDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	if sender.callsFor(deviceA) != 1 {
		t.Fatal("pending tidak terkirim setelah restart")
	}

	// Pending basi (>1 jam) kedaluwarsa saat startup dan tidak dikirim,
	// misalnya basis data hasil restore cadangan lama.
	enqueue(t, service, Event{OrderID: 1, Type: PaymentReceived})
	if _, err := db.Exec("UPDATE notification_outbox SET created_at=created_at-7200 WHERE id=2"); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- restarted.RunWorker(ctx) }()
	deadline := time.Now().Add(2 * time.Second)
	for {
		status, _, _ := deliveryStatus(t, restarted, deviceA)
		if status == "failed" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("pending basi tidak kedaluwarsa, status %s", status)
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("worker berhenti dengan galat: %v", err)
	}
	if sender.callsFor(deviceA) != 1 {
		t.Fatal("notifikasi basi ikut terkirim setelah restart")
	}
}

func TestWorkerGracefulShutdownAndSingleInstance(t *testing.T) {
	started := make(chan struct{})
	var once atomic.Bool
	sender := &mockSender{handler: func(Subscription, []byte, int) (int, time.Duration, error) {
		if once.CompareAndSwap(false, true) {
			close(started)
		}
		return http.StatusCreated, 0, nil
	}}
	service, _ := newTestService(t, sender)
	subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/a")
	enqueue(t, service, Event{OrderID: 1, Type: OrderCreated})

	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- service.RunWorker(ctx) }()
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatal("worker tidak mulai mengirim")
	}
	// Worker kedua pada Service yang sama langsung kembali.
	second := make(chan error, 1)
	go func() { second <- service.RunWorker(t.Context()) }()
	select {
	case err := <-second:
		if err != nil {
			t.Fatalf("worker kedua gagal: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("worker kedua tidak langsung kembali")
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("worker berhenti dengan galat: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("worker tidak berhenti setelah konteks dibatalkan")
	}
}

func TestRetentionCleanupKeepsPending(t *testing.T) {
	service, db := newTestService(t, &mockSender{})
	now := time.Unix(1_800_000_000, 0)
	service.now = func() time.Time { return now }
	subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/a")
	enqueue(t, service, Event{OrderID: 1, Type: OrderCreated})
	enqueue(t, service, Event{OrderID: 1, Type: PaymentReceived})
	old := now.Add(-31 * 24 * time.Hour).Unix()
	if _, err := db.Exec("UPDATE notification_outbox SET created_at=?", old); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("UPDATE notification_deliveries SET status='sent' WHERE outbox_id=1"); err != nil {
		t.Fatal(err)
	}
	if err := service.cleanupRetention(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM notification_outbox"); got != 1 {
		t.Fatalf("retensi menyisakan %d peristiwa, seharusnya 1 (yang pending)", got)
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM notification_outbox WHERE id=2"); got != 1 {
		t.Fatal("peristiwa pending ikut terhapus retensi")
	}
}

type blockingSender struct{ started chan struct{} }

func (b *blockingSender) Send(ctx context.Context, _ Subscription, _ []byte) (int, time.Duration, error) {
	close(b.started)
	<-ctx.Done()
	return 0, 0, ctx.Err()
}

// Shutdown di tengah pengiriman membatalkan panggilan jaringan dan
// menjadwalkan ulang, bukan menggantung atau menandai terkirim.
func TestWorkerShutdownDuringSendReschedules(t *testing.T) {
	sender := &blockingSender{started: make(chan struct{})}
	service, _ := newTestService(t, sender)
	subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/a")
	enqueue(t, service, Event{OrderID: 1, Type: OrderCreated})
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- service.RunWorker(ctx) }()
	select {
	case <-sender.started:
	case <-time.After(2 * time.Second):
		t.Fatal("pengiriman tidak mulai")
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("worker berhenti dengan galat: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("worker menggantung saat shutdown di tengah pengiriman")
	}
	if status, attempts, _ := deliveryStatus(t, service, deviceA); status != "pending" || attempts != 1 {
		t.Fatalf("pengiriman terputus = %s attempts=%d, seharusnya pending/1", status, attempts)
	}
}

// Batas aktif 10 perangkat: perangkat ke-11 ditolak, perpanjangan
// perangkat yang sudah aktif tetap lolos saat batas penuh, dan langganan
// nonaktif baru dibersihkan setelah lewat 90 hari (tepat 90 hari masih
// dipertahankan).
func TestSubscriptionCapAndDisabledPurge(t *testing.T) {
	service, db := newTestService(t, &mockSender{})
	now := time.Unix(1_800_000_000, 0)
	service.now = func() time.Time { return now }
	for i := 0; i < 10; i++ {
		device := "11111111-1111-4111-8111-1111111111" + string(rune('0'+i/10)) + string(rune('0'+i%10))
		subscribe(t, service, device, "https://fcm.googleapis.com/fcm/send/cap"+device[len(device)-2:])
	}
	p256dh, auth := validKeys(t)
	err := service.UpsertSubscription(t.Context(), Subscription{
		DeviceID: deviceB, Endpoint: "https://fcm.googleapis.com/fcm/send/lebih",
		P256dh: p256dh, Auth: auth,
	})
	if err == nil {
		t.Fatal("langganan ke-11 seharusnya ditolak")
	}
	// Perangkat yang sudah aktif tetap bisa memperbarui endpoint.
	subscribe(t, service, "11111111-1111-4111-8111-111111111100", "https://fcm.googleapis.com/fcm/send/cap00-baru")
	if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions WHERE enabled=1"); got != 10 {
		t.Fatalf("langganan aktif = %d, seharusnya tetap 10", got)
	}
	if err := service.DisableSubscription(t.Context(), "11111111-1111-4111-8111-111111111100"); err != nil {
		t.Fatal(err)
	}
	setDisabledAge := func(age time.Duration) {
		t.Helper()
		if _, err := db.Exec("UPDATE push_subscriptions SET updated_at=? WHERE enabled=0",
			now.Add(-age).Unix()); err != nil {
			t.Fatal(err)
		}
	}
	// Belum lewat 90 hari dan tepat 90 hari: masih dipertahankan.
	for _, age := range []time.Duration{90*24*time.Hour - time.Second, 90 * 24 * time.Hour} {
		setDisabledAge(age)
		if err := service.cleanupRetention(t.Context()); err != nil {
			t.Fatal(err)
		}
		if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions WHERE enabled=0"); got != 1 {
			t.Fatalf("langganan nonaktif berumur %v ikut terhapus", age)
		}
	}
	// Lewat 90 hari: dibersihkan.
	setDisabledAge(90*24*time.Hour + time.Second)
	if err := service.cleanupRetention(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions WHERE enabled=0"); got != 0 {
		t.Fatalf("langganan nonaktif lewat 90 hari tidak dibersihkan: %d", got)
	}
}

// Pemindahan endpoint aktif ke device_id baru (pasang ulang/clear storage)
// dan perpanjangan perangkat aktif tidak menambah jumlah aktif, jadi tetap
// lolos saat batas penuh maupun saat data lama sudah melewati batas.
// Pendaftaran yang benar-benar menambah aktif tetap ditolak.
func TestSubscriptionCapTransferAndLegacyRenewal(t *testing.T) {
	service, db := newTestService(t, &mockSender{})
	for i := 0; i < 10; i++ {
		device := fmt.Sprintf("11111111-1111-4111-8111-%012d", i)
		subscribe(t, service, device, fmt.Sprintf("https://fcm.googleapis.com/fcm/send/cap%02d", i))
	}
	activeCount := func() int {
		return countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions WHERE enabled=1")
	}
	// Batas penuh: endpoint aktif yang sama dari device_id baru berpindah
	// kepemilikan, jumlah aktif tetap 10 dan baris lama hilang.
	subscribe(t, service, deviceB, "https://fcm.googleapis.com/fcm/send/cap00")
	if got := activeCount(); got != 10 {
		t.Fatalf("langganan aktif setelah pemindahan = %d, seharusnya tetap 10", got)
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions WHERE device_id=?",
		"11111111-1111-4111-8111-000000000000"); got != 0 {
		t.Fatalf("baris perangkat lama masih ada setelah pemindahan: %d", got)
	}
	// Data lama di atas batas: sisipkan langsung melewati cap.
	for i := 0; i < 2; i++ {
		if _, err := db.Exec(`INSERT INTO push_subscriptions
			(device_id,endpoint,p256dh,auth,enabled,created_at,updated_at)
			VALUES (?,?,?,?,1,0,0)`,
			fmt.Sprintf("11111111-1111-4111-8111-%012d", 100+i),
			fmt.Sprintf("https://fcm.googleapis.com/fcm/send/legacy%d", i),
			"legacy", "legacy"); err != nil {
			t.Fatal(err)
		}
	}
	if got := activeCount(); got != 12 {
		t.Fatalf("langganan aktif lama = %d, seharusnya 12", got)
	}
	// Perpanjangan perangkat yang sudah aktif tetap lolos di atas batas.
	subscribe(t, service, deviceB, "https://fcm.googleapis.com/fcm/send/cap00-baru")
	if got := activeCount(); got != 12 {
		t.Fatalf("langganan aktif setelah perpanjangan = %d, seharusnya tetap 12", got)
	}
	// Pemindahan endpoint aktif juga tetap lolos di atas batas.
	subscribe(t, service, deviceC, "https://fcm.googleapis.com/fcm/send/cap01")
	if got := activeCount(); got != 12 {
		t.Fatalf("langganan aktif setelah pemindahan lama = %d, seharusnya tetap 12", got)
	}
	// Perangkat yang benar-benar baru tetap ditolak di atas batas.
	p256dh, auth := validKeys(t)
	err := service.UpsertSubscription(t.Context(), Subscription{
		DeviceID: deviceA, Endpoint: "https://fcm.googleapis.com/fcm/send/benar-benar-baru",
		P256dh: p256dh, Auth: auth,
	})
	if err == nil {
		t.Fatal("perangkat baru di atas batas seharusnya ditolak")
	}
	if got := activeCount(); got != 12 {
		t.Fatalf("langganan aktif setelah penolakan = %d, seharusnya tetap 12", got)
	}
}

// Registrasi bersamaan tidak boleh menembus batas 10 perangkat aktif.
func TestSubscriptionCapConcurrentRegistration(t *testing.T) {
	service, db := newTestService(t, &mockSender{})
	p256dh, auth := validKeys(t)
	const attempts = 25
	results := make(chan error, attempts)
	var wg sync.WaitGroup
	for i := 0; i < attempts; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			results <- service.UpsertSubscription(context.Background(), Subscription{
				DeviceID: fmt.Sprintf("11111111-1111-4111-8111-%012d", i),
				Endpoint: fmt.Sprintf("https://fcm.googleapis.com/fcm/send/serentak-%d", i),
				P256dh:   p256dh, Auth: auth,
			})
		}(i)
	}
	wg.Wait()
	close(results)
	accepted, rejected := 0, 0
	for err := range results {
		if err == nil {
			accepted++
		} else {
			rejected++
		}
	}
	if accepted != 10 || rejected != attempts-10 {
		t.Fatalf("registrasi serentak diterima=%d ditolak=%d, seharusnya 10/%d",
			accepted, rejected, attempts-10)
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM push_subscriptions WHERE enabled=1"); got != 10 {
		t.Fatalf("langganan aktif = %d, seharusnya 10", got)
	}
}

// Simulasikan outbox pending dari binary lama. Tidak ada push untuk perubahan
// barang, tetapi histori lama tetap ada dan pesanan baru tetap terkirim.
func TestWorkerSuppressesLegacyItemChangePush(t *testing.T) {
	sender := &mockSender{}
	service, db := newTestService(t, sender)
	subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/a")
	now := service.now().Unix()
	for _, typ := range []EventType{OrderItemsAdded, OrderItemsReduced} {
		result, err := db.Exec(`INSERT INTO notification_outbox(order_id,event_type,payload,created_at) VALUES(1,?,'{}',?)`, typ, now)
		if err != nil {
			t.Fatal(err)
		}
		id, err := result.LastInsertId()
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(`INSERT INTO notification_deliveries(outbox_id,subscription_id,next_retry_at,created_at,updated_at)
    SELECT ?,id,?,?,? FROM push_subscriptions`, id, now, now, now); err != nil {
			t.Fatal(err)
		}
	}
	enqueue(t, service, Event{OrderID: 1, Type: OrderCreated})
	if _, err := service.processDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := sender.callsFor(deviceA); got != 1 {
		t.Fatalf("hanya pesanan baru boleh dikirim, got %d", got)
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM notification_outbox WHERE event_type IN ('order_items_added','order_items_reduced')"); got != 2 {
		t.Fatalf("histori notifikasi lama hilang: %d", got)
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM notification_deliveries WHERE status='failed' AND attempts=0"); got != 2 {
		t.Fatalf("antrean lama harus dihentikan tanpa kirim: %d", got)
	}
	if got := countRows(t, db, "SELECT COUNT(*) FROM notification_deliveries WHERE status='sent'"); got != 1 {
		t.Fatalf("push pesanan baru tidak terkirim: %d", got)
	}
}
