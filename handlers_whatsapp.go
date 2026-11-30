package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"sync"
)

type whatsAppPayload struct {
	Entry []struct {
		Changes []struct {
			Value struct {
				Messages []struct {
					From string `json:"from"`
					ID   string `json:"id"`
					Type string `json:"type"`
					Text struct {
						Body string `json:"body"`
					} `json:"text"`
				} `json:"messages"`
			} `json:"value"`
		} `json:"changes"`
	} `json:"entry"`
}

var (
	seenMessages = make(map[string]bool)
	seenMu       sync.Mutex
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

func receiveWhatsAppHandler(db *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var payload whatsAppPayload
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		messages := payload.Entry[0].Changes[0].Value.Messages
		if len(messages) == 0 {
			w.WriteHeader(http.StatusOK)
			return
		}

		msg := messages[0]
		seenMu.Lock()
		if seenMessages[msg.ID] {
			seenMu.Unlock()
			w.WriteHeader(http.StatusOK)
			return
		}
		seenMessages[msg.ID] = true
		seenMu.Unlock()
		log.Printf("WA dari %s: %s", msg.From, msg.Text.Body)
		w.WriteHeader(http.StatusOK)

		t := strings.ToLower(strings.TrimSpace(msg.Text.Body))
		if t == "belanja" || t == "mulai" || t == "katalog" || t == "daftar" || strings.Contains(t, "stok") {
			list, err := buildProductionList(db)
			if err != nil {
				log.Printf("gagal bikin daftar: %v", err)
				balasWA(msg.From, "Maaf, daftar barang lagi nggak bisa dibuka. Coba lagi ya.")
				return
			}
			balasWA(msg.From, list)
			return
		}
		balasWA(msg.From, "Halo! bot Dans Label sudah jalan.")
	}
}
