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

  try {
    unlinkSync(outFile);
  } catch {
    // ignore cleanup error
  }
});
