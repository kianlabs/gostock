//go:build linux

package main

import (
	"errors"
	"os"

	"golang.org/x/sys/unix"
)

// publishNewFile publishes src at dst without overwriting an existing file.
// It uses a hard link first on standard Linux filesystems. On Android/Termux
// where SELinux blocks link(2) with EACCES, it falls back to kernel-atomic
// renameat2(RENAME_NOREPLACE) so interrupted operations can never leave a
// partial file at dst.
func publishNewFile(src, dst string) error {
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
