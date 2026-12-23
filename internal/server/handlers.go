package server

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

func healthHandler(db *sql.DB, frontend []string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if len(frontend) > 0 {
			if info, err := os.Stat(filepath.Join(frontend[0], "index.html")); err != nil || !info.Mode().IsRegular() {
				http.Error(w, "Frontend belum tersedia.", http.StatusServiceUnavailable)
				return
			}
		}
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

// Kirim HSTS hanya untuk HTTPS langsung atau Tunnel dengan cookie aman.
func SecurityHeaders(next http.Handler, securePublic bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		headers := w.Header()
		headers.Set("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
		headers.Set("X-Frame-Options", "DENY")
		headers.Set("X-Content-Type-Options", "nosniff")
		headers.Set("Referrer-Policy", "no-referrer")
		if r.TLS != nil || securePublic {
			// Batasi sehari sampai HTTPS dan pengalihan terverifikasi serta pemilik menyetujui perpanjangan.
			headers.Set("Strict-Transport-Security", "max-age=86400")
		}
		next.ServeHTTP(w, r)
	})
}
