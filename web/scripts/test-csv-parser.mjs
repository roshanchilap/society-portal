import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { build } from "esbuild";

test("CSV direction words: Deposit credit, Cash/Cheque/Withdrawal debit", async () => {
  const outFile = join(process.cwd(), ".test-csv-parser.mjs");
  await build({
    entryPoints: ["src/lib/csvBankParser.ts"],
    outfile: outFile,
    bundle: true,
    format: "esm",
    platform: "node",
  });
  const { parseCsvMatrix, autoDetectMapping, transformMappedRows, extractUtrAndPayer } = await import(
    `file://${outFile.replace(/\\/g, "/")}?t=${Date.now()}`
  );
  unlinkSync(outFile);

  const csv = [
    "Date,Narration,Amount,Type",
    "01/12/2026,UPI Flat 101,1800,Deposit",
    "02/12/2026,Cash Deposit at branch,5000,Cash Deposit",
    "03/12/2026,ATM,2000,Cash Withdrawal",
    "04/12/2026,ATM,1000,Cash",
    "05/12/2026,Vendor payment,3000,Cheque",
    "06/12/2026,Cheque received,4000,Cheque Deposit",
    "07/12/2026,Bank charges,100,Debit",
    "08/12/2026,Interest,250,Credit",
    "09/12/2026,UPI Flat 102,1800,Cr",
    "10/12/2026,NEFT out,700,Dr",
  ].join("\n");

  const { headers, rows } = parseCsvMatrix(csv);
  const mapping = autoDetectMapping(headers);
  const { parsed: parsedRows } = await transformMappedRows("soc-test", headers, rows, mapping);
  const byNarration = new Map(parsedRows.map((r) => [r.narration, r.direction]));

  assert.equal(byNarration.get("UPI Flat 101"), "credit");
  assert.equal(byNarration.get("Cash Deposit at branch"), "credit");
  assert.equal(byNarration.get("ATM"), "debit"); // Cash Withdrawal (first ATM row wins in map)
  assert.equal(byNarration.get("Vendor payment"), "debit");
  assert.equal(byNarration.get("Cheque received"), "credit");
  assert.equal(byNarration.get("Bank charges"), "debit");
  assert.equal(byNarration.get("Interest"), "credit");
  assert.equal(byNarration.get("UPI Flat 102"), "credit");
  assert.equal(byNarration.get("NEFT out"), "debit");
  // Both ATM rows (Cash Withdrawal + bare Cash) must be debits
  const atmRows = parsedRows.filter((r) => r.narration === "ATM");
  assert.equal(atmRows.length, 2);
  assert.ok(atmRows.every((r) => r.direction === "debit"));

  // Bare HDFC alphanumeric ref extraction
  assert.equal(extractUtrAndPayer("TRANSFER HDFC000987654321 JAN 202").utr, "HDFC000987654321");
});

test("Long single EN and MR paragraphs paginate across multiple A4 pages without losing text", async () => {
  const outFile = join(process.cwd(), ".test-letter-pages.mjs");
  await build({
    entryPoints: ["src/components/LetterheadView.tsx"],
    outfile: outFile,
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "automatic",
    external: ["react", "react-dom"],
  });
  const { paginateParagraphs } = await import(`file://${outFile.replace(/\\/g, "/")}?t=${Date.now()}`);
  unlinkSync(outFile);

  const longEn = Array(120)
    .fill("This is a formal society letter paragraph explaining society rules and approvals in full detail.")
    .join(" ");
  const enPages = paginateParagraphs([longEn], false);
  assert.ok(enPages.length >= 2, `expected EN long single paragraph >= 2 pages, got ${enPages.length}`);
  assert.equal(enPages[0].showHeading, true);
  assert.equal(enPages[enPages.length - 1].showSignatures, true);
  assert.ok(enPages.slice(0, -1).every((p) => !p.showSignatures));
  const enJoined = enPages.flatMap((p) => p.paragraphs).join(" ").replace(/\s+/g, " ").trim();
  assert.equal(enJoined, longEn.replace(/\s+/g, " ").trim());

  const longMr = Array(90)
    .fill("याद्वारे प्रमाणित करण्यात येते की सदर सभासद संस्थेच्या नियमांचे पालन करतात.")
    .join(" ");
  const mrPages = paginateParagraphs([longMr], true);
  assert.ok(mrPages.length >= 2, `expected MR long single paragraph >= 2 pages, got ${mrPages.length}`);
  assert.equal(mrPages[mrPages.length - 1].showSignatures, true);
  const mrJoined = mrPages.flatMap((p) => p.paragraphs).join(" ").replace(/\s+/g, " ").trim();
  assert.equal(mrJoined, longMr.replace(/\s+/g, " ").trim());
});
