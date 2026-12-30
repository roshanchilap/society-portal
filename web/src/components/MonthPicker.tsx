import { Calendar, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getLocale } from "../lib/format";
import { useLangStore, useT } from "../store/langStore";

function monthShortName(monthIndex: number, lang: "en" | "mr"): string {
  return new Date(Date.UTC(2025, monthIndex, 1)).toLocaleDateString(getLocale(lang), {
    month: "short",
    timeZone: "UTC",
  });
}

export default function MonthPicker({
  value,
  onChange,
  allowClear = false,
  placeholder,
}: {
  value: string;
  onChange: (ym: string) => void;
  allowClear?: boolean;
  placeholder?: string;
}) {
  const lang = useLangStore((s) => s.lang);
  const t = useT();
  const resolvedPlaceholder = placeholder || t("billing.allMonths");
  const months = Array.from({ length: 12 }, (_, i) => monthShortName(i, lang));
  const currentYear = new Date(Date.now() + 330 * 60 * 1000).getUTCFullYear();
  const parsedYear = value && /^\d{4}-\d{2}$/.test(value) ? Number(value.slice(0, 4)) : currentYear;
  const parsedMonth = value && /^\d{4}-\d{2}$/.test(value) ? Number(value.slice(5, 7)) : 0;

  const [open, setOpen] = useState(false);
  const [viewYear, setViewYear] = useState(parsedYear);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setViewYear(parsedYear);
  }, [parsedYear]);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [open]);

  const displayLabel =
    parsedMonth >= 1 && parsedMonth <= 12
      ? `${months[parsedMonth - 1]} ${parsedYear}`
      : resolvedPlaceholder;

  const thisMonthYm = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 7);

  return (
    <div ref={containerRef} className="relative inline-block w-full">
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-900 shadow-2xs transition hover:border-indigo-400 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
        >
          <span className={value ? "" : "font-normal text-slate-400"}>{displayLabel}</span>
          <Calendar className="h-3.5 w-3.5 text-slate-400" />
        </button>
        {allowClear && value && (
          <button
            type="button"
            onClick={() => {
              onChange("");
              setOpen(false);
            }}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
            title="Clear month"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {open && (
        <div className="absolute left-0 z-40 mt-1.5 w-64 rounded-2xl border border-slate-200 bg-white p-3 shadow-xl dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-2.5 flex items-center justify-between">
            <button
              type="button"
              onClick={() => setViewYear((y) => y - 1)}
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              title="Previous year"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="text-sm font-bold text-slate-900 dark:text-white">{viewYear}</span>
            <button
              type="button"
              onClick={() => setViewYear((y) => y + 1)}
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              title="Next year"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {months.map((label, idx) => {
              const ym = `${viewYear}-${String(idx + 1).padStart(2, "0")}`;
              const isSelected = ym === value;
              const isCurrent = ym === thisMonthYm;
              return (
                <button
                  key={ym}
                  type="button"
                  onClick={() => {
                    onChange(ym);
                    setOpen(false);
                  }}
                  className={`rounded-xl py-2 text-xs font-semibold transition ${
                    isSelected
                      ? "bg-indigo-600 text-white shadow-xs"
                      : isCurrent
                        ? "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-100 dark:bg-indigo-500/15 dark:text-indigo-300"
                        : "text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2 dark:border-slate-800">
            <button
              type="button"
              onClick={() => {
                onChange(thisMonthYm);
                setOpen(false);
              }}
              className="text-[11px] font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
            >
              {t("common.thisMonth")}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-[11px] font-medium text-slate-500 hover:text-slate-700 dark:text-slate-400"
            >
              {t("common.close")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
