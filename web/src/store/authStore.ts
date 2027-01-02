import { create } from "zustand";
import { apiRequest } from "../api/client";

export type Role =
  | "superadmin"
  | "chairman"
  | "secretary"
  | "treasurer"
  | "committee"
  | "manager"
  | "owner"
  | "tenant"
  | "family"
  | "guard"
  | "staff"
  | "auditor";

export const COMMITTEE_ROLES: readonly Role[] = [
  "chairman",
  "secretary",
  "treasurer",
];

export const COMMITTEE_DIRECTORY_ROLES: readonly Role[] = [
  "chairman",
  "secretary",
  "treasurer",
  "committee",
  "manager",
];

interface AuthUser {
  id: string;
  name: string;
  nameMr?: string | null;
  mobile: string;
  avatarKey?: string | null;
  mustChangePassword?: boolean;
  totpEnabled?: boolean;
  totpBackupCodesRemaining?: number;
}

export interface BankDetails {
  accountName: string;
  bankName: string;
  accountNo: string;
  ifsc: string;
}

interface AuthSociety {
  id: string;
  slug: string;
  name: string;
  address?: string;
  city?: string;
  registrationNo?: string | null;
  upiId: string | null;
  bankDetails?: BankDetails | null;
}

interface AuthState {
  token: string | null;
  user: AuthUser | null;
  society: AuthSociety | null;
  role: Role | null;
  flatId: string | null;
  flatNo: string | null;
  flatOwnerName: string | null;
  validFrom: string | null;
  validTo: string | null;
  directoryOptIn: boolean;
  loading: boolean;
  login: (societySlug: string, mobile: string, password: string, totpCode?: string) => Promise<void>;
  acceptInvite: (payload: {
    societySlug: string;
    code: string;
    mobile: string;
    name: string;
    password: string;
  }) => Promise<void>;
  restore: () => Promise<void>;
  updateUser: (user: AuthUser) => void;
  setDirectoryOptIn: (val: boolean) => void;
  logout: () => void;
}

function isTokenExpired(token: string): boolean {
  try {
    const seg = token.split(".")[1];
    const b64 = seg.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (seg.length % 4)) % 4);
    const payload = JSON.parse(atob(b64)) as { exp?: number };
    return !payload.exp || payload.exp * 1000 < Date.now();
  } catch {
    return true;
  }
}

interface AuthResponse {
  token: string;
  user: AuthUser;
  society: AuthSociety;
  member: {
    role: Role;
    flatId: string | null;
    flatNo?: string | null;
    flatOwnerName?: string | null;
    validFrom?: string | null;
    validTo?: string | null;
    directoryOptIn?: boolean;
  };
}

export const useAuthStore = create<AuthState>((set) => ({
  token: null,
  user: null,
  society: null,
  role: null,
  flatId: null,
  flatNo: null,
  flatOwnerName: null,
  validFrom: null,
  validTo: null,
  directoryOptIn: false,
  loading: true,

  login: async (societySlug, mobile, password, totpCode) => {
    const data = await apiRequest<AuthResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify({
        societySlug,
        mobile,
        password,
        ...(totpCode ? { totpCode } : {}),
      }),
    });
    localStorage.setItem("token", data.token);
    set({
      token: data.token,
      user: data.user,
      society: data.society,
      role: data.member.role,
      flatId: data.member.flatId,
      flatNo: data.member.flatNo ?? null,
      flatOwnerName: data.member.flatOwnerName ?? null,
      validFrom: data.member.validFrom ?? null,
      validTo: data.member.validTo ?? null,
      loading: false,
    });
  },

  acceptInvite: async (payload) => {
    const data = await apiRequest<AuthResponse>("/auth/accept-invite", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    localStorage.setItem("token", data.token);
    set({
      token: data.token,
      user: data.user,
      society: data.society,
      role: data.member.role,
      flatId: data.member.flatId,
      flatNo: data.member.flatNo ?? null,
      flatOwnerName: data.member.flatOwnerName ?? null,
      validFrom: data.member.validFrom ?? null,
      validTo: data.member.validTo ?? null,
      loading: false,
    });
  },

  restore: async () => {
    const token = localStorage.getItem("token");
    if (!token || isTokenExpired(token)) {
      localStorage.removeItem("token");
      set({
        token: null,
        user: null,
        society: null,
        role: null,
        flatId: null,
        flatNo: null,
        flatOwnerName: null,
        validFrom: null,
        validTo: null,
        loading: false,
      });
      return;
    }

    try {
      const data = await apiRequest<Omit<AuthResponse, "token">>("/auth/me");
      set({
        token,
        user: data.user,
        society: data.society,
        role: data.member.role,
        flatId: data.member.flatId,
        flatNo: data.member.flatNo ?? null,
        flatOwnerName: data.member.flatOwnerName ?? null,
        validFrom: data.member.validFrom ?? null,
        validTo: data.member.validTo ?? null,
        directoryOptIn: Boolean(data.member.directoryOptIn),
        loading: false,
      });
    } catch {
      localStorage.removeItem("token");
      set({
        token: null,
        user: null,
        society: null,
        role: null,
        flatId: null,
        flatNo: null,
        flatOwnerName: null,
        validFrom: null,
        validTo: null,
        loading: false,
      });
    }
  },

  updateUser: (user) => set({ user }),
  setDirectoryOptIn: (directoryOptIn) => set({ directoryOptIn }),

  logout: () => {
    localStorage.removeItem("token");
    set({
      token: null,
      user: null,
      society: null,
      role: null,
      flatId: null,
      flatNo: null,
      flatOwnerName: null,
      validFrom: null,
      validTo: null,
      loading: false,
    });
  },
}));
