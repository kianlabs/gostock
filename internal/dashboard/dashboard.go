package dashboard

import (
	"context"
	"database/sql"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/httpapi"
	"github.com/kianlabs/gostock/internal/orders"
)

type Dashboard struct {
	Ready           int64 `json:"ready"`
	Keep            int64 `json:"keep"`
	Physical        int64 `json:"physical"`
	Models          int   `json:"models"`
	Motifs          int   `json:"motifs"`
	Active          int   `json:"active"`
	Unpaid          int   `json:"unpaid"`
	UnpaidAmount    int64 `json:"unpaid_amount"`
	RefundDue       int   `json:"refund_due"`
	RefundDueAmount int64 `json:"refund_due_amount"`
	Prepared        int   `json:"prepared"`
	Expiring        int   `json:"expiring"`
}

func summary(ctx context.Context, db *sql.DB, now time.Time) (Dashboard, error) {
	var result Dashboard
	err := db.QueryRowContext(ctx, `WITH classified AS (
            SELECT o.*, `+orders.RefundOnlySQL+` refund_only, `+orders.NetPaidSQL+` net_paid
            FROM orders o
        ), counts AS (
            SELECT count(*) FILTER (WHERE status IN ('keep','prepared') AND NOT refund_only) active,
                count(*) FILTER (WHERE payment_status='unpaid' AND status<>'cancelled' AND NOT refund_only) unpaid,
                COALESCE(SUM(subtotal+shipping_fee-net_paid-compensation_amount)
                    FILTER (WHERE payment_status='unpaid' AND status<>'cancelled' AND NOT refund_only),0) unpaid_amount,
                count(*) FILTER (WHERE refund_only AND net_paid>0) refund_due,
                COALESCE(SUM(net_paid) FILTER (WHERE refund_only AND net_paid>0),0) refund_due_amount,
                count(*) FILTER (WHERE status='prepared' AND NOT refund_only) prepared,
                count(*) FILTER (WHERE status IN ('keep','prepared') AND NOT refund_only AND keep_until<=?) expiring
            FROM classified
        ), stock AS (
			SELECT COALESCE(SUM(v.stock-v.reserved),0) ready,COALESCE(SUM(v.reserved),0) keep, COALESCE(SUM(v.stock),0) physical
			FROM variants v JOIN motifs m ON m.id=v.motif_id JOIN products p ON p.id=m.product_id
			WHERE m.archived_at IS NULL AND p.archived_at IS NULL
		)
		SELECT stock.ready,stock.keep,stock.physical,
			(SELECT COUNT(*) FROM products WHERE archived_at IS NULL),
			(SELECT COUNT(*) FROM motifs m JOIN products p ON p.id=m.product_id WHERE m.archived_at IS NULL AND p.archived_at IS NULL),
			counts.active,counts.unpaid,counts.unpaid_amount,counts.refund_due,counts.refund_due_amount,counts.prepared,counts.expiring FROM stock,counts`, now.Add(2*time.Hour).Unix()).
		Scan(&result.Ready, &result.Keep, &result.Physical, &result.Models, &result.Motifs, &result.Active, &result.Unpaid, &result.UnpaidAmount, &result.RefundDue, &result.RefundDueAmount, &result.Prepared, &result.Expiring)
	return result, err
}

func Handler(db *sql.DB) gin.HandlerFunc {
	return func(c *gin.Context) {
		result, err := summary(c.Request.Context(), db, time.Now())
		httpapi.Respond(c, http.StatusOK, result, err)
	}
}
