package notifications

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/SherClockHolmes/webpush-go"
)

// Subscription adalah satu langganan perangkat yang siap dikirimi push.
// Endpoint dan kunci adalah kredensial: jangan dicatat di log.
type Subscription struct {
	ID       int64
	DeviceID string
	Endpoint string
	P256dh   string
	Auth     string
	Enabled  bool
}

// Sender mengirim satu payload ke satu langganan. Status 0 dengan err berarti
// kegagalan jaringan/transport. retryAfter hanya terisi dari header
// Retry-After penyedia.
type Sender interface {
	Send(ctx context.Context, subscription Subscription, payload []byte) (status int, retryAfter time.Duration, err error)
}

var errPermanentSend = errors.New("pengiriman notifikasi tidak dapat diulang")

type webPushSender struct {
	keys    Keys
	subject string
	client  *http.Client
}

func newWebPushSender(keys Keys, subject string) *webPushSender {
	return &webPushSender{keys: keys, subject: subject, client: pushHTTPClient()}
}

// pushHTTPClient membatasi pengiriman ke penyedia push: timeout 10 detik,
// tanpa pengalihan, dan dial hanya ke IP publik hasil resolusi. Pemeriksaan
// IP dilakukan pada alamat yang benar-benar didial, jadi DNS rebinding ke
// alamat internal tetap tertolak, dan nama host tetap dipakai untuk TLS SNI
// serta verifikasi sertifikat.
func pushHTTPClient() *http.Client {
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(address)
			if err != nil {
				return nil, err
			}
			if !allowedPushHost(host) {
				return nil, fmt.Errorf("host push tidak diizinkan")
			}
			if port != "443" {
				return nil, fmt.Errorf("port push tidak diizinkan")
			}
			ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil {
				return nil, err
			}
			var lastErr error
			for _, ip := range ips {
				addr, ok := netip.AddrFromSlice(ip.IP)
				if !ok || !isPublicIP(addr) {
					lastErr = fmt.Errorf("alamat push tidak publik")
					continue
				}
				conn, err := dialer.DialContext(ctx, network,
					net.JoinHostPort(addr.String(), port))
				if err == nil {
					return conn, nil
				}
				lastErr = err
			}
			if lastErr == nil {
				lastErr = fmt.Errorf("alamat push tidak ditemukan")
			}
			return nil, lastErr
		},
		TLSClientConfig:       &tls.Config{MinVersion: tls.VersionTLS12},
		TLSHandshakeTimeout:   5 * time.Second,
		ResponseHeaderTimeout: 5 * time.Second,
		MaxIdleConns:          4,
		IdleConnTimeout:       30 * time.Second,
	}
	return &http.Client{
		Transport: transport,
		Timeout:   10 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func (s *webPushSender) Send(ctx context.Context, subscription Subscription, payload []byte) (int, time.Duration, error) {
	// Validasi ulang sebelum kirim: baris basis data yang diubah manual tidak
	// boleh mengubah server menjadi penembak alamat sembarang.
	endpoint, err := validateEndpoint(subscription.Endpoint)
	if err != nil {
		return 0, 0, fmt.Errorf("%w: endpoint tidak valid", errPermanentSend)
	}
	if _, _, err := validateKeys(subscription.P256dh, subscription.Auth); err != nil {
		return 0, 0, fmt.Errorf("%w: kunci tidak valid", errPermanentSend)
	}
	response, err := webpush.SendNotificationWithContext(ctx, payload, &webpush.Subscription{
		Endpoint: endpoint,
		Keys:     webpush.Keys{Auth: subscription.Auth, P256dh: subscription.P256dh},
	}, &webpush.Options{
		HTTPClient:      s.client,
		Subscriber:      s.subject,
		TTL:             3600,
		Urgency:         webpush.UrgencyHigh,
		VAPIDPublicKey:  s.keys.Public,
		VAPIDPrivateKey: s.keys.Private,
	})
	if err != nil {
		return 0, 0, err
	}
	defer response.Body.Close()
	// Buang isi respons terbatas; isinya tidak dicatat karena dapat memuat
	// rincian endpoint.
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 4096))
	return response.StatusCode, parseRetryAfter(response.Header.Get("Retry-After"), time.Now()), nil
}

func parseRetryAfter(raw string, now time.Time) time.Duration {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0
	}
	if seconds, err := strconv.Atoi(raw); err == nil {
		if seconds <= 0 {
			return 0
		}
		return time.Duration(seconds) * time.Second
	}
	if when, err := http.ParseTime(raw); err == nil {
		if delay := when.Sub(now); delay > 0 {
			return delay
		}
	}
	return 0
}
