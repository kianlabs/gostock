export const UPLOAD_MAX_SIDE = 1280;
export const UPLOAD_JPEG_QUALITY = 0.82;
export const UPLOAD_SKIP_BYTES = 350 * 1024;
export const MAX_UPLOAD_PHOTO_BYTES = 5 * 1024 * 1024;

export function fitPhotoDimensions(width: number, height: number, maxSide = UPLOAD_MAX_SIDE): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 };
  const longest = Math.max(width, height);
  if (longest <= maxSide) return { width, height };
  const scale = maxSide / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function jpegFileName(name: string): string {
  const base = name.replace(/\.[^/.]+$/, "").trim() || "foto";
  return `${base}.jpg`;
}

async function decodeImageSource(file: File): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Gagal membaca foto."));
      el.src = url;
    });
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

// Kompres dan kecilkan foto kamera iPhone di browser sebelum upload agar unggahan 4G jauh lebih cepat
// dan foto >5 MiB tidak langsung ditolak. Tetap aman: jika gagal atau sudah ringkas, pakai file asli.
export async function prepareUploadPhoto(file: File): Promise<File> {
  const isSupportedDirect = file.type === "image/jpeg" || file.type === "image/png";
  if (typeof document === "undefined") return file;
  if (isSupportedDirect && file.size > 0 && file.size <= UPLOAD_SKIP_BYTES) return file;

  try {
    const decoded = await decodeImageSource(file);
    try {
      const target = fitPhotoDimensions(decoded.width, decoded.height, UPLOAD_MAX_SIDE);
      if (target.width <= 0 || target.height <= 0) return file;
      if (isSupportedDirect && decoded.width <= UPLOAD_MAX_SIDE && decoded.height <= UPLOAD_MAX_SIDE && file.size <= UPLOAD_SKIP_BYTES) {
        return file;
      }
      const canvas = document.createElement("canvas");
      canvas.width = target.width;
      canvas.height = target.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, target.width, target.height);
      ctx.drawImage(decoded.source, 0, 0, target.width, target.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", UPLOAD_JPEG_QUALITY));
      if (!blob || blob.size === 0) return file;
      if (isSupportedDirect && blob.size >= file.size && file.size <= MAX_UPLOAD_PHOTO_BYTES) {
        return file;
      }
      return new File([blob], jpegFileName(file.name), { type: "image/jpeg", lastModified: file.lastModified });
    } finally {
      decoded.close();
    }
  } catch {
    return file;
  }
}
