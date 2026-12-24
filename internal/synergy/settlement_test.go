package synergy

import (
	"testing"

	"github.com/kianlabs/gostock/internal/orders"
)

func previewItem(share, deduction int64) orders.SynergyItem {
	return orders.SynergyItem{ShareTotal: &share, DeductionTotal: &deduction}
}

func TestPreviewFromCheckedArithmetic(t *testing.T) {
	half := maxAmount/2 + 1
	if _, _, _, _, _, err := previewFrom([]orders.SynergyItem{
		previewItem(half, 0), previewItem(half, 0),
	}, 0); err == nil {
		t.Fatal("gross overflow diterima")
	}
	// Potongan fabrikasi melebihi share membuktikan cek potongan sendiri,
	// bukan hanya ikut tertolak oleh cek gross.
	if _, _, _, _, _, err := previewFrom([]orders.SynergyItem{
		previewItem(1, half), previewItem(1, half),
	}, 0); err == nil {
		t.Fatal("deduction overflow diterima")
	}
	gross, deduction, due, creditApplied, cashDue, err := previewFrom([]orders.SynergyItem{
		previewItem(maxAmount, maxAmount),
	}, maxAmount)
	if err != nil || gross != maxAmount || deduction != maxAmount || due != 0 || creditApplied != 0 || cashDue != 0 {
		t.Fatalf("tepat maxAmount = %d %d %d %d %d err=%v", gross, deduction, due, creditApplied, cashDue, err)
	}
	gross, deduction, due, creditApplied, cashDue, err = previewFrom([]orders.SynergyItem{
		previewItem(maxAmount, 0),
	}, maxAmount)
	if err != nil || gross != maxAmount || deduction != 0 || due != maxAmount ||
		creditApplied != maxAmount || cashDue != 0 {
		t.Fatalf("due tepat maxAmount tertutup kredit = %d %d %d %d %d err=%v",
			gross, deduction, due, creditApplied, cashDue, err)
	}
	if _, _, _, _, _, err := previewFrom(nil, maxAmount+1); err == nil {
		t.Fatal("kredit overflow diterima")
	}
}
