package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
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
	db, err := openDatabase(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = migrateDatabase(db); err != nil {
		t.Fatal(err)
	}

	_, err = db.Exec(`
		INSERT INTO products (id, name, price)
		VALUES
			(1, 'Virra Maxy', 70000),
			(2, 'Nanda', 65000),
			(3, 'Many', 75000)
	`)
	if err != nil {
		t.Fatal(err)
	}

	_, err = db.Exec(`
		INSERT INTO motifs (id, product_id, name, image_url)
		VALUES
			(1, 1, 'Bunga', '/images/bunga.jpg'),
			(2, 1, 'Polos', '/images/polos.jpg')
	`)
	if err != nil {
		t.Fatal(err)
	}

	_, err = db.Exec(`
		INSERT INTO variants (id, motif_id, size, price, stock, reserved)
		VALUES
			(1, 1, 'M', 70000, 5, 3),
			(2, 1, 'L', 70000, 4, 2),
			(3, 1, 'XL', 70000, 3, 3)
	`)
	if err != nil {
		t.Fatal(err)
	}

	repo := NewProductRepository(db)
	router := newRouter(repo)

	req := httptest.NewRequest(http.MethodGet, "/api/products", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	contentType := rec.Header().Get("Content-Type")
	if rec.Code != http.StatusOK {
		t.Errorf("expected status %d, got %d", http.StatusOK, rec.Code)
	}
	if contentType != "application/json; charset=utf-8" {
		t.Errorf("unexpected Content-Type: %q", contentType)
	}

	var decoded []Product
	err = json.NewDecoder(rec.Body).Decode(&decoded)
	if err != nil {
		t.Fatalf("gagal response error JSON: %v", err)
	}
	if len(decoded) != 3 {
		t.Fatalf("expected 3 products, got %d", len(decoded))
	}
	if decoded[0].Name != "Virra Maxy" {
		t.Errorf("expected first product name %q, got %q", "Virra Maxy", decoded[0].Name)
	}
	if len(decoded[0].Motifs) != 2 {
		t.Fatalf("expected 2 motifs for first product, got %d", len(decoded[0].Motifs))
	}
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

func TestCreateProductHandler(t *testing.T) {
	db, err := openDatabase(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	if err = migrateDatabase(db); err != nil {
		t.Fatal(err)
	}

	repo := NewProductRepository(db)
	router := newRouter(repo)

	body := strings.NewReader(`{
	"name": "Nanda Maxy",
	"price": 65000
	}`)

	req := httptest.NewRequest(http.MethodPost, "/api/products", body)
	req.Header.Set("Content-Type", "application/json")

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusCreated {
		t.Fatalf("expected status %d, got %d", http.StatusCreated, rec.Code)
	}
	var created Product

	err = json.NewDecoder(rec.Body).Decode(&created)
	if err != nil {
		t.Fatal(err)
	}
	if created.Name != "Nanda Maxy" {
		t.Errorf("expected name %q, got %q", "Nanda Maxy", created.Name)
	}
	if created.Price != 65000 {
		t.Errorf("expected price %d, got %d", 65000, created.Price)
	}
	if created.ID <= 0 {
		t.Errorf("expected positive product ID, got %d", created.ID)
	}

	if created.Motifs == nil {
		t.Errorf("expected motifs to be an empty slice, got nil")
	}

	if len(created.Motifs) != 0 {
		t.Errorf("expected 0 motifs, got %d", len(created.Motifs))
	}
	var storedName string
	var storedPrice int

	err = db.QueryRow(
		"SELECT name, price FROM products WHERE ID = ?",
		created.ID,
	).Scan(&storedName, &storedPrice)
	if err != nil {
		t.Fatalf("failed to fetch created product: %v", err)
	}

	if storedName != "Nanda Maxy" {
		t.Errorf("expected stored name %q, got %q", "Nanda Maxy", storedName)
	}

	if storedPrice != 65000 {
		t.Errorf("expepcted stored price %d, got %d", 65000, storedPrice)
	}
}

func TestCreateProductHandlerRejectsMultipleJSONDocuments(t *testing.T) {
	db, err := openDatabase(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	if err = migrateDatabase(db); err != nil {
		t.Fatal(err)
	}

	repo := NewProductRepository(db)
	router := newRouter(repo)

	body := strings.NewReader(`
    {"name": "Nanda Maxy", "price": 65000}
    {"name": "Virra Maxy", "price": 70000}
	`)

	req := httptest.NewRequest(http.MethodPost, "/api/products", body)
	req.Header.Set("Content-Type", "application/json")

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected status %d, got %d", http.StatusBadRequest, rec.Code)
	}

	var count int
	err = db.QueryRow("SELECT COUNT(*) FROM products").Scan(&count)
	if err != nil {
		t.Fatalf("failed to count products: %v", err)
	}
	if count != 0 {
		t.Errorf("expected %d products, got %d", 0, count)
	}
}

// A busy catalog has about 10 models, 50 motifs per model and four sizes per motif.
func BenchmarkProductCatalog(b *testing.B) {
	db, err := openDatabase(filepath.Join(b.TempDir(), "catalog.db"))
	if err != nil {
		b.Fatal(err)
	}
	defer db.Close()
	if err := migrateDatabase(db); err != nil {
		b.Fatal(err)
	}
	_, err = db.Exec(`
		WITH RECURSIVE models(id) AS (VALUES(1) UNION ALL SELECT id + 1 FROM models WHERE id < 10)
		INSERT INTO products (id, name, price) SELECT id, 'Model ' || id, 70000 FROM models;
		WITH RECURSIVE motifs_per_model(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM motifs_per_model WHERE n < 50)
		INSERT INTO motifs (product_id, name, image_url)
			SELECT id, 'Motif ' || n, '' FROM products CROSS JOIN motifs_per_model;
		WITH sizes(size) AS (VALUES ('S'), ('M'), ('L'), ('XL'))
		INSERT INTO variants (motif_id, size, price, stock, reserved)
			SELECT id, size, 70000, 5, 2 FROM motifs CROSS JOIN sizes;`)
	if err != nil {
		b.Fatal(err)
	}
	router := newRouter(NewProductRepository(db))
	b.ReportAllocs()
	for b.Loop() {
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/products", nil))
		if response.Code != http.StatusOK {
			b.Fatal(response.Body)
		}
	}
}
