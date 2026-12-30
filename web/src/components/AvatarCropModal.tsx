import { ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import Modal from "./Modal";

interface AvatarCropModalProps {
  file: File | null;
  onCancel: () => void;
  onConfirm: (croppedFile: File) => Promise<void> | void;
}

const FRAME_SIZE = 256;

export default function AvatarCropModal({ file, onCancel, onConfirm }: AvatarCropModalProps) {
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [saving, setSaving] = useState(false);

  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null,
  );
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    if (!file) {
      setImgUrl(null);
      setNatural(null);
      setZoom(1);
      setOffset({ x: 0, y: 0 });
      return;
    }
    const url = URL.createObjectURL(file);
    setImgUrl(url);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function getBaseScale() {
    if (!natural) return 1;
    return Math.max(FRAME_SIZE / natural.w, FRAME_SIZE / natural.h);
  }

  function clampOffset(nx: number, ny: number, nextZoom = zoom) {
    if (!natural) return { x: 0, y: 0 };
    const scale = getBaseScale() * nextZoom;
    const dispW = natural.w * scale;
    const dispH = natural.h * scale;
    const maxX = Math.max(0, (dispW - FRAME_SIZE) / 2);
    const maxY = Math.max(0, (dispH - FRAME_SIZE) / 2);
    return {
      x: Math.min(maxX, Math.max(-maxX, nx)),
      y: Math.min(maxY, Math.max(-maxY, ny)),
    };
  }

  function handlePointerDown(e: React.PointerEvent) {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: offset.x,
      origY: offset.y,
    };
  }

  function handlePointerMove(e: React.PointerEvent) {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    setOffset(clampOffset(dragRef.current.origX + dx, dragRef.current.origY + dy));
  }

  function handlePointerUp() {
    dragRef.current = null;
  }

  async function handleConfirm() {
    if (!imgRef.current || !natural || !file) return;
    setSaving(true);
    try {
      const outSize = 512;
      const canvas = document.createElement("canvas");
      canvas.width = outSize;
      canvas.height = outSize;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");

      const scale = getBaseScale() * zoom;
      const dispW = natural.w * scale;
      const dispH = natural.h * scale;
      const left = FRAME_SIZE / 2 - dispW / 2 + offset.x;
      const top = FRAME_SIZE / 2 - dispH / 2 + offset.y;

      const ratio = outSize / FRAME_SIZE;
      ctx.drawImage(
        imgRef.current,
        left * ratio,
        top * ratio,
        dispW * ratio,
        dispH * ratio,
      );

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("Failed to crop image"))),
          "image/jpeg",
          0.88,
        );
      });
      const croppedFile = new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), {
        type: "image/jpeg",
      });
      await onConfirm(croppedFile);
    } finally {
      setSaving(false);
    }
  }

  const scale = getBaseScale() * zoom;

  return (
    <Modal
      open={Boolean(file)}
      onClose={onCancel}
      title="Confirm & Frame Profile Photo"
      subtitle="Drag the picture and use the grid to choose what appears in your profile photo"
      maxWidth="max-w-sm"
    >
      <div className="space-y-4">
        <div className="flex justify-center">
          <div
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            style={{ width: FRAME_SIZE, height: FRAME_SIZE }}
            className="relative cursor-grab touch-none overflow-hidden rounded-2xl bg-slate-900 ring-2 ring-indigo-500/60 active:cursor-grabbing"
          >
            {imgUrl && (
              <img
                ref={imgRef}
                src={imgUrl}
                alt="Crop preview"
                draggable={false}
                onLoad={(e) => {
                  const el = e.currentTarget;
                  setNatural({ w: el.naturalWidth, h: el.naturalHeight });
                }}
                style={
                  natural
                    ? {
                        width: natural.w * scale,
                        height: natural.h * scale,
                        left: FRAME_SIZE / 2 - (natural.w * scale) / 2 + offset.x,
                        top: FRAME_SIZE / 2 - (natural.h * scale) / 2 + offset.y,
                      }
                    : undefined
                }
                className="pointer-events-none absolute max-w-none select-none"
              />
            )}

            {/* 3x3 Rule-of-Thirds Grid Overlay */}
            <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
              {Array.from({ length: 9 }).map((_, i) => (
                <div key={i} className="border border-white/35" />
              ))}
            </div>
          </div>
        </div>

        {/* Zoom Slider */}
        <div className="flex items-center gap-3 px-2">
          <ZoomOut className="h-4 w-4 shrink-0 text-slate-400" />
          <input
            type="range"
            min="1"
            max="3"
            step="0.05"
            value={zoom}
            onChange={(e) => {
              const nextZoom = Number(e.target.value);
              setZoom(nextZoom);
              setOffset((prev) => clampOffset(prev.x, prev.y, nextZoom));
            }}
            className="w-full accent-indigo-600"
          />
          <ZoomIn className="h-4 w-4 shrink-0 text-slate-400" />
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={saving}
            onClick={onCancel}
            className="rounded-xl bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || !natural}
            onClick={handleConfirm}
            className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {saving ? "Saving..." : "Confirm & Save Photo"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
