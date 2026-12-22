package main

import (
	"testing"
)

func TestServeSettingsSafely(t *testing.T) {
	t.Setenv("GOSTOCK_TLS_CERT_FILE", "")
	t.Setenv("GOSTOCK_TLS_KEY_FILE", "")
	t.Setenv("GOSTOCK_SECURE_COOKIES", "")
	t.Setenv("GOSTOCK_ADDR", "localhost:9080")
	settings, err := readServerSettings()
	if err != nil || settings.addr != "127.0.0.1:9080" || settings.secureCookies {
		t.Fatalf("loopback without TLS: %+v, %v", settings, err)
	}

	t.Setenv("GOSTOCK_ADDR", "[::1]:9081")
	t.Setenv("GOSTOCK_SECURE_COOKIES", "1")
	settings, err = readServerSettings()
	if err != nil || settings.addr != "[::1]:9081" || !settings.secureCookies {
		t.Fatalf("loopback proxy config: %+v, %v", settings, err)
	}

	for _, address := range []string{":8080", "0.0.0.0:8080", "example.invalid:8080", "127.0.0.1:0", "127.0.0.1:http"} {
		t.Setenv("GOSTOCK_ADDR", address)
		if _, err := readServerSettings(); err == nil {
			t.Errorf("unsafe address %q accepted", address)
		}
	}

	t.Setenv("GOSTOCK_ADDR", "")
	t.Setenv("GOSTOCK_SECURE_COOKIES", "0")
	t.Setenv("GOSTOCK_TLS_CERT_FILE", "localhost-cert.pem")
	if _, err := readServerSettings(); err == nil {
		t.Fatal("accepted TLS without a key")
	}
	t.Setenv("GOSTOCK_TLS_KEY_FILE", "localhost-key.pem")
	settings, err = readServerSettings()
	if err != nil || !settings.secureCookies {
		t.Fatalf("direct TLS must require secure cookies: %+v, %v", settings, err)
	}
}
