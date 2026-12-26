package notifications

import (
	"context"
	"errors"
	"fmt"
	"log"
	"time"
)

// RunWorker menjalankan worker pengiriman sampai ctx dibatalkan. Hanya satu
// worker yang boleh berjalan pada satu Service; pemanggilan kedua langsung
// kembali. Basis data yang sama juga hanya boleh dilayani satu proses
// server, sama seperti invariant MaxOpenConns(1) yang sudah ada.
//
// Semantik pengiriman adalah at-least-once: bila proses mati setelah
// penyedia menerima push tetapi sebelum status pengiriman diperbarui,
// pengiriman yang sama akan diulang setelah restart dan perangkat dapat
// menerima notifikasi ganda. Jendela duplikasi itu diterima; menghilangkan
// notifikasi pesanan dianggap lebih buruk daripada duplikat sesekali.
//
// Saat startup, pengiriman pending yang peristiwanya lebih tua dari satu jam
// ditandai gagal dan tidak dikirim. Ini mencegah basis data hasil restore
// (atau server yang lama mati) menyiarkan notifikasi basi; cadangan yang
// dibuat lewat perintah backup bahkan tidak memuat pengiriman pending sama
// sekali.
func (s *Service) RunWorker(ctx context.Context) error {
	if !s.running.CompareAndSwap(false, true) {
		return nil
	}
	defer s.running.Store(false)

	if err := s.expireStalePending(ctx, s.now().Add(-stalePendingAge)); err != nil && ctx.Err() == nil {
		log.Printf("notifikasi: kedaluwarsakan antrean lama gagal: %v", err)
	}
	lastCleanup := time.Time{}
	for {
		if time.Since(lastCleanup) >= time.Hour {
			if err := s.cleanupRetention(ctx); err != nil && ctx.Err() == nil {
				log.Printf("notifikasi: pembersihan retensi gagal: %v", err)
			}
			lastCleanup = s.now()
		}
		processed, err := s.processDue(ctx)
		if err != nil && ctx.Err() == nil {
			log.Printf("notifikasi: proses antrean gagal: %v", err)
		}
		if processed >= workerBatchSize && ctx.Err() == nil {
			continue
		}
		timer := time.NewTimer(workerInterval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil
		case <-s.wake:
			timer.Stop()
		case <-timer.C:
		}
	}
}

type dueDelivery struct {
	id             int64
	subscriptionID int64
	attempts       int
	eventType      EventType
	payload        string
	subscription   Subscription
}

// processDue mengirim satu batch pengiriman yang jatuh tempo. Baris dibaca
// lalu koneksi dilepas sebelum panggilan jaringan apa pun, karena basis data
// hanya punya satu koneksi (MaxOpenConns(1)) dan transaksi tidak boleh
// ditahan selama pengiriman.
func (s *Service) processDue(ctx context.Context) (int, error) {
	now := s.now()
	rows, err := s.db.QueryContext(ctx, `SELECT d.id, d.subscription_id, d.attempts,
		o.event_type, o.payload, p.device_id, p.endpoint, p.p256dh, p.auth
		FROM notification_deliveries d
		JOIN notification_outbox o ON o.id=d.outbox_id
		JOIN push_subscriptions p ON p.id=d.subscription_id
		WHERE d.status='pending' AND d.next_retry_at<=?
		ORDER BY d.next_retry_at, d.id LIMIT ?`, now.Unix(), workerBatchSize)
	if err != nil {
		return 0, fmt.Errorf("baca antrean notifikasi: %w", err)
	}
	var batch []dueDelivery
	for rows.Next() {
		var delivery dueDelivery
		if err := rows.Scan(&delivery.id, &delivery.subscriptionID, &delivery.attempts,
			&delivery.eventType, &delivery.payload, &delivery.subscription.DeviceID,
			&delivery.subscription.Endpoint, &delivery.subscription.P256dh,
			&delivery.subscription.Auth); err != nil {
			rows.Close()
			return 0, err
		}
		delivery.subscription.ID = delivery.subscriptionID
		delivery.subscription.Enabled = true
		batch = append(batch, delivery)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return 0, err
	}
	for _, delivery := range batch {
		if ctx.Err() != nil {
			break
		}
		s.deliver(ctx, delivery)
	}
	return len(batch), nil
}

func (s *Service) deliver(ctx context.Context, delivery dueDelivery) {
	// Antrean lama dari binary sebelumnya juga tidak boleh mengirim jenis
	// push yang sudah dinonaktifkan. Simpan histori, tanpa percobaan kirim.
	if !delivery.eventType.pushEnabled() {
		s.updateDelivery(ctx, delivery.id,
			"UPDATE notification_deliveries SET status='failed', updated_at=? WHERE id=? AND status='pending'",
			s.now().Unix(), delivery.id)
		return
	}
	// Periksa ulang keadaan langganan tepat sebelum kirim: perangkat bisa
	// menonaktifkan notifikasi atau memperbarui endpoint setelah batch
	// dibaca.
	var enabled bool
	var current Subscription
	err := s.db.QueryRowContext(ctx, `SELECT enabled, device_id, endpoint, p256dh, auth
		FROM push_subscriptions WHERE id=?`, delivery.subscriptionID).
		Scan(&enabled, &current.DeviceID, &current.Endpoint, &current.P256dh, &current.Auth)
	if err != nil {
		// Langganan hilang berarti baris pengiriman ikut terhapus cascade.
		return
	}
	if !enabled {
		// Dinonaktifkan setelah peristiwa dicatat: jangan kirim, dan jangan
		// biarkan baris ini hidup lagi bila perangkat mengaktifkan ulang.
		now := s.now().Unix()
		s.updateDelivery(ctx, delivery.id,
			"UPDATE notification_deliveries SET status='failed', updated_at=? WHERE id=? AND status='pending'",
			now, delivery.id)
		return
	}
	current.ID = delivery.subscriptionID
	current.Enabled = true

	sendCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	status, retryAfter, sendErr := s.sender.Send(sendCtx, current, []byte(delivery.payload))
	cancel()
	now := s.now()
	attempts := delivery.attempts + 1
	// Log terstruktur kegagalan: hanya kategori, percobaan, dan kode status.
	// Endpoint, kunci, dan payload tidak pernah dicatat; pesan galat mentah
	// transport memuat URL endpoint lengkap.
	switch {
	case sendErr != nil:
		log.Printf("notifikasi: pengiriman gagal category=%s attempt=%d status=%d",
			sendFailureCategory(sendErr), attempts, status)
	case status < 200 || status >= 300:
		log.Printf("notifikasi: pengiriman gagal category=%s attempt=%d status=%d",
			sendCategoryHTTP, attempts, status)
	}

	switch {
	case sendErr == nil && status >= 200 && status < 300:
		s.updateDelivery(ctx, delivery.id,
			"UPDATE notification_deliveries SET status='sent', attempts=?, sent_at=?, last_status_code=?, updated_at=? WHERE id=? AND status='pending'",
			attempts, now.Unix(), status, now.Unix(), delivery.id)
	case status == 404 || status == 410:
		// Langganan sudah mati di penyedia; hapus beserta pengiriman
		// tertundanya. Frontend mendaftarkan ulang bila pengguna membuka
		// aplikasi dan izin masih diberikan.
		if _, err := s.db.ExecContext(ctx,
			"DELETE FROM push_subscriptions WHERE id=? AND endpoint=? AND p256dh=? AND auth=?", delivery.subscriptionID, current.Endpoint, current.P256dh, current.Auth); err != nil {
			log.Printf("notifikasi: hapus langganan mati gagal: %v", err)
		}
	case errors.Is(sendErr, errPermanentSend):
		s.markFailed(ctx, delivery, status)
	case sendErr != nil || status == 429 || status >= 500:
		if attempts >= maxAttempts {
			s.markFailed(ctx, delivery, status)
			return
		}
		delay := retryBackoff[min(attempts-1, len(retryBackoff)-1)]
		if retryAfter > delay {
			delay = min(retryAfter, 24*time.Hour)
		}
		s.updateDelivery(ctx, delivery.id,
			"UPDATE notification_deliveries SET attempts=?, next_retry_at=?, last_status_code=?, updated_at=? WHERE id=? AND status='pending'",
			attempts, now.Add(delay).Unix(), status, now.Unix(), delivery.id)
	default:
		// 4xx lain (400/401/403/413 dan sejenisnya) tidak akan sembuh dengan
		// pengulangan.
		s.markFailed(ctx, delivery, status)
	}
}

func (s *Service) markFailed(ctx context.Context, delivery dueDelivery, status int) {
	now := s.now().Unix()
	s.updateDelivery(ctx, delivery.id,
		"UPDATE notification_deliveries SET status='failed', attempts=?, last_status_code=?, updated_at=? WHERE id=? AND status='pending'",
		delivery.attempts+1, status, now, delivery.id)
}

func (s *Service) updateDelivery(ctx context.Context, id int64, query string, args ...any) {
	// Pembaruan status dicoba dengan konteks terpisah terbatas agar shutdown
	// di tengah pengiriman tidak meninggalkan baris pending yang sebenarnya
	// sudah terkirim, selama basis data masih terbuka.
	updateCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if _, err := s.db.ExecContext(updateCtx, query, args...); err != nil {
		log.Printf("notifikasi: perbarui status pengiriman gagal: %v", err)
	}
}

func (s *Service) expireStalePending(ctx context.Context, cutoff time.Time) error {
	_, err := s.db.ExecContext(ctx, `UPDATE notification_deliveries
		SET status='failed', updated_at=?
		WHERE status='pending' AND outbox_id IN
			(SELECT id FROM notification_outbox WHERE created_at<?)`,
		s.now().Unix(), cutoff.Unix())
	if err != nil {
		return fmt.Errorf("kedaluwarsakan notifikasi lama: %w", err)
	}
	return nil
}

// cleanupRetention menghapus langganan nonaktif yang sudah lewat 90 hari
// (tepat 90 hari dipertahankan: updated_at harus lebih tua dari batas)
// dan peristiwa terminal di outbox yang lebih tua dari 30 hari beserta
// baris pengirimannya (cascade). Peristiwa dengan pengiriman pending
// tidak disentuh.
func (s *Service) cleanupRetention(ctx context.Context) error {
	disabledCutoff := s.now().Add(-disabledSubscriptionRetentionAge).Unix()
	if _, err := s.db.ExecContext(ctx, `DELETE FROM push_subscriptions
		WHERE enabled=0 AND updated_at<?`, disabledCutoff); err != nil {
		return fmt.Errorf("bersihkan langganan nonaktif lama: %w", err)
	}
	cutoff := s.now().Add(-retentionAge).Unix()
	_, err := s.db.ExecContext(ctx, `DELETE FROM notification_outbox
		WHERE created_at<? AND id NOT IN
			(SELECT outbox_id FROM notification_deliveries WHERE status='pending')`,
		cutoff)
	if err != nil {
		return fmt.Errorf("bersihkan notifikasi lama: %w", err)
	}
	return nil
}
