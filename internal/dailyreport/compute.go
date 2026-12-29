// Package dailyreport menghitung Rekap Harian secara read-only dari log
// report_item_events dan Buku Kas existing, serta mengunci snapshot yang
// tidak dapat diubah. Backend adalah satu-satunya sumber hitungan dan teks.
package dailyreport

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/kianlabs/gostock/internal/httpapi"
	"github.com/kianlabs/gostock/internal/reportlog"
)

var WIB = time.FixedZone("WIB", 7*60*60)

const (
	CutoffHour    = 16
	DefaultCutoff = "16:00"
	Cutoff1500    = "15:00"
	Cutoff1530    = "15:30"
	Cutoff1600    = "16:00"

	StatusDraft      = "draft"
	StatusIncomplete = "incomplete"
	StatusLocked     = "locked"
)

type Line struct {
	Name       string `json:"name"`
	Qty        int    `json:"qty"`
	Unit       *int64 `json:"unit"`     // harga setoran satuan; nil = belum lengkap
	Subtotal   *int64 `json:"subtotal"` // nil = belum lengkap
	Incomplete bool   `json:"incomplete"`
}

type StoreGroup struct {
	StoreID    int64  `json:"store_id"`
	Name       string `json:"name"`
	Pcs        int    `json:"pcs"`
	Total      int64  `json:"total"`
	Incomplete int    `json:"incomplete"`
	Lines      []Line `json:"lines"`
}

type Totals struct {
	OwnPcs     int   `json:"own_pcs"`
	SynergyPcs int   `json:"synergy_pcs"`
	TotalPcs   int   `json:"total_pcs"`
	Obligation int64 `json:"obligation"`
	Incomplete int   `json:"incomplete_lines"`
}

type BlockItem struct {
	OrderID   int    `json:"order_id"`
	StoreName string `json:"store_name"`
	ItemName  string `json:"item_name"`
	Qty       int    `json:"qty"`
}

type LockedInfo struct {
	FinalizedAt int64 `json:"finalized_at"`
	IncludeCash bool  `json:"include_cash"`
	CashChanged bool  `json:"cash_changed"`
	LiveCash    *Cash `json:"live_cash,omitempty"`
}

// Draft adalah hasil hitung (atau isi snapshot terkunci). Status hanya
// draft, incomplete, atau locked; "terkunci" tidak berarti pesan terkirim.
type Draft struct {
	ReviewFingerprint string `json:"review_fingerprint,omitempty"`

	Date           string            `json:"date"`
	Heading        string            `json:"heading"`
	Cutoff         string            `json:"cutoff"`
	WindowStart    int64             `json:"window_start"`
	WindowEnd      int64             `json:"window_end"`
	ServerNow      int64             `json:"server_now"`
	PeriodClosed   bool              `json:"period_closed"`
	Status         string            `json:"status"`
	OwnNewPcs      int               `json:"own_new_pcs"`
	OwnCorrPcs     int               `json:"own_correction_pcs"`
	Stores         []StoreGroup      `json:"stores"`
	Corrections    []StoreGroup      `json:"corrections"`
	Totals         Totals            `json:"totals"`
	Blocking       []BlockItem       `json:"blocking"`
	Drift          []reportlog.Drift `json:"drift"`
	PendingEarlier []string          `json:"pending_earlier"`
	Cash           *Cash             `json:"cash"`
	CanLock        bool              `json:"can_lock"`
	LockBlocked    string            `json:"lock_blocked_reason,omitempty"`
	IncludeCash    bool              `json:"include_cash"`
	MessageText    string            `json:"message_text"`
	Locked         *LockedInfo       `json:"locked,omitempty"`
	// ClosedDay: tanggal ini libur dan tidak dikunci sendiri. MergedDates: hari
	// libur sebelumnya yang masuk ke rekap ini (ikut tersimpan di snapshot).
	ClosedDay       bool     `json:"closed_day,omitempty"`
	CanChangeClosed bool     `json:"can_change_closed,omitempty"`
	MergedDates     []string `json:"merged_dates,omitempty"`
}

// firstDay adalah tanggal kas pertama yang tercakup rekap ini.
func (d Draft) firstDay() (time.Time, error) {
	if len(d.MergedDates) > 0 {
		return parseDate(d.MergedDates[0])
	}
	return parseDate(d.Date)
}

func parseDate(date string) (time.Time, error) {
	t, err := time.ParseInLocation("2006-01-02", date, WIB)
	if err != nil || t.Format("2006-01-02") != date || t.Year() < 2024 || t.Year() > 2100 {
		return time.Time{}, httpapi.InputError("Tanggal rekap tidak valid. Gunakan format YYYY-MM-DD.")
	}
	return t, nil
}

// ParseCutoff memvalidasi pilihan jam cutoff (15:00, 15:30, atau 16:00 WIB).
// Nilai kosong menggunakan default 16:00 WIB.
func ParseCutoff(raw string) (hour, minute int, normalized string, err error) {
	switch strings.TrimSpace(raw) {
	case "", Cutoff1600:
		return 16, 0, Cutoff1600, nil
	case Cutoff1500:
		return 15, 0, Cutoff1500, nil
	case Cutoff1530:
		return 15, 30, Cutoff1530, nil
	default:
		return 0, 0, "", httpapi.InputError("Jam cutoff tidak valid. Pilih 15.00, 15.30, atau 16.00 WIB.")
	}
}

// CutoffFromUnix mengembalikan label HH:MM WIB dari timestamp cutoff.
func CutoffFromUnix(unixSec int64) string {
	return time.Unix(unixSec, 0).In(WIB).Format("15:04")
}

// CutoffDisplay memformat "15:30" menjadi "15.30" untuk copy Indonesia.
func CutoffDisplay(cutoff string) string {
	return strings.Replace(cutoff, ":", ".", 1)
}

// IsValidCutoffUnix memeriksa apakah unixSec adalah salah satu jam cutoff valid
// (15.00, 15.30, atau 16.00 WIB) pada tanggal kalender day.
func IsValidCutoffUnix(day time.Time, unixSec int64) bool {
	for _, hm := range [][2]int{{15, 0}, {15, 30}, {16, 0}} {
		if time.Date(day.Year(), day.Month(), day.Day(), hm[0], hm[1], 0, 0, WIB).Unix() == unixSec {
			return true
		}
	}
	return false
}

// WindowForCutoff mengembalikan batas periode standar (awal 16.00 WIB hari
// sebelumnya hingga sebelum cutoff terpilih pada tanggal laporan).
func WindowForCutoff(date, cutoff string) (start, end int64, normalized string, err error) {
	day, err := parseDate(date)
	if err != nil {
		return 0, 0, "", err
	}
	hour, minute, normalized, err := ParseCutoff(cutoff)
	if err != nil {
		return 0, 0, "", err
	}
	prevDay := day.AddDate(0, 0, -1)
	start = time.Date(prevDay.Year(), prevDay.Month(), prevDay.Day(), CutoffHour, 0, 0, 0, WIB).Unix()
	end = time.Date(day.Year(), day.Month(), day.Day(), hour, minute, 0, 0, WIB).Unix()
	return start, end, normalized, nil
}

// Window mengembalikan batas periode default: 16.00 WIB hari sebelumnya sampai
// sebelum 16.00 WIB tanggal laporan.
func Window(date string) (start, end int64, err error) {
	start, end, _, err = WindowForCutoff(date, DefaultCutoff)
	return start, end, err
}

// resolveWindow memakai cutoff aktual snapshot hari buka sebelumnya bila sudah
// dikunci agar tidak ada gap atau overlap antarperiode; bila belum dikunci, awal
// periode memakai cutoff default 16.00 WIB pada hari itu. Hari libur (merged)
// dilewati sehingga isinya masuk ke periode ini.
func resolveWindow(ctx context.Context, q reportlog.DBTX, date, cutoff string, merged []string) (start, end int64, normalized string, err error) {
	start, end, normalized, err = WindowForCutoff(date, cutoff)
	if err != nil {
		return 0, 0, "", err
	}
	if len(merged) > 0 {
		if start, _, err = Window(merged[0]); err != nil {
			return 0, 0, "", err
		}
	}
	day, _ := parseDate(date)
	prevDate := day.AddDate(0, 0, -1-len(merged)).Format("2006-01-02")
	var prevEnd int64
	err = q.QueryRowContext(ctx, "SELECT window_end FROM daily_reports WHERE report_date=?", prevDate).Scan(&prevEnd)
	if err == nil {
		start = prevEnd
	} else if !isNoRows(err) {
		return 0, 0, "", err
	}
	return start, end, normalized, nil
}

func isNoRows(err error) bool {
	return errors.Is(err, sql.ErrNoRows)
}

type lineAcc struct {
	name  string
	qty   int
	unit  int64
	known bool
	order int64
}

type storeAcc struct {
	id    int64
	name  string
	lines map[string]*lineAcc
}

type incompleteRef struct {
	key         int64
	name        string
	store       string
	qty         int
	share       int64
	recoverable bool
}

type accumulator struct {
	stores     map[string]*storeAcc
	incomplete []incompleteRef
}

func newAccumulator() *accumulator { return &accumulator{stores: map[string]*storeAcc{}} }

func (a *accumulator) add(storeID int64, store, name string, qty int, unit int64, known bool, order, key, share int64, recoverable bool) {
	if qty == 0 {
		return
	}
	sk := fmt.Sprintf("%d|%s", storeID, strings.ToLower(store))
	g := a.stores[sk]
	if g == nil {
		g = &storeAcc{id: storeID, name: store, lines: map[string]*lineAcc{}}
		a.stores[sk] = g
	}
	lk := fmt.Sprintf("%s|%t|%d", strings.ToLower(strings.TrimSpace(name)), known, unit)
	l := g.lines[lk]
	if l == nil {
		l = &lineAcc{name: name, unit: unit, known: known, order: order}
		g.lines[lk] = l
	}
	l.qty += qty
	if order < l.order {
		l.order = order
	}
	if !known {
		a.incomplete = append(a.incomplete, incompleteRef{
			key: key, name: name, store: store, qty: qty, share: share, recoverable: recoverable,
		})
	}
}

func (a *accumulator) groups() []StoreGroup {
	var out []StoreGroup
	for _, g := range a.stores {
		sg := StoreGroup{StoreID: g.id, Name: g.name}
		var lines []*lineAcc
		for _, l := range g.lines {
			if l.qty != 0 {
				lines = append(lines, l)
			}
		}
		if len(lines) == 0 {
			continue // net nol: tidak ditampilkan
		}
		sort.Slice(lines, func(i, j int) bool {
			if lines[i].order != lines[j].order {
				return lines[i].order < lines[j].order
			}
			li, lj := strings.ToLower(lines[i].name), strings.ToLower(lines[j].name)
			if li != lj {
				return li < lj
			}
			if lines[i].name != lines[j].name {
				return lines[i].name < lines[j].name
			}
			if (lines[i].qty < 0) != (lines[j].qty < 0) {
				return lines[i].qty < 0
			}
			if lines[i].known != lines[j].known {
				return !lines[i].known
			}
			if lines[i].unit != lines[j].unit {
				return lines[i].unit < lines[j].unit
			}
			return lines[i].qty < lines[j].qty
		})
		for _, l := range lines {
			line := Line{Name: l.name, Qty: l.qty, Incomplete: !l.known}
			if l.known {
				unit := l.unit
				sub := unit * int64(l.qty)
				line.Unit, line.Subtotal = &unit, &sub
				sg.Total += sub
			} else {
				sg.Incomplete++
			}
			sg.Pcs += l.qty
			sg.Lines = append(sg.Lines, line)
		}
		out = append(out, sg)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := strings.ToLower(out[i].Name), strings.ToLower(out[j].Name)
		if a != b {
			return a < b
		}
		return out[i].StoreID < out[j].StoreID
	})
	return out
}

func sameUnit(ub int64, okb bool, ua int64, oka bool) bool {
	return okb == oka && (!okb || ub == ua)
}

// Compute menghitung rekap tanggal D dengan cutoff default 16.00 WIB.
func Compute(ctx context.Context, q reportlog.DBTX, date string, includeCash bool, now int64) (Draft, error) {
	return ComputeWithCutoff(ctx, q, date, DefaultCutoff, includeCash, now)
}

// ComputeWithCutoff menghitung rekap tanggal D sebagai selisih keadaan pada
// cutoff terpilih dan cutoff periode sebelumnya. q harus satu snapshot baca
// (atau transaksi tulis).
func ComputeWithCutoff(ctx context.Context, q reportlog.DBTX, date, cutoff string, includeCash bool, now int64) (Draft, error) {
	day, err := parseDate(date)
	if err != nil {
		return Draft{}, err
	}
	closed, err := loadClosedDays(ctx, q)
	if err != nil {
		return Draft{}, err
	}
	merged := mergedDays(day, closed)
	start, end, normalized, err := resolveWindow(ctx, q, date, cutoff, merged)
	if err != nil {
		return Draft{}, err
	}
	d := Draft{Date: date, Cutoff: normalized, WindowStart: start, WindowEnd: end, ServerNow: now, PeriodClosed: now >= end,
		IncludeCash: includeCash, Status: StatusDraft, ClosedDay: closed[date], MergedDates: merged}
	d.Heading = Heading(day)

	events, err := reportlog.LoadWindowEvents(ctx, q, start, end)
	if err != nil {
		return Draft{}, err
	}
	keys := make([]int64, 0, len(events))
	for k := range events {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })

	news, corrs := newAccumulator(), newAccumulator()
	for _, key := range keys {
		ev := events[key]
		before, after := reportlog.StateAt(ev, start), reportlog.StateAt(ev, end)
		order := ev[0].ID
		if ev[0].Source == reportlog.SourceOwn {
			switch {
			case before.Qty == 0 && after.Qty > 0:
				d.OwnNewPcs += after.Qty
			case before.Qty > 0 && after.Qty != before.Qty:
				d.OwnCorrPcs += after.Qty - before.Qty
			}
			continue
		}
		ub, okb := before.Unit()
		ua, oka := after.Unit()
		switch {
		case before.Qty == 0 && after.Qty > 0:
			news.add(after.StoreID, after.StoreName, after.ItemName, after.Qty, ua, oka, order, key, after.Share, after.Recoverable)
		case before.Qty > 0:
			if after.Qty == before.Qty && sameUnit(ub, okb, ua, oka) {
				continue
			}
			if sameUnit(ub, okb, ua, oka) {
				corrs.add(before.StoreID, before.StoreName, before.ItemName, after.Qty-before.Qty, ub, okb, order, key, before.Share, before.Recoverable)
				continue
			}
			corrs.add(before.StoreID, before.StoreName, before.ItemName, -before.Qty, ub, okb, order, key, before.Share, before.Recoverable)
			if after.Qty > 0 {
				corrs.add(after.StoreID, after.StoreName, after.ItemName, after.Qty, ua, oka, order, key, after.Share, after.Recoverable)
			}
		}
	}
	d.Stores, d.Corrections = news.groups(), corrs.groups()
	if d.Stores == nil {
		d.Stores = []StoreGroup{}
	}
	if d.Corrections == nil {
		d.Corrections = []StoreGroup{}
	}
	for _, g := range append(append([]StoreGroup{}, d.Stores...), d.Corrections...) {
		d.Totals.SynergyPcs += g.Pcs
		d.Totals.Obligation += g.Total
		d.Totals.Incomplete += g.Incomplete
	}
	d.Totals.OwnPcs = d.OwnNewPcs + d.OwnCorrPcs
	d.Totals.TotalPcs = d.Totals.OwnPcs + d.Totals.SynergyPcs

	if d.Blocking, err = blockingItems(ctx, q, append(news.incomplete, corrs.incomplete...)); err != nil {
		return Draft{}, err
	}
	if d.Drift, err = reportlog.DetectDrift(ctx, q); err != nil {
		return Draft{}, err
	}
	if d.Drift == nil {
		d.Drift = []reportlog.Drift{}
	}
	if d.PendingEarlier, err = pendingEarlier(ctx, q, date, start, closed); err != nil {
		return Draft{}, err
	}
	laterDate, err := laterLockedDate(ctx, q, date)
	if err != nil {
		return Draft{}, err
	}
	d.CanChangeClosed = laterDate == "" && date <= time.Unix(now, 0).In(WIB).Format("2006-01-02")
	first, err := d.firstDay()
	if err != nil {
		return Draft{}, err
	}
	if d.Cash, err = loadCashRange(ctx, q, first, day); err != nil {
		return Draft{}, err
	}
	if len(d.Blocking) > 0 {
		d.Status = StatusIncomplete
	}
	switch {
	case d.ClosedDay:
		d.LockBlocked = closedDayReason
	case laterDate != "":
		d.LockBlocked = fmt.Sprintf("Rekap periode lebih baru (%s) sudah dikunci.", laterDate)
	case !d.PeriodClosed:
		d.LockBlocked = fmt.Sprintf("Periode belum berakhir. Rekap dapat dikunci setelah %s WIB.", CutoffDisplay(normalized))
	case len(d.Drift) > 0:
		d.LockBlocked = fmt.Sprintf("Ditemukan %d ketidaksesuaian data rekap. Penguncian diblokir sampai direkonsiliasi.", len(d.Drift))
	case len(d.PendingEarlier) > 0:
		d.LockBlocked = fmt.Sprintf("Kunci rekap periode sebelumnya terlebih dahulu (%s).", d.PendingEarlier[0])
	case len(d.Blocking) > 0:
		d.LockBlocked = fmt.Sprintf("Lengkapi potongan %d barang yang masih bisa diisi sebelum mengunci.", len(d.Blocking))
	}
	d.CanLock = d.LockBlocked == ""
	d.MessageText = BuildMessage(d)
	return d, nil
}

// blockingItems: barang dengan potongan belum diketahui yang MASIH dapat
// diisi dalam konteks harga historis yang sama (belum batal/retur/disetor dan
// harga share tidak berubah) memblokir penguncian. Yang sudah tidak dapat
// dipulihkan dikunci dengan label eksplisit "nominal belum lengkap".
func blockingItems(ctx context.Context, q reportlog.DBTX, refs []incompleteRef) ([]BlockItem, error) {
	out := []BlockItem{}
	if len(refs) == 0 {
		return out, nil
	}
	byKey := map[int64]incompleteRef{}
	args := make([]any, 0, len(refs))
	marks := make([]string, 0, len(refs))
	for _, r := range refs {
		if !r.recoverable {
			continue
		}
		if _, ok := byKey[r.key]; ok {
			continue
		}
		byKey[r.key] = r
		args = append(args, r.key)
		marks = append(marks, "?")
	}
	if len(args) == 0 {
		return out, nil
	}
	rows, err := q.QueryContext(ctx, `SELECT report_key,order_id,share_price FROM synergy_items
		WHERE report_key IN (`+strings.Join(marks, ",")+`)
		  AND fulfillment_status NOT IN ('cancelled','returned') AND settlement_status='unsettled'
		  AND deduction_per_pcs IS NULL AND share_price IS NOT NULL
		ORDER BY report_key`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var key int64
		var order int
		var share int64
		if err := rows.Scan(&key, &order, &share); err != nil {
			return nil, err
		}
		r := byKey[key]
		if share != r.share {
			continue
		}
		out = append(out, BlockItem{OrderID: order, StoreName: r.store, ItemName: r.name, Qty: r.qty})
	}
	return out, rows.Err()
}

func laterLockedDate(ctx context.Context, q reportlog.DBTX, date string) (string, error) {
	var later string
	err := q.QueryRowContext(ctx, "SELECT report_date FROM daily_reports WHERE report_date > ? ORDER BY report_date ASC LIMIT 1", date).Scan(&later)
	if isNoRows(err) {
		return "", nil
	}
	return later, err
}

func pendingEarlier(ctx context.Context, q reportlog.DBTX, date string, start int64, closed map[string]bool) ([]string, error) {
	type span struct {
		date       string
		start, end int64
	}
	spanRows, err := q.QueryContext(ctx, `SELECT report_date, window_start, window_end
		FROM daily_reports WHERE report_date < ? ORDER BY report_date ASC`, date)
	if err != nil {
		return nil, err
	}
	var locked []span
	lockedByDate := map[string]span{}
	for spanRows.Next() {
		var s span
		if err := spanRows.Scan(&s.date, &s.start, &s.end); err != nil {
			spanRows.Close()
			return nil, err
		}
		locked = append(locked, s)
		lockedByDate[s.date] = s
	}
	if err := spanRows.Err(); err != nil {
		spanRows.Close()
		return nil, err
	}
	spanRows.Close()

	rows, err := q.QueryContext(ctx, `SELECT DISTINCT effective_at FROM report_item_events
		WHERE effective_at < ? ORDER BY effective_at ASC`, start)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	seen := map[string]bool{}
	out := []string{}
	for rows.Next() {
		var at int64
		if err := rows.Scan(&at); err != nil {
			return nil, err
		}
		covered := false
		for _, s := range locked {
			if at >= s.start && at < s.end {
				covered = true
				break
			}
		}
		if covered {
			continue
		}
		// Pemetaan default cutoff 16.00 WIB (+8 jam menggeser 16:00 ke 00:00 hari berikut).
		// Bila tanggal hasil sudah terkunci dengan cutoff lebih awal (15.00/15.30) sehingga
		// event berada pada atau sesudah window_end-nya, event menjadi tanggung jawab hari berikut.
		cand := time.Unix(at, 0).In(WIB).Add(8 * time.Hour).Format("2006-01-02")
		for {
			s, ok := lockedByDate[cand]
			if !closed[cand] && (!ok || at < s.end) {
				break
			}
			d, err := parseDate(cand)
			if err != nil {
				break
			}
			cand = d.AddDate(0, 0, 1).Format("2006-01-02")
		}
		if cand < date && !seen[cand] {
			if _, ok := lockedByDate[cand]; !ok {
				seen[cand] = true
				out = append(out, cand)
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	sort.Strings(out)
	return out, nil
}
