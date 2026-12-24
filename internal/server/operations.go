package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/httpapi"
)

var validOperationScope = regexp.MustCompile(`^[a-z0-9][a-z0-9:_-]{0,119}$`)

func dbInstanceID(ctx context.Context, db *sql.DB) (string, error) {
	var salt, hash []byte
	var revision int64
	err := db.QueryRowContext(ctx, "SELECT pin_salt, pin_hash, revision FROM admin_auth WHERE id = 1").
		Scan(&salt, &hash, &revision)
	if errors.Is(err, sql.ErrNoRows) {
		return "uninitialized", nil
	}
	if err != nil {
		return "", err
	}
	sum := sha256.New()
	sum.Write([]byte("gostock-db-instance-v1:"))
	sum.Write(salt)
	sum.Write([]byte(":"))
	sum.Write(hash)
	sum.Write([]byte(":"))
	sum.Write([]byte(strconv.FormatInt(revision, 10)))
	return hex.EncodeToString(sum.Sum(nil))[:32], nil
}

func validOperationKey(key string) bool {
	if len(key) == 0 || len(key) > 128 {
		return false
	}
	for i := 0; i < len(key); i++ {
		if key[i] <= 0x20 || key[i] >= 0x7f {
			return false
		}
	}
	return true
}

func registerOperationRoutes(router *gin.Engine, db *sql.DB) {
	router.GET("/api/operations/instance", func(c *gin.Context) {
		instanceID, err := dbInstanceID(c.Request.Context(), db)
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"db_instance_id": instanceID})
	})

	router.GET("/api/operations/status", func(c *gin.Context) {
		scope := strings.TrimSpace(c.Query("scope"))
		key := strings.TrimSpace(c.Query("key"))
		if !validOperationScope.MatchString(scope) || !validOperationKey(key) {
			httpapi.WriteError(c, httpapi.InputError("Parameter status operasi tidak valid."))
			return
		}
		instanceID, err := dbInstanceID(c.Request.Context(), db)
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		var exists bool
		err = db.QueryRowContext(c.Request.Context(),
			"SELECT EXISTS(SELECT 1 FROM inventory_requests WHERE scope = ? AND key = ?)",
			scope, key).Scan(&exists)
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		status := "not_found"
		if exists {
			status = "committed"
		}
		c.JSON(http.StatusOK, gin.H{
			"status":         status,
			"scope":          scope,
			"key":            key,
			"db_instance_id": instanceID,
		})
	})
}
