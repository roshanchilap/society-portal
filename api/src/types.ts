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

export const RESIDENT_ROLES: readonly Role[] = [
  "owner",
  "tenant",
  "family",
  "guard",
  "staff",
];

export const SOCIETY_ASSIGNABLE_ROLES: readonly Role[] = [
  ...COMMITTEE_DIRECTORY_ROLES,
  ...RESIDENT_ROLES,
];

export interface AuthClaims {
  sub: string; // user_id
  societyId: string;
  role: Role;
  flatId: string | null;
  tv?: number;
  exp: number;
}

export interface Env {
  DB: D1Database;
  BUCKET?: R2Bucket;
  JWT_SECRET: string;
  APP_ENV?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

export interface AppVariables {
  auth: AuthClaims;
}
