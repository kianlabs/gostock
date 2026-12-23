package server

import (
	"fmt"
	"net/http"
	"sync"
	"testing"

	"github.com/kianlabs/gostock/internal/inventory"
	"github.com/kianlabs/gostock/internal/notifications"
)

// createZeroStockMotif membuat motif lalu mengoreksi stoknya ke nol agar
// memenuhi aturan arsip (motif baru sendiri wajib berstok minimal 1).
func createZeroStockMotif(f inventoryFixture, modelPath string) inventory.Motif {
	f.t.Helper()
	created := f.createMotif(modelPath, `[{"size":"M","stock":1}]`)
	f.adjustStock(modelPath, created.Variants[0].ID, "koreksi", 0, 1)
	return created
}

// Arsip bersifat idempoten: percobaan ulang setelah respons hilang (atau
// arsip berulang) mengembalikan sukses selama resource memang sudah
// terarsip, sedangkan resource yang tidak ada tetap 404 dan aturan bisnis
// tetap berlaku untuk resource yang masih aktif.
func TestArchiveIdempotentRetry(t *testing.T) {
	f := newInventoryFixture(t)
	modelPath := f.createModel()
	motif := createZeroStockMotif(f, modelPath)
	motifPath := fmt.Sprintf("%s/motifs/%d", modelPath, motif.ID)

	// Aturan bisnis tetap menolak selagi masih aktif: produk dengan motif
	// aktif tidak bisa diarsipkan.
	requireInventoryStatus(t, f.json(http.MethodDelete, modelPath, "", ""), http.StatusConflict)

	// Arsip motif berhasil, lalu percobaan ulang (respons pertama hilang)
	// dan pengulangan berikutnya tetap sukses, bukan 404.
	requireInventoryStatus(t, f.json(http.MethodDelete, motifPath, "", ""), http.StatusNoContent)
	requireInventoryStatus(t, f.json(http.MethodDelete, motifPath, "", ""), http.StatusNoContent)
	requireInventoryStatus(t, f.json(http.MethodDelete, motifPath, "", ""), http.StatusNoContent)
	f.count("SELECT COUNT(*) FROM motifs WHERE archived_at IS NOT NULL", 1)

	// Sama untuk produk.
	requireInventoryStatus(t, f.json(http.MethodDelete, modelPath, "", ""), http.StatusNoContent)
	requireInventoryStatus(t, f.json(http.MethodDelete, modelPath, "", ""), http.StatusNoContent)
	f.count("SELECT COUNT(*) FROM products WHERE archived_at IS NOT NULL", 1)

	// Resource yang benar-benar tidak ada tetap 404, tidak dianggap sukses.
	requireInventoryStatus(t, f.json(http.MethodDelete, "/api/products/999999", "", ""), http.StatusNotFound)
	otherPath := f.createModel()
	requireInventoryStatus(t, f.json(http.MethodDelete, otherPath+"/motifs/999999", "", ""), http.StatusNotFound)

	// Motif milik produk lain tidak bisa diarsipkan lewat produk ini dan
	// tidak berubah state-nya.
	otherMotif := createZeroStockMotif(f, otherPath)
	requireInventoryStatus(t,
		f.json(http.MethodDelete, fmt.Sprintf("%s/motifs/%d", modelPath, otherMotif.ID), "", ""),
		http.StatusNotFound)
	f.count("SELECT COUNT(*) FROM motifs WHERE archived_at IS NULL", 1)

	// Motif berstok tetap ditolak aturan bisnis.
	stocked := f.createMotif(otherPath, `[{"size":"L","stock":2}]`)
	requireInventoryStatus(t,
		f.json(http.MethodDelete, fmt.Sprintf("%s/motifs/%d", otherPath, stocked.ID), "", ""),
		http.StatusConflict)
}

// Arsip bersamaan atas resource yang sama semuanya sukses dan state akhir
// tetap satu kali terarsip.
func TestArchiveConcurrent(t *testing.T) {
	f := newInventoryFixture(t)
	modelPath := f.createModel()
	motif := createZeroStockMotif(f, modelPath)
	motifPath := fmt.Sprintf("%s/motifs/%d", modelPath, motif.ID)

	archiveConcurrently := func(path string) {
		t.Helper()
		const attempts = 8
		statuses := make(chan int, attempts)
		var wg sync.WaitGroup
		for range attempts {
			wg.Add(1)
			go func() {
				defer wg.Done()
				statuses <- f.json(http.MethodDelete, path, "", "").Code
			}()
		}
		wg.Wait()
		close(statuses)
		for status := range statuses {
			if status != http.StatusNoContent {
				t.Fatalf("arsip serentak %s status = %d, seharusnya 204", path, status)
			}
		}
	}
	archiveConcurrently(motifPath)
	archiveConcurrently(modelPath)
	f.count("SELECT COUNT(*) FROM motifs WHERE archived_at IS NOT NULL", 1)
	f.count("SELECT COUNT(*) FROM products WHERE archived_at IS NOT NULL", 1)
}

// Idempotensi tidak membuka celah autentikasi: tanpa sesi, arsip resource
// yang sudah terarsip maupun yang tidak ada sama-sama ditolak 401.
func TestArchiveRequiresAuth(t *testing.T) {
	f := newInventoryFixture(t)
	modelPath := f.createModel()
	motif := createZeroStockMotif(f, modelPath)
	requireInventoryStatus(t,
		f.json(http.MethodDelete, fmt.Sprintf("%s/motifs/%d", modelPath, motif.ID), "", ""),
		http.StatusNoContent)
	requireInventoryStatus(t, f.json(http.MethodDelete, modelPath, "", ""), http.StatusNoContent)

	router := buildRouter(f.db, testAdmin(t, f.db, false), nil, notifications.NewEphemeral(f.db))
	for _, path := range []string{modelPath, "/api/products/999999"} {
		response := authTestRequest(router, http.MethodDelete, path, "", nil, "")
		requireInventoryStatus(t, response, http.StatusUnauthorized)
	}
}
