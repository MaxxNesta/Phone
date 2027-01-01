// Sold at purchase price (0295): every line charged the cost of what leaves,
// profit nought, no discount or free goods, kept out of the shop's margin.
//
//   ALLOW_DESTRUCTIVE_TESTS=1 npx tsx --env-file=.env.test scripts/test-at-cost.mjs
//
// Empties the transaction tables: a local database or one named DEV only.
// Makes its own items and partners (codes 96…, AC-…) and removes them.

import postgres from "postgres";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";
import { unitsOn } from "./units-switch.mjs";

const url = process.env.DATABASE_URL;
const sql = postgres(url, { ssl: url.includes("localhost") ? false : "require", prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });
await takeTestLock(sql, "test-at-cost.mjs");
const P = await import("../lib/posting.ts");
const { phoneSales, atCostSales } = await import("../lib/phone.ts");
const { getSalesOverview } = await import("../lib/queries.ts");

let bad = 0;
const check = (label, ok, detail = "") => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`); };
const near = (a, b, by = 0.01) => Math.abs(Number(a) - Number(b)) <= by;
const refused = async (f) => { try { await f(); return null; } catch (e) { return String(e.message ?? e); } };

let co;
const cleanMasters = async () => {
  if (!co) return;
  await sql`delete from item_uom where item_id in (select id from item where company_id = ${co.id} and code like '96%')`;
  await sql`delete from item where company_id = ${co.id} and code like '96%'`;
  await sql`delete from item_group where company_id = ${co.id} and segment = '96'`;
  await sql`delete from business_partner where company_id = ${co.id} and code in ('AC-SUP', 'AC-CUST', 'AC-SHOP')`;
};
let unitsBack;
try {
  [co] = await sql`select id, name from company order by created_at limit 1`;
  if (!(url.includes("localhost") || /\bDEV\b/i.test(String(co.name))) || process.env.ALLOW_DESTRUCTIVE_TESTS !== "1") {
    throw new Error("This suite empties the transaction tables: a local or DEV database only, with ALLOW_DESTRUCTIVE_TESTS=1.");
  }
  await resetTransactions(sql);
  await sql`update number_series set next_value = 1`;
  await cleanMasters();

  const [loc] = await sql`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active order by code limit 1`;
  const [grp] = await sql`insert into item_group (company_id, segment, code, name) values (${co.id}, '96', 'x', 'At cost test') returning id`;
  const [uom, box] = await sql`select id from uom where company_id = ${co.id} order by code limit 2`;
  const mk = async (serial, name, more = {}) => (await sql`insert into item ${sql({ company_id: co.id, item_group_id: grp.id, serial, code: "x", name, base_uom_id: uom.id, ...more })} returning id`)[0].id;
  const PHONE = await mk("001", "AC phone", { identity: "SERIAL" }), CASE = await mk("002", "AC case"), FIX = await mk("003", "AC repair", { is_stocked: false });
  unitsBack = await unitsOn(sql);
  await sql`insert into item_uom (company_id, item_id, uom_id, factor) values (${co.id}, ${CASE}, ${box.id}, 5)`;
  const partner = async (x) => (await sql`insert into business_partner ${sql({ company_id: co.id, payment_terms_days: 30, ...x })} returning id`)[0].id;
  const supp = await partner({ code: "AC-SUP", name: "AC supplier", is_supplier: true });
  const cust = await partner({ code: "AC-CUST", name: "Outside branch", is_customer: true, at_cost: true });
  const shop = await partner({ code: "AC-SHOP", name: "Shop customer", is_customer: true });
  const today = (await sql`select to_char(fn_shop_today(), 'YYYY-MM-DD') as d`)[0].d;
  const receive = (lines) => P.postGoodsReceipt({ companyId: co.id, partnerId: supp, locationId: loc.id, docDate: today, lines });
  await receive([{ itemId: PHONE, qty: 1, unitCost: 700_000, serials: ["AC0001"] }, { itemId: PHONE, qty: 2, unitCost: 650_000, serials: ["AC0002", "AC0003"] }]);
  await receive([{ itemId: CASE, qty: 3, unitCost: 1_000 }]);
  await receive([{ itemId: CASE, qty: 30, unitCost: 1_300 }]);
  const phones = (qty, serials, unitPrice) => ({ itemId: PHONE, qty, serials, unitPrice });
  const sale = (lines, more = {}) => ({ companyId: co.id, partnerId: cust, locationId: loc.id, docDate: today, dueDate: today, atCost: true, lines, ...more });
  const booked = async (id) => (await sql`
    select coalesce(-sum(jl.base_amount) filter (where a.account_type = 'REVENUE'), 0)::float as revenue,
           coalesce(sum(jl.base_amount) filter (where a.account_type = 'COGS'), 0)::float as cost
      from journal_line jl join account a on a.id = jl.account_id join journal_entry je on je.id = jl.journal_entry_id
     where je.source_id in (select id from document where id = ${id} or lifecycle_owner_id = ${id})`)[0];
  const docOf = async (id) => (await sql`select at_cost, gross_total::float as total, status from document where id = ${id}`)[0];

  console.log("\n  The price is what leaves\n");
  const price = (lines) => P.previewAtCost(co.id, loc.id, lines);
  const seen = await price([phones(1, ["AC0002"], 0), phones(2, ["AC0001", "AC0003"], 0), phones(2, ["AC0001"], 0), { itemId: FIX, qty: 1, unitPrice: 0 }]);
  check("a phone costs what that phone cost", near(seen[0], 650_000), String(seen[0]));
  check("two phones share their own two costs", near(seen[1], 675_000), String(seen[1]));
  check("a phone short of an IMEI has no price yet, a service never", seen[2] === null && seen[3] === null);
  const mixed = await price([{ itemId: CASE, qty: 1, uomId: box.id, unitPrice: 0 }, { itemId: CASE, qty: 2, unitPrice: 0 }]);
  // 3 at 1,000 and 4 at 1,300 = 8,200 over 7 pieces.
  check("two lines of one item add up to what leaves, boxes and pieces", near(mixed[0] + 2 * mixed[1], 8_200, 0.01), JSON.stringify(mixed));
  check("looking moves nothing", (await sql`select 1 from stock_movement where qty < 0`).length === 0);

  console.log("\n  Posting\n");
  const a = await P.postRetailSale(sale([phones(2, ["AC0001", "AC0003"], seen[1]), { itemId: CASE, qty: 1, uomId: box.id, unitPrice: mixed[0] }, { itemId: CASE, qty: 2, unitPrice: mixed[1] }]));
  const ab = await booked(a.id);
  check("customer takes now: revenue is cost, profit 0", near(ab.revenue, ab.cost, 1) && near(ab.cost, 1_358_200), JSON.stringify(ab));
  check("the invoice says so", (await docOf(a.id)).at_cost === true && near((await docOf(a.id)).total, 1_358_200, 1));
  const b = await P.postSaleWithDelivery(sale([phones(1, ["AC0002"], 650_000)]));
  const bb = await booked(b.id);
  check("dispatched now: the same", near(bb.revenue, 650_000) && near(bb.cost, 650_000), JSON.stringify(bb));

  console.log("\n  Refused\n");
  const cases = (more) => [{ itemId: CASE, qty: 1, unitPrice: 1_300, ...more }];
  const why = async (label, input, words) => { const r = await refused(() => P.postRetailSale(input)); check(label, !!r && r.includes(words), r ?? "posted"); };
  await why("another price", sale(cases({ unitPrice: 1_500 })), "check the total and post again");
  await why("a line discount", sale(cases({ discountPct: 5 })), "take the discount off");
  await why("a voucher", sale(cases(), { voucherDiscountAmount: 100 }), "take the discount off");
  const [foc] = await sql`select id from foc_reason where company_id = ${co.id} and applies_to = 'SALE' limit 1`;
  await why("something free", sale([...cases(), { itemId: CASE, qty: 1, unitPrice: 0, focReasonId: foc.id }]), "remove the free quantity");
  await why("more than is here", sale(cases({ qty: 500 })), "");
  check("deliver later", !!(await refused(() => P.postSaleWithDelivery(sale(cases(), { toDeliver: true })))));

  console.log("\n  The reports\n");
  await P.postRetailSale(sale([{ itemId: CASE, qty: 2, unitPrice: 2_000 }], { partnerId: shop, atCost: false }));
  const report = (await phoneSales(co.id, today, today, "model", false))[0];
  check("sales and margin hold the shop sale alone", near(report.revenue, 4_000) && near(report.gross_profit, 1_400), JSON.stringify(report));
  const over = (await getSalesOverview(co.id, today, today)).now;
  check("so does the sales report", near(over.net, 4_000) && near(over.cost, 2_600), JSON.stringify([over.net, over.cost]));
  const apart = await atCostSales(co.id, today, today);
  check("the others are said apart", apart.invoices === 2 && near(apart.amount, 2_008_200, 1), JSON.stringify(apart));

  console.log("\n  Undone\n");
  await P.voidDocument({ documentId: b.id, reason: "test", goodsBack: true });
  const [rev] = await sql`select at_cost from document where reverses_document_id = ${b.id}`;
  check("its void carries the mark", rev?.at_cost === true);
  const after = (await getSalesOverview(co.id, today, today)).now;
  check("and the reports do not move", near(after.net, 4_000) && near(after.cost, 2_600), JSON.stringify([after.net, after.cost]));
  check("the phone is back at its cost", near((await price([phones(1, ["AC0002"], 0)]))[0], 650_000));
} catch (e) {
  bad++; console.error("\n  FAIL ", e);
} finally {
  await unitsBack?.();
  try { await resetTransactions(sql); await cleanMasters(); } catch (e) { console.error("clean up:", e.message); }
  await releaseTestLock(sql); await sql.end();
}
console.log(bad ? `\n  ${bad} FAILED\n` : "\n  All passed\n");
process.exit(bad ? 1 : 0);
