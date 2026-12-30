import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  RotateCcw,
  Upload,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { apiRequest } from "../api/client";
import {
  autoDetectMapping,
  parseCsvMatrix,
  transformMappedRows,
  type CsvColumnMapping,
  type ParsedBankRow,
} from "../lib/csvBankParser";
import { formatCurrency } from "../lib/format";
import { useAuthStore } from "../store/authStore";
import { useLangStore, useT } from "../store/langStore";
import { toast } from "../store/toastStore";
import ConfirmModal from "./ConfirmModal";
import { EmptyState, inputCls, labelCls, StatusBadge } from "./ui";

interface BankTxn {
  id: string;
  importId: string;
  txnDate: string;
  amountPaise: number;
  narration: string;
  utr: string | null;
  payerKey: string | null;
  matchStatus: "unmatched" | "suggested" | "matched" | "ignored";
  matchConfidence: "exact" | "high" | "medium" | "none";
  suggestedFlatId: string | null;
  matchedFlatId: string | null;
  candidateFlatsJson: string | null;
  ignoreReason: string | null;
}

interface FlatSummary {
  id: string;
  flatNo: string;
  outstandingPaise: number;
  advancePaise: number;
}

interface SubmittedNotInBank {
  id: string;
  flatId: string;
  flatNo: string;
  amountPaise: number;
  utr: string | null;
  createdAt: string;
  ageDays: number;
}

interface BankImportBatch {
  id: string;
  fileName: string;
  periodFrom: string;
  periodTo: string;
  rowsTotal: number;
  rowsNew: number;
  rowsDuplicate: number;
  rowsMatched: number;
  status: string;
  uploadedByName: string;
  createdAt: string;
}

export default function ReconciliationTab({ onUpdated }: { onUpdated: () => void }) {
  const society = useAuthStore((s) => s.society);
  const lang = useLangStore((s) => s.lang);
  const t = useT();

  const [txns, setTxns] = useState<BankTxn[]>([]);
  const [flats, setFlats] = useState<FlatSummary[]>([]);
  const [submittedNotInBank, setSubmittedNotInBank] = useState<SubmittedNotInBank[]>([]);
  const [imports, setImports] = useState<BankImportBatch[]>([]);
  const [flatChoice, setFlatChoice] = useState<Record<string, string>>({});

  // Upload + Mapping + Preview state
  const [fileName, setFileName] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rawRows, setRawRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<CsvColumnMapping>({
    dateCol: "",
    narrationCol: "",
    creditCol: "",
    debitCol: "",
    amountCol: "",
    drCrCol: "",
    utrCol: "",
    balanceCol: "",
  });
  const [parsedRows, setParsedRows] = useState<ParsedBankRow[] | null>(null);
  const [previewStats, setPreviewStats] = useState<{
    rowsTotal: number;
    rowsNew: number;
    rowsDuplicate: number;
    totalCreditPaise: number;
    periodFrom: string;
    periodTo: string;
    skippedInvalid: number;
    flaggedBothCrDr: number;
    balanceWarnings: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [rollbackTarget, setRollbackTarget] = useState<BankImportBatch | null>(null);

  async function loadQueue() {
    const [qRes, iRes] = await Promise.all([
      apiRequest<{
        transactions: BankTxn[];
        flats: FlatSummary[];
        submittedNotInBank: SubmittedNotInBank[];
      }>("/billing/reconciliation/queue"),
      apiRequest<{ imports: BankImportBatch[] }>("/billing/reconciliation/imports"),
    ]);
    setTxns(qRes.transactions);
    setFlats(qRes.flats);
    setSubmittedNotInBank(qRes.submittedNotInBank);
    setImports(iRes.imports);
  }

  useEffect(() => {
    loadQueue().catch((err) => toast.error(err.message));
  }, []);

  async function handleFileSelect(file: File | undefined) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast.error("CSV file exceeds 2 MB limit");
      return;
    }
    const text = await file.text();
    const { headers: h, rows } = parseCsvMatrix(text);
    if (h.length === 0 || rows.length === 0) {
      toast.error("CSV file appears empty");
      return;
    }
    if (rows.length > 5000) {
      toast.error("Maximum 5,000 rows per upload");
      return;
    }
    setFileName(file.name);
    setHeaders(h);
    setRawRows(rows);
    setParsedRows(null);
    setPreviewStats(null);

    const saved = await apiRequest<{ mapping: CsvColumnMapping | null }>(
      "/billing/reconciliation/mapping",
    ).catch(() => ({ mapping: null }));

    const detected = autoDetectMapping(h);
    if (saved.mapping && h.includes(saved.mapping.dateCol)) {
      setMapping({
        ...detected,
        ...saved.mapping,
        utrCol: saved.mapping.utrCol || detected.utrCol,
        balanceCol: saved.mapping.balanceCol || detected.balanceCol,
      });
    } else {
      setMapping(detected);
    }
  }

  async function handlePreview() {
    if (!society) return;
    setBusy(true);
    try {
      await apiRequest("/billing/reconciliation/mapping", {
        method: "PUT",
        body: JSON.stringify({ mapping }),
      });
      const { parsed, skippedInvalid, flaggedBothCrDr, balanceWarnings } =
        await transformMappedRows(society.id, headers, rawRows, mapping);
      if (parsed.length === 0) {
        toast.error("No valid transactions found with current column mapping");
        return;
      }
      // Privacy: send hashes only to preview endpoint (never full statement rows)
      const res = await apiRequest<{
        rowsTotal: number;
        rowsNew: number;
        rowsDuplicate: number;
      }>("/billing/reconciliation/preview", {
        method: "POST",
        body: JSON.stringify({ hashes: parsed.map((r) => r.lineHash) }),
      });
      const dates = parsed.map((r) => r.txnDate).sort();
      const totalCreditPaise = parsed
        .filter((r) => r.direction === "credit")
        .reduce((s, r) => s + r.amountPaise, 0);
      setParsedRows(parsed);
      setPreviewStats({
        ...res,
        totalCreditPaise,
        periodFrom: dates[0] || "",
        periodTo: dates[dates.length - 1] || "",
        skippedInvalid,
        flaggedBothCrDr,
        balanceWarnings,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Preview failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyImport() {
    if (!parsedRows) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ import: BankImportBatch }>("/billing/reconciliation/import", {
        method: "POST",
        body: JSON.stringify({ fileName, rows: parsedRows }),
      });
      toast.success(t("recon.toastImported", { count: res.import.rowsNew }));
      setHeaders([]);
      setRawRows([]);
      setParsedRows(null);
      setPreviewStats(null);
      await loadQueue();
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Import failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleApprove(txn: BankTxn, explicitFlatId?: string) {
    const flatId = explicitFlatId || flatChoice[txn.id] || txn.suggestedFlatId || "";
    if (!flatId) {
      toast.error("Select a flat first");
      return;
    }
    try {
      const res = await apiRequest<{ receiptNo: string }>(
        `/billing/reconciliation/transactions/${txn.id}/approve`,
        {
          method: "POST",
          body: JSON.stringify({ flatId }),
        },
      );
      toast.success(t("recon.toastApproved"));
      await loadQueue();
      onUpdated();
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Approval failed");
    }
  }

  async function handleIgnore(txn: BankTxn, reason: string) {
    try {
      await apiRequest(`/billing/reconciliation/transactions/${txn.id}/ignore`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      toast.success(t("recon.toastIgnored"));
      await loadQueue();
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to ignore");
    }
  }

  async function handleBulkApprove() {
    const ids = readyToApprove.map((txn) => txn.id);
    setBusy(true);
    try {
      const res = await apiRequest<{ approvedCount: number; skipped: Array<{ id: string; reason: string }> }>(
        "/billing/reconciliation/bulk-approve",
        {
          method: "POST",
          body: JSON.stringify({ transactionIds: ids }),
        },
      );
      setBulkConfirmOpen(false);
      if (res.approvedCount > 0) {
        toast.success(`${t("recon.toastApproved")} (${res.approvedCount})`);
      }
      if (res.skipped.length > 0) {
        toast.error(`${res.skipped.length} skipped: ${res.skipped[0].reason}`);
      }
      await loadQueue();
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Bulk approve failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleRollback() {
    if (!rollbackTarget) return;
    try {
      await apiRequest(`/billing/reconciliation/imports/${rollbackTarget.id}/rollback`, {
        method: "POST",
      });
      toast.success(t("recon.toastRolledBack"));
      setRollbackTarget(null);
      await loadQueue();
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Rollback failed");
    }
  }

  const flatById = new Map(flats.map((f) => [f.id, f]));
  const readyToApprove = txns.filter(
    (t) =>
      t.matchStatus === "suggested" &&
      (t.matchConfidence === "exact" || t.matchConfidence === "high"),
  );
  const needsDecision = txns.filter(
    (t) =>
      (t.matchStatus === "suggested" && t.matchConfidence === "medium") ||
      (t.matchStatus === "unmatched" && Boolean(t.candidateFlatsJson)),
  );
  const unmatched = txns.filter(
    (t) => t.matchStatus === "unmatched" && !t.candidateFlatsJson,
  );
  const readyTotalPaise = readyToApprove.reduce((s, t) => s + t.amountPaise, 0);

  return (
    <div className="space-y-6">
      {/* Upload & Column Mapper */}
      <div className="space-y-4 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              {t("recon.uploadCsv")}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t("recon.subtitle")}
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700">
            <Upload className="h-4 w-4" />
            {t("recon.uploadCsv")}
            <input
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => handleFileSelect(e.target.files?.[0])}
            />
          </label>
        </div>

        {headers.length > 0 && (
          <div className="space-y-4 border-t border-slate-100 pt-4 dark:border-slate-800">
            <div className="grid gap-3 sm:grid-cols-4">
              {(
                [
                  ["dateCol", "Txn Date *"],
                  ["narrationCol", "Narration / Particulars *"],
                  ["creditCol", "Credit / Deposit"],
                  ["debitCol", "Debit / Withdrawal"],
                  ["amountCol", "Amount (if single col)"],
                  ["drCrCol", "Dr/Cr Flag (if single col)"],
                  ["utrCol", "Reference / UTR"],
                  ["balanceCol", "Balance (optional)"],
                ] as const
              ).map(([key, label]) => (
                <div key={key}>
                  <label className={labelCls}>{label}</label>
                  <select
                    value={mapping[key]}
                    onChange={(e) => {
                      setMapping((prev) => ({ ...prev, [key]: e.target.value }));
                      setParsedRows(null);
                      setPreviewStats(null);
                    }}
                    className={inputCls}
                  >
                    <option value="">-- None --</option>
                    {headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70">
                  <tr>
                    {headers.map((h) => (
                      <th key={h} className="whitespace-nowrap px-3 py-2 font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rawRows.slice(0, 5).map((r, i) => (
                    <tr key={i}>
                      {headers.map((_, ci) => (
                        <td key={ci} className="max-w-44 truncate px-3 py-1.5">
                          {r[ci] || ""}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={handlePreview}
                className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-indigo-600 dark:hover:bg-indigo-700"
              >
                {busy ? "Checking..." : "Preview Import"}
              </button>
            </div>
          </div>
        )}

        {previewStats && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-indigo-50 p-4 text-xs dark:bg-indigo-500/10">
            <div className="space-y-1">
              <p className="font-bold text-indigo-900 dark:text-indigo-200">
                Preview: {fileName} ({previewStats.periodFrom} → {previewStats.periodTo})
              </p>
              <p className="text-indigo-800 dark:text-indigo-300">
                Total: {previewStats.rowsTotal} · New: <strong>{previewStats.rowsNew}</strong> ·
                Duplicate skipped: {previewStats.rowsDuplicate}
                {previewStats.skippedInvalid > 0
                  ? ` · Invalid skipped: ${previewStats.skippedInvalid}`
                  : ""}
                {previewStats.flaggedBothCrDr > 0
                  ? ` · Both Cr+Dr flagged: ${previewStats.flaggedBothCrDr}`
                  : ""}
                {previewStats.balanceWarnings > 0
                  ? ` · Balance warnings: ${previewStats.balanceWarnings}`
                  : ""}{" "}
                · {formatCurrency(previewStats.totalCreditPaise, lang)}
              </p>
            </div>
            <button
              type="button"
              disabled={busy || previewStats.rowsNew === 0}
              onClick={handleApplyImport}
              className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {t("recon.importBtn")} ({previewStats.rowsNew})
            </button>
          </div>
        )}
      </div>

      {/* 1. Ready to Approve */}
      <section className="space-y-3 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Ready to Approve — Exact / High ({readyToApprove.length})
          </h3>
          {readyToApprove.length > 0 && (
            <button
              onClick={() => setBulkConfirmOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {t("recon.approveSelected", { count: readyToApprove.length })}
            </button>
          )}
        </div>
        {readyToApprove.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-slate-400">
            No exact/high-confidence suggestions waiting.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {readyToApprove.map((txn) => {
              const flat = txn.suggestedFlatId ? flatById.get(txn.suggestedFlatId) : null;
              return (
                <div
                  key={txn.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-slate-900 dark:text-white">
                        {formatCurrency(txn.amountPaise, lang)}
                      </span>
                      <span className="rounded-md bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                        {txn.matchConfidence.toUpperCase()} → {flat?.flatNo || "?"}
                      </span>
                      <span className="text-slate-400">{txn.txnDate}</span>
                      {txn.utr && <code className="text-[11px] text-slate-500">UTR: {txn.utr}</code>}
                    </div>
                    <p className="truncate text-slate-500 dark:text-slate-400">{txn.narration}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleApprove(txn)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700"
                    >
                      {t("recon.approveRow")}
                    </button>
                    <button
                      onClick={() => handleIgnore(txn, "other_income")}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 font-semibold text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      {t("recon.ignoreRow")}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 2. Needs Decision & Unmatched */}
      <section className="space-y-3 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <h3 className="text-sm font-bold text-slate-900 dark:text-white">
          Needs Decision / Unmatched Credits ({needsDecision.length + unmatched.length})
        </h3>
        {needsDecision.length + unmatched.length === 0 ? (
          <EmptyState
            icon={FileSpreadsheet}
            title="All bank credits reviewed"
            description="Upload a CSV above to match new bank statement credits."
          />
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {[...needsDecision, ...unmatched].map((t) => {
              const selectedFlat = flatChoice[t.id] ?? t.suggestedFlatId ?? "";
              return (
                <div
                  key={t.id}
                  className="flex flex-col gap-2 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-slate-900 dark:text-white">
                        {formatCurrency(t.amountPaise, lang)}
                      </span>
                      <StatusBadge status={t.matchConfidence === "medium" ? "part_paid" : "issued"} />
                      {t.ignoreReason === "utr_amount_mismatch" && (
                        <span className="rounded-md bg-rose-50 px-2 py-0.5 font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                          UTR amount mismatch
                        </span>
                      )}
                      <span className="text-slate-400">{t.txnDate}</span>
                      {t.payerKey && <span className="text-indigo-600 dark:text-indigo-400">{t.payerKey}</span>}
                    </div>
                    <p className="truncate text-slate-500 dark:text-slate-400">{t.narration}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selectedFlat}
                      onChange={(e) =>
                        setFlatChoice((prev) => ({ ...prev, [t.id]: e.target.value }))
                      }
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    >
                      <option value="">Select flat...</option>
                      {flats.map((f) => (
                        <option key={f.id} value={f.id}>
                          Flat {f.flatNo} (Due ₹{(f.outstandingPaise / 100).toFixed(0)})
                        </option>
                      ))}
                    </select>
                    <button
                      onClick={() => handleApprove(t, selectedFlat)}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-700"
                    >
                      Assign & Approve
                    </button>
                    <button
                      onClick={() => handleIgnore(t, "other_income")}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 font-semibold text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      Ignore
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 3. Submitted UTRs Not Seen in Bank */}
      {submittedNotInBank.length > 0 && (
        <section className="space-y-3 rounded-2xl bg-amber-50/70 p-5 ring-1 ring-amber-200 dark:bg-amber-500/10 dark:ring-amber-500/30">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
            <h3 className="text-sm font-bold text-amber-900 dark:text-amber-200">
              Submitted Payments Not Found in Bank ({submittedNotInBank.length})
            </h3>
          </div>
          <div className="divide-y divide-amber-200/60 text-xs dark:divide-amber-500/20">
            {submittedNotInBank.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <strong>Flat {p.flatNo}</strong> · ₹{(p.amountPaise / 100).toLocaleString("en-IN")} ·
                  UTR: <code>{p.utr || "N/A"}</code>
                </span>
                <span
                  className={`font-semibold ${
                    p.ageDays >= 3 ? "text-rose-600 dark:text-rose-400" : "text-amber-700 dark:text-amber-300"
                  }`}
                >
                  {p.ageDays} day(s) pending
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 4. Import Batches */}
      {imports.length > 0 && (
        <section className="space-y-3 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">{t("recon.importHistory")}</h3>
          <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
            {imports.map((imp) => (
              <div key={imp.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div>
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {imp.fileName}
                  </span>{" "}
                  <span className="text-slate-500 dark:text-slate-400">
                    ({imp.periodFrom} → {imp.periodTo}) · {imp.rowsNew} new · {imp.rowsMatched}{" "}
                    matched
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      imp.status === "rolled_back"
                        ? "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
                        : imp.rowsMatched > 0
                          ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                          : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {imp.status === "rolled_back"
                      ? "Rolled Back"
                      : imp.rowsMatched > 0
                        ? "Matched"
                        : "Imported"}
                  </span>
                  {imp.status === "applied" && imp.rowsMatched === 0 && (
                    <button
                      onClick={() => setRollbackTarget(imp)}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-2.5 py-1 font-semibold text-rose-700 hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {t("recon.rollbackImport")}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <ConfirmModal
        open={bulkConfirmOpen}
        title="Bulk Approve Matched Credits?"
        description={`Approve ${readyToApprove.length} exact/high-confidence bank credits totaling ₹${(readyTotalPaise / 100).toLocaleString("en-IN")}? Receipts will be issued automatically.`}
        confirmLabel="Bulk Approve"
        onConfirm={handleBulkApprove}
        onCancel={() => setBulkConfirmOpen(false)}
      />

      <ConfirmModal
        open={Boolean(rollbackTarget)}
        title="Rollback Import Batch?"
        description={`Remove all ${rollbackTarget?.rowsNew ?? 0} unapproved transactions from "${rollbackTarget?.fileName}"?`}
        confirmLabel="Rollback Batch"
        onConfirm={handleRollback}
        onCancel={() => setRollbackTarget(null)}
      />
    </div>
  );
}
