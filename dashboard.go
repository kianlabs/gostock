package main

import (
	"context"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/httpapi"
)

type Dashboard struct {
	Ready        int64 `json:"ready"`
	Keep         int64 `json:"keep"`
	Physical     int64 `json:"physical"`
	Models       int   `json:"models"`
	Motifs       int   `json:"motifs"`
	Active       int   `json:"active"`
	Unpaid       int   `json:"unpaid"`
	UnpaidAmount int64 `json:"unpaid_amount"`
	Prepared     int   `json:"prepared"`
	Expiring     int   `json:"expiring"`
}

func (r *ProductRepository) dashboard(ctx context.Context, now time.Time) (Dashboard, error) {
	var result Dashboard
	err := r.db.QueryRowContext(ctx, `WITH counts AS (
			SELECT count(*) FILTER (WHERE status IN ('keep','prepared')) active,
			 count(*) FILTER (WHERE payment_status='unpaid' AND status<>'cancelled') unpaid,
			 COALESCE(SUM(subtotal+shipping_fee) FILTER (WHERE payment_status='unpaid' AND status<>'cancelled'),0) unpaid_amount,
			 count(*) FILTER (WHERE status='prepared') prepared,
			 count(*) FILTER (WHERE status IN ('keep','prepared') AND keep_until<=?) expiring
			FROM orders
		), stock AS (
			SELECT COALESCE(SUM(v.stock-v.reserved),0) ready,COALESCE(SUM(v.reserved),0) keep, COALESCE(SUM(v.stock),0) physical
			FROM variants v JOIN motifs m ON m.id=v.motif_id JOIN products p ON p.id=m.product_id
			WHERE m.archived_at IS NULL AND p.archived_at IS NULL
		)
		SELECT stock.ready,stock.keep,stock.physical,
			(SELECT COUNT(*) FROM products WHERE archived_at IS NULL),
			(SELECT COUNT(*) FROM motifs m JOIN products p ON p.id=m.product_id WHERE m.archived_at IS NULL AND p.archived_at IS NULL),
			counts.active,counts.unpaid,counts.unpaid_amount,counts.prepared,counts.expiring FROM stock,counts`, now.Add(2*time.Hour).Unix()).
		Scan(&result.Ready, &result.Keep, &result.Physical, &result.Models, &result.Motifs, &result.Active, &result.Unpaid, &result.UnpaidAmount, &result.Prepared, &result.Expiring)
	return result, err
}

func dashboardHandler(repo *ProductRepository) gin.HandlerFunc {
	return func(c *gin.Context) {
		result, err := repo.dashboard(c.Request.Context(), time.Now())
		httpapi.Respond(c, http.StatusOK, result, err)
	}
}
