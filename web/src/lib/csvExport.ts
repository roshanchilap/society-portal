export function escapeCsvCell(raw: unknown): string {
  const s = String(raw ?? "");
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function buildCsvBlob(rows: unknown[][]): Blob {
  const csv = `\uFEFF${rows.map((r) => r.map(escapeCsvCell).join(",")).join("\n")}`;
  return new Blob([csv], { type: "text/csv;charset=utf-8;" });
}

export function downloadCsv(fileName: string, rows: unknown[][]): void {
  const blob = buildCsvBlob(rows);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
