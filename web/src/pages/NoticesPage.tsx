import { Eye, Megaphone, MessageCircle, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import ConfirmModal from "../components/ConfirmModal";
import ImageUploadField from "../components/ImageUploadField";
import Modal from "../components/Modal";
import { Pagination, type PaginationMeta } from "../components/Pagination";
import ProtectedImage from "../components/ProtectedImage";
import { EmptyState, inputCls, labelCls, LoadingCards, PageHeader, StatusBadge } from "../components/ui";
import { formatDate } from "../lib/format";
import { COMMITTEE_ROLES, useAuthStore } from "../store/authStore";
import { translateCategory, useLangStore, useT } from "../store/langStore";
import { toast } from "../store/toastStore";

interface Notice {
  id: string;
  title: string;
  body: string;
  category: string;
  audience: string;
  inviteeUserIds?: string[];
  attachmentKey?: string | null;
  pinned?: boolean;
  expiresAt?: string | null;
  isExpired?: boolean;
  publishedAt: string;
  authorName: string;
  readCount?: number;
  totalMembers?: number;
  isRead?: boolean;
}

interface MemberOption {
  userId: string;
  name: string;
  role: string;
  flatNo: string | null;
}

interface NoticeReaders {
  seen: Array<{ userId: string; name: string; role: string; flatNo: string | null; readAt: string }>;
  unseen: Array<{ userId: string; name: string; role: string; flatNo: string | null }>;
}

export default function NoticesPage() {
  const { role, society } = useAuthStore();
  const t = useT();
  const isCommittee = role ? COMMITTEE_ROLES.includes(role) : false;
  const canViewReaders =
    role === "chairman" || role === "secretary" || role === "treasurer" || role === "committee";
  const canManageNotices = role === "chairman" || role === "secretary";
  const [loading, setLoading] = useState(true);

  const [notices, setNotices] = useState<Notice[]>([]);
  const lang = useLangStore((s) => s.lang);
  const [filter, setFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editingNotice, setEditingNotice] = useState<Notice | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [category, setCategory] = useState("general");
  const [audience, setAudience] = useState<"all" | "committee" | "selected" | "owners" | "tenants">("all");
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [memberOptions, setMemberOptions] = useState<MemberOption[]>([]);
  const [memberSearch, setMemberSearch] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [attachmentKey, setAttachmentKey] = useState<string | null>(null);
  const [readersModal, setReadersModal] = useState<{ title: string; data: NoticeReaders } | null>(
    null,
  );
  const [deleteTarget, setDeleteTarget] = useState<Notice | null>(null);
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);

  async function loadNotices(targetPage = page) {
    const params = new URLSearchParams({
      page: String(targetPage),
      limit: "12",
      filter: filter === "archived" ? "archived" : "active",
    });
    if (filter !== "all" && filter !== "archived") {
      params.set("category", filter);
    }
    const res = await apiRequest<{ notices: Notice[]; pagination?: PaginationMeta }>(
      `/notices?${params.toString()}`,
    );
    setNotices(res.notices);
    setPagination(res.pagination ?? null);
    setLoading(false);
  }

  useEffect(() => {
    loadNotices(page).catch((err) => {
      setLoading(false);
      console.error(err);
    });
  }, [page, filter]);

  async function markNoticeRead(n: Notice) {
    if (n.isRead) return;
    setNotices((prev) =>
      prev.map((item) =>
        item.id === n.id
          ? { ...item, isRead: true, readCount: (item.readCount ?? 0) + 1 }
          : item,
      ),
    );
    try {
      await apiRequest(`/notices/${n.id}/read`, { method: "POST" });
    } catch {
      // ignore background sync error
    }
  }

  async function ensureMemberOptions() {
    if (!canManageNotices || memberOptions.length > 0) return;
    try {
      const res = await apiRequest<{ members: MemberOption[] }>("/notices/members");
      setMemberOptions(res.members);
    } catch {
      // handled gracefully
    }
  }

  function openCreate() {
    setEditingNotice(null);
    setTitle("");
    setBody("");
    setCategory("general");
    setAudience("all");
    setSelectedUserIds([]);
    setMemberSearch("");
    setExpiresAt("");
    setAttachmentKey(null);
    setShowForm(true);
  }

  function openEdit(n: Notice) {
    setEditingNotice(n);
    setTitle(n.title);
    setBody(n.body);
    setCategory(n.category);
    const nextAud =
      n.audience === "committee" ||
      n.audience === "selected" ||
      n.audience === "owners" ||
      n.audience === "tenants"
        ? n.audience
        : "all";
    setAudience(nextAud);
    setSelectedUserIds(n.inviteeUserIds ?? []);
    setMemberSearch("");
    if (nextAud === "selected") void ensureMemberOptions();
    setExpiresAt(n.expiresAt || "");
    setAttachmentKey(n.attachmentKey || null);
    setShowForm(true);
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (audience === "selected" && selectedUserIds.length === 0) {
      toast.error("Select at least 1 member for a selected-members notice");
      return;
    }
    try {
      const payload = {
        title,
        body,
        category,
        audience,
        ...(audience === "selected" ? { inviteeUserIds: selectedUserIds } : {}),
        attachmentKey,
        expiresAt: expiresAt || null,
      };
      if (editingNotice) {
        await apiRequest(`/notices/${editingNotice.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        toast.success(t("notices.toastUpdated"));
      } else {
        await apiRequest("/notices", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        toast.success(t("notices.toastPublished"));
      }
      setEditingNotice(null);
      setTitle("");
      setBody("");
      setAudience("all");
      setSelectedUserIds([]);
      setExpiresAt("");
      setAttachmentKey(null);
      setShowForm(false);
      await loadNotices();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  function shareNoticeWhatsApp(n: Notice) {
    const text = `*${society?.name || t("nav.societyPortal")} — ${n.title}*\n\n${n.body}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  }

  async function openReaders(n: Notice) {
    if (!canViewReaders) return;
    try {
      const data = await apiRequest<NoticeReaders>(`/notices/${n.id}/readers`);
      setReadersModal({ title: n.title, data });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    try {
      await apiRequest(`/notices/${deleteTarget.id}`, { method: "DELETE" });
      setNotices((prev) => prev.filter((item) => item.id !== deleteTarget.id));
      toast.success(t("notices.toastDeleted"));
      setDeleteTarget(null);
      await loadNotices(page);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  const filtered = notices.filter((n) => {
    if (filter === "archived") {
      if (!n.isExpired) return false;
    } else {
      if (n.isExpired) return false;
      if (filter !== "all" && n.category !== filter) return false;
    }
    if (
      search &&
      !n.title.toLowerCase().includes(search.toLowerCase()) &&
      !n.body.toLowerCase().includes(search.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("notices.title")}
        subtitle={t("notices.subtitle")}
        action={
          canManageNotices && (
            <button
              onClick={openCreate}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              {t("notices.publish")}
            </button>
          )
        }
      />

      <Modal
        open={canManageNotices && showForm}
        onClose={() => setShowForm(false)}
        title={editingNotice ? "Edit Notice" : t("notices.publish")}
        subtitle="Share announcements or meeting circulars with all residents"
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className={labelCls}>Title</label>
              <input
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Notice title"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Category</label>
              <select
                value={category}
                onChange={(e) => {
                  const val = e.target.value;
                  setCategory(val);
                  if (val === "urgent" && !expiresAt) {
                    setExpiresAt(
                      new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString().slice(0, 10),
                    );
                  }
                }}
                className={inputCls}
              >
                <option value="general">{translateCategory("general", lang)}</option>
                <option value="meeting">{translateCategory("meeting", lang)}</option>
                <option value="urgent">{translateCategory("urgent", lang)}</option>
              </select>
            </div>
          </div>
          <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <label className={labelCls}>Audience</label>
            {(audience === "owners" || audience === "tenants") && (
              <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">
                Legacy audience preserved: <strong>{audience}</strong>. Leave as-is unless you explicitly want to change who can see this notice.
              </p>
            )}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  ["all", "All members"],
                  ["committee", "Committee only"],
                  ["selected", "Selected members"],
                ] as const
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => {
                    setAudience(val);
                    if (val === "selected") void ensureMemberOptions();
                  }}
                  className={`rounded-xl px-3 py-2 text-xs font-semibold transition ${
                    audience === val
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            {audience === "selected" && (
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <input
                    value={memberSearch}
                    onChange={(e) => setMemberSearch(e.target.value)}
                    placeholder="Search member or flat..."
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                  <span className="shrink-0 font-semibold text-indigo-600 dark:text-indigo-400">
                    {selectedUserIds.length} selected
                  </span>
                </div>
                <div className="max-h-40 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
                  {memberOptions
                    .filter((m) => {
                      const q = memberSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        m.name.toLowerCase().includes(q) ||
                        (m.flatNo || "").toLowerCase().includes(q)
                      );
                    })
                    .map((m) => (
                      <label
                        key={m.userId}
                        className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/60"
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={selectedUserIds.includes(m.userId)}
                            onChange={() =>
                              setSelectedUserIds((prev) =>
                                prev.includes(m.userId)
                                  ? prev.filter((id) => id !== m.userId)
                                  : [...prev, m.userId],
                              )
                            }
                            className="h-4 w-4 rounded border-slate-300 text-indigo-600"
                          />
                          <span className="font-medium text-slate-800 dark:text-slate-200">
                            {m.name}
                          </span>
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {m.flatNo ? `Flat ${m.flatNo}` : m.role}
                        </span>
                      </label>
                    ))}
                </div>
              </div>
            )}
          </div>
          <div>
            <label className={labelCls}>Valid Until (optional — leave blank for no expiry)</label>
            <input
              type="date"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              className={`${inputCls} min-w-0 max-w-full`}
            />
          </div>
          <div>
            <label className={labelCls}>Details</label>
            <textarea
              required
              rows={4}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Write notice details..."
              className={inputCls}
            />
          </div>
          <ImageUploadField folder="notices" value={attachmentKey} onChange={setAttachmentKey} />
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              {editingNotice ? t("common.save") : "Publish Notice"}
            </button>
          </div>
        </form>
      </Modal>

      <div className="flex flex-col gap-3 rounded-2xl bg-white p-3.5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {["all", "general", "meeting", "urgent", "archived"].map((cat) => (
            <button
              key={cat}
              onClick={() => {
                setFilter(cat);
                setPage(1);
              }}
              className={`rounded-full px-3.5 py-1.5 text-xs font-semibold capitalize transition ${
                filter === cat
                  ? "bg-slate-900 text-white dark:bg-indigo-600"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              {cat === "all"
                ? t("common.all")
                : cat === "archived"
                  ? "Archived"
                  : t(`status.${cat}` as Parameters<typeof t>[0])}
            </button>
          ))}
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("notices.searchPlaceholder")}
            className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white sm:w-56"
          />
        </div>
      </div>

      {loading ? (
        <LoadingCards count={4} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Megaphone}
          title={t("notices.emptyTitle")}
          description={t("notices.emptyDesc")}
        />
      ) : (
        <>
        <div className="grid gap-4 md:grid-cols-2">
          {filtered.map((n) => (
            <article
              key={n.id}
              onClick={() => markNoticeRead(n)}
              className="flex cursor-pointer flex-col justify-between rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 transition hover:shadow-md dark:bg-slate-900 dark:ring-slate-800"
            >
              <div>
                {/* Top Meta + Actions Row */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={n.category} />
                    {n.isRead === false && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                        <span className="h-1.5 w-1.5 rounded-full bg-indigo-600 dark:bg-indigo-400" />
                        {t("notices.unread")}
                      </span>
                    )}
                    {n.audience === "committee" && (
                      <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                        Committee only
                      </span>
                    )}
                    {n.audience === "selected" && (
                      <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-bold text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
                        Selected members
                      </span>
                    )}
                    {n.expiresAt && (
                      <span
                        className={`text-[11px] font-medium ${
                          n.isExpired ? "text-rose-500" : "text-slate-400 dark:text-slate-500"
                        }`}
                      >
                        {n.isExpired ? "Expired" : `Till ${formatDate(n.expiresAt, lang)}`}
                      </span>
                    )}
                  </div>

                  {canManageNotices && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        onClick={() => shareNoticeWhatsApp(n)}
                        className="rounded-lg p-1.5 text-emerald-600 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-500/15"
                        title="Share on WhatsApp"
                      >
                        <MessageCircle className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => openEdit(n)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-500/15"
                        title={t("common.edit")}
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => setDeleteTarget(n)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                        title={t("common.delete")}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Title & Body */}
                <h3 className="mt-3 text-base font-bold leading-snug text-slate-900 dark:text-white">
                  {n.title}
                </h3>
                <p className="mt-1.5 line-clamp-4 whitespace-pre-wrap text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  {n.body}
                </p>

                {n.attachmentKey && (
                  <div className="mt-3">
                    <ProtectedImage
                      fileKey={n.attachmentKey}
                      alt="Notice attachment"
                      className="max-h-44 w-full rounded-xl border border-slate-200 object-cover dark:border-slate-700"
                    />
                  </div>
                )}
              </div>

              {/* Clean Footer */}
              <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-400 dark:border-slate-800">
                <span className="truncate">
                  <span className="font-medium text-slate-600 dark:text-slate-300">
                    {n.authorName}
                  </span>{" "}
                  ·{" "}
                  {formatDate(n.publishedAt, lang)}
                </span>
                {canViewReaders && typeof n.readCount === "number" ? (
                  <button
                    type="button"
                    onClick={() => openReaders(n)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 dark:bg-slate-800 dark:text-slate-300"
                  >
                    <Eye className="h-3 w-3" />
                    {t("notices.viewReaders")} {n.readCount}/{n.totalMembers ?? n.readCount}
                  </button>
                ) : (
                  n.isRead && (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                      <Eye className="h-3 w-3" />
                      {t("notices.viewReaders")}
                    </span>
                  )
                )}
              </div>
            </article>
          ))}
        </div>
        <Pagination pagination={pagination} onPageChange={setPage} />
      </>
      )}

      <Modal
        open={Boolean(readersModal)}
        onClose={() => setReadersModal(null)}
        title={readersModal ? t("notices.readStatusTitle", { title: readersModal.title }) : t("notices.viewReaders")}
        maxWidth="max-w-md"
      >
        {readersModal && (
          <div className="grid max-h-80 gap-4 overflow-y-auto text-xs sm:grid-cols-2">
              <div>
                <p className="font-semibold text-emerald-700 dark:text-emerald-400">
                  {t("notices.seenList", { count: readersModal.data.seen.length })}
                </p>
                <ul className="mt-2 space-y-1.5">
                  {readersModal.data.seen.map((u) => (
                    <li key={u.userId} className="rounded-lg bg-emerald-50/70 px-2.5 py-1.5 dark:bg-emerald-500/10">
                      <span className="font-medium text-slate-900 dark:text-white">{u.name}</span>
                      {u.flatNo && <span className="ml-1 text-slate-500">({u.flatNo})</span>}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="font-semibold text-rose-600 dark:text-rose-400">
                  {t("notices.notSeenList", { count: readersModal.data.unseen.length })}
                </p>
                <ul className="mt-2 space-y-1.5">
                  {readersModal.data.unseen.map((u) => (
                    <li key={u.userId} className="rounded-lg bg-slate-100 px-2.5 py-1.5 dark:bg-slate-800">
                      <span className="font-medium text-slate-800 dark:text-slate-200">{u.name}</span>
                      {u.flatNo && <span className="ml-1 text-slate-500">({u.flatNo})</span>}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
        )}
      </Modal>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete Notice?"
        description={`Are you sure you want to delete "${deleteTarget?.title}"?`}
        confirmLabel="Delete Notice"
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
