package server

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/database"
	"github.com/kianlabs/gostock/internal/inventory"
	"github.com/kianlabs/gostock/internal/orders"
)

type inventoryFixture struct {
	t      *testing.T
	db     *sql.DB
	router http.Handler
}

func openInventoryFixture(t *testing.T, path string) inventoryFixture {
	t.Helper()
	db, err := database.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	if err := database.Migrate(db); err != nil {
		t.Fatal(err)
	}
	return inventoryFixture{t: t, db: db, router: newRouter(db)}
}

func newInventoryFixture(t *testing.T) inventoryFixture {
	t.Helper()
	return openInventoryFixture(t, filepath.Join(t.TempDir(), "inventory.db"))
}

func sendInventoryRequest(router http.Handler, method, path, contentType, key string, body io.Reader) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, path, body)
	if contentType != "" {
		request.Header.Set("Content-Type", contentType)
	}
	if key != "" {
		request.Header.Set("Idempotency-Key", key)
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	return response
}

func (f inventoryFixture) json(method, path, body, key string) *httptest.ResponseRecorder {
	f.t.Helper()
	return sendInventoryRequest(f.router, method, path, "application/json", key, strings.NewReader(body))
}

func (f inventoryFixture) multipart(method, path, data, key string, photos ...[]byte) *httptest.ResponseRecorder {
	f.t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="data"; filename="blob"`},
		"Content-Type":        {"application/json"},
	})
	if err != nil {
		f.t.Fatal(err)
	}
	if _, err := part.Write([]byte(data)); err != nil {
		f.t.Fatal(err)
	}
	for i, photo := range photos {
		part, err := writer.CreateFormFile(fmt.Sprintf("photo_%d", i), "../../promo.png")
		if err != nil {
			f.t.Fatal(err)
		}
		if _, err := part.Write(photo); err != nil {
			f.t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		f.t.Fatal(err)
	}
	return sendInventoryRequest(f.router, method, path, writer.FormDataContentType(), key, &body)
}

func requireInventoryStatus(t *testing.T, response *httptest.ResponseRecorder, expected ...int) {
	t.Helper()
	for _, status := range expected {
		if response.Code == status {
			return
		}
	}
	t.Fatalf("status = %d, want %v, body = %s", response.Code, expected, response.Body)
}

func decodeInventoryResponse[T any](t *testing.T, response *httptest.ResponseRecorder) T {
	t.Helper()
	var value T
	if err := json.Unmarshal(response.Body.Bytes(), &value); err != nil {
		t.Fatalf("decode response %s: %v", response.Body, err)
	}
	return value
}

func (f inventoryFixture) createModel() string {
	f.t.Helper()
	response := f.json(http.MethodPost, "/api/products", `{"name":"Model uji","price":71000}`, "")
	requireInventoryStatus(f.t, response, http.StatusCreated)
	product := decodeInventoryResponse[inventory.Product](f.t, response)
	if product.ID <= 0 || product.Name != "Model uji" || product.Price != 71000 {
		f.t.Fatalf("unexpected created model: %+v", product)
	}
	return fmt.Sprintf("/api/products/%d", product.ID)
}

func (f inventoryFixture) model(path string) inventory.Product {
	f.t.Helper()
	response := f.json(http.MethodGet, path, "", "")
	requireInventoryStatus(f.t, response, http.StatusOK)
	return decodeInventoryResponse[inventory.Product](f.t, response)
}

func (f inventoryFixture) createMotif(modelPath, variants string) inventory.Motif {
	f.t.Helper()
	body := `[{"name":"","variants":` + variants + `}]`
	response := f.multipart(http.MethodPost, modelPath+"/motifs", body, "")
	requireInventoryStatus(f.t, response, http.StatusCreated)
	product := f.model(modelPath)
	return product.Motifs[len(product.Motifs)-1]
}

func (f inventoryFixture) count(query string, want int) {
	f.t.Helper()
	var got int
	if err := f.db.QueryRow(query).Scan(&got); err != nil {
		f.t.Fatalf("count %q: %v", query, err)
	}
	if got != want {
		f.t.Fatalf("count %q = %d, want %d", query, got, want)
	}
}

func testInventoryPoster(t *testing.T, blue uint8) []byte {
	t.Helper()
	poster := image.NewRGBA(image.Rect(0, 0, 600, 1000))
	poster.Set(10, 12, color.RGBA{R: 125, B: blue, A: 255})
	var output bytes.Buffer
	if err := png.Encode(&output, poster); err != nil {
		t.Fatal(err)
	}
	return output.Bytes()
}

func TestInventoryModelMotifAndVariantLifecycle(t *testing.T) {
	f := newInventoryFixture(t)
	modelPath := f.createModel()
	motif := f.createMotif(modelPath, `[
		{"size":" m ","price":null,"stock":4},
		{"size":"Jumbo","price":95000,"stock":0}
	]`)
	if motif.Name == "" || len(motif.Variants) != 2 {
		t.Fatalf("unexpected motif: %+v", motif)
	}
	if v := motif.Variants[0]; v.Size != "M" || v.Price != 71000 || !v.UsesDefaultPrice ||
		v.Stock != 4 || v.Reserved != 0 || v.Available != 4 {
		t.Fatalf("unexpected inherited variant: %+v", v)
	}

	response := f.json(http.MethodPatch, modelPath, `{"name":"Model diperbarui","price":76000}`, "")
	requireInventoryStatus(t, response, http.StatusOK, http.StatusNoContent)
	model := f.model(modelPath)
	if model.Name != "Model diperbarui" || model.Price != 76000 ||
		model.Motifs[0].Variants[0].Price != 76000 || model.Motifs[0].Variants[1].Price != 95000 {
		t.Fatalf("new model price did not flow through correctly: %+v", model)
	}

	motifPath := fmt.Sprintf("%s/motifs/%d", modelPath, motif.ID)
	response = f.multipart(http.MethodPatch, motifPath, `{"name":"Bunga Merah"}`, "", testInventoryPoster(t, 60))
	requireInventoryStatus(t, response, http.StatusOK, http.StatusNoContent)
	detailResponse := f.json(http.MethodGet, motifPath, "", "")
	requireInventoryStatus(t, detailResponse, http.StatusOK)
	if name := f.model(modelPath).Motifs[0].Name; name != "Bunga Merah" {
		t.Fatalf("motif name = %q", name)
	}

	variantsPath := motifPath + "/variants"
	response = f.json(http.MethodPost, variantsPath, `{"size":"Anak 5–6","price":80000,"stock":0}`, "")
	requireInventoryStatus(t, response, http.StatusCreated)
	custom := f.model(modelPath).Motifs[0].Variants[2]
	if custom.Size != "Anak 5–6" || custom.Price != 80000 || custom.UsesDefaultPrice {
		t.Fatalf("unexpected custom size: %+v", custom)
	}
	variantPath := fmt.Sprintf("%s/%d", variantsPath, custom.ID)
	response = f.json(http.MethodPatch, variantPath, `{"size":"Anak 6–7","price":null}`, "")
	requireInventoryStatus(t, response, http.StatusOK, http.StatusNoContent)
	custom = f.model(modelPath).Motifs[0].Variants[2]
	if custom.Size != "Anak 6–7" || custom.Price != 76000 || !custom.UsesDefaultPrice {
		t.Fatalf("variant edit did not persist: %+v", custom)
	}
	requireInventoryStatus(t, f.json(http.MethodDelete, variantPath, "", ""), http.StatusNoContent, http.StatusOK)
	if len(f.model(modelPath).Motifs[0].Variants) != 2 {
		t.Fatal("unused size was not removed")
	}

	requireInventoryStatus(t, f.json(http.MethodDelete, modelPath, "", ""), http.StatusConflict, http.StatusBadRequest)
	requireInventoryStatus(t, f.json(http.MethodDelete, motifPath, "", ""), http.StatusConflict, http.StatusBadRequest)
	active := motif.Variants[0]
	f.adjustStock(modelPath, active.ID, "koreksi", 0, active.Stock)
	historicalSizePath := fmt.Sprintf("%s/%d", variantsPath, active.ID)
	requireInventoryStatus(t, f.json(http.MethodDelete, historicalSizePath, "", ""), http.StatusConflict, http.StatusBadRequest)

	requireInventoryStatus(t, f.json(http.MethodDelete, motifPath, "", ""), http.StatusNoContent, http.StatusOK)
	requireInventoryStatus(t, f.json(http.MethodGet, motifPath, "", ""), http.StatusNotFound)
	requireInventoryStatus(t, f.json(http.MethodDelete, modelPath, "", ""), http.StatusNoContent, http.StatusOK)
	requireInventoryStatus(t, f.json(http.MethodGet, modelPath, "", ""), http.StatusNotFound)
	response = f.json(http.MethodGet, "/api/products", "", "")
	requireInventoryStatus(t, response, http.StatusOK)
	if got := decodeInventoryResponse[[]inventory.Product](t, response); len(got) != 0 {
		t.Fatalf("archived model appeared in catalog: %+v", got)
	}
	f.count("SELECT COUNT(*) FROM products WHERE archived_at IS NOT NULL", 1)
	f.count("SELECT COUNT(*) FROM motifs WHERE archived_at IS NOT NULL", 1)
	f.count("SELECT COUNT(*) FROM stock_movements WHERE physical_after = 0 AND physical_before = 4", 1)
}

func (f inventoryFixture) adjustStock(modelPath string, variantID int, reason string, quantity, expected int) {
	f.t.Helper()
	body := fmt.Sprintf(`{"reason":%q,"changes":[{"variant_id":%d,"quantity":%d,"expected_physical":%d}]}`,
		reason, variantID, quantity, expected)
	requireInventoryStatus(f.t, f.json(http.MethodPost, modelPath+"/stock", body, ""), http.StatusOK)
}

func TestInventoryValidationAndBulkAtomicity(t *testing.T) {
	f := newInventoryFixture(t)
	modelPath := f.createModel()
	path := modelPath + "/motifs"
	valid := `{"name":"","variants":[{"size":"All Size","price":null,"stock":2}]}`
	photo := testInventoryPoster(t, 22)
	invalidVariants := map[string]string{
		"duplicate":        `[{"size":"Kids 2","stock":1},{"size":"  kids   2 ","stock":0}]`,
		"exclusive":        `[{"size":"all size","stock":1},{"size":"XL","stock":2}]`,
		"no stock":         `[{"size":"L","stock":0}]`,
		"missing stock":    `[{"size":"L","stock":3},{"size":"XL"}]`,
		"negative":         `[{"size":"L","stock":3},{"size":"XL","stock":-1}]`,
		"fractional price": `[{"size":"XL","stock":1,"price":12000.5}]`,
	}
	for name, variants := range invalidVariants {
		t.Run(name, func(t *testing.T) {
			body := `[` + valid + `,{"name":"Baris tidak valid","variants":` + variants + `}]`
			requireInventoryStatus(t, f.json(http.MethodPost, path+"/preview", body, ""), http.StatusBadRequest, http.StatusUnprocessableEntity)
			requireInventoryStatus(t, f.multipart(http.MethodPost, path, body, "", photo, photo), http.StatusBadRequest, http.StatusUnprocessableEntity)
		})
	}
	f.count("SELECT COUNT(*) FROM motifs", 0)
	f.count("SELECT COUNT(*) FROM inventory_photos", 0)

	// Gagalkan insert kedua setelah motif pertama mencatat varian dan histori.
	if _, err := f.db.Exec(`
		CREATE TRIGGER test_reject_second_motif BEFORE INSERT ON motifs
		WHEN NEW.name = 'Gagal di SQLite' BEGIN
			SELECT RAISE(ABORT, 'test database failure');
		END`); err != nil {
		t.Fatal(err)
	}
	second := `{"name":"Gagal di SQLite","variants":[{"size":"S","stock":3},{"size":"XL","stock":0,"price":80000}]}`
	requireInventoryStatus(t, f.multipart(http.MethodPost, path, `[`+valid+`,`+second+`]`, "failed-batch", photo, photo), http.StatusInternalServerError)
	for _, table := range []string{"motifs", "variants", "inventory_photos", "stock_movements", "inventory_requests"} {
		f.count("SELECT COUNT(*) FROM "+table, 0)
	}

	body := `[` + valid + `,` + strings.Replace(second, "Gagal di SQLite", "", 1) + `]`
	requireInventoryStatus(t, f.json(http.MethodPost, path+"/preview", body, ""), http.StatusOK, http.StatusNoContent)
	f.count("SELECT COUNT(*) FROM motifs", 0)
	first := f.multipart(http.MethodPost, path, body, "same-batch", photo, photo)
	requireInventoryStatus(t, first, http.StatusCreated)
	replay := f.multipart(http.MethodPost, path, body, "same-batch", photo, photo)
	requireInventoryStatus(t, replay, http.StatusCreated, http.StatusOK)
	requireInventoryStatus(t, f.multipart(http.MethodPost, path, "["+valid+"]", "same-batch", photo), http.StatusConflict)
	model := f.model(modelPath)
	if len(model.Motifs) != 2 || model.Motifs[0].Name == model.Motifs[1].Name ||
		len(model.Motifs[0].Variants) != 1 || len(model.Motifs[1].Variants) != 2 {
		t.Fatalf("unexpected result of mixed-size bulk input and replay: %+v", model)
	}
	f.count("SELECT COUNT(*) FROM stock_movements WHERE physical_before = 0 AND physical_after IN (2, 3)", 2)
}

func TestInventoryDoesNotReuseDeletedVariantIDs(t *testing.T) {
	f := newInventoryFixture(t)
	modelPath := f.createModel()
	motif := f.createMotif(modelPath, `[{"size":"M","stock":2}]`)
	variantsPath := fmt.Sprintf("%s/motifs/%d/variants", modelPath, motif.ID)
	oldResponse := f.json(http.MethodPost, variantsPath, `{"size":"XL","stock":0}`, "")
	requireInventoryStatus(t, oldResponse, http.StatusCreated)
	old := decodeInventoryResponse[inventory.Variant](t, oldResponse)
	requireInventoryStatus(t, f.json(http.MethodDelete, fmt.Sprintf("%s/%d", variantsPath, old.ID), "", ""), http.StatusNoContent)
	newResponse := f.json(http.MethodPost, variantsPath, `{"size":"Jumbo","stock":0}`, "")
	requireInventoryStatus(t, newResponse, http.StatusCreated)
	replacement := decodeInventoryResponse[inventory.Variant](t, newResponse)
	if replacement.ID <= old.ID {
		t.Fatalf("replacement id %d must be greater than removed id %d", replacement.ID, old.ID)
	}
	stale := fmt.Sprintf(`{"reason":"barang_masuk","changes":[{"variant_id":%d,"quantity":1}]}`, old.ID)
	requireInventoryStatus(t, f.json(http.MethodPost, modelPath+"/stock", stale, ""), http.StatusNotFound)
	staleWithSize := strings.Replace(stale, `"quantity":1`, `"quantity":1,"expected_size":"XL"`, 1)
	requireInventoryStatus(t, f.json(http.MethodPost, modelPath+"/stock", staleWithSize, ""), http.StatusConflict)
	if variant := f.model(modelPath).Motifs[0].Variants[1]; variant.Stock != 0 {
		t.Fatalf("stale mutation changed replacement variant: %+v", variant)
	}
}

func TestInventoryStockConsistencyAndHistory(t *testing.T) {
	f := newInventoryFixture(t)
	modelPath := f.createModel()
	motif := f.createMotif(modelPath, `[{"size":"S","stock":5},{"size":"L","stock":9}]`)
	first, second := motif.Variants[0].ID, motif.Variants[1].ID
	if _, err := f.db.Exec("UPDATE variants SET reserved = 3 WHERE id = ?", first); err != nil {
		t.Fatal(err)
	}

	stockPath := modelPath + "/stock"
	invalid := fmt.Sprintf(`{"reason":"koreksi","changes":[
		{"variant_id":%d,"quantity":8,"expected_physical":9},
		{"variant_id":%d,"quantity":2,"expected_physical":5}
	]}`, second, first)
	requireInventoryStatus(t, f.json(http.MethodPost, stockPath, invalid, ""), http.StatusBadRequest, http.StatusConflict, http.StatusUnprocessableEntity)
	stock := f.model(modelPath).Motifs[0].Variants
	if stock[0].Stock != 5 || stock[1].Stock != 9 {
		t.Fatalf("failed correction changed physical quantities: %+v", stock)
	}
	f.count("SELECT COUNT(*) FROM stock_movements WHERE physical_before != 0", 0)

	restock := fmt.Sprintf(`{"reason":"barang_masuk","changes":[{"variant_id":%d,"quantity":4},{"variant_id":%d,"quantity":2}]}`, first, second)
	requireInventoryStatus(t, f.json(http.MethodPost, stockPath, restock, "incoming-load"), http.StatusOK)
	requireInventoryStatus(t, f.json(http.MethodPost, stockPath, restock, "incoming-load"), http.StatusOK)
	stale := fmt.Sprintf(`{"reason":"koreksi","changes":[{"variant_id":%d,"quantity":4,"expected_physical":5}]}`, first)
	requireInventoryStatus(t, f.json(http.MethodPost, stockPath, stale, ""), http.StatusConflict)

	f.adjustStock(modelPath, first, "rusak", 6, 9)
	stock = f.model(modelPath).Motifs[0].Variants
	if stock[0].Stock != 6 || stock[0].Reserved != 3 || stock[0].Available != 3 || stock[1].Stock != 11 {
		t.Fatalf("unexpected quantities after restock and correction: %+v", stock)
	}
	historyPath := fmt.Sprintf("%s/motifs/%d/history", modelPath, motif.ID)
	historyResponse := f.json(http.MethodGet, historyPath, "", "")
	requireInventoryStatus(t, historyResponse, http.StatusOK)
	history := decodeInventoryResponse[struct{ Movements []inventory.StockMovement }](t, historyResponse).Movements
	if len(history) < 3 {
		t.Fatalf("missing movements: %+v", history)
	}
	latest := history[0]
	if latest.VariantID != first || latest.Size != "S" || latest.Reason != "rusak" ||
		latest.PhysicalBefore != 9 || latest.PhysicalAfter != 6 || latest.ReservedBefore != 3 ||
		latest.ReservedAfter != 3 || latest.CreatedAt == "" {
		t.Fatalf("incorrect correction movement: %+v", latest)
	}
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason = 'barang_masuk' AND physical_before != 0", 2)
}

func TestInventoryConcurrentStockMutations(t *testing.T) {
	f := newInventoryFixture(t)
	modelPath := f.createModel()
	motif := f.createMotif(modelPath, `[{"size":"All Size","stock":2}]`)
	variantID := motif.Variants[0].ID
	stockPath := modelPath + "/stock"
	const workers = 12
	results := make(chan *httptest.ResponseRecorder, workers)
	start := make(chan struct{})
	var work sync.WaitGroup
	for worker := range workers {
		work.Go(func() {
			<-start
			key := fmt.Sprintf("warehouse-%d", worker)
			body := fmt.Sprintf(`{"reason":"barang_masuk","changes":[{"variant_id":%d,"quantity":1}]}`, variantID)
			results <- sendInventoryRequest(f.router, http.MethodPost, stockPath, "application/json", key, strings.NewReader(body))
		})
	}
	close(start)
	work.Wait()
	close(results)
	for response := range results {
		requireInventoryStatus(t, response, http.StatusOK)
	}
	if variant := f.model(modelPath).Motifs[0].Variants[0]; variant.Stock != workers+2 || variant.Available != workers+2 {
		t.Fatalf("concurrent updates lost stock: %+v", variant)
	}
	rows, err := f.db.Query("SELECT physical_before, physical_after FROM stock_movements WHERE reason = 'barang_masuk' AND physical_before != 0 ORDER BY id")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	expected := 2
	for rows.Next() {
		var before, after int
		if err := rows.Scan(&before, &after); err != nil {
			t.Fatal(err)
		}
		if before != expected || after != expected+1 {
			t.Fatalf("movement broke sequence at %d: %d → %d", expected, before, after)
		}
		expected = after
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if expected != workers+2 {
		t.Fatalf("movement sequence ended at %d", expected)
	}
}

func TestInventoryCorrectionRequiresAnExplicitQuantity(t *testing.T) {
	f := newInventoryFixture(t)
	modelPath := f.createModel()
	motif := f.createMotif(modelPath, `[{"size":"All Size","stock":7}]`)
	variantID := motif.Variants[0].ID
	for _, quantity := range []string{"", `,"quantity":null`} {
		body := fmt.Sprintf(`{"reason":"koreksi","changes":[{"variant_id":%d,"expected_physical":7%s}]}`, variantID, quantity)
		response := f.json(http.MethodPost, modelPath+"/stock", body, "")
		requireInventoryStatus(t, response, http.StatusBadRequest, http.StatusUnprocessableEntity)
	}
	if stock := f.model(modelPath).Motifs[0].Variants[0].Stock; stock != 7 {
		t.Fatalf("missing quantity altered physical stock: %d", stock)
	}
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason = 'koreksi'", 0)
}

func TestInventoryHistoryCursorAndArchivedRecords(t *testing.T) {
	f := newInventoryFixture(t)
	modelPath := f.createModel()
	motif := f.createMotif(modelPath, `[{"size":"M","stock":1}]`)
	variantID := motif.Variants[0].ID
	for i := range 32 {
		f.adjustStock(modelPath, variantID, "barang_masuk", 1, i+1)
	}
	f.adjustStock(modelPath, variantID, "koreksi", 0, 33)

	motifPath := fmt.Sprintf("%s/motifs/%d", modelPath, motif.ID)
	requireInventoryStatus(t, f.json(http.MethodDelete, motifPath, "", ""), http.StatusNoContent, http.StatusOK)
	historyPath := motifPath + "/history"
	firstResponse := f.json(http.MethodGet, historyPath, "", "")
	requireInventoryStatus(t, firstResponse, http.StatusOK)
	first := decodeInventoryResponse[inventory.StockHistory](t, firstResponse)
	if len(first.Movements) != 30 || first.NextBefore <= 0 {
		t.Fatalf("unexpected history first page size %d or cursor %d", len(first.Movements), first.NextBefore)
	}
	secondResponse := f.json(http.MethodGet, fmt.Sprintf("%s?before=%d", historyPath, first.NextBefore), "", "")
	requireInventoryStatus(t, secondResponse, http.StatusOK)
	second := decodeInventoryResponse[inventory.StockHistory](t, secondResponse)
	if len(second.Movements) != 4 || second.NextBefore != 0 {
		t.Fatalf("unexpected history second page size %d or cursor %d", len(second.Movements), second.NextBefore)
	}
	for i, entry := range append(first.Movements, second.Movements...) {
		if entry.ID != first.Movements[0].ID-i {
			t.Fatalf("history omitted or duplicated at %d: %+v", i, entry)
		}
	}
}

func TestInventoryPhotoValidationReplacementAndPersistence(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "inventory.db")
	f := openInventoryFixture(t, dbPath)
	modelPath := f.createModel()
	path := modelPath + "/motifs"
	body := `[{"variants":[{"size":"M","stock":1}]}]`
	photo := testInventoryPoster(t, 90)

	invalidPhotos := map[string][]byte{
		"markup":    []byte("<svg><title>not a poster</title></svg>"),
		"truncated": photo[:30],
		"oversize":  append(append([]byte(nil), photo...), make([]byte, 5<<20)...),
	}
	for name, data := range invalidPhotos {
		t.Run(name, func(t *testing.T) {
			response := f.multipart(http.MethodPost, path, body, "", data)
			requireInventoryStatus(t, response, http.StatusBadRequest, http.StatusRequestEntityTooLarge, http.StatusUnsupportedMediaType, http.StatusUnprocessableEntity)
		})
	}
	f.count("SELECT COUNT(*) FROM inventory_photos", 0)
	f.count("SELECT COUNT(*) FROM motifs", 0)

	requireInventoryStatus(t, f.multipart(http.MethodPost, path, body, "", photo), http.StatusCreated)
	motif := f.model(modelPath).Motifs[0]
	if !strings.HasPrefix(motif.ImageURL, "/api/photos/") || strings.Contains(motif.ImageURL, "promo.png") || motif.ThumbnailURL == "" {
		t.Fatalf("unexpected photo URLs: %+v", motif)
	}
	original := f.json(http.MethodGet, motif.ImageURL, "", "")
	requireInventoryStatus(t, original, http.StatusOK)
	if !bytes.Equal(original.Body.Bytes(), photo) || original.Header().Get("Content-Type") != "image/png" {
		t.Fatal("original poster bytes or MIME type changed")
	}
	thumbnail := f.json(http.MethodGet, motif.ThumbnailURL, "", "")
	requireInventoryStatus(t, thumbnail, http.StatusOK)
	if thumbnail.Body.Len() == 0 || bytes.Equal(thumbnail.Body.Bytes(), photo) {
		t.Fatal("expected a distinct thumbnail")
	}

	replacement := testInventoryPoster(t, 130)
	motifPath := fmt.Sprintf("%s/%d", path, motif.ID)
	requireInventoryStatus(t, f.multipart(http.MethodPatch, motifPath, `{"name":"Poster baru"}`, "", replacement), http.StatusOK, http.StatusNoContent)
	requireInventoryStatus(t, f.json(http.MethodGet, motif.ImageURL, "", ""), http.StatusNotFound)
	f.count("SELECT COUNT(*) FROM inventory_photos", 1)

	snapshotPath := filepath.Join(t.TempDir(), "snapshot.db")
	if _, err := f.db.Exec("VACUUM INTO ?", snapshotPath); err != nil {
		t.Fatalf("create inventory snapshot: %v", err)
	}
	snapshot := openInventoryFixture(t, snapshotPath)
	snapshotMotif := snapshot.model(modelPath).Motifs[0]
	snapshotPoster := snapshot.json(http.MethodGet, snapshotMotif.ImageURL, "", "")
	requireInventoryStatus(t, snapshotPoster, http.StatusOK)
	if !bytes.Equal(snapshotPoster.Body.Bytes(), replacement) {
		t.Fatal("backup did not include original poster")
	}
	snapshot.count("SELECT COUNT(*) FROM stock_movements", 1)
	snapshot.count("SELECT COUNT(*) FROM pragma_foreign_key_check", 0)

	if err := f.db.Close(); err != nil {
		t.Fatal(err)
	}
	reopened := openInventoryFixture(t, dbPath)
	motif = reopened.model(modelPath).Motifs[0]
	if motif.Name != "Poster baru" || motif.Variants[0].Stock != 1 {
		t.Fatalf("motif state did not survive reopen: %+v", motif)
	}
	response := reopened.json(http.MethodGet, motif.ImageURL, "", "")
	requireInventoryStatus(t, response, http.StatusOK)
	if !bytes.Equal(response.Body.Bytes(), replacement) {
		t.Fatal("replacement poster did not survive reopen")
	}
}

func TestInventoryIncompleteUploadRejectsTheForm(t *testing.T) {
	f := newInventoryFixture(t)
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	dataPart, err := form.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="data"`},
		"Content-Type":        {"application/json"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := dataPart.Write([]byte(`{"name":"Dahlia","price":71000}`)); err != nil {
		t.Fatal(err)
	}
	file, err := form.CreateFormFile("photo_0", "poster.jpg")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.Write([]byte("partial upload")); err != nil {
		t.Fatal(err)
	}
	// Simulasikan multipart terputus sebelum batas akhir.
	response := sendInventoryRequest(f.router, http.MethodPost, "/api/products", form.FormDataContentType(), "truncated", &body)
	requireInventoryStatus(t, response, http.StatusBadRequest)
	f.count("SELECT COUNT(*) FROM products", 0)
	f.count("SELECT COUNT(*) FROM inventory_requests", 0)
}

func TestInventoryMigrationPreservesExistingData(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	db, err := database.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(database.Migrations[0]); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`
		PRAGMA user_version = 1;
		INSERT INTO products (id, name, price) VALUES (7, 'Model lama', 69000);
		INSERT INTO motifs (id, product_id, name, image_url) VALUES (5, 7, 'Bunga lama', '/catalog/legacy.jpg');
		INSERT INTO variants (id, motif_id, size, price, stock, reserved) VALUES (4, 5, 'XL', 72000, 6, 2);
	`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	f := openInventoryFixture(t, path)
	model := f.model("/api/products/7")
	motif := model.Motifs[0]
	variant := motif.Variants[0]
	if motif.ImageURL != "/catalog/legacy.jpg" || variant.Price != 72000 || variant.UsesDefaultPrice ||
		variant.Stock != 6 || variant.Reserved != 2 || variant.Available != 4 {
		t.Fatalf("legacy fields changed after migration: %+v", motif)
	}
	var mode, integrity string
	if err := f.db.QueryRow("PRAGMA journal_mode").Scan(&mode); err != nil || mode != "wal" {
		t.Fatalf("journal mode = %q, err = %v", mode, err)
	}
	if err := f.db.QueryRow("PRAGMA integrity_check").Scan(&integrity); err != nil || integrity != "ok" {
		t.Fatalf("integrity check = %q, err = %v", integrity, err)
	}
	f.count("SELECT COUNT(*) FROM pragma_foreign_key_check", 0)
}

func TestInventoryQuickAdjustmentAndRestockSnapshot(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	motif := f.createMotif(model, `[{"size":"M","stock":3}]`)
	id := motif.Variants[0].ID
	path := model + "/stock"
	post := func(extra, key string) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"reason":"barang_masuk","changes":[{"variant_id":%d,"quantity":2%s}]}`, id, extra)
		return f.json(http.MethodPost, path, body, key)
	}
	// Koreksi menetapkan jumlah akhir, sedangkan restock menambah stok.
	requireInventoryStatus(t, post(`,"expected_physical":3`, "quick"), http.StatusOK)
	requireInventoryStatus(t, post(`,"expected_physical":3`, "quick"), http.StatusOK)
	requireInventoryStatus(t, post(`,"expected_physical":3`, "stale"), http.StatusConflict)
	requireInventoryStatus(t, post(`,"expected_size":"XL"`, "renamed"), http.StatusConflict)
	requireInventoryStatus(t, post(`,"expected_size":"M"`, "delta"), http.StatusOK)
	if got := f.model(model).Motifs[0].Variants[0].Stock; got != 7 {
		t.Fatalf("stock after two arrivals = %d, want 7", got)
	}
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason='barang_masuk'", 2)
}

func TestInventoryStaleCatalogEdits(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	motif := f.createMotif(model, `[{"size":"M","stock":3}]`)
	motifPath := fmt.Sprintf("%s/motifs/%d", model, motif.ID)
	variantPath := fmt.Sprintf("%s/variants/%d", motifPath, motif.Variants[0].ID)
	for _, edit := range []struct{ path, body string }{
		{model, fmt.Sprintf(`{"name":"Model baru","price":90000,"expected":{"name":%q,"price":71000}}`, f.model(model).Name)},
		{motifPath, fmt.Sprintf(`{"name":"Motif baru","expected":{"name":%q,"image_url":""}}`, motif.Name)},
		{variantPath, `{"size":"M","price":91000,"expected":{"size":"M","price":90000,"uses_default_price":true}}`},
	} {
		requireInventoryStatus(t, f.json(http.MethodPatch, edit.path, edit.body, ""), http.StatusOK, http.StatusNoContent)
		requireInventoryStatus(t, f.json(http.MethodPatch, edit.path, edit.body, ""), http.StatusConflict)
	}
	if _, err := f.db.Exec("UPDATE variants SET reserved=1 WHERE id=?", motif.Variants[0].ID); err != nil {
		t.Fatal(err)
	}
	requireInventoryStatus(t, f.json(http.MethodPatch, variantPath, `{"size":"XL","price":91000}`, ""), http.StatusConflict)
	requireInventoryStatus(t, f.json(http.MethodPatch, variantPath, `{"size":"M","price":93000}`, ""), http.StatusOK)
}

func TestInventoryStaleSizeRenameCannotRelabelNewStock(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	motif := f.createMotif(model, `[{"size":"M","stock":1},{"size":"S","stock":0}]`)
	size := motif.Variants[1]
	path := fmt.Sprintf("%s/motifs/%d/variants/%d", model, motif.ID, size.ID)
	f.adjustStock(model, size.ID, "barang_masuk", 2, 0)
	stale := `{"size":"L","price":null,"expected":{"size":"S","price":71000,"uses_default_price":true,"stock":0}}`
	requireInventoryStatus(t, f.json(http.MethodPatch, path, stale, ""), http.StatusConflict)
	if v := f.model(model).Motifs[0].Variants[1]; v.Size != "S" || v.Stock != 2 {
		t.Fatalf("stale rename changed restocked size: %+v", v)
	}
	priceOnly := `{"size":"S","price":73000,"expected":{"size":"S","price":71000,"uses_default_price":true,"stock":0}}`
	requireInventoryStatus(t, f.json(http.MethodPatch, path, priceOnly, ""), http.StatusOK)
	f.count("SELECT COUNT(*) FROM stock_movements WHERE size='S' AND physical_after=2", 1)
}

func TestInventoryStaleDeleteCannotRemoveRenamedSize(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	motif := f.createMotif(model, `[{"size":"M","stock":1},{"size":"S","stock":0}]`)
	path := fmt.Sprintf("%s/motifs/%d/variants/%d", model, motif.ID, motif.Variants[1].ID)
	requireInventoryStatus(t, f.json(http.MethodPatch, path, `{"size":"XL","price":null}`, ""), http.StatusOK)
	requireInventoryStatus(t, f.json(http.MethodDelete, path+"?expected_size=S", "", ""), http.StatusConflict)
	requireInventoryStatus(t, f.json(http.MethodDelete, path+"?expected_size=XL", "", ""), http.StatusNoContent)
}

func TestInventorySupplierReturnOnlyReducesPhysicalStock(t *testing.T) {
	f := newInventoryFixture(t)
	path := f.createModel()
	motif := f.createMotif(path, `[{"size":"M","stock":4}]`)
	variant := motif.Variants[0]
	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan uji", Phone: "081234567890"})
	createMVPOrder(t, f, mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: variant.ID, Quantity: 2}), "reserve-before-return")

	change := func(quantity, status int, key string) {
		t.Helper()
		body := fmt.Sprintf(`{"reason":"retur_supplier","changes":[{"variant_id":%d,"quantity":%d,"expected_physical":4}]}`, variant.ID, quantity)
		requireInventoryStatus(t, f.json(http.MethodPost, path+"/stock", body, key), status)
	}
	change(5, http.StatusBadRequest, "return-increase")
	change(1, http.StatusConflict, "return-reserved")
	change(3, http.StatusOK, "return-valid")
	change(3, http.StatusOK, "return-valid")
	assertMVPStock(t, f, path, 3, 2)

	history := f.json(http.MethodGet, fmt.Sprintf("%s/motifs/%d/history?type=keluar", path, motif.ID), "", "")
	requireInventoryStatus(t, history, http.StatusOK)
	moves := decodeInventoryResponse[inventory.StockHistory](t, history).Movements
	if len(moves) != 1 || moves[0].Reason != "retur_supplier" ||
		moves[0].PhysicalBefore != 4 || moves[0].PhysicalAfter != 3 || moves[0].ReservedAfter != 2 {
		t.Fatalf("unexpected supplier return movements: %+v", moves)
	}
}

func deleteCatalogFixture(t *testing.T, f inventoryFixture, path, name, key string, variants ...inventory.Variant) *httptest.ResponseRecorder {
	t.Helper()
	return sendMVP(t, f, http.MethodDelete, path+"/permanent", key, deletionBody(name, variants...))
}
func deletionBody(name string, variants ...inventory.Variant) deleteConfirmation {
	expect := deleteConfirmation{Name: name, Variants: []deleteVariant{}}
	for _, v := range variants {
		expect.Variants = append(expect.Variants, deleteVariant{ID: v.ID, Size: v.Size, Stock: v.Stock})
	}
	return expect
}

func TestInventoryPermanentDeletionReplaysAndSharedPhotos(t *testing.T) {
	f := newInventoryFixture(t)
	photo := testInventoryPoster(t, 110)
	const productInput = `{"name":"Produk salah","price":71000,"initial_motifs":[{"variants":[{"size":"M","stock":3},{"size":"L","stock":2}]}]}`
	putProduct := func(key string) *httptest.ResponseRecorder {
		return f.multipart(http.MethodPost, "/api/products", productInput, key, photo)
	}
	res := putProduct("create-wrong")
	requireInventoryStatus(t, res, http.StatusCreated)
	product := decodeInventoryResponse[inventory.Product](t, res)
	res = f.multipart(http.MethodPost, "/api/products", `{"name":"Produk tersisa","price":71000}`, "create-shared", photo)
	requireInventoryStatus(t, res, http.StatusCreated)
	p := fmt.Sprintf("/api/products/%d", product.ID)
	first := product.Motifs[0]
	m := fmt.Sprintf("%s/motifs/%d", p, first.ID)
	left, right := first.Variants[0], first.Variants[1]
	adjust := fmt.Sprintf(`{"reason":"barang_masuk","changes":[{"variant_id":%d,"quantity":2,"expected_size":"M"}]}`, left.ID)
	requireInventoryStatus(t, f.json(http.MethodPost, p+"/stock", adjust, "old-restock"), http.StatusOK)
	v := fmt.Sprintf("%s/variants/%d", m, left.ID)

	requireInventoryStatus(t, deleteCatalogFixture(t, f, v, left.Size, "stale-delete", left), http.StatusConflict)
	left.Stock += 2
	requireInventoryStatus(t, deleteCatalogFixture(t, f, v, left.Size, "delete-size", left), http.StatusNoContent)
	requireInventoryStatus(t, deleteCatalogFixture(t, f, v, left.Size, "delete-size", left), http.StatusNoContent)
	requireInventoryStatus(t, f.json(http.MethodPost, p+"/stock", adjust, "old-restock"), http.StatusConflict)
	requireInventoryStatus(t, putProduct("create-wrong"), http.StatusConflict)
	f.count("SELECT COUNT(*) FROM stock_movements", 1)
	requireInventoryStatus(t, deleteCatalogFixture(t, f, fmt.Sprintf("%s/variants/%d", m, right.ID), right.Size, "last-size", right), http.StatusNoContent)
	if got := f.model(p).Motifs[0]; got.ID != first.ID || len(got.Variants) != 0 || got.ImageURL != first.ImageURL {
		t.Fatalf("removing the last size should preserve the motif and photo: %+v", got)
	}
	requireInventoryStatus(t, deleteCatalogFixture(t, f, m, first.Name, "delete-motif"), http.StatusNoContent)
	f.count("SELECT COUNT(*) FROM stock_movements", 0)

	res = f.multipart(http.MethodPost, p+"/motifs", `[{"variants":[{"size":"XL","stock":4}]}]`, "add-motif", photo)
	requireInventoryStatus(t, res, http.StatusCreated)
	replacement := decodeInventoryResponse[[]inventory.Motif](t, res)[0]
	if replacement.ID <= first.ID || replacement.Variants[0].ID <= right.ID {
		t.Fatalf("reused a deleted catalog ID: %+v", replacement)
	}
	requireInventoryStatus(t, deleteCatalogFixture(t, f, p, product.Name, "delete-product", replacement.Variants...), http.StatusNoContent)
	requireInventoryStatus(t, f.multipart(http.MethodPost, p+"/motifs", `[{"variants":[{"size":"XL","stock":4}]}]`, "add-motif", photo), http.StatusConflict)
	requireInventoryStatus(t, f.json(http.MethodGet, product.ImageURL, "", ""), http.StatusOK)
	f.count("SELECT COUNT(*) FROM inventory_photos", 1)
	f.count("SELECT COUNT(*) FROM stock_movements", 0)
	f.count("SELECT COUNT(*) FROM pragma_foreign_key_check", 0)

	res = putProduct("replacement")
	requireInventoryStatus(t, res, http.StatusCreated)
	next := decodeInventoryResponse[inventory.Product](t, res)
	requireInventoryStatus(t, deleteCatalogFixture(t, f, fmt.Sprintf("/api/products/%d", next.ID),
		next.Name, "delete-highest-product", next.Motifs[0].Variants...), http.StatusNoContent)
	res = putProduct("after-delete-highest")
	requireInventoryStatus(t, res, http.StatusCreated)
	newest := decodeInventoryResponse[inventory.Product](t, res)
	if newest.ID <= next.ID {
		t.Fatalf("reused the highest deleted product ID: %+v", newest)
	}
}

func TestInventoryPermanentDeletionGuardsHistoricalOrdersAndRollsBack(t *testing.T) {
	f := newInventoryFixture(t)
	product := f.createModel()
	motif := f.createMotif(product, `[{"size":"M","stock":3},{"size":"L","stock":2}]`)
	first, last := motif.Variants[0], motif.Variants[1]
	motifPath := fmt.Sprintf("%s/motifs/%d", product, motif.ID)
	firstPath := fmt.Sprintf("%s/variants/%d", motifPath, first.ID)
	lastPath := fmt.Sprintf("%s/variants/%d", motifPath, last.ID)

	if _, err := f.db.Exec(`CREATE TRIGGER stop_variant_delete BEFORE DELETE ON variants
		BEGIN SELECT RAISE(ABORT,'forced mid-delete failure'); END`); err != nil {
		t.Fatal(err)
	}
	requireInventoryStatus(t, deleteCatalogFixture(t, f, lastPath, last.Size, "rollback", last), http.StatusInternalServerError)
	f.count("SELECT COUNT(*) FROM stock_movements", 2)
	f.count("SELECT COUNT(*) FROM variants", 2)
	f.count("SELECT COUNT(*) FROM inventory_requests WHERE key='rollback'", 0)
	if _, err := f.db.Exec("DROP TRIGGER stop_variant_delete"); err != nil {
		t.Fatal(err)
	}

	customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pembeli uji", Phone: "081234567890"})
	order := createMVPOrder(t, f, mvpOrderInput(customer.ID,
		orders.OrderSelection{VariantID: first.ID, Quantity: 1}, orders.OrderSelection{VariantID: last.ID, Quantity: 1}), "reserve")
	requireInventoryStatus(t, deleteCatalogFixture(t, f, firstPath, first.Size, "reserved", first), http.StatusConflict)
	item := mvpOrderDetail(t, f, order.ID).Items[0]
	sendOrderAction(t, f, order.ID, "remove-from-order", orders.OrderAction{Action: "reduce_item", ItemID: item.ID, RemoveQuantity: 1, ExpectedRevision: 1}, http.StatusOK)
	sendOrderAction(t, f, order.ID, "cancel-order", orders.OrderAction{Action: "cancel", ExpectedRevision: 2}, http.StatusOK)
	f.count(fmt.Sprintf("SELECT COUNT(*) FROM order_items WHERE variant_id=%d", first.ID), 0)
	requireInventoryStatus(t, deleteCatalogFixture(t, f, firstPath, first.Size, "removed-item-history", first), http.StatusConflict)
	requireInventoryStatus(t, deleteCatalogFixture(t, f, lastPath, last.Size, "cancelled-order-history", last), http.StatusConflict)
	requireInventoryStatus(t, deleteCatalogFixture(t, f, motifPath, motif.Name, "motif-history", first, last), http.StatusConflict)
	requireInventoryStatus(t, deleteCatalogFixture(t, f, product, "Model uji", "product-history", first, last), http.StatusConflict)
	f.count("SELECT COUNT(*) FROM pragma_foreign_key_check", 0)
}

func TestInventoryPermanentDeletionRacesOrderCreation(t *testing.T) {
	for _, target := range []string{"product", "size"} {
		t.Run(target, func(t *testing.T) {
			dbPath := filepath.Join(t.TempDir(), "inventory.db")
			f, other := openInventoryFixture(t, dbPath), openInventoryFixture(t, dbPath)
			product := f.createModel()
			motif := f.createMotif(product, `[{"size":"M","stock":1},{"size":"L","stock":1}]`)
			first := motif.Variants[0]
			customer := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pembeli uji", Phone: "081234567890"})

			path, name, variants := product, "Model uji", motif.Variants
			if target == "size" {
				path = fmt.Sprintf("%s/motifs/%d/variants/%d", product, motif.ID, first.ID)
				name, variants = first.Size, []inventory.Variant{first}
			}
			remove := prepareMVP(t, f, http.MethodDelete, path+"/permanent", "concurrent-delete", deletionBody(name, variants...))
			order := prepareMVP(t, other, http.MethodPost, "/api/orders", "concurrent-order", mvpOrderInput(customer.ID, orders.OrderSelection{VariantID: first.ID, Quantity: 1}))
			barrier := make(chan struct{})
			deleted, ordered := make(chan int, 1), make(chan int, 1)
			go func() { <-barrier; deleted <- remove().Code }()
			go func() { <-barrier; ordered <- order().Code }()
			close(barrier)
			delCode, orderCode := <-deleted, <-ordered
			switch {
			case delCode == http.StatusNoContent && orderCode == http.StatusConflict:
				f.count("SELECT COUNT(*) FROM orders", 0)
			case delCode == http.StatusConflict && orderCode == http.StatusCreated:
				f.count("SELECT COUNT(*) FROM variants WHERE reserved=1", 1)
			default:
				t.Fatalf("expected exactly one mutation to win, delete=%d order=%d", delCode, orderCode)
			}
			f.count("SELECT COUNT(*) FROM pragma_foreign_key_check", 0)
		})
	}
}

func TestInventoryConcurrentRestockAndCorrection(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "inventory.db")
	f, other := openInventoryFixture(t, dbPath), openInventoryFixture(t, dbPath)
	path := f.createModel()
	variant := f.createMotif(path, `[{"size":"M","stock":4}]`).Variants[0]
	restock := fmt.Sprintf(`{"reason":"barang_masuk","changes":[{"variant_id":%d,"quantity":3,"expected_size":"M"}]}`, variant.ID)
	correction := fmt.Sprintf(`{"reason":"koreksi","changes":[{"variant_id":%d,"quantity":2,"expected_physical":4,"expected_size":"M"}]}`, variant.ID)
	start := make(chan struct{})
	restockResult, correctionResult := make(chan int, 1), make(chan int, 1)
	go func() {
		<-start
		restockResult <- f.json(http.MethodPost, path+"/stock", restock, "parallel-restock").Code
	}()
	go func() {
		<-start
		correctionResult <- other.json(http.MethodPost, path+"/stock", correction, "parallel-correction").Code
	}()
	close(start)
	restockCode, correctionCode := <-restockResult, <-correctionResult
	if restockCode != http.StatusOK {
		t.Fatalf("restock status = %d", restockCode)
	}
	switch correctionCode {
	case http.StatusConflict:
		assertMVPStock(t, f, path, 7, 0)
		f.count("SELECT COUNT(*) FROM stock_movements", 2)
	case http.StatusOK:
		assertMVPStock(t, f, path, 5, 0)
		f.count("SELECT COUNT(*) FROM stock_movements", 3)
	default:
		t.Fatalf("correction status = %d", correctionCode)
	}
}

type deleteVariant struct {
	ID    int    `json:"id"`
	Size  string `json:"size"`
	Stock int    `json:"stock"`
}

type deleteConfirmation struct {
	Name     string          `json:"name"`
	Variants []deleteVariant `json:"variants"`
}

// A full-model WhatsApp review must preserve Keep and roll back the entire
// correction if a concurrent order changed even one reservation.
func TestInventoryMissingMotifCorrectionChecksKeepAtomically(t *testing.T) {
	f := newInventoryFixture(t)
	path := f.createModel()
	motif := f.createMotif(path, `[{"size":"M","stock":5},{"size":"L","stock":7}]`)
	first, second := motif.Variants[0], motif.Variants[1]
	if _, err := f.db.Exec("UPDATE variants SET reserved=CASE id WHEN ? THEN 2 ELSE 4 END WHERE id IN (?,?)", first.ID, first.ID, second.ID); err != nil {
		t.Fatal(err)
	}
	stale := fmt.Sprintf(`{"reason":"koreksi","changes":[
		{"variant_id":%d,"quantity":2,"expected_physical":5,"expected_reserved":2,"expected_size":"M"},
		{"variant_id":%d,"quantity":3,"expected_physical":7,"expected_reserved":3,"expected_size":"L"}
	]}`, first.ID, second.ID)
	requireInventoryStatus(t, f.json(http.MethodPost, path+"/stock", stale, "missing-stale"), http.StatusConflict)
	current := f.model(path).Motifs[0].Variants
	if current[0].Stock != 5 || current[1].Stock != 7 {
		t.Fatalf("partial update after stale Keep: %+v", current)
	}
	valid := fmt.Sprintf(`{"reason":"koreksi","changes":[
		{"variant_id":%d,"quantity":2,"expected_physical":5,"expected_reserved":2,"expected_size":"M"},
		{"variant_id":%d,"quantity":4,"expected_physical":7,"expected_reserved":4,"expected_size":"L"}
	]}`, first.ID, second.ID)
	requireInventoryStatus(t, f.json(http.MethodPost, path+"/stock", valid, "missing-confirmed"), http.StatusOK)
	requireInventoryStatus(t, f.json(http.MethodPost, path+"/stock", valid, "missing-confirmed"), http.StatusOK)
	current = f.model(path).Motifs[0].Variants
	for _, v := range current {
		if v.Stock != v.Reserved || v.Available != 0 {
			t.Fatalf("Keep not preserved: %+v", v)
		}
	}
	f.count("SELECT COUNT(*) FROM stock_movements WHERE reason='koreksi'", 2)
}

func TestSizeCreateRetry(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	motif := f.createMotif(model, `[{"size":"M","stock":1}]`)
	path := fmt.Sprintf("%s/motifs/%d/variants", model, motif.ID)
	const body = `{"size":"L","stock":3,"price":null}`
	first := f.json("POST", path, body, "create")
	requireInventoryStatus(t, first, 201)
	replay := f.json("POST", path, body, "create")
	requireInventoryStatus(t, replay, 201)
	if first.Body.String() != replay.Body.String() {
		t.Fatal("hasil retry berbeda")
	}
	requireInventoryStatus(t, f.json("POST", path, body, "other"), 400)
	requireInventoryStatus(t, f.json("POST", path, `{"size":"XL","stock":3}`, "create"), 409)
	f.count("SELECT COUNT(*) FROM variants WHERE size='L' AND stock=3", 1)
}
