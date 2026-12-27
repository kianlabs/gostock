package dailyreport

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
	"github.com/kianlabs/gostock/internal/reportlog"
)

const phoneSetting = "whatsapp_phone"

// Get membaca satu snapshot konsisten dengan cutoff default 16.00 WIB.
func Get(ctx context.Context, db *sql.DB, date string, includeCash bool) (Draft, error) {
	return GetWithCutoff(ctx, db, date, DefaultCutoff, includeCash)
}

// GetWithCutoff membaca satu snapshot konsisten. Tanggal yang sudah dikunci
// mengembalikan isi, cutoff aktual, dan teks tersimpan apa adanya.
func GetWithCutoff(ctx context.Context, db *sql.DB, date, cutoff string, includeCash bool) (Draft, error) {
	conn, release, err := database.ReadSnapshot(ctx, db)
	if err != nil {
		return Draft{}, err
	}
	defer release()
	return get(ctx, conn, date, cutoff, includeCash, reportlog.Now().Unix())
}

func get(ctx context.Context, q reportlog.DBTX, date, cutoff string, includeCash bool, now int64) (Draft, error) {
	if _, _, _, err := WindowForCutoff(date, cutoff); err != nil {
		return Draft{}, err
	}
	locked, ok, err := loadLocked(ctx, q, date)
	if err != nil {
		return Draft{}, err
	}
	if ok {
		return locked, nil
	}
	d, err := ComputeWithCutoff(ctx, q, date, cutoff, includeCash, now)
	if err != nil {
		return Draft{}, err
	}
	d.ReviewFingerprint, err = reviewFingerprint(d)
	return d, err
}

// Waktu permintaan boleh berubah selama isi yang ditinjau tetap sama.
func reviewFingerprint(d Draft) (string, error) {
	d.ServerNow = 0
	d.ReviewFingerprint = ""
	body, err := json.Marshal(d)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256(body)), nil
}

func loadLocked(ctx context.Context, q reportlog.DBTX, date string) (Draft, bool, error) {
	var wStart, wEnd, finalized int64
	var payload, text string
	var include int
	var fingerprint string
	err := q.QueryRowContext(ctx, `SELECT window_start,window_end,payload_json,message_text,include_cash,finalized_at,cash_fingerprint
		FROM daily_reports WHERE report_date=?`, date).Scan(&wStart, &wEnd, &payload, &text, &include, &finalized, &fingerprint)
	if errors.Is(err, sql.ErrNoRows) {
		return Draft{}, false, nil
	}
	if err != nil {
		return Draft{}, false, err
	}
	var d Draft
	if err := json.Unmarshal([]byte(payload), &d); err != nil {
		return Draft{}, false, fmt.Errorf("decode snapshot: %w", err)
	}
	d.WindowStart, d.WindowEnd, d.Cutoff = wStart, wEnd, CutoffFromUnix(wEnd)
	d.Status, d.MessageText, d.IncludeCash, d.CanLock, d.LockBlocked = StatusLocked, text, include == 1, false, ""
	d.CanChangeClosed = false
	d.ServerNow = reportlog.Now().Unix()
	info := &LockedInfo{FinalizedAt: finalized, IncludeCash: include == 1}
	day, _ := parseDate(date)
	first, err := d.firstDay()
	if err != nil {
		return Draft{}, false, err
	}
	live, err := loadCashRange(ctx, q, first, day)
	if err != nil {
		return Draft{}, false, err
	}
	if live.Fingerprint != fingerprint {
		info.CashChanged, info.LiveCash = true, live
	}
	d.Locked = info
	return d, true, nil
}

// Lock membuat snapshot immutable dengan cutoff default 16.00 WIB.
func Lock(ctx context.Context, db *sql.DB, date string, includeCash bool, reviewed string) (Draft, error) {
	return LockWithCutoff(ctx, db, date, DefaultCutoff, includeCash, reviewed)
}

var errReviewChanged = errors.New("Isi rekap berubah atau belum ditinjau. Periksa kembali rekap terbaru sebelum mengunci.")

// LockWithCutoff membuat snapshot immutable pada cutoff terpilih. Idempotent:
// tanggal yang sudah terkunci (mis. dari perangkat lain) mengembalikan snapshot
// canonical yang sama tanpa duplikasi.
func LockWithCutoff(ctx context.Context, db *sql.DB, date, cutoff string, includeCash bool, reviewed string) (Draft, error) {
	if _, _, _, err := WindowForCutoff(date, cutoff); err != nil {
		return Draft{}, err
	}
	var result Draft
	err := database.Transact(ctx, db, func(tx *sql.Tx) error {
		if existing, ok, err := loadLocked(ctx, tx, date); err != nil || ok {
			result = existing
			return err
		}
		now, err := reportlog.EffectiveTime(ctx, tx)
		if err != nil {
			return err
		}
		d, err := ComputeWithCutoff(ctx, tx, date, cutoff, includeCash, now)
		if err != nil {
			return err
		}
		if !d.CanLock {
			return fmt.Errorf("%w: %s", database.ErrConflict, d.LockBlocked)
		}
		current, err := reviewFingerprint(d)
		if err != nil {
			return err
		}
		if reviewed != current {
			return errReviewChanged
		}
		payload, err := json.Marshal(d)
		if err != nil {
			return err
		}
		cash := d.Cash
		_, err = tx.ExecContext(ctx, `INSERT INTO daily_reports(report_date,window_start,window_end,include_cash,
			message_text,payload_json,incomplete_count,cash_in,cash_out,cash_entry_count,cash_fingerprint,finalized_at)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, date, d.WindowStart, d.WindowEnd, boolInt(includeCash),
			d.MessageText, string(payload), d.Totals.Incomplete, cash.TotalIn, cash.TotalOut,
			cash.EntryCount, cash.Fingerprint, now)
		if err != nil {
			return err
		}
		result, _, err = loadLocked(ctx, tx, date)
		return err
	})
	return result, err
}

func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

// Reconcile adalah prosedur eksplisit untuk drift: mencatat keadaan sekarang
// pada waktu nyata rekonsiliasi dengan alasan wajib. Tidak mengubah histori.
func Reconcile(ctx context.Context, db *sql.DB, orderID int, note string) (int, error) {
	note = strings.TrimSpace(note)
	if orderID <= 0 || note == "" || len([]rune(note)) > 300 {
		return 0, httpapi.InputError("Pesanan dan alasan rekonsiliasi (maksimal 300 karakter) wajib diisi.")
	}
	var changed int
	err := database.Transact(ctx, db, func(tx *sql.Tx) error {
		var exists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM orders WHERE id=?)", orderID).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return httpapi.NotFoundError("Pesanan tidak ditemukan.")
		}
		var err error
		changed, err = reportlog.Reconcile(ctx, tx, orderID, note)
		return err
	})
	return changed, err
}

func GetPhone(ctx context.Context, db *sql.DB) (string, error) {
	var v string
	err := db.QueryRowContext(ctx, "SELECT value FROM app_settings WHERE key=?", phoneSetting).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return v, err
}

// SetPhone menyimpan nomor ternormalisasi; kosong menghapus pengaturan.
func SetPhone(ctx context.Context, db *sql.DB, raw string, now int64) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		_, err := db.ExecContext(ctx, "DELETE FROM app_settings WHERE key=?", phoneSetting)
		return "", err
	}
	phone, err := NormalizePhone(raw)
	if err != nil {
		return "", err
	}
	_, err = db.ExecContext(ctx, `INSERT INTO app_settings(key,value,updated_at) VALUES(?,?,?)
		ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`, phoneSetting, phone, now)
	return phone, err
}
