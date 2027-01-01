// Some arrived bad (2026-12-26): a purchase bill that takes its goods in bills
// and receives all of them and sets the bad ones aside; a receipt counts what
// is left in whole units; dated goods keep their batch when they move.
//
//   ALLOW_DESTRUCTIVE_TESTS=1 npx tsx --env-file=.env.test scripts/test-bad-on-arrival.mjs
//
// Empties the transaction tables: a local database or one named DEV only.

import postgres from "postgres";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";
import { unitParts } from "../lib/pack-split.ts";
import { unitsOn } from "./units-switch.mjs";

const url = process.env.DATABASE_URL;
const sql = postgres(url, { ssl: url.includes("localhost") ? false : "require", prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });
await takeTestLock(sql, "test-bad-on-arrival.mjs");
const P = await import("../lib/posting.ts");
const Q = await import("../lib/queries.ts");
let bad = 0;
const check = (label, ok, detail = "") => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`); };
const near = (a, b, by = 0.01) => Math.abs(Number(a) - Number(b)) <= by;
const refused = async (f) => { try { await f(); return null; } catch (e) { return String(e.message ?? e); } };

let co;
const clean = async () => {
  if (!co) return;
  await sql`delete from item_uom where item_id in (select id from item where company_id = ${co.id} and code like '95%')`;
  await sql`delete from item where company_id = ${co.id} and code like '95%'`;
  await sql`delete from item_group where company_id = ${co.id} and segment = '95'`;
  await sql`delete from business_partner where company_id = ${co.id} and code = 'BA-SUP'`;
};
let unitsBack;
try {
  [co] = await sql`select id, name from company order by created_at limit 1`;
  if (!(url.includes("localhost") || /\bDEV\b/i.test(String(co.name))) || process.env.ALLOW_DESTRUCTIVE_TESTS !== "1") {
    throw new Error("This suite empties the transaction tables: a local or DEV database only, with ALLOW_DESTRUCTIVE_TESTS=1.");
  }
  await resetTransactions(sql);
  await sql`update number_series set next_value = 1`;
  await clean();
  const locs = await sql`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active order by code limit 2`;
  const loc = locs[0].id;
  const [grp] = await sql`insert into item_group (company_id, segment, code, name) values (${co.id}, '95', 'x', 'Bad test') returning id`;
  const [pcs, box, pack] = await sql`select id from uom where company_id = ${co.id} order by code limit 3`;
  const mk = async (serial, more = {}) => (await sql`insert into item ${sql({ company_id: co.id, item_group_id: grp.id, serial, code: "x", name: `BA ${serial}`, base_uom_id: pcs.id, ...more })} returning id`)[0].id;
  const JUICE = await mk("001", { tracks_batch: true, tracks_expiry: true }), CASE = await mk("002"), PHONE = await mk("003", { identity: "SERIAL" });
  unitsBack = await unitsOn(sql);
  for (const i of [JUICE, CASE]) await sql`insert into item_uom ${sql([{ company_id: co.id, item_id: i, uom_id: box.id, factor: 30 }, { company_id: co.id, item_id: i, uom_id: pack.id, factor: 6 }])}`;
  const [{ id: supp }] = await sql`insert into business_partner ${sql({ company_id: co.id, code: "BA-SUP", name: "Supplier", is_supplier: true, payment_terms_days: 30 })} returning id`;
  const today = (await sql`select to_char(fn_shop_today(), 'YYYY-MM-DD') as d`)[0].d;
  const head = { companyId: co.id, partnerId: supp, locationId: loc, docDate: today };
  const at = async (item, where) => Number((await sql`select coalesce(sum(qty), 0) as q from stock_movement where item_id = ${item} and location_id = ${where}`)[0].q);
  const binOf = async () => (await sql`select fn_quarantine_location(${loc}) as id`)[0].id;
  const layers = (item, where) => sql`
    select o.qty_remaining::float as qty, l.batch_no, to_char(l.expiry_date, 'YYYY-MM-DD') as expiry
      from v_stock_lot_open o join stock_lot l on l.id = o.lot_id
     where l.item_id = ${item} and l.location_id = ${where} and o.qty_remaining > 0 order by l.expiry_date nulls last, l.batch_no`;
  const owed = async () => Number((await sql`
    select coalesce(-sum(jl.base_amount), 0) as v from journal_line jl join account a on a.id = jl.account_id
     where jl.partner_id = ${supp} and a.account_type = 'LIABILITY'`)[0].v);

  console.log("\n  Whole units\n");
  const packs = [{ code: "PACK", factor: 6 }, { code: "BOX", factor: 30 }];
  const say = (n, from) => unitParts(n, packs, from).map((p) => `${p.qty} ${p.pack?.code ?? "PCS"}`).join(", ");
  check("3 boxes less a pack are 2 boxes and 4 packs", say(84) === "2 BOX, 4 PACK", say(84));
  check("a line in packs is not turned into boxes", say(84, 6) === "14 PACK", say(84, 6));
  check("the rest is by the piece", say(37) === "1 BOX, 1 PACK, 1 PCS", say(37));

  console.log("\n  On the bill that brings the goods\n");
  await P.postGoodsReceipt({ ...head, lines: [{ itemId: JUICE, qty: 1, uomId: box.id, unitCost: 25_000, batchNo: "OLD", expiryDate: "2027-01-31" }] });
  const line = { itemId: JUICE, qty: 3, uomId: box.id, unitPrice: 30_000, batchNo: "NEW", expiryDate: "2027-06-30" };
  const flaw = (qty, more = {}) => ({ qty, reason: "Broken", outcome: "CREDIT", ...more });
  const none = await refused(() => P.postPurchaseWithReceipt({ ...head, lines: [{ ...line, faulty: flaw(120) }] }));
  check("more bad than arrived is refused", !!none, none ?? "posted");
  check("and nothing of that bill is kept", (await at(JUICE, loc)) === 30);
  const bill = await P.postPurchaseWithReceipt({ ...head, lines: [
    { ...line, faulty: flaw(6) }, { itemId: PHONE, qty: 2, unitPrice: 500_000, serials: ["BA1", "BA2"], faulty: flaw(1, { serials: ["BA2"], reason: "No power", outcome: "REPLACE" }) }] });
  const [doc] = await sql`select gross_total::float as total from document where id = ${bill.id}`;
  check("the bill is for all that arrived", near(doc.total, 1_090_000), String(doc.total));
  const bin = await binOf();
  check("the shelf holds the good ones", (await at(JUICE, loc)) === 30 + 84 && (await at(PHONE, loc)) === 1);
  const inBin = await layers(JUICE, bin);
  check("quarantine holds the bad pack, of the batch that came in", inBin.length === 1 && inBin[0].qty === 6 && inBin[0].batch_no === "NEW" && inBin[0].expiry === "2027-06-30", JSON.stringify(inBin));
  check("the phone set aside is the one named", (await sql`select v.location_id from v_stock_serial v join stock_serial s on s.id = v.serial_id where s.serial_no = 'BA2'`)[0].location_id === bin);
  const [gr] = await sql`select id from document where lifecycle_owner_id = ${bill.id} and doc_type = 'GOODS_RECEIPT'`;
  const found = await Q.rejectedOnReceipt(gr.id);
  const juice = found.find((r) => r.item_id === JUICE);
  check("the receipt lists both, each at its cost a piece", found.length === 2 && near(juice?.piece_cost, 1_000) && Number(juice?.qty) === 6, JSON.stringify(found.map((r) => [r.qty, r.piece_cost, r.reject_reason, r.reject_outcome])));

  console.log("\n  Sent back\n");
  const before = await owed();
  // Another receipt's bad pack in the same bin must not make this one look unreturned.
  await P.postGoodsReceipt({ ...head, lines: [{ itemId: JUICE, qty: 1, uomId: pack.id, unitCost: 6_000, batchNo: "OTHER", expiryDate: "2027-08-31", rejected: { reason: "Broken", outcome: "CREDIT" } }] });
  await P.postPurchaseReturn({ ...head, locationId: bin, sourceDocumentId: bill.id, lines: [{ itemId: JUICE, qty: 1, uomId: pack.id, unitPrice: 6_000 }] });
  check("a pack goes back, the other receipt's stays", (await at(JUICE, bin)) === 6);
  const after = (await Q.rejectedOnReceipt(gr.id)).find((r) => r.item_id === JUICE);
  check("the receipt says it went back, so it is not offered again", Number(after.returned) === 6, `returned ${after.returned} of ${after.qty}`);
  check("the supplier is owed that much less", near(before - await owed(), 6_000), String(before - await owed()));

  console.log("\n  On a goods receipt\n");
  await P.postGoodsReceipt({ ...head, lines: [
    { itemId: CASE, qty: 2, uomId: box.id, unitCost: 3_000 }, { itemId: CASE, qty: 4, uomId: pack.id, unitCost: 600 },
    { itemId: CASE, qty: 1, uomId: pack.id, unitCost: 600, rejected: { reason: "Expired", outcome: "REPLACE" } }] });
  check("2 boxes and 4 packs on the shelf, 1 pack aside", (await at(CASE, loc)) === 84 && (await at(CASE, bin)) === 6);
  check("at the cost of 3 boxes", near((await sql`select sum(total_cost) as v from stock_movement where item_id = ${CASE}`)[0].v, 9_000));

  console.log("\n  Moved between warehouses\n");
  if (locs[1]) {
    await P.postStockTransfer({ companyId: co.id, fromLocationId: loc, toLocationId: locs[1].id, docDate: today, lines: [{ itemId: JUICE, qty: 40 }] });
    const there = await layers(JUICE, locs[1].id);
    check("each batch keeps its number and date", JSON.stringify(there.map((l) => [l.batch_no, l.expiry, l.qty])) === JSON.stringify([["OLD", "2027-01-31", 30], ["NEW", "2027-06-30", 10]]), JSON.stringify(there));
    const [v] = await sql`select (select sum(qty_received * unit_cost) from stock_lot where item_id = ${JUICE} and location_id = ${locs[1].id})::float as lots,
      (select sum(total_cost) from stock_movement where item_id = ${JUICE} and location_id = ${locs[1].id})::float as moved`;
    check("and the layers are worth what moved", near(v.lots, v.moved) && near(v.moved, 35_000), JSON.stringify(v));
  } else console.log("  SKIP  only one warehouse here");
} catch (e) {
  bad++; console.error("\n  FAIL ", e);
} finally {
  await unitsBack?.();
  try { await resetTransactions(sql); await clean(); } catch (e) { console.error("clean up:", e.message); }
  await releaseTestLock(sql); await sql.end();
}
console.log(bad ? `\n  ${bad} FAILED\n` : "\n  All passed\n");
process.exit(bad ? 1 : 0);
