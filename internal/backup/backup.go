package backup

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/privatefile"
)

func Create(ctx context.Context, source, destination string) error {
	directory, err := filepath.EvalSymlinks(filepath.Dir(destination))
	if err != nil {
		return err
	}
	directory, err = filepath.Abs(directory)
	if err != nil {
		return err
	}
	final := filepath.Join(directory, filepath.Base(destination))
	if _, err := os.Lstat(final); err == nil {
		return fmt.Errorf("snapshot destination already exists: %w", os.ErrExist)
	} else if !os.IsNotExist(err) {
		return err
	}
	sourcePath, err := filepath.EvalSymlinks(source)
	if err != nil {
		return fmt.Errorf("resolve source database: %w", err)
	}
	sourcePath, err = filepath.Abs(sourcePath)
	if err != nil {
		return err
	}
	for _, name := range []string{sourcePath, sourcePath + "-wal", sourcePath + "-shm", sourcePath + "-journal"} {
		if final == name {
			return errors.New("snapshot destination must not be a database or its sidecar")
		}
	}
	staging, err := os.MkdirTemp(directory, ".gostock-snapshot-")
	if err != nil {
		return fmt.Errorf("create snapshot staging directory: %w", err)
	}
	// Bersihkan hanya direktori milik percobaan ini.
	defer os.RemoveAll(staging)
	snapshot := filepath.Join(staging, "snapshot.db")
	if err := snapshotDatabase(ctx, sourcePath, snapshot); err != nil {
		return err
	}
	if err := Verify(ctx, snapshot); err != nil {
		return err
	}
	if err := syncFile(snapshot); err != nil {
		return fmt.Errorf("sync validated snapshot: %w", err)
	}
	if err := privatefile.Publish(snapshot, final); err != nil {
		return fmt.Errorf("publish snapshot without overwriting destination: %w", err)
	}
	if err := syncFile(directory); err != nil {
		return fmt.Errorf("snapshot published but directory sync failed: %w", err)
	}
	return nil
}

func snapshotDatabase(ctx context.Context, source, snapshot string) error {
	if info, err := os.Stat(source); err != nil || !info.Mode().IsRegular() {
		return errors.New("source SQLite file unavailable")
	}
	db, err := database.Connect(ctx, source, "ro", false)
	if err != nil {
		return err
	}
	defer db.Close()
	if _, err := db.ExecContext(ctx, "VACUUM INTO ?", snapshot); err != nil {
		return fmt.Errorf("create SQLite snapshot from live database: %w", err)
	}
	if err := database.SecureFile(snapshot); err != nil {
		return fmt.Errorf("secure SQLite snapshot: %w", err)
	}
	return clearBackupSessions(ctx, snapshot)
}

func clearBackupSessions(ctx context.Context, snapshot string) error {
	db, err := database.Connect(ctx, snapshot, "rw", false)
	if err != nil {
		return err
	}
	defer db.Close()
	var sessions bool
	if err := db.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='admin_sessions')").Scan(&sessions); err != nil {
		return fmt.Errorf("inspect snapshot sessions: %w", err)
	}
	if sessions {
		if _, err := db.ExecContext(ctx, "PRAGMA secure_delete=ON; DELETE FROM admin_sessions"); err != nil {
			return fmt.Errorf("remove sessions from snapshot: %w", err)
		}
	}
	return nil
}

func Verify(ctx context.Context, path string) error {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return errors.New("snapshot SQLite file unavailable")
	}
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		if _, err := os.Stat(path + suffix); !os.IsNotExist(err) {
			return errors.New("snapshot must be a standalone SQLite file")
		}
	}
	db, err := database.Connect(ctx, path, "ro", false)
	if err != nil {
		return err
	}
	defer db.Close()
	var integrity string
	if err := db.QueryRowContext(ctx, "PRAGMA integrity_check(1)").Scan(&integrity); err != nil || integrity != "ok" {
		return errors.New("snapshot SQLite integrity check failed")
	}
	var version int
	var hasCatalog bool
	if err := db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil || version < 1 || version > len(database.Migrations) {
		return errors.New("snapshot GoStock schema version is unsupported")
	}
	if err := db.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='products')").Scan(&hasCatalog); err != nil || !hasCatalog {
		return errors.New("snapshot GoStock catalog schema is unavailable")
	}
	if version >= 5 {
		var sessions bool
		if err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM admin_sessions)").Scan(&sessions); err != nil || sessions {
			return errors.New("snapshot session table must exist and be empty")
		}
	}
	if version >= 6 {
		var invalid bool
		if err := db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM orders WHERE revision IS NULL OR revision<1)").Scan(&invalid); err != nil || invalid {
			return errors.New("snapshot order revision check failed")
		}
	}
	if version >= 7 {
		if err := verifyMotifSchema(ctx, db); err != nil {
			return err
		}
	}
	rows, err := db.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return fmt.Errorf("check snapshot foreign keys: %w", err)
	}
	defer rows.Close()
	if rows.Next() {
		return errors.New("snapshot SQLite foreign key check failed")
	}
	return rows.Err()
}

func syncFile(path string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	return file.Sync()
}

// SQLite tidak menampilkan ekspresi CHECK dan predikat indeks lewat PRAGMA.
// Gunakan migrasi asli sebagai acuan tanpa menulis ke snapshot.
func verifyMotifSchema(ctx context.Context, db *sql.DB) error {
	reference, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		return err
	}
	defer reference.Close()
	for _, migration := range database.Migrations[:7] {
		if _, err := reference.ExecContext(ctx, migration); err != nil {
			return fmt.Errorf("build schema 007 reference: %w", err)
		}
	}
	const definition = "SELECT sql FROM sqlite_schema WHERE name=? AND type IN ('table','index')"
	for _, name := range []string{"product_motif_sequences", "motifs", "idx_motifs_product_number"} {
		var want, got string
		if err := reference.QueryRowContext(ctx, definition, name).Scan(&want); err != nil {
			return err
		}
		if err := db.QueryRowContext(ctx, definition, name).Scan(&got); err != nil || strings.Join(strings.Fields(got), " ") != strings.Join(strings.Fields(want), " ") {
			return fmt.Errorf("snapshot schema 007 mismatch: %s", name)
		}
	}
	// Model tanpa nomor otomatis boleh belum memiliki baris urutan.
	var invalid bool
	if err := db.QueryRowContext(ctx, `SELECT EXISTS(
 SELECT 1 FROM motifs m LEFT JOIN product_motif_sequences s ON s.product_id=m.product_id
 WHERE m.motif_number IS NOT NULL AND (s.last_number IS NULL OR s.last_number < m.motif_number)
 )`).Scan(&invalid); err != nil || invalid {
		return errors.New("snapshot motif sequence check failed")
	}
	return nil
}
