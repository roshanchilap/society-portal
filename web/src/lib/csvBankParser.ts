export interface CsvColumnMapping {
  dateCol: string;
  narrationCol: string;
  creditCol: string;
  debitCol: string;
  amountCol: string;
  drCrCol: string;
  utrCol: string;
  balanceCol: string;
}

export interface ParsedBankRow {
  txnDate: string; // YYYY-MM-DD
  amountPaise: number;
  direction: "credit" | "debit";
  narration: string;
  utr: string | null;
  payerKey: string | null;
  balanceStr: string;
  lineHash: string;
}

/** Parses CSV text handling quoted fields, embedded commas, and escaped quotes (""). */
export function parseCsvMatrix(text: string): { headers: string[]; rows: string[][] } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(field.trim());
        field = "";
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(field.trim());
        if (row.some((cell) => cell.length > 0)) rows.push(row);
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) rows.push(row);
  }

  if (rows.length === 0) return { headers: [], rows: [] };
  return { headers: rows[0], rows: rows.slice(1) };
}

export function autoDetectMapping(headers: string[]): CsvColumnMapping {
  const find = (patterns: RegExp[]) =>
    headers.find((h) => patterns.some((p) => p.test(h.toLowerCase()))) || "";

  return {
    dateCol: find([/txn.*date/, /value.*date/, /^date/, /posted/]),
    narrationCol: find([/narration/, /description/, /particular/, /remark/, /detail/]),
    creditCol: find([/credit/, /deposit/, /\bcr\b/]),
    debitCol: find([/debit/, /withdraw/, /\bdr\b/]),
    amountCol: find([/^amount/, /txn.*amt/]),
    drCrCol: find([/dr\/?cr/, /type/, /cr\/?dr/]),
    utrCol: find([/utr/, /ref/, /chq/, /cheque/, /txn.*id/]),
    balanceCol: find([/balance/, /closing/]),
  };
}

export function parseIndianAmountPaise(raw: string): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[₹,\s]/g, "").replace(/(cr|dr)$/i, "").trim();
  if (!cleaned || cleaned === "-" || cleaned === "--") return 0;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

const MONTHS: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

export function parseBankDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) {
    return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD/MM/YY
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (m) {
    const year = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${year}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }

  // DD Mon YYYY or DD-Mon-YYYY
  m = s.match(/^(\d{1,2})[\s-]([a-zA-Z]{3})[\s-](\d{2,4})$/);
  if (m) {
    const mon = MONTHS[m[2].toLowerCase()];
    if (!mon) return null;
    const year = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${year}-${mon}-${m[1].padStart(2, "0")}`;
  }

  return null;
}

export function extractUtrAndPayer(
  narration: string,
  explicitRef?: string,
): { utr: string | null; payerKey: string | null } {
  let utr = explicitRef?.trim() || null;
  if (!utr) {
    const upiMatch = narration.match(/\bUPI\/(?:CR|DR)?\/?(\d{9,16})\b/i);
    const impsMatch = narration.match(/\b(?:IMPS|NEFT|RTGS)[/\-\s]+([A-Z0-9]{8,22})\b/i);
    const digitsMatch = narration.match(/\b(\d{12})\b/);
    utr = upiMatch?.[1] || impsMatch?.[1] || digitsMatch?.[1] || null;
  }

  let payerKey: string | null = null;
  const vpaMatch = narration.match(/\b([a-z0-9._-]+@[a-z0-9]+)\b/i);
  if (vpaMatch) {
    payerKey = vpaMatch[1].toLowerCase();
  } else {
    const mobMatch = narration.match(/\b([6-9]\d{9})\b/);
    if (mobMatch) payerKey = mobMatch[1];
  }

  return { utr, payerKey };
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function transformMappedRows(
  societyId: string,
  headers: string[],
  rawRows: string[][],
  mapping: CsvColumnMapping,
): Promise<{ parsed: ParsedBankRow[]; skippedInvalid: number }> {
  const idx = (col: string) => (col ? headers.indexOf(col) : -1);
  const dateIdx = idx(mapping.dateCol);
  const narrIdx = idx(mapping.narrationCol);
  const crIdx = idx(mapping.creditCol);
  const drIdx = idx(mapping.debitCol);
  const amtIdx = idx(mapping.amountCol);
  const drCrIdx = idx(mapping.drCrCol);
  const utrIdx = idx(mapping.utrCol);
  const balIdx = idx(mapping.balanceCol);

  const parsed: ParsedBankRow[] = [];
  let skippedInvalid = 0;
  const dayCounter = new Map<string, number>();

  for (const row of rawRows) {
    const txnDate = dateIdx >= 0 ? parseBankDate(row[dateIdx] || "") : null;
    const narration = narrIdx >= 0 ? (row[narrIdx] || "").trim() : "";
    if (!txnDate || !narration) {
      skippedInvalid++;
      continue;
    }

    let amountPaise = 0;
    let direction: "credit" | "debit" = "credit";

    if (crIdx >= 0 || drIdx >= 0) {
      const cr = crIdx >= 0 ? parseIndianAmountPaise(row[crIdx] || "") : 0;
      const dr = drIdx >= 0 ? parseIndianAmountPaise(row[drIdx] || "") : 0;
      if (cr > 0) {
        amountPaise = cr;
        direction = "credit";
      } else if (dr > 0) {
        amountPaise = dr;
        direction = "debit";
      }
    } else if (amtIdx >= 0) {
      const rawAmt = row[amtIdx] || "";
      const signedPaise = parseIndianAmountPaise(rawAmt);
      const flag = drCrIdx >= 0 ? (row[drCrIdx] || "").toLowerCase() : "";
      if (signedPaise < 0 || flag.includes("dr") || /\bdr\b/i.test(rawAmt)) {
        direction = "debit";
        amountPaise = Math.abs(signedPaise);
      } else {
        direction = "credit";
        amountPaise = Math.abs(signedPaise);
      }
    }

    if (amountPaise <= 0) {
      skippedInvalid++;
      continue;
    }

    const explicitUtr = utrIdx >= 0 ? row[utrIdx] : undefined;
    const { utr, payerKey } = extractUtrAndPayer(narration, explicitUtr);
    const balanceStr = balIdx >= 0 ? (row[balIdx] || "").trim() : "";

    const baseKey = `${societyId}|${txnDate}|${amountPaise}|${direction}|${narration}|${balanceStr}`;
    const occ = (dayCounter.get(baseKey) ?? 0) + 1;
    dayCounter.set(baseKey, occ);

    const lineHash = await sha256Hex(`${baseKey}|${occ}`);
    parsed.push({
      txnDate,
      amountPaise,
      direction,
      narration,
      utr,
      payerKey,
      balanceStr,
      lineHash,
    });
  }

  return { parsed, skippedInvalid };
}
