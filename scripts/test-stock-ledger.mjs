// The stock ledger (Stock movements, By item): opening + purchase - sold +
// adjusted = closing for every item, closing is what is on hand and what the
// books hold, and one period's closing is the next one's opening.
//
//   npx tsx scripts/test-stock-ledger.mjs
//
// Posts real documents. Run against a scratch database.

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
    if (m) process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, "");
  }
}
const { postGoodsReceipt, postPurchaseInvoice, postPurchaseReturn, postSaleWithDelivery, postSalesReturn, postStockAdjustment, postStockTransfer, postOpeningBatch, voidDocument } = await import("../lib/posting.ts");
const { stockLedger, stockLedgerEvents, stockLedgerMoney, costEach, oddCost } = await import("../lib/movements.ts");
const { sql: app } = await import("../lib/db.ts");

const url = process.env.DATABASE_URL;
const local = url.includes("localhost") || url.includes("127.0.0.1");
const pooled = url.includes("-pooler.") || url.includes("pgbouncer=true");
const sql = postgres(url, { ssl: local ? false : "require", prepare: !pooled, onnotice: () => {}, max: 1 });
await takeTestLock(sql, "test-stock-ledger.mjs");

let failures = 0;
const check = (label, ok, detail = "") => { if (!ok) failures++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail !== "" ? `  ${detail}` : ""}`); };
const n = (v) => Number(v ?? 0);

try {
  await resetTransactions(sql);
  const [co] = await sql`select id from company order by created_at limit 1`;
  const locs = await sql`select id, parent_id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit order by code`;
  const loc = locs[0];
  const other = locs.find((l) => l.id !== loc.id) ?? (await sql`insert into location (company_id, code, name, is_stock_location, parent_id) values (${co.id}, 'SLG', 'Second store', true, ${loc.parent_id}) returning id, parent_id`)[0];
  const partner = async (code, side) => (await sql`select id from business_partner where company_id = ${co.id} and code = ${code}`)[0]
    ?? (await sql`insert into business_partner (company_id, code, name, ${sql(side)}) values (${co.id}, ${code}, ${code + " partner"}, true) returning id`)[0];
  const cust = await partner("SLG-C", "is_customer"), supp = await partner("SLG-S", "is_supplier");
  const make = async (code, name) => {
    const [had] = await sql`select id from item where company_id = ${co.id} and name = ${name}`;
    if (had) return had;
    const [grp] = await sql`select id from item_group where company_id = ${co.id} order by code limit 1`;
    const [uom] = await sql`select id from uom where company_id = ${co.id} order by code limit 1`;
    return (await sql`insert into item (company_id, item_group_id, serial, code, name, base_uom_id) values (${co.id}, ${grp.id}, ${code.slice(-3)}, ${code}, ${name}, ${uom.id}) returning id`)[0];
  };
  const item = await make("SLG-881", "Ledger noodle"), still = await make("SLG-882", "Ledger still"), gift = await make("SLG-883", "Ledger gift");
  const at = { companyId: co.id, locationId: loc.id }, buy = { ...at, partnerId: supp.id }, sell = { ...at, partnerId: cust.id, dueDate: null };
  const free = (await sql`select id from foc_reason where company_id = ${co.id} and applies_to = 'PURCHASE' limit 1`)[0].id;

  await postOpeningBatch({ companyId: co.id, cutoverDate: "2026-09-05", stock: [{ itemId: item.id, qty: 20, unitCost: 100, locationId: loc.id }, { itemId: still.id, qty: 5, unitCost: 1000, locationId: loc.id }] });
  // September: buy 10 at 200, billed at 210; two go back; sell 12 with one returned; one lost; one void; five to the other store.
  const g = await postGoodsReceipt({ ...buy, docDate: "2026-09-10", lines: [{ itemId: item.id, qty: 10, unitCost: 200 }] });
  const [gl] = await sql`select id from document_line where document_id = ${g.id}`;
  const bill = await postPurchaseInvoice({ ...buy, docDate: "2026-09-11", goodsReceiptId: g.id, lines: [{ itemId: item.id, qty: 10, unitPrice: 210, sourceLineId: gl.id }] });
  const [bl] = await sql`select id from document_line where document_id = ${bill.id}`;
  await postPurchaseReturn({ ...buy, docDate: "2026-09-12", sourceDocumentId: bill.id, lines: [{ itemId: item.id, qty: 2, unitPrice: 210, sourceLineId: bl.id }] });
  const s = await postSaleWithDelivery({ ...sell, docDate: "2026-09-15", lines: [{ itemId: item.id, qty: 12, unitPrice: 300 }] });
  await postSalesReturn({ ...sell, docDate: "2026-09-16", sourceDocumentId: s.id, lines: [{ itemId: item.id, qty: 1, unitPrice: 300 }] });
  await postStockAdjustment({ ...at, docDate: "2026-09-20", memo: "lost", lines: [{ itemId: item.id, qty: -1 }] });
  const wrong = await postGoodsReceipt({ ...buy, docDate: "2026-09-21", lines: [{ itemId: item.id, qty: 7, unitCost: 999 }] });
  await voidDocument({ companyId: co.id, documentId: wrong.id, reason: "typed twice", goodsBack: true, reversalDate: "2026-09-21" });
  await postStockTransfer({ companyId: co.id, fromLocationId: loc.id, toLocationId: other.id, docDate: "2026-09-25", lines: [{ itemId: item.id, qty: 5 }] });
  await postGoodsReceipt({ ...buy, docDate: "2026-09-26", lines: [{ itemId: gift.id, qty: 3, unitCost: 0, focReasonId: free }] });
  // October: one more sale.
  await postSaleWithDelivery({ ...sell, docDate: "2026-10-02", lines: [{ itemId: item.id, qty: 4, unitPrice: 300 }] });

  const read = (from, to, places = null) => stockLedger(co.id, { from, to, locs: places, categoryId: null });
  const ties = (rows) => rows.every((r) => ["q", "v"].every((k) => Math.abs(r.open[k] + r.buy[k] + r.sold[k] + r.adjust[k] + r.move[k] - r.close[k]) < 0.02));
  const sep = await read("2026-09-01", "2026-09-30"), oct = await read("2026-10-01", "2026-10-31"), all = await read("2026-01-01", "2026-12-31");
  const one = (rows, i = item) => rows.find((r) => r.id === i.id);
  const a = one(sep);
  console.log("\n  September\n");
  check("opening stock is Opening, though it was loaded inside the month", a.open.q === 20 && a.open.v === 2000, JSON.stringify(a.open));
  check("purchase is what came, less what went back and what was voided", a.buy.q === 8 && Math.abs(a.buy.v - 1900) < 0.02, JSON.stringify(a.buy));
  check("sold is what went, less what came back", a.sold.q === -11 && Math.abs(a.sold.v + 1100) < 0.02, JSON.stringify(a.sold));
  check("the lost one is Adjust", a.adjust.q === -1 && Math.abs(a.adjust.v + 100) < 0.02, JSON.stringify(a.adjust));
  check("a transfer inside the shop is nothing", a.move.q === 0 && Math.abs(a.move.v) < 0.02);
  check("16 left", a.close.q === 16);
  check("opening + purchase - sold + adjusted = closing, every item", ties(sep) && ties(oct) && ties(all));
  check("an item with no movement is there and says so", one(sep, still)?.moved === false && one(sep, still).close.v === 5000, JSON.stringify(one(sep, still)));
  check("goods with no cost ask to be checked", costEach(one(sep, gift)) === null && oddCost(one(sep, gift)) === "none");
  check("a cost above the sale price, or far under it, too", oddCost({ ...a, price: 50 }) === "above" && oddCost({ ...a, price: 5000 }) === "low" && oddCost({ ...a, price: 300 }) === null && oddCost({ ...a, price: null }) === null);

  console.log("\n  the next month, and one store at a time\n");
  check("September's closing is October's opening", one(oct).open.q === a.close.q && Math.abs(one(oct).open.v - a.close.v) < 0.02, JSON.stringify(one(oct).open));
  const here = one(await read("2026-09-01", "2026-09-30", [loc.id])), there = one(await read("2026-09-01", "2026-09-30", [other.id]));
  check("one store shows what it sent, the other what it got", here.move.q === -5 && there.move.q === 5 && Math.abs(here.move.v + there.move.v) < 0.02, JSON.stringify([here.move, there.move]));
  check("and the two add up to the shop", here.close.q + there.close.q === a.close.q && ties([here, there]));

  console.log("\n  against stock and the books\n");
  const hand = await sql`select item_id, sum(qty_on_hand)::float as q, sum(value_on_hand)::float as v from v_stock_on_hand where company_id = ${co.id} group by 1`;
  check("closing is what is on hand, every item", hand.length === all.length && hand.every((h) => { const r = all.find((x) => x.id === h.item_id); return r && Math.abs(r.close.q - h.q) < 0.001 && Math.abs(r.close.v - h.v) < 0.02; }), `${hand.length} / ${all.length}`);
  const off = await sql`select * from v_check_inventory_reconciliation where company_id = ${co.id}`;
  check("stock agrees with the ledger", off.every((r) => Object.entries(r).every(([k, v]) => !/diff|gap|variance/.test(k) || Math.abs(n(v)) < 0.01)), JSON.stringify(off).slice(0, 200));

  console.log("\n  an opened row\n");
  const w = { from: "2026-09-01", to: "2026-09-30", locs: null }, d = await stockLedgerEvents(co.id, item.id, w);
  check("starts at the opening and ends at the closing", d.opening === 20 && d.opening + d.events.reduce((t, e) => t + e.qty, 0) === 16, JSON.stringify(d.events.map((e) => [e.date, e.kind, e.qty])));
  check("a line a document, the shelf-to-shelf move left out", d.events.filter((e) => e.kind === "sold").length === 1 && !d.events.some((e) => e.kind === "transfer"));
  check("the bill's extra 100 is a value-only line", d.events.some((e) => e.qty === 0 && Math.abs(e.value - 100) < 0.02), JSON.stringify(d.events.filter((e) => e.qty === 0)));
  const m = await stockLedgerMoney(co.id, item.id, w);
  check("sold for 3,300 net of the return, at the cost in the row", Math.abs(m.revenue - 3300) < 0.02 && Math.abs(m.cost + a.sold.v) < 0.02 && m.billed === 11 && m.waiting === 0, JSON.stringify(m));
} catch (err) {
  console.error(`\n  error: ${err.stack}\n`); failures++;
} finally {
  await releaseTestLock(sql);
  await Promise.all([sql.end({ timeout: 5 }), app.end({ timeout: 5 })]);
}
process.exit(failures === 0 ? 0 : 1);
