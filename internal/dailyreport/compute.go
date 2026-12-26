// Package dailyreport menghitung Rekap Harian secara read-only dari log
// report_item_events dan Buku Kas existing, serta mengunci snapshot yang
// tidak dapat diubah. Backend adalah satu-satunya sumber hitungan dan teks.
package dailyreport

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/kianlabs/gostock/internal/httpapi"
	"github.com/kianlabs/gostock/internal/reportlog"
)

var WIB = time.FixedZone("WIB", 7*60*60)

const (
	CutoffHour = 16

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
	Date           string            `json:"date"`
	Heading        string            `json:"heading"`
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
}

func parseDate(date string) (time.Time, error) {
	t, err := time.ParseInLocation("2006-01-02", date, WIB)
	if err != nil || t.Format("2006-01-02") != date || t.Year() < 2024 || t.Year() > 2100 {
		return time.Time{}, httpapi.InputError("Tanggal rekap tidak valid. Gunakan format YYYY-MM-DD.")
	}
	return t, nil
}

// Window mengembalikan batas periode: 16.00 WIB hari sebelumnya sampai
// sebelum 16.00 WIB tanggal laporan.
func Window(date string) (start, end int64, err error) {
	day, err := parseDate(date)
	if err != nil {
		return 0, 0, err
	}
	end = time.Date(day.Year(), day.Month(), day.Day(), CutoffHour, 0, 0, 0, WIB).Unix()
	return end - 24*3600, end, nil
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

// Compute menghitung rekap tanggal D sebagai selisih keadaan pada cutoff D
// dan cutoff sebelumnya. q harus satu snapshot baca (atau transaksi tulis).
func Compute(ctx context.Context, q reportlog.DBTX, date string, includeCash bool, now int64) (Draft, error) {
	start, end, err := Window(date)
	if err != nil {
		return Draft{}, err
	}
	d := Draft{Date: date, WindowStart: start, WindowEnd: end, ServerNow: now, PeriodClosed: now >= end,
		IncludeCash: includeCash, Status: StatusDraft}
	day, _ := parseDate(date)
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
	if d.PendingEarlier, err = pendingEarlier(ctx, q, start); err != nil {
		return Draft{}, err
	}
	if d.Cash, err = LoadCash(ctx, q, day); err != nil {
		return Draft{}, err
	}
	if len(d.Blocking) > 0 {
		d.Status = StatusIncomplete
	}
	switch {
	case !d.PeriodClosed:
		d.LockBlocked = "Periode belum berakhir. Rekap dapat dikunci setelah 16.00 WIB."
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

func pendingEarlier(ctx context.Context, q reportlog.DBTX, start int64) ([]string, error) {
	rows, err := q.QueryContext(ctx, `SELECT d FROM (
		SELECT DISTINCT date(effective_at,'unixepoch','+15 hours') AS d FROM report_item_events
		WHERE effective_at < ?) WHERE d NOT IN (SELECT report_date FROM daily_reports)
		ORDER BY d ASC`, start)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var d string
		if err := rows.Scan(&d); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}
