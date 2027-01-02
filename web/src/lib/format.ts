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

function ordinalSuffix(day: number): string {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) return "th";
  switch (day % 10) {
    case 1:
      return "st";
    case 2:
      return "nd";
    case 3:
      return "rd";
    default:
      return "th";
  }
}

function parseDateValue(value: string | Date): { date: Date; isDateOnly: boolean } {
  if (value instanceof Date) return { date: value, isDateOnly: false };
  const trimmed = value.trim();
  const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (ymd) {
    return {
      date: new Date(Date.UTC(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]))),
      isDateOnly: true,
    };
  }
  return { date: new Date(trimmed), isDateOnly: false };
}

export function formatDate(
  value: string | Date,
  lang: Lang,
  options?: Intl.DateTimeFormatOptions,
): string {
  const { date, isDateOnly } = parseDateValue(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const tzOpt: Intl.DateTimeFormatOptions = isDateOnly ? { timeZone: "UTC" } : {};
  if (options) {
    return date.toLocaleDateString(getLocale(lang), { ...options, ...tzOpt });
  }
  if (lang === "en") {
    const day = isDateOnly ? date.getUTCDate() : date.getDate();
    const month = date.toLocaleDateString(getLocale(lang), { month: "short", ...tzOpt });
    const year = isDateOnly ? date.getUTCFullYear() : date.getFullYear();
    return `${day}${ordinalSuffix(day)} ${month} ${year}`;
  }
  return date
    .toLocaleDateString(getLocale(lang), {
      day: "numeric",
      month: "long",
      year: "numeric",
      ...tzOpt,
    })
    .replace(",", "");
}

export function formatDateTime(
  value: string | Date,
  lang: Lang,
  options: Intl.DateTimeFormatOptions = {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  },
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString(getLocale(lang), options).replace(",", "");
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
