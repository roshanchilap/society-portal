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
  const [{ toJpeg }, { jsPDF }] = await Promise.all([
    import("html-to-image"),
    import("jspdf"),
  ]);
  const dataUrl = await toJpeg(element, {
    quality: 0.92,
    pixelRatio: 2,
    backgroundColor: "#ffffff",
    cacheBust: true,
  });
  const pdf = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });
  pdf.addImage(dataUrl, "JPEG", 0, 0, 210, 297);
  return pdf.output("blob");
}

export async function uploadLetterPdf(docId: string, blob: Blob, refNo: string): Promise<string> {
  const token = localStorage.getItem("token");
  const safeName = `${refNo.replace(/[^A-Za-z0-9_-]/g, "-")}.pdf`;
  const form = new FormData();
  form.append("file", new File([blob], safeName, { type: "application/pdf" }));
  const res = await fetch(`${BASE_URL}/documents/${docId}/upload-pdf`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  const data = (await res.json().catch(() => ({}))) as { pdfKey?: string; message?: string };
  if (!res.ok || !data.pdfKey) {
    throw new Error(data.message || `PDF upload failed (${res.status})`);
  }
  return data.pdfKey;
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
