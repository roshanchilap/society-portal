import { Building2, Inbox, MessageCircle, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { apiRequest } from "../api/client";
import { Pagination, type PaginationMeta } from "../components/Pagination";
import SupportChatModal from "../components/SupportChatModal";
import { EmptyState, LoadingCards, PageHeader, StatCard, StatusBadge } from "../components/ui";
import { toast } from "../store/toastStore";

interface SupportTicketRow {
  id: string;
  societyId: string;
  societyName: string;
  societySlug: string;
  senderName: string;
  senderMobile: string;
  subject: string;
  message: string;
  priority: string;
  status: string;
  adminReply: string | null;
  repliedAt: string | null;
  createdAt: string;
}

export default function SuperadminTicketsPage() {
  const [tickets, setTickets] = useState<SupportTicketRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "in_progress" | "resolved">("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [activeTicket, setActiveTicket] = useState<SupportTicketRow | null>(null);

  async function loadTickets(targetPage = page) {
    const params = new URLSearchParams({
      page: String(targetPage),
      limit: "12",
      status: statusFilter,
    });
    const res = await apiRequest<{ tickets: SupportTicketRow[]; pagination?: PaginationMeta }>(
      `/superadmin/support?${params.toString()}`,
    );
    setTickets(res.tickets);
    setPagination(res.pagination ?? null);
    setLoading(false);
  }

  useEffect(() => {
    loadTickets(page).catch((err) => {
      setLoading(false);
      toast.error(err instanceof Error ? err.message : "Failed to load tickets");
    });
  }, [page, statusFilter]);

  const filtered = tickets.filter((t) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      t.subject.toLowerCase().includes(q) ||
      t.message.toLowerCase().includes(q) ||
      t.societyName.toLowerCase().includes(q) ||
      t.senderName.toLowerCase().includes(q)
    );
  });

  const openCount = tickets.filter((t) => t.status === "open").length;
  const inProgressCount = tickets.filter((t) => t.status === "in_progress").length;
  const resolvedCount = tickets.filter((t) => t.status === "resolved").length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Platform Support Tickets"
        subtitle="Manage support requests and live chat across all housing societies"
      />

      <div className="grid grid-cols-3 gap-3 sm:gap-4">
        <StatCard label="Open" value={openCount} icon={Inbox} tone="rose" />
        <StatCard label="In Progress" value={inProgressCount} icon={MessageCircle} tone="amber" />
        <StatCard label="Resolved" value={resolvedCount} icon={Building2} tone="emerald" />
      </div>

      <div className="flex flex-col gap-3 rounded-2xl bg-white p-3.5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {(["all", "open", "in_progress", "resolved"] as const).map((st) => (
            <button
              key={st}
              onClick={() => {
                setStatusFilter(st);
                setPage(1);
              }}
              className={`rounded-full px-3.5 py-1.5 text-xs font-semibold capitalize transition ${
                statusFilter === st
                  ? "bg-slate-900 text-white dark:bg-indigo-600"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              {st.replace("_", " ")}
            </button>
          ))}
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search society, subject, sender..."
            className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white sm:w-64"
          />
        </div>
      </div>

      {loading ? (
        <LoadingCards count={4} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title="No support tickets found"
          description="Support tickets raised by society committees will appear here."
        />
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2">
            {filtered.map((t) => (
              <div
                key={t.id}
                onClick={() => setActiveTicket(t)}
                className="group flex cursor-pointer flex-col justify-between rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 transition hover:shadow-md dark:bg-slate-900 dark:ring-slate-800"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge status={t.status} />
                      {t.priority === "urgent" && <StatusBadge status="urgent" />}
                      <span className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        <Building2 className="h-3 w-3" />
                        {t.societyName}
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-400">
                      {new Date(t.createdAt).toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                      })}
                    </span>
                  </div>

                  <h3 className="mt-3 text-base font-bold leading-snug text-slate-900 group-hover:text-indigo-600 dark:text-white dark:group-hover:text-indigo-400">
                    {t.subject}
                  </h3>
                  <p className="mt-1.5 line-clamp-2 text-sm text-slate-600 dark:text-slate-300">
                    {t.message}
                  </p>
                </div>

                <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
                  <span className="truncate text-slate-500 dark:text-slate-400">
                    {t.senderName} ({t.senderMobile})
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition group-hover:bg-indigo-600 group-hover:text-white dark:bg-indigo-500/15 dark:text-indigo-300">
                    <MessageCircle className="h-3.5 w-3.5" />
                    Open Chat
                  </span>
                </div>
              </div>
            ))}
          </div>
          <Pagination pagination={pagination} onPageChange={setPage} />
        </>
      )}

      <SupportChatModal
        ticketId={activeTicket?.id || null}
        mode="superadmin"
        subtitle={
          activeTicket
            ? `${activeTicket.societyName} (${activeTicket.societySlug}) · ${activeTicket.senderName}`
            : undefined
        }
        onClose={() => setActiveTicket(null)}
        onUpdated={() => loadTickets(page)}
      />
    </div>
  );
}
