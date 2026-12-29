package database

import (
	"context"
	"database/sql"
)

// Snapshot baca satu koneksi: cursor anchor menahan snapshot WAL implisit
// SQLite, jadi query berikutnya melihat keadaan yang sama walau ada
// penulis lain yang commit di antaranya, tanpa kunci tulis.
func ReadSnapshot(ctx context.Context, db *sql.DB) (*sql.Conn, func(), error) {
	conn, err := db.Conn(ctx)
	if err != nil {
		return nil, nil, err
	}
	// EXISTS tetap menghasilkan satu baris dan memulai transaksi baca.
	anchor, err := conn.QueryContext(ctx, "SELECT EXISTS(SELECT 1 FROM sqlite_master)")
	if err != nil {
		conn.Close()
		return nil, nil, err
	}
	release := func() {
		anchor.Close()
		conn.Close()
	}
	if !anchor.Next() {
		err := anchor.Err()
		release()
		if err == nil {
			err = sql.ErrNoRows
		}
		return nil, nil, err
	}
	return conn, release, nil
}
