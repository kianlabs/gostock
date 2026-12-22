package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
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
	first := decodeInventoryResponse[[]Motif](t, resp)[0]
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

	// Renaming an auto motif to a custom name keeps its own number when cleared.
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("%s/motifs/%d", model, auto.ID), `{"name":"Bunga Hitam"}`, "rename-auto"), http.StatusNoContent)
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("%s/motifs/%d", model, auto.ID), `{"name":""}`, "clear-auto"), http.StatusNoContent)
	cleared := decodeInventoryResponse[Motif](t, f.json(http.MethodGet, fmt.Sprintf("%s/motifs/%d", model, auto.ID), "", ""))
	if cleared.Name != "Motif 001" {
		t.Fatalf("cleared auto motif = %q, want Motif 001", cleared.Name)
	}
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("%s/motifs/%d", model, custom.ID), `{"name":""}`, "clear-custom"), http.StatusNoContent)
	next := decodeInventoryResponse[Motif](t, f.json(http.MethodGet, fmt.Sprintf("%s/motifs/%d", model, custom.ID), "", ""))
	if next.Name != "Motif 002" {
		t.Fatalf("cleared custom motif = %q, want Motif 002", next.Name)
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
				motifs := decodeInventoryResponse[[]Motif](t, response)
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
	product := decodeInventoryResponse[Product](t, f.json(http.MethodGet, model, "", ""))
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
