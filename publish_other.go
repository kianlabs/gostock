//go:build !linux

package main

import "os"

func publishNewFile(src, dst string) error {
	return os.Link(src, dst)
}
