import {
  Calendar,
  FileText,
  MapPin,
  MessageCircle,
  Pencil,
  Plus,
  Trash2,
  Users,
} from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import ConfirmModal from "../components/ConfirmModal";
import Modal from "../components/Modal";
import { Pagination, type PaginationMeta } from "../components/Pagination";
import { EmptyState, inputCls, labelCls, LoadingCards, PageHeader, StatusBadge } from "../components/ui";
import { COMMITTEE_ROLES, useAuthStore } from "../store/authStore";
import { useT } from "../store/langStore";
import { toast } from "../store/toastStore";

interface Meeting {
  id: string;
  title: string;
  meetingType: "agm" | "sgm" | "committee";
  meetingDate: string;
  location: string;
  status: "scheduled" | "completed" | "cancelled";
  agenda: string;
  minutes: string;
  resolutions: string;
  attendeesCount: number;
  createdByName: string;
}

export default function MeetingsPage() {
  const { role, society } = useAuthStore();
  const t = useT();
  const isCommittee = role ? COMMITTEE_ROLES.includes(role) : false;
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
  const [location, setLocation] = useState("Society Clubhouse");
  const [status, setStatus] = useState<"scheduled" | "completed" | "cancelled">("scheduled");
  const [attendeesCount, setAttendeesCount] = useState("0");
  const [agenda, setAgenda] = useState("");
  const [minutes, setMinutes] = useState("");
  const [resolutions, setResolutions] = useState("");
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);

  async function loadMeetings(targetPage = page) {
    const res = await apiRequest<{ meetings: Meeting[]; pagination?: PaginationMeta }>(
      `/meetings?page=${targetPage}&limit=15`,
    );
    setMeetings(res.meetings);
    setPagination(res.pagination ?? null);
    setLoading(false);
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
    setMeetingDate(new Date().toISOString().slice(0, 10));
    setLocation("Society Clubhouse");
    setStatus("scheduled");
    setAttendeesCount("0");
    setAgenda("");
    setMinutes("");
    setResolutions("");
    setShowModal(true);
  }

  function openEdit(m: Meeting) {
    setEditing(m);
    setTitle(m.title);
    setMeetingType(m.meetingType);
    setMeetingDate(m.meetingDate);
    setLocation(m.location);
    setStatus(m.status);
    setAttendeesCount(String(m.attendeesCount ?? 0));
    setAgenda(m.agenda);
    setMinutes(m.minutes);
    setResolutions(m.resolutions);
    setShowModal(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    try {
      const payload = {
        title,
        meetingType,
        meetingDate,
        location,
        status,
        attendeesCount: Number(attendeesCount || 0),
        agenda,
        minutes,
        resolutions,
      };
      if (editing) {
        await apiRequest(`/meetings/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        toast.success(t("meetings.toastCreated"));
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
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    try {
      await apiRequest(`/meetings/${deleteTarget.id}`, { method: "DELETE" });
      toast.success(t("meetings.toastDeleted"));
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
      `Date: ${m.meetingDate} | Venue: ${m.location}`,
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
        <div className="grid gap-4">
          {filtered.map((m) => (
            <article
              key={m.id}
              className="space-y-3 rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-bold uppercase text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                      {m.meetingType}
                    </span>
                    <h3 className="text-base font-bold text-slate-900 dark:text-white">
                      {m.title}
                    </h3>
                    <StatusBadge status={m.status} />
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-4 text-xs text-slate-500 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="h-3.5 w-3.5" />
                      {m.meetingDate}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="h-3.5 w-3.5" />
                      {m.location}
                    </span>
                    {m.attendeesCount > 0 && (
                      <span className="inline-flex items-center gap-1">
                        <Users className="h-3.5 w-3.5" />
                        {m.attendeesCount} attended
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => shareMeetingWhatsApp(m)}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300"
                    title="Share on WhatsApp"
                  >
                    <MessageCircle className="h-3.5 w-3.5" />
                    Share
                  </button>
                  {canManageMeetings && (
                    <>
                      <button
                        onClick={() => openEdit(m)}
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                        title="Edit minutes & resolutions"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => setDeleteTarget(m)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/15"
                        title="Delete meeting"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {m.agenda && (
                <div className="rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/70">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">Agenda</p>
                  <p className="mt-1 whitespace-pre-wrap text-slate-600 dark:text-slate-300">
                    {m.agenda}
                  </p>
                </div>
              )}

              {m.minutes && (
                <div className="rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/70">
                  <p className="font-semibold text-slate-700 dark:text-slate-200">
                    Minutes of Meeting (MoM)
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-slate-600 dark:text-slate-300">
                    {m.minutes}
                  </p>
                </div>
              )}

              {m.resolutions && (
                <div className="rounded-xl bg-indigo-50/70 p-3 text-xs ring-1 ring-indigo-100 dark:bg-indigo-500/10 dark:ring-indigo-500/20">
                  <p className="font-semibold text-indigo-800 dark:text-indigo-300">
                    Passed Resolutions
                  </p>
                  <p className="mt-1 whitespace-pre-wrap text-indigo-900 dark:text-indigo-200">
                    {m.resolutions}
                  </p>
                </div>
              )}
            </article>
          ))}
        </div>
        <Pagination pagination={pagination} onPageChange={setPage} />
        </>
      )}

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
                onChange={(e) =>
                  setMeetingType(e.target.value as "agm" | "sgm" | "committee")
                }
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
            <div>
              <label className={labelCls}>Location / Venue</label>
              <input
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Society Clubhouse"
                className={inputCls}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={labelCls}>Status</label>
                <select
                  value={status}
                  onChange={(e) =>
                    setStatus(e.target.value as "scheduled" | "completed" | "cancelled")
                  }
                  className={inputCls}
                >
                  <option value="scheduled">Scheduled</option>
                  <option value="completed">Completed</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>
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
            </div>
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
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              {editing ? "Update Meeting" : "Save Meeting"}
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
