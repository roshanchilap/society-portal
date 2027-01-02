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

const PLACEHOLDER_UTRS = new Set(["-", "--", "na", "n/a", "nil", "none", "null", "0"]);

function detectDelimiter(sampleLines: string[]): string {
  const candidates = [",", "\t", ";"];
  let best = ",";
  let bestScore = -1;
  for (const delim of candidates) {
    const score = sampleLines.reduce((sum, l) => sum + l.split(delim).length - 1, 0);
    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

function disambiguateHeaders(rawHeaders: string[]): string[] {
  const seen = new Map<string, number>();
  return rawHeaders.map((h, i) => {
    const base = h.trim() || `Column ${i + 1}`;
    const c = (seen.get(base.toLowerCase()) ?? 0) + 1;
    seen.set(base.toLowerCase(), c);
    return c === 1 ? base : `${base} (${c})`;
  });
}

function looksLikeHeaderRow(row: string[]): boolean {
  const joined = row.join(" ").toLowerCase();
  return (
    /date/.test(joined) &&
    /(narration|description|particular|remark|detail|credit|debit|deposit|withdraw|amount|balance|utr|ref)/.test(
      joined,
    )
  );
}

/** Parses CSV/TSV text handling BOM, delimiter detection, quoted fields, preamble rows & duplicate headers. */
export function parseCsvMatrix(rawText: string): { headers: string[]; rows: string[][] } {
  const text = rawText.replace(/^\uFEFF/, "");
  const sampleLines = text
    .split(/\r?\n/)
    .slice(0, 15)
    .filter((l) => l.trim().length > 0);
  const delim = detectDelimiter(sampleLines);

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
      } else if (ch === delim) {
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

  // Find actual header row (skips bank statement preamble/account summary lines)
  let headerIdx = 0;
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    if (rows[i].length >= 3 && looksLikeHeaderRow(rows[i])) {
      headerIdx = i;
      break;
    }
  }

  return {
    headers: disambiguateHeaders(rows[headerIdx]),
    rows: rows.slice(headerIdx + 1),
  };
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

/** Parses Indian amount formats: ₹1,800.00, Rs.1800, 1800/-, (1,800), 1800 Cr/Dr. */
export function parseIndianAmountPaise(raw: string): number {
  if (!raw) return 0;
  let s = raw.trim();
  if (!s || s === "-" || s === "--") return 0;

  let isNeg = false;
  if (/^\(.*\)$/.test(s)) {
    isNeg = true;
    s = s.slice(1, -1);
  }
  const cleaned = s
    .replace(/^(rs\.?|inr|₹)\s*/i, "")
    .replace(/\/-$/g, "")
    .replace(/[₹,\s]/g, "")
    .replace(/(cr|dr)$/i, "")
    .trim();
  if (!cleaned || cleaned === "-" || cleaned === "--") return 0;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return 0;
  const signed = isNeg ? -Math.abs(num) : num;
  return Math.round(signed * 100);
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

function isValidCalendarDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseBankDate(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;

  let candidate: string | null = null;
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) {
    candidate = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  } else if ((m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/))) {
    const year = m[3].length === 2 ? `20${m[3]}` : m[3];
    candidate = `${year}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  } else if ((m = s.match(/^(\d{1,2})[\s-]([a-zA-Z]{3})[\s-](\d{2,4})$/))) {
    const mon = MONTHS[m[2].toLowerCase()];
    if (!mon) return null;
    const year = m[3].length === 2 ? `20${m[3]}` : m[3];
    candidate = `${year}-${mon}-${m[1].padStart(2, "0")}`;
  }

  return candidate && isValidCalendarDate(candidate) ? candidate : null;
}

export function extractUtrAndPayer(
  narration: string,
  explicitRef?: string,
): { utr: string | null; payerKey: string | null } {
  const cleanedExplicit = (explicitRef ?? "").trim();
  let utr: string | null =
    cleanedExplicit && !PLACEHOLDER_UTRS.has(cleanedExplicit.toLowerCase()) ? cleanedExplicit : null;

  // Reject short bare cheque numbers (<= 6 digits) when no explicit UTR prefix
  if (utr && /^\d{1,6}$/.test(utr)) {
    utr = null;
  }

  if (!utr) {
    const upiMatch = narration.match(/\bUPI\/(?:CR|DR)?\/?(\d{9,16})\b/i);
    const impsMatch = narration.match(/\b(?:IMPS|NEFT|RTGS)[/\-\s]+([A-Z0-9]{8,22})\b/i);
    const digitsMatch = narration.match(/\b(\d{12})\b/);
    // Bare HDFC / bank alphanumeric txn refs (e.g. HDFC000123456789, N025271234567890, S12345678)
    const bankRefMatch = narration.match(/\b((?:HDFC|ICIC|SBIN|AXIS|UTIB|KKBK|IDFB|INDB|BARB|PUNB|CNRB|UBIN)[A-Z0-9]{6,18}|[A-Z]\d{8,18})\b/i);
    const found = upiMatch?.[1] || impsMatch?.[1] || digitsMatch?.[1] || bankRefMatch?.[1] || null;
    utr = found && !PLACEHOLDER_UTRS.has(found.toLowerCase()) ? found : null;
  }

  // Only extract UPI VPA as payer key (never bare 10-digit mobile contact numbers)
  let payerKey: string | null = null;
  const vpaMatch = narration.match(/\b([a-z0-9._-]+@[a-z0-9]+)\b/i);
  if (vpaMatch) {
    payerKey = vpaMatch[1].toLowerCase();
  }

  return { utr, payerKey };
}

function normalizeNarration(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 500);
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
): Promise<{
  parsed: ParsedBankRow[];
  skippedInvalid: number;
  flaggedBothCrDr: number;
  balanceWarnings: number;
}> {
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
  let flaggedBothCrDr = 0;
  let balanceWarnings = 0;
  let prevBalancePaise: number | null = null;
  const occCounter = new Map<string, number>();

  for (const row of rawRows) {
    const txnDate = dateIdx >= 0 ? parseBankDate(row[dateIdx] || "") : null;
    const rawNarr = narrIdx >= 0 ? (row[narrIdx] || "").trim() : "";
    const explicitUtr = utrIdx >= 0 ? row[utrIdx] : undefined;
    const { utr, payerKey } = extractUtrAndPayer(rawNarr, explicitUtr);

    // Accept blank narration if valid UTR is present
    if (!txnDate || (!rawNarr && !utr)) {
      skippedInvalid++;
      continue;
    }
    const narration = rawNarr || `UTR ${utr}`;

    let amountPaise = 0;
    let direction: "credit" | "debit" = "credit";

    if (crIdx >= 0 || drIdx >= 0) {
      const cr = crIdx >= 0 ? parseIndianAmountPaise(row[crIdx] || "") : 0;
      const dr = drIdx >= 0 ? parseIndianAmountPaise(row[drIdx] || "") : 0;
      if (cr > 0 && dr > 0) {
        // Flag rows where both Credit and Debit are populated instead of silently picking Credit
        flaggedBothCrDr++;
        skippedInvalid++;
        continue;
      }
      if (cr < 0) {
        // Negative credit treated as reversal/debit
        amountPaise = Math.abs(cr);
        direction = "debit";
      } else if (cr > 0) {
        amountPaise = cr;
        direction = "credit";
      } else if (dr !== 0) {
        amountPaise = Math.abs(dr);
        direction = "debit";
      }
    } else if (amtIdx >= 0) {
      const rawAmt = row[amtIdx] || "";
      const signedPaise = parseIndianAmountPaise(rawAmt);
      const flag = drCrIdx >= 0 ? (row[drCrIdx] || "").trim().toLowerCase() : "";
      // "Cash Deposit" / "Cheque Deposit" are credits; bare "Cash", "Cash Withdrawal",
      // "Cheque"/"Chq" in a type column are money leaving the account (debits).
      const isDepositFlag = /deposit/.test(flag);
      const isDebitFlag =
        !isDepositFlag && /^(?:d\b|dr\b|debit\b|withdraw|cash\b|cheque\b|chq\b)/.test(flag);
      const isCreditFlag = /^(?:c\b|cr\b|credit\b|deposit)/.test(flag) || isDepositFlag;
      if (signedPaise < 0 || /(?:^|[^a-z])dr$/i.test(rawAmt.trim())) {
        direction = "debit";
        amountPaise = Math.abs(signedPaise);
      } else if (isCreditFlag || /(?:^|[^a-z])cr$/i.test(rawAmt.trim())) {
        direction = "credit";
        amountPaise = Math.abs(signedPaise);
      } else if (isDebitFlag) {
        direction = "debit";
        amountPaise = Math.abs(signedPaise);
      } else if (signedPaise > 0) {
        direction = "credit";
        amountPaise = Math.abs(signedPaise);
      }
    }

    if (amountPaise <= 0) {
      skippedInvalid++;
      continue;
    }

    const balanceStr = balIdx >= 0 ? (row[balIdx] || "").trim() : "";
    if (balanceStr) {
      const curBal = parseIndianAmountPaise(balanceStr);
      if (prevBalancePaise !== null && curBal !== 0) {
        const expected = direction === "credit" ? prevBalancePaise + amountPaise : prevBalancePaise - amountPaise;
        if (Math.abs(expected - curBal) > 100) {
          balanceWarnings++;
        }
      }
      if (curBal !== 0) prevBalancePaise = curBal;
    }

    // Canonical hash matching server (independent of balance column, case, and whitespace)
    const baseKey = `${societyId}|${txnDate}|${amountPaise}|${direction}|${(utr ?? "").toLowerCase()}|${normalizeNarration(narration)}`;
    const occ = (occCounter.get(baseKey) ?? 0) + 1;
    occCounter.set(baseKey, occ);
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

  return { parsed, skippedInvalid, flaggedBothCrDr, balanceWarnings };
}
