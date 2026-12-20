package main

import (
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"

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
			home = func(c *gin.Context) { http.ServeFile(c.Writer, c.Request, index) }
			router.Static("/assets", filepath.Join(frontend[0], "assets"))
			router.Static("/catalog", filepath.Join(frontend[0], "catalog"))
			router.StaticFile("/favicon.svg", filepath.Join(frontend[0], "favicon.svg"))
			router.StaticFile("/manifest.webmanifest", filepath.Join(frontend[0], "manifest.webmanifest"))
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
	router.RedirectTrailingSlash = false
	router.RedirectFixedPath = false

	router.HEAD("/", home)
	router.HEAD("/health", gin.WrapF(healthHandler(repo.db)))
	router.HEAD("/api/products", productHandler(repo))

	return router
}
