//go:build !linux

package privatefile

import (
	"os"
)

func Publish(src, dst string) error {
	return os.Link(src, dst)
}
