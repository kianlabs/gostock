package dailyreport

import (
	"regexp"
	"strings"

	"github.com/kianlabs/gostock/internal/httpapi"
)

var mobilePattern = regexp.MustCompile(`^628[0-9]{8,12}$`)

// NormalizePhone mengubah nomor seluler Indonesia (0812..., +62 812..., 62812...,
// 812...) ke format internasional tanpa plus untuk wa.me. Nomor lain ditolak.
func NormalizePhone(raw string) (string, error) {
	var digits strings.Builder
	for i, r := range strings.TrimSpace(raw) {
		switch {
		case r >= '0' && r <= '9':
			digits.WriteRune(r)
		case r == '+' && i == 0, r == ' ', r == '-', r == '(', r == ')', r == '.':
		default:
			return "", httpapi.InputError("Nomor WhatsApp hanya boleh berisi angka.")
		}
	}
	n := digits.String()
	switch {
	case strings.HasPrefix(n, "62"):
	case strings.HasPrefix(n, "0"):
		n = "62" + n[1:]
	case strings.HasPrefix(n, "8"):
		n = "62" + n
	}
	if !mobilePattern.MatchString(n) {
		return "", httpapi.InputError("Nomor WhatsApp tidak valid. Gunakan nomor seluler Indonesia, contoh 0812xxxxxxxx.")
	}
	return n, nil
}
