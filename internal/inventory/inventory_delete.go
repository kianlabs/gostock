package inventory

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
)

type deletionTarget struct {
	product, motif, variant int
}

type deletionVariant struct {
	ID    int    `json:"id"`
	Size  string `json:"size"`
	Stock int    `json:"stock"`
}

type deletionConfirmation struct {
	Name     string            `json:"name"`
	Variants []deletionVariant `json:"variants"`
}

func (h inventoryHTTP) deletePermanently(c *gin.Context) {
	product, ok := routeInventoryID(c, "product")
	if !ok {
		return
	}
	target := deletionTarget{product: product}
	for _, part := range []struct {
		param string
		id    *int
	}{{"motif", &target.motif}, {"variant", &target.variant}} {
		if c.Param(part.param) != "" {
			*part.id, ok = routeInventoryID(c, part.param)
			if !ok {
				return
			}
		}
	}
	var expected deletionConfirmation
	if err := httpapi.ReadJSON(c, &expected); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	if expected.Name == "" || expected.Variants == nil {
		httpapi.WriteError(c, httpapi.InputError("Tinjau nama dan stok sebelum menghapus."))
		return
	}
	scope := fmt.Sprintf("delete:%d:%d:%d", target.product, target.motif, target.variant)
	op, err := requestOperation(c, scope, expected, nil)
	if err == nil {
		err = h.repo.deleteCatalogEntry(c.Request.Context(), target, expected, op)
	}
	sendInventoryNoContent(c, err)
}

func (r *ProductRepository) deleteCatalogEntry(ctx context.Context, target deletionTarget, expected deletionConfirmation, op database.Operation) error {
	return database.Transact(ctx, r.db, func(tx *sql.Tx) error {
		var receipt struct{}
		replayed, err := op.Replay(ctx, tx, &receipt)
		if err != nil || replayed {
			return err
		}

		var name string
		var modelPhoto sql.NullString
		if err := tx.QueryRowContext(ctx, "SELECT name,photo_id FROM products WHERE id=? AND archived_at IS NULL",
			target.product).Scan(&name, &modelPhoto); err != nil {
			return err
		}
		if target.motif != 0 {
			if err := tx.QueryRowContext(ctx, "SELECT name FROM motifs WHERE product_id=? AND id=? AND archived_at IS NULL",
				target.product, target.motif).Scan(&name); err != nil {
				return err
			}
		}

		where, args := target.variantFilter()
		current, err := readDeletionVariants(ctx, tx, where, args)
		if err != nil {
			return err
		}
		if target.variant != 0 {
			if len(current) != 1 {
				return sql.ErrNoRows
			}
			name = current[0].Size
		}

		slices.SortFunc(expected.Variants, func(a, b deletionVariant) int { return cmp.Compare(a.ID, b.ID) })
		if expected.Name != name || !slices.Equal(expected.Variants, current) {
			return fmt.Errorf("%w: nama, ukuran, atau stok berubah. Tutup dan tinjau data terbaru sebelum menghapus", database.ErrConflict)
		}
		if err := removeCatalogRows(ctx, tx, target, where, args, modelPhoto); err != nil {
			return err
		}
		return op.Save(ctx, tx, receipt)
	})
}

func (target deletionTarget) variantFilter() (string, []any) {
	where, args := "m.product_id=?", []any{target.product}
	if target.motif != 0 {
		where += " AND m.id=?"
		args = append(args, target.motif)
	}
	if target.variant != 0 {
		where += " AND v.id=?"
		args = append(args, target.variant)
	}
	return where, args
}

func readDeletionVariants(ctx context.Context, tx *sql.Tx, where string, args []any) ([]deletionVariant, error) {
	rows, err := tx.QueryContext(ctx, `SELECT v.id,v.size,v.stock,v.reserved,m.archived_at IS NULL,
		EXISTS(SELECT 1 FROM order_items i WHERE i.variant_id=v.id) OR
		EXISTS(SELECT 1 FROM stock_movements s WHERE s.variant_id=v.id AND s.order_id IS NOT NULL)
		FROM variants v JOIN motifs m ON m.id=v.motif_id WHERE `+where+` ORDER BY v.id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var variants []deletionVariant
	for rows.Next() {
		var v deletionVariant
		var reserved int
		var active, ordered bool
		if err := rows.Scan(&v.ID, &v.Size, &v.Stock, &reserved, &active, &ordered); err != nil {
			return nil, err
		}
		if reserved != 0 || ordered {
			return nil, fmt.Errorf("%w: barang memiliki Keep atau riwayat pesanan. Gunakan arsip sesuai aturan stok", database.ErrConflict)
		}
		if !active && v.Stock != 0 {
			return nil, fmt.Errorf("%w: periksa stok pada motif arsip sebelum menghapus produk", database.ErrConflict)
		}
		if active {
			variants = append(variants, v)
		}
	}
	return variants, rows.Err()
}

func removeCatalogRows(ctx context.Context, tx *sql.Tx, target deletionTarget, where string, args []any, modelPhoto sql.NullString) error {
	variants := "(SELECT v.id FROM variants v JOIN motifs m ON m.id=v.motif_id WHERE " + where + ")"
	if _, err := tx.ExecContext(ctx, `UPDATE variant_id_sequence SET last_id=MAX(last_id,
		COALESCE((SELECT MAX(id) FROM variants WHERE id IN `+variants+`),0)) WHERE singleton=1`, args...); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM stock_movements WHERE order_id IS NULL AND variant_id IN "+variants, args...); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM variants WHERE id IN "+variants, args...); err != nil {
		return err
	}
	if target.variant != 0 {
		return nil
	}

	motifs := "product_id=?"
	motifArgs := []any{target.product}
	if target.motif != 0 {
		motifs += " AND id=?"
		motifArgs = append(motifArgs, target.motif)
	}
	rows, err := tx.QueryContext(ctx, "DELETE FROM motifs WHERE "+motifs+" RETURNING id,photo_id", motifArgs...)
	if err != nil {
		return err
	}
	var newestMotif int
	var photos []sql.NullString
	for rows.Next() {
		var id int
		var photo sql.NullString
		if err := rows.Scan(&id, &photo); err != nil {
			rows.Close()
			return err
		}
		newestMotif = max(newestMotif, id)
		if photo.Valid {
			photos = append(photos, photo)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if newestMotif != 0 {
		if err := rememberDeletedID(ctx, tx, "motifs", newestMotif); err != nil {
			return err
		}
	}
	if target.motif == 0 {
		if _, err := tx.ExecContext(ctx, "DELETE FROM product_motif_sequences WHERE product_id=?", target.product); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM products WHERE id=?", target.product); err != nil {
			return err
		}
		if err := rememberDeletedID(ctx, tx, "products", target.product); err != nil {
			return err
		}
		photos = append(photos, modelPhoto)
	}
	for _, photo := range photos {
		if err := deleteUnusedPhoto(ctx, tx, photo); err != nil {
			return err
		}
	}
	return nil
}

// Simpan ID tertinggi agar tautan, formulir dan retry lama tidak menyasar entitas pengganti.
func rememberDeletedID(ctx context.Context, tx *sql.Tx, table string, id int) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO inventory_requests (scope,key,fingerprint,response)
		VALUES ('catalog:deleted-id', ?, '', ?)
		ON CONFLICT(scope,key) DO UPDATE SET response=excluded.response
		WHERE CAST(excluded.response AS INTEGER)>CAST(inventory_requests.response AS INTEGER)`, table, strconv.Itoa(id))
	return err
}

// Pertahankan kunci yang sudah dipakai. Tolak replay jika tujuan sudah dihapus agar mutasi tidak terulang.
func requireReplayTargets(ctx context.Context, tx *sql.Tx, table string, ids []int) error {
	if len(ids) == 0 {
		return nil
	}
	var present int
	body, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	query := "SELECT COUNT(*) FROM json_each(?) j JOIN " + table + " t ON t.id=j.value"
	if err := tx.QueryRowContext(ctx, query, string(body)).Scan(&present); err != nil {
		return err
	}
	if present != len(ids) {
		return fmt.Errorf("%w: barang pada permintaan sebelumnya telah dihapus. Muat ulang katalog", database.ErrConflict)
	}
	return nil
}

func requireMotifReplayTargets(ctx context.Context, tx *sql.Tx, motifs []Motif) error {
	var motifIDs, variantIDs []int
	for _, motif := range motifs {
		motifIDs = append(motifIDs, motif.ID)
		for _, variant := range motif.Variants {
			variantIDs = append(variantIDs, variant.ID)
		}
	}
	if err := requireReplayTargets(ctx, tx, "motifs", motifIDs); err != nil {
		return err
	}
	return requireReplayTargets(ctx, tx, "variants", variantIDs)
}
