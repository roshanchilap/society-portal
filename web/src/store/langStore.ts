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

export const useLangStore = create<LangState>((set, get) => ({
  lang: getInitialLang(),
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

export function useT() {
  const lang = useLangStore((s) => s.lang);
  return (key: TranslationKey): string => TRANSLATIONS[lang][key] ?? TRANSLATIONS.en[key];
}

export function translateStatus(status: string, lang: Lang): string {
  const key = `status.${status}` as TranslationKey;
  if (key in TRANSLATIONS[lang]) {
    return TRANSLATIONS[lang][key];
  }
  return status.replace(/_/g, " ");
}
