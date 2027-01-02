const BASE_URL = import.meta.env.VITE_API_URL || "/api";

export async function fetchProtectedAsDataUrl(fileKey: string | null | undefined): Promise<string | null> {
  if (!fileKey) return null;
  const token = localStorage.getItem("token");
  const res = await fetch(`${BASE_URL}/files/view/${fileKey}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) return null;
  const blob = await res.blob();
  return await new Promise<string | null>((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

export async function uploadRawAsset(file: File, folder: "letterhead" | "seal" | "signatures"): Promise<string> {
  const token = localStorage.getItem("token");
  const form = new FormData();
  form.append("file", file);
  form.append("folder", folder);
  const res = await fetch(`${BASE_URL}/files/upload`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  const data = (await res.json().catch(() => ({}))) as { key?: string; message?: string };
  if (!res.ok || !data.key) {
    throw new Error(data.message || `Upload failed (${res.status})`);
  }
  return data.key;
}

export async function generateLetterPdfBlob(element: HTMLElement): Promise<Blob> {
  if (document.fonts?.ready) {
    await document.fonts.ready;
  }
  const [{ toCanvas }, { jsPDF }] = await Promise.all([
    import("html-to-image"),
    import("jspdf"),
  ]);
  const canvas = await toCanvas(element, {
    pixelRatio: 2,
    backgroundColor: "#ffffff",
    cacheBust: true,
  });

  const pdf = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });
  const pageWidthMm = 210;
  const pageHeightMm = 297;
  // Scale to full A4 width; slice vertically across pages if content exceeds 1 A4 page (never shrink!)
  const pageHeightPx = Math.round((canvas.width * pageHeightMm) / pageWidthMm);
  const totalPages = Math.max(1, Math.ceil(canvas.height / pageHeightPx));

  for (let p = 0; p < totalPages; p++) {
    const srcY = p * pageHeightPx;
    const sliceH = Math.min(pageHeightPx, canvas.height - srcY);
    const pageCanvas = document.createElement("canvas");
    pageCanvas.width = canvas.width;
    pageCanvas.height = pageHeightPx;
    const ctx = pageCanvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
    ctx.drawImage(canvas, 0, srcY, canvas.width, sliceH, 0, 0, canvas.width, sliceH);
    const pageDataUrl = pageCanvas.toDataURL("image/jpeg", 0.92);
    if (p > 0) pdf.addPage();
    pdf.addImage(pageDataUrl, "JPEG", 0, 0, pageWidthMm, pageHeightMm);
  }
  return pdf.output("blob");
}

export async function uploadLetterPdf(
  docId: string,
  blob: Blob,
  refNo: string,
  opts?: { regenerate?: boolean; reason?: string },
): Promise<{ pdfKey: string; pdfVersion?: number }> {
  const token = localStorage.getItem("token");
  const safeName = `${refNo.replace(/[^A-Za-z0-9_-]/g, "-")}.pdf`;
  const form = new FormData();
  form.append("file", new File([blob], safeName, { type: "application/pdf" }));
  if (opts?.regenerate) {
    form.append("regenerate", "1");
    if (opts.reason) form.append("reason", opts.reason);
  }
  const res = await fetch(`${BASE_URL}/documents/${docId}/upload-pdf`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  const data = (await res.json().catch(() => ({}))) as {
    pdfKey?: string;
    pdfVersion?: number;
    message?: string;
  };
  if (!res.ok || !data.pdfKey) {
    throw new Error(data.message || `PDF upload failed (${res.status})`);
  }
  return { pdfKey: data.pdfKey, pdfVersion: data.pdfVersion };
}

export async function downloadLetterPdf(docId: string, refNo?: string | null): Promise<void> {
  const token = localStorage.getItem("token");
  const res = await fetch(`${BASE_URL}/documents/${docId}/download`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(err.message || `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${(refNo || docId).replace(/[^A-Za-z0-9_-]/g, "-")}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
