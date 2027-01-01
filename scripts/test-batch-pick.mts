// Choosing the batches a sale takes: earliest expiry by default, exactly the
// ones named when somebody chose. Rolled back, so it leaves nothing.
//
//   npx tsx --env-file=.env.test scripts/test-batch-pick.mts
import postgres from "postgres";
import { allocate, batchesHere, takePicks } from "../lib/batch-pick.ts";
import { unitsOn } from "./units-switch.mjs";
const url = process.env.DATABASE_URL!;
const sql = postgres(url, { ssl: /localhost|127\.0\.0\.1/.test(url) ? false : "require", prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });
const P = await import("../lib/posting.ts");
let bad = 0;
const check = (label: string, ok: boolean, d: unknown = "") => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}  ${d}`); };
class Rollback extends Error {}

const layer = (batch_no: string, expiry_date: string, qty: number) => ({ item_id: "i", location_id: "l", batch_no, expiry_date, qty: String(qty) });
const shelf = batchesHere([layer("N", "2027-01-10", 10), layer("F", "2027-09-01", 30), layer("N", "2027-01-10", 5)], "i", "l", "2026-12-25");
const say = (m: ReturnType<typeof allocate>) => JSON.stringify([...m].sort((a, b) => a[0] - b[0]).map(([k, v]) => [k, v.takes.map((t) => t.batchNo + t.qty).join("+"), v.missing]));
check("one batch received twice is one line, with its days left", shelf.length === 2 && shelf[0].qty === 15 && shelf[0].days === 16, JSON.stringify(shelf[0]));
check("unchosen, the earliest expiry goes first", say(allocate([{ key: 1, need: 20 }], shelf)) === '[[1,"N15+F5",0]]');
check("a chosen batch is served before the lines above it", say(allocate([{ key: 1, need: 20 }, { key: 2, need: 10, chosen: ["N|2027-01-10"] }], shelf)) === '[[1,"N5+F15",0],[2,"N10",0]]');
check("a chosen batch that is too small says what is missing", say(allocate([{ key: 1, need: 20, chosen: ["N|2027-01-10"] }], shelf)) === '[[1,"N15",5]]');
const parts = [{ batchNo: "N", expiryDate: null, qty: 15 }, { batchNo: "F", expiryDate: null, qty: 5 }];
check("a line posted in parts shares out its batches", JSON.stringify([takePicks(parts, 18), takePicks(parts, 2)].map((x) => x.map((p) => p.batchNo + p.qty).join("+"))) === '["N15+F3","F2"]');

try {
  await sql.begin(async (tx) => {
    const [co] = await tx`select id from company order by created_at limit 1`;
    const [loc] = await tx`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active order by code limit 1`;
    const [grp] = await tx`select id from item_group where company_id = ${co.id} and not purchase_only limit 1`;
    const uoms = await tx`insert into uom (company_id, code, name) values (${co.id}, 'ZZP', 'Probe piece'), (${co.id}, 'ZZC', 'Probe carton') returning id`;
    const [pc, ctn] = [uoms[0].id, uoms[1].id];
    const [item] = await tx`insert into item (company_id, item_group_id, code, name, base_uom_id, serial, is_stocked, identity, code_is_manual, tracks_batch, tracks_expiry)
      values (${co.id}, ${grp.id}, 'CHK-BATCH', 'Batch probe', ${pc}, 'CHK-BATCH', true, 'NONE', true, true, true) returning id`;
    await unitsOn(tx);
    await tx`insert into item_uom (company_id, item_id, uom_id, factor) values (${co.id}, ${item.id}, ${ctn}, 12)`;
    const [cust] = await tx`insert into business_partner (company_id, code, name, is_customer) values (${co.id}, 'CHK-BC', 'Probe shop', true) returning id`;
    const [supp] = await tx`insert into business_partner (company_id, code, name, is_supplier) values (${co.id}, 'CHK-BS', 'Probe supplier', true) returning id`;
    const day = "2026-12-01", b = { companyId: co.id as string, locationId: loc.id as string, docDate: day };
    // Far is received first and costs 100; Near arrives later, expires sooner and costs 200.
    for (const [batchNo, expiryDate, unitCost] of [["FAR", "2027-09-01", 1200], ["NEAR", "2027-01-10", 2400]] as const)
      await P.postGoodsReceipt({ ...b, partnerId: supp.id, lines: [{ itemId: item.id, qty: 10, uomId: ctn, unitCost, batchNo, expiryDate }] }, tx);
    const far = (qty: number) => ({ batchNo: "FAR", expiryDate: "2027-09-01", qty }), near = (qty: number) => ({ batchNo: "NEAR", expiryDate: "2027-01-10", qty });
    const sell = (x: typeof tx, lines: unknown[]) => P.postSaleWithDelivery({ ...b, partnerId: cust.id, dueDate: day, paymentType: "CREDIT", allowOverCreditLimit: true, creditOverrideReason: "probe",
      lines: lines.map((l) => ({ itemId: item.id, unitPrice: 5000, ...(l as object) })) } as never, x as never);
    /** What an invoice took, batch by batch, and what it cost. */
    const took = async (id: string) => {
      const rows = await tx`select l.batch_no as n, sum(c.qty)::float as q, sum(c.qty * c.unit_cost)::float as v
        from document d join document dv on dv.id = d.source_document_id join stock_movement m on m.document_id = dv.id
        join stock_lot_consumption c on c.stock_movement_id = m.id join stock_lot l on l.id = c.lot_id
        where d.id = ${id} group by l.batch_no order by 1`;
      return rows.map((r) => `${r.n} ${r.q} = ${r.v}`).join(", ");
    };
    const refused = async (label: string, want: RegExp, f: (x: typeof tx) => Promise<unknown>) => {
      let m = ""; try { await tx.savepoint((x) => f(x as never)); } catch (e) { m = (e as Error).message; }
      check(label, want.test(m), m.slice(0, 140));
    };

    const auto = await sell(tx, [{ qty: 1, uomId: ctn }]);
    check("nothing chosen: the batch expiring first leaves, at its cost", (await took(auto.id)) === "NEAR 12 = 2400", await took(auto.id));
    const one = await sell(tx, [{ qty: 2, uomId: ctn, batches: [far(24)] }]);
    check("2 cartons of the batch chosen leave at that batch's cost", (await took(one.id)) === "FAR 24 = 2400", await took(one.id));
    const two = await sell(tx, [{ qty: 30, batches: [far(10), near(20)] }]);
    check("30 pieces over two batches", (await took(two.id)) === "FAR 10 = 1000, NEAR 20 = 4000", await took(two.id));
    await refused("a batch with too few left is refused by name", /Batch NEAR has only 88 left here, not 90/, (x) => sell(x, [{ qty: 90, batches: [near(90)] }]));
    await refused("a batch nobody has is refused", /Batch GONE has only 0 left/, (x) => sell(x, [{ qty: 1, batches: [{ batchNo: "GONE", expiryDate: null, qty: 1 }] }]));
    await refused("batches must add up to the line: 2 cartons are 24 pieces", /do not add up/, (x) => sell(x, [{ qty: 2, uomId: ctn, batches: [far(2)] }]));
    await refused("a thousand crumbs of a batch nobody has cannot stand in for a line", /Batch GONE has only 0 left/, (x) => sell(x, [{ qty: 0.1, batches: Array.from({ length: 1000 }, () => ({ batchNo: "GONE", expiryDate: null, qty: 0.0001 })) }]));
    await refused("a crumb too small to count is refused", /no quantity/, (x) => sell(x, [{ qty: 1, batches: [near(1), near(0.00001)] }]));
    await refused("two lines cannot take the same last units", /Batch NEAR has only 28 left here/, (x) => sell(x, [{ qty: 60, batches: [near(60)] }, { qty: 40, batches: [near(40)] }]));

    const dv = await P.postDelivery({ ...b, partnerId: cust.id, lines: [{ itemId: item.id, qty: 5, batches: [far(5)] }] }, tx);
    const [dl] = await tx`select l.batch_no as n, sum(c.qty)::float as q from stock_movement m join stock_lot_consumption c on c.stock_movement_id = m.id join stock_lot l on l.id = c.lot_id where m.document_id = ${dv.id} group by 1`;
    check("a delivery on its own takes the batch chosen", dl.n === "FAR" && dl.q === 5, JSON.stringify(dl));

    await P.amendInvoice({ companyId: co.id, documentId: one.id, reason: "probe price", invoice: { ...b, partnerId: cust.id, dueDate: day, paymentType: "CREDIT", allowOverCreditLimit: true, creditOverrideReason: "probe",
      lines: [{ itemId: item.id, qty: 2, uomId: ctn, unitPrice: 4500 }] } } as never, tx);
    const [v2] = await tx`select id, gross_total::float as g from document where supersedes_document_id = ${one.id}`;
    check("a corrected price keeps the batch that left", v2.g === 9000 && (await took(v2.id)) === "FAR 24 = 2400", `${v2.g} ${await took(v2.id)}`);
    const [st] = await tx`select sum(qty_remaining)::float as q, sum(qty_remaining * unit_cost)::float as v from v_stock_lot_open where item_id = ${item.id}`;
    check("the shelf holds what is left, at its cost", st.q === 169 && st.v === 81 * 100 + 88 * 200, JSON.stringify(st));
    throw new Rollback();
  });
} catch (e) { if (!(e instanceof Rollback)) { bad++; console.log("  FAIL  stopped:", (e as Error).message); } }
await sql.end();
console.log(bad ? `\n${bad} failed` : "\nall passed");
process.exit(bad ? 1 : 0);
