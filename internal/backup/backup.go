package backup

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/privatefile"
	"github.com/kianlabs/gostock/internal/reportlog"
)

// Create snapshot konsisten; sesi dan pengiriman pending dibuang dari salinan.
func Create(ctx context.Context, source, destination string) error {
	directory, err := filepath.EvalSymlinks(filepath.Dir(destination))
	if err != nil {
		return err
	}
	directory, err = filepath.Abs(directory)
	if err != nil {
		return err
	}
	final := filepath.Join(directory, filepath.Base(destination))
	if _, err := os.Lstat(final); err == nil {
		return fmt.Errorf("snapshot destination already exists: %w", os.ErrExist)
	} else if !os.IsNotExist(err) {
		return err
	}
	sourcePath, err := filepath.EvalSymlinks(source)
	if err != nil {
		return fmt.Errorf("resolve source database: %w", err)
	}
	sourcePath, err = filepath.Abs(sourcePath)
	if err != nil {
		return err
	}
	for _, name := range []string{sourcePath, sourcePath + "-wal", sourcePath + "-shm", sourcePath + "-journal"} {
		if final == name {
			return errors.New("snapshot destination must not be a database or its sidecar")
		}
	}
	staging, err := os.MkdirTemp(directory, ".gostock-snapshot-")
	if err != nil {
		return fmt.Errorf("create snapshot staging directory: %w", err)
	}
	// Bersihkan hanya direktori milik percobaan ini.
	defer os.RemoveAll(staging)
	snapshot := filepath.Join(staging, "snapshot.db")
	if err := snapshotDatabase(ctx, sourcePath, snapshot); err != nil {
		return err
	}
	if err := Verify(ctx, snapshot); err != nil {
		return err
	}
	if err := syncFile(snapshot); err != nil {
		return fmt.Errorf("sync validated snapshot: %w", err)
	}
	if err := privatefile.Publish(snapshot, final); err != nil {
		return fmt.Errorf("publish snapshot without overwriting destination: %w", err)
	}
	if err := syncFile(directory); err != nil {
		return fmt.Errorf("snapshot published but directory sync failed: %w", err)
	}
	return nil
}

func snapshotDatabase(ctx context.Context, source, snapshot string) error {
	if info, err := os.Stat(source); err != nil || !info.Mode().IsRegular() {
		return errors.New("source SQLite file unavailable")
	}
	db, err := database.Connect(ctx, source, "ro", false)
	if err != nil {
		return err
	}
	defer db.Close()
	if _, err := db.ExecContext(ctx, "VACUUM INTO ?", snapshot); err != nil {
		return fmt.Errorf("create SQLite snapshot from live database: %w", err)
	}
	if err := database.SecureFile(snapshot); err != nil {
		return fmt.Errorf("secure SQLite snapshot: %w", err)
	}
	return clearBackupSessions(ctx, snapshot)
}

func clearBackupSessions(ctx context.Context, snapshot string) error {
	db, err := database.Connect(ctx, snapshot, "rw", false)
	if err != nil {
		return err
	}
	defer db.Close()
	var sessions bool
	if err := db.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='admin_sessions')").Scan(&sessions); err != nil {
		return fmt.Errorf("inspect snapshot sessions: %w", err)
	}
	if sessions {
		if _, err := db.ExecContext(ctx, "PRAGMA secure_delete=ON; DELETE FROM admin_sessions"); err != nil {
			return fmt.Errorf("remove sessions from snapshot: %w", err)
		}
	}
	// Pengiriman notifikasi yang belum terkirim tidak ikut cadangan: restore
	// tidak boleh menyiarkan ulang notifikasi lama. Langganan perangkat tetap
	// ikut agar perangkat tidak perlu mendaftar ulang; kredensialnya
	// terlindungi izin berkas snapshot 0600 yang sama.
	var deliveries bool
	if err := db.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='notification_deliveries')").Scan(&deliveries); err != nil {
		return fmt.Errorf("inspect snapshot deliveries: %w", err)
	}
	if deliveries {
		if _, err := db.ExecContext(ctx, "PRAGMA secure_delete=ON; DELETE FROM notification_deliveries WHERE status='pending'"); err != nil {
			return fmt.Errorf("remove pending deliveries from snapshot: %w", err)
		}
	}
	return nil
}

// Verify membandingkan definisi skema persis dengan migrasi resmi versinya.
func Verify(ctx context.Context, path string) error {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return errors.New("snapshot SQLite file unavailable")
	}
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		if _, err := os.Stat(path + suffix); !os.IsNotExist(err) {
			return errors.New("snapshot must be a standalone SQLite file")
		}
	}
	db, err := database.Connect(ctx, path, "ro", false)
	if err != nil {
		return err
	}
	defer db.Close()
	var integrity string
	if err := db.QueryRowContext(ctx, "PRAGMA integrity_check(1)").Scan(&integrity); err != nil || integrity != "ok" {
		return errors.New("snapshot SQLite integrity check failed")
	}
	var version int
	if err := db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version < 1 || version > len(database.Migrations) {
		return errors.New("snapshot GoStock schema version is unsupported")
	}
	if err := verifySchema(ctx, db, version); err != nil {
		return err
	}
	if version >= 16 {
		if err := verifyDailyReport(ctx, db, version); err != nil {
			return err
		}
	}
	if version >= 14 {
		var invalid bool
		if err := db.QueryRowContext(ctx, `SELECT
			(SELECT COUNT(*) FROM db_metadata WHERE singleton=1 AND length(instance_id)=32
				AND created_at>0)<>1 OR
			EXISTS(SELECT 1 FROM aborted_operations a JOIN inventory_requests i
				ON i.scope=a.scope AND i.key=a.key)`).Scan(&invalid); err != nil || invalid {
			return errors.New("snapshot operation finality check failed")
		}
	}
	if version >= 5 {
		var sessions bool
		if err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM admin_sessions)").Scan(&sessions); err != nil || sessions {
			return errors.New("snapshot session table must exist and be empty")
		}
	}
	if version >= 6 {
		var invalid bool
		if err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM orders WHERE revision IS NULL OR revision<1)").Scan(&invalid); err != nil || invalid {
			return errors.New("snapshot order revision check failed")
		}
	}
	if version >= 7 {
		if err := verifyMotifSequence(ctx, db); err != nil {
			return err
		}
	}
	if version >= 9 {
		var invalidPrepared bool
		if err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM order_items WHERE prepared_quantity<0 OR prepared_quantity>quantity)").Scan(&invalidPrepared); err != nil || invalidPrepared {
			return errors.New("snapshot prepared quantity check failed")
		}
	}
	if version >= 11 {
		var invalidPayment bool
		if err := db.QueryRowContext(ctx, `SELECT EXISTS(
			SELECT 1 FROM orders o WHERE o.status<>'cancelled' AND
			COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0)
			-COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0)
			> o.subtotal+o.shipping_fee)`).Scan(&invalidPayment); err != nil || invalidPayment {
			return errors.New("snapshot payment ledger check failed")
		}
	}
	if version >= 19 {
		var invalid bool
		if err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM orders o WHERE o.compensation_amount>0 AND (
			o.status<>'completed' OR o.compensation_amount > o.subtotal+o.shipping_fee
				-COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0)
				+COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0)
			OR o.compensation_amount > COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0)))`).Scan(&invalid); err != nil || invalid {
			return errors.New("snapshot refund compensation check failed")
		}
	}
	if version >= 12 {
		// Rekonsiliasi logis finansial penuh: tidak cukup integrity_check.
		// Setiap mismatch relasi pembayaran/settlement/kredit/buku kas/koreksi
		// wajib menggagalkan verifikasi snapshot.
		checks := []struct {
			name  string
			query string
		}{
			{
				"kredit toko tidak valid",
				`SELECT EXISTS(SELECT 1 FROM store_credits WHERE remaining<0 OR remaining>amount)`,
			},
			{
				"kredit tidak cocok dengan alokasi",
				`SELECT EXISTS(
					SELECT 1 FROM store_credits c
					WHERE c.amount - COALESCE((SELECT SUM(a.amount) FROM credit_allocations a WHERE a.credit_id=c.id),0) <> c.remaining
				)`,
			},
			{
				"settlement header tidak seimbang",
				`SELECT EXISTS(SELECT 1 FROM settlements WHERE gross_share-total_deduction<>total_due OR credit_applied+cash_paid<>total_due)`,
			},
			{
				"settlement tidak cocok dengan item",
				`SELECT EXISTS(
					SELECT 1 FROM settlements s
					WHERE s.gross_share <> COALESCE((SELECT SUM(i.share_total) FROM settlement_items i WHERE i.settlement_id=s.id),0)
					   OR s.total_deduction <> COALESCE((SELECT SUM(i.deduction_total) FROM settlement_items i WHERE i.settlement_id=s.id),0)
					   OR s.total_due <> COALESCE((SELECT SUM(i.due_amount) FROM settlement_items i WHERE i.settlement_id=s.id),0)
				)`,
			},
			{
				"settlement cash paid tidak cocok dengan pembayaran",
				`SELECT EXISTS(
					SELECT 1 FROM settlements s
					WHERE s.cash_paid <> COALESCE((SELECT SUM(p.amount) FROM settlement_payments p WHERE p.settlement_id=s.id),0)
				)`,
			},
			{
				"settlement credit applied tidak cocok dengan alokasi kredit",
				`SELECT EXISTS(
					SELECT 1 FROM settlements s
					WHERE s.credit_applied <> COALESCE((SELECT SUM(a.amount) FROM credit_allocations a WHERE a.settlement_id=s.id),0)
				)`,
			},
			{
				"potongan sinergi melebihi harga share",
				`SELECT EXISTS(SELECT 1 FROM synergy_items WHERE share_price IS NOT NULL AND deduction_per_pcs IS NOT NULL AND deduction_per_pcs>share_price)`,
			},
			{
				"duplikasi source_key buku kas",
				`SELECT EXISTS(SELECT 1 FROM finance_entries GROUP BY source_key HAVING COUNT(*)>1)`,
			},
			{
				"order_payments tidak sinkron satu-ke-satu dengan buku kas",
				`SELECT EXISTS(
					SELECT 1 FROM order_payments p
					WHERE (
						SELECT COUNT(*) FROM finance_entries f
						WHERE f.source_kind='order_payment' AND f.source_id=p.id
					) <> 1
					OR NOT EXISTS (
						SELECT 1 FROM finance_entries f
						WHERE f.source_kind='order_payment' AND f.source_id=p.id
						  AND f.source_key='order_payment:' || p.id
						  AND f.amount=p.amount AND f.account_id=p.account_id
						  AND f.account_label=p.account_label AND f.method=p.method
						  AND f.occurred_at=p.created_at AND f.is_historical=p.is_historical
						  AND f.direction = CASE WHEN p.kind='payment' THEN 'in' ELSE 'out' END
						  AND f.category = CASE WHEN p.kind='payment' THEN 'customer_payment' ELSE 'customer_refund' END
					)
				) OR EXISTS(
					SELECT 1 FROM finance_entries f
					WHERE f.source_kind='order_payment' AND NOT EXISTS (
						SELECT 1 FROM order_payments p WHERE p.id=f.source_id
					)
				)`,
			},
			{
				"settlement_payments tidak sinkron satu-ke-satu dengan buku kas",
				`SELECT EXISTS(
					SELECT 1 FROM settlement_payments sp
					WHERE (
						SELECT COUNT(*) FROM finance_entries f
						WHERE f.source_kind='settlement_payment' AND f.source_id=sp.id
					) <> 1
					OR NOT EXISTS (
						SELECT 1 FROM finance_entries f
						WHERE f.source_kind='settlement_payment' AND f.source_id=sp.id
						  AND f.source_key='settlement_payment:' || sp.id
						  AND f.amount=sp.amount AND f.account_id=sp.account_id
						  AND f.account_label=sp.account_label AND f.method=sp.method
						  AND f.occurred_at=sp.created_at AND f.is_historical=0
						  AND f.direction='out' AND f.category='settlement'
					)
				) OR EXISTS(
					SELECT 1 FROM finance_entries f
					WHERE f.source_kind='settlement_payment' AND NOT EXISTS (
						SELECT 1 FROM settlement_payments sp WHERE sp.id=f.source_id
					)
				)`,
			},
			{
				"store_refund tidak sinkron dengan buku kas",
				`SELECT EXISTS(
					SELECT 1 FROM synergy_items s
					JOIN settlement_items si ON si.synergy_item_id=s.id
					WHERE s.settlement_status='cash_refunded'
					  AND si.due_amount <> COALESCE((
						SELECT SUM(f.amount) FROM finance_entries f
						WHERE f.source_kind='store_refund' AND f.source_id=s.id
						  AND f.direction='in' AND f.category='store_refund'
					  ),0)
				) OR EXISTS(
					SELECT 1 FROM finance_entries f
					WHERE f.source_kind='store_refund' AND (
						f.direction<>'in' OR f.category<>'store_refund'
						OR f.source_key<>'store_refund:' || f.source_id || ':' || f.account_id
						OR NOT EXISTS (
							SELECT 1 FROM synergy_items s WHERE s.id=f.source_id AND s.settlement_status='cash_refunded'
						)
					)
				) OR EXISTS(
					SELECT 1 FROM finance_entries
					WHERE source_kind='store_refund'
					GROUP BY source_kind, source_id, account_id
					HAVING COUNT(*) > 1
				)`,
			},
			{
				"relasi koreksi buku kas tidak valid",
				`SELECT EXISTS(
					SELECT 1 FROM finance_entries c
					WHERE c.category='correction' AND NOT EXISTS (
						SELECT 1 FROM finance_entries orig
						WHERE orig.id=c.correction_of AND orig.source_kind='manual'
						  AND orig.category<>'correction'
						  AND orig.amount=c.amount AND orig.account_id=c.account_id
						  AND orig.method=c.method AND orig.direction<>c.direction
					)
				)`,
			},
		}
		for _, check := range checks {
			var invalid bool
			if err := db.QueryRowContext(ctx, check.query).Scan(&invalid); err != nil || invalid {
				return fmt.Errorf("snapshot synergy finance check failed: %s", check.name)
			}
		}
	}
	if version >= 10 {
		var invalidKeep bool
		if err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM orders WHERE keep_initial_until<=0 OR keep_extension_count NOT BETWEEN 0 AND 1 OR (keep_extension_count=1 AND keep_extended_at IS NULL))").Scan(&invalidKeep); err != nil || invalidKeep {
			return errors.New("snapshot keep pending check failed")
		}
	}
	if version >= 8 {
		var pending bool
		if err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM notification_deliveries WHERE status='pending')").Scan(&pending); err != nil || pending {
			return errors.New("snapshot must not contain pending notification deliveries")
		}
	}
	warnInvariantMismatch(ctx, db, version)
	rows, err := db.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return fmt.Errorf("check snapshot foreign keys: %w", err)
	}
	defer rows.Close()
	if rows.Next() {
		return errors.New("snapshot SQLite foreign key check failed")
	}
	return rows.Err()
}

func syncFile(path string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	return file.Sync()
}

// SQLite tidak menampilkan ekspresi CHECK dan predikat indeks lewat PRAGMA.
// Gunakan migrasi asli sebagai acuan tanpa menulis ke snapshot.
func verifySchema(ctx context.Context, db *sql.DB, version int) error {
	reference, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		return err
	}
	defer reference.Close()
	// :memory: per koneksi; tanpa ini pool bisa membuka database kosong lain.
	reference.SetMaxOpenConns(1)
	for _, migration := range database.Migrations[:version] {
		if _, err := reference.ExecContext(ctx, migration); err != nil {
			return fmt.Errorf("build schema %03d reference: %w", version, err)
		}
	}
	// Periksa kedua arah agar objek dari migrasi berikutnya tidak lolos dengan label lama.
	const definitions = `SELECT type, name, sql FROM sqlite_schema
		WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name`
	expected, err := reference.QueryContext(ctx, definitions)
	if err != nil {
		return err
	}
	defer expected.Close()
	actual, err := db.QueryContext(ctx, definitions)
	if err != nil {
		return err
	}
	defer actual.Close()
	for expected.Next() {
		var kind, name, want string
		if err := expected.Scan(&kind, &name, &want); err != nil {
			return err
		}
		var gotKind, gotName, got string
		if !actual.Next() {
			if err := actual.Err(); err != nil {
				return err
			}
			return fmt.Errorf("snapshot schema %03d missing %s %s", version, kind, name)
		}
		if err := actual.Scan(&gotKind, &gotName, &got); err != nil {
			return err
		}
		if kind != gotKind || name != gotName ||
			strings.ReplaceAll(got, "\r\n", "\n") != strings.ReplaceAll(want, "\r\n", "\n") {
			return fmt.Errorf("snapshot schema %03d mismatch at %s %s", version, kind, name)
		}
	}
	if err := expected.Err(); err != nil {
		return err
	}
	if actual.Next() {
		return fmt.Errorf("unexpected object in snapshot schema %03d", version)
	}
	return actual.Err()
}

var waPhonePattern = regexp.MustCompile(`^628[0-9]{8,12}$`)
var fingerprintHexPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

// verifyDailyReport menegakkan seluruh invariant logis schema 016:
// konsistensi report_item_keys, monotonicity & sumber report_item_events,
// bebas drift antara log dan tabel bisnis, keutuhan payload daily_reports,
// serta validitas pengaturan whatsapp_phone.
func verifyDailyReport(ctx context.Context, db *sql.DB, version int) error {
	checks := []struct {
		name  string
		query string
	}{
		{
			"report_key order_items bukan sumber own",
			`SELECT EXISTS(
				SELECT 1 FROM order_items i JOIN report_item_keys k ON k.key=i.report_key
				WHERE k.source<>'own'
			)`,
		},
		{
			"report_key synergy_items bukan sumber synergy",
			`SELECT EXISTS(
				SELECT 1 FROM synergy_items s JOIN report_item_keys k ON k.key=s.report_key
				WHERE k.source<>'synergy'
			)`,
		},
		{
			"sumber report_item_events tidak cocok dengan report_item_keys",
			`SELECT EXISTS(
				SELECT 1 FROM report_item_events e JOIN report_item_keys k ON k.key=e.item_key
				WHERE e.source<>k.source
			)`,
		},
		{
			"report_item_keys yatim tanpa event",
			`SELECT EXISTS(
				SELECT 1 FROM report_item_keys k
				WHERE NOT EXISTS (SELECT 1 FROM report_item_events e WHERE e.item_key=k.key)
			)`,
		},
		{
			"event sinergi tidak valid (store_id/potongan)",
			`SELECT EXISTS(
				SELECT 1 FROM report_item_events
				WHERE source='synergy' AND (
					store_id IS NULL
					OR (share_price IS NOT NULL AND share_price <= 0)
					OR (deduction_per_pcs IS NOT NULL AND deduction_per_pcs < 0)
					OR (share_price IS NOT NULL AND deduction_per_pcs IS NOT NULL AND deduction_per_pcs > share_price)
				)
			)`,
		},
		{
			"effective_at tidak valid atau tidak monotonik",
			`SELECT EXISTS(
				SELECT 1 FROM report_item_events WHERE effective_at <= 0
			) OR EXISTS(
				SELECT 1 FROM (
					SELECT effective_at, LAG(effective_at) OVER (ORDER BY id) AS prev_at
					FROM report_item_events
				) WHERE prev_at IS NOT NULL AND effective_at < prev_at
			)`,
		},
	}
	for _, check := range checks {
		var invalid bool
		if err := db.QueryRowContext(ctx, check.query).Scan(&invalid); err != nil || invalid {
			return fmt.Errorf("snapshot daily report check failed: %s", check.name)
		}
	}

	drifts, err := reportlog.DetectDrift(ctx, db)
	if err != nil {
		return fmt.Errorf("snapshot daily report drift check failed: %w", err)
	}
	if len(drifts) > 0 {
		return fmt.Errorf("snapshot daily report drift detected (%d items, first order #%d: %s)",
			len(drifts), drifts[0].OrderID, drifts[0].Detail)
	}

	// Validasi keutuhan seluruh snapshot daily_reports (mendukung cutoff fleksibel
	// 15.00, 15.30, atau 16.00 WIB serta kontinuitas antarperiode tanpa gap/overlap).
	wib := time.FixedZone("WIB", 7*3600)
	isValidCutoff := func(day time.Time, unixSec int64) bool {
		for _, hm := range [][2]int{{15, 0}, {15, 30}, {16, 0}} {
			if time.Date(day.Year(), day.Month(), day.Day(), hm[0], hm[1], 0, 0, wib).Unix() == unixSec {
				return true
			}
		}
		return false
	}
	// Hari libur (skema 021) tidak punya snapshot sendiri; periode sesudahnya
	// dimulai dari hari buka terakhir sebelum deretan libur.
	closedDays, err := loadClosedDays(ctx, db, version)
	if err != nil {
		return err
	}
	rows, err := db.QueryContext(ctx, `SELECT report_date,window_start,window_end,include_cash,
		message_text,payload_json,incomplete_count,cash_in,cash_out,cash_entry_count,cash_fingerprint,finalized_at
		FROM daily_reports ORDER BY report_date ASC`)
	if err != nil {
		return fmt.Errorf("read daily_reports: %w", err)
	}
	defer rows.Close()
	type gapCheck struct {
		from, to int64
		date     string
	}
	var gaps []gapCheck
	var prevDate string
	var prevEnd int64
	for rows.Next() {
		var date, text, payloadJSON, fp string
		var wStart, wEnd, cashIn, cashOut, finalized int64
		var includeCash, incomplete, cashCount int
		if err := rows.Scan(&date, &wStart, &wEnd, &includeCash, &text, &payloadJSON,
			&incomplete, &cashIn, &cashOut, &cashCount, &fp, &finalized); err != nil {
			return fmt.Errorf("scan daily_reports: %w", err)
		}
		day, err := time.ParseInLocation("2006-01-02", date, wib)
		if err != nil || day.Format("2006-01-02") != date {
			return fmt.Errorf("snapshot daily_reports invalid report_date: %q", date)
		}
		if closedDays[date] {
			return fmt.Errorf("snapshot daily_reports locked on closed day %s", date)
		}
		prevDay := day.AddDate(0, 0, -1)
		var merged []string
		for ; closedDays[prevDay.Format("2006-01-02")]; prevDay = prevDay.AddDate(0, 0, -1) {
			merged = append([]string{prevDay.Format("2006-01-02")}, merged...)
		}
		prevDayStr := prevDay.Format("2006-01-02")
		if !isValidCutoff(day, wEnd) || !isValidCutoff(prevDay, wStart) || wStart >= wEnd || finalized < wEnd {
			return fmt.Errorf("snapshot daily_reports invalid window/finalized_at for %s", date)
		}
		if prevDate != "" {
			if prevDate == prevDayStr {
				if wStart != prevEnd {
					return fmt.Errorf("snapshot daily_reports window discontinuity between %s and %s", prevDate, date)
				}
			} else {
				defaultStart := time.Date(prevDay.Year(), prevDay.Month(), prevDay.Day(), 16, 0, 0, 0, wib).Unix()
				if prevEnd >= wStart || wStart != defaultStart {
					return fmt.Errorf("snapshot daily_reports invalid skipped-day window for %s", date)
				}
				gaps = append(gaps, gapCheck{from: prevEnd, to: wStart, date: date})
			}
		}
		prevDate, prevEnd = date, wEnd
		if text == "" || !fingerprintHexPattern.MatchString(fp) {
			return fmt.Errorf("snapshot daily_reports invalid text/fingerprint for %s", date)
		}
		var payload struct {
			Date        string   `json:"date"`
			Cutoff      string   `json:"cutoff"`
			WindowStart int64    `json:"window_start"`
			WindowEnd   int64    `json:"window_end"`
			IncludeCash bool     `json:"include_cash"`
			MessageText string   `json:"message_text"`
			MergedDates []string `json:"merged_dates"`
			Totals      struct {
				Incomplete int `json:"incomplete_lines"`
			} `json:"totals"`
			Cash *struct {
				TotalIn     int64  `json:"total_in"`
				TotalOut    int64  `json:"total_out"`
				EntryCount  int    `json:"entry_count"`
				Fingerprint string `json:"fingerprint"`
			} `json:"cash"`
		}
		if err := json.Unmarshal([]byte(payloadJSON), &payload); err != nil {
			return fmt.Errorf("snapshot daily_reports invalid payload_json for %s: %w", date, err)
		}
		wantCutoff := time.Unix(wEnd, 0).In(wib).Format("15:04")
		if payload.Date != date || !slices.Equal(payload.MergedDates, merged) || (payload.Cutoff != "" && payload.Cutoff != wantCutoff) ||
			payload.WindowStart != wStart || payload.WindowEnd != wEnd ||
			payload.IncludeCash != (includeCash == 1) || payload.MessageText != text ||
			payload.Totals.Incomplete != incomplete || payload.Cash == nil ||
			payload.Cash.TotalIn != cashIn || payload.Cash.TotalOut != cashOut ||
			payload.Cash.EntryCount != cashCount || payload.Cash.Fingerprint != fp {
			return fmt.Errorf("snapshot daily_reports payload mismatch for %s", date)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, g := range gaps {
		var leaked bool
		if err := db.QueryRowContext(ctx,
			"SELECT EXISTS(SELECT 1 FROM report_item_events WHERE effective_at>=? AND effective_at<?)",
			g.from, g.to).Scan(&leaked); err != nil || leaked {
			return fmt.Errorf("snapshot daily_reports has uncovered events before %s", g.date)
		}
	}

	var phone string
	err = db.QueryRowContext(ctx, "SELECT value FROM app_settings WHERE key='whatsapp_phone'").Scan(&phone)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("read whatsapp_phone setting: %w", err)
	}
	if err == nil && !waPhonePattern.MatchString(phone) {
		return errors.New("snapshot app_settings whatsapp_phone is invalid")
	}
	return nil
}

func loadClosedDays(ctx context.Context, db *sql.DB, version int) (map[string]bool, error) {
	closed := map[string]bool{}
	if version < 21 {
		return closed, nil
	}
	rows, err := db.QueryContext(ctx, "SELECT report_date FROM report_closed_days")
	if err != nil {
		return nil, fmt.Errorf("read report_closed_days: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var date string
		if err := rows.Scan(&date); err != nil {
			return nil, fmt.Errorf("scan report_closed_days: %w", err)
		}
		if day, err := time.Parse("2006-01-02", date); err != nil || day.Format("2006-01-02") != date {
			return nil, fmt.Errorf("snapshot report_closed_days invalid date: %q", date)
		}
		closed[date] = true
	}
	return closed, rows.Err()
}

func verifyMotifSequence(ctx context.Context, db *sql.DB) error {
	// Model tanpa nomor otomatis boleh belum memiliki baris urutan.
	var invalid bool
	if err := db.QueryRowContext(ctx, `SELECT EXISTS(
 SELECT 1 FROM motifs m LEFT JOIN product_motif_sequences s ON s.product_id=m.product_id
 WHERE m.motif_number IS NOT NULL AND (s.last_number IS NULL OR s.last_number < m.motif_number)
 )`).Scan(&invalid); err != nil || invalid {
		return errors.New("snapshot motif sequence check failed")
	}
	return nil
}

// warnInvariantMismatch hanya memperingatkan, tidak menggagalkan verifikasi:
// data lama bisa punya drift yang tetap lebih baik dipulihkan daripada ditolak.
func warnInvariantMismatch(ctx context.Context, db *sql.DB, version int) {
	if version < 4 {
		return
	}
	var reservedMismatch, subtotalMismatch int
	err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM variants v WHERE v.reserved <> COALESCE((
		SELECT SUM(i.quantity) FROM order_items i JOIN orders o ON o.id=i.order_id
		WHERE i.variant_id=v.id AND o.status IN ('keep','prepared')), 0)`).Scan(&reservedMismatch)
	if err == nil && reservedMismatch > 0 {
		log.Printf("verify-backup: peringatan %d varian reserved tidak cocok dengan pesanan aktif", reservedMismatch)
	}
	// Subtotal mencakup share Sinergi yang sudah diketahui dan belum
	// batal/retur; skema lama belum punya tabelnya.
	subtotalQuery := `SELECT COUNT(*) FROM orders o WHERE o.subtotal <> COALESCE((
		SELECT SUM(i.quantity*i.unit_price) FROM order_items i WHERE i.order_id=o.id), 0)`
	if version >= 12 {
		// Saat seluruh pesanan batal, subtotal historis tetap ada meski barang Sinergi dibatalkan.
		subtotalQuery = `SELECT COUNT(*) FROM orders o WHERE o.status <> 'cancelled' AND o.subtotal <>
			COALESCE((SELECT SUM(i.quantity*i.unit_price) FROM order_items i WHERE i.order_id=o.id), 0) +
			COALESCE((SELECT SUM(s.quantity*s.share_price) FROM synergy_items s
				WHERE s.order_id=o.id AND s.share_price IS NOT NULL
				AND s.fulfillment_status NOT IN ('cancelled','returned')), 0)`
	}
	err = db.QueryRowContext(ctx, subtotalQuery).Scan(&subtotalMismatch)
	if err == nil && subtotalMismatch > 0 {
		log.Printf("verify-backup: peringatan %d pesanan subtotal tidak cocok dengan item", subtotalMismatch)
	}
}
