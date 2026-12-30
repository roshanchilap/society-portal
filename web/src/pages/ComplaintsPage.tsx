import {
  Building2,
  CheckCircle2,
  Clock,
  Eye,
  Image as ImageIcon,
  MessageCircle,
  MessageSquareWarning,
  Pencil,
  Plus,
  Search,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import ConfirmModal from "../components/ConfirmModal";
import ImageUploadField from "../components/ImageUploadField";
import Modal from "../components/Modal";
import { Pagination, type PaginationMeta } from "../components/Pagination";
import ProtectedImage from "../components/ProtectedImage";
import { EmptyState, inputCls, labelCls, LoadingCards, PageHeader, StatCard, StatusBadge } from "../components/ui";
import { formatDate, formatDateTime } from "../lib/format";
import { useScrollLock } from "../lib/useScrollLock";
import { COMMITTEE_ROLES, useAuthStore } from "../store/authStore";
import { translateCategory, useLangStore, useT } from "../store/langStore";
import { toast } from "../store/toastStore";

interface Complaint {
  id: string;
  flatId?: string | null;
  flatNo: string | null;
  category: string;
  title: string;
  description: string;
  photoKey?: string | null;
  status: string;
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
  readCount?: number;
}

interface ComplaintUpdate {
  id: string;
  userId: string;
  note: string;
  statusChange: string | null;
  userName: string;
  createdAt: string;
}

interface ReaderInfo {
  userId: string;
  name: string;
  role: string;
}

interface FlatOption {
  id: string;
  flatNo: string;
}

export default function ComplaintsPage() {
  const { user, role } = useAuthStore();
  const lang = useLangStore((s) => s.lang);
  const t = useT();
  const isCommittee = role ? COMMITTEE_ROLES.includes(role) : false;

  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [flats, setFlats] = useState<FlatOption[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [updates, setUpdates] = useState<ComplaintUpdate[]>([]);
  const [seenBy, setSeenBy] = useState<ReaderInfo[]>([]);
  const [unseenBy, setUnseenBy] = useState<ReaderInfo[]>([]);

  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [showNew, setShowNew] = useState(false);
  const [editingComplaint, setEditingComplaint] = useState<Complaint | null>(null);

  const [selectedFlatId, setSelectedFlatId] = useState("");
  const [category, setCategory] = useState("general");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [photoKey, setPhotoKey] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Complaint | null>(null);
  const [loading, setLoading] = useState(true);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const prevCountRef = useRef(0);
  useScrollLock(Boolean(selectedId));

  async function loadComplaints(targetPage = page) {
    const params = new URLSearchParams({
      page: String(targetPage),
      limit: "12",
      status: statusFilter,
    });
    const res = await apiRequest<{ complaints: Complaint[]; pagination?: PaginationMeta }>(
      `/complaints?${params.toString()}`,
    );
    setComplaints(res.complaints);
    setPagination(res.pagination ?? null);
    setLoading(false);
  }

  async function loadUpdates(id: string) {
    const res = await apiRequest<{
      updates: ComplaintUpdate[];
      seen?: ReaderInfo[];
      unseen?: ReaderInfo[];
    }>(`/complaints/${id}/updates`);
    setUpdates(res.updates);
    setSeenBy(res.seen || []);
    setUnseenBy(res.unseen || []);
  }

  useEffect(() => {
    loadComplaints(page).catch((err) => {
      setLoading(false);
      console.error(err);
    });
  }, [page, statusFilter]);

  useEffect(() => {
    if (isCommittee) {
      apiRequest<{ flats: FlatOption[] }>("/flats")
        .then((r) => setFlats(r.flats))
        .catch(console.error);
    }
  }, [isCommittee]);

  useEffect(() => {
    if (!selectedId) return;
    prevCountRef.current = 0;
    loadUpdates(selectedId).catch(console.error);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        loadUpdates(selectedId).catch(console.error);
      }
    }, 3000);
    const onVis = () => {
      if (document.visibilityState === "visible") {
        loadUpdates(selectedId).catch(console.error);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [selectedId]);

  useEffect(() => {
    if (updates.length > prevCountRef.current) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
    prevCountRef.current = updates.length;
  }, [updates.length]);

  useEffect(() => {
    if (!selectedId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId]);

  function openCreate() {
    setEditingComplaint(null);
    setTitle("");
    setDescription("");
    setSelectedFlatId("");
    setPhotoKey(null);
    setShowNew(true);
  }

  function openEdit(c: Complaint) {
    setEditingComplaint(c);
    setTitle(c.title);
    setDescription(c.description);
    setSelectedFlatId(c.flatId || "");
    setPhotoKey(c.photoKey || null);
    setShowNew(true);
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    try {
      if (editingComplaint) {
        await apiRequest(`/complaints/${editingComplaint.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            title,
            description,
            photoKey,
            ...(isCommittee ? { flatId: selectedFlatId || null } : {}),
          }),
        });
        toast.success(t("complaints.toastUpdated"));
        setEditingComplaint(null);
        setShowNew(false);
        await loadComplaints();
        return;
      }

      const res = await apiRequest<{ complaint: Complaint }>("/complaints", {
        method: "POST",
        body: JSON.stringify({
          title,
          description,
          category,
          photoKey,
          ...(isCommittee ? { flatId: selectedFlatId || null } : {}),
        }),
      });
      toast.success(t("complaints.toastCreated"));
      setTitle("");
      setDescription("");
      setSelectedFlatId("");
      setPhotoKey(null);
      setShowNew(false);
      setStatusFilter("all");
      setPage(1);
      await loadComplaints(1);
      if (res.complaint?.id) {
        setSelectedId(res.complaint.id);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handlePostUpdate(e: FormEvent) {
    e.preventDefault();
    if (!selectedId || !note.trim() || sending) return;
    const trimmed = note.trim();
    const optimistic: ComplaintUpdate = {
      id: `opt-${Date.now()}`,
      userId: user?.id || "",
      note: trimmed,
      statusChange: null,
      userName: user?.name || "You",
      createdAt: new Date().toISOString(),
    };
    setUpdates((prev) => [...prev, optimistic]);
    setNote("");
    setSending(true);

    try {
      await apiRequest(`/complaints/${selectedId}/updates`, {
        method: "POST",
        body: JSON.stringify({ note: trimmed }),
      });
      await Promise.all([loadUpdates(selectedId), loadComplaints()]);
    } catch (err) {
      setUpdates((prev) => prev.filter((u) => u.id !== optimistic.id));
      setNote(trimmed);
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    } finally {
      setSending(false);
    }
  }

  async function confirmDeleteComplaint() {
    if (!deleteTarget) return;
    try {
      await apiRequest(`/complaints/${deleteTarget.id}`, { method: "DELETE" });
      if (selectedId === deleteTarget.id) setSelectedId(null);
      toast.success(t("complaints.toastDeleted"));
      setDeleteTarget(null);
      await loadComplaints(page);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleQuickStatus(statusVal: string) {
    if (!selectedId || !selectedComplaint || selectedComplaint.status === statusVal) return;
    try {
      await apiRequest(`/complaints/${selectedId}/updates`, {
        method: "POST",
        body: JSON.stringify({ status: statusVal }),
      });
      toast.success(t("complaints.toastUpdated"));
      await Promise.all([loadUpdates(selectedId), loadComplaints()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  const openCount = complaints.filter((c) => c.status === "open").length;
  const inProgressCount = complaints.filter((c) => c.status === "in_progress").length;
  const resolvedCount = complaints.filter(
    (c) => c.status === "resolved" || c.status === "closed",
  ).length;

  const filtered = complaints.filter((c) => {
    if (statusFilter !== "all" && c.status !== statusFilter) return false;
    if (
      search &&
      !c.title.toLowerCase().includes(search.toLowerCase()) &&
      !(c.flatNo || "").toLowerCase().includes(search.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  const selectedComplaint = complaints.find((c) => c.id === selectedId) || null;

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("complaints.title")}
        subtitle={t("complaints.subtitle")}
        action={
          <button
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            {t("complaints.new")}
          </button>
        }
      />

      {/* Summary KPIs */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
        <StatCard label={t("complaints.open")} value={openCount} icon={MessageSquareWarning} tone="rose" />
        <StatCard label={t("complaints.inProgress")} value={inProgressCount} icon={Clock} tone="amber" />
        <StatCard label={t("complaints.resolvedClosed")} value={resolvedCount} icon={CheckCircle2} tone="emerald" />
      </div>

      {/* Filter Bar */}
      {complaints.length > 0 && (
        <div className="flex flex-col gap-3 rounded-2xl bg-white p-3.5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-1.5">
            {["all", "open", "in_progress", "resolved", "closed"].map((st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-semibold capitalize transition ${
                  statusFilter === st
                    ? "bg-slate-900 text-white dark:bg-indigo-600"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {st === "all" ? t("common.all") : t(`status.${st}` as Parameters<typeof t>[0])}
              </button>
            ))}
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("complaints.searchPlaceholder")}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white sm:w-56"
            />
          </div>
        </div>
      )}

      {/* Clean Card Grid */}
      {loading ? (
        <LoadingCards count={4} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={MessageSquareWarning}
          title={t("complaints.emptyTitle")}
          description={t("complaints.emptyDesc")}
        />
      ) : (
        <>
        <div className="grid gap-4 md:grid-cols-2">
          {filtered.map((c) => (
            <div
              key={c.id}
              onClick={() => setSelectedId(c.id)}
              className="group flex cursor-pointer flex-col justify-between rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 transition hover:shadow-md dark:bg-slate-900 dark:ring-slate-800"
            >
              <div>
                {/* Top Meta Row */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={c.status} />
                    <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      <Building2 className="h-3 w-3" />
                      {c.flatNo ? `${t("common.flat")} ${c.flatNo}` : t("common.commonArea")}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-400">
                    {formatDate(c.updatedAt || c.createdAt, lang)}
                  </span>
                </div>

                {/* Title & Description */}
                <h3 className="mt-3 text-base font-bold leading-snug text-slate-900 group-hover:text-indigo-600 dark:text-white dark:group-hover:text-indigo-400">
                  {c.title}
                </h3>
                <p className="mt-1.5 line-clamp-2 text-sm text-slate-600 dark:text-slate-300">
                  {c.description}
                </p>
              </div>

              {/* Footer */}
              <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
                <div className="flex items-center gap-3 text-slate-400">
                  {c.photoKey && (
                    <span className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400">
                      <ImageIcon className="h-3.5 w-3.5" />
                      Photo
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1">
                    <Eye className="h-3.5 w-3.5" />
                    {c.readCount ?? 0}
                  </span>
                </div>

                <span className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition group-hover:bg-indigo-600 group-hover:text-white dark:bg-indigo-500/15 dark:text-indigo-300">
                  <MessageCircle className="h-3.5 w-3.5" />
                  {t("complaints.openChat")}
                </span>
              </div>
            </div>
          ))}
        </div>
        <Pagination pagination={pagination} onPageChange={setPage} />
        </>
      )}

      {/* New Complaint Modal */}
      <Modal
        open={showNew}
        onClose={() => setShowNew(false)}
        title={editingComplaint ? "Edit Complaint" : t("complaints.new")}
        subtitle={t("complaints.subtitle")}
      >
        <form onSubmit={handleCreate} className="space-y-4">
          {isCommittee && (
            <div>
              <label className={labelCls}>Room / Flat Number</label>
              <select
                value={selectedFlatId}
                onChange={(e) => setSelectedFlatId(e.target.value)}
                className={inputCls}
              >
                <option value="">{t("common.commonArea")}</option>
                {flats.map((f) => (
                  <option key={f.id} value={f.id}>
                    {t("common.flat")} {f.flatNo}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className={labelCls}>Category</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className={inputCls}
            >
              <option value="general">{translateCategory("general", lang)}</option>
              <option value="plumbing">{translateCategory("plumbing", lang)}</option>
              <option value="electrical">{translateCategory("electrical", lang)}</option>
              <option value="lift">{translateCategory("lift", lang)}</option>
              <option value="security">{translateCategory("security", lang)}</option>
              <option value="housekeeping">{translateCategory("cleaning", lang)}</option>
              <option value="other">{translateCategory("other", lang)}</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>Issue Title</label>
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Water leakage in parking"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Description</label>
            <textarea
              required
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe the issue in detail..."
              className={inputCls}
            />
          </div>
          <ImageUploadField folder="complaints" value={photoKey} onChange={setPhotoKey} />
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowNew(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              {t("common.submit")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Centered Modern Chatbox Modal */}
      {selectedComplaint && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/65 backdrop-blur-xs sm:items-center sm:p-4"
          onClick={() => setSelectedId(null)}
          role="dialog"
          aria-modal="true"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800 sm:h-[82vh] sm:rounded-2xl"
          >
            {/* Chat Header */}
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 bg-white px-5 py-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={selectedComplaint.status} />
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {selectedComplaint.flatNo
                      ? `${t("common.flat")} ${selectedComplaint.flatNo}`
                      : t("common.commonArea")}
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                    {t("complaints.live")}
                  </span>
                </div>
                <h3 className="mt-1.5 truncate text-base font-bold text-slate-900 dark:text-white">
                  {selectedComplaint.title}
                </h3>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {(isCommittee ||
                  (selectedComplaint.createdBy === user?.id &&
                    selectedComplaint.status !== "closed")) && (
                  <button
                    type="button"
                    onClick={() => openEdit(selectedComplaint)}
                    className="rounded-xl p-1.5 text-slate-400 transition hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-500/15"
                    title={t("common.edit")}
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                )}
                {(isCommittee || selectedComplaint.createdBy === user?.id) && (
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(selectedComplaint)}
                    className="rounded-xl p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                    title={t("common.delete")}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedId(null)}
                  className="rounded-xl p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                  aria-label="Close chat"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            {/* Scrollable Chat Thread */}
            <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50 px-4 py-4 dark:bg-slate-950/70 sm:px-6">
              {/* Issue Description Card */}
              <div className="rounded-2xl bg-white p-4 text-sm text-slate-700 shadow-2xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-800">
                <p className="whitespace-pre-wrap leading-relaxed">{selectedComplaint.description}</p>
                {selectedComplaint.photoKey && (
                  <div className="mt-3">
                    <ProtectedImage fileKey={selectedComplaint.photoKey} alt="Complaint photo" />
                  </div>
                )}
              </div>

              {(seenBy.length > 0 || unseenBy.length > 0) && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl bg-white/80 px-3 py-2 text-[11px] ring-1 ring-slate-200/60 dark:bg-slate-900/80 dark:ring-slate-800">
                  <Eye className="h-3.5 w-3.5 text-slate-400" />
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                    {t("complaints.seen")}: {seenBy.map((u) => u.name).join(", ") || "—"}
                  </span>
                  {unseenBy.length > 0 && (
                    <span className="text-slate-500 dark:text-slate-400">
                      · {t("complaints.notSeen")}: {unseenBy.map((u) => u.name).join(", ")}
                    </span>
                  )}
                </div>
              )}

              {/* Chat Bubbles */}
              {updates.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-400">
                  {t("complaints.noReplies")}
                </p>
              ) : (
                <div className="space-y-2.5 pt-1">
                  {updates.map((u) => {
                    const isMine = u.userId === user?.id;
                    return (
                      <div key={u.id} className="space-y-1.5">
                        {u.statusChange && (
                          <div className="flex justify-center">
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-200/80 px-3 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                              {u.userName} → <StatusBadge status={u.statusChange} />
                            </span>
                          </div>
                        )}
                        <div className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}>
                          <div
                            className={`max-w-[82%] rounded-2xl px-4 py-2.5 text-sm shadow-2xs ${
                              isMine
                                ? "rounded-br-xs bg-indigo-600 text-white"
                                : "rounded-bl-xs bg-white text-slate-800 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-100 dark:ring-slate-700"
                            }`}
                          >
                            {!isMine && (
                              <p className="mb-0.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                                {u.userName}
                              </p>
                            )}
                            <p className="whitespace-pre-wrap leading-snug">{u.note}</p>
                            <p
                              className={`mt-1 text-right text-[10px] ${
                                isMine ? "text-indigo-100/90" : "text-slate-400"
                              }`}
                            >
                              {formatDateTime(u.createdAt, lang, {
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Sticky Footer Composer */}
            {selectedComplaint.status === "closed" ? (
              <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3 text-xs dark:border-slate-800 dark:bg-slate-900">
                <span className="font-medium text-slate-500 dark:text-slate-400">
                  This complaint is closed and locked for replies.
                </span>
                {isCommittee && (
                  <button
                    type="button"
                    onClick={() => handleQuickStatus("open")}
                    className="rounded-full bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    Reopen Complaint
                  </button>
                )}
              </div>
            ) : (
            <form
              onSubmit={handlePostUpdate}
              className="shrink-0 space-y-2.5 border-t border-slate-200 bg-white px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-slate-800 dark:bg-slate-900 sm:px-5 sm:pb-3"
            >
              {isCommittee && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ["open", t("complaints.open")],
                      ["in_progress", t("complaints.markInProgress")],
                      ["resolved", t("complaints.markResolved")],
                      ["closed", t("complaints.markClosed")],
                    ] as const
                  ).map(([val, label]) => {
                    const active = selectedComplaint.status === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        onClick={() => handleQuickStatus(val)}
                        className={`rounded-full px-3 py-1 text-[11px] font-semibold transition ${
                          active
                            ? "bg-indigo-600 text-white"
                            : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}

              {!isCommittee &&
                selectedComplaint.createdBy === user?.id &&
                selectedComplaint.status !== "closed" && (
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-400">Issue resolved?</span>
                    <button
                      type="button"
                      onClick={() => handleQuickStatus("closed")}
                      className="rounded-full bg-slate-100 px-3 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
                    >
                      Close / Withdraw Complaint
                    </button>
                  </div>
                )}

              <div className="flex items-center gap-2">
                <input
                  required
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder={t("complaints.replyPlaceholder")}
                  className="min-w-0 flex-1 rounded-full border border-slate-300 bg-slate-50 px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white dark:placeholder:text-slate-500"
                />
                <button
                  type="submit"
                  disabled={sending}
                  className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-full bg-indigo-600 px-4 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700 disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{t("common.send")}</span>
                </button>
              </div>
            </form>
            )}
          </div>
        </div>
      )}
      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete Complaint?"
        description={`Permanently delete "${deleteTarget?.title}" and its chat history?`}
        confirmLabel="Delete Complaint"
        onConfirm={confirmDeleteComplaint}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
