import { BellRing, Camera, KeyRound, Save, User } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import AvatarCropModal from "../components/AvatarCropModal";
import ProtectedImage from "../components/ProtectedImage";
import { PageHeader, StatusBadge } from "../components/ui";
import { uploadCompressedImage } from "../lib/compressImage";
import { formatDate } from "../lib/format";
import { digitsOnly10, INVALID_MOBILE_MSG, normalizeIndianMobile } from "../lib/phone";
import {
  getPushStatus,
  sendTestPush,
  subscribeToPush,
  unsubscribeFromPush,
} from "../lib/pushNotifications";
import { useAuthStore } from "../store/authStore";
import { useLangStore, useT } from "../store/langStore";
import { toast } from "../store/toastStore";

export default function ProfilePage() {
  const {
    user,
    society,
    role,
    flatNo,
    flatOwnerName,
    validFrom,
    validTo,
    directoryOptIn,
    updateUser,
    setDirectoryOptIn,
  } = useAuthStore();
  const lang = useLangStore((s) => s.lang);
  const t = useT();

  const [name, setName] = useState(user?.name || "");
  const [nameMr, setNameMr] = useState(user?.nameMr || "");
  const [mobile, setMobile] = useState(user?.mobile || "");
  const [avatarKey, setAvatarKey] = useState<string | null>(user?.avatarKey ?? null);
  const [pendingAvatarFile, setPendingAvatarFile] = useState<File | null>(null);
  const [uploadStatus, setUploadStatus] = useState("");
  const [saving, setSaving] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [savingPass, setSavingPass] = useState(false);

  const [pushState, setPushState] = useState<{
    supported: boolean;
    configured: boolean;
    subscribed: boolean;
  }>({ supported: false, configured: false, subscribed: false });
  const [pushBusy, setPushBusy] = useState(false);

  useEffect(() => {
    getPushStatus()
      .then((s) =>
        setPushState({
          supported: s.supported,
          configured: s.configured,
          subscribed: s.subscribed,
        }),
      )
      .catch(() => {});
  }, []);

  async function handleEnablePush() {
    setPushBusy(true);
    try {
      await subscribeToPush();
      setPushState((s) => ({ ...s, subscribed: true }));
      toast.success(t("common.pushEnabled"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.pushFailed"));
    } finally {
      setPushBusy(false);
    }
  }

  async function handleDisablePush() {
    setPushBusy(true);
    try {
      await unsubscribeFromPush();
      setPushState((s) => ({ ...s, subscribed: false }));
      toast.success(t("profile.toastSaved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    } finally {
      setPushBusy(false);
    }
  }

  async function handleTestPush() {
    setPushBusy(true);
    try {
      const res = await sendTestPush();
      toast.success(
        res.sent > 0
          ? `${t("common.notifications")}: ${res.sent}`
          : t("common.allCaughtUp"),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    } finally {
      setPushBusy(false);
    }
  }

  async function handleAvatarConfirm(croppedFile: File) {
    setUploadStatus(t("common.uploading"));
    try {
      const res = await uploadCompressedImage(croppedFile, "avatars");
      setAvatarKey(res.key);
      setUploadStatus(
        `${Math.round(res.originalBytes / 1024)} KB → ${Math.round(res.compressedBytes / 1024)} KB`,
      );
      const updated = await apiRequest<{
        user: { id: string; name: string; mobile: string; avatarKey?: string | null };
      }>("/auth/profile", {
        method: "PATCH",
        body: JSON.stringify({ avatarKey: res.key }),
      });
      updateUser(updated.user);
      setPendingAvatarFile(null);
      toast.success(t("profile.toastPhotoUpdated"));
    } catch (err) {
      setUploadStatus(err instanceof Error ? err.message : t("error.API_ERROR"));
      toast.error(t("error.API_ERROR"));
    }
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    const normalized = normalizeIndianMobile(mobile);
    if (!normalized) {
      toast.error(t("login.invalidMobile"));
      return;
    }
    setSaving(true);
    try {
      const res = await apiRequest<{
        user: {
          id: string;
          name: string;
          nameMr?: string | null;
          mobile: string;
          avatarKey?: string | null;
        };
        directoryOptIn?: boolean;
      }>("/auth/profile", {
        method: "PATCH",
        body: JSON.stringify({
          name,
          nameMr: nameMr.trim() || null,
          mobile: normalized,
          avatarKey,
          directoryOptIn,
        }),
      });
      updateUser(res.user);
      setNameMr(res.user.nameMr || "");
      setMobile(res.user.mobile);
      toast.success(t("profile.toastSaved"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    } finally {
      setSaving(false);
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setSavingPass(true);
    try {
      const res = await apiRequest<{
        user: {
          id: string;
          name: string;
          mobile: string;
          avatarKey?: string | null;
          mustChangePassword?: boolean;
        };
      }>("/auth/profile", {
        method: "PATCH",
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      updateUser(res.user);
      setCurrentPassword("");
      setNewPassword("");
      toast.success(t("profile.toastPasswordChanged"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("error.API_ERROR"));
    } finally {
      setSavingPass(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("profile.title")}
        subtitle={`${society?.name || ""}${flatNo ? ` · ${t("common.flat")} ${flatNo}` : ""}${role === "tenant" && flatOwnerName ? ` · Owner: ${flatOwnerName}` : ""} · ${t("profile.subtitle")}`}
      />

      {user?.mustChangePassword && (
        <div className="rounded-2xl bg-amber-50 p-4 text-xs font-semibold text-amber-900 ring-1 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-500/30">
          Security notice: You signed in with a temporary initial password. Please set a new password below before accessing the rest of the portal.
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Profile Info & Picture */}
        <form
          onSubmit={handleSaveProfile}
          className="space-y-5 rounded-2xl bg-white p-6 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800"
        >
          <div className="flex items-center gap-4">
            <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-2xl bg-indigo-50 ring-1 ring-slate-200 dark:bg-indigo-500/15 dark:ring-slate-700">
              {avatarKey ? (
                <ProtectedImage
                  fileKey={avatarKey}
                  alt={user?.name || "Profile"}
                  className="h-full w-full object-cover"
                  zoomable={true}
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-indigo-500">
                  <User className="h-8 w-8" />
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-semibold text-slate-900 dark:text-white">{user?.name}</h2>
                {role && <StatusBadge status={role} />}
                {flatNo && (
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                    Flat {flatNo}
                  </span>
                )}
              </div>
              {role === "tenant" && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {flatOwnerName ? `Owner: ${flatOwnerName} · ` : ""}
                  {validFrom ? `Tenancy: ${formatDate(validFrom.slice(0, 10), lang)}` : ""}
                  {validFrom ? ` → ${validTo ? formatDate(validTo.slice(0, 10), lang) : "Ongoing"}` : ""}
                </p>
              )}
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700">
                <Camera className="h-3.5 w-3.5" />
                Change Photo
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) setPendingAvatarFile(f);
                    e.currentTarget.value = "";
                  }}
                />
              </label>
              {uploadStatus && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">{uploadStatus}</p>
              )}
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400">
                Full Name
              </label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2 text-sm focus:border-indigo-500 focus:outline-none dark:border-slate-700"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400">
                Name in Marathi / मराठीतील नाव (optional)
              </label>
              <input
                value={nameMr}
                onChange={(e) => setNameMr(e.target.value)}
                placeholder="उदा. रोशन पाटील (used on Marathi official letters)"
                className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2 text-sm focus:border-indigo-500 focus:outline-none dark:border-slate-700"
              />
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Used permanently on Marathi No Dues, NOC, and signature blocks so your exact spelling matches Aadhaar / Share Certificate.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400">
                Mobile Number
              </label>
              <input
                required
                inputMode="numeric"
                maxLength={10}
                value={mobile}
                onChange={(e) => setMobile(digitsOnly10(e.target.value))}
                placeholder="10-digit Indian mobile"
                className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2 text-sm focus:border-indigo-500 focus:outline-none dark:border-slate-700"
              />
            </div>

            {role !== "superadmin" && (
              <label className="flex items-center gap-2.5 pt-1 text-xs font-medium text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={directoryOptIn}
                  onChange={(e) => setDirectoryOptIn(e.target.checked)}
                />
                Show my mobile number to other residents in the Members Directory
              </label>
            )}
          </div>

          <button
            disabled={saving}
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {saving ? "Saving..." : "Save Profile"}
          </button>
        </form>

        {/* Change Password */}
        <form
          onSubmit={handleChangePassword}
          className="space-y-4 rounded-2xl bg-white p-6 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800"
        >
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Change Password
            </h2>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400">
              Current Password
            </label>
            <input
              required
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2 text-sm focus:border-indigo-500 focus:outline-none dark:border-slate-700"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400">
              New Password (min 6 characters)
            </label>
            <input
              required
              type="password"
              minLength={6}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 bg-transparent px-3.5 py-2 text-sm focus:border-indigo-500 focus:outline-none dark:border-slate-700"
            />
          </div>

          <button
            disabled={savingPass}
            type="submit"
            className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-indigo-600 dark:hover:bg-indigo-700"
          >
            {savingPass ? "Updating..." : "Update Password"}
          </button>
        </form>
      </div>

      <div className="rounded-2xl bg-white p-6 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
        <div className="flex items-center gap-2">
          <BellRing className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Lock-Screen Push Alerts (Web Push)
          </h3>
        </div>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Get instant phone notifications when monthly bills are generated, payments are verified,
          or new notices are posted — even when the app is closed.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {!pushState.supported ? (
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Push notifications require a modern browser (or Add to Home Screen on iOS 16.4+).
            </span>
          ) : !pushState.configured ? (
            <span className="text-xs text-amber-600 dark:text-amber-400">
              Server VAPID keys are not set yet.
            </span>
          ) : pushState.subscribed ? (
            <>
              <button
                type="button"
                disabled={pushBusy}
                onClick={handleTestPush}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                Send Test Alert
              </button>
              <button
                type="button"
                disabled={pushBusy}
                onClick={handleDisablePush}
                className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 disabled:opacity-50 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                Disable on This Device
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={pushBusy}
              onClick={handleEnablePush}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {pushBusy ? "Enabling..." : "Enable Lock-Screen Alerts"}
            </button>
          )}
        </div>
      </div>

      <AvatarCropModal
        file={pendingAvatarFile}
        onCancel={() => setPendingAvatarFile(null)}
        onConfirm={handleAvatarConfirm}
      />
    </div>
  );
}
