package notifications

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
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

// pushDNSServerEnv menamai server DNS khusus pengirim push, format IP:port
// (mis. 1.1.1.1:53 atau [2620:fe::fe]:53). Kosong berarti resolver sistem
// seperti biasa (Linux normal dengan /etc/resolv.conf). Di Termux/Android
// berkas itu tidak ada sehingga resolver Go bawaan mencoba [::1]:53 dan
// gagal; mengisi env ini membuat resolver khusus menembak server tersebut
// langsung, tanpa proot dan tanpa mengubah resolver proses lain. Host harus
// berupa IP literal: nama host justru membutuhkan DNS untuk menyelesaikannya.
const pushDNSServerEnv = "GOSTOCK_PUSH_DNS_SERVER"

// Kategori kegagalan pengiriman untuk log terstruktur worker. Nilai ini yang
// dicatat, bukan pesan galat mentah: galat transport HTTP memuat URL endpoint
// lengkap yang merupakan kredensial langganan.
const (
	sendCategoryDNS     = "dns"
	sendCategoryTLS     = "tls"
	sendCategoryConnect = "connect"
	sendCategoryHTTP    = "http"
)

// deliveryFailure membungkus kegagalan transport dengan kategorinya. Pesan
// Error() sengaja tidak memuat galat asal agar endpoint tidak bocor ke log
// mana pun yang mencetak galat ini; galat asal tetap dapat diperiksa lewat
// Unwrap di dalam proses.
type deliveryFailure struct {
	category string
	err      error
}

func (f *deliveryFailure) Error() string {
	return "pengiriman notifikasi gagal (" + f.category + ")"
}

func (f *deliveryFailure) Unwrap() error { return f.err }

// sendFailureCategory mengklasifikasikan galat pengiriman ke kategori log.
// Galat yang tidak dikenal diperlakukan sebagai kegagalan koneksi.
func sendFailureCategory(err error) string {
	if errors.Is(err, errPermanentSend) {
		return "permanent"
	}
	var failure *deliveryFailure
	if errors.As(err, &failure) {
		return failure.category
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		return sendCategoryDNS
	}
	var verifyErr *tls.CertificateVerificationError
	var unknownAuthority x509.UnknownAuthorityError
	var hostnameErr x509.HostnameError
	var invalidCert x509.CertificateInvalidError
	var recordErr tls.RecordHeaderError
	if errors.As(err, &verifyErr) || errors.As(err, &unknownAuthority) ||
		errors.As(err, &hostnameErr) || errors.As(err, &invalidCert) ||
		errors.As(err, &recordErr) {
		return sendCategoryTLS
	}
	return sendCategoryConnect
}

type webPushSender struct {
	keys    Keys
	subject string
	client  *http.Client
}

func newWebPushSender(keys Keys, subject string) *webPushSender {
	return &webPushSender{keys: keys, subject: subject, client: pushHTTPClient()}
}

// NewSenderFromEnv membuat pengirim Web Push sungguhan dengan konfigurasi
// jaringan dari lingkungan proses. Nilai GOSTOCK_PUSH_DNS_SERVER yang tidak
// valid adalah galat startup, bukan diam-diam kembali ke resolver sistem:
// di Termux kembali diam-diam berarti push mati tanpa jejak. Subject kosong
// memakai subject bawaan yang sama dengan NewService.
func NewSenderFromEnv(keys Keys, subject string) (Sender, error) {
	if subject == "" {
		subject = defaultSubject
	}
	server, err := parsePushDNSServer(os.Getenv(pushDNSServerEnv))
	if err != nil {
		return nil, err
	}
	return &webPushSender{
		keys:    keys,
		subject: subject,
		client:  newPushHTTPClient(pushTransportConfig{resolver: resolverForDNSServer(server)}),
	}, nil
}

// parsePushDNSServer memvalidasi nilai GOSTOCK_PUSH_DNS_SERVER dan
// mengembalikan bentuk kanonis host:port, atau string kosong bila env tidak
// diisi. Server DNS boleh beralamat privat (mis. router rumah) karena ia
// dipilih operator sendiri, bukan berasal dari data langganan.
func parsePushDNSServer(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	host, port, err := net.SplitHostPort(raw)
	if err != nil {
		return "", fmt.Errorf("%s harus berformat IP:port, mis. 1.1.1.1:53", pushDNSServerEnv)
	}
	ip, err := netip.ParseAddr(host)
	if err != nil || ip.Zone() != "" || !ip.IsValid() {
		return "", fmt.Errorf("%s harus memakai IP literal, bukan nama host", pushDNSServerEnv)
	}
	number, err := strconv.ParseUint(port, 10, 16)
	if err != nil || number == 0 {
		return "", fmt.Errorf("%s harus memakai port numerik 1-65535", pushDNSServerEnv)
	}
	return net.JoinHostPort(ip.Unmap().String(), strconv.FormatUint(number, 10)), nil
}

// resolverForDNSServer membuat resolver Go murni yang selalu menembak server
// DNS terkonfigurasi, mengabaikan alamat nameserver sistem yang diberikan
// runtime. Nil berarti resolver sistem bawaan. Jaringan yang diminta runtime
// ("udp", atau "tcp" bila jawaban terpotong) dipertahankan.
func resolverForDNSServer(server string) *net.Resolver {
	if server == "" {
		return nil
	}
	dialer := &net.Dialer{Timeout: 5 * time.Second}
	return &net.Resolver{
		PreferGo: true,
		Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			if strings.HasPrefix(network, "tcp") {
				network = "tcp"
			} else {
				network = "udp"
			}
			return dialer.DialContext(ctx, network, server)
		},
	}
}

// ipResolver adalah permukaan resolver yang dipakai transport; *net.Resolver
// memenuhinya, tes dapat menyuntikkan resolver palsu.
type ipResolver interface {
	LookupIPAddr(ctx context.Context, host string) ([]net.IPAddr, error)
}

// pushTransportConfig menyuntikkan ketergantungan jaringan untuk tes. Nilai
// nol berarti perilaku production: resolver sistem, dial TCP langsung, dan
// akar CA sistem (yang di Linux/Termux menghormati SSL_CERT_FILE, sehingga
// berkas CA dapat diperbarui tanpa rebuild).
type pushTransportConfig struct {
	resolver    ipResolver
	dialContext func(ctx context.Context, network, address string) (net.Conn, error)
	tlsConfig   *tls.Config
}

func pushHTTPClient() *http.Client {
	return newPushHTTPClient(pushTransportConfig{})
}

// newPushHTTPClient membatasi pengiriman ke penyedia push: timeout 10 detik,
// tanpa pengalihan, dan dial hanya ke IP publik hasil resolusi. Semua IP
// hasil resolusi harus publik; satu saja privat/loopback menolak seluruh
// pengiriman sebelum koneksi apa pun dibuka. IP yang didial persis IP yang
// divalidasi (dipin), jadi DNS rebinding antara validasi dan koneksi tidak
// dapat mengalihkan ke alamat internal, dan nama host asli tetap dipakai
// transport untuk TLS SNI serta verifikasi sertifikat penuh.
func newPushHTTPClient(config pushTransportConfig) *http.Client {
	resolver := config.resolver
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	dialContext := config.dialContext
	if dialContext == nil {
		dialer := &net.Dialer{Timeout: 5 * time.Second}
		dialContext = dialer.DialContext
	}
	tlsConfig := config.tlsConfig
	if tlsConfig == nil {
		tlsConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	}
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(address)
			if err != nil {
				return nil, &deliveryFailure{sendCategoryConnect, err}
			}
			if !allowedPushHost(host) {
				return nil, &deliveryFailure{sendCategoryConnect,
					fmt.Errorf("host push tidak diizinkan")}
			}
			if port != "443" {
				return nil, &deliveryFailure{sendCategoryConnect,
					fmt.Errorf("port push tidak diizinkan")}
			}
			ips, err := resolver.LookupIPAddr(ctx, host)
			if err != nil {
				return nil, &deliveryFailure{sendCategoryDNS, err}
			}
			if len(ips) == 0 {
				return nil, &deliveryFailure{sendCategoryDNS,
					fmt.Errorf("alamat push tidak ditemukan")}
			}
			// Validasi semuanya dulu: jawaban campuran publik+privat
			// adalah pola rebinding, bukan alasan memilih yang publik.
			pinned := make([]netip.Addr, 0, len(ips))
			for _, ip := range ips {
				addr, ok := netip.AddrFromSlice(ip.IP)
				if !ok || !isPublicIP(addr) {
					return nil, &deliveryFailure{sendCategoryConnect,
						fmt.Errorf("alamat push tidak publik")}
				}
				pinned = append(pinned, addr.Unmap())
			}
			var lastErr error
			for _, addr := range pinned {
				conn, err := dialContext(ctx, network,
					net.JoinHostPort(addr.String(), port))
				if err == nil {
					return conn, nil
				}
				lastErr = err
			}
			return nil, &deliveryFailure{sendCategoryConnect, lastErr}
		},
		TLSClientConfig:       tlsConfig,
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
		// Galat transport memuat URL endpoint lengkap; kembalikan hanya
		// kategorinya agar tidak ada jalur log yang membocorkannya.
		return 0, 0, &deliveryFailure{sendFailureCategory(err), err}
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
