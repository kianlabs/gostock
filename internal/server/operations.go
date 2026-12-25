package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
)

var validOperationScope = regexp.MustCompile(`^[a-z0-9][a-z0-9:_-]{0,119}$`)

// dbInstanceID membaca identitas instance stabil dari db_metadata agar rotasi
// PIN atau perubahan auth revision pada database yang sama tidak memicu
// peringatan penggantian database palsu (EXT006-C).
func dbInstanceID(ctx context.Context, db *sql.DB) (string, error) {
	var instanceID string
	err := db.QueryRowContext(ctx, "SELECT instance_id FROM db_metadata WHERE singleton = 1").
		Scan(&instanceID)
	if errors.Is(err, sql.ErrNoRows) {
		return "uninitialized", nil
	}
	if err != nil {
		return "", err
	}
	return instanceID, nil
}

func dbInstanceIDTx(ctx context.Context, tx *sql.Tx) (string, error) {
	var instanceID string
	err := tx.QueryRowContext(ctx, "SELECT instance_id FROM db_metadata WHERE singleton = 1").
		Scan(&instanceID)
	if errors.Is(err, sql.ErrNoRows) {
		return "uninitialized", nil
	}
	if err != nil {
		return "", err
	}
	return instanceID, nil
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

type reconcileRequest struct {
	Scope        string `json:"scope"`
	Key          string `json:"key"`
	DBInstanceID string `json:"db_instance_id,omitempty"`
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

	// Endpoint read-only: tidak pernah membatalkan operasi dan tidak
	// mengembalikan "not_found" sebagai kegagalan terminal (EXT006-A).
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
		var committed, aborted bool
		if err := db.QueryRowContext(c.Request.Context(),
			"SELECT EXISTS(SELECT 1 FROM inventory_requests WHERE scope = ? AND key = ?)",
			scope, key).Scan(&committed); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		status := "unresolved"
		if committed {
			status = "committed"
		} else {
			if err := db.QueryRowContext(c.Request.Context(),
				"SELECT EXISTS(SELECT 1 FROM aborted_operations WHERE scope = ? AND key = ?)",
				scope, key).Scan(&aborted); err != nil {
				httpapi.WriteError(c, err)
				return
			}
			if aborted {
				status = "aborted"
			}
		}
		c.JSON(http.StatusOK, gin.H{
			"status":         status,
			"scope":          scope,
			"key":            key,
			"db_instance_id": instanceID,
		})
	})

	// Rekonsiliasi terminal atomik (EXT006-A): dalam satu transaksi SQLite,
	// operasi yang belum tercatat dipasang cancellation fence di
	// aborted_operations sehingga request lama yang terlambat tiba wajib
	// ditolak 409 tanpa efek finansial/inventori.
	router.POST("/api/operations/reconcile", func(c *gin.Context) {
		if err := httpapi.RequireJSONContentType(c); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, httpapi.MaxJSON)
		var req reconcileRequest
		if err := httpapi.DecodeJSON(c.Request.Body, &req); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		req.Scope = strings.TrimSpace(req.Scope)
		req.Key = strings.TrimSpace(req.Key)
		req.DBInstanceID = strings.TrimSpace(req.DBInstanceID)
		if !validOperationScope.MatchString(req.Scope) || !validOperationKey(req.Key) {
			httpapi.WriteError(c, httpapi.InputError("Parameter rekonsiliasi operasi tidak valid."))
			return
		}
		var status, instanceID string
		var orderID int
		err := database.Transact(c.Request.Context(), db, func(tx *sql.Tx) error {
			var err error
			instanceID, err = dbInstanceIDTx(c.Request.Context(), tx)
			if err != nil {
				return err
			}
			if req.DBInstanceID != "" && req.DBInstanceID != instanceID {
				status = "db_mismatch"
				return nil
			}
			var response string
			err = tx.QueryRowContext(c.Request.Context(),
				"SELECT response FROM inventory_requests WHERE scope = ? AND key = ?",
				req.Scope, req.Key).Scan(&response)
			if err == nil {
				status = "committed"
				// Only expose the order ID, not the persisted response/payload.
				if req.Scope == "orders:create" || strings.HasPrefix(req.Scope, "orders:action:") {
					var receipt struct {
						ID int `json:"id"`
					}
					if err := json.Unmarshal([]byte(response), &receipt); err == nil && receipt.ID > 0 {
						orderID = receipt.ID
					}
				}
				return nil
			}
			if !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if _, err := tx.ExecContext(c.Request.Context(),
				`INSERT OR IGNORE INTO aborted_operations(scope, key, aborted_at) VALUES (?, ?, ?)`,
				req.Scope, req.Key, time.Now().Unix()); err != nil {
				return err
			}
			status = "aborted"
			return nil
		})
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		response := gin.H{"status": status, "scope": req.Scope, "key": req.Key, "db_instance_id": instanceID}
		if orderID > 0 {
			response["order_id"] = orderID
		}
		c.JSON(http.StatusOK, response)
	})
}
