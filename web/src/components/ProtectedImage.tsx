import { X, ZoomIn } from "lucide-react";
import { useEffect, useState } from "react";
import { useScrollLock } from "../lib/useScrollLock";
import { useT } from "../store/langStore";

export default function ProtectedImage({
  fileKey,
  alt,
  className = "mt-3 max-h-64 rounded-xl border border-slate-200 object-cover dark:border-slate-700",
  zoomable = true,
}: {
  fileKey: string;
  alt?: string;
  className?: string;
  zoomable?: boolean;
}) {
  const t = useT();
  const [src, setSrc] = useState<string | null>(null);
  const [zoomOpen, setZoomOpen] = useState(false);
  useScrollLock(zoomOpen);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    const token = localStorage.getItem("token");
    const baseUrl = import.meta.env.VITE_API_URL || "/api";

    fetch(`${baseUrl}/files/view/${fileKey}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!active || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => {});

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [fileKey]);

  if (!src) return null;

  if (!zoomable) {
    return <img src={src} alt={alt} className={className} />;
  }

  return (
    <>
      <div className="group relative inline-block">
        <img
          src={src}
          alt={alt}
          onClick={(e) => {
            e.stopPropagation();
            setZoomOpen(true);
          }}
          className={`${className} cursor-zoom-in transition group-hover:opacity-95`}
        />
        <span className="pointer-events-none absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-lg bg-slate-950/70 px-2 py-1 text-[10px] font-semibold text-white opacity-0 transition group-hover:opacity-100">
          <ZoomIn className="h-3 w-3" />
          Preview
        </span>
      </div>

      {zoomOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-xs"
          onClick={(e) => {
            e.stopPropagation();
            setZoomOpen(false);
          }}
        >
          <button
            type="button"
            onClick={() => setZoomOpen(false)}
            className="absolute right-4 top-4 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
            aria-label="Close preview"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={src}
            alt={alt}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] max-w-[95vw] rounded-2xl object-contain shadow-2xl"
          />
        </div>
      )}
    </>
  );
}
