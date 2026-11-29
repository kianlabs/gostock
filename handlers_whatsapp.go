package main

import (
	"fmt"
	"net/http"
	"os"
)

func verifyWhatsAppHandler(w http.ResponseWriter, r *http.Request) {
	mode := r.URL.Query().Get("hub.mode")
	token := r.URL.Query().Get("hub.verify_token")
	challenge := r.URL.Query().Get("hub.challenge")

	if mode == "subscribe" && token == os.Getenv("WA_VERIFY_TOKEN") {
		w.WriteHeader(http.StatusOK)
		fmt.Fprint(w, challenge)
		return
	}
	writeError(w, http.StatusForbidden, "token tidak cocok")
}
