import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { complaints, payments } from "../db/schema";
import { newId } from "../lib/ids";
import { requireAuth } from "../middleware/auth";
import { COMMITTEE_ROLES, type AppVariables, type Env } from "../types";

const MAX_BYTES = 2 * 1024 * 1024; // 2 MB hard cap
const ALLOWED_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
const ALLOWED_FOLDERS = new Set(["complaints", "notices", "payments", "avatars", "expenses", "vendors"]);

export const fileRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

fileRoutes.use("*", requireAuth);

fileRoutes.post("/upload", async (c) => {
  if (!c.env.BUCKET) {
    return c.json({ error: "CONFIG_ERROR", message: "R2 storage is not configured" }, 500);
  }

  const auth = c.get("auth");
  const form = await c.req.formData();
  const file = form.get("file");
  const folder = String(form.get("folder") || "complaints");

  if (!ALLOWED_FOLDERS.has(folder)) {
    return c.json({ error: "BAD_REQUEST", message: "Invalid folder" }, 400);
  }
  if (!(file instanceof File)) {
    return c.json({ error: "BAD_REQUEST", message: "Missing file" }, 400);
  }

  const ext = ALLOWED_TYPES[file.type];
  if (!ext) {
    return c.json({ error: "BAD_REQUEST", message: "Only JPEG, PNG, and WebP images are allowed" }, 400);
  }
  if (file.size > MAX_BYTES) {
    return c.json({ error: "PAYLOAD_TOO_LARGE", message: "Image exceeds 2 MB limit" }, 413);
  }

  const key = `societies/${auth.societyId}/${folder}/${newId()}.${ext}`;
  await c.env.BUCKET.put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType: file.type },
  });

  return c.json({ key }, 201);
});

fileRoutes.get("/view/*", async (c) => {
  if (!c.env.BUCKET) {
    return c.json({ error: "CONFIG_ERROR", message: "R2 storage is not configured" }, 500);
  }

  const auth = c.get("auth");
  const key = c.req.path.replace(/^\/api\/files\/view\//, "");

  // Enforce strict per-society prefix isolation
  if (!key.startsWith(`societies/${auth.societyId}/`)) {
    return c.json({ error: "NOT_FOUND", message: "File not found" }, 404);
  }

  // Per-resource authorization within the society
  const folder = key.split("/")[2];
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  if (!isCommittee) {
    if (folder === "expenses" || folder === "vendors") {
      return c.json({ error: "FORBIDDEN", message: "Insufficient permissions" }, 403);
    }
    if (folder === "complaints") {
      const db = drizzle(c.env.DB);
      const [comp] = await db
        .select({ flatId: complaints.flatId })
        .from(complaints)
        .where(and(eq(complaints.societyId, auth.societyId), eq(complaints.photoKey, key)))
        .limit(1);
      if (!comp || !auth.flatId || comp.flatId !== auth.flatId) {
        return c.json({ error: "FORBIDDEN", message: "Insufficient permissions" }, 403);
      }
    }
    if (folder === "payments") {
      const db = drizzle(c.env.DB);
      const [pay] = await db
        .select({ flatId: payments.flatId })
        .from(payments)
        .where(and(eq(payments.societyId, auth.societyId), eq(payments.proofKey, key)))
        .limit(1);
      if (!pay || !auth.flatId || pay.flatId !== auth.flatId) {
        return c.json({ error: "FORBIDDEN", message: "Insufficient permissions" }, 403);
      }
    }
  }

  const obj = await c.env.BUCKET.get(key);
  if (!obj) {
    return c.json({ error: "NOT_FOUND", message: "File not found" }, 404);
  }

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("Cache-Control", "private, max-age=3600");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", "sandbox");
  return new Response(obj.body, { headers });
});
