import {
  CheckCircle2,
  Clock,
  Download,
  IndianRupee,
  Plus,
  ReceiptText,
  Store,
  Trash2,
  XCircle,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import { downloadCsv } from "../lib/csvExport";
import ConfirmModal from "../components/ConfirmModal";
import ImageUploadField from "../components/ImageUploadField";
import Modal from "../components/Modal";
import { Pagination, type PaginationMeta } from "../components/Pagination";
import ProtectedImage from "../components/ProtectedImage";
import { EmptyState, inputCls, labelCls, LoadingCards, PageHeader, StatCard, StatusBadge } from "../components/ui";
import { formatCurrency, formatDate, formatNumber } from "../lib/format";
import { useAuthStore, type Role } from "../store/authStore";
import { translateCategory, useLangStore, useT } from "../store/langStore";
import { toast } from "../store/toastStore";

interface Vendor {
  id: string;
  name: string;
  category: string;
  mobile: string | null;
  gstin: string | null;
  photoKey?: string | null;
}

interface Expense {
  id: string;
  vendorId: string | null;
  vendorName: string | null;
  category: string;
  title: string;
  amountPaise: number;
  expenseDate: string;
  paymentMode?: "bank" | "cash";
  status: string;
  note: string | null;
  receiptKey?: string | null;
  proposedBy: string;
  proposedByName: string;
  approvedByName: string | null;
}

const APPROVER_ROLES: readonly Role[] = ["chairman", "secretary", "treasurer"];

export default function ExpensesPage() {
  const { user, role, society } = useAuthStore();
  const t = useT();
  const canApprove = role ? APPROVER_ROLES.includes(role) : false;
  const canExportPack = role === "chairman";
  const [loading, setLoading] = useState(true);

  const [tab, setTab] = useState<"expenses" | "vendors">("expenses");
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [summary, setSummary] = useState<{
    pendingCount: number;
    approvedTotalPaise: number;
    paidTotalPaise: number;
  } | null>(null);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [showAddExp, setShowAddExp] = useState(false);
  const [showAddVendor, setShowAddVendor] = useState(false);

  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("maintenance");
  const [vendorId, setVendorId] = useState("");
  const [amountRupees, setAmountRupees] = useState("");
  const [expenseDate, setExpenseDate] = useState(new Date().toISOString().slice(0, 10));
  const [paymentMode, setPaymentMode] = useState<"bank" | "cash">("bank");
  const [note, setNote] = useState("");
  const [receiptKey, setReceiptKey] = useState<string | null>(null);

  const [vName, setVName] = useState("");
  const [vCategory, setVCategory] = useState("maintenance");
  const [vMobile, setVMobile] = useState("");
  const [vGstin, setVGstin] = useState("");
  const [vPhotoKey, setVPhotoKey] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [vendorPage, setVendorPage] = useState(1);
  const [vendorPagination, setVendorPagination] = useState<PaginationMeta | null>(null);
  const [cancelTarget, setCancelTarget] = useState<Expense | null>(null);

  async function loadAll(targetPage = page, targetVendorPage = vendorPage) {
    const [eRes, vRes] = await Promise.all([
      apiRequest<{
        expenses: Expense[];
        summary?: { pendingCount: number; approvedTotalPaise: number; paidTotalPaise: number };
        pagination?: PaginationMeta;
      }>(`/expenses?page=${targetPage}&limit=10`),
      apiRequest<{ vendors: Vendor[]; pagination?: PaginationMeta }>(
        `/expenses/vendors?page=${targetVendorPage}&limit=12`,
      ),
    ]);
    setExpenses(eRes.expenses);
    setSummary(eRes.summary ?? null);
    setPagination(eRes.pagination ?? null);
    setVendors(vRes.vendors);
    setVendorPagination(vRes.pagination ?? null);
    setLoading(false);
  }

  useEffect(() => {
    loadAll(page, vendorPage).catch((err) => {
      setLoading(false);
      toast.error(err.message);
    });
  }, [page, vendorPage]);

  async function handlePropose(e: FormEvent) {
    e.preventDefault();
    try {
      await apiRequest("/expenses", {
        method: "POST",
        body: JSON.stringify({
          title,
          category,
          vendorId: vendorId || null,
          amountPaise: Math.round(Number(amountRupees || 0) * 100),
          expenseDate,
          paymentMode,
          note,
          receiptKey,
        }),
      });
      toast.success(t("expenses.toastProposed"));
      setTitle("");
      setAmountRupees("");
      setNote("");
      setReceiptKey(null);
      setShowAddExp(false);
      setTab("expenses");
      setPage(1);
      await loadAll(1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleReview(id: string, action: "approve" | "reject" | "mark_paid") {
    try {
      await apiRequest(`/expenses/${id}/review`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      toast.success(
        action === "approve"
          ? t("expenses.toastApproved")
          : action === "reject"
            ? t("expenses.toastRejected")
            : t("expenses.toastPaid"),
      );
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function confirmCancelExpense() {
    if (!cancelTarget) return;
    try {
      await apiRequest(`/expenses/${cancelTarget.id}`, { method: "DELETE" });
      setExpenses((prev) => prev.filter((item) => item.id !== cancelTarget.id));
      toast.success(t("expenses.toastCancelled"));
      setCancelTarget(null);
      await loadAll(page);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleAddVendor(e: FormEvent) {
    e.preventDefault();
    try {
      await apiRequest("/expenses/vendors", {
        method: "POST",
        body: JSON.stringify({
          name: vName,
          category: vCategory,
          mobile: vMobile,
          gstin: vGstin,
          photoKey: vPhotoKey,
        }),
      });
      toast.success(t("expenses.toastVendorAdded"));
      setVName("");
      setVMobile("");
      setVGstin("");
      setVPhotoKey(null);
      setShowAddVendor(false);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function exportExpensesCsv() {
    try {
      const allRows: Expense[] = [];
      let p = 1;
      let totalPages = 1;
      while (p <= totalPages && p <= 20) {
        const res = await apiRequest<{ expenses: Expense[]; pagination?: PaginationMeta }>(
          `/expenses?page=${p}&limit=100`,
        );
        allRows.push(...res.expenses);
        totalPages = res.pagination?.totalPages ?? 1;
        p++;
      }
      const approvedTotal = allRows
        .filter((e) => e.status === "approved" || e.status === "paid")
        .reduce((s, e) => s + e.amountPaise, 0);
      downloadCsv(`expenses-${new Date().toISOString().slice(0, 10)}.csv`, [
        ["Date", "Title", "Category", "Vendor", "Amount (INR)", "Status", "Proposed By", "Approved By"],
        ...allRows.map((e) => [
          e.expenseDate,
          e.title,
          e.category,
          e.vendorName || "",
          (e.amountPaise / 100).toFixed(2),
          e.status,
          e.proposedByName,
          e.approvedByName || "",
        ]),
        ["TOTAL (Approved/Paid)", "", "", "", (approvedTotal / 100).toFixed(2), "", "", ""],
      ]);
      toast.success("Exported accountant expenses CSV");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Export failed");
    }
  }

  async function exportSocietyPack() {
    try {
      const data = await apiRequest("/expenses/export-pack");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${society?.slug || "society"}-full-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("Downloaded full society backup pack");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Export failed");
    }
  }

  const pendingCount = summary?.pendingCount ?? expenses.filter((e) => e.status === "proposed").length;
  const approvedTotalPaise =
    summary?.approvedTotalPaise ??
    expenses
      .filter((e) => e.status === "approved" || e.status === "paid")
      .reduce((sum, e) => sum + e.amountPaise, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("expenses.title")}
        subtitle={t("expenses.subtitle")}
        action={
          <div className="flex flex-wrap gap-2">
            {expenses.length > 0 && (
              <button
                onClick={exportExpensesCsv}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-800"
              >
                <Download className="h-3.5 w-3.5" />
                Accountant CSV
              </button>
            )}
            {canExportPack && (
              <button
                onClick={exportSocietyPack}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-800"
              >
                <Download className="h-3.5 w-3.5" />
                Full Backup
              </button>
            )}
            <button
              onClick={() => setShowAddVendor(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-800 dark:hover:bg-slate-800"
            >
              <Store className="h-3.5 w-3.5" />
              {t("expenses.addVendor")}
            </button>
            <button
              onClick={() => setShowAddExp(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              {t("expenses.propose")}
            </button>
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label={t("status.proposed")} value={formatNumber(pendingCount, useLangStore.getState().lang)} icon={Clock} tone="amber" />
        <StatCard
          label={t("status.approved")}
          value={formatCurrency(approvedTotalPaise, useLangStore.getState().lang)}
          icon={IndianRupee}
          tone="emerald"
        />
        <StatCard label={t("expenses.tabVendors")} value={formatNumber(vendors.length, useLangStore.getState().lang)} icon={Store} tone="indigo" />
      </div>

      <div className="flex gap-2">
        <button
          onClick={() => setTab("expenses")}
          className={`rounded-full px-4 py-1.5 text-xs font-semibold ${
            tab === "expenses"
              ? "bg-slate-900 text-white dark:bg-indigo-600"
              : "bg-white text-slate-600 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800"
          }`}
        >
          {t("expenses.tabExpenses")} ({expenses.length})
        </button>
        <button
          onClick={() => setTab("vendors")}
          className={`rounded-full px-4 py-1.5 text-xs font-semibold ${
            tab === "vendors"
              ? "bg-slate-900 text-white dark:bg-indigo-600"
              : "bg-white text-slate-600 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800"
          }`}
        >
          {t("expenses.tabVendors")} ({vendors.length})
        </button>
      </div>

      <Modal
        open={showAddExp}
        onClose={() => setShowAddExp(false)}
        title="Propose Expense"
        subtitle="Maker-checker: another office bearer must approve before payout"
      >
        <form onSubmit={handlePropose} className="space-y-4">
          <div>
            <label className={labelCls}>Expense Title</label>
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Lift AMC"
              className={inputCls}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className={inputCls}
              >
                <option value="maintenance">Maintenance / Repair</option>
                <option value="staff">Staff / Watchman</option>
                <option value="utilities">Electricity / Water</option>
                <option value="amc">Lift / Pump AMC</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Vendor</label>
              <select
                value={vendorId}
                onChange={(e) => setVendorId(e.target.value)}
                className={inputCls}
              >
                <option value="">No specific vendor</option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Amount (₹)</label>
              <input
                required
                type="number"
                min="1"
                step="0.01"
                value={amountRupees}
                onChange={(e) => setAmountRupees(e.target.value)}
                placeholder="Amount in rupees"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Expense Date</label>
              <input
                required
                type="date"
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Paid Via</label>
              <select
                value={paymentMode}
                onChange={(e) => setPaymentMode(e.target.value as "bank" | "cash")}
                className={inputCls}
              >
                <option value="bank">Bank (UPI / NEFT / Cheque)</option>
                <option value="cash">Cash Box</option>
              </select>
            </div>
          </div>
          <div>
            <label className={labelCls}>Bill / Invoice Note (optional)</label>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Invoice number or remarks"
              className={inputCls}
            />
          </div>
          <ImageUploadField
            folder="expenses"
            label="Attach Bill / Receipt Photo"
            value={receiptKey}
            onChange={setReceiptKey}
          />
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowAddExp(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Propose Expense
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={showAddVendor}
        onClose={() => setShowAddVendor(false)}
        title="Add Vendor"
        subtitle="Save a recurring society vendor"
        maxWidth="max-w-md"
      >
        <form onSubmit={handleAddVendor} className="space-y-4">
          <div>
            <label className={labelCls}>Vendor Name</label>
            <input
              required
              value={vName}
              onChange={(e) => setVName(e.target.value)}
              placeholder="e.g. Kone Elevators"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Category</label>
            <input
              value={vCategory}
              onChange={(e) => setVCategory(e.target.value)}
              placeholder="e.g. Lift AMC"
              className={inputCls}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Mobile (optional)</label>
              <input
                value={vMobile}
                onChange={(e) => setVMobile(e.target.value)}
                placeholder="10-digit mobile"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>GSTIN (optional)</label>
              <input
                value={vGstin}
                onChange={(e) => setVGstin(e.target.value)}
                placeholder="GSTIN"
                className={inputCls}
              />
            </div>
          </div>
          <ImageUploadField
            folder="vendors"
            label="Attach Vendor Card / Photo"
            value={vPhotoKey}
            onChange={setVPhotoKey}
          />
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowAddVendor(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Add Vendor
            </button>
          </div>
        </form>
      </Modal>

      {loading ? (
        <LoadingCards count={3} />
      ) : tab === "expenses" ? (
        expenses.length === 0 ? (
          <EmptyState
            icon={ReceiptText}
            title="No expenses logged"
            description="Propose an expense above; another committee approver will review it."
          />
        ) : (
          <>
          {/* Mobile List */}
          <div className="divide-y divide-slate-100 rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:divide-slate-800 dark:bg-slate-900 dark:ring-slate-800 md:hidden">
            {expenses.map((e) => {
              const isProposer = e.proposedBy === user?.id;
              return (
                <div key={e.id} className="space-y-2.5 p-4 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 dark:text-white">{e.title}</p>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {formatDate(e.expenseDate, useLangStore.getState().lang)} · <span>{translateCategory(e.category, useLangStore.getState().lang)}</span>
                        {e.vendorName ? ` · ${e.vendorName}` : ""}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-lg bg-indigo-50 px-2 py-0.5 text-xs font-bold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                      {formatCurrency(e.amountPaise, useLangStore.getState().lang)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <StatusBadge status={e.status} />
                    <span className="text-slate-500 dark:text-slate-400">
                      {t("expenses.proposedBy")}: <strong className="text-slate-700 dark:text-slate-200">{e.proposedByName}</strong>
                    </span>
                    {e.approvedByName && (
                      <span className="text-slate-500 dark:text-slate-400">
                        · {t("expenses.approvedBy")}: <strong className="text-slate-700 dark:text-slate-200">{e.approvedByName}</strong>
                      </span>
                    )}
                  </div>
                  {e.receiptKey && (
                    <ProtectedImage
                      fileKey={e.receiptKey}
                      alt="Expense receipt"
                      className="max-h-24 rounded-xl border border-slate-200 object-cover dark:border-slate-700"
                    />
                  )}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {e.status === "proposed" &&
                      (isProposer ? (
                        <div className="flex w-full items-center justify-between gap-2">
                          <span className="text-xs italic text-slate-400">Awaiting another approver</span>
                          <button
                            onClick={() => setCancelTarget(e)}
                            className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-rose-50 hover:text-rose-600 dark:bg-slate-800 dark:text-slate-300"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Cancel
                          </button>
                        </div>
                      ) : (
                        canApprove && (
                          <>
                            <button
                              onClick={() => handleReview(e.id, "approve")}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Approve
                            </button>
                            <button
                              onClick={() => handleReview(e.id, "reject")}
                              className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              Reject
                            </button>
                          </>
                        )
                      ))}
                    {e.status === "approved" && canApprove && (
                      <button
                        onClick={() => handleReview(e.id, "mark_paid")}
                        className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                      >
                        Mark Paid
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table List */}
          <div className="hidden overflow-x-auto rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800 md:block">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3">{t("expenses.tabExpenses")} / {t("common.date")}</th>
                  <th className="px-4 py-3">{t("expenses.tabVendors")}</th>
                  <th className="px-4 py-3">{t("expenses.proposedBy")}</th>
                  <th className="px-4 py-3">{t("expenses.approvedBy")}</th>
                  <th className="px-4 py-3">{t("common.amount")}</th>
                  <th className="px-4 py-3">{t("common.status")}</th>
                  <th className="px-4 py-3 text-right">{t("common.actions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {expenses.map((e) => {
                  const isProposer = e.proposedBy === user?.id;
                  return (
                    <tr key={e.id} className="transition hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900 dark:text-white">{e.title}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {formatDate(e.expenseDate, useLangStore.getState().lang)}
                          {e.note ? ` · ${e.note}` : ""}
                        </div>
                        {e.receiptKey && (
                          <ProtectedImage
                            fileKey={e.receiptKey}
                            alt="Expense receipt"
                            className="mt-1.5 h-10 w-14 rounded-lg border border-slate-200 object-cover dark:border-slate-700"
                          />
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                        <span className="capitalize font-medium">{e.category}</span>
                        {e.vendorName && (
                          <span className="block text-slate-400">{e.vendorName}</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs font-medium text-slate-800 dark:text-slate-200">
                        {e.proposedByName}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                        {e.approvedByName || "—"}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-bold text-slate-900 dark:text-white">
                        {formatCurrency(e.amountPaise, useLangStore.getState().lang)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <StatusBadge status={e.status} />
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {e.status === "proposed" &&
                            (isProposer ? (
                              <button
                                onClick={() => setCancelTarget(e)}
                                className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-rose-50 hover:text-rose-600 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-rose-500/15"
                                title="Cancel proposal"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                Cancel
                              </button>
                            ) : (
                              canApprove && (
                                <>
                                  <button
                                    onClick={() => handleReview(e.id, "approve")}
                                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                                  >
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    Approve
                                  </button>
                                  <button
                                    onClick={() => handleReview(e.id, "reject")}
                                    className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
                                  >
                                    <XCircle className="h-3.5 w-3.5" />
                                    Reject
                                  </button>
                                </>
                              )
                            ))}
                          {e.status === "approved" && canApprove && (
                            <button
                              onClick={() => handleReview(e.id, "mark_paid")}
                              className="rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                            >
                              Mark Paid
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination pagination={pagination} onPageChange={setPage} />
        </>
        )
      ) : (
        <div className="space-y-4">
          {vendors.length === 0 ? (
            <EmptyState
              icon={Store}
              title="No vendors added"
              description="Add your society's regular service vendors above."
            />
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {vendors.map((v) => (
                  <div
                    key={v.id}
                    className="flex flex-col justify-between rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-bold text-slate-900 dark:text-white">{v.name}</p>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium capitalize text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {v.category}
                        </span>
                      </div>
                      <div className="mt-2 space-y-1 text-xs text-slate-500 dark:text-slate-400">
                        {v.mobile && (
                          <p>
                            <a
                              href={`tel:${v.mobile}`}
                              className="font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
                            >
                              {v.mobile}
                            </a>
                          </p>
                        )}
                        {v.gstin && <p>GSTIN: {v.gstin}</p>}
                      </div>
                    </div>
                    {v.photoKey && (
                      <ProtectedImage
                        fileKey={v.photoKey}
                        alt={v.name}
                        className="mt-3 max-h-28 w-full rounded-xl border border-slate-200 object-cover dark:border-slate-700"
                      />
                    )}
                  </div>
                ))}
              </div>
              <Pagination pagination={vendorPagination} onPageChange={setVendorPage} />
            </>
          )}
        </div>
      )}
      <ConfirmModal
        open={Boolean(cancelTarget)}
        title="Cancel Expense Proposal?"
        description={`Cancel "${cancelTarget?.title}" (₹${((cancelTarget?.amountPaise ?? 0) / 100).toLocaleString("en-IN")})?`}
        confirmLabel="Cancel Proposal"
        onConfirm={confirmCancelExpense}
        onCancel={() => setCancelTarget(null)}
      />
    </div>
  );
}
