package notifications

import (
	"crypto/elliptic"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"path/filepath"

	"github.com/SherClockHolmes/webpush-go"
	"github.com/kianlabs/gostock/internal/privatefile"
)

// Keys adalah pasangan kunci VAPID. Private tidak pernah keluar dari server:
// tidak dicatat di log, tidak dikirim ke frontend, tidak masuk Git.
type Keys struct {
	Public  string `json:"public_key"`
	Private string `json:"private_key"`
}

const vapidFileName = "vapid-keys.json"

// LoadOrCreateKeys membaca pasangan VAPID persisten dari direktori data atau
// membuatnya sekali bila berkas belum ada (pola privatefile yang sama dengan
// pepper PIN: berkas sementara 0600 lalu publikasi atomik tanpa menimpa).
//
// Berkas yang hilang berarti kunci baru dibuat; langganan lama menjadi tidak
// valid karena terikat kunci publik lama, dan rekonsiliasi frontend
// mendaftarkan ulang perangkat. Berkas yang rusak justru menghentikan server:
// mengganti kunci diam-diam akan mematikan semua langganan tanpa jejak.
func LoadOrCreateKeys(dataDir string) (Keys, error) {
	keys, err := readKeys(dataDir)
	if !errors.Is(err, os.ErrNotExist) {
		return keys, err
	}
	private, public, err := webpush.GenerateVAPIDKeys()
	if err != nil {
		return Keys{}, fmt.Errorf("buat kunci VAPID: %w", err)
	}
	keys = Keys{Public: public, Private: private}
	payload, err := json.Marshal(keys)
	if err != nil {
		return Keys{}, err
	}
	if err := publishPrivateFile(filepath.Join(dataDir, vapidFileName), payload); err != nil {
		if errors.Is(err, os.ErrExist) {
			// Inisialisasi serentak: pakai berkas yang menang.
			return readKeys(dataDir)
		}
		return Keys{}, fmt.Errorf("simpan kunci VAPID: %w", err)
	}
	return keys, nil
}

func readKeys(dataDir string) (Keys, error) {
	path := filepath.Join(dataDir, vapidFileName)
	info, err := os.Lstat(path)
	if err != nil {
		return Keys{}, err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > 4096 {
		return Keys{}, errors.New("file kunci VAPID harus berupa file reguler privat (mode 0600)")
	}
	file, err := os.Open(path)
	if err != nil {
		return Keys{}, err
	}
	defer file.Close()
	payload, err := io.ReadAll(io.LimitReader(file, 4097))
	if err != nil {
		return Keys{}, err
	}
	var keys Keys
	if err := json.Unmarshal(payload, &keys); err != nil {
		return Keys{}, errors.New("isi file kunci VAPID tidak valid")
	}
	if err := keys.validate(); err != nil {
		return Keys{}, err
	}
	return keys, nil
}

func (k Keys) validate() error {
	private, err := decodeBase64URL(k.Private)
	if err != nil || len(private) != 32 {
		return errors.New("kunci privat VAPID tidak valid")
	}
	public, err := decodeBase64URL(k.Public)
	if err != nil || len(public) != 65 || public[0] != 0x04 {
		return errors.New("kunci publik VAPID tidak valid")
	}
	// Kunci publik harus benar-benar pasangan kunci privatnya.
	x, y := elliptic.P256().ScalarBaseMult(private)
	derived := elliptic.Marshal(elliptic.P256(), x, y)
	if base64.RawURLEncoding.EncodeToString(derived) !=
		base64.RawURLEncoding.EncodeToString(public) {
		return errors.New("pasangan kunci VAPID tidak cocok")
	}
	d := new(big.Int).SetBytes(private)
	if d.Sign() == 0 {
		return errors.New("kunci privat VAPID tidak valid")
	}
	return nil
}

func publishPrivateFile(destination string, payload []byte) error {
	dir := filepath.Dir(destination)
	file, err := os.CreateTemp(dir, ".gostock-private-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if err := file.Chmod(0600); err != nil {
		file.Close()
		return err
	}
	if _, err := file.Write(payload); err != nil {
		file.Close()
		return err
	}
	if err := file.Sync(); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	if err := privatefile.Publish(file.Name(), destination); err != nil {
		return err
	}
	dirFile, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer dirFile.Close()
	return dirFile.Sync()
}
