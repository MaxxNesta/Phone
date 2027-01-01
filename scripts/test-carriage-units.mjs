// Carriage per carton (2026-12-26): so much a carton charges each product for
// its own cartons, whatever they hold; and dated goods received with no batch
// number take the receipt's own.
//
//   ALLOW_DESTRUCTIVE_TESTS=1 npx tsx --env-file=.env.test scripts/test-carriage-units.mjs
//
// Runs inside one transaction that is always rolled back.

import { unitsOn } from "./units-switch.mjs";
import { carriageUnits, perUnitShares } from "../lib/pack-split.ts";
const { sql } = await import("../lib/db.ts");
const P = await import("../lib/posting.ts");
const { courierBill } = await import("../lib/courier-payables.ts");
const { receiptPacks } = await import("../lib/landed-cost-queries.ts");

let failed = 0;
const check = (what, ok, got = "") => { if (!ok) failed++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}${ok ? "" : `  (got ${JSON.stringify(got)})`}`); };
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.01;
class Rollback extends Error {}

const u = (uomId, factor) => ({ uomId, code: uomId.toUpperCase(), factor });
const A = { itemId: "a", qty: 144, base: "PCS", packs: [u("ctn", 72), u("box", 12)] };
const B = { itemId: "b", qty: 72, base: "PCS", packs: [u("ctn", 24)] };
const C = { itemId: "c", qty: 5, base: "PCS", packs: [] };
check("carton, box and piece are three choices", carriageUnits([A]).map((x) => `${x.code} ${x.count}`).join() === "CTN 2,BOX 12,PCS 144", carriageUnits([A]));
check("a mix offers only what they share", carriageUnits([A, B]).map((x) => `${x.code} ${x.count}`).join() === "CTN 5,PCS 216", carriageUnits([A, B]));
check("a product with no packs leaves the piece alone", carriageUnits([A, C]).length === 1);
const part = carriageUnits([{ ...A, qty: 80 }]);
check("part of a carton is offered but not called whole", part.map((x) => `${x.code} ${x.whole}`).join() === "CTN false,BOX false,PCS true", part);
check("less than one carton is not offered as one", carriageUnits([{ ...A, qty: 24 }]).map((x) => x.code).join() === "BOX,PCS");
check("nothing on the form is one choice of none", carriageUnits([]).length === 1 && carriageUnits([])[0].count === 0);
check("each product pays for its own cartons", JSON.stringify(perUnitShares([A, B], "ctn", 4500, 0)) === '[{"itemId":"a","amount":9000},{"itemId":"b","amount":13500}]');

try {
  await sql.begin(async (tx) => {
    const one = async (q) => (await q)[0];
    const co = await one(tx`select id from company order by created_at limit 1`);
    const loc = await one(tx`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active order by code limit 1`);
    const supp = await one(tx`insert into business_partner ${tx({ company_id: co.id, code: "CU-SUP", name: "Supplier", is_supplier: true })} returning id`);
    const grp = await one(tx`insert into item_group (company_id, segment, code, name) values (${co.id}, '96', 'x', 'Carriage test') returning id`);
    const [pcs, ctn, box] = await tx`select id from uom where company_id = ${co.id} order by code limit 3`;
    const mk = async (serial, factor, more = {}) => {
      const { id } = await one(tx`insert into item ${tx({ company_id: co.id, item_group_id: grp.id, serial, code: "x", name: `CU ${serial}`, base_uom_id: pcs.id, ...more })} returning id`);
      await unitsOn(tx);
      if (factor) await tx`insert into item_uom ${tx({ company_id: co.id, item_id: id, uom_id: ctn.id, factor })}`;
      return id;
    };
    const SOAP = await mk("001", 72), JUICE = await mk("002", 24, { tracks_batch: true, tracks_expiry: true }), LOOSE = await mk("003", 0);
    await tx`insert into item_uom ${tx({ company_id: co.id, item_id: SOAP, uom_id: box.id, factor: 12 })}`;
    const day = (await one(tx`select to_char(fn_shop_today(), 'YYYY-MM-DD') as d`)).d;
    const head = { companyId: co.id, partnerId: supp.id, locationId: loc.id, docDate: day };
    const lot = (gr) => tx`select sl.batch_no, to_char(sl.expiry_date, 'YYYY-MM-DD') as expiry from stock_lot sl join stock_movement sm on sm.id = sl.stock_movement_id
                            where sm.document_id = ${gr.id} and sl.item_id = ${JUICE} order by sl.expiry_date`;

    const gr = await P.postGoodsReceipt({ ...head, lines: [
      { itemId: SOAP, uomId: ctn.id, qty: 2, unitCost: 72000 },
      { itemId: JUICE, uomId: ctn.id, qty: 3, unitCost: 24000, batchNo: " ", expiryDate: "2099-01-31" },
    ] }, tx);
    check("a blank batch takes the receipt's number", (await lot(gr))[0]?.batch_no === gr.docNo, [await lot(gr), gr.docNo]);
    const named = await P.postGoodsReceipt({ ...head, lines: [{ itemId: JUICE, qty: 1, unitCost: 1000, batchNo: "L-9", expiryDate: "2099-01-31" }] }, tx);
    check("a typed batch is kept", (await lot(named))[0]?.batch_no === "L-9", await lot(named));
    const why = await tx.savepoint((sp) => P.postGoodsReceipt({ ...head, lines: [{ itemId: JUICE, qty: 1, unitCost: 1000 }] }, sp)).then(() => null, (e) => e.message);
    check("the expiry date is still asked for", /needs the date/.test(why ?? ""), why);
    const bill = await P.postPurchaseWithReceipt({ ...head, dueDate: day, memo: null, reference: null, cashOut: 0, cashAccountId: null,
      lines: [{ itemId: JUICE, qty: 2, unitPrice: 1000, expiryDate: "2099-02-28" }] }, tx);
    const its = await one(tx`select r.id, r.doc_no as "docNo" from document b join document r on r.id = b.source_document_id where b.id = ${bill.id}`);
    check("a bill that takes its goods in uses its receipt's number", (await lot(its))[0]?.batch_no === its.docNo, [await lot(its), its]);

    const shares = async (id) => Object.fromEntries((await tx`select item_id, sum(amount)::float as v from landed_cost_allocation where landed_cost_id = ${id} group by 1`).map((r) => [r.item_id, r.v]));
    const charge = { companyId: co.id, userId: null, partnerId: supp.id, docDate: day, receiptIds: [gr.id] };
    const per = await courierBill(tx, { ...charge, amount: 4500, perUomId: ctn.id, notes: "Courier charge" });
    const got = await shares(per.id);
    check("4,500 a carton is 9,000 on two and 13,500 on three", near(got[SOAP], 9000) && near(got[JUICE], 13500), got);
    const c = await one(tx`select base_amount::float as total, method, description from landed_cost_charge where landed_cost_id = ${per.id}`);
    check("booked at 22,500 and says what it was per", near(c.total, 22500) && /^Courier charge · 4,500 per /.test(c.description), c);
    const cash = await one(tx`select id from account where company_id = ${co.id} and is_cash_account and is_active and coalesce(currency, 'MMK') = 'MMK' order by code limit 1`);
    const two = await courierBill(tx, { ...charge, partnerId: null, amount: 0, paidFromAccountId: cash.id, perUomId: ctn.id, charges: [{ costTypeId: null, amount: 100.4 }] });
    const paid = await one(tx`select sum(c.base_amount)::float as total, bool_and(c.source_journal_line_id is not null) as paid from landed_cost_charge c where landed_cost_id = ${two.id}`);
    const parts = await shares(two.id);
    check("paid now: the money out is what the goods took", paid.paid && near(paid.total, parts[SOAP] + parts[JUICE]), [paid, parts]);

    const mixed = await P.postGoodsReceipt({ ...head, lines: [{ itemId: SOAP, qty: 72, unitCost: 1000 }, { itemId: LOOSE, qty: 5, unitCost: 1000 }] }, tx);
    const no = await tx.savepoint((sp) => courierBill(sp, { ...charge, receiptIds: [mixed.id], amount: 4500, perUomId: ctn.id })).then(() => null, (e) => e.message);
    check("a product with no carton is refused by name, with the way out", /CU 003 is not counted in/.test(no ?? "") && /split by item cost/.test(no ?? ""), no);

    const seen = await receiptPacks(co.id, [gr.id]);
    check("the form's own query runs", seen instanceof Map);
    throw new Rollback();
  });
} catch (e) { if (!(e instanceof Rollback)) { failed++; console.error("  FAIL  crashed", e); } }
await sql.end();
console.log(failed ? `\n  ${failed} failed\n` : "\n  All passed\n");
process.exit(failed ? 1 : 0);
