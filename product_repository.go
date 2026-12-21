package main

import (
	"context"
	"database/sql"
	"fmt"
)

type ProductRepository struct {
	db *sql.DB
}

func NewProductRepository(db *sql.DB) *ProductRepository {
	return &ProductRepository{db: db}
}

func (r *ProductRepository) FindAll(ctx context.Context) ([]Product, error) {
	return r.findProducts(ctx, 0)
}

func (r *ProductRepository) findProducts(ctx context.Context, productID int) ([]Product, error) {
	query := `
		SELECT
			p.id, p.name, p.price, COALESCE('/api/photos/' || p.photo_id || '?thumbnail=1', ''),
			m.id, m.name, COALESCE('/api/photos/' || m.photo_id, m.image_url), m.photo_id IS NOT NULL,
			v.id, v.size, CASE WHEN v.uses_default_price THEN p.price ELSE v.price END,
			v.stock, v.reserved, v.uses_default_price
		FROM products AS p
		LEFT JOIN motifs AS m ON m.product_id = p.id AND m.archived_at IS NULL
		LEFT JOIN variants AS v ON v.motif_id = m.id
		WHERE p.archived_at IS NULL`
	var args []any
	if productID != 0 {
		query += " AND p.id = ?"
		args = append(args, productID)
	}
	query += " ORDER BY p.id, m.id, v.id"

	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("failed to query products: %w", err)
	}
	defer rows.Close()

	// Scan into reusable values. Only append copies to the result.
	var product Product
	var motifID, variantID sql.NullInt64
	var motifName, motifImageURL, variantSize sql.NullString
	var hasPhoto bool
	var usesDefault sql.NullBool
	var variantPrice, variantStock, variantReserved sql.NullInt64
	products := make([]Product, 0)
	for rows.Next() {
		err := rows.Scan(
			&product.ID,
			&product.Name,
			&product.Price,
			&product.ImageURL,
			&motifID,
			&motifName,
			&motifImageURL,
			&hasPhoto,
			&variantID,
			&variantSize,
			&variantPrice,
			&variantStock,
			&variantReserved,
			&usesDefault,
		)
		if err != nil {
			return nil, fmt.Errorf("failed to scan product: %w", err)
		}
		if len(products) == 0 || products[len(products)-1].ID != product.ID {
			product.Motifs = make([]Motif, 0)
			products = append(products, product)
		}
		currentProduct := &products[len(products)-1]
		if !motifID.Valid {
			continue
		}
		if len(currentProduct.Motifs) == 0 ||
			currentProduct.Motifs[len(currentProduct.Motifs)-1].ID != int(motifID.Int64) {
			motif := Motif{
				ID:       int(motifID.Int64),
				Name:     motifName.String,
				ImageURL: motifImageURL.String,
			}
			if hasPhoto {
				motif.ThumbnailURL = motif.ImageURL + "?thumbnail=1"
			}
			motif.Variants = make([]Variant, 0)
			currentProduct.Motifs = append(currentProduct.Motifs, motif)
		}
		currentMotif := &currentProduct.Motifs[len(currentProduct.Motifs)-1]
		if !variantID.Valid {
			continue
		}
		if len(currentMotif.Variants) == 0 ||
			currentMotif.Variants[len(currentMotif.Variants)-1].ID != int(variantID.Int64) {
			variant := Variant{
				ID:               int(variantID.Int64),
				Size:             variantSize.String,
				Price:            int(variantPrice.Int64),
				Stock:            int(variantStock.Int64),
				Reserved:         int(variantReserved.Int64),
				UsesDefaultPrice: usesDefault.Bool,
			}
			currentMotif.Variants = append(currentMotif.Variants, variant)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("failed to iterate products: %w", err)
	}
	return products, nil
}
