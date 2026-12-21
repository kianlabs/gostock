package main

import (
	"bufio"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"golang.org/x/crypto/argon2"
)

const adminPepperName = "admin-pin.pepper"
const adminPepperBytes = 32

func readAdminPepper(dataDir string) ([]byte, error) {
	path := filepath.Join(dataDir, adminPepperName)
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() != adminPepperBytes {
		return nil, errors.New("file pepper PIN harus berupa file reguler privat 32 byte (mode 0600)")
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	pepper, err := io.ReadAll(io.LimitReader(file, adminPepperBytes+1))
	if err != nil {
		return nil, err
	}
	if len(pepper) != adminPepperBytes {
		return nil, errors.New("ukuran pepper PIN tidak valid")
	}
	return pepper, nil
}

func createOrReadAdminPepper(dataDir string) ([]byte, error) {
	pepper, err := readAdminPepper(dataDir)
	if !errors.Is(err, os.ErrNotExist) {
		return pepper, err
	}
	pepper = make([]byte, adminPepperBytes)
	rand.Read(pepper)

	// Publish a fully written key only once. Concurrent initialization shares
	// the same published file; a partial write cannot become the active key.
	file, err := os.CreateTemp(dataDir, ".admin-pin-*")
	if err != nil {
		return nil, err
	}
	defer os.Remove(file.Name())
	_, writeErr := file.Write(pepper)
	if writeErr == nil {
		writeErr = file.Sync()
	}
	if err := errors.Join(writeErr, file.Close()); err != nil {
		return nil, err
	}
	if err := publishNewFile(file.Name(), filepath.Join(dataDir, adminPepperName)); err != nil {
		if errors.Is(err, os.ErrExist) {
			return readAdminPepper(dataDir)
		}
		return nil, err
	}
	// Persist the directory entry before storing a hash derived from the key.
	dir, err := os.Open(dataDir)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	if err := dir.Sync(); err != nil {
		return nil, err
	}
	return pepper, nil
}

func readConfirmedPIN(input io.Reader) (string, error) {
	if file, ok := input.(*os.File); ok {
		info, err := file.Stat()
		if err != nil {
			return "", err
		}
		if info.Mode()&os.ModeCharDevice != 0 {
			return "", errors.New("masukkan PIN dengan input tersembunyi, lalu teruskan PIN dan konfirmasi melalui stdin")
		}
	}
	scanner := bufio.NewScanner(input)
	scanner.Buffer(make([]byte, 32), 64)
	if !scanner.Scan() {
		return "", errors.New("PIN dan konfirmasi diperlukan pada dua baris stdin")
	}
	pin := scanner.Text()
	if !scanner.Scan() || !validAdminPIN(pin) || scanner.Text() != pin {
		return "", errors.New("PIN harus enam digit dan cocok dengan konfirmasi")
	}
	return pin, nil
}

func configureAdminPIN(ctx context.Context, db *sql.DB, dataDir string, input io.Reader, reset bool) error {
	a := &adminAuth{repo: NewProductRepository(db)}
	configured, err := a.configured(ctx)
	if err != nil {
		return err
	}
	if configured != reset {
		if configured {
			return errors.New("PIN sudah ada. Gunakan pin reset untuk pemulihan")
		}
		return errors.New("PIN belum ada. Gunakan pin init")
	}
	pin, err := readConfirmedPIN(input)
	if err != nil {
		return err
	}
	pepper, err := createOrReadAdminPepper(dataDir)
	if err != nil {
		return fmt.Errorf("siapkan pepper PIN: %w", err)
	}
	salt, hash := newPINHash(pin, pepper)
	return a.repo.transact(ctx, func(tx *sql.Tx) error {
		if reset {
			return rotateAdminPIN(ctx, tx, salt, hash, 0, "pin_recovered", time.Now().Unix())
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO admin_auth(id,pin_salt,pin_hash) VALUES (1,?,?)", salt, hash); err != nil {
			return err
		}
		return recordAdminEvent(ctx, tx, "pin_initialized", time.Now().Unix())
	})
}

func rotateAdminPIN(ctx context.Context, tx *sql.Tx, salt, hash []byte, revision int64, event string, now int64) error {
	var next int64
	err := tx.QueryRowContext(ctx, `UPDATE admin_auth SET pin_salt=?,pin_hash=?,revision=revision+1,
		failures=0,first_failure_at=0,blocked_until=0 WHERE id=1 AND (?=0 OR revision=?) RETURNING revision`,
		salt, hash, revision, revision).Scan(&next)
	if errors.Is(err, sql.ErrNoRows) {
		return errAuthSession
	}
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM admin_sessions"); err != nil {
		return err
	}
	return recordAdminEvent(ctx, tx, event, now)
}

func recordAdminEvent(ctx context.Context, tx *sql.Tx, event string, now int64) error {
	_, err := tx.ExecContext(ctx, "INSERT INTO admin_security_events(kind,created_at) VALUES (?,?)", event, now)
	return err
}

// Encrypted pepper backup: Argon2id-derived key + AES-256-GCM. The
// passphrase arrives on stdin (never argv, never printed); the backup file
// is published without overwriting and restored only when no pepper exists,
// so recovery can never silently replace the active key.
const pepperBackupMagic = "GOSTOCK-PEPPER-BACKUP-v1\n"

func readPassphrase(input io.Reader, confirm bool) ([]byte, error) {
	if file, ok := input.(*os.File); ok {
		info, err := file.Stat()
		if err != nil {
			return nil, err
		}
		if info.Mode()&os.ModeCharDevice != 0 {
			return nil, errors.New("masukkan frasa sandi melalui stdin, bukan terminal langsung")
		}
	}
	scanner := bufio.NewScanner(input)
	scanner.Buffer(make([]byte, 256), 1024)
	if !scanner.Scan() {
		return nil, errors.New("frasa sandi diperlukan pada baris pertama stdin")
	}
	passphrase := scanner.Text()
	if len(passphrase) < 12 {
		return nil, errors.New("frasa sandi minimal 12 karakter")
	}
	if confirm && (!scanner.Scan() || scanner.Text() != passphrase) {
		return nil, errors.New("frasa sandi dan konfirmasi tidak cocok")
	}
	return []byte(passphrase), nil
}

func pepperBackupKey(passphrase, salt []byte) []byte {
	return argon2.IDKey(passphrase, salt, 3, 64*1024, 2, 32)
}

func backupPepper(dataDir, destination string, input io.Reader) error {
	pepper, err := readAdminPepper(dataDir)
	if err != nil {
		return fmt.Errorf("baca pepper PIN: %w", err)
	}
	defer clear(pepper)
	passphrase, err := readPassphrase(input, true)
	if err != nil {
		return err
	}
	defer clear(passphrase)
	salt := make([]byte, 16)
	nonce := make([]byte, 12)
	rand.Read(salt)
	rand.Read(nonce)
	key := pepperBackupKey(passphrase, salt)
	defer clear(key)
	block, err := aes.NewCipher(key)
	if err != nil {
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}
	sealed := gcm.Seal(nil, nonce, pepper, []byte(pepperBackupMagic))
	payload := append([]byte(pepperBackupMagic), salt...)
	payload = append(payload, nonce...)
	payload = append(payload, sealed...)
	return publishPrivateFile(destination, payload)
}

func restorePepper(dataDir, source string, input io.Reader) error {
	if _, err := os.Lstat(filepath.Join(dataDir, adminPepperName)); err == nil {
		return errors.New("pepper PIN sudah ada; pemulihan tidak menimpa pepper aktif")
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	payload, err := os.ReadFile(source)
	if err != nil {
		return err
	}
	header := len(pepperBackupMagic) + 16 + 12
	if len(payload) <= header || string(payload[:len(pepperBackupMagic)]) != pepperBackupMagic {
		return errors.New("berkas bukan cadangan pepper GoStock yang valid")
	}
	passphrase, err := readPassphrase(input, false)
	if err != nil {
		return err
	}
	defer clear(passphrase)
	salt := payload[len(pepperBackupMagic) : len(pepperBackupMagic)+16]
	nonce := payload[len(pepperBackupMagic)+16 : header]
	key := pepperBackupKey(passphrase, salt)
	defer clear(key)
	block, err := aes.NewCipher(key)
	if err != nil {
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}
	pepper, err := gcm.Open(nil, nonce, payload[header:], []byte(pepperBackupMagic))
	if err != nil {
		return errors.New("frasa sandi salah atau cadangan pepper rusak")
	}
	defer clear(pepper)
	if len(pepper) != adminPepperBytes {
		return errors.New("isi cadangan pepper tidak valid")
	}
	return publishPrivateFile(filepath.Join(dataDir, adminPepperName), pepper)
}

// publishPrivateFile writes payload to a temp file in the destination
// directory and publishes it without overwriting an existing file.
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
	if err := publishNewFile(file.Name(), destination); err != nil {
		if errors.Is(err, os.ErrExist) {
			return errors.New("berkas tujuan sudah ada; tidak ditimpa")
		}
		return err
	}
	dirFile, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer dirFile.Close()
	return dirFile.Sync()
}
