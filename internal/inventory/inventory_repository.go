package inventory

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/kianlabs/gostock/internal/database"
)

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

func (r *ProductRepository) CreateProduct(ctx context.Context, input CreateProductRequest, photos map[int]*inventoryPhoto, op database.Operation) (Product, error) {
	product := Product{Name: input.Name, Price: input.Price, Motifs: []Motif{}}
	err := database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		replayed, err := op.Replay(ctx, tx, &product)
		if err != nil {
			return err
		}
		if replayed {
			if err := requireReplayTargets(ctx, tx, "products", []int{product.ID}); err != nil {
				return err
			}
			return requireMotifReplayTargets(ctx, tx, product.Motifs)
		}
		photoID, err := storePhoto(ctx, tx, photos[0])
		if err != nil {
			return err
		}
		product.ImageURL = thumbnailURL(photoID)
		err = tx.QueryRowContext(ctx, `INSERT INTO products (id,name,price,photo_id)
			VALUES (MAX((SELECT COALESCE(MAX(id),0) FROM products),COALESCE((
				SELECT CAST(response AS INTEGER) FROM inventory_requests WHERE scope='catalog:deleted-id' AND key='products'
			),0))+1,?,?,?) RETURNING id`,
			input.Name, input.Price, photoID).Scan(&product.ID)
		if err != nil {
			return fmt.Errorf("insert product: %w", err)
		}
		for i, initial := range input.motifs() {
			if i > 0 {
				photoID, err = storePhoto(ctx, tx, photos[i])
				if err != nil {
					return fmt.Errorf("store initial photo %d: %w", i+1, err)
				}
			}
			motif, err := createMotif(ctx, tx, product.ID, product.Price, initial, photoID)
			if err != nil {
				return fmt.Errorf("create initial motif: %w", err)
			}
			product.Motifs = append(product.Motifs, motif)
		}
		return op.Save(ctx, tx, product)
	})
	return product, err
}

func (r *ProductRepository) UpdateProduct(ctx context.Context, id int, input CreateProductRequest, photo *inventoryPhoto) error {
	return database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		var previous sql.NullString
		var current catalogSnapshot
		err := tx.QueryRowContext(ctx, "SELECT name, price, photo_id FROM products WHERE id = ? AND archived_at IS NULL", id).
			Scan(&current.Name, &current.Price, &previous)
		if err != nil {
			return err
		}
		current.ImageURL = thumbnailURL(previous)
		if input.Expected != nil && *input.Expected != current {
			return fmt.Errorf("%w: periksa kembali nama, harga dan foto model", database.ErrConflict)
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

// ArchiveProduct mengarsipkan produk. Idempoten berbasis state: produk
// yang sudah terarsip mengembalikan sukses tanpa mengubah archived_at,
// jadi percobaan ulang setelah respons hilang tidak berakhir 404. Produk
// yang benar-benar tidak ada tetap ErrNoRows. Aturan bisnis (semua motif
// harus terarsip) hanya berlaku selagi produk masih aktif.
func (r *ProductRepository) ArchiveProduct(ctx context.Context, id int) error {
	return database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		var archivedAt sql.NullString
		err := tx.QueryRowContext(ctx, "SELECT archived_at FROM products WHERE id = ?", id).Scan(&archivedAt)
		if err != nil {
			return err
		}
		if archivedAt.Valid {
			return nil
		}
		var hasMotifs bool
		err = tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM motifs WHERE product_id = ? AND archived_at IS NULL)", id).Scan(&hasMotifs)
		if err != nil {
			return err
		}
		if hasMotifs {
			return fmt.Errorf("%w: arsipkan motif aktif terlebih dahulu", database.ErrConflict)
		}
		_, err = tx.ExecContext(ctx, "UPDATE products SET archived_at = CURRENT_TIMESTAMP WHERE id = ? AND archived_at IS NULL", id)
		return err
	})
}
