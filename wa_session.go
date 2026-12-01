package main

import (
	"database/sql"
	"fmt"
	"log"
	"strconv"
	"sync"
)

const (
	statePilihBarang = "pilih_barang"
	statePilihUkuran = "pilih_ukuran"
	stateTanyaJumlah = "tanya_jumlah"
	stateTanyaNama   = "tanya_nama"
	statePilihAmbil  = "pilih_ambil"
	stateTanyaAlamat = "tanya_alamat"
	statePilihBayar  = "pilih_bayar"
	statePilihBank   = "pilih_bank"
	stateKonfirmasi  = "konfirmasi"
)

type Session struct {
	Phone        string
	State        string
	ProductID    int
	ProductName  string
	Price        int
	ImageURL     string
	HasSizes     bool
	VariantID    int
	Size         string
	Stock        int
	Quantity     int
	Total        int
	CustomerName string
	Fulfillment  string
	Address      string
	PayChoice    string
	Bank         string
	HandedOver   bool
}

var (
	sessions   = make(map[string]*Session)
	sessionsMu sync.Mutex
)

func getSession(phone string) *Session {
	sessionsMu.Lock()
	defer sessionsMu.Unlock()
	return sessions[phone]
}

func newSession(phone string) *Session {
	sessionsMu.Lock()
	defer sessionsMu.Unlock()
	s := &Session{Phone: phone, State: statePilihBarang}
	sessions[phone] = s
	return s
}

func deleteSession(phone string) {
	sessionsMu.Lock()
	defer sessionsMu.Unlock()
	delete(sessions, phone)
}

func handlePilihBarang(db *sql.DB, s *Session, t string) {
	n, err := strconv.Atoi(t)
	if err != nil || n < 1 {
		balasWA(s.Phone, "Barang tidak ditemukan. Balas nomor barangnya ya.")
		return
	}
	products, err := ListProducts(db)
	if err != nil {
		log.Printf("gagal baca produk: %v", err)
		balasWA(s.Phone, "Maaf, daftar barang lagi nggak bisa dibuka. Coba lagi ya..")
		return
	}
	if n > len(products) {
		balasWA(s.Phone, "Barang tidak ditemukan. Balas nomor barangnya ya..")
		return
	}
	p := products[n-1]
	_, variants, err := GetProduct(db, int64(p.ID))
	if err != nil {
		log.Printf("gagal baca produk: %v", err)
		balasWA(s.Phone, "Maaf, daftar barang lagi nggak bisa dibuka. Coba lagi ya..")
		return
	}
	stok := 0
	for _, v := range variants {
		stok += v.Stock
	}
	if stok == 0 {
		balasWA(s.Phone, "Maaf, "+p.Name+" stoknya habis.")
		return
	}
	s.ProductID = p.ID
	s.ProductName = p.Name
	s.Price = p.Price
	s.ImageURL = p.ImageURL
	s.HasSizes = p.HasSizes
	if p.HasSizes {
		s.State = statePilihUkuran
		teks := "Ukuran apa? balas nomornya:"
		for i, v := range variants {
			teks += fmt.Sprintf("\n%d. %s (stok %d)", i+1, *v.SizeLabel, v.Stock)
		}
		balasWA(s.Phone, teks)
		return
	}
	s.VariantID = variants[0].ID
	s.Stock = variants[0].Stock
	s.State = stateTanyaJumlah
	balasWA(s.Phone, fmt.Sprintf("Berapa pcs %s yang mau di-keep? Stok tersisa %d pcs. Balas jumlahnya, contoh: 2", p.Name, s.Stock))
}

func handleTanyaJumlah(s *Session, t string) {
	n, err := strconv.Atoi(t)
	if err != nil {
		balasWA(s.Phone, "Balas angka aja ya, contoh: 2")
		return
	}
	if n < 1 {
		balasWA(s.Phone, "Jumlahnya minimal 1 pcs ya.")
		return
	}
	if n > s.Stock {

		balasWA(s.Phone, fmt.Sprintf("Stok tersisa %d pcs. Balas jumlah yang lebih kecil ya.", s.Stock))
		return
	}
	s.Quantity = n
	s.Total = n * s.Price
	s.State = stateTanyaNama

	balasWA(s.Phone, fmt.Sprintf("Siap! %d pcs %s totalnya %s. Keepnya atas nama siapa?", n, s.ProductName, formatRupiah(s.Total)))
}

func handleTanyaNama(s *Session, t string) {
	if t == "" {
		balasWA(s.Phone, "Namanya siapa kak? Balas namanya ya.")
		return
	}
	s.CustomerName = t
	s.State = statePilihAmbil

	balasWA(s.Phone, fmt.Sprintf("Baik, kak %s! Pesanannya mau diambil di toko atau dikirim kak?\nBalas '1' buat Diambil di toko, '2' buat Dikirim.", s.CustomerName))
}

func handlePilihAmbil(s *Session, t string) {
	n, err := strconv.Atoi(t)
	if err != nil || (n != 1 && n != 2) {
		balasWA(s.Phone, "Balas '1' buat Diambil, '2' buat Dikirim ya.")
		return
	}
	if n == 1 {
		s.Fulfillment = "pickup"
		s.State = statePilihBayar
		balasWA(s.Phone, "Siap, diambil di toko. Mau bayar transfer atau cash kak?\nbalas '1' buat Transfer, '2' buat Cash.")
		return
	}
	if n == 2 {
		s.Fulfillment = "delivery"
		s.State = stateTanyaAlamat
		balasWA(s.Phone, "Baik, dikirim. Boleh minta alamat lengkapnya kak?")
	}
}

func handleTanyaAlamat(s *Session, t string) {
	if t == "" {
		balasWA(s.Phone, "Alamatnya jangan kosong ya. Balas alamat lengkapnya.")
		return
	}
	s.Address = t
	s.State = statePilihBayar

	balasWA(s.Phone, "Oke kak, Mau bayar pakai apa?\nBalas '1' buat Transfer, '2' buat Cash.")
}

func buildRingkasan(s *Session) string {
	teks := fmt.Sprintf("Barang: %s\nJumlah: %d pcs\nTotal: %s",
		s.ProductName, s.Quantity, formatRupiah(s.Price*s.Quantity))
	if s.Size != "" {
		teks += fmt.Sprintf("\nUkuran: %s", s.Size)
	}
	teks += fmt.Sprintf("\nNama: %s", s.CustomerName)
	if s.Fulfillment == "delivery" {
		teks += fmt.Sprintf("\nDikirim ke: %s", s.Address)
	} else {
		teks += "\nDiambil di toko"
	}
	if s.PayChoice == "transfer" {
		teks += fmt.Sprintf("\nBayar: Transfer - %s", rekeningBank(s.Bank))
	} else {
		teks += "\nBayar: Cash"
	}
	teks += "\n\nBalas YA buat konfirmasi, atau BATAL buat batalin."
	return teks
}

func rekeningBank(bank string) string {
	if bank == "BCA" {
		return "BCA 0152225553 a.n. Dendy Tri Hartanto"
	}
	if bank == "BRI" {
		return "BRI 106401000113567 a.n. Dendy Tri Hartanto"
	}
	if bank == "Mandiri" {
		return "Mandiri 1380002306913 a.n. Dendy Tri Hartanto"
	}
	return ""
}

func handlePilihBayar(s *Session, t string) {
	n, err := strconv.Atoi(t)
	if err != nil || (n != 1 && n != 2) {
		balasWA(s.Phone, "Balas '1' buat Transfer, '2' buat Cash.")
		return
	}
	if n == 1 {
		s.PayChoice = "transfer"
		s.State = statePilihBank
		balasWA(s.Phone, "Transfer ke bank mana kak? ketik '1' BCA, '2' BRI, '3' Mandiri.")
	}
	if n == 2 {
		s.PayChoice = "cash"
		s.State = stateKonfirmasi
		balasWA(s.Phone, buildRingkasan(s))
	}
}

func handlePilihBank(s *Session, t string) {
	n, err := strconv.Atoi(t)
	if err != nil || n < 1 || n > 3 {
		balasWA(s.Phone, "Balas '1' buat BCA, '2' buat BRI, '3' buat Mandiri.")
		return
	}
	if n == 1 {
		s.Bank = "BCA"
		s.State = stateKonfirmasi
		balasWA(s.Phone, buildRingkasan(s))
	}
	if n == 2 {
		s.Bank = "BRI"
		s.State = stateKonfirmasi
		balasWA(s.Phone, buildRingkasan(s))
	}
	if n == 3 {
		s.Bank = "Mandiri"
		s.State = stateKonfirmasi
		balasWA(s.Phone, buildRingkasan(s))
	}
}

func handlePilihUkuran(db *sql.DB, s *Session, t string) {
	n, err := strconv.Atoi(t)
	if err != nil {
		balasWA(s.Phone, "Balas nomor ukurannya ya kak.")
		return
	}
	_, variants, err := GetProduct(db, int64(s.ProductID))
	if err != nil {
		balasWA(s.Phone, "Maaf, barangnya nggak ketemu.")
		return
	}
	if n < 1 || n > len(variants) {
		balasWA(s.Phone, "Balas nomor ukurannya ya kak.")
		return
	}
	v := variants[n-1]
	if v.Stock == 0 {
		balasWA(s.Phone, fmt.Sprintf("Maaf kak, ukuran %s stoknya habis.", *v.SizeLabel))
		return
	}
	s.VariantID = v.ID
	s.Stock = v.Stock
	s.Size = *v.SizeLabel
	s.State = stateTanyaJumlah
	balasWA(s.Phone, fmt.Sprintf("Berapa pcs %s yang mau di-keep? Stok tersisa %d pcs.\nBalas jumlahnya, contoh: 2", s.ProductName, s.Stock))
}
