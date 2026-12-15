package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCalculateAvailableStock(t *testing.T) {
	tests := []struct {
		name     string
		stock    int
		reserved int
		want     int
		wantErr  bool
	}{
		{name: "normal", stock: 10, reserved: 3, want: 7, wantErr: false},
		{name: "fully_reserved", stock: 5, reserved: 5, want: 0, wantErr: false},
		{name: "no_reserved", stock: 10, reserved: 0, want: 10, wantErr: false},
		{name: "overselling", stock: 3, reserved: 5, want: 0, wantErr: true},
		{name: "negative_stock", stock: -1, reserved: 0, want: 0, wantErr: true},
		{name: "negative_reserved", stock: 10, reserved: -2, want: 0, wantErr: true},
		{name: "empty_stock", stock: 0, reserved: 0, want: 0, wantErr: false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			hasil, err := calculateAvailableStock(tc.stock, tc.reserved)
			if (err != nil) != tc.wantErr {
				t.Errorf("expected %t, got %v", tc.wantErr, err)
			}
			if hasil != tc.want {
				t.Errorf("expected %d, got %d", tc.want, hasil)
			}
		})
	}
}

func TestProductHandler(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/products", nil)
	rec := httptest.NewRecorder()
	productHandler(rec, req)

	contentType := rec.Header().Get("Content-Type")
	if rec.Code != http.StatusOK {
		t.Errorf("expected status %d, got %d", http.StatusOK, rec.Code)
	}
	if rec.Header().Get("Content-Type") != "application/json" {
		t.Errorf("expected Content-Type application/json, got %q", contentType)
	}

	var decoded []Product
	err := json.NewDecoder(rec.Body).Decode(&decoded)
	if err != nil {
		t.Fatalf("gagal response error JSON: %v", err)
	}
	// 1. Validasi jumlah Product
	if len(decoded) != 3 {
		t.Fatalf("expected 3 products, got %d", len(decoded))
	}

	// 2. Validasi nama Product pertama
	if decoded[0].Name != "Virra Maxy" {
		t.Errorf("expected first product name %q, got %q", "Virra Maxy", decoded[0].Name)
	}

	// 3. Validasi jumlah Motif Product pertama
	if len(decoded[0].Motifs) != 2 {
		t.Fatalf("expected 2 motifs for first product, got %d", len(decoded[0].Motifs))
	}

	// 4. Validasi jumlah Variant Motif pertama
	if len(decoded[0].Motifs[0].Variants) != 3 {
		t.Fatalf("expected 3 variants for first motif, got %d", len(decoded[0].Motifs[0].Variants))
	}

	// 5. Validasi Available masing-masing ukuran (M, L, XL)
	variants := decoded[0].Motifs[0].Variants

	if variants[0].Available != 2 {
		t.Errorf("expected available M to be 2, got %d", variants[0].Available)
	}
	if variants[1].Available != 2 {
		t.Errorf("expected available L to be 2, got %d", variants[1].Available)
	}
	if variants[2].Available != 0 {
		t.Errorf("expected available XL to be 0, got %d", variants[2].Available)
	}
}

func TestPrepareProductsDoesNotMutateSource(t *testing.T) {
	source := []Product{
		{
			ID:    1,
			Name:  "Virra Maxy",
			Price: 70000,
			Motifs: []Motif{
				{
					ID:   1,
					Name: "Motif 01",
					Variants: []Variant{
						{
							ID:        1,
							Size:      "M",
							Price:     70000,
							Stock:     10,
							Reserved:  3,
							Available: 0,
						},
					},
				},
			},
		},
	}
	result, err := prepareProducts(source)
	if err != nil {
		t.Fatalf("prepareProducts failed: %v", err)
	}

	sourceVariant := source[0].Motifs[0].Variants[0]
	resultVariant := result[0].Motifs[0].Variants[0]
	if sourceVariant.Available != 0 {
		t.Errorf("expected source Available to remain 0, got %d", sourceVariant.Available)
	}
	if resultVariant.Available != 7 {
		t.Errorf("expected result Available to be 7, got %d", resultVariant.Available)
	}

	result[0].Motifs[0].Variants[0].Available = 999

	if source[0].Motifs[0].Variants[0].Available != 0 {
		t.Errorf("source was mutated! expected Available 0, got %d", source[0].Motifs[0].Variants[0].Available)
	}
}
