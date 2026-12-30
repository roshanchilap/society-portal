import { translate, useLangStore } from "../store/langStore";
import type { TranslationKey } from "../i18n/translations";

const BASE_URL = import.meta.env.VITE_API_URL || "/api";

export class ApiError extends Error {
  status: number;
  code: string;
  data?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, data?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

const ERROR_CODE_KEY_MAP: Record<string, TranslationKey> = {
  BAD_REQUEST: "error.BAD_REQUEST",
  CONFIG_ERROR: "error.CONFIG_ERROR",
  CONFLICT: "error.CONFLICT",
  FORBIDDEN: "error.FORBIDDEN",
  INTERNAL_ERROR: "error.INTERNAL_ERROR",
  MONTH_CLOSED: "error.MONTH_CLOSED",
  NOT_FOUND: "error.NOT_FOUND",
  PASSWORD_CHANGE_REQUIRED: "error.PASSWORD_CHANGE_REQUIRED",
  PAYLOAD_TOO_LARGE: "error.PAYLOAD_TOO_LARGE",
  PLAN_LIMIT_REACHED: "error.PLAN_LIMIT_REACHED",
  PREVIOUS_MONTH_OPEN: "error.PREVIOUS_MONTH_OPEN",
  TOO_MANY_REQUESTS: "error.TOO_MANY_REQUESTS",
  TOTP_REQUIRED: "error.TOTP_REQUIRED",
  UNAUTHORIZED: "error.UNAUTHORIZED",
  NETWORK_ERROR: "error.NETWORK_ERROR",
  API_ERROR: "error.API_ERROR",
};

function defaultStatusMessage(status: number): string {
  const lang = useLangStore.getState().lang;
  if (status === 401) return translate(lang, "error.UNAUTHORIZED");
  if (status === 403) return translate(lang, "error.FORBIDDEN");
  if (status === 404) return translate(lang, "error.NOT_FOUND");
  if (status === 405) return translate(lang, "error.METHOD_NOT_ALLOWED");
  if (status === 413) return translate(lang, "error.PAYLOAD_TOO_LARGE");
  if (status === 429) return translate(lang, "error.TOO_MANY_REQUESTS");
  if (status >= 500) return translate(lang, "error.SERVER", { status });
  return translate(lang, "error.REQUEST_FAILED", { status });
}

function resolveErrorMessage(status: number, code: string, serverMessage?: string): string {
  const lang = useLangStore.getState().lang;
  if (lang === "mr") {
    const lower = (serverMessage || "").toLowerCase();
    if (lower.includes("utr")) return translate(lang, "error.DUPLICATE_UTR");
    if (lower.includes("current password")) return translate(lang, "error.WRONG_CURRENT_PASSWORD");
    const mappedKey = ERROR_CODE_KEY_MAP[code];
    if (mappedKey) return translate(lang, mappedKey);
    return defaultStatusMessage(status);
  }
  return serverMessage || defaultStatusMessage(status);
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const token = localStorage.getItem("token");
  const headers = new Headers(options.headers);
  if (!headers.has("Content-Type") && options.body) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, { ...options, headers });
  } catch {
    const lang = useLangStore.getState().lang;
    throw new ApiError(0, "NETWORK_ERROR", translate(lang, "error.NETWORK_ERROR"));
  }

  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
  };

  if (!res.ok) {
    const isWrongCurrentPassword =
      path === "/auth/profile" && (data.message || "").toLowerCase().includes("current password");
    if (
      res.status === 401 &&
      path !== "/auth/login" &&
      path !== "/auth/accept-invite" &&
      !isWrongCurrentPassword
    ) {
      localStorage.removeItem("token");
      if (typeof window !== "undefined" && window.location.pathname !== "/login") {
        window.location.replace("/login");
      }
    }
    const code = data.error || "API_ERROR";
    throw new ApiError(
      res.status,
      code,
      resolveErrorMessage(res.status, code, data.message),
      data as Record<string, unknown>,
    );
  }

  return data as T;
}
