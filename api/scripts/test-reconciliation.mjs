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

test("Bank statement reconciliation, oldest-first allocation, advance & security checks", async () => {
  const outFile = join(process.cwd(), ".test-reconcile.mjs");
  await build({
    entryPoints: ["src/index.ts"],
    outfile: outFile,
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
  });

  const { app } = await import(`file://${outFile.replace(/\\/g, "/")}`);
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");

  const drizzleDir = join(process.cwd(), "drizzle");
  for (const file of readdirSync(drizzleDir).filter((f) => f.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(join(drizzleDir, file), "utf8"));
  }

  const env = { DB: createD1Shim(sqlite), JWT_SECRET: "test-secret-reconcile", APP_ENV: "test" };
  const req = (path, method = "GET", body, token) =>
    app.request(
      path,
      {
        method,
        headers: {
          ...(body ? { "Content-Type": "application/json" } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      },
      env,
    );

  // Seed Society A + Society B + Chairman + Treasurer + Secretary + Resident
  const now = new Date().toISOString();
  sqlite
    .prepare(`INSERT INTO societies (id, slug, name, status, created_at) VALUES (?, ?, ?, 'active', ?)`)
    .run("soc-a", "soc-a", "Society A", now);
  sqlite
    .prepare(`INSERT INTO societies (id, slug, name, status, created_at) VALUES (?, ?, ?, 'active', ?)`)
    .run("soc-b", "soc-b", "Society B", now);

  const { hashPassword } = await import("./seed-helpers.mjs").catch(async () => {
    const passHash =
      "pbkdf2$1000$0000000000000000$0000000000000000000000000000000000000000000000000000000000000000";
    return { hashPassword: async () => passHash };
  });
  const pw = await hashPassword("welcome123");

  sqlite
    .prepare(
      `INSERT INTO users (id, mobile, name, password_hash, is_superadmin, status, created_at) VALUES (?, ?, ?, ?, 0, 'active', ?)`,
    )
    .run("u-chair", "9800000001", "Chair A", pw, now);
  sqlite
    .prepare(
      `INSERT INTO users (id, mobile, name, password_hash, is_superadmin, status, created_at) VALUES (?, ?, ?, ?, 0, 'active', ?)`,
    )
    .run("u-treas", "9800000002", "Treasurer A", pw, now);
  sqlite
    .prepare(
      `INSERT INTO users (id, mobile, name, password_hash, is_superadmin, status, created_at) VALUES (?, ?, ?, ?, 0, 'active', ?)`,
    )
    .run("u-sec", "9800000003", "Secretary A", pw, now);
  sqlite
    .prepare(
      `INSERT INTO users (id, mobile, name, password_hash, is_superadmin, status, created_at) VALUES (?, ?, ?, ?, 0, 'active', ?)`,
    )
    .run("u-res", "9800000004", "Owner 101", pw, now);
  sqlite
    .prepare(
      `INSERT INTO users (id, mobile, name, password_hash, is_superadmin, status, created_at) VALUES (?, ?, ?, ?, 0, 'active', ?)`,
    )
    .run("u-b", "9800000005", "Chair B", pw, now);

  sqlite
    .prepare(`INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft) VALUES (?, 'soc-a', ?, 1, '2BHK', 900)`)
    .run("flat-101", "101");
  sqlite
    .prepare(`INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft) VALUES (?, 'soc-a', ?, 1, '2BHK', 900)`)
    .run("flat-102", "102");
  sqlite
    .prepare(`INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft) VALUES (?, 'soc-a', ?, 2, '2BHK', 900)`)
    .run("flat-201", "201");

  sqlite
    .prepare(`INSERT INTO society_members (id, society_id, user_id, flat_id, role, valid_from) VALUES (?, 'soc-a', ?, ?, ?, ?)`)
    .run("m-chair", "u-chair", null, "chairman", now);
  sqlite
    .prepare(`INSERT INTO society_members (id, society_id, user_id, flat_id, role, valid_from) VALUES (?, 'soc-a', ?, ?, ?, ?)`)
    .run("m-treas", "u-treas", "flat-201", "treasurer", now);
  sqlite
    .prepare(`INSERT INTO society_members (id, society_id, user_id, flat_id, role, valid_from) VALUES (?, 'soc-a', ?, ?, ?, ?)`)
    .run("m-sec", "u-sec", null, "secretary", now);
  sqlite
    .prepare(`INSERT INTO society_members (id, society_id, user_id, flat_id, role, valid_from) VALUES (?, 'soc-a', ?, ?, ?, ?)`)
    .run("m-res", "u-res", "flat-101", "owner", now);
  sqlite
    .prepare(`INSERT INTO society_members (id, society_id, user_id, flat_id, role, valid_from) VALUES (?, 'soc-b', ?, NULL, 'chairman', ?)`)
    .run("m-b", "u-b", now);

  // Sign JWTs via helper using crypto.subtle directly
  const sign = async (sub, societyId, role, flatId) => {
    const enc = new TextEncoder();
    const b64 = (s) => Buffer.from(s).toString("base64url");
    const h = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const p = b64(
      JSON.stringify({ sub, societyId, role, flatId, tv: 1, exp: Math.floor(Date.now() / 1000) + 3600 }),
    );
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(env.JWT_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${h}.${p}`));
    return `${h}.${p}.${Buffer.from(sig).toString("base64url")}`;
  };

  const chairTok = await sign("u-chair", "soc-a", "chairman", null);
  const treasTok = await sign("u-treas", "soc-a", "treasurer", "flat-201");
  const secTok = await sign("u-sec", "soc-a", "secretary", null);
  const resTok = await sign("u-res", "soc-a", "owner", "flat-101");
  const bTok = await sign("u-b", "soc-b", "chairman", null);

  // Role check: resident & secretary get 403 on reconciliation
  assert.equal((await req("/api/billing/reconciliation/queue", "GET", null, resTok)).status, 403);
  assert.equal((await req("/api/billing/reconciliation/queue", "GET", null, secTok)).status, 403);

  // Create charge head (₹1,800 equal) & generate 2026-12 bills
  assert.equal(
    (
      await req(
        "/api/billing/charge-heads",
        "POST",
        { name: "Maintenance", basis: "equal", defaultAmountPaise: 180000 },
        chairTok,
      )
    ).status,
    201,
  );
  assert.equal(
    (await req("/api/billing/generate", "POST", { period: "2026-12" }, chairTok)).status,
    201,
  );

  // Resident 101 submits UTR123456789012 for ₹1,800
  const subRes = await req(
    "/api/billing/payments",
    "POST",
    { amountPaise: 180000, method: "upi", utr: "123456789012" },
    resTok,
  );
  assert.equal(subRes.status, 201);

  // Import bank statement with:
  // 1) Exact UTR match for Flat 101
  // 2) Unknown payer ₹1,800 (should NOT guess!)
  // 3) Treasurer's own flat 201 ₹1,800 (for self-verification block test)
  // 4) Duplicate UTR 123456789012 row
  const rows = [
    {
      txnDate: "2026-12-05",
      amountPaise: 180000,
      direction: "credit",
      narration: "UPI/123456789012/owner101@okicici/Maint",
      utr: "123456789012",
      payerKey: "owner101@okicici",
      lineHash: "hash-1",
    },
    {
      txnDate: "2026-12-06",
      amountPaise: 180000,
      direction: "credit",
      narration: "UPI/999888777666/unknown@oksbi/Transfer",
      utr: "999888777666",
      payerKey: "unknown@oksbi",
      lineHash: "hash-2",
    },
    {
      txnDate: "2026-12-07",
      amountPaise: 180000,
      direction: "credit",
      narration: "UPI/555444333222/treas@okaxis/Flat 201",
      utr: "555444333222",
      payerKey: "treas@okaxis",
      lineHash: "hash-3",
    },
    {
      txnDate: "2026-12-08",
      amountPaise: 180000,
      direction: "credit",
      narration: "UPI/123456789012/dup@okicici/Dup",
      utr: "123456789012",
      payerKey: "dup@okicici",
      lineHash: "hash-4",
    },
  ];

  const impRes = await req(
    "/api/billing/reconciliation/import",
    "POST",
    { fileName: "dec.csv", rows },
    treasTok,
  );
  assert.equal(impRes.status, 201);
  const impData = await impRes.json();
  assert.equal(impData.import.rowsNew, 4);

  // Overlapping re-upload creates 0 new rows
  const reImp = await req(
    "/api/billing/reconciliation/import",
    "POST",
    { fileName: "dec-overlap.csv", rows },
    treasTok,
  );
  assert.equal(reImp.status, 201);
  const reImpData = await reImp.json();
  assert.equal(reImpData.import.rowsNew, 0);
  assert.equal(reImpData.import.rowsDuplicate, 4);

  // Cross-society isolation: Society B gets 404 on Society A import rollback
  assert.equal(
    (await req(`/api/billing/reconciliation/imports/${impData.import.id}/rollback`, "POST", {}, bTok))
      .status,
    404,
  );

  // Check queue matching (privacy: lineHash must NOT be returned!)
  const qData = await (await req("/api/billing/reconciliation/queue", "GET", null, treasTok)).json();
  assert.equal("lineHash" in qData.transactions[0], false);
  const exactTxn = qData.transactions.find((t) => t.utr === "123456789012" && t.narration.includes("Maint"));
  const unknownTxn = qData.transactions.find((t) => t.utr === "999888777666");
  const treasTxn = qData.transactions.find((t) => t.utr === "555444333222");
  const dupTxn = qData.transactions.find((t) => t.utr === "123456789012" && t.narration.includes("Dup"));

  assert.equal(exactTxn.matchConfidence, "exact");
  assert.equal(exactTxn.suggestedFlatId, "flat-101");
  // Unknown payer with same ₹1,800 is NOT auto-suggested!
  assert.equal(unknownTxn.matchStatus, "unmatched");
  assert.equal(unknownTxn.matchConfidence, "none");

  // Privacy preview accepts hashes only (ignores full rows)
  const prevRes = await req(
    "/api/billing/reconciliation/preview",
    "POST",
    { hashes: ["non-existent-hash-1", "non-existent-hash-1"] },
    treasTok,
  );
  assert.equal(prevRes.status, 200);
  const prevJson = await prevRes.json();
  assert.equal(prevJson.rowsNew, 1);
  assert.equal(prevJson.rowsDuplicate, 1);

  // Strict server-side validation: invalid calendar date, bad direction, non-positive amount
  assert.equal(
    (
      await req(
        "/api/billing/reconciliation/import",
        "POST",
        { fileName: "bad.csv", rows: [{ txnDate: "2026-02-31", amountPaise: 1000, direction: "credit", narration: "Bad date" }] },
        treasTok,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await req(
        "/api/billing/reconciliation/import",
        "POST",
        { fileName: "bad.csv", rows: [{ txnDate: "2026-12-01", amountPaise: 1000, direction: "invalid", narration: "Bad dir" }] },
        treasTok,
      )
    ).status,
    400,
  );

  // Maker-checker: importer (treasTok) CANNOT approve own imported row when chairTok exists -> 403
  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${exactTxn.id}/approve`,
        "POST",
        { flatId: "flat-101" },
        treasTok,
      )
    ).status,
    403,
  );

  // Concurrent/double approve by Chairman -> one 200, one 409, rowsMatched incremented ONCE!
  const [app1, app2] = await Promise.all([
    req(`/api/billing/reconciliation/transactions/${exactTxn.id}/approve`, "POST", { flatId: "flat-101" }, chairTok),
    req(`/api/billing/reconciliation/transactions/${exactTxn.id}/approve`, "POST", { flatId: "flat-101" }, chairTok),
  ]);
  assert.deepEqual([app1.status, app2.status].sort(), [200, 409]);
  const impAfterOne = sqlite.prepare("SELECT rows_matched FROM bank_imports WHERE id = ?").get(impData.import.id);
  assert.equal(impAfterOne.rows_matched, 1);

  // Duplicate UTR cannot verify a second payment
  const dupApprove = await req(
    `/api/billing/reconciliation/transactions/${dupTxn.id}/approve`,
    "POST",
    { flatId: "flat-102" },
    chairTok,
  );
  assert.equal(dupApprove.status, 409);

  // Treasurer cannot approve match for own flat (201) -> 403; Chairman can!
  const selfApprove = await req(
    `/api/billing/reconciliation/transactions/${treasTxn.id}/approve`,
    "POST",
    { flatId: "flat-201" },
    treasTok,
  );
  assert.equal(selfApprove.status, 403);
  const chairApprove = await req(
    `/api/billing/reconciliation/transactions/${treasTxn.id}/approve`,
    "POST",
    { flatId: "flat-201" },
    chairTok,
  );
  assert.equal(chairApprove.status, 200);

  // Rollback after approvals must fail with 409
  const rbAfter = await req(
    `/api/billing/reconciliation/imports/${impData.import.id}/rollback`,
    "POST",
    {},
    treasTok,
  );
  assert.equal(rbAfter.status, 409);

  // Ignore -> cannot approve / bulk-approve -> unignore restores
  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${unknownTxn.id}/ignore`,
        "POST",
        { reason: "other_income" },
        chairTok,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${unknownTxn.id}/approve`,
        "POST",
        { flatId: "flat-102" },
        chairTok,
      )
    ).status,
    409,
  );
  const bulkIgnored = await (
    await req("/api/billing/reconciliation/bulk-approve", "POST", { transactionIds: [unknownTxn.id] }, chairTok)
  ).json();
  assert.equal(bulkIgnored.approvedCount, 0);
  assert.equal(bulkIgnored.skipped.length, 1);
  assert.equal(
    (await req(`/api/billing/reconciliation/transactions/${unknownTxn.id}/unignore`, "POST", {}, chairTok)).status,
    200,
  );

  // Partial payment (₹1,000) + overpayment (₹1,200) -> ₹800 paid + ₹400 advance!
  // Also tests bank narration containing "CASH" stays method="bank" (never cash!)
  const imp2 = await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "jan.csv",
      rows: [
        {
          txnDate: "2026-12-10",
          amountPaise: 100000,
          direction: "credit",
          narration: "BY CASH DEPOSIT 777111222333 owner102@okicici",
          utr: "777111222333",
          payerKey: "owner102@okicici",
          lineHash: "client-fake-hash-1",
        },
        {
          txnDate: "2026-12-11",
          amountPaise: 120000,
          direction: "credit",
          narration: "UPI/777111222444/owner102@okicici/Rest",
          utr: "777111222444",
          payerKey: "owner102@okicici",
          lineHash: "client-fake-hash-2",
        },
      ],
    },
    treasTok,
  );
  assert.equal(imp2.status, 201);
  const q2 = await (await req("/api/billing/reconciliation/queue", "GET", null, treasTok)).json();
  const partTxn = q2.transactions.find((t) => t.utr === "777111222333");
  const overTxn = q2.transactions.find((t) => t.utr === "777111222444");

  // Approve both as Chairman (since Treasurer imported them)
  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${partTxn.id}/approve`,
        "POST",
        { flatId: "flat-102" },
        chairTok,
      )
    ).status,
    200,
  );
  const cashNarrPay = sqlite.prepare("SELECT method FROM payments WHERE utr = '777111222333'").get();
  assert.equal(cashNarrPay.method, "bank");

  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${overTxn.id}/approve`,
        "POST",
        { flatId: "flat-102" },
        chairTok,
      )
    ).status,
    200,
  );

  // Generate 2027-01 bills: flat-102 had ₹400 advance, so paidPaise should start at ₹400 (₹1,400 due)!
  assert.equal(
    (
      await req(
        "/api/billing/generate",
        "POST",
        { period: "2027-01", overrideReason: "Test advance carry-forward" },
        chairTok,
      )
    ).status,
    201,
  );
  const billsRes = await (await req("/api/billing/bills", "GET", null, chairTok)).json();
  const jan102 = billsRes.bills.find((b) => b.flatId === "flat-102" && b.period === "2027-01");
  assert.equal(jan102.paidPaise, 40000);
  assert.equal(jan102.status, "part_paid");

  // Next import with owner102@okicici (confirmedCount=2!) should be suggested as HIGH!
  // Also test D10: UTR matches submitted payment with DIFFERENT amount -> flagged utr_amount_mismatch
  const subMismatch = await req(
    "/api/billing/payments",
    "POST",
    { amountPaise: 150000, method: "upi", utr: "666555444333" },
    resTok,
  );
  assert.equal(subMismatch.status, 201);

  const imp3 = await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "feb.csv",
      rows: [
        {
          txnDate: "2027-01-05",
          amountPaise: 140000,
          direction: "credit",
          narration: "UPI/888111222333/owner102@okicici/Jan",
          utr: "888111222333",
          payerKey: "owner102@okicici",
        },
        {
          txnDate: "2027-01-06",
          amountPaise: 180000,
          direction: "credit",
          narration: "UPI/666555444333/owner102@okicici/Mismatch",
          utr: "666555444333",
          payerKey: "owner102@okicici",
        },
      ],
    },
    treasTok,
  );
  assert.equal(imp3.status, 201);
  const q3 = await (await req("/api/billing/reconciliation/queue", "GET", null, treasTok)).json();
  const learnedTxn = q3.transactions.find((t) => t.utr === "888111222333");
  const mismatchTxn = q3.transactions.find((t) => t.utr === "666555444333");
  assert.equal(learnedTxn.matchConfidence, "high");
  assert.equal(learnedTxn.suggestedFlatId, "flat-102");
  // D10: UTR mismatch blocks weaker payer match!
  assert.equal(mismatchTxn.matchStatus, "unmatched");
  assert.equal(mismatchTxn.ignoreReason, "utr_amount_mismatch");

  // B6: Resident submits UTR AFTER import -> approve links that submitted payment instead of creating a second one!
  const imp4 = await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "late-utr.csv",
      rows: [
        {
          txnDate: "2026-12-15",
          amountPaise: 100000,
          direction: "credit",
          narration: "UPI/444333222111/late@okicici/Late",
          utr: "444333222111",
          payerKey: "late@okicici",
        },
      ],
    },
    treasTok,
  );
  assert.equal(imp4.status, 201);
  const lateSub = await req(
    "/api/billing/payments",
    "POST",
    { amountPaise: 100000, method: "upi", utr: "444333222111" },
    resTok,
  );
  assert.equal(lateSub.status, 201);
  const lateSubId = (await lateSub.json()).payment.id;
  const q4 = await (await req("/api/billing/reconciliation/queue", "GET", null, treasTok)).json();
  const lateTxn = q4.transactions.find((t) => t.utr === "444333222111");
  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${lateTxn.id}/approve`,
        "POST",
        { flatId: "flat-101" },
        chairTok,
      )
    ).status,
    200,
  );
  const linkedLate = sqlite.prepare("SELECT matched_payment_id FROM bank_transactions WHERE id = ?").get(lateTxn.id);
  assert.equal(linkedLate.matched_payment_id, lateSubId);

  // D12: Shared/multi-flat payer (map owner102@okicici to flat-101 as well) -> no single high auto-suggest
  sqlite
    .prepare(
      `INSERT INTO payer_mappings (id, society_id, payer_key, flat_id, confirmed_count, last_seen_at) VALUES (?, 'soc-a', 'owner102@okicici', 'flat-101', 3, ?)`,
    )
    .run("pm-shared", now);
  const imp5 = await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "shared.csv",
      rows: [
        {
          txnDate: "2027-01-08",
          amountPaise: 180000,
          direction: "credit",
          narration: "UPI/111222333999/owner102@okicici/Shared",
          utr: "111222333999",
          payerKey: "owner102@okicici",
        },
      ],
    },
    treasTok,
  );
  assert.equal(imp5.status, 201);
  const q5 = await (await req("/api/billing/reconciliation/queue", "GET", null, treasTok)).json();
  const sharedTxn = q5.transactions.find((t) => t.utr === "111222333999");
  assert.equal(sharedTxn.matchStatus, "unmatched");
  assert.deepEqual(JSON.parse(sharedTxn.candidateFlatsJson).sort(), ["flat-101", "flat-102"]);

  // A3: Two concurrent ₹1,000 payments on a fresh ₹1,800 bill -> paidPaise = 180000, advancePaise = 20000!
  sqlite.exec(`
    INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft, advance_paise) VALUES ('flat-conc', 'soc-a', '301', 3, '2BHK', 900, 0);
    INSERT INTO bills (id, society_id, flat_id, period, bill_no, total_paise, arrears_paise, interest_paise, paid_paise, due_date, status, created_by, created_at)
    VALUES ('bill-conc', 'soc-a', 'flat-conc', '2026-12', '2026-12-301', 180000, 0, 0, 0, '2026-12-31', 'issued', 'u-chair', '${now}');
  `);
  const cPay1 = await req(
    "/api/billing/payments",
    "POST",
    { flatId: "flat-conc", billId: "bill-conc", amountPaise: 100000, method: "upi", utr: "900000000001" },
    chairTok,
  );
  const cPay2 = await req(
    "/api/billing/payments",
    "POST",
    { flatId: "flat-conc", billId: "bill-conc", amountPaise: 100000, method: "upi", utr: "900000000002" },
    chairTok,
  );
  const cId1 = (await cPay1.json()).payment.id;
  const cId2 = (await cPay2.json()).payment.id;
  await Promise.all([
    req(`/api/billing/payments/${cId1}/verify`, "POST", { action: "verify" }, treasTok),
    req(`/api/billing/payments/${cId2}/verify`, "POST", { action: "verify" }, treasTok),
  ]);
  const concBill = sqlite.prepare("SELECT paid_paise, status FROM bills WHERE id = 'bill-conc'").get();
  const concFlat = sqlite.prepare("SELECT advance_paise FROM flats WHERE id = 'flat-conc'").get();
  assert.equal(concBill.paid_paise, 180000);
  assert.equal(concBill.status, "paid");
  assert.equal(concFlat.advance_paise, 20000);

  // Failure-injection after allocation: trigger aborts audit_log insert at end of db.batch -> ZERO money moved, retry succeeds
  sqlite.exec(`
    INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft, advance_paise) VALUES ('flat-fail', 'soc-a', '302', 3, '2BHK', 900, 0);
    INSERT INTO bills (id, society_id, flat_id, period, bill_no, total_paise, arrears_paise, interest_paise, paid_paise, due_date, status, created_by, created_at)
    VALUES ('bill-fail', 'soc-a', 'flat-fail', '2026-12', '2026-12-302', 180000, 0, 0, 0, '2026-12-31', 'issued', 'u-chair', '${now}');
  `);
  const impFail = await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "fail-inject.csv",
      rows: [
        {
          txnDate: "2026-12-20",
          amountPaise: 200000,
          direction: "credit",
          narration: "UPI/911111111111/fail@okicici/Test",
          utr: "911111111111",
          payerKey: "fail@okicici",
        },
      ],
    },
    treasTok,
  );
  assert.equal(impFail.status, 201);
  const qFail = await (await req("/api/billing/reconciliation/queue", "GET", null, treasTok)).json();
  const failTxn = qFail.transactions.find((t) => t.utr === "911111111111");

  sqlite.exec(`
    CREATE TRIGGER fail_after_alloc AFTER INSERT ON audit_log
    WHEN NEW.action = 'reconciliation.approve'
    BEGIN
      SELECT RAISE(ABORT, 'injected_failure_after_alloc');
    END;
  `);
  const failedApp = await req(
    `/api/billing/reconciliation/transactions/${failTxn.id}/approve`,
    "POST",
    { flatId: "flat-fail" },
    chairTok,
  );
  assert.notEqual(failedApp.status, 200);
  // Zero money moved: bill unpaid, advance 0, txn unmatched, payment not created
  assert.equal(sqlite.prepare("SELECT paid_paise FROM bills WHERE id = 'bill-fail'").get().paid_paise, 0);
  assert.equal(sqlite.prepare("SELECT advance_paise FROM flats WHERE id = 'flat-fail'").get().advance_paise, 0);
  assert.equal(sqlite.prepare("SELECT match_status FROM bank_transactions WHERE id = ?").get(failTxn.id).match_status, "unmatched");
  assert.equal(sqlite.prepare("SELECT count(*) AS c FROM payments WHERE utr = '911111111111'").get().c, 0);

  sqlite.exec("DROP TRIGGER fail_after_alloc;");
  const retryApp = await req(
    `/api/billing/reconciliation/transactions/${failTxn.id}/approve`,
    "POST",
    { flatId: "flat-fail" },
    chairTok,
  );
  assert.equal(retryApp.status, 200);
  assert.equal(sqlite.prepare("SELECT paid_paise FROM bills WHERE id = 'bill-fail'").get().paid_paise, 180000);
  assert.equal(sqlite.prepare("SELECT advance_paise FROM flats WHERE id = 'flat-fail'").get().advance_paise, 20000);

  // Concurrent rollback + approve race: exactly one wins (200), loser 409, matched evidence never deleted
  const impRace = await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "race.csv",
      rows: [
        {
          txnDate: "2026-12-21",
          amountPaise: 50000,
          direction: "credit",
          narration: "UPI/922222222222/race@okicici/Test",
          utr: "922222222222",
          payerKey: "race@okicici",
        },
      ],
    },
    treasTok,
  );
  assert.equal(impRace.status, 201);
  const impRaceId = (await impRace.json()).import.id;
  const qRace = await (await req("/api/billing/reconciliation/queue", "GET", null, treasTok)).json();
  const raceTxn = qRace.transactions.find((t) => t.utr === "922222222222");
  const [rbWin, appWin] = await Promise.all([
    req(`/api/billing/reconciliation/imports/${impRaceId}/rollback`, "POST", {}, treasTok),
    req(`/api/billing/reconciliation/transactions/${raceTxn.id}/approve`, "POST", { flatId: "flat-fail" }, chairTok),
  ]);
  assert.notEqual(rbWin.status === 200, appWin.status === 200);
  const impRaceRow = sqlite.prepare("SELECT status, rows_matched FROM bank_imports WHERE id = ?").get(impRaceId);
  if (appWin.status === 200) {
    assert.equal(rbWin.status, 409);
    assert.equal(impRaceRow.status, "applied");
    assert.equal(impRaceRow.rows_matched, 1);
    assert.equal(sqlite.prepare("SELECT match_status FROM bank_transactions WHERE id = ?").get(raceTxn.id).match_status, "matched");
  } else {
    assert.ok(appWin.status === 404 || appWin.status === 409);
    assert.equal(impRaceRow.status, "rolled_back");
    assert.equal(impRaceRow.rows_matched, 0);
  }

  // Bank-date attribution: Dec bank credit (2026-12-28) approved in Jan (verifiedAt = 2027-01-05)
  // must count in 2026-12 bank balance and NOT inflate 2027-01 bank balance.
  const decBeforeMc = await (await req("/api/billing/month-close?period=2026-12", "GET", null, chairTok)).json();
  const janBeforeMc = await (await req("/api/billing/month-close?period=2027-01", "GET", null, chairTok)).json();
  const decBankBefore = decBeforeMc.livePreview.totals.bankBalancePaise;
  const janBankBefore = janBeforeMc.livePreview.totals.bankBalancePaise;

  const impDecLate = await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "dec-late.csv",
      rows: [
        {
          txnDate: "2026-12-28",
          amountPaise: 50000,
          direction: "credit",
          narration: "UPI/933333333333/late-dec@okicici/Test",
          utr: "933333333333",
          payerKey: "late-dec@okicici",
        },
      ],
    },
    treasTok,
  );
  assert.equal(impDecLate.status, 201);
  const qDecLate = await (await req("/api/billing/reconciliation/queue", "GET", null, treasTok)).json();
  const decLateTxn = qDecLate.transactions.find((t) => t.utr === "933333333333");
  const decLateApp = await req(
    `/api/billing/reconciliation/transactions/${decLateTxn.id}/approve`,
    "POST",
    { flatId: "flat-fail" },
    chairTok,
  );
  assert.equal(decLateApp.status, 200);
  const decLatePayId = (await decLateApp.json()).paymentId;
  // Simulate approval occurring in January 2027
  sqlite.prepare("UPDATE payments SET verified_at = '2027-01-05T10:00:00.000Z' WHERE id = ?").run(decLatePayId);

  const decAfterMc = await (await req("/api/billing/month-close?period=2026-12", "GET", null, chairTok)).json();
  const janAfterMc = await (await req("/api/billing/month-close?period=2027-01", "GET", null, chairTok)).json();
  assert.equal(decAfterMc.livePreview.totals.bankBalancePaise, decBankBefore + 50000);
  // Since 2026-12 is not closed yet, 2027-01 livePreview only adds 2027-01 inflows (unchanged by 2026-12 bank credit!)
  assert.equal(janAfterMc.livePreview.totals.bankBalancePaise, janBankBefore);

  // Debit & Expense matching: expense debit match, bank_charge, interest, and other
  const bankExpRes = await req(
    "/api/expenses",
    "POST",
    {
      title: "Lift AMC Bank",
      category: "maintenance",
      amountPaise: 75000,
      expenseDate: "2026-12-22",
      paymentMode: "bank",
    },
    treasTok,
  );
  assert.equal(bankExpRes.status, 201);
  const bankExpId = (await bankExpRes.json()).expense.id;
  assert.equal(
    (await req(`/api/expenses/${bankExpId}/review`, "POST", { action: "approve" }, chairTok)).status,
    200,
  );

  const impDebit = await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "debits.csv",
      rows: [
        { txnDate: "2026-12-22", amountPaise: 75000, direction: "debit", narration: "NEFT LIFT AMC" },
        { txnDate: "2026-12-23", amountPaise: 2500, direction: "debit", narration: "SMS BANK CHARGE" },
        { txnDate: "2026-12-24", amountPaise: 1500, direction: "debit", narration: "DEBIT INTEREST" },
      ],
    },
    treasTok,
  );
  assert.equal(impDebit.status, 201);
  const qDeb = await (await req("/api/billing/reconciliation/queue", "GET", null, treasTok)).json();
  const dExp = qDeb.debitTransactions.find((d) => d.narration.includes("NEFT LIFT AMC"));
  const dChg = qDeb.debitTransactions.find((d) => d.narration.includes("SMS BANK CHARGE"));
  const dInt = qDeb.debitTransactions.find((d) => d.narration.includes("DEBIT INTEREST"));
  assert.equal(dExp.matchStatus, "unmatched");

  // Maker-checker: importer (treasTok) cannot confirm debit when chairTok exists -> 403
  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${dExp.id}/match-debit`,
        "POST",
        { expenseId: bankExpId },
        treasTok,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${dExp.id}/match-debit`,
        "POST",
        { expenseId: bankExpId },
        chairTok,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${dChg.id}/match-debit`,
        "POST",
        { category: "bank_charge" },
        chairTok,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${dInt.id}/match-debit`,
        "POST",
        { category: "interest" },
        chairTok,
      )
    ).status,
    200,
  );

  // Snapshot Dec bank balance must reflect -75000 - 2500 - 1500 = -79000!
  const decAfterDebits = await (await req("/api/billing/month-close?period=2026-12", "GET", null, chairTok)).json();
  assert.equal(
    decAfterDebits.livePreview.totals.bankBalancePaise,
    decAfterMc.livePreview.totals.bankBalancePaise - 79000,
  );

  // Reversal unwinds reconciliation:
  // 1) Approve bank credit for wrong flat (flat-fail), then reverse it (maker-checker: chairTok approved -> treasTok reverses)
  // 2) Confirm bank_transactions returns to unmatched, payer_mappings count decreases/removed, UTR freed
  // 3) Re-match corrected payment exactly once (second approve -> 409)
  const impUnwind = await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "unwind.csv",
      rows: [
        {
          txnDate: "2026-12-26",
          amountPaise: 50000,
          direction: "credit",
          narration: "UPI/944444444444/unwind@okicici/Test",
          utr: "944444444444",
          payerKey: "unwind@okicici",
        },
      ],
    },
    treasTok,
  );
  assert.equal(impUnwind.status, 201);
  const qUnw = await (await req("/api/billing/reconciliation/queue", "GET", null, treasTok)).json();
  const unwTxn = qUnw.transactions.find((t) => t.utr === "944444444444");
  const unwApp = await req(
    `/api/billing/reconciliation/transactions/${unwTxn.id}/approve`,
    "POST",
    { flatId: "flat-fail" },
    chairTok,
  );
  assert.equal(unwApp.status, 200);
  const unwPayId = (await unwApp.json()).paymentId;
  assert.equal(
    sqlite.prepare("SELECT confirmed_count FROM payer_mappings WHERE payer_key = 'unwind@okicici' AND flat_id = 'flat-fail'").get().confirmed_count,
    1,
  );

  // Maker-checker: chairTok who verified cannot reverse -> 403; treasTok reverses -> 200
  assert.equal(
    (await req(`/api/billing/payments/${unwPayId}/reverse`, "POST", { reason: "Wrong flat" }, chairTok)).status,
    403,
  );
  const revUnw = await req(`/api/billing/payments/${unwPayId}/reverse`, "POST", { reason: "Wrong flat" }, treasTok);
  assert.equal(revUnw.status, 200);
  assert.equal(sqlite.prepare("SELECT match_status, matched_payment_id FROM bank_transactions WHERE id = ?").get(unwTxn.id).match_status, "unmatched");
  assert.equal(sqlite.prepare("SELECT count(*) AS c FROM payer_mappings WHERE payer_key = 'unwind@okicici' AND flat_id = 'flat-fail'").get().c, 0);

  // Re-match corrected payment for flat-conc once; second attempt -> 409
  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${unwTxn.id}/approve`,
        "POST",
        { flatId: "flat-conc" },
        chairTok,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${unwTxn.id}/approve`,
        "POST",
        { flatId: "flat-conc" },
        chairTok,
      )
    ).status,
    409,
  );

  // Queue > 100 rows pagination test
  const bulkRows = Array.from({ length: 105 }, (_, i) => ({
    txnDate: "2027-01-15",
    amountPaise: 1000 + i,
    direction: "credit",
    narration: `BULK ROW ${i + 1}`,
  }));
  assert.equal(
    (
      await req(
        "/api/billing/reconciliation/import",
        "POST",
        { fileName: "bulk105.csv", rows: bulkRows },
        treasTok,
      )
    ).status,
    201,
  );
  const qPage1 = await (await req("/api/billing/reconciliation/queue?page=1&limit=50&status=unmatched", "GET", null, treasTok)).json();
  const qPage3 = await (await req("/api/billing/reconciliation/queue?page=3&limit=50&status=unmatched", "GET", null, treasTok)).json();
  assert.equal(qPage1.transactions.length, 50);
  assert.ok(qPage1.pagination.total >= 105);
  assert.ok(qPage1.pagination.totalPages >= 3);
  assert.ok(qPage3.transactions.length > 0);

  // Task 12 tests:
  // 1) Preview rejects full rows (400), accepts hashes only
  assert.equal(
    (
      await req(
        "/api/billing/reconciliation/preview",
        "POST",
        { rows: [{ txnDate: "2027-01-16", amountPaise: 1000, direction: "credit", narration: "Leak" }] },
        treasTok,
      )
    ).status,
    400,
  );

  // 2) Server extracts payerKey from narration (ignores client fake payerKey)
  const impPayer = await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "payer-extract.csv",
      rows: [
        {
          txnDate: "2027-01-17",
          amountPaise: 1000,
          direction: "credit",
          narration: "UPI/955555555555/realpayer@oksbi/Maint",
          utr: "955555555555",
          payerKey: "spoofed@okicici",
        },
      ],
    },
    treasTok,
  );
  assert.equal(impPayer.status, 201);
  const qPayer = await (await req("/api/billing/reconciliation/queue?page=1&limit=20", "GET", null, treasTok)).json();
  const payerRow = qPayer.transactions.find((t) => t.utr === "955555555555");
  assert.equal(payerRow.payerKey, "realpayer@oksbi");

  // Mixed hashes+rows payload rejected by preview (400)
  assert.equal(
    (
      await req(
        "/api/billing/reconciliation/preview",
        "POST",
        {
          hashes: ["abc"],
          rows: [{ txnDate: "2027-01-16", amountPaise: 1000, direction: "credit", narration: "Leak" }],
        },
        treasTok,
      )
    ).status,
    400,
  );

  // Debit double-match 409 + unmatch-debit frees expense
  const dblExpRes = await req(
    "/api/expenses",
    "POST",
    { title: "Double Match Test", category: "repairs", amountPaise: 44000, expenseDate: "2026-12-27", paymentMode: "bank" },
    treasTok,
  );
  const dblExpId = (await dblExpRes.json()).expense.id;
  await req(`/api/expenses/${dblExpId}/review`, "POST", { action: "approve" }, chairTok);
  await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "dbl-debit.csv",
      rows: [
        { txnDate: "2026-12-27", amountPaise: 44000, direction: "debit", narration: "NEFT DBL 1" },
        { txnDate: "2026-12-28", amountPaise: 44000, direction: "debit", narration: "NEFT DBL 2" },
      ],
    },
    treasTok,
  );
  const qDbl = await (await req("/api/billing/reconciliation/queue?status=unmatched", "GET", null, treasTok)).json();
  const dd1 = qDbl.debitTransactions.find((d) => d.narration.includes("NEFT DBL 1"));
  const dd2 = qDbl.debitTransactions.find((d) => d.narration.includes("NEFT DBL 2"));
  assert.equal(
    (await req(`/api/billing/reconciliation/transactions/${dd1.id}/match-debit`, "POST", { expenseId: dblExpId }, chairTok)).status,
    200,
  );
  assert.equal(
    (await req(`/api/billing/reconciliation/transactions/${dd2.id}/match-debit`, "POST", { expenseId: dblExpId }, chairTok)).status,
    409,
  );
  // Maker-checker: chairTok who matched cannot unmatch -> 403; treasTok unmatches -> 200
  assert.equal(
    (await req(`/api/billing/reconciliation/transactions/${dd1.id}/unmatch-debit`, "POST", {}, chairTok)).status,
    403,
  );
  assert.equal(
    (await req(`/api/billing/reconciliation/transactions/${dd1.id}/unmatch-debit`, "POST", {}, treasTok)).status,
    200,
  );
  // Expense is now free again!
  assert.equal(
    (await req(`/api/billing/reconciliation/transactions/${dd2.id}/match-debit`, "POST", { expenseId: dblExpId }, chairTok)).status,
    200,
  );

  // Batch 1 #7: Unmatching user expense reverted status='approved' and paid_at=NULL before dd2 re-matched;
  // check bank_charge (#6) auto-expense links matched_expense_id and unmatch DELETES it (no duplicates on re-match)
  await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "chg-unmatch.csv",
      rows: [{ txnDate: "2026-12-29", amountPaise: 3300, direction: "debit", narration: "NEFT SMS FEE UNMATCH" }],
    },
    treasTok,
  );
  const qChg = await (await req("/api/billing/reconciliation/queue?status=unmatched", "GET", null, treasTok)).json();
  const chgTxn = qChg.debitTransactions.find((d) => d.narration.includes("NEFT SMS FEE UNMATCH"));
  assert.equal(
    (await req(`/api/billing/reconciliation/transactions/${chgTxn.id}/match-debit`, "POST", { category: "bank_charge" }, chairTok)).status,
    200,
  );
  const firstAutoExpId = sqlite.prepare("SELECT matched_expense_id FROM bank_transactions WHERE id = ?").get(chgTxn.id).matched_expense_id;
  assert.ok(firstAutoExpId);
  assert.equal(
    (await req(`/api/billing/reconciliation/transactions/${chgTxn.id}/unmatch-debit`, "POST", {}, treasTok)).status,
    200,
  );
  assert.equal(sqlite.prepare("SELECT count(*) AS c FROM expenses WHERE id = ?").get(firstAutoExpId).c, 0);
  // Re-match bank_charge -> only 1 expense exists for that narration/amount
  assert.equal(
    (await req(`/api/billing/reconciliation/transactions/${chgTxn.id}/match-debit`, "POST", { category: "bank_charge" }, chairTok)).status,
    200,
  );
  assert.equal(
    sqlite.prepare("SELECT count(*) AS c FROM expenses WHERE note = 'NEFT SMS FEE UNMATCH'").get().c,
    1,
  );
  // Verify #7 directly: unmatching dd2 reverts dblExpId back to status='approved', paid_at=NULL
  assert.equal(
    (await req(`/api/billing/reconciliation/transactions/${dd2.id}/unmatch-debit`, "POST", {}, treasTok)).status,
    200,
  );
  const dblExpAfterUnmatch = sqlite.prepare("SELECT status, paid_at FROM expenses WHERE id = ?").get(dblExpId);
  assert.equal(dblExpAfterUnmatch.status, "approved");
  assert.equal(dblExpAfterUnmatch.paid_at, null);

  // Receipt snapshot test: recon-created payment spanning 2 bills on flat with both owner and tenant
  // verifies actual method, utr, date (bankTxnDate), multi-bill items, and ownerName = owner (not tenant)
  sqlite.exec(`
    INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft, advance_paise) VALUES ('flat-rcpt', 'soc-a', '401', 4, '2BHK', 900, 0);
    INSERT INTO users (id, mobile, name, password_hash, created_at) VALUES
      ('u-rcpt-owner', '9700000001', 'Actual Owner', 'hash', '${now}'),
      ('u-rcpt-tenant', '9700000002', 'Flat Tenant', 'hash', '${now}');
    INSERT INTO society_members (id, society_id, user_id, flat_id, role, is_primary, valid_from) VALUES
      ('m-rcpt-tenant', 'soc-a', 'u-rcpt-tenant', 'flat-rcpt', 'tenant', 0, '${now}'),
      ('m-rcpt-owner', 'soc-a', 'u-rcpt-owner', 'flat-rcpt', 'owner', 1, '${now}');
    INSERT INTO bills (id, society_id, flat_id, period, bill_no, total_paise, arrears_paise, interest_paise, paid_paise, due_date, status, created_by, created_at) VALUES
      ('bill-rcpt-1', 'soc-a', 'flat-rcpt', '2026-11', '2026-11-401', 100000, 0, 0, 0, '2026-11-30', 'issued', 'u-chair', '${now}'),
      ('bill-rcpt-2', 'soc-a', 'flat-rcpt', '2026-12', '2026-12-401', 120000, 0, 0, 0, '2026-12-31', 'issued', 'u-chair', '${now}');
    INSERT INTO bill_items (id, society_id, bill_id, description, amount_paise) VALUES
      ('bi-rcpt-1', 'soc-a', 'bill-rcpt-1', 'Nov Maintenance', 100000),
      ('bi-rcpt-2', 'soc-a', 'bill-rcpt-2', 'Dec Maintenance', 120000);
  `);
  const impRcpt = await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "rcpt-snap.csv",
      rows: [
        {
          txnDate: "2026-12-18",
          amountPaise: 220000,
          direction: "credit",
          narration: "UPI/966666666666/rcpt401@okicici/Maint",
          utr: "966666666666",
        },
      ],
    },
    treasTok,
  );
  assert.equal(impRcpt.status, 201);
  const impRcptId = (await impRcpt.json()).import.id;
  const qRcpt = await (
    await req(`/api/billing/reconciliation/queue?importId=${impRcptId}&page=1&limit=20`, "GET", null, treasTok)
  ).json();
  assert.ok(qRcpt.debitPagination);
  assert.equal(typeof qRcpt.debitPagination.totalPages, "number");
  const rcptTxn = qRcpt.transactions.find((t) => t.utr === "966666666666");
  const rcptApp = await req(
    `/api/billing/reconciliation/transactions/${rcptTxn.id}/approve`,
    "POST",
    { flatId: "flat-rcpt" },
    chairTok,
  );
  assert.equal(rcptApp.status, 200);
  const rcptPayId = (await rcptApp.json()).paymentId;
  const rcptRes = await (await req(`/api/billing/payments/${rcptPayId}/receipt`, "GET", null, chairTok)).json();
  const snap = rcptRes.receipt;
  assert.equal(snap.utr, "966666666666");
  assert.equal(snap.date, "2026-12-18");
  assert.equal(snap.ownerName, "Actual Owner");
  assert.ok(snap.method);
  assert.equal(snap.items.length, 2);
  assert.ok(snap.items.some((it) => it.description.includes("[2026-11]")));
  assert.ok(snap.items.some((it) => it.description.includes("[2026-12]")));

  // Batch 2 #15: Multi-month receipt where Dec carries Nov unpaid arrears does NOT double-count arrears
  sqlite.exec(`
    INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft, advance_paise) VALUES ('flat-mm', 'soc-a', '402', 4, '2BHK', 900, 0);
    INSERT INTO bills (id, society_id, flat_id, period, bill_no, total_paise, arrears_paise, interest_paise, paid_paise, due_date, status, created_by, created_at) VALUES
      ('bill-mm-1', 'soc-a', 'flat-mm', '2026-11', '2026-11-402', 100000, 0, 0, 0, '2026-11-30', 'issued', 'u-chair', '${now}'),
      ('bill-mm-2', 'soc-a', 'flat-mm', '2026-12', '2026-12-402', 120000, 100000, 0, 0, '2026-12-31', 'issued', 'u-chair', '${now}');
    INSERT INTO bill_items (id, society_id, bill_id, description, amount_paise) VALUES
      ('bi-mm-1', 'soc-a', 'bill-mm-1', 'Maintenance', 100000),
      ('bi-mm-2', 'soc-a', 'bill-mm-2', 'Maintenance', 120000),
      ('bi-mm-3', 'soc-a', 'bill-mm-2', 'Previous Arrears', 100000);
  `);
  const impMm = await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "mm-rcpt.csv",
      rows: [{ txnDate: "2026-12-19", amountPaise: 150000, direction: "credit", narration: "UPI/977777777777/mm402@okicici/Maint", utr: "977777777777" }],
    },
    treasTok,
  );
  const impMmId = (await impMm.json()).import.id;
  const qMm = await (await req(`/api/billing/reconciliation/queue?importId=${impMmId}`, "GET", null, treasTok)).json();
  const mmTxn = qMm.transactions.find((t) => t.utr === "977777777777");
  const mmApp = await req(`/api/billing/reconciliation/transactions/${mmTxn.id}/approve`, "POST", { flatId: "flat-mm" }, chairTok);
  assert.equal(mmApp.status, 200);
  const mmPayId = (await mmApp.json()).paymentId;
  const mmSnap = (await (await req(`/api/billing/payments/${mmPayId}/receipt`, "GET", null, chairTok)).json()).receipt;
  assert.equal(mmSnap.billTotalPaise, 220000);
  assert.equal(
    mmSnap.items.reduce((sum, it) => sum + it.amountPaise, 0),
    mmSnap.billTotalPaise,
    "receipt items sum must equal bill total (no Previous Arrears double-count)",
  );
  assert.equal(mmSnap.billPaidPaise, 150000);
  assert.equal(mmSnap.balanceRemainingPaise, 70000);

  // Batch 2 #25: Credit status filter (?status=suggested) does NOT hide unmatched debits
  await req(
    "/api/billing/reconciliation/import",
    "POST",
    { fileName: "deb-vis.csv", rows: [{ txnDate: "2026-12-30", amountPaise: 1100, direction: "debit", narration: "UNMATCHED DEBIT VIS" }] },
    treasTok,
  );
  const qCredSug = await (await req("/api/billing/reconciliation/queue?status=suggested&limit=50", "GET", null, treasTok)).json();
  assert.ok(qCredSug.debitTransactions.some((d) => d.narration === "UNMATCHED DEBIT VIS"));

  // Batch 2 #26: Legacy receipt fallback (receipt_snapshot_json = NULL) returns owner name, NOT tenant
  sqlite.prepare("UPDATE payments SET receipt_snapshot_json = NULL WHERE id = ?").run(rcptPayId);
  const legacyRcpt = (await (await req(`/api/billing/payments/${rcptPayId}/receipt`, "GET", null, chairTok)).json()).receipt;
  assert.equal(legacyRcpt.legacy, true);
  assert.equal(legacyRcpt.ownerName, "Actual Owner");

  // Batch 2 #20: GET /expenses returns society-wide summary independent of page limit
  const expSummaryRes = await (await req("/api/expenses?page=1&limit=1", "GET", null, treasTok)).json();
  assert.ok(expSummaryRes.summary);
  assert.equal(typeof expSummaryRes.summary.pendingCount, "number");
  assert.equal(typeof expSummaryRes.summary.approvedTotalPaise, "number");
  assert.equal(typeof expSummaryRes.summary.paidTotalPaise, "number");


  // Must-fix: pre-paid expense matched to debit, unmatch restores paid + original paidAt
  const prePaidExpRes = await req(
    "/api/expenses",
    "POST",
    { title: "Prepaid Vendor", category: "repairs", amountPaise: 51000, expenseDate: "2026-12-20", paymentMode: "bank" },
    treasTok,
  );
  const prePaidExpId = (await prePaidExpRes.json()).expense.id;
  await req(`/api/expenses/${prePaidExpId}/review`, "POST", { action: "approve" }, chairTok);
  sqlite.prepare("UPDATE expenses SET status = 'paid', paid_at = '2026-12-20T09:30:00.000Z' WHERE id = ?").run(prePaidExpId);
  await req(
    "/api/billing/reconciliation/import",
    "POST",
    { fileName: "prepaid.csv", rows: [{ txnDate: "2026-12-21", amountPaise: 51000, direction: "debit", narration: "NEFT PREPAID VENDOR" }] },
    treasTok,
  );
  const qPre = await (await req("/api/billing/reconciliation/queue?status=unmatched", "GET", null, treasTok)).json();
  const preTxn = qPre.debitTransactions.find((d) => d.narration.includes("NEFT PREPAID VENDOR"));
  assert.equal(
    (await req(`/api/billing/reconciliation/transactions/${preTxn.id}/match-debit`, "POST", { expenseId: prePaidExpId }, chairTok)).status,
    200,
  );
  assert.equal(
    (await req(`/api/billing/reconciliation/transactions/${preTxn.id}/unmatch-debit`, "POST", {}, treasTok)).status,
    200,
  );
  const prePaidAfter = sqlite.prepare("SELECT status, paid_at FROM expenses WHERE id = ?").get(prePaidExpId);
  assert.equal(prePaidAfter.status, "paid");
  assert.equal(prePaidAfter.paid_at, "2026-12-20T09:30:00.000Z");

  // Must-fix: legacy bank-charge row with ambiguous fingerprint -> unmatch 409, force unmatches
  sqlite.exec(`
    INSERT INTO bank_imports (id, society_id, file_name, period_from, period_to, rows_total, rows_new, rows_duplicate, rows_matched, status, uploaded_by, created_at)
    VALUES ('imp-legacy-chg', 'soc-a', 'legacy.csv', '2026-12-01', '2026-12-31', 1, 1, 0, 1, 'applied', 'u-treas', '${now}');
    INSERT INTO bank_transactions (id, society_id, import_id, line_hash, txn_date, amount_paise, direction, narration, match_status, match_confidence, ignore_reason, matched_by, matched_at, created_at)
    VALUES ('btxn-legacy-chg', 'soc-a', 'imp-legacy-chg', 'hash-legacy-chg', '2026-12-26', 9900, 'debit', 'LEGACY SMS CHARGE', 'matched', 'none', 'bank_charge', 'u-chair', '${now}', '${now}');
    INSERT INTO expenses (id, society_id, category, title, amount_paise, expense_date, payment_mode, status, note, proposed_by, approved_by, approved_at, paid_at, created_at) VALUES
      ('exp-legacy-1', 'soc-a', 'bank_charges', 'Bank Charges (2026-12-26)', 9900, '2026-12-26', 'bank', 'paid', 'LEGACY SMS CHARGE', 'u-treas', 'u-chair', '${now}', '2026-12-26T00:00:00.000Z', '${now}'),
      ('exp-legacy-2', 'soc-a', 'bank_charges', 'Bank Charges (2026-12-26)', 9900, '2026-12-26', 'bank', 'paid', 'LEGACY SMS CHARGE', 'u-treas', 'u-chair', '${now}', '2026-12-26T00:00:00.000Z', '${now}');
  `);
  assert.equal(
    (await req("/api/billing/reconciliation/transactions/btxn-legacy-chg/unmatch-debit", "POST", {}, treasTok)).status,
    409,
  );
  assert.equal(
    (await req("/api/billing/reconciliation/transactions/btxn-legacy-chg/unmatch-debit", "POST", { force: true }, treasTok)).status,
    200,
  );
  assert.equal(
    sqlite.prepare("SELECT count(*) AS c FROM expenses WHERE id IN ('exp-legacy-1','exp-legacy-2')").get().c,
    2,
    "force unmatch must not guess-delete ambiguous legacy expenses",
  );

  // Cron handler smoke test: no FK error, no duplicate skip spam
  const { runScheduledBilling, periodRange } = await import(`file://${outFile.replace(/\\/g, "/")}`);
  assert.deepEqual(periodRange("2026-09", "2027-02"), ["2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02"]);
  assert.equal(periodRange("2025-01", "2027-02", 12).length, 12);
  await runScheduledBilling(env, "2027-02-01");
  await runScheduledBilling(env, "2027-02-02");
  const skipLogs = sqlite
    .prepare("SELECT count(*) AS c FROM audit_log WHERE society_id = 'soc-a' AND action = 'billing.cron_skip' AND entity_id = '2027-02'")
    .get().c;
  assert.ok(skipLogs <= 1);

  // Reconciliation: F101 narration, "jan 101", and bare HDFC alphanumeric ID exact-match
  sqlite.exec(`
    INSERT INTO bills (id, society_id, flat_id, period, bill_no, total_paise, arrears_paise, interest_paise, paid_paise, advance_applied_paise, due_date, status, created_by, created_at)
    VALUES ('bill-f101-match', 'soc-a', 'flat-101', '2027-04', '2027-04-101', 250000, 0, 0, 0, 0, '2027-04-30', 'issued', 'u-treas', '${now}');
    INSERT INTO bills (id, society_id, flat_id, period, bill_no, total_paise, arrears_paise, interest_paise, paid_paise, advance_applied_paise, due_date, status, created_by, created_at)
    VALUES ('bill-hdfc-201', 'soc-a', 'flat-201', '2027-04', '2027-04-201', 270000, 0, 0, 0, 0, '2027-04-30', 'issued', 'u-treas', '${now}');
  `);
  const subHdfc = await req(
    "/api/billing/payments",
    "POST",
    { flatId: "flat-201", amountPaise: 270000, method: "bank", utr: "HDFC000987654321" },
    treasTok,
  );
  assert.equal(subHdfc.status, 201);
  const impNar = await req(
    "/api/billing/reconciliation/import",
    "POST",
    {
      fileName: "narration-refs.csv",
      rows: [
        { txnDate: "2027-04-05", amountPaise: 150000, direction: "credit", narration: "F101 maintenance" },
        { txnDate: "2027-04-06", amountPaise: 120000, direction: "credit", narration: "jan 101" },
        { txnDate: "2027-04-07", amountPaise: 270000, direction: "credit", narration: "TRANSFER HDFC000987654321 FROM RESIDENT" },
      ],
    },
    treasTok,
  );
  assert.equal(impNar.status, 201);
  const qNar = await (await req("/api/billing/reconciliation/queue?status=suggested&limit=50", "GET", null, treasTok)).json();
  const f101Row = qNar.transactions.find((t) => t.narration === "F101 maintenance");
  const jan101Row = qNar.transactions.find((t) => t.narration === "jan 101");
  const hdfcRow = qNar.transactions.find((t) => t.narration.includes("HDFC000987654321"));
  assert.equal(f101Row?.suggestedFlatId, "flat-101");
  assert.equal(jan101Row?.suggestedFlatId, "flat-101");
  assert.equal(hdfcRow?.matchConfidence, "exact");
  assert.equal(hdfcRow?.suggestedFlatId, "flat-201");

  try {
    unlinkSync(outFile);
  } catch {
    // ignore cleanup error
  }
});
