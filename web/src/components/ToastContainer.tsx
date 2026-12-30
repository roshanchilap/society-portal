import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useToastStore } from "../store/toastStore";

export default function ToastContainer() {
  const { toasts, dismiss } = useToastStore();

  if (toasts.length === 0) return null;

  return (
    <div className="no-print pointer-events-none fixed inset-x-0 bottom-20 z-50 flex flex-col items-center gap-2 px-4 sm:inset-x-auto sm:bottom-6 sm:right-6 sm:items-end">
      {toasts.map((t) => {
        const styles =
          t.type === "error"
            ? "bg-rose-600 text-white"
            : t.type === "info"
              ? "bg-slate-900 text-white dark:bg-slate-800"
              : "bg-emerald-600 text-white";

        const Icon =
          t.type === "error" ? AlertCircle : t.type === "info" ? Info : CheckCircle2;

        return (
          <div
            key={t.id}
            className={`pointer-events-auto flex w-full max-w-sm items-center gap-2.5 rounded-2xl px-4 py-3 text-sm font-medium shadow-xl ring-1 ring-black/10 ${styles}`}
          >
            <Icon className="h-4 w-4 shrink-0" />
            <span className="flex-1">{t.message}</span>
            <button
              onClick={() => dismiss(t.id)}
              className="rounded-lg p-0.5 opacity-80 hover:opacity-100"
              aria-label="Dismiss"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
