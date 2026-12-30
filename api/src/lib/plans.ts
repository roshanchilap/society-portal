import { and, eq, isNull, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { flats, societies, societyMembers } from "../db/schema";

export interface PlanLimits {
  maxFlats: number;
  maxMembers: number;
}

export const PLAN_LIMITS: Record<string, PlanLimits> = {
  starter: { maxFlats: 30, maxMembers: 60 },
  growth: { maxFlats: 150, maxMembers: 400 },
  large: { maxFlats: 1000, maxMembers: 3000 },
};

export function getLimitsForPlan(plan: string | null | undefined): PlanLimits {
  return PLAN_LIMITS[plan || "starter"] || PLAN_LIMITS.starter;
}

export async function getSocietyUsage(db: DrizzleD1Database, societyId: string) {
  const [soc] = await db
    .select({ plan: societies.plan })
    .from(societies)
    .where(eq(societies.id, societyId))
    .limit(1);

  const limits = getLimitsForPlan(soc?.plan);

  const [flatRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(flats)
    .where(and(eq(flats.societyId, societyId), isNull(flats.deletedAt)));

  const [memberRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(societyMembers)
    .where(and(eq(societyMembers.societyId, societyId), isNull(societyMembers.validTo)));

  return {
    plan: soc?.plan || "starter",
    limits,
    flatsCount: Number(flatRow?.count ?? 0),
    membersCount: Number(memberRow?.count ?? 0),
  };
}
