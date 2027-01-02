import { BookUser, Lock, Pencil, Phone, Plus, Search, Trash2, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import ConfirmModal from "../components/ConfirmModal";
import Modal from "../components/Modal";
import { Pagination, type PaginationMeta } from "../components/Pagination";
import ProtectedImage from "../components/ProtectedImage";
import { EmptyState, inputCls, labelCls, LoadingCards, PageHeader, StatusBadge } from "../components/ui";
import { digitsOnly10, INVALID_MOBILE_MSG, normalizeIndianMobile } from "../lib/phone";
import { COMMITTEE_DIRECTORY_ROLES, COMMITTEE_ROLES, useAuthStore, type Role } from "../store/authStore";
import { translateRole, useLangStore, useT } from "../store/langStore";
import { toast } from "../store/toastStore";

interface MemberRow {
  id: string;
  userId?: string;
  name: string;
  nameMr?: string | null;
  avatarKey?: string | null;
  role: Role;
  flatNo: string | null;
  flatOwnerName?: string | null;
  mobile: string | null;
  directoryOptIn: boolean;
}

interface FlatOption {
  id: string;
  flatNo: string;
}

const MANAGE_MEMBER_ROLES: readonly Role[] = ["chairman", "secretary"];

export default function MembersPage({ embedded = false }: { embedded?: boolean }) {
  const { user, role } = useAuthStore();
  const lang = useLangStore((s) => s.lang);
  const t = useT();
  const isCommittee = role ? COMMITTEE_ROLES.includes(role) : false;
  const canManage = role ? MANAGE_MEMBER_ROLES.includes(role) : false;
  const canDeleteMember = role === "chairman";

  const [members, setMembers] = useState<MemberRow[]>([]);
  const [flats, setFlats] = useState<FlatOption[]>([]);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | "owner" | "tenant" | "committee" | "family">(
    "all",
  );

  const [showAdd, setShowAdd] = useState(false);
  const [mName, setMName] = useState("");
  const [mNameMr, setMNameMr] = useState("");
  const [mMobile, setMMobile] = useState("");
  const [mRole, setMRole] = useState<Role>("owner");
  const [mFlatId, setMFlatId] = useState("");
  const [mPassword, setMPassword] = useState("");

  const [deleteTarget, setDeleteTarget] = useState<MemberRow | null>(null);
  const [editTarget, setEditTarget] = useState<MemberRow | null>(null);
  const [editName, setEditName] = useState("");
  const [editNameMr, setEditNameMr] = useState("");
  const [editMobile, setEditMobile] = useState("");
  const [editPassword, setEditPassword] = useState("");
  const [editRole, setEditRole] = useState<Role>("owner");
  const [editFlatId, setEditFlatId] = useState("");
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [loading, setLoading] = useState(true);

  async function loadMembers(targetPage = page) {
    const params = new URLSearchParams({
      page: String(targetPage),
      limit: "25",
      role: roleFilter,
    });
    if (search.trim()) params.set("q", search.trim());
    const res = await apiRequest<{ members: MemberRow[]; pagination?: PaginationMeta }>(
      `/directory/members?${params.toString()}`,
    );
    setMembers(res.members);
    setPagination(res.pagination ?? null);
    setLoading(false);
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      loadMembers(page).catch((err) => {
        setLoading(false);
        toast.error(err.message);
      });
    }, search ? 250 : 0);
    return () => clearTimeout(timer);
  }, [page, roleFilter, search]);

  useEffect(() => {
    if (canManage) {
      apiRequest<{ flats: FlatOption[] }>("/flats")
        .then((r) => setFlats(r.flats))
        .catch(() => {});
    }
  }, [canManage]);

  async function handleAddMember(e: FormEvent) {
    e.preventDefault();
    const normalized = normalizeIndianMobile(mMobile);
    if (!normalized) {
      toast.error(t("login.invalidMobile"));
      return;
    }
    try {
      const res = await apiRequest<{ tempPassword?: string | null }>("/directory/members", {
        method: "POST",
        body: JSON.stringify({
          name: mName,
          nameMr: mNameMr.trim() || null,
          mobile: normalized,
          role: mRole,
          flatId: mFlatId || null,
          password: mPassword || undefined,
        }),
      });
      toast.success(
        res.tempPassword
          ? `${t("members.toastAdded")} (${res.tempPassword})`
          : t("members.toastAdded"),
      );
      setMName("");
      setMNameMr("");
      setMMobile("");
      setMFlatId("");
      setMPassword("");
      setShowAdd(false);
      await loadMembers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    try {
      await apiRequest(`/directory/members/${deleteTarget.id}`, { method: "DELETE" });
      toast.success(t("members.toastDeleted"));
      setDeleteTarget(null);
      await loadMembers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  function openEdit(m: MemberRow) {
    setEditTarget(m);
    setEditName(m.name);
    setEditNameMr(m.nameMr || "");
    setEditMobile(m.mobile || "");
    setEditPassword("");
    setEditRole(m.role);
    const matchedFlat = flats.find((f) => f.flatNo === m.flatNo);
    setEditFlatId(matchedFlat?.id || "");
  }

  async function handleSaveEdit(e: FormEvent) {
    e.preventDefault();
    if (!editTarget) return;
    const normalized = editMobile.trim() ? normalizeIndianMobile(editMobile) : null;
    if (editMobile.trim() && !normalized) {
      toast.error(t("login.invalidMobile"));
      return;
    }
    try {
      await apiRequest(`/directory/members/${editTarget.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editName,
          nameMr: editNameMr.trim() || null,
          ...(normalized ? { mobile: normalized } : {}),
          ...(editPassword.trim() ? { newPassword: editPassword.trim() } : {}),
          role: editRole,
          flatId: editFlatId || null,
        }),
      });
      toast.success(t("members.toastUpdated"));
      setEditTarget(null);
      await loadMembers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  const filtered = members.filter((m) => {
    if (roleFilter === "committee" && !COMMITTEE_DIRECTORY_ROLES.includes(m.role)) return false;
    if (roleFilter !== "all" && roleFilter !== "committee" && m.role !== roleFilter) {
      return false;
    }
    if (search) {
      const q = search.toLowerCase();
      const match =
        m.name.toLowerCase().includes(q) ||
        (m.flatNo || "").toLowerCase().includes(q) ||
        (m.mobile || "").includes(q);
      if (!match) return false;
    }
    return true;
  });

  return (
    <div className="space-y-6">
      {!embedded ? (
        <PageHeader
          title={t("members.title")}
          subtitle={
            isCommittee
              ? `${members.length} active member(s) across your society`
              : `${members.length} member(s) · Phone numbers shown only when opted in`
          }
          action={
            canManage && (
              <button
                onClick={() => setShowAdd(true)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
              >
                <Plus className="h-4 w-4" />
                {t("members.add")}
              </button>
            )
          }
        />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {isCommittee
              ? `${members.length} active member(s) across your society`
              : `${members.length} member(s) · Phone numbers shown only when opted in`}
          </p>
          {canManage && (
            <button
              onClick={() => setShowAdd(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              {t("members.add")}
            </button>
          )}
        </div>
      )}

      <Modal
        open={canManage && showAdd}
        onClose={() => setShowAdd(false)}
        title="Add Society Member"
        subtitle="Create or link a resident or committee member"
      >
        <form onSubmit={handleAddMember} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Full Name</label>
              <input
                required
                value={mName}
                onChange={(e) => setMName(e.target.value)}
                placeholder="Full name"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Name in Marathi (optional)</label>
              <input
                value={mNameMr}
                onChange={(e) => setMNameMr(e.target.value)}
                placeholder="उदा. रोशन पाटील"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>10-Digit Mobile</label>
              <input
                required
                inputMode="numeric"
                maxLength={10}
                value={mMobile}
                onChange={(e) => setMMobile(digitsOnly10(e.target.value))}
                placeholder="9876543210"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Role</label>
              <select
                value={mRole}
                onChange={(e) => setMRole(e.target.value as Role)}
                className={inputCls}
              >
                <option value="owner">{translateRole("owner", lang)}</option>
                <option value="tenant">{translateRole("tenant", lang)}</option>
                <option value="family">{translateRole("family", lang)}</option>
                <option value="chairman">{translateRole("chairman", lang)}</option>
                <option value="secretary">{translateRole("secretary", lang)}</option>
                <option value="treasurer">{translateRole("treasurer", lang)}</option>
                <option value="committee">{translateRole("committee", lang)}</option>
                <option value="manager">{translateRole("manager", lang)}</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Flat</label>
              <select
                value={mFlatId}
                onChange={(e) => setMFlatId(e.target.value)}
                className={inputCls}
              >
                <option value="">No flat (Committee/Staff)</option>
                {flats.map((f) => (
                  <option key={f.id} value={f.id}>
                    Flat {f.flatNo}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className={labelCls}>Initial Password</label>
            <input
              required
              minLength={6}
              value={mPassword}
              onChange={(e) => setMPassword(e.target.value)}
              placeholder="Initial password (min 6 chars)"
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Save Member
            </button>
          </div>
        </form>
      </Modal>

      <div className="flex flex-col gap-3 rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["all", "All"],
              ["owner", "Owners"],
              ["tenant", "Tenants"],
              ["committee", "Committee"],
              ["family", "Family"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setRoleFilter(key)}
              className={`rounded-full px-3.5 py-1 text-xs font-semibold transition ${
                roleFilter === key
                  ? "bg-slate-900 text-white dark:bg-indigo-600"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2 h-3.5 w-3.5 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("members.searchPlaceholder")}
            className="w-full rounded-xl border border-slate-200 bg-transparent py-1.5 pl-8 pr-3 text-xs focus:border-indigo-500 focus:outline-none dark:border-slate-700 sm:w-56"
          />
        </div>
      </div>

      {loading ? (
        <LoadingCards count={4} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={BookUser}
          title={t("members.emptyTitle")}
          description={t("members.emptyDesc")}
        />
      ) : (
        <>
          <div className="grid gap-3 md:hidden">
            {filtered.map((m) => {
              const isSelf = m.mobile === user?.mobile;
              return (
                <div
                  key={m.id}
                  className="flex items-center justify-between rounded-2xl bg-white p-4 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-indigo-50 text-xs font-bold text-indigo-700 ring-1 ring-indigo-100 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-500/30">
                      {m.avatarKey ? (
                        <ProtectedImage
                          fileKey={m.avatarKey}
                          alt={m.name}
                          className="h-full w-full object-cover"
                          zoomable={false}
                        />
                      ) : (
                        m.name
                          .split(" ")
                          .map((p) => p[0])
                          .slice(0, 2)
                          .join("")
                          .toUpperCase()
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900 dark:text-white">{m.name}</p>
                      <div className="mt-1 flex items-center gap-2">
                        <StatusBadge status={m.role} />
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          {m.flatNo ? `${t("common.flat")} ${m.flatNo}` : translateRole(m.role, lang)}
                          {m.role === "tenant" && m.flatOwnerName ? ` · ${t("profile.flatOwner")}: ${m.flatOwnerName}` : ""}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {m.mobile ? (
                      <a
                        href={`tel:${m.mobile}`}
                        className="inline-flex items-center gap-1 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                      >
                        <Phone className="h-3.5 w-3.5" />
                        Call
                      </a>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs text-slate-400">
                        <Lock className="h-3.5 w-3.5" /> {t("members.phonePrivate")}
                      </span>
                    )}
                    {canManage && (
                      <button
                        disabled={isSelf}
                        onClick={() => !isSelf && setDeleteTarget(m)}
                        className={`rounded-xl p-2 ${
                          isSelf
                            ? "cursor-not-allowed text-slate-300 opacity-40 dark:text-slate-600"
                            : "text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                        }`}
                        title={isSelf ? "You cannot delete your own account" : "Remove member"}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="hidden overflow-x-auto rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800 md:block">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400">
                <tr>
                  <th className="whitespace-nowrap px-5 py-3.5">Member</th>
                  <th className="whitespace-nowrap px-4 py-3.5">Flat</th>
                  <th className="whitespace-nowrap px-4 py-3.5">Role</th>
                  <th className="whitespace-nowrap px-5 py-3.5 text-right">Contact & Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filtered.map((m) => {
                  const isSelf = m.mobile === user?.mobile;
                  return (
                    <tr
                      key={m.id}
                      className="transition hover:bg-slate-50/70 dark:hover:bg-slate-800/50"
                    >
                      <td className="whitespace-nowrap px-5 py-3.5 font-semibold text-slate-900 dark:text-white">
                        <div className="flex items-center gap-3">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-indigo-50 text-[11px] font-bold text-indigo-700 ring-1 ring-indigo-100 dark:bg-indigo-500/15 dark:text-indigo-300 dark:ring-indigo-500/30">
                            {m.avatarKey ? (
                              <ProtectedImage
                                fileKey={m.avatarKey}
                                alt={m.name}
                                className="h-full w-full object-cover"
                                zoomable={false}
                              />
                            ) : (
                              m.name
                                .split(" ")
                                .map((p) => p[0])
                                .slice(0, 2)
                                .join("")
                                .toUpperCase()
                            )}
                          </div>
                          <div>
                            <span className="block">{m.name}</span>
                            {m.nameMr && (
                              <span className="block text-[11px] font-normal text-slate-400">
                                {m.nameMr}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-slate-600 dark:text-slate-300">
                        {m.flatNo || "—"}
                        {m.role === "tenant" && m.flatOwnerName && (
                          <span className="block text-[11px] text-slate-400">
                            Owner: {m.flatOwnerName}
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5">
                        <StatusBadge status={m.role} />
                      </td>
                      <td className="whitespace-nowrap px-5 py-3.5 text-right">
                        <div className="inline-flex items-center gap-2">
                          {m.mobile ? (
                            <a
                              href={`tel:${m.mobile}`}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300"
                            >
                              <Phone className="h-3.5 w-3.5" />
                              {m.mobile}
                            </a>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs text-slate-400">
                              <Lock className="h-3.5 w-3.5" /> Opt-in private
                            </span>
                          )}
                          {canManage && (
                            <button
                              onClick={() => openEdit(m)}
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-500/15"
                              title="Assign flat / edit role"
                            >
                              <Pencil className="h-4 w-4" />
                            </button>
                          )}
                          {canDeleteMember && (
                            <button
                              disabled={isSelf}
                              onClick={() => !isSelf && setDeleteTarget(m)}
                              className={`rounded-lg p-1.5 ${
                                isSelf
                                  ? "cursor-not-allowed text-slate-300 opacity-40 dark:text-slate-600"
                                  : "text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                              }`}
                              title={isSelf ? "You cannot delete your own account" : "Remove member"}
                            >
                              <Trash2 className="h-4 w-4" />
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
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Remove Member from Society?"
        description={`Remove ${deleteTarget?.name} (${deleteTarget?.role})? They will immediately lose access to this society.`}
        confirmLabel="Remove Member"
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      <Modal
        open={Boolean(editTarget)}
        onClose={() => setEditTarget(null)}
        title={editTarget ? `Edit ${editTarget.name}` : "Edit Member"}
        maxWidth="max-w-sm"
      >
        {editTarget && (
          <form onSubmit={handleSaveEdit} className="space-y-4">

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400">
                Full Name
              </label>
              <input
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400">
                Name in Marathi / मराठीतील नाव (optional)
              </label>
              <input
                value={editNameMr}
                onChange={(e) => setEditNameMr(e.target.value)}
                placeholder="उदा. रोशन पाटील"
                className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400">
                Mobile Number
              </label>
              <input
                required
                inputMode="numeric"
                maxLength={10}
                value={editMobile}
                onChange={(e) => setEditMobile(digitsOnly10(e.target.value))}
                placeholder="10-digit Indian mobile"
                className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400">
                Reset Password (optional)
              </label>
              <input
                type="password"
                minLength={6}
                value={editPassword}
                onChange={(e) => setEditPassword(e.target.value)}
                placeholder="Leave blank to keep existing"
                className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400">
                Assign Flat
              </label>
              <select
                value={editFlatId}
                onChange={(e) => setEditFlatId(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              >
                <option value="">No flat (Committee/Staff)</option>
                {flats.map((f) => (
                  <option key={f.id} value={f.id}>
                    Flat {f.flatNo}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400">
                Role
              </label>
              <select
                value={editRole}
                onChange={(e) => setEditRole(e.target.value as Role)}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
              >
                <option value="owner">{translateRole("owner", lang)}</option>
                <option value="tenant">{translateRole("tenant", lang)}</option>
                <option value="family">{translateRole("family", lang)}</option>
                <option value="chairman">{translateRole("chairman", lang)}</option>
                <option value="secretary">{translateRole("secretary", lang)}</option>
                <option value="treasurer">{translateRole("treasurer", lang)}</option>
                <option value="committee">{translateRole("committee", lang)}</option>
                <option value="manager">{translateRole("manager", lang)}</option>
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="min-h-[44px] rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200 sm:min-h-0"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[44px] rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 sm:min-h-0"
              >
                Save Changes
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
