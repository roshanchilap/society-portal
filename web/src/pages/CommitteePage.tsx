import { BookUser, Building2, Download, FileBadge2, History, LifeBuoy, MapPin, MessageCircle, Pencil, Phone, Plus, Printer, QrCode, Shield, UserMinus, Users, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";
import { apiRequest } from "../api/client";
import ConfirmModal from "../components/ConfirmModal";
import LetterheadSettingsModal from "../components/LetterheadSettingsModal";
import Modal from "../components/Modal";
import { Pagination, type PaginationMeta } from "../components/Pagination";
import ProtectedImage from "../components/ProtectedImage";
import SupportChatModal from "../components/SupportChatModal";
import { EmptyState, inputCls, labelCls, LoadingCards, PageHeader, StatusBadge } from "../components/ui";
import MembersPage from "./MembersPage";
import { formatAuditLog } from "../lib/auditFormat";
import { downloadCsv } from "../lib/csvExport";
import { formatDateTime } from "../lib/format";
import { digitsOnly10, normalizeIndianMobile } from "../lib/phone";
import { useScrollLock } from "../lib/useScrollLock";
import { COMMITTEE_ROLES, useAuthStore, type BankDetails, type Role } from "../store/authStore";
import { translateRole, useLangStore, useT } from "../store/langStore";
import { toast } from "../store/toastStore";

interface CommitteeMember {
  id: string;
  role: string;
  name: string;
  mobile: string;
  avatarKey?: string | null;
  flatNo: string | null;
}

interface FlatOption {
  id: string;
  flatNo: string;
}

interface SocietyInfo {
  id: string;
  slug: string;
  name: string;
  address: string;
  city: string;
  registrationNo: string | null;
  upiId: string | null;
  bankDetails?: BankDetails | null;
}

interface SupportTicket {
  id: string;
  subject: string;
  message: string;
  priority: string;
  status: string;
  adminReply: string | null;
  repliedAt: string | null;
  createdAt: string;
}

const OFFICE_BEARER_ROLES: readonly Role[] = ["chairman"];

export default function CommitteePage() {
  const role = useAuthStore((s) => s.role);
  const t = useT();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab: "committee" | "members" =
    searchParams.get("tab") === "members" ? "members" : "committee";
  function setActiveTab(tab: "committee" | "members") {
    if (tab === "members") {
      setSearchParams({ tab: "members" }, { replace: true });
    } else {
      setSearchParams({}, { replace: true });
    }
  }
  const isCommittee = role ? COMMITTEE_ROLES.includes(role) : false;
  const canEditSociety = role ? OFFICE_BEARER_ROLES.includes(role) : false;

  const [societyInfo, setSocietyInfo] = useState<SocietyInfo | null>(null);
  const [showEditSociety, setShowEditSociety] = useState(false);
  const [showLetterhead, setShowLetterhead] = useState(false);
  const [sName, setSName] = useState("");
  const [sRegNo, setSRegNo] = useState("");
  const [sAddress, setSAddress] = useState("");
  const [sCity, setSCity] = useState("");
  const [sUpiId, setSUpiId] = useState("");
  const [sAccountName, setSAccountName] = useState("");
  const [sBankName, setSBankName] = useState("");
  const [sAccountNo, setSAccountNo] = useState("");
  const [sIfsc, setSIfsc] = useState("");

  const [members, setMembers] = useState<CommitteeMember[]>([]);
  const [allMembers, setAllMembers] = useState<CommitteeMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [flats, setFlats] = useState<FlatOption[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [addMode, setAddMode] = useState<"promote" | "new">("promote");
  const [selectedMemberId, setSelectedMemberId] = useState("");

  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [newRole, setNewRole] = useState("committee");
  const [flatId, setFlatId] = useState("");
  const [stepDownTarget, setStepDownTarget] = useState<CommitteeMember | null>(null);

  const [showSupport, setShowSupport] = useState(false);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [supSubject, setSupSubject] = useState("");
  const [supMessage, setSupMessage] = useState("");
  const [supPriority, setSupPriority] = useState<"normal" | "urgent">("normal");
  const [activeSupportId, setActiveSupportId] = useState<string | null>(null);

  const [showAudit, setShowAudit] = useState(false);
  const [auditLogs, setAuditLogs] = useState<
    Array<{
      id: string;
      action: string;
      entity: string;
      entityId: string;
      diffJson: string | null;
      createdAt: string;
      actorName: string;
      actorRole?: string | null;
    }>
  >([]);
  const [auditPage, setAuditPage] = useState(1);
  const [auditPagination, setAuditPagination] = useState<PaginationMeta | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditPrintLogs, setAuditPrintLogs] = useState<typeof auditLogs | null>(null);
  useScrollLock(Boolean(auditPrintLogs));
  useEffect(() => {
    if (!auditPrintLogs) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAuditPrintLogs(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [auditPrintLogs]);

  async function loadAuditPage(targetPage: number) {
    setAuditLoading(true);
    try {
      const res = await apiRequest<{ logs: typeof auditLogs; pagination?: PaginationMeta }>(
        `/directory/audit-log?page=${targetPage}&limit=25`,
      );
      setAuditLogs(res.logs);
      setAuditPagination(res.pagination ?? null);
      setAuditPage(targetPage);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    } finally {
      setAuditLoading(false);
    }
  }

  async function openAuditLog() {
    setShowAudit(true);
    await loadAuditPage(1);
  }

  async function loadCommittee() {
    const [cRes, sRes] = await Promise.all([
      apiRequest<{ committee: CommitteeMember[] }>("/directory/committee"),
      apiRequest<{ society: SocietyInfo }>("/directory/society"),
    ]);
    setMembers(cRes.committee);
    setSocietyInfo(sRes.society);
    setLoading(false);
    if (isCommittee) {
      apiRequest<{ tickets: SupportTicket[] }>("/directory/support")
        .then((r) => setTickets(r.tickets))
        .catch(() => {});
    }
    if (canEditSociety) {
      apiRequest<{ members: CommitteeMember[] }>("/directory/members?limit=200")
        .then((r) => setAllMembers(r.members))
        .catch(() => {});
    }
  }

  async function handleExportAuditCsv() {
    try {
      const res = await apiRequest<{ logs: typeof auditLogs }>("/directory/audit-log?page=1&limit=200");
      const lang = useLangStore.getState().lang;
      const rows = [
        ["Timestamp", "Action", "Summary", "Actor", "Role"],
        ...res.logs.map((log) => {
          const f = formatAuditLog(log, lang);
          return [
            formatDateTime(log.createdAt, lang),
            f.title,
            f.summary,
            log.actorName,
            log.actorRole ? translateRole(log.actorRole, lang) : "",
          ];
        }),
      ];
      downloadCsv("society-audit-log.csv", rows);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleOpenAuditPdf() {
    try {
      const res = await apiRequest<{ logs: typeof auditLogs }>("/directory/audit-log?page=1&limit=200");
      setAuditPrintLogs(res.logs);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleSendSupport(e: FormEvent) {
    e.preventDefault();
    try {
      await apiRequest("/directory/support", {
        method: "POST",
        body: JSON.stringify({
          subject: supSubject,
          message: supMessage,
          priority: supPriority,
        }),
      });
      toast.success(t("committee.toastTicketSent"));
      setSupSubject("");
      setSupMessage("");
      setSupPriority("normal");
      const res = await apiRequest<{ tickets: SupportTicket[] }>("/directory/support");
      setTickets(res.tickets);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  function openEditSociety() {
    if (!societyInfo) return;
    setSName(societyInfo.name || "");
    setSRegNo(societyInfo.registrationNo || "");
    setSAddress(societyInfo.address || "");
    setSCity(societyInfo.city || "");
    setSUpiId(societyInfo.upiId || "");
    setSAccountName(societyInfo.bankDetails?.accountName || "");
    setSBankName(societyInfo.bankDetails?.bankName || "");
    setSAccountNo(societyInfo.bankDetails?.accountNo || "");
    setSIfsc(societyInfo.bankDetails?.ifsc || "");
    setShowEditSociety(true);
  }

  async function handleSaveSociety(e: FormEvent) {
    e.preventDefault();
    try {
      const res = await apiRequest<{ society: SocietyInfo }>("/directory/society", {
        method: "PATCH",
        body: JSON.stringify({
          name: sName,
          registrationNo: sRegNo,
          address: sAddress,
          city: sCity,
          upiId: sUpiId,
          bankDetails: {
            accountName: sAccountName,
            bankName: sBankName,
            accountNo: sAccountNo,
            ifsc: sIfsc,
          },
        }),
      });
      setSocietyInfo(res.society);
      setShowEditSociety(false);
      toast.success(t("committee.toastSocietyUpdated"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  useEffect(() => {
    loadCommittee().catch((err) => {
      setLoading(false);
      toast.error(err.message);
    });
    if (isCommittee) {
      apiRequest<{ flats: FlatOption[] }>("/flats")
        .then((r) => setFlats(r.flats))
        .catch(() => {});
    }
  }, [isCommittee]);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    try {
      if (addMode === "promote") {
        if (!selectedMemberId) {
          toast.error(t("error.BAD_REQUEST"));
          return;
        }
        await apiRequest(`/directory/committee/${selectedMemberId}`, {
          method: "PATCH",
          body: JSON.stringify({ role: newRole }),
        });
        toast.success(t("committee.toastPromoted"));
        setSelectedMemberId("");
      } else {
        const normalized = normalizeIndianMobile(mobile);
        if (!normalized) {
          toast.error(t("login.invalidMobile"));
          return;
        }
        const res = await apiRequest<{ tempPassword?: string | null }>("/directory/committee", {
          method: "POST",
          body: JSON.stringify({
            name,
            mobile: normalized,
            role: newRole,
            flatId: flatId || null,
          }),
        });
        toast.success(
          res.tempPassword
            ? `${t("committee.toastPromoted")} (${res.tempPassword})`
            : t("committee.toastPromoted"),
        );
        setName("");
        setMobile("");
        setFlatId("");
      }
      setShowAdd(false);
      await loadCommittee();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleRoleChange(memberId: string, nextRole: string) {
    try {
      await apiRequest(`/directory/committee/${memberId}`, {
        method: "PATCH",
        body: JSON.stringify({ role: nextRole }),
      });
      toast.success(
        nextRole === "owner" ? t("committee.toastSteppedDown") : t("committee.toastPromoted"),
      );
      await loadCommittee();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("committee.title")}
        subtitle={
          activeTab === "committee" ? t("committee.publicPhoneNote") : t("members.title")
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl bg-slate-100 p-1 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => setActiveTab("committee")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === "committee"
                ? "bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            {t("nav.committee")}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("members")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === "members"
                ? "bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white"
                : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            }`}
          >
            <BookUser className="h-3.5 w-3.5" />
            {t("nav.members")}
          </button>
        </div>

        {activeTab === "committee" && canEditSociety && (
          <button
            onClick={() => setShowAdd(true)}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700"
          >
            <Plus className="h-4 w-4" />
            {t("committee.addPromote")}
          </button>
        )}
      </div>

      {activeTab === "committee" && societyInfo && (
        <div className="rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400">
                <Building2 className="h-5 w-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-bold text-slate-900 dark:text-white">
                    {societyInfo.name}
                  </h2>
                  {societyInfo.registrationNo && (
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      Reg: {societyInfo.registrationNo}
                    </span>
                  )}
                </div>
                {(societyInfo.address || societyInfo.city) && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                    <MapPin className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {[societyInfo.address, societyInfo.city].filter(Boolean).join(", ")}
                    </span>
                  </p>
                )}
                {societyInfo.upiId && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                    <QrCode className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Society UPI:{" "}
                      <code className="break-all font-mono font-semibold text-slate-700 dark:text-slate-200">
                        {societyInfo.upiId}
                      </code>
                    </span>
                  </p>
                )}
                {societyInfo.bankDetails &&
                  (societyInfo.bankDetails.accountNo || societyInfo.bankDetails.bankName) && (
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                      <Building2 className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {societyInfo.bankDetails.bankName && `${societyInfo.bankDetails.bankName} · `}
                        {societyInfo.bankDetails.accountNo && (
                          <code className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                            A/C {societyInfo.bankDetails.accountNo}
                          </code>
                        )}
                        {societyInfo.bankDetails.ifsc && (
                          <>
                            {" · "}
                            <code className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                              IFSC {societyInfo.bankDetails.ifsc}
                            </code>
                          </>
                        )}
                      </span>
                    </p>
                  )}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {isCommittee && (
                <>
                  <button
                    onClick={openAuditLog}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700"
                  >
                    <History className="h-3.5 w-3.5" />
                    {t("committee.auditLog")}
                  </button>
                  <button
                    onClick={() => setShowSupport(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700"
                  >
                    <LifeBuoy className="h-3.5 w-3.5" />
                    {t("committee.support")}
                  </button>
                </>
              )}
              {(role === "chairman" || role === "secretary") && (
                <button
                  onClick={() => setShowLetterhead(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700"
                >
                  <FileBadge2 className="h-3.5 w-3.5" />
                  Letterhead Settings
                </button>
              )}
              {canEditSociety && (
                <button
                  onClick={openEditSociety}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  {t("committee.editSociety")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <LetterheadSettingsModal
        open={(role === "chairman" || role === "secretary") && showLetterhead}
        onClose={() => setShowLetterhead(false)}
      />

      <Modal
        open={isCommittee && showAudit}
        onClose={() => setShowAudit(false)}
        title="Society Audit Log"
        subtitle="Recent billing, payment, expense, notice, complaint, and security actions"
        maxWidth="max-w-xl"
      >
        <div className="mb-3 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={handleExportAuditCsv}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={handleOpenAuditPdf}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <Printer className="h-3.5 w-3.5" />
            Print / PDF
          </button>
        </div>
        {auditLoading ? (
          <LoadingCards count={1} />
        ) : auditLogs.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No audit events recorded yet.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
            {auditLogs.map((log) => {
              const formatted = formatAuditLog(log, useLangStore.getState().lang);
              return (
                <div key={log.id} className="space-y-0.5 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {formatted.title}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {formatDateTime(log.createdAt, useLangStore.getState().lang)}
                    </span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">{formatted.summary}</p>
                  <p className="text-[11px] text-slate-400">
                    <span className="font-medium text-slate-600 dark:text-slate-300">{log.actorName}</span>
                    {log.actorRole ? ` (${translateRole(log.actorRole, useLangStore.getState().lang)})` : ""}
                  </p>
                </div>
              );
            })}
          </div>
        )}
        <Pagination pagination={auditPagination} onPageChange={loadAuditPage} />
      </Modal>

      <Modal
        open={isCommittee && showSupport}
        onClose={() => setShowSupport(false)}
        title="Platform Support & Plan Upgrades"
        subtitle="Send a request to the platform Superadmin (plan upgrades, technical help)"
      >
        <div className="space-y-5">
          <form onSubmit={handleSendSupport} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className={labelCls}>Subject</label>
                <input
                  required
                  value={supSubject}
                  onChange={(e) => setSupSubject(e.target.value)}
                  placeholder="e.g. Upgrade to Growth plan / Help"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Priority</label>
                <select
                  value={supPriority}
                  onChange={(e) => setSupPriority(e.target.value as "normal" | "urgent")}
                  className={inputCls}
                >
                  <option value="normal">Normal</option>
                  <option value="urgent">Urgent</option>
                </select>
              </div>
            </div>
            <div>
              <label className={labelCls}>Message</label>
              <textarea
                required
                rows={3}
                value={supMessage}
                onChange={(e) => setSupMessage(e.target.value)}
                placeholder="Describe your request..."
                className={inputCls}
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                Send to Superadmin
              </button>
            </div>
          </form>

          {tickets.length > 0 && (
            <div className="space-y-2 border-t border-slate-100 pt-4 dark:border-slate-800">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Your Support Tickets ({tickets.length})
              </h4>
              <div className="space-y-2">
                {tickets.map((tk) => (
                  <div
                    key={tk.id}
                    onClick={() => setActiveSupportId(tk.id)}
                    className="cursor-pointer rounded-xl border-l-4 border-l-indigo-500 bg-slate-50 p-3 text-xs transition hover:bg-slate-100 dark:bg-slate-800/70 dark:hover:bg-slate-800"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {tk.subject}
                      </span>
                      <div className="flex items-center gap-2">
                        <StatusBadge status={tk.status} />
                        <span className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                          <MessageCircle className="h-3 w-3" />
                          Chat
                        </span>
                      </div>
                    </div>
                    <p className="mt-1 line-clamp-2 text-slate-600 dark:text-slate-300">
                      {tk.message}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </Modal>

      <SupportChatModal
        ticketId={activeSupportId}
        mode="society"
        subtitle="Platform Superadmin Support"
        onClose={() => setActiveSupportId(null)}
        onUpdated={loadCommittee}
      />

      <Modal
        open={canEditSociety && showEditSociety}
        onClose={() => setShowEditSociety(false)}
        title="Edit Society Info"
        subtitle="Visible to all residents on the Committee page & receipts"
      >
        <form onSubmit={handleSaveSociety} className="space-y-4">
          <div>
            <label className={labelCls}>Society Name</label>
            <input
              required
              value={sName}
              onChange={(e) => setSName(e.target.value)}
              placeholder="e.g. Sai Pooja Co-Op. Housing Society Ltd."
              className={inputCls}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Registration Number</label>
              <input
                value={sRegNo}
                onChange={(e) => setSRegNo(e.target.value)}
                placeholder="e.g. N.B.O.M./HSG/9632"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Society UPI ID</label>
              <input
                value={sUpiId}
                onChange={(e) => setSUpiId(e.target.value)}
                placeholder="e.g. saipooja@upi"
                className={inputCls}
              />
            </div>
          </div>
          <div>
            <label className={labelCls}>Address</label>
            <input
              value={sAddress}
              onChange={(e) => setSAddress(e.target.value)}
              placeholder="Plot No., Sector, Locality"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>City</label>
            <input
              value={sCity}
              onChange={(e) => setSCity(e.target.value)}
              placeholder="e.g. Navi Mumbai"
              className={inputCls}
            />
          </div>
          <div className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              {t("billing.bankTransferTitle")} (Optional)
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={labelCls}>{t("billing.accountName")}</label>
                <input
                  value={sAccountName}
                  onChange={(e) => setSAccountName(e.target.value)}
                  placeholder="e.g. Sai Pooja CHS Ltd."
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>{t("billing.bankName")}</label>
                <input
                  value={sBankName}
                  onChange={(e) => setSBankName(e.target.value)}
                  placeholder="e.g. State Bank of India"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>{t("billing.accountNo")}</label>
                <input
                  value={sAccountNo}
                  onChange={(e) => setSAccountNo(e.target.value)}
                  placeholder="e.g. 12345678901"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>{t("billing.ifscCode")}</label>
                <input
                  value={sIfsc}
                  onChange={(e) => setSIfsc(e.target.value.toUpperCase())}
                  placeholder="e.g. SBIN0001234"
                  className={inputCls}
                />
              </div>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowEditSociety(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Save Changes
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={canEditSociety && showAdd}
        onClose={() => setShowAdd(false)}
        title="Add / Promote Committee Member"
        subtitle={
          addMode === "promote"
            ? "Select a society member to assign a committee role"
            : "Add a new external person (generates one-time password)"
        }
      >
        <form onSubmit={handleAdd} className="space-y-4">
          {addMode === "promote" ? (
            <div className="space-y-3">
              <div>
                <label className={labelCls}>Select Member</label>
                <select
                  required
                  value={selectedMemberId}
                  onChange={(e) => setSelectedMemberId(e.target.value)}
                  className={inputCls}
                >
                  <option value="">-- Choose a society member --</option>
                  {allMembers
                    .filter((m) => m.role !== "chairman")
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.flatNo ? `${m.flatNo} — ` : ""}
                        {m.name} ({m.mobile}) [{m.role}]
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Committee Role</label>
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value)}
                  className={inputCls}
                >
                  <option value="chairman">Chairman</option>
                  <option value="secretary">Secretary</option>
                  <option value="treasurer">Treasurer</option>
                  <option value="committee">Committee Member</option>
                  <option value="manager">Society Manager</option>
                </select>
              </div>
              <button
                type="button"
                onClick={() => setAddMode("new")}
                className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
              >
                + Add a new external person (not in directory)
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className={labelCls}>Full Name</label>
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Full name"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>10-Digit Mobile</label>
                  <input
                    required
                    inputMode="numeric"
                    maxLength={10}
                    value={mobile}
                    onChange={(e) => setMobile(digitsOnly10(e.target.value))}
                    placeholder="9876543210"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Committee Role</label>
                  <select
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value)}
                    className={inputCls}
                  >
                    <option value="chairman">Chairman</option>
                    <option value="secretary">Secretary</option>
                    <option value="treasurer">Treasurer</option>
                    <option value="committee">Committee Member</option>
                    <option value="manager">Society Manager</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Flat (optional)</label>
                  <select
                    value={flatId}
                    onChange={(e) => setFlatId(e.target.value)}
                    className={inputCls}
                  >
                    <option value="">No specific flat</option>
                    {flats.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.flatNo}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAddMode("promote")}
                className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
              >
                ← Back to existing members dropdown
              </button>
            </div>
          )}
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
              {addMode === "promote" ? "Promote Member" : "Assign Role"}
            </button>
          </div>
        </form>
      </Modal>

      {activeTab === "members" ? (
        <MembersPage embedded />
      ) : loading ? (
        <LoadingCards count={3} />
      ) : members.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No committee members listed"
          description="Active committee office bearers will appear here automatically."
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {members.map((m) => (
            <div
              key={m.id}
              className="flex flex-col justify-between rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800"
            >
              <div className="flex items-start gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400">
                  {m.avatarKey ? (
                    <ProtectedImage
                      fileKey={m.avatarKey}
                      alt={m.name}
                      className="h-full w-full object-cover"
                      zoomable={false}
                    />
                  ) : (
                    <Shield className="h-5 w-5" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="truncate font-semibold text-slate-900 dark:text-white">
                    {m.name}
                  </h3>
                  <div className="mt-1 flex items-center gap-2">
                    <StatusBadge status={m.role} />
                    {m.flatNo && (
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        Flat {m.flatNo}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="mt-4 space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                <a
                  href={`tel:${m.mobile}`}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-800 transition hover:bg-indigo-50 hover:text-indigo-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-300"
                >
                  <Phone className="h-3.5 w-3.5" />
                  Call {m.mobile}
                </a>

                {canEditSociety && (
                  <div className="flex items-center gap-2">
                    <select
                      value={m.role}
                      onChange={(e) => handleRoleChange(m.id, e.target.value)}
                      className="flex-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                    >
                      <option value="chairman">Chairman</option>
                      <option value="secretary">Secretary</option>
                      <option value="treasurer">Treasurer</option>
                      <option value="committee">Committee</option>
                      <option value="manager">Manager</option>
                    </select>
                    <button
                      onClick={() => setStepDownTarget(m)}
                      className="inline-flex items-center gap-1 rounded-xl bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300"
                      title="Step down to resident owner (for committee handover)"
                    >
                      <UserMinus className="h-3.5 w-3.5" />
                      Step Down
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <ConfirmModal
        open={Boolean(stepDownTarget)}
        title="Step Down Committee Member?"
        description={`${stepDownTarget?.name} will step down from ${stepDownTarget?.role} to a regular resident owner.`}
        confirmLabel="Step Down"
        onConfirm={async () => {
          if (!stepDownTarget) return;
          await handleRoleChange(stepDownTarget.id, "owner");
          setStepDownTarget(null);
        }}
        onCancel={() => setStepDownTarget(null)}
      />

      {auditPrintLogs &&
        createPortal(
          <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/60 p-4 print:static print:overflow-visible print:bg-white print:p-[12mm]">
            <div className="mx-auto max-w-4xl rounded-2xl bg-white p-6 text-slate-900 shadow-2xl print:max-w-none print:rounded-none print:p-0 print:shadow-none">
              <div className="no-print mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
                <span className="text-sm font-semibold text-slate-700">
                  Society Audit Log ({auditPrintLogs.length} entries)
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
                    onClick={() => setAuditPrintLogs(null)}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    aria-label="Close audit print view"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="text-center">
                <h1 className="text-lg font-bold uppercase">{societyInfo?.name || "Housing Society"}</h1>
                <p className="text-xs font-semibold">
                  {t("committee.auditLog")} · {formatDateTime(new Date(), useLangStore.getState().lang)}
                </p>
              </div>
              <table className="mt-4 w-full border-collapse border border-black text-xs">
                <thead>
                  <tr className="bg-slate-100">
                    <th className="border border-black px-2 py-1 text-left">Date &amp; Time</th>
                    <th className="border border-black px-2 py-1 text-left">Action</th>
                    <th className="border border-black px-2 py-1 text-left">Details</th>
                    <th className="border border-black px-2 py-1 text-left">By</th>
                  </tr>
                </thead>
                <tbody>
                  {auditPrintLogs.map((log) => {
                    const f = formatAuditLog(log, useLangStore.getState().lang);
                    return (
                      <tr key={log.id}>
                        <td className="whitespace-nowrap border border-black px-2 py-1">
                          {formatDateTime(log.createdAt, useLangStore.getState().lang)}
                        </td>
                        <td className="border border-black px-2 py-1 font-semibold">{f.title}</td>
                        <td className="border border-black px-2 py-1">{f.summary}</td>
                        <td className="border border-black px-2 py-1">
                          {log.actorName}
                          {log.actorRole ? ` (${log.actorRole})` : ""}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
