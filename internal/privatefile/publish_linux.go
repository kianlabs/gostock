//go:build linux

package privatefile

import (
	"errors"
	"os"

	"golang.org/x/sys/unix"
)

// Publikasikan tanpa menimpa berkas lama. Jika SELinux Android menolak hard link dengan EACCES,
// gunakan renameat2 dengan RENAME_NOREPLACE agar berkas parsial tidak terlihat.
func Publish(src, dst string) error {
	err := os.Link(src, dst)
	if err == nil || !errors.Is(err, os.ErrPermission) {
		return err
	}
	return renameNoReplace(src, dst)
}

func renameNoReplace(src, dst string) error {
	if err := unix.Renameat2(unix.AT_FDCWD, src, unix.AT_FDCWD, dst, unix.RENAME_NOREPLACE); err != nil {
		return &os.LinkError{Op: "rename", Old: src, New: dst, Err: err}
	}
	return nil
}
