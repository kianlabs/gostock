package main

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
)

func registerOrderRoutes(router *gin.Engine, repo *ProductRepository) {
	h := orderHTTP{repo: repo}
	orders := router.Group("/api/orders")
	orders.GET("", h.list)
	orders.POST("", h.create)
	orders.GET("/preparation", h.preparation)
	orders.GET("/:order", h.detail)
	orders.POST("/:order/actions", h.action)
}

type orderHTTP struct{ repo *ProductRepository }

func (h orderHTTP) list(c *gin.Context) {
	f := OrderFilter{Search: strings.TrimSpace(c.Query("q")), Status: c.Query("status"), Payment: c.Query("payment"), Channel: c.Query("channel"), Now: time.Now().Unix()}
	var err error
	f.Customer, err = queryCursor(c.Query("customer"))
	f.Cursor = c.Query("before")
	if utf8.RuneCountInString(f.Cursor) > 64 {
		err = fmt.Errorf("cursor too long")
	}
	if date := c.Query("date"); err == nil && date != "" {
		day, parseErr := time.ParseInLocation("2006-01-02", date, warehouseTime)
		err = parseErr
		f.DayStart, f.DayEnd = day.Unix(), day.AddDate(0, 0, 1).Unix()
	}
	if err != nil || utf8.RuneCountInString(f.Search) > 120 ||
		!oneOf(f.Status, "", "active", "keep", "prepared", "completed", "cancelled", "expiring") ||
		!oneOf(f.Payment, "", "paid", "unpaid", "refunded") || !oneOf(f.Channel, "", "btc", "courier", "direct") {
		inventoryError(c, inventoryInputError("Filter pesanan tidak valid."))
		return
	}
	result, err := h.repo.listOrders(c.Request.Context(), f)
	orderJSON(c, http.StatusOK, result, err)
}

func oneOf(value string, options ...string) bool {
	for _, option := range options {
		if value == option {
			return true
		}
	}
	return false
}

func (h orderHTTP) detail(c *gin.Context) {
	id, ok := routeEntityID(c, "order", "pesanan")
	if !ok {
		return
	}
	detail, err := h.repo.orderDetail(c.Request.Context(), id)
	if errors.Is(err, sql.ErrNoRows) {
		err = inventoryNotFoundError("Pesanan tidak ditemukan.")
	}
	orderJSON(c, http.StatusOK, detail, err)
}

func orderOperation(c *gin.Context, scope string, data any) (database.Operation, error) {
	if c.GetHeader("Idempotency-Key") == "" {
		return database.Operation{}, inventoryInputError("Kunci pengiriman pesanan wajib diisi.")
	}
	return requestOperation(c, scope, data, nil)
}

func (h orderHTTP) create(c *gin.Context) {
	var input OrderInput
	err := readJSON(c, &input)
	if err == nil {
		err = validateOrder(&input)
	}
	if err != nil {
		inventoryError(c, err)
		return
	}
	op, err := orderOperation(c, "orders:create", input)
	if err != nil {
		inventoryError(c, err)
		return
	}
	result, err := h.repo.createOrder(c.Request.Context(), input, op, time.Now())
	orderJSON(c, http.StatusCreated, result, err)
}

func (h orderHTTP) action(c *gin.Context) {
	id, ok := routeEntityID(c, "order", "pesanan")
	if !ok {
		return
	}
	var input OrderAction
	if err := readJSON(c, &input); err != nil {
		inventoryError(c, err)
		return
	}
	op, err := orderOperation(c, fmt.Sprintf("orders:action:%d", id), input)
	if err != nil {
		inventoryError(c, err)
		return
	}
	result, err := h.repo.changeOrder(c.Request.Context(), id, input, op, time.Now())
	if errors.Is(err, sql.ErrNoRows) {
		err = inventoryNotFoundError("Pesanan tidak ditemukan.")
	}
	orderJSON(c, http.StatusOK, result, err)
}

func (h orderHTTP) preparation(c *gin.Context) {
	channel := c.Query("channel")
	cursor := c.Query("before")
	pending := c.Query("pending") == "1"
	if len(cursor) > 64 || !oneOf(channel, "", "btc", "courier", "direct") || !oneOf(c.Query("pending"), "", "0", "1") {
		inventoryError(c, inventoryInputError("Filter persiapan tidak valid."))
		return
	}
	result, err := h.repo.preparation(c.Request.Context(), channel, pending, cursor, time.Now().Unix())
	orderJSON(c, http.StatusOK, result, err)
}

func orderJSON(c *gin.Context, status int, result any, err error) {
	if err != nil {
		inventoryError(c, err)
		return
	}
	c.JSON(status, result)
}
