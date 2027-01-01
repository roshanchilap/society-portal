import {
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  FileSpreadsheet,
  ImagePlus,
  IndianRupee,
  Lock,
  MessageCircle,
  Pencil,
  Plus,
  Printer,
  Receipt,
  Search,
  Settings2,
  Users,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import { uploadCompressedImage } from "../lib/compressImage";
import { downloadCsv } from "../lib/csvExport";
import Modal from "../components/Modal";
import MonthCloseTab from "../components/MonthCloseTab";
import PaidReportModal from "../components/PaidReportModal";
import { Pagination, type PaginationMeta } from "../components/Pagination";
import ProtectedImage from "../components/ProtectedImage";
import ReceiptModal, { type ReceiptData } from "../components/ReceiptModal";
import ReconciliationTab from "../components/ReconciliationTab";
import { EmptyState, inputCls, labelCls, LoadingCards, PageHeader, StatCard, StatusBadge } from "../components/ui";
import { formatCurrency, formatNumber, formatPeriod } from "../lib/format";
import { COMMITTEE_ROLES, useAuthStore } from "../store/authStore";
import { useLangStore, useT } from "../store/langStore";
import { toast } from "../store/toastStore";

interface Bill {
  id: string;
  flatId: string;
  flatNo: string;
  period: string;
  billNo: string;
  totalPaise: number;
  arrearsPaise: number;
  interestPaise: number;
  paidPaise: number;
  advanceAppliedPaise?: number;
  penaltyAppliedAt?: string | null;
  dueDate: string;
  status: string;
}

interface PenaltySettings {
  penaltyMode: "none" | "fixed_monthly" | "percent_monthly";
  lateFeePaise: number;
  interestPercent: number;
  dueMode: "end_of_month" | "fixed_day";
  graceDays: number;
  autoBillingEnabled?: boolean;
}

interface Payment {
  id: string;
  flatNo: string;
  amountPaise: number;
  method: string;
  utr: string | null;
  proofKey?: string | null;
  status: string;
  receiptNo: string | null;
  createdAt: string;
}

interface ChargeHead {
  id: string;
  name: string;
  basis: "equal" | "per_sqft" | "fixed";
  defaultAmountPaise: number;
  fund: string;
  active: boolean;
}

interface Defaulter {
  flatId: string;
  flatNo: string;
  unpaidBillsCount: number;
  totalDuePaise: number;
  oldestDueDate: string;
  periods: string[];
}

function formatPeriodLabel(period: string): string {
  const [y, m] = period.split("-").map(Number);
  if (!y || !m) return period;
  const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-IN", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  return `${label} (${period})`;
}

export default function BillingPage() {
  const { role, society } = useAuthStore();
  const t = useT();
  const isCommittee = role ? COMMITTEE_ROLES.includes(role) : false;
  const canManageBilling = role === "chairman" || role === "treasurer";
  const canConfigurePenalty =
    role === "chairman" || role === "treasurer" || role === "secretary";
  const isTenant = role === "tenant";
  const canReconcile = role === "chairman" || role === "treasurer";

  const [tab, setTab] = useState<"bills" | "defaulters" | "heads" | "reconcile" | "close">("bills");
  const [bills, setBills] = useState<Bill[]>([]);
  const [serverSummary, setServerSummary] = useState<{
    totalBilledPaise: number;
    totalCollectedPaise: number;
    totalPendingPaise: number;
  } | null>(null);
  const [periodSummaries, setPeriodSummaries] = useState<
    Record<string, { totalBilledPaise: number; totalCollectedPaise: number; totalPendingPaise: number }>
  >({});
  const [payments, setPayments] = useState<Payment[]>([]);
  const [heads, setHeads] = useState<ChargeHead[]>([]);
  const [defaulters, setDefaulters] = useState<Defaulter[]>([]);

  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [billSearch, setBillSearch] = useState("");
  const [billPeriodFilter, setBillPeriodFilter] = useState("all");
  const [billStatusFilter, setBillStatusFilter] = useState<"all" | "unpaid" | "paid" | "rolled_over">("all");
  const [billPage, setBillPage] = useState(1);
  const BILLS_PER_PAGE = 12;
  const [payPage, setPayPage] = useState(1);
  const [payPagination, setPayPagination] = useState<PaginationMeta | null>(null);
  const [loading, setLoading] = useState(true);

  const [utrByBill, setUtrByBill] = useState<Record<string, string>>({});
  const [methodByBill, setMethodByBill] = useState<Record<string, "upi" | "bank" | "cheque">>({});
  const [amountByBill, setAmountByBill] = useState<Record<string, string>>({});
  const [proofByBill, setProofByBill] = useState<Record<string, string>>({});
  const [proofSizeByBill, setProofSizeByBill] = useState<Record<string, string>>({});
  const [uploadingProofBillId, setUploadingProofBillId] = useState<string | null>(null);
  const [proofPreview, setProofPreview] = useState<Payment | null>(null);
  const [message, setMessage] = useState("");
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  const [waiveTarget, setWaiveTarget] = useState<{ bill: Bill; deltaRupees: number } | null>(null);
  const [waiveReason, setWaiveReason] = useState("");
  const [penalizingId, setPenalizingId] = useState<string | null>(null);
  const [reverseTarget, setReverseTarget] = useState<Payment | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const [showPaidReport, setShowPaidReport] = useState(false);
  const [copiedUpi, setCopiedUpi] = useState(false);

  // Charge head form
  const [headName, setHeadName] = useState("");
  const [headBasis, setHeadBasis] = useState<"equal" | "per_sqft" | "fixed">("equal");
  const [headAmountRupees, setHeadAmountRupees] = useState("");

  // Edit charge head
  const [editingHeadId, setEditingHeadId] = useState<string | null>(null);
  const [editHeadName, setEditHeadName] = useState("");
  const [editHeadBasis, setEditHeadBasis] = useState<"equal" | "per_sqft" | "fixed">("equal");
  const [editHeadAmount, setEditHeadAmount] = useState("");

  // Penalty settings
  const [penaltyMode, setPenaltyMode] = useState<"none" | "fixed_monthly" | "percent_monthly">(
    "fixed_monthly",
  );
  const [lateFeeRupees, setLateFeeRupees] = useState("100");
  const [interestPercent, setInterestPercent] = useState("1.5");
  const [dueMode, setDueMode] = useState<"end_of_month" | "fixed_day">("end_of_month");
  const [graceDays, setGraceDays] = useState("10");
  const [autoBillingEnabled, setAutoBillingEnabled] = useState(false);

  async function loadPayments(targetPage = payPage) {
    const r = await apiRequest<{ payments: Payment[]; pagination?: PaginationMeta }>(
      `/billing/payments?page=${targetPage}&limit=10`,
    );
    setPayments(r.payments);
    setPayPagination(r.pagination ?? null);
  }

  async function loadAll() {
    const reqs: Promise<unknown>[] = [
      apiRequest<{
        bills: Bill[];
        summary?: { totalBilledPaise: number; totalCollectedPaise: number; totalPendingPaise: number };
        periodSummaries?: Record<
          string,
          { totalBilledPaise: number; totalCollectedPaise: number; totalPendingPaise: number }
        >;
      }>("/billing/bills?limit=1000").then((r) => {
        setBills(r.bills);
        setServerSummary(r.summary ?? null);
        setPeriodSummaries(r.periodSummaries ?? {});
      }),
      loadPayments(payPage),
    ];
    if (isCommittee) {
      reqs.push(
        apiRequest<{ chargeHeads: ChargeHead[] }>("/billing/charge-heads?all=1").then((r) =>
          setHeads(r.chargeHeads),
        ),
        apiRequest<{ defaulters: Defaulter[] }>("/billing/defaulters").then((r) =>
          setDefaulters(r.defaulters),
        ),
        apiRequest<{ settings: PenaltySettings }>("/billing/settings").then((r) => {
          setPenaltyMode(r.settings.penaltyMode);
          setLateFeeRupees((r.settings.lateFeePaise / 100).toString());
          setInterestPercent(r.settings.interestPercent.toString());
          setDueMode(r.settings.dueMode || "end_of_month");
          setGraceDays(r.settings.graceDays.toString());
          setAutoBillingEnabled(Boolean(r.settings.autoBillingEnabled));
        }),
      );
    }
    await Promise.all(reqs);
    setLoading(false);
  }

  useEffect(() => {
    loadPayments(payPage).catch(console.error);
  }, [payPage]);

  useEffect(() => {
    loadAll().catch((err) => {
      setLoading(false);
      console.error(err);
    });
  }, [isCommittee]);

  async function handleGenerate(e: FormEvent) {
    e.preventDefault();
    try {
      const res = await apiRequest<{ generatedCount: number }>("/billing/generate", {
        method: "POST",
        body: JSON.stringify({ period }),
      });
      toast.success(
        t("billing.toastBillsGenerated", {
          count: res.generatedCount,
          period: formatPeriod(period, useLangStore.getState().lang),
        }),
      );
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleProofUpload(billId: string, file: File | undefined) {
    if (!file) return;
    setUploadingProofBillId(billId);
    try {
      const res = await uploadCompressedImage(file, "payments");
      setProofByBill((prev) => ({ ...prev, [billId]: res.key }));
      setProofSizeByBill((prev) => ({
        ...prev,
        [billId]: `${Math.round(res.compressedBytes / 1024)} KB`,
      }));
      toast.success(t("billing.proofUploaded"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    } finally {
      setUploadingProofBillId(null);
    }
  }

  async function handleSubmitUtr(bill: Bill) {
    const payMethod = methodByBill[bill.id] || "upi";
    const rawRef = (utrByBill[bill.id] || "").trim();
    const utr = payMethod === "upi" ? rawRef.replace(/\D/g, "") : rawRef.replace(/[^A-Za-z0-9-]/g, "");
    const proofKey = proofByBill[bill.id] || null;
    if (!utr && !proofKey) {
      toast.error(payMethod === "upi" ? t("billing.toastEnterUtrOrProof") : t("billing.toastEnterRef"));
      return;
    }
    if (utr && payMethod === "upi" && !/^\d{12}$/.test(utr)) {
      toast.error(t("billing.toastEnterUtr"));
      return;
    }
    if (utr && payMethod !== "upi" && !/^[A-Za-z0-9-]{4,24}$/.test(utr)) {
      toast.error(t("billing.toastEnterRef"));
      return;
    }
    const due = Math.max(
      0,
      bill.totalPaise + bill.arrearsPaise + bill.interestPaise - bill.paidPaise,
    );
    const customRupees = amountByBill[bill.id]?.trim();
    const amountPaise = customRupees ? Math.round(Number(customRupees) * 100) : due;
    if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
      toast.error(t("billing.toastInvalidAmount"));
      return;
    }
    try {
      const res = await apiRequest<{ payment: Payment }>("/billing/payments", {
        method: "POST",
        body: JSON.stringify({
          flatId: bill.flatId,
          billId: bill.id,
          amountPaise,
          method: payMethod,
          ...(utr ? { utr } : {}),
          ...(proofKey ? { proofKey } : {}),
        }),
      });
      setPayments((prev) => [{ ...res.payment, flatNo: bill.flatNo }, ...prev]);
      setPayPage(1);
      toast.success(t("billing.toastUtrSubmitted"));
      setUtrByBill((prev) => ({ ...prev, [bill.id]: "" }));
      setAmountByBill((prev) => ({ ...prev, [bill.id]: "" }));
      setProofByBill((prev) => {
        const next = { ...prev };
        delete next[bill.id];
        return next;
      });
      setProofSizeByBill((prev) => {
        const next = { ...prev };
        delete next[bill.id];
        return next;
      });
      await Promise.all([loadAll(), loadPayments(1)]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleAddPenalty(bill: Bill, deltaRupees: number) {
    if (deltaRupees < 0) {
      setWaiveTarget({ bill, deltaRupees });
      setWaiveReason("");
      return;
    }
    if (bill.penaltyAppliedAt) {
      // Previously waived (fully or partially): re-add/top-up needs explicit
      // reAddAfterWaive + a real reason, collected via the same modal.
      setWaiveTarget({ bill, deltaRupees });
      setWaiveReason("");
      return;
    }
    if (penalizingId) return;
    setPenalizingId(bill.id);
    try {
      await apiRequest(`/billing/bills/${bill.id}/adjust`, {
        method: "POST",
        body: JSON.stringify({
          penaltyDeltaPaise: Math.round(deltaRupees * 100),
          reason: "Late Payment Penalty",
        }),
      });
      toast.success(t("billing.toastPenaltyAdded", { flat: bill.flatNo }));
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    } finally {
      setPenalizingId(null);
    }
  }

  async function handleConfirmReverse(e: FormEvent) {
    e.preventDefault();
    if (!reverseTarget) return;
    const reason = reverseReason.trim();
    if (!reason) {
      toast.error(t("billing.toastEnterReason"));
      return;
    }
    try {
      await apiRequest(`/billing/payments/${reverseTarget.id}/reverse`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      toast.success(t("billing.toastReversed"));
      setReverseTarget(null);
      setReverseReason("");
      await Promise.all([loadAll(), loadPayments(payPage)]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleConfirmWaive(e: FormEvent) {
    e.preventDefault();
    if (!waiveTarget) return;
    const reason = waiveReason.trim();
    if (!reason) {
      toast.error(t("billing.toastEnterReason"));
      return;
    }
    try {
      await apiRequest(`/billing/bills/${waiveTarget.bill.id}/adjust`, {
        method: "POST",
        body: JSON.stringify({
          penaltyDeltaPaise: Math.round(waiveTarget.deltaRupees * 100),
          reason,
          ...(waiveTarget.deltaRupees > 0 ? { reAddAfterWaive: true } : {}),
        }),
      });
      toast.success(
        waiveTarget.deltaRupees > 0
          ? t("billing.toastPenaltyAdded", { flat: waiveTarget.bill.flatNo })
          : t("billing.toastPenaltyWaived", { flat: waiveTarget.bill.flatNo }),
      );
      setWaiveTarget(null);
      setWaiveReason("");
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    try {
      await apiRequest("/billing/settings", {
        method: "PUT",
        body: JSON.stringify({
          penaltyMode,
          lateFeePaise: Math.round(Number(lateFeeRupees || 0) * 100),
          interestPercent: Number(interestPercent || 0),
          dueMode,
          graceDays: Number(graceDays || 10),
          autoBillingEnabled,
        }),
      });
      toast.success(t("billing.toastRuleSaved"));
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleVerify(paymentId: string, action: "verify" | "reject") {
    try {
      await apiRequest(`/billing/payments/${paymentId}/verify`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      toast.success(action === "verify" ? t("billing.toastVerified") : t("billing.toastRejected"));
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleOpenReceipt(paymentId: string) {
    const res = await apiRequest<{ receipt: ReceiptData }>(`/billing/payments/${paymentId}/receipt`);
    setReceipt(res.receipt);
  }

  async function handleAddHead(e: FormEvent) {
    e.preventDefault();
    await apiRequest("/billing/charge-heads", {
      method: "POST",
      body: JSON.stringify({
        name: headName,
        basis: headBasis,
        defaultAmountPaise: Math.round(Number(headAmountRupees || 0) * 100),
      }),
    });
    setHeadName("");
    setHeadAmountRupees("");
    toast.success(t("billing.toastHeadAdded"));
    await loadAll();
  }

  async function handleToggleHead(head: ChargeHead) {
    await apiRequest(`/billing/charge-heads/${head.id}`, {
      method: "PATCH",
      body: JSON.stringify({ active: !head.active }),
    });
    await loadAll();
  }

  function startEditHead(head: ChargeHead) {
    setEditingHeadId(head.id);
    setEditHeadName(head.name);
    setEditHeadBasis(head.basis);
    setEditHeadAmount((head.defaultAmountPaise / 100).toString());
  }

  async function handleSaveHead(e: FormEvent, headId: string) {
    e.preventDefault();
    await apiRequest(`/billing/charge-heads/${headId}`, {
      method: "PATCH",
      body: JSON.stringify({
        name: editHeadName,
        basis: editHeadBasis,
        defaultAmountPaise: Math.round(Number(editHeadAmount || 0) * 100),
      }),
    });
    setEditingHeadId(null);
    toast.success(t("billing.toastHeadUpdated"));
    await loadAll();
  }

  function shareBillWhatsApp(bill: Bill) {
    const due =
      Math.max(0, bill.totalPaise + bill.arrearsPaise + bill.interestPaise - bill.paidPaise) / 100;
    const text = [
      `*${society?.name || "Housing Society"} — Maintenance Bill*`,
      `Flat: ${bill.flatNo} | Period: ${bill.period}`,
      `Amount Due: ₹${due.toLocaleString("en-IN")}`,
      `Due Date: ${bill.dueDate}`,
      society?.upiId ? `UPI ID: ${society.upiId}` : "",
      society?.bankDetails?.accountNo
        ? `Bank: ${[society.bankDetails.bankName, `A/C ${society.bankDetails.accountNo}`, society.bankDetails.ifsc ? `IFSC ${society.bankDetails.ifsc}` : ""].filter(Boolean).join(" | ")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  }

  function shareDefaulterWhatsApp(d: Defaulter) {
    const text = [
      `*${society?.name || "Housing Society"} — Payment Reminder*`,
      `Flat ${d.flatNo} has ${d.unpaidBillsCount} pending maintenance bill(s) (${d.periods.join(", ")}).`,
      `Total Due: ₹${(d.totalDuePaise / 100).toLocaleString("en-IN")}`,
      society?.upiId ? `Please pay via UPI: ${society.upiId}` : "",
      society?.bankDetails?.accountNo
        ? `Bank: ${[society.bankDetails.bankName, `A/C ${society.bankDetails.accountNo}`, society.bankDetails.ifsc ? `IFSC ${society.bankDetails.ifsc}` : ""].filter(Boolean).join(" | ")}`
        : "",
    ]
      .filter(Boolean)
      .join("\n");
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  }

  function exportDefaultersCsv() {
    const totalDue = defaulters.reduce((s, d) => s + d.totalDuePaise, 0);
    downloadCsv(`defaulters-${new Date().toISOString().slice(0, 10)}.csv`, [
      ["Flat", "Unpaid Bills", "Total Due (INR)", "Oldest Due Date", "Periods"],
      ...defaulters.map((d) => [
        d.flatNo,
        d.unpaidBillsCount,
        (d.totalDuePaise / 100).toFixed(2),
        d.oldestDueDate,
        d.periods.join(" "),
      ]),
      ["TOTAL", defaulters.reduce((s, d) => s + d.unpaidBillsCount, 0), (totalDue / 100).toFixed(2), "", ""],
    ]);
  }

  function exportFilteredBillsCsv() {
    const sumBase = filteredBills.reduce((s, b) => s + b.totalPaise, 0);
    const sumArr = filteredBills.reduce((s, b) => s + b.arrearsPaise, 0);
    const sumPen = filteredBills.reduce((s, b) => s + b.interestPaise, 0);
    const sumPaid = filteredBills.reduce((s, b) => s + b.paidPaise, 0);
    const sumDue = filteredBills.reduce(
      (s, b) => s + Math.max(0, b.totalPaise + b.arrearsPaise + b.interestPaise - b.paidPaise),
      0,
    );
    downloadCsv(`bills-${billStatusFilter}-${billPeriodFilter}.csv`, [
      ["Flat", "Period", "Bill No", "Base (INR)", "Arrears (INR)", "Penalty (INR)", "Paid (INR)", "Balance Due (INR)", "Status"],
      ...filteredBills.map((b) => {
        const due = Math.max(0, b.totalPaise + b.arrearsPaise + b.interestPaise - b.paidPaise);
        return [
          b.flatNo,
          b.period,
          b.billNo,
          (b.totalPaise / 100).toFixed(2),
          (b.arrearsPaise / 100).toFixed(2),
          (b.interestPaise / 100).toFixed(2),
          (b.paidPaise / 100).toFixed(2),
          (due / 100).toFixed(2),
          b.status,
        ];
      }),
      ["TOTAL", "", "", (sumBase / 100).toFixed(2), (sumArr / 100).toFixed(2), (sumPen / 100).toFixed(2), (sumPaid / 100).toFixed(2), (sumDue / 100).toFixed(2), ""],
    ]);
    toast.success(`Exported ${filteredBills.length} bill record(s)`);
  }

  const activeBills = bills.filter((b) => b.status !== "rolled_over" && b.status !== "cancelled");
  const summaryBills =
    billPeriodFilter !== "all"
      ? bills.filter((b) => b.status !== "cancelled" && b.period === billPeriodFilter)
      : activeBills;
  const activeSummary =
    billPeriodFilter === "all" ? serverSummary : (periodSummaries[billPeriodFilter] ?? null);
  const totalBilledPaise = activeSummary
    ? activeSummary.totalBilledPaise
    : summaryBills.reduce((s, b) => s + b.totalPaise + b.arrearsPaise + b.interestPaise, 0);
  const totalCollectedPaise = activeSummary
    ? activeSummary.totalCollectedPaise
    : summaryBills.reduce((s, b) => s + b.paidPaise, 0);
  const totalPendingPaise = activeSummary
    ? activeSummary.totalPendingPaise
    : summaryBills.reduce(
        (s, b) => s + Math.max(0, b.totalPaise + b.arrearsPaise + b.interestPaise - b.paidPaise),
        0,
      );

  const uniquePeriods = Array.from(new Set(bills.map((b) => b.period))).sort().reverse();
  const filteredBills = bills.filter((b) => {
    if (billPeriodFilter !== "all" && b.period !== billPeriodFilter) return false;
    if (billStatusFilter === "unpaid" && (b.status === "paid" || b.status === "rolled_over")) {
      return false;
    }
    if (billStatusFilter === "paid" && b.status !== "paid") return false;
    if (billStatusFilter === "rolled_over" && b.status !== "rolled_over") return false;
    if (billSearch && !b.flatNo.toLowerCase().includes(billSearch.toLowerCase())) return false;
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(filteredBills.length / BILLS_PER_PAGE));
  const safePage = Math.min(billPage, totalPages);
  const pagedBills = filteredBills.slice(
    (safePage - 1) * BILLS_PER_PAGE,
    safePage * BILLS_PER_PAGE,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("billing.title")}
        subtitle={
          isTenant
            ? t("dashboard.tenantDuesHidden")
            : society?.upiId
              ? t("billing.upiInstructions", { upiId: society.upiId })
              : t("billing.subtitle")
        }
        action={
          canManageBilling && (
            <form onSubmit={handleGenerate} className="flex items-center gap-2">
              <input
                type="month"
                value={period}
                onChange={(e) => setPeriod(e.target.value)}
                className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
              />
              <button
                type="submit"
                className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
              >
                {t("billing.generate")}
              </button>
            </form>
          )
        }
      />

      {isCommittee && (
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setTab("bills")}
            className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition ${
              tab === "bills"
                ? "bg-slate-900 text-white dark:bg-indigo-600"
                : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800"
            }`}
          >
            <CreditCard className="h-3.5 w-3.5" />
            {t("billing.tabBills")}
          </button>
          <button
            onClick={() => setTab("defaulters")}
            className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition ${
              tab === "defaulters"
                ? "bg-slate-900 text-white dark:bg-indigo-600"
                : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800"
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            {t("billing.tabDefaulters")} ({defaulters.length})
          </button>
          {canConfigurePenalty && (
            <button
              onClick={() => setTab("heads")}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                tab === "heads"
                  ? "bg-slate-900 text-white dark:bg-indigo-600"
                  : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800"
              }`}
            >
              <Settings2 className="h-3.5 w-3.5" />
              {canManageBilling ? `${t("billing.tabHeads")} (${heads.length})` : t("billing.penaltyRuleTitle")}
            </button>
          )}
          {canReconcile && (
            <button
              onClick={() => setTab("reconcile")}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                tab === "reconcile"
                  ? "bg-slate-900 text-white dark:bg-indigo-600"
                  : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800"
              }`}
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              {t("billing.tabReconcile")}
            </button>
          )}
          {canReconcile && (
            <button
              onClick={() => setTab("close")}
              className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                tab === "close"
                  ? "bg-slate-900 text-white dark:bg-indigo-600"
                  : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800"
              }`}
            >
              <Lock className="h-3.5 w-3.5" />
              {t("billing.tabMonthClose")}
            </button>
          )}
        </div>
      )}

      {message && (
        <div className="rounded-xl bg-indigo-50 px-4 py-3 text-sm font-medium text-indigo-800 ring-1 ring-indigo-200">
          {message}
        </div>
      )}

      {/* TAB 1: BILLS & PAYMENTS */}
      {tab === "reconcile" && canReconcile && <ReconciliationTab onUpdated={loadAll} />}
      {tab === "close" && canReconcile && <MonthCloseTab onUpdated={loadAll} />}
      {tab === "bills" &&
        (loading ? (
          <LoadingCards count={3} />
        ) : (
        <>
          {/* Summary Strip */}
          {bills.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
              {isCommittee ? (
                <>
                  <StatCard
                    label={t("billing.totalBilled")}
                    value={formatCurrency(totalBilledPaise, useLangStore.getState().lang)}
                    icon={CreditCard}
                    tone="indigo"
                  />
                  <StatCard
                    label={t("billing.collected")}
                    value={formatCurrency(totalCollectedPaise, useLangStore.getState().lang)}
                    hint={
                      totalBilledPaise > 0
                        ? `${Math.round((totalCollectedPaise / totalBilledPaise) * 100)}%`
                        : undefined
                    }
                    icon={CheckCircle2}
                    tone="emerald"
                  />
                  <StatCard
                    label={t("billing.pending")}
                    value={formatCurrency(totalPendingPaise, useLangStore.getState().lang)}
                    icon={IndianRupee}
                    tone={totalPendingPaise > 0 ? "amber" : "emerald"}
                  />
                </>
              ) : (
                <>
                  <StatCard
                    label={t("billing.pending")}
                    value={formatCurrency(totalPendingPaise, useLangStore.getState().lang)}
                    icon={IndianRupee}
                    tone={totalPendingPaise > 0 ? "amber" : "emerald"}
                  />
                  <StatCard
                    label={t("billing.collected")}
                    value={formatCurrency(totalCollectedPaise, useLangStore.getState().lang)}
                    icon={CheckCircle2}
                    tone="emerald"
                  />
                  <StatCard
                    label={t("billing.payHistory")}
                    value={formatNumber(payments.filter((p) => p.status === "submitted").length, useLangStore.getState().lang)}
                    icon={CreditCard}
                    tone="indigo"
                  />
                </>
              )}
            </div>
          )}

          {!isCommittee && totalPendingPaise > 0 && (society?.upiId || society?.bankDetails?.accountNo) && (
            <div className="space-y-3 rounded-2xl bg-indigo-50 p-4 text-sm ring-1 ring-indigo-200 dark:bg-indigo-500/10 dark:ring-indigo-500/30">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-bold text-indigo-950 dark:text-indigo-200">
                    {t("billing.payViaUpi", { amount: formatNumber(totalPendingPaise / 100, useLangStore.getState().lang) })}
                  </p>
                  {society?.upiId && (
                    <p className="mt-0.5 text-xs text-indigo-800 dark:text-indigo-300">
                      {t("billing.upiInstructions", { upiId: society.upiId })}
                    </p>
                  )}
                </div>
                {society?.upiId && (
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(society.upiId || "");
                      setCopiedUpi(true);
                      toast.success(t("billing.upiCopied"));
                      setTimeout(() => setCopiedUpi(false), 2000);
                    }}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 sm:min-h-0"
                  >
                    {copiedUpi ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedUpi ? t("common.copied") : t("billing.copyUpi")}
                  </button>
                )}
              </div>
              {society?.bankDetails?.accountNo && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-indigo-200/70 pt-2.5 text-xs text-indigo-900 dark:border-indigo-500/30 dark:text-indigo-200">
                  <div className="space-y-0.5">
                    <p className="font-semibold">{t("billing.bankTransferTitle")}</p>
                    <p className="text-indigo-800 dark:text-indigo-300">
                      {[
                        society.bankDetails.accountName,
                        society.bankDetails.bankName,
                        `${t("billing.accountNo")}: ${society.bankDetails.accountNo}`,
                        society.bankDetails.ifsc ? `${t("billing.ifscCode")}: ${society.bankDetails.ifsc}` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(society.bankDetails?.accountNo || "");
                        toast.success(t("billing.accNoCopied"));
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-white/80 px-2.5 py-1.5 font-semibold text-indigo-700 ring-1 ring-indigo-200 hover:bg-white dark:bg-indigo-500/20 dark:text-indigo-100 dark:ring-indigo-400/30"
                    >
                      <Copy className="h-3 w-3" />
                      {t("billing.copyAccountNo")}
                    </button>
                    {society.bankDetails.ifsc && (
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(society.bankDetails?.ifsc || "");
                          toast.success(t("billing.ifscCopied"));
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-white/80 px-2.5 py-1.5 font-semibold text-indigo-700 ring-1 ring-indigo-200 hover:bg-white dark:bg-indigo-500/20 dark:text-indigo-100 dark:ring-indigo-400/30"
                      >
                        <Copy className="h-3 w-3" />
                        {t("billing.copyIfsc")}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Filters */}
          {bills.length > 0 && (
            <div className="flex flex-col gap-3 rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ["all", t("common.all")],
                    ["unpaid", t("billing.unpaid")],
                    ["paid", t("status.paid")],
                    ["rolled_over", t("billing.carriedForward")],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => {
                      setBillStatusFilter(key);
                      setBillPage(1);
                    }}
                    className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                      billStatusFilter === key
                        ? "bg-slate-900 text-white dark:bg-indigo-600"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
                <select
                  value={billPeriodFilter}
                  onChange={(e) => {
                    setBillPeriodFilter(e.target.value);
                    setBillPage(1);
                  }}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                >
                  <option value="all">{t("billing.allMonths")}</option>
                  {uniquePeriods.map((p) => (
                    <option key={p} value={p}>
                      {formatPeriodLabel(p)}
                    </option>
                  ))}
                </select>
                {isCommittee && (
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                    <input
                      value={billSearch}
                      onChange={(e) => {
                        setBillSearch(e.target.value);
                        setBillPage(1);
                      }}
                      placeholder={t("billing.searchFlatPlaceholder")}
                      className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:placeholder:text-slate-500 sm:w-32"
                    />
                  </div>
                )}
                {isCommittee && filteredBills.length > 0 && (
                  <>
                    <button
                      onClick={exportFilteredBillsCsv}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white shadow-xs hover:bg-emerald-700"
                      title={t("billing.filteredCsv")}
                    >
                      <Download className="h-3.5 w-3.5" />
                      {t("billing.filteredCsv")}
                    </button>
                    <button
                      onClick={() => setShowPaidReport(true)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
                      title={t("billing.filteredPdf")}
                    >
                      <Printer className="h-3.5 w-3.5" />
                      {t("billing.filteredPdf")}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {filteredBills.length === 0 ? (
            <EmptyState
              icon={CreditCard}
              title={t("billing.noBills")}
              description={t("dashboard.noBills")}
            />
          ) : (
            <>
              <div className="grid gap-3 md:hidden">
                {pagedBills.map((b) => {
                  const grandTotal = b.totalPaise + b.arrearsPaise + b.interestPaise;
                  const due = Math.max(0, grandTotal - b.paidPaise);
                  const canPay = !isTenant && b.status !== "rolled_over" && b.status !== "paid" && due > 0;
                  const monthLabel = formatPeriodLabel(b.period);

                  return (
                    <div
                      key={b.id}
                      className="space-y-3 rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-bold text-slate-900 dark:text-white">
                            {t("common.flat")} {b.flatNo}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {monthLabel} · {b.billNo}
                          </p>
                        </div>
                        <div className="flex flex-col items-end gap-1">
                          <StatusBadge status={b.status} />
                          <span className="text-sm font-bold text-slate-900 dark:text-white">
                            {t("billing.balanceDue")}: {formatCurrency(due, useLangStore.getState().lang)}
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-2.5 text-xs dark:bg-slate-800/70">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">{t("billing.base")}</span>
                          <span className="font-semibold text-slate-900 dark:text-white">
                            {formatCurrency(b.totalPaise, useLangStore.getState().lang)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">{t("billing.paidAmount")}</span>
                          <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                            {formatCurrency(b.paidPaise, useLangStore.getState().lang)}
                          </span>
                        </div>
                        {b.arrearsPaise > 0 && (
                          <div className="flex items-center justify-between">
                            <span className="text-slate-500 dark:text-slate-400">{t("billing.arrears")}</span>
                            <span className="font-semibold text-amber-700 dark:text-amber-400">
                              {formatCurrency(b.arrearsPaise, useLangStore.getState().lang)}
                            </span>
                          </div>
                        )}
                        {b.interestPaise > 0 && (
                          <div className="flex items-center justify-between">
                            <span className="text-slate-500 dark:text-slate-400">{t("billing.penalty")}</span>
                            <span className="font-semibold text-rose-600 dark:text-rose-400">
                              +{formatCurrency(b.interestPaise, useLangStore.getState().lang)}
                            </span>
                          </div>
                        )}
                        {(b.advanceAppliedPaise ?? 0) > 0 && (
                          <div className="flex items-center justify-between">
                            <span className="text-slate-500 dark:text-slate-400">{t("billing.advanceAdjusted")}</span>
                            <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                              -{formatCurrency(b.advanceAppliedPaise ?? 0, useLangStore.getState().lang)}
                            </span>
                          </div>
                        )}
                      </div>

                      {canPay && (
                        <div className="space-y-2">
                          <div className="grid grid-cols-[1fr_96px] gap-2">
                            <select
                              value={methodByBill[b.id] || "upi"}
                              onChange={(e) => {
                                const nextM = e.target.value as "upi" | "bank" | "cheque";
                                setMethodByBill((prev) => ({ ...prev, [b.id]: nextM }));
                                if (nextM === "upi") {
                                  setUtrByBill((prev) => ({
                                    ...prev,
                                    [b.id]: (prev[b.id] || "").replace(/\D/g, "").slice(0, 12),
                                  }));
                                }
                              }}
                              className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                            >
                              <option value="upi">{t("billing.methodUpi")}</option>
                              <option value="bank">{t("billing.methodBank")}</option>
                              <option value="cheque">{t("billing.methodCheque")}</option>
                            </select>
                            <input
                              type="number"
                              min="1"
                              step="1"
                              value={amountByBill[b.id] ?? String(Math.round(due / 100))}
                              onChange={(e) =>
                                setAmountByBill((prev) => ({ ...prev, [b.id]: e.target.value }))
                              }
                              aria-label={t("billing.amountPlaceholder")}
                              placeholder={t("billing.amountPlaceholder")}
                              className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                            />
                          </div>
                          <input
                            inputMode={(methodByBill[b.id] || "upi") === "upi" ? "numeric" : "text"}
                            maxLength={(methodByBill[b.id] || "upi") === "upi" ? 12 : 24}
                            value={utrByBill[b.id] || ""}
                            onChange={(e) => {
                              const isUpi = (methodByBill[b.id] || "upi") === "upi";
                              setUtrByBill((prev) => ({
                                ...prev,
                                [b.id]: isUpi
                                  ? e.target.value.replace(/\D/g, "").slice(0, 12)
                                  : e.target.value.replace(/[^A-Za-z0-9-]/g, "").slice(0, 24),
                              }));
                            }}
                            placeholder={
                              (methodByBill[b.id] || "upi") === "upi"
                                ? t("billing.utrPlaceholder")
                                : t("billing.refPlaceholder")
                            }
                            className="w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:placeholder:text-slate-500"
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700">
                              <ImagePlus className="h-3.5 w-3.5" />
                              {uploadingProofBillId === b.id
                                ? t("billing.uploadingProof")
                                : proofByBill[b.id]
                                  ? `${t("billing.proofUploaded")} (${proofSizeByBill[b.id] || ""})`
                                  : `${t("billing.attachProof")} (Optional)`}
                              <input
                                type="file"
                                accept="image/jpeg,image/png,image/webp"
                                className="hidden"
                                disabled={uploadingProofBillId === b.id}
                                onChange={(e) => {
                                  void handleProofUpload(b.id, e.target.files?.[0]);
                                  e.target.value = "";
                                }}
                              />
                            </label>
                            {proofByBill[b.id] && (
                              <button
                                type="button"
                                onClick={() =>
                                  setProofByBill((prev) => {
                                    const next = { ...prev };
                                    delete next[b.id];
                                    return next;
                                  })
                                }
                                className="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10"
                                aria-label="Remove screenshot"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                          <button
                            disabled={uploadingProofBillId === b.id}
                            onClick={() => handleSubmitUtr(b)}
                            className="w-full rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                          >
                            {t("common.submit")}
                          </button>

                          {isCommittee && (
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                              <button
                                onClick={() => shareBillWhatsApp(b)}
                                className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300"
                              >
                                <MessageCircle className="h-3.5 w-3.5" />
                                {t("common.share")}
                              </button>

                              {canManageBilling && (
                                <div className="flex items-center gap-1.5">
                                  {b.interestPaise === 0 && (
                                    <button
                                      disabled={penalizingId === b.id}
                                      onClick={() =>
                                        handleAddPenalty(b, Number(lateFeeRupees || 100))
                                      }
                                      className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:bg-rose-500/15 dark:text-rose-300"
                                    >
                                      +₹{lateFeeRupees || 100} {t("billing.penalty")}
                                    </button>
                                  )}
                                    {b.interestPaise > 0 && (
                                      <button
                                        onClick={() =>
                                          handleAddPenalty(
                                            b,
                                            -Math.min(
                                              b.interestPaise / 100,
                                              Number(lateFeeRupees || 100),
                                            ),
                                          )
                                        }
                                        className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                                      >
                                        {t("billing.waivePenaltyBtn")}
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="hidden overflow-x-auto rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800 md:block">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                    <tr>
                      <th className="whitespace-nowrap px-4 py-3">{t("billing.colFlatMonth")}</th>
                      <th className="whitespace-nowrap px-4 py-3">{t("billing.colBreakdown")}</th>
                      <th className="whitespace-nowrap px-4 py-3">{t("billing.colTotalDue")}</th>
                      <th className="whitespace-nowrap px-4 py-3">{t("common.status")}</th>
                      <th className="whitespace-nowrap px-4 py-3">{t("billing.colSubmitUtr")}</th>
                      <th className="whitespace-nowrap px-4 py-3 text-right">{t("common.actions")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {pagedBills.map((b) => {
                      const grandTotal = b.totalPaise + b.arrearsPaise + b.interestPaise;
                      const due = Math.max(0, grandTotal - b.paidPaise);
                      const canPay = !isTenant && b.status !== "rolled_over" && b.status !== "paid" && due > 0;
                      const monthLabel = formatPeriodLabel(b.period);
                      return (
                        <tr
                          key={b.id}
                          className="transition hover:bg-slate-50/70 dark:hover:bg-slate-800/50"
                        >
                          <td className="whitespace-nowrap px-3 py-3">
                            <div className="font-semibold text-slate-900 dark:text-white">
                              {b.flatNo}
                            </div>
                            <div className="text-xs text-slate-500 dark:text-slate-400">
                              {monthLabel}
                            </div>
                          </td>
                          <td className="px-3 py-3 text-xs text-slate-600 dark:text-slate-300">
                            <div>{t("billing.base")}: {formatCurrency(b.totalPaise, useLangStore.getState().lang)}</div>
                            {(b.arrearsPaise > 0 || b.interestPaise > 0 || (b.advanceAppliedPaise ?? 0) > 0) && (
                              <div className="mt-0.5 flex flex-wrap gap-x-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                                {b.arrearsPaise > 0 && (
                                  <span>{t("billing.arrears")} {formatCurrency(b.arrearsPaise, useLangStore.getState().lang)}</span>
                                )}
                                {b.interestPaise > 0 && (
                                  <span className="font-semibold text-rose-600 dark:text-rose-400">
                                    + {formatCurrency(b.interestPaise, useLangStore.getState().lang)} {t("billing.penalty")}
                                  </span>
                                )}
                                {(b.advanceAppliedPaise ?? 0) > 0 && (
                                  <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                                    · {t("billing.advanceAdjusted")} -{formatCurrency(b.advanceAppliedPaise ?? 0, useLangStore.getState().lang)}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 font-semibold text-slate-900 dark:text-white">
                            {formatCurrency(due, useLangStore.getState().lang)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3">
                            <StatusBadge status={b.status} />
                          </td>
                          <td className="whitespace-nowrap px-3 py-3">
                            {canPay ? (
                              <div className="flex items-center gap-1.5">
                                <select
                                  value={methodByBill[b.id] || "upi"}
                                  onChange={(e) => {
                                    const nextM = e.target.value as "upi" | "bank" | "cheque";
                                    setMethodByBill((prev) => ({ ...prev, [b.id]: nextM }));
                                    if (nextM === "upi") {
                                      setUtrByBill((prev) => ({
                                        ...prev,
                                        [b.id]: (prev[b.id] || "").replace(/\D/g, "").slice(0, 12),
                                      }));
                                    }
                                  }}
                                  className="w-20 rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-xs focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                                >
                                  <option value="upi">{t("billing.methodUpi")}</option>
                                  <option value="bank">{t("billing.methodBank")}</option>
                                  <option value="cheque">{t("billing.methodCheque")}</option>
                                </select>
                                <input
                                  type="number"
                                  min="1"
                                  step="1"
                                  value={amountByBill[b.id] ?? String(Math.round(due / 100))}
                                  onChange={(e) =>
                                    setAmountByBill((prev) => ({ ...prev, [b.id]: e.target.value }))
                                  }
                                  aria-label={t("billing.amountPlaceholder")}
                                  className="w-16 rounded-lg border border-slate-300 bg-transparent px-2 py-1 text-xs focus:border-indigo-500 focus:outline-none dark:border-slate-700"
                                />
                                <input
                                  inputMode={(methodByBill[b.id] || "upi") === "upi" ? "numeric" : "text"}
                                  maxLength={(methodByBill[b.id] || "upi") === "upi" ? 12 : 24}
                                  value={utrByBill[b.id] || ""}
                                  onChange={(e) => {
                                    const isUpi = (methodByBill[b.id] || "upi") === "upi";
                                    setUtrByBill((prev) => ({
                                      ...prev,
                                      [b.id]: isUpi
                                        ? e.target.value.replace(/\D/g, "").slice(0, 12)
                                        : e.target.value.replace(/[^A-Za-z0-9-]/g, "").slice(0, 24),
                                    }));
                                  }}
                                  placeholder={
                                    (methodByBill[b.id] || "upi") === "upi"
                                      ? t("billing.utrPlaceholder")
                                      : t("billing.refPlaceholder")
                                  }
                                  className="w-28 rounded-lg border border-slate-300 bg-transparent px-2 py-1 text-xs focus:border-indigo-500 focus:outline-none dark:border-slate-700"
                                />
                                <label
                                  className={`inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold ${
                                    proofByBill[b.id]
                                      ? "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-500/30"
                                      : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                                  }`}
                                  title={
                                    proofByBill[b.id]
                                      ? `${t("billing.proofUploaded")} (${proofSizeByBill[b.id] || ""})`
                                      : t("billing.attachProof")
                                  }
                                >
                                  <ImagePlus className="h-3.5 w-3.5" />
                                  <input
                                    type="file"
                                    accept="image/jpeg,image/png,image/webp"
                                    className="hidden"
                                    disabled={uploadingProofBillId === b.id}
                                    onChange={(e) => {
                                      void handleProofUpload(b.id, e.target.files?.[0]);
                                      e.target.value = "";
                                    }}
                                  />
                                </label>
                                <button
                                  disabled={uploadingProofBillId === b.id}
                                  onClick={() => handleSubmitUtr(b)}
                                  className="whitespace-nowrap rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                                >
                                  {t("common.submit")}
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                                {b.status === "rolled_over"
                                  ? t("billing.carriedForward")
                                  : isTenant && b.status !== "paid"
                                    ? t("role.owner")
                                    : t("status.paid")}
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-3 text-right">
                            {canPay && (
                              <div className="inline-flex flex-nowrap items-center justify-end gap-1">
                                {canManageBilling && (
                                  <>
                                    {b.interestPaise === 0 && (
                                      <button
                                        disabled={penalizingId === b.id}
                                        onClick={() =>
                                          handleAddPenalty(b, Number(lateFeeRupees || 100))
                                        }
                                        className="whitespace-nowrap rounded-lg bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:bg-rose-500/15 dark:text-rose-300"
                                        title={t("billing.addPenaltyBtn")}
                                      >
                                        +₹{lateFeeRupees || 100}
                                      </button>
                                    )}
                                    {b.interestPaise > 0 && (
                                      <button
                                        onClick={() =>
                                          handleAddPenalty(
                                            b,
                                            -Math.min(
                                              b.interestPaise / 100,
                                              Number(lateFeeRupees || 100),
                                            ),
                                          )
                                        }
                                        className="whitespace-nowrap rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                                        title={t("billing.waiveTitle")}
                                      >
                                        -₹{Math.min(b.interestPaise / 100, Number(lateFeeRupees || 100))}
                                      </button>
                                    )}
                                  </>
                                )}
                                <button
                                  onClick={() => shareBillWhatsApp(b)}
                                  className="inline-flex items-center rounded-lg bg-emerald-50 p-1.5 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300"
                                  title={t("common.share")}
                                  aria-label={t("common.share")}
                                >
                                  <MessageCircle className="h-4 w-4" />
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {totalPages > 1 && (
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span>
                    {t("common.pageOf", { page: safePage, pages: totalPages })} ({filteredBills.length})
                  </span>
                  <div className="flex gap-2">
                    <button
                      disabled={safePage <= 1}
                      onClick={() => setBillPage((p) => Math.max(1, p - 1))}
                      className="rounded-lg bg-white px-3 py-1.5 font-semibold ring-1 ring-slate-200 disabled:opacity-40 dark:bg-slate-900 dark:ring-slate-800"
                    >
                      {t("common.previous")}
                    </button>
                    <button
                      disabled={safePage >= totalPages}
                      onClick={() => setBillPage((p) => Math.min(totalPages, p + 1))}
                      className="rounded-lg bg-white px-3 py-1.5 font-semibold ring-1 ring-slate-200 disabled:opacity-40 dark:bg-slate-900 dark:ring-slate-800"
                    >
                      {t("common.next")}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          <section className="rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {t("billing.payHistory")}
            </h2>
            {payments.length === 0 ? (
              <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
                {t("billing.noPayments")}
              </p>
            ) : (
              <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
                {payments.map((p) => (
                  <div
                    key={p.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {t("common.flat")} {p.flatNo}
                        </span>
                        <span className="font-medium text-slate-700 dark:text-slate-300">
                          {formatCurrency(p.amountPaise, useLangStore.getState().lang)}
                        </span>
                        <StatusBadge status={p.status} />
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {p.method.toUpperCase()} · UTR: {p.utr || "—"}
                        {p.receiptNo ? ` · ${t("billing.receipt")}: ${p.receiptNo}` : ""}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {p.proofKey && (
                        <button
                          type="button"
                          onClick={() => setProofPreview(p)}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-500/15 dark:text-indigo-300"
                        >
                          <ImagePlus className="h-3.5 w-3.5" />
                          {t("billing.viewProof")}
                        </button>
                      )}
                      {p.status === "verified" && (
                        <>
                          <button
                            onClick={() => handleOpenReceipt(p.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                          >
                            <Receipt className="h-3.5 w-3.5" />
                            {t("billing.receipt")}
                          </button>
                          {canManageBilling && (
                            <button
                              onClick={() => {
                                setReverseReason("");
                                setReverseTarget(p);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-700 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300"
                            >
                              {t("billing.reverse")}
                            </button>
                          )}
                        </>
                      )}
                      {canManageBilling && p.status === "submitted" && (
                        <>
                          <button
                            onClick={() => handleVerify(p.id, "verify")}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {t("billing.verify")}
                          </button>
                          <button
                            onClick={() => handleVerify(p.id, "reject")}
                            className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            {t("billing.reject")}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <Pagination pagination={payPagination} onPageChange={setPayPage} />
          </section>
        </>
      ))}

      {/* TAB 2: DEFAULTER REPORT */}
      {tab === "defaulters" && isCommittee && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {t("billing.pending")} ({defaulters.length}):{" "}
              <span className="font-bold text-slate-900 dark:text-white">
                {formatCurrency(
                  defaulters.reduce((sum, d) => sum + d.totalDuePaise, 0),
                  useLangStore.getState().lang,
                )}
              </span>
            </p>
            {defaulters.length > 0 && (
              <button
                onClick={exportDefaultersCsv}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
              >
                <Download className="h-3.5 w-3.5" />
                {t("common.exportCsv")}
              </button>
            )}
          </div>

          {defaulters.length === 0 ? (
            <EmptyState
              icon={CheckCircle2}
              title={t("billing.noDefaulters")}
              description={t("billing.noDefaulters")}
            />
          ) : (
            <>
              <div className="grid gap-3 md:hidden">
                {defaulters.map((d) => (
                  <div
                    key={d.flatId}
                    className="flex items-center justify-between gap-3 rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900 dark:text-white">
                          {t("common.flat")} {d.flatNo}
                        </span>
                        <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                          {d.unpaidBillsCount} {t("billing.unpaid")}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                        {d.periods.join(", ")}
                      </p>
                      <p className="mt-1 text-sm font-bold text-rose-600 dark:text-rose-400">
                        {t("billing.balanceDue")}: {formatCurrency(d.totalDuePaise, useLangStore.getState().lang)}
                      </p>
                    </div>
                    <button
                      onClick={() => shareDefaulterWhatsApp(d)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300"
                    >
                      <MessageCircle className="h-3.5 w-3.5" />
                      {t("common.share")}
                    </button>
                  </div>
                ))}
              </div>

              <div className="hidden overflow-x-auto rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800 md:block">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-200 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                    <tr>
                      <th className="px-5 py-3.5">{t("common.flat")}</th>
                      <th className="px-5 py-3.5">{t("billing.unpaid")}</th>
                      <th className="px-5 py-3.5">{t("receipt.period")}</th>
                      <th className="px-5 py-3.5">{t("billing.colTotalDue")}</th>
                      <th className="px-5 py-3.5 text-right">{t("common.share")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {defaulters.map((d) => (
                      <tr key={d.flatId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/50">
                        <td className="px-5 py-3.5 font-semibold text-slate-900 dark:text-white">
                          {d.flatNo}
                        </td>
                        <td className="px-5 py-3.5 text-slate-600 dark:text-slate-300">
                          {d.unpaidBillsCount}
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-500 dark:text-slate-400">
                          {d.periods.join(", ")}
                        </td>
                        <td className="px-5 py-3.5 font-bold text-rose-700 dark:text-rose-400">
                          {formatCurrency(d.totalDuePaise, useLangStore.getState().lang)}
                        </td>
                        <td className="px-5 py-3.5 text-right">
                          <button
                            onClick={() => shareDefaulterWhatsApp(d)}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300"
                          >
                            <MessageCircle className="h-3.5 w-3.5" />
                            {t("common.share")}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 3: CHARGE HEADS & PENALTY RULES */}
      {tab === "heads" && canConfigurePenalty && (
        <div className="space-y-6">
          <form
            onSubmit={handleSaveSettings}
            className="space-y-4 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800"
          >
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {t("billing.penaltyRuleTitle")}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {t("billing.penaltyRuleDesc")}
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-4">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">{t("billing.penaltyMode")}</label>
                <select
                  value={penaltyMode}
                  onChange={(e) =>
                    setPenaltyMode(
                      e.target.value as "none" | "fixed_monthly" | "percent_monthly",
                    )
                  }
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                >
                  <option value="fixed_monthly">{t("billing.modeFixed")}</option>
                  <option value="percent_monthly">{t("billing.modePercent")}</option>
                  <option value="none">{t("billing.modeNone")}</option>
                </select>
              </div>
              {penaltyMode === "fixed_monthly" && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                    {t("billing.monthlyPenalty")}
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={lateFeeRupees}
                    onChange={(e) => setLateFeeRupees(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:text-white"
                  />
                </div>
              )}
              {penaltyMode === "percent_monthly" && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                    {t("billing.interestPercent")}
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    value={interestPercent}
                    onChange={(e) => setInterestPercent(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:text-white"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  {t("billing.dueDateRule")}
                </label>
                <select
                  value={dueMode}
                  onChange={(e) => setDueMode(e.target.value as "end_of_month" | "fixed_day")}
                  className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
                >
                  <option value="end_of_month">{t("billing.dueEndOfMonth")}</option>
                  <option value="fixed_day">{t("billing.dueFixedDay")}</option>
                </select>
              </div>
              {dueMode === "fixed_day" && (
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                    {t("billing.dueDay")}
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="28"
                    value={graceDays}
                    onChange={(e) => setGraceDays(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
                  />
                </div>
              )}
              <div className="flex items-end">
                <button
                  type="submit"
                  className="w-full rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-700"
                >
                  {t("billing.saveRule")}
                </button>
              </div>
              <div className="sm:col-span-4">
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/70">
                  <input
                    type="checkbox"
                    checked={autoBillingEnabled}
                    onChange={(e) => setAutoBillingEnabled(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {t("billing.autoBillTitle")}
                    </span>
                    <span className="block text-slate-500 dark:text-slate-400">
                      {t("billing.autoBillDesc")}
                    </span>
                  </span>
                </label>
              </div>
            </div>
          </form>

          {canManageBilling && (
            <>
              <form
                onSubmit={handleAddHead}
                className="grid gap-3 rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800 sm:grid-cols-4"
              >
                <input
                  required
                  value={headName}
                  onChange={(e) => setHeadName(e.target.value)}
                  placeholder={t("billing.headNamePlaceholder")}
                  className={inputCls}
                />
                <select
                  value={headBasis}
                  onChange={(e) => setHeadBasis(e.target.value as "equal" | "per_sqft" | "fixed")}
                  className={inputCls}
                >
                  <option value="equal">{t("billing.basisEqual")}</option>
                  <option value="per_sqft">{t("billing.basisSqft")}</option>
                  <option value="fixed">{t("billing.basisFixed")}</option>
                </select>
                <input
                  required
                  type="number"
                  min="0"
                  step="0.01"
                  value={headAmountRupees}
                  onChange={(e) => setHeadAmountRupees(e.target.value)}
                  placeholder={t("billing.headAmountPlaceholder")}
                  className={inputCls}
                />
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
                >
                  <Plus className="h-4 w-4" />
                  {t("billing.addHead")}
                </button>
              </form>

          <div className="divide-y divide-slate-100 rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:divide-slate-800 dark:bg-slate-900 dark:ring-slate-800">
            {heads.length === 0 ? (
              <p className="px-5 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                {t("billing.noHeads")}
              </p>
            ) : heads.map((h) =>
              editingHeadId === h.id ? (
                <form
                  key={h.id}
                  onSubmit={(e) => handleSaveHead(e, h.id)}
                  className="grid gap-2 p-4 sm:grid-cols-4"
                >
                  <input
                    required
                    value={editHeadName}
                    onChange={(e) => setEditHeadName(e.target.value)}
                    className={inputCls}
                  />
                  <select
                    value={editHeadBasis}
                    onChange={(e) =>
                      setEditHeadBasis(e.target.value as "equal" | "per_sqft" | "fixed")
                    }
                    className={inputCls}
                  >
                    <option value="equal">{t("billing.basisEqual")}</option>
                    <option value="per_sqft">{t("billing.basisSqft")}</option>
                    <option value="fixed">{t("billing.basisFixed")}</option>
                  </select>
                  <input
                    required
                    type="number"
                    min="0"
                    step="0.01"
                    value={editHeadAmount}
                    onChange={(e) => setEditHeadAmount(e.target.value)}
                    className={inputCls}
                  />
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      className="flex-1 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      {t("common.save")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingHeadId(null)}
                      className="rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      {t("common.cancel")}
                    </button>
                  </div>
                </form>
              ) : (
                <div key={h.id} className="flex items-center justify-between gap-3 px-5 py-3.5 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-slate-900 dark:text-white">{h.name}</p>
                    <p className="text-xs text-slate-500 capitalize dark:text-slate-400">
                      {formatCurrency(h.defaultAmountPaise, useLangStore.getState().lang)} ·{" "}
                      {h.basis === "equal" ? t("billing.basisEqual") : h.basis === "per_sqft" ? t("billing.basisSqft") : t("billing.basisFixed")}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      onClick={() => startEditHead(h)}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      <Pencil className="h-3 w-3" />
                      {t("common.edit")}
                    </button>
                    <button
                      onClick={() => handleToggleHead(h)}
                      className={`rounded-full px-3 py-1 text-xs font-semibold ${
                        h.active
                          ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30"
                          : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                      }`}
                    >
                      {h.active ? t("common.active") : t("common.paused")}
                    </button>
                  </div>
                </div>
              ),
            )}
          </div>
            </>
          )}
        </div>
      )}

      {receipt && <ReceiptModal receipt={receipt} onClose={() => setReceipt(null)} />}
      <Modal
        open={Boolean(waiveTarget)}
        onClose={() => setWaiveTarget(null)}
        title={waiveTarget && waiveTarget.deltaRupees > 0 ? t("billing.reAddTitle") : t("billing.waiveTitle")}
        subtitle={
          waiveTarget
            ? t(waiveTarget.deltaRupees > 0 ? "billing.reAddSub" : "billing.waiveSub", {
                flat: waiveTarget.bill.flatNo,
                period: waiveTarget.bill.period,
                amount: Math.abs(waiveTarget.deltaRupees),
              })
            : ""
        }
        maxWidth="max-w-md"
      >
        <form onSubmit={handleConfirmWaive} className="space-y-4">
          <div>
            <label className={labelCls}>{t("billing.waiveReasonLabel")}</label>
            <input
              required
              autoFocus
              value={waiveReason}
              onChange={(e) => setWaiveReason(e.target.value)}
              placeholder={t("billing.waiveReasonPlaceholder")}
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setWaiveTarget(null)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              {t("billing.waiveConfirm")}
            </button>
          </div>
        </form>
      </Modal>
      <Modal
        open={Boolean(reverseTarget)}
        onClose={() => setReverseTarget(null)}
        title={t("billing.reverseTitle")}
        subtitle={
          reverseTarget
            ? t("billing.reverseSub", {
                amount: formatNumber(reverseTarget.amountPaise / 100, useLangStore.getState().lang),
                flat: reverseTarget.flatNo,
                utr: reverseTarget.utr || "—",
              })
            : ""
        }
        maxWidth="max-w-md"
      >
        <form onSubmit={handleConfirmReverse} className="space-y-4">
          <div>
            <label className={labelCls}>{t("billing.reverseReasonPlaceholder")}</label>
            <input
              required
              autoFocus
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder={t("billing.reverseReasonPlaceholder")}
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setReverseTarget(null)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700"
            >
              {t("billing.reverseConfirm")}
            </button>
          </div>
        </form>
      </Modal>
      <Modal
        open={Boolean(proofPreview)}
        onClose={() => setProofPreview(null)}
        title={t("billing.proofModalTitle")}
        subtitle={
          proofPreview
            ? `${t("common.flat")} ${proofPreview.flatNo} · ${formatCurrency(proofPreview.amountPaise, useLangStore.getState().lang)}${proofPreview.utr ? ` · UTR: ${proofPreview.utr}` : ""}`
            : ""
        }
        maxWidth="max-w-lg"
      >
        {proofPreview?.proofKey && (
          <div className="flex flex-col items-center">
            <ProtectedImage
              fileKey={proofPreview.proofKey}
              alt={t("billing.proofModalTitle")}
              className="max-h-[70vh] w-auto rounded-xl border border-slate-200 object-contain dark:border-slate-700"
            />
          </div>
        )}
      </Modal>
      {showPaidReport && (
        <PaidReportModal
          societyName={society?.name || t("nav.societyPortal")}
          periodLabel={billPeriodFilter === "all" ? t("billing.allMonths") : billPeriodFilter}
          filterLabel={
            billStatusFilter === "all"
              ? t("common.all")
              : billStatusFilter === "unpaid"
                ? t("billing.unpaid")
                : billStatusFilter === "paid"
                  ? t("status.paid")
                  : t("status.part_paid")
          }
          rows={filteredBills}
          onClose={() => setShowPaidReport(false)}
        />
      )}
    </div>
  );
}
