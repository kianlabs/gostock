package orders

import (
	"path/filepath"
	"testing"

	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/notifications"
)

func TestReadSnapshotAllowsWALWriter(t *testing.T) {
	path := filepath.Join(t.TempDir(), "snapshot.db")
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
	repo := New(db, notifications.NewEphemeral(db))
	func() {
		conn, release, err := repo.readSnapshot(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer release()
		if _, err := writer.Exec("INSERT INTO products (name,price) VALUES ('Uji',1)"); err != nil {
			t.Fatal(err)
		}
		var count int
		if err := conn.QueryRowContext(t.Context(), "SELECT count(*) FROM products").Scan(&count); err != nil || count != 0 {
			t.Fatalf("snapshot changed: count=%d err=%v", count, err)
		}
	}()
	var count int
	if err := db.QueryRow("SELECT count(*) FROM products").Scan(&count); err != nil || count != 1 {
		t.Fatalf("new read: count=%d err=%v", count, err)
	}
}
