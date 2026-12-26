package reportlog

import (
	"context"
	"database/sql"
)

// Event adalah satu baris report_item_events.
type Event struct {
	ID        int64
	ItemKey   int64
	OrderID   int
	Source    string
	ItemID    int
	StoreID   sql.NullInt64
	StoreName string
	ItemName  string
	Qty       int
	Share     sql.NullInt64
	Deduction sql.NullInt64
	Cause     string
	At        int64
}

// LoadWindowEvents memuat SELURUH event setiap barang yang punya event pada
// [from,to). Satu query berbatas; tidak ada N+1.
func LoadWindowEvents(ctx context.Context, q DBTX, from, to int64) (map[int64][]Event, error) {
	rows, err := q.QueryContext(ctx, `SELECT id,item_key,order_id,source,item_id,store_id,store_name,item_name,
		qty,share_price,deduction_per_pcs,cause,effective_at FROM report_item_events
		WHERE item_key IN (SELECT DISTINCT item_key FROM report_item_events WHERE effective_at>=? AND effective_at<?)
		ORDER BY item_key,id`, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64][]Event{}
	for rows.Next() {
		var e Event
		if err := rows.Scan(&e.ID, &e.ItemKey, &e.OrderID, &e.Source, &e.ItemID, &e.StoreID, &e.StoreName,
			&e.ItemName, &e.Qty, &e.Share, &e.Deduction, &e.Cause, &e.At); err != nil {
			return nil, err
		}
		out[e.ItemKey] = append(out[e.ItemKey], e)
	}
	return out, rows.Err()
}

// State adalah keadaan barang yang dihitung pada satu waktu. Qty=0 berarti
// belum/tidak lagi dihitung.
type State struct {
	Qty       int
	StoreID   int64
	StoreName string
	ItemName  string
	Share     int64
	// Deduction hanya valid bila DeductionKnown.
	Deduction      int64
	DeductionKnown bool
	// Recoverable=true bila DeductionKnown=false dan konteks harga historis
	// (Share) masih utuh tanpa perubahan harga/keluar, sehingga pengisian
	// potongan via aksi existing masih dapat melengkapi nominalnya.
	Recoverable bool
}

// Unit adalah harga setoran satuan (harga jual - potongan aktual); ok=false
// bila potongan belum diketahui atau di luar rentang valid harga jual.
func (s State) Unit() (int64, bool) {
	if s.Qty == 0 || !s.DeductionKnown || s.Deduction < 0 || s.Deduction > s.Share {
		return 0, false
	}
	return s.Share - s.Deduction, true
}

// StateAt menghitung keadaan pada waktu t = event terakhir dengan At < t
// (ketat: tepat pada t masuk periode berikutnya). Potongan efektif: nilai
// non-NULL terakhir dalam konteks Share yang sama sampai t; bila belum pernah
// terisi sampai t, nilai non-NULL PERTAMA sesudahnya selama konteks Share
// belum berubah dan barang belum keluar (Qty > 0) serta potongan <= Share.
// Nilai yang sudah diketahui tidak pernah digantikan oleh nilai lebih baru.
func StateAt(events []Event, t int64) State {
	var sel *Event
	selIdx := -1
	var known sql.NullInt64
	for i := range events {
		e := &events[i]
		if e.At >= t {
			break
		}
		if sel != nil && e.Share != sel.Share {
			known = sql.NullInt64{}
		}
		sel = e
		selIdx = i
		if e.Deduction.Valid && (!e.Share.Valid || (e.Deduction.Int64 >= 0 && e.Deduction.Int64 <= e.Share.Int64)) {
			known = e.Deduction
		}
	}
	if sel == nil {
		return State{}
	}
	st := State{Qty: sel.Qty, StoreName: sel.StoreName, ItemName: sel.ItemName, Share: sel.Share.Int64}
	if sel.StoreID.Valid {
		st.StoreID = sel.StoreID.Int64
	}
	if !known.Valid && sel.Qty > 0 {
		recoverable := true
		for i := selIdx + 1; i < len(events); i++ {
			e := &events[i]
			if e.Qty == 0 || e.Share != sel.Share {
				recoverable = false
				break
			}
			if e.Deduction.Valid {
				if e.Deduction.Int64 >= 0 && e.Deduction.Int64 <= sel.Share.Int64 {
					known = e.Deduction
					recoverable = false
				} else {
					recoverable = false
				}
				break
			}
		}
		st.Recoverable = !known.Valid && recoverable
	}
	if known.Valid {
		st.Deduction, st.DeductionKnown = known.Int64, true
	}
	return st
}

// Drift menjelaskan pelanggaran invariant antara log dan tabel bisnis.
type Drift struct {
	Kind     string `json:"kind"` // counted_mismatch | eligible_uncounted
	OrderID  int    `json:"order_id"`
	Source   string `json:"source"`
	ItemName string `json:"item_name"`
	Detail   string `json:"detail"`
}

// DetectDrift hanya membaca. Setiap hasil berarti hook mutasi terlewat atau
// data diubah di luar aplikasi; tidak ada perbaikan otomatis.
func DetectDrift(ctx context.Context, q DBTX) ([]Drift, error) {
	out := []Drift{}
	collect := func(query, kind, source string, detail func(a, b, c sql.NullInt64) string) error {
		rows, err := q.QueryContext(ctx, query)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var d Drift
			var a, b, c sql.NullInt64
			if err := rows.Scan(&d.OrderID, &d.ItemName, &a, &b, &c); err != nil {
				return err
			}
			d.Kind, d.Source, d.Detail = kind, source, detail(a, b, c)
			out = append(out, d)
		}
		return rows.Err()
	}
	paid := `o.status<>'cancelled' AND o.subtotal+o.shipping_fee>0 AND
		COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='payment'),0)
		- COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id AND p.kind='refund'),0)
		>= o.subtotal+o.shipping_fee`
	latest := `e.id=(SELECT MAX(x.id) FROM report_item_events x WHERE x.item_key=e.item_key)`
	mismatch := func(a, b, c sql.NullInt64) string {
		if !b.Valid {
			return "barang hilang dari tabel tetapi masih dihitung"
		}
		return "kuantitas/harga/status tabel berbeda dari log"
	}
	if err := collect(`SELECT e.order_id,e.item_name,e.qty,i.id,0 FROM report_item_events e
		LEFT JOIN order_items i ON i.report_key=e.item_key LEFT JOIN orders o ON o.id=e.order_id
		WHERE e.source='own' AND e.qty>0 AND `+latest+`
		  AND (i.id IS NULL OR o.status='cancelled' OR i.quantity<>e.qty)`, "counted_mismatch", SourceOwn, mismatch); err != nil {
		return nil, err
	}
	if err := collect(`SELECT e.order_id,e.item_name,e.qty,s.id,0 FROM report_item_events e
		LEFT JOIN synergy_items s ON s.report_key=e.item_key LEFT JOIN orders o ON o.id=e.order_id
		WHERE e.source='synergy' AND e.qty>0 AND `+latest+`
		  AND (s.id IS NULL OR s.fulfillment_status IN ('cancelled','returned') OR o.status='cancelled'
		       OR s.quantity<>e.qty OR s.share_price IS NOT e.share_price
		       OR s.deduction_per_pcs IS NOT e.deduction_per_pcs)`, "counted_mismatch", SourceSynergy, mismatch); err != nil {
		return nil, err
	}
	uncounted := func(a, b, c sql.NullInt64) string {
		return "barang eligible tetapi tidak punya event (bukan legacy)"
	}
	if err := collect(`SELECT i.order_id,i.model_name||' '||i.motif_name,0,0,0 FROM order_items i
		JOIN orders o ON o.id=i.order_id WHERE i.report_key IS NULL AND i.report_legacy=0 AND `+paid,
		"eligible_uncounted", SourceOwn, uncounted); err != nil {
		return nil, err
	}
	if err := collect(`SELECT s.order_id,s.item_name,0,0,0 FROM synergy_items s
		JOIN orders o ON o.id=s.order_id WHERE s.report_key IS NULL AND s.report_legacy=0
		  AND s.picked_at IS NOT NULL AND s.share_price IS NOT NULL
		  AND s.fulfillment_status IN ('picked_up','delivered','return_pending') AND `+paid,
		"eligible_uncounted", SourceSynergy, uncounted); err != nil {
		return nil, err
	}
	return out, nil
}
