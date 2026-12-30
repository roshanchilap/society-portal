import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { MiddlewareHandler } from "hono";
import { societies, societyMembers, users } from "../db/schema";
import { verifyJwt } from "../lib/crypto";
import { nowIso } from "../lib/ids";
import type { AppVariables, Env, Role } from "../types";

export const requireAuth: MiddlewareHandler<{ Bindings: Env; Variables: AppVariables }> = async (
  c,
  next,
) => {
  const header = c.req.header("Authorization");
  if (!header?.startsWith("Bearer ")) {
    return c.json({ error: "UNAUTHORIZED", message: "Missing bearer token" }, 401);
  }

  const token = header.slice(7).trim();
  const claims = await verifyJwt(token, c.env.JWT_SECRET);
  if (!claims) {
    return c.json({ error: "UNAUTHORIZED", message: "Invalid or expired token" }, 401);
  }

  const db = drizzle(c.env.DB);
  const [user] = await db
    .select({
      status: users.status,
      isSuperadmin: users.isSuperadmin,
      tokenVersion: users.tokenVersion,
      mustChangePassword: users.mustChangePassword,
    })
    .from(users)
    .where(eq(users.id, claims.sub))
    .limit(1);

  if (!user || user.status !== "active") {
    return c.json({ error: "UNAUTHORIZED", message: "Account is inactive" }, 401);
  }
  if (claims.tv === undefined || claims.tv !== user.tokenVersion) {
    return c.json(
      { error: "UNAUTHORIZED", message: "Session expired — please sign in again" },
      401,
    );
  }

  const allowedOnTempPassword = new Set(["/api/auth/me", "/api/auth/profile", "/api/auth/logout"]);
  if (user.mustChangePassword && !allowedOnTempPassword.has(c.req.path)) {
    return c.json(
      {
        error: "PASSWORD_CHANGE_REQUIRED",
        message: "Please change your temporary password before continuing.",
      },
      403,
    );
  }

  if (claims.role === "superadmin" && claims.societyId === "__platform__") {
    if (!user.isSuperadmin) {
      return c.json({ error: "FORBIDDEN", message: "Superadmin access revoked" }, 403);
    }
    c.set("auth", {
      sub: claims.sub,
      societyId: "__platform__",
      role: "superadmin",
      flatId: null,
      exp: claims.exp,
    });
    await next();
    return;
  }

  const [society] = await db
    .select({ status: societies.status })
    .from(societies)
    .where(eq(societies.id, claims.societyId))
    .limit(1);

  if (!society || society.status === "suspended") {
    return c.json({ error: "FORBIDDEN", message: "Society is unavailable" }, 403);
  }

  const [member] = await db
    .select({
      role: societyMembers.role,
      flatId: societyMembers.flatId,
      validTo: societyMembers.validTo,
    })
    .from(societyMembers)
    .where(
      and(
        eq(societyMembers.societyId, claims.societyId),
        eq(societyMembers.userId, claims.sub),
      ),
    )
    .limit(1);

  if (!member) {
    return c.json({ error: "FORBIDDEN", message: "Membership not found" }, 403);
  }

  // Enforce tenant auto-expiry
  if (member.validTo && member.validTo < nowIso()) {
    return c.json({ error: "FORBIDDEN", message: "Membership has expired" }, 403);
  }

  c.set("auth", {
    sub: claims.sub,
    societyId: claims.societyId,
    role: member.role as Role,
    flatId: member.flatId,
    exp: claims.exp,
  });

  await next();
};

export function requireRole(
  ...allowed: Role[]
): MiddlewareHandler<{ Bindings: Env; Variables: AppVariables }> {
  return async (c, next) => {
    const auth = c.get("auth");
    if (!allowed.includes(auth.role)) {
      return c.json({ error: "FORBIDDEN", message: "Insufficient permissions" }, 403);
    }
    await next();
  };
}
