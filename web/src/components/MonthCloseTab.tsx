import { CheckCircle2, Download, Lock, Printer, RotateCcw, Search, Trash2, X, XCircle } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { apiRequest } from "../api/client";
import Modal from "./Modal";
import MonthPicker from "./MonthPicker";
import { inputCls, labelCls, StatusBadge } from "./ui";
import { useScrollLock } from "../lib/useScrollLock";
import { useAuthStore } from "../store/authStore";
import { toast } from "../store/toastStore";

interface FlatSnapshot {
  flatId: string;
  flatNo: string;
  openingBalancePaise: number;
  billedPaise: number;
  penaltyPaise: number;
  collectedPaise: number;
  closingArrearsPaise: number;
  closingAdvancePaise: number;
}

interface MonthTotals {
  totalBilledPaise: number;
  totalPenaltyPaise: number;
  totalCollectedPaise: number;
  totalPendingPaise: number;
  totalAdvancePaise: number;
  totalExpensesPaise: number;
  bankBalancePaise: number;
  cashBalancePaise: number;
}

interface MonthClosingRecord {
  id: string;
  period: string;
  version: number;
  status: string;
  proposedAt: string;
  approvedAt: string | null;
  reopenedAt: string | null;
  reopenReason: string | null;
  proposedBy: string;
  proposedByName: string;
  approvedByName: string | null;
  totals: MonthTotals;
  flatSnapshots: FlatSnapshot[];
}

interface AdjustmentRecord {
  id: string;
  flatId: string | null;
  flatNo: string | null;
  kind: string;
  targetPeriod: string | null;
  openPeriod: string;
  amountPaise: number;
  reason: string;
  status: string;
  proposedBy: string;
  proposedAt: string;
  approvedAt: string | null;
}

interface FlatOption {
  id: string;
  flatNo: string;
  advancePaise?: number;
}

const fmtRs = (paise: number) =>
  `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

export default function MonthCloseTab({ onUpdated }: { onUpdated?: () => void }) {
  const { user, role, society } = useAuthStore();
  const isChairman = role === "chairman";

  const [period, setPeriod] = useState(() =>
    new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 7),
  );
  const [loading, setLoading] = useState(true);
  const [isClosed, setIsClosed] = useState(false);
  const [livePreview, setLivePreview] = useState<{
    totals: MonthTotals;
    flatSnapshots: FlatSnapshot[];
  } | null>(null);
  const [closings, setClosings] = useState<MonthClosingRecord[]>([]);
  const [adjustments, setAdjustments] = useState<AdjustmentRecord[]>([]);
  const [flats, setFlats] = useState<FlatOption[]>([]);

  // Adjustment form state
  const [adjFlatId, setAdjFlatId] = useState("");
  const [adjKind, setAdjKind] = useState<
    "reversal" | "advance_refund" | "advance_transfer" | "credit_adjustment" | "debit_adjustment"
  >("reversal");
  const [adjTargetPeriod, setAdjTargetPeriod] = useState("");
  const [adjAmountRupees, setAdjAmountRupees] = useState("");
  const [adjReason, setAdjReason] = useState("");
  const [reasonModal, setReasonModal] = useState<{
    mode: "reject" | "reopen" | "reject_adj";
    id: string;
  } | null>(null);
  const [modalReason, setModalReason] = useState("");
  const [flatSearch, setFlatSearch] = useState("");
  const [flatStatusFilter, setFlatStatusFilter] = useState<"all" | "arrears" | "advance">("all");
  const [showPrintReport, setShowPrintReport] = useState(false);
  useScrollLock(showPrintReport);

  // Opening / Go-Live Balances modal state
  const [showOpeningModal, setShowOpeningModal] = useState(false);
  const [openBankRupees, setOpenBankRupees] = useState("0");
  const [openCashRupees, setOpenCashRupees] = useState("0");
  const [openPasteText, setOpenPasteText] = useState("");
  const [openRows, setOpenRows] = useState<
    Record<string, { arrearsRupees: string; advanceRupees: string }>
  >({});

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [mc, fl] = await Promise.all([
        apiRequest<{
          period: string;
          isClosed: boolean;
          livePreview: { totals: MonthTotals; flatSnapshots: FlatSnapshot[] };
          closings: MonthClosingRecord[];
          adjustments: AdjustmentRecord[];
        }>(`/billing/month-close?period=${encodeURIComponent(period)}`),
        apiRequest<{ flats: FlatOption[] }>("/flats"),
      ]);
      setIsClosed(mc.isClosed);
      setLivePreview(mc.livePreview);
      setClosings(mc.closings);
      setAdjustments(mc.adjustments);
      setFlats(fl.flats);
      if (!adjFlatId && fl.flats.length > 0) setAdjFlatId(fl.flats[0].id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load month closing data");
    } finally {
      setLoading(false);
    }
  }, [period, adjFlatId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeClosing = closings.find(
    (c) => c.period === period && (c.status === "approved" || c.status === "proposed"),
  );
  const displayTotals = activeClosing?.totals ?? livePreview?.totals;
  const displayFlats = activeClosing?.flatSnapshots ?? livePreview?.flatSnapshots ?? [];

  function openOpeningBalancesModal() {
    const init: Record<string, { arrearsRupees: string; advanceRupees: string }> = {};
    for (const f of flats) {
      init[f.id] = { arrearsRupees: "0", advanceRupees: "0" };
    }
    setOpenRows(init);
    setOpenBankRupees("0");
    setOpenCashRupees("0");
    setOpenPasteText("");
    setShowOpeningModal(true);
  }

  function applyOpeningPaste(text: string) {
    setOpenPasteText(text);
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const byFlatNo = new Map(flats.map((f) => [f.flatNo.toLowerCase(), f.id]));
    const next = { ...openRows };
    for (const line of lines) {
      const sep = line.includes("\t") ? "\t" : ",";
      const [fNo, arr, adv] = line.split(sep).map((s) => s.trim());
      const fid = fNo ? byFlatNo.get(fNo.toLowerCase()) : undefined;
      if (fid) {
        next[fid] = {
          arrearsRupees: String(Number(arr || 0) || 0),
          advanceRupees: String(Number(adv || 0) || 0),
        };
      }
    }
    setOpenRows(next);
  }

  async function handleProposeOpeningBalances(e: FormEvent) {
    e.preventDefault();
    try {
      const rows = flats.map((f) => ({
        flatId: f.id,
        arrearsPaise: Math.round(Number(openRows[f.id]?.arrearsRupees || 0) * 100),
        advancePaise: Math.round(Number(openRows[f.id]?.advanceRupees || 0) * 100),
      }));
      await apiRequest("/billing/opening-balances/propose", {
        method: "POST",
        body: JSON.stringify({
          period,
          bankBalancePaise: Math.round(Number(openBankRupees || 0) * 100),
          cashBalancePaise: Math.round(Number(openCashRupees || 0) * 100),
          rows,
        }),
      });
      toast.success(`Opening balances proposed for ${period} — ask Chairman/Treasurer to approve`);
      setShowOpeningModal(false);
      await loadData();
      onUpdated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to propose opening balances");
    }
  }

  async function handleRecalculateClose(id: string) {
    try {
      await apiRequest(`/billing/month-close/${id}/recalculate`, { method: "POST" });
      toast.success(`Snapshot recalculated for ${period}`);
      await loadData();
      onUpdated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to recalculate snapshot");
    }
  }

  async function handleProposeClose() {
    try {
      await apiRequest("/billing/month-close/propose", {
        method: "POST",
        body: JSON.stringify({ period }),
      });
      toast.success(`Month close proposed for ${period}`);
      await loadData();
      onUpdated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to propose month close");
    }
  }

  async function handleApproveClose(id: string) {
    try {
      await apiRequest(`/billing/month-close/${id}/approve`, { method: "POST" });
      toast.success(`Month ${period} closed and locked`);
      await loadData();
      onUpdated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to approve month close");
    }
  }

  function handleRejectClose(id: string) {
    setModalReason("");
    setReasonModal({ mode: "reject", id });
  }

  function handleReopenClose(id: string) {
    setModalReason("");
    setReasonModal({ mode: "reopen", id });
  }

  async function handleConfirmReasonModal(e: FormEvent) {
    e.preventDefault();
    if (!reasonModal) return;
    const reason = modalReason.trim();
    if (!reason) {
      toast.error("Reason is required");
      return;
    }
    try {
      if (reasonModal.mode === "reject") {
        await apiRequest(`/billing/month-close/${reasonModal.id}/reject`, {
          method: "POST",
          body: JSON.stringify({ reason }),
        });
        toast.success(`Month close proposal rejected for ${period}`);
      } else if (reasonModal.mode === "reject_adj") {
        await apiRequest(`/billing/adjustments/${reasonModal.id}/reject`, {
          method: "POST",
          body: JSON.stringify({ reason }),
        });
        toast.success("Adjustment rejected");
      } else {
        await apiRequest(`/billing/month-close/${reasonModal.id}/reopen`, {
          method: "POST",
          body: JSON.stringify({ reason }),
        });
        toast.success(`Month ${period} reopened (previous snapshot archived)`);
      }
      setReasonModal(null);
      setModalReason("");
      await loadData();
      onUpdated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Action failed");
    }
  }

  async function handleCancelClose(id: string) {
    try {
      await apiRequest(`/billing/month-close/${id}`, { method: "DELETE" });
      toast.success(`Month close proposal cancelled for ${period}`);
      await loadData();
      onUpdated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to cancel month close");
    }
  }

  async function handleProposeAdjustment(e: FormEvent) {
    e.preventDefault();
    const amountPaise = Math.round(Number(adjAmountRupees || 0) * 100);
    if (!adjFlatId || amountPaise <= 0 || !adjReason.trim()) {
      toast.error("Flat, positive amount, and reason are required");
      return;
    }
    try {
      await apiRequest("/billing/adjustments", {
        method: "POST",
        body: JSON.stringify({
          flatId: adjFlatId,
          kind: adjKind,
          targetPeriod: adjTargetPeriod.trim() || undefined,
          openPeriod: period,
          amountPaise,
          reason: adjReason.trim(),
        }),
      });
      toast.success("Adjustment proposed for approval");
      setAdjAmountRupees("");
      setAdjReason("");
      setAdjTargetPeriod("");
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to propose adjustment");
    }
  }

  async function handleApproveAdjustment(id: string) {
    try {
      await apiRequest(`/billing/adjustments/${id}/approve`, { method: "POST" });
      toast.success("Adjustment approved & applied");
      await loadData();
      onUpdated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to approve adjustment");
    }
  }

  function handleRejectAdjustment(id: string) {
    setModalReason("");
    setReasonModal({ mode: "reject_adj", id });
  }

  async function handleCancelAdjustment(id: string) {
    try {
      await apiRequest(`/billing/adjustments/${id}`, { method: "DELETE" });
      toast.success("Adjustment cancelled");
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to cancel adjustment");
    }
  }

  function exportCsv() {
    if (!displayTotals) return;
    const rows = [
      ["Period", period, "Status", activeClosing?.status || "open"],
      [
        "Proposed By",
        activeClosing?.proposedByName || "-",
        "Approved By",
        activeClosing?.approvedByName || "-",
      ],
      [],
      [
        "Flat",
        "Opening Balance (Rs)",
        "Billed (Rs)",
        "Penalty (Rs)",
        "Collected (Rs)",
        "Closing Arrears (Rs)",
        "Closing Advance (Rs)",
      ],
      ...displayFlats.map((f) => [
        f.flatNo,
        (f.openingBalancePaise / 100).toFixed(2),
        (f.billedPaise / 100).toFixed(2),
        (f.penaltyPaise / 100).toFixed(2),
        (f.collectedPaise / 100).toFixed(2),
        (f.closingArrearsPaise / 100).toFixed(2),
        (f.closingAdvancePaise / 100).toFixed(2),
      ]),
      [],
      ["Bank Balance (Rs)", (displayTotals.bankBalancePaise / 100).toFixed(2)],
      ["Cash Balance (Rs)", (displayTotals.cashBalancePaise / 100).toFixed(2)],
      ["Total Expenses (Rs)", (displayTotals.totalExpensesPaise / 100).toFixed(2)],
    ];
    const csv = rows.map((r) => r.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `month-close-${period}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <div className="flex flex-wrap items-center gap-3">
          <div className="w-40">
            <label className={labelCls}>Accounting Month</label>
            <MonthPicker value={period} onChange={setPeriod} />
          </div>
          <div className="pt-5">
            {isClosed ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300">
                <Lock className="h-3.5 w-3.5" />
                Closed &amp; Locked
              </span>
            ) : activeClosing?.status === "proposed" ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700 ring-1 ring-amber-200 dark:bg-amber-500/15 dark:text-amber-300">
                Pending Approval (v{activeClosing.version})
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                Open Month
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => setShowPrintReport(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
          >
            <Printer className="h-3.5 w-3.5" />
            Print / PDF
          </button>
          {!activeClosing && (
            <>
              <button
                type="button"
                onClick={openOpeningBalancesModal}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700"
              >
                Set Opening Balances
              </button>
              <button
                type="button"
                onClick={handleProposeClose}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                <Lock className="h-3.5 w-3.5" />
                Propose Close
              </button>
            </>
          )}
          {activeClosing?.status === "proposed" && (
            <>
              {activeClosing.proposedBy !== user?.id && (
                <>
                  <button
                    type="button"
                    onClick={() => handleApproveClose(activeClosing.id)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Approve &amp; Lock
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRejectClose(activeClosing.id)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Reject
                  </button>
                </>
              )}
              {(activeClosing.proposedBy === user?.id || isChairman) && (
                <button
                  type="button"
                  onClick={() => handleCancelClose(activeClosing.id)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-200 px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-300 dark:bg-slate-700 dark:text-slate-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Cancel Proposal
                </button>
              )}
            </>
          )}
          {activeClosing?.status === "approved" && isChairman && (
            <>
              <button
                type="button"
                onClick={() => handleRecalculateClose(activeClosing.id)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Recalculate
              </button>
              <button
                type="button"
                onClick={() => handleReopenClose(activeClosing.id)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reopen (Chairman)
              </button>
            </>
          )}
        </div>
      </div>

      {/* Totals Summary */}
      {displayTotals && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
            <p className="text-xs text-slate-500">Billed / Penalty</p>
            <p className="mt-1 text-lg font-bold text-slate-900 dark:text-white">
              {fmtRs(displayTotals.totalBilledPaise)}
            </p>
            <p className="text-xs text-amber-600">Penalty: {fmtRs(displayTotals.totalPenaltyPaise)}</p>
          </div>
          <div className="rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
            <p className="text-xs text-slate-500">Collected / Expenses</p>
            <p className="mt-1 text-lg font-bold text-emerald-600">
              {fmtRs(displayTotals.totalCollectedPaise)}
            </p>
            <p className="text-xs text-slate-500">Expenses: {fmtRs(displayTotals.totalExpensesPaise)}</p>
          </div>
          <div className="rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
            <p className="text-xs text-slate-500">Closing Arrears / Advance</p>
            <p className="mt-1 text-lg font-bold text-rose-600">
              {fmtRs(displayTotals.totalPendingPaise)}
            </p>
            <p className="text-xs text-indigo-600">Advance: {fmtRs(displayTotals.totalAdvancePaise)}</p>
          </div>
          <div className="rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
            <p className="text-xs text-slate-500">Bank / Cash Balance</p>
            <p className="mt-1 text-lg font-bold text-slate-900 dark:text-white">
              Bank: {fmtRs(displayTotals.bankBalancePaise)}
            </p>
            <p className="text-xs text-slate-500">Cash: {fmtRs(displayTotals.cashBalancePaise)}</p>
          </div>
        </div>
      )}

      {activeClosing && (
        <div className="rounded-xl bg-slate-50 px-4 py-2.5 text-xs text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
          Proposed by <b>{activeClosing.proposedByName}</b> on{" "}
          {new Date(activeClosing.proposedAt).toLocaleDateString("en-IN")}
          {activeClosing.approvedByName && activeClosing.approvedAt && (
            <>
              {" "}
              · Approved by <b>{activeClosing.approvedByName}</b> on{" "}
              {new Date(activeClosing.approvedAt).toLocaleDateString("en-IN")}
            </>
          )}
        </div>
      )}

      {/* Flat-wise Closing Table */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ["all", "All Flats"],
                ["arrears", "With Arrears"],
                ["advance", "With Advance"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFlatStatusFilter(key)}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  flatStatusFilter === key
                    ? "bg-slate-900 text-white dark:bg-indigo-600"
                    : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              value={flatSearch}
              onChange={(e) => setFlatSearch(e.target.value)}
              placeholder="Filter flat no..."
              className="w-full rounded-xl border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-white"
            />
          </div>
        </div>

        <div className="max-h-96 overflow-auto rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-800 dark:text-slate-300">
              <tr>
                <th className="px-4 py-3">Flat</th>
                <th className="px-4 py-3 text-right">Opening</th>
                <th className="px-4 py-3 text-right">Billed</th>
                <th className="px-4 py-3 text-right">Penalty</th>
                <th className="px-4 py-3 text-right">Collected</th>
                <th className="px-4 py-3 text-right">Closing Arrears</th>
                <th className="px-4 py-3 text-right">Closing Advance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-slate-400">
                    Loading closing snapshot…
                  </td>
                </tr>
              ) : (
                displayFlats
                  .filter((f) => {
                    if (
                      flatSearch.trim() &&
                      !f.flatNo.toLowerCase().includes(flatSearch.trim().toLowerCase())
                    ) {
                      return false;
                    }
                    if (flatStatusFilter === "arrears" && f.closingArrearsPaise <= 0) return false;
                    if (flatStatusFilter === "advance" && f.closingAdvancePaise <= 0) return false;
                    return true;
                  })
                  .map((f) => (
                    <tr key={f.flatId}>
                      <td className="px-4 py-2.5 font-semibold">{f.flatNo}</td>
                      <td className="px-4 py-2.5 text-right">
                        {f.openingBalancePaise < 0
                          ? `Adv ${fmtRs(Math.abs(f.openingBalancePaise))}`
                          : fmtRs(f.openingBalancePaise)}
                      </td>
                      <td className="px-4 py-2.5 text-right">{fmtRs(f.billedPaise)}</td>
                      <td className="px-4 py-2.5 text-right">{fmtRs(f.penaltyPaise)}</td>
                      <td className="px-4 py-2.5 text-right text-emerald-600">{fmtRs(f.collectedPaise)}</td>
                      <td className="px-4 py-2.5 text-right font-semibold text-rose-600">
                        {fmtRs(f.closingArrearsPaise)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-semibold text-indigo-600">
                        {fmtRs(f.closingAdvancePaise)}
                      </td>
                    </tr>
                  ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Open-Month Reversals & Advance Refund/Transfer */}
      <div className="grid gap-6 lg:grid-cols-2">
        <form
          onSubmit={handleProposeAdjustment}
          className="space-y-3 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800"
        >
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Propose Adjustment / Advance Refund (Open Month: {period})
          </h3>
          {isClosed && (
            <div className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-500/30">
              Month <b>{period}</b> is closed and locked. Switch <b>Accounting Month</b> at the top to an open month (e.g. next month) to propose an adjustment or reversal.
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Flat</label>
              <select
                value={adjFlatId}
                onChange={(e) => setAdjFlatId(e.target.value)}
                className={inputCls}
              >
                {flats.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.flatNo}
                    {(f.advancePaise ?? 0) > 0 ? ` (Adv ${fmtRs(f.advancePaise ?? 0)})` : ""}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Type</label>
              <select
                value={adjKind}
                onChange={(e) => setAdjKind(e.target.value as typeof adjKind)}
                className={inputCls}
              >
                <option value="reversal">Closed-Month Reversal (Credit)</option>
                <option value="advance_refund">Advance Refund (Flat Sale / Move-out)</option>
                <option value="advance_transfer">Advance Transfer</option>
                <option value="credit_adjustment">Credit Adjustment</option>
                <option value="debit_adjustment">Debit Adjustment</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Amount (₹)</label>
              <input
                required
                type="number"
                min="1"
                step="0.01"
                value={adjAmountRupees}
                onChange={(e) => setAdjAmountRupees(e.target.value)}
                placeholder="200"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Target Closed Month (optional)</label>
              <MonthPicker
                value={adjTargetPeriod}
                onChange={setAdjTargetPeriod}
                allowClear
                placeholder="None (optional)"
              />
            </div>
          </div>
          <div>
            <label className={labelCls}>Reason (required)</label>
            <input
              required
              value={adjReason}
              onChange={(e) => setAdjReason(e.target.value)}
              placeholder="e.g. Refund advance on flat sale / Reversal for closed month"
              className={inputCls}
            />
          </div>
          <button
            type="submit"
            disabled={isClosed}
            className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            Propose Adjustment
          </button>
        </form>

        <div className="space-y-2 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">
            Adjustments &amp; Reversals Queue
          </h3>
          {adjustments.length === 0 ? (
            <p className="text-xs text-slate-400">No adjustments recorded yet.</p>
          ) : (
            <div className="max-h-72 space-y-2 overflow-auto">
              {adjustments.map((a) => (
                <div
                  key={a.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 p-3 text-xs dark:border-slate-800"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">
                        Flat {a.flatNo || "-"} · {fmtRs(a.amountPaise)}
                      </span>
                      <StatusBadge status={a.status} />
                    </div>
                    <p className="mt-0.5 text-slate-500">
                      {a.kind.replace("_", " ")} · Open {a.openPeriod}
                      {a.targetPeriod ? ` (Ref ${a.targetPeriod})` : ""} — {a.reason}
                    </p>
                  </div>
                  {a.status === "proposed" && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {a.proposedBy !== user?.id && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleApproveAdjustment(a.id)}
                            className="rounded-lg bg-emerald-600 px-2.5 py-1.5 font-semibold text-white hover:bg-emerald-700"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRejectAdjustment(a.id)}
                            className="rounded-lg bg-rose-600 px-2.5 py-1.5 font-semibold text-white hover:bg-rose-700"
                          >
                            Reject
                          </button>
                        </>
                      )}
                      {(a.proposedBy === user?.id || isChairman) && (
                        <button
                          type="button"
                          onClick={() => handleCancelAdjustment(a.id)}
                          className="rounded-lg bg-slate-200 px-2.5 py-1.5 font-semibold text-slate-800 hover:bg-slate-300 dark:bg-slate-700 dark:text-slate-100"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <Modal
        open={showOpeningModal}
        onClose={() => setShowOpeningModal(false)}
        title={`Set Opening / Go-Live Balances (${period})`}
        subtitle="Enter existing arrears/advances per flat and society Bank & Cash balances as of this month close. Requires second office bearer approval."
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleProposeOpeningBalances} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Opening Bank Balance (₹)</label>
              <input
                type="number"
                step="0.01"
                value={openBankRupees}
                onChange={(e) => setOpenBankRupees(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Opening Cash Balance (₹)</label>
              <input
                type="number"
                step="0.01"
                value={openCashRupees}
                onChange={(e) => setOpenCashRupees(e.target.value)}
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>Quick Paste from Excel / CSV (optional: flatNo, arrears, advance)</label>
            <textarea
              rows={2}
              value={openPasteText}
              onChange={(e) => applyOpeningPaste(e.target.value)}
              placeholder={"101,800,0\n102,0,200"}
              className={`${inputCls} font-mono text-xs`}
            />
          </div>

          <div className="max-h-64 overflow-auto rounded-xl border border-slate-200 dark:border-slate-700">
            <table className="w-full min-w-[380px] text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                <tr>
                  <th className="px-3 py-2">Flat</th>
                  <th className="px-3 py-2">Opening Arrears (₹)</th>
                  <th className="px-3 py-2">Opening Advance (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {flats.map((f) => (
                  <tr key={f.id}>
                    <td className="px-3 py-1.5 font-semibold">{f.flatNo}</td>
                    <td className="px-3 py-1.5">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={openRows[f.id]?.arrearsRupees ?? "0"}
                        onChange={(e) =>
                          setOpenRows((prev) => ({
                            ...prev,
                            [f.id]: {
                              arrearsRupees: e.target.value,
                              advanceRupees: Number(e.target.value) > 0 ? "0" : prev[f.id]?.advanceRupees ?? "0",
                            },
                          }))
                        }
                        className="w-28 rounded-lg border border-slate-200 bg-transparent px-2 py-1 text-xs dark:border-slate-700"
                      />
                    </td>
                    <td className="px-3 py-1.5">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={openRows[f.id]?.advanceRupees ?? "0"}
                        onChange={(e) =>
                          setOpenRows((prev) => ({
                            ...prev,
                            [f.id]: {
                              arrearsRupees: Number(e.target.value) > 0 ? "0" : prev[f.id]?.arrearsRupees ?? "0",
                              advanceRupees: e.target.value,
                            },
                          }))
                        }
                        className="w-28 rounded-lg border border-slate-200 bg-transparent px-2 py-1 text-xs dark:border-slate-700"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowOpeningModal(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Propose Opening Balances
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(reasonModal)}
        onClose={() => setReasonModal(null)}
        title={
          reasonModal?.mode === "reject"
            ? "Reject Month Close Proposal"
            : reasonModal?.mode === "reject_adj"
              ? "Reject Adjustment Proposal"
              : "Reopen Closed Month"
        }
        subtitle={`Period: ${period}`}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleConfirmReasonModal} className="space-y-4">
          <div>
            <label className={labelCls}>Reason (required)</label>
            <input
              required
              autoFocus
              value={modalReason}
              onChange={(e) => setModalReason(e.target.value)}
              placeholder={
                reasonModal?.mode === "reject"
                  ? "e.g. Missing bank entry for flat 102"
                  : reasonModal?.mode === "reject_adj"
                    ? "e.g. Incorrect adjustment amount"
                    : "e.g. Need to record missed expense before locking"
              }
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setReasonModal(null)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              {reasonModal?.mode === "reopen" ? "Reopen Month" : "Reject Proposal"}
            </button>
          </div>
        </form>
      </Modal>

      {showPrintReport &&
        displayTotals &&
        createPortal(
          <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/60 p-4 print:static print:overflow-visible print:bg-white print:p-[12mm]">
            <div className="mx-auto max-w-4xl rounded-2xl bg-white p-6 text-slate-900 shadow-2xl print:max-w-none print:rounded-none print:p-0 print:shadow-none">
              <div className="no-print mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
                <span className="text-sm font-semibold text-slate-700">
                  Month Closing Report — {period}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    <Printer className="h-3.5 w-3.5" />
                    Print / Save PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPrintReport(false)}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    aria-label="Close report"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="text-center">
                <h1 className="text-lg font-bold uppercase">{society?.name || "Housing Society"}</h1>
                <p className="text-xs font-semibold">
                  Month Closing Balance Report — {period} (
                  {activeClosing?.status === "approved"
                    ? `Closed v${activeClosing.version}`
                    : "Preview / Open"}
                  )
                </p>
              </div>

              <div className="mt-4 grid grid-cols-4 gap-2 border border-black p-2.5 text-xs">
                <div>
                  <span className="text-slate-600">Billed:</span>{" "}
                  <b>{fmtRs(displayTotals.totalBilledPaise)}</b>
                </div>
                <div>
                  <span className="text-slate-600">Penalty:</span>{" "}
                  <b>{fmtRs(displayTotals.totalPenaltyPaise)}</b>
                </div>
                <div>
                  <span className="text-slate-600">Collected:</span>{" "}
                  <b>{fmtRs(displayTotals.totalCollectedPaise)}</b>
                </div>
                <div>
                  <span className="text-slate-600">Expenses:</span>{" "}
                  <b>{fmtRs(displayTotals.totalExpensesPaise)}</b>
                </div>
                <div>
                  <span className="text-slate-600">Closing Arrears:</span>{" "}
                  <b>{fmtRs(displayTotals.totalPendingPaise)}</b>
                </div>
                <div>
                  <span className="text-slate-600">Closing Advance:</span>{" "}
                  <b>{fmtRs(displayTotals.totalAdvancePaise)}</b>
                </div>
                <div>
                  <span className="text-slate-600">Bank Balance:</span>{" "}
                  <b>{fmtRs(displayTotals.bankBalancePaise)}</b>
                </div>
                <div>
                  <span className="text-slate-600">Cash Balance:</span>{" "}
                  <b>{fmtRs(displayTotals.cashBalancePaise)}</b>
                </div>
              </div>

              <table className="mt-4 w-full border-collapse border border-black text-xs">
                <thead>
                  <tr className="bg-slate-100">
                    <th className="border border-black px-2 py-1 text-left">Flat</th>
                    <th className="border border-black px-2 py-1 text-right">Opening</th>
                    <th className="border border-black px-2 py-1 text-right">Billed</th>
                    <th className="border border-black px-2 py-1 text-right">Penalty</th>
                    <th className="border border-black px-2 py-1 text-right">Collected</th>
                    <th className="border border-black px-2 py-1 text-right">Closing Arrears</th>
                    <th className="border border-black px-2 py-1 text-right">Closing Advance</th>
                  </tr>
                </thead>
                <tbody>
                  {displayFlats.map((f) => (
                    <tr key={f.flatId}>
                      <td className="border border-black px-2 py-1 font-semibold">{f.flatNo}</td>
                      <td className="border border-black px-2 py-1 text-right">
                        {f.openingBalancePaise < 0
                          ? `Adv ${fmtRs(Math.abs(f.openingBalancePaise))}`
                          : fmtRs(f.openingBalancePaise)}
                      </td>
                      <td className="border border-black px-2 py-1 text-right">
                        {fmtRs(f.billedPaise)}
                      </td>
                      <td className="border border-black px-2 py-1 text-right">
                        {fmtRs(f.penaltyPaise)}
                      </td>
                      <td className="border border-black px-2 py-1 text-right">
                        {fmtRs(f.collectedPaise)}
                      </td>
                      <td className="border border-black px-2 py-1 text-right font-semibold">
                        {fmtRs(f.closingArrearsPaise)}
                      </td>
                      <td className="border border-black px-2 py-1 text-right">
                        {fmtRs(f.closingAdvancePaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="mt-8 flex items-center justify-between text-xs font-semibold">
                <div>
                  Proposed By: {activeClosing?.proposedByName || "Pending"}
                  {activeClosing?.proposedAt
                    ? ` (${new Date(activeClosing.proposedAt).toLocaleDateString("en-IN")})`
                    : ""}
                </div>
                <div>
                  Approved By: {activeClosing?.approvedByName || "Pending"}
                  {activeClosing?.approvedAt
                    ? ` (${new Date(activeClosing.approvedAt).toLocaleDateString("en-IN")})`
                    : ""}
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
