package main

import (
	"io"
	"log"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/gin-gonic/gin"
)

// Repository tests use the route table directly with their isolated databases.
func newRouter(repo *ProductRepository, frontend ...string) *gin.Engine {
	return buildRouter(repo, nil, frontend...)
}

func newServerRouter(repo *ProductRepository, frontend string, auth *adminAuth) http.Handler {
	if auth == nil {
		panic("server requires administrator authentication")
	}
	return buildRouter(repo, auth, frontend)
}

func buildRouter(repo *ProductRepository, auth *adminAuth, frontend ...string) *gin.Engine {
	router := gin.New()
	// The loopback tunnel is not a source of client identity.
	if err := router.SetTrustedProxies(nil); err != nil {
		panic(err)
	}
	router.Use(gin.CustomRecoveryWithWriter(io.Discard, func(c *gin.Context, _ any) {
		log.Printf("HTTP handler panic: route=%s", c.FullPath())
		c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"error": "Terjadi galat server."})
	}))
	if auth != nil {
		router.Use(auth.protect)
		auth.register(router)
	}
	router.Use(limitPhotoUploads)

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
			router.GET("/favicon.svg", staticFileHandler(filepath.Join(frontend[0], "favicon.svg"), "image/svg+xml"))
			router.HEAD("/favicon.svg", staticFileHandler(filepath.Join(frontend[0], "favicon.svg"), "image/svg+xml"))
			router.GET("/manifest.webmanifest", staticFileHandler(filepath.Join(frontend[0], "manifest.webmanifest"), "application/manifest+json; charset=utf-8"))
			router.HEAD("/manifest.webmanifest", staticFileHandler(filepath.Join(frontend[0], "manifest.webmanifest"), "application/manifest+json; charset=utf-8"))
		}
	}
	router.GET("/", home)
	router.GET("/health", gin.WrapF(healthHandler(repo.db)))
	router.GET("/api/products", productHandler(repo))
	router.POST("/api/products", createProductHandler(repo))

	registerInventoryRoutes(router, repo)
	registerCustomerRoutes(router, repo)
	registerOrderRoutes(router, repo)
	router.GET("/api/dashboard", dashboardHandler(repo))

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
	router.HEAD("/health", gin.WrapF(healthHandler(repo.db)))
	router.HEAD("/api/products", productHandler(repo))

	return router
}

// Vite fingerprints build assets as name-<hash>.ext. Only those files may
// be cached immutably; everything else revalidates so a deploy is picked up.
// Explicit types so manifest/font/script MIME never depends on the
// host mime.types table (unreliable under Termux/Android).
var staticContentTypes = map[string]string{
	".js":          "text/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".woff2":       "font/woff2",
	".svg":         "image/svg+xml",
	".jpg":         "image/jpeg",
	".png":         "image/png",
	".webmanifest": "application/manifest+json; charset=utf-8",
}

var hashedAssetName = regexp.MustCompile(`-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$`)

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
		// Empty name keeps ServeContent from overriding the explicit type.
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
