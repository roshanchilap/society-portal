import {
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Phone,
  ShieldCheck,
  User,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { Navigate } from "react-router-dom";
import { apiRequest } from "../api/client";
import Modal from "../components/Modal";
import { digitsOnly10, normalizeIndianMobile } from "../lib/phone";
import { useAuthStore } from "../store/authStore";
import { useLangStore, useT } from "../store/langStore";

export default function LoginPage() {
  const { token, role, login, acceptInvite } = useAuthStore();
  const { lang, toggleLang } = useLangStore();
  const t = useT();
  const [mode, setMode] = useState<"login" | "invite">("login");
  const [societySlug, setSocietySlug] = useState("");
  const [mobile, setMobile] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [totpRequired, setTotpRequired] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [showForgot, setShowForgot] = useState(false);
  const [forgotMsg, setForgotMsg] = useState("");
  const [forgotBusy, setForgotBusy] = useState(false);

  if (token) return <Navigate to={role === "superadmin" ? "/superadmin" : "/dashboard"} replace />;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    const normalizedMobile = normalizeIndianMobile(mobile);
    if (!normalizedMobile) {
      setError(t("login.invalidMobile"));
      return;
    }
    setSubmitting(true);
    try {
      if (mode === "login") {
        await login(societySlug, normalizedMobile, password, totpRequired ? totpCode : undefined);
      } else {
        await acceptInvite({ societySlug, code, mobile: normalizedMobile, name, password });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : t("error.API_ERROR");
      if (
        msg.toLowerCase().includes("authenticator code") ||
        msg.toLowerCase().includes("2fa") ||
        msg.includes("ऑथेंटिकेटर")
      ) {
        setTotpRequired(true);
      }
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 lg:grid lg:grid-cols-12">
      {/* Left Brand Showcase (Desktop) */}
      <div className="relative hidden overflow-hidden bg-slate-950 px-12 py-12 text-white lg:col-span-5 lg:flex lg:flex-col lg:justify-between">
        <div className="pointer-events-none absolute -left-24 -top-24 h-96 w-96 rounded-full bg-indigo-600/25 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 -right-24 h-96 w-96 rounded-full bg-emerald-500/15 blur-3xl" />

        <div className="relative flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-600 shadow-lg shadow-indigo-600/30">
            <ShieldCheck className="h-6 w-6 text-white" />
          </div>
          <div>
            <span className="text-lg font-bold tracking-tight">{t("nav.societyPortal")}</span>
            <p className="text-xs text-slate-400">{t("login.heroSubtitle")}</p>
          </div>
        </div>

        <div className="relative space-y-6">
          <h2 className="text-3xl font-bold leading-tight tracking-tight text-white">
            {t("login.heroTitle")}
          </h2>
          <p className="text-sm leading-relaxed text-slate-300">
            {t("login.heroDesc")}
          </p>

          <ul className="space-y-3 pt-2 text-sm text-slate-200">
            {[t("login.feature1"), t("login.feature2"), t("login.feature3")].map((item) => (
              <li key={item} className="flex items-center gap-2.5">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        <p className="relative text-xs text-slate-500">{t("login.heroFooter")}</p>
      </div>

      {/* Right Auth Form */}
      <div className="relative flex min-h-screen flex-col items-center justify-center px-4 py-10 sm:px-8 lg:col-span-7">
        {/* Language Toggle before login */}
        <div className="absolute right-4 top-4 sm:right-8 sm:top-6">
          <button
            type="button"
            onClick={toggleLang}
            className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-bold text-slate-700 shadow-2xs transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            aria-label={t("nav.switchLang")}
            title={lang === "en" ? "मराठी मध्ये पहा" : "Switch to English"}
          >
            {lang === "en" ? "मराठी" : "EN"}
          </button>
        </div>

        {/* Mobile Brand Header */}
        <div className="mb-6 flex items-center gap-3 lg:hidden">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-sm">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900 dark:text-white">
              {t("nav.societyPortal")}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {t("login.heroSubtitle")}
            </p>
          </div>
        </div>

        <div className="w-full max-w-md rounded-3xl bg-white p-6 shadow-xl shadow-slate-200/50 ring-1 ring-slate-200/80 dark:bg-slate-900 dark:shadow-none dark:ring-slate-800 sm:p-8">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              {mode === "login" ? t("login.welcomeBack") : t("login.joinSociety")}
            </h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {mode === "login" ? t("login.signInSub") : t("login.inviteSub")}
            </p>
          </div>

          <div className="mt-6 grid grid-cols-2 rounded-2xl bg-slate-100 p-1 text-sm font-semibold dark:bg-slate-800">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError("");
              }}
              className={`rounded-xl py-2 transition ${
                mode === "login"
                  ? "bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white"
                  : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              }`}
            >
              {t("login.tabSignIn")}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("invite");
                setError("");
              }}
              className={`rounded-xl py-2 transition ${
                mode === "invite"
                  ? "bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white"
                  : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              }`}
            >
              {t("login.tabInvite")}
            </button>
          </div>

          {error && (
            <div className="mt-4 rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700 ring-1 ring-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:ring-rose-500/30">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                {t("login.societySlug")}
              </label>
              <div className="relative mt-1.5">
                <Building2 className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
                <input
                  required
                  value={societySlug}
                  onChange={(e) => setSocietySlug(e.target.value)}
                  placeholder={t("login.slugPlaceholder")}
                  className="w-full rounded-xl border border-slate-300 bg-slate-50/50 py-2.5 pl-10 pr-3.5 text-sm transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-3 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800/50 dark:text-white dark:focus:bg-slate-900"
                />
              </div>
            </div>

            {mode === "invite" && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    {t("login.inviteCode")}
                  </label>
                  <div className="relative mt-1.5">
                    <KeyRound className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
                    <input
                      required
                      value={code}
                      onChange={(e) => setCode(e.target.value.toUpperCase())}
                      placeholder={t("login.invitePlaceholder")}
                      className="w-full rounded-xl border border-slate-300 bg-slate-50/50 py-2.5 pl-10 pr-3.5 text-sm uppercase tracking-widest transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-3 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800/50 dark:text-white"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                    {t("login.fullName")}
                  </label>
                  <div className="relative mt-1.5">
                    <User className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
                    <input
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={t("login.namePlaceholder")}
                      className="w-full rounded-xl border border-slate-300 bg-slate-50/50 py-2.5 pl-10 pr-3.5 text-sm transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-3 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800/50 dark:text-white"
                    />
                  </div>
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                {t("login.mobileNumber")}
              </label>
              <div className="relative mt-1.5 flex">
                <span className="inline-flex items-center gap-1 rounded-l-xl border border-r-0 border-slate-300 bg-slate-100 px-3 text-xs font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  <Phone className="h-3.5 w-3.5" />
                  +91
                </span>
                <input
                  required
                  inputMode="numeric"
                  maxLength={10}
                  pattern="[6-9][0-9]{9}"
                  title={t("login.invalidMobile")}
                  value={mobile}
                  onChange={(e) => setMobile(digitsOnly10(e.target.value))}
                  placeholder={t("login.mobilePlaceholder")}
                  className="w-full rounded-r-xl border border-slate-300 bg-slate-50/50 px-3.5 py-2.5 text-sm transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-3 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800/50 dark:text-white dark:focus:bg-slate-900"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                {mode === "invite" ? t("login.createPassword") : t("login.password")}
              </label>
              <div className="relative mt-1.5">
                <Lock className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
                <input
                  required
                  type={showPassword ? "text" : "password"}
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t("login.minPasswordPlaceholder")}
                  className="w-full rounded-xl border border-slate-300 bg-slate-50/50 py-2.5 pl-10 pr-10 text-sm transition focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-3 focus:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800/50 dark:text-white dark:focus:bg-slate-900"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-3 top-2.5 rounded-md p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  aria-label={t("login.password")}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {mode === "login" && totpRequired && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {t("login.totpTitle")}
                </label>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  {t("login.totpPrompt")}
                </p>
                <input
                  required
                  inputMode="numeric"
                  maxLength={6}
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  placeholder={t("login.totpPlaceholder")}
                  className="mt-1.5 w-full rounded-xl border border-indigo-300 bg-indigo-50/40 px-3.5 py-2.5 text-center font-mono text-base font-bold tracking-widest focus:border-indigo-500 focus:outline-none dark:border-indigo-500/40 dark:bg-indigo-500/10 dark:text-white"
                />
              </div>
            )}

            <button
              disabled={submitting}
              type="submit"
              className="w-full rounded-xl bg-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-indigo-600/20 transition hover:bg-indigo-700 disabled:opacity-50"
            >
              {submitting
                ? mode === "login"
                  ? t("login.signingInBtn")
                  : t("login.joiningBtn")
                : mode === "login"
                  ? t("login.signInBtn")
                  : t("login.joinBtn")}
            </button>

            {mode === "login" && (
              <div className="pt-1 text-center">
                <button
                  type="button"
                  onClick={() => {
                    setForgotMsg("");
                    setShowForgot(true);
                  }}
                  className="text-xs font-semibold text-indigo-600 hover:text-indigo-700 dark:text-indigo-400"
                >
                  {t("login.forgotPassword")}
                </button>
              </div>
            )}
          </form>
        </div>
      </div>

      <Modal
        open={showForgot}
        onClose={() => setShowForgot(false)}
        title={t("login.forgotTitle")}
        subtitle={t("login.forgotDesc")}
        maxWidth="max-w-sm"
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const normalized = normalizeIndianMobile(mobile);
            if (!societySlug.trim() || !normalized) {
              setForgotMsg(t("login.invalidMobile"));
              return;
            }
            setForgotBusy(true);
            try {
              await apiRequest<{ message: string }>("/auth/forgot-password", {
                method: "POST",
                body: JSON.stringify({ societySlug: societySlug.trim(), mobile: normalized }),
              });
              setForgotMsg(t("login.forgotSuccess"));
            } catch (err) {
              setForgotMsg(err instanceof Error ? err.message : t("error.API_ERROR"));
            } finally {
              setForgotBusy(false);
            }
          }}
          className="space-y-4"
        >
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
              {t("login.societySlug")}
            </label>
            <input
              required
              value={societySlug}
              onChange={(e) => setSocietySlug(e.target.value)}
              placeholder={t("login.slugPlaceholder")}
              className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
              {t("login.mobileNumber")}
            </label>
            <input
              required
              inputMode="numeric"
              maxLength={10}
              value={mobile}
              onChange={(e) => setMobile(digitsOnly10(e.target.value))}
              placeholder={t("login.mobilePlaceholder")}
              className="mt-1 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800 dark:text-white"
            />
          </div>
          {forgotMsg && (
            <p className="rounded-xl bg-indigo-50 px-3 py-2 text-xs font-medium text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-200">
              {forgotMsg}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForgot(false)}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              {t("common.close")}
            </button>
            <button
              type="submit"
              disabled={forgotBusy}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {forgotBusy ? t("common.sending") : t("login.forgotSubmit")}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
