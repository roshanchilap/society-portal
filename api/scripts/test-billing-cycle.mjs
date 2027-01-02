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
    async exec(sql) {
      sqlite.exec(sql);
    },
  };
}

test("Partial payment, overpayment, penalty, month close & regression acceptance tests 1-10", async () => {
  const outFile = join(process.cwd(), ".test-billing-cycle.mjs");
  await build({
    entryPoints: ["src/index.ts"],
    outfile: outFile,
    bundle: true,
    format: "esm",
    platform: "node",
    external: ["node:*"],
  });

  const { app } = await import(`file://${outFile.replace(/\\/g, "/")}?t=${Date.now()}`);
  unlinkSync(outFile);

  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const drizzleDir = join(process.cwd(), "drizzle");
  for (const f of readdirSync(drizzleDir).filter((n) => n.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(join(drizzleDir, f), "utf8"));
  }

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
  };
  // Pre-seed proof object for proofKey tests
  r2Store.set("societies/soc5/payments/proof-123.jpg", {
    body: new Uint8Array([0xff, 0xd8, 0xff]),
    customMetadata: { societyId: "soc5", userId: "u5-treas", uploaderRole: "treasurer", flatId: "" },
    httpMetadata: { contentType: "image/jpeg" },
  });
  const env = { DB: createD1Shim(sqlite), BUCKET, JWT_SECRET: "test-secret-key-32-chars-minimum" };
  const req = async (path, method, token, body) => {
    const res = await app.request(
      path,
      {
        method,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      env,
    );
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };

  // Seed society + chairman + treasurer + secretary + 3 flats + 3 residents
  const now = new Date().toISOString();
  const pbkdf2 = async (pw) => {
    const salt = new Uint8Array(16).fill(7);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, [
      "deriveBits",
    ]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
      key,
      256,
    );
    const b64u = (u) => Buffer.from(u).toString("base64url");
    return `pbkdf2$100000$${b64u(salt)}$${b64u(new Uint8Array(bits))}`;
  };
  const pwHash = await pbkdf2("pass1234");

  sqlite.exec(`
    INSERT INTO societies (id, slug, name, address, city, status, settings_json, created_at)
    VALUES ('soc1', 'dummy-chs', 'Dummy CHS', '1 Main Rd', 'Pune', 'active', '{"penaltyMode":"fixed_monthly","lateFeePaise":10000,"dueMode":"end_of_month"}', '${now}');
    INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft, status) VALUES
      ('f101', 'soc1', '101', 1, '1BHK', 650, 'occupied'),
      ('f102', 'soc1', '102', 1, '1BHK', 650, 'occupied'),
      ('f103', 'soc1', '103', 1, '1BHK', 650, 'occupied'),
      ('f104', 'soc1', '104', 1, '1BHK', 650, 'occupied');
  `);
  const insUser = sqlite.prepare(
    `INSERT INTO users (id, mobile, name, password_hash, is_superadmin, status, created_at) VALUES (?, ?, ?, ?, 0, 'active', ?)`,
  );
  insUser.run("u-chair", "9000000001", "Chair User", pwHash, now);
  insUser.run("u-treas", "9000000002", "Treasurer User", pwHash, now);
  insUser.run("u-sec", "9000000003", "Secretary User", pwHash, now);
  insUser.run("u-tnt", "9000000004", "Tenant User", pwHash, now);
  const insMem = sqlite.prepare(
    `INSERT INTO society_members (id, society_id, user_id, flat_id, role, is_primary, valid_from) VALUES (?, 'soc1', ?, ?, ?, 1, ?)`,
  );
  insMem.run("m-chair", "u-chair", "f101", "chairman", now);
  insMem.run("m-treas", "u-treas", "f102", "treasurer", now);
  insMem.run("m-sec", "u-sec", "f103", "secretary", now);
  insMem.run("m-tnt", "u-tnt", "f104", "tenant", now);

  const login = async (mobile) =>
    (await req("/api/auth/login", "POST", null, { societySlug: "dummy-chs", mobile, password: "pass1234" }))
      .data.token;
  const chairToken = await login("9000000001");
  const treasToken = await login("9000000002");
  const secToken = await login("9000000003");
  const tntToken = await login("9000000004");

  // Configure ₹1,800 charge head & generate 2026-01 bills
  await req("/api/billing/charge-heads", "POST", treasToken, {
    name: "Maintenance",
    basis: "equal",
    defaultAmountPaise: 180000,
  });
  const genJan = await req("/api/billing/generate", "POST", treasToken, { period: "2026-01" });
  assert.equal(genJan.status, 201);
  assert.equal(genJan.data.generatedCount, 4);

  const janBills = (await req("/api/billing/bills?period=2026-01", "GET", chairToken)).data.bills;
  const jan101 = janBills.find((b) => b.flatNo === "101");
  const jan102 = janBills.find((b) => b.flatNo === "102");
  const jan103 = janBills.find((b) => b.flatNo === "103");
  const jan104 = janBills.find((b) => b.flatNo === "104");

  // Test 1: Partial payment ₹1,000 on ₹1,800 bill -> pending ₹800, receipt balance ₹800
  const p1 = await req("/api/billing/payments", "POST", chairToken, {
    flatId: "f101",
    billId: jan101.id,
    amountPaise: 100000,
    method: "upi",
    utr: "111111111101",
  });
  assert.equal(p1.status, 201);
  const v1 = await req(`/api/billing/payments/${p1.data.payment.id}/verify`, "POST", treasToken, {
    action: "verify",
  });
  assert.equal(v1.status, 200);
  const rcpt1 = await req(`/api/billing/payments/${p1.data.payment.id}/receipt`, "GET", chairToken);
  assert.equal(rcpt1.data.receipt.billTotalPaise, 180000);
  assert.equal(rcpt1.data.receipt.amountPaise, 100000);
  assert.equal(rcpt1.data.receipt.balanceRemainingPaise, 80000);

  // Test 4: Full pay before due date on flat 104 -> no penalty
  const p104 = await req("/api/billing/payments", "POST", treasToken, {
    flatId: "f104",
    billId: jan104.id,
    amountPaise: 180000,
    method: "upi",
    utr: "111111111104",
  });
  await req(`/api/billing/payments/${p104.data.payment.id}/verify`, "POST", chairToken, {
    action: "verify",
  });

  // Test 3: Penalty on partial payment after due date (₹800 pending -> +₹100 once = ₹900; second run adds 0)
  const penRun1 = await req("/api/billing/penalties/run", "POST", treasToken, { asOfDate: "2026-02-01" });
  assert.equal(penRun1.status, 200);
  assert.equal(penRun1.data.penalizedCount, 3); // 101 (₹800 due), 102 (₹1,800 due), 103 (₹1,800 due); NOT 104!
  const penRun2 = await req("/api/billing/penalties/run", "POST", treasToken, { asOfDate: "2026-02-02" });
  assert.equal(penRun2.data.penalizedCount, 0);

  const jan101AfterPen = (await req("/api/billing/bills?period=2026-01", "GET", chairToken)).data.bills.find(
    (b) => b.flatNo === "101",
  );
  assert.equal(jan101AfterPen.interestPaise, 10000);
  assert.equal(
    jan101AfterPen.totalPaise + jan101AfterPen.arrearsPaise + jan101AfterPen.interestPaise - jan101AfterPen.paidPaise,
    90000,
  );

  // Test 7: Waive penalty requires reason -> balance returns to ₹800, audit entry present
  const badWaive = await req(`/api/billing/bills/${jan101.id}/adjust`, "POST", treasToken, {
    penaltyDeltaPaise: -10000,
    reason: "",
  });
  assert.equal(badWaive.status, 400);
  const okWaive = await req(`/api/billing/bills/${jan101.id}/adjust`, "POST", treasToken, {
    penaltyDeltaPaise: -10000,
    reason: "First-time late fee waiver",
  });
  assert.equal(okWaive.status, 200);
  assert.equal(okWaive.data.interestPaise, 0);

  // Test 5: Overpay on flat 102 (pay ₹2,100 on ₹1,900 incl penalty -> advance ₹200)
  const p102 = await req("/api/billing/payments", "POST", treasToken, {
    flatId: "f102",
    billId: jan102.id,
    amountPaise: 210000,
    method: "upi",
    utr: "111111111102",
  });
  await req(`/api/billing/payments/${p102.data.payment.id}/verify`, "POST", chairToken, { action: "verify" });

  // Test 6: Multi-month overpay on flat 103 (pay ₹5,500 on ₹1,900 incl penalty -> ₹3,600 advance = 2 months)
  const p103 = await req("/api/billing/payments", "POST", secToken, {
    flatId: "f103",
    billId: jan103.id,
    amountPaise: 550000,
    method: "upi",
    utr: "111111111103",
  });
  await req(`/api/billing/payments/${p103.data.payment.id}/verify`, "POST", treasToken, { action: "verify" });

  // Test 8: Month Close (2026-01) propose (treasurer) + approve (chairman) -> blocks closed-month edits
  const proposeClose = await req("/api/billing/month-close/propose", "POST", treasToken, {
    period: "2026-01",
  });
  assert.equal(proposeClose.status, 201);
  // Self-approve blocked
  assert.equal(
    (await req(`/api/billing/month-close/${proposeClose.data.id}/approve`, "POST", treasToken)).status,
    403,
  );
  assert.equal(
    (await req(`/api/billing/month-close/${proposeClose.data.id}/approve`, "POST", chairToken)).status,
    200,
  );
  // Closed month blocks adjustment & bill regen
  assert.equal(
    (
      await req(`/api/billing/bills/${jan101.id}/adjust`, "POST", treasToken, {
        penaltyDeltaPaise: 10000,
        reason: "Blocked",
      })
    ).status,
    409,
  );
  assert.equal(
    (await req("/api/billing/generate", "POST", treasToken, { period: "2026-01" })).status,
    409,
  );

  // Test 2 & 5 & 6 & 9: Generate 2026-02 bills ->
  // Flat 101 carries ₹800 arrears (total ₹2,600 without double penalty!)
  // Flat 102 applies ₹200 advance (payable ₹1,600, advanceAppliedPaise=20000)
  // Flat 103 covers Feb (₹1,800) leaving ₹1,800 advance for March
  const genFeb = await req("/api/billing/generate", "POST", treasToken, { period: "2026-02" });
  assert.equal(genFeb.status, 201);
  const febBills = (await req("/api/billing/bills?period=2026-02", "GET", chairToken)).data.bills;
  const feb101 = febBills.find((b) => b.flatNo === "101");
  const feb102 = febBills.find((b) => b.flatNo === "102");
  const feb103 = febBills.find((b) => b.flatNo === "103");
  assert.equal(feb101.totalPaise + feb101.arrearsPaise + feb101.interestPaise, 260000);
  assert.equal(feb102.advanceAppliedPaise, 20000);
  assert.equal(feb102.totalPaise - feb102.paidPaise, 160000);
  assert.equal(feb103.status, "paid");
  assert.equal(feb103.advanceAppliedPaise, 180000);

  // Generate 2026-03 -> Flat 103 covered by remaining ₹1,800 advance
  await req("/api/billing/generate", "POST", chairToken, {
    period: "2026-03",
    overrideReason: "Test multi-month advance",
  });
  const mar103 = (await req("/api/billing/bills?period=2026-03", "GET", chairToken)).data.bills.find(
    (b) => b.flatNo === "103",
  );
  assert.equal(mar103.status, "paid");
  assert.equal(mar103.advanceAppliedPaise, 180000);

  // Test 9: Feb opening balance equals Jan closing balance for every flat
  const febMc = await req("/api/billing/month-close?period=2026-02", "GET", treasToken);
  const janClosing = febMc.data.closings.find((c) => c.period === "2026-01" && c.status === "approved");
  for (const prevFlat of janClosing.flatSnapshots) {
    const febFlat = febMc.data.livePreview.flatSnapshots.find((f) => f.flatId === prevFlat.flatId);
    assert.equal(
      febFlat.openingBalancePaise,
      prevFlat.closingArrearsPaise - prevFlat.closingAdvancePaise,
    );
  }

  // Test 8b: Open-month reversal/adjustment in 2026-02 (propose treasurer, approve chairman)
  const adjRes = await req("/api/billing/adjustments", "POST", treasToken, {
    flatId: "f101",
    kind: "reversal",
    targetPeriod: "2026-01",
    openPeriod: "2026-02",
    amountPaise: 10000,
    reason: "Reversal of Jan error in open month",
    originalPaymentId: sqlite.prepare("SELECT id FROM payments WHERE flat_id = 'f101' AND status = 'verified' ORDER BY amount_paise DESC LIMIT 1").get().id,
  });
  assert.equal(adjRes.status, 201);
  assert.equal(
    (await req(`/api/billing/adjustments/${adjRes.data.id}/approve`, "POST", chairToken)).status,
    200,
  );

  // Test 10: Regression checks
  // Duplicate UTR rejected
  const dupUtr = await req("/api/billing/payments", "POST", secToken, {
    flatId: "f103",
    amountPaise: 180000,
    method: "upi",
    utr: "111111111103",
  });
  assert.equal(dupUtr.status, 409);

  // Self-verification blocked for own flat
  const selfPay = await req("/api/billing/payments", "POST", treasToken, {
    flatId: "f102",
    amountPaise: 10000,
    method: "upi",
    utr: "111111111199",
  });
  assert.equal(
    (await req(`/api/billing/payments/${selfPay.data.payment.id}/verify`, "POST", treasToken, { action: "verify" }))
      .status,
    403,
  );

  // Treasurer CAN verify a payment they submitted on behalf of another flat (f104)
  const treasOtherPay = await req("/api/billing/payments", "POST", treasToken, {
    flatId: "f104",
    amountPaise: 10000,
    method: "upi",
    utr: "111111111198",
  });
  assert.equal(
    (await req(`/api/billing/payments/${treasOtherPay.data.payment.id}/verify`, "POST", treasToken, { action: "verify" }))
      .status,
    200,
  );

  // Bill regeneration idempotent (0 new bills)
  const regenFeb = await req("/api/billing/generate", "POST", treasToken, { period: "2026-02" });
  assert.equal(regenFeb.data.generatedCount, 0);

  // Tenant sees no bills (403)
  assert.equal((await req("/api/billing/bills", "GET", tntToken)).status, 403);

  // Secretary cannot add per-flat penalty (403)
  assert.equal(
    (
      await req(`/api/billing/bills/${feb101.id}/adjust`, "POST", secToken, {
        penaltyDeltaPaise: 10000,
        reason: "Not allowed",
      })
    ).status,
    403,
  );

  // Audit log has penalty_auto, penalty_waive, month_close.*, adjustment_*
  const auditRes = await req("/api/directory/audit-log?limit=100", "GET", chairToken);
  const actions = new Set(auditRes.data.logs.map((l) => l.action));
  assert.ok(actions.has("billing.penalty_auto"));
  assert.ok(actions.has("billing.penalty_waive"));
  assert.ok(actions.has("month_close.propose"));
  assert.ok(actions.has("month_close.approve"));
  assert.ok(actions.has("billing.adjustment_approve"));

  // Test 11: End-to-end Go-Live (0-bills society -> 2026-12 Opening Balances -> 2027-01 Generate Bills -> Cash/UPI Pay -> 2027-01 Month Close)
  sqlite.exec(`
    INSERT INTO societies (id, slug, name, address, city, status, settings_json, created_at)
    VALUES ('soc2', 'golive-chs', 'GoLive CHS', '2 Main Rd', 'Pune', 'active', '{"penaltyMode":"fixed_monthly","lateFeePaise":10000,"dueMode":"end_of_month"}', '${now}');
    INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft, status) VALUES
      ('g101', 'soc2', '101', 1, '1BHK', 650, 'occupied'),
      ('g102', 'soc2', '102', 1, '1BHK', 650, 'occupied'),
      ('g104', 'soc2', '104', 1, '1BHK', 650, 'occupied');
  `);
  insUser.run("u2-chair", "9100000001", "Chair Two", pwHash, now);
  insUser.run("u2-treas", "9100000002", "Treasurer Two", pwHash, now);
  sqlite.exec(`
    INSERT INTO society_members (id, society_id, user_id, flat_id, role, is_primary, valid_from) VALUES
      ('m2-chair', 'soc2', 'u2-chair', 'g101', 'chairman', 1, '${now}'),
      ('m2-treas', 'soc2', 'u2-treas', 'g102', 'treasurer', 1, '${now}');
  `);
  const login2 = async (mobile) =>
    (await req("/api/auth/login", "POST", null, { societySlug: "golive-chs", mobile, password: "pass1234" }))
      .data.token;
  const chair2 = await login2("9100000001");
  const treas2 = await login2("9100000002");

  await req("/api/billing/charge-heads", "POST", treas2, {
    name: "Maintenance",
    basis: "equal",
    defaultAmountPaise: 180000,
  });

  const openProp = await req("/api/billing/opening-balances/propose", "POST", treas2, {
    period: "2026-12",
    bankBalancePaise: 1500000,
    cashBalancePaise: 50000,
    rows: [
      { flatId: "g104", arrearsPaise: 50000, advancePaise: 0 },
      { flatId: "g102", arrearsPaise: 0, advancePaise: 30000 },
    ],
  });
  assert.equal(openProp.status, 201);
  assert.equal(
    (await req(`/api/billing/month-close/${openProp.data.id}/approve`, "POST", treas2)).status,
    403,
  );
  assert.equal(
    (await req(`/api/billing/month-close/${openProp.data.id}/approve`, "POST", chair2)).status,
    200,
  );

  const jan27Mc = await req("/api/billing/month-close?period=2027-01", "GET", treas2);
  assert.equal(jan27Mc.data.livePreview.totals.bankBalancePaise, 1500000);
  assert.equal(jan27Mc.data.livePreview.totals.cashBalancePaise, 50000);

  // Generate 2027-01 bills after 2026-12 opening balances are approved
  const genJan27 = await req("/api/billing/generate", "POST", treas2, { period: "2027-01" });
  assert.equal(genJan27.status, 201);
  assert.equal(genJan27.data.generatedCount, 3);

  const jan27Bills = (await req("/api/billing/bills?period=2027-01", "GET", chair2)).data.bills;
  const jan27_104 = jan27Bills.find((b) => b.flatNo === "104");
  const jan27_102 = jan27Bills.find((b) => b.flatNo === "102");
  // g104 carries ₹500 opening arrears with NO Day-1 double penalty -> ₹2,300 payable
  assert.equal(jan27_104.arrearsPaise, 50000);
  assert.equal(jan27_104.interestPaise, 0);
  assert.equal(jan27_104.totalPaise + jan27_104.arrearsPaise - jan27_104.paidPaise, 230000);
  // g102 deducts ₹300 opening advance -> ₹1,500 payable
  assert.equal(jan27_102.advanceAppliedPaise, 30000);
  assert.equal(jan27_102.paidPaise, 30000);
  assert.equal(jan27_102.totalPaise - jan27_102.paidPaise, 150000);

  // Record a ₹1,000 cash partial payment on g104 (verified by treasurer) and ₹1,500 UPI on g102 (verified by chair)
  const p27_104 = await req("/api/billing/payments", "POST", chair2, {
    flatId: "g104",
    billId: jan27_104.id,
    amountPaise: 100000,
    method: "cash",
  });
  assert.equal(p27_104.status, 201);
  assert.equal(
    (await req(`/api/billing/payments/${p27_104.data.payment.id}/verify`, "POST", treas2, { action: "verify" }))
      .status,
    200,
  );

  const p27_102 = await req("/api/billing/payments", "POST", treas2, {
    flatId: "g102",
    billId: jan27_102.id,
    amountPaise: 150000,
    method: "upi",
    utr: "202701150102",
  });
  assert.equal(p27_102.status, 201);
  assert.equal(
    (await req(`/api/billing/payments/${p27_102.data.payment.id}/verify`, "POST", chair2, { action: "verify" }))
      .status,
    200,
  );

  // Simulate Jan 2027 collection timestamps so 2027-01 month close aggregates them
  sqlite
    .prepare("UPDATE payments SET verified_at = '2027-01-15T10:00:00.000Z' WHERE id IN (?, ?)")
    .run(p27_104.data.payment.id, p27_102.data.payment.id);

  // Add 1 Bank expense (₹500) + 1 Cash expense (₹200) in 2027-01 and approve both
  const expBank = await req("/api/expenses", "POST", treas2, {
    title: "Lift AMC",
    category: "maintenance",
    amountPaise: 50000,
    expenseDate: "2027-01-18",
    paymentMode: "bank",
  });
  assert.equal(expBank.status, 201);
  assert.equal(
    (await req(`/api/expenses/${expBank.data.expense.id}/review`, "POST", chair2, { action: "approve" })).status,
    200,
  );
  assert.equal(
    (await req(`/api/expenses/${expBank.data.expense.id}/review`, "POST", chair2, { action: "mark_paid" })).status,
    200,
  );
  const expCash = await req("/api/expenses", "POST", treas2, {
    title: "Plumber Petty Cash",
    category: "repairs",
    amountPaise: 20000,
    expenseDate: "2027-01-19",
    paymentMode: "cash",
  });
  assert.equal(expCash.status, 201);
  assert.equal(
    (await req(`/api/expenses/${expCash.data.expense.id}/review`, "POST", chair2, { action: "approve" })).status,
    200,
  );
  assert.equal(
    (await req(`/api/expenses/${expCash.data.expense.id}/review`, "POST", chair2, { action: "mark_paid" })).status,
    200,
  );
  sqlite
    .prepare("UPDATE expenses SET paid_at = '2027-01-19T10:00:00.000Z' WHERE id IN (?, ?)")
    .run(expBank.data.expense.id, expCash.data.expense.id);

  // Propose & approve 2027-01 month close -> check closing arrears, bank & cash balances
  const closeJan27 = await req("/api/billing/month-close/propose", "POST", treas2, {
    period: "2027-01",
  });
  assert.equal(closeJan27.status, 201);
  assert.equal(
    (await req(`/api/billing/month-close/${closeJan27.data.id}/approve`, "POST", chair2)).status,
    200,
  );

  const afterJan27 = await req("/api/billing/month-close?period=2027-01", "GET", chair2);
  const jan27Closed = afterJan27.data.closings.find(
    (c) => c.period === "2027-01" && c.status === "approved",
  );
  assert.ok(jan27Closed);
  // Bank: ₹15,000 + ₹1,500 UPI - ₹500 Bank exp = ₹16,000; Cash: ₹500 + ₹1,000 Cash - ₹200 Cash exp = ₹1,300
  assert.equal(jan27Closed.totals.bankBalancePaise, 1600000);
  assert.equal(jan27Closed.totals.cashBalancePaise, 130000);
  const snap104 = jan27Closed.flatSnapshots.find((f) => f.flatNo === "104");
  const snap102 = jan27Closed.flatSnapshots.find((f) => f.flatNo === "102");
  assert.equal(snap104.openingBalancePaise, 50000);
  assert.equal(snap104.collectedPaise, 100000);
  assert.equal(snap104.closingArrearsPaise, 130000);
  assert.equal(snap102.openingBalancePaise, -30000);
  assert.equal(snap102.collectedPaise, 150000);
  assert.equal(snap102.closingArrearsPaise, 0);

  // Batch 1 Fixes Verification:
  // 1) Closed month (2027-01) blocks new payment submission (409) and blocks reversing verified payment (409)
  const closedSub = await req("/api/billing/payments", "POST", chair2, {
    flatId: "g104",
    billId: jan27_104.id,
    amountPaise: 50000,
    method: "upi",
    utr: "202701999901",
  });
  assert.equal(closedSub.status, 409);
  const closedRev = await req(`/api/billing/payments/${p27_104.data.payment.id}/reverse`, "POST", treas2, {
    reason: "Should be blocked on closed month",
  });
  assert.equal(closedRev.status, 409);

  // 2) Open month (2027-02): manual penalty double-click blocked (409), and verified payment can be reversed cleanly
  await req("/api/billing/generate", "POST", treas2, { period: "2027-02" });
  const feb27_102 = (await req("/api/billing/bills?period=2027-02", "GET", chair2)).data.bills.find(
    (b) => b.flatNo === "102",
  );
  assert.equal(
    (
      await req(`/api/billing/bills/${feb27_102.id}/adjust`, "POST", treas2, {
        penaltyDeltaPaise: 10000,
        reason: "First penalty",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await req(`/api/billing/bills/${feb27_102.id}/adjust`, "POST", treas2, {
        penaltyDeltaPaise: 10000,
        reason: "Double click",
      })
    ).status,
    409,
  );

  // Reverse a verified payment on open month (2027-02)
  const p27_feb = await req("/api/billing/payments", "POST", treas2, {
    flatId: "g102",
    billId: feb27_102.id,
    amountPaise: 50000,
    method: "upi",
    utr: "202702999901",
  });
  assert.equal(
    (await req(`/api/billing/payments/${p27_feb.data.payment.id}/verify`, "POST", chair2, { action: "verify" }))
      .status,
    200,
  );
  const revOk = await req(`/api/billing/payments/${p27_feb.data.payment.id}/reverse`, "POST", treas2, {
    reason: "TEST payment cleanup",
  });
  assert.equal(revOk.status, 200);
  const feb27_102AfterRev = (await req("/api/billing/bills?period=2027-02", "GET", chair2)).data.bills.find(
    (b) => b.flatNo === "102",
  );
  assert.equal(feb27_102AfterRev.paidPaise, 0);

  // Batch 3 Money P0/P1 Tests:
  // 1) penaltyMode: "none" stays "none" and adds 0 penalty
  const setNone = await req("/api/billing/settings", "PUT", treas2, {
    penaltyMode: "none",
    lateFeePaise: 10000,
    interestPercent: 0,
    dueMode: "end_of_month",
    graceDays: 10,
  });
  assert.equal(setNone.status, 200);
  assert.equal(setNone.data.settings.penaltyMode, "none");
  const penNoneRun = await req("/api/billing/penalties/run", "POST", treas2, {});
  assert.equal(penNoneRun.status, 200);
  assert.equal(penNoneRun.data.penalizedCount, 0);

  // 2) Concurrent/double verify on same payment returns 409 (atomic claim)
  const dblSub = await req("/api/billing/payments", "POST", treas2, {
    flatId: "g102",
    billId: feb27_102.id,
    amountPaise: 20000,
    method: "upi",
    utr: "202702999902",
  });
  const [vA, vB] = await Promise.all([
    req(`/api/billing/payments/${dblSub.data.payment.id}/verify`, "POST", chair2, { action: "verify" }),
    req(`/api/billing/payments/${dblSub.data.payment.id}/verify`, "POST", chair2, { action: "verify" }),
  ]);
  const statuses = [vA.status, vB.status].sort();
  assert.deepEqual(statuses, [200, 409]);

  // 3) Versioned recalculate marks v1 superseded and creates v2 approved
  const recalc = await req(`/api/billing/month-close/${closeJan27.data.id}/recalculate`, "POST", chair2, {
    reason: "Recalculate v2 test",
  });
  assert.equal(recalc.status, 200);
  assert.equal(recalc.data.version, 2);

  // 4) Closed-month reversal semantics (debit in open month, never credit/advance, bank/cash outflow in open month)
  sqlite.exec(`
    INSERT INTO societies (id, slug, name, address, city, status, settings_json, created_at)
    VALUES ('soc3', 'rev-chs', 'Reversal CHS', '3 Main Rd', 'Pune', 'active', '{"penaltyMode":"fixed_monthly","lateFeePaise":10000,"dueMode":"end_of_month"}', '${now}');
    INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft, status) VALUES
      ('r101', 'soc3', '101', 1, '1BHK', 650, 'occupied'),
      ('r102', 'soc3', '102', 1, '1BHK', 650, 'occupied'),
      ('r103', 'soc3', '103', 1, '1BHK', 650, 'occupied');
  `);
  insUser.run("u3-chair", "9200000001", "Chair Three", pwHash, now);
  insUser.run("u3-treas", "9200000002", "Treasurer Three", pwHash, now);
  insUser.run("u3-sec", "9200000003", "Secretary Three", pwHash, now);
  sqlite.exec(`
    INSERT INTO society_members (id, society_id, user_id, flat_id, role, is_primary, valid_from) VALUES
      ('m3-chair', 'soc3', 'u3-chair', 'r101', 'chairman', 1, '${now}'),
      ('m3-treas', 'soc3', 'u3-treas', 'r102', 'treasurer', 1, '${now}'),
      ('m3-sec', 'soc3', 'u3-sec', 'r103', 'secretary', 1, '${now}');
  `);
  const login3 = async (mobile) =>
    (await req("/api/auth/login", "POST", null, { societySlug: "rev-chs", mobile, password: "pass1234" }))
      .data.token;
  const chair3 = await login3("9200000001");
  const treas3 = await login3("9200000002");
  const sec3 = await login3("9200000003");

  await req("/api/billing/charge-heads", "POST", treas3, {
    name: "Maintenance",
    basis: "equal",
    defaultAmountPaise: 180000,
  });

  // Dec 2026: r101 pays ₹1,000 + r102 pays ₹2,000 + r103 pays ₹1,800 = ₹4,800 bank; close Dec
  assert.equal((await req("/api/billing/generate", "POST", treas3, { period: "2026-12" })).status, 201);
  const decBills3 = (await req("/api/billing/bills?period=2026-12", "GET", chair3)).data.bills;
  const decBill3 = decBills3.find((b) => b.flatNo === "101");
  const decBill3_102 = decBills3.find((b) => b.flatNo === "102");
  const decBill3_103 = decBills3.find((b) => b.flatNo === "103");
  const decPay3 = await req("/api/billing/payments", "POST", chair3, {
    flatId: "r101",
    billId: decBill3.id,
    amountPaise: 100000,
    method: "upi",
    utr: "202612000101",
  });
  const decPay3_102 = await req("/api/billing/payments", "POST", treas3, {
    flatId: "r102",
    billId: decBill3_102.id,
    amountPaise: 200000,
    method: "upi",
    utr: "202612000102",
  });
  const decPay3_103 = await req("/api/billing/payments", "POST", chair3, {
    flatId: "r103",
    billId: decBill3_103.id,
    amountPaise: 180000,
    method: "upi",
    utr: "202612000103",
  });
  assert.equal(
    (await req(`/api/billing/payments/${decPay3.data.payment.id}/verify`, "POST", treas3, { action: "verify" })).status,
    200,
  );
  assert.equal(
    (await req(`/api/billing/payments/${decPay3_102.data.payment.id}/verify`, "POST", chair3, { action: "verify" })).status,
    200,
  );
  assert.equal(
    (await req(`/api/billing/payments/${decPay3_103.data.payment.id}/verify`, "POST", treas3, { action: "verify" })).status,
    200,
  );
  const closeDec3 = await req("/api/billing/month-close/propose", "POST", treas3, { period: "2026-12" });
  assert.equal(closeDec3.status, 201);
  assert.equal((await req(`/api/billing/month-close/${closeDec3.data.id}/approve`, "POST", chair3)).status, 200);
  const decMcCheck = await req("/api/billing/month-close?period=2026-12", "GET", chair3);
  assert.equal(decMcCheck.data.closings[0].totals.bankBalancePaise, 480000);

  // Role check: secretary cannot propose/approve close or adjustments (403)
  assert.equal((await req("/api/billing/month-close/propose", "POST", sec3, { period: "2027-01" })).status, 403);
  assert.equal(
    (
      await req("/api/billing/adjustments", "POST", sec3, {
        flatId: "r101",
        kind: "reversal",
        targetPeriod: "2026-12",
        openPeriod: "2027-01",
        amountPaise: 10000,
        reason: "Not allowed",
      })
    ).status,
    403,
  );

  // Jan 2027: r101 bill ₹1,800 + arrears ₹800 + penalty ₹100 = ₹2,700 due; Jan bank starts at ₹4,800
  assert.equal((await req("/api/billing/generate", "POST", treas3, { period: "2027-01" })).status, 201);
  const janBill3Before = (await req("/api/billing/bills?period=2027-01", "GET", chair3)).data.bills.find((b) => b.flatNo === "101");
  assert.equal(
    janBill3Before.totalPaise + janBill3Before.arrearsPaise + janBill3Before.interestPaise - janBill3Before.paidPaise,
    270000,
  );

  // Propose + approve reversal of ₹1,000 in Jan 2027 -> Jan due becomes ₹3,700 AND Jan bank drops ₹4,800 -> ₹3,800 (Dec snapshot stays ₹4,800)
  const revAdj = await req("/api/billing/adjustments", "POST", treas3, {
    flatId: "r101",
    kind: "reversal",
    targetPeriod: "2026-12",
    openPeriod: "2027-01",
    amountPaise: 100000,
    reason: "Cheque bounced in closed Dec",
    originalPaymentId: sqlite.prepare("SELECT id FROM payments WHERE flat_id = 'r101' AND status = 'verified' ORDER BY amount_paise DESC LIMIT 1").get().id,
  });
  assert.equal(revAdj.status, 201);
  assert.equal((await req(`/api/billing/adjustments/${revAdj.data.id}/approve`, "POST", treas3)).status, 403);
  // Concurrent/double approve: only one succeeds (200), second gets 409
  const [revApp1, revApp2] = await Promise.all([
    req(`/api/billing/adjustments/${revAdj.data.id}/approve`, "POST", chair3),
    req(`/api/billing/adjustments/${revAdj.data.id}/approve`, "POST", chair3),
  ]);
  assert.deepEqual([revApp1.status, revApp2.status].sort(), [200, 409]);

  const janMc3 = await req("/api/billing/month-close?period=2027-01", "GET", chair3);
  assert.equal(janMc3.data.livePreview.totals.bankBalancePaise, 380000);
  const decMc3 = await req("/api/billing/month-close?period=2026-12", "GET", chair3);
  assert.equal(decMc3.data.closings[0].totals.bankBalancePaise, 480000);
  assert.equal(decMc3.data.closings[0].flatSnapshots.find((f) => f.flatNo === "101").closingArrearsPaise, 80000);

  const janBill3After = (await req("/api/billing/bills?period=2027-01", "GET", chair3)).data.bills.find((b) => b.flatNo === "101");
  assert.equal(janBill3After.paidPaise, 0);
  assert.equal(janBill3After.arrearsPaise, 180000);
  assert.equal(
    janBill3After.totalPaise + janBill3After.arrearsPaise + janBill3After.interestPaise - janBill3After.paidPaise,
    370000,
  );

  // Flat advancePaise remains 0
  const flat3Row = sqlite.prepare("SELECT advance_paise, pending_debit_paise FROM flats WHERE id = 'r101'").get();
  assert.equal(flat3Row.advance_paise, 0);
  assert.equal(flat3Row.pending_debit_paise, 0);

  // Audit entry records oldBalancePaise=270000 -> newBalancePaise=370000
  const audit3 = (await req("/api/directory/audit-log?limit=20", "GET", chair3)).data.logs;
  const revAudit = audit3.find((l) => l.action === "billing.adjustment_approve" && l.entityId === revAdj.data.id);
  assert.ok(revAudit);
  const revDiff = JSON.parse(revAudit.diffJson);
  assert.equal(revDiff.oldBalancePaise, 270000);
  assert.equal(revDiff.newBalancePaise, 370000);

  // Unknown-mode reversal without targetPeriod requires paymentMode (400 if omitted)
  assert.equal(
    (
      await req("/api/billing/adjustments", "POST", treas3, {
        flatId: "r101",
        kind: "reversal",
        openPeriod: "2027-02",
        amountPaise: 50000,
        reason: "Missing mode",
      })
    ).status,
    400,
  );

  // No-open-bill reversal case (with explicit paymentMode: 'bank'): propose + approve ₹500 reversal on r102 (paid ₹2,000 in Dec) for 2027-02 BEFORE 2027-02 bill exists
  const revNoBill = await req("/api/billing/adjustments", "POST", treas3, {
    flatId: "r102",
    kind: "reversal",
    targetPeriod: "2026-12",
    openPeriod: "2027-02",
    amountPaise: 50000,
    paymentMode: "bank",
    reason: "Late fee reversal before Feb bill",
    originalPaymentId: sqlite.prepare("SELECT id FROM payments WHERE flat_id = 'r102' AND status = 'verified' ORDER BY amount_paise DESC LIMIT 1").get().id,
  });
  assert.equal(revNoBill.status, 201);
  assert.equal((await req(`/api/billing/adjustments/${revNoBill.data.id}/approve`, "POST", chair3)).status, 200);
  const flat3Pending = sqlite.prepare("SELECT advance_paise, pending_debit_paise FROM flats WHERE id = 'r102'").get();
  assert.equal(flat3Pending.pending_debit_paise, 50000);

  // Generate 2027-02 bills: r101 carries Jan ₹3,700 + ₹1,800 base + ₹100 penalty = ₹5,600; r102 clears pending_debit_paise
  assert.equal(
    (
      await req("/api/billing/generate", "POST", chair3, {
        period: "2027-02",
        overrideReason: "Test pending debit carry-forward",
      })
    ).status,
    201,
  );
  const febBills3 = (await req("/api/billing/bills?period=2027-02", "GET", chair3)).data.bills;
  const febBill3 = febBills3.find((b) => b.flatNo === "101");
  const febBill3_102 = febBills3.find((b) => b.flatNo === "102");
  assert.equal(febBill3.arrearsPaise, 370000);
  assert.equal(febBill3.totalPaise + febBill3.arrearsPaise + febBill3.interestPaise - febBill3.paidPaise, 560000);
  assert.ok(febBill3_102.arrearsPaise >= 50000);
  const flat3Cleared = sqlite.prepare("SELECT pending_debit_paise FROM flats WHERE id = 'r102'").get();
  assert.equal(flat3Cleared.pending_debit_paise, 0);

  // 5) Skipped-month guard: Feb open -> Mar blocked (409 PREVIOUS_MONTH_OPEN), Treasurer cannot override, Chairman override succeeds + audited
  const skipBlocked = await req("/api/billing/generate", "POST", treas3, { period: "2027-03" });
  assert.equal(skipBlocked.status, 409);
  assert.equal(skipBlocked.data.error, "PREVIOUS_MONTH_OPEN");
  const treasOverrideBlocked = await req("/api/billing/generate", "POST", treas3, {
    period: "2027-03",
    overrideReason: "Treasurer cannot override",
  });
  assert.equal(treasOverrideBlocked.status, 409);
  const skipProposeBlocked = await req("/api/billing/month-close/propose", "POST", treas3, { period: "2027-03" });
  assert.equal(skipProposeBlocked.status, 409);

  // 6) Future advance leakage + Advance transfer + Cash outflows + Adjustment kinds + Reject/Cancel/Reopen + Totals assertion
  sqlite.exec(`
    INSERT INTO societies (id, slug, name, address, city, status, settings_json, created_at)
    VALUES ('soc4', 'audit-chs', 'Audit CHS', '4 Main Rd', 'Pune', 'active', '{"penaltyMode":"fixed_monthly","lateFeePaise":10000,"dueMode":"end_of_month"}', '${now}');
    INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft, advance_paise, status) VALUES
      ('a101', 'soc4', '101', 1, '1BHK', 650, 0, 'occupied'),
      ('a102', 'soc4', '102', 1, '1BHK', 650, 200000, 'occupied'),
      ('a104', 'soc4', '104', 1, '1BHK', 650, 0, 'occupied');
  `);
  insUser.run("u4-chair", "9300000001", "Chair Four", pwHash, now);
  insUser.run("u4-treas", "9300000002", "Treasurer Four", pwHash, now);
  sqlite.exec(`
    INSERT INTO society_members (id, society_id, user_id, flat_id, role, is_primary, valid_from) VALUES
      ('m4-chair', 'soc4', 'u4-chair', 'a101', 'chairman', 1, '${now}'),
      ('m4-treas', 'soc4', 'u4-treas', 'a102', 'treasurer', 1, '${now}');
  `);
  const login4 = async (mobile) =>
    (await req("/api/auth/login", "POST", null, { societySlug: "audit-chs", mobile, password: "pass1234" }))
      .data.token;
  const chair4 = await login4("9300000001");
  const treas4 = await login4("9300000002");

  await req("/api/billing/charge-heads", "POST", treas4, {
    name: "Maintenance",
    basis: "equal",
    defaultAmountPaise: 180000,
  });

  // First-ever period 2027-01 allowed
  assert.equal((await req("/api/billing/generate", "POST", treas4, { period: "2027-01" })).status, 201);

  // Pay cash ₹1,000 on a101 + overpay UPI ₹2,000 on a104 -> a104 gets ₹200 advance
  const janBills4 = (await req("/api/billing/bills?period=2027-01", "GET", chair4)).data.bills;
  const j101 = janBills4.find((b) => b.flatNo === "101");
  const j104 = janBills4.find((b) => b.flatNo === "104");
  const cashPay = await req("/api/billing/payments", "POST", chair4, {
    flatId: "a101",
    billId: j101.id,
    amountPaise: 100000,
    method: "cash",
  });
  assert.equal(
    (await req(`/api/billing/payments/${cashPay.data.payment.id}/verify`, "POST", treas4, { action: "verify" })).status,
    200,
  );

  // Transfer ₹200 advance from a102 -> a104 (a104 due ₹1,800 -> ₹1,600, bank unchanged)
  assert.equal(
    (
      await req("/api/billing/adjustments", "POST", treas4, {
        flatId: "a102",
        targetFlatId: "a102",
        kind: "advance_transfer",
        openPeriod: "2027-01",
        amountPaise: 20000,
        reason: "Same flat rejected",
      })
    ).status,
    400,
  );
  const trAdj = await req("/api/billing/adjustments", "POST", treas4, {
    flatId: "a102",
    targetFlatId: "a104",
    kind: "advance_transfer",
    openPeriod: "2027-01",
    amountPaise: 20000,
    reason: "Family transfer 102 -> 104",
  });
  assert.equal(trAdj.status, 201);
  // Double-approve transfer: one 200, one 409
  const [tr1, tr2] = await Promise.all([
    req(`/api/billing/adjustments/${trAdj.data.id}/approve`, "POST", chair4),
    req(`/api/billing/adjustments/${trAdj.data.id}/approve`, "POST", chair4),
  ]);
  assert.deepEqual([tr1.status, tr2.status].sort(), [200, 409]);

  // Exceeding advance transfer -> 409
  const trOver = await req("/api/billing/adjustments", "POST", treas4, {
    flatId: "a102",
    targetFlatId: "a104",
    kind: "advance_transfer",
    openPeriod: "2027-01",
    amountPaise: 5000,
    reason: "Exceeds advance",
  });
  assert.equal((await req(`/api/billing/adjustments/${trOver.data.id}/approve`, "POST", chair4)).status, 409);

  // Verify a102 advance=0, a104 due=160000, cash=100000, bank=0
  const janMc4 = await req("/api/billing/month-close?period=2027-01", "GET", chair4);
  const j104After = (await req("/api/billing/bills?period=2027-01", "GET", chair4)).data.bills.find((b) => b.flatNo === "104");
  assert.equal(j104After.totalPaise - j104After.paidPaise, 160000);
  assert.equal(janMc4.data.livePreview.totals.cashBalancePaise, 100000);
  assert.equal(janMc4.data.livePreview.totals.bankBalancePaise, 0);

  // Totals = sum of flat snapshots
  const lp4 = janMc4.data.livePreview;
  assert.equal(lp4.totals.totalBilledPaise, lp4.flatSnapshots.reduce((s, f) => s + f.billedPaise, 0));
  assert.equal(lp4.totals.totalPendingPaise, lp4.flatSnapshots.reduce((s, f) => s + f.closingArrearsPaise, 0));
  assert.equal(lp4.totals.totalAdvancePaise, lp4.flatSnapshots.reduce((s, f) => s + f.closingAdvancePaise, 0));

  // Close 2027-01 (test reject -> cancel -> propose -> approve -> reopen -> re-approve)
  const closeJan4Bad = await req("/api/billing/month-close/propose", "POST", treas4, { period: "2027-01" });
  assert.equal((await req(`/api/billing/month-close/${closeJan4Bad.data.id}/reject`, "POST", chair4, { reason: "Recheck" })).status, 200);
  const closeJan4Cancel = await req("/api/billing/month-close/propose", "POST", treas4, { period: "2027-01" });
  assert.equal((await req(`/api/billing/month-close/${closeJan4Cancel.data.id}`, "DELETE", treas4)).status, 200);
  const closeJan4 = await req("/api/billing/month-close/propose", "POST", treas4, { period: "2027-01" });
  assert.equal((await req(`/api/billing/month-close/${closeJan4.data.id}/approve`, "POST", chair4)).status, 200);

  // Future advance leakage test: generate Feb, overpay Feb on a101 (+₹500 advance), verify Jan livePreview & snapshot unchanged!
  assert.equal((await req("/api/billing/generate", "POST", treas4, { period: "2027-02" })).status, 201);
  const feb4_101 = (await req("/api/billing/bills?period=2027-02", "GET", chair4)).data.bills.find((b) => b.flatNo === "101");
  const overFeb = await req("/api/billing/payments", "POST", chair4, {
    flatId: "a101",
    billId: feb4_101.id,
    amountPaise: feb4_101.totalPaise + feb4_101.arrearsPaise + feb4_101.interestPaise + 50000,
    method: "upi",
    utr: "202702888101",
  });
  assert.equal(
    (await req(`/api/billing/payments/${overFeb.data.payment.id}/verify`, "POST", treas4, { action: "verify" })).status,
    200,
  );
  const janMc4AfterFeb = await req("/api/billing/month-close?period=2027-01", "GET", chair4);
  assert.equal(
    janMc4AfterFeb.data.livePreview.flatSnapshots.find((f) => f.flatNo === "101").closingAdvancePaise,
    0,
  );

  // Cash reversal in Feb: partial ₹400 cash reversal reduces cash balance (100000 -> 60000), bank unchanged
  const cashRev = await req("/api/billing/adjustments", "POST", treas4, {
    flatId: "a101",
    kind: "reversal",
    targetPeriod: "2027-01",
    openPeriod: "2027-02",
    amountPaise: 40000,
    reason: "Partial cash reversal",
    originalPaymentId: sqlite.prepare("SELECT id FROM payments WHERE flat_id = 'a101' AND status = 'verified' AND method = 'cash' ORDER BY amount_paise DESC LIMIT 1").get().id,
  });
  assert.equal((await req(`/api/billing/adjustments/${cashRev.data.id}/approve`, "POST", chair4)).status, 200);
  const febMc4 = await req("/api/billing/month-close?period=2027-02", "GET", chair4);
  assert.equal(febMc4.data.livePreview.totals.cashBalancePaise, 60000);

  // 7) Audit-proof regression suite (A1, A2, A3, B7, B8, B9, C12, D14, E16, F18, F20)
  // D14: invalid period, kind, amount, future asOfDate
  assert.equal((await req("/api/billing/generate", "POST", treas4, { period: "2026-13" })).status, 400);
  assert.equal(
    (
      await req("/api/billing/adjustments", "POST", treas4, {
        flatId: "a101",
        kind: "bogus_kind",
        openPeriod: "2027-02",
        amountPaise: 1000,
        reason: "Invalid kind",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await req("/api/billing/adjustments", "POST", treas4, {
        flatId: "a101",
        kind: "credit_adjustment",
        openPeriod: "2027-02",
        amountPaise: -100,
        reason: "Negative amount",
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await req("/api/billing/adjustments", "POST", treas4, {
        flatId: "a101",
        kind: "credit_adjustment",
        openPeriod: "2027-02",
        amountPaise: 999999999999,
        reason: "Overflow amount",
      })
    ).status,
    400,
  );
  assert.equal(
    (await req("/api/billing/penalties/run", "POST", treas4, { asOfDate: "2099-01-01" })).status,
    400,
  );

  // B7: Reopen 2027-01 blocked while 2027-02 is closed
  const closeFeb4 = await req("/api/billing/month-close/propose", "POST", treas4, { period: "2027-02" });
  assert.equal(closeFeb4.status, 201);
  assert.equal((await req(`/api/billing/month-close/${closeFeb4.data.id}/approve`, "POST", chair4)).status, 200);
  const reopenJanBlocked = await req(`/api/billing/month-close/${closeJan4.data.id}/reopen`, "POST", chair4, {
    reason: "Should fail because Feb is closed",
  });
  assert.equal(reopenJanBlocked.status, 409);

  // C12: Reversal on rolled-over bill (2027-01) lands in pendingDebitPaise, never mutates rolled-over bill
  const janRolledBefore = (await req("/api/billing/bills?period=2027-01", "GET", chair4)).data.bills.find(
    (b) => b.flatNo === "101",
  );
  assert.equal(janRolledBefore.status, "rolled_over");
  const revRolled = await req("/api/billing/adjustments", "POST", treas4, {
    flatId: "a101",
    kind: "reversal",
    targetPeriod: "2027-01",
    openPeriod: "2027-01",
    amountPaise: 10000,
    reason: "Cannot mutate rolled over bill",
  });
  // openPeriod is closed -> 409 MONTH_CLOSED
  assert.equal(revRolled.status, 409);

  // F20: Approver cannot approve adjustment benefiting own flat (chair4 owns a101)
  const ownFlatCredit = await req("/api/billing/adjustments", "POST", treas4, {
    flatId: "a101",
    kind: "credit_adjustment",
    openPeriod: "2027-03",
    amountPaise: 10000,
    reason: "Credit to chair's own flat",
  });
  assert.equal(ownFlatCredit.status, 201);
  assert.equal(
    (await req(`/api/billing/adjustments/${ownFlatCredit.data.id}/approve`, "POST", chair4)).status,
    403,
  );
  // Cancel it cleanly
  assert.equal((await req(`/api/billing/adjustments/${ownFlatCredit.data.id}`, "DELETE", treas4)).status, 200);

  // A3: Concurrent reject vs approve on proposed adjustment -> one 200, one 409
  const raceAdj = await req("/api/billing/adjustments", "POST", treas4, {
    flatId: "a104",
    kind: "credit_adjustment",
    openPeriod: "2027-03",
    amountPaise: 10000,
    reason: "Reject vs approve race",
  });
  assert.equal(raceAdj.status, 201);
  const [raceApp, raceRej] = await Promise.all([
    req(`/api/billing/adjustments/${raceAdj.data.id}/approve`, "POST", chair4),
    req(`/api/billing/adjustments/${raceAdj.data.id}/reject`, "POST", chair4, { reason: "Race reject" }),
  ]);
  assert.deepEqual([raceApp.status, raceRej.status].sort(), [200, 409]);

  // E16: Approved (unpaid) expense does NOT deduct bank/cash in snapshot
  sqlite.exec(`
    INSERT INTO expenses (id, society_id, title, category, amount_paise, payment_mode, expense_date, status, proposed_by, created_at)
    VALUES ('exp-unpaid', 'soc4', 'Pending paint bill', 'repairs', 50000, 'bank', '2027-03-05', 'approved', 'u4-treas', '${now}');
  `);
  const marMc4Exp = await req("/api/billing/month-close?period=2027-03", "GET", chair4);
  assert.equal(marMc4Exp.data.livePreview.totals.totalExpensesPaise, 0);

  // B9: Pending debit before bill generation shows up in livePreview closingArrearsPaise
  const revPendingMar = await req("/api/billing/adjustments", "POST", treas4, {
    flatId: "a104",
    kind: "debit_adjustment",
    openPeriod: "2027-03",
    amountPaise: 30000,
    reason: "Pending debit before Mar bill",
  });
  assert.equal(revPendingMar.status, 201);
  assert.equal((await req(`/api/billing/adjustments/${revPendingMar.data.id}/approve`, "POST", chair4)).status, 200);
  const marMc4Pending = await req("/api/billing/month-close?period=2027-03", "GET", chair4);
  // Jan ₹1,600 + Feb ₹1,800 + Feb penalty ₹100 + Mar pending debit ₹300 = ₹3,800
  assert.equal(
    marMc4Pending.data.livePreview.flatSnapshots.find((f) => f.flatNo === "104").closingArrearsPaise,
    380000,
  );

  // Fresh society soc5 for: F18 opening balance validation, A1 double-approve opening balance, B8 ₹5,000 advance / ₹1,800 bill -> ₹3,200 closing advance, A2 concurrent ₹200 refund race
  sqlite.exec(`
    INSERT INTO societies (id, slug, name, address, city, status, settings_json, created_at)
    VALUES ('soc5', 'ap-chs', 'AuditProof CHS', '5 Main Rd', 'Pune', 'active', '{"penaltyMode":"fixed_monthly","lateFeePaise":10000,"dueMode":"end_of_month"}', '${now}');
    INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft, advance_paise, status) VALUES
      ('p101', 'soc5', '101', 1, '1BHK', 650, 500000, 'occupied'),
      ('p102', 'soc5', '102', 1, '1BHK', 650, 20000, 'occupied');
  `);
  insUser.run("u5-chair", "9400000001", "Chair Five", pwHash, now);
  insUser.run("u5-treas", "9400000002", "Treasurer Five", pwHash, now);
  sqlite.exec(`
    INSERT INTO society_members (id, society_id, user_id, flat_id, role, is_primary, valid_from) VALUES
      ('m5-chair', 'soc5', 'u5-chair', 'p101', 'chairman', 1, '${now}'),
      ('m5-treas', 'soc5', 'u5-treas', 'p102', 'treasurer', 1, '${now}');
  `);
  const login5 = async (mobile) =>
    (await req("/api/auth/login", "POST", null, { societySlug: "ap-chs", mobile, password: "pass1234" }))
      .data.token;
  const chair5 = await login5("9400000001");
  const treas5 = await login5("9400000002");

  // F18: Reject unknown flat, duplicate flat, negative amount
  assert.equal(
    (
      await req("/api/billing/opening-balances/propose", "POST", treas5, {
        period: "2026-12",
        rows: [{ flatId: "unknown-flat", arrearsPaise: 1000 }],
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await req("/api/billing/opening-balances/propose", "POST", treas5, {
        period: "2026-12",
        rows: [
          { flatId: "p101", arrearsPaise: 1000 },
          { flatId: "p101", arrearsPaise: 2000 },
        ],
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await req("/api/billing/opening-balances/propose", "POST", treas5, {
        period: "2026-12",
        rows: [{ flatId: "p101", arrearsPaise: -100 }],
      })
    ).status,
    400,
  );

  // B8: ₹5,000 advance on p101, ₹1,800 bill, NO previous closing -> closing advance ₹3,200 (not ₹0)
  await req("/api/billing/charge-heads", "POST", treas5, {
    name: "Maintenance",
    basis: "equal",
    defaultAmountPaise: 180000,
  });
  assert.equal((await req("/api/billing/generate", "POST", treas5, { period: "2027-01" })).status, 201);
  const mc5 = await req("/api/billing/month-close?period=2027-01", "GET", chair5);
  assert.equal(mc5.data.livePreview.flatSnapshots.find((f) => f.flatNo === "101").closingAdvancePaise, 320000);

  // A2: Two concurrent ₹200 refunds against p102 (advance ₹200 after ₹1,800? No, p102 had ₹200 which Jan consumed — give p102 ₹200 fresh advance)
  sqlite.exec("UPDATE flats SET advance_paise = 20000 WHERE id = 'p102';");
  const ref1 = await req("/api/billing/adjustments", "POST", treas5, {
    flatId: "p102",
    kind: "advance_refund",
    openPeriod: "2027-01",
    amountPaise: 20000,
    paymentMode: "bank",
    reason: "Refund race 1",
  });
  const ref2 = await req("/api/billing/adjustments", "POST", treas5, {
    flatId: "p102",
    kind: "advance_refund",
    openPeriod: "2027-01",
    amountPaise: 20000,
    paymentMode: "bank",
    reason: "Refund race 2",
  });
  assert.equal(ref1.status, 201);
  assert.equal(ref2.status, 201);
  const [ra1, ra2] = await Promise.all([
    req(`/api/billing/adjustments/${ref1.data.id}/approve`, "POST", chair5),
    req(`/api/billing/adjustments/${ref2.data.id}/approve`, "POST", chair5),
  ]);
  assert.deepEqual([ra1.status, ra2.status].sort(), [200, 409]);
  const p102After = sqlite.prepare("SELECT advance_paise FROM flats WHERE id = 'p102'").get();
  assert.equal(p102After.advance_paise, 0);

  // A1: Opening-balance double-approve never double-credits advance
  const obProp = await req("/api/billing/opening-balances/propose", "POST", treas5, {
    period: "2026-12",
    bankBalancePaise: 10000,
    cashBalancePaise: 5000,
    rows: [{ flatId: "p102", advancePaise: 50000 }],
  });
  assert.equal(obProp.status, 201);
  const [ob1, ob2] = await Promise.all([
    req(`/api/billing/month-close/${obProp.data.id}/approve`, "POST", chair5),
    req(`/api/billing/month-close/${obProp.data.id}/approve`, "POST", chair5),
  ]);
  assert.deepEqual([ob1.status, ob2.status].sort(), [200, 409]);
  const p102Ob = sqlite.prepare("SELECT advance_paise FROM flats WHERE id = 'p102'").get();
  assert.equal(p102Ob.advance_paise, 50000);

  // Stale snapshot test: propose 2027-01 close -> verify new payment -> approve fails 409 STALE_SNAPSHOT -> cancel + re-propose -> approve 200
  const staleProp = await req("/api/billing/month-close/propose", "POST", treas5, { period: "2027-01" });
  assert.equal(staleProp.status, 201);
  const p5Bill = (await req("/api/billing/bills?period=2027-01", "GET", chair5)).data.bills.find(
    (b) => b.flatNo === "102",
  );
  const latePay5 = await req("/api/billing/payments", "POST", treas5, {
    flatId: "p102",
    billId: p5Bill.id,
    amountPaise: 50000,
    method: "upi",
    utr: "202701555102",
  });
  assert.equal(
    (await req(`/api/billing/payments/${latePay5.data.payment.id}/verify`, "POST", chair5, { action: "verify" })).status,
    200,
  );
  const staleApp = await req(`/api/billing/month-close/${staleProp.data.id}/approve`, "POST", chair5);
  assert.equal(staleApp.status, 409);
  assert.equal(staleApp.data.error, "STALE_SNAPSHOT");
  assert.ok(staleApp.data.proposedTotals);
  assert.ok(staleApp.data.freshTotals);

  assert.equal((await req(`/api/billing/month-close/${staleProp.data.id}`, "DELETE", treas5)).status, 200);
  const freshProp = await req("/api/billing/month-close/propose", "POST", treas5, { period: "2027-01" });
  assert.equal(freshProp.status, 201);
  assert.equal((await req(`/api/billing/month-close/${freshProp.data.id}/approve`, "POST", chair5)).status, 200);

  // Recalculate 2026-12 blocked while 2027-01 is closed (409); recalculate 2027-01 without reason -> 400
  assert.equal(
    (await req(`/api/billing/month-close/${obProp.data.id}/recalculate`, "POST", chair5, { reason: "No reason" })).status,
    409,
  );
  assert.equal((await req(`/api/billing/month-close/${freshProp.data.id}/recalculate`, "POST", chair5, {})).status, 400);

  // Reopen 2027-01 first, then reopen 2026-12 opening baseline -> re-propose with same ₹500 + re-approve -> advance credited ONCE (50000, not 100000!)
  assert.equal(
    (await req(`/api/billing/month-close/${freshProp.data.id}/reopen`, "POST", chair5, { reason: "Reopen Jan" })).status,
    200,
  );
  assert.equal(
    (await req(`/api/billing/month-close/${obProp.data.id}/reopen`, "POST", chair5, { reason: "Reopen Dec OB" })).status,
    200,
  );
  const obReProp = await req("/api/billing/opening-balances/propose", "POST", treas5, {
    period: "2026-12",
    bankBalancePaise: 10000,
    cashBalancePaise: 5000,
    rows: [{ flatId: "p102", advancePaise: 50000 }],
  });
  assert.equal(obReProp.status, 201);
  assert.equal((await req(`/api/billing/month-close/${obReProp.data.id}/approve`, "POST", chair5)).status, 200);
  const p102AfterReApprove = sqlite.prepare("SELECT advance_paise FROM flats WHERE id = 'p102'").get();
  assert.equal(p102AfterReApprove.advance_paise, 50000);

  // Task 8 tests:
  // 1) Repeat reversal exceeding original verified payment blocked (409)
  // p102 has ₹500 verified payment in 2027-01 (latePay5). Reversing ₹300 succeeds, second ₹300 exceeds ₹500 -> 409!
  const revCap1 = await req("/api/billing/adjustments", "POST", treas5, {
    flatId: "p102",
    kind: "reversal",
    targetPeriod: "2027-01",
    openPeriod: "2027-01",
    originalPaymentId: latePay5.data.payment.id,
    amountPaise: 30000,
    reason: "Partial reversal 1",
  });
  assert.equal(revCap1.status, 201);
  const revCap2Blocked = await req("/api/billing/adjustments", "POST", treas5, {
    flatId: "p102",
    kind: "reversal",
    targetPeriod: "2027-01",
    openPeriod: "2027-01",
    originalPaymentId: latePay5.data.payment.id,
    amountPaise: 30000,
    reason: "Exceeds original ₹500 payment",
  });
  assert.equal(revCap2Blocked.status, 409);

  // 2) Debit adjustment on rolled_over bill lands in pendingDebitPaise, not on rolled bill
  sqlite.exec("UPDATE bills SET status = 'rolled_over' WHERE flat_id = 'p101' AND period = '2027-01';");
  const debRolled = await req("/api/billing/adjustments", "POST", treas5, {
    flatId: "p101",
    kind: "debit_adjustment",
    openPeriod: "2027-01",
    amountPaise: 25000,
    reason: "Debit on rolled bill goes to pendingDebit",
  });
  assert.equal(debRolled.status, 201);
  assert.equal((await req(`/api/billing/adjustments/${debRolled.data.id}/approve`, "POST", chair5)).status, 200);
  assert.equal(sqlite.prepare("SELECT pending_debit_paise FROM flats WHERE id = 'p101'").get().pending_debit_paise, 25000);

  // 3) Deleted flat payment: totals.totalCollectedPaise still equals sum of flatSnapshots.collectedPaise
  sqlite.exec(`
    INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft, deleted_at) VALUES ('p-del', 'soc5', '999', 9, '1BHK', 500, '${now}');
    INSERT INTO payments (id, society_id, flat_id, amount_paise, method, status, submitted_by, verified_by, verified_at, created_at)
    VALUES ('pay-del', 'soc5', 'p-del', 10000, 'upi', 'verified', 'u5-chair', 'u5-treas', '2027-01-10T10:00:00.000Z', '${now}');
  `);
  const mcDel = await req("/api/billing/month-close?period=2027-01", "GET", chair5);
  const lpDel = mcDel.data.livePreview;
  assert.equal(
    lpDel.totals.totalCollectedPaise,
    lpDel.flatSnapshots.reduce((s, f) => s + f.collectedPaise, 0),
  );

  // Task 9 tests: Verify-then-reject blocked (409), concurrent verify+reject & concurrent reverse+reverse
  const racePay = await req("/api/billing/payments", "POST", treas5, {
    flatId: "p102",
    billId: p5Bill.id,
    amountPaise: 10000,
    method: "upi",
    utr: "202701888102",
  });
  assert.equal(racePay.status, 201);
  const racePayId = racePay.data.payment.id;
  const [vr1, vr2] = await Promise.all([
    req(`/api/billing/payments/${racePayId}/verify`, "POST", chair5, { action: "verify" }),
    req(`/api/billing/payments/${racePayId}/verify`, "POST", chair5, { action: "reject", note: "Race" }),
  ]);
  assert.deepEqual([vr1.status, vr2.status].sort(), [200, 409]);

  // Verify-then-reject on a fresh payment -> 409 and status stays verified
  const vtrPay = await req("/api/billing/payments", "POST", treas5, {
    flatId: "p102",
    billId: p5Bill.id,
    amountPaise: 10000,
    method: "upi",
    utr: "202701888103",
  });
  assert.equal(vtrPay.status, 201);
  const vtrId = vtrPay.data.payment.id;
  assert.equal(
    (await req(`/api/billing/payments/${vtrId}/verify`, "POST", chair5, { action: "verify" })).status,
    200,
  );
  assert.equal(
    (await req(`/api/billing/payments/${vtrId}/verify`, "POST", chair5, { action: "reject", note: "Late reject" })).status,
    409,
  );
  assert.equal(sqlite.prepare("SELECT status FROM payments WHERE id = ?").get(vtrId).status, "verified");

  // Concurrent reverse + reverse -> one 200, one 409
  const [rv1, rv2] = await Promise.all([
    req(`/api/billing/payments/${vtrId}/reverse`, "POST", treas5, { reason: "Concurrent rev 1" }),
    req(`/api/billing/payments/${vtrId}/reverse`, "POST", treas5, { reason: "Concurrent rev 2" }),
  ]);
  assert.deepEqual([rv1.status, rv2.status].sort(), [200, 409]);

  // Task 11 test: Frozen receipt snapshot — later payment does NOT change old receipt reprint
  sqlite.exec(`
    INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft) VALUES ('p103', 'soc5', '103', 1, '1BHK', 650);
    INSERT INTO bills (id, society_id, flat_id, period, bill_no, total_paise, arrears_paise, interest_paise, paid_paise, due_date, status, created_by, created_at)
    VALUES ('bill-p103', 'soc5', 'p103', '2027-02', '2027-02-103', 180000, 0, 0, 0, '2027-02-28', 'issued', 'u5-treas', '${now}');
  `);
  const fp1 = await req("/api/billing/payments", "POST", treas5, {
    flatId: "p103",
    billId: "bill-p103",
    amountPaise: 100000,
    method: "upi",
    utr: "202702103001",
  });
  const fp1Id = fp1.data.payment.id;
  assert.equal(
    (await req(`/api/billing/payments/${fp1Id}/verify`, "POST", chair5, { action: "verify" })).status,
    200,
  );
  const rcpt1Before = (await req(`/api/billing/payments/${fp1Id}/receipt`, "GET", chair5)).data.receipt;
  assert.equal(rcpt1Before.balanceRemainingPaise, 80000);

  // Second payment settles remaining ₹800
  const fp2 = await req("/api/billing/payments", "POST", treas5, {
    flatId: "p103",
    billId: "bill-p103",
    amountPaise: 80000,
    method: "upi",
    utr: "202702103002",
  });
  assert.equal(
    (await req(`/api/billing/payments/${fp2.data.payment.id}/verify`, "POST", chair5, { action: "verify" })).status,
    200,
  );
  const rcpt1After = (await req(`/api/billing/payments/${fp1Id}/receipt`, "GET", chair5)).data.receipt;
  assert.equal(rcpt1After.balanceRemainingPaise, 80000);
  assert.equal(rcpt1After.billPaidPaise, 100000);

  // Task 12 tests:
  // 1) Duplicate UTR submit returns 409 (not 500)
  const dupSub = await req("/api/billing/payments", "POST", treas5, {
    flatId: "p103",
    billId: "bill-p103",
    amountPaise: 50000,
    method: "upi",
    utr: "202702103002",
  });
  assert.equal(dupSub.status, 409);

  // 2) Manual penalty double-click does not stack (409 on second)
  sqlite.exec(`
    INSERT INTO bills (id, society_id, flat_id, period, bill_no, total_paise, arrears_paise, interest_paise, paid_paise, due_date, status, created_by, created_at)
    VALUES ('bill-p103-pen', 'soc5', 'p103', '2027-03', '2027-03-103', 180000, 0, 0, 0, '2027-03-31', 'issued', 'u5-treas', '${now}');
  `);
  const [pen1, pen2] = await Promise.all([
    req("/api/billing/bills/bill-p103-pen/adjust", "POST", treas5, { penaltyDeltaPaise: 10000, reason: "Late" }),
    req("/api/billing/bills/bill-p103-pen/adjust", "POST", treas5, { penaltyDeltaPaise: 10000, reason: "Late" }),
  ]);
  assert.deepEqual([pen1.status, pen2.status].sort(), [200, 409]);

  // 3) GET /bills returns server unpaidCount
  const billsSummary = (await req("/api/billing/bills", "GET", chair5)).data.summary;
  assert.equal(typeof billsSummary.unpaidCount, "number");

  // 4) Expense paidAt used in snapshot (approved in 2027-01, paid in 2027-02 -> deducts in 2027-02!)
  sqlite.exec(`
    INSERT INTO expenses (id, society_id, title, category, amount_paise, payment_mode, expense_date, status, proposed_by, paid_at, created_at)
    VALUES ('exp-paidat', 'soc5', 'Feb Paid Exp', 'repairs', 40000, 'bank', '2027-01-25', 'paid', 'u5-treas', '2027-02-02T10:00:00.000Z', '${now}');
  `);
  const mcJanExp = (await req("/api/billing/month-close?period=2027-01", "GET", chair5)).data.livePreview;
  const mcFebExp = (await req("/api/billing/month-close?period=2027-02", "GET", chair5)).data.livePreview;
  assert.equal(mcJanExp.totals.totalExpensesPaise, 0);
  assert.equal(mcFebExp.totals.totalExpensesPaise, 40000);

  // Final audit-proof tests:
  // 1) Failure injection on opening-balance approve -> ZERO money moved, retry succeeds once
  const obFail = await req("/api/billing/opening-balances/propose", "POST", treas5, {
    period: "2026-11",
    bankBalancePaise: 5000,
    cashBalancePaise: 0,
    rows: [{ flatId: "p103", advancePaise: 30000 }],
  });
  assert.equal(obFail.status, 201);
  sqlite.exec(`
    CREATE TRIGGER fail_ob_approve AFTER INSERT ON audit_log
    WHEN NEW.action = 'month_close.approve' AND NEW.entity_id = '${obFail.data.id}'
    BEGIN
      SELECT RAISE(ABORT, 'injected_ob_failure');
    END;
  `);
  const obFailRes = await req(`/api/billing/month-close/${obFail.data.id}/approve`, "POST", chair5);
  assert.notEqual(obFailRes.status, 200);
  assert.equal(sqlite.prepare("SELECT advance_paise FROM flats WHERE id = 'p103'").get().advance_paise, 0);
  assert.equal(sqlite.prepare("SELECT status FROM month_closings WHERE id = ?").get(obFail.data.id).status, "proposed");
  sqlite.exec("DROP TRIGGER fail_ob_approve;");
  assert.equal((await req(`/api/billing/month-close/${obFail.data.id}/approve`, "POST", chair5)).status, 200);
  assert.equal(sqlite.prepare("SELECT advance_paise FROM flats WHERE id = 'p103'").get().advance_paise, 30000);

  // 2) Failure injection on advance_transfer -> source NOT deducted, target NOT credited, retry succeeds
  sqlite.exec(`
    INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft) VALUES ('p104', 'soc5', '104', 1, '1BHK', 650);
  `);
  const trFail = await req("/api/billing/adjustments", "POST", treas5, {
    flatId: "p103",
    targetFlatId: "p104",
    kind: "advance_transfer",
    openPeriod: "2027-03",
    amountPaise: 15000,
    reason: "Fail injection transfer",
  });
  assert.equal(trFail.status, 201);
  sqlite.exec(`
    CREATE TRIGGER fail_tr_approve AFTER INSERT ON audit_log
    WHEN NEW.action = 'billing.adjustment_approve' AND NEW.entity_id = '${trFail.data.id}'
    BEGIN
      SELECT RAISE(ABORT, 'injected_tr_failure');
    END;
  `);
  const trFailRes = await req(`/api/billing/adjustments/${trFail.data.id}/approve`, "POST", chair5);
  assert.notEqual(trFailRes.status, 200);
  assert.equal(sqlite.prepare("SELECT advance_paise FROM flats WHERE id = 'p103'").get().advance_paise, 30000);
  assert.equal(sqlite.prepare("SELECT status FROM billing_adjustments WHERE id = ?").get(trFail.data.id).status, "proposed");
  sqlite.exec("DROP TRIGGER fail_tr_approve;");
  assert.equal((await req(`/api/billing/adjustments/${trFail.data.id}/approve`, "POST", chair5)).status, 200);
  assert.equal(sqlite.prepare("SELECT advance_paise FROM flats WHERE id = 'p103'").get().advance_paise, 15000);

  // 3) Reversal cap per originalPaymentId: two ₹1,800 payments cannot allow ₹3,600 reversal against one
  sqlite.exec(`
    INSERT INTO payments (id, society_id, flat_id, amount_paise, method, utr, status, submitted_by, verified_by, verified_at, created_at) VALUES
      ('pay-cap-1', 'soc5', 'p104', 180000, 'upi', '202703104001', 'verified', 'u5-treas', 'u5-chair', '2027-03-01T10:00:00.000Z', '${now}'),
      ('pay-cap-2', 'soc5', 'p104', 180000, 'upi', '202703104002', 'verified', 'u5-treas', 'u5-chair', '2027-03-02T10:00:00.000Z', '${now}');
  `);
  const capOver = await req("/api/billing/adjustments", "POST", treas5, {
    flatId: "p104",
    kind: "reversal",
    originalPaymentId: "pay-cap-1",
    openPeriod: "2027-03",
    amountPaise: 360000,
    paymentMode: "bank",
    reason: "Bypass attempt against single payment",
  });
  assert.equal(capOver.status, 409);

  // 4) Concurrent auto-penalty run inserts ONLY ONE bill_items penalty row and sets interest_paise once
  sqlite.exec(`
    INSERT INTO bills (id, society_id, flat_id, period, bill_no, total_paise, arrears_paise, interest_paise, paid_paise, due_date, status, created_by, created_at)
    VALUES ('bill-auto-pen-race', 'soc5', 'p104', '2026-10', '2026-10-104', 180000, 0, 0, 0, '2026-10-15', 'issued', 'u5-treas', '${now}');
  `);
  const [ap1, ap2] = await Promise.all([
    req("/api/billing/penalties/run", "POST", treas5, { asOfDate: "2026-10-25" }),
    req("/api/billing/penalties/run", "POST", treas5, { asOfDate: "2026-10-25" }),
  ]);
  assert.equal(ap1.status, 200);
  assert.equal(ap2.status, 200);
  assert.equal(
    sqlite.prepare("SELECT interest_paise FROM bills WHERE id = 'bill-auto-pen-race'").get().interest_paise,
    10000,
  );
  assert.equal(
    sqlite
      .prepare("SELECT count(*) AS c FROM bill_items WHERE bill_id = 'bill-auto-pen-race' AND description LIKE '%Penalty%'")
      .get().c,
    1,
  );

  // 5) Manual verify with bankTxnDate persists bank_txn_date on payment
  const btdPay = await req("/api/billing/payments", "POST", treas5, {
    flatId: "p104",
    billId: "bill-auto-pen-race",
    amountPaise: 50000,
    method: "upi",
    utr: "202610104099",
  });
  assert.equal(btdPay.status, 201);
  assert.equal(
    (
      await req(`/api/billing/payments/${btdPay.data.payment.id}/verify`, "POST", chair5, {
        action: "verify",
        bankTxnDate: "2026-10-20",
      })
    ).status,
    200,
  );
  assert.equal(
    sqlite.prepare("SELECT bank_txn_date FROM payments WHERE id = ?").get(btdPay.data.payment.id).bank_txn_date,
    "2026-10-20",
  );

  // Batch 1 regression tests (#4, #8, #10, #11, #13, #14):
  // #4: Invalid calendar bankTxnDate -> 400; closed-month bankTxnDate -> 409
  const btdBadPay = await req("/api/billing/payments", "POST", treas5, {
    flatId: "p104",
    billId: "bill-auto-pen-race",
    amountPaise: 10000,
    method: "upi",
    utr: "202610104100",
  });
  assert.equal(
    (
      await req(`/api/billing/payments/${btdBadPay.data.payment.id}/verify`, "POST", chair5, {
        action: "verify",
        bankTxnDate: "2026-02-31",
      })
    ).status,
    400,
  );
  // 2026-12 is closed (obReProp approved above) -> backdating into 2026-12 returns 409 MONTH_CLOSED
  assert.equal(
    (
      await req(`/api/billing/payments/${btdBadPay.data.payment.id}/verify`, "POST", chair5, {
        action: "verify",
        bankTxnDate: "2026-12-15",
      })
    ).status,
    409,
  );

  // #8: Pure-advance reversal with NULL bankTxnDate in closed month (2026-12) -> 409 MONTH_CLOSED
  sqlite.exec(`
    INSERT INTO payments (id, society_id, flat_id, bill_id, amount_paise, method, utr, status, bank_txn_date, submitted_by, verified_by, verified_at, created_at)
    VALUES ('pay-pure-adv-closed', 'soc5', 'p104', NULL, 20000, 'cash', NULL, 'verified', NULL, 'u5-treas', 'u5-chair', '2026-12-10T10:00:00.000Z', '2026-12-10T10:00:00.000Z');
  `);
  assert.equal(
    (await req("/api/billing/payments/pay-pure-adv-closed/reverse", "POST", treas5, { reason: "Try closed adv" })).status,
    409,
  );

  // #10: Pending debit on rolled_over bill appears in livePreview closingArrearsPaise
  const mcRolledDeb = (await req("/api/billing/month-close?period=2027-01", "GET", chair5)).data.livePreview;
  const p101Snap = mcRolledDeb.flatSnapshots.find((f) => f.flatNo === "101");
  // bill-p101 (2027-01) is rolled_over with ₹0 due + debRolled ₹250 pendingDebit -> closingArrearsPaise >= 25000
  assert.ok(p101Snap.closingArrearsPaise >= 25000);

  // #11: Concurrent approval of two proposed reversals capped against same payment -> one 200, one 409
  sqlite.exec(`
    INSERT INTO payments (id, society_id, flat_id, amount_paise, method, utr, status, submitted_by, verified_by, verified_at, created_at)
    VALUES ('pay-rev-conc', 'soc5', 'p104', 100000, 'upi', '202703104099', 'verified', 'u5-treas', 'u5-chair', '2027-03-05T10:00:00.000Z', '${now}');
    INSERT INTO billing_adjustments (id, society_id, flat_id, kind, target_period, open_period, original_payment_id, amount_paise, payment_mode, reason, status, proposed_by, proposed_at) VALUES
      ('adj-rev-c1', 'soc5', 'p104', 'reversal', '2027-03', '2027-03', 'pay-rev-conc', 80000, 'bank', 'Race rev 1', 'proposed', 'u5-treas', '${now}'),
      ('adj-rev-c2', 'soc5', 'p104', 'reversal', '2027-03', '2027-03', 'pay-rev-conc', 80000, 'bank', 'Race rev 2', 'proposed', 'u5-treas', '${now}');
  `);
  const [rc1, rc2] = await Promise.all([
    req("/api/billing/adjustments/adj-rev-c1/approve", "POST", chair5),
    req("/api/billing/adjustments/adj-rev-c2/approve", "POST", chair5),
  ]);
  assert.deepEqual([rc1.status, rc2.status].sort(), [200, 409]);

  // #13: Concurrent double-waive inserts ONLY ONE negative bill_items row
  // (one 200; loser 400 waive-exceeds-penalty or 409 race guard)
  sqlite.exec(`
    INSERT INTO bills (id, society_id, flat_id, period, bill_no, total_paise, arrears_paise, interest_paise, paid_paise, due_date, status, penalty_applied_at, created_by, created_at)
    VALUES ('bill-waive-race', 'soc5', 'p104', '2026-09', '2026-09-104', 180000, 0, 10000, 0, '2026-09-30', 'issued', '${now}', 'u5-treas', '${now}');
  `);
  const [wv1, wv2] = await Promise.all([
    req("/api/billing/bills/bill-waive-race/adjust", "POST", treas5, { penaltyDeltaPaise: -10000, reason: "Double waive 1" }),
    req("/api/billing/bills/bill-waive-race/adjust", "POST", treas5, { penaltyDeltaPaise: -10000, reason: "Double waive 2" }),
  ]);
  assert.equal([wv1.status, wv2.status].filter((x) => x === 200).length, 1);
  assert.ok([wv1.status, wv2.status].every((x) => x === 200 || x === 400 || x === 409));
  assert.equal(
    sqlite.prepare("SELECT count(*) AS c FROM bill_items WHERE bill_id = 'bill-waive-race' AND amount_paise < 0").get().c,
    1,
  );

  // #14: Rejecting a submitted payment clears suggested_payment_id even on unmatched utr_amount_mismatch bank txn
  sqlite.exec(`
    INSERT INTO bank_imports (id, society_id, file_name, period_from, period_to, rows_total, rows_new, rows_duplicate, rows_matched, status, uploaded_by, created_at)
    VALUES ('imp-rej', 'soc5', 'rej.csv', '2026-10-01', '2026-10-31', 1, 1, 0, 0, 'applied', 'u5-treas', '${now}');
    INSERT INTO bank_transactions (id, society_id, import_id, line_hash, txn_date, amount_paise, direction, narration, utr, match_status, match_confidence, suggested_flat_id, suggested_payment_id, ignore_reason, created_at)
    VALUES ('btxn-rej', 'soc5', 'imp-rej', 'hash-rej-14', '2026-10-21', 50000, 'credit', 'UPI MISMATCH', '202610104100', 'unmatched', 'none', 'p104', '${btdBadPay.data.payment.id}', 'utr_amount_mismatch', '${now}');
  `);
  assert.equal(
    (await req(`/api/billing/payments/${btdBadPay.data.payment.id}/verify`, "POST", chair5, { action: "reject", note: "Bad UTR" })).status,
    200,
  );
  const btxnAfterRej = sqlite.prepare("SELECT suggested_payment_id, ignore_reason FROM bank_transactions WHERE id = 'btxn-rej'").get();
  assert.equal(btxnAfterRej.suggested_payment_id, null);
  assert.equal(btxnAfterRej.ignore_reason, null);

  // Batch 3 #19: After waiving, default re-add is blocked (409), explicit reAddAfterWaive with reason succeeds (200)
  assert.equal(
    (
      await req("/api/billing/bills/bill-waive-race/adjust", "POST", treas5, {
        penaltyDeltaPaise: 10000,
        reason: "Should be blocked without flag",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await req("/api/billing/bills/bill-waive-race/adjust", "POST", treas5, {
        penaltyDeltaPaise: 10000,
        reason: "Waiver reversed",
        reAddAfterWaive: true,
      })
    ).status,
    200,
  );
  assert.equal(
    sqlite.prepare("SELECT interest_paise FROM bills WHERE id = 'bill-waive-race'").get().interest_paise,
    10000,
  );

  // Batch 3 #9: Approved opening baseline stores per-flat openingAppliedByFlat in totals_json
  const obTotals = JSON.parse(
    sqlite.prepare("SELECT totals_json FROM month_closings WHERE id = ?").get(obReProp.data.id).totals_json,
  );
  assert.equal(obTotals.openingAppliedByFlat.p102, 50000);

  // Must-fix: reversal without originalPaymentId is rejected (canonical per-payment cap)
  assert.equal(
    (
      await req("/api/billing/adjustments", "POST", treas5, {
        flatId: "p104",
        kind: "reversal",
        openPeriod: "2027-03",
        amountPaise: 10000,
        paymentMode: "bank",
        reason: "No original payment selected",
      })
    ).status,
    400,
  );

  // Must-fix: over-waive capped at current penalty (400, no negative item recorded)
  const negItemsBefore = sqlite
    .prepare("SELECT count(*) AS c FROM bill_items WHERE bill_id = 'bill-waive-race' AND amount_paise < 0")
    .get().c;
  assert.equal(
    (
      await req("/api/billing/bills/bill-waive-race/adjust", "POST", treas5, {
        penaltyDeltaPaise: -50000,
        reason: "Over waive attempt",
      })
    ).status,
    400,
  );
  assert.equal(
    sqlite.prepare("SELECT count(*) AS c FROM bill_items WHERE bill_id = 'bill-waive-race' AND amount_paise < 0").get().c,
    negItemsBefore,
  );
  assert.equal(
    sqlite.prepare("SELECT interest_paise FROM bills WHERE id = 'bill-waive-race'").get().interest_paise,
    10000,
  );

  // Must-fix: partial waive then top-up re-add with flag + reason
  assert.equal(
    (
      await req("/api/billing/bills/bill-waive-race/adjust", "POST", treas5, {
        penaltyDeltaPaise: -4000,
        reason: "Partial waive",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await req("/api/billing/bills/bill-waive-race/adjust", "POST", treas5, {
        penaltyDeltaPaise: 4000,
        reason: "Top up after partial waive",
        reAddAfterWaive: true,
      })
    ).status,
    200,
  );
  assert.equal(
    sqlite.prepare("SELECT interest_paise FROM bills WHERE id = 'bill-waive-race'").get().interest_paise,
    10000,
  );

  // Must-fix: rejecting a submitted payment unwinds a matched bank txn atomically
  sqlite.exec(`
    INSERT INTO payments (id, society_id, flat_id, amount_paise, method, utr, status, submitted_by, created_at)
    VALUES ('pay-rej-matched', 'soc5', 'p104', 60000, 'upi', '202703104777', 'submitted', 'u5-treas', '${now}');
    INSERT INTO bank_imports (id, society_id, file_name, period_from, period_to, rows_total, rows_new, rows_duplicate, rows_matched, status, uploaded_by, created_at)
    VALUES ('imp-rej-matched', 'soc5', 'rej2.csv', '2027-03-01', '2027-03-31', 1, 1, 0, 1, 'applied', 'u5-treas', '${now}');
    INSERT INTO bank_transactions (id, society_id, import_id, line_hash, txn_date, amount_paise, direction, narration, utr, match_status, match_confidence, matched_flat_id, matched_payment_id, matched_by, matched_at, created_at)
    VALUES ('btxn-rej-matched', 'soc5', 'imp-rej-matched', 'hash-rej-matched', '2027-03-10', 60000, 'credit', 'UPI MATCHED', '202703104777', 'matched', 'exact', 'p104', 'pay-rej-matched', 'u5-chair', '${now}', '${now}');
  `);
  assert.equal(
    (await req("/api/billing/payments/pay-rej-matched/verify", "POST", chair5, { action: "reject", note: "Bad" })).status,
    200,
  );
  const rejTxn = sqlite
    .prepare("SELECT match_status, matched_payment_id FROM bank_transactions WHERE id = 'btxn-rej-matched'")
    .get();
  assert.equal(rejTxn.match_status, "unmatched");
  assert.equal(rejTxn.matched_payment_id, null);
  assert.equal(
    sqlite.prepare("SELECT rows_matched FROM bank_imports WHERE id = 'imp-rej-matched'").get().rows_matched,
    0,
  );

  // Must-fix: direct-to-bill adjustment (no pending marker) is not double-counted
  // in snapshot arrears after rollover
  const snapBeforeDirect = (await req("/api/billing/month-close?period=2027-01", "GET", chair5)).data.livePreview
    .flatSnapshots.find((f) => f.flatNo === "101").closingArrearsPaise;
  sqlite.exec(`
    INSERT INTO billing_adjustments (id, society_id, flat_id, kind, open_period, amount_paise, payment_mode, reason, status, proposed_by, proposed_at, approved_by, approved_at)
    VALUES ('adj-direct-rolled', 'soc5', 'p101', 'debit_adjustment', '2027-01', 11100, 'bank', 'Direct to bill before rollover', 'approved', 'u5-treas', '${now}', 'u5-chair', '${now}');
  `);
  const snapAfterDirect = (await req("/api/billing/month-close?period=2027-01", "GET", chair5)).data.livePreview
    .flatSnapshots.find((f) => f.flatNo === "101").closingArrearsPaise;
  assert.equal(snapAfterDirect, snapBeforeDirect);

  // Must-fix: opening arrears onto a paid bill is blocked (409), never resurrects it
  sqlite.exec(`
    INSERT INTO bills (id, society_id, flat_id, period, bill_no, total_paise, arrears_paise, interest_paise, paid_paise, due_date, status, created_by, created_at)
    VALUES ('bill-p104-2027-02-paid', 'soc5', 'p104', '2027-02', '2027-02-104', 180000, 0, 0, 180000, '2027-02-28', 'paid', 'u5-treas', '${now}');
  `);
  const obSettled = await req("/api/billing/opening-balances/propose", "POST", treas5, {
    period: "2027-02",
    bankBalancePaise: 0,
    cashBalancePaise: 0,
    rows: [{ flatId: "p104", arrearsPaise: 50000 }],
  });
  assert.equal(obSettled.status, 201);
  assert.equal(
    (await req(`/api/billing/month-close/${obSettled.data.id}/approve`, "POST", chair5)).status,
    409,
  );
  assert.equal(
    sqlite.prepare("SELECT arrears_paise FROM bills WHERE id = 'bill-p104-2027-02-paid'").get().arrears_paise,
    0,
  );

  // Payment screenshot proofKey: cross-society rejected (400), same-society valid key without UTR succeeds and returns in list
  assert.equal(
    (
      await req("/api/billing/payments", "POST", treas5, {
        flatId: "p104",
        amountPaise: 50000,
        method: "upi",
        proofKey: "societies/other-soc/payments/fake.jpg",
      })
    ).status,
    400,
  );
  const proofPay = await req("/api/billing/payments", "POST", treas5, {
    flatId: "p104",
    amountPaise: 50000,
    method: "upi",
    proofKey: "societies/soc5/payments/proof-123.jpg",
  });
  assert.equal(proofPay.status, 201);
  assert.equal(proofPay.data.payment.proofKey, "societies/soc5/payments/proof-123.jpg");
  const listProof = await req("/api/billing/payments?page=1&limit=10", "GET", chair5);
  assert.ok(
    listProof.data.payments.some(
      (p) => p.id === proofPay.data.payment.id && p.proofKey === "societies/soc5/payments/proof-123.jpg",
    ),
  );

  // Payment with neither UTR nor proofKey rejected (400)
  assert.equal(
    (
      await req("/api/billing/payments", "POST", treas5, {
        flatId: "p104",
        amountPaise: 50000,
        method: "upi",
      })
    ).status,
    400,
  );
  // Reused proof screenshot rejected (409)
  assert.equal(
    (
      await req("/api/billing/payments", "POST", treas5, {
        flatId: "p104",
        amountPaise: 50000,
        method: "upi",
        proofKey: "societies/soc5/payments/proof-123.jpg",
      })
    ).status,
    409,
  );

  // Breakdown equation invariant: grandTotal - advanceApplied - directPaid === due
  const calcBreakdown = (b) => {
    const grandTotal = b.totalPaise + b.arrearsPaise + b.interestPaise;
    const advanceApplied = Math.max(0, Math.min(b.advanceAppliedPaise ?? 0, b.paidPaise));
    const directPaid = Math.max(0, b.paidPaise - advanceApplied);
    const due = Math.max(0, grandTotal - advanceApplied - directPaid);
    return { grandTotal, advanceApplied, directPaid, due };
  };
  const advCase = calcBreakdown({ totalPaise: 180000, arrearsPaise: 0, interestPaise: 0, advanceAppliedPaise: 50000, paidPaise: 50000 });
  assert.equal(advCase.advanceApplied, 50000);
  assert.equal(advCase.directPaid, 0);
  assert.equal(advCase.due, 130000);
  const partCase = calcBreakdown({ totalPaise: 180000, arrearsPaise: 0, interestPaise: 0, advanceAppliedPaise: 50000, paidPaise: 130000 });
  assert.equal(partCase.advanceApplied, 50000);
  assert.equal(partCase.directPaid, 80000);
  assert.equal(partCase.due, 50000);
  const arrPenCase = calcBreakdown({ totalPaise: 180000, arrearsPaise: 80000, interestPaise: 10000, advanceAppliedPaise: 0, paidPaise: 100000 });
  assert.equal(arrPenCase.directPaid, 100000);
  assert.equal(arrPenCase.due, 170000);

  // Fail-closed: proof submission rejected (503) if R2 bucket unavailable
  const savedBucket = env.BUCKET;
  delete env.BUCKET;
  assert.equal(
    (
      await req("/api/billing/payments", "POST", treas5, {
        flatId: "p104",
        amountPaise: 50000,
        method: "upi",
        proofKey: "societies/soc5/payments/proof-123.jpg",
      })
    ).status,
    503,
  );
  env.BUCKET = savedBucket;

  // Missing ownership metadata rejected (403)
  r2Store.set("societies/soc5/payments/no-meta.jpg", {
    body: new Uint8Array([0xff, 0xd8, 0xff]),
    customMetadata: {},
    httpMetadata: { contentType: "image/jpeg" },
  });
  assert.equal(
    (
      await req("/api/billing/payments", "POST", treas5, {
        flatId: "p104",
        amountPaise: 50000,
        method: "upi",
        proofKey: "societies/soc5/payments/no-meta.jpg",
      })
    ).status,
    403,
  );

  // Partial bank details rejected (400)
  assert.equal(
    (
      await req("/api/directory/society", "PATCH", chair5, {
        bankDetails: { accountNo: "123456789012", ifsc: "" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await req("/api/directory/society", "PATCH", chair5, {
        bankDetails: { accountNo: "", ifsc: "SBIN0001234" },
      })
    ).status,
    400,
  );

  // Bank details IFSC & account number validation
  assert.equal(
    (
      await req("/api/directory/society", "PATCH", chair5, {
        bankDetails: { accountNo: "12345", ifsc: "SBIN0001234" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await req("/api/directory/society", "PATCH", chair5, {
        bankDetails: { accountNo: "123456789012", ifsc: "INVALID123" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await req("/api/directory/society", "PATCH", chair5, {
        bankDetails: { accountName: "Test CHS", bankName: "SBI", accountNo: "123456789012", ifsc: "SBIN0001234" },
      })
    ).status,
    200,
  );
});
