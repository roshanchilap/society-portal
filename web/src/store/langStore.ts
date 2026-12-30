import { create } from "zustand";
import { TRANSLATIONS, type TranslationKey } from "../i18n/translations";

export type Lang = "en" | "mr";

interface LangState {
  lang: Lang;
  setLang: (lang: Lang) => void;
  toggleLang: () => void;
}

function getInitialLang(): Lang {
  if (typeof window === "undefined") return "en";
  return localStorage.getItem("app_lang") === "mr" ? "mr" : "en";
}

const initialLang = getInitialLang();
if (typeof document !== "undefined") {
  document.documentElement.lang = initialLang;
}

export const useLangStore = create<LangState>((set, get) => ({
  lang: initialLang,
  setLang: (lang) => {
    localStorage.setItem("app_lang", lang);
    if (typeof document !== "undefined") {
      document.documentElement.lang = lang === "mr" ? "mr" : "en";
    }
    set({ lang });
  },
  toggleLang: () => {
    const next: Lang = get().lang === "en" ? "mr" : "en";
    get().setLang(next);
  },
}));

export function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, k: string) =>
    k in params ? String(params[k]) : `{${k}}`,
  );
}

export function translate(
  lang: Lang,
  key: TranslationKey,
  params?: Record<string, string | number>,
): string {
  const dict = TRANSLATIONS[lang] as Record<string, string>;
  const enDict = TRANSLATIONS.en as Record<string, string>;
  const template = dict[key] ?? enDict[key] ?? key;
  return interpolate(template, params);
}

export function useT() {
  const lang = useLangStore((s) => s.lang);
  return (key: TranslationKey, params?: Record<string, string | number>): string =>
    translate(lang, key, params);
}

export function useLocale(): string {
  const lang = useLangStore((s) => s.lang);
  return lang === "mr" ? "mr-IN" : "en-IN";
}

export function translateStatus(status: string, lang: Lang): string {
  const key = `status.${status}`;
  const dict = TRANSLATIONS[lang] as Record<string, string>;
  if (key in dict) {
    return dict[key];
  }
  return status.replace(/_/g, " ");
}

export function translateRole(role: string, lang: Lang): string {
  const key = `role.${role}`;
  const dict = TRANSLATIONS[lang] as Record<string, string>;
  if (key in dict) {
    return dict[key];
  }
  return role.replace(/_/g, " ");
}

export function translateCategory(category: string, lang: Lang): string {
  const key = `cat.${category}`;
  const dict = TRANSLATIONS[lang] as Record<string, string>;
  if (key in dict) {
    return dict[key];
  }
  return category.replace(/_/g, " ");
}
