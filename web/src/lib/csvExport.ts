export function escapeCsvCell(raw: unknown, opts?: { rawText?: boolean }): string {
  const s = String(raw ?? "");
  const isPlainNumber = /^-\d+(?:\.\d+)?$/.test(s);
  const safe =
    !opts?.rawText && !isPlainNumber && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function buildCsvBlob(rows: unknown[][], opts?: { rawText?: boolean }): Blob {
  const csv = `\uFEFF${rows.map((r) => r.map((c) => escapeCsvCell(c, opts)).join(",")).join("\n")}`;
  return new Blob([csv], { type: "text/csv;charset=utf-8;" });
}

export function downloadCsv(
  fileName: string,
  rows: unknown[][],
  opts?: { rawText?: boolean },
): void {
  const blob = buildCsvBlob(rows, opts);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
