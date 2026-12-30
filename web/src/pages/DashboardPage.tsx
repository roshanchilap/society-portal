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
import { formatCurrency, formatDate, formatNumber, formatPeriod } from "../lib/format";
import { COMMITTEE_ROLES, useAuthStore } from "../store/authStore";
import { translateRole, useLangStore, useT } from "../store/langStore";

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
  const lang = useLangStore((s) => s.lang);
  const t = useT();
  const isCommittee = role ? COMMITTEE_ROLES.includes(role) : false;
  const isTenant = role === "tenant";

  const [bills, setBills] = useState<BillRow[]>([]);
  const [serverTotalDuePaise, setServerTotalDuePaise] = useState<number | null>(null);
  const [serverUnpaidCount, setServerUnpaidCount] = useState<number | null>(null);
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
        : apiRequest<{ bills: BillRow[]; summary?: { totalPendingPaise: number; unpaidCount?: number } }>("/billing/bills"),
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
        setServerUnpaidCount(b.summary?.unpaidCount !== undefined ? b.summary.unpaidCount : null);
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
        title={`${t("dashboard.welcome")}, ${user?.name?.split(" ")[0] || ""}`}
        subtitle={`${society?.name || t("nav.societyPortal")} · ${role ? translateRole(role, lang) : ""}${flatNo ? ` · ${t("common.flat")} ${flatNo}` : ""}${role === "tenant" && flatOwnerName ? ` · ${t("profile.flatOwner")}: ${flatOwnerName}` : ""}`}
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
              label={t("dashboard.pendingDues")}
              value={formatCurrency(totalDuePaise, lang)}
              hint={
                advanceCreditPaise > 0
                  ? `${formatNumber(serverUnpaidCount ?? activeBills.filter((b) => b.status !== "paid").length, lang)} ${t("billing.unpaid")} · ${t("dashboard.advanceCredit")}: ${formatCurrency(advanceCreditPaise, lang)}`
                  : t("dashboard.duesHint")
              }
              icon={IndianRupee}
              tone={totalDuePaise > 0 ? "amber" : "emerald"}
            />
          ) : (
            <StatCard
              label={t("dashboard.yourFlat")}
              value={flatNo ? `${t("common.flat")} ${flatNo}` : translateRole("tenant", lang)}
              hint={flatOwnerName ? `${t("profile.flatOwner")}: ${flatOwnerName}` : translateRole("tenant", lang)}
              icon={Building2}
              tone="indigo"
            />
          )}
          <StatCard
            label={t("nav.notices")}
            value={formatNumber(notices.length, lang)}
            hint={t("notices.subtitle")}
            icon={Megaphone}
            tone="indigo"
          />
          <StatCard
            label={t("dashboard.openComplaints")}
            value={formatNumber(openComplaints, lang)}
            hint={t("dashboard.complaintsHint")}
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
                title={t("notices.emptyTitle")}
                description={t("dashboard.noNotices")}
              />
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
              {notices.slice(0, 5).map((n) => (
                <li key={n.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-800 dark:text-slate-100">{n.title}</p>
                    <p className="text-xs text-slate-400">
                      {formatDate(n.publishedAt, lang)}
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
                {t("dashboard.yourRecentComplaints")}
              </h2>
              <Link
                to="/complaints"
                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400"
              >
                {t("dashboard.viewAll")} <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            {loading ? (
              <LoadingCards count={1} />
            ) : complaints.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  icon={MessageSquareWarning}
                  title={t("complaints.emptyTitle")}
                  description={t("dashboard.noComplaints")}
                />
              </div>
            ) : (
              <ul className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
                {complaints.slice(0, 5).map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-slate-800 dark:text-slate-100">{c.title}</p>
                      <p className="text-xs text-slate-400">
                        {formatDate(c.createdAt, lang)}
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
                title={t("billing.noBills")}
                description={t("dashboard.noBills")}
              />
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
              {bills.slice(0, 5).map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                  <div>
                    <p className="font-medium text-slate-800 dark:text-slate-100">
                      {t("common.flat")} {b.flatNo} · {formatPeriod(b.period, lang)}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {formatCurrency(
                        b.totalPaise + (b.arrearsPaise || 0) + (b.interestPaise || 0),
                        lang,
                      )}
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
