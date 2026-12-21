package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

func TestInventoryFirstMotifSharesModelPhotoAndReplaysExactlyOnce(t *testing.T) {
	f := newInventoryFixture(t)
	const body = `{"name":"Dahlia Maxy Jumbo","price":71000,
		"initial_motif":{"name":"Bunga","variants":[{"size":"jumbo","stock":1}]}}`
	const path = "/api/products"
	photo := testInventoryPoster(t, 60)
	first := f.multipart(http.MethodPost, path, body, "first", photo)
	requireInventoryStatus(t, first, http.StatusCreated)
	model := decodeInventoryResponse[Product](t, first)
	if len(model.Motifs) != 1 || len(model.Motifs[0].Variants) != 1 {
		t.Fatalf("missing initial inventory: %+v", model)
	}
	motif := model.Motifs[0]
	if motif.Name != "Bunga" || motif.ImageURL == "" || motif.ThumbnailURL != model.ImageURL {
		t.Fatalf("initial motif does not share the uploaded poster: %+v", model)
	}
	v := motif.Variants[0]
	if v.Size != "Jumbo" || v.Price != model.Price || !v.UsesDefaultPrice || v.Stock != 1 || v.Available != 1 || v.Reserved != 0 {
		t.Fatalf("incorrect initial variant: %+v", v)
	}
	replayed := f.multipart(http.MethodPost, path, body, "first", photo)
	requireInventoryStatus(t, replayed, http.StatusCreated)
	if replayed.Body.String() != first.Body.String() {
		t.Fatalf("retry returned a different product: %s", replayed.Body)
	}
	requireInventoryStatus(t, f.multipart(http.MethodPost, path, body, "first", testInventoryPoster(t, 170)), http.StatusConflict)
	requireInventoryStatus(t, f.multipart(http.MethodPost, path, strings.Replace(body, `"stock":1`, `"stock":2`, 1), "first", photo), http.StatusConflict)
	for _, table := range []string{"products", "motifs", "variants", "inventory_photos", "inventory_requests"} {
		f.count("SELECT COUNT(*) FROM "+table, 1)
	}
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason='stok_awal' AND physical_before=0 AND physical_after=1", 1)
	f.count("SELECT COUNT(*) FROM pragma_foreign_key_check", 0)
}

func TestInventoryFirstMotifRollsBackModelPhotoAndStockOnFailure(t *testing.T) {
	f := newInventoryFixture(t)
	const body = `{"name":"Dahlia","price":71000,
		"initial_motif":{"variants":[{"size":"M","stock":2},{"size":"L","stock":1,"price":80000}]}}`
	const path = "/api/products"
	photo := testInventoryPoster(t, 52)
	for _, invalid := range []string{
		strings.Replace(body, `"stock":1,`, "", 1),
		strings.Replace(body, `"size":"L"`, `"size":"m"`, 1),
		strings.Replace(body, `"size":"L"`, `"size":"all size"`, 1),
		strings.NewReplacer(`"stock":2`, `"stock":0`, `"stock":1`, `"stock":0`).Replace(body),
	} {
		requireInventoryStatus(t, f.json(http.MethodPost, path, invalid, "draft"), http.StatusBadRequest)
	}
	if _, err := f.db.Exec(`CREATE TRIGGER reject_second BEFORE INSERT ON stock_movements
		WHEN NEW.size = 'L' BEGIN SELECT RAISE(ABORT, 'movement failure'); END`); err != nil {
		t.Fatal(err)
	}
	requireInventoryStatus(t, f.multipart(http.MethodPost, path, body, "draft", photo), http.StatusInternalServerError)
	for _, table := range []string{"products", "motifs", "variants", "inventory_photos", "inventory_requests", "stock_movements"} {
		f.count("SELECT COUNT(*) FROM "+table, 0)
	}
	saved := f.json(http.MethodPost, path, strings.Replace(body, `"stock":1`, `"stock":0`, 1), "draft")
	requireInventoryStatus(t, saved, http.StatusCreated)
	model := decodeInventoryResponse[Product](t, saved)
	sizes := model.Motifs[0].Variants
	if len(sizes) != 2 || sizes[1].Stock != 0 || sizes[1].Price != 80000 || sizes[1].UsesDefaultPrice {
		t.Fatalf("incorrect sizes or override: %+v", sizes)
	}
	f.count("SELECT COUNT(*) FROM stock_movements", 1)
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("%s/%d", path, model.ID), body, ""), http.StatusBadRequest)
}

func TestInventoryModelPosterReuseRequiresCurrentSelection(t *testing.T) {
	f := newInventoryFixture(t)
	const body = `{"name":"Dahlia","price":71000,"initial_motif":null}`
	poster := testInventoryPoster(t, 42)
	first := f.multipart(http.MethodPost, "/api/products", body, "model", poster)
	requireInventoryStatus(t, first, http.StatusCreated)
	model := decodeInventoryResponse[Product](t, first)
	if model.ImageURL == "" || len(model.Motifs) != 0 {
		t.Fatalf("expected only the model and its poster: %+v", model)
	}
	modelPath := fmt.Sprintf("/api/products/%d", model.ID)
	path := modelPath + "/motifs"
	input := fmt.Sprintf(`[{"model_photo_url":%q,"variants":[{"size":"All Size","stock":1}]}]`, model.ImageURL)
	requireInventoryStatus(t, f.multipart(http.MethodPost, path, input, "", poster), http.StatusBadRequest)
	requireInventoryStatus(t, f.json(http.MethodPost, path+"/preview", input, ""), http.StatusOK)
	requireInventoryStatus(t, f.json(http.MethodPost, path, input, "motif"), http.StatusCreated)
	requireInventoryStatus(t, f.multipart(http.MethodPatch, modelPath, body, "", testInventoryPoster(t, 150)), http.StatusNoContent)
	requireInventoryStatus(t, f.json(http.MethodPost, path+"/preview", input, ""), http.StatusConflict)
	requireInventoryStatus(t, f.json(http.MethodPost, path, input, "new"), http.StatusConflict)
	requireInventoryStatus(t, f.json(http.MethodPost, path, input, "motif"), http.StatusCreated)
	f.createMotif(modelPath, `[{"size":"S","stock":2}]`)
	current := f.model(modelPath)
	if len(current.Motifs) != 2 || current.Motifs[0].ThumbnailURL != model.ImageURL || current.Motifs[1].ImageURL != "" {
		t.Fatalf("poster reused without explicit selection or changed retroactively: %+v", current)
	}
	requireInventoryStatus(t, f.json(http.MethodGet, current.Motifs[0].ImageURL, "", ""), http.StatusOK)
	f.count("SELECT COUNT(*) FROM inventory_photos", 2)
	f.count("SELECT COUNT(*) FROM stock_movements", 2)
}
