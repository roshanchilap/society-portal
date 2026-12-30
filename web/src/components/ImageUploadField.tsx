import { ImagePlus, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { uploadCompressedImage } from "../lib/compressImage";
import { useScrollLock } from "../lib/useScrollLock";
import { useT } from "../store/langStore";

export default function ImageUploadField({
  folder,
  label,
  value,
  onChange,
}: {
  folder: "complaints" | "notices" | "payments" | "avatars" | "expenses" | "vendors";
  label?: string;
  value: string | null;
  onChange: (key: string | null) => void;
}) {
  const t = useT();
  const resolvedLabel = label || t("common.uploadPhoto");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [uploading, setUploading] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  useScrollLock(zoomOpen);

  useEffect(() => {
    if (!value && previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
      setStatus("");
    }
  }, [value]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  async function handleSelect(file: File | undefined) {
    if (!file) return;
    const localUrl = URL.createObjectURL(file);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(localUrl);
    setUploading(true);
    setStatus("Compressing & uploading...");
    try {
      const res = await uploadCompressedImage(file, folder);
      onChange(res.key);
      setStatus(
        `${Math.round(res.originalBytes / 1024)} KB → ${Math.round(res.compressedBytes / 1024)} KB`,
      );
    } catch (err) {
      onChange(null);
      setStatus(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  function handleClear() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setStatus("");
    onChange(null);
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-slate-100 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700">
          <ImagePlus className="h-4 w-4" />
          {uploading ? "Uploading..." : label}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => handleSelect(e.target.files?.[0])}
          />
        </label>
        {status && (
          <span className="text-xs text-slate-500 dark:text-slate-400">{status}</span>
        )}
      </div>

      {previewUrl && (
        <div className="relative inline-flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-2 dark:border-slate-700 dark:bg-slate-800/60">
          <img
            src={previewUrl}
            alt="Preview before upload"
            onClick={() => setZoomOpen(true)}
            className="h-20 w-20 cursor-zoom-in rounded-lg object-cover ring-1 ring-slate-200 dark:ring-slate-700"
          />
          <button
            type="button"
            onClick={handleClear}
            className="inline-flex items-center gap-1 rounded-lg bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:bg-rose-500/15 dark:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Remove
          </button>
        </div>
      )}

      {zoomOpen && previewUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4"
          onClick={() => setZoomOpen(false)}
        >
          <button
            type="button"
            onClick={() => setZoomOpen(false)}
            className="absolute right-4 top-4 rounded-full bg-white/15 p-2 text-white"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={previewUrl}
            alt="Full preview"
            className="max-h-[90vh] max-w-[95vw] rounded-2xl object-contain"
          />
        </div>
      )}
    </div>
  );
}
