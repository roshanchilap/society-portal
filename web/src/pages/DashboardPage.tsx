import {
  ArrowRight,
  Building2,
  CreditCard,
  IndianRupee,
  Megaphone,
  MessageSquareWarning,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiRequest } from "../api/client";
import { EmptyState, LoadingCards, PageHeader, StatCard, StatusBadge } from "../components/ui";
import { COMMITTEE_ROLES, useAuthStore } from "../store/authStore";
import { useT } from "../store/langStore";

interface BillRow {
  id: string;
  flatNo: string;
  period: string;
  totalPaise: number;
  arrearsPaise?: number;
  interestPaise?: number;
  paidPaise: number;
  status: string;
}

interface NoticeRow {
  id: string;
  title: string;
  category: string;
  isExpired?: boolean;
  publishedAt: string;
}

interface ComplaintRow {
  id: string;
  title: string;
  status: string;
  createdAt: string;
}

export default function DashboardPage() {
  const { user, society, role, flatNo, flatOwnerName } = useAuthStore();
  const t = useT();
  const isCommittee = role ? COMMITTEE_ROLES.includes(role) : false;
  const isTenant = role === "tenant";

  const [bills, setBills] = useState<BillRow[]>([]);
  const [serverTotalDuePaise, setServerTotalDuePaise] = useState<number | null>(null);
  const [notices, setNotices] = useState<NoticeRow[]>([]);
  const [complaints, setComplaints] = useState<ComplaintRow[]>([]);
  const [advanceCreditPaise, setAdvanceCreditPaise] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user?.id || !role) return;
    let cancelled = false;
    setLoading(true);
    setBills([]);
    setNotices([]);
    setComplaints([]);
    setAdvanceCreditPaise(0);
    Promise.all([
      isTenant
        ? Promise.resolve({ bills: [] as BillRow[], summary: undefined })
        : apiRequest<{ bills: BillRow[]; summary?: { totalPendingPaise: number } }>("/billing/bills"),
      apiRequest<{ notices: NoticeRow[] }>("/notices"),
      apiRequest<{ complaints: ComplaintRow[] }>("/complaints"),
      isTenant
        ? Promise.resolve({ flats: [] as Array<{ advancePaise?: number }> })
        : apiRequest<{ flats: Array<{ advancePaise?: number }> }>("/flats").catch(() => ({
            flats: [] as Array<{ advancePaise?: number }>,
          })),
    ])
      .then(([b, n, c, f]) => {
        if (cancelled) return;
        setBills(b.bills);
        setServerTotalDuePaise(b.summary ? b.summary.totalPendingPaise : null);
        setNotices(n.notices.filter((item) => !item.isExpired));
        setComplaints(c.complaints);
        setAdvanceCreditPaise(
          (f.flats || []).reduce((sum, item) => sum + Math.max(0, Number(item.advancePaise || 0)), 0),
        );
      })
      .catch(console.error)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id, role, isTenant]);

  const activeBills = bills.filter((b) => b.status !== "rolled_over" && b.status !== "cancelled");
  const totalDuePaise =
    serverTotalDuePaise !== null
      ? serverTotalDuePaise
      : activeBills.reduce(
          (sum, b) =>
            sum +
            Math.max(
              0,
              b.totalPaise + (b.arrearsPaise || 0) + (b.interestPaise || 0) - b.paidPaise,
            ),
          0,
        );
  const openComplaints = complaints.filter(
    (c) => c.status !== "closed" && c.status !== "resolved",
  ).length;

  return (
    <div className="space-y-6">
      <PageHeader
        title={`${t("dashboard.welcome")}, ${user?.name?.split(" ")[0] || "Member"}`}
        subtitle={`${society?.name || "Society"} · ${role ? role.charAt(0).toUpperCase() + role.slice(1) : ""}${flatNo ? ` · Flat ${flatNo}` : ""}${role === "tenant" && flatOwnerName ? ` · Owner: ${flatOwnerName}` : ""}`}
        action={
          <div className="flex flex-wrap gap-2">
            {!isTenant ? (
              <Link
                to="/billing"
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700"
              >
                <CreditCard className="h-3.5 w-3.5" />
                {t("nav.bills")}
              </Link>
            ) : (
              <Link
                to="/complaints"
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700"
              >
                <MessageSquareWarning className="h-3.5 w-3.5" />
                {t("nav.complaints")}
              </Link>
            )}
            {isCommittee && (
              <Link
                to="/flats"
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-800 dark:hover:bg-slate-800"
              >
                <Building2 className="h-3.5 w-3.5" />
                {t("nav.flats")}
              </Link>
            )}
          </div>
        }
      />

      {loading ? (
        <LoadingCards count={3} />
      ) : (
        <div className="grid gap-4 sm:grid-cols-3">
          {!isTenant ? (
            <StatCard
              label={isCommittee ? `Society ${t("dashboard.pendingDues")}` : `Your ${t("dashboard.pendingDues")}`}
              value={`₹${(totalDuePaise / 100).toLocaleString("en-IN")}`}
              hint={
                advanceCreditPaise > 0
                  ? `${activeBills.filter((b) => b.status !== "paid").length} unpaid · Advance Credit: ₹${(advanceCreditPaise / 100).toLocaleString("en-IN")}`
                  : `${activeBills.filter((b) => b.status !== "paid").length} unpaid bill(s)`
              }
              icon={IndianRupee}
              tone={totalDuePaise > 0 ? "amber" : "emerald"}
            />
          ) : (
            <StatCard
              label={t("dashboard.yourFlat")}
              value={flatNo ? `${t("common.flat")} ${flatNo}` : "Tenant"}
              hint={flatOwnerName ? `Owner: ${flatOwnerName}` : "Resident Tenant"}
              icon={Building2}
              tone="indigo"
            />
          )}
          <StatCard
            label={t("nav.notices")}
            value={notices.length}
            hint={t("notices.subtitle")}
            icon={Megaphone}
            tone="indigo"
          />
          <StatCard
            label={isCommittee ? t("dashboard.openComplaints") : `Your ${t("dashboard.openComplaints")}`}
            value={openComplaints}
            hint={`${complaints.length} total ticket(s)`}
            icon={MessageSquareWarning}
            tone={openComplaints > 0 ? "rose" : "emerald"}
          />
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Recent Notices */}
        <section className="rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {t("dashboard.recentNotices")}
            </h2>
            <Link
              to="/notices"
              className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400"
            >
              {t("dashboard.viewAll")} <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          {loading ? (
            <LoadingCards count={1} />
          ) : notices.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                icon={Megaphone}
                title="No notices yet"
                description="Committee announcements and meeting circulars will appear here."
              />
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
              {notices.slice(0, 5).map((n) => (
                <li key={n.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-800 dark:text-slate-100">{n.title}</p>
                    <p className="text-xs text-slate-400">
                      {new Date(n.publishedAt).toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                      })}
                    </p>
                  </div>
                  <StatusBadge status={n.category} />
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Recent Bills (non-tenant) or Recent Complaints (tenant) */}
        {isTenant ? (
          <section className="rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Your Recent Complaints
              </h2>
              <Link
                to="/complaints"
                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400"
              >
                Open helpdesk <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            {loading ? (
              <LoadingCards count={1} />
            ) : complaints.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  icon={MessageSquareWarning}
                  title="No complaints raised"
                  description="Need help with maintenance or common areas? Raise a ticket anytime."
                />
              </div>
            ) : (
              <ul className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
                {complaints.slice(0, 5).map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-slate-800 dark:text-slate-100">{c.title}</p>
                      <p className="text-xs text-slate-400">
                        {new Date(c.createdAt).toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
                      </p>
                    </div>
                    <StatusBadge status={c.status} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : (
        <section className="rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {t("dashboard.recentBills")}
            </h2>
            <Link
              to="/billing"
              className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400"
            >
              {t("dashboard.openBilling")} <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          {loading ? (
            <LoadingCards count={1} />
          ) : bills.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                icon={CreditCard}
                title="No bills generated"
                description="Monthly maintenance bills will appear here once generated."
              />
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
              {bills.slice(0, 5).map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <div>
                    <p className="font-medium text-slate-800 dark:text-slate-100">
                      Flat {b.flatNo} · {b.period}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      ₹
                      {(
                        (b.totalPaise + (b.arrearsPaise || 0) + (b.interestPaise || 0)) /
                        100
                      ).toLocaleString("en-IN")}
                    </p>
                  </div>
                  <StatusBadge status={b.status} />
                </li>
              ))}
            </ul>
          )}
        </section>
        )}
      </div>
    </div>
  );
}
