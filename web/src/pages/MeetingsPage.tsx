import {
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  Lock,
  MapPin,
  MessageCircle,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Users,
  XCircle,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import ConfirmModal from "../components/ConfirmModal";
import Modal from "../components/Modal";
import { Pagination, type PaginationMeta } from "../components/Pagination";
import { EmptyState, inputCls, labelCls, LoadingCards, PageHeader, StatusBadge } from "../components/ui";
import { formatDate, formatDateTime } from "../lib/format";
import { useAuthStore } from "../store/authStore";
import { translateRole, useLangStore, useT } from "../store/langStore";
import { toast } from "../store/toastStore";

interface Meeting {
  id: string;
  title: string;
  meetingType: "agm" | "sgm" | "committee";
  meetingDate: string;
  meetingTime?: string | null;
  location: string;
  status: "scheduled" | "completed" | "cancelled";
  agenda: string;
  minutes: string;
  resolutions: string;
  attendeesCount: number;
  audience: "all" | "committee" | "selected";
  publishMinutesToAll?: boolean;
  minutesOnly?: boolean;
  canRsvp?: boolean;
  canViewResponses?: boolean;
  myRsvp?: "attending" | "not_attending" | null;
  mySeenAt?: string | null;
  inviteeCount?: number;
  inviteeUserIds?: string[];
  responseSummary?: { attending: number; notAttending: number; seen: number };
  createdByName: string;
}

interface MemberOption {
  userId: string;
  name: string;
  role: string;
  flatNo: string | null;
}

interface ResponseRow {
  userId: string;
  name: string;
  role: string;
  flatNo: string | null;
  rsvpStatus: "attending" | "not_attending" | null;
  seenAt: string | null;
}

export default function MeetingsPage() {
  const { role, society } = useAuthStore();
  const lang = useLangStore((s) => s.lang);
  const t = useT();
  const canManageMeetings = role === "chairman" || role === "secretary";
  const [loading, setLoading] = useState(true);

  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [filter, setFilter] = useState<"all" | "agm" | "sgm" | "committee">("all");
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Meeting | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Meeting | null>(null);

  const [title, setTitle] = useState("");
  const [meetingType, setMeetingType] = useState<"agm" | "sgm" | "committee">("agm");
  const [meetingDate, setMeetingDate] = useState(new Date().toISOString().slice(0, 10));
  const [meetingTime, setMeetingTime] = useState("");
  const [location, setLocation] = useState("Society Clubhouse");
  const [status, setStatus] = useState<"scheduled" | "completed" | "cancelled">("scheduled");
  const [attendeesCount, setAttendeesCount] = useState("0");
  const [audience, setAudience] = useState<"all" | "committee" | "selected">("all");
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [publishMinutesToAll, setPublishMinutesToAll] = useState(false);
  const [memberOptions, setMemberOptions] = useState<MemberOption[]>([]);
  const [memberSearch, setMemberSearch] = useState("");
  const [agenda, setAgenda] = useState("");
  const [minutes, setMinutes] = useState("");
  const [resolutions, setResolutions] = useState("");
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [saving, setSaving] = useState(false);

  const [responsesMeeting, setResponsesMeeting] = useState<Meeting | null>(null);
  const [responses, setResponses] = useState<ResponseRow[]>([]);
  const [responseSummary, setResponseSummary] = useState<{
    total: number;
    attending: number;
    notAttending: number;
    seen: number;
  } | null>(null);
  const [responsesLoading, setResponsesLoading] = useState(false);

  const [reopenTarget, setReopenTarget] = useState<Meeting | null>(null);
  const [reopenReason, setReopenReason] = useState("");
  const [reopening, setReopening] = useState(false);
  const [activeMeetingId, setActiveMeetingId] = useState<string | null>(null);
  const activeMeeting = activeMeetingId
    ? meetings.find((item) => item.id === activeMeetingId) ?? null
    : null;

  function formatMeetingTime(hhmm?: string | null): string {
    if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return "";
    const [h, m] = hhmm.split(":").map(Number);
    const dt = new Date(Date.UTC(2026, 0, 1, h, m));
    return dt.toLocaleTimeString(lang === "mr" ? "mr-IN" : "en-IN", {
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZone: "UTC",
    });
  }

  async function loadMeetings(targetPage = page) {
    const res = await apiRequest<{ meetings: Meeting[]; pagination?: PaginationMeta }>(
      `/meetings?page=${targetPage}&limit=15`,
    );
    setMeetings(res.meetings);
    setPagination(res.pagination ?? null);
    setLoading(false);
  }

  async function ensureMemberOptions() {
    if (!canManageMeetings || memberOptions.length > 0) return;
    try {
      const res = await apiRequest<{ members: MemberOption[] }>("/meetings/members");
      setMemberOptions(res.members);
    } catch {
      // handled gracefully when opening selector
    }
  }

  useEffect(() => {
    loadMeetings(page).catch((err) => {
      setLoading(false);
      toast.error(err.message);
    });
  }, [page]);

  function openCreate() {
    setEditing(null);
    setTitle("");
    setMeetingType("agm");
    setAudience("all");
    setSelectedUserIds([]);
    setPublishMinutesToAll(false);
    setMemberSearch("");
    setMeetingDate(new Date().toISOString().slice(0, 10));
    setMeetingTime("");
    setLocation("Society Clubhouse");
    setStatus("scheduled");
    setAttendeesCount("0");
    setAgenda("");
    setMinutes("");
    setResolutions("");
    void ensureMemberOptions();
    setShowModal(true);
  }

  function openEdit(m: Meeting) {
    setEditing(m);
    setTitle(m.title);
    setMeetingType(m.meetingType);
    setAudience(m.audience || "all");
    setSelectedUserIds(m.inviteeUserIds ?? []);
    setPublishMinutesToAll(Boolean(m.publishMinutesToAll));
    setMemberSearch("");
    setMeetingDate(m.meetingDate);
    setMeetingTime(m.meetingTime || "");
    setLocation(m.location);
    setStatus(m.status);
    setAttendeesCount(String(m.attendeesCount ?? 0));
    setAgenda(m.agenda);
    setMinutes(m.minutes);
    setResolutions(m.resolutions);
    void ensureMemberOptions();
    setShowModal(true);
  }

  function toggleMember(userId: string) {
    setSelectedUserIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId],
    );
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (audience === "selected" && selectedUserIds.length === 0) {
      toast.error(t("meetings.selectMembersError"));
      return;
    }
    setSaving(true);
    try {
      const payload = {
        title,
        meetingType,
        meetingDate,
        meetingTime: meetingTime.trim() || null,
        location,
        status,
        attendeesCount: status === "completed" ? Number(attendeesCount || 0) : 0,
        audience,
        ...(audience === "selected" ? { inviteeUserIds: selectedUserIds } : {}),
        ...(editing || audience !== "all" ? { publishMinutesToAll: audience !== "all" && publishMinutesToAll } : {}),
        agenda,
        minutes,
        resolutions,
      };
      if (editing) {
        await apiRequest(`/meetings/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        toast.success(t("meetings.toastUpdated"));
      } else {
        await apiRequest("/meetings", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        toast.success(t("meetings.toastCreated"));
      }
      setShowModal(false);
      await loadMeetings();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    } finally {
      setSaving(false);
    }
  }

  async function handleRsvp(m: Meeting, rsvpStatus: "attending" | "not_attending") {
    try {
      const res = await apiRequest<{ rsvpStatus: "attending" | "not_attending"; seenAt: string }>(
        `/meetings/${m.id}/rsvp`,
        {
          method: "POST",
          body: JSON.stringify({ rsvpStatus }),
        },
      );
      setMeetings((prev) =>
        prev.map((item) => {
          if (item.id !== m.id) return item;
          const prevSum = item.responseSummary ?? { attending: 0, notAttending: 0, seen: 0 };
          const nextSum = { ...prevSum };
          if (!item.mySeenAt) nextSum.seen += 1;
          if (item.myRsvp !== res.rsvpStatus) {
            if (item.myRsvp === "attending") nextSum.attending = Math.max(0, nextSum.attending - 1);
            if (item.myRsvp === "not_attending") nextSum.notAttending = Math.max(0, nextSum.notAttending - 1);
            if (res.rsvpStatus === "attending") nextSum.attending += 1;
            if (res.rsvpStatus === "not_attending") nextSum.notAttending += 1;
          }
          return {
            ...item,
            myRsvp: res.rsvpStatus,
            mySeenAt: res.seenAt,
            ...(item.responseSummary ? { responseSummary: nextSum } : {}),
          };
        }),
      );
      toast.success(t("meetings.toastRsvpSaved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleMarkSeen(m: Meeting) {
    try {
      const res = await apiRequest<{ seenAt: string }>(`/meetings/${m.id}/seen`, {
        method: "POST",
      });
      setMeetings((prev) =>
        prev.map((item) => {
          if (item.id !== m.id) return item;
          const prevSum = item.responseSummary ?? { attending: 0, notAttending: 0, seen: 0 };
          const nextSum = !item.mySeenAt ? { ...prevSum, seen: prevSum.seen + 1 } : prevSum;
          return {
            ...item,
            mySeenAt: res.seenAt,
            ...(item.responseSummary ? { responseSummary: nextSum } : {}),
          };
        }),
      );
      toast.success(t("meetings.toastSeenSaved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  async function handleConfirmReopen(e: FormEvent) {
    e.preventDefault();
    if (!reopenTarget || reopening || !reopenReason.trim()) return;
    setReopening(true);
    try {
      await apiRequest(`/meetings/${reopenTarget.id}/reopen`, {
        method: "POST",
        body: JSON.stringify({ reason: reopenReason.trim() }),
      });
      toast.success(t("meetings.toastReopened"));
      setReopenTarget(null);
      setReopenReason("");
      await loadMeetings();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    } finally {
      setReopening(false);
    }
  }

  async function openResponses(m: Meeting) {
    setResponsesMeeting(m);
    setResponses([]);
    setResponseSummary(null);
    setResponsesLoading(true);
    try {
      const res = await apiRequest<{
        responses: ResponseRow[];
        summary: { total: number; attending: number; notAttending: number; seen: number };
      }>(`/meetings/${m.id}/responses`);
      setResponses(res.responses);
      setResponseSummary(res.summary);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    } finally {
      setResponsesLoading(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    try {
      await apiRequest(`/meetings/${deleteTarget.id}`, { method: "DELETE" });
      toast.success(t("meetings.toastDeleted"));
      if (activeMeetingId === deleteTarget.id) setActiveMeetingId(null);
      setDeleteTarget(null);
      await loadMeetings();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    }
  }

  function shareMeetingWhatsApp(m: Meeting) {
    const lines = [
      `*${society?.name || "Society"} — ${m.meetingType.toUpperCase()} Meeting*`,
      `*${m.title}*`,
      `Date: ${formatDate(m.meetingDate, lang)}${m.meetingTime ? ` ${formatMeetingTime(m.meetingTime)}` : ""}${m.location ? ` | Venue: ${m.location}` : ""}`,
      m.agenda ? `\n*Agenda:*\n${m.agenda}` : "",
      m.resolutions ? `\n*Resolutions:*\n${m.resolutions}` : "",
    ].filter(Boolean);
    window.open(
      `https://wa.me/?text=${encodeURIComponent(lines.join("\n"))}`,
      "_blank",
      "noopener,noreferrer",
    );
  }

  const filtered =
    filter === "all" ? meetings : meetings.filter((m) => m.meetingType === filter);

  const filteredMembers = memberOptions.filter((m) => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      m.name.toLowerCase().includes(q) ||
      (m.flatNo || "").toLowerCase().includes(q) ||
      m.role.toLowerCase().includes(q)
    );
  });

  function renderAudienceBadge(m: Meeting) {
    if (m.minutesOnly) {
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          <FileText className="h-3 w-3" />
          {t("meetings.minutesOnlyBadge")}
        </span>
      );
    }
    if (m.audience === "committee") {
      if (m.meetingType === "committee") return null;
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
          <Lock className="h-3 w-3" />
          {t("meetings.audienceCommittee")}
        </span>
      );
    }
    if (m.audience === "selected") {
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">
          <Users className="h-3 w-3" />
          {t("meetings.audienceSelected")}
          {m.inviteeCount ? ` (${m.inviteeCount})` : ""}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
        <Users className="h-3 w-3" />
        {t("meetings.audienceAll")}
      </span>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("meetings.title")}
        subtitle={t("meetings.subtitle")}
        action={
          canManageMeetings && (
            <button
              onClick={openCreate}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              {t("meetings.schedule")}
            </button>
          )
        }
      />

      <div className="flex flex-wrap gap-2">
        {(
          [
            ["all", "All"],
            ["agm", "AGM"],
            ["sgm", "SGM"],
            ["committee", "Committee"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setFilter(key)}
            className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
              filter === key
                ? "bg-slate-900 text-white dark:bg-indigo-600"
                : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {loading ? (
        <LoadingCards count={2} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={FileText}
          title="No meetings recorded"
          description="Committee members can schedule AGM/SGM meetings and record official minutes & resolutions."
        />
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {filtered.map((m) => (
              <article
                key={m.id}
                role="button"
                tabIndex={0}
                onClick={() => setActiveMeetingId(m.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setActiveMeetingId(m.id);
                  }
                }}
                className={`group flex h-full cursor-pointer flex-col justify-between gap-3 overflow-hidden rounded-2xl border-l-4 bg-white p-4 text-left shadow-xs ring-1 ring-slate-200/80 transition hover:-translate-y-0.5 hover:shadow-md hover:ring-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 dark:bg-slate-900 dark:ring-slate-800 dark:hover:ring-slate-700 ${
                  m.meetingType === "committee" && m.audience === "committee"
                    ? "border-l-amber-400"
                    : "border-l-indigo-500"
                }`}
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                          m.meetingType === "committee" && m.audience === "committee"
                            ? "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"
                            : "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
                        }`}
                      >
                        {m.meetingType === "committee" && m.audience === "committee" && (
                          <Lock className="h-2.5 w-2.5" />
                        )}
                        {m.meetingType}
                      </span>
                      {renderAudienceBadge(m)}
                    </div>
                    <StatusBadge status={m.status} />
                  </div>

                  <h3 className="line-clamp-2 wrap-break-word text-[15px] font-bold leading-snug text-slate-900 dark:text-white">
                    {m.title}
                  </h3>

                  <div className="space-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                      <span className="inline-flex items-center gap-1 font-medium text-slate-600 dark:text-slate-300">
                        <Calendar className="h-3.5 w-3.5 text-slate-400" />
                        {formatDate(m.meetingDate, lang)}
                      </span>
                      {m.meetingTime && (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3.5 w-3.5 text-slate-400" />
                          {formatMeetingTime(m.meetingTime)}
                        </span>
                      )}
                    </div>
                    {m.location && !m.minutesOnly && (
                      <div className="flex min-w-0 items-center gap-1">
                        <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <span className="truncate">{m.location}</span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-[11px] dark:border-slate-800">
                  <div className="flex flex-wrap items-center gap-1.5 text-slate-500 dark:text-slate-400">
                    {m.status === "completed" && m.attendeesCount > 0 && (
                      <span className="inline-flex items-center gap-1 font-medium" title="Attended">
                        <Users className="h-3 w-3" />
                        {m.attendeesCount}
                      </span>
                    )}
                    {m.canViewResponses && m.responseSummary && (
                      <span
                        className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                        title={`${m.responseSummary.attending} attending · ${m.responseSummary.seen}/${(m.responseSummary as { total?: number }).total ?? m.inviteeCount ?? m.responseSummary.seen} seen`}
                      >
                        <Eye className="h-3 w-3" />
                        {m.responseSummary.seen}
                        {(m.responseSummary as { total?: number }).total || m.inviteeCount
                          ? `/${(m.responseSummary as { total?: number }).total ?? m.inviteeCount}`
                          : ""}
                        {m.responseSummary.attending > 0 && (
                          <span className="text-emerald-600 dark:text-emerald-400">
                            · ✓{m.responseSummary.attending}
                          </span>
                        )}
                      </span>
                    )}
                    {m.minutes && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {t("meetings.hasMom")}
                      </span>
                    )}
                    {m.resolutions && (
                      <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-medium text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                        {t("meetings.hasResolutions")}
                      </span>
                    )}
                  </div>
                  <span className="font-semibold text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-indigo-600 dark:group-hover:text-indigo-400">
                    {t("meetings.viewDetails")} →
                  </span>
                </div>
              </article>
            ))}
          </div>
          <Pagination pagination={pagination} onPageChange={setPage} />
        </>
      )}

      <Modal
        open={Boolean(activeMeeting)}
        onClose={() => setActiveMeetingId(null)}
        title={activeMeeting?.title || ""}
        subtitle={
          activeMeeting
            ? [
                formatDate(activeMeeting.meetingDate, lang),
                activeMeeting.meetingTime ? formatMeetingTime(activeMeeting.meetingTime) : "",
                !activeMeeting.minutesOnly ? activeMeeting.location : "",
              ]
                .filter(Boolean)
                .join(" · ")
            : ""
        }
        maxWidth="max-w-xl"
      >
        {activeMeeting && (
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                    activeMeeting.meetingType === "committee" && activeMeeting.audience === "committee"
                      ? "bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"
                      : "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300"
                  }`}
                >
                  {activeMeeting.meetingType === "committee" && activeMeeting.audience === "committee" && (
                    <Lock className="h-3 w-3" />
                  )}
                  {activeMeeting.meetingType}
                </span>
                <StatusBadge status={activeMeeting.status} />
                {renderAudienceBadge(activeMeeting)}
                {activeMeeting.status === "completed" && activeMeeting.attendeesCount > 0 && (
                  <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
                    <Users className="h-3.5 w-3.5" />
                    {activeMeeting.attendeesCount} attended
                  </span>
                )}
              </div>
            </div>

            {activeMeeting.status === "scheduled" && activeMeeting.canRsvp && !activeMeeting.minutesOnly && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/60">
                <button
                  type="button"
                  onClick={() => handleRsvp(activeMeeting, "attending")}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                    activeMeeting.myRsvp === "attending"
                      ? "bg-emerald-600 text-white"
                      : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300"
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {t("meetings.attending")}
                </button>
                <button
                  type="button"
                  onClick={() => handleRsvp(activeMeeting, "not_attending")}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                    activeMeeting.myRsvp === "not_attending"
                      ? "bg-rose-600 text-white"
                      : "bg-rose-50 text-rose-700 hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300"
                  }`}
                >
                  <XCircle className="h-3.5 w-3.5" />
                  {t("meetings.notAttending")}
                </button>
                {activeMeeting.mySeenAt ? (
                  <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                    {t("meetings.seen")}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleMarkSeen(activeMeeting)}
                    className="inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    {t("meetings.markSeen")}
                  </button>
                )}
              </div>
            )}

            {activeMeeting.agenda && !activeMeeting.minutesOnly && (
              <div className="rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/70">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Agenda
                </p>
                <p className="mt-1 whitespace-pre-wrap text-slate-700 dark:text-slate-200">
                  {activeMeeting.agenda}
                </p>
              </div>
            )}

            {activeMeeting.minutes && (
              <div className="rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/70">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Minutes (MoM)
                </p>
                <p className="mt-1 whitespace-pre-wrap text-slate-700 dark:text-slate-200">
                  {activeMeeting.minutes}
                </p>
              </div>
            )}

            {activeMeeting.resolutions && (
              <div className="rounded-r-xl border-l-2 border-indigo-500 bg-indigo-50/60 p-3 text-xs dark:bg-indigo-500/10">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">
                  Passed Resolutions
                </p>
                <p className="mt-1 whitespace-pre-wrap text-indigo-950 dark:text-indigo-100">
                  {activeMeeting.resolutions}
                </p>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
              {activeMeeting.canViewResponses && (
                <button
                  type="button"
                  onClick={() => openResponses(activeMeeting)}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
                >
                  <Eye className="h-3.5 w-3.5" />
                  {t("meetings.responsesBtn")}
                  {activeMeeting.responseSummary
                    ? ` (${activeMeeting.responseSummary.attending}/${activeMeeting.responseSummary.seen})`
                    : ""}
                </button>
              )}
              {!activeMeeting.minutesOnly && (
                <button
                  type="button"
                  onClick={() => shareMeetingWhatsApp(activeMeeting)}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300"
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                  {t("common.share")}
                </button>
              )}
              {canManageMeetings && !activeMeeting.minutesOnly && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const target = activeMeeting;
                      setActiveMeetingId(null);
                      openEdit(target);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-500/15 dark:text-indigo-300"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    {t("common.edit")}
                  </button>
                  {activeMeeting.status === "completed" ? (
                    <button
                      type="button"
                      onClick={() => {
                        setReopenReason("");
                        setReopenTarget(activeMeeting);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-700 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t("meetings.reopen")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(activeMeeting)}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t("common.delete")}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={showModal}
        onClose={() => setShowModal(false)}
        title={editing ? "Update Meeting & Minutes" : "Schedule / Log Meeting"}
        subtitle="Record agenda, attendance, minutes, and passed resolutions"
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label className={labelCls}>Meeting Title</label>
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Annual General Meeting 2026"
              className={inputCls}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Type</label>
              <select
                value={meetingType}
                onChange={(e) => {
                  const nextType = e.target.value as "agm" | "sgm" | "committee";
                  setMeetingType(nextType);
                  if (!editing) {
                    setAudience(nextType === "committee" ? "committee" : "all");
                  }
                }}
                className={inputCls}
              >
                <option value="agm">AGM (Annual General Meeting)</option>
                <option value="sgm">SGM (Special General Meeting)</option>
                <option value="committee">Managing Committee</option>
              </select>
            </div>
            <div>
              <label className={labelCls}>Date</label>
              <input
                required
                type="date"
                value={meetingDate}
                onChange={(e) => setMeetingDate(e.target.value)}
                className={inputCls}
              />
            </div>
            <div className="sm:col-span-2">
              <div className="flex items-center justify-between gap-2">
                <label className={labelCls}>{t("meetings.time")}</label>
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      ["10:00", "10 AM"],
                      ["11:00", "11 AM"],
                      ["18:00", "6 PM"],
                      ["20:00", "8 PM"],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setMeetingTime(val)}
                      className={`rounded-md px-2 py-0.5 text-[10px] font-semibold transition ${
                        meetingTime === val
                          ? "bg-indigo-600 text-white"
                          : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              {(() => {
                const match = /^(\d{2}):(\d{2})$/.exec(meetingTime);
                const h24 = match ? Number(match[1]) : null;
                const mm = match ? match[2] : "00";
                const isPm = h24 !== null ? h24 >= 12 : true;
                const h12 = h24 === null ? "" : String(h24 % 12 === 0 ? 12 : h24 % 12);
                const baseMins = ["00", "05", "10", "15", "20", "25", "30", "35", "40", "45", "50", "55"];
                const mins = match && !baseMins.includes(mm) ? [...baseMins, mm].sort() : baseMins;
                const applyTime = (nextH12: string, nextMm: string, nextPm: boolean) => {
                  if (!nextH12) {
                    setMeetingTime("");
                    return;
                  }
                  const rawH = Number(nextH12) % 12;
                  const computed24 = nextPm ? rawH + 12 : rawH;
                  setMeetingTime(`${String(computed24).padStart(2, "0")}:${nextMm}`);
                };
                return (
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <select
                      value={h12}
                      onChange={(e) => applyTime(e.target.value, mm, isPm)}
                      aria-label="Hour"
                      className="w-20 rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    >
                      <option value="">--</option>
                      {Array.from({ length: 12 }, (_, i) => String(i + 1)).map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                    <span className="font-bold text-slate-400">:</span>
                    <select
                      value={h12 ? mm : "00"}
                      disabled={!h12}
                      onChange={(e) => applyTime(h12, e.target.value, isPm)}
                      aria-label="Minute"
                      className="w-20 rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                    >
                      {mins.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                    <div className="inline-flex overflow-hidden rounded-xl border border-slate-300 dark:border-slate-700">
                      <button
                        type="button"
                        disabled={!h12}
                        onClick={() => applyTime(h12, mm, false)}
                        className={`px-3 py-2 text-xs font-semibold transition disabled:opacity-50 ${
                          h12 && !isPm
                            ? "bg-indigo-600 text-white"
                            : "bg-white text-slate-600 hover:bg-slate-100 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        AM
                      </button>
                      <button
                        type="button"
                        disabled={!h12}
                        onClick={() => applyTime(h12, mm, true)}
                        className={`border-l border-slate-300 px-3 py-2 text-xs font-semibold transition disabled:opacity-50 dark:border-slate-700 ${
                          h12 && isPm
                            ? "bg-indigo-600 text-white"
                            : "bg-white text-slate-600 hover:bg-slate-100 dark:bg-slate-800 dark:text-slate-300"
                        }`}
                      >
                        PM
                      </button>
                    </div>
                    {h12 && (
                      <button
                        type="button"
                        onClick={() => setMeetingTime("")}
                        className="rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                );
              })()}
            </div>
            <div>
              <label className={labelCls}>Location / Venue</label>
              <input
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Society Clubhouse"
                className={inputCls}
              />
            </div>
            <div className={status === "completed" ? "grid grid-cols-2 gap-2" : ""}>
              <div>
                <label className={labelCls}>Status</label>
                <select
                  value={status}
                  disabled={editing?.status === "completed"}
                  onChange={(e) => {
                    const nextStatus = e.target.value as "scheduled" | "completed" | "cancelled";
                    setStatus(nextStatus);
                    if (nextStatus !== "completed") {
                      setAttendeesCount("0");
                      setPublishMinutesToAll(false);
                    }
                  }}
                  className={`${inputCls} disabled:opacity-60`}
                >
                  <option value="scheduled">Scheduled</option>
                  <option value="completed">Completed</option>
                  <option value="cancelled">Cancelled</option>
                </select>
                {editing?.status === "completed" && (
                  <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                    Use the Reopen button on the card to revert a completed meeting.
                  </p>
                )}
              </div>
              {status === "completed" && (
                <div>
                  <label className={labelCls}>Attendees</label>
                  <input
                    type="number"
                    min={0}
                    value={attendeesCount}
                    onChange={(e) => setAttendeesCount(e.target.value)}
                    className={inputCls}
                  />
                </div>
              )}
            </div>
          </div>

          <div className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <div>
              <label className={labelCls}>{t("meetings.audience")}</label>
              <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(
                  [
                    ["all", t("meetings.audienceAll")],
                    ["committee", t("meetings.audienceCommittee")],
                    ["selected", t("meetings.audienceSelected")],
                  ] as const
                ).map(([val, label]) => (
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
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {audience === "selected" && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
                    <input
                      value={memberSearch}
                      onChange={(e) => setMemberSearch(e.target.value)}
                      placeholder={t("meetings.searchMembers")}
                      className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                    />
                  </div>
                  <span className="shrink-0 font-semibold text-indigo-600 dark:text-indigo-400">
                    {t("meetings.selectedCount", { count: selectedUserIds.length })}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Tenants cannot open meetings and are excluded from this picker.
                </p>
                <div className="max-h-48 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100 dark:border-slate-700 dark:divide-slate-800">
                  {filteredMembers.map((mem) => (
                    <label
                      key={mem.userId}
                      className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/60"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedUserIds.includes(mem.userId)}
                          onChange={() => toggleMember(mem.userId)}
                          className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                          {mem.name}
                        </span>
                      </span>
                      <span className="shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
                        {mem.flatNo ? `${t("common.flat")} ${mem.flatNo}` : translateRole(mem.role, lang)}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {audience !== "all" && (
              <label
                className={`flex items-start gap-2 rounded-lg bg-slate-50 p-2.5 text-xs dark:bg-slate-800/60 ${
                  status === "completed" && minutes.trim() ? "cursor-pointer" : "cursor-not-allowed opacity-60"
                }`}
              >
                <input
                  type="checkbox"
                  disabled={status !== "completed" || !minutes.trim()}
                  checked={status === "completed" && Boolean(minutes.trim()) && publishMinutesToAll}
                  onChange={(e) => setPublishMinutesToAll(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>
                  <span className="block font-semibold text-slate-800 dark:text-slate-200">
                    {t("meetings.publishMinutes")}
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    {status === "completed" && minutes.trim()
                      ? t("meetings.publishMinutesHint")
                      : "Available only after meeting is marked Completed with minutes written."}
                  </span>
                </span>
              </label>
            )}
          </div>

          <div>
            <label className={labelCls}>Agenda</label>
            <textarea
              rows={2}
              value={agenda}
              onChange={(e) => setAgenda(e.target.value)}
              placeholder="1. Review of annual accounts&#10;2. Lift maintenance approval"
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Minutes of Meeting (MoM)</label>
            <textarea
              rows={3}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
              placeholder="Summary of discussion..."
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Official Resolutions Passed</label>
            <textarea
              rows={2}
              value={resolutions}
              onChange={(e) => setResolutions(e.target.value)}
              placeholder="Resolved that..."
              className={inputCls}
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowModal(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {editing ? "Update Meeting" : "Save Meeting"}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(responsesMeeting)}
        onClose={() => setResponsesMeeting(null)}
        title={t("meetings.responsesTitle")}
        subtitle={responsesMeeting?.title || ""}
        maxWidth="max-w-lg"
      >
        {responsesLoading ? (
          <p className="py-6 text-center text-xs text-slate-500">Loading...</p>
        ) : (
          <div className="space-y-3">
            {responseSummary && (
              <div className="grid grid-cols-3 gap-2 text-center text-xs">
                <div className="rounded-xl bg-emerald-50 p-2 dark:bg-emerald-500/15">
                  <div className="font-bold text-emerald-700 dark:text-emerald-300">
                    {responseSummary.attending}
                  </div>
                  <div className="text-[11px] text-emerald-600 dark:text-emerald-400">
                    {t("meetings.attending")}
                  </div>
                </div>
                <div className="rounded-xl bg-rose-50 p-2 dark:bg-rose-500/15">
                  <div className="font-bold text-rose-700 dark:text-rose-300">
                    {responseSummary.notAttending}
                  </div>
                  <div className="text-[11px] text-rose-600 dark:text-rose-400">
                    {t("meetings.notAttending")}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-100 p-2 dark:bg-slate-800">
                  <div className="font-bold text-slate-800 dark:text-slate-100">
                    {responseSummary.seen}/{responseSummary.total}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {t("meetings.seen")}
                  </div>
                </div>
              </div>
            )}
            <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
              {responses.length === 0 ? (
                <p className="px-3 py-4 text-center text-xs text-slate-400">No responses yet</p>
              ) : (
                responses.map((r) => (
                  <div key={r.userId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <span className="font-semibold text-slate-800 dark:text-slate-100">{r.name}</span>
                      <span className="ml-2 text-[11px] text-slate-500 dark:text-slate-400">
                        {r.flatNo ? `${t("common.flat")} ${r.flatNo}` : translateRole(r.role, lang)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                          r.rsvpStatus === "attending"
                            ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                            : r.rsvpStatus === "not_attending"
                              ? "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
                              : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                        }`}
                      >
                        {r.rsvpStatus === "attending"
                          ? t("meetings.attending")
                          : r.rsvpStatus === "not_attending"
                            ? t("meetings.notAttending")
                            : t("meetings.noResponse")}
                      </span>
                      {r.seenAt && (
                        <span className="text-[10px] text-slate-400" title={formatDateTime(r.seenAt, lang)}>
                          {t("meetings.seen")}
                        </span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(reopenTarget)}
        onClose={() => !reopening && setReopenTarget(null)}
        title={t("meetings.reopenTitle")}
        subtitle={reopenTarget?.title || ""}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleConfirmReopen} className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-300">{t("meetings.reopenHint")}</p>
          <div>
            <label className={labelCls}>{t("common.reason")} ({t("common.required")})</label>
            <input
              required
              autoFocus
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder={t("meetings.reopenReasonPlaceholder")}
              className={inputCls}
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={reopening}
              onClick={() => setReopenTarget(null)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 disabled:opacity-50 dark:bg-slate-800 dark:text-slate-200"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={reopening}
              className="rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
            >
              {t("meetings.reopen")}
            </button>
          </div>
        </form>
      </Modal>
      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Delete Meeting?"
        description={`Delete "${deleteTarget?.title}" and its minutes permanently?`}
        confirmLabel="Delete Meeting"
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
