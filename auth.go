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
	"net"
	"net/http"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"sync"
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
	// trustCloudflareIP is opt-in: only enable behind the Cloudflare Tunnel,
	// where the edge overwrites CF-Connecting-IP and the origin is loopback.
	trustCloudflareIP bool
	limiterMu         sync.Mutex
	limiter           map[string]*loginBucket
	crossOrigin       *http.CrossOriginProtection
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
	switch os.Getenv("GOSTOCK_TRUST_CLOUDFLARE_IP") {
	case "", "0":
	case "1":
		auth.trustCloudflareIP = true
	default:
		return nil, errors.New("GOSTOCK_TRUST_CLOUDFLARE_IP harus 0 atau 1")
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

func (a *adminAuth) verify(ctx context.Context, pin string, expectedRevision int64, client string) (adminCredential, error) {
	cred, err := a.credential(ctx)
	if err != nil {
		return cred, err
	}
	if expectedRevision != 0 && expectedRevision != cred.revision {
		return cred, errAuthSession
	}
	now := a.now()
	if blocked := a.clientBlockedUntil(client, now); blocked > now.Unix() {
		return cred, pinThrottle{until: blocked}
	}
	if cred.blocked > now.Unix() {
		return cred, pinThrottle{until: cred.blocked}
	}
	if len(a.pepper) != adminPepperBytes {
		return cred, errPINSetup
	}
	if subtle.ConstantTimeCompare(adminPINHash(pin, cred.salt, a.pepper), cred.hash) == 1 {
		a.clearClientFailures(client)
		return cred, nil
	}
	if blocked := a.recordClientFailure(client, now); blocked > now.Unix() {
		// The per-client bucket already throttles this source; still count
		// toward the persistent global backstop below.
		if err := a.failedAttempt(ctx, cred, now); err != nil {
			var throttle pinThrottle
			if errors.As(err, &throttle) {
				return cred, err
			}
		}
		return cred, pinThrottle{until: blocked}
	}
	return cred, a.failedAttempt(ctx, cred, now)
}

func (a *adminAuth) failedAttempt(requestCtx context.Context, cred adminCredential, now time.Time) error {
	// Count completed verifications even if their HTTP client disconnects.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(requestCtx), 2*time.Second)
	defer cancel()

	cutoff := now.Add(-adminFailureWindow).Unix()
	threshold := a.maxFailures
	if a.trustCloudflareIP {
		// Per-client buckets stop a single source at maxFailures; the
		// persistent global lock is only a backstop against rotating
		// sources, so one stranger cannot lock the owner out as easily.
		// Trade-off: distributed guessing gets 4x attempts per window
		// before the global lock, in exchange for much weaker lockout
		// DoS against the owner. The global counter persists in the DB
		// (survives restart); per-client buckets are in-memory and reset
		// on restart, which is why the persistent backstop must remain.
		// This policy only takes effect when the owner explicitly
		// enables GOSTOCK_TRUST_CLOUDFLARE_IP in production.
		threshold = a.maxFailures * 4
	}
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
		threshold, threshold, threshold, now.Add(a.lockout).Unix()).Scan(&blocked)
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

type loginBucket struct {
	failures     int
	firstFailure int64
	blockedUntil int64
}

const maxLoginBuckets = 1024

// overflowBucketKey is shared by new clients when the limiter map is full
// of still-active buckets. Record, blocked-check, and clear must all
// resolve through bucketKey so an overflow client is actually throttled.
const overflowBucketKey = "overflow"

// clientKey identifies the login source for per-client throttling. The
// Cloudflare header is honored only when explicitly trusted AND the direct
// peer is loopback (the Cloudflare Tunnel origin binding): a direct
// request from any other peer can never spoof its identity through the
// header. Otherwise the direct peer is the bucket, preserving the
// previous shared behavior behind the tunnel.
func (a *adminAuth) clientKey(r *http.Request) string {
	peer := peerIP(r.RemoteAddr)
	if a.trustCloudflareIP && peer != nil && peer.IsLoopback() {
		if ip, err := netip.ParseAddr(strings.TrimSpace(r.Header.Get("CF-Connecting-IP"))); err == nil && ip.Zone() == "" {
			return ip.Unmap().String()
		}
	}
	if peer != nil {
		return peer.Unmap().String()
	}
	return r.RemoteAddr
}

func peerIP(remoteAddr string) *netip.Addr {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	ip, err := netip.ParseAddr(host)
	if err != nil || ip.Zone() != "" {
		return nil
	}
	return &ip
}

// bucketKeyLocked resolves the bucket a client actually uses. Callers hold
// limiterMu. An existing bucket always wins; a new client joins the shared
// overflow bucket only when the map is at capacity after pruning.
func (a *adminAuth) bucketKeyLocked(client string, now time.Time, create bool) string {
	if _, ok := a.limiter[client]; ok {
		return client
	}
	if len(a.limiter) >= maxLoginBuckets {
		a.pruneLimiter(now)
	}
	if len(a.limiter) >= maxLoginBuckets && create {
		// Evict the oldest unblocked bucket rather than forcing every
		// new client into a shared overflow bucket an attacker could
		// block for everyone. Overflow remains only when every bucket
		// is actively blocked.
		oldestKey, oldestAt := "", int64(0)
		for key, bucket := range a.limiter {
			if bucket.blockedUntil > now.Unix() {
				continue
			}
			if oldestKey == "" || bucket.firstFailure < oldestAt {
				oldestKey, oldestAt = key, bucket.firstFailure
			}
		}
		if oldestKey != "" {
			delete(a.limiter, oldestKey)
			return client
		}
	}
	if len(a.limiter) >= maxLoginBuckets {
		return overflowBucketKey
	}
	if create {
		return client
	}
	// Not full and no bucket yet: the client is not blocked, but an
	// overflow block from a previously full map must not leak onto it.
	return client
}

func (a *adminAuth) clientBlockedUntil(client string, now time.Time) int64 {
	if client == "" {
		return 0
	}
	a.limiterMu.Lock()
	defer a.limiterMu.Unlock()
	key := a.bucketKeyLocked(client, now, false)
	if bucket := a.limiter[key]; bucket != nil {
		return bucket.blockedUntil
	}
	return 0
}

func (a *adminAuth) recordClientFailure(client string, now time.Time) int64 {
	if client == "" {
		return 0
	}
	a.limiterMu.Lock()
	defer a.limiterMu.Unlock()
	if a.limiter == nil {
		a.limiter = make(map[string]*loginBucket)
	}
	key := a.bucketKeyLocked(client, now, true)
	bucket := a.limiter[key]
	if bucket == nil {
		bucket = &loginBucket{}
		a.limiter[key] = bucket
	}
	if bucket.firstFailure <= now.Add(-adminFailureWindow).Unix() {
		bucket.failures = 0
		bucket.firstFailure = now.Unix()
		bucket.blockedUntil = 0
	}
	bucket.failures++
	if bucket.failures >= a.maxFailures {
		bucket.failures = 0
		bucket.firstFailure = 0
		bucket.blockedUntil = now.Add(a.lockout).Unix()
	}
	return bucket.blockedUntil
}

func (a *adminAuth) pruneLimiter(now time.Time) {
	cutoff := now.Add(-adminFailureWindow).Unix()
	for key, bucket := range a.limiter {
		if bucket.blockedUntil <= now.Unix() && bucket.firstFailure <= cutoff {
			delete(a.limiter, key)
		}
	}
}

func (a *adminAuth) clearClientFailures(client string) {
	if client == "" {
		return
	}
	a.limiterMu.Lock()
	defer a.limiterMu.Unlock()
	// A success must not clear the shared overflow bucket for everyone.
	if client != overflowBucketKey {
		delete(a.limiter, client)
	}
}
