import { and, eq, inArray, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { auditLog, bills, monthClosings, societies, societyMembers } from "./db/schema";
import { writeAuditLog } from "./lib/audit";
import { applyOverduePenaltiesForSociety, generateBillsForSociety, getIstToday, parseSocietySettings } from "./lib/billing";
import { sendPushToSociety } from "./lib/webpush";
import { authRoutes } from "./routes/auth";
import { billingRoutes } from "./routes/billing";
import { complaintRoutes } from "./routes/complaints";
import { directoryRoutes } from "./routes/directory";
import { documentPublicRoutes, documentRoutes } from "./routes/documents";
import { expenseRoutes } from "./routes/expenses";
import { fileRoutes } from "./routes/files";
import { flatRoutes } from "./routes/flats";
import { meetingRoutes } from "./routes/meetings";
import { noticeRoutes } from "./routes/notices";
import { reconciliationRoutes } from "./routes/reconciliation";
import { superadminRoutes } from "./routes/superadmin";
import type { AppVariables, Env } from "./types";

const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

app.use(
  "/api/*",
  cors({
    origin: (origin) => {
      if (!origin) return "";
      if (
        origin === "https://srtech-society.pages.dev" ||
        origin.endsWith(".srtech-society.pages.dev") ||
        origin.startsWith("http://localhost:") ||
        origin.startsWith("http://127.0.0.1:")
      ) {
        return origin;
      }
      return "";
    },
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
  }),
);

app.use("/api/*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
});

app.onError((err, c) => {
  console.error("Unhandled API error:", err);
  return c.json({ error: "INTERNAL_ERROR", message: "Something went wrong" }, 500);
});

app.notFound((c) => {
  return c.json({ error: "NOT_FOUND", message: "API route not found" }, 404);
});

app.get("/api/health", (c) => c.json({ ok: true, service: "society-api" }));

app.route("/api/auth", authRoutes);
app.route("/api/flats", flatRoutes);
app.route("/api/billing/reconciliation", reconciliationRoutes);
app.route("/api/billing", billingRoutes);
app.route("/api/notices", noticeRoutes);
app.route("/api/complaints", complaintRoutes);
app.route("/api/files", fileRoutes);
app.route("/api/directory", directoryRoutes);
app.route("/api/expenses", expenseRoutes);
app.route("/api/meetings", meetingRoutes);
app.route("/api/public/documents", documentPublicRoutes);
app.route("/api/documents", documentRoutes);
app.route("/api/superadmin", superadminRoutes);

export { app };

function getPrevPeriod(p: string): string {
  const [py, pm] = p.split("-").map(Number);
  const d = new Date(Date.UTC(py, pm - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function getNextPeriod(p: string): string {
  const [py, pm] = p.split("-").map(Number);
  const d = new Date(Date.UTC(py, pm, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Inclusive period list from `start` to `end`, capped at `cap` entries (oldest first). */
export function periodRange(start: string, end: string, cap = 12): string[] {
  const out: string[] = [];
  let p = start;
  while (p <= end && out.length < cap) {
    out.push(p);
    p = getNextPeriod(p);
  }
  return out;
}

export async function runScheduledBilling(env: Env, overrideToday?: string): Promise<void> {
  // Cloudflare Cron runs in UTC; shift +05:30 for IST
  const istToday = overrideToday || getIstToday();
  const currentPeriod = istToday.slice(0, 7);

  const db = drizzle(env.DB);
  const activeSocieties = await db
    .select({ id: societies.id, settingsJson: societies.settingsJson })
    .from(societies)
    .where(inArray(societies.status, ["active", "trial"]));

  for (const soc of activeSocieties) {
    let adminUserId: string | null = null;
    let activePeriod = currentPeriod;
    try {
      const [admin] = await db
        .select({ userId: societyMembers.userId })
        .from(societyMembers)
        .where(
          and(
            eq(societyMembers.societyId, soc.id),
            inArray(societyMembers.role, ["chairman", "treasurer", "secretary"]),
          ),
        )
        .limit(1);

      if (!admin) continue;
      adminUserId = admin.userId;

      const settings = parseSocietySettings(soc.settingsJson);
      if (!settings.autoBillingEnabled) continue;

      // Daily post-due-date penalty check (idempotent per flat+month; only when auto-billing is enabled)
      await applyOverduePenaltiesForSociety(db, soc.id, istToday, admin.userId, "system");

      // Catch-up window: from the month after the latest approved closing up to the
      // current month (max 12). A gap larger than that, or a chain blocked because an
      // earlier month is still open, raises a one-time billing.cron_gap audit alert so
      // the committee knows to close months sequentially (or use chairman override).
      const approvedClosings = await db
        .select({ period: monthClosings.period })
        .from(monthClosings)
        .where(and(eq(monthClosings.societyId, soc.id), eq(monthClosings.status, "approved")));
      const latestClosed = approvedClosings.reduce<string | null>(
        (max, r) => (max === null || r.period > max ? r.period : max),
        null,
      );
      const windowStart = latestClosed ? getNextPeriod(latestClosed) : currentPeriod;
      const candidatePeriods = periodRange(windowStart, currentPeriod, 12);
      const gapTooLarge = candidatePeriods.length > 0 && candidatePeriods[candidatePeriods.length - 1] < currentPeriod;
      let blockedPeriod: string | null = null;

      // Only catch up past months when the society already has activity prior to that month
      for (const period of candidatePeriods) {
        activePeriod = period;
        const prevPeriod = getPrevPeriod(period);
        const [thisClosed] = await db
          .select({ id: monthClosings.id })
          .from(monthClosings)
          .where(
            and(
              eq(monthClosings.societyId, soc.id),
              eq(monthClosings.period, period),
              eq(monthClosings.status, "approved"),
            ),
          )
          .limit(1);
        if (thisClosed) continue;

        const [priorBill, priorClose] = await Promise.all([
          db
            .select({ id: bills.id })
            .from(bills)
            .where(and(eq(bills.societyId, soc.id), lt(bills.period, period)))
            .limit(1),
          db
            .select({ id: monthClosings.id })
            .from(monthClosings)
            .where(
              and(
                eq(monthClosings.societyId, soc.id),
                lt(monthClosings.period, period),
                eq(monthClosings.status, "approved"),
              ),
            )
            .limit(1),
        ]);
        const hasPriorActivity = priorBill.length > 0 || priorClose.length > 0;
        // Never fabricate bills for a missed past month on a brand-new society with no prior history
        if (period < currentPeriod && !hasPriorActivity) continue;

        if (hasPriorActivity) {
          const [prevClosed] = await db
            .select({ id: monthClosings.id })
            .from(monthClosings)
            .where(
              and(
                eq(monthClosings.societyId, soc.id),
                eq(monthClosings.period, prevPeriod),
                eq(monthClosings.status, "approved"),
              ),
            )
            .limit(1);
          if (!prevClosed) {
            if (blockedPeriod === null) blockedPeriod = period;
            if (period === currentPeriod) {
              console.warn(`Cron skipped ${soc.id} (${period}): previous month ${prevPeriod} not closed`);
              const existingSkip = await db
                .select({ id: auditLog.id })
                .from(auditLog)
                .where(
                  and(
                    eq(auditLog.societyId, soc.id),
                    eq(auditLog.action, "billing.cron_skip"),
                    eq(auditLog.entityId, period),
                  ),
                )
                .limit(1);
              if (existingSkip.length === 0) {
                await writeAuditLog(db, {
                  societyId: soc.id,
                  userId: admin.userId,
                  action: "billing.cron_skip",
                  entity: "society",
                  entityId: period,
                  diff: { period, prevPeriod, reason: "previous_month_open" },
                }).catch(() => {});
              }
            }
            continue;
          }
        }

        const res = await generateBillsForSociety(db, soc.id, period, admin.userId);
        if (res.generatedCount > 0) {
          await writeAuditLog(db, {
            societyId: soc.id,
            userId: admin.userId,
            action: "billing.cron_generate",
            entity: "bill",
            entityId: period,
            diff: {
              generatedCount: res.generatedCount,
              ...(period < currentPeriod ? { catchUp: true } : {}),
            },
          });
          await sendPushToSociety(env, soc.id, {
            title: `New Maintenance Bill — ${period}`,
            body: `${res.generatedCount} flat bill(s) generated. Tap to view & pay.`,
            url: "/billing",
            tag: `bill-${period}`,
          });
        }
      }

      // Gap alert: chain blocked before the current month, or gap exceeds the
      // 12-month catch-up window. One audit entry per current period (no daily spam).
      if ((blockedPeriod !== null && blockedPeriod < currentPeriod) || gapTooLarge) {
        const existingGap = await db
          .select({ id: auditLog.id })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.societyId, soc.id),
              eq(auditLog.action, "billing.cron_gap"),
              eq(auditLog.entityId, currentPeriod),
            ),
          )
          .limit(1);
        if (existingGap.length === 0) {
          await writeAuditLog(db, {
            societyId: soc.id,
            userId: admin.userId,
            action: "billing.cron_gap",
            entity: "society",
            entityId: currentPeriod,
            diff: {
              currentPeriod,
              latestClosedPeriod: latestClosed,
              blockedPeriod,
              gapTooLarge,
              manualPath:
                "Close months sequentially from the blocked period in Billing > Month Close, or generate with chairman override and reason.",
            },
          }).catch(() => {});
          console.warn(
            `Cron gap ${soc.id}: latestClosed=${latestClosed} blocked=${blockedPeriod} current=${currentPeriod}`,
          );
        }
      }
    } catch (err) {
      console.error(`Cron failed for society ${soc.id}:`, err);
      if (adminUserId) {
        await writeAuditLog(db, {
          societyId: soc.id,
          userId: adminUserId,
          action: "billing.cron_error",
          entity: "society",
          entityId: activePeriod,
          diff: { period: activePeriod, message: err instanceof Error ? err.message : String(err) },
        }).catch(() => {});
      }
    }
  }
}

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext) {
    await runScheduledBilling(env);
  },
};
