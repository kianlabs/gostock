package main

import (
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

func healthHandler(w http.ResponseWriter, _ *http.Request) {
	fmt.Fprint(w, "GoStock V2 is running")
}

func homeHandler(w http.ResponseWriter, r *http.Request) {
	http.ServeFile(w, r, "web/index.html")
}

func run() error {
	dataDir := os.Getenv("GOSTOCK_DATA_DIR")
	if dataDir == "" {
		dataDir = "data"
	}
	db, err := openDatabase(filepath.Join(dataDir, "gostock.db"))
	if err != nil {
		return err
	}
	defer db.Close()
	if err := migrateDatabase(db); err != nil {
		return err
	}

	frontendDir := os.Getenv("GOSTOCK_FRONTEND_DIR")
	if frontendDir == "" {
		frontendDir = "frontend/dist"
	}
	router := newRouter(NewProductRepository(db), frontendDir)
	server := &http.Server{
		Addr:              "127.0.0.1:8080",
		Handler:           router,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       75 * time.Second,
		WriteTimeout:      90 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    32 << 10,
	}
	log.Printf("Server berjalan di %s", server.Addr)
	return server.ListenAndServe()
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
