package notifications

import (
	"crypto/elliptic"
	"encoding/base64"
	"net/netip"
	"net/url"
	"strings"

	"github.com/kianlabs/gostock/internal/httpapi"
)

// normalizeDeviceID menerima UUID kanonis (seperti crypto.randomUUID) dan
// mengembalikan bentuk huruf kecil. Nilai lain menjadi kosong: header
// X-Device-ID yang rusak tidak boleh menggagalkan mutasi pesanan, tetapi juga
// tidak boleh mengecualikan perangkat mana pun.
func normalizeDeviceID(raw string) string {
	if !validDeviceID(raw) {
		return ""
	}
	return strings.ToLower(raw)
}

func validDeviceID(raw string) bool {
	if len(raw) != 36 || raw == "00000000-0000-0000-0000-000000000000" {
		return false
	}
	for i, c := range raw {
		switch i {
		case 8, 13, 18, 23:
			if c != '-' {
				return false
			}
		default:
			isDigit := c >= '0' && c <= '9'
			isHex := (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')
			if !isDigit && !isHex {
				return false
			}
		}
	}
	return true
}

// allowedPushHost adalah daftar penyedia push yang dikenal. Endpoint di luar
// daftar ini ditolak saat registrasi dan sebelum pengiriman, sehingga server
// tidak dapat dipakai menembak alamat sembarang (SSRF).
func allowedPushHost(host string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	switch host {
	case "fcm.googleapis.com",
		"updates.push.services.mozilla.com",
		"web.push.apple.com":
		return true
	}
	// WNS memakai subdomain per wilayah, misalnya
	// sin.notify.windows.com. Host telanjang notify.windows.com bukan
	// endpoint yang sah.
	return strings.HasSuffix(host, ".notify.windows.com") &&
		len(host) > len(".notify.windows.com")
}

func validateEndpoint(raw string) (string, error) {
	if len(raw) == 0 || len(raw) > 2048 {
		return "", httpapi.InputError("Alamat langganan notifikasi tidak valid.")
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" || parsed.User != nil ||
		parsed.Fragment != "" || parsed.Host == "" {
		return "", httpapi.InputError("Alamat langganan notifikasi tidak valid.")
	}
	if port := parsed.Port(); port != "" && port != "443" {
		return "", httpapi.InputError("Alamat langganan notifikasi tidak valid.")
	}
	host := strings.ToLower(parsed.Hostname())
	if !allowedPushHost(host) {
		return "", httpapi.InputError("Penyedia notifikasi tidak didukung.")
	}
	// Bentuk kanonis tanpa port bawaan agar keunikan endpoint konsisten.
	parsed.Host = host
	return parsed.String(), nil
}

func decodeBase64URL(raw string) ([]byte, error) {
	if decoded, err := base64.RawURLEncoding.DecodeString(raw); err == nil {
		return decoded, nil
	}
	return base64.URLEncoding.DecodeString(raw)
}

// validateKeys memeriksa kunci langganan Push API: p256dh adalah titik
// tak-terkompresi P-256 (65 byte, awalan 0x04, benar-benar pada kurva) dan
// auth adalah rahasia 16 byte. Keduanya dinormalisasi ke base64url tanpa
// padding.
func validateKeys(p256dh, auth string) (string, string, error) {
	publicKey, err := decodeBase64URL(strings.TrimSpace(p256dh))
	if err != nil || len(publicKey) != 65 || publicKey[0] != 0x04 {
		return "", "", httpapi.InputError("Kunci notifikasi tidak valid.")
	}
	if x, y := elliptic.Unmarshal(elliptic.P256(), publicKey); x == nil ||
		!elliptic.P256().IsOnCurve(x, y) {
		return "", "", httpapi.InputError("Kunci notifikasi tidak valid.")
	}
	secret, err := decodeBase64URL(strings.TrimSpace(auth))
	if err != nil || len(secret) != 16 {
		return "", "", httpapi.InputError("Kunci notifikasi tidak valid.")
	}
	return base64.RawURLEncoding.EncodeToString(publicKey),
		base64.RawURLEncoding.EncodeToString(secret), nil
}

// isPublicIP menolak alamat privat, loopback, link-local, multicast, dan
// unspecified. Dipakai transport pengirim setelah resolusi DNS agar nama
// penyedia yang dibajak ke alamat internal tetap ditolak.
func isPublicIP(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.IsValid() && !ip.IsPrivate() && !ip.IsLoopback() &&
		!ip.IsLinkLocalUnicast() && !ip.IsLinkLocalMulticast() &&
		!ip.IsMulticast() && !ip.IsUnspecified()
}
