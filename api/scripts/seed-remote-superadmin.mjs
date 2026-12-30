import { execSync } from "node:child_process";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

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

const rl = createInterface({ input, output });
try {
  const name = (await rl.question("Superadmin Name (e.g. Roshan): ")).trim() || "Superadmin";
  const rawMobile = (await rl.question("10-digit Indian Mobile: ")).trim();
  const mobile = rawMobile.replace(/[\s\-()]/g, "").replace(/^(\+91|91|0)/, "");
  if (!/^[6-9]\d{9}$/.test(mobile)) {
    console.error("Invalid 10-digit Indian mobile number.");
    process.exit(1);
  }
  const password = (await rl.question("Password (min 6 chars): ")).trim();
  if (password.length < 6) {
    console.error("Password must be at least 6 characters.");
    process.exit(1);
  }

  const now = new Date().toISOString();
  const id = `usr-super-${crypto.randomUUID().slice(0, 8)}`;
  const passwordHash = await hashPassword(password);

  const safeName = name.replace(/'/g, "''");
  const sql = `
INSERT INTO users (id, mobile, name, password_hash, is_superadmin, status, created_at)
VALUES ('${id}', '${mobile}', '${safeName}', '${passwordHash}', 1, 'active', '${now}')
ON CONFLICT(mobile) DO UPDATE SET
  name = excluded.name,
  password_hash = excluded.password_hash,
  is_superadmin = 1,
  status = 'active';
`;

  const tmpFile = join(process.cwd(), ".seed-remote-superadmin.sql");
  writeFileSync(tmpFile, sql, "utf8");
  try {
    execSync(`npx wrangler d1 execute society-db --remote --file="${tmpFile}"`, {
      stdio: "inherit",
    });
    console.log(`\nRemote Superadmin ready! Log in with Slug: superadmin | Mobile: ${mobile}`);
  } finally {
    unlinkSync(tmpFile);
  }
} finally {
  rl.close();
}
