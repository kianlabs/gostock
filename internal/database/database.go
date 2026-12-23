package database

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite"
)

// Open membuat berkas database 0600 bila belum ada, lalu Connect WAL.
func Open(path string) (*sql.DB, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, fmt.Errorf("create database directory: %w", err)
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	switch {
	case err == nil:
		if err := file.Close(); err != nil {
			return nil, fmt.Errorf("close empty database file: %w", err)
		}
	case !os.IsExist(err):
		return nil, fmt.Errorf("create database file: %w", err)
	}
	for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
		if err := SecureFile(path + suffix); err != nil && (suffix == "" || !os.IsNotExist(err)) {
			return nil, fmt.Errorf("secure database files: %w", err)
		}
	}
	return Connect(context.Background(), path, "rw", true)
}

func SecureFile(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("expected a regular database file")
	}
	if info.Mode().Perm() != 0600 {
		return os.Chmod(path, 0600)
	}
	return nil
}

// Connect satu koneksi saja: SQLite satu penulis, transaksi immediate
// mengunci sejak awal agar cek stok dan tulis tidak balapan.
func Connect(ctx context.Context, path, mode string, wal bool) (*sql.DB, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("resolve database path: %w", err)
	}
	options := url.Values{"mode": {mode}, "_pragma": {"foreign_keys(1)", "busy_timeout(5000)"}}
	if mode == "rw" || mode == "rwc" {
		options.Set("_txlock", "immediate")
	}
	if wal {
		options.Add("_pragma", "journal_mode(WAL)")
		// FULL: transaksi yang sudah diakui sukses tidak hilang saat listrik
		// mati mendadak. Di A5 commit terukur beberapa ms, masih aman.
		options.Add("_pragma", "synchronous(FULL)")
	}
	dsn := url.URL{Scheme: "file", Path: absolute, RawQuery: options.Encode()}
	db, err := sql.Open("sqlite", dsn.String())
	if err != nil {
		return nil, fmt.Errorf("open SQLite: %w", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("open database connection: %w", err)
	}
	return db, nil
}
