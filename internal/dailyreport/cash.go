package dailyreport

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/kianlabs/gostock/internal/reportlog"
)

type CashLine struct {
	Label  string `json:"label"`
	Amount int64  `json:"amount"`
}

// Cash dibaca dari Buku Kas existing (finance_entries) berdasarkan tanggal
// kalender WIB transaksi uang aktual, terpisah dari periode barang.
// Aturan sama dengan ringkasan Buku Kas: tanpa baris historis berwaktu tidak
// pasti, tanpa catatan yang sudah dikoreksi beserta baris pembaliknya.
type Cash struct {
	Date        string     `json:"date"`
	In          []CashLine `json:"in"`
	Out         []CashLine `json:"out"`
	TotalIn     int64      `json:"total_in"`
	TotalOut    int64      `json:"total_out"`
	Difference  int64      `json:"difference"`
	EntryCount  int        `json:"entry_count"`
	Fingerprint string     `json:"fingerprint"`
}

// LoadCash menghitung kas tanggal kalender WIB day.
func LoadCash(ctx context.Context, q reportlog.DBTX, day time.Time) (*Cash, error) {
	return loadCashRange(ctx, q, day, day)
}

// loadCashRange mencakup tanggal kalender first sampai day. first lebih awal
// dari day hanya bila ada hari libur yang digabung ke rekap day.
func loadCashRange(ctx context.Context, q reportlog.DBTX, first, day time.Time) (*Cash, error) {
	from := time.Date(first.Year(), first.Month(), first.Day(), 0, 0, 0, 0, WIB).Unix()
	to := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, WIB).Unix() + 24*3600
	rows, err := q.QueryContext(ctx, `SELECT f.id,f.direction,f.category,f.amount,f.account_id,
		COALESCE(pa.label,f.account_label),f.account_label,COALESCE(pa.kind,'unknown'),f.note,f.occurred_at
		FROM finance_entries f LEFT JOIN payment_accounts pa ON pa.id=f.account_id
		WHERE f.occurred_at>=? AND f.occurred_at<? AND f.is_historical=0 AND f.category<>'correction'
		  AND NOT EXISTS (SELECT 1 FROM finance_entries c WHERE c.correction_of=f.id)
		ORDER BY f.id`, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cash := &Cash{Date: day.Format("2006-01-02"), In: []CashLine{}, Out: []CashLine{}}
	hash := sha256.New()
	type inAcc struct {
		label string
		kind  string
		sum   int64
	}
	ins := map[int]*inAcc{}
	outs := map[string]*CashLine{}
	var outOrder []string
	for rows.Next() {
		var id, accountID int
		var direction, category, label, recordedLabel, kind, note string
		var amount, at int64
		if err := rows.Scan(&id, &direction, &category, &amount, &accountID, &label, &recordedLabel, &kind, &note, &at); err != nil {
			return nil, err
		}
		// Nama akun saat transaksi dicatat: ganti nama akun bukan perubahan kas.
		fmt.Fprintf(hash, "%d|%s|%s|%d|%d|%s|%s|%d\n", id, direction, category, amount, accountID, recordedLabel, note, at)
		cash.EntryCount++
		if direction == "in" {
			a := ins[accountID]
			if a == nil {
				a = &inAcc{label: label, kind: kind}
				ins[accountID] = a
			}
			a.sum += amount
			cash.TotalIn += amount
			continue
		}
		cash.TotalOut += amount
		name := cashOutLabel(category, note)
		l := outs[name]
		if l == nil {
			l = &CashLine{Label: name}
			outs[name] = l
			outOrder = append(outOrder, name)
		}
		l.Amount += amount
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	var accounts []*inAcc
	for _, a := range ins {
		accounts = append(accounts, a)
	}
	sort.Slice(accounts, func(i, j int) bool {
		ci, cj := accounts[i].kind == "cash", accounts[j].kind == "cash"
		if ci != cj {
			return ci
		}
		return accounts[i].label < accounts[j].label
	})
	for _, a := range accounts {
		label := a.label
		if a.kind == "cash" {
			label = "Tunai"
		}
		cash.In = append(cash.In, CashLine{Label: label, Amount: a.sum})
	}
	// Setoran dahulu, lalu refund, lalu pengeluaran manual, mengikuti urutan catat.
	sort.SliceStable(outOrder, func(i, j int) bool {
		return outRank(outOrder[i]) < outRank(outOrder[j])
	})
	for _, name := range outOrder {
		cash.Out = append(cash.Out, *outs[name])
	}
	cash.Difference = cash.TotalIn - cash.TotalOut
	cash.Fingerprint = hex.EncodeToString(hash.Sum(nil))
	return cash, nil
}

// Label juga menjadi kunci pengelompokan pengeluaran dalam rekap.
func cashOutLabel(category, note string) string {
	switch category {
	case "settlement":
		store := strings.TrimSpace(strings.TrimPrefix(note, "Setoran ke "))
		if store == "" {
			return "Setoran Sinergi"
		}
		return "Setoran " + store
	case "other_operational":
		if name := strings.TrimSpace(note); name != "" {
			return name
		}
		return "Pengeluaran lain"
	case "store_refund":
		return "Pengembalian dana toko"
	case "customer_refund":
		return "Refund pelanggan"
	case "salary":
		return "Gaji"
	case "opp_plastic":
		return "Plastik OPP"
	case "tape":
		return "Lakban"
	case "packing":
		return "Packing"
	default:
		return category
	}
}

func outRank(label string) int {
	switch {
	case strings.HasPrefix(label, "Setoran "):
		return 0
	case label == "Refund pelanggan":
		return 1
	}
	return 2
}
