import assert from "node:assert/strict";
import test from "node:test";
import { fitPhotoDimensions, jpegFileName } from "./src/lib/photo-upload.ts";

test("fitPhotoDimensions menjaga rasio aspek dan tidak memperbesar foto kecil", () => {
  assert.deepEqual(fitPhotoDimensions(800, 1200, 1280), { width: 800, height: 1200 });
  assert.deepEqual(fitPhotoDimensions(3024, 4032, 1280), { width: 960, height: 1280 });
  assert.deepEqual(fitPhotoDimensions(4032, 3024, 1280), { width: 1280, height: 960 });
  assert.deepEqual(fitPhotoDimensions(0, 100, 1280), { width: 0, height: 0 });
});

test("jpegFileName menormalkan ekstensi ke .jpg dengan fallback aman", () => {
  assert.equal(jpegFileName("IMG_1234.HEIC"), "IMG_1234.jpg");
  assert.equal(jpegFileName("motif.png"), "motif.jpg");
  assert.equal(jpegFileName("   "), "foto.jpg");
});
