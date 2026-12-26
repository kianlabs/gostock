package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/httpapi"
)

type adminSession struct {
	tokenHash [sha256.Size]byte
	revision  int64
	expires   int64
	lastSeen  int64
}

type authStatus struct {
	Configured    bool  `json:"configured"`
	Authenticated bool  `json:"authenticated"`
	ExpiresAt     int64 `json:"expires_at,omitempty"`
	ServerNow     int64 `json:"server_now"`
	RetryAfter    int64 `json:"retry_after,omitempty"`
}

const adminContextKey = "gostock.admin-session"

func (a *Admin) Register(router *gin.Engine) {
	router.GET("/api/auth/session", a.status)
	router.POST("/api/auth/login", a.login)
	router.POST("/api/auth/activity", func(c *gin.Context) {
		if err := httpapi.RequireNoBody(c); err != nil {
			httpapi.WriteError(c, err)
			return
		}
		c.Status(http.StatusNoContent)
	})
	router.POST("/api/auth/lock", a.endSession)
	router.POST("/api/auth/logout", a.endSession)
	router.POST("/api/auth/pin", a.changePIN)
}

func (a *Admin) Protect(c *gin.Context) {
	path := c.Request.URL.Path
	api := path == "/api" || strings.HasPrefix(path, "/api/")
	photo := path == "/catalog" || strings.HasPrefix(path, "/catalog/")
	if !api && !photo {
		c.Next()
		return
	}

	c.Header("Cache-Control", "private, no-store")
	c.Header("Vary", "Cookie")
	if err := a.crossOrigin.Check(c.Request); err != nil {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "Asal permintaan tidak diizinkan."})
		return
	}
	if (path == "/api/auth/session" && c.Request.Method == http.MethodGet) ||
		(path == "/api/auth/login" && c.Request.Method == http.MethodPost) {
		c.Next()
		return
	}
	// Polling dan pemuatan gambar tidak memperpanjang sesi yang ditinggalkan.
	method := c.Request.Method
	touch := method != http.MethodGet && method != http.MethodHead && method != http.MethodOptions
	entry, err := a.session(c, touch)
	if err != nil {
		if errors.Is(err, errAuthSession) {
			a.setCookie(c, "", time.Time{})
			c.Header("Clear-Site-Data", `"cache"`)
		}
		a.respondError(c, err)
		c.Abort()
		return
	}
	c.Set(adminContextKey, entry)
	c.Next()
}

func (a *Admin) cookieName() string {
	if a.secure {
		return "__Host-gostock_session"
	}
	return "gostock_session"
}

func (a *Admin) setCookie(c *gin.Context, value string, expires time.Time) {
	cookie := &http.Cookie{
		Name: a.cookieName(), Value: value, Path: "/", HttpOnly: true, Secure: a.secure,
		SameSite: http.SameSiteStrictMode,
	}
	if expires.IsZero() {
		cookie.MaxAge, cookie.Expires = -1, time.Unix(1, 0)
	} else {
		cookie.MaxAge = int(expires.Unix() - a.now().Unix())
		cookie.Expires = expires.UTC()
	}
	http.SetCookie(c.Writer, cookie)
}

func (a *Admin) requestToken(c *gin.Context) ([sha256.Size]byte, bool) {
	cookie, err := c.Request.Cookie(a.cookieName())
	if err != nil || len(cookie.Value) != base64.RawURLEncoding.EncodedLen(sha256.Size) {
		return [sha256.Size]byte{}, false
	}
	token, err := base64.RawURLEncoding.DecodeString(cookie.Value)
	if err != nil || len(token) != sha256.Size {
		return [sha256.Size]byte{}, false
	}
	return sha256.Sum256(token), true
}

func (a *Admin) session(c *gin.Context, touch bool) (adminSession, error) {
	hash, ok := a.requestToken(c)
	entry := adminSession{tokenHash: hash}
	if !ok {
		return entry, errAuthSession
	}
	ctx := c.Request.Context()
	now := a.now()
	err := a.db.QueryRowContext(ctx, `SELECT s.revision,s.expires_at,s.last_seen FROM admin_sessions s
		JOIN admin_auth a ON a.id=1 AND a.revision=s.revision
		WHERE s.token_hash=? AND s.expires_at>? AND s.last_seen>?`,
		hash[:], now.Unix(), now.Add(-a.sessionIdle).Unix()).Scan(&entry.revision, &entry.expires, &entry.lastSeen)
	if errors.Is(err, sql.ErrNoRows) {
		return entry, errAuthSession
	}
	if err != nil {
		return entry, err
	}
	if touch && entry.lastSeen <= now.Add(-sessionTouchPeriod).Unix() {
		result, err := a.db.ExecContext(ctx, `UPDATE admin_sessions SET last_seen=max(last_seen,?)
			WHERE token_hash=? AND revision=? AND expires_at>? AND last_seen>?`,
			now.Unix(), hash[:], entry.revision, now.Unix(), now.Add(-a.sessionIdle).Unix())
		if err != nil {
			return entry, err
		}
		count, err := result.RowsAffected()
		if err != nil {
			return entry, err
		}
		if count != 1 {
			return entry, errAuthSession
		}
		entry.lastSeen = now.Unix()
	}
	return entry, nil
}

func (a *Admin) status(c *gin.Context) {
	ctx := c.Request.Context()
	cred, err := a.credential(ctx)
	configured := err == nil
	if err != nil && !errors.Is(err, errPINSetup) {
		a.respondError(c, err)
		return
	}
	now := a.now().Unix()
	entry, err := a.session(c, false)
	if err != nil && !errors.Is(err, errAuthSession) {
		a.respondError(c, err)
		return
	}
	status := authStatus{Configured: configured, Authenticated: err == nil, ServerNow: now}
	if status.Authenticated {
		status.ExpiresAt = min(entry.expires, entry.lastSeen+int64(a.sessionIdle/time.Second))
	} else {
		status.RetryAfter = max(0, cred.blocked-now)
	}
	c.JSON(http.StatusOK, status)
}

func (a *Admin) login(c *gin.Context) {
	var input struct {
		PIN string `json:"pin"`
	}
	if err := readAuthJSON(c, &input); err != nil {
		a.respondError(c, err)
		return
	}
	if !validAdminPIN(input.PIN) {
		a.respondError(c, httpapi.InputError("PIN harus enam digit."))
		return
	}
	if !a.acquire() {
		a.respondError(c, errAuthBusy)
		return
	}
	defer a.release()
	ctx := c.Request.Context()
	cred, err := a.verify(ctx, input.PIN, 0, "login:"+a.clientKey(c.Request))
	if err != nil {
		a.respondError(c, err)
		return
	}
	var token [sha256.Size]byte
	rand.Read(token[:])
	previous, _ := a.requestToken(c)
	now := a.now()
	expires := now.Add(a.sessionAge)
	if err := a.createSession(ctx, cred.revision, sha256.Sum256(token[:]), previous, now, expires); err != nil {
		a.respondError(c, err)
		return
	}
	a.setCookie(c, base64.RawURLEncoding.EncodeToString(token[:]), expires)
	c.JSON(http.StatusOK, authStatus{
		Configured: true, Authenticated: true, ServerNow: now.Unix(),
		ExpiresAt: min(expires.Unix(), now.Add(a.sessionIdle).Unix()),
	})
}

func (a *Admin) createSession(ctx context.Context, revision int64, digest, previous [sha256.Size]byte, now, expires time.Time) error {
	return database.Transact(ctx, a.db, func(tx *sql.Tx) error {
		var stored int64
		err := tx.QueryRowContext(ctx, `UPDATE admin_auth SET failures=0,first_failure_at=0,blocked_until=0
			WHERE id=1 AND revision=? AND blocked_until<=? RETURNING revision`, revision, now.Unix()).Scan(&stored)
		if errors.Is(err, sql.ErrNoRows) {
			return errAuthSession
		}
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM admin_sessions WHERE expires_at<=? OR last_seen<=? OR token_hash=?",
			now.Unix(), now.Add(-a.sessionIdle).Unix(), previous[:]); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO admin_sessions(token_hash,revision,expires_at,last_seen) VALUES (?,?,?,?)",
			digest[:], revision, expires.Unix(), now.Unix())
		return err
	})
}

func (a *Admin) endSession(c *gin.Context) {
	if err := httpapi.RequireNoBody(c); err != nil {
		httpapi.WriteError(c, err)
		return
	}
	entry := c.MustGet(adminContextKey).(adminSession)
	if _, err := a.db.ExecContext(c.Request.Context(), "DELETE FROM admin_sessions WHERE token_hash=?", entry.tokenHash[:]); err != nil {
		a.respondError(c, err)
		return
	}
	a.setCookie(c, "", time.Time{})
	c.Header("Clear-Site-Data", `"cache"`)
	c.Status(http.StatusNoContent)
}

func (a *Admin) changePIN(c *gin.Context) {
	var input struct {
		Current string `json:"current_pin"`
		Next    string `json:"new_pin"`
	}
	if err := readAuthJSON(c, &input); err != nil {
		a.respondError(c, err)
		return
	}
	if !validAdminPIN(input.Current) || !validAdminPIN(input.Next) || input.Current == input.Next {
		a.respondError(c, httpapi.InputError("PIN baru harus enam digit dan berbeda dari PIN saat ini."))
		return
	}
	if !a.acquire() {
		a.respondError(c, errAuthBusy)
		return
	}
	defer a.release()
	ctx := c.Request.Context()
	entry := c.MustGet(adminContextKey).(adminSession)
	cred, err := a.verify(ctx, input.Current, entry.revision, "pin:"+a.clientKey(c.Request))
	if err != nil {
		a.respondError(c, err)
		return
	}
	salt, hash := newPINHash(input.Next, a.pepper)
	err = database.Transact(ctx, a.db, func(tx *sql.Tx) error {
		var valid bool
		now := a.now()
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM admin_sessions
			WHERE token_hash=? AND revision=? AND expires_at>? AND last_seen>?)`,
			entry.tokenHash[:], cred.revision, now.Unix(), now.Add(-a.sessionIdle).Unix()).Scan(&valid)
		if err != nil {
			return err
		}
		if !valid {
			return errAuthSession
		}
		return rotateAdminPIN(ctx, tx, salt, hash, cred.revision, "pin_changed", now.Unix())
	})
	if err != nil {
		a.respondError(c, err)
		return
	}
	a.setCookie(c, "", time.Time{})
	c.Header("Clear-Site-Data", `"cache"`)
	c.Status(http.StatusNoContent)
}

func readAuthJSON(c *gin.Context, input any) error {
	if err := httpapi.RequireJSONContentType(c); err != nil {
		return err
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1024)
	return httpapi.DecodeJSON(c.Request.Body, input)
}

func (a *Admin) respondError(c *gin.Context, err error) {
	var blocked pinThrottle
	switch {
	case errors.As(err, &blocked):
		wait := max(1, blocked.until-a.now().Unix())
		c.Header("Retry-After", strconv.FormatInt(wait, 10))
		c.JSON(http.StatusTooManyRequests, gin.H{"error": err.Error(), "code": "locked", "retry_after": wait})
	case errors.Is(err, errAuthBusy):
		c.Header("Retry-After", "1")
		c.JSON(http.StatusTooManyRequests, gin.H{"error": err.Error(), "code": "busy"})
	case errors.Is(err, errPINMismatch):
		c.JSON(http.StatusUnauthorized, gin.H{"error": err.Error(), "code": "pin"})
	case errors.Is(err, errAuthSession):
		c.JSON(http.StatusUnauthorized, gin.H{"error": err.Error(), "code": "session"})
	case errors.Is(err, errPINSetup):
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": err.Error(), "code": "setup"})
	default:
		httpapi.WriteError(c, err)
	}
}
