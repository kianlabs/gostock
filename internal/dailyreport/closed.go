package dailyreport

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
	"github.com/kianlabs/gostock/internal/reportlog"
)

const closedDayReason = "Toko libur. Barang dan kas tanggal ini masuk ke rekap hari buka berikutnya."

func loadClosedDays(ctx context.Context, q reportlog.DBTX) (map[string]bool, error) {
	rows, err := q.QueryContext(ctx, "SELECT report_date FROM report_closed_days")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	closed := map[string]bool{}
	for rows.Next() {
		var date string
		if err := rows.Scan(&date); err != nil {
			return nil, err
		}
		closed[date] = true
	}
	return closed, rows.Err()
}

// mergedDays mengembalikan deretan hari libur tepat sebelum day, dari yang
// paling awal. Semuanya masuk ke rekap tanggal day.
func mergedDays(day time.Time, closed map[string]bool) []string {
	var out []string
	for d := day.AddDate(0, 0, -1); closed[d.Format("2006-01-02")]; d = d.AddDate(0, 0, -1) {
		out = append([]string{d.Format("2006-01-02")}, out...)
	}
	return out
}

// SetClosedDay menandai atau membatalkan hari libur. Ditolak bila tanggal itu
// atau tanggal sesudahnya sudah dikunci, karena snapshot tidak boleh berubah arti.
func SetClosedDay(ctx context.Context, db *sql.DB, date string, closed bool) (Draft, error) {
	if _, err := parseDate(date); err != nil {
		return Draft{}, err
	}
	var result Draft
	err := database.Transact(ctx, db, func(tx *sql.Tx) error {
		now := reportlog.Now()
		if date > now.In(WIB).Format("2006-01-02") {
			return httpapi.InputError("Hari libur hanya dapat ditandai untuk hari ini atau tanggal sebelumnya.")
		}
		var locked string
		err := tx.QueryRowContext(ctx, "SELECT report_date FROM daily_reports WHERE report_date>=? ORDER BY report_date LIMIT 1", date).Scan(&locked)
		if err == nil {
			return fmt.Errorf("%w: Rekap %s sudah dikunci, jadi status libur tidak dapat diubah.", database.ErrConflict, locked)
		}
		if !isNoRows(err) {
			return err
		}
		if closed {
			_, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO report_closed_days(report_date,created_at) VALUES(?,?)", date, now.Unix())
		} else {
			_, err = tx.ExecContext(ctx, "DELETE FROM report_closed_days WHERE report_date=?", date)
		}
		if err != nil {
			return err
		}
		result, err = Compute(ctx, tx, date, true, now.Unix())
		return err
	})
	return result, err
}
