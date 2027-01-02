import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  RotateCcw,
  Upload,
  XCircle,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { apiRequest } from "../api/client";
import {
  autoDetectMapping,
  parseCsvMatrix,
  parseIndianAmountPaise,
  transformMappedRows,
  type CsvColumnMapping,
  type ParsedBankRow,
} from "../lib/csvBankParser";
import { formatCurrency, formatDate } from "../lib/format";
import { useAuthStore } from "../store/authStore";
import { useLangStore, useT } from "../store/langStore";
import { toast } from "../store/toastStore";
import ConfirmModal from "./ConfirmModal";
import { Pagination, type PaginationMeta } from "./Pagination";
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
  const loadSeqRef = useRef(0);
  const [page, setPage] = useState(1);
  const [debitPage, setDebitPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<"all" | "unmatched" | "suggested" | "matched" | "ignored">("all");
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [debitPagination, setDebitPagination] = useState<PaginationMeta | null>(null);
  const [ignoreReasonChoice, setIgnoreReasonChoice] = useState<Record<string, string>>({});
  const [debitTxns, setDebitTxns] = useState<
    Array<{
      id: string;
      importId: string;
      txnDate: string;
      amountPaise: number;
      narration: string;
      matchStatus: string;
      ignoreReason: string | null;
    }>
  >([]);
  const [bankExpenses, setBankExpenses] = useState<
    Array<{
      id: string;
      title: string;
      category: string;
      amountPaise: number;
      expenseDate: string;
      status: string;
    }>
  >([]);
  const [snapshotBankBalancePaise, setSnapshotBankBalancePaise] = useState(0);
  const [statementClosingRupees, setStatementClosingRupees] = useState("");
  const [debitChoice, setDebitChoice] = useState<Record<string, string>>({});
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

  async function loadQueue(nextPage = page, nextStatus = statusFilter, nextDebitPage = debitPage) {
    const seq = ++loadSeqRef.current;
    const params = new URLSearchParams({
      page: String(nextPage),
      debitPage: String(nextDebitPage),
      limit: "50",
    });
    if (nextStatus !== "all") params.set("status", nextStatus);
    const [qRes, iRes] = await Promise.all([
      apiRequest<{
        transactions: BankTxn[];
        pagination?: { page: number; limit: number; total: number; totalPages: number };
        debitPagination?: { page: number; limit: number; total: number; totalPages: number };
        debitTransactions?: typeof debitTxns;
        bankExpenses?: typeof bankExpenses;
        snapshotBankBalancePaise?: number;
        flats: FlatSummary[];
        submittedNotInBank: SubmittedNotInBank[];
      }>(`/billing/reconciliation/queue?${params.toString()}`),
      apiRequest<{ imports: BankImportBatch[] }>("/billing/reconciliation/imports"),
    ]);
    // Ignore stale responses if user switched page/filter while in flight
    if (seq !== loadSeqRef.current) return;
    // Sort unmatched and suggested first when viewing all
    const statusOrder: Record<string, number> = { unmatched: 0, suggested: 1, matched: 2, ignored: 3 };
    const sortedTxns = [...qRes.transactions].sort(
      (a, b) => (statusOrder[a.matchStatus] ?? 9) - (statusOrder[b.matchStatus] ?? 9),
    );
    setTxns(sortedTxns);
    if (qRes.pagination) {
      if (qRes.pagination.page > qRes.pagination.totalPages) {
        setPage(qRes.pagination.totalPages);
      }
      setPagination({
        ...qRes.pagination,
        hasMore: qRes.pagination.page < qRes.pagination.totalPages,
      });
    } else {
      setPagination(null);
    }
    if (qRes.debitPagination) {
      if (qRes.debitPagination.page > qRes.debitPagination.totalPages) {
        setDebitPage(qRes.debitPagination.totalPages);
      }
      setDebitPagination({
        ...qRes.debitPagination,
        hasMore: qRes.debitPagination.page < qRes.debitPagination.totalPages,
      });
    } else {
      setDebitPagination(null);
    }
    setDebitTxns(qRes.debitTransactions ?? []);
    setBankExpenses(qRes.bankExpenses ?? []);
    setSnapshotBankBalancePaise(qRes.snapshotBankBalancePaise ?? 0);
    setFlats(qRes.flats);
    setSubmittedNotInBank(qRes.submittedNotInBank);
    setImports(iRes.imports);
  }

  useEffect(() => {
    loadQueue(page, statusFilter, debitPage).catch((err) => toast.error(err.message));
  }, [page, statusFilter, debitPage]);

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
      const lastBal = [...parsed].reverse().find((r) => r.balanceStr)?.balanceStr;
      if (lastBal) {
        const paise = parseIndianAmountPaise(lastBal);
        if (paise !== 0) setStatementClosingRupees((paise / 100).toFixed(2));
      }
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
    if (busy) return;
    const flatId = explicitFlatId || flatChoice[txn.id] || txn.suggestedFlatId || "";
    if (!flatId) {
      toast.error("Select a flat first");
      return;
    }
    setBusy(true);
    try {
      await apiRequest<{ receiptNo: string }>(
        `/billing/reconciliation/transactions/${txn.id}/approve`,
        {
          method: "POST",
          body: JSON.stringify({ flatId }),
        },
      );
      toast.success(t("recon.toastApproved"));
      await loadQueue();
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Approval failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleMatchDebit(txnId: string) {
    if (busy) return;
    const choice = debitChoice[txnId] || "";
    if (!choice) {
      toast.error("Select an expense or debit category first");
      return;
    }
    setBusy(true);
    try {
      const payload = choice.startsWith("exp:")
        ? { expenseId: choice.slice(4) }
        : { category: choice };
      await apiRequest(`/billing/reconciliation/transactions/${txnId}/match-debit`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      toast.success("Debit transaction reconciled");
      await loadQueue();
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to match debit");
    } finally {
      setBusy(false);
    }
  }

  async function handleIgnore(txn: BankTxn, reason?: string) {
    if (busy) return;
    setBusy(true);
    try {
      await apiRequest(`/billing/reconciliation/transactions/${txn.id}/ignore`, {
        method: "POST",
        body: JSON.stringify({ reason: reason || ignoreReasonChoice[txn.id] || "other_income" }),
      });
      toast.success(t("recon.toastIgnored"));
      await loadQueue();
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to ignore");
    } finally {
      setBusy(false);
    }
  }

  async function handleUnmatchDebit(txnId: string) {
    if (busy) return;
    setBusy(true);
    try {
      await apiRequest(`/billing/reconciliation/transactions/${txnId}/unmatch-debit`, {
        method: "POST",
      });
      toast.success("Debit transaction unmatched");
      await loadQueue();
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to unmatch debit");
    } finally {
      setBusy(false);
    }
  }

  async function handleUnignore(txnId: string) {
    if (busy) return;
    setBusy(true);
    try {
      await apiRequest(`/billing/reconciliation/transactions/${txnId}/unignore`, {
        method: "POST",
      });
      toast.success("Transaction restored to queue");
      await loadQueue();
      onUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to restore transaction");
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkApprove() {
    if (busy) return;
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
    if (!rollbackTarget || busy) return;
    setBusy(true);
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
    } finally {
      setBusy(false);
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
  const matchedTxns = txns.filter((t) => t.matchStatus === "matched");
  const ignoredTxns = txns.filter((t) => t.matchStatus === "ignored");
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

      {/* Queue Status Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {(["all", "unmatched", "suggested", "matched", "ignored"] as const).map((st) => (
          <button
            key={st}
            type="button"
            disabled={busy}
            onClick={() => {
              setStatusFilter(st);
              setPage(1);
              setDebitPage(1);
            }}
            className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
              statusFilter === st
                ? "bg-indigo-600 text-white"
                : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800"
            }`}
          >
            {t(
              st === "all"
                ? "recon.statusAll"
                : st === "unmatched"
                  ? "recon.statusUnmatched"
                  : st === "suggested"
                    ? "recon.statusSuggested"
                    : st === "matched"
                      ? "recon.statusMatched"
                      : "recon.statusIgnored",
            )}
          </button>
        ))}
      </div>

      {/* 1. Ready to Approve */}
      <section className="space-y-3 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Ready to Approve — Exact / High ({readyToApprove.length})
          </h3>
          {readyToApprove.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setBulkConfirmOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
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
                      <span className="text-slate-400">{formatDate(txn.txnDate, lang)}</span>
                      {txn.utr && <code className="text-[11px] text-slate-500">UTR: {txn.utr}</code>}
                    </div>
                    <p className="truncate text-slate-500 dark:text-slate-400">{txn.narration}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleApprove(txn)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {t("recon.approveRow")}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleIgnore(txn)}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 font-semibold text-slate-600 hover:bg-slate-200 disabled:opacity-50 dark:bg-slate-800 dark:text-slate-300"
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

      {/* Matched Credits */}
      {matchedTxns.length > 0 && (statusFilter === "matched" || statusFilter === "all") && (
        <section className="space-y-3 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            {t("recon.matchedCredits")} ({matchedTxns.length})
          </h3>
          <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
            {matchedTxns.map((mt) => {
              const flat = mt.matchedFlatId ? flatById.get(mt.matchedFlatId) : null;
              return (
                <div key={mt.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-emerald-700 dark:text-emerald-400">
                        {formatCurrency(mt.amountPaise, lang)}
                      </span>
                      <span className="rounded-md bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                        {flat ? `Flat ${flat.flatNo}` : t("recon.statusMatched")}
                      </span>
                      <span className="text-slate-400">{formatDate(mt.txnDate, lang)}</span>
                      {mt.utr && <code className="break-all text-[11px] text-slate-500">UTR: {mt.utr}</code>}
                    </div>
                    <p className="truncate text-slate-500 dark:text-slate-400">{mt.narration}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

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
                      <span className="text-slate-400">{formatDate(t.txnDate, lang)}</span>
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
                      type="button"
                      disabled={busy}
                      onClick={() => handleApprove(t, selectedFlat)}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      Assign & Approve
                    </button>
                    <select
                      value={ignoreReasonChoice[t.id] || "other_income"}
                      onChange={(e) =>
                        setIgnoreReasonChoice((prev) => ({ ...prev, [t.id]: e.target.value }))
                      }
                      className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    >
                      <option value="other_income">Other Income</option>
                      <option value="internal_transfer">Internal Transfer</option>
                      <option value="duplicate_entry">Duplicate Entry</option>
                      <option value="non_maintenance">Non-Maintenance</option>
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleIgnore(t)}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 font-semibold text-slate-600 hover:bg-slate-200 disabled:opacity-50 dark:bg-slate-800 dark:text-slate-300"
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
        <Pagination pagination={pagination} onPageChange={(next) => setPage(next)} />
      </section>

      {/* Ignored Credits with Unignore */}
      {ignoredTxns.length > 0 && (
        <section className="space-y-3 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            {t("recon.ignoredCredits")} ({ignoredTxns.length})
          </h3>
          <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
            {ignoredTxns.map((it) => (
              <div key={it.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-slate-900 dark:text-white">
                      {formatCurrency(it.amountPaise, lang)}
                    </span>
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {it.ignoreReason || "ignored"}
                    </span>
                    <span className="text-slate-400">{formatDate(it.txnDate, lang)}</span>
                  </div>
                  <p className="truncate text-slate-500 dark:text-slate-400">{it.narration}</p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleUnignore(it.id)}
                  className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-3 py-1.5 font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 dark:bg-indigo-500/15 dark:text-indigo-300"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t("recon.unignore")}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Statement Closing vs Snapshot Bank Balance */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-4 text-xs shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <div className="space-y-0.5">
          <p className="font-bold text-slate-900 dark:text-white">
            {t("recon.bankTally")}
          </p>
          <p className="text-slate-500 dark:text-slate-400">
            Last Closed Snapshot Bank: <strong>{formatCurrency(snapshotBankBalancePaise, lang)}</strong>
            {statementClosingRupees !== "" && Number.isFinite(Number(statementClosingRupees)) && (
              <>
                {" · "}Difference:{" "}
                <strong
                  className={
                    Math.round(Number(statementClosingRupees) * 100) === snapshotBankBalancePaise
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-rose-600 dark:text-rose-400"
                  }
                >
                  {formatCurrency(
                    Math.round(Number(statementClosingRupees) * 100) - snapshotBankBalancePaise,
                    lang,
                  )}
                </strong>
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-slate-500 dark:text-slate-400">Statement Closing (₹)</label>
          <input
            type="number"
            step="0.01"
            value={statementClosingRupees}
            onChange={(e) => setStatementClosingRupees(e.target.value)}
            placeholder="0.00"
            className="w-32 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
        </div>
      </section>

      {/* Unmatched Debit Transactions (Expense Match / Bank Charges / Interest) */}
      {debitTxns.filter((d) => d.matchStatus === "unmatched").length > 0 && (
        <section className="space-y-3 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            {t("recon.debitTxns")} ({debitTxns.filter((d) => d.matchStatus === "unmatched").length})
          </h3>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {debitTxns
              .filter((d) => d.matchStatus === "unmatched")
              .map((d) => (
                <div
                  key={d.id}
                  className="flex flex-col gap-2 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-rose-600 dark:text-rose-400">
                        -{formatCurrency(d.amountPaise, lang)}
                      </span>
                      <span className="text-slate-400">{formatDate(d.txnDate, lang)}</span>
                    </div>
                    <p className="truncate text-slate-500 dark:text-slate-400">{d.narration}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={debitChoice[d.id] || ""}
                      onChange={(e) =>
                        setDebitChoice((prev) => ({ ...prev, [d.id]: e.target.value }))
                      }
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    >
                      <option value="">Select expense or category...</option>
                      <option value="bank_charge">Bank Charge</option>
                      <option value="interest">Bank Interest / Debit</option>
                      <option value="other">Other (Ignore)</option>
                      {bankExpenses.map((e) => (
                        <option key={e.id} value={`exp:${e.id}`}>
                          Expense: {e.title} (₹{(e.amountPaise / 100).toFixed(0)} · {formatDate(e.expenseDate, lang)})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleMatchDebit(d.id)}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      {t("recon.confirm")}
                    </button>
                  </div>
                </div>
              ))}
          </div>
        </section>
      )}

      {debitTxns.filter((d) => d.matchStatus === "matched").length > 0 && (
        <section className="space-y-3 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            {t("recon.matchedDebits")} ({debitTxns.filter((d) => d.matchStatus === "matched").length})
          </h3>
          <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
            {debitTxns
              .filter((d) => d.matchStatus === "matched")
              .map((d) => (
                <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-rose-600 dark:text-rose-400">
                        -{formatCurrency(d.amountPaise, lang)}
                      </span>
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {d.ignoreReason || "matched"}
                      </span>
                      <span className="text-slate-400">{formatDate(d.txnDate, lang)}</span>
                    </div>
                    <p className="truncate text-slate-500 dark:text-slate-400">{d.narration}</p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleUnmatchDebit(d.id)}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-200 disabled:opacity-50 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {t("recon.unmatchDebit")}
                  </button>
                </div>
              ))}
          </div>
        </section>
      )}

      {debitTxns.filter((d) => d.matchStatus === "ignored").length > 0 && (
        <section className="space-y-3 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            {t("recon.ignoredDebits")} ({debitTxns.filter((d) => d.matchStatus === "ignored").length})
          </h3>
          <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
            {debitTxns
              .filter((d) => d.matchStatus === "ignored")
              .map((d) => (
                <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-rose-600 dark:text-rose-400">
                        -{formatCurrency(d.amountPaise, lang)}
                      </span>
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {d.ignoreReason || "ignored"}
                      </span>
                      <span className="text-slate-400">{formatDate(d.txnDate, lang)}</span>
                    </div>
                    <p className="truncate text-slate-500 dark:text-slate-400">{d.narration}</p>
                  </div>
                  {(d.ignoreReason === "other" || d.ignoreReason === "debit_txn") && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleUnignore(d.id)}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-3 py-1.5 font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 dark:bg-indigo-500/15 dark:text-indigo-300"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t("recon.unignore")}
                    </button>
                  )}
                </div>
              ))}
          </div>
        </section>
      )}

      {debitPagination && debitPagination.totalPages > 1 && (
        <Pagination pagination={debitPagination} onPageChange={(next) => setDebitPage(next)} />
      )}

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
