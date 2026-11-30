package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
)

func sendWhatsAppText(to, body string) error {
	phoneID := os.Getenv("WA_PHONE_NUMBER_ID")
	token := os.Getenv("WA_ACCESS_TOKEN")
	url := "https://graph.facebook.com/v27.0/" + phoneID + "/messages"

	payload := map[string]any{
		"messaging_product": "whatsapp",
		"to":                to,
		"type":              "text",
		"text": map[string]any{
			"body": body,
		},
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequest("POST", url, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("graph API: %s", to)
	}
	log.Printf("WA terkirim ke %s", to)
	return nil
}

func balasWA(to, teks string) {
	go func() {
		if err := sendWhatsAppText(to, teks); err != nil {
			log.Printf("gagal kirim WA: %s", err)
		}
	}()
}

func formatRupiah(n int) string {
	s := strconv.Itoa(n)
	var out []byte
	for i, c := range s {
		if i > 0 && (len(s)-i)%3 == 0 {
			out = append(out, '.')
		}
		out = append(out, byte(c))
	}
	return "Rp" + string(out)
}

func buildProductionList(db *sql.DB) (string, error) {
	products, err := ListProducts(db)
	if err != nil {
		return "", err
	}
	if len(products) == 0 {
		return "Maaf, belum ada barang.", nil
	}
	var b strings.Builder
	b.WriteString("Halo! Selamat datang di Toko Dans Label. Barang yang tersedia:\n")
	for i, p := range products {
		_, variants, err := GetProduct(db, int64(p.ID))
		if err != nil {
			return "", err
		}
		stok := 0
		for _, v := range variants {
			stok += v.Stock
		}
		if stok == 0 {
			fmt.Fprintf(&b, "%d. %s - %s (habis)\n", i+1, p.Name, formatRupiah(p.Price))
		} else {
			fmt.Fprintf(&b, "%d. %s - %s (stok %d)\n", i+1, p.Name, formatRupiah(p.Price), stok)
		}
	}
	b.WriteString("Balas nomor barangnya ya, contoh: 1")
	return b.String(), nil
}

func kirimDaftar(db *sql.DB, to string) {
	list, err := buildProductionList(db)
	if err != nil {
		log.Printf("gagal bikin daftar: %v", err)
		balasWA(to, "Maaf, daftar barang lagi nggak bisa dibuka. Coba lagi ya..")
		return
	}
	balasWA(to, list)
}
