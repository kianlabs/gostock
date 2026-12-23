package notifications

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestParsePushDNSServer(t *testing.T) {
	valid := map[string]string{
		"":                    "",
		"  ":                  "",
		"1.1.1.1:53":          "1.1.1.1:53",
		" 8.8.8.8:53 ":        "8.8.8.8:53",
		"192.168.1.1:53":      "192.168.1.1:53", // router rumah sah dipilih operator
		"[2620:fe::fe]:53":    "[2620:fe::fe]:53",
		"1.1.1.1:5353":        "1.1.1.1:5353",
		"[::ffff:1.1.1.1]:53": "1.1.1.1:53",
	}
	for raw, want := range valid {
		got, err := parsePushDNSServer(raw)
		if err != nil || got != want {
			t.Errorf("parsePushDNSServer(%q) = %q, %v; seharusnya %q", raw, got, err, want)
		}
	}
	invalid := []string{
		"1.1.1.1",       // tanpa port
		"dns.google:53", // nama host butuh DNS untuk menyelesaikannya
		"localhost:53",
		"1.1.1.1:0",
		"1.1.1.1:65536",
		"1.1.1.1:dns",
		":53",
		"999.1.1.1:53",
		"[fe80::1%wlan0]:53", // zone tidak diterima
		"1.1.1.1:53:extra",
	}
	for _, raw := range invalid {
		if got, err := parsePushDNSServer(raw); err == nil {
			t.Errorf("parsePushDNSServer(%q) = %q diterima, seharusnya ditolak", raw, got)
		}
	}
}

func TestNewSenderFromEnv(t *testing.T) {
	keys, err := LoadOrCreateKeys(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(pushDNSServerEnv, "")
	if _, err := NewSenderFromEnv(keys, ""); err != nil {
		t.Fatalf("env kosong (resolver sistem) ditolak: %v", err)
	}
	t.Setenv(pushDNSServerEnv, "1.1.1.1:53")
	sender, err := NewSenderFromEnv(keys, "")
	if err != nil {
		t.Fatalf("env sah ditolak: %v", err)
	}
	if got := sender.(*webPushSender).subject; got != defaultSubject {
		t.Fatalf("subject kosong menjadi %q, seharusnya bawaan %q", got, defaultSubject)
	}
	t.Setenv(pushDNSServerEnv, "bukan-ip:53")
	if _, err := NewSenderFromEnv(keys, ""); err == nil {
		t.Fatal("env tidak valid diterima; startup seharusnya gagal")
	}
}

// Resolver khusus harus menembak server terkonfigurasi dan mengabaikan alamat
// nameserver sistem yang diberikan runtime (di Termux [::1]:53 yang menolak).
func TestResolverForDNSServerIgnoresSystemNameserver(t *testing.T) {
	if resolverForDNSServer("") != nil {
		t.Fatal("server kosong seharusnya berarti resolver sistem (nil)")
	}
	udp, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer udp.Close()
	go func() {
		buf := make([]byte, 64)
		n, addr, err := udp.ReadFrom(buf)
		if err == nil {
			_, _ = udp.WriteTo(buf[:n], addr)
		}
	}()
	resolver := resolverForDNSServer(udp.LocalAddr().String())
	if !resolver.PreferGo {
		t.Fatal("resolver khusus harus PreferGo agar Dial dipakai")
	}
	conn, err := resolver.Dial(t.Context(), "udp", "[::1]:53")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if _, err := conn.Write([]byte("ping")); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 64)
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	n, err := conn.Read(buf)
	if err != nil || string(buf[:n]) != "ping" {
		t.Fatalf("echo dari server terkonfigurasi = %q, %v", buf[:n], err)
	}

	// Jawaban DNS terpotong membuat runtime meminta TCP; jaringan itu harus
	// dipertahankan ke server yang sama.
	tcp, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer tcp.Close()
	go func() {
		accepted, err := tcp.Accept()
		if err == nil {
			_, _ = io.Copy(accepted, accepted)
			accepted.Close()
		}
	}()
	tcpConn, err := resolverForDNSServer(tcp.Addr().String()).
		Dial(t.Context(), "tcp", "[::1]:53")
	if err != nil {
		t.Fatal(err)
	}
	defer tcpConn.Close()
	if _, err := tcpConn.Write([]byte("pong")); err != nil {
		t.Fatal(err)
	}
	_ = tcpConn.SetReadDeadline(time.Now().Add(2 * time.Second))
	n, err = tcpConn.Read(buf)
	if err != nil || string(buf[:n]) != "pong" {
		t.Fatalf("echo TCP dari server terkonfigurasi = %q, %v", buf[:n], err)
	}
}

type fakeResolver struct {
	mu      sync.Mutex
	answers [][]net.IPAddr
	err     error
	calls   int
	hosts   []string
}

func (f *fakeResolver) LookupIPAddr(_ context.Context, host string) ([]net.IPAddr, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	f.hosts = append(f.hosts, host)
	if f.err != nil {
		return nil, f.err
	}
	if len(f.answers) == 0 {
		return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
	}
	answer := f.answers[0]
	if len(f.answers) > 1 {
		f.answers = f.answers[1:]
	}
	return answer, nil
}

func ipAddrs(raw ...string) []net.IPAddr {
	ips := make([]net.IPAddr, 0, len(raw))
	for _, value := range raw {
		ips = append(ips, net.IPAddr{IP: net.ParseIP(value)})
	}
	return ips
}

// pushTLSServer adalah penyedia push palsu beralamat loopback dengan
// sertifikat untuk nama host penyedia asli. Dial hook tes mengalihkan koneksi
// ke server ini setelah transport memvalidasi dan memin IP publik, sehingga
// verifikasi TLS tetap berjalan terhadap nama host asli.
func pushTLSServer(t *testing.T, handler http.HandlerFunc) (*httptest.Server, *x509.CertPool) {
	t.Helper()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	caTemplate := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "GoStock Test CA"},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(time.Hour),
		IsCA:                  true,
		KeyUsage:              x509.KeyUsageCertSign,
		BasicConstraintsValid: true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, caTemplate, caTemplate,
		&caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	caCert, err := x509.ParseCertificate(caDER)
	if err != nil {
		t.Fatal(err)
	}
	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	leafTemplate := &x509.Certificate{
		SerialNumber: big.NewInt(2),
		Subject:      pkix.Name{CommonName: "web.push.apple.com"},
		DNSNames:     []string{"web.push.apple.com"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, leafTemplate, caCert,
		&leafKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewUnstartedServer(handler)
	server.TLS = &tls.Config{Certificates: []tls.Certificate{{
		Certificate: [][]byte{leafDER, caDER},
		PrivateKey:  leafKey,
	}}}
	server.StartTLS()
	t.Cleanup(server.Close)
	pool := x509.NewCertPool()
	pool.AddCert(caCert)
	return server, pool
}

type dialRecorder struct {
	mu        sync.Mutex
	addresses []string
	target    string // alamat server tes; kosong berarti dial sungguhan gagal
	err       error
}

func (d *dialRecorder) dial(ctx context.Context, network, address string) (net.Conn, error) {
	d.mu.Lock()
	d.addresses = append(d.addresses, address)
	target, err := d.target, d.err
	d.mu.Unlock()
	if err != nil {
		return nil, err
	}
	var dialer net.Dialer
	return dialer.DialContext(ctx, "tcp", target)
}

func (d *dialRecorder) dialed() []string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]string(nil), d.addresses...)
}

func testPushClient(resolver ipResolver, dial *dialRecorder, pool *x509.CertPool) *http.Client {
	client := newPushHTTPClient(pushTransportConfig{
		resolver:    resolver,
		dialContext: dial.dial,
		tlsConfig:   &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: pool},
	})
	client.Transport.(*http.Transport).DisableKeepAlives = true
	return client
}

const secretEndpointPath = "/push/token-rahasia-langganan"

func TestPushClientPinsValidatedIPAndVerifiesTLSName(t *testing.T) {
	var serverName string
	server, pool := pushTLSServer(t, func(w http.ResponseWriter, r *http.Request) {
		serverName = r.TLS.ServerName
		w.WriteHeader(http.StatusCreated)
	})
	resolver := &fakeResolver{answers: [][]net.IPAddr{
		ipAddrs("203.0.113.10"),
		// Resolusi berikutnya berbalik ke loopback (rebinding): pengiriman
		// kedua harus ditolak sebelum dial, bukan mengikuti jawaban baru.
		ipAddrs("127.0.0.1"),
	}}
	dial := &dialRecorder{target: strings.TrimPrefix(server.URL, "https://")}
	client := testPushClient(resolver, dial, pool)

	response, err := client.Post("https://web.push.apple.com"+secretEndpointPath,
		"application/octet-stream", strings.NewReader("payload"))
	if err != nil {
		t.Fatalf("pengiriman ke IP terpin gagal: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusCreated {
		t.Fatalf("status = %d, seharusnya 201", response.StatusCode)
	}
	if got := dial.dialed(); len(got) != 1 || got[0] != "203.0.113.10:443" {
		t.Fatalf("alamat didial = %v, seharusnya persis IP tervalidasi 203.0.113.10:443", got)
	}
	if serverName != "web.push.apple.com" {
		t.Fatalf("TLS SNI = %q, seharusnya nama host asli", serverName)
	}
	if resolver.calls != 1 || resolver.hosts[0] != "web.push.apple.com" {
		t.Fatalf("resolusi = %d kali untuk %v", resolver.calls, resolver.hosts)
	}

	_, err = client.Post("https://web.push.apple.com"+secretEndpointPath,
		"application/octet-stream", strings.NewReader("payload"))
	if err == nil {
		t.Fatal("jawaban DNS loopback (rebinding) diterima")
	}
	if got := sendFailureCategory(err); got != sendCategoryConnect {
		t.Fatalf("kategori rebinding = %q, seharusnya connect", got)
	}
	if got := dial.dialed(); len(got) != 1 {
		t.Fatalf("rebinding tetap membuka koneksi: %v", got)
	}
}

func TestPushClientRejectsNonPublicAnswers(t *testing.T) {
	_, pool := pushTLSServer(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusCreated)
	})
	for _, answer := range [][]net.IPAddr{
		ipAddrs("127.0.0.1"),
		ipAddrs("10.0.0.5"),
		ipAddrs("::1"),
		ipAddrs("203.0.113.10", "192.168.1.1"), // campuran: tolak semuanya
		ipAddrs("169.254.169.254"),
	} {
		resolver := &fakeResolver{answers: [][]net.IPAddr{answer}}
		dial := &dialRecorder{err: errors.New("dial tidak boleh dipanggil")}
		client := testPushClient(resolver, dial, pool)
		_, err := client.Post("https://web.push.apple.com"+secretEndpointPath,
			"application/octet-stream", strings.NewReader("payload"))
		if err == nil {
			t.Errorf("jawaban %v diterima, seharusnya ditolak", answer)
		}
		if got := dial.dialed(); len(got) != 0 {
			t.Errorf("jawaban %v tetap didial: %v", answer, got)
		}
	}
}

func TestPushClientFailureCategories(t *testing.T) {
	server, pool := pushTLSServer(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusCreated)
	})
	target := strings.TrimPrefix(server.URL, "https://")
	cases := []struct {
		name     string
		resolver *fakeResolver
		dial     *dialRecorder
		pool     *x509.CertPool
		url      string
		category string
	}{
		{
			name:     "dns gagal",
			resolver: &fakeResolver{err: &net.DNSError{Err: "server misbehaving", IsTemporary: true}},
			dial:     &dialRecorder{target: target},
			pool:     pool,
			category: sendCategoryDNS,
		},
		{
			name:     "dns kosong",
			resolver: &fakeResolver{answers: [][]net.IPAddr{{}}},
			dial:     &dialRecorder{target: target},
			pool:     pool,
			category: sendCategoryDNS,
		},
		{
			name:     "tls otoritas tidak dikenal",
			resolver: &fakeResolver{answers: [][]net.IPAddr{ipAddrs("203.0.113.10")}},
			dial:     &dialRecorder{target: target},
			pool:     x509.NewCertPool(), // kosong: seperti Termux tanpa SSL_CERT_FILE
			category: sendCategoryTLS,
		},
		{
			name:     "koneksi ditolak",
			resolver: &fakeResolver{answers: [][]net.IPAddr{ipAddrs("203.0.113.10")}},
			dial:     &dialRecorder{err: errors.New("connection refused")},
			pool:     pool,
			category: sendCategoryConnect,
		},
		{
			name:     "host di luar daftar",
			resolver: &fakeResolver{answers: [][]net.IPAddr{ipAddrs("203.0.113.10")}},
			dial:     &dialRecorder{target: target},
			pool:     pool,
			url:      "https://example.com" + secretEndpointPath,
			category: sendCategoryConnect,
		},
		{
			name:     "port selain 443",
			resolver: &fakeResolver{answers: [][]net.IPAddr{ipAddrs("203.0.113.10")}},
			dial:     &dialRecorder{target: target},
			pool:     pool,
			url:      "https://web.push.apple.com:8443" + secretEndpointPath,
			category: sendCategoryConnect,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			url := tc.url
			if url == "" {
				url = "https://web.push.apple.com" + secretEndpointPath
			}
			client := testPushClient(tc.resolver, tc.dial, tc.pool)
			_, err := client.Post(url, "application/octet-stream",
				strings.NewReader("payload"))
			if err == nil {
				t.Fatal("pengiriman seharusnya gagal")
			}
			if got := sendFailureCategory(err); got != tc.category {
				t.Fatalf("kategori = %q, seharusnya %q (galat: %v)", got, tc.category, err)
			}
		})
	}
}

// Pengirim utuh (enkripsi + VAPID) lewat transport terpin, dan galatnya tidak
// membocorkan endpoint.
func TestWebPushSenderThroughPinnedTransport(t *testing.T) {
	var authorization string
	var body []byte
	server, pool := pushTLSServer(t, func(w http.ResponseWriter, r *http.Request) {
		authorization = r.Header.Get("Authorization")
		body, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusCreated)
	})
	keys, err := LoadOrCreateKeys(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	p256dh, auth := validKeys(t)
	subscription := Subscription{
		Endpoint: "https://web.push.apple.com" + secretEndpointPath,
		P256dh:   p256dh, Auth: auth,
	}
	sender := &webPushSender{keys: keys, subject: defaultSubject, client: testPushClient(
		&fakeResolver{answers: [][]net.IPAddr{ipAddrs("203.0.113.10")}},
		&dialRecorder{target: strings.TrimPrefix(server.URL, "https://")}, pool)}
	status, _, err := sender.Send(t.Context(), subscription, []byte(`{"title":"tes"}`))
	if err != nil || status != http.StatusCreated {
		t.Fatalf("kirim = status %d, galat %v", status, err)
	}
	if !strings.HasPrefix(authorization, "vapid ") || len(body) == 0 {
		t.Fatalf("header VAPID/body tidak terkirim: %q, %d byte", authorization, len(body))
	}

	failing := &webPushSender{keys: keys, subject: defaultSubject, client: testPushClient(
		&fakeResolver{err: &net.DNSError{Err: "connection refused", IsTemporary: true}},
		&dialRecorder{err: errors.New("tidak boleh dial")}, pool)}
	_, _, err = failing.Send(t.Context(), subscription, []byte(`{"title":"tes"}`))
	if err == nil {
		t.Fatal("kegagalan DNS diterima sebagai sukses")
	}
	if got := sendFailureCategory(err); got != sendCategoryDNS {
		t.Fatalf("kategori = %q, seharusnya dns", got)
	}
	if strings.Contains(err.Error(), "token-rahasia") ||
		strings.Contains(err.Error(), "web.push.apple.com") {
		t.Fatalf("pesan galat membocorkan endpoint: %q", err.Error())
	}
}

func TestSendFailureCategoryClassification(t *testing.T) {
	if got := sendFailureCategory(fmt.Errorf("%w: endpoint", errPermanentSend)); got != "permanent" {
		t.Errorf("permanen = %q", got)
	}
	if got := sendFailureCategory(&net.DNSError{Err: "timeout", IsTimeout: true}); got != sendCategoryDNS {
		t.Errorf("dns = %q", got)
	}
	if got := sendFailureCategory(x509.UnknownAuthorityError{}); got != sendCategoryTLS {
		t.Errorf("x509 = %q", got)
	}
	if got := sendFailureCategory(errors.New("lainnya")); got != sendCategoryConnect {
		t.Errorf("lainnya = %q", got)
	}
}

// Worker mencatat kategori/percobaan/status saja, tanpa endpoint.
func TestWorkerLogsFailureCategoryWithoutEndpoint(t *testing.T) {
	var output bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&output)
	defer log.SetOutput(previous)

	sender := &mockSender{handler: func(Subscription, []byte, int) (int, time.Duration, error) {
		return 0, 0, &deliveryFailure{sendCategoryDNS, errors.New("lookup gagal")}
	}}
	service, _ := newTestService(t, sender)
	subscribe(t, service, deviceA, "https://fcm.googleapis.com/fcm/send/token-rahasia")
	enqueue(t, service, Event{OrderID: 1, Type: OrderCreated})
	if _, err := service.processDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	logged := output.String()
	if !strings.Contains(logged, "category=dns attempt=1 status=0") {
		t.Fatalf("log kegagalan DNS tidak terstruktur: %q", logged)
	}
	if strings.Contains(logged, "token-rahasia") || strings.Contains(logged, "fcm.googleapis.com") {
		t.Fatalf("log membocorkan endpoint: %q", logged)
	}

	output.Reset()
	sender.handler = func(Subscription, []byte, int) (int, time.Duration, error) {
		return http.StatusInternalServerError, 0, nil
	}
	// Jatuh tempo lagi untuk percobaan kedua yang dijawab HTTP 500.
	if _, err := service.db.Exec(
		"UPDATE notification_deliveries SET next_retry_at=0"); err != nil {
		t.Fatal(err)
	}
	if _, err := service.processDue(t.Context()); err != nil {
		t.Fatal(err)
	}
	if logged = output.String(); !strings.Contains(logged,
		"category=http attempt=2 status=500") {
		t.Fatalf("log kegagalan HTTP tidak terstruktur: %q", logged)
	}
}
