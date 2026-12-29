import assert from "node:assert/strict";
import test from "node:test";
import {
  DAILY_REPORT_CUTOFF_OPTIONS,
} from "./src/api/daily-report.ts";
import {
  formatWibDate,
  buildWhatsAppClickToChat,
  formatPhoneDisplay,
  formatSignedRupiah,
  formatThousandsExact,
  MAX_WA_URL_LENGTH,
  normalizeIndonesianMobile,
  shiftWibDate,
} from "./src/lib/daily-report.ts";
import {
  activeTabFromHash,
  getSectionReturnHash,
  recordNavigation,
  resetNavigationForTests,
} from "./src/lib/navigation.ts";

test("normalisasi nomor WhatsApp Indonesia mengikuti aturan backend", () => {
  assert.equal(normalizeIndonesianMobile("081234567890"), "6281234567890");
  assert.equal(normalizeIndonesianMobile("+62 812-3456-7890"), "6281234567890");
  assert.equal(normalizeIndonesianMobile("6281234567890"), "6281234567890");
  assert.equal(normalizeIndonesianMobile("812 3456 7890"), "6281234567890");
  assert.equal(normalizeIndonesianMobile(""), undefined);
  assert.equal(normalizeIndonesianMobile("0211234567"), undefined);
  assert.equal(normalizeIndonesianMobile("0812"), undefined);
  assert.equal(normalizeIndonesianMobile("abc"), undefined);
  assert.equal(formatPhoneDisplay("6281234567890"), "+62 8123-4567-890");
});

test("tautan WhatsApp Click to Chat meng-encode newline & karakter khusus persis sama dengan pratinjau", () => {
  const preview = [
    "*RABU, 23 DESEMBER 2026*",
    "",
    "*STOK SENDIRI*",
    "1 pcs",
    "",
    "*DINAN*",
    "oneset 7/8 60",
    "aisyah dress 3x85=255",
    "━━━━━━━━━━━━━━",
    "Kewajiban setoran: 1.415.000",
    "Rekap oleh gostock.",
  ].join("\n");

  const plan = buildWhatsAppClickToChat("0812-3456-7890", preview);
  assert.ok(plan);
  assert.equal(plan.phone, "6281234567890");
  assert.equal(plan.chatOnlyUrl, "https://wa.me/6281234567890");
  assert.equal(plan.tooLongForUrl, false);
  assert.ok(plan.url.startsWith("https://wa.me/6281234567890?text="));

  const decoded = decodeURIComponent(plan.url.slice("https://wa.me/6281234567890?text=".length));
  assert.equal(decoded, preview);
});

test("pesan panjang terdeteksi terlalu panjang untuk URL dan nomor tidak valid mengembalikan undefined", () => {
  assert.equal(buildWhatsAppClickToChat("", "isi"), undefined);
  assert.equal(buildWhatsAppClickToChat("02199999", "isi"), undefined);

  const huge = "baris barang panjang 3x85=255\n".repeat(120);
  const plan = buildWhatsAppClickToChat("081234567890", huge);
  assert.ok(plan);
  assert.ok(plan.url.length > MAX_WA_URL_LENGTH);
  assert.equal(plan.tooLongForUrl, true);
});

test("pergeseran tanggal WIB dan format nominal ribuan tanpa pembulatan", () => {
  assert.equal(shiftWibDate("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftWibDate("2026-01-01", -1), "2025-12-31");
  assert.equal(shiftWibDate("2026-03-01", -1), "2026-02-28");

  assert.equal(formatThousandsExact(75000), "75");
  assert.equal(formatThousandsExact(255000), "255");
  assert.equal(formatThousandsExact(75500), "75,5");
  assert.equal(formatThousandsExact(75125), "75,125");
  assert.equal(formatThousandsExact(-75500), "-75,5");
  assert.equal(formatSignedRupiah(-50000), "-Rp50.000");
  assert.equal(formatSignedRupiah(1415000), "Rp1.415.000");
});

test("navigasi Rekap Harian aktif di tab Menu dan kembali ke Menu", () => {
  assert.equal(activeTabFromHash("#/rekap"), "menu");
  assert.equal(activeTabFromHash("#/rekap?tanggal=2026-12-23"), "menu");
  resetNavigationForTests("#/menu");
  recordNavigation("#/rekap");
  assert.equal(getSectionReturnHash("rekap", "#/menu"), "#/menu");
});

test("pilihan cutoff Rekap Harian tepat 15.00, 15.30, dan 16.00 WIB", () => {
  assert.deepEqual(
    DAILY_REPORT_CUTOFF_OPTIONS.map((o) => o.id),
    ["15:00", "15:30", "16:00"],
  );
  assert.deepEqual(
    DAILY_REPORT_CUTOFF_OPTIONS.map((o) => o.label),
    ["15.00 WIB", "15.30 WIB", "16.00 WIB"],
  );
});

test("formatWibDate memakai nama hari dan bulan Indonesia", () => {
  assert.equal(formatWibDate("2026-12-27"), "Minggu, 27 Desember 2026");
  assert.equal(formatWibDate("2027-01-01"), "Jumat, 1 Januari 2027");
});
