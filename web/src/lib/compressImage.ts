export interface CompressedImageResult {
  file: File;
  originalBytes: number;
  compressedBytes: number;
}

/**
 * Automatically resizes and compresses any image in the browser before upload
 * so users never have to shrink camera photos manually.
 */
export async function compressImage(
  input: File,
  maxDimension = 1280,
  quality = 0.78,
): Promise<CompressedImageResult> {
  const originalBytes = input.size;
  const bitmap = await createImageBitmap(input);

  try {
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable");
    ctx.drawImage(bitmap, 0, 0, width, height);

    const toBlob = (q: number) =>
      new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error("Compression failed"))),
          "image/jpeg",
          q,
        );
      });

    let blob = await toBlob(quality);
    if (blob.size > 1.5 * 1024 * 1024) {
      blob = await toBlob(0.55);
    }

    const baseName = input.name.replace(/\.[^.]+$/, "") || "photo";
    const file = new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
    return { file, originalBytes, compressedBytes: file.size };
  } finally {
    bitmap.close();
  }
}

export async function uploadCompressedImage(
  input: File,
  folder: "complaints" | "notices" | "payments" | "avatars" | "expenses" | "vendors",
): Promise<{ key: string; originalBytes: number; compressedBytes: number }> {
  const { file, originalBytes, compressedBytes } = await compressImage(input);
  const form = new FormData();
  form.append("file", file);
  form.append("folder", folder);

  const token = localStorage.getItem("token");
  const baseUrl = import.meta.env.VITE_API_URL || "/api";
  const res = await fetch(`${baseUrl}/files/upload`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    body: form,
  });

  const data = (await res.json().catch(() => ({}))) as { key?: string; message?: string };
  if (!res.ok || !data.key) {
    throw new Error(data.message || "Image upload failed");
  }

  return { key: data.key, originalBytes, compressedBytes };
}
