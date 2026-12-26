package inventory

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	"path/filepath"
	"testing"

	"github.com/kianlabs/gostock/internal/database"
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

func TestInventoryThumbnailOrientationFallsBackForInvalidMetadata(t *testing.T) {
	var source bytes.Buffer
	if err := jpeg.Encode(&source, image.NewRGBA(image.Rect(0, 0, 120, 180)), nil); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		orientation   byte
		width, height int
	}{
		{1, 120, 180},
		{6, 180, 120},
		{9, 120, 180},
	} {
		// Tag orientasi EXIF little-endian dalam segmen APP1 JPEG.
		header := []byte{0xff, 0xd8, 0xff, 0xe1, 0, 34, 'E', 'x', 'i', 'f', 0, 0,
			'I', 'I', 42, 0, 8, 0, 0, 0, 1, 0,
			0x12, 0x01, 3, 0, 1, 0, 0, 0, tc.orientation, 0, 0, 0, 0, 0, 0, 0}
		original := append(header, source.Bytes()[2:]...)
		photo, err := readPhoto(bytes.NewReader(original))
		if err != nil {
			t.Fatal(err)
		}
		cfg, err := jpeg.DecodeConfig(bytes.NewReader(photo.Thumbnail))
		if err != nil {
			t.Fatal(err)
		}
		if cfg.Width != tc.width || cfg.Height != tc.height || !bytes.Equal(photo.Original, original) {
			t.Errorf("orientation %d: preview %dx%d, want %dx%d and unmodified original", tc.orientation, cfg.Width, cfg.Height, tc.width, tc.height)
		}
	}
}

func TestFindAllSortsModelsCaseInsensitiveAZAndPreservesMotifOrder(t *testing.T) {
	db, err := database.Open(filepath.Join(t.TempDir(), "sort.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	statements := []string{
		`INSERT INTO products(id, name, price) VALUES (1, 'zara', 100000), (2, 'Aisha', 90000), (3, 'bunga', 80000), (4, 'Baju', 70000)`,
		`INSERT INTO motifs(id, product_id, name, image_url) VALUES (10, 2, 'Motif 001', ''), (11, 2, 'Motif 002', ''), (12, 2, 'Alpha', '')`,
	}
	for _, stmt := range statements {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	repo := &ProductRepository{db: db}
	products, err := repo.FindAll(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	gotNames := make([]string, 0, len(products))
	for _, p := range products {
		gotNames = append(gotNames, p.Name)
	}
	wantNames := []string{"Aisha", "Baju", "bunga", "zara"}
	if len(gotNames) != len(wantNames) {
		t.Fatalf("got %v, want %v", gotNames, wantNames)
	}
	for i := range wantNames {
		if gotNames[i] != wantNames[i] {
			t.Fatalf("index %d: got %v, want %v", i, gotNames, wantNames)
		}
	}
	gotMotifs := []int{products[0].Motifs[0].ID, products[0].Motifs[1].ID, products[0].Motifs[2].ID}
	wantMotifs := []int{10, 11, 12}
	for i := range wantMotifs {
		if gotMotifs[i] != wantMotifs[i] {
			t.Fatalf("motif order changed: got %v, want %v", gotMotifs, wantMotifs)
		}
	}
}
