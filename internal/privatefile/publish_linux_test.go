package privatefile

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestRenameNoReplaceIsAtomicAndPreservesExisting(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "src")
	dst := filepath.Join(dir, "dst")
	if err := os.WriteFile(src, []byte("secret-payload"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := renameNoReplace(src, dst); err != nil {
		t.Fatalf("renameNoReplace failed: %v", err)
	}
	if _, err := os.Stat(src); !os.IsNotExist(err) {
		t.Fatalf("expected source to be removed after rename, got err=%v", err)
	}
	info, err := os.Stat(dst)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatalf("expected 0600 mode, got %o", info.Mode().Perm())
	}
	got, err := os.ReadFile(dst)
	if err != nil || string(got) != "secret-payload" {
		t.Fatalf("unexpected published contents: %q, %v", got, err)
	}
	if err := os.WriteFile(src, []byte("replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := renameNoReplace(src, dst); !errors.Is(err, os.ErrExist) {
		t.Fatalf("expected ErrExist when dst exists, got %v", err)
	}
	got, err = os.ReadFile(dst)
	if err != nil || string(got) != "secret-payload" {
		t.Fatalf("existing dst was overwritten: %q, %v", got, err)
	}
}
