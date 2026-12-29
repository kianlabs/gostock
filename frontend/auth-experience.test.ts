import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test from "node:test";
import { resolveAuthStage } from "./src/components/auth/auth-lifecycle.ts";

test("splash hanya tampil pada cold start dan tidak berulang saat warm resume atau sesi habis", () => {
  assert.equal(resolveAuthStage({
    initialized: false, hasAuth: false, isError: false, configured: false, authenticated: false, page: "app",
  }), "splash");

  assert.equal(resolveAuthStage({
    initialized: false, hasAuth: false, isError: true, configured: false, authenticated: false, page: "app",
  }), "splash-error");

  // Sesi valid langsung ke tujuan tanpa tahan splash.
  assert.equal(resolveAuthStage({
    initialized: true, hasAuth: true, isError: false, configured: true, authenticated: true, page: "app",
  }), "app");

  // Sesi tidak valid / berakhir langsung ke PIN screen.
  assert.equal(resolveAuthStage({
    initialized: true, hasAuth: true, isError: false, configured: true, authenticated: false, page: "app",
  }), "login");

  // Warm resume atau gagal koneksi setelah inisialisasi tidak mengulang splash.
  assert.equal(resolveAuthStage({
    initialized: true, hasAuth: false, isError: false, configured: false, authenticated: false, page: "app",
  }), "login");
  assert.equal(resolveAuthStage({
    initialized: true, hasAuth: false, isError: true, configured: false, authenticated: false, page: "app",
  }), "offline-error");

  // Alur ganti PIN, unlock transisi singkat, dan belum dikonfigurasi tetap utuh.
  assert.equal(resolveAuthStage({
    initialized: true, hasAuth: true, isError: false, configured: true, authenticated: true, page: "change",
  }), "change");
  assert.equal(resolveAuthStage({
    initialized: true, hasAuth: true, isError: false, configured: true, authenticated: false, page: "changed",
  }), "changed");
  assert.equal(resolveAuthStage({
    initialized: true, hasAuth: true, isError: false, configured: true, authenticated: true, page: "unlocking",
  }), "unlocking");
  assert.equal(resolveAuthStage({
    initialized: true, hasAuth: true, isError: false, configured: false, authenticated: false, page: "app",
  }), "unconfigured");
});

test("aset kain satin Dark dan Light tersedia lokal dalam WebP dan di bawah 150 kB", () => {
  const dark = statSync(new URL("./src/assets/splash-satin-dark.webp", import.meta.url));
  const light = statSync(new URL("./src/assets/splash-satin-light.webp", import.meta.url));
  assert.ok(dark.size > 5_000 && dark.size <= 150 * 1024, `dark satin size ${dark.size} out of budget`);
  assert.ok(light.size > 5_000 && light.size <= 150 * 1024, `light satin size ${light.size} out of budget`);
});

test("kontrak visual dan keamanan Obsidian Splash & PIN Screen terjaga", () => {
  const splash = readFileSync(new URL("./src/components/auth/splash-screen.tsx", import.meta.url), "utf8");
  const splashCss = readFileSync(new URL("./src/components/auth/splash-screen.css", import.meta.url), "utf8");
  const pinScreen = readFileSync(new URL("./src/components/auth/pin-screen.tsx", import.meta.url), "utf8");
  const pinCss = readFileSync(new URL("./src/components/auth/pin-screen.css", import.meta.url), "utf8");
  const pinFlow = readFileSync(new URL("./src/components/auth/pin-flow.tsx", import.meta.url), "utf8");
  const authGate = readFileSync(new URL("./src/components/auth/auth-gate.tsx", import.meta.url), "utf8");
  const indexCss = readFileSync(new URL("./src/index.css", import.meta.url), "utf8");

  // Splash branding & anti-slop
  assert.ok(splash.includes("gostock."));
  assert.ok(splash.includes("DANS LABEL"));
  assert.ok(splash.includes("Kelola stok, pesanan, dan operasional toko dalam satu tempat."));
  assert.doesNotMatch(splash, /get started|carousel|face\s?id/i);
  assert.ok(splashCss.includes("splash-satin-dark.webp"));
  assert.ok(splashCss.includes("splash-satin-light.webp"));
  assert.ok(splashCss.includes("prefers-reduced-motion"));

  // PIN Screen prompt, 6 indikator, keypad, tanpa Face ID & tanpa simpan PIN
  assert.ok(pinFlow.includes("Masukkan PIN Anda"));
  assert.ok(pinScreen.includes("Hapus digit"));
  assert.ok(pinScreen.includes("Delete"));
  assert.doesNotMatch(pinScreen + pinFlow, /face\s?id|biometric|ScanFace|localStorage|sessionStorage/i);
  assert.ok(pinCss.includes("prefers-reduced-motion"));
  assert.ok(pinCss.includes("min-height: 24px"));

  // Keamanan AuthGate dan pemulihan transaksi tetap utuh
  assert.ok(authGate.includes("sanitizePendingStorage()"));
  assert.ok(authGate.includes("BroadcastChannel"));
  assert.ok(authGate.includes("gostock:session-expired"));

  // Token Obsidian Dark & Light sesuai DESIGN.md
  assert.ok(indexCss.includes("--background: #101010"));
  assert.ok(indexCss.includes("--card: #1c1c1e"));
  assert.ok(indexCss.includes("--background: #f7f6f3"));
  assert.ok(indexCss.includes("--foreground: #171719"));
});
