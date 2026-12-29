package dailyreport

import (
	"database/sql"
	"strings"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/reportlog"
)

func TestNormalizePhone(t *testing.T) {
	valid := []struct {
		in   string
		want string
	}{
		{"081234567890", "6281234567890"},
		{"+62 812-3456-7890", "6281234567890"},
		{"6281234567890", "6281234567890"},
		{"812 3456 7890", "6281234567890"},
		{"(0812) 3456.7890", "6281234567890"},
	}
	for _, tc := range valid {
		got, err := NormalizePhone(tc.in)
		if err != nil || got != tc.want {
			t.Fatalf("NormalizePhone(%q) = %q, %v; want %q", tc.in, got, err, tc.want)
		}
	}
	invalid := []string{"", "0211234567", "0812", "08123456789012345", "abc", "+1-555-123-4567", "0812+3456789"}
	for _, raw := range invalid {
		if got, err := NormalizePhone(raw); err == nil {
			t.Fatalf("NormalizePhone(%q) = %q, want error", raw, got)
		}
	}
}

func TestFormatNumbersExactWithoutRounding(t *testing.T) {
	if got := FormatRupiah(1415000); got != "1.415.000" {
		t.Fatalf("FormatRupiah = %q", got)
	}
	if got := FormatRupiah(-50000); got != "-50.000" {
		t.Fatalf("FormatRupiah neg = %q", got)
	}
	if got := FormatRupiah(0); got != "0" {
		t.Fatalf("FormatRupiah zero = %q", got)
	}
	cases := []struct {
		v    int64
		want string
	}{
		{75000, "75"},
		{255000, "255"},
		{75500, "75,5"},
		{75250, "75,25"},
		{75125, "75,125"},
		{-75500, "-75,5"},
		{500, "0,5"},
	}
	for _, tc := range cases {
		if got := FormatThousands(tc.v); got != tc.want {
			t.Fatalf("FormatThousands(%d) = %q, want %q", tc.v, got, tc.want)
		}
	}
}

func TestBuildMessageMatchesCanonicalExample(t *testing.T) {
	u := func(v int64) *int64 { return &v }
	d := Draft{
		Date:        "2026-12-23",
		Heading:     Heading(time.Date(2026, 12, 23, 0, 0, 0, 0, WIB)),
		OwnNewPcs:   1,
		IncludeCash: true,
		Stores: []StoreGroup{
			{
				StoreID: 1, Name: "Dinan", Pcs: 11, Total: 795000,
				Lines: []Line{
					{Name: "cp v jumbo", Qty: 1, Unit: u(75000), Subtotal: u(75000)},
					{Name: "cp v yukensi ruffle", Qty: 1, Unit: u(65000), Subtotal: u(65000)},
					{Name: "oneset 7/8", Qty: 1, Unit: u(60000), Subtotal: u(60000)},
					{Name: "gita set", Qty: 1, Unit: u(85000), Subtotal: u(85000)},
					{Name: "aisyah dress", Qty: 3, Unit: u(85000), Subtotal: u(255000)},
					{Name: "pendek v", Qty: 1, Unit: u(55000), Subtotal: u(55000)},
					{Name: "7/8 v", Qty: 1, Unit: u(60000), Subtotal: u(60000)},
					{Name: "erina", Qty: 1, Unit: u(55000), Subtotal: u(55000)},
					{Name: "deloria", Qty: 1, Unit: u(85000), Subtotal: u(85000)},
				},
			},
			{
				StoreID: 2, Name: "Javaz", Pcs: 6, Total: 620000,
				Lines: []Line{
					{Name: "anvaya", Qty: 2, Unit: u(80000), Subtotal: u(160000)},
					{Name: "muhi", Qty: 2, Unit: u(90000), Subtotal: u(180000)},
					{Name: "jovi", Qty: 2, Unit: u(140000), Subtotal: u(280000)},
				},
			},
		},
		Totals: Totals{OwnPcs: 1, SynergyPcs: 17, TotalPcs: 18, Obligation: 1415000},
		Cash: &Cash{
			In:         []CashLine{{Label: "Tunai", Amount: 500000}, {Label: "BRI", Amount: 1200000}, {Label: "Mandiri", Amount: 350000}},
			TotalIn:    2050000,
			Out:        []CashLine{{Label: "Setoran Dinan", Amount: 795000}, {Label: "Setoran Javaz", Amount: 620000}, {Label: "Gaji", Amount: 100000}, {Label: "Plastik OPP", Amount: 25000}},
			TotalOut:   1540000,
			Difference: 510000,
		},
	}
	msg := BuildMessage(d)
	for _, want := range []string{
		"*RABU, 23 DESEMBER 2026*",
		"*STOK SENDIRI*\n1 pcs",
		"*DINAN*",
		"cp v jumbo 75",
		"aisyah dress 3x85=255",
		"*TOTAL*\n11 pcs 795",
		"*JAVAZ*",
		"anvaya 2x80=160",
		"*TOTAL*\n6 pcs 620",
		"Stok sendiri: 1 pcs\nSinergi: 17 pcs\nTotal barang: 18 pcs\nKewajiban setoran: 1.415.000",
		"*REKAP KAS HARIAN*",
		"Tunai: 500.000",
		"*Total: 2.050.000*",
		"Setoran Dinan: 795.000",
		"*Total: 1.540.000*",
		"*SELISIH KAS*\n510.000",
		"Rekap oleh gostock.",
	} {
		if !strings.Contains(msg, want) {
			t.Fatalf("missing %q in:\n%s", want, msg)
		}
	}
	// Setiap bagian dipisah satu baris kosong agar mudah dibaca di WhatsApp.
	wantTail := `
Kewajiban setoran: 1.415.000

━━━━━━━━━━━━━━
*REKAP KAS HARIAN*

*UANG MASUK*
Tunai: 500.000
BRI: 1.200.000
Mandiri: 350.000
*Total: 2.050.000*

*UANG KELUAR*
Setoran Dinan: 795.000
Setoran Javaz: 620.000
Gaji: 100.000
Plastik OPP: 25.000
*Total: 1.540.000*

*SELISIH KAS*
510.000

━━━━━━━━━━━━━━
Rekap oleh gostock.`
	if !strings.HasSuffix(msg, wantTail) {
		t.Fatalf("jeda rekap kas salah:\n%s", msg)
	}
	d.IncludeCash = false
	noCash := BuildMessage(d)
	if strings.Contains(noCash, "REKAP KAS HARIAN") {
		t.Fatalf("cash should be omitted when IncludeCash=false:\n%s", noCash)
	}
}

func TestStateAtDeductionBackfillNeverOverridesKnownHistory(t *testing.T) {
	// Eligible at t=100 with NULL deduction; filled to 10000 at t=200 (after cutoff t=150);
	// then changed to 15000 at t=300; then cleared (NULL) at t=400.
	events := []reportlog.Event{
		{ID: 1, Qty: 2, Share: sql.NullInt64{Int64: 85000, Valid: true}, At: 100},
		{ID: 2, Qty: 2, Share: sql.NullInt64{Int64: 85000, Valid: true}, Deduction: sql.NullInt64{Int64: 10000, Valid: true}, At: 200},
		{ID: 3, Qty: 2, Share: sql.NullInt64{Int64: 85000, Valid: true}, Deduction: sql.NullInt64{Int64: 15000, Valid: true}, At: 300},
		{ID: 4, Qty: 2, Share: sql.NullInt64{Int64: 85000, Valid: true}, At: 400},
	}
	at150 := reportlog.StateAt(events, 150)
	if !at150.DeductionKnown || at150.Deduction != 10000 {
		t.Fatalf("at 150 want 10000 (first known fill), got %+v", at150)
	}
	at250 := reportlog.StateAt(events, 250)
	if !at250.DeductionKnown || at250.Deduction != 10000 {
		t.Fatalf("at 250 want 10000 (never overridden by 15000), got %+v", at250)
	}
	at350 := reportlog.StateAt(events, 350)
	if !at350.DeductionKnown || at350.Deduction != 15000 {
		t.Fatalf("at 350 want 15000, got %+v", at350)
	}
	at450 := reportlog.StateAt(events, 450)
	if !at450.DeductionKnown || at450.Deduction != 15000 {
		t.Fatalf("clearing deduction must not erase last known 15000, got %+v", at450)
	}
}

func TestStateAtRejectsDeductionFromDifferentShareContextDR001(t *testing.T) {
	// Share 85k dengan potongan NULL pada t=100; sesudah cutoff t=150 share naik 100k (t=200)
	// lalu potongan diisi 90k (t=300). Konteks 85k tidak boleh mengambil potongan 90k (-5k).
	events := []reportlog.Event{
		{ID: 1, Qty: 1, Share: sql.NullInt64{Int64: 85000, Valid: true}, At: 100},
		{ID: 2, Qty: 1, Share: sql.NullInt64{Int64: 100000, Valid: true}, At: 200},
		{ID: 3, Qty: 1, Share: sql.NullInt64{Int64: 100000, Valid: true}, Deduction: sql.NullInt64{Int64: 90000, Valid: true}, At: 300},
	}
	at150 := reportlog.StateAt(events, 150)
	if at150.DeductionKnown || at150.Recoverable {
		t.Fatalf("at 150 must be irrecoverably incomplete, got %+v", at150)
	}
	if u, ok := at150.Unit(); ok || u != 0 {
		t.Fatalf("at 150 Unit() = (%d, %v), want (0, false)", u, ok)
	}
	at350 := reportlog.StateAt(events, 350)
	if u, ok := at350.Unit(); !ok || u != 10000 {
		t.Fatalf("at 350 Unit() = (%d, %v), want (10000, true)", u, ok)
	}
}

func TestWindowBoundariesWIB(t *testing.T) {
	start, end, err := Window("2026-12-23")
	if err != nil {
		t.Fatal(err)
	}
	wantStart := time.Date(2026, 12, 22, 16, 0, 0, 0, WIB).Unix()
	wantEnd := time.Date(2026, 12, 23, 16, 0, 0, 0, WIB).Unix()
	if start != wantStart || end != wantEnd {
		t.Fatalf("window = [%d, %d), want [%d, %d)", start, end, wantStart, wantEnd)
	}
	if _, _, err := Window("2026-02-30"); err == nil {
		t.Fatal("invalid calendar date must fail")
	}
}

func TestParseCutoffAndWindowForCutoff(t *testing.T) {
	cases := []struct {
		raw  string
		h, m int
		norm string
	}{
		{"", 16, 0, "16:00"},
		{"16:00", 16, 0, "16:00"},
		{"15:00", 15, 0, "15:00"},
		{"15:30", 15, 30, "15:30"},
	}
	for _, tc := range cases {
		h, m, norm, err := ParseCutoff(tc.raw)
		if err != nil || h != tc.h || m != tc.m || norm != tc.norm {
			t.Fatalf("ParseCutoff(%q) = (%d,%d,%q,%v)", tc.raw, h, m, norm, err)
		}
		start, end, gotNorm, err := WindowForCutoff("2026-12-23", tc.raw)
		if err != nil || gotNorm != tc.norm {
			t.Fatalf("WindowForCutoff(%q) = %v, %q", tc.raw, err, gotNorm)
		}
		wantStart := time.Date(2026, 12, 22, 16, 0, 0, 0, WIB).Unix()
		wantEnd := time.Date(2026, 12, 23, tc.h, tc.m, 0, 0, WIB).Unix()
		if start != wantStart || end != wantEnd {
			t.Fatalf("cutoff %q window = [%d,%d), want [%d,%d)", tc.raw, start, end, wantStart, wantEnd)
		}
	}
	for _, bad := range []string{"14:00", "15:15", "16:30", "15.00", "abc"} {
		if _, _, _, err := ParseCutoff(bad); err == nil {
			t.Fatalf("ParseCutoff(%q) should fail", bad)
		}
	}
}

func TestCashOutLabel(t *testing.T) {
	for _, tc := range []struct{ category, note, want string }{
		{"settlement", "Setoran ke Dinan ", "Setoran Dinan"},
		{"settlement", "Setoran ke  ", "Setoran Sinergi"},
		{"settlement", "Javaz", "Setoran Javaz"},
		{"other_operational", "  Parkir  ", "Parkir"},
		{"other_operational", " ", "Pengeluaran lain"},
		{"store_refund", "Dinan", "Pengembalian dana toko"},
		{"customer_refund", "", "Refund pelanggan"},
		{"salary", "catatan", "Gaji"},
		{"opp_plastic", "", "Plastik OPP"},
		{"tape", "", "Lakban"},
		{"packing", "", "Packing"},
		{"unknown", "catatan", "unknown"},
	} {
		if got := cashOutLabel(tc.category, tc.note); got != tc.want {
			t.Errorf("cashOutLabel(%q, %q) = %q, want %q", tc.category, tc.note, got, tc.want)
		}
	}
}
