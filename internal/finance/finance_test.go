package finance

import (
	"path/filepath"
	"slices"
	"strconv"
	"testing"
	"time"

	"github.com/kianlabs/gostock/internal/database"
)

// Jika transaksi selesai di antara pembacaan ringkasan dan daftar,
// keduanya baru boleh menampilkan perubahan pada permintaan berikutnya.
func TestListSnapshotConsistentWithConcurrentWriter(t *testing.T) {
	path := filepath.Join(t.TempDir(), "finance.db")
	db, err := database.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	writer, err := database.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer writer.Close()
	insert := func(amount int64, key string) {
		_, err := writer.Exec(`INSERT INTO finance_entries(direction,category,amount,account_id,
			account_label,method,occurred_at,source_kind,source_id,source_key,created_at)
			VALUES('in','customer_payment',?,1,'Kas tunai','cash',1000,'uji',0,?,1000)`, amount, key)
		if err != nil {
			t.Fatal(err)
		}
	}
	insert(10000, "uji:awal")
	summary, err := listWithHook(t.Context(), db, Filter{Period: "all", Limit: 200},
		time.Unix(2000, 0), func() { insert(5000, "uji:di-tengah") })
	if err != nil {
		t.Fatal(err)
	}
	if summary.TotalIn != 10000 || summary.Total != 1 || len(summary.Entries) != 1 {
		t.Fatalf("snapshot bocor penulis tengah: %+v", summary)
	}
	revision := summary.Revision
	summary, err = list(t.Context(), db, Filter{Period: "all", Limit: 200}, time.Unix(2000, 0))
	if err != nil {
		t.Fatal(err)
	}
	if summary.Revision <= revision || summary.TotalIn != 15000 || summary.Total != 2 || len(summary.Entries) != 2 {
		t.Fatalf("bacaan berikut tidak utuh: %+v", summary)
	}
}

// Total per hari dihitung server memakai batas hari WIB untuk seluruh filter,
// bukan hanya baris pada halaman yang sedang dimuat.
func TestListDayTotals(t *testing.T) {
	db, err := database.Open(filepath.Join(t.TempDir(), "finance.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	}()
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	at := func(day, hour, minute, second int) int64 {
		return time.Date(2026, 12, day, hour, minute, second, 0, WIB).Unix()
	}
	insert := func(id int, direction, category string, amount, account, occurred int64, correctionOf any, historical int) {
		t.Helper()
		if _, err := db.Exec(`INSERT INTO finance_entries(id,direction,category,amount,account_id,
			account_label,method,occurred_at,source_kind,source_id,source_key,correction_of,is_historical,created_at)
			VALUES(?,?,?,?,?,'uji','cash',?,'manual',0,?,?,?,1000)`,
			id, direction, category, amount, account, occurred, "uji:"+strconv.Itoa(id), correctionOf, historical); err != nil {
			t.Fatal(err)
		}
	}
	insert(1, "in", "customer_payment", 300, 1, at(27, 23, 59, 59), nil, 0)
	insert(2, "in", "customer_payment", 500, 2, at(28, 0, 0, 0), nil, 0)
	insert(3, "out", "tape", 50, 1, at(28, 10, 0, 0), nil, 0)
	insert(4, "out", "salary", 90, 1, at(28, 11, 0, 0), nil, 0)
	insert(5, "in", "correction", 90, 1, at(28, 11, 0, 0), 4, 0)
	insert(6, "in", "customer_payment", 700, 1, at(27, 12, 0, 0), nil, 1)

	check := func(filter Filter, want []DayTotals) Summary {
		t.Helper()
		summary, err := list(t.Context(), db, filter, time.Unix(at(28, 12, 0, 0), 0))
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(summary.Days, want) {
			t.Fatalf("total harian %+v: got %+v want %+v", filter, summary.Days, want)
		}
		return summary
	}
	today := DayTotals{Key: "2026-12-28", Count: 4, In: 500, Out: 50}
	yesterday := DayTotals{Key: "2026-12-27", Count: 1, In: 300}
	// Waktu estimasi tidak boleh dianggap tanggal pasti dan selalu paling akhir.
	historical := DayTotals{Key: "historical", Count: 1, In: 700}

	first := check(Filter{Period: "all", Limit: 1}, []DayTotals{today, yesterday, historical})
	check(Filter{Period: "all", Limit: 1, Cursor: first.NextCursor}, []DayTotals{today, yesterday, historical})
	check(Filter{Period: "month", Limit: 200}, []DayTotals{today, yesterday})
	check(Filter{Period: "month", Limit: 200, AccountID: 2}, []DayTotals{{Key: "2026-12-28", Count: 1, In: 500}})
	check(Filter{Period: "month", Limit: 200, Category: "packing"}, []DayTotals{})

	for _, entry := range check(Filter{Period: "all", Limit: 200}, []DayTotals{today, yesterday, historical}).Entries {
		if entry.IsCorrected != (entry.ID == 4) {
			t.Fatalf("penanda sudah dikoreksi salah: %+v", entry)
		}
	}
}
