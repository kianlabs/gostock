package database

import (
	"database/sql"
	"testing"
)

func TestMigrationV6ToV7PreservesExistingMotifNames(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("PRAGMA foreign_keys = ON"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 6; i++ {
		if _, err := db.Exec(Migrations[i]); err != nil {
			t.Fatalf("apply migration %d: %v", i+1, err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 6"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO products (id, name, price) VALUES (1, 'Virra', 70000), (2, 'Nanda', 75000);
		INSERT INTO motifs (id, product_id, name, image_url) VALUES (1, 1, 'Motif 001', ''), (2, 2, 'Motif 002', '');`); err != nil {
		t.Fatal(err)
	}
	if err := Migrate(db); err != nil {
		t.Fatalf("migrate v6->v7: %v", err)
	}
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 7 {
		t.Fatalf("schema version = %d, %v; want 7", version, err)
	}
	// Migrasi mempertahankan nama lama.
	var name1, name2 string
	if err := db.QueryRow("SELECT name FROM motifs WHERE id=1").Scan(&name1); err != nil || name1 != "Motif 001" {
		t.Fatalf("motif 1 name = %q, %v", name1, err)
	}
	if err := db.QueryRow("SELECT name FROM motifs WHERE id=2").Scan(&name2); err != nil || name2 != "Motif 002" {
		t.Fatalf("motif 2 name = %q, %v", name2, err)
	}
	// Urutan awal mencegah benturan dengan nomor lama.
	var seq1, seq2 int
	if err := db.QueryRow("SELECT last_number FROM product_motif_sequences WHERE product_id=1").Scan(&seq1); err != nil || seq1 != 1 {
		t.Fatalf("seq1 = %d, %v; want 1", seq1, err)
	}
	if err := db.QueryRow("SELECT last_number FROM product_motif_sequences WHERE product_id=2").Scan(&seq2); err != nil || seq2 != 2 {
		t.Fatalf("seq2 = %d, %v; want 2", seq2, err)
	}
}
