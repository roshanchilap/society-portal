import { Building2, Download, History, Plus, RefreshCw, Search, ShieldAlert, ShieldCheck, Trash2, Users } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import Modal from "../components/Modal";
import { Pagination, type PaginationMeta } from "../components/Pagination";
import { inputCls, LoadingCards, PageHeader, StatCard, StatusBadge } from "../components/ui";
import { formatAuditLog } from "../lib/auditFormat";
import { digitsOnly10, INVALID_MOBILE_MSG, normalizeIndianMobile } from "../lib/phone";
import { useAuthStore } from "../store/authStore";
import { toast } from "../store/toastStore";

function generateTempPassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => chars[b % chars.length]).join("");
}

interface ChairmanSummary {
  memberId: string;
  name: string;
  mobile: string;
}

interface SocietyRow {
  id: string;
  slug: string;
  name: string;
  city: string;
  upiId: string | null;
  plan: string;
  status: string;
  flatCount: number;
  memberCount: number;
  billCount: number;
  expenseCount: number;
  openTicketCount: number;
  planLimits: { maxFlats: number; maxMembers: number };
  chairmen: ChairmanSummary[];
  createdAt: string;
}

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
  status: "open" | "in_progress" | "resolved";
  adminReply: string | null;
  repliedAt: string | null;
  createdAt: string;
}

export default function SuperadminPage() {
  const authUser = useAuthStore((s) => s.user);
  const [societies, setSocieties] = useState<SocietyRow[]>([]);
  const [societySearch, setSocietySearch] = useState("");
  const [selectedSociety, setSelectedSociety] = useState<SocietyRow | null>(null);
  const [slugConfirm, setSlugConfirm] = useState<{
    society: SocietyRow;
    action: "suspend" | "activate" | "delete";
  } | null>(null);
  const [slugInput, setSlugInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);

  const [totpEnabled, setTotpEnabled] = useState(false);
  const [totpSetup, setTotpSetup] = useState<{
    secret: string;
    otpauthUrl: string;
    qrDataUrl: string;
  } | null>(null);
  const [totpVerifyCode, setTotpVerifyCode] = useState("");
  const [totpPassword, setTotpPassword] = useState("");
  const [showDisableTotp, setShowDisableTotp] = useState(false);
  const [disableTotpPassword, setDisableTotpPassword] = useState("");
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [showAudit, setShowAudit] = useState(false);
  const [auditSocietyId, setAuditSocietyId] = useState<string>("");
  const [auditLogs, setAuditLogs] = useState<
    Array<{
      id: string;
      societyId: string | null;
      societyName: string | null;
      societySlug: string | null;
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

  async function loadAuditPage(societyId: string, targetPage: number) {
    setAuditLoading(true);
    try {
      const params = new URLSearchParams({ page: String(targetPage), limit: "30" });
      if (societyId) params.set("societyId", societyId);
      const res = await apiRequest<{ logs: typeof auditLogs; pagination?: PaginationMeta }>(
        `/superadmin/audit-log?${params.toString()}`,
      );
      setAuditLogs(res.logs);
      setAuditPagination(res.pagination ?? null);
      setAuditPage(targetPage);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load audit log");
    } finally {
      setAuditLoading(false);
    }
  }

  async function openAuditLog(societyId = "") {
    setAuditSocietyId(societyId);
    setShowAudit(true);
    await loadAuditPage(societyId, 1);
  }

  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [registrationNo, setRegistrationNo] = useState("");
  const [upiId, setUpiId] = useState("");
  const [plan, setPlan] = useState("starter");
  const [chairmanName, setChairmanName] = useState("");
  const [chairmanMobile, setChairmanMobile] = useState("");
  const [chairmanPassword, setChairmanPassword] = useState(() => generateTempPassword());
  const [chairmanFlatNo, setChairmanFlatNo] = useState("");

  const [recoveryTarget, setRecoveryTarget] = useState<SocietyRow | null>(null);
  const [selectedChairMobile, setSelectedChairMobile] = useState<string>("__new__");
  const [recName, setRecName] = useState("");
  const [recMobile, setRecMobile] = useState("");
  const [recPassword, setRecPassword] = useState("");

  function openRecovery(s: SocietyRow) {
    setRecoveryTarget(s);
    const firstChair = s.chairmen?.[0];
    if (firstChair) {
      setSelectedChairMobile(firstChair.mobile);
      setRecName(firstChair.name);
      setRecMobile(firstChair.mobile);
    } else {
      setSelectedChairMobile("__new__");
      setRecName("");
      setRecMobile("");
    }
    setRecPassword("");
  }

  function handleSelectChair(val: string) {
    setSelectedChairMobile(val);
    if (val === "__new__") {
      setRecName("");
      setRecMobile("");
    } else if (recoveryTarget) {
      const found = recoveryTarget.chairmen.find((c) => c.mobile === val);
      if (found) {
        setRecName(found.name);
        setRecMobile(found.mobile);
      }
    }
  }

  async function loadSocieties() {
    const [sRes, totpRes] = await Promise.all([
      apiRequest<{ societies: SocietyRow[] }>("/superadmin/societies"),
      apiRequest<{ enabled: boolean }>("/auth/totp/setup", { method: "POST" }).catch(() => ({
        enabled: false,
      })),
    ]);
    setSocieties(sRes.societies);
    setTotpEnabled(totpRes.enabled);
    setSelectedSociety((prev) =>
      prev ? sRes.societies.find((item) => item.id === prev.id) ?? prev : null,
    );
    setLoading(false);
  }

  async function handleStartTotpSetup() {
    try {
      const res = await apiRequest<{ secret: string; otpauthUrl: string }>("/auth/totp/setup", {
        method: "POST",
      });
      const qrDataUrl = await QRCode.toDataURL(res.otpauthUrl, { width: 180, margin: 1 });
      setTotpSetup({ ...res, qrDataUrl });
      setTotpVerifyCode("");
      setTotpPassword("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to initialize 2FA");
    }
  }

  async function handleEnableTotp(e: FormEvent) {
    e.preventDefault();
    if (!totpSetup) return;
    try {
      const res = await apiRequest<{ backupCodes?: string[] }>("/auth/totp/enable", {
        method: "POST",
        body: JSON.stringify({
          secret: totpSetup.secret,
          code: totpVerifyCode,
          currentPassword: totpPassword,
        }),
      });
      setTotpEnabled(true);
      setTotpSetup(null);
      setTotpVerifyCode("");
      setTotpPassword("");
      if (res.backupCodes) setBackupCodes(res.backupCodes);
      toast.success("Superadmin 2FA (TOTP) enabled!");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Invalid 2FA code");
    }
  }

  async function handleDisableTotp(e: FormEvent) {
    e.preventDefault();
    try {
      await apiRequest("/auth/totp/disable", {
        method: "POST",
        body: JSON.stringify({ currentPassword: disableTotpPassword }),
      });
      setTotpEnabled(false);
      setShowDisableTotp(false);
      setDisableTotpPassword("");
      toast.success("2FA disabled");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to disable 2FA");
    }
  }

  async function handlePlanChange(s: SocietyRow, nextPlan: string) {
    try {
      await apiRequest(`/superadmin/societies/${s.id}`, {
        method: "PATCH",
        body: JSON.stringify({ plan: nextPlan }),
      });
      toast.success(`${s.name} switched to ${nextPlan} plan`);
      await loadSocieties();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update plan");
    }
  }

  useEffect(() => {
    loadSocieties().catch((err) => toast.error(err.message));
  }, []);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    const normalized = normalizeIndianMobile(chairmanMobile);
    if (!normalized) {
      toast.error(INVALID_MOBILE_MSG);
      return;
    }
    try {
      const res = await apiRequest<{ existingUserLinked?: boolean }>("/superadmin/societies", {
        method: "POST",
        body: JSON.stringify({
          slug,
          name,
          address,
          city,
          registrationNo,
          upiId,
          plan,
          chairmanName,
          chairmanMobile: normalized,
          chairmanPassword,
          ...(chairmanFlatNo.trim() ? { chairmanFlatNo: chairmanFlatNo.trim() } : {}),
        }),
      });
      toast.success(
        res.existingUserLinked
          ? `Onboarded ${name}! Existing mobile linked — log in with their existing password.`
          : `Onboarded ${name}!`,
      );
      setSlug("");
      setName("");
      setAddress("");
      setCity("");
      setRegistrationNo("");
      setUpiId("");
      setChairmanName("");
      setChairmanMobile("");
      setChairmanPassword(generateTempPassword());
      setChairmanFlatNo("");
      setShowAdd(false);
      await loadSocieties();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create society");
    }
  }

  async function confirmSlugAction(e: FormEvent) {
    e.preventDefault();
    if (!slugConfirm) return;
    const { society, action } = slugConfirm;
    if (slugInput.trim().toLowerCase() !== society.slug.toLowerCase()) {
      toast.error(`Please type "${society.slug}" to confirm`);
      return;
    }
    try {
      if (action === "delete") {
        await apiRequest(`/superadmin/societies/${society.id}`, {
          method: "DELETE",
          body: JSON.stringify({ confirmSlug: slugInput.trim() }),
        });
        toast.success(`Offboarded & deleted ${society.name}`);
        setSelectedSociety(null);
      } else {
        const nextStatus = action === "suspend" ? "suspended" : "active";
        await apiRequest(`/superadmin/societies/${society.id}`, {
          method: "PATCH",
          body: JSON.stringify({ status: nextStatus }),
        });
        toast.success(`${society.name} is now ${nextStatus}`);
      }
      setSlugConfirm(null);
      setSlugInput("");
      await loadSocieties();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Action failed");
    }
  }

  async function handleRecoverChairman(e: FormEvent) {
    e.preventDefault();
    if (!recoveryTarget) return;
    const normalized = normalizeIndianMobile(recMobile);
    if (!normalized) {
      toast.error(INVALID_MOBILE_MSG);
      return;
    }
    try {
      const res = await apiRequest<{ tempPassword?: string | null }>(
        `/superadmin/societies/${recoveryTarget.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            recoveryChairmanName: recName,
            recoveryChairmanMobile: normalized,
            ...(recPassword.trim() ? { recoveryChairmanPassword: recPassword.trim() } : {}),
          }),
        },
      );
      toast.success(
        res.tempPassword
          ? `Assigned Chairman for ${recoveryTarget.name} — Temp password: ${res.tempPassword}`
          : `Assigned Chairman for ${recoveryTarget.name}`,
      );
      setRecoveryTarget(null);
      setRecName("");
      setRecMobile("");
      setRecPassword("");
      await loadSocieties();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Recovery failed");
    }
  }

  async function handleExport(s: SocietyRow) {
    try {
      const data = await apiRequest(`/superadmin/societies/${s.id}/export`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${s.slug}-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`Exported ${s.slug} backup`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Export failed");
    }
  }

  const totalFlats = societies.reduce((sum, s) => sum + s.flatCount, 0);
  const totalMembers = societies.reduce((sum, s) => sum + s.memberCount, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Platform Superadmin"
        subtitle="Onboard societies, manage plans, recover admins, and export data"
        action={
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => openAuditLog("")}
              className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-800"
            >
              <History className="h-4 w-4" />
              Audit Log
            </button>
            <button
              onClick={() => {
                setChairmanPassword(generateTempPassword());
                setShowAdd(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              Onboard Society
            </button>
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Total Societies" value={societies.length} icon={ShieldCheck} tone="indigo" />
        <StatCard label="Total Flats" value={totalFlats} icon={Building2} tone="emerald" />
        <StatCard label="Total Members" value={totalMembers} icon={Users} tone="amber" />
      </div>

      <Modal
        open={showAdd}
        onClose={() => setShowAdd(false)}
        title="Onboard New Society"
        subtitle="Create a housing society and its initial Chairman account"
        maxWidth="max-w-2xl"
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Society Details
          </h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              required
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="Slug (e.g. sai-pooja)"
              className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
            />
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Society Name"
              className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
            />
            <input
              value={registrationNo}
              onChange={(e) => setRegistrationNo(e.target.value)}
              placeholder="Registration No (optional)"
              className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
            />
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Address"
              className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
            />
            <input
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="City"
              className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
            />
            <input
              value={upiId}
              onChange={(e) => setUpiId(e.target.value)}
              placeholder="Society UPI ID"
              className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
            />
          </div>

          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Initial Chairman
          </h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              required
              value={chairmanName}
              onChange={(e) => setChairmanName(e.target.value)}
              placeholder="Chairman Name"
              className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
            />
            <input
              required
              inputMode="numeric"
              maxLength={10}
              value={chairmanMobile}
              onChange={(e) => setChairmanMobile(digitsOnly10(e.target.value))}
              placeholder="Chairman 10-digit mobile"
              className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
            />
            <input
              value={chairmanFlatNo}
              onChange={(e) => setChairmanFlatNo(e.target.value)}
              placeholder="Flat No (optional, e.g. 101)"
              className="rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-700"
            />
            <div className="flex gap-1.5">
              <input
                required
                value={chairmanPassword}
                onChange={(e) => setChairmanPassword(e.target.value)}
                placeholder="Initial Password"
                className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-transparent px-3 py-2 font-mono text-sm dark:border-slate-700"
              />
              <button
                type="button"
                onClick={() => setChairmanPassword(generateTempPassword())}
                className="rounded-xl border border-slate-300 px-2.5 py-2 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                title="Generate random password"
              >
                <RefreshCw className="h-4 w-4" />
              </button>
            </div>
            <select
              value={plan}
              onChange={(e) => setPlan(e.target.value)}
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 sm:col-span-2"
            >
              <option value="starter">Starter (≤30 flats)</option>
              <option value="growth">Growth (51–150 flats)</option>
              <option value="large">Large (151+ flats)</option>
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Create Society & Chairman
            </button>
          </div>
        </form>
      </Modal>

      {recoveryTarget && (
        <form
          onSubmit={handleRecoverChairman}
          className="space-y-3 rounded-2xl bg-amber-50 p-5 ring-1 ring-amber-200 dark:bg-amber-500/10 dark:ring-amber-500/30"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
              Chairman Access & Password Recovery — {recoveryTarget.name}
            </p>
            <select
              value={selectedChairMobile}
              onChange={(e) => handleSelectChair(e.target.value)}
              className="rounded-xl border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
            >
              {recoveryTarget.chairmen.map((ch) => (
                <option key={ch.memberId} value={ch.mobile}>
                  Existing: {ch.name} ({ch.mobile})
                </option>
              ))}
              <option value="__new__">+ Assign New Chairman</option>
            </select>
          </div>
          <div className="grid gap-3 sm:grid-cols-4">
            <input
              required
              value={recName}
              onChange={(e) => setRecName(e.target.value)}
              placeholder="Chairman Name"
              className="rounded-xl border border-amber-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
            <input
              required
              inputMode="numeric"
              maxLength={10}
              value={recMobile}
              onChange={(e) => setRecMobile(digitsOnly10(e.target.value))}
              placeholder="Chairman 10-digit mobile"
              className="rounded-xl border border-amber-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
            <input
              value={recPassword}
              onChange={(e) => setRecPassword(e.target.value)}
              placeholder="New Password (optional)"
              className="rounded-xl border border-amber-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
            />
            <div className="flex gap-2">
              <button
                type="submit"
                className="flex-1 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700"
              >
                {selectedChairMobile === "__new__" ? "Assign Chairman" : "Update / Reset"}
              </button>
              <button
                type="button"
                onClick={() => setRecoveryTarget(null)}
                className="rounded-xl bg-white px-3 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                Cancel
              </button>
            </div>
          </div>
        </form>
      )}

      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 text-slate-400" />
        <input
          value={societySearch}
          onChange={(e) => setSocietySearch(e.target.value)}
          placeholder="Search society name, slug, city..."
          className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-10 pr-4 text-sm text-slate-900 shadow-2xs placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none dark:border-slate-800 dark:bg-slate-900 dark:text-white"
        />
      </div>

      {loading ? (
        <LoadingCards count={4} />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {societies
            .filter((s) => {
              if (!societySearch.trim()) return true;
              const q = societySearch.toLowerCase();
              return (
                s.name.toLowerCase().includes(q) ||
                s.slug.toLowerCase().includes(q) ||
                s.city.toLowerCase().includes(q)
              );
            })
            .map((s) => (
            <div
              key={s.id}
              onClick={() => setSelectedSociety(s)}
              className="group flex cursor-pointer flex-col justify-between rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 transition hover:shadow-md dark:bg-slate-900 dark:ring-slate-800"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate font-bold text-slate-900 group-hover:text-indigo-600 dark:text-white dark:group-hover:text-indigo-400">
                      {s.name}
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      <code>{s.slug}</code> · {s.city || "India"}
                    </p>
                  </div>
                  <StatusBadge status={s.status === "suspended" ? "rejected" : "verified"} />
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
                <span className="text-slate-500 dark:text-slate-400">
                  {s.flatCount} flats · {s.memberCount} members ·{" "}
                  <span className="capitalize font-medium text-slate-700 dark:text-slate-200">
                    {s.plan}
                  </span>
                </span>
                <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                  Details →
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Society Detail Modal */}
      <Modal
        open={Boolean(selectedSociety)}
        onClose={() => setSelectedSociety(null)}
        title={selectedSociety?.name || "Society Details"}
        subtitle={
          selectedSociety
            ? `Slug: ${selectedSociety.slug} · ${selectedSociety.city || "India"}`
            : undefined
        }
        maxWidth="max-w-lg"
      >
        {selectedSociety && (
          <div className="space-y-4">
            <div className="space-y-2.5 rounded-xl bg-slate-50 p-4 text-xs dark:bg-slate-800/70">
              <div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Flats Usage</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {selectedSociety.flatCount} / {selectedSociety.planLimits?.maxFlats ?? 30}
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                  <div
                    className="h-full rounded-full bg-indigo-600"
                    style={{
                      width: `${Math.min(100, Math.round((selectedSociety.flatCount / (selectedSociety.planLimits?.maxFlats || 30)) * 100))}%`,
                    }}
                  />
                </div>
              </div>
              <div>
                <div className="flex justify-between">
                  <span className="text-slate-500 dark:text-slate-400">Members Usage</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {selectedSociety.memberCount} / {selectedSociety.planLimits?.maxMembers ?? 60}
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                  <div
                    className="h-full rounded-full bg-emerald-600"
                    style={{
                      width: `${Math.min(100, Math.round((selectedSociety.memberCount / (selectedSociety.planLimits?.maxMembers || 60)) * 100))}%`,
                    }}
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-500 dark:text-slate-400">
                <span>
                  {selectedSociety.billCount ?? 0} bills · {selectedSociety.expenseCount ?? 0} expenses
                  {selectedSociety.upiId ? ` · UPI: ${selectedSociety.upiId}` : ""}
                </span>
                <select
                  value={selectedSociety.plan}
                  onChange={(e) => handlePlanChange(selectedSociety, e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <option value="starter">Starter (30 flats)</option>
                  <option value="growth">Growth (150 flats)</option>
                  <option value="large">Large (1000 flats)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => {
                  openRecovery(selectedSociety);
                  setSelectedSociety(null);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300"
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                Chairman / Recovery
              </button>
              <button
                onClick={() => {
                  openAuditLog(selectedSociety.id);
                  setSelectedSociety(null);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-500/15 dark:text-indigo-300"
              >
                <History className="h-3.5 w-3.5" />
                Audit Log
              </button>
              <button
                onClick={() => handleExport(selectedSociety)}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
              >
                <Download className="h-3.5 w-3.5" />
                Export JSON
              </button>
              <button
                onClick={() => {
                  setSlugInput("");
                  setSlugConfirm({
                    society: selectedSociety,
                    action: selectedSociety.status === "suspended" ? "activate" : "suspend",
                  });
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                  selectedSociety.status === "suspended"
                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                    : "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
                }`}
              >
                {selectedSociety.status === "suspended" ? "Activate" : "Suspend"}
              </button>
              <button
                onClick={() => {
                  setSlugInput("");
                  setSlugConfirm({ society: selectedSociety, action: "delete" });
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete / Offboard
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Superadmin 2FA Security Card */}
      <div className="rounded-2xl bg-white p-5 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Superadmin 2FA (TOTP Authenticator)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {totpEnabled
                ? `Protected — 6-digit authenticator required on sign-in.${
                    typeof authUser?.totpBackupCodesRemaining === "number"
                      ? ` (${authUser.totpBackupCodesRemaining} backup code(s) remaining)`
                      : ""
                  }`
                : "Recommended: protect your master Superadmin account with Google Authenticator / Authy."}
            </p>
          </div>
          {totpEnabled ? (
            <button
              onClick={() => {
                setDisableTotpPassword("");
                setShowDisableTotp(true);
              }}
              className="rounded-xl bg-rose-50 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300"
            >
              Disable 2FA
            </button>
          ) : (
            <button
              onClick={handleStartTotpSetup}
              className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Enable 2FA
            </button>
          )}
        </div>

        {backupCodes && (
          <div className="mt-4 rounded-xl bg-amber-50 p-4 text-xs ring-1 ring-amber-200 dark:bg-amber-500/10 dark:ring-amber-500/30">
            <div className="flex items-center justify-between gap-2">
              <p className="font-bold text-amber-900 dark:text-amber-200">
                Save Your 8 One-Time 2FA Backup Codes
              </p>
              <button
                type="button"
                onClick={() => setBackupCodes(null)}
                className="font-semibold text-amber-700 underline dark:text-amber-300"
              >
                Dismiss
              </button>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {backupCodes.map((c) => (
                <code
                  key={c}
                  className="rounded-lg bg-white px-2 py-1 text-center font-mono font-bold text-slate-800 ring-1 ring-amber-200 dark:bg-slate-900 dark:text-amber-200 dark:ring-amber-500/30"
                >
                  {c}
                </code>
              ))}
            </div>
          </div>
        )}

        {totpSetup && !totpEnabled && (
          <form
            onSubmit={handleEnableTotp}
            className="mt-4 flex flex-col gap-4 rounded-xl bg-slate-50 p-4 text-xs dark:bg-slate-800/70 sm:flex-row sm:items-center"
          >
            <img
              src={totpSetup.qrDataUrl}
              alt="2FA QR Code"
              className="h-36 w-36 shrink-0 rounded-xl bg-white p-1.5 ring-1 ring-slate-200"
            />
            <div className="min-w-0 flex-1 space-y-3">
              <p className="text-slate-700 dark:text-slate-200">
                Scan this QR code in <strong>Google Authenticator</strong> or <strong>Authy</strong>,
                or enter the setup key manually:
              </p>
              <code className="inline-block break-all rounded-lg bg-white px-2.5 py-1 font-mono text-xs font-bold text-indigo-700 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-indigo-300 dark:ring-slate-700">
                {totpSetup.secret}
              </code>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  required
                  type="password"
                  value={totpPassword}
                  onChange={(e) => setTotpPassword(e.target.value)}
                  placeholder="Current password"
                  className="w-44 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
                <input
                  required
                  inputMode="numeric"
                  maxLength={6}
                  value={totpVerifyCode}
                  onChange={(e) => setTotpVerifyCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder="Enter 6-digit code"
                  className="w-44 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  Verify & Activate
                </button>
                <button
                  type="button"
                  onClick={() => setTotpSetup(null)}
                  className="rounded-xl bg-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200"
                >
                  Cancel
                </button>
              </div>
            </div>
          </form>
        )}
      </div>

      {/* Support Inbox moved to /superadmin/tickets */}

      <Modal
        open={showAudit}
        onClose={() => setShowAudit(false)}
        title="Society-Wise Audit Log"
        subtitle="Filter security, recovery, and billing actions by society"
        maxWidth="max-w-xl"
      >
        <div className="mb-3">
          <select
            value={auditSocietyId}
            onChange={(e) => openAuditLog(e.target.value)}
            className={inputCls}
          >
            <option value="">All Societies & Platform</option>
            {societies.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.slug})
              </option>
            ))}
          </select>
        </div>
        {auditLoading ? (
          <LoadingCards count={1} />
        ) : auditLogs.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No audit events recorded for this selection yet.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
            {auditLogs.map((log) => {
              const formatted = formatAuditLog(log);
              return (
                <div key={log.id} className="space-y-0.5 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {formatted.title}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {new Date(log.createdAt).toLocaleString("en-IN")}
                    </span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">{formatted.summary}</p>
                  <p className="text-[11px] text-slate-400">
                    {log.societyName ? `${log.societyName} · ` : "Platform · "}
                    By <span className="font-medium text-slate-600 dark:text-slate-300">{log.actorName}</span>
                    {log.actorRole ? ` (${log.actorRole})` : ""}
                  </p>
                </div>
              );
            })}
          </div>
        )}
        <Pagination
          pagination={auditPagination}
          onPageChange={(next) => loadAuditPage(auditSocietyId, next)}
        />
      </Modal>

      <Modal
        open={Boolean(slugConfirm)}
        onClose={() => setSlugConfirm(null)}
        title={
          slugConfirm?.action === "delete"
            ? "Offboard & Delete Society?"
            : slugConfirm?.action === "suspend"
              ? "Suspend Society?"
              : "Activate Society?"
        }
        subtitle={`Type "${slugConfirm?.society.slug}" below to confirm`}
        maxWidth="max-w-sm"
      >
        <form onSubmit={confirmSlugAction} className="space-y-4">
          <p className="text-xs text-slate-600 dark:text-slate-300">
            {slugConfirm?.action === "delete"
              ? `This will permanently delete ${slugConfirm.society.name} and all its flats, bills, payments, and members.`
              : `This will ${slugConfirm?.action} portal access for ${slugConfirm?.society.name}.`}
          </p>
          <input
            required
            value={slugInput}
            onChange={(e) => setSlugInput(e.target.value)}
            placeholder={`Type ${slugConfirm?.society.slug || "slug"}`}
            className={inputCls}
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setSlugConfirm(null)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                slugInput.trim().toLowerCase() !== (slugConfirm?.society.slug || "").toLowerCase()
              }
              className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Confirm {slugConfirm?.action}
            </button>
          </div>
        </form>
      </Modal>
      <Modal
        open={showDisableTotp}
        onClose={() => setShowDisableTotp(false)}
        title="Disable Superadmin 2FA"
        subtitle="Enter your current password to confirm disabling 2FA."
        maxWidth="max-w-md"
      >
        <form onSubmit={handleDisableTotp} className="space-y-4">
          <input
            required
            autoFocus
            type="password"
            value={disableTotpPassword}
            onChange={(e) => setDisableTotpPassword(e.target.value)}
            placeholder="Current password"
            className={inputCls}
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowDisableTotp(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
            >
              Disable 2FA
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
