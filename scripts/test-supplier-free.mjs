// Units a supplier sends free, on a goods receipt and on the bill that follows:
// the price of the paid units is shared over all of them (IAS 2.11), the
// supplier is owed for the paid ones only, and the free ones are never
// waiting for a bill.
//
//   npx tsx scripts/test-supplier-free.mjs
//
// Posts real documents. Run against a scratch database.

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";
import { unitsOn } from "./units-switch.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.env.DATABASE_URL && existsSync(join(root, ".env"))) {
  for (const line of readFileSync(join(root, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
    if (m) process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, "");
  }
}
const { discountReport } = await import("../lib/discount-report.ts");
const { postGoodsReceipt, postPurchaseInvoice, postSaleWithDelivery, voidDocument } = await import("../lib/posting.ts");
const { getOpenGoodsReceipts, getMatchStatus } = await import("../lib/queries.ts");
const { sql: app } = await import("../lib/db.ts");

const url = process.env.DATABASE_URL;
const local = url.includes("localhost") || url.includes("127.0.0.1");
const pooled = url.includes("-pooler.") || url.includes("pgbouncer=true");
const sql = postgres(url, { ssl: local ? false : "require", prepare: !pooled, onnotice: () => {}, max: 1 });
await takeTestLock(sql, "test-supplier-free.mjs");

let failures = 0;
const check = (label, ok, detail = "") => { if (!ok) failures++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail !== "" ? `  ${detail}` : ""}`); };
const refused = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };
const n = (v) => Number(v ?? 0);

let unitsBack;
try {
  await resetTransactions(sql);
  const [co] = await sql`select id from company order by created_at limit 1`;
  const [loc] = await sql`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit order by code limit 1`;
  const partner = async (code, side) => (await sql`select id from business_partner where company_id = ${co.id} and code = ${code}`)[0]
    ?? (await sql`insert into business_partner (company_id, code, name, ${sql(side)}) values (${co.id}, ${code}, ${code + " partner"}, true) returning id`)[0];
  const cust = await partner("SPF-C", "is_customer"), supp = await partner("SPF-S", "is_supplier");
  // One product, sold in pieces and in boxes of ten, that stands for the wholesale shop's.
  let [item] = await sql`select id from item where company_id = ${co.id} and name = 'Supplier free noodle'`;
  const uoms = await sql`select id, code from uom where company_id = ${co.id} order by code limit 2`;
  const box = uoms[1] ?? (await sql`insert into uom (company_id, code, name) values (${co.id}, 'GVB', 'Give box') returning id, code`)[0];
  if (!item) {
    const [grp] = await sql`select id from item_group where company_id = ${co.id} order by code limit 1`;
    [item] = await sql`insert into item (company_id, item_group_id, serial, code, name, base_uom_id) values (${co.id}, ${grp.id}, '992', 'SPF-1', 'Supplier free noodle', ${uoms[0].id}) returning id`;
    unitsBack = await unitsOn(sql);
    await sql`insert into item_uom (company_id, item_id, uom_id, factor) values (${co.id}, ${item.id}, ${box.id}, 10)`;
  }

  const reason = async (side) => (await sql`select id from foc_reason where company_id = ${co.id} and applies_to = ${side} order by code limit 1`)[0]?.id;
  const free = await reason("PURCHASE"), gift = await reason("SALE");
  check("the shop has a reason for goods a supplier sends free", !!free);
  const D = "2026-11-10", at = { companyId: co.id, partnerId: supp.id, locationId: loc.id, docDate: D };
  const shelf = async (id) => (await sql`select sm.qty::float as qty, sm.unit_cost::float as unit, sm.total_cost::float as cost, sl.unit_cost::float as lot
    from stock_movement sm left join stock_lot sl on sl.stock_movement_id = sm.id join document_line dl on dl.id = sm.document_line_id where sm.document_id = ${id} order by dl.line_no`);
  const _books = async (id) => Object.fromEntries((await sql`select a.system_role as r, sum(jl.base_amount)::float as v from document d join journal_line jl on jl.journal_entry_id = d.journal_entry_id
    join (select s.account_id, s.role as system_role from system_account s where s.company_id = ${co.id}) a on a.account_id = jl.account_id where d.id = ${id} group by 1`).map((r) => [r.r, r.v]));
  const waiting = async (id) => n((await sql`select balance::float as v from v_grir_balance where document_id = ${id}`)[0]?.v);

  console.log("\n  1. ten paid at 1,000 and two free, received before the bill\n");
  const g1 = await postGoodsReceipt({ ...at, lines: [{ itemId: item.id, qty: 10, unitCost: 1000 }, { itemId: item.id, qty: 2, unitCost: 0, focReasonId: free }] });
  const s1 = await shelf(g1.id);
  check("twelve on the shelf, each at 833.33", s1.length === 2 && s1.every((r) => Math.abs(r.unit - 833.3333) < 0.001 && Math.abs(r.lot - 833.3333) < 0.001), JSON.stringify(s1));
  check("stock is worth what was paid: 10,000", Math.abs(s1.reduce((t, r) => t + r.cost, 0) - 10000) < 0.001);
  check("the supplier's bill is awaited for 10,000", Math.abs(Math.abs(await waiting(g1.id)) - 10000) < 0.01, String(await waiting(g1.id)));
  const open1 = (await getOpenGoodsReceipts(co.id)).find((d) => d.id === g1.id);
  check("only the ten paid ones are offered for billing", open1?.lines.length === 1 && open1.lines[0].qty === 10 && open1.lines[0].unitPrice === 1000, JSON.stringify(open1?.lines));
  const b1 = await postPurchaseInvoice({ ...at, goodsReceiptId: g1.id, lines: [{ itemId: item.id, qty: 10, unitPrice: 1000, sourceLineId: open1.lines[0].lineId }] });
  check("the bill clears it to nothing", Math.abs(await waiting(g1.id)) < 0.01, String(await waiting(g1.id)));
  check("the receipt reads fully invoiced", (await getMatchStatus(g1.id))?.state === "FULL", JSON.stringify((await getMatchStatus(g1.id))?.state));
  check("and is no longer offered", !(await getOpenGoodsReceipts(co.id)).some((d) => d.id === g1.id));
  const v1 = n((await sql`select sum(sm.total_cost)::float as v from stock_movement sm where sm.item_id = ${item.id}`)[0].v);
  check("stock still worth 10,000", Math.abs(v1 - 10000) < 0.01, String(v1));

  console.log("\n  2. one box of ten paid at 9,000, one box free\n");
  const g2 = await postGoodsReceipt({ ...at, lines: [{ itemId: item.id, qty: 1, uomId: box.id, unitCost: 9000 }, { itemId: item.id, qty: 1, uomId: box.id, unitCost: 0, focReasonId: free }] });
  const s2 = await shelf(g2.id);
  check("twenty pieces at 450", s2.length === 2 && s2.every((r) => r.qty === 10 && r.unit === 450 && r.cost === 4500), JSON.stringify(s2));
  const o2 = (await getOpenGoodsReceipts(co.id)).find((d) => d.id === g2.id);
  await postPurchaseInvoice({ ...at, goodsReceiptId: g2.id, lines: [{ itemId: item.id, qty: 1, uomId: box.id, unitPrice: 9900, sourceLineId: o2.lines[0].lineId }] });
  const v2 = n((await sql`select sum(sm.total_cost)::float as v from stock_movement sm where sm.item_id = ${item.id}`)[0].v);
  check("  the extra 900 goes onto the goods", Math.abs(v2 - 19900) < 0.01, String(v2));

  console.log("\n  3. a gift with nothing paid for\n");
  const g3 = await postGoodsReceipt({ ...at, lines: [{ itemId: item.id, qty: 3, unitCost: 0, focReasonId: free }] });
  const s3 = await shelf(g3.id);
  check("three on the shelf at nothing, and no journal", s3[0].qty === 3 && s3[0].cost === 0 && !(await sql`select journal_entry_id from document where id = ${g3.id}`)[0].journal_entry_id);
  check("nothing waits for a bill", !(await getOpenGoodsReceipts(co.id)).some((d) => d.id === g3.id));

  console.log("\n  4. refusals, and undoing it\n");
  const why = await refused(() => postGoodsReceipt({ ...at, lines: [{ itemId: item.id, qty: 1, unitCost: 0, focReasonId: gift }] }));
  check("a reason for giving goods away is refused", /supplier FOC reason/.test(why ?? ""), why);
  check("a line with no cost and no reason is refused", /needs a unit cost/.test(await refused(() => postGoodsReceipt({ ...at, lines: [{ itemId: item.id, qty: 1, unitCost: 0 }] })) ?? ""));
  const g4 = await postGoodsReceipt({ ...at, lines: [{ itemId: item.id, qty: 4, unitCost: 500 }, { itemId: item.id, qty: 1, unitCost: 0, focReasonId: free }] });
  await voidDocument({ companyId: co.id, documentId: g4.id, reason: "typed twice", goodsBack: true });
  const v4 = n((await sql`select sum(sm.total_cost)::float as v from stock_movement sm where sm.item_id = ${item.id}`)[0].v);
  check("voided, stock is worth what it was", Math.abs(v4 - v2) < 0.01, String(v4));

  console.log("\n  5. the same on the bill itself, goods arriving with it\n");
  const b5 = await postPurchaseInvoice({ ...at, lines: [{ itemId: item.id, qty: 10, unitPrice: 600 }, { itemId: item.id, qty: 2, unitPrice: 0, focReasonId: free }] });
  const g5 = await postGoodsReceipt({ ...at, sourceDocumentId: b5.id, lines: [{ itemId: item.id, qty: 12, unitCost: 0 }] });
  check("twelve at 500, supplier owed 6,000", (await shelf(g5.id)).every((r) => r.unit === 500 && r.cost === 6000), JSON.stringify(await shelf(g5.id)));

  console.log("\n  6. a free one of another product, beside paid goods: the same share on a receipt as on a bill\n");
  const make = async (code, serial) => (await sql`select id from item where company_id = ${co.id} and code = ${code}`)[0]
    ?? (await sql`insert into item (company_id, item_group_id, serial, code, name, base_uom_id) select company_id, item_group_id, ${serial}, ${code}, ${code + " item"}, base_uom_id from item where id = ${item.id} returning id`)[0];
  const cup = await make("SPF-2", "993");
  await postGoodsReceipt({ ...at, lines: [{ itemId: cup.id, qty: 1, unitCost: 500 }] });
  const mixed = [{ itemId: item.id, qty: 10 }, { itemId: cup.id, qty: 2, focReasonId: free }];
  const g6 = await shelf((await postGoodsReceipt({ ...at, lines: mixed.map((l) => ({ ...l, unitCost: l.focReasonId ? 0 : 1100 })) })).id);
  await postGoodsReceipt({ ...at, lines: [{ itemId: cup.id, qty: 1, unitCost: 500 }] }); // the same last cost again
  const b6 = await postPurchaseInvoice({ ...at, lines: mixed.map((l) => ({ ...l, unitPrice: l.focReasonId ? 0 : 1100 })) });
  const r6 = await shelf((await postGoodsReceipt({ ...at, sourceDocumentId: b6.id, lines: mixed.map((l) => ({ itemId: l.itemId, qty: l.qty, unitCost: 0 })) })).id);
  check("11,000 paid stays 11,000, the free one carries its share", Math.abs(g6[0].cost + g6[1].cost - 11000) < 0.001 && g6[1].cost > 0, JSON.stringify(g6));
  check("receipt first or bill first, the same cost", g6.length === 2 && g6.every((l, i) => Math.abs(l.cost - r6[i].cost) < 1), `${JSON.stringify(g6.map((l) => l.cost))} / ${JSON.stringify(r6.map((l) => l.cost))}`);

  console.log("\n  7. the owner's example: 20 at 10, then 5 free on their own, sell 22\n");
  const pen = await make("SPF-3", "994");
  await postGoodsReceipt({ ...at, lines: [{ itemId: pen.id, qty: 20, unitCost: 10 }] });
  const g7 = await postGoodsReceipt({ ...at, docDate: "2026-11-11", lines: [{ itemId: pen.id, qty: 5, unitCost: 0, focReasonId: free }] });
  const sold = await postSaleWithDelivery({ companyId: co.id, partnerId: cust.id, locationId: loc.id, docDate: "2026-11-12", dueDate: "2026-11-12", paymentType: "CREDIT",
    allowOverCreditLimit: true, creditOverrideReason: "test", lines: [{ itemId: pen.id, qty: 22, unitPrice: 18 }] });
  const [left] = await sql`select sum(qty)::float as q, sum(total_cost)::float as v, -sum(total_cost) filter (where qty < 0)::float as cogs from stock_movement where item_id = ${pen.id}`;
  check("cost of sales 200, three left at nothing", !!sold && left.q === 3 && Math.abs(left.v) < 0.001 && Math.abs(left.cogs - 200) < 0.001, JSON.stringify(left));

  console.log("\n  8. the Discounts & free goods report\n");
  const rep = await discountReport(co.id, "purchases", "2026-11-01", "2026-12-01", null);
  const line = (id) => rep.free.filter((f) => f.document_id === id);
  check("free goods on a receipt are listed", line(g1.id).length === 1 && line(g1.id)[0].category === "FROM_SUPPLIER" && line(g1.id)[0].cost > 0, JSON.stringify(line(g1.id)));
  check("free on its own, at nothing", line(g7.id)[0]?.category === "ALONE" && line(g7.id)[0].cost === 0, JSON.stringify(line(g7.id)));
  check("on a bill, once and not again on its receipt", line(b5.id).length === 1 && line(g5.id).length === 0);
  check("a free box is a box", line(g2.id)[0]?.pack === box.code && rep.totals.freeUnits.includes(`1 ${box.code}`), rep.totals.freeUnits);
  check("a voided receipt is not listed", line(g4.id).length === 0);

  const [tb] = await sql`select coalesce(sum(base_amount), 0)::float as v from journal_line where company_id = ${co.id}`;
  check("trial balance", Math.abs(tb.v) < 0.001, String(tb.v));
  const off = await sql`select * from v_check_inventory_reconciliation where company_id = ${co.id}`;
  check("stock agrees with the ledger", off.every((r) => Object.entries(r).every(([k, v]) => !/diff|gap|variance/.test(k) || Math.abs(n(v)) < 0.01)), JSON.stringify(off).slice(0, 200));
} catch (err) {
  console.error(`\n  error: ${err.stack}\n`); failures++;
} finally {
  await unitsBack?.();
  await releaseTestLock(sql);
  await Promise.all([sql.end({ timeout: 5 }), app.end({ timeout: 5 })]);
}
process.exit(failures === 0 ? 0 : 1);
