import {
  Bell,
  Building2,
  CreditCard,
  FileBadge2,
  FileText,
  Home,
  Inbox,
  LogOut,
  Megaphone,
  Menu,
  MessageSquareWarning,
  Moon,
  PhoneCall,
  ReceiptText,
  ShieldCheck,
  Sun,
  Users,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { apiRequest } from "../api/client";
import { getPushStatus, subscribeToPush } from "../lib/pushNotifications";
import { useScrollLock } from "../lib/useScrollLock";
import { COMMITTEE_ROLES, useAuthStore } from "../store/authStore";
import { translateRole, useLangStore, useT } from "../store/langStore";
import { useThemeStore } from "../store/themeStore";
import { toast } from "../store/toastStore";
import ProtectedImage from "./ProtectedImage";
import ToastContainer from "./ToastContainer";

interface NotificationItem {
  id: string;
  refId?: string;
  type: "notice" | "payment" | "complaint" | "bill" | "meeting" | "document";
  title: string;
  subtitle: string;
  to: string;
  unread: boolean;
  createdAt: string;
}

export default function Layout({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { user, society, role, logout } = useAuthStore();
  const { theme, toggleTheme } = useThemeStore();
  const { lang, toggleLang } = useLangStore();
  const t = useT();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifs, setNotifs] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [canEnablePush, setCanEnablePush] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);

  function getDismissedNotifIds(): Set<string> {
    try {
      const raw = localStorage.getItem("dismissed_notif_ids");
      return new Set(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      return new Set();
    }
  }

  function saveDismissedNotifIds(ids: string[]) {
    try {
      const current = getDismissedNotifIds();
      for (const id of ids) current.add(id);
      localStorage.setItem("dismissed_notif_ids", JSON.stringify(Array.from(current).slice(-100)));
    } catch {
      // ignore storage errors
    }
  }

  useEffect(() => {
    if (!notifOpen) return;
    function handleOutside(e: MouseEvent | TouchEvent) {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("touchstart", handleOutside);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("touchstart", handleOutside);
    };
  }, [notifOpen]);

  useEffect(() => {
    getPushStatus()
      .then((s) => setCanEnablePush(s.supported && s.configured && !s.subscribed))
      .catch(() => {});
  }, []);

  async function handleEnablePushFromBell() {
    try {
      await subscribeToPush();
      setCanEnablePush(false);
      toast.success(t("common.pushEnabled"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.pushFailed"));
    }
  }

  const isCommittee = role ? COMMITTEE_ROLES.includes(role) : false;
  const isSuperadmin = role === "superadmin";

  async function loadNotifications() {
    try {
      const res = await apiRequest<{ items: NotificationItem[]; unreadCount: number }>(
        "/directory/notifications",
      );
      const dismissed = getDismissedNotifIds();
      const merged = res.items.map((item) =>
        dismissed.has(item.id) ? { ...item, unread: false } : item,
      );
      setNotifs(merged);
      setUnreadCount(merged.filter((i) => i.unread).length);
    } catch {
      // ignore background poll errors
    }
  }

  useEffect(() => {
    loadNotifications();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        loadNotifications();
      }
    }, 60_000);
    const onVis = () => {
      if (document.visibilityState === "visible") {
        loadNotifications();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  async function handleMarkAllRead() {
    const allIds = notifs.map((n) => n.id);
    saveDismissedNotifIds(allIds);
    setNotifs((prev) => prev.map((item) => ({ ...item, unread: false })));
    setUnreadCount(0);
    try {
      await apiRequest("/directory/notifications/mark-read", { method: "POST" });
      toast.success("All notifications marked as read");
    } catch {
      toast.error(t("error.API_ERROR"));
    }
  }

  async function handleNotificationClick(n: NotificationItem) {
    if (n.unread) {
      saveDismissedNotifIds([n.id]);
      setNotifs((prev) => prev.map((item) => (item.id === n.id ? { ...item, unread: false } : item)));
      setUnreadCount((c) => Math.max(0, c - 1));
      if (n.type === "notice" && n.refId) {
        try {
          await apiRequest(`/notices/${n.refId}/read`, { method: "POST" });
        } catch {
          // ignore network error
        }
      }
    }
    setNotifOpen(false);
    navigate(n.to);
  }

  const navItems = isSuperadmin
    ? [
        {
          to: "/superadmin",
          label: "Societies",
          shortLabel: "Societies",
          icon: ShieldCheck,
          show: true,
          primary: true,
        },
        {
          to: "/superadmin/tickets",
          label: "Support Tickets",
          shortLabel: "Tickets",
          icon: Inbox,
          show: true,
          primary: true,
        },
        {
          to: "/profile",
          label: "My Profile",
          shortLabel: "Profile",
          icon: Users,
          show: true,
          primary: true,
        },
      ]
    : [
        { to: "/dashboard", label: t("nav.dashboard"), shortLabel: t("nav.short.home"), icon: Home, show: true, primary: true },
        { to: "/flats", label: t("nav.flats"), shortLabel: t("nav.flats"), icon: Building2, show: isCommittee, primary: false },
        { to: "/billing", label: t("nav.bills"), shortLabel: t("nav.short.bills"), icon: CreditCard, show: role !== "tenant", primary: role !== "tenant" },
        { to: "/expenses", label: t("nav.expenses"), shortLabel: t("nav.expenses"), icon: ReceiptText, show: isCommittee, primary: false },
        { to: "/notices", label: t("nav.notices"), shortLabel: t("nav.short.notices"), icon: Megaphone, show: true, primary: true },
        {
          to: "/complaints",
          label: t("nav.complaints"),
          shortLabel: t("nav.short.helpdesk"),
          icon: MessageSquareWarning,
          show: true,
          primary: true,
        },
        { to: "/contacts", label: t("nav.contacts"), shortLabel: t("nav.short.contacts"), icon: PhoneCall, show: true, primary: true },
        { to: "/meetings", label: t("nav.meetings"), shortLabel: t("nav.meetings"), icon: FileText, show: role !== "tenant", primary: false },
        { to: "/documents", label: lang === "mr" ? "कागदपत्रे / पत्रे" : "Documents", shortLabel: lang === "mr" ? "कागदपत्रे" : "Docs", icon: FileBadge2, show: true, primary: false },
        { to: "/committee", label: t("nav.committee"), shortLabel: t("nav.committee"), icon: Users, show: true, primary: false },
      ].filter((item) => item.show);

  const mobileTabs = navItems.filter((i) => i.primary).slice(0, 5);

  const initials = (user?.name || "U")
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  const SidebarContent = (
    <div className="flex h-full flex-col border-r border-slate-200 bg-white text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
      <div className="flex items-center justify-between border-b border-slate-200/80 px-5 pt-[max(1.25rem,env(safe-area-inset-top))] pb-5 dark:border-slate-800/80">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-slate-900 dark:text-white">
              {society?.name || t("nav.societyPortal")}
            </p>
            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
              {society?.slug ? `/${society.slug}` : t("nav.residentPortal")}
            </p>
          </div>
        </div>
        <button
          onClick={() => setDrawerOpen(false)}
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-white lg:hidden"
          aria-label={t("nav.closeMenu")}
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-4">
        <p className="px-3 pb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
          {t("nav.workspace")}
        </p>
        <nav className="space-y-1">
          {navItems.map(({ to, label, icon: Icon }) => {
            const active = pathname === to;
            return (
              <Link
                key={to}
                to={to}
                onClick={() => setDrawerOpen(false)}
                className={`group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-900 dark:hover:text-white"
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    active
                      ? "text-white"
                      : "text-slate-400 group-hover:text-slate-700 dark:group-hover:text-white"
                  }`}
                />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-slate-200/80 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-slate-800/80">
        <div className="flex items-center gap-3 rounded-xl bg-slate-100 px-3 py-2.5 dark:bg-slate-900/80">
          <Link
            to="/profile"
            onClick={() => setDrawerOpen(false)}
            className="flex min-w-0 flex-1 items-center gap-3"
          >
            <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-indigo-100 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-200 dark:bg-indigo-500/20 dark:text-indigo-300 dark:ring-indigo-500/30">
              {user?.avatarKey ? (
                <ProtectedImage
                  fileKey={user.avatarKey}
                  alt={user.name}
                  className="h-full w-full object-cover"
                  zoomable={false}
                />
              ) : (
                initials
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-900 dark:text-white">
                {user?.name}
              </p>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                {t("nav.profileLink", { role: role ? translateRole(role, lang) : "" })}
              </p>
            </div>
          </Link>
          <button
            onClick={logout}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-slate-500 transition hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
            title={t("nav.signOut")}
            aria-label={t("nav.signOut")}
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );

  useScrollLock(drawerOpen);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <aside className="no-print hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:block lg:w-64">
        {SidebarContent}
      </aside>

      {drawerOpen && (
        <div className="no-print fixed inset-0 z-50 lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs"
            onClick={() => setDrawerOpen(false)}
          />
          <aside className="fixed inset-y-0 left-0 w-72 max-w-[85vw] shadow-2xl">
            {SidebarContent}
          </aside>
        </div>
      )}

      <div className="flex min-h-screen flex-col lg:pl-64">
        {/* Top Bar */}
        <header className="no-print sticky top-0 z-20 flex items-center justify-between border-b border-slate-200/80 bg-white/85 px-4 pt-[max(0.625rem,env(safe-area-inset-top))] pb-2.5 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/85 lg:justify-end lg:px-8">
          <div className="flex min-w-0 items-center gap-2 lg:hidden">
            <button
              onClick={() => setDrawerOpen(true)}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
              aria-label={t("nav.openMenu")}
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-slate-900 dark:text-white">
                {society?.name || t("nav.societyPortal")}
              </p>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                {user?.name} · {role ? translateRole(role, lang) : ""}
              </p>
            </div>
          </div>

          <div ref={notifRef} className="relative flex items-center gap-1">
            {!isSuperadmin && (
              <button
                onClick={toggleLang}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                aria-label={t("nav.switchLang")}
                title={lang === "en" ? "मराठी मध्ये पहा" : "Switch to English"}
              >
                {lang === "en" ? "मराठी" : "EN"}
              </button>
            )}

            <button
              onClick={toggleTheme}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label={t("nav.toggleTheme")}
              title={theme === "dark" ? t("nav.lightMode") : t("nav.darkMode")}
            >
              {theme === "dark" ? (
                <Sun className="h-5 w-5 text-amber-400" />
              ) : (
                <Moon className="h-5 w-5" />
              )}
            </button>

            <button
              onClick={() => setNotifOpen((v) => !v)}
              className="relative inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              aria-label={t("common.notifications")}
            >
              <Bell className="h-5 w-5" />
              {unreadCount > 0 && (
                <span className="absolute right-2 top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 top-12 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-2xl bg-white p-3 shadow-2xl ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-800">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      {t("common.notifications")} ({unreadCount})
                    </span>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={handleMarkAllRead}
                        className="rounded-lg px-2 py-1 text-xs font-semibold text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-500/15"
                      >
                        {t("common.markAllRead")}
                      </button>
                    )}
                  </div>
                  <div className="mt-2 max-h-80 space-y-1 overflow-y-auto">
                    {notifs.length === 0 ? (
                      <p className="py-6 text-center text-xs text-slate-400">{t("common.allCaughtUp")}</p>
                    ) : (
                      notifs.map((n) => (
                        <button
                          key={n.id}
                          onClick={() => handleNotificationClick(n)}
                          className={`flex w-full items-start gap-2.5 rounded-xl p-2.5 text-left text-xs transition hover:bg-slate-50 dark:hover:bg-slate-800 ${
                            n.unread ? "bg-indigo-50/60 dark:bg-indigo-500/10" : ""
                          }`}
                        >
                          <span
                            className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                              n.unread ? "bg-indigo-600 dark:bg-indigo-400" : "bg-transparent"
                            }`}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-semibold text-slate-900 dark:text-white">
                              {n.title}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              {n.subtitle}
                            </p>
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                  {canEnablePush && (
                    <div className="mt-2 border-t border-slate-100 pt-2 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={handleEnablePushFromBell}
                        className="w-full rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                      >
                        {t("common.enablePush")}
                      </button>
                    </div>
                  )}
              </div>
            )}
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:px-6 sm:pb-10 lg:px-8 lg:py-8">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Tab Bar */}
      <nav className="no-print fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 px-1 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95 sm:hidden">
        <div className="flex items-center justify-around">
          {mobileTabs.map(({ to, shortLabel, icon: Icon }) => {
            const active = pathname === to;
            return (
              <Link
                key={to}
                to={to}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-1 text-[11px] font-medium transition ${
                  active
                    ? "text-indigo-600 dark:text-indigo-400"
                    : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                }`}
              >
                <Icon className={`h-5 w-5 ${active ? "stroke-[2.25]" : ""}`} />
                <span>{shortLabel}</span>
              </Link>
            );
          })}
        </div>
      </nav>

      <ToastContainer />
    </div>
  );
}
