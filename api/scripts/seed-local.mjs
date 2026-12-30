import { execSync } from "node:child_process";
import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const PBKDF2_ITERATIONS = 100_000;

function toBase64Url(bytes) {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    key,
    256,
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toBase64Url(salt)}$${toBase64Url(new Uint8Array(bits))}`;
}

const now = new Date().toISOString();
const passwordHash = await hashPassword("admin123");
const superadminHash = await hashPassword("superadmin123");

const sql = `
INSERT OR IGNORE INTO societies (id, slug, name, address, city, upi_id, plan, status, settings_json, created_at)
VALUES ('soc-demo-1', 'demo-society', 'Demo Housing Society', 'Plot 12, Sector 5', 'Pune', 'demosociety@upi', 'starter', 'active', '{}', '${now}');

INSERT OR IGNORE INTO users (id, mobile, name, password_hash, is_superadmin, status, created_at)
VALUES
  ('usr-super-1', '9000000000', 'Platform Superadmin', '${superadminHash}', 1, 'active', '${now}'),
  ('usr-chair-1', '9999999999', 'Roshan (Chairman)', '${passwordHash}', 0, 'active', '${now}');

INSERT OR IGNORE INTO flats (id, society_id, flat_no, floor, type, area_sqft, parking_slots, status)
VALUES
  ('flat-101', 'soc-demo-1', '101', 1, '2BHK', 900, 1, 'occupied'),
  ('flat-102', 'soc-demo-1', '102', 1, '2BHK', 900, 1, 'occupied'),
  ('flat-103', 'soc-demo-1', '103', 1, '3BHK', 1200, 1, 'occupied');

INSERT OR IGNORE INTO society_members (id, society_id, user_id, flat_id, role, is_primary, valid_from, directory_opt_in)
VALUES ('mem-chair-1', 'soc-demo-1', 'usr-chair-1', 'flat-101', 'chairman', 1, '${now}', 1);

INSERT OR IGNORE INTO charge_heads (id, society_id, name, basis, default_amount_paise, fund, active, sort_order)
VALUES
  ('ch-maint-1', 'soc-demo-1', 'Maintenance Charge', 'equal', 150000, 'general', 1, 1),
  ('ch-water-1', 'soc-demo-1', 'Water Charge', 'equal', 30000, 'general', 1, 2);
`;

const tmpFile = join(process.cwd(), ".seed-local.sql");
writeFileSync(tmpFile, sql, "utf8");

try {
  execSync(`npx wrangler d1 execute society-db --local --file="${tmpFile}"`, {
    stdio: "inherit",
  });
  console.log("\nSeeded local D1 successfully!");
  console.log("Chairman   -> Slug: demo-society | Mobile: 9999999999 | Password: admin123");
  console.log("Superadmin -> Slug: superadmin   | Mobile: 9000000000 | Password: superadmin123");
} finally {
  unlinkSync(tmpFile);
}
