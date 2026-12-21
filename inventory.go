package main

import (
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"
)

type inventoryInputError string

func (e inventoryInputError) Error() string { return string(e) }

var errInventoryConflict = errors.New("stok atau katalog telah berubah")

const (
	maxInventoryValue   = 2_000_000_000
	maxMotifsPerBatch   = 24
	maxVariantsPerMotif = 24
)

type catalogSnapshot struct {
	Name     string `json:"name"`
	Price    int    `json:"price"`
	ImageURL string `json:"image_url"`
}

type variantSnapshot struct {
	Size             string `json:"size"`
	Price            int    `json:"price"`
	UsesDefaultPrice bool   `json:"uses_default_price"`
	Stock            *int   `json:"stock,omitempty"`
}

type VariantInput struct {
	Expected *variantSnapshot `json:"expected,omitempty"`
	Size     string           `json:"size"`
	Price    *int             `json:"price"`
	Stock    *int             `json:"stock"`
}

type MotifInput struct {
	Name          string         `json:"name"`
	Variants      []VariantInput `json:"variants"`
	ModelPhotoURL string         `json:"model_photo_url,omitempty"`
}

type StockChange struct {
	ExpectedSize string `json:"expected_size,omitempty"`
	VariantID    int    `json:"variant_id"`
	Quantity     *int   `json:"quantity"`
	Expected     *int   `json:"expected_physical"`
}

type StockRequest struct {
	Reason  string        `json:"reason"`
	Changes []StockChange `json:"changes"`
}

type StockMovement struct {
	OrderID        *int   `json:"order_id,omitempty"`
	ID             int    `json:"id"`
	VariantID      int    `json:"variant_id"`
	Size           string `json:"size"`
	Reason         string `json:"reason"`
	PhysicalBefore int    `json:"physical_before"`
	PhysicalAfter  int    `json:"physical_after"`
	ReservedBefore int    `json:"reserved_before"`
	ReservedAfter  int    `json:"reserved_after"`
	CreatedAt      string `json:"created_at"`
}

func inventoryName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if utf8.RuneCountInString(name) > 120 {
		return "", inventoryInputError("Nama maksimal 120 karakter.")
	}
	return name, nil
}

func normalizeVariant(input VariantInput) (VariantInput, error) {
	input.Size = strings.Join(strings.Fields(input.Size), " ")
	switch strings.ToLower(input.Size) {
	case "s", "m", "l", "xl", "xxl", "xs":
		input.Size = strings.ToUpper(input.Size)
	case "all size":
		input.Size = "All Size"
	case "jumbo":
		input.Size = "Jumbo"
	}
	if input.Size == "" || utf8.RuneCountInString(input.Size) > 40 {
		return input, inventoryInputError("Ukuran wajib diisi, maksimal 40 karakter.")
	}
	if input.Price != nil && (*input.Price < 0 || *input.Price > maxInventoryValue) {
		return input, inventoryInputError("Harga ukuran harus berupa Rupiah bulat yang valid.")
	}
	if input.Stock != nil && (*input.Stock < 0 || *input.Stock > maxInventoryValue) {
		return input, inventoryInputError("Stok fisik harus berupa bilangan bulat nonnegatif.")
	}
	return input, nil
}

func validateSizes(sizes []string) error {
	seen := make(map[string]bool, len(sizes))
	for _, size := range sizes {
		key := strings.ToLower(strings.Join(strings.Fields(size), " "))
		if seen[key] {
			return inventoryInputError("Ukuran duplikat: " + size)
		}
		seen[key] = true
	}
	if seen["all size"] && len(sizes) > 1 {
		return inventoryInputError("All Size harus menjadi satu-satunya ukuran pada motif.")
	}
	if len(sizes) > maxVariantsPerMotif {
		return inventoryInputError("Maksimal 24 ukuran per motif.")
	}
	return nil
}

func validateMotif(input MotifInput) (MotifInput, error) {
	name, err := inventoryName(input.Name)
	if err != nil {
		return input, err
	}
	result := MotifInput{Name: name, ModelPhotoURL: input.ModelPhotoURL, Variants: make([]VariantInput, 0, len(input.Variants))}
	sizes := make([]string, 0, len(input.Variants))
	hasStock := false
	for _, entry := range input.Variants {
		variant, err := normalizeVariant(entry)
		if err != nil {
			return input, err
		}
		if variant.Stock == nil {
			return input, inventoryInputError(fmt.Sprintf("Isi stok fisik ukuran %s.", variant.Size))
		}
		hasStock = hasStock || *variant.Stock > 0
		sizes = append(sizes, variant.Size)
		result.Variants = append(result.Variants, variant)
	}
	if !hasStock {
		return input, inventoryInputError("Motif baru memerlukan minimal 1 pcs stok fisik.")
	}
	return result, validateSizes(sizes)
}
