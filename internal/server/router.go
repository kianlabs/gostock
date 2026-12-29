package server

import (
	"database/sql"
	"io"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/auth"
	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/dailyreport"
	"github.com/kianlabs/gostock/internal/dashboard"
	"github.com/kianlabs/gostock/internal/finance"
	"github.com/kianlabs/gostock/internal/inventory"
	"github.com/kianlabs/gostock/internal/notifications"
	"github.com/kianlabs/gostock/internal/orders"
	"github.com/kianlabs/gostock/internal/payments"
	"github.com/kianlabs/gostock/internal/synergy"
)

// New membangun handler production. Notifier wajib berkunci persisten dan
// frontend hasil build wajib ada; keduanya gagal keras saat startup agar
// deploy rusak tidak terlihat sehat.
func New(db *sql.DB, frontend string, auth *auth.Admin, notifier *notifications.Service) http.Handler {
	if auth == nil {
		panic("server requires administrator authentication")
	}
	if notifier == nil {
		panic("server requires notification service")
	}
	for _, name := range []string{"index.html", "sw.js", "manifest.webmanifest", "favicon-v2.svg"} {
		if info, err := os.Stat(filepath.Join(frontend, name)); err != nil || !info.Mode().IsRegular() {
			panic("server requires built frontend " + name)
		}
	}
	if info, err := os.Stat(filepath.Join(frontend, "assets")); err != nil || !info.IsDir() {
		panic("server requires built frontend assets")
	}
	return buildRouter(db, auth, []string{frontend}, notifier)
}

func buildRouter(db *sql.DB, auth *auth.Admin, frontend []string, notifier *notifications.Service) *gin.Engine {
	router := gin.New()
	// Alamat loopback tunnel tidak membuktikan identitas klien.
	if err := router.SetTrustedProxies(nil); err != nil {
		panic(err)
	}
	router.Use(gin.CustomRecoveryWithWriter(io.Discard, func(c *gin.Context, _ any) {
		log.Printf("HTTP handler panic: route=%s", c.FullPath())
		c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"error": "Terjadi galat server."})
	}))
	if auth != nil {
		router.Use(auth.Protect)
		auth.Register(router)
	}
	router.Use(inventory.LimitPhotoUploads)

	home := gin.WrapF(homeHandler)
	if len(frontend) > 0 {
		index := filepath.Join(frontend[0], "index.html")
		if info, err := os.Stat(index); err == nil && info.Mode().IsRegular() {
			home = func(c *gin.Context) {
				c.Header("Cache-Control", "no-cache")
				http.ServeFile(c.Writer, c.Request, index)
			}
			assets := staticDirHandler(filepath.Join(frontend[0], "assets"), true)
			router.GET("/assets/*filepath", assets)
			router.HEAD("/assets/*filepath", assets)
			catalog := staticDirHandler(filepath.Join(frontend[0], "catalog"), false, "private, no-store")
			router.GET("/catalog/*filepath", catalog)
			router.HEAD("/catalog/*filepath", catalog)
			router.GET("/favicon-v2.svg", staticFileHandler(filepath.Join(frontend[0], "favicon-v2.svg"), "image/svg+xml"))
			router.HEAD("/favicon-v2.svg", staticFileHandler(filepath.Join(frontend[0], "favicon-v2.svg"), "image/svg+xml"))
			router.GET("/manifest.webmanifest", staticFileHandler(filepath.Join(frontend[0], "manifest.webmanifest"), "application/manifest+json; charset=utf-8"))
			router.HEAD("/manifest.webmanifest", staticFileHandler(filepath.Join(frontend[0], "manifest.webmanifest"), "application/manifest+json; charset=utf-8"))
		}
	}
	router.GET("/", home)
	router.GET("/health", gin.WrapF(healthHandler(db, frontend)))

	if notifier == nil {
		panic("server requires notification service")
	}
	notificationService := notifier
	inventory.Register(router, db)
	customers.Register(router, db)
	orders.Register(router, db, notificationService)
	payments.Register(router, db)
	synergy.Register(router, db)
	finance.Register(router, db)
	dailyreport.Register(router, db)
	registerOperationRoutes(router, db)
	notificationService.Register(router)
	// Service worker frontend disajikan dari akar agar cakupannya "/".
	if len(frontend) > 0 {
		if info, err := os.Stat(filepath.Join(frontend[0], "sw.js")); err == nil && info.Mode().IsRegular() {
			sw := staticFileHandler(filepath.Join(frontend[0], "sw.js"), "text/javascript; charset=utf-8")
			router.GET("/sw.js", sw)
			router.HEAD("/sw.js", sw)
		}
	}
	router.GET("/api/dashboard", dashboard.Handler(db))

	router.HandleMethodNotAllowed = true
	router.NoRoute(func(c *gin.Context) {
		c.JSON(http.StatusNotFound, gin.H{"error": "Alamat tidak ditemukan."})
	})
	router.NoMethod(func(c *gin.Context) {
		c.JSON(http.StatusMethodNotAllowed, gin.H{"error": "Metode permintaan tidak diizinkan."})
	})
	router.RedirectTrailingSlash = false
	router.RedirectFixedPath = false

	router.HEAD("/", home)
	router.HEAD("/health", gin.WrapF(healthHandler(db, frontend)))

	return router
}

// Hanya aset Vite dengan hash yang boleh disimpan secara permanen. Validasi ulang berkas lain saat rilis berubah.
var staticContentTypes = map[string]string{
	".js":          "text/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".woff2":       "font/woff2",
	".svg":         "image/svg+xml",
	".jpg":         "image/jpeg",
	".png":         "image/png",
	".webmanifest": "application/manifest+json; charset=utf-8",
}

var hashedAssetName = regexp.MustCompile(`-[A-Za-z0-9_]{8,}\.[A-Za-z0-9]+$`)

func staticFileHandler(file, contentType string) gin.HandlerFunc {
	return func(c *gin.Context) {
		handle, err := os.Open(file)
		if err != nil {
			c.Status(http.StatusNotFound)
			return
		}
		defer handle.Close()
		info, err := handle.Stat()
		if err != nil || !info.Mode().IsRegular() {
			c.Status(http.StatusNotFound)
			return
		}
		c.Header("Cache-Control", "no-cache")
		c.Header("Content-Type", contentType)
		// Nama kosong mencegah ServeContent mengganti tipe yang sudah ditetapkan.
		http.ServeContent(c.Writer, c.Request, "", info.ModTime(), handle)
	}
}

func staticDirHandler(root string, immutableHashed bool, cacheControl ...string) gin.HandlerFunc {
	return func(c *gin.Context) {
		name := path.Clean("/" + c.Param("filepath"))
		file := filepath.Join(root, filepath.FromSlash(strings.TrimPrefix(name, "/")))
		if file != root && !strings.HasPrefix(file, root+string(filepath.Separator)) {
			c.Status(http.StatusNotFound)
			return
		}
		info, err := os.Stat(file)
		if err != nil || !info.Mode().IsRegular() {
			c.Status(http.StatusNotFound)
			return
		}
		if contentType, ok := staticContentTypes[path.Ext(name)]; ok {
			c.Header("Content-Type", contentType)
		}
		if len(cacheControl) > 0 {
			c.Header("Cache-Control", cacheControl[0])
		} else if immutableHashed && hashedAssetName.MatchString(path.Base(name)) {
			c.Header("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			c.Header("Cache-Control", "no-cache")
		}
		handle, err := os.Open(file)
		if err != nil {
			c.Status(http.StatusNotFound)
			return
		}
		defer handle.Close()
		http.ServeContent(c.Writer, c.Request, "", info.ModTime(), handle)
	}
}
