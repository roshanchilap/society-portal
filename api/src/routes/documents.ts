import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import { Hono } from "hono";
import {
  auditLog,
  bills,
  documentRequests,
  flats,
  letterSequences,
  ownershipHistory,
  societies,
  societyMembers,
  users,
} from "../db/schema";
import { writeAuditLog } from "../lib/audit";
import { newId, nowIso } from "../lib/ids";
import {
  buildLetterTemplate,
  DOCUMENT_TYPES,
  isValidDocType,
  parseLetterheadSettings,
  sanitizeRefPrefix,
  sanitizeSnapshotForRole,
  stripSensitiveLetterhead,
  type DocumentType,
  type LetterheadSettings,
} from "../lib/letterhead";
import { buildPaginationMeta, parsePagination } from "../lib/pagination";
import { requireAuth, requireRole } from "../middleware/auth";
import { COMMITTEE_ROLES, type AppVariables, type Env } from "../types";

export const documentRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

documentRoutes.use("*", requireAuth);

async function sha256HexString(input: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(input).buffer as ArrayBuffer);
}

function countPdfPagesHeuristic(bytes: Uint8Array): number {
  const txt = new TextDecoder("latin1").decode(bytes);
  const matches = txt.match(/\/Type\s*\/Page\b(?!s)/g);
  return matches ? matches.length : 0;
}
const MAX_PDF_BYTES = 4 * 1024 * 1024; // 4 MB cap for flattened A4 PDF
const OWNER_ONLY_FLAT_DOCS = new Set(["no_dues", "noc_loan", "noc_sale", "noc_rent"]);

async function sha256HexBytes(buf: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

const makeBatchGuard = (db: DrizzleD1Database, societyId: string) =>
  db
    .select({ ok: sql<number>`CASE WHEN changes() = 0 THEN json(char(33)) ELSE 1 END` })
    .from(societies)
    .where(eq(societies.id, societyId)) as unknown as BatchItem<"sqlite">;

async function computeFlatDuesPaise(
  db: DrizzleD1Database,
  societyId: string,
  flatId: string | null,
): Promise<number> {
  if (!flatId) return 0;
  const [[flatRow], openBills] = await Promise.all([
    db
      .select({
        advancePaise: flats.advancePaise,
        pendingDebitPaise: flats.pendingDebitPaise,
      })
      .from(flats)
      .where(and(eq(flats.societyId, societyId), eq(flats.id, flatId)))
      .limit(1),
    db
      .select({
        totalPaise: bills.totalPaise,
        arrearsPaise: bills.arrearsPaise,
        interestPaise: bills.interestPaise,
        paidPaise: bills.paidPaise,
      })
      .from(bills)
      .where(
        and(
          eq(bills.societyId, societyId),
          eq(bills.flatId, flatId),
          inArray(bills.status, ["issued", "part_paid", "overdue"]),
        ),
      ),
  ]);
  const billDue = openBills.reduce(
    (sum, b) => sum + Math.max(0, b.totalPaise + b.arrearsPaise + b.interestPaise - b.paidPaise),
    0,
  );
  const pendingDebit = Math.max(0, Number(flatRow?.pendingDebitPaise ?? 0));
  const advance = Math.max(0, Number(flatRow?.advancePaise ?? 0));
  return Math.max(0, billDue + pendingDebit - advance);
}

async function getOfficeBearers(db: DrizzleD1Database, societyId: string) {
  const rows = await db
    .select({
      role: societyMembers.role,
      name: users.name,
    })
    .from(societyMembers)
    .innerJoin(users, eq(societyMembers.userId, users.id))
    .where(
      and(
        eq(societyMembers.societyId, societyId),
        inArray(societyMembers.role, ["chairman", "secretary", "treasurer"]),
        eq(users.status, "active"),
      ),
    );
  const map: { chairman?: string; secretary?: string; treasurer?: string } = {};
  for (const r of rows) {
    if (r.role === "chairman" && !map.chairman) map.chairman = r.name;
    if (r.role === "secretary" && !map.secretary) map.secretary = r.name;
    if (r.role === "treasurer" && !map.treasurer) map.treasurer = r.name;
  }
  return map;
}

/* ---------------- LETTERHEAD SETTINGS ---------------- */

documentRoutes.get("/settings", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const [soc] = await db
    .select({
      name: societies.name,
      registrationNo: societies.registrationNo,
      address: societies.address,
      city: societies.city,
      settingsJson: societies.settingsJson,
    })
    .from(societies)
    .where(eq(societies.id, auth.societyId))
    .limit(1);
  if (!soc) {
    return c.json({ error: "NOT_FOUND", message: "Society not found" }, 404);
  }
  const lh = parseLetterheadSettings(soc.settingsJson, soc);
  const officeBearers = await getOfficeBearers(db, auth.societyId);
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  return c.json({
    letterhead: isCommittee ? lh : stripSensitiveLetterhead(lh),
    officeBearers,
    documentTypes: DOCUMENT_TYPES,
  });
});

documentRoutes.put("/settings", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<Partial<LetterheadSettings>>();
  const db = drizzle(c.env.DB);
  const [soc] = await db
    .select({
      name: societies.name,
      registrationNo: societies.registrationNo,
      address: societies.address,
      city: societies.city,
      settingsJson: societies.settingsJson,
    })
    .from(societies)
    .where(eq(societies.id, auth.societyId))
    .limit(1);
  if (!soc) {
    return c.json({ error: "NOT_FOUND", message: "Society not found" }, 404);
  }

  let settingsObj: Record<string, unknown> = {};
  try {
    settingsObj = JSON.parse(soc.settingsJson || "{}") as Record<string, unknown>;
  } catch {
    settingsObj = {};
  }
  const current = parseLetterheadSettings(soc.settingsJson, soc);
  const prefixLh = `societies/${auth.societyId}/letterhead/`;
  const prefixSeal = `societies/${auth.societyId}/seal/`;
  const prefixSig = `societies/${auth.societyId}/signatures/`;

  const validateKey = (val: unknown, expectedPrefix: string, fallback: string | null): string | null => {
    if (val === undefined) return fallback;
    if (val === null || val === "") return null;
    if (typeof val === "string" && val.startsWith(expectedPrefix)) return val;
    return fallback;
  };

  const nextSigs = {
    chairman: validateKey(body.signatures?.chairman, prefixSig, current.signatures.chairman ?? null),
    secretary: validateKey(body.signatures?.secretary, prefixSig, current.signatures.secretary ?? null),
    treasurer: validateKey(body.signatures?.treasurer, prefixSig, current.signatures.treasurer ?? null),
  };

  const nextSealKey = validateKey(body.sealKey, prefixSeal, current.sealKey);
  const sealChanged = nextSealKey !== current.sealKey;
  const sigChairChanged = nextSigs.chairman !== (current.signatures.chairman ?? null);
  const sigSecChanged = nextSigs.secretary !== (current.signatures.secretary ?? null);
  const sigTreasChanged = nextSigs.treasurer !== (current.signatures.treasurer ?? null);

  if (auth.role !== "chairman") {
    if (sealChanged) {
      return c.json({ error: "FORBIDDEN", message: "Only Chairman can upload or change the society seal." }, 403);
    }
    if (sigChairChanged || sigTreasChanged) {
      return c.json({ error: "FORBIDDEN", message: "Only Chairman can update Chairman or Treasurer signatures." }, 403);
    }
  }

  const next: LetterheadSettings = {
    nameEn: body.nameEn !== undefined ? body.nameEn.trim() : current.nameEn,
    nameMr: body.nameMr !== undefined ? body.nameMr.trim() : current.nameMr,
    regNoEn: body.regNoEn !== undefined ? body.regNoEn.trim() : current.regNoEn,
    regNoMr: body.regNoMr !== undefined ? body.regNoMr.trim() : current.regNoMr,
    addressEn: body.addressEn !== undefined ? body.addressEn.trim() : current.addressEn,
    addressMr: body.addressMr !== undefined ? body.addressMr.trim() : current.addressMr,
    email: body.email !== undefined ? body.email.trim() : current.email,
    phone: body.phone !== undefined ? body.phone.trim() : current.phone,
    refPrefix: sanitizeRefPrefix(body.refPrefix ?? current.refPrefix, body.nameEn ?? current.nameEn),
    logoKey: validateKey(body.logoKey, prefixLh, current.logoKey),
    watermarkKey: validateKey(body.watermarkKey, prefixLh, current.watermarkKey),
    sealKey: nextSealKey,
    signatures: nextSigs,
  };

  settingsObj.letterhead = next;
  await db
    .update(societies)
    .set({ settingsJson: JSON.stringify(settingsObj) })
    .where(eq(societies.id, auth.societyId));

  const signaturesChanged = [
    ...(sigChairChanged ? ["chairman"] : []),
    ...(sigSecChanged ? ["secretary"] : []),
    ...(sigTreasChanged ? ["treasurer"] : []),
  ];

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "document.letterhead_update",
    entity: "society",
    entityId: auth.societyId,
    diff: {
      actorRole: auth.role,
      refPrefix: next.refPrefix,
      fields: Object.keys(body),
      ...(sealChanged ? { sealChanged: true } : {}),
      ...(signaturesChanged.length > 0 ? { signaturesChanged } : {}),
    },
  });

  return c.json({ letterhead: next });
});

/* ---------------- DOCUMENT REQUESTS LIST & DETAIL ---------------- */

documentRoutes.get("/", async (c) => {
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  const { page, limit, offset } = parsePagination(c, 25, 100, 100);
  const statusFilter = c.req.query("status")?.trim();

  const conditions: SQL[] = [eq(documentRequests.societyId, auth.societyId)];
  if (!isCommittee) {
    if (auth.role === "tenant") {
      conditions.push(eq(documentRequests.requestedBy, auth.sub));
      conditions.push(eq(documentRequests.docType, "residence_proof"));
    } else if (auth.flatId) {
      conditions.push(
        sql`(${documentRequests.requestedBy} = ${auth.sub} OR ${documentRequests.flatId} = ${auth.flatId})`,
      );
    } else {
      conditions.push(eq(documentRequests.requestedBy, auth.sub));
    }
  }
  if (statusFilter && statusFilter !== "all") {
    conditions.push(eq(documentRequests.status, statusFilter));
  }
  const whereClause = and(...conditions);

  const [countRow] = await db
    .select({ total: sql<number>`count(*)` })
    .from(documentRequests)
    .where(whereClause);

  const rows = await db
    .select({
      id: documentRequests.id,
      flatId: documentRequests.flatId,
      flatNo: flats.flatNo,
      requestedBy: documentRequests.requestedBy,
      requesterName: users.name,
      docType: documentRequests.docType,
      language: documentRequests.language,
      reason: documentRequests.reason,
      detailsJson: documentRequests.detailsJson,
      status: documentRequests.status,
      duesPaiseAtReview: documentRequests.duesPaiseAtReview,
      duesOverrideReason: documentRequests.duesOverrideReason,
      reviewNote: documentRequests.reviewNote,
      reviewedAt: documentRequests.reviewedAt,
      approvedAt: documentRequests.approvedAt,
      rejectedAt: documentRequests.rejectedAt,
      rejectReason: documentRequests.rejectReason,
      referenceNo: documentRequests.referenceNo,
      reservedRefNo: documentRequests.reservedRefNo,
      snapshotSha256: documentRequests.snapshotSha256,
      issuedAt: documentRequests.issuedAt,
      letterSnapshotJson: documentRequests.letterSnapshotJson,
      pdfKey: documentRequests.pdfKey,
      pdfVersion: documentRequests.pdfVersion,
      pdfSha256: documentRequests.pdfSha256,
      pdfPageCount: documentRequests.pdfPageCount,
      cancelledAt: documentRequests.cancelledAt,
      cancelReason: documentRequests.cancelReason,
      createdAt: documentRequests.createdAt,
      updatedAt: documentRequests.updatedAt,
    })
    .from(documentRequests)
    .innerJoin(users, eq(documentRequests.requestedBy, users.id))
    .leftJoin(flats, eq(documentRequests.flatId, flats.id))
    .where(whereClause)
    .orderBy(desc(documentRequests.createdAt))
    .limit(limit)
    .offset(offset);

  const sanitized = rows.map((r) => ({
    ...r,
    letterSnapshotJson: sanitizeSnapshotForRole(r.letterSnapshotJson, isCommittee),
  }));

  return c.json({
    requests: sanitized,
    pagination: buildPaginationMeta(page, limit, Number(countRow?.total ?? 0)),
  });
});

documentRoutes.get("/:id", async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);

  const [row] = await db
    .select({
      id: documentRequests.id,
      societyId: documentRequests.societyId,
      flatId: documentRequests.flatId,
      flatNo: flats.flatNo,
      requestedBy: documentRequests.requestedBy,
      requesterName: users.name,
      docType: documentRequests.docType,
      language: documentRequests.language,
      reason: documentRequests.reason,
      detailsJson: documentRequests.detailsJson,
      status: documentRequests.status,
      duesPaiseAtReview: documentRequests.duesPaiseAtReview,
      duesOverrideReason: documentRequests.duesOverrideReason,
      reviewNote: documentRequests.reviewNote,
      reviewedBy: documentRequests.reviewedBy,
      reviewedAt: documentRequests.reviewedAt,
      approvedBy: documentRequests.approvedBy,
      approvedAt: documentRequests.approvedAt,
      rejectedBy: documentRequests.rejectedBy,
      rejectedAt: documentRequests.rejectedAt,
      rejectReason: documentRequests.rejectReason,
      referenceNo: documentRequests.referenceNo,
      reservedRefNo: documentRequests.reservedRefNo,
      snapshotSha256: documentRequests.snapshotSha256,
      issuedAt: documentRequests.issuedAt,
      letterSnapshotJson: documentRequests.letterSnapshotJson,
      pdfKey: documentRequests.pdfKey,
      pdfVersion: documentRequests.pdfVersion,
      pdfPageCount: documentRequests.pdfPageCount,
      cancelledBy: documentRequests.cancelledBy,
      cancelledAt: documentRequests.cancelledAt,
      cancelReason: documentRequests.cancelReason,
      createdAt: documentRequests.createdAt,
      updatedAt: documentRequests.updatedAt,
    })
    .from(documentRequests)
    .innerJoin(users, eq(documentRequests.requestedBy, users.id))
    .leftJoin(flats, eq(documentRequests.flatId, flats.id))
    .where(and(eq(documentRequests.societyId, auth.societyId), eq(documentRequests.id, id)))
    .limit(1);

  if (!row) {
    return c.json({ error: "NOT_FOUND", message: "Document request not found" }, 404);
  }
  const canView =
    isCommittee ||
    row.requestedBy === auth.sub ||
    (auth.role !== "tenant" && auth.flatId && row.flatId === auth.flatId);
  if (!canView) {
    return c.json({ error: "FORBIDDEN", message: "Insufficient permissions" }, 403);
  }

  const liveDuesPaise =
    isCommittee || row.flatId === auth.flatId
      ? await computeFlatDuesPaise(db, auth.societyId, row.flatId)
      : null;

  return c.json({
    request: {
      ...row,
      letterSnapshotJson: sanitizeSnapshotForRole(row.letterSnapshotJson, isCommittee),
    },
    liveDuesPaise,
  });
});

/* ---------------- CREATE REQUEST ---------------- */

documentRoutes.post("/", async (c) => {
  const auth = c.get("auth");
  const body = await c.req.json<{
    docType?: string;
    language?: "en" | "mr";
    reason?: string;
    flatId?: string | null;
    details?: Record<string, string>;
  }>();

  const docType = (body.docType || "").trim();
  if (!isValidDocType(docType)) {
    return c.json({ error: "BAD_REQUEST", message: "Invalid document type" }, 400);
  }
  if (auth.role === "tenant" && docType !== "residence_proof") {
    return c.json(
      { error: "FORBIDDEN", message: "Tenants can only request a Residence Proof letter." },
      403,
    );
  }
  const reason = (body.reason || "").trim();
  if (!reason || reason.length > 500) {
    return c.json({ error: "BAD_REQUEST", message: "Reason is required (max 500 characters)" }, 400);
  }

  const language: "en" | "mr" = body.language === "mr" ? "mr" : "en";
  const db = drizzle(c.env.DB);
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);
  const isOwnerOnlyDoc = OWNER_ONLY_FLAT_DOCS.has(docType);

  if (isOwnerOnlyDoc) {
    if (auth.role === "tenant" || auth.role === "family" || !auth.flatId) {
      return c.json(
        { error: "FORBIDDEN", message: "Only a flat owner with an assigned flat can request No Dues or NOC letters." },
        403,
      );
    }
    if (body.flatId && body.flatId !== auth.flatId) {
      return c.json(
        { error: "FORBIDDEN", message: "No Dues and NOC letters can only be requested for your own flat." },
        403,
      );
    }
    // Committee roles must prove actual ownership of the flat via ownership_history
    if (auth.role !== "owner") {
      const [ownRow] = await db
        .select({ id: ownershipHistory.id })
        .from(ownershipHistory)
        .where(
          and(
            eq(ownershipHistory.societyId, auth.societyId),
            eq(ownershipHistory.flatId, auth.flatId),
            eq(ownershipHistory.userId, auth.sub),
            sql`${ownershipHistory.endDate} IS NULL`,
          ),
        )
        .limit(1);
      if (!ownRow) {
        return c.json(
          { error: "FORBIDDEN", message: "Only the registered owner of this flat can request No Dues or NOC letters." },
          403,
        );
      }
    }
  }

  const resolvedFlatId = isOwnerOnlyDoc
    ? auth.flatId
    : isCommittee
      ? body.flatId || auth.flatId
      : auth.flatId;

  if (resolvedFlatId) {
    const [flatCheck] = await db
      .select({ id: flats.id })
      .from(flats)
      .where(and(eq(flats.societyId, auth.societyId), eq(flats.id, resolvedFlatId)))
      .limit(1);
    if (!flatCheck) {
      return c.json({ error: "NOT_FOUND", message: "Flat not found in this society" }, 404);
    }
  }

  const cleanDetails: Record<string, string> = {};
  if (body.details && typeof body.details === "object") {
    for (const [k, v] of Object.entries(body.details)) {
      if (typeof v === "string" && v.trim()) {
        cleanDetails[k.slice(0, 40)] = v.trim().slice(0, 2000);
      }
    }
  }

  const duesPaise = await computeFlatDuesPaise(db, auth.societyId, resolvedFlatId ?? null);
  const id = newId();
  const now = nowIso();

  await db.insert(documentRequests).values({
    id,
    societyId: auth.societyId,
    flatId: resolvedFlatId ?? null,
    requestedBy: auth.sub,
    docType,
    language,
    reason,
    detailsJson: JSON.stringify(cleanDetails),
    status: "pending_review",
    duesPaiseAtReview: duesPaise,
    createdAt: now,
    updatedAt: now,
  });

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "document.request_create",
    entity: "document_request",
    entityId: id,
    diff: { actorRole: auth.role, docType, language, reason, amountPaise: duesPaise },
  });

  const [created] = await db
    .select()
    .from(documentRequests)
    .where(eq(documentRequests.id, id))
    .limit(1);
  return c.json({ request: created }, 201);
});

/* ---------------- SECRETARY REVIEW ---------------- */

documentRoutes.post("/:id/review", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{
    reviewNote?: string;
    customBody?: string;
    details?: Record<string, string>;
  }>().catch(() => ({} as { reviewNote?: string; customBody?: string; details?: Record<string, string> }));

  const db = drizzle(c.env.DB);
  const [reqRow] = await db
    .select()
    .from(documentRequests)
    .where(and(eq(documentRequests.societyId, auth.societyId), eq(documentRequests.id, id)))
    .limit(1);
  if (!reqRow) {
    return c.json({ error: "NOT_FOUND", message: "Document request not found" }, 404);
  }
  if (reqRow.status !== "pending_review" && reqRow.status !== "reviewed") {
    return c.json({ error: "CONFLICT", message: "Only pending/reviewed requests can be reviewed" }, 409);
  }

  let detailsObj: Record<string, string> = {};
  try {
    detailsObj = JSON.parse(reqRow.detailsJson || "{}") as Record<string, string>;
  } catch {
    detailsObj = {};
  }
  if (body.details && typeof body.details === "object") {
    for (const [k, v] of Object.entries(body.details)) {
      if (typeof v === "string") detailsObj[k.slice(0, 40)] = v.trim().slice(0, 2000);
    }
  }
  if (body.customBody !== undefined) {
    detailsObj.customBody = body.customBody.trim().slice(0, 4000);
  }

  const liveDuesPaise = await computeFlatDuesPaise(db, auth.societyId, reqRow.flatId);
  const now = nowIso();
  const [updated] = await db
    .update(documentRequests)
    .set({
      status: "reviewed",
      reviewNote: body.reviewNote?.trim() || reqRow.reviewNote || null,
      detailsJson: JSON.stringify(detailsObj),
      duesPaiseAtReview: liveDuesPaise,
      reviewedBy: auth.sub,
      reviewedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(documentRequests.societyId, auth.societyId),
        eq(documentRequests.id, id),
        inArray(documentRequests.status, ["pending_review", "reviewed"]),
      ),
    )
    .returning();
  if (!updated) {
    return c.json({ error: "CONFLICT", message: "Request state changed; please refresh" }, 409);
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "document.request_review",
    entity: "document_request",
    entityId: id,
    diff: { actorRole: auth.role, docType: reqRow.docType, amountPaise: liveDuesPaise, note: body.reviewNote?.trim() || null },
  });

  return c.json({ request: updated, liveDuesPaise });
});

/* ---------------- APPROVE & ISSUE LETTER ---------------- */

documentRoutes.post("/:id/approve", requireRole("chairman", "secretary", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{
    duesOverrideReason?: string;
    customBody?: string;
  }>().catch(() => ({} as { duesOverrideReason?: string; customBody?: string }));

  const db = drizzle(c.env.DB);
  const [reqRow] = await db
    .select()
    .from(documentRequests)
    .where(and(eq(documentRequests.societyId, auth.societyId), eq(documentRequests.id, id)))
    .limit(1);
  if (!reqRow) {
    return c.json({ error: "NOT_FOUND", message: "Document request not found" }, 404);
  }
  if (reqRow.status !== "pending_review" && reqRow.status !== "reviewed") {
    return c.json({ error: "CONFLICT", message: "Request is already processed" }, 409);
  }

  // Maker-checker: requester cannot approve own request; Chairman-only approval
  if (reqRow.requestedBy === auth.sub) {
    return c.json(
      { error: "FORBIDDEN", message: "Maker-checker rule: you cannot approve your own document request" },
      403,
    );
  }
  if (auth.role !== "chairman") {
    return c.json(
      { error: "FORBIDDEN", message: "Only Chairman can approve and issue official society letters" },
      403,
    );
  }

  const liveDuesPaise = await computeFlatDuesPaise(db, auth.societyId, reqRow.flatId);
  const overrideReason = body.duesOverrideReason?.trim() || "";

  if (reqRow.docType === "no_dues" && liveDuesPaise > 0) {
    return c.json(
      {
        error: "DUES_PENDING",
        message: `Cannot issue No Dues Certificate while ₹${(liveDuesPaise / 100).toLocaleString("en-IN")} is pending.`,
        duesPaise: liveDuesPaise,
      },
      409,
    );
  }
  if ((reqRow.docType === "noc_sale" || reqRow.docType === "noc_loan") && liveDuesPaise > 0 && !overrideReason) {
    return c.json(
      {
        error: "DUES_OVERRIDE_REQUIRED",
        message: `Flat has ₹${(liveDuesPaise / 100).toLocaleString("en-IN")} pending. Provide a reason to approve with pending dues.`,
        duesPaise: liveDuesPaise,
      },
      409,
    );
  }

  const [[soc], [requesterUser], [flatRow], officeBearers] = await Promise.all([
    db
      .select({
        name: societies.name,
        registrationNo: societies.registrationNo,
        address: societies.address,
        city: societies.city,
        settingsJson: societies.settingsJson,
      })
      .from(societies)
      .where(eq(societies.id, auth.societyId))
      .limit(1),
    db.select({ name: users.name }).from(users).where(eq(users.id, reqRow.requestedBy)).limit(1),
    reqRow.flatId
      ? db.select({ flatNo: flats.flatNo }).from(flats).where(eq(flats.id, reqRow.flatId)).limit(1)
      : Promise.resolve([]),
    getOfficeBearers(db, auth.societyId),
  ]);

  if (!soc) {
    return c.json({ error: "NOT_FOUND", message: "Society not found" }, 404);
  }

  const lh = parseLetterheadSettings(soc.settingsJson, soc);
  const missingAssets: string[] = [];
  if (!lh.sealKey) missingAssets.push("Society Seal/Stamp");
  if (!lh.signatures.chairman) missingAssets.push("Chairman Signature");
  if (!lh.signatures.secretary) missingAssets.push("Secretary Signature");
  if (missingAssets.length > 0) {
    return c.json(
      {
        error: "LETTERHEAD_INCOMPLETE",
        message: `Cannot issue official letter until Letterhead Settings has: ${missingAssets.join(", ")}.`,
      },
      409,
    );
  }
  const language: "en" | "mr" = reqRow.language === "mr" ? "mr" : "en";
  let detailsObj: Record<string, string> = {};
  try {
    detailsObj = JSON.parse(reqRow.detailsJson || "{}") as Record<string, string>;
  } catch {
    detailsObj = {};
  }
  if (body.customBody !== undefined && body.customBody.trim()) {
    detailsObj.customBody = body.customBody.trim().slice(0, 4000);
  }

  const socDisplayName = language === "mr" && lh.nameMr ? lh.nameMr : lh.nameEn || soc.name;
  const tpl = buildLetterTemplate({
    docType: reqRow.docType as DocumentType,
    language,
    societyName: socDisplayName,
    memberName: requesterUser?.name || "Member",
    flatNo: flatRow?.flatNo || "",
    reason: reqRow.reason,
    details: detailsObj,
    duesPaise: liveDuesPaise,
    duesOverrideReason: overrideReason || null,
  });

  const alreadyReserved = reqRow.reservedRefNo || reqRow.referenceNo;
  const year = new Date().getUTCFullYear();
  await db
    .insert(letterSequences)
    .values({ societyId: auth.societyId, year, lastSeq: 0 })
    .onConflictDoNothing();

  for (let attempt = 0; attempt < 2; attempt++) {
    const now = nowIso();
    let expectedSeq = 0;
    let referenceNo: string;
    if (alreadyReserved) {
      referenceNo = alreadyReserved;
    } else {
      const [seqRow] = await db
        .select({ lastSeq: letterSequences.lastSeq })
        .from(letterSequences)
        .where(and(eq(letterSequences.societyId, auth.societyId), eq(letterSequences.year, year)))
        .limit(1);
      expectedSeq = seqRow?.lastSeq ?? 0;
      referenceNo = `${lh.refPrefix}/${year}/${String(expectedSeq + 1).padStart(3, "0")}`;
    }

    const snapshot = {
      referenceNo,
      issuedAt: now,
      docType: reqRow.docType,
      language,
      flatNo: flatRow?.flatNo || "",
      memberName: requesterUser?.name || "Member",
      reason: reqRow.reason,
      heading: tpl.heading,
      subject: tpl.subject,
      paragraphs: tpl.paragraphs,
      duesPaise: liveDuesPaise,
      duesOverrideReason: overrideReason || null,
      letterhead: lh,
      signatories: {
        chairman: officeBearers.chairman || "",
        secretary: officeBearers.secretary || "",
        treasurer: officeBearers.treasurer || "",
      },
    };
    const snapshotJson = JSON.stringify(snapshot);
    const snapshotSha256 = await sha256HexString(snapshotJson);

    const ops: BatchItem<"sqlite">[] = [];
    if (!alreadyReserved) {
      ops.push(
        db
          .update(letterSequences)
          .set({ lastSeq: sql`${letterSequences.lastSeq} + 1` })
          .where(
            and(
              eq(letterSequences.societyId, auth.societyId),
              eq(letterSequences.year, year),
              eq(letterSequences.lastSeq, expectedSeq),
            ),
          ),
        makeBatchGuard(db, auth.societyId),
      );
    }
    ops.push(
      db
        .update(documentRequests)
        .set({
          // Approved with reserved ref — flips to 'issued' atomically only when PDF upload succeeds!
          status: "approved",
          detailsJson: JSON.stringify(detailsObj),
          duesPaiseAtReview: liveDuesPaise,
          duesOverrideReason: overrideReason || null,
          approvedBy: auth.sub,
          approvedAt: now,
          reservedRefNo: referenceNo,
          snapshotSha256,
          letterSnapshotJson: snapshotJson,
          updatedAt: now,
        })
        .where(
          and(
            eq(documentRequests.societyId, auth.societyId),
            eq(documentRequests.id, id),
            inArray(documentRequests.status, ["pending_review", "reviewed"]),
          ),
        ),
      makeBatchGuard(db, auth.societyId),
      db.insert(auditLog).values({
        id: newId(),
        societyId: auth.societyId,
        userId: auth.sub,
        action: "document.approve",
        entity: "document_request",
        entityId: id,
        diffJson: JSON.stringify({
          actorRole: auth.role,
          docType: reqRow.docType,
          flatNo: flatRow?.flatNo || null,
          referenceNo,
          amountPaise: liveDuesPaise,
          ...(overrideReason ? { reason: overrideReason } : {}),
        }),
        createdAt: now,
      }),
    );

    try {
      await db.batch(ops as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);

      const [updated] = await db
        .select()
        .from(documentRequests)
        .where(eq(documentRequests.id, id))
        .limit(1);
      return c.json({ request: updated });
    } catch (err) {
      if ((err as Error).message.includes("malformed JSON")) {
        const [check] = await db
          .select({ status: documentRequests.status })
          .from(documentRequests)
          .where(eq(documentRequests.id, id))
          .limit(1);
        if (!check || (check.status !== "pending_review" && check.status !== "reviewed")) {
          return c.json({ error: "CONFLICT", message: "Request already approved or rejected" }, 409);
        }
        if (attempt === 1) {
          return c.json({ error: "CONFLICT", message: "Concurrent update conflict, please retry" }, 409);
        }
        continue;
      }
      throw err;
    }
  }

  return c.json({ error: "CONFLICT", message: "Concurrent update conflict" }, 409);
});

/* ---------------- PHASE 2: UPLOAD & SECURE DOWNLOAD OF FLATTENED PDF ---------------- */

documentRoutes.post("/:id/upload-pdf", requireRole("chairman", "secretary", "treasurer"), async (c) => {
  if (!c.env.BUCKET) {
    return c.json({ error: "CONFIG_ERROR", message: "R2 storage is not configured" }, 500);
  }
  const auth = c.get("auth");
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);
  const [reqRow] = await db
    .select({
      id: documentRequests.id,
      status: documentRequests.status,
      docType: documentRequests.docType,
      referenceNo: documentRequests.referenceNo,
      reservedRefNo: documentRequests.reservedRefNo,
      snapshotSha256: documentRequests.snapshotSha256,
      letterSnapshotJson: documentRequests.letterSnapshotJson,
      pdfKey: documentRequests.pdfKey,
      pdfVersion: documentRequests.pdfVersion,
      pdfSha256: documentRequests.pdfSha256,
      pdfHistoryJson: documentRequests.pdfHistoryJson,
    })
    .from(documentRequests)
    .where(and(eq(documentRequests.societyId, auth.societyId), eq(documentRequests.id, id)))
    .limit(1);
  if (!reqRow) {
    return c.json({ error: "NOT_FOUND", message: "Document request not found" }, 404);
  }
  if (reqRow.status !== "approved" && reqRow.status !== "issued") {
    return c.json({ error: "CONFLICT", message: "Only approved/issued letters can store a PDF" }, 409);
  }

  const form = await c.req.formData();
  const file = form.get("file");
  const isRegenerate = String(form.get("regenerate") || "") === "1";
  const reason = String(form.get("reason") || "").trim();
  const claimedRef = String(form.get("referenceNo") || "").trim();
  const claimedSnapHash = String(form.get("snapshotSha256") || "").trim();
  const claimedPages = Number(form.get("pageCount") || 0);
  const expectedRef = reqRow.referenceNo || reqRow.reservedRefNo || "";

  if (reqRow.pdfKey) {
    if (!isRegenerate) {
      return c.json(
        { error: "CONFLICT", message: "Issued PDF is locked and cannot be replaced. Use Chairman regeneration with a reason." },
        409,
      );
    }
    if (auth.role !== "chairman") {
      return c.json({ error: "FORBIDDEN", message: "Only Chairman can regenerate an issued letter PDF." }, 403);
    }
    if (!reason) {
      return c.json({ error: "BAD_REQUEST", message: "Reason is required to regenerate an issued PDF." }, 400);
    }
  }

  // Bind uploaded PDF strictly to the approved snapshot & reference number
  if (claimedRef && claimedRef !== expectedRef) {
    return c.json({ error: "CONFLICT", message: "PDF reference number does not match this letter." }, 409);
  }
  if (claimedSnapHash && reqRow.snapshotSha256 && claimedSnapHash !== reqRow.snapshotSha256) {
    return c.json({ error: "CONFLICT", message: "PDF snapshot hash mismatch. Please reload and retry." }, 409);
  }

  if (!(file instanceof File)) {
    return c.json({ error: "BAD_REQUEST", message: "Missing PDF file" }, 400);
  }
  if (file.type !== "application/pdf") {
    return c.json({ error: "BAD_REQUEST", message: "Only PDF files are accepted" }, 400);
  }
  if (file.size > MAX_PDF_BYTES) {
    return c.json({ error: "PAYLOAD_TOO_LARGE", message: "PDF exceeds 4 MB limit" }, 413);
  }

  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const isPdf =
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d; // -
  if (!isPdf) {
    return c.json({ error: "BAD_REQUEST", message: "Invalid PDF content" }, 400);
  }
  const tailTxt = new TextDecoder("latin1").decode(bytes.slice(Math.max(0, bytes.length - 64)));
  if (!tailTxt.includes("%%EOF")) {
    return c.json({ error: "BAD_REQUEST", message: "Incomplete/truncated PDF file" }, 400);
  }

  const detectedPages = countPdfPagesHeuristic(bytes);
  const pageCount = detectedPages > 0 ? detectedPages : claimedPages > 0 ? Math.round(claimedPages) : 1;
  const sha256 = await sha256HexBytes(buf);
  const expectedVersion = Math.max(0, Number(reqRow.pdfVersion || 0));
  const nextVersion = expectedVersion + 1;
  const key = `societies/${auth.societyId}/letters/${id}-v${nextVersion}.pdf`;
  const now = nowIso();

  let history: Array<Record<string, unknown>> = [];
  try {
    history = JSON.parse(reqRow.pdfHistoryJson || "[]") as Array<Record<string, unknown>>;
  } catch {
    history = [];
  }
  if (reqRow.pdfKey) {
    history.push({
      version: expectedVersion || 1,
      pdfKey: reqRow.pdfKey,
      sha256: reqRow.pdfSha256 || null,
      replacedAt: now,
      replacedBy: auth.sub,
      reason,
    });
  }

  // Atomic conditional version lock: loser of concurrent upload receives 409 without overwriting issued PDF
  const [claimed] = await db
    .update(documentRequests)
    .set({
      status: "issued",
      referenceNo: expectedRef || reqRow.referenceNo,
      issuedAt: now,
      pdfKey: key,
      pdfVersion: nextVersion,
      pdfSha256: sha256,
      pdfPageCount: pageCount,
      pdfHistoryJson: JSON.stringify(history),
      updatedAt: now,
    })
    .where(
      and(
        eq(documentRequests.societyId, auth.societyId),
        eq(documentRequests.id, id),
        eq(documentRequests.pdfVersion, expectedVersion),
        inArray(documentRequests.status, ["approved", "issued"]),
      ),
    )
    .returning({ id: documentRequests.id });

  if (!claimed) {
    return c.json(
      { error: "CONFLICT", message: "Issued PDF was already saved concurrently. Please refresh." },
      409,
    );
  }

  await c.env.BUCKET.put(key, buf, {
    httpMetadata: { contentType: "application/pdf" },
    customMetadata: {
      societyId: auth.societyId,
      referenceNo: expectedRef,
      docType: reqRow.docType,
      snapshotSha256: reqRow.snapshotSha256 || "",
      version: String(nextVersion),
      pageCount: String(pageCount),
      sha256,
    },
  });

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: reqRow.pdfKey ? "document.pdf_regenerate" : "document.pdf_upload",
    entity: "document_request",
    entityId: id,
    diff: {
      actorRole: auth.role,
      referenceNo: expectedRef,
      note: `v${nextVersion} · ${pageCount}p`,
      ...(reason ? { reason } : {}),
    },
  });

  return c.json({ ok: true, status: "issued", referenceNo: expectedRef, pdfKey: key, pdfVersion: nextVersion, pdfSha256: sha256, pageCount });
});

documentRoutes.get("/:id/download", async (c) => {
  if (!c.env.BUCKET) {
    return c.json({ error: "CONFIG_ERROR", message: "R2 storage is not configured" }, 500);
  }
  const auth = c.get("auth");
  const id = c.req.param("id");
  const db = drizzle(c.env.DB);
  const isCommittee = COMMITTEE_ROLES.includes(auth.role);

  const [row] = await db
    .select({
      id: documentRequests.id,
      flatId: documentRequests.flatId,
      requestedBy: documentRequests.requestedBy,
      status: documentRequests.status,
      referenceNo: documentRequests.referenceNo,
      pdfKey: documentRequests.pdfKey,
    })
    .from(documentRequests)
    .where(and(eq(documentRequests.societyId, auth.societyId), eq(documentRequests.id, id)))
    .limit(1);

  if (!row || !row.pdfKey) {
    return c.json({ error: "NOT_FOUND", message: "PDF not available for this letter" }, 404);
  }
  const canView =
    isCommittee ||
    row.requestedBy === auth.sub ||
    (auth.role !== "tenant" && auth.flatId && row.flatId === auth.flatId);
  if (!canView) {
    return c.json({ error: "FORBIDDEN", message: "Insufficient permissions" }, 403);
  }
  if (row.status === "cancelled") {
    return c.json(
      { error: "FORBIDDEN", message: "Cancelled letters cannot be downloaded as raw PDF. Use View / Print to see the CANCELLED watermarked record." },
      403,
    );
  }

  const obj = await c.env.BUCKET.get(row.pdfKey);
  if (!obj) {
    return c.json({ error: "NOT_FOUND", message: "Stored PDF file not found" }, 404);
  }

  const safeName = `${(row.referenceNo || row.id).replace(/[^A-Za-z0-9_-]/g, "-")}.pdf`;
  const headers = new Headers();
  headers.set("Content-Type", "application/pdf");
  headers.set("Content-Disposition", `attachment; filename="${safeName}"`);
  headers.set("Cache-Control", "private, max-age=300");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(obj.body, { headers });
});

/* ---------------- REJECT & CANCEL ---------------- */

documentRoutes.post("/:id/reject", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{ reason?: string }>().catch(() => ({ reason: undefined }));
  const reason = body.reason?.trim() || "";
  if (!reason) {
    return c.json({ error: "BAD_REQUEST", message: "Rejection reason is required" }, 400);
  }
  const db = drizzle(c.env.DB);
  const [reqRow] = await db
    .select()
    .from(documentRequests)
    .where(and(eq(documentRequests.societyId, auth.societyId), eq(documentRequests.id, id)))
    .limit(1);
  if (!reqRow) {
    return c.json({ error: "NOT_FOUND", message: "Document request not found" }, 404);
  }
  if (reqRow.requestedBy === auth.sub) {
    return c.json({ error: "FORBIDDEN", message: "Maker-checker rule: you cannot reject your own request" }, 403);
  }
  const now = nowIso();
  const [updated] = await db
    .update(documentRequests)
    .set({
      status: "rejected",
      rejectedBy: auth.sub,
      rejectedAt: now,
      rejectReason: reason,
      updatedAt: now,
    })
    .where(
      and(
        eq(documentRequests.societyId, auth.societyId),
        eq(documentRequests.id, id),
        inArray(documentRequests.status, ["pending_review", "reviewed"]),
      ),
    )
    .returning();
  if (!updated) {
    return c.json({ error: "CONFLICT", message: "Only pending/reviewed requests can be rejected" }, 409);
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "document.reject",
    entity: "document_request",
    entityId: id,
    diff: { actorRole: auth.role, docType: reqRow.docType, reason },
  });

  return c.json({ request: updated });
});

documentRoutes.post("/:id/cancel", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{ reason?: string }>().catch(() => ({ reason: undefined }));
  const reason = body.reason?.trim() || "";
  if (!reason) {
    return c.json({ error: "BAD_REQUEST", message: "Cancellation reason is required" }, 400);
  }
  const db = drizzle(c.env.DB);
  const [reqRow] = await db
    .select()
    .from(documentRequests)
    .where(and(eq(documentRequests.societyId, auth.societyId), eq(documentRequests.id, id)))
    .limit(1);
  if (!reqRow) {
    return c.json({ error: "NOT_FOUND", message: "Document request not found" }, 404);
  }

  const [requesterMember] = await db
    .select({ role: societyMembers.role })
    .from(societyMembers)
    .where(and(eq(societyMembers.societyId, auth.societyId), eq(societyMembers.userId, reqRow.requestedBy)))
    .limit(1);
  if (auth.role !== "chairman" && requesterMember?.role !== "chairman") {
    return c.json({ error: "FORBIDDEN", message: "Only Chairman can cancel an issued letter" }, 403);
  }
  if (reqRow.status !== "approved" && reqRow.status !== "issued") {
    return c.json({ error: "CONFLICT", message: "Only approved/issued letters can be cancelled" }, 409);
  }

  const now = nowIso();
  const lockedRef = reqRow.referenceNo || reqRow.reservedRefNo || null;
  const [updated] = await db
    .update(documentRequests)
    .set({
      status: "cancelled",
      referenceNo: lockedRef,
      cancelledBy: auth.sub,
      cancelledAt: now,
      cancelReason: reason,
      updatedAt: now,
    })
    .where(
      and(
        eq(documentRequests.societyId, auth.societyId),
        eq(documentRequests.id, id),
        inArray(documentRequests.status, ["approved", "issued"]),
      ),
    )
    .returning();
  if (!updated) {
    return c.json({ error: "CONFLICT", message: "Letter is already cancelled" }, 409);
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "document.cancel",
    entity: "document_request",
    entityId: id,
    diff: { actorRole: auth.role, docType: reqRow.docType, referenceNo: reqRow.referenceNo, reason },
  });

  return c.json({ request: updated });
});
