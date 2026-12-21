package main

import (
	"context"
	"crypto/tls"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
)

type serverSettings struct {
	addr          string
	frontendDir   string
	tlsCert       string
	tlsKey        string
	secureCookies bool
}

func readServerSettings() (serverSettings, error) {
	settings := serverSettings{
		addr:        envOr("GOSTOCK_ADDR", "127.0.0.1:8080"),
		frontendDir: envOr("GOSTOCK_FRONTEND_DIR", "frontend/dist"),
		tlsCert:     os.Getenv("GOSTOCK_TLS_CERT_FILE"),
		tlsKey:      os.Getenv("GOSTOCK_TLS_KEY_FILE"),
	}
	host, port, err := net.SplitHostPort(settings.addr)
	if err != nil {
		return settings, errors.New("GOSTOCK_ADDR must be a loopback address with a numeric port")
	}
	if host == "localhost" {
		host = "127.0.0.1"
	}
	ip, ipErr := netip.ParseAddr(host)
	number, portErr := strconv.ParseUint(port, 10, 16)
	if ipErr != nil || !ip.IsLoopback() || portErr != nil || number == 0 {
		return settings, errors.New("GOSTOCK_ADDR must be a loopback address with a numeric port")
	}
	settings.addr = net.JoinHostPort(host, port)
	if (settings.tlsCert == "") != (settings.tlsKey == "") {
		return settings, errors.New("GOSTOCK_TLS_CERT_FILE and GOSTOCK_TLS_KEY_FILE must be set together")
	}
	switch os.Getenv("GOSTOCK_SECURE_COOKIES") {
	case "", "0":
		settings.secureCookies = settings.tlsCert != ""
	case "1":
		settings.secureCookies = true
	default:
		return settings, errors.New("GOSTOCK_SECURE_COOKIES must be 0 or 1")
	}
	return settings, nil
}

func envOr(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func healthHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		var ready bool
		err := db.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='products')").Scan(&ready)
		if err != nil || !ready {
			http.Error(w, "Basis data belum tersedia.", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			fmt.Fprintln(w, "GoStock V2 is running")
		}
	}
}

func homeHandler(w http.ResponseWriter, r *http.Request) {
	http.ServeFile(w, r, "web/index.html")
}

// securePublic means browsers reach us over HTTPS (direct TLS or the
// Cloudflare Tunnel with secure cookies), so HSTS is safe to send even
// though the loopback origin itself is plain HTTP.
func withSecurityHeaders(next http.Handler, securePublic bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		headers := w.Header()
		headers.Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
		headers.Set("X-Frame-Options", "DENY")
		headers.Set("X-Content-Type-Options", "nosniff")
		headers.Set("Referrer-Policy", "no-referrer")
		if r.TLS != nil || securePublic {
			// Conservative rollout: one day first; raise only after HTTPS
			// and redirects are verified in production with owner approval.
			headers.Set("Strict-Transport-Security", "max-age=86400")
		}
		next.ServeHTTP(w, r)
	})
}

func serve(ctx context.Context, settings serverSettings, handler http.Handler) error {
	protocols := new(http.Protocols)
	protocols.SetHTTP1(true)
	server := &http.Server{
		Addr:              settings.addr,
		Handler:           withSecurityHeaders(handler, settings.secureCookies),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       75 * time.Second,
		WriteTimeout:      90 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    32 << 10,
		Protocols:         protocols,
		TLSConfig:         &tls.Config{MinVersion: tls.VersionTLS12},
	}
	runErrors := make(chan error, 1)
	go func() {
		if settings.tlsCert != "" {
			runErrors <- server.ListenAndServeTLS(settings.tlsCert, settings.tlsKey)
		} else {
			runErrors <- server.ListenAndServe()
		}
	}()

	select {
	case err := <-runErrors:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 95*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			_ = server.Close()
			return fmt.Errorf("shutdown HTTP server: %w", err)
		}
		if err := <-runErrors; !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
}

func runServer(ctx context.Context, dataDir string) error {
	settings, err := readServerSettings()
	if err != nil {
		return err
	}
	db, err := openDatabase(filepath.Join(dataDir, "gostock.db"))
	if err != nil {
		return err
	}
	defer db.Close()
	if err := migrateDatabase(db); err != nil {
		return err
	}
	auth, err := newAdminAuth(db, dataDir, settings.secureCookies)
	if err != nil {
		return err
	}
	log.Printf("GoStock mendengarkan di %s", settings.addr)
	return serve(ctx, settings, newServerRouter(NewProductRepository(db), settings.frontendDir, auth))
}

func runCommand(ctx context.Context, args []string, input io.Reader) error {
	dataDir := envOr("GOSTOCK_DATA_DIR", "data")
	if len(args) == 0 {
		return runServer(ctx, dataDir)
	}
	if len(args) == 3 && args[0] == "pepper" && (args[1] == "backup" || args[1] == "restore") {
		var err error
		if args[1] == "backup" {
			err = backupPepper(dataDir, args[2], input)
		} else {
			err = restorePepper(dataDir, args[2], input)
		}
		if err != nil {
			return err
		}
		fmt.Println("Cadangan pepper terenkripsi selesai diproses.")
		return nil
	}
	if len(args) == 2 {
		switch args[0] {
		case "backup":
			if err := backupDatabase(ctx, filepath.Join(dataDir, "gostock.db"), args[1]); err != nil {
				return err
			}
			fmt.Println("Snapshot SQLite tersimpan dan lolos verifikasi.")
			return nil
		case "verify-backup":
			if err := verifyBackup(ctx, args[1]); err != nil {
				return err
			}
			fmt.Println("Snapshot SQLite lolos verifikasi.")
			return nil
		case "pin":
			if args[1] != "init" && args[1] != "reset" {
				break
			}
			if tty, ok := input.(*os.File); ok {
				if info, err := tty.Stat(); err == nil && info.Mode()&os.ModeCharDevice != 0 {
					return errors.New("masukkan PIN melalui stdin sesuai prosedur di README.md")
				}
			}
			db, err := openDatabase(filepath.Join(dataDir, "gostock.db"))
			if err != nil {
				return err
			}
			defer db.Close()
			if err := migrateDatabase(db); err != nil {
				return err
			}
			if err := configureAdminPIN(ctx, db, dataDir, input, args[1] == "reset"); err != nil {
				return err
			}
			fmt.Println("PIN administrator tersimpan.")
			return nil
		}
	}
	return errors.New("penggunaan: gostock [pin init | pin reset | backup <file> | verify-backup <file> | pepper backup <file> | pepper restore <file>]")
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := runCommand(ctx, os.Args[1:], os.Stdin); err != nil {
		log.Fatal(err)
	}
}
