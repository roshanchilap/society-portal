import assert from "node:assert/strict";
import { readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { build } from "esbuild";

/**
 * Minimal Cloudflare D1 adapter backed by Node's built-in node:sqlite
 * so we can test the real Hono Worker + Drizzle queries in-process.
 */
function createD1Shim(sqlite) {
  const makeStatement = (sql, params = []) => ({
    bind(...args) {
      return makeStatement(sql, args);
    },
    async all() {
      const stmt = sqlite.prepare(sql);
      const results = stmt.all(...params);
      return { results, success: true, meta: {} };
    },
    async raw() {
      const stmt = sqlite.prepare(sql);
      stmt.setReturnArrays(true);
      return stmt.all(...params);
    },
    async first(col) {
      const stmt = sqlite.prepare(sql);
      const row = stmt.get(...params);
      if (!row) return null;
      return col ? row[col] : row;
    },
    async run() {
      const stmt = sqlite.prepare(sql);
      const info = stmt.run(...params);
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
        for (const st of statements) {
          out.push(await st.all());
        }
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

test("Two-society tenant isolation & RBAC enforcement", async () => {
  const outFile = join(process.cwd(), ".test-worker.mjs");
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
  const env = { DB, JWT_SECRET: "test-secret-key" };

  const now = new Date().toISOString();
  const pwHash = await hashPbkdf2("secret123");

  // Seed Society A and Society B
  sqlite.exec(`
    INSERT INTO societies (id, slug, name, status, created_at) VALUES
      ('soc-a', 'alpha', 'Alpha Society', 'active', '${now}'),
      ('soc-b', 'beta', 'Beta Society', 'active', '${now}');

    INSERT INTO users (id, mobile, name, password_hash, status, created_at) VALUES
      ('usr-a-chair', '9111111111', 'Chair A', '${pwHash}', 'active', '${now}'),
      ('usr-a-owner', '9222222222', 'Owner A', '${pwHash}', 'active', '${now}'),
      ('usr-b-chair', '9333333333', 'Chair B', '${pwHash}', 'active', '${now}');

    INSERT INTO flats (id, society_id, flat_no, floor, type, area_sqft, status) VALUES
      ('flat-a-1', 'soc-a', 'A101', 1, '2BHK', 900, 'occupied'),
      ('flat-a-2', 'soc-a', 'A102', 1, '2BHK', 900, 'occupied'),
      ('flat-b-1', 'soc-b', 'B201', 2, '3BHK', 1200, 'occupied');

    INSERT INTO society_members (id, society_id, user_id, flat_id, role, is_primary, valid_from) VALUES
      ('mem-a-1', 'soc-a', 'usr-a-chair', 'flat-a-1', 'chairman', 1, '${now}'),
      ('mem-a-2', 'soc-a', 'usr-a-owner', 'flat-a-1', 'owner', 1, '${now}'),
      ('mem-b-1', 'soc-b', 'usr-b-chair', 'flat-b-1', 'chairman', 1, '${now}');

    INSERT INTO charge_heads (id, society_id, name, basis, default_amount_paise, active) VALUES
      ('ch-b', 'soc-b', 'Beta Maint', 'equal', 200000, 1);

    INSERT INTO bills (id, society_id, flat_id, period, bill_no, total_paise, due_date, status, created_by, created_at) VALUES
      ('bill-a-1', 'soc-a', 'flat-a-1', '2026-12', '2026-12-A101', 150000, '2026-12-10', 'issued', 'usr-a-chair', '${now}'),
      ('bill-a-2', 'soc-a', 'flat-a-2', '2026-12', '2026-12-A102', 150000, '2026-12-10', 'issued', 'usr-a-chair', '${now}'),
      ('bill-b-1', 'soc-b', 'flat-b-1', '2026-12', '2026-12-B201', 200000, '2026-12-10', 'issued', 'usr-b-chair', '${now}');

    INSERT INTO payments (id, society_id, flat_id, bill_id, amount_paise, method, utr, status, submitted_by, created_at) VALUES
      ('pay-b-1', 'soc-b', 'flat-b-1', 'bill-b-1', 200000, 'upi', 'UTR999', 'submitted', 'usr-b-chair', '${now}');

    INSERT INTO notices (id, society_id, title, body, published_by, published_at) VALUES
      ('not-b-1', 'soc-b', 'Beta Secret Notice', 'Only Beta', 'usr-b-chair', '${now}');

    INSERT INTO complaints (id, society_id, flat_id, title, description, created_by, created_at, updated_at) VALUES
      ('comp-b-1', 'soc-b', 'flat-b-1', 'Beta Leak', 'Details', 'usr-b-chair', '${now}', '${now}');
  `);

  const login = async (societySlug, mobile) => {
    const res = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ societySlug, mobile, password: "secret123" }),
      },
      env,
    );
    return res;
  };

  // 1. Cross-society login blocked
  const crossLogin = await login("beta", "9111111111");
  assert.equal(crossLogin.status, 403);

  const chairARes = await login("alpha", "9111111111");
  assert.equal(chairARes.status, 200);
  const { token: chairAToken } = await chairARes.json();

  const ownerARes = await login("alpha", "9222222222");
  assert.equal(ownerARes.status, 200);
  const { token: ownerAToken } = await ownerARes.json();

  const authHeaders = (token) => ({ Authorization: `Bearer ${token}` });

  // 2. Chairman A gets 404 on every Society B resource ID
  const crossTargets = [
    ["GET", "/api/flats/flat-b-1/members"],
    ["POST", "/api/flats/flat-b-1/invite", { role: "owner", mobile: "9888888888" }],
    ["PATCH", "/api/billing/charge-heads/ch-b", { active: false }],
    ["POST", "/api/billing/payments/pay-b-1/verify", { action: "verify" }],
    ["GET", "/api/complaints/comp-b-1/updates"],
    ["DELETE", "/api/notices/not-b-1"],
  ];

  for (const [method, path, body] of crossTargets) {
    const res = await app.request(
      path,
      {
        method,
        headers: {
          ...authHeaders(chairAToken),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      },
      env,
    );
    assert.equal(res.status, 404, `Expected 404 for ${method} ${path}, got ${res.status}`);
  }

  // 3. Owner A only sees their own flat's bill (never A102 or Society B)
  const ownerBillsRes = await app.request("/api/billing/bills", { headers: authHeaders(ownerAToken) }, env);
  assert.equal(ownerBillsRes.status, 200);
  const { bills } = await ownerBillsRes.json();
  assert.equal(bills.length, 1);
  assert.equal(bills[0].id, "bill-a-1");

  // 4. Owner A cannot access committee-only defaulters report
  const ownerDefRes = await app.request(
    "/api/billing/defaulters",
    { headers: authHeaders(ownerAToken) },
    env,
  );
  assert.equal(ownerDefRes.status, 403);
});
