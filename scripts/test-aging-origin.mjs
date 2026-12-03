// Inventory age runs from the first receipt: a transfer does not make stock
// new (owner, 2026-12-03). lib/aging.ts traces a transfer's layer back to the
// layers it drew from, weighted by what it took from each.
//
//   npx tsx scripts/test-aging-origin.mjs
//
// Destructive like every suite here: it empties transactions on whatever
// DATABASE_URL points at. Never run it against pilot or production.

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.env.DATABASE_URL && existsSync(join(root, ".env"))) {
  for (const line of readFileSync(join(root, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
    if (m) { process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, ""); break; }
  }
}
const P = await import("../lib/posting.ts");
const { agingReport } = await import("../lib/aging.ts");
const url = process.env.DATABASE_URL;
const local = url.includes("localhost") || url.includes("127.0.0.1");
const sql = postgres(url, { ssl: local ? false : "require", prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });

await takeTestLock(sql, "test-aging-origin.mjs");
let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
};

try {
  const [co] = await sql`select id from company order by created_at limit 1`;
  await resetTransactions(sql);
  const locs = await sql`
    select id from location where company_id = ${co.id} and is_stock_location and is_active
       and not is_quarantine and not is_transit order by code limit 2`;
  if (locs.length < 2) throw new Error("needs two stock locations");
  const [a, b] = locs;
  const [sup] = await sql`select id from business_partner where company_id = ${co.id} and is_supplier limit 1`;
  const [grp] = await sql`select id from item_group where company_id = ${co.id} limit 1`;
  const [uom] = await sql`select id from uom where company_id = ${co.id} limit 1`;
  const [it] = await sql`select id from item where company_id = ${co.id} and serial = 'AGE-CASE'`;
  const item = it ?? (await sql`insert into item ${sql({ company_id: co.id, item_group_id: grp.id, code: "AGE-CASE",
    serial: "AGE-CASE", name: "Aging test case", base_uom_id: uom.id, is_stocked: true })} returning id`)[0];
  const day = async (back) => (await sql`select to_char(fn_shop_today() - ${back}::int, 'YYYY-MM-DD') as d`)[0].d;
  const buy = async (back, qty) => P.postPurchaseWithReceipt({ companyId: co.id, partnerId: sup.id, locationId: a.id,
    docDate: await day(back), dueDate: await day(back), receivedAt: await day(back), lines: [{ itemId: item.id, qty, unitPrice: 1000 }] });
  const lotsOf = async (type) => (await agingReport(co.id, null, {})).rows
    .filter((r) => r.id === item.id).flatMap((r) => r.lots).filter((l) => l.docType === type);

  await buy(100, 10);
  await buy(20, 10);
  // FIFO takes the ten 100-day units first, then five of the 20-day ones.
  await P.postStockTransfer({ companyId: co.id, fromLocationId: a.id, toLocationId: b.id, docDate: await day(0),
    lines: [{ itemId: item.id, qty: 15 }] });
  const moved = await lotsOf("STOCK_TRANSFER");
  check("the moved units keep their age: (10×100 + 5×20) ÷ 15 = 73 days, not 0",
    moved.length === 1 && moved[0].age === 73 && moved[0].units === 15, JSON.stringify(moved.map((l) => [l.age, l.units])));
  const left = await lotsOf("PURCHASE_INVOICE").then((x) => x.length ? x : lotsOf("GOODS_RECEIPT"));
  check("what stayed behind is the 20-day receipt", left.length === 1 && left[0].age === 20 && left[0].units === 5,
    JSON.stringify(left.map((l) => [l.age, l.units])));

  // Moved again: still counted from the first receipts.
  await P.postStockTransfer({ companyId: co.id, fromLocationId: b.id, toLocationId: a.id, docDate: await day(0),
    lines: [{ itemId: item.id, qty: 6 }] });
  const twice = (await lotsOf("STOCK_TRANSFER")).sort((x, y) => x.units - y.units);
  check("moved twice, still from the first receipts: 6 back and 9 left, both 73 days",
    twice.length === 2 && twice[0].units === 6 && twice[0].age === 73 && twice[1].units === 9 && twice[1].age === 73,
    JSON.stringify(twice.map((l) => [l.age, l.units])));

  // Landed cost a month after the goods: the value rises, the age stays (owner, 2026-12-03).
  await resetTransactions(sql);
  await buy(40, 5);
  const before = (await lotsOf("GOODS_RECEIPT"))[0];
  const L = await import("../lib/landed-cost.ts");
  const [gr] = await sql`select id from document where company_id = ${co.id} and doc_type = 'GOODS_RECEIPT' order by created_at desc limit 1`;
  const [type] = await sql`select id from landed_cost_type where company_id = ${co.id} and is_active order by name limit 1`;
  if (!type) throw new Error("needs a landed cost type");
  const actor = { companyId: co.id, userId: null };
  const lc = await L.createLandedCost({ ...actor, docDate: await day(0), receiptIds: [gr.id] });
  await L.saveLandedCost({ ...actor, id: lc.id, docDate: await day(0), receiptIds: [gr.id],
    charges: [{ costTypeId: type.id, amount: 50_000, method: "EQUAL" }] });
  await L.calculateLandedCost({ ...actor, id: lc.id });
  await L.postLandedCost({ ...actor, id: lc.id });
  const after = await lotsOf("GOODS_RECEIPT");
  check("landed cost posted today: still 40 days old, still on its goods receipt",
    before?.age === 40 && after.length === 1 && after[0].age === 40, JSON.stringify([before?.age, after.map((l) => [l.age, l.docType])]));
  check("and the 50,000 is in its value: 5,000 + 50,000 = 55,000",
    Math.round(after[0]?.value) === Math.round(before.value + 50_000), JSON.stringify([before?.value, after[0]?.value]));
} catch (e) {
  failures++;
  console.log(`  error: ${e.message}`);
} finally {
  await resetTransactions(sql).catch(() => {});
  await releaseTestLock(sql);
  await sql.end();
}
console.log(failures ? `\n  ${failures} failed` : "\n  moved stock keeps its age");
process.exit(failures ? 1 : 0);
