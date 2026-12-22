package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/kianlabs/gostock/internal/inventory"
)

func productIDFromPath(t *testing.T, path string) int {
	t.Helper()
	id, err := strconv.Atoi(strings.TrimPrefix(path, "/api/products/"))
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func TestMotifAutoNamesSkipCustomDisplayNames(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	resp := f.json(http.MethodPost, model+"/motifs", `[{"name":"Motif 002","variants":[{"size":"All Size","stock":1}]}]`, "custom-002")
	requireInventoryStatus(t, resp, http.StatusCreated)
	first := decodeInventoryResponse[[]inventory.Motif](t, resp)[0]
	if first.Name != "Motif 002" {
		t.Fatalf("custom numeric name = %q, want Motif 002", first.Name)
	}
	f.count(fmt.Sprintf("SELECT COUNT(*) FROM motifs WHERE id=%d AND motif_number IS NULL", first.ID), 1)
	auto1 := f.createMotif(model, `[{"size":"All Size","stock":1}]`)
	auto2 := f.createMotif(model, `[{"size":"All Size","stock":1}]`)
	if auto1.Name != "Motif 001" || auto2.Name != "Motif 003" {
		t.Fatalf("auto names = %q, %q; want Motif 001, Motif 003 (skip custom Motif 002)", auto1.Name, auto2.Name)
	}
}

func TestMotifRenameCannotReuseDisplayedAutoName(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	auto := f.createMotif(model, `[{"size":"All Size","stock":1}]`)
	custom := f.createMotifNamed(productIDFromPath(t, model), "Bunga", `[{"size":"All Size","stock":1}]`)
	if auto.Name != "Motif 001" || custom.Name != "Bunga" {
		t.Fatalf("unexpected setup: %q, %q", auto.Name, custom.Name)
	}
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("%s/motifs/%d", model, custom.ID), `{"name":"Motif 001"}`, "rename-clash"), http.StatusConflict)
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("%s/motifs/%d", model, auto.ID), `{"name":"Motif 001"}`, "rename-self"), http.StatusNoContent)

	// Nama khusus tidak melepaskan nomor otomatis.
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("%s/motifs/%d", model, auto.ID), `{"name":"Bunga Hitam"}`, "rename-auto"), http.StatusNoContent)
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("%s/motifs/%d", model, auto.ID), `{"name":""}`, "clear-auto"), http.StatusNoContent)
	cleared := decodeInventoryResponse[inventory.Motif](t, f.json(http.MethodGet, fmt.Sprintf("%s/motifs/%d", model, auto.ID), "", ""))
	if cleared.Name != "Motif 001" {
		t.Fatalf("cleared auto motif = %q, want Motif 001", cleared.Name)
	}
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("%s/motifs/%d", model, custom.ID), `{"name":""}`, "clear-custom"), http.StatusNoContent)
	next := decodeInventoryResponse[inventory.Motif](t, f.json(http.MethodGet, fmt.Sprintf("%s/motifs/%d", model, custom.ID), "", ""))
	if next.Name != "Motif 002" {
		t.Fatalf("cleared custom motif = %q, want Motif 002", next.Name)
	}
}

func TestBulkAndClearNameRejectAllocatedCanonicalNames(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	bulk := `[{"name":"Motif 001","variants":[{"size":"All Size","stock":1}]},{"name":"Motif 001","variants":[{"size":"All Size","stock":1}]}]`
	requireInventoryStatus(t, f.json(http.MethodPost, model+"/motifs", bulk, "sr08-bulk"), http.StatusConflict)

	auto := f.createMotif(model, `[{"size":"All Size","stock":1}]`)
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("%s/motifs/%d", model, auto.ID), `{"name":"Bunga Hitam"}`, "sr08-legacy-rename"), http.StatusNoContent)
	productID := productIDFromPath(t, model)
	if _, err := f.db.Exec(`INSERT INTO motifs (id,product_id,name,image_url,motif_number) VALUES (900,?,'Motif 001','',NULL)`, productID); err != nil {
		t.Fatal(err)
	}
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("%s/motifs/%d", model, auto.ID), `{"name":""}`, "sr08-legacy-clear"), http.StatusConflict)
	current := decodeInventoryResponse[inventory.Motif](t, f.json(http.MethodGet, fmt.Sprintf("%s/motifs/%d", model, auto.ID), "", ""))
	if current.Name != "Bunga Hitam" {
		t.Fatalf("failed clear changed display name: %q", current.Name)
	}
}

func TestAllocatedNumberCannotBeTakenByCustomName(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	auto := f.createMotif(model, `[{"size":"All Size","stock":1}]`)
	if auto.Name != "Motif 001" {
		t.Fatalf("first auto motif = %q, want Motif 001", auto.Name)
	}
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("%s/motifs/%d", model, auto.ID), `{"name":"Bunga Hitam"}`, "sr08-rename"), http.StatusNoContent)

	// Nomor otomatis tetap milik motif asal meski namanya berubah.
	body := `[{"name":"Motif 001","variants":[{"size":"All Size","stock":1}]}]`
	requireInventoryStatus(t, f.json(http.MethodPost, model+"/motifs", body, "sr08-collision"), http.StatusConflict)

	// Mengosongkan nama mengembalikan nomor asal.
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("%s/motifs/%d", model, auto.ID), `{"name":""}`, "sr08-clear"), http.StatusNoContent)
	restored := decodeInventoryResponse[inventory.Motif](t, f.json(http.MethodGet, fmt.Sprintf("%s/motifs/%d", model, auto.ID), "", ""))
	if restored.Name != "Motif 001" {
		t.Fatalf("restored name = %q, want Motif 001", restored.Name)
	}
	product := decodeInventoryResponse[inventory.Product](t, f.json(http.MethodGet, model, "", ""))
	if len(product.Motifs) != 1 || product.Motifs[0].Name != "Motif 001" {
		t.Fatalf("duplicate display name after clear: %+v", product.Motifs)
	}
}

func TestConcurrentCustomAndAutomaticNamesDoNotCollide(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	const workers = 12
	var wg sync.WaitGroup
	names := make(chan string, workers)
	failures := make(chan string, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			var response *httptest.ResponseRecorder
			if index%2 == 0 {
				response = f.json(http.MethodPost, model+"/motifs", `[{"name":"","variants":[{"size":"All Size","stock":1}]}]`, fmt.Sprintf("auto-%d", index))
			} else {
				name := fmt.Sprintf("Motif %03d", index/2+1)
				response = f.json(http.MethodPost, model+"/motifs", fmt.Sprintf(`[{"name":%q,"variants":[{"size":"All Size","stock":1}]}]`, name), fmt.Sprintf("custom-%d", index))
			}
			if response.Code == http.StatusCreated {
				var motifs []inventory.Motif
				if err := json.Unmarshal(response.Body.Bytes(), &motifs); err != nil || len(motifs) != 1 {
					failures <- fmt.Sprintf("worker %d: motifs=%d err=%v", index, len(motifs), err)
					return
				}
				names <- motifs[0].Name
			} else if response.Code != http.StatusConflict {
				failures <- fmt.Sprintf("worker %d: status %d body %s", index, response.Code, response.Body.String())
			}
		}(i)
	}
	wg.Wait()
	close(names)
	close(failures)
	for failure := range failures {
		t.Fatal(failure)
	}
	seen := map[string]bool{}
	for name := range names {
		if seen[name] {
			t.Fatalf("duplicate motif display name %q", name)
		}
		seen[name] = true
	}
	if len(seen) < 4 {
		t.Fatalf("too few successful motifs: %v", seen)
	}
	product := decodeInventoryResponse[inventory.Product](t, f.json(http.MethodGet, model, "", ""))
	shown := map[string]bool{}
	for _, motif := range product.Motifs {
		if shown[motif.Name] {
			t.Fatalf("catalog contains duplicate display name %q", motif.Name)
		}
		shown[motif.Name] = true
	}
	if len(shown) != len(seen) || !seen["Motif 001"] {
		t.Fatalf("unexpected successful names: %v vs catalog %v", seen, shown)
	}
}
