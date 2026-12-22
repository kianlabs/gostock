package orders

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
	"github.com/kianlabs/gostock/internal/notifications"
)

type Repository struct {
	db       *sql.DB
	notifier *notifications.Service
}

// New membuat repository pesanan. Tanpa layanan notifikasi eksplisit,
// peristiwa tetap dicatat ke outbox dengan layanan sementara; worker proses
// utama yang mengirimnya.
func New(db *sql.DB, notifier ...*notifications.Service) *Repository {
	repo := &Repository{db: db}
	if len(notifier) > 0 && notifier[0] != nil {
		repo.notifier = notifier[0]
	} else {
		repo.notifier = notifications.NewEphemeral(db)
	}
	return repo
}

func Register(router *gin.Engine, db *sql.DB, notifier ...*notifications.Service) {
	repo := New(db, notifier...)
	h := orderHTTP{repo: repo}
	orders := router.Group("/api/orders")
	orders.GET("", h.list)
	orders.POST("", h.create)
	orders.GET("/preparation", h.preparation)
	orders.GET("/:order", h.detail)
	orders.POST("/:order/actions", h.action)
}

type orderHTTP struct{ repo *Repository }

func (h orderHTTP) list(c *gin.Context) {
	f := OrderFilter{Search: strings.TrimSpace(c.Query("q")), Status: c.Query("status"), Payment: c.Query("payment"), Channel: c.Query("channel"), Now: time.Now().Unix()}
	var err error
	f.Customer, err = httpapi.QueryCursor(c.Query("customer"))
	f.Cursor = c.Query("before")
	if utf8.RuneCountInString(f.Cursor) > 64 {
		err = fmt.Errorf("cursor too long")
	}
	if date := c.Query("date"); err == nil && date != "" {
		day, parseErr := time.ParseInLocation("2006-01-02", date, WIB)
		err = parseErr
		f.DayStart, f.DayEnd = day.Unix(), day.AddDate(0, 0, 1).Unix()
	}
	if err != nil || utf8.RuneCountInString(f.Search) > 120 ||
		!httpapi.OneOf(f.Status, "", "active", "keep", "prepared", "completed", "cancelled", "expiring") ||
		!httpapi.OneOf(f.Payment, "", "paid", "unpaid", "refunded") || !httpapi.OneOf(f.Channel, "", "btc", "courier", "direct") {
		httpapi.WriteError(c, httpapi.InputError("Filter pesanan tidak valid."))
		return
	}
	result, err := h.repo.List(c.Request.Context(), f)
	httpapi.Respond(c, http.StatusOK, result, err)
}

func (h orderHTTP) detail(c *gin.Context) {
	id, ok := httpapi.EntityID(c, "order", "pesanan")
	if !ok {
		return
	}
	detail, err := h.repo.orderDetail(c.Request.Context(), id)
	if errors.Is(err, sql.ErrNoRows) {
		err = httpapi.NotFoundError("Pesanan tidak ditemukan.")
	}
	httpapi.Respond(c, http.StatusOK, detail, err)
}

func orderOperation(c *gin.Context, scope string, data any) (database.Operation, error) {
	if c.GetHeader("Idempotency-Key") == "" {
		return database.Operation{}, httpapi.InputError("Kunci pengiriman pesanan wajib diisi.")
	}
	return httpapi.Operation(c, scope, data, map[int]string{})
}

func (h orderHTTP) create(c *gin.Context) {
	var input OrderInput
	err := httpapi.ReadJSON(c, &input)
	if err == nil {
		err = validateOrder(&input)
	}
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	input.SourceDeviceID = c.GetHeader("X-Device-ID")
	op, err := orderOperation(c, "orders:create", input)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	result, err := h.repo.Create(c.Request.Context(), input, op, time.Now())
	httpapi.Respond(c, http.StatusCreated, result, err)
}

func (h orderHTTP) action(c *gin.Context) {
	id, ok := httpapi.EntityID(c, "order", "pesanan")
	if !ok {
		return
	}
	var input OrderAction
	if err := httpapi.ReadJSON(c, &input); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	input.SourceDeviceID = c.GetHeader("X-Device-ID")
	op, err := orderOperation(c, fmt.Sprintf("orders:action:%d", id), input)
	if err != nil {
		httpapi.WriteError(c, err)
		return
	}
	result, err := h.repo.Change(c.Request.Context(), id, input, op, time.Now())
	if errors.Is(err, sql.ErrNoRows) {
		err = httpapi.NotFoundError("Pesanan tidak ditemukan.")
	}
	httpapi.Respond(c, http.StatusOK, result, err)
}

func (h orderHTTP) preparation(c *gin.Context) {
	channel := c.Query("channel")
	cursor := c.Query("before")
	pending := c.Query("pending") == "1"
	if len(cursor) > 64 || !httpapi.OneOf(channel, "", "btc", "courier", "direct") || !httpapi.OneOf(c.Query("pending"), "", "0", "1") {
		httpapi.WriteError(c, httpapi.InputError("Filter persiapan tidak valid."))
		return
	}
	result, err := h.repo.preparation(c.Request.Context(), channel, pending, cursor, time.Now().Unix())
	httpapi.Respond(c, http.StatusOK, result, err)
}
