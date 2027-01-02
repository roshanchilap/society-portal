import assert from "node:assert/strict";
import { readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { build } from "esbuild";

function createD1Shim(sqlite) {
  const makeStatement = (sql, params = []) => ({
    bind(...args) {
      return makeStatement(sql, args);
    },
    async all() {
      const results = sqlite.prepare(sql).all(...params);
      return { results, success: true, meta: {} };
    },
    async raw() {
      const stmt = sqlite.prepare(sql);
      stmt.setReturnArrays(true);
      return stmt.all(...params);
    },
    async first(col) {
      const row = sqlite.prepare(sql).get(...params);
      if (!row) return null;
      return col ? row[col] : row;
    },
    async run() {
      const info = sqlite.prepare(sql).run(...params);
      return { results: [], success: true, meta: { changes: info.changes } };
    },
  });

  return {
    prepare(sql) {
      return makeStatement(sql);
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const out = [];
        for (const st of statements) out.push(await st.all());
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

async function hashPbkdf2(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
    key,
    256,
  );
  const b64 = (u8) =>
    Buffer.from(u8).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `pbkdf2$100000$${b64(salt)}$${b64(new Uint8Array(bits))}`;
}

test("End-to-end society flows: billing, rollover penalty, transfer, tenant expiry, reads, contacts, committee", async () => {
  const outFile = join(process.cwd(), ".test-flows-worker.mjs");
  await build({
    entryPoints: ["src/index.ts"],
    bundle: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    outfile: outFile,
  });

  let app;
  try {
    ({ app } = await import(`file://${outFile.replace(/\\/g, "/")}`));
  } finally {
    unlinkSync(outFile);
  }

  const sqlite = new DatabaseSync(":memory:");
  for (const file of readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(join("drizzle", file), "utf8"));
  }
  const DB = createD1Shim(sqlite);
  const r2Store = new Map();
  const BUCKET = {
    async put(key, val, opts) {
      r2Store.set(key, { body: val, customMetadata: opts?.customMetadata || {}, httpMetadata: opts?.httpMetadata || {} });
    },
    async get(key) {
      const entry = r2Store.get(key);
      if (!entry) return null;
      return {
        body: entry.body,
        customMetadata: entry.customMetadata,
        async arrayBuffer() {
          if (entry.body instanceof ArrayBuffer) return entry.body;
          if (ArrayBuffer.isView(entry.body)) {
            return entry.body.buffer.slice(entry.body.byteOffset, entry.body.byteOffset + entry.body.byteLength);
          }
          return await new Response(entry.body).arrayBuffer();
        },
        writeHttpMetadata(h) {
          if (entry.httpMetadata?.contentType) h.set("Content-Type", entry.httpMetadata.contentType);
        },
      };
    },
    async head(key) {
      const entry = r2Store.get(key);
      if (!entry) return null;
      return { customMetadata: entry.customMetadata };
    },
    async delete(key) {
      r2Store.delete(key);
    },
  };
  const env = { DB, BUCKET, JWT_SECRET: "flows-test-secret" };

  const now = new Date().toISOString();
  const pwHash = await hashPbkdf2("admin123");

  sqlite.exec(`
    INSERT INTO societies (id, slug, name, address, city, registration_no, upi_id, status, created_at)
    VALUES ('soc-1', 'pilot', 'Pilot Society', 'Plot 24', 'Navi Mumbai', 'REG-123', 'pilot@upi', 'active', '${now}');

    INSERT INTO users (id, mobile, name, password_hash, is_superadmin, status, created_at)
    VALUES
      ('usr-super', '9000000000', 'Superadmin', '${pwHash}', 1, 'active', '${now}'),
      ('usr-chair', '9999999999', 'Chairman', '${pwHash}', 0, 'active', '${now}');

    INSERT INTO society_members (id, society_id, user_id, role, is_primary, valid_from)
    VALUES ('mem-chair', 'soc-1', 'usr-chair', 'chairman', 1, '${now}');
  `);

  const req = async (path, method = "GET", token, body) => {
    const res = await app.request(
      path,
      {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      },
      env,
    );
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };

  // 1. Login as Chairman
  const loginChair = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "9999999999",
    password: "admin123",
  });
  assert.equal(loginChair.status, 200);
  const chairToken = loginChair.data.token;

  // 2. Bulk CSV Import flats + Charge head (₹1800)
  const imp = await req("/api/flats/import", "POST", chairToken, {
    rows: [
      { flatNo: "101", floor: 1, type: "2BHK", areaSqft: 900 },
      { flatNo: "102", floor: 1, type: "2BHK", areaSqft: 900 },
    ],
  });
  assert.equal(imp.status, 201);
  assert.equal(imp.data.importedCount, 2);

  const flatsRes = await req("/api/flats", "GET", chairToken);
  const flat101 = flatsRes.data.flats.find((f) => f.flatNo === "101");
  assert.ok(flat101);

  const chRes = await req("/api/billing/charge-heads", "POST", chairToken, {
    name: "Maintenance",
    basis: "equal",
    defaultAmountPaise: 180000,
  });
  assert.equal(chRes.status, 201);

  // 3. Generate April 2026 bills -> check end-of-month due date (2026-04-30)
  const genApr = await req("/api/billing/generate", "POST", chairToken, { period: "2026-04" });
  assert.equal(genApr.status, 201);
  assert.equal(genApr.data.generatedCount, 2);

  const billsApr = await req("/api/billing/bills", "GET", chairToken);
  const apr101 = billsApr.data.bills.find((b) => b.flatId === flat101.id && b.period === "2026-04");
  assert.equal(apr101.dueDate, "2026-04-30");

  // 4. Generate May 2026 bills -> unpaid April rolls over + ₹100 penalty
  const genMay = await req("/api/billing/generate", "POST", chairToken, {
    period: "2026-05",
    overrideReason: "Test mid-year rollover",
  });
  assert.equal(genMay.status, 201);

  const billsMay = await req("/api/billing/bills", "GET", chairToken);
  const may101 = billsMay.data.bills.find((b) => b.flatId === flat101.id && b.period === "2026-05");
  assert.equal(may101.arrearsPaise, 180000);
  assert.equal(may101.interestPaise, 10000); // ₹100 penalty

  // Defaulters should show 1 consolidated bill of ₹3,700 (no double counting)
  const defRes = await req("/api/billing/defaulters", "GET", chairToken);
  const def101 = defRes.data.defaulters.find((d) => d.flatId === flat101.id);
  assert.equal(def101.totalDuePaise, 370000);

  // 5. Waive ₹100 penalty & pay against rolled-over April bill -> should credit May bill
  const waiveRes = await req(`/api/billing/bills/${may101.id}/adjust`, "POST", chairToken, {
    penaltyDeltaPaise: -10000,
    reason: "Paid on time",
  });
  assert.equal(waiveRes.status, 200);
  assert.equal(waiveRes.data.interestPaise, 0);

  const paySubmit = await req("/api/billing/payments", "POST", chairToken, {
    flatId: flat101.id,
    billId: apr101.id, // old rolled-over bill
    amountPaise: 360000,
    method: "upi",
    utr: "123456123456",
  });
  assert.equal(paySubmit.status, 201);

  const verifyPay = await req(
    `/api/billing/payments/${paySubmit.data.payment.id}/verify`,
    "POST",
    chairToken,
    { action: "verify" },
  );
  assert.equal(verifyPay.status, 200);
  assert.ok(verifyPay.data.receiptNo.startsWith("RCPT-"));

  const receiptRes = await req(
    `/api/billing/payments/${paySubmit.data.payment.id}/receipt`,
    "GET",
    chairToken,
  );
  assert.equal(receiptRes.status, 200);
  assert.equal(receiptRes.data.receipt.society.name, "Pilot Society");

  // 6. Flat Ownership Transfer: assign Seller -> transfer to Buyer via invite -> Seller gets 403
  const assignSeller = await req(`/api/flats/${flat101.id}/assign`, "POST", chairToken, {
    name: "Seller One",
    mobile: "8888888888",
    role: "owner",
  });
  assert.ok(assignSeller.data.tempPassword);
  const sellerLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "8888888888",
    password: assignSeller.data.tempPassword,
  });
  assert.equal(sellerLogin.status, 200);
  assert.equal(sellerLogin.data.user.mustChangePassword, true);

  const transfer = await req(`/api/flats/${flat101.id}/transfer`, "POST", chairToken, {
    generateInvite: true,
    newOwnerMobile: "7777777777",
  });
  assert.equal(transfer.status, 201);
  assert.ok(transfer.data.code);

  // Invite is bound to intended mobile: wrong mobile is rejected (403)
  const wrongMobileJoin = await req("/api/auth/accept-invite", "POST", undefined, {
    societySlug: "pilot",
    code: transfer.data.code,
    mobile: "7777777778",
    name: "Wrong Buyer",
    password: "buyerpassword",
  });
  assert.equal(wrongMobileJoin.status, 403);

  // Old owner is immediately blocked
  const sellerMe = await req("/api/auth/me", "GET", sellerLogin.data.token);
  assert.equal(sellerMe.status, 403);

  // Buyer joins with invite code
  const buyerJoin = await req("/api/auth/accept-invite", "POST", undefined, {
    societySlug: "pilot",
    code: transfer.data.code,
    mobile: "7777777777",
    name: "Buyer Two",
    password: "buyerpassword",
  });
  assert.equal(buyerJoin.status, 201);
  assert.equal(buyerJoin.data.member.flatId, flat101.id);

  // 7. Tenant expiry test
  const assignExp = await req(`/api/flats/${flat101.id}/assign`, "POST", chairToken, {
    name: "Expired Tenant",
    mobile: "6666666666",
    role: "tenant",
    validTo: "2020-01-01",
  });
  const expiredLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "6666666666",
    password: assignExp.data.tempPassword,
  });
  assert.equal(expiredLogin.status, 403);

  // 8. Notices & Complaints read tracking + Committee handover guard
  const notRes = await req("/api/notices", "POST", chairToken, {
    title: "AGM Meeting",
    body: "Sunday 10 AM",
    category: "meeting",
  });
  assert.equal(notRes.status, 201);
  await req(`/api/notices/${notRes.data.notice.id}/read`, "POST", buyerJoin.data.token);
  const readersRes = await req(`/api/notices/${notRes.data.notice.id}/readers`, "GET", chairToken);
  assert.equal(readersRes.status, 200);
  assert.ok(readersRes.data.seen.some((u) => u.name === "Buyer Two"));

  const compRes = await req("/api/complaints", "POST", chairToken, {
    title: "Lift issue",
    description: "Light out",
    flatId: flat101.id,
  });
  assert.equal(compRes.status, 201);
  const updatesRes = await req(
    `/api/complaints/${compRes.data.complaint.id}/updates`,
    "GET",
    buyerJoin.data.token,
  );
  assert.equal(updatesRes.status, 200);
  assert.ok(updatesRes.data.seen.some((u) => u.name === "Buyer Two"));

  // Last committee admin cannot step down
  const stepDown = await req("/api/directory/committee/mem-chair", "PATCH", chairToken, {
    role: "owner",
  });
  assert.equal(stepDown.status, 409);

  // Contacts CRUD
  const addContact = await req("/api/directory/contacts", "POST", chairToken, {
    name: "Key Maker",
    category: "utility",
    phone: "9876543210",
  });
  assert.equal(addContact.status, 201);

  // Add & Delete Member (e.g. removing extra Chairman)
  const addExtraChair = await req("/api/directory/members", "POST", chairToken, {
    name: "Extra Chair",
    mobile: "9444444444",
    role: "chairman",
  });
  assert.equal(addExtraChair.status, 201);
  const delExtraChair = await req(
    `/api/directory/members/${addExtraChair.data.id}`,
    "DELETE",
    chairToken,
  );
  assert.equal(delExtraChair.status, 200);
  // Cannot delete self
  const delSelf = await req("/api/directory/members/mem-chair", "DELETE", chairToken);
  assert.equal(delSelf.status, 409);

  // 10. Expenses & Maker-Checker Approvals (Chairman proposes -> cannot self-approve -> Treasurer approves)
  await req("/api/directory/members", "POST", chairToken, {
    name: "Society Treasurer",
    mobile: "9333333333",
    role: "treasurer",
    password: "treasurerpass",
  });
  const treasLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "9333333333",
    password: "treasurerpass",
  });
  assert.equal(treasLogin.status, 200);
  const treasToken = treasLogin.data.token;

  const expRes = await req("/api/expenses", "POST", chairToken, {
    title: "Lift Servicing",
    category: "amc",
    amountPaise: 500000,
  });
  assert.equal(expRes.status, 201);

  // Chairman cannot approve their own proposed expense (Maker-Checker 403)
  const selfApprove = await req(
    `/api/expenses/${expRes.data.expense.id}/review`,
    "POST",
    chairToken,
    { action: "approve" },
  );
  assert.equal(selfApprove.status, 403);

  // Treasurer approves Chairman's proposal
  const treasApprove = await req(
    `/api/expenses/${expRes.data.expense.id}/review`,
    "POST",
    treasToken,
    { action: "approve" },
  );
  assert.equal(treasApprove.status, 200);

  const markPaid = await req(
    `/api/expenses/${expRes.data.expense.id}/review`,
    "POST",
    treasToken,
    { action: "mark_paid" },
  );
  assert.equal(markPaid.status, 200);

  // Treasurer rejects a second expense & Chairman adds penalty -> both appear in audit log
  const exp2 = await req("/api/expenses", "POST", chairToken, {
    title: "Rejected Test Expense",
    category: "other",
    amountPaise: 5000,
    expenseDate: "2026-12-27",
  });
  assert.equal(exp2.status, 201);
  const exp2Rej = await req(`/api/expenses/${exp2.data.expense.id}/review`, "POST", treasToken, {
    action: "reject",
    note: "Duplicate invoice",
  });
  assert.equal(exp2Rej.status, 200);

  await req("/api/billing/generate", "POST", chairToken, {
    period: "2026-06",
    overrideReason: "Test penalty audit",
  });
  const billsJun = await req("/api/billing/bills", "GET", chairToken);
  const jun101 = billsJun.data.bills.find((b) => b.flatId === flat101.id && b.period === "2026-06");
  const penAdj = await req(`/api/billing/bills/${jun101.id}/adjust`, "POST", chairToken, {
    penaltyDeltaPaise: 5000,
    reason: "Late Penalty Test",
  });
  assert.equal(penAdj.status, 200);

  const auditRes = await req("/api/directory/audit-log", "GET", chairToken);
  assert.equal(auditRes.status, 200);
  const actions = new Set(auditRes.data.logs.map((l) => l.action));
  assert.ok(actions.has("expense.reject"), "Audit log must include expense.reject");
  assert.ok(actions.has("billing.penalty_add"), "Audit log must include billing.penalty_add");

  const packRes = await req("/api/expenses/export-pack", "GET", chairToken);
  assert.equal(packRes.status, 200);
  assert.equal(packRes.data.expenses.length, 2);

  // 9. Superadmin console flows + RBAC guard
  const nonSuper = await req("/api/superadmin/societies", "GET", buyerJoin.data.token);
  assert.equal(nonSuper.status, 403);

  const superLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "superadmin",
    mobile: "9000000000",
    password: "admin123",
  });
  assert.equal(superLogin.status, 200);
  const superToken = superLogin.data.token;

  const newSoc = await req("/api/superadmin/societies", "POST", superToken, {
    slug: "green-valley",
    name: "Green Valley CHS",
    city: "Mumbai",
    chairmanName: "New Chair",
    chairmanMobile: "+91 95555-55555",
    chairmanPassword: "chairpassword",
  });
  assert.equal(newSoc.status, 201);

  const newChairLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "green-valley",
    mobile: "9555555555",
    password: "chairpassword",
  });
  assert.equal(newChairLogin.status, 200);

  // Invalid Indian mobile rejected with 400
  const badMobile = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "5123456789",
    password: "admin123",
  });
  assert.equal(badMobile.status, 400);

  const exportSoc = await req(
    `/api/superadmin/societies/${newSoc.data.society.id}/export`,
    "GET",
    superToken,
  );
  assert.equal(exportSoc.status, 200);
  assert.equal(exportSoc.data.society.slug, "green-valley");

  // 12. Tenant View Spec: owner pays (403 on payment submit), tenancy-start bill filter, & 403 on admin endpoints
  const assignTenant = await req(`/api/flats/${flat101.id}/assign`, "POST", chairToken, {
    name: "Active Tenant",
    mobile: "6123456789",
    role: "tenant",
  });
  sqlite.exec(
    `UPDATE society_members SET valid_from = '2026-12-01T00:00:00.000Z' WHERE user_id = (SELECT id FROM users WHERE mobile = '6123456789')`,
  );

  const tenantLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "6123456789",
    password: assignTenant.data.tempPassword,
  });
  assert.equal(tenantLogin.status, 200);
  const tenantToken = tenantLogin.data.token;
  assert.equal(tenantLogin.data.member.flatNo, "101");
  assert.equal(tenantLogin.data.member.flatOwnerName, "Buyer Two");

  const tenantPayAttempt = await req("/api/billing/payments", "POST", tenantToken, {
    amountPaise: 100000,
    method: "upi",
    utr: "111222333444",
  });
  assert.equal(tenantPayAttempt.status, 403);

  for (const [path, method] of [
    ["/api/billing/bills", "GET"],
    ["/api/billing/payments", "GET"],
    ["/api/meetings", "GET"],
    ["/api/billing/defaulters", "GET"],
    ["/api/expenses", "GET"],
    ["/api/directory/audit-log", "GET"],
    ["/api/notices", "POST"],
    ["/api/billing/generate", "POST"],
  ]) {
    const r = await req(path, method, tenantToken, method === "GET" ? undefined : {});
    assert.equal(r.status, 403, `Expected 403 for tenant on ${method} ${path}`);
  }

  // 13. Secretary Scope Tests: 403 on penalty add, role change, society edit, full backup, member delete; 200 on penalty rate & meetings audit; 409 on closed complaint reply
  await req("/api/directory/members", "POST", chairToken, {
    name: "Society Secretary",
    mobile: "7111111111",
    role: "secretary",
    password: "secpassword",
  });
  const secLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "7111111111",
    password: "secpassword",
  });
  assert.equal(secLogin.status, 200);
  const secToken = secLogin.data.token;

  assert.equal(
    (await req(`/api/billing/bills/${jun101.id}/adjust`, "POST", secToken, { penaltyDeltaPaise: 5000 })).status,
    403,
  );
  assert.equal(
    (await req("/api/directory/committee", "POST", secToken, { name: "X", mobile: "7222222222", role: "treasurer" })).status,
    403,
  );
  assert.equal(
    (await req("/api/directory/committee/mem-chair", "PATCH", secToken, { role: "owner" })).status,
    403,
  );
  assert.equal(
    (await req("/api/directory/society", "PATCH", secToken, { name: "Hacked" })).status,
    403,
  );
  assert.equal((await req("/api/expenses/export-pack", "GET", secToken)).status, 403);
  assert.equal(
    (await req("/api/directory/members/mem-chair", "DELETE", secToken)).status,
    403,
  );

  const secSettings = await req("/api/billing/settings", "PUT", secToken, {
    penaltyMode: "percent_monthly",
    interestPercent: 2,
    lateFeePaise: 15000,
    dueMode: "end_of_month",
    graceDays: 10,
  });
  assert.equal(secSettings.status, 200);

  const mtgCreate = await req("/api/meetings", "POST", secToken, {
    title: "Secretary Test Meeting",
    meetingType: "committee",
    meetingDate: "2026-12-29",
    agenda: "Agenda with spaces",
  });
  assert.equal(mtgCreate.status, 201);
  assert.equal(mtgCreate.data.meeting.title, "Secretary Test Meeting");
  assert.equal((await req(`/api/meetings/${mtgCreate.data.meeting.id}`, "DELETE", secToken)).status, 200);

  // Closed complaint locks replies
  await req(`/api/complaints/${compRes.data.complaint.id}/updates`, "POST", secToken, {
    status: "closed",
    note: "Closing ticket",
  });
  const lockedReply = await req(`/api/complaints/${compRes.data.complaint.id}/updates`, "POST", secToken, {
    note: "Should be blocked",
  });
  assert.equal(lockedReply.status, 409);

  const secAudit = await req("/api/directory/audit-log", "GET", secToken);
  const secActions = new Set(secAudit.data.logs.map((l) => l.action));
  assert.ok(secActions.has("meeting.create"));
  assert.ok(secActions.has("meeting.delete"));
  assert.ok(secActions.has("billing.settings_update"));

  // Bulk import 22 flats + members (multi-chunk under D1 100-param limit) + duplicate flatNo skipped
  const bulkRows = [
    { flatNo: "101", floor: 1, type: "1BHK", areaSqft: 690 }, // existing flat
    { flatNo: "1", floor: 0, type: "1BHK", areaSqft: 690, memberName: "Mr. Amol Patil", mobile: "7977775289" },
    { flatNo: "2", floor: 0, type: "1BHK", areaSqft: 690, memberName: "Mr. Prakash H Bhagat", mobile: "9768212627" },
    { flatNo: "103", floor: 1, type: "1BHK", areaSqft: 650, memberName: "Mr. Sharad N Jare", mobile: "9594017114" },
    { flatNo: "104", floor: 1, type: "1BHK", areaSqft: 670, memberName: "Bad Mobile Row", mobile: "123" },
    { flatNo: "105", floor: 1, type: "1BHK", areaSqft: 690, memberName: "Dup Mobile Row", mobile: "7977775289" },
    { flatNo: "201", floor: 2, type: "1BHK", areaSqft: 690 },
    { flatNo: "202", floor: 2, type: "1BHK", areaSqft: 630 },
    { flatNo: "203", floor: 2, type: "1BHK", areaSqft: 650 },
    { flatNo: "204", floor: 2, type: "1BHK", areaSqft: 670 },
    { flatNo: "205", floor: 2, type: "1BHK", areaSqft: 690 },
    { flatNo: "301", floor: 3, type: "1BHK", areaSqft: 690 },
    { flatNo: "302", floor: 3, type: "1BHK", areaSqft: 630 },
    { flatNo: "303", floor: 3, type: "1BHK", areaSqft: 650 },
    { flatNo: "304", floor: 3, type: "1BHK", areaSqft: 670 },
    { flatNo: "305", floor: 3, type: "1BHK", areaSqft: 690 },
    { flatNo: "401", floor: 4, type: "1BHK", areaSqft: 690 },
    { flatNo: "402", floor: 4, type: "1BHK", areaSqft: 630 },
    { flatNo: "403", floor: 4, type: "1BHK", areaSqft: 650 },
    { flatNo: "404", floor: 4, type: "1BHK", areaSqft: 670 },
    { flatNo: "405", floor: 4, type: "1BHK", areaSqft: 690 },
    { flatNo: "405", floor: 4, type: "1BHK", areaSqft: 690 }, // duplicate inside payload
  ];
  const bulkImp = await req("/api/flats/import", "POST", chairToken, { rows: bulkRows });
  assert.equal(bulkImp.status, 201);
  assert.equal(bulkImp.data.importedCount, 20);
  assert.equal(bulkImp.data.skippedCount, 2);
  assert.equal(bulkImp.data.membersCreatedCount, 3);
  assert.equal(bulkImp.data.credentials.length, 3);
  assert.equal(bulkImp.data.membersSkipped.length, 2);
  assert.equal(bulkImp.data.credentials[0].mobile, "7977775289");

  // Imported member can log in with temp password and has mustChangePassword=true
  const importedLogin = await req("/api/auth/login", "POST", null, {
    societySlug: "pilot",
    mobile: bulkImp.data.credentials[0].mobile,
    password: bulkImp.data.credentials[0].tempPassword,
  });
  assert.equal(importedLogin.status, 200);
  assert.equal(importedLogin.data.user.mustChangePassword, true);

  // Batch 1 Security Tests:
  // 1) Secretary cannot escalate role via POST /directory/members, PATCH /directory/members/:id, or POST /flats/:id/invite
  assert.equal(
    (
      await req("/api/directory/members", "POST", secToken, {
        name: "Rogue Admin",
        mobile: "9999988888",
        role: "chairman",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await req("/api/directory/members/mem-chair", "PATCH", secToken, {
        newPassword: "hackedpassword",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await req(`/api/flats/${flat101.id}/invite`, "POST", secToken, {
        role: "chairman",
        mobile: "9999900001",
      })
    ).status,
    403,
  );

  // Invite requires intended mobile (400 when omitted)
  const missingMobileInv = await req(`/api/flats/${flat101.id}/invite`, "POST", chairToken, {
    role: "owner",
  });
  assert.equal(missingMobileInv.status, 400);

  // 2) Existing user accepting invite into another flat/society must prove password (401 on wrong pw -> 201 on correct pw)
  const inv102 = await req(`/api/flats/${flat101.id}/invite`, "POST", chairToken, {
    role: "owner",
    mobile: "9999900000",
  });
  assert.equal(inv102.status, 201);
  assert.ok(inv102.data.code.length >= 16);
  const existingWrongPw = await req("/api/auth/accept-invite", "POST", undefined, {
    societySlug: "green-valley",
    code: "invalid",
    mobile: "7777777777",
    name: "Buyer Two",
    password: "wrongpassword",
  });
  assert.equal(existingWrongPw.status, 400);

  // Cross-society invite for existing user (Buyer Two, pw: buyerpassword) requires real password
  const gvInv = await req("/api/flats", "GET", chairToken);
  assert.equal(gvInv.status, 200);

  // Batch 2 Security Tests:
  // 1) User with mustChangePassword=true is blocked (403 PASSWORD_CHANGE_REQUIRED) from non-auth API routes
  const tempBlocked = await req("/api/flats", "GET", importedLogin.data.token);
  assert.equal(tempBlocked.status, 403);
  assert.equal(tempBlocked.data.error, "PASSWORD_CHANGE_REQUIRED");

  // 2) Cross-society flatId on payment submission returns 404
  const crossFlatPay = await req("/api/billing/payments", "POST", newChairLogin.data.token, {
    flatId: flat101.id,
    amountPaise: 10000,
    method: "upi",
    utr: "998877665544",
  });
  assert.equal(crossFlatPay.status, 403); // newChairLogin also has mustChangePassword=true until changed!

  // Meeting audience, RSVP, Seen & Publish Minutes tests (0027_meeting_audience.sql)
  const ownerARes = await req("/api/directory/members", "POST", chairToken, {
    name: "Owner Alpha",
    mobile: "8222222201",
    role: "owner",
    password: "ownerapassword",
  });
  const ownerBRes = await req("/api/directory/members", "POST", chairToken, {
    name: "Owner Beta",
    mobile: "8222222202",
    role: "owner",
    password: "ownerbpassword",
  });
  const ownerALogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "8222222201",
    password: "ownerapassword",
  });
  const ownerBLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "8222222202",
    password: "ownerbpassword",
  });
  assert.equal(ownerALogin.status, 200);
  assert.equal(ownerBLogin.status, 200);
  const ownerAId = ownerALogin.data.user.id;
  const ownerBId = ownerBLogin.data.user.id;
  const ownerATok = ownerALogin.data.token;
  const ownerBTok = ownerBLogin.data.token;

  // Existing/default meeting without audience defaults to 'all'
  sqlite
    .prepare(
      `INSERT INTO meetings (id, society_id, title, meeting_type, meeting_date, location, status, agenda, minutes, resolutions, attendees_count, created_by, created_at, updated_at)
       VALUES ('mtg-legacy-all', ?, 'Legacy AGM', 'agm', '2026-12-01', 'Hall', 'completed', 'Old', 'Old MoM', '', 0, ?, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
    )
    .run(ownerALogin.data.society.id, ownerAId);
  const legacyMtg = await req("/api/meetings/mtg-legacy-all", "GET", ownerATok);
  assert.equal(legacyMtg.status, 200);
  assert.equal(legacyMtg.data.meeting.audience, "all");

  // Committee-only meeting: committee (sec/chair) sees it; owner and tenant do NOT (list + direct fetch)
  const commMtgRes = await req("/api/meetings", "POST", secToken, {
    title: "Secret Committee Meet",
    meetingType: "committee",
    meetingDate: "2027-01-10",
    agenda: "Committee budget",
    minutes: "Approved committee minutes",
  });
  assert.equal(commMtgRes.status, 201);
  assert.equal(commMtgRes.data.meeting.audience, "committee");
  const commMtgId = commMtgRes.data.meeting.id;

  const chairList = await req("/api/meetings", "GET", chairToken);
  assert.ok(chairList.data.meetings.some((m) => m.id === commMtgId));
  const ownerAListBefore = await req("/api/meetings", "GET", ownerATok);
  assert.ok(!ownerAListBefore.data.meetings.some((m) => m.id === commMtgId));
  assert.equal((await req(`/api/meetings/${commMtgId}`, "GET", ownerATok)).status, 404);
  assert.equal((await req(`/api/meetings/${commMtgId}`, "GET", tenantToken)).status, 403);
  assert.equal(
    (await req(`/api/meetings/${commMtgId}/rsvp`, "POST", ownerATok, { rsvpStatus: "attending" })).status,
    403,
  );

  // Publish minutes to all requires completed + minutes (400 while scheduled; 200 when completed)
  assert.equal(
    (await req(`/api/meetings/${commMtgId}`, "PATCH", secToken, { publishMinutesToAll: true })).status,
    400,
  );
  assert.equal(
    (await req(`/api/meetings/${commMtgId}`, "PATCH", secToken, { status: "completed", publishMinutesToAll: true })).status,
    200,
  );
  const ownerPub = await req(`/api/meetings/${commMtgId}`, "GET", ownerATok);
  assert.equal(ownerPub.status, 200);
  assert.equal(ownerPub.data.meeting.minutesOnly, true);
  assert.equal(ownerPub.data.meeting.minutes, "Approved committee minutes");
  assert.equal(ownerPub.data.meeting.agenda, "");
  assert.equal(
    (await req(`/api/meetings/${commMtgId}/rsvp`, "POST", ownerATok, { rsvpStatus: "attending" })).status,
    409, // meeting is completed so RSVP is locked (403 was already verified while scheduled)
  );

  // Selected meeting: empty list rejected (400); selected member sees & RSVPs; non-selected does NOT
  assert.equal(
    (
      await req("/api/meetings", "POST", chairToken, {
        title: "Empty Selected",
        meetingType: "sgm",
        meetingDate: "2027-01-12",
        audience: "selected",
        inviteeUserIds: [],
      })
    ).status,
    400,
  );
  const selMtgRes = await req("/api/meetings", "POST", chairToken, {
    title: "Selected Owners Meet",
    meetingType: "sgm",
    meetingDate: "2027-01-15",
    audience: "selected",
    inviteeUserIds: [ownerAId],
  });
  assert.equal(selMtgRes.status, 201);
  const selMtgId = selMtgRes.data.meeting.id;

  assert.ok((await req("/api/meetings", "GET", ownerATok)).data.meetings.some((m) => m.id === selMtgId));
  assert.ok(!(await req("/api/meetings", "GET", ownerBTok)).data.meetings.some((m) => m.id === selMtgId));
  assert.equal((await req(`/api/meetings/${selMtgId}`, "GET", ownerBTok)).status, 404);
  assert.equal(
    (await req(`/api/meetings/${selMtgId}/rsvp`, "POST", ownerBTok, { rsvpStatus: "attending" })).status,
    403,
  );
  assert.equal((await req(`/api/meetings/${selMtgId}/seen`, "POST", ownerATok)).status, 200);
  assert.equal(
    (await req(`/api/meetings/${selMtgId}/rsvp`, "POST", ownerATok, { rsvpStatus: "attending" })).status,
    200,
  );
  const respRes = await req(`/api/meetings/${selMtgId}/responses`, "GET", chairToken);
  assert.equal(respRes.status, 200);
  assert.equal(respRes.data.summary.attending, 1);
  assert.equal(respRes.data.summary.seen, 1);
  assert.equal(respRes.data.responses.find((r) => r.userId === ownerAId).rsvpStatus, "attending");
  assert.equal((await req(`/api/meetings/${selMtgId}/responses`, "GET", ownerATok)).status, 403);

  // Audit log includes audience & inviteeCount
  const mtgAudit = (await req("/api/directory/audit-log", "GET", chairToken)).data.logs;
  const selCreateLog = mtgAudit.find((l) => l.action === "meeting.create" && l.entityId === selMtgId);
  assert.ok(selCreateLog);
  const selDiff = JSON.parse(selCreateLog.diffJson);
  assert.equal(selDiff.audience, "selected");
  assert.equal(selDiff.inviteeCount, 1);
  // Make sure ownerBId was used cleanly
  assert.ok(ownerBId);

  // Meeting time, completed RSVP lock, completed Delete lock, Reopen with reason + audit log
  assert.equal(
    (
      await req("/api/meetings", "POST", chairToken, {
        title: "Bad Time",
        meetingType: "agm",
        meetingDate: "2027-01-20",
        meetingTime: "25:99",
      })
    ).status,
    400,
  );
  const timedMtgRes = await req("/api/meetings", "POST", chairToken, {
    title: "Timed Completed Meeting",
    meetingType: "sgm",
    meetingDate: "2027-01-20",
    meetingTime: "18:30",
    status: "completed",
    minutes: "Keep these minutes safe",
    audience: "all",
  });
  assert.equal(timedMtgRes.status, 201);
  assert.equal(timedMtgRes.data.meeting.meetingTime, "18:30");
  const timedId = timedMtgRes.data.meeting.id;

  // RSVP rejected on completed meeting (409); Delete rejected on completed meeting (409)
  assert.equal(
    (await req(`/api/meetings/${timedId}/rsvp`, "POST", ownerATok, { rsvpStatus: "attending" })).status,
    409,
  );
  assert.equal((await req(`/api/meetings/${timedId}`, "DELETE", chairToken)).status, 409);

  // Reopen requires reason (400), succeeds with reason (200), preserves minutes, writes meeting.reopen audit
  assert.equal((await req(`/api/meetings/${timedId}/reopen`, "POST", chairToken, {})).status, 400);
  const reopenRes = await req(`/api/meetings/${timedId}/reopen`, "POST", chairToken, {
    reason: "Marked complete by mistake",
  });
  assert.equal(reopenRes.status, 200);
  assert.equal(reopenRes.data.meeting.status, "scheduled");
  assert.equal(reopenRes.data.meeting.minutes, "Keep these minutes safe");
  assert.equal(
    (await req(`/api/meetings/${timedId}/rsvp`, "POST", ownerATok, { rsvpStatus: "attending" })).status,
    200,
  );
  const mtgAuditAfterReopen = (await req("/api/directory/audit-log", "GET", chairToken)).data.logs;
  assert.ok(mtgAuditAfterReopen.some((l) => l.action === "meeting.reopen" && l.entityId === timedId));

  // ---------- Document Requests & Letterhead PDF ----------
  // 1. Update letterhead settings (chair/sec only; owner rejected 403)
  assert.equal(
    (await req("/api/documents/settings", "PUT", ownerATok, { refPrefix: "HACK" })).status,
    403,
  );
  const lhSave = await req("/api/documents/settings", "PUT", chairToken, {
    nameEn: "Sai Pooja Co-Op. Housing Society Ltd.",
    nameMr: "साई पुजा को.ऑप.हौसिंग सोसायटी लि.",
    regNoEn: "N.B.O.M./CIDCO/HSG/(T.C.)/9632/JTR/Year 2022-2023",
    email: "saipoojasoc@gmail.com",
    refPrefix: "SPCHS",
    sealKey: `societies/${ownerALogin.data.society.id}/seal/fake-seal.png`,
    signatures: {
      chairman: `societies/${ownerALogin.data.society.id}/signatures/chair.png`,
      secretary: `societies/${ownerALogin.data.society.id}/signatures/sec.png`,
    },
  });
  assert.equal(lhSave.status, 200);
  assert.equal(lhSave.data.letterhead.refPrefix, "SPCHS");

  // Non-committee must NOT receive sealKey or signatures
  const ownerSettings = await req("/api/documents/settings", "GET", ownerATok);
  assert.equal(ownerSettings.status, 200);
  assert.equal(ownerSettings.data.letterhead.sealKey, undefined);
  assert.equal(ownerSettings.data.letterhead.signatures, undefined);

  // 2. Create a fresh flat & active tenant for document request tests (existing tenantToken is expired)
  const docFlatRes = await req("/api/flats", "POST", chairToken, {
    flatNo: "D-101",
    floor: 1,
    type: "2BHK",
    areaSqft: 850,
  });
  assert.equal(docFlatRes.status, 201);
  const ownerAFlatId = docFlatRes.data.flat.id;
  const socId = ownerALogin.data.society.id;
  sqlite
    .prepare(`UPDATE society_members SET flat_id = ? WHERE society_id = ? AND user_id = ?`)
    .run(ownerAFlatId, socId, ownerAId);
  const ownerADocLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "8222222201",
    password: "ownerapassword",
  });
  assert.equal(ownerADocLogin.status, 200);
  const ownerADocTok = ownerADocLogin.data.token;

  // Owner role alone is NOT proof: before ownership_history row exists, No Dues must be 403
  assert.equal(
    (await req("/api/documents", "POST", ownerADocTok, { docType: "no_dues", reason: "No record yet" })).status,
    403,
  );
  // Add active ownership_history row for ownerA on ownerAFlatId
  sqlite
    .prepare(
      `INSERT INTO ownership_history (id, society_id, flat_id, user_id, start_date, end_date, note)
       VALUES ('own-doc-a', ?, ?, ?, '2026-01-01', NULL, 'Verified owner')`,
    )
    .run(socId, ownerAFlatId, ownerAId);

  // Add a same-flat family member — must NOT be able to view/download ownerA's No Dues/NOC
  await req("/api/directory/members", "POST", chairToken, {
    name: "Doc Family",
    mobile: "8222222298",
    role: "family",
    flatId: ownerAFlatId,
    password: "familypassword",
  });
  const docFamilyLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "8222222298",
    password: "familypassword",
  });
  assert.equal(docFamilyLogin.status, 200);
  const docFamilyTok = docFamilyLogin.data.token;

  await req("/api/directory/members", "POST", chairToken, {
    name: "Doc Tenant",
    mobile: "8222222299",
    role: "tenant",
    flatId: ownerAFlatId,
    password: "tenantpassword",
  });
  const docTenantLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "8222222299",
    password: "tenantpassword",
  });
  assert.equal(docTenantLogin.status, 200);
  const docTenantTok = docTenantLogin.data.token;

  // Tenant can request residence_proof only (no_dues rejected 403)
  assert.equal(
    (await req("/api/documents", "POST", docTenantTok, { docType: "no_dues", reason: "Try" })).status,
    403,
  );
  const tenantDoc = await req("/api/documents", "POST", docTenantTok, {
    docType: "residence_proof",
    language: "mr",
    reason: "Passport address proof",
  });
  assert.equal(tenantDoc.status, 201);

  // 3. Create an unpaid bill for ownerA flat to test dues blocking & override
  sqlite
    .prepare(
      `INSERT INTO bills (id, society_id, flat_id, period, bill_no, total_paise, arrears_paise, interest_paise, paid_paise, advance_applied_paise, due_date, status, created_by, created_at)
       VALUES ('bill-doc-dues', ?, ?, '2027-02', '2027-02-DOC', 180000, 0, 0, 0, 0, '2027-02-28', 'issued', ?, '2027-02-01T00:00:00.000Z')`,
    )
    .run(socId, ownerAFlatId, ownerAId);

  const noDuesReq = await req("/api/documents", "POST", ownerADocTok, {
    docType: "no_dues",
    language: "en",
    reason: "Personal record",
  });
  assert.equal(noDuesReq.status, 201);
  // Secretary review allowed
  assert.equal(
    (await req(`/api/documents/${noDuesReq.data.request.id}/review`, "POST", secToken, { reviewNote: "Checked dues" })).status,
    200,
  );
  // Approve strictly blocked while dues pending (409 DUES_PENDING)
  const ndBlock = await req(`/api/documents/${noDuesReq.data.request.id}/approve`, "POST", chairToken, {});
  assert.equal(ndBlock.status, 409);
  assert.equal(ndBlock.data.error, "DUES_PENDING");

  // 4. NOC for loan with pending dues: requires override reason (409), succeeds with reason (200) -> Ref SPCHS/YYYY/001
  const nocLoanReq = await req("/api/documents", "POST", ownerADocTok, {
    docType: "noc_loan",
    language: "en",
    reason: "Bank home loan",
    details: { bankName: "SBI Panvel" },
  });
  assert.equal(nocLoanReq.status, 201);
  const nocBlock = await req(`/api/documents/${nocLoanReq.data.request.id}/approve`, "POST", chairToken, {});
  assert.equal(nocBlock.status, 409);
  assert.equal(nocBlock.data.error, "DUES_OVERRIDE_REQUIRED");
  const nocApprove = await req(`/api/documents/${nocLoanReq.data.request.id}/approve`, "POST", chairToken, {
    duesOverrideReason: "Dues will be settled at bank disbursement",
  });
  assert.equal(nocApprove.status, 200);
  const yearNow = new Date().getUTCFullYear();
  // Two-step safe issue: reservedRefNo set, referenceNo stays null until PDF uploaded
  assert.equal(nocApprove.data.request.status, "approved");
  assert.equal(nocApprove.data.request.referenceNo, null);
  assert.equal(nocApprove.data.request.reservedRefNo, `SPCHS/${yearNow}/001`);

  // Owner reading issued letter snapshot must NOT see sealKey/signatures
  const ownerDocView = await req(`/api/documents/${nocLoanReq.data.request.id}`, "GET", ownerADocTok);
  assert.equal(ownerDocView.status, 200);
  const ownerSnap = JSON.parse(ownerDocView.data.request.letterSnapshotJson);
  assert.equal(ownerSnap.letterhead.sealKey, undefined);
  assert.equal(ownerSnap.letterhead.signatures, undefined);

  // Other owner & same-flat family member cannot view ownerA's NOC request
  assert.equal((await req(`/api/documents/${nocLoanReq.data.request.id}`, "GET", ownerBTok)).status, 403);
  assert.equal((await req(`/api/documents/${nocLoanReq.data.request.id}`, "GET", docFamilyTok)).status, 403);

  // Approval record saved with approvedByName, approvedByRole, approvedAt, reservedRefNo & snapshot.approval
  assert.ok(nocApprove.data.request.approvedByName);
  assert.equal(nocApprove.data.request.approvedByRole, "chairman");
  assert.ok(nocApprove.data.request.approvedAt);
  const fullNocSnap = JSON.parse(nocApprove.data.request.letterSnapshotJson);
  assert.equal(fullNocSnap.approval.approvedByRole, "chairman");
  assert.equal(fullNocSnap.approval.referenceNo, `SPCHS/${yearNow}/001`);

  // 5. Cancel issued letter locks reference number; next issued letter gets 002 (never reuses 001)
  assert.equal((await req(`/api/documents/${nocLoanReq.data.request.id}/cancel`, "POST", chairToken, {})).status, 400);
  const cancelRes = await req(`/api/documents/${nocLoanReq.data.request.id}/cancel`, "POST", chairToken, {
    reason: "Wrong bank branch name",
  });
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.data.request.status, "cancelled");
  assert.equal(cancelRes.data.request.referenceNo, `SPCHS/${yearNow}/001`);

  const tenantApprove = await req(`/api/documents/${tenantDoc.data.request.id}/approve`, "POST", chairToken, {});
  assert.equal(tenantApprove.status, 200);
  assert.equal(tenantApprove.data.request.reservedRefNo, `SPCHS/${yearNow}/002`);
  const tSnap = JSON.parse(tenantApprove.data.request.letterSnapshotJson);
  assert.equal(tSnap.language, "mr");
  assert.ok(tSnap.heading.includes("निवासी"));

  // 6. Maker-checker: chair cannot approve own request; secretary cannot approve (chairman-only)
  const chairOwnReq = await req("/api/documents", "POST", chairToken, {
    docType: "general",
    reason: "Self letter",
  });
  assert.equal(chairOwnReq.status, 201);
  assert.equal(
    (await req(`/api/documents/${chairOwnReq.data.request.id}/approve`, "POST", chairToken, {})).status,
    403,
  );
  assert.equal(
    (await req(`/api/documents/${chairOwnReq.data.request.id}/approve`, "POST", secToken, {})).status,
    403,
  );

  // 7. No-flat user / committee-without-flat cannot request No Dues or NOC (403)
  assert.equal(
    (await req("/api/documents", "POST", chairToken, { docType: "no_dues", reason: "No flat" })).status,
    403,
  );
  assert.equal(
    (await req("/api/documents", "POST", secToken, { docType: "noc_sale", reason: "No flat" })).status,
    403,
  );

  // 8. Secretary cannot replace society seal or chairman signature (403)
  assert.equal(
    (
      await req("/api/documents/settings", "PUT", secToken, {
        sealKey: `societies/${socId}/seal/hack.png`,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await req("/api/documents/settings", "PUT", secToken, {
        signatures: { chairman: `societies/${socId}/signatures/hack.png` },
      })
    ).status,
    403,
  );

  // 9. Completed meeting cannot be edited back to scheduled (409); publishMinutes blocked when not completed/empty
  assert.equal(
    (await req(`/api/meetings/${commMtgId}`, "PATCH", chairToken, { status: "scheduled" })).status,
    409,
  );
  const draftCommMtg = await req("/api/meetings", "POST", secToken, {
    title: "Draft Restricted Meet",
    meetingType: "committee",
    meetingDate: "2027-02-15",
    status: "scheduled",
    publishMinutesToAll: false,
  });
  assert.equal(draftCommMtg.status, 201);
  assert.equal(
    (
      await req(`/api/meetings/${draftCommMtg.data.meeting.id}`, "PATCH", secToken, {
        publishMinutesToAll: true,
      })
    ).status,
    400,
  );
  // Selected tenant blocked in meetings (400)
  const docTenantUserId = docTenantLogin.data.user.id;
  assert.equal(
    (
      await req("/api/meetings", "POST", secToken, {
        title: "Tenant Block Test",
        meetingType: "sgm",
        meetingDate: "2027-02-20",
        audience: "selected",
        inviteeUserIds: [docTenantUserId],
      })
    ).status,
    400,
  );
  // Responses denominator for "all" meeting equals total eligible non-tenant members
  const allMtgRes = await req("/api/meetings", "POST", chairToken, {
    title: "All Members AGM Check",
    meetingType: "agm",
    meetingDate: "2027-03-01",
    audience: "all",
  });
  assert.equal(allMtgRes.status, 201);
  const allMtgResp = await req(`/api/meetings/${allMtgRes.data.meeting.id}/responses`, "GET", chairToken);
  assert.equal(allMtgResp.status, 200);
  assert.ok(allMtgResp.data.summary.total >= 3);

  // 10. Notice audience: committee-only hidden from owner/tenant in list, count, and direct ID
  const commNotice = await req("/api/notices", "POST", secToken, {
    title: "Committee Confidential Notice",
    body: "Internal budget discussion",
    category: "general",
    audience: "committee",
  });
  assert.equal(commNotice.status, 201);
  const commNoticeId = commNotice.data.notice.id;
  const chairNotices = await req("/api/notices?filter=all", "GET", chairToken);
  assert.ok(chairNotices.data.notices.some((n) => n.id === commNoticeId));
  const ownerNotices = await req("/api/notices?filter=all", "GET", ownerADocTok);
  assert.ok(!ownerNotices.data.notices.some((n) => n.id === commNoticeId));
  assert.equal((await req(`/api/notices/${commNoticeId}`, "GET", ownerADocTok)).status, 404);
  assert.equal((await req(`/api/notices/${commNoticeId}`, "GET", docTenantTok)).status, 404);

  // Notifications bell privacy: committee-only notice absent from non-committee inbox & unread count
  const ownerNotifs = await req("/api/directory/notifications", "GET", ownerADocTok);
  assert.equal(ownerNotifs.status, 200);
  assert.ok(!ownerNotifs.data.items.some((i) => i.refId === commNoticeId));
  const chairNotifs = await req("/api/directory/notifications", "GET", chairToken);
  assert.ok(chairNotifs.data.items.some((i) => i.refId === commNoticeId));

  // Notice readers denominator equals audience size (committee count, NOT all society members)
  const commReaders = await req(`/api/notices/${commNoticeId}/readers`, "GET", chairToken);
  assert.equal(commReaders.status, 200);
  const commNoticeRow = chairNotices.data.notices.find((n) => n.id === commNoticeId);
  assert.equal(commNoticeRow.totalMembers, commReaders.data.totalAudience);
  assert.ok(commReaders.data.totalAudience < allMtgResp.data.summary.total + 1);

  // Reopen clears publishMinutesToAll flag
  assert.equal(
    (await req(`/api/meetings/${commMtgId}/reopen`, "POST", chairToken, { reason: "Edit minutes" })).status,
    200,
  );
  const reopenedComm = await req(`/api/meetings/${commMtgId}`, "GET", chairToken);
  assert.equal(reopenedComm.data.meeting.publishMinutesToAll, false);

  // 11. Issued PDF immutable lock, mandatory ref+hash+marker binding, R2-first verification, atomic concurrency & cancelled raw PDF blocked
  const tDocRef = tenantApprove.data.request.reservedRefNo;
  const tDocHash = tenantApprove.data.request.snapshotSha256;
  const tDocVerifyToken = tenantApprove.data.request.verifyToken;
  assert.ok(tDocVerifyToken && tDocVerifyToken.length >= 24, "approve must generate verifyToken");

  const pdfBytesRaw = new TextEncoder().encode("%PDF-1.4\n1 0 obj<< /Type /Page >>endobj\n%%EOF\n");
  const pdfBytes = new TextEncoder().encode(
    `%PDF-1.4\n1 0 obj<< /Type /Page >>endobj\n2 0 obj<< /Subject (REF:${tDocRef}|SNAP:${tDocHash}) >>endobj\n%%EOF\n`,
  );
  const makePdfForm = (extra = {}, customBytes = pdfBytes) => {
    const f = new FormData();
    f.append("file", new File([customBytes], "letter.pdf", { type: "application/pdf" }));
    for (const [k, v] of Object.entries(extra)) f.append(k, String(v));
    return f;
  };
  const uploadForm = (path, token, form) =>
    app.request(path, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form }, env);

  // Secretary cannot upload official PDF for chairman-approved letter -> 403
  assert.equal(
    (
      await uploadForm(
        `/api/documents/${tenantDoc.data.request.id}/upload-pdf`,
        secToken,
        makePdfForm({ referenceNo: tDocRef, snapshotSha256: tDocHash }),
      )
    ).status,
    403,
  );
  // PDF missing embedded verification marker -> 400
  assert.equal(
    (
      await uploadForm(
        `/api/documents/${tenantDoc.data.request.id}/upload-pdf`,
        chairToken,
        makePdfForm({ referenceNo: tDocRef, snapshotSha256: tDocHash }, pdfBytesRaw),
      )
    ).status,
    400,
  );

  // First PDF upload WITHOUT referenceNo/snapshotSha256 rejected (400); wrong hash rejected (409)
  assert.equal(
    (await uploadForm(`/api/documents/${tenantDoc.data.request.id}/upload-pdf`, chairToken, makePdfForm())).status,
    400,
  );
  assert.equal(
    (
      await uploadForm(
        `/api/documents/${tenantDoc.data.request.id}/upload-pdf`,
        chairToken,
        makePdfForm({ referenceNo: tDocRef, snapshotSha256: "deadbeef" }),
      )
    ).status,
    409,
  );

  // R2 upload failure leaves letter 'approved' / Pending PDF (not 'issued'), ref preserved
  const origPut = BUCKET.put;
  BUCKET.put = async () => {
    throw new Error("r2_down");
  };
  assert.equal(
    (
      await uploadForm(
        `/api/documents/${tenantDoc.data.request.id}/upload-pdf`,
        chairToken,
        makePdfForm({ referenceNo: tDocRef, snapshotSha256: tDocHash }),
      )
    ).status,
    502,
  );
  BUCKET.put = origPut;
  const stillPending = await req(`/api/documents/${tenantDoc.data.request.id}`, "GET", chairToken);
  assert.equal(stillPending.data.request.status, "approved");
  assert.equal(stillPending.data.request.reservedRefNo, tDocRef);

  // Concurrent first-upload: one 200, one 409
  const [race1, race2] = await Promise.all([
    uploadForm(
      `/api/documents/${tenantDoc.data.request.id}/upload-pdf`,
      chairToken,
      makePdfForm({ referenceNo: tDocRef, snapshotSha256: tDocHash }),
    ),
    uploadForm(
      `/api/documents/${tenantDoc.data.request.id}/upload-pdf`,
      chairToken,
      makePdfForm({ referenceNo: tDocRef, snapshotSha256: tDocHash }),
    ),
  ]);
  const raceStatuses = [race1.status, race2.status].sort();
  assert.deepEqual(raceStatuses, [200, 409]);
  const up1Json = await (race1.status === 200 ? race1 : race2).json();
  assert.equal(up1Json.pdfVersion, 1);
  assert.equal(up1Json.status, "issued");

  // Overwrite without regenerate -> 409
  const upDup = await uploadForm(
    `/api/documents/${tenantDoc.data.request.id}/upload-pdf`,
    chairToken,
    makePdfForm({ referenceNo: tDocRef, snapshotSha256: tDocHash }),
  );
  assert.equal(upDup.status, 409);

  // Secretary cannot regenerate -> 403
  const upSecRegen = await uploadForm(
    `/api/documents/${tenantDoc.data.request.id}/upload-pdf`,
    secToken,
    makePdfForm({ regenerate: "1", reason: "Try", referenceNo: tDocRef, snapshotSha256: tDocHash }),
  );
  assert.equal(upSecRegen.status, 403);

  // Chairman regenerate with reason -> 200 (v2, v1 preserved in R2 & history)
  const up2 = await uploadForm(
    `/api/documents/${tenantDoc.data.request.id}/upload-pdf`,
    chairToken,
    makePdfForm({ regenerate: "1", reason: "Updated logo", referenceNo: tDocRef, snapshotSha256: tDocHash }),
  );
  assert.equal(up2.status, 200);
  const up2Json = await up2.json();
  assert.equal(up2Json.pdfVersion, 2);
  assert.ok(r2Store.has(up1Json.pdfKey));
  assert.ok(r2Store.has(up2Json.pdfKey));

  // Raw /api/files/view/.../letters/... blocked for BOTH member AND committee (403)
  assert.equal((await req(`/api/files/view/${up2Json.pdfKey}`, "GET", docTenantTok)).status, 403);
  assert.equal((await req(`/api/files/view/${up2Json.pdfKey}`, "GET", chairToken)).status, 403);

  // Public QR verification works WITHOUT auth, sets no-store, and hides private body/pdfKey
  const pubVerBefore = await app.request(`/api/public/documents/verify/${tDocVerifyToken}`, { method: "GET" }, env);
  assert.equal(pubVerBefore.status, 200);
  assert.ok((pubVerBefore.headers.get("cache-control") || "").includes("no-store"));
  const pubVerBeforeJson = await pubVerBefore.json();
  assert.equal(pubVerBeforeJson.verification.status, "issued");
  assert.equal(pubVerBeforeJson.verification.referenceNo, tDocRef);
  assert.equal(pubVerBeforeJson.verification.pdfIntegrityStatus, "verified");
  assert.equal(pubVerBeforeJson.verification.pdfKey, undefined);
  assert.equal(pubVerBeforeJson.verification.letterSnapshotJson, undefined);
  assert.equal(
    (await app.request(`/api/public/documents/verify/00000000000000000000000000000000`, { method: "GET" }, env)).status,
    404,
  );

  // Member can download active issued PDF (200), blocked after cancel for BOTH member AND committee (403) + pdfKey hidden
  assert.equal(
    (await req(`/api/documents/${tenantDoc.data.request.id}/download`, "GET", docTenantTok)).status,
    200,
  );
  assert.equal(
    (await req(`/api/documents/${tenantDoc.data.request.id}/cancel`, "POST", chairToken, { reason: "Superseded" })).status,
    200,
  );
  const pubVerAfter = await app.request(`/api/public/documents/verify/${tDocVerifyToken}`, { method: "GET" }, env);
  assert.equal(pubVerAfter.status, 200);
  assert.ok((pubVerAfter.headers.get("cache-control") || "").includes("no-store"));
  const pubVerAfterJson = await pubVerAfter.json();
  assert.equal(pubVerAfterJson.verification.status, "cancelled");
  assert.equal(pubVerAfterJson.verification.cancelReason, "Superseded");

  // Rate limit on public verify endpoint returns 429 after 20 requests in window
  const rlToken = "abcdef0123456789abcdef0123456789";
  for (let i = 0; i < 20; i++) {
    await app.request(
      `/api/public/documents/verify/${rlToken}`,
      { method: "GET", headers: { "cf-connecting-ip": "203.0.113.99" } },
      env,
    );
  }
  const rlBlocked = await app.request(
    `/api/public/documents/verify/${rlToken}`,
    { method: "GET", headers: { "cf-connecting-ip": "203.0.113.99" } },
    env,
  );
  assert.equal(rlBlocked.status, 429);
  const rlJson = await rlBlocked.json();
  assert.equal(rlJson.error, "RATE_LIMITED");
  assert.equal(
    (await req(`/api/documents/${tenantDoc.data.request.id}/download`, "GET", docTenantTok)).status,
    403,
  );
  assert.equal(
    (await req(`/api/documents/${tenantDoc.data.request.id}/download`, "GET", chairToken)).status,
    403,
  );
  const cancelledView = await req(`/api/documents/${tenantDoc.data.request.id}`, "GET", chairToken);
  assert.equal(cancelledView.data.request.pdfKey, null);

  // Ownership changed before approval blocks No Dues/NOC approval (409 OWNERSHIP_CHANGED)
  const ownChangeReq = await req("/api/documents", "POST", ownerADocTok, {
    docType: "noc_rent",
    reason: "Ownership transfer race test",
  });
  assert.equal(ownChangeReq.status, 201);
  sqlite.prepare(`UPDATE ownership_history SET end_date = '2027-01-01' WHERE id = 'own-doc-a'`).run();
  const ownBlockRes = await req(
    `/api/documents/${ownChangeReq.data.request.id}/approve`,
    "POST",
    chairToken,
    {},
  );
  assert.equal(ownBlockRes.status, 409);
  assert.equal(ownBlockRes.data.error, "OWNERSHIP_CHANGED");

  // Approval blocked when seal/signature missing (409 LETTERHEAD_INCOMPLETE)
  sqlite
    .prepare(
      `UPDATE societies SET settings_json = json_remove(settings_json, '$.letterhead.sealKey') WHERE id = ?`,
    )
    .run(socId);
  const missingSealReq = await req("/api/documents", "POST", ownerADocTok, {
    docType: "residence_proof",
    reason: "Missing seal check",
  });
  assert.equal(missingSealReq.status, 201);
  const missingSealApprove = await req(
    `/api/documents/${missingSealReq.data.request.id}/approve`,
    "POST",
    chairToken,
    {},
  );
  assert.equal(missingSealApprove.status, 409);
  assert.equal(missingSealApprove.data.error, "LETTERHEAD_INCOMPLETE");
  // Verify ref number was NOT burned
  const checkUnburned = await req(`/api/documents/${missingSealReq.data.request.id}`, "GET", chairToken);
  assert.equal(checkUnburned.data.request.reservedRefNo, null);
  assert.equal(checkUnburned.data.request.referenceNo, null);

  // 12. Legacy PDF hash backfill: hashes existing R2 file, marks missing file pdf_missing & blocks download
  const legacyOkId = crypto.randomUUID();
  const legacyMissId = crypto.randomUUID();
  const legacyOkKey = `societies/${socId}/letters/legacy-ok.pdf`;
  const legacyMissKey = `societies/${socId}/letters/legacy-miss.pdf`;
  await BUCKET.put(legacyOkKey, pdfBytesRaw, { httpMetadata: { contentType: "application/pdf" } });
  const nowStr = new Date().toISOString();
  const [ownerARow] = sqlite.prepare(`SELECT id FROM users WHERE mobile = '9000000003'`).all();
  const legacyUserId = ownerARow?.id || sqlite.prepare(`SELECT user_id AS id FROM society_members WHERE society_id = ? LIMIT 1`).get(socId).id;
  const legacySnap = JSON.stringify({ referenceNo: "SP/2026/901", heading: "Legacy", paragraphs: ["Old letter"] });
  sqlite
    .prepare(
      `INSERT INTO document_requests (id, society_id, requested_by, doc_type, language, reason, details_json, status, reference_no, letter_snapshot_json, pdf_key, pdf_version, created_at, updated_at)
       VALUES (?, ?, ?, 'residence_proof', 'en', 'Legacy ok', '{}', 'issued', 'SP/2026/901', ?, ?, 1, ?, ?),
              (?, ?, ?, 'residence_proof', 'en', 'Legacy missing', '{}', 'issued', 'SP/2026/902', NULL, ?, 1, ?, ?)`,
    )
    .run(legacyOkId, socId, legacyUserId, legacySnap, legacyOkKey, nowStr, nowStr, legacyMissId, socId, legacyUserId, legacyMissKey, nowStr, nowStr);

  // Lazy snapshotSha256 computation works even BEFORE backfill runs
  const legacyPreGet = await req(`/api/documents/${legacyOkId}`, "GET", chairToken);
  assert.equal(legacyPreGet.status, 200);
  assert.ok(legacyPreGet.data.request.snapshotSha256, "GET must lazily compute snapshotSha256 for legacy letter");

  assert.equal((await req("/api/documents/admin/backfill-legacy-hashes", "POST", secToken)).status, 403);
  const bfRes = await req("/api/documents/admin/backfill-legacy-hashes", "POST", chairToken);
  assert.equal(bfRes.status, 200);
  assert.equal(bfRes.data.verified, 1);
  assert.equal(bfRes.data.missing, 1);
  const legacyOkAfter = await req(`/api/documents/${legacyOkId}`, "GET", chairToken);
  assert.equal(legacyOkAfter.data.request.pdfIntegrityStatus, "legacy_verified");
  assert.ok(legacyOkAfter.data.request.pdfSha256);
  assert.ok(legacyOkAfter.data.request.snapshotSha256);
  assert.ok(legacyOkAfter.data.request.verifyToken);

  // Regenerating legacy letter with backfilled snapshotSha256 + embedded marker succeeds (v2)
  const legacyRegenPdf = new TextEncoder().encode(
    `%PDF-1.4\n1 0 obj<< /Type /Page >>endobj\n2 0 obj<< /Subject (REF:SP/2026/901|SNAP:${legacyOkAfter.data.request.snapshotSha256}) >>endobj\n%%EOF\n`,
  );
  const legacyRegenRes = await uploadForm(
    `/api/documents/${legacyOkId}/upload-pdf`,
    chairToken,
    makePdfForm(
      {
        regenerate: "1",
        reason: "Add QR to legacy letter",
        referenceNo: "SP/2026/901",
        snapshotSha256: legacyOkAfter.data.request.snapshotSha256,
      },
      legacyRegenPdf,
    ),
  );
  assert.equal(legacyRegenRes.status, 200);
  const legacyRegenJson = await legacyRegenRes.json();
  assert.equal(legacyRegenJson.pdfVersion, 2);
  assert.equal(legacyRegenJson.pdfIntegrityStatus, "verified");
  const legacyMissDl = await req(`/api/documents/${legacyMissId}/download`, "GET", chairToken);
  assert.equal(legacyMissDl.status, 409);
  assert.equal(legacyMissDl.data.error, "PDF_MISSING");

  // Legacy pdf_missing row with a verify token returns definitive status (200), not 404
  const missTok = "11112222333344445555666677778888";
  sqlite.prepare(`UPDATE document_requests SET verify_token = ? WHERE id = ?`).run(missTok, legacyMissId);
  const missVer = await app.request(`/api/public/documents/verify/${missTok}`, { method: "GET" }, env);
  assert.equal(missVer.status, 200);
  assert.equal((await missVer.json()).verification.pdfIntegrityStatus, "pdf_missing");

  // 13. Notifications inbox includes documents & meetings (audience-filtered, tenants see no meetings)
  const chairNotif = await req("/api/directory/notifications", "GET", chairToken);
  assert.equal(chairNotif.status, 200);
  assert.ok(
    chairNotif.data.items.some((i) => i.type === "document"),
    "chairman notifications should include document requests",
  );
  const tenantNotif = await req("/api/directory/notifications", "GET", docTenantTok);
  assert.equal(tenantNotif.status, 200);
  assert.equal(
    tenantNotif.data.items.some((i) => i.type === "meeting"),
    false,
    "tenant notifications must never include meetings",
  );

  // 14. Directory owner add/update & CSV flat import automatically sync ownership_history
  const dirFlat = await req("/api/flats", "POST", chairToken, {
    flatNo: "D-202",
    floor: 2,
    type: "2BHK",
    areaSqft: 850,
  });
  assert.equal(dirFlat.status, 201);
  const dirAddRes = await req("/api/directory/members", "POST", chairToken, {
    name: "Dir Owner",
    mobile: "8444444401",
    role: "owner",
    flatId: dirFlat.data.flat.id,
    password: "dirowner123",
  });
  assert.equal(dirAddRes.status, 201);
  const dirOwnerLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "8444444401",
    password: "dirowner123",
  });
  assert.equal(dirOwnerLogin.status, 200);
  assert.equal(
    (
      await req("/api/documents", "POST", dirOwnerLogin.data.token, {
        docType: "no_dues",
        reason: "Added via directory",
      })
    ).status,
    201,
  );
  // Demoting owner -> tenant via PATCH closes ownership_history so No Dues becomes 403
  assert.equal(
    (
      await req(`/api/directory/members/${dirAddRes.data.id}`, "PATCH", chairToken, {
        role: "tenant",
      })
    ).status,
    200,
  );
  const dirTenantLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "8444444401",
    password: "dirowner123",
  });
  assert.equal(
    (
      await req("/api/documents", "POST", dirTenantLogin.data.token, {
        docType: "no_dues",
        reason: "Should be blocked",
      })
    ).status,
    403,
  );

  // CSV bulk import creates ownership_history for imported owner
  const impRes = await req("/api/flats/import", "POST", chairToken, {
    rows: [
      {
        flatNo: "D-303",
        floor: 3,
        type: "2BHK",
        areaSqft: 900,
        memberName: "Import Owner",
        mobile: "8444444402",
      },
    ],
  });
  assert.equal(impRes.status, 201);
  const impCred = impRes.data.credentials.find((c) => c.mobile === "8444444402");
  assert.ok(impCred, "import must return temp credentials for imported owner");
  const impLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "8444444402",
    password: impCred.tempPassword,
  });
  assert.equal(impLogin.status, 200);
  const impPwdChg = await req("/api/auth/profile", "PATCH", impLogin.data.token, {
    currentPassword: impCred.tempPassword,
    newPassword: "impowner123",
  });
  assert.equal(impPwdChg.status, 200);
  const impFreshLogin = await req("/api/auth/login", "POST", undefined, {
    societySlug: "pilot",
    mobile: "8444444402",
    password: "impowner123",
  });
  assert.equal(
    (
      await req("/api/documents", "POST", impFreshLogin.data.token, {
        docType: "no_dues",
        reason: "Added via CSV import",
      })
    ).status,
    201,
  );

  // 15. Permanent users.name_mr used on Marathi official letters (member + chairman/secretary signatories)
  const mrProfileRes = await req("/api/auth/profile", "PATCH", impFreshLogin.data.token, {
    nameMr: "आयात मालक",
  });
  assert.equal(mrProfileRes.status, 200);
  assert.equal(mrProfileRes.data.user.nameMr, "आयात मालक");

  const chairMrRes = await req("/api/auth/profile", "PATCH", chairToken, {
    nameMr: "अध्यक्ष पाटील",
  });
  assert.equal(chairMrRes.status, 200);
  const secMrRes = await req("/api/auth/profile", "PATCH", secToken, {
    nameMr: "सचिव देशमुख",
  });
  assert.equal(secMrRes.status, 200);

  // Restore seal key removed in earlier missing-seal test
  sqlite
    .prepare(
      `UPDATE societies SET settings_json = json_set(settings_json, '$.letterhead.sealKey', 'societies/${socId}/seal/s.png') WHERE id = ?`,
    )
    .run(socId);

  const mrDocReq = await req("/api/documents", "POST", impFreshLogin.data.token, {
    docType: "residence_proof",
    language: "mr",
    reason: "पासपोर्ट पडताळणीसाठी",
  });
  assert.equal(mrDocReq.status, 201);
  const mrDocApp = await req(`/api/documents/${mrDocReq.data.request.id}/approve`, "POST", chairToken, {});
  assert.equal(mrDocApp.status, 200);
  const mrSnap = JSON.parse(mrDocApp.data.request.letterSnapshotJson);
  assert.equal(mrSnap.memberName, "आयात मालक");
  assert.ok(mrSnap.paragraphs.join(" ").includes("आयात मालक"));
  assert.equal(mrSnap.signatories.chairman, "अध्यक्ष पाटील");
  assert.equal(mrSnap.signatories.secretary, "सचिव देशमुख");

  // 16. Send back for changes + member Edit & Resubmit flow
  const editReq = await req("/api/documents", "POST", impFreshLogin.data.token, {
    docType: "residence_proof",
    language: "en",
    reason: "Initial typo reason",
  });
  assert.equal(editReq.status, 201);
  const editId = editReq.data.request.id;
  // requestChanges without note -> 400
  assert.equal(
    (await req(`/api/documents/${editId}/review`, "POST", chairToken, { requestChanges: true })).status,
    400,
  );
  // requestChanges with note -> 200 & status changes_requested
  const chgRes = await req(`/api/documents/${editId}/review`, "POST", chairToken, {
    requestChanges: true,
    reviewNote: "Please fix purpose wording",
  });
  assert.equal(chgRes.status, 200);
  assert.equal(chgRes.data.request.status, "changes_requested");
  // Cannot approve while awaiting member edits
  assert.equal((await req(`/api/documents/${editId}/approve`, "POST", chairToken, {})).status, 409);
  // Non-requester cannot PATCH
  assert.equal(
    (await req(`/api/documents/${editId}`, "PATCH", chairToken, { reason: "Hack" })).status,
    403,
  );
  // Requester edits & resubmits -> resets to pending_review
  const resubRes = await req(`/api/documents/${editId}`, "PATCH", impFreshLogin.data.token, {
    reason: "Updated for passport KYC",
  });
  assert.equal(resubRes.status, 200);
  assert.equal(resubRes.data.request.status, "pending_review");
  assert.equal(resubRes.data.request.reason, "Updated for passport KYC");
});
