const BASE_URL = import.meta.env.VITE_API_URL || "/api";

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function defaultStatusMessage(status: number): string {
  if (status === 401) return "Session expired or invalid credentials.";
  if (status === 403) return "You do not have permission to perform this action.";
  if (status === 404) return "Requested record or route was not found.";
  if (status === 405) {
    return "API request method not allowed (405). Check that VITE_API_URL points to your Worker API.";
  }
  if (status === 413) return "File is too large to upload.";
  if (status >= 500) return `Server error (${status}). Please try again in a moment.`;
  return `Request failed (${status}).`;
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
    throw new ApiError(0, "NETWORK_ERROR", "Network error — please check your internet connection.");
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
    throw new ApiError(
      res.status,
      data.error || "API_ERROR",
      data.message || defaultStatusMessage(res.status),
    );
  }

  return data as T;
}
