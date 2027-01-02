import { and, desc, eq, gte, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import { Hono } from "hono";
import {
  auditLog,
  bills,
  documentRequests,
  flats,
  letterSequences,
  loginAttempts,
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
import { sendPushToUsers } from "../lib/webpush";
import { requireAuth, requireRole } from "../middleware/auth";
import { COMMITTEE_ROLES, type AppVariables, type Env } from "../types";

export const documentPublicRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();
export const documentRoutes = new Hono<{ Bindings: Env; Variables: AppVariables }>();

documentRoutes.use("*", requireAuth);

const DOC_TYPE_LABELS: Record<string, { en: string; mr: string }> = {
  no_dues: { en: "No Dues Certificate", mr: "थकबाकी नसल्याचे प्रमाणपत्र" },
  noc_loan: { en: "NOC for Bank Loan", mr: "बँक कर्जासाठी ना-हरकत प्रमाणपत्र" },
  noc_sale: { en: "NOC for Flat Sale / Transfer", mr: "फ्लॅट विक्री / हस्तांतरण ना-हरकत प्रमाणपत्र" },
  noc_rent: { en: "NOC for Renting Out Flat", mr: "भाड्याने देण्यासाठी ना-हरकत प्रमाणपत्र" },
  residence_proof: { en: "Residence Proof Letter", mr: "रहिवासी पुरावा पत्र" },
  share_certificate_copy: { en: "Share Certificate Copy", mr: "शेअर प्रमाणपत्र प्रत" },
  parking_allotment: { en: "Parking Allotment Letter", mr: "पार्किंग वाटप पत्र" },
  maintenance_statement: { en: "Maintenance Statement", mr: "देखभाल शुल्क विवरणपत्र" },
  general: { en: "General Society Letter", mr: "सामान्य सोसायटी पत्र" },
  other: { en: "Other Document", mr: "इतर कागदपत्र" },
};

function newVerifyToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hasEmbeddedPdfMarker(bytes: Uint8Array, expectedRef: string, expectedSnapHash: string): boolean {
  const txt = new TextDecoder("latin1").decode(bytes);
  return txt.includes(`REF:${expectedRef}|SNAP:${expectedSnapHash}`);
}

function schedulePush(
  c: { executionCtx?: { waitUntil?: (p: Promise<unknown>) => void } },
  job: Promise<unknown>,
) {
  try {
    c.executionCtx?.waitUntil?.(job);
  } catch {
    void job;
  }
}

async function getActiveRoleUserIds(
  db: DrizzleD1Database,
  societyId: string,
  roles: string[],
  excludeUserId?: string,
): Promise<string[]> {
  const now = nowIso();
  const rows = await db
    .select({ userId: societyMembers.userId })
    .from(societyMembers)
    .innerJoin(users, eq(societyMembers.userId, users.id))
    .where(
      and(
        eq(societyMembers.societyId, societyId),
        inArray(societyMembers.role, roles),
        eq(users.status, "active"),
        or(isNull(societyMembers.validTo), gte(societyMembers.validTo, now)),
      ),
    );
  return Array.from(new Set(rows.map((r) => r.userId))).filter((uid) => uid !== excludeUserId);
}

/* ---------------- PUBLIC QR VERIFICATION (NO AUTH, RATE-LIMITED, NO-STORE) ---------------- */

const VERIFY_WINDOW_MS = 60_000;
const VERIFY_MAX_PER_WINDOW = 20;

async function checkPublicVerifyRateLimit(
  db: DrizzleD1Database,
  key: string,
): Promise<boolean> {
  const nowMs = Date.now();
  const nowStr = new Date(nowMs).toISOString();
  const [row] = await db
    .select()
    .from(loginAttempts)
    .where(eq(loginAttempts.key, key))
    .limit(1);

  if (!row || !row.lockedUntil || row.lockedUntil <= nowStr) {
    const windowEnd = new Date(nowMs + VERIFY_WINDOW_MS).toISOString();
    await db
      .insert(loginAttempts)
      .values({ key, attempts: 1, lockedUntil: windowEnd, updatedAt: nowStr })
      .onConflictDoUpdate({
        target: loginAttempts.key,
        set: { attempts: 1, lockedUntil: windowEnd, updatedAt: nowStr },
      });
    return true;
  }

  if (row.attempts >= VERIFY_MAX_PER_WINDOW) {
    return false;
  }

  await db
    .update(loginAttempts)
    .set({ attempts: sql`${loginAttempts.attempts} + 1`, updatedAt: nowStr })
    .where(eq(loginAttempts.key, key));
  return true;
}

documentPublicRoutes.get("/verify/:token", async (c) => {
  c.header("Cache-Control", "no-store, no-cache, must-revalidate");
  c.header("Pragma", "no-cache");

  const token = (c.req.param("token") || "").trim();
  const db = drizzle(c.env.DB);
  const ip =
    c.req.header("cf-connecting-ip") ||
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";
  const rateKey = `verify:${ip.slice(0, 64)}:${token.slice(0, 12)}`;
  const allowed = await checkPublicVerifyRateLimit(db, rateKey);
  if (!allowed) {
    return c.json(
      { error: "RATE_LIMITED", message: "Too many attempts, try again later." },
      429,
    );
  }

  if (!/^[a-f0-9]{24,64}$/i.test(token)) {
    return c.json({ error: "NOT_FOUND", message: "Invalid verification token" }, 404);
  }
  const [row] = await db
    .select({
      docType: documentRequests.docType,
      status: documentRequests.status,
      referenceNo: documentRequests.referenceNo,
      reservedRefNo: documentRequests.reservedRefNo,
      duesPaiseAtReview: documentRequests.duesPaiseAtReview,
      duesOverrideReason: documentRequests.duesOverrideReason,
      approvedByName: documentRequests.approvedByName,
      approvedByRole: documentRequests.approvedByRole,
      approvedAt: documentRequests.approvedAt,
      issuedAt: documentRequests.issuedAt,
      cancelledAt: documentRequests.cancelledAt,
      cancelReason: documentRequests.cancelReason,
      pdfVersion: documentRequests.pdfVersion,
      pdfSha256: documentRequests.pdfSha256,
      pdfPageCount: documentRequests.pdfPageCount,
      pdfIntegrityStatus: documentRequests.pdfIntegrityStatus,
      legacyVerifiedAt: documentRequests.legacyVerifiedAt,
      requesterName: users.name,
      flatNo: flats.flatNo,
      societyName: societies.name,
      societyRegNo: societies.registrationNo,
      societySettingsJson: societies.settingsJson,
    })
    .from(documentRequests)
    .innerJoin(users, eq(documentRequests.requestedBy, users.id))
    .innerJoin(societies, eq(documentRequests.societyId, societies.id))
    .leftJoin(flats, eq(documentRequests.flatId, flats.id))
    .where(eq(documentRequests.verifyToken, token))
    .limit(1);

  if (!row || (row.status !== "approved" && row.status !== "issued" && row.status !== "cancelled")) {
    return c.json({ error: "NOT_FOUND", message: "Verification record not found" }, 404);
  }

  const lh = parseLetterheadSettings(row.societySettingsJson, {
    name: row.societyName,
    registrationNo: row.societyRegNo,
  });
  const labels = DOC_TYPE_LABELS[row.docType] || { en: row.docType, mr: row.docType };

  return c.json({
    verification: {
      societyNameEn: lh.nameEn || row.societyName,
      societyNameMr: lh.nameMr || "",
      regNoEn: lh.regNoEn || row.societyRegNo || "",
      regNoMr: lh.regNoMr || "",
      referenceNo: row.referenceNo || row.reservedRefNo || "",
      docType: row.docType,
      docTypeLabelEn: labels.en,
      docTypeLabelMr: labels.mr,
      flatNo: row.flatNo || null,
      requesterName: row.requesterName,
      status: row.status,
      approvedByName: row.approvedByName || "Chairman",
      approvedByRole: row.approvedByRole || "chairman",
      approvedAt: row.approvedAt,
      issuedAt: row.issuedAt,
      cancelledAt: row.cancelledAt,
      cancelReason: row.status === "cancelled" ? row.cancelReason : null,
      duesStatus: row.duesPaiseAtReview !== null && row.duesPaiseAtReview > 0 ? "pending" : "clear",
      duesOverrideReason: row.duesOverrideReason || null,
      pdfVersion: row.pdfVersion,
      pdfSha256: row.pdfSha256,
      pdfPageCount: row.pdfPageCount,
      pdfIntegrityStatus: row.pdfIntegrityStatus || (row.pdfSha256 ? "verified" : null),
      legacyVerifiedAt: row.legacyVerifiedAt,
    },
  });
});

async function sha256HexString(input: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(input).buffer as ArrayBuffer);
}

function countPdfPagesHeuristic(bytes: Uint8Array): number {
  const txt = new TextDecoder("latin1").decode(bytes);
  const matches = txt.match(/\/Type\s*\/Page\b(?!s)/g);
  return matches ? matches.length : 0;
}
async function hasActiveFlatOwnership(
  db: DrizzleD1Database,
  societyId: string,
  flatId: string | null | undefined,
  userId: string,
): Promise<boolean> {
  if (!flatId) return false;
  const [ownRow] = await db
    .select({ id: ownershipHistory.id })
    .from(ownershipHistory)
    .where(
      and(
        eq(ownershipHistory.societyId, societyId),
        eq(ownershipHistory.flatId, flatId),
        eq(ownershipHistory.userId, userId),
        sql`${ownershipHistory.endDate} IS NULL`,
      ),
    )
    .limit(1);
  return Boolean(ownRow);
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
      nameMr: users.nameMr,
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
  const map: {
    chairman?: string;
    secretary?: string;
    treasurer?: string;
    chairmanMr?: string;
    secretaryMr?: string;
    treasurerMr?: string;
  } = {};
  for (const r of rows) {
    if (r.role === "chairman" && !map.chairman) {
      map.chairman = r.name;
      if (r.nameMr) map.chairmanMr = r.nameMr;
    }
    if (r.role === "secretary" && !map.secretary) {
      map.secretary = r.name;
      if (r.nameMr) map.secretaryMr = r.nameMr;
    }
    if (r.role === "treasurer" && !map.treasurer) {
      map.treasurer = r.name;
      if (r.nameMr) map.treasurerMr = r.nameMr;
    }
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
    watermarkOpacity:
      body.watermarkOpacity !== undefined && Number.isFinite(Number(body.watermarkOpacity))
        ? Math.min(100, Math.max(5, Math.round(Number(body.watermarkOpacity))))
        : current.watermarkOpacity,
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
    } else if (auth.role === "family" || !auth.flatId) {
      // Family members can only see their own requests (never another owner's No Dues/NOC)
      conditions.push(eq(documentRequests.requestedBy, auth.sub));
    } else {
      conditions.push(
        sql`(${documentRequests.requestedBy} = ${auth.sub} OR (${documentRequests.flatId} = ${auth.flatId} AND ${documentRequests.docType} NOT IN ('no_dues','noc_loan','noc_sale','noc_rent')))`,
      );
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
      requesterNameMr: users.nameMr,
      docType: documentRequests.docType,
      language: documentRequests.language,
      reason: documentRequests.reason,
      detailsJson: documentRequests.detailsJson,
      status: documentRequests.status,
      duesPaiseAtReview: documentRequests.duesPaiseAtReview,
      duesOverrideReason: documentRequests.duesOverrideReason,
      reviewNote: documentRequests.reviewNote,
      reviewedAt: documentRequests.reviewedAt,
      approvedBy: documentRequests.approvedBy,
      approvedByName: documentRequests.approvedByName,
      approvedByRole: documentRequests.approvedByRole,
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
      pdfIntegrityStatus: documentRequests.pdfIntegrityStatus,
      legacyVerifiedAt: documentRequests.legacyVerifiedAt,
      verifyToken: documentRequests.verifyToken,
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

  const sanitized = await Promise.all(
    rows.map(async (r) => ({
      ...r,
      // Lazily expose canonical snapshot SHA-256 for pre-0031 legacy letters (hash from RAW snapshot before role sanitization)
      snapshotSha256:
        r.snapshotSha256 || (r.letterSnapshotJson ? await sha256HexString(r.letterSnapshotJson) : null),
      // Never expose raw PDF key on cancelled letters to any role (including committee)
      pdfKey: r.status === "cancelled" ? null : r.pdfKey,
      letterSnapshotJson: sanitizeSnapshotForRole(r.letterSnapshotJson, isCommittee),
    })),
  );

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
      requesterNameMr: users.nameMr,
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
      approvedByName: documentRequests.approvedByName,
      approvedByRole: documentRequests.approvedByRole,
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
      pdfSha256: documentRequests.pdfSha256,
      pdfPageCount: documentRequests.pdfPageCount,
      pdfIntegrityStatus: documentRequests.pdfIntegrityStatus,
      legacyVerifiedAt: documentRequests.legacyVerifiedAt,
      verifyToken: documentRequests.verifyToken,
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
  const isOwnerOnlyDoc = OWNER_ONLY_FLAT_DOCS.has(row.docType);
  const canView =
    isCommittee ||
    row.requestedBy === auth.sub ||
    (!isOwnerOnlyDoc && auth.role !== "tenant" && auth.role !== "family" && auth.flatId && row.flatId === auth.flatId);
  if (!canView) {
    return c.json({ error: "FORBIDDEN", message: "Insufficient permissions" }, 403);
  }

  const liveDuesPaise =
    isCommittee || row.flatId === auth.flatId
      ? await computeFlatDuesPaise(db, auth.societyId, row.flatId)
      : null;

  const canonicalSnapshotSha256 =
    row.snapshotSha256 || (row.letterSnapshotJson ? await sha256HexString(row.letterSnapshotJson) : null);

  return c.json({
    request: {
      ...row,
      snapshotSha256: canonicalSnapshotSha256,
      // Never expose raw PDF key on cancelled letters to any role (including committee)
      pdfKey: row.status === "cancelled" ? null : row.pdfKey,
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
        { error: "FORBIDDEN", message: "Only a registered flat owner can request No Dues or NOC letters." },
        403,
      );
    }
    if (body.flatId && body.flatId !== auth.flatId) {
      return c.json(
        { error: "FORBIDDEN", message: "No Dues and NOC letters can only be requested for your own flat." },
        403,
      );
    }
    // Require active ownership_history record (owner role alone is not proof)
    const ownsFlat = await hasActiveFlatOwnership(db, auth.societyId, auth.flatId, auth.sub);
    if (!ownsFlat) {
      return c.json(
        { error: "FORBIDDEN", message: "No active ownership record found for your flat. Only the registered owner can request No Dues or NOC letters." },
        403,
      );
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

  const label = DOC_TYPE_LABELS[docType]?.en || docType;
  const targets = await getActiveRoleUserIds(db, auth.societyId, ["chairman", "secretary"], auth.sub);
  if (targets.length > 0) {
    schedulePush(
      c,
      sendPushToUsers(c.env, auth.societyId, targets, {
        title: `New Document Request: ${label}`,
        body: reason.slice(0, 120),
        url: "/documents",
        tag: `doc-req-${id}`,
      }),
    );
  }
  return c.json({ request: created }, 201);
});

/* ---------------- MEMBER EDIT / RESUBMIT REQUEST ---------------- */

documentRoutes.patch("/:id", async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{
    language?: "en" | "mr";
    reason?: string;
    details?: Record<string, string>;
  }>().catch(() => ({} as { language?: "en" | "mr"; reason?: string; details?: Record<string, string> }));

  const db = drizzle(c.env.DB);
  const [reqRow] = await db
    .select()
    .from(documentRequests)
    .where(and(eq(documentRequests.societyId, auth.societyId), eq(documentRequests.id, id)))
    .limit(1);
  if (!reqRow) {
    return c.json({ error: "NOT_FOUND", message: "Document request not found" }, 404);
  }
  if (reqRow.requestedBy !== auth.sub) {
    return c.json({ error: "FORBIDDEN", message: "Only the requester can edit their document request" }, 403);
  }
  if (
    reqRow.status !== "pending_review" &&
    reqRow.status !== "changes_requested" &&
    reqRow.status !== "reviewed"
  ) {
    return c.json(
      { error: "CONFLICT", message: "Approved, issued, rejected, or cancelled requests cannot be edited" },
      409,
    );
  }

  const nextReason = body.reason !== undefined ? body.reason.trim() : reqRow.reason;
  if (!nextReason || nextReason.length > 500) {
    return c.json({ error: "BAD_REQUEST", message: "Reason is required (max 500 characters)" }, 400);
  }
  const nextLanguage: "en" | "mr" =
    body.language === "mr" || body.language === "en"
      ? body.language
      : reqRow.language === "mr"
        ? "mr"
        : "en";

  let detailsObj: Record<string, string> = {};
  try {
    detailsObj = JSON.parse(reqRow.detailsJson || "{}") as Record<string, string>;
  } catch {
    detailsObj = {};
  }
  if (body.details && typeof body.details === "object") {
    detailsObj = {};
    for (const [k, v] of Object.entries(body.details)) {
      if (typeof v === "string" && v.trim()) {
        detailsObj[k.slice(0, 40)] = v.trim().slice(0, 2000);
      }
    }
  }

  const liveDuesPaise = await computeFlatDuesPaise(db, auth.societyId, reqRow.flatId);
  const now = nowIso();
  const [updated] = await db
    .update(documentRequests)
    .set({
      language: nextLanguage,
      reason: nextReason,
      detailsJson: JSON.stringify(detailsObj),
      status: "pending_review",
      duesPaiseAtReview: liveDuesPaise,
      updatedAt: now,
    })
    .where(
      and(
        eq(documentRequests.societyId, auth.societyId),
        eq(documentRequests.id, id),
        inArray(documentRequests.status, ["pending_review", "changes_requested", "reviewed"]),
      ),
    )
    .returning();
  if (!updated) {
    return c.json({ error: "CONFLICT", message: "Request state changed; please refresh" }, 409);
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: "document.request_update",
    entity: "document_request",
    entityId: id,
    diff: { actorRole: auth.role, docType: reqRow.docType, language: nextLanguage, reason: nextReason },
  });

  const label = DOC_TYPE_LABELS[reqRow.docType]?.en || reqRow.docType;
  const targets = await getActiveRoleUserIds(db, auth.societyId, ["chairman", "secretary"], auth.sub);
  if (targets.length > 0) {
    schedulePush(
      c,
      sendPushToUsers(c.env, auth.societyId, targets, {
        title: `Document Request Updated: ${label}`,
        body: nextReason.slice(0, 120),
        url: "/documents",
        tag: `doc-upd-${id}`,
      }),
    );
  }

  return c.json({ request: updated });
});

/* ---------------- SECRETARY REVIEW / SEND BACK FOR CHANGES ---------------- */

documentRoutes.post("/:id/review", requireRole("chairman", "secretary"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{
    reviewNote?: string;
    customBody?: string;
    details?: Record<string, string>;
    requestChanges?: boolean;
  }>().catch(
    () =>
      ({} as {
        reviewNote?: string;
        customBody?: string;
        details?: Record<string, string>;
        requestChanges?: boolean;
      }),
  );

  const db = drizzle(c.env.DB);
  const [reqRow] = await db
    .select()
    .from(documentRequests)
    .where(and(eq(documentRequests.societyId, auth.societyId), eq(documentRequests.id, id)))
    .limit(1);
  if (!reqRow) {
    return c.json({ error: "NOT_FOUND", message: "Document request not found" }, 404);
  }
  if (
    reqRow.status !== "pending_review" &&
    reqRow.status !== "changes_requested" &&
    reqRow.status !== "reviewed"
  ) {
    return c.json({ error: "CONFLICT", message: "Only pending/reviewed requests can be reviewed" }, 409);
  }
  if (body.requestChanges && !body.reviewNote?.trim()) {
    return c.json(
      { error: "BAD_REQUEST", message: "Please enter a note explaining what changes the member should make." },
      400,
    );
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

  // Re-check current flat ownership at approval time for No Dues / NOC
  if (OWNER_ONLY_FLAT_DOCS.has(reqRow.docType)) {
    const stillOwner = await hasActiveFlatOwnership(db, auth.societyId, reqRow.flatId, reqRow.requestedBy);
    if (!stillOwner) {
      return c.json(
        { error: "OWNERSHIP_CHANGED", message: "Requester is no longer the registered owner of this flat. Approval blocked." },
        409,
      );
    }
  }

  const nextStatus = body.requestChanges ? "changes_requested" : "reviewed";
  const liveDuesPaise = await computeFlatDuesPaise(db, auth.societyId, reqRow.flatId);
  const now = nowIso();
  const [updated] = await db
    .update(documentRequests)
    .set({
      status: nextStatus,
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
        inArray(documentRequests.status, ["pending_review", "changes_requested", "reviewed"]),
      ),
    )
    .returning();
  if (!updated) {
    return c.json({ error: "CONFLICT", message: "Request state changed; please refresh" }, 409);
  }

  await writeAuditLog(db, {
    societyId: auth.societyId,
    userId: auth.sub,
    action: body.requestChanges ? "document.request_changes" : "document.request_review",
    entity: "document_request",
    entityId: id,
    diff: { actorRole: auth.role, docType: reqRow.docType, amountPaise: liveDuesPaise, note: body.reviewNote?.trim() || null },
  });

  const label = DOC_TYPE_LABELS[reqRow.docType]?.en || reqRow.docType;
  if (body.requestChanges) {
    if (reqRow.requestedBy !== auth.sub) {
      schedulePush(
        c,
        sendPushToUsers(c.env, auth.societyId, [reqRow.requestedBy], {
          title: `Changes Requested: ${label}`,
          body: body.reviewNote!.trim().slice(0, 120),
          url: "/documents",
          tag: `doc-chg-${id}`,
        }),
      );
    }
  } else {
    const chairIds = await getActiveRoleUserIds(db, auth.societyId, ["chairman"], auth.sub);
    if (chairIds.length > 0) {
      schedulePush(
        c,
        sendPushToUsers(c.env, auth.societyId, chairIds, {
          title: `Document Ready for Approval: ${label}`,
          body: body.reviewNote?.trim() || `Dues checked: ₹${(liveDuesPaise / 100).toLocaleString("en-IN")}`,
          url: "/documents",
          tag: `doc-rev-${id}`,
        }),
      );
    }
  }

  return c.json({ request: updated, liveDuesPaise });
});

/* ---------------- APPROVE & ISSUE LETTER ---------------- */

documentRoutes.post("/:id/approve", requireRole("chairman", "secretary", "treasurer"), async (c) => {
  const auth = c.get("auth");
  const id = c.req.param("id");
  const body = await c.req.json<{
    duesOverrideReason?: string;
    customBody?: string;
    memberNameMr?: string;
  }>().catch(() => ({} as { duesOverrideReason?: string; customBody?: string; memberNameMr?: string }));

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

  // Re-check current flat ownership at approval time for No Dues / NOC
  if (OWNER_ONLY_FLAT_DOCS.has(reqRow.docType)) {
    const stillOwner = await hasActiveFlatOwnership(db, auth.societyId, reqRow.flatId, reqRow.requestedBy);
    if (!stillOwner) {
      return c.json(
        { error: "OWNERSHIP_CHANGED", message: "Requester is no longer the registered owner of this flat. Approval blocked." },
        409,
      );
    }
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

  const [[soc], [requesterUser], [approverUser], [flatRow], officeBearers] = await Promise.all([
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
    db.select({ name: users.name, nameMr: users.nameMr }).from(users).where(eq(users.id, reqRow.requestedBy)).limit(1),
    db.select({ name: users.name, nameMr: users.nameMr }).from(users).where(eq(users.id, auth.sub)).limit(1),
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
  if (body.memberNameMr !== undefined) {
    if (body.memberNameMr.trim()) {
      detailsObj.memberNameMr = body.memberNameMr.trim().slice(0, 120);
    } else {
      delete detailsObj.memberNameMr;
    }
  }

  const socDisplayName = language === "mr" && lh.nameMr ? lh.nameMr : lh.nameEn || soc.name;
  const letterMemberName =
    language === "mr"
      ? detailsObj.memberNameMr?.trim() || requesterUser?.nameMr?.trim() || requesterUser?.name || "Member"
      : requesterUser?.name || "Member";
  const tpl = buildLetterTemplate({
    docType: reqRow.docType as DocumentType,
    language,
    societyName: socDisplayName,
    memberName: letterMemberName,
    flatNo: flatRow?.flatNo || "",
    reason: reqRow.reason,
    details: detailsObj,
    duesPaise: liveDuesPaise,
    duesOverrideReason: overrideReason || null,
  });

  const alreadyReserved = reqRow.reservedRefNo || reqRow.referenceNo;
  const verifyToken = reqRow.verifyToken || newVerifyToken();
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

    const approverName = approverUser?.name || officeBearers.chairman || "Chairman";
    const snapshot = {
      referenceNo,
      verifyToken,
      issuedAt: now,
      docType: reqRow.docType,
      language,
      flatNo: flatRow?.flatNo || "",
      memberName: letterMemberName,
      reason: reqRow.reason,
      heading: tpl.heading,
      subject: tpl.subject,
      paragraphs: tpl.paragraphs,
      duesPaise: liveDuesPaise,
      duesOverrideReason: overrideReason || null,
      approval: {
        approvedBy: auth.sub,
        approvedByName: approverName,
        approvedByRole: auth.role,
        approvedAt: now,
        referenceNo,
        docType: reqRow.docType,
        requesterName: requesterUser?.name || "Member",
        flatNo: flatRow?.flatNo || "",
        duesPaise: liveDuesPaise,
        duesOverrideReason: overrideReason || null,
      },
      letterhead: lh,
      signatories: {
        chairman:
          language === "mr"
            ? officeBearers.chairmanMr || officeBearers.chairman || ""
            : officeBearers.chairman || "",
        secretary:
          language === "mr"
            ? officeBearers.secretaryMr || officeBearers.secretary || ""
            : officeBearers.secretary || "",
        treasurer:
          language === "mr"
            ? officeBearers.treasurerMr || officeBearers.treasurer || ""
            : officeBearers.treasurer || "",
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
          // Approved with full approval record & reserved ref — flips to 'issued' only after R2 PDF is verified!
          status: "approved",
          detailsJson: JSON.stringify(detailsObj),
          duesPaiseAtReview: liveDuesPaise,
          duesOverrideReason: overrideReason || null,
          approvedBy: auth.sub,
          approvedByName: approverName,
          approvedByRole: auth.role,
          approvedAt: now,
          reservedRefNo: referenceNo,
          verifyToken,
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
          approvedByName: approverName,
          approvedAt: now,
          docType: reqRow.docType,
          flatNo: flatRow?.flatNo || null,
          requesterName: requesterUser?.name || "Member",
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

      if (reqRow.requestedBy !== auth.sub) {
        const label = DOC_TYPE_LABELS[reqRow.docType]?.en || reqRow.docType;
        schedulePush(
          c,
          sendPushToUsers(c.env, auth.societyId, [reqRow.requestedBy], {
            title: `Document Approved: ${label}`,
            body: `Ref ${referenceNo} approved by ${approverName}`,
            url: "/documents",
            tag: `doc-app-${id}`,
          }),
        );
      }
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
      requestedBy: documentRequests.requestedBy,
      approvedBy: documentRequests.approvedBy,
      approvedByRole: documentRequests.approvedByRole,
      referenceNo: documentRequests.referenceNo,
      reservedRefNo: documentRequests.reservedRefNo,
      verifyToken: documentRequests.verifyToken,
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

  // Tighter role gate: only Chairman may upload/regenerate official PDFs
  // (Exception: for chairman's own request approved by secretary/treasurer via maker-checker, that approver may perform the first upload.)
  const isMakerCheckerFirstUpload =
    !reqRow.pdfKey &&
    reqRow.approvedBy === auth.sub &&
    reqRow.approvedByRole !== "chairman" &&
    (auth.role === "secretary" || auth.role === "treasurer");
  if (auth.role !== "chairman" && !isMakerCheckerFirstUpload) {
    return c.json(
      { error: "FORBIDDEN", message: "Only Chairman can upload or regenerate official letter PDFs." },
      403,
    );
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

  // Mandatory referenceNo + snapshotSha256 binding on EVERY PDF upload (first or regenerate)
  if (!claimedRef || !claimedSnapHash) {
    return c.json(
      { error: "BAD_REQUEST", message: "referenceNo and snapshotSha256 are required to bind the PDF to this approved letter." },
      400,
    );
  }
  if (!expectedRef || claimedRef !== expectedRef) {
    return c.json({ error: "CONFLICT", message: "PDF reference number does not match this letter." }, 409);
  }
  if (!reqRow.letterSnapshotJson) {
    return c.json({ error: "CONFLICT", message: "Approval snapshot missing for this letter." }, 409);
  }
  const recomputedSnapHash = await sha256HexString(reqRow.letterSnapshotJson);
  const storedSnapHash = reqRow.snapshotSha256 || recomputedSnapHash;
  if (claimedSnapHash !== storedSnapHash || (reqRow.snapshotSha256 && recomputedSnapHash !== reqRow.snapshotSha256)) {
    return c.json(
      { error: "CONFLICT", message: "PDF snapshot hash mismatch or snapshot modified after approval." },
      409,
    );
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
  // Anti-accident metadata binding check (generated PDF embeds REF:<ref>|SNAP:<hash> in Info dictionary)
  if (!hasEmbeddedPdfMarker(bytes, expectedRef, storedSnapHash)) {
    return c.json(
      {
        error: "BAD_REQUEST",
        message: "PDF is missing the embedded verification marker for this approved letter. Please generate it from the portal.",
      },
      400,
    );
  }

  const detectedPages = countPdfPagesHeuristic(bytes);
  const pageCount = detectedPages > 0 ? detectedPages : claimedPages > 0 ? Math.round(claimedPages) : 1;
  const sha256 = await sha256HexBytes(buf);
  const expectedVersion = Math.max(0, Number(reqRow.pdfVersion || 0));
  const nextVersion = expectedVersion + 1;
  // Unique suffix guarantees a losing concurrent upload's cleanup never deletes the winner's R2 object
  const key = `societies/${auth.societyId}/letters/${id}-v${nextVersion}-${newId().slice(0, 8)}.pdf`;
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

  // Step 1: Upload PDF to R2 FIRST and verify object exists before marking letter 'issued'
  try {
    await c.env.BUCKET.put(key, buf, {
      httpMetadata: { contentType: "application/pdf" },
      customMetadata: {
        societyId: auth.societyId,
        referenceNo: expectedRef,
        docType: reqRow.docType,
        snapshotSha256: storedSnapHash,
        version: String(nextVersion),
        pageCount: String(pageCount),
        sha256,
      },
    });
    const verifiedObj = await c.env.BUCKET.head(key);
    if (!verifiedObj) {
      return c.json(
        { error: "STORAGE_ERROR", message: "PDF upload could not be verified in storage. Letter remains Approved / Pending PDF." },
        502,
      );
    }
  } catch {
    return c.json(
      { error: "STORAGE_ERROR", message: "PDF upload to storage failed. Letter remains Approved / Pending PDF; retry with same reference." },
      502,
    );
  }

  // Step 2: Atomic conditional version lock; if a concurrent request won, clean up orphan R2 object and return 409
  const ensureVerifyToken = reqRow.verifyToken || newVerifyToken();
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
      pdfIntegrityStatus: "verified",
      legacyVerifiedAt: null,
      verifyToken: ensureVerifyToken,
      snapshotSha256: storedSnapHash,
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
    if (c.env.BUCKET.delete) {
      await c.env.BUCKET.delete(key).catch(() => {});
    }
    return c.json(
      { error: "CONFLICT", message: "Issued PDF was already saved concurrently. Please refresh." },
      409,
    );
  }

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

  if (!reqRow.pdfKey && reqRow.requestedBy !== auth.sub) {
    const label = DOC_TYPE_LABELS[reqRow.docType]?.en || reqRow.docType;
    schedulePush(
      c,
      sendPushToUsers(c.env, auth.societyId, [reqRow.requestedBy], {
        title: `Official Letter Ready: ${label}`,
        body: `Ref ${expectedRef} is ready to download.`,
        url: "/documents",
        tag: `doc-iss-${id}`,
      }),
    );
  }

  return c.json({
    ok: true,
    status: "issued",
    referenceNo: expectedRef,
    verifyToken: ensureVerifyToken,
    pdfKey: key,
    pdfVersion: nextVersion,
    pdfSha256: sha256,
    pdfIntegrityStatus: "verified",
    pageCount,
  });
});

/* ---------------- LEGACY PDF HASH BACKFILL (CHAIRMAN ONLY) ---------------- */

documentRoutes.post("/admin/backfill-legacy-hashes", requireRole("chairman"), async (c) => {
  if (!c.env.BUCKET) {
    return c.json({ error: "CONFIG_ERROR", message: "R2 storage is not configured" }, 500);
  }
  const auth = c.get("auth");
  const db = drizzle(c.env.DB);
  const now = nowIso();

  const candidates = await db
    .select({
      id: documentRequests.id,
      referenceNo: documentRequests.referenceNo,
      letterSnapshotJson: documentRequests.letterSnapshotJson,
      snapshotSha256: documentRequests.snapshotSha256,
      pdfKey: documentRequests.pdfKey,
      pdfSha256: documentRequests.pdfSha256,
      pdfPageCount: documentRequests.pdfPageCount,
      pdfIntegrityStatus: documentRequests.pdfIntegrityStatus,
      verifyToken: documentRequests.verifyToken,
    })
    .from(documentRequests)
    .where(
      and(
        eq(documentRequests.societyId, auth.societyId),
        sql`${documentRequests.pdfKey} IS NOT NULL`,
        sql`(${documentRequests.pdfSha256} IS NULL OR ${documentRequests.snapshotSha256} IS NULL OR ${documentRequests.pdfIntegrityStatus} IS NULL OR ${documentRequests.verifyToken} IS NULL)`,
      ),
    )
    .limit(100);

  let verified = 0;
  let missing = 0;
  let tokensAdded = 0;

  for (const row of candidates) {
    if (!row.pdfKey) continue;
    const obj = await c.env.BUCKET.get(row.pdfKey);
    if (!obj) {
      await db
        .update(documentRequests)
        .set({
          pdfIntegrityStatus: "pdf_missing",
          updatedAt: now,
        })
        .where(and(eq(documentRequests.societyId, auth.societyId), eq(documentRequests.id, row.id)));
      await writeAuditLog(db, {
        societyId: auth.societyId,
        userId: auth.sub,
        action: "document.legacy_pdf_missing",
        entity: "document_request",
        entityId: row.id,
        diff: { actorRole: auth.role, referenceNo: row.referenceNo || null },
      });
      missing++;
      continue;
    }

    const buf = await obj.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const sha256 = row.pdfSha256 || (await sha256HexBytes(buf));
    const snapSha256 =
      row.snapshotSha256 || (row.letterSnapshotJson ? await sha256HexString(row.letterSnapshotJson) : null);
    const pageCount = row.pdfPageCount || countPdfPagesHeuristic(bytes) || 1;
    const verifyToken = row.verifyToken || newVerifyToken();
    const nextIntegrity =
      row.pdfIntegrityStatus === "verified" ? "verified" : "legacy_verified";
    const legacyAt = nextIntegrity === "legacy_verified" ? now : null;

    await db
      .update(documentRequests)
      .set({
        pdfSha256: sha256,
        ...(snapSha256 ? { snapshotSha256: snapSha256 } : {}),
        pdfPageCount: pageCount,
        pdfIntegrityStatus: nextIntegrity,
        ...(legacyAt ? { legacyVerifiedAt: legacyAt } : {}),
        verifyToken,
        updatedAt: now,
      })
      .where(and(eq(documentRequests.societyId, auth.societyId), eq(documentRequests.id, row.id)));

    if (!row.verifyToken) tokensAdded++;
    if (nextIntegrity === "legacy_verified") {
      await writeAuditLog(db, {
        societyId: auth.societyId,
        userId: auth.sub,
        action: "document.legacy_pdf_verified",
        entity: "document_request",
        entityId: row.id,
        diff: { actorRole: auth.role, referenceNo: row.referenceNo || null, note: `${pageCount}p · ${sha256.slice(0, 12)}` },
      });
      verified++;
    }
  }

  return c.json({ ok: true, checked: candidates.length, verified, missing, tokensAdded });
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
      docType: documentRequests.docType,
      requestedBy: documentRequests.requestedBy,
      status: documentRequests.status,
      referenceNo: documentRequests.referenceNo,
      pdfKey: documentRequests.pdfKey,
      pdfIntegrityStatus: documentRequests.pdfIntegrityStatus,
    })
    .from(documentRequests)
    .where(and(eq(documentRequests.societyId, auth.societyId), eq(documentRequests.id, id)))
    .limit(1);

  if (!row || !row.pdfKey) {
    return c.json({ error: "NOT_FOUND", message: "PDF not available for this letter" }, 404);
  }
  const isOwnerOnlyDoc = OWNER_ONLY_FLAT_DOCS.has(row.docType);
  const canView =
    isCommittee ||
    row.requestedBy === auth.sub ||
    (!isOwnerOnlyDoc && auth.role !== "tenant" && auth.role !== "family" && auth.flatId && row.flatId === auth.flatId);
  if (!canView) {
    return c.json({ error: "FORBIDDEN", message: "Insufficient permissions" }, 403);
  }
  if (row.status === "cancelled") {
    return c.json(
      { error: "FORBIDDEN", message: "Cancelled letters cannot be downloaded as raw PDF. Use View / Print to see the CANCELLED watermarked record." },
      403,
    );
  }
  if (row.pdfIntegrityStatus === "pdf_missing") {
    return c.json(
      { error: "PDF_MISSING", message: "Stored PDF file is missing. Chairman must regenerate/reissue this letter." },
      409,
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
        inArray(documentRequests.status, ["pending_review", "changes_requested", "reviewed"]),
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

  if (reqRow.requestedBy !== auth.sub) {
    const label = DOC_TYPE_LABELS[reqRow.docType]?.en || reqRow.docType;
    schedulePush(
      c,
      sendPushToUsers(c.env, auth.societyId, [reqRow.requestedBy], {
        title: `Document Request Rejected: ${label}`,
        body: reason.slice(0, 120),
        url: "/documents",
        tag: `doc-rej-${id}`,
      }),
    );
  }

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

  if (reqRow.requestedBy !== auth.sub) {
    const label = DOC_TYPE_LABELS[reqRow.docType]?.en || reqRow.docType;
    schedulePush(
      c,
      sendPushToUsers(c.env, auth.societyId, [reqRow.requestedBy], {
        title: `Issued Letter Cancelled: ${label}`,
        body: `${lockedRef ? `Ref ${lockedRef} · ` : ""}${reason.slice(0, 100)}`,
        url: "/documents",
        tag: `doc-can-${id}`,
      }),
    );
  }

  return c.json({ request: updated });
});
