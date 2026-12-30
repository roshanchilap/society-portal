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

  // Check queue matching
  const qData = await (await req("/api/billing/reconciliation/queue", "GET", null, treasTok)).json();
  const exactTxn = qData.transactions.find((t) => t.lineHash === "hash-1");
  const unknownTxn = qData.transactions.find((t) => t.lineHash === "hash-2");
  const treasTxn = qData.transactions.find((t) => t.lineHash === "hash-3");
  const dupTxn = qData.transactions.find((t) => t.lineHash === "hash-4");

  assert.equal(exactTxn.matchConfidence, "exact");
  assert.equal(exactTxn.suggestedFlatId, "flat-101");
  // Unknown payer with same ₹1,800 is NOT auto-suggested!
  assert.equal(unknownTxn.matchStatus, "unmatched");
  assert.equal(unknownTxn.matchConfidence, "none");

  // Bulk approve exact match -> Flat 101 bill paid + receipt issued
  const bulkRes = await req(
    "/api/billing/reconciliation/bulk-approve",
    "POST",
    { transactionIds: [exactTxn.id] },
    treasTok,
  );
  assert.equal(bulkRes.status, 200);
  assert.equal((await bulkRes.json()).approvedCount, 1);

  // Duplicate UTR cannot verify a second payment
  const dupApprove = await req(
    `/api/billing/reconciliation/transactions/${dupTxn.id}/approve`,
    "POST",
    { flatId: "flat-102" },
    treasTok,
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

  // Manual assign unknownTxn (₹1,800) to flat-102 -> learns payer_mapping!
  // First test partial payment (₹1,000) + overpayment (₹1,200) -> ₹800 paid + ₹400 advance!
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
          narration: "UPI/777111222333/owner102@okicici/Part",
          utr: "777111222333",
          payerKey: "owner102@okicici",
          lineHash: "hash-part",
        },
        {
          txnDate: "2026-12-11",
          amountPaise: 120000,
          direction: "credit",
          narration: "UPI/777111222444/owner102@okicici/Rest",
          utr: "777111222444",
          payerKey: "owner102@okicici",
          lineHash: "hash-over",
        },
      ],
    },
    treasTok,
  );
  assert.equal(imp2.status, 201);
  const q2 = await (await req("/api/billing/reconciliation/queue", "GET", null, treasTok)).json();
  const partTxn = q2.transactions.find((t) => t.lineHash === "hash-part");
  const overTxn = q2.transactions.find((t) => t.lineHash === "hash-over");

  // Approve ₹1,000 for flat-102 -> bill becomes part_paid (₹1,000 / ₹1,800) + learns owner102@okicici
  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${partTxn.id}/approve`,
        "POST",
        { flatId: "flat-102" },
        treasTok,
      )
    ).status,
    200,
  );
  // Approve ₹1,200 for flat-102 -> remaining ₹800 pays off bill, ₹400 stored as advance_paise!
  assert.equal(
    (
      await req(
        `/api/billing/reconciliation/transactions/${overTxn.id}/approve`,
        "POST",
        { flatId: "flat-102" },
        treasTok,
      )
    ).status,
    200,
  );

  // Next import with owner102@okicici should be suggested as HIGH!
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
          lineHash: "hash-learned",
        },
      ],
    },
    treasTok,
  );
  assert.equal(imp3.status, 201);
  const q3 = await (await req("/api/billing/reconciliation/queue", "GET", null, treasTok)).json();
  const learnedTxn = q3.transactions.find((t) => t.lineHash === "hash-learned");
  assert.equal(learnedTxn.matchConfidence, "high");
  assert.equal(learnedTxn.suggestedFlatId, "flat-102");

  // Generate 2027-01 bills: flat-102 had ₹400 advance, so paidPaise should start at ₹400!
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

  try {
    unlinkSync(outFile);
  } catch {
    // ignore cleanup error
  }
});
