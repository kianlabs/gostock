package database

import (
	"path/filepath"
	"testing"
)

func TestOpenUsesWALSynchronousFull(t *testing.T) {
	db, err := Open(filepath.Join(t.TempDir(), "gostock.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var mode string
	if err := db.QueryRow("PRAGMA journal_mode").Scan(&mode); err != nil || mode != "wal" {
		t.Fatalf("journal_mode = %q, err %v", mode, err)
	}
	var synchronous int
	if err := db.QueryRow("PRAGMA synchronous").Scan(&synchronous); err != nil || synchronous != 2 {
		t.Fatalf("synchronous = %d, seharusnya 2 (FULL), err %v", synchronous, err)
	}
}
