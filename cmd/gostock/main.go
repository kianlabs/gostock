package main

import (
	"context"
	"crypto/tls"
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

	"github.com/kianlabs/gostock/internal/auth"
	"github.com/kianlabs/gostock/internal/backup"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/notifications"
	"github.com/kianlabs/gostock/internal/server"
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

func serve(ctx context.Context, settings serverSettings, handler http.Handler) error {
	protocols := new(http.Protocols)
	protocols.SetHTTP1(true)
	srv := &http.Server{
		Addr:              settings.addr,
		Handler:           server.SecurityHeaders(handler, settings.secureCookies),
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
			runErrors <- srv.ListenAndServeTLS(settings.tlsCert, settings.tlsKey)
		} else {
			runErrors <- srv.ListenAndServe()
		}
	}()

	select {
	case err := <-runErrors:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 95*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdown); err != nil {
			_ = srv.Close()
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
	db, err := database.Open(filepath.Join(dataDir, "gostock.db"))
	if err != nil {
		return err
	}
	defer db.Close()
	if err := database.Migrate(db); err != nil {
		return err
	}
	admin, err := auth.New(db, dataDir, settings.secureCookies)
	if err != nil {
		return err
	}
	// Kunci VAPID persisten di direktori data (0600, di luar Git dan terpisah
	// dari cadangan basis data). Bila berkas hilang, kunci baru dibuat dan
	// langganan lama tidak valid; rekonsiliasi frontend mendaftarkan ulang.
	vapidKeys, err := notifications.LoadOrCreateKeys(dataDir)
	if err != nil {
		return err
	}
	// Pengirim push membaca GOSTOCK_PUSH_DNS_SERVER (kosong = resolver
	// sistem; di Termux diisi server DNS eksplisit karena /etc/resolv.conf
	// tidak ada). Nilai tidak valid menghentikan startup.
	pushSender, err := notifications.NewSenderFromEnv(vapidKeys,
		os.Getenv("GOSTOCK_VAPID_SUBJECT"))
	if err != nil {
		return err
	}
	notificationService := notifications.NewService(db, vapidKeys,
		os.Getenv("GOSTOCK_VAPID_SUBJECT"), pushSender)
	workerCtx, stopWorker := context.WithCancel(ctx)
	workerDone := make(chan struct{})
	go func() {
		defer close(workerDone)
		_ = notificationService.RunWorker(workerCtx)
	}()
	log.Printf("GoStock mendengarkan di %s", settings.addr)
	serveErr := serve(ctx, settings, server.New(db, settings.frontendDir, admin, notificationService))
	// Worker berhenti dan pengiriman yang sedang berjalan diselesaikan
	// terbatas sebelum basis data ditutup oleh defer di atas.
	stopWorker()
	select {
	case <-workerDone:
	case <-time.After(15 * time.Second):
		log.Printf("worker notifikasi tidak berhenti dalam 15 detik")
	}
	return serveErr
}

func runCommand(ctx context.Context, args []string, input io.Reader) error {
	dataDir := envOr("GOSTOCK_DATA_DIR", "data")
	if len(args) == 0 {
		return runServer(ctx, dataDir)
	}
	if len(args) == 3 && args[0] == "pepper" && (args[1] == "backup" || args[1] == "restore") {
		var err error
		if args[1] == "backup" {
			err = auth.BackupPepper(dataDir, args[2], input)
		} else {
			err = auth.RestorePepper(dataDir, args[2], input)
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
			if err := backup.Create(ctx, filepath.Join(dataDir, "gostock.db"), args[1]); err != nil {
				return err
			}
			fmt.Println("Snapshot SQLite tersimpan dan lolos verifikasi.")
			return nil
		case "verify-backup":
			if err := backup.Verify(ctx, args[1]); err != nil {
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
			db, err := database.Open(filepath.Join(dataDir, "gostock.db"))
			if err != nil {
				return err
			}
			defer db.Close()
			if err := database.Migrate(db); err != nil {
				return err
			}
			if err := auth.ConfigurePIN(ctx, db, dataDir, input, args[1] == "reset"); err != nil {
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
