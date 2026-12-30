import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { societies, societyMembers } from "./db/schema";
import { writeAuditLog } from "./lib/audit";
import { applyOverduePenaltiesForSociety, generateBillsForSociety, getIstToday, parseSocietySettings } from "./lib/billing";
import { sendPushToSociety } from "./lib/webpush";
import { authRoutes } from "./routes/auth";
import { billingRoutes } from "./routes/billing";
import { complaintRoutes } from "./routes/complaints";
import { directoryRoutes } from "./routes/directory";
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
app.route("/api/superadmin", superadminRoutes);

export { app };

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext) {
    // Cloudflare Cron runs in UTC; shift +05:30 for IST
    const istNow = new Date(Date.now() + 330 * 60 * 1000);
    const istToday = getIstToday();
    const period = istToday.slice(0, 7);

    const db = drizzle(env.DB);
    const activeSocieties = await db
      .select({ id: societies.id, settingsJson: societies.settingsJson })
      .from(societies)
      .where(inArray(societies.status, ["active", "trial"]));

    for (const soc of activeSocieties) {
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

      // Daily post-due-date penalty check (idempotent per flat+month)
      await applyOverduePenaltiesForSociety(db, soc.id, istToday, admin.userId, "system");

      // Monthly bill generation on the 1st of the month at 00:00 IST
      if (istNow.getUTCDate() !== 1) continue;
      const settings = parseSocietySettings(soc.settingsJson);
      if (!settings.autoBillingEnabled) continue;

      const res = await generateBillsForSociety(db, soc.id, period, admin.userId);
      if (res.generatedCount > 0) {
        await writeAuditLog(db, {
          societyId: soc.id,
          userId: admin.userId,
          action: "billing.cron_generate",
          entity: "bill",
          entityId: period,
          diff: { generatedCount: res.generatedCount },
        });
        await sendPushToSociety(env, soc.id, {
          title: `New Maintenance Bill — ${period}`,
          body: `${res.generatedCount} flat bill(s) generated. Tap to view & pay.`,
          url: "/billing",
          tag: `bill-${period}`,
        });
      }
    }
  },
};
