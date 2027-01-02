import { Trash2, Upload } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { apiRequest } from "../api/client";
import { uploadRawAsset } from "../lib/letterPdf";
import { useAuthStore } from "../store/authStore";
import { toast } from "../store/toastStore";
import Modal from "./Modal";
import ProtectedImage from "./ProtectedImage";
import { inputCls, labelCls } from "./ui";

interface LetterheadData {
  nameEn: string;
  nameMr: string;
  regNoEn: string;
  regNoMr: string;
  addressEn: string;
  addressMr: string;
  email: string;
  phone: string;
  refPrefix: string;
  logoKey: string | null;
  watermarkKey: string | null;
  watermarkOpacity?: number;
  sealKey: string | null;
  signatures: {
    chairman?: string | null;
    secretary?: string | null;
    treasurer?: string | null;
  };
}

interface Props {
  open: boolean;
  onClose: () => void;
}

export default function LetterheadSettingsModal({ open, onClose }: Props) {
  const role = useAuthStore((s) => s.role);
  const isChairman = role === "chairman";
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingSlot, setUploadingSlot] = useState<string | null>(null);
  const [form, setForm] = useState<LetterheadData>({
    nameEn: "",
    nameMr: "",
    regNoEn: "",
    regNoMr: "",
    addressEn: "",
    addressMr: "",
    email: "",
    phone: "",
    refPrefix: "CHS",
    logoKey: null,
    watermarkKey: null,
    watermarkOpacity: 22,
    sealKey: null,
    signatures: {},
  });

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    apiRequest<{ letterhead: LetterheadData }>("/documents/settings")
      .then((res) => {
        setForm({
          ...res.letterhead,
          watermarkOpacity: res.letterhead.watermarkOpacity ?? 22,
          signatures: res.letterhead.signatures || {},
        });
      })
      .catch((err) => toast.error(err instanceof Error ? err.message : "Failed to load letterhead settings"))
      .finally(() => setLoading(false));
  }, [open]);

  async function handleFileUpload(
    file: File | undefined,
    folder: "letterhead" | "seal" | "signatures",
    slot: "logo" | "watermark" | "seal" | "sig_chairman" | "sig_secretary" | "sig_treasurer",
  ) {
    if (!file) return;
    setUploadingSlot(slot);
    try {
      const key = await uploadRawAsset(file, folder);
      setForm((prev) => {
        if (slot === "logo") return { ...prev, logoKey: key };
        if (slot === "watermark") return { ...prev, watermarkKey: key };
        if (slot === "seal") return { ...prev, sealKey: key };
        if (slot === "sig_chairman") return { ...prev, signatures: { ...prev.signatures, chairman: key } };
        if (slot === "sig_secretary") return { ...prev, signatures: { ...prev.signatures, secretary: key } };
        return { ...prev, signatures: { ...prev.signatures, treasurer: key } };
      });
      toast.success("Image uploaded — click Save to apply");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploadingSlot(null);
    }
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await apiRequest("/documents/settings", {
        method: "PUT",
        body: JSON.stringify(form),
      });
      toast.success("Letterhead settings saved");
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save letterhead settings");
    } finally {
      setSaving(false);
    }
  }

  function renderAssetUploader(
    label: string,
    hint: string,
    currentKey: string | null | undefined,
    folder: "letterhead" | "seal" | "signatures",
    slot: "logo" | "watermark" | "seal" | "sig_chairman" | "sig_secretary" | "sig_treasurer",
    onClear: () => void,
  ) {
    return (
      <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">{label}</p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">{hint}</p>
          </div>
          {currentKey && (
            <button
              type="button"
              onClick={onClear}
              className="rounded-lg p-1 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10"
              title="Remove image"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        {currentKey && (
          <div className="flex h-16 items-center justify-center rounded-lg bg-slate-50 p-1.5 dark:bg-slate-800/70">
            <ProtectedImage
              fileKey={currentKey}
              alt={label}
              className="max-h-14 object-contain"
              zoomable={false}
            />
          </div>
        )}
        {slot === "watermark" && currentKey && (
          <div className="space-y-1 pt-1">
            <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300">
              <span className="font-medium">Watermark Opacity</span>
              <span className="font-mono font-semibold">{form.watermarkOpacity ?? 22}%</span>
            </div>
            <input
              type="range"
              min={5}
              max={100}
              step={5}
              value={form.watermarkOpacity ?? 22}
              onChange={(e) => setForm((p) => ({ ...p, watermarkOpacity: Number(e.target.value) }))}
              className="w-full accent-indigo-600"
            />
            <p className="text-[10px] text-slate-400">
              Use 20–30% for normal photos, 100% if your image is already faded.
            </p>
          </div>
        )}
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-100 px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700">
          <Upload className="h-3.5 w-3.5" />
          {uploadingSlot === slot ? "Uploading..." : currentKey ? "Replace Image" : "Upload PNG/JPG"}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            disabled={uploadingSlot !== null}
            onChange={(e) => {
              void handleFileUpload(e.target.files?.[0], folder, slot);
              e.target.value = "";
            }}
          />
        </label>
      </div>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Letterhead Settings"
      subtitle="Bilingual society letterhead, reference prefix, watermark, seal & signatures (seals/signatures are restricted to committee only)"
      maxWidth="max-w-2xl"
    >
      {loading ? (
        <p className="py-8 text-center text-xs text-slate-500">Loading settings...</p>
      ) : (
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Society Name (English)</label>
              <input
                value={form.nameEn}
                onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
                placeholder="Sai Pooja Co-Op. Housing Society Ltd."
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Society Name (Marathi)</label>
              <input
                value={form.nameMr}
                onChange={(e) => setForm({ ...form, nameMr: e.target.value })}
                placeholder="साई पुजा को.ऑप.हौसिंग सोसायटी लि."
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Registration No. (English)</label>
              <input
                value={form.regNoEn}
                onChange={(e) => setForm({ ...form, regNoEn: e.target.value })}
                placeholder="N.B.O.M. / CIDCO / HSG / (T.C.) / 9632 / JTR / Year 2022-2023"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Registration No. (Marathi)</label>
              <input
                value={form.regNoMr}
                onChange={(e) => setForm({ ...form, regNoMr: e.target.value })}
                placeholder="एन.बी.ओ.एम./सिडको/एच.एस.जी./(टी.सी.)/१६३२/जे.टी.आर./वर्ष २०२२-२०२३"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Address (English)</label>
              <input
                value={form.addressEn}
                onChange={(e) => setForm({ ...form, addressEn: e.target.value })}
                placeholder="Plot No. 24, Sector 3, Karanjade, Panvel-410 206, Navi Mumbai."
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Address (Marathi)</label>
              <input
                value={form.addressMr}
                onChange={(e) => setForm({ ...form, addressMr: e.target.value })}
                placeholder="प्लॉट नं. २४, सेक्टर ३, करंजाडे, पनवेल-४१०२०६, नवी मुंबई"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Official Email</label>
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="saipoojasoc@gmail.com"
                className={inputCls}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className={labelCls}>Office Phone</label>
                <input
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  placeholder="Optional"
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls}>Ref. Prefix</label>
                <input
                  required
                  maxLength={12}
                  value={form.refPrefix}
                  onChange={(e) => setForm({ ...form, refPrefix: e.target.value.toUpperCase() })}
                  placeholder="SPCHS"
                  className={`${inputCls} font-mono uppercase`}
                />
              </div>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {renderAssetUploader(
              "Building Photo / Logo",
              "Shown top-left of the letterhead",
              form.logoKey,
              "letterhead",
              "logo",
              () => setForm((p) => ({ ...p, logoKey: null })),
            )}
            {renderAssetUploader(
              "Watermark Image (Optional)",
              "Shown centered at light opacity",
              form.watermarkKey,
              "letterhead",
              "watermark",
              () => setForm((p) => ({ ...p, watermarkKey: null })),
            )}
            {isChairman &&
              renderAssetUploader(
                "Society Seal / Stamp (Restricted)",
                "Chairman only. Transparent PNG recommended.",
                form.sealKey,
                "seal",
                "seal",
                () => setForm((p) => ({ ...p, sealKey: null })),
              )}
            {isChairman &&
              renderAssetUploader(
                "Chairman Signature (Restricted)",
                "Chairman only. Transparent PNG recommended.",
                form.signatures.chairman,
                "signatures",
                "sig_chairman",
                () => setForm((p) => ({ ...p, signatures: { ...p.signatures, chairman: null } })),
              )}
            {renderAssetUploader(
              "Secretary Signature (Restricted)",
              "Transparent PNG recommended. Committee-only asset.",
              form.signatures.secretary,
              "signatures",
              "sig_secretary",
              () => setForm((p) => ({ ...p, signatures: { ...p.signatures, secretary: null } })),
            )}
            {isChairman &&
              renderAssetUploader(
                "Treasurer Signature (Restricted)",
                "Chairman only. Optional transparent PNG.",
                form.signatures.treasurer,
                "signatures",
                "sig_treasurer",
                () => setForm((p) => ({ ...p, signatures: { ...p.signatures, treasurer: null } })),
              )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || uploadingSlot !== null}
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Letterhead Settings"}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
