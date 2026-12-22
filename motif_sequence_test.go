package main

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func (f inventoryFixture) get(path string) *httptest.ResponseRecorder {
	f.t.Helper()
	return f.json(http.MethodGet, path, "", "")
}

func TestPerModelMotifNumberingAndNoReuse(t *testing.T) {
	f := newInventoryFixture(t)

	// Create two models without photos or initial motifs (UX-02).
	virraResp := f.json(http.MethodPost, "/api/products", `{"name":"Virra Maxy","price":70000}`, "model-virra")
	requireInventoryStatus(t, virraResp, http.StatusCreated)
	virra := decodeInventoryResponse[Product](t, virraResp)
	if len(virra.Motifs) != 0 || virra.ImageURL != "" {
		t.Fatalf("new model should have no photo or motifs: %+v", virra)
	}
	virraPath := fmt.Sprintf("/api/products/%d", virra.ID)

	nandaResp := f.json(http.MethodPost, "/api/products", `{"name":"Nanda Maxy","price":75000}`, "model-nanda")
	requireInventoryStatus(t, nandaResp, http.StatusCreated)
	nanda := decodeInventoryResponse[Product](t, nandaResp)
	nandaPath := fmt.Sprintf("/api/products/%d", nanda.ID)

	// Bulk create 2 motifs for Virra -> Motif 001, Motif 002.
	vBulk := f.json(http.MethodPost, virraPath+"/motifs", `[
		{"name":"","variants":[{"size":"All Size","stock":2}]},
		{"name":"","variants":[{"size":"All Size","stock":3}]}
	]`, "virra-bulk")
	requireInventoryStatus(t, vBulk, http.StatusCreated)
	vMotifs := decodeInventoryResponse[[]Motif](t, vBulk)
	if vMotifs[0].Name != "Motif 001" || vMotifs[1].Name != "Motif 002" {
		t.Fatalf("Virra bulk names = %q, %q; want Motif 001, Motif 002", vMotifs[0].Name, vMotifs[1].Name)
	}

	// Custom name on Virra should not skip numeric sequence.
	vCustom := f.createMotifNamed(virra.ID, "Bunga Pink", `[{"size":"All Size","stock":1}]`)
	if vCustom.Name != "Bunga Pink" {
		t.Fatalf("custom motif name = %q, want Bunga Pink", vCustom.Name)
	}

	// Nanda Maxy starts independently at Motif 001, Motif 002.
	n1 := f.createMotif(nandaPath, `[{"size":"All Size","stock":2}]`)
	n2 := f.createMotif(nandaPath, `[{"size":"All Size","stock":4}]`)
	if n1.Name != "Motif 001" || n2.Name != "Motif 002" {
		t.Fatalf("Nanda names = %q, %q; want Motif 001, Motif 002", n1.Name, n2.Name)
	}
	if n1.ID == vMotifs[0].ID || n1.ID <= vCustom.ID {
		t.Fatalf("global motif IDs should stay unique and monotonic: Virra last=%d, Nanda first=%d", vCustom.ID, n1.ID)
	}

	// Permanently delete Virra Motif 002; next auto-named motif must be Motif 003 (no reuse of 002).
	delBody := fmt.Sprintf(`{"name":"Motif 002","variants":[{"id":%d,"size":"All Size","stock":3}]}`, vMotifs[1].Variants[0].ID)
	requireInventoryStatus(t, f.json(http.MethodDelete, fmt.Sprintf("/api/products/%d/motifs/%d/permanent", virra.ID, vMotifs[1].ID), delBody, "del-virra-2"), http.StatusNoContent)

	v3 := f.createMotif(virraPath, `[{"size":"All Size","stock":1}]`)
	if v3.Name != "Motif 003" {
		t.Fatalf("after deleting Motif 002, next Virra motif = %q, want Motif 003", v3.Name)
	}

	// Clearing auto-named motif keeps its own number without burning a new one.
	patchBody := `{"name":""}`
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("/api/products/%d/motifs/%d", virra.ID, v3.ID), patchBody, "clear-v3"), http.StatusNoContent)
	checkV3 := decodeInventoryResponse[Motif](t, f.get(fmt.Sprintf("/api/products/%d/motifs/%d", virra.ID, v3.ID)))
	if checkV3.Name != "Motif 003" {
		t.Fatalf("clearing name changed motif number: got %q, want Motif 003", checkV3.Name)
	}

	// Clearing custom motif allocates Motif 004.
	requireInventoryStatus(t, f.json(http.MethodPatch, fmt.Sprintf("/api/products/%d/motifs/%d", virra.ID, vCustom.ID), patchBody, "clear-custom"), http.StatusNoContent)
	checkCustom := decodeInventoryResponse[Motif](t, f.get(fmt.Sprintf("/api/products/%d/motifs/%d", virra.ID, vCustom.ID)))
	if checkCustom.Name != "Motif 004" {
		t.Fatalf("clearing custom name got %q, want Motif 004", checkCustom.Name)
	}

	// Deleting entire model cleans up product_motif_sequences safely (no FK error).
	emptyModelResp := f.json(http.MethodPost, "/api/products", `{"name":"Model Kosong","price":50000}`, "model-empty")
	requireInventoryStatus(t, emptyModelResp, http.StatusCreated)
	emptyModel := decodeInventoryResponse[Product](t, emptyModelResp)
	emptyPath := fmt.Sprintf("/api/products/%d", emptyModel.ID)
	mEmpty := f.createMotif(emptyPath, `[{"size":"All Size","stock":1}]`)
	delLastMotif := fmt.Sprintf(`{"name":"Motif 001","variants":[{"id":%d,"size":"All Size","stock":1}]}`, mEmpty.Variants[0].ID)
	requireInventoryStatus(t, f.json(http.MethodDelete, fmt.Sprintf("/api/products/%d/motifs/%d/permanent", emptyModel.ID, mEmpty.ID), delLastMotif, "del-last-motif"), http.StatusNoContent)
	afterLast := decodeInventoryResponse[Product](t, f.get(fmt.Sprintf("/api/products/%d", emptyModel.ID)))
	if len(afterLast.Motifs) != 0 {
		t.Fatalf("model should be empty and valid after deleting last motif: %+v", afterLast)
	}
	requireInventoryStatus(t, f.json(http.MethodDelete, fmt.Sprintf("/api/products/%d/permanent", emptyModel.ID), `{"name":"Model Kosong","variants":[]}`, "del-empty-model"), http.StatusNoContent)
	f.count("SELECT COUNT(*) FROM pragma_foreign_key_check", 0)
}

func TestPerModelMotifNumberingConcurrent(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	const count = 8
	var wg sync.WaitGroup
	errs := make(chan error, count)
	names := make(chan string, count)

	for i := 0; i < count; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			resp := f.json(http.MethodPost, model+"/motifs",
				`[{"name":"","variants":[{"size":"All Size","stock":1}]}]`, fmt.Sprintf("conc-%d", idx))
			if resp.Code != http.StatusCreated {
				errs <- fmt.Errorf("worker %d: status %d body %s", idx, resp.Code, resp.Body.String())
				return
			}
			var motifs []Motif
			if err := json.Unmarshal(resp.Body.Bytes(), &motifs); err != nil {
				errs <- err
				return
			}
			if len(motifs) != 1 {
				errs <- fmt.Errorf("worker %d: got %d motifs", idx, len(motifs))
				return
			}
			names <- motifs[0].Name
		}(i)
	}
	wg.Wait()
	close(errs)
	close(names)
	for err := range errs {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for name := range names {
		if seen[name] {
			t.Fatalf("duplicate auto motif name: %q", name)
		}
		seen[name] = true
	}
	for i := 1; i <= count; i++ {
		want := fmt.Sprintf("Motif %03d", i)
		if !seen[want] {
			t.Fatalf("missing expected sequence %q; got %v", want, seen)
		}
	}
}

func TestMigrationV6ToV7PreservesExistingMotifNames(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("PRAGMA foreign_keys = ON"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 6; i++ {
		if _, err := db.Exec(migrations[i]); err != nil {
			t.Fatalf("apply migration %d: %v", i+1, err)
		}
	}
	if _, err := db.Exec("PRAGMA user_version = 6"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO products (id, name, price) VALUES (1, 'Virra', 70000), (2, 'Nanda', 75000);
		INSERT INTO motifs (id, product_id, name, image_url) VALUES (1, 1, 'Motif 001', ''), (2, 2, 'Motif 002', '');`); err != nil {
		t.Fatal(err)
	}
	if err := migrateDatabase(db); err != nil {
		t.Fatalf("migrate v6->v7: %v", err)
	}
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil || version != 7 {
		t.Fatalf("schema version = %d, %v; want 7", version, err)
	}
	// Existing names untouched.
	var name1, name2 string
	if err := db.QueryRow("SELECT name FROM motifs WHERE id=1").Scan(&name1); err != nil || name1 != "Motif 001" {
		t.Fatalf("motif 1 name = %q, %v", name1, err)
	}
	if err := db.QueryRow("SELECT name FROM motifs WHERE id=2").Scan(&name2); err != nil || name2 != "Motif 002" {
		t.Fatalf("motif 2 name = %q, %v", name2, err)
	}
	// Seeded sequences prevent collisions.
	var seq1, seq2 int
	if err := db.QueryRow("SELECT last_number FROM product_motif_sequences WHERE product_id=1").Scan(&seq1); err != nil || seq1 != 1 {
		t.Fatalf("seq1 = %d, %v; want 1", seq1, err)
	}
	if err := db.QueryRow("SELECT last_number FROM product_motif_sequences WHERE product_id=2").Scan(&seq2); err != nil || seq2 != 2 {
		t.Fatalf("seq2 = %d, %v; want 2", seq2, err)
	}
}

func (f *inventoryFixture) createMotifNamed(productID int, name, variants string) Motif {
	f.t.Helper()
	resp := f.json(http.MethodPost, fmt.Sprintf("/api/products/%d/motifs", productID),
		fmt.Sprintf(`[{"name":%q,"variants":%s}]`, name, variants), "named-"+strings.ReplaceAll(fmt.Sprintf("%d-%s", productID, name), " ", "-"))
	requireInventoryStatus(f.t, resp, http.StatusCreated)
	return decodeInventoryResponse[[]Motif](f.t, resp)[0]
}
