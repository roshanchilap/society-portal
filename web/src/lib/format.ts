import type { Lang } from "../store/langStore";

export function getLocale(lang: Lang): string {
  return lang === "mr" ? "mr-IN" : "en-IN";
}

export function formatNumber(value: number, lang: Lang): string {
  return value.toLocaleString(getLocale(lang));
}

export function formatCurrency(paise: number, lang: Lang): string {
  return `₹${(paise / 100).toLocaleString(getLocale(lang))}`;
}

export function formatDate(
  value: string | Date,
  lang: Lang,
  options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" },
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString(getLocale(lang), options);
}

export function formatDateTime(
  value: string | Date,
  lang: Lang,
  options: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  },
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(getLocale(lang), options);
}

export function formatPeriod(period: string, lang: Lang): string {
  const match = /^(\d{4})-(\d{2})$/.exec(period.trim());
  if (!match) return period;
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const date = new Date(Date.UTC(year, monthIdx, 1));
  return date.toLocaleDateString(getLocale(lang), {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
