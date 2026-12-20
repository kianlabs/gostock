package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
)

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

func (r *ProductRepository) FindProduct(ctx context.Context, id int) (Product, error) {
	products, err := r.findProducts(ctx, id)
	if err != nil {
		return Product{}, err
	}
	if len(products) == 0 {
		return Product{}, sql.ErrNoRows
	}
	return products[0], nil
}

func (r *ProductRepository) CheckActiveProduct(ctx context.Context, id int) error {
	var productID int
	return r.db.QueryRowContext(ctx, "SELECT id FROM products WHERE id = ? AND archived_at IS NULL", id).Scan(&productID)
}

func activeProductPrice(ctx context.Context, tx *sql.Tx, productID int) (int, error) {
	var price int
	err := tx.QueryRowContext(ctx, "SELECT price FROM products WHERE id = ? AND archived_at IS NULL", productID).Scan(&price)
	return price, err
}

func activeMotifPrice(ctx context.Context, tx *sql.Tx, productID, motifID int) (int, error) {
	var price int
	err := tx.QueryRowContext(ctx, `SELECT p.price FROM products p JOIN motifs m ON m.product_id = p.id
		WHERE p.id = ? AND m.id = ? AND p.archived_at IS NULL AND m.archived_at IS NULL`, productID, motifID).Scan(&price)
	return price, err
}

func (r *ProductRepository) CreateProductWithPhoto(ctx context.Context, input CreateProductRequest, photo *inventoryPhoto) (Product, error) {
	if photo == nil {
		return r.Create(ctx, input.Name, input.Price)
	}
	product := Product{Name: input.Name, Price: input.Price, Motifs: []Motif{}, ImageURL: "/api/photos/" + photo.ID + "?thumbnail=1"}
	err := r.transact(ctx, func(tx *sql.Tx) error {
		photoID, err := storePhoto(ctx, tx, photo)
		if err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, "INSERT INTO products (name, price, photo_id) VALUES (?, ?, ?) RETURNING id",
			input.Name, input.Price, photoID).Scan(&product.ID)
	})
	return product, err
}

func (r *ProductRepository) UpdateProduct(ctx context.Context, id int, input CreateProductRequest, photo *inventoryPhoto) error {
	return r.transact(ctx, func(tx *sql.Tx) error {
		var previous sql.NullString
		var current catalogSnapshot
		err := tx.QueryRowContext(ctx, "SELECT name, price, photo_id FROM products WHERE id = ? AND archived_at IS NULL", id).
			Scan(&current.Name, &current.Price, &previous)
		if err != nil {
			return err
		}
		if previous.Valid {
			current.ImageURL = "/api/photos/" + previous.String + "?thumbnail=1"
		}
		if input.Expected != nil && *input.Expected != current {
			return fmt.Errorf("%w: periksa kembali nama, harga dan foto model", errInventoryConflict)
		}
		photoID, err := storePhoto(ctx, tx, photo)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE products SET name = ?, price = ?, photo_id = COALESCE(?, photo_id)
			WHERE id = ?`, input.Name, input.Price, photoID, id)
		if err != nil {
			return fmt.Errorf("update product: %w", err)
		}
		return deleteUnusedPhoto(ctx, tx, previous)
	})
}

func (r *ProductRepository) ArchiveProduct(ctx context.Context, id int) error {
	return r.transact(ctx, func(tx *sql.Tx) error {
		if _, err := activeProductPrice(ctx, tx, id); err != nil {
			return err
		}
		var hasMotifs bool
		err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM motifs WHERE product_id = ? AND archived_at IS NULL)", id).Scan(&hasMotifs)
		if err != nil {
			return err
		}
		if hasMotifs {
			return fmt.Errorf("%w: arsipkan motif aktif terlebih dahulu", errInventoryConflict)
		}
		_, err = tx.ExecContext(ctx, "UPDATE products SET archived_at = CURRENT_TIMESTAMP WHERE id = ?", id)
		return err
	})
}
