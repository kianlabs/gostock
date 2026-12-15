package main

import (
	"fmt"
	"log"
	"net/http"
)

func healthHandler(w http.ResponseWriter, r *http.Request) {
	fmt.Fprint(w, "GoStock V2 is running")
}

func homeHandler(w http.ResponseWriter, r *http.Request) {
	http.ServeFile(w, r, "web/index.html")
}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", healthHandler)
	mux.HandleFunc("GET /{$}", homeHandler)

	err := http.ListenAndServe("127.0.0.1:8080", mux)
	if err != nil {
		log.Fatal("Program gagal dijalankan", err)
	}
}
