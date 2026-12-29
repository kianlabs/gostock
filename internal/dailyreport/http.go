package dailyreport

import (
	"database/sql"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/httpapi"
	"github.com/kianlabs/gostock/internal/reportlog"
)

type lockInput struct {
	ReviewFingerprint string `json:"review_fingerprint"`
	Date              string `json:"date"`
	IncludeCash       bool   `json:"include_cash"`
	Cutoff            string `json:"cutoff"`
}

type reconcileInput struct {
	OrderID int    `json:"order_id"`
	Note    string `json:"note"`
	Confirm bool   `json:"confirm"`
}

type closedDayInput struct {
	Date   string `json:"date"`
	Closed bool   `json:"closed"`
}

type phoneInput struct {
	Phone string `json:"phone"`
}

func Register(router *gin.Engine, db *sql.DB) {
	group := router.Group("/api/daily-report")
	group.GET("", func(c *gin.Context) {
		date := c.Query("date")
		if date == "" {
			date = reportlog.Now().In(WIB).Format("2006-01-02")
		}
		if !httpapi.OneOf(c.Query("include_cash"), "", "0", "1") {
			httpapi.WriteError(c, httpapi.InputError("Opsi kas tidak valid."))
			return
		}
		result, err := GetWithCutoff(c.Request.Context(), db, date, c.Query("cutoff"), c.Query("include_cash") != "0")
		httpapi.Respond(c, http.StatusOK, result, err)
	})
	group.POST("/lock", func(c *gin.Context) {
		var input lockInput
		if err := httpapi.ReadJSON(c, &input); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		result, err := LockWithCutoff(c.Request.Context(), db, input.Date, input.Cutoff, input.IncludeCash, input.ReviewFingerprint)
		if errors.Is(err, errReviewChanged) {
			c.JSON(http.StatusConflict, gin.H{"error": err.Error()})
			return
		}
		httpapi.Respond(c, http.StatusOK, result, err)
	})
	group.PUT("/closed-day", func(c *gin.Context) {
		var input closedDayInput
		if err := httpapi.ReadJSON(c, &input); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		result, err := SetClosedDay(c.Request.Context(), db, input.Date, input.Closed)
		httpapi.Respond(c, http.StatusOK, result, err)
	})
	group.POST("/reconcile", func(c *gin.Context) {
		var input reconcileInput
		if err := httpapi.ReadJSON(c, &input); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		if !input.Confirm {
			httpapi.WriteError(c, httpapi.InputError("Rekonsiliasi wajib dikonfirmasi eksplisit."))
			return
		}
		changed, err := Reconcile(c.Request.Context(), db, input.OrderID, input.Note)
		httpapi.Respond(c, http.StatusOK, gin.H{"changed": changed}, err)
	})
	settings := router.Group("/api/settings/whatsapp")
	settings.GET("", func(c *gin.Context) {
		phone, err := GetPhone(c.Request.Context(), db)
		httpapi.Respond(c, http.StatusOK, gin.H{"phone": phone, "configured": phone != ""}, err)
	})
	settings.PUT("", func(c *gin.Context) {
		var input phoneInput
		if err := httpapi.ReadJSON(c, &input); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		phone, err := SetPhone(c.Request.Context(), db, input.Phone, reportlog.Now().Unix())
		httpapi.Respond(c, http.StatusOK, gin.H{"phone": phone, "configured": phone != ""}, err)
	})
}
