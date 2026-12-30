#!/usr/bin/env node
/**
 * Migration preflight for society-db.
 *
 * Usage (from api/):
 *   node scripts/preflight-migrations.mjs            # check remote, report only
 *   node scripts/preflight-migrations.mjs --local    # check local D1
 *   node scripts/preflight-migrations.mjs --fix      # dedupe duplicate matched-expense links, then re-check
 *
 * Checks the data conditions that make migrations 0021/0025/0026 fail or silently
 * mis-link: duplicate matched-expense links, duplicate active payment UTRs,
 * duplicate matched bank-txn UTRs, unlinked legacy bank-charge rows.
 * Exit code 1 = blockers remain; fix data first, then migrate.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const localWranglerBin = join(scriptDir, "..", "node_modules", "wrangler", "bin", "wrangler.js");

const args = process.argv.slice(2);
const target = args.includes("--local") ? "--local" : "--remote";
const fix = args.includes("--fix");
const DB = "society-db";

function d1(sql) {
  const singleLineSql = sql.replace(/\s+/g, " ").trim();
  const cmdArgs = ["d1", "execute", DB, target, "--json", "--command", singleLineSql];
  const res = existsSync(localWranglerBin)
    ? spawnSync(process.execPath, [localWranglerBin, ...cmdArgs], { encoding: "utf8" })
    : spawnSync("npx", ["wrangler", ...cmdArgs], { encoding: "utf8" });
  if (res.error) {
    console.error(`Failed to run wrangler:\n${res.error.message}`);
    process.exit(2);
  }
  if (res.status !== 0) {
    console.error(`wrangler d1 execute failed:\n${res.stderr || res.stdout}`);
    process.exit(2);
  }
  const jsonMatch = res.stdout.match(/\[\s*\{\s*"results"/);
  const start = jsonMatch ? jsonMatch.index : -1;
  const end = res.stdout.lastIndexOf("]");
  if (start < 0 || end < start) {
    console.error(`wrangler d1 execute returned no JSON:\n${res.stdout}`);
    process.exit(2);
  }
  const parsed = JSON.parse(res.stdout.slice(start, end + 1));
  return parsed[0]?.results ?? [];
}

function hasColumn(table, column) {
  return d1(`PRAGMA table_info(${table})`).some((r) => r.name === column);
}

let blockers = 0;
const warn = (msg) => console.log(`  ⚠ ${msg}`);
const ok = (msg) => console.log(`  ✓ ${msg}`);
const bad = (msg) => {
  blockers++;
  console.log(`  ✗ ${msg}`);
};

console.log(`Preflight ${DB} (${target})${fix ? " with --fix" : ""}`);

// 1. Duplicate matched-expense links (0025 unique index)
if (hasColumn("bank_transactions", "matched_expense_id")) {
  const dupes = d1(
    `SELECT society_id, matched_expense_id, COUNT(*) AS c FROM bank_transactions
     WHERE matched_expense_id IS NOT NULL AND match_status = 'matched'
     GROUP BY society_id, matched_expense_id HAVING c > 1`,
  );
  if (dupes.length === 0) {
    ok("No duplicate matched-expense links");
  } else if (fix) {
    d1(
      `UPDATE bank_transactions SET matched_expense_id = NULL
       WHERE matched_expense_id IS NOT NULL AND match_status = 'matched'
       AND EXISTS (SELECT 1 FROM bank_transactions other
         WHERE other.society_id = bank_transactions.society_id
           AND other.matched_expense_id = bank_transactions.matched_expense_id
           AND other.match_status = 'matched' AND other.id != bank_transactions.id
           AND (COALESCE(other.matched_at, other.created_at) < COALESCE(bank_transactions.matched_at, bank_transactions.created_at)
             OR (COALESCE(other.matched_at, other.created_at) = COALESCE(bank_transactions.matched_at, bank_transactions.created_at)
                 AND other.id < bank_transactions.id)))`,
    );
    ok(`Deduped ${dupes.length} duplicate matched-expense group(s), earliest link kept`);
  } else {
    bad(`${dupes.length} duplicate matched-expense group(s) — rerun with --fix before migrating`);
    for (const d of dupes) warn(`society=${d.society_id} expense=${d.matched_expense_id} count=${d.c}`);
  }

  const legacy = d1(
    `SELECT COUNT(*) AS c FROM bank_transactions
     WHERE direction = 'debit' AND match_status = 'matched'
       AND matched_expense_id IS NULL AND ignore_reason IN ('bank_charge','interest')`,
  )[0].c;
  if (legacy > 0) warn(`${legacy} legacy bank-charge/interest row(s) unlinked — 0026 links unique fingerprints, rest need manual linking`);
  else ok("No unlinked legacy bank-charge rows");
} else {
  warn("matched_expense_id column not present yet (0025 not applied) — duplicate check skipped, 0025 dedupes inline");
}

// 2. Duplicate active payment UTRs (0021 unique index)
const dupPayUtr = d1(
  `SELECT society_id, lower(trim(utr)) AS u, COUNT(*) AS c FROM payments
   WHERE utr IS NOT NULL AND trim(utr) != '' AND status IN ('submitted','verified')
   GROUP BY society_id, u HAVING c > 1`,
);
if (dupPayUtr.length === 0) ok("No duplicate active payment UTRs");
else {
  bad(`${dupPayUtr.length} duplicate active payment UTR group(s) — clean manually (reject/reverse duplicates) before 0021`);
  for (const d of dupPayUtr) warn(`society=${d.society_id} utr=${d.u} count=${d.c}`);
}

// 3. Duplicate matched bank-txn UTRs (0021 unique index)
const dupTxnUtr = d1(
  `SELECT society_id, lower(trim(utr)) AS u, COUNT(*) AS c FROM bank_transactions
   WHERE utr IS NOT NULL AND trim(utr) != '' AND match_status = 'matched'
   GROUP BY society_id, u HAVING c > 1`,
);
if (dupTxnUtr.length === 0) ok("No duplicate matched bank-txn UTRs");
else {
  bad(`${dupTxnUtr.length} duplicate matched bank-txn UTR group(s) — unmatch duplicates before 0021`);
  for (const d of dupTxnUtr) warn(`society=${d.society_id} utr=${d.u} count=${d.c}`);
}

if (blockers > 0) {
  console.log(`\n${blockers} blocker(s). Do NOT migrate yet.`);
  process.exit(1);
}
console.log("\nPreflight clean. Safe order: backup → migrate → deploy API → deploy web.");
