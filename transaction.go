package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

// Gunakan tx yang sama untuk mutasi, histori, dan bukti idempotensi lintas domain.
func (r *ProductRepository) transact(ctx context.Context, work func(*sql.Tx) error) error {
	tx, err := r.db.BeginTx(ctx, nil)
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

type inventoryOperation struct {
	scope       string
	key         string
	fingerprint string
}

func (op inventoryOperation) replay(ctx context.Context, tx *sql.Tx, result any) (bool, error) {
	if op.key == "" {
		return false, nil
	}
	var fingerprint, response string
	err := tx.QueryRowContext(ctx, `SELECT fingerprint, response FROM inventory_requests
		WHERE scope = ? AND key = ?`, op.scope, op.key).Scan(&fingerprint, &response)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return false, nil
	case err != nil:
		return false, fmt.Errorf("lookup inventory request: %w", err)
	case fingerprint != op.fingerprint:
		return false, fmt.Errorf("%w: kunci pengiriman sudah dipakai untuk isian lain", errInventoryConflict)
	}
	if err := json.Unmarshal([]byte(response), result); err != nil {
		return false, fmt.Errorf("decode inventory response: %w", err)
	}
	return true, nil
}

func (op inventoryOperation) save(ctx context.Context, tx *sql.Tx, result any) error {
	if op.key == "" {
		return nil
	}
	body, err := json.Marshal(result)
	if err != nil {
		return fmt.Errorf("encode inventory response: %w", err)
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO inventory_requests (scope, key, fingerprint, response)
		VALUES (?, ?, ?, ?)`, op.scope, op.key, op.fingerprint, string(body))
	if err != nil {
		return fmt.Errorf("save inventory response: %w", err)
	}
	return nil
}
