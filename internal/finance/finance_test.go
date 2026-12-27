package finance

import (
	"path/filepath"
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
	summary, err = list(t.Context(), db, Filter{Period: "all", Limit: 200}, time.Unix(2000, 0))
	if err != nil {
		t.Fatal(err)
	}
	if summary.TotalIn != 15000 || summary.Total != 2 || len(summary.Entries) != 2 {
		t.Fatalf("bacaan berikut tidak utuh: %+v", summary)
	}
}
