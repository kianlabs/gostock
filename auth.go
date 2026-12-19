package main

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"time"

	"golang.org/x/crypto/argon2"
)

const (
	adminFailureWindow = 15 * time.Minute
	sessionTouchPeriod = 30 * time.Second
)

var (
	errPINMismatch = errors.New("PIN salah. Coba lagi.")
	errAuthSession = errors.New("Sesi berakhir. Masukkan PIN kembali.")
	errPINSetup    = errors.New("Konfigurasi PIN melalui terminal sebelum masuk.")
	errAuthBusy    = errors.New("Verifikasi lain sedang berjalan. Coba lagi.")
)

type pinThrottle struct{ until int64 }

func (pinThrottle) Error() string { return "Terlalu banyak percobaan. Coba lagi nanti." }

type adminAuth struct {
	repo        *ProductRepository
	pepper      []byte
	secure      bool
	maxFailures int
	lockout     time.Duration
	sessionAge  time.Duration
	sessionIdle time.Duration
	now         func() time.Time
	kdfSlot     chan struct{}
	crossOrigin *http.CrossOriginProtection
}

func newAdminAuth(db *sql.DB, dataDir string, secureCookies bool) (*adminAuth, error) {
	auth := &adminAuth{
		repo: NewProductRepository(db), secure: secureCookies, now: time.Now,
		maxFailures: 5, kdfSlot: make(chan struct{}, 1),
		crossOrigin: http.NewCrossOriginProtection(),
	}
	if raw := os.Getenv("GOSTOCK_PIN_MAX_ATTEMPTS"); raw != "" {
		attempts, err := strconv.Atoi(raw)
		if err != nil || attempts < 3 || attempts > 10 {
			return nil, errors.New("GOSTOCK_PIN_MAX_ATTEMPTS harus bilangan bulat 3–10")
		}
		auth.maxFailures = attempts
	}
	for _, entry := range []struct {
		name     string
		dest     *time.Duration
		initial  time.Duration
		min, max time.Duration
	}{
		{"GOSTOCK_PIN_LOCKOUT", &auth.lockout, 15 * time.Minute, time.Minute, time.Hour},
		{"GOSTOCK_SESSION_MAX_AGE", &auth.sessionAge, 12 * time.Hour, time.Minute, 7 * 24 * time.Hour},
		{"GOSTOCK_SESSION_IDLE", &auth.sessionIdle, 30 * time.Minute, time.Minute, 24 * time.Hour},
	} {
		*entry.dest = entry.initial
		if raw := os.Getenv(entry.name); raw != "" {
			value, err := time.ParseDuration(raw)
			if err != nil || value < entry.min || value > entry.max {
				return nil, fmt.Errorf("%s harus berdurasi %s–%s", entry.name, entry.min, entry.max)
			}
			*entry.dest = value
		}
	}
	if auth.sessionIdle > auth.sessionAge {
		auth.sessionIdle = auth.sessionAge
	}
	pepper, err := readAdminPepper(dataDir)
	if err != nil {
		// The server can show setup instructions for a new database. An
		// initialized database requires its matching local pepper.
		if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		configured, dbErr := auth.configured(context.Background())
		if dbErr != nil {
			return nil, dbErr
		}
		if configured {
			return nil, fmt.Errorf("pepper PIN hilang. Pulihkan file atau jalankan pin reset: %w", err)
		}
	}
	auth.pepper = pepper
	return auth, nil
}

type adminCredential struct {
	salt, hash        []byte
	revision, blocked int64
}

func (a *adminAuth) configured(ctx context.Context) (bool, error) {
	var exists bool
	err := a.repo.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM admin_auth WHERE id=1)").Scan(&exists)
	return exists, err
}

func (a *adminAuth) credential(ctx context.Context) (adminCredential, error) {
	var cred adminCredential
	err := a.repo.db.QueryRowContext(ctx, `SELECT pin_salt,pin_hash,revision,blocked_until
		FROM admin_auth WHERE id=1`).Scan(&cred.salt, &cred.hash, &cred.revision, &cred.blocked)
	if errors.Is(err, sql.ErrNoRows) {
		return cred, errPINSetup
	}
	return cred, err
}

func validAdminPIN(pin string) bool {
	if len(pin) != 6 {
		return false
	}
	for i := range len(pin) {
		if pin[i] < '0' || pin[i] > '9' {
			return false
		}
	}
	return true
}

func adminPINHash(pin string, salt, pepper []byte) []byte {
	key := argon2.IDKey([]byte(pin), salt, 2, 19*1024, 1, 32)
	mac := hmac.New(sha256.New, pepper)
	mac.Write(key)
	digest := mac.Sum(nil)
	clear(key)
	return digest
}

func newPINHash(pin string, pepper []byte) ([]byte, []byte) {
	salt := make([]byte, 16)
	rand.Read(salt)
	return salt, adminPINHash(pin, salt, pepper)
}

func (a *adminAuth) verify(ctx context.Context, pin string, expectedRevision int64) (adminCredential, error) {
	cred, err := a.credential(ctx)
	if err != nil {
		return cred, err
	}
	if expectedRevision != 0 && expectedRevision != cred.revision {
		return cred, errAuthSession
	}
	now := a.now()
	if cred.blocked > now.Unix() {
		return cred, pinThrottle{until: cred.blocked}
	}
	if len(a.pepper) != adminPepperBytes {
		return cred, errPINSetup
	}
	if subtle.ConstantTimeCompare(adminPINHash(pin, cred.salt, a.pepper), cred.hash) == 1 {
		return cred, nil
	}
	return cred, a.failedAttempt(ctx, cred, now)
}

func (a *adminAuth) failedAttempt(requestCtx context.Context, cred adminCredential, now time.Time) error {
	// Count completed verifications even if their HTTP client disconnects.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(requestCtx), 2*time.Second)
	defer cancel()

	cutoff := now.Add(-adminFailureWindow).Unix()
	var blocked int64
	err := a.repo.db.QueryRowContext(ctx, `WITH attempt AS MATERIALIZED (
		SELECT CASE WHEN first_failure_at<=? THEN 1 ELSE failures+1 END AS count,
			CASE WHEN first_failure_at<=? THEN ? ELSE first_failure_at END AS first
		FROM admin_auth WHERE id=1 AND revision=? AND blocked_until<=?
	)
	UPDATE admin_auth AS a SET failures=CASE WHEN attempt.count>=? THEN 0 ELSE attempt.count END,
		first_failure_at=CASE WHEN attempt.count>=? THEN 0 ELSE attempt.first END,
		blocked_until=CASE WHEN attempt.count>=? THEN ? ELSE 0 END
	FROM attempt WHERE a.id=1 RETURNING blocked_until`,
		cutoff, cutoff, now.Unix(), cred.revision, now.Unix(),
		a.maxFailures, a.maxFailures, a.maxFailures, now.Add(a.lockout).Unix()).Scan(&blocked)
	if errors.Is(err, sql.ErrNoRows) {
		current, lookupErr := a.credential(ctx)
		if lookupErr != nil {
			return lookupErr
		}
		if current.revision != cred.revision {
			return errAuthSession
		}
		blocked = current.blocked
	} else if err != nil {
		return err
	}
	if blocked > now.Unix() {
		return pinThrottle{until: blocked}
	}
	return errPINMismatch
}

func (a *adminAuth) acquire() bool {
	select {
	case a.kdfSlot <- struct{}{}:
		return true
	default:
		return false
	}
}

func (a *adminAuth) release() { <-a.kdfSlot }
