package database

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

// Gunakan tx yang sama untuk mutasi, histori, dan bukti idempotensi lintas domain.
func Transact(ctx context.Context, db *sql.DB, work func(*sql.Tx) error) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin inventory transaction: %w", err)
	}
	defer tx.Rollback()
	if err := work(tx); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit inventory transaction: %w", err)
	}
	return nil
}

type Operation struct {
	Scope       string
	Key         string
	Fingerprint string
}

func (op Operation) Replay(ctx context.Context, tx *sql.Tx, result any) (bool, error) {
	if op.Key == "" {
		return false, nil
	}
	var fingerprint, response string
	err := tx.QueryRowContext(ctx, `SELECT fingerprint, response FROM inventory_requests
		WHERE scope = ? AND key = ?`, op.Scope, op.Key).Scan(&fingerprint, &response)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		var aborted bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM aborted_operations
			WHERE scope = ? AND key = ?)`, op.Scope, op.Key).Scan(&aborted); err != nil {
			return false, fmt.Errorf("lookup aborted operation: %w", err)
		}
		if aborted {
			return false, ErrOperationAborted
		}
		return false, nil
	case err != nil:
		return false, fmt.Errorf("lookup inventory request: %w", err)
	case fingerprint != op.Fingerprint:
		return false, fmt.Errorf("%w: kunci pengiriman sudah dipakai untuk isian lain", ErrConflict)
	}
	if err := json.Unmarshal([]byte(response), result); err != nil {
		return false, fmt.Errorf("decode inventory response: %w", err)
	}
	return true, nil
}

func (op Operation) Save(ctx context.Context, tx *sql.Tx, result any) error {
	if op.Key == "" {
		return nil
	}
	body, err := json.Marshal(result)
	if err != nil {
		return fmt.Errorf("encode inventory response: %w", err)
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO inventory_requests (scope, key, fingerprint, response)
		VALUES (?, ?, ?, ?)`, op.Scope, op.Key, op.Fingerprint, string(body))
	if err != nil {
		return fmt.Errorf("save inventory response: %w", err)
	}
	return nil
}

var ErrConflict = errors.New("stok atau katalog telah berubah")
var ErrOperationAborted = fmt.Errorf("%w: permintaan lama telah dibatalkan saat rekonsiliasi", ErrConflict)
