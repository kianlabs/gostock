package main

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
)

type Product struct {
	ID     int     `json:"id"`
	Name   string  `json:"name"`
	Price  int     `json:"price"`
	Motifs []Motif `json:"motifs"`
}

type Variant struct {
	ID        int    `json:"id"`
	Size      string `json:"size"`
	Price     int    `json:"price"`
	Stock     int    `json:"stock"`
	Reserved  int    `json:"reserved"`
	Available int    `json:"available"`
}

type Motif struct {
	ID       int       `json:"id"`
	Name     string    `json:"name"`
	ImageURL string    `json:"image_url"`
	Variants []Variant `json:"variants"`
}

var products = []Product{
	{
		ID:    1,
		Name:  "Virra Maxy",
		Price: 70000,
		Motifs: []Motif{
			{
				ID:   1,
				Name: "Motif 01",
				Variants: []Variant{
					{ID: 1, Size: "M", Price: 70000, Stock: 2, Reserved: 0},
					{ID: 2, Size: "L", Price: 70000, Stock: 3, Reserved: 1},
					{ID: 3, Size: "XL", Price: 70000, Stock: 1, Reserved: 1},
				},
			},
			{
				ID:   2,
				Name: "Motif 02",
				Variants: []Variant{
					{ID: 4, Size: "All size", Price: 70000, Stock: 1, Reserved: 0},
					{ID: 5, Size: "JUMBO", Price: 80000, Stock: 2, Reserved: 0},
				},
			},
		},
	},
	{
		ID:    2,
		Name:  "Nanda Maxy",
		Price: 65000,
	},
	{
		ID:    3,
		Name:  "Many Piyama",
		Price: 40000,
	},
}

func productHandler(w http.ResponseWriter, r *http.Request) {
	prepared, err := prepareProducts(products)
	if err != nil {
		log.Println("Gagal memproses produk", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	err = json.NewEncoder(w).Encode(prepared)
	if err != nil {
		log.Println(err)
	}
}

func calculateAvailableStock(stock int, reserved int) (int, error) {
	if stock < 0 {
		return 0, errors.New("stok tidak boleh negatif")
	}
	if reserved < 0 {
		return 0, errors.New("pesanan tidak valid")
	}
	if reserved > stock {
		return 0, errors.New("pesanan melebihi batas stock")
	}
	available := stock - reserved
	return available, nil
}

func prepareProducts(source []Product) ([]Product, error) {
	result := make([]Product, len(source))
	copy(result, source)

	for i := range source {
		result[i].Motifs = make([]Motif, len(source[i].Motifs))
		copy(result[i].Motifs, source[i].Motifs)

		for j := range source[i].Motifs {
			result[i].Motifs[j].Variants = make([]Variant, len(source[i].Motifs[j].Variants))
			copy(result[i].Motifs[j].Variants, source[i].Motifs[j].Variants)

			for k := range source[i].Motifs[j].Variants {
				variant := result[i].Motifs[j].Variants[k]
				hasil, err := calculateAvailableStock(variant.Stock, variant.Reserved)
				if err != nil {
					return nil, err
				}
				result[i].Motifs[j].Variants[k].Available = hasil
			}
		}
	}

	return result, nil
}
