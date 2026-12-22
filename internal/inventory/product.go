package inventory

import (
	"errors"
	"log"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/kianlabs/gostock/internal/httpapi"
)

type Product struct {
	ID       int     `json:"id"`
	Name     string  `json:"name"`
	Price    int     `json:"price"`
	ImageURL string  `json:"image_url,omitempty"`
	Motifs   []Motif `json:"motifs"`
}

type Variant struct {
	ID               int    `json:"id"`
	Size             string `json:"size"`
	Price            int    `json:"price"`
	Stock            int    `json:"stock"`
	Reserved         int    `json:"reserved"`
	Available        int    `json:"available"`
	UsesDefaultPrice bool   `json:"uses_default_price"`
}

type Motif struct {
	ID           int       `json:"id"`
	Name         string    `json:"name"`
	ImageURL     string    `json:"image_url"`
	ThumbnailURL string    `json:"thumbnail_url,omitempty"`
	Variants     []Variant `json:"variants"`
}

type CreateProductRequest struct {
	Expected      *catalogSnapshot `json:"expected,omitempty"`
	Name          string           `json:"name"`
	Price         int              `json:"price"`
	InitialMotifs []MotifInput     `json:"initial_motifs,omitempty"`
	InitialMotif  *MotifInput      `json:"initial_motif,omitempty"`
}

// Pertahankan format satu motif lama beserta fingerprint idempotensinya.
func (input CreateProductRequest) motifs() []MotifInput {
	if input.InitialMotif != nil {
		return []MotifInput{*input.InitialMotif}
	}
	return input.InitialMotifs
}

func productHandler(repo *ProductRepository) gin.HandlerFunc {
	return func(c *gin.Context) {
		products, err := repo.FindAll(c.Request.Context())
		if err != nil {
			log.Printf("failed to fetch products: %v", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Terjadi galat server."})
			return
		}
		prepared, err := prepareProducts(products)
		if err != nil {
			log.Printf("failed to prepare products: %v", err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Terjadi galat server."})
			return
		}
		c.JSON(http.StatusOK, prepared)
	}
}

func createProductHandler(repo *ProductRepository) gin.HandlerFunc {
	return func(c *gin.Context) {
		req, photos, err := readProductForm(c)
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		op, err := requestOperation(c, "products:create", req, photos)
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		product, err := repo.CreateProduct(c.Request.Context(), req, photos, op)
		if err != nil {
			httpapi.WriteError(c, err)
			return
		}
		c.JSON(http.StatusCreated, product)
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
