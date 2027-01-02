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

export async function generateVerifyQrDataUrl(verifyToken: string): Promise<string> {
  if (!verifyToken) {
    throw new Error("QR could not be generated. Please retry.");
  }
  try {
    const qrMod = await import("qrcode");
    const origin = typeof window !== "undefined" ? window.location.origin : "https://srtech-society.pages.dev";
    const verifyUrl = `${origin}/verify/${verifyToken}`;
    const dataUrl = await qrMod.toDataURL(verifyUrl, {
      width: 280,
      margin: 2,
      color: { dark: "#111827", light: "#ffffff" },
    });
    if (!dataUrl || !dataUrl.startsWith("data:image/")) {
      throw new Error("empty_qr");
    }
    return dataUrl;
  } catch {
    throw new Error("QR could not be generated. Please retry.");
  }
}

export async function generateLetterPdfBlob(
  container: HTMLElement,
  meta?: { refNo?: string; snapshotSha256?: string | null; requireQr?: boolean },
): Promise<{ blob: Blob; pageCount: number }> {
  if (document.fonts?.ready) {
    await document.fonts.ready;
  }

  // Ensure every image inside the letter (especially QR!) is completely decoded before capturing
  const imgs = Array.from(container.querySelectorAll<HTMLImageElement>("img"));
  await Promise.all(
    imgs.map((img) => {
      if (img.complete && img.naturalWidth > 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        img.addEventListener("load", () => resolve(), { once: true });
        img.addEventListener("error", () => resolve(), { once: true });
        setTimeout(() => resolve(), 2500);
      });
    }),
  );

  if (meta?.requireQr) {
    const qrImg = container.querySelector<HTMLImageElement>('img[data-verify-qr="true"]');
    if (!qrImg || !qrImg.complete || qrImg.naturalWidth === 0) {
      throw new Error("QR could not be generated. Please retry.");
    }
  }

  const [{ toJpeg }, { jsPDF }] = await Promise.all([
    import("html-to-image"),
    import("jspdf"),
  ]);

  const pageNodes = Array.from(container.querySelectorAll<HTMLElement>(".letter-a4-page"));
  const targets = pageNodes.length > 0 ? pageNodes : [container];

  const pdf = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });

  if (meta?.refNo && meta?.snapshotSha256) {
    pdf.setProperties({
      title: meta.refNo,
      subject: `REF:${meta.refNo}|SNAP:${meta.snapshotSha256}`,
      keywords: `SOCIETY-VERIFY ${meta.refNo} ${meta.snapshotSha256}`,
    });
  }

  for (let i = 0; i < targets.length; i++) {
    const dataUrl = await toJpeg(targets[i], {
      quality: 0.93,
      pixelRatio: 2,
      width: 794,
      height: 1123,
      backgroundColor: "#ffffff",
      cacheBust: true,
    });
    if (i > 0) pdf.addPage();
    pdf.addImage(dataUrl, "JPEG", 0, 0, 210, 297);
  }
  return { blob: pdf.output("blob"), pageCount: targets.length };
}

export async function uploadLetterPdf(
  docId: string,
  blob: Blob,
  refNo: string,
  opts?: {
    regenerate?: boolean;
    reason?: string;
    snapshotSha256?: string | null;
    pageCount?: number;
  },
): Promise<{ pdfKey: string; pdfVersion?: number; status?: string; referenceNo?: string }> {
  const token = localStorage.getItem("token");
  const safeName = `${refNo.replace(/[^A-Za-z0-9_-]/g, "-")}.pdf`;
  const form = new FormData();
  form.append("file", new File([blob], safeName, { type: "application/pdf" }));
  form.append("referenceNo", refNo);
  if (opts?.snapshotSha256) form.append("snapshotSha256", opts.snapshotSha256);
  if (opts?.pageCount) form.append("pageCount", String(opts.pageCount));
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
    status?: string;
    referenceNo?: string;
    message?: string;
  };
  if (!res.ok || !data.pdfKey) {
    throw new Error(data.message || `PDF upload failed (${res.status})`);
  }
  return {
    pdfKey: data.pdfKey,
    pdfVersion: data.pdfVersion,
    status: data.status,
    referenceNo: data.referenceNo,
  };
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
