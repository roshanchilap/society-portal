import type { DrizzleD1Database } from "drizzle-orm/d1";
import { auditLog } from "../db/schema";
import { newId, nowIso } from "./ids";

export async function writeAuditLog(
  db: DrizzleD1Database,
  entry: {
    societyId: string | null;
    userId: string;
    action: string;
    entity: string;
    entityId: string;
    diff?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    await db.insert(auditLog).values({
      id: newId(),
      societyId: entry.societyId,
      userId: entry.userId,
      action: entry.action,
      entity: entry.entity,
      entityId: entry.entityId,
      diffJson: entry.diff ? JSON.stringify(entry.diff) : null,
      createdAt: nowIso(),
    });
  } catch {
    // Audit logging must not crash business transactions if secondary
  }
}
