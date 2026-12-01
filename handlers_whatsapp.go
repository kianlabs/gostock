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

		if t == "batal" {
			deleteSession(msg.From)
			balasWA(msg.From, "Oke, keep-an dibatalkan. Balas 'belanja' kalau mau lihat daftar lagi")
			return
		}

		s := getSession(msg.From)

		if t == "admin" {
			if s == nil {
				s = newSession(msg.From)
			}
			s.HandedOver = true
			balasWA(msg.From, "Oke, sebentar ya, admin kamu yang lanjutin chat ini.")
			return
		}

		if t == "bot" {
			if s != nil && s.HandedOver {
				deleteSession(msg.From)
				s = newSession(msg.From)
				balasWA(msg.From, "Halo lagi! Balas 'belanja' buat lihat daftar barang.")
				kirimDaftar(db, msg.From)
				return
			}
		}

		if s != nil && s.HandedOver {
			return
		}

		if t == "belanja" || t == "mulai" || t == "katalog" || t == "daftar" || strings.Contains(t, "stok") {
			s = newSession(msg.From)
			kirimDaftar(db, msg.From)
			return
		}

		if s == nil {
			s = newSession(msg.From)
			kirimDaftar(db, msg.From)
			return
		}

		switch s.State {
		case statePilihBarang:
			handlePilihBarang(db, s, t)
		case statePilihUkuran:
			handlePilihUkuran(db, s, t)
		case stateTanyaJumlah:
			handleTanyaJumlah(s, t)
		case stateTanyaNama:
			handleTanyaNama(s, t)
		case statePilihAmbil:
			handlePilihAmbil(s, t)
		case stateTanyaAlamat:
			handleTanyaAlamat(s, t)
		case statePilihBayar:
			handlePilihBayar(s, t)
		case statePilihBank:
			handlePilihBank(s, t)
		default:
			balasWA(msg.From, "Maaf, aku nggak ngerti. Balas 'belanja' buat lihat daftar barang, atau 'batal' buat batalin.")
		}
	}
}
