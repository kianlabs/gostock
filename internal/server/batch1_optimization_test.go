package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/kianlabs/gostock/internal/backup"
	"github.com/kianlabs/gostock/internal/customers"
	"github.com/kianlabs/gostock/internal/inventory"
	"github.com/kianlabs/gostock/internal/notifications"
	"github.com/kianlabs/gostock/internal/orders"
)

func TestPhotoCacheAuthAndLogoutSafety(t *testing.T) {
	f := newInventoryFixture(t)
	admin := testAdmin(t, f.db, false)
	model := f.createModel()
	motifRes := f.multipart("POST", model+"/motifs", `[{"name":"","variants":[{"size":"M","stock":3}]}]`, "photo-cache-motif", testInventoryPoster(t, 55))
	requireInventoryStatus(t, motifRes, http.StatusCreated)
	var createdMotifs []inventory.Motif
	if err := json.Unmarshal(motifRes.Body.Bytes(), &createdMotifs); err != nil {
		t.Fatal(err)
	}
	created := createdMotifs[0]
	if created.ThumbnailURL == "" {
		t.Fatal("expected thumbnail URL")
	}

	router := New(f.db, testFrontendDir(t), admin, notifications.NewEphemeral(f.db))

	// 1. Unauthenticated photo request MUST be 401 + private, no-store.
	unauth := authTestRequest(router, "GET", created.ThumbnailURL, "", nil, "")
	requireInventoryStatus(t, unauth, http.StatusUnauthorized)
	if got := unauth.Header().Get("Cache-Control"); got != "private, no-store" {
		t.Fatalf("unauth photo Cache-Control = %q, want private, no-store", got)
	}

	// 2. Authenticated GET photo -> 200 with bounded private cache + Vary: Cookie + ETag.
	session := authTestLogin(t, router, authFixturePIN)
	res := authTestRequest(router, "GET", created.ThumbnailURL, "", session, "")
	requireInventoryStatus(t, res, http.StatusOK)
	if got := res.Header().Get("Cache-Control"); got != "private, max-age=300, must-revalidate" {
		t.Fatalf("auth photo Cache-Control = %q", got)
	}
	if got := res.Header().Get("Vary"); got != "Cookie" {
		t.Fatalf("auth photo Vary = %q, want Cookie", got)
	}
	etag := res.Header().Get("ETag")
	if etag == "" {
		t.Fatal("expected ETag header")
	}

	// 3. Authenticated HEAD -> 200 with matching Content-Length and empty body.
	head := authTestRequest(router, "HEAD", created.ThumbnailURL, "", session, "")
	requireInventoryStatus(t, head, http.StatusOK)
	if head.Body.Len() != 0 || head.Header().Get("Content-Length") != fmt.Sprintf("%d", res.Body.Len()) {
		t.Fatalf("HEAD mismatch: len=%d cl=%q want=%d", head.Body.Len(), head.Header().Get("Content-Length"), res.Body.Len())
	}

	// 4. Authenticated If-None-Match -> 304 without body.
	req304 := httptest.NewRequest("GET", created.ThumbnailURL, nil)
	req304.AddCookie(session)
	req304.Header.Set("If-None-Match", etag)
	res304 := httptest.NewRecorder()
	router.ServeHTTP(res304, req304)
	requireInventoryStatus(t, res304, http.StatusNotModified)
	if res304.Body.Len() != 0 {
		t.Fatalf("304 returned body len=%d", res304.Body.Len())
	}
	if got := res304.Header().Get("Cache-Control"); got != "private, max-age=300, must-revalidate" {
		t.Fatalf("304 Cache-Control = %q", got)
	}

	// 5. Missing SHA-256 with matching If-None-Match -> 404 + private, no-store.
	missingID := strings.Repeat("a", 64)
	reqMissing := httptest.NewRequest("GET", "/api/photos/"+missingID+"?thumbnail=1", nil)
	reqMissing.AddCookie(session)
	reqMissing.Header.Set("If-None-Match", fmt.Sprintf("%q", missingID+"-true"))
	resMissing := httptest.NewRecorder()
	router.ServeHTTP(resMissing, reqMissing)
	requireInventoryStatus(t, resMissing, http.StatusNotFound)
	if got := resMissing.Header().Get("Cache-Control"); got != "private, no-store" {
		t.Fatalf("missing photo Cache-Control = %q", got)
	}

	// 6. Logout emits Clear-Site-Data: "cache" and revokes subsequent photo access.
	logout := authTestRequest(router, "POST", "/api/auth/logout", "", session, "")
	requireInventoryStatus(t, logout, http.StatusNoContent)
	if got := logout.Header().Get("Clear-Site-Data"); got != `"cache"` {
		t.Fatalf("logout Clear-Site-Data = %q, want \"cache\"", got)
	}
	afterLogout := authTestRequest(router, "GET", created.ThumbnailURL, "", session, "")
	requireInventoryStatus(t, afterLogout, http.StatusUnauthorized)
	if got := afterLogout.Header().Get("Cache-Control"); got != "private, no-store" {
		t.Fatalf("post-logout Cache-Control = %q", got)
	}
	if got := afterLogout.Header().Get("Clear-Site-Data"); got != `"cache"` {
		t.Fatalf("post-logout Clear-Site-Data = %q", got)
	}

	// 7. Lock also emits Clear-Site-Data: "cache".
	session2 := authTestLogin(t, router, authFixturePIN)
	lock := authTestRequest(router, "POST", "/api/auth/lock", "", session2, "")
	requireInventoryStatus(t, lock, http.StatusNoContent)
	if got := lock.Header().Get("Clear-Site-Data"); got != `"cache"` {
		t.Fatalf("lock Clear-Site-Data = %q, want \"cache\"", got)
	}
}

func TestUndoProductAtomicIdempotentAndGuards(t *testing.T) {
	f := newInventoryFixture(t)

	// Create empty model & undo with idempotent replay.
	res := f.json("POST", "/api/products", `{"name":"Salah Model","price":80000}`, "create-p1")
	requireInventoryStatus(t, res, http.StatusCreated)
	var p1 inventory.Product
	if err := json.Unmarshal(res.Body.Bytes(), &p1); err != nil {
		t.Fatal(err)
	}
	undoBody := fmt.Sprintf(`{"name":%q,"price":%d,"image_url":%q}`, p1.Name, p1.Price, p1.ImageURL)
	requireInventoryStatus(t, f.json("POST", fmt.Sprintf("/api/products/%d/undo", p1.ID), undoBody, "undo-p1"), http.StatusNoContent)
	// Replay (timeout retry) must return 204 cleanly.
	requireInventoryStatus(t, f.json("POST", fmt.Sprintf("/api/products/%d/undo", p1.ID), undoBody, "undo-p1"), http.StatusNoContent)
	f.count("SELECT COUNT(*) FROM products", 0)

	// Guard: if a motif was added concurrently, undo model MUST fail 409.
	res2 := f.json("POST", "/api/products", `{"name":"Model Ada Motif","price":85000}`, "create-p2")
	requireInventoryStatus(t, res2, http.StatusCreated)
	var p2 inventory.Product
	if err := json.Unmarshal(res2.Body.Bytes(), &p2); err != nil {
		t.Fatal(err)
	}
	f.createMotif(fmt.Sprintf("/api/products/%d", p2.ID), `[{"size":"M","stock":2}]`)
	undoBody2 := fmt.Sprintf(`{"name":%q,"price":%d,"image_url":%q}`, p2.Name, p2.Price, p2.ImageURL)
	requireInventoryStatus(t, f.json("POST", fmt.Sprintf("/api/products/%d/undo", p2.ID), undoBody2, "undo-p2"), http.StatusConflict)
	f.count("SELECT COUNT(*) FROM products", 1)
}

func TestUndoMotifsBatchAtomicABAAndOrderProtection(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()

	buildUndoPayload := func(motifs []inventory.Motif) string {
		type vSnap struct {
			ID    int    `json:"id"`
			Size  string `json:"size"`
			Price int    `json:"price"`
			Stock int    `json:"stock"`
		}
		type mSnap struct {
			ID       int     `json:"id"`
			Name     string  `json:"name"`
			ImageURL string  `json:"image_url"`
			Variants []vSnap `json:"variants"`
		}
		out := make([]mSnap, 0, len(motifs))
		for _, m := range motifs {
			vs := make([]vSnap, 0, len(m.Variants))
			for _, v := range m.Variants {
				vs = append(vs, vSnap{ID: v.ID, Size: v.Size, Price: v.Price, Stock: v.Stock})
			}
			out = append(out, mSnap{ID: m.ID, Name: m.Name, ImageURL: m.ImageURL, Variants: vs})
		}
		b, err := json.Marshal(map[string]any{"motifs": out})
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}

	// 1. Batch create 2 motifs -> undo batch atomically -> replay same key -> 204.
	batchRes := f.multipart("POST", model+"/motifs",
		`[{"name":"","variants":[{"size":"M","stock":4}]},{"name":"","variants":[{"size":"L","stock":3}]}]`,
		"batch-create-1", testInventoryPoster(t, 10), testInventoryPoster(t, 20))
	requireInventoryStatus(t, batchRes, http.StatusCreated)
	var batch1 []inventory.Motif
	if err := json.Unmarshal(batchRes.Body.Bytes(), &batch1); err != nil {
		t.Fatal(err)
	}
	payload1 := buildUndoPayload(batch1)
	requireInventoryStatus(t, f.json("POST", model+"/motifs/undo", payload1, "undo-batch-1"), http.StatusNoContent)
	requireInventoryStatus(t, f.json("POST", model+"/motifs/undo", payload1, "undo-batch-1"), http.StatusNoContent)
	f.count("SELECT COUNT(*) FROM motifs", 0)
	f.count("SELECT COUNT(*) FROM variants", 0)
	f.count("SELECT COUNT(*) FROM inventory_photos", 0)

	// 2. ABA protection: stock changed 5 -> 3 -> 5 (returns to original number) MUST reject undo with 409!
	abaMotif := f.createMotif(model, `[{"size":"M","stock":5}]`)
	vID := abaMotif.Variants[0].ID
	requireInventoryStatus(t, f.json("POST", model+"/stock",
		fmt.Sprintf(`{"reason":"koreksi","changes":[{"variant_id":%d,"quantity":3,"expected_physical":5,"expected_size":"M"}]}`, vID),
		"aba-down"), http.StatusOK)
	requireInventoryStatus(t, f.json("POST", model+"/stock",
		fmt.Sprintf(`{"reason":"barang_masuk","changes":[{"variant_id":%d,"quantity":2,"expected_physical":3,"expected_size":"M"}]}`, vID),
		"aba-up"), http.StatusOK)
	requireInventoryStatus(t, f.json("POST", model+"/motifs/undo", buildUndoPayload([]inventory.Motif{abaMotif}), "undo-aba"), http.StatusConflict)
	f.count("SELECT COUNT(*) FROM motifs WHERE id="+fmt.Sprintf("%d", abaMotif.ID), 1)

	// 3. All-or-nothing batch with Keep/order on second motif + cancelled Keep ABA.
	batchRes2 := f.multipart("POST", model+"/motifs",
		`[{"name":"","variants":[{"size":"M","stock":4}]},{"name":"","variants":[{"size":"M","stock":4}]}]`,
		"batch-create-2", testInventoryPoster(t, 30), testInventoryPoster(t, 40))
	requireInventoryStatus(t, batchRes2, http.StatusCreated)
	var batch2 []inventory.Motif
	if err := json.Unmarshal(batchRes2.Body.Bytes(), &batch2); err != nil {
		t.Fatal(err)
	}
	cust := createMVPCustomer(t, f, customers.CustomerInput{Name: "Pelanggan Undo", Phone: "081234567899"})
	orderBody, err := json.Marshal(mvpOrderInput(cust.ID, orders.OrderSelection{VariantID: batch2[1].Variants[0].ID, Quantity: 1}))
	if err != nil {
		t.Fatal(err)
	}
	orderRes := f.json("POST", "/api/orders", string(orderBody), "order-keep-m2")
	requireInventoryStatus(t, orderRes, http.StatusCreated)
	var createdOrder orders.Order
	if err := json.Unmarshal(orderRes.Body.Bytes(), &createdOrder); err != nil {
		t.Fatal(err)
	}

	// Undo batch must reject 409 AND keep BOTH motifs intact.
	requireInventoryStatus(t, f.json("POST", model+"/motifs/undo", buildUndoPayload(batch2), "undo-batch-ordered"), http.StatusConflict)
	f.count(fmt.Sprintf("SELECT COUNT(*) FROM motifs WHERE id IN (%d,%d)", batch2[0].ID, batch2[1].ID), 2)

	// Even after cancelling Keep (reserved returns to 0, stock back to 4), undo MUST STILL reject 409!
	detailRes := f.json("GET", fmt.Sprintf("/api/orders/%d", createdOrder.ID), "", "")
	requireInventoryStatus(t, detailRes, http.StatusOK)
	var detail orders.OrderDetail
	if err := json.Unmarshal(detailRes.Body.Bytes(), &detail); err != nil {
		t.Fatal(err)
	}
	requireInventoryStatus(t, f.json("POST", fmt.Sprintf("/api/orders/%d/actions", createdOrder.ID),
		fmt.Sprintf(`{"action":"cancel","expected_revision":%d}`, detail.Revision), "cancel-keep-m2"), http.StatusOK)
	requireInventoryStatus(t, f.json("POST", model+"/motifs/undo", buildUndoPayload(batch2), "undo-batch-after-cancel"), http.StatusConflict)
	f.count(fmt.Sprintf("SELECT COUNT(*) FROM motifs WHERE id IN (%d,%d)", batch2[0].ID, batch2[1].ID), 2)

	// 4. Concurrent undo with two different keys -> exactly one 204 and one 409.
	raceMotif := f.createMotif(model, `[{"size":"XL","stock":2}]`)
	racePayload := buildUndoPayload([]inventory.Motif{raceMotif})
	codes := make(chan int, 2)
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		key := fmt.Sprintf("race-motif-undo-%d", i)
		go func() {
			defer wg.Done()
			res := sendInventoryRequest(f.router, "POST", model+"/motifs/undo", "application/json", key, strings.NewReader(racePayload))
			codes <- res.Code
		}()
	}
	wg.Wait()
	close(codes)
	var okCount, conflictCount int
	for code := range codes {
		if code == http.StatusNoContent {
			okCount++
		} else if code == http.StatusConflict {
			conflictCount++
		} else {
			t.Fatalf("unexpected concurrent status %d", code)
		}
	}
	if okCount != 1 || conflictCount != 1 {
		t.Fatalf("concurrent motif undo: ok=%d conflict=%d, want 1 and 1", okCount, conflictCount)
	}
}

func TestUndoStockABAPreservationAndConcurrency(t *testing.T) {
	f := newInventoryFixture(t)
	model := f.createModel()
	motif := f.createMotif(model, `[{"size":"M","stock":10},{"size":"L","stock":8}]`)
	vM, vL := motif.Variants[0].ID, motif.Variants[1].ID

	// 1. Restock both variants and verify receipts.
	restockRes := f.json("POST", model+"/stock",
		fmt.Sprintf(`{"reason":"barang_masuk","changes":[{"variant_id":%d,"quantity":5,"expected_size":"M"},{"variant_id":%d,"quantity":3,"expected_size":"L"}]}`, vM, vL),
		"restock-1")
	requireInventoryStatus(t, restockRes, http.StatusOK)
	var result inventory.StockResult
	if err := json.Unmarshal(restockRes.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Updated != 2 || len(result.Receipts) != 2 {
		t.Fatalf("unexpected restock result: %+v", result)
	}
	undoPayload, err := json.Marshal(map[string]any{"changes": result.Receipts})
	if err != nil {
		t.Fatal(err)
	}

	// 2. Undo restock -> restores 10 & 8, preserves original barang_masuk movements and appends koreksi movements.
	requireInventoryStatus(t, f.json("POST", model+"/stock/undo", string(undoPayload), "undo-stock-1"), http.StatusOK)
	// Replay with same Idempotency-Key -> 200 without double-reversing!
	requireInventoryStatus(t, f.json("POST", model+"/stock/undo", string(undoPayload), "undo-stock-1"), http.StatusOK)
	// Second undo with DIFFERENT key -> 409 Conflict!
	requireInventoryStatus(t, f.json("POST", model+"/stock/undo", string(undoPayload), "undo-stock-dup"), http.StatusConflict)

	var stockM, stockL int
	if err := f.db.QueryRow("SELECT stock FROM variants WHERE id=?", vM).Scan(&stockM); err != nil {
		t.Fatal(err)
	}
	if err := f.db.QueryRow("SELECT stock FROM variants WHERE id=?", vL).Scan(&stockL); err != nil {
		t.Fatal(err)
	}
	if stockM != 10 || stockL != 8 {
		t.Fatalf("after undo stock M=%d L=%d, want 10 and 8", stockM, stockL)
	}
	// History preserved: 2 stok_awal + 2 barang_masuk + 2 koreksi = 6 rows.
	f.count("SELECT COUNT(*) FROM stock_movements", 6)

	// 3. ABA test: restock +5 (10 -> 15), then -3 (15 -> 12), then +3 (12 -> 15 back to exact same value!) -> undo MUST fail 409!
	restockABA := f.json("POST", model+"/stock",
		fmt.Sprintf(`{"reason":"barang_masuk","changes":[{"variant_id":%d,"quantity":5,"expected_size":"M"}]}`, vM),
		"restock-aba")
	requireInventoryStatus(t, restockABA, http.StatusOK)
	var abaRes inventory.StockResult
	if err := json.Unmarshal(restockABA.Body.Bytes(), &abaRes); err != nil {
		t.Fatal(err)
	}
	requireInventoryStatus(t, f.json("POST", model+"/stock",
		fmt.Sprintf(`{"reason":"koreksi","changes":[{"variant_id":%d,"quantity":12,"expected_physical":15,"expected_size":"M"}]}`, vM),
		"aba-mid-down"), http.StatusOK)
	requireInventoryStatus(t, f.json("POST", model+"/stock",
		fmt.Sprintf(`{"reason":"barang_masuk","changes":[{"variant_id":%d,"quantity":3,"expected_size":"M"}]}`, vM),
		"aba-mid-up"), http.StatusOK)
	abaUndoPayload, _ := json.Marshal(map[string]any{"changes": abaRes.Receipts})
	requireInventoryStatus(t, f.json("POST", model+"/stock/undo", string(abaUndoPayload), "undo-stock-aba"), http.StatusConflict)
	if err := f.db.QueryRow("SELECT stock FROM variants WHERE id=?", vM).Scan(&stockM); err != nil {
		t.Fatal(err)
	}
	if stockM != 15 {
		t.Fatalf("ABA stock mutated unexpectedly: got %d want 15", stockM)
	}

	// 4. Concurrent stock undo with two different keys -> exactly one 200 and one 409.
	restockRace := f.json("POST", model+"/stock",
		fmt.Sprintf(`{"reason":"barang_masuk","changes":[{"variant_id":%d,"quantity":4,"expected_size":"L"}]}`, vL),
		"restock-race")
	requireInventoryStatus(t, restockRace, http.StatusOK)
	var raceRes inventory.StockResult
	if err := json.Unmarshal(restockRace.Body.Bytes(), &raceRes); err != nil {
		t.Fatal(err)
	}
	raceUndoPayload, _ := json.Marshal(map[string]any{"changes": raceRes.Receipts})
	codes := make(chan int, 2)
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		key := fmt.Sprintf("undo-race-%d", i)
		go func() {
			defer wg.Done()
			res := sendInventoryRequest(f.router, "POST", model+"/stock/undo", "application/json", key, strings.NewReader(string(raceUndoPayload)))
			codes <- res.Code
		}()
	}
	wg.Wait()
	close(codes)
	var okCount, conflictCount int
	for code := range codes {
		if code == http.StatusOK {
			okCount++
		} else if code == http.StatusConflict {
			conflictCount++
		} else {
			t.Fatalf("unexpected status %d", code)
		}
	}
	if okCount != 1 || conflictCount != 1 {
		t.Fatalf("concurrent stock undo: ok=%d conflict=%d, want 1 and 1", okCount, conflictCount)
	}
	if err := f.db.QueryRow("SELECT stock FROM variants WHERE id=?", vL).Scan(&stockL); err != nil {
		t.Fatal(err)
	}
	if stockL != 8 {
		t.Fatalf("after concurrent undo stock L=%d, want 8", stockL)
	}

	// 5. Backup verification must pass after all undo operations.
	snapPath := filepath.Join(t.TempDir(), "after-undo.db")
	var dbPath string
	if err := f.db.QueryRow("PRAGMA database_list").Scan(new(int), new(string), &dbPath); err != nil {
		t.Fatal(err)
	}
	if err := backup.Create(context.Background(), dbPath, snapPath); err != nil {
		t.Fatalf("backup.Create failed: %v", err)
	}
	if err := backup.Verify(context.Background(), snapPath); err != nil {
		t.Fatalf("backup.Verify failed: %v", err)
	}
}
