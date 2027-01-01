// Stock sent to another warehouse waits on the way until it is counted in there (0300).
//
//   A  sent: off the shelf, on nobody's shelf, cost in Goods on the Way
//   B  counted in short, then the rest
//   C  came back, and lost
//   D  two transfers on the way at once keep their own cost and batch
//   E  phones by IMEI
//   F  what is refused
//   G  inside one branch it waits too; to quarantine it lands at once; what an order holds stays
//
// One transaction, always rolled back: safe on a database with real data.
//
//   npx tsx scripts/test-stock-transfers.mjs

import { unitsOn } from "./units-switch.mjs";
const { sql } = await import("../lib/db.ts");
const P = await import("../lib/posting.ts");
const T = await import("../lib/transfers.ts");

let failed = 0;
const check = (what, ok, got) => { console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}${ok ? "" : `   (got ${JSON.stringify(got)})`}`); if (!ok) failed++; };
class Rollback extends Error {}

try {
  await sql.begin(async (tx) => {
    const one = async (q) => (await q)[0];
    const companyId = (await one(tx`select id from company order by created_at limit 1`)).id;
    const tag = Date.now() % 100000;
    const place = (code, parent, more = {}) => one(tx`insert into location ${tx({ company_id: companyId, code: code + tag, name: code, parent_id: parent, is_stock_location: !!parent, ...more })} returning id`);
    const north = await place("NORTH", null), south = await place("SOUTH", null);
    const from = await place("NWH", north.id), back = await place("NBACK", north.id), to = await place("SWH", south.id);
    const [grp] = await tx`select id from item_group where company_id = ${companyId} limit 1`;
    const [uom, box] = await tx`select id from uom where company_id = ${companyId} order by code limit 2`;
    const item = (code, more = {}) => one(tx`insert into item ${tx({ company_id: companyId, item_group_id: grp.id, code: code + tag, serial: code + tag, name: code, base_uom_id: uom.id, is_stocked: true, ...more })} returning id`);
    const goods = await item("WAYG"), phone = await item("WAYP", { tracks_serial: true }), dated = await item("WAYD", { tracks_batch: true, tracks_expiry: true });
    await unitsOn(tx);
    await tx`insert into item_uom ${tx({ company_id: companyId, item_id: goods.id, uom_id: box.id, factor: 12 })}`;
    const supplier = await one(tx`insert into business_partner ${tx({ company_id: companyId, code: "WS" + tag, name: "Way supplier", is_supplier: true })} returning id`);
    const imei = [0, 1, 2].map((i) => `37${String(tag).padStart(5, "0")}${String(i).padStart(8, "0")}`);
    const NOV = "2026-11-20", SENT = "2026-11-30", GOT = "2026-12-02";
    await P.postGoodsReceipt({ companyId, partnerId: supplier.id, locationId: from.id, docDate: NOV,
      lines: [{ itemId: goods.id, qty: 100, unitCost: 100 }, { itemId: phone.id, qty: 3, unitCost: 5000, serials: imei },
              { itemId: dated.id, qty: 10, unitCost: 100, batchNo: "OLD", expiryDate: "2027-06-30" }] }, tx);
    await P.postGoodsReceipt({ companyId, partnerId: supplier.id, locationId: back.id, docDate: NOV,
      lines: [{ itemId: dated.id, qty: 10, unitCost: 300, batchNo: "NEW", expiryDate: "2028-06-30" }] }, tx);

    const acct = { way: (await one(tx`select account_id as a from system_account where company_id = ${companyId} and role = 'GOODS_BETWEEN_BRANCHES'`)).a,
                   stock: (await one(tx`select fn_resolve_account_for_item(${companyId}, 'INVENTORY', ${goods.id}) as a`)).a };
    /** Ledger value under one branch, or everywhere. */
    const book = async (k, branch) => Math.round((await one(tx`
      with recursive tree as (select id from location where id = ${branch ?? north.id} union all select l.id from location l join tree on l.parent_id = tree.id)
      select coalesce(sum(jl.base_amount), 0)::float as v from journal_line jl where jl.account_id = ${acct[k]} and jl.location_id in (select id from tree)`)).v);
    const shelf = async (i, l) => Number((await one(tx`select fn_qty_on_hand(${companyId}, ${i.id}, ${l.id}) as q`)).q);
    const attempt = (fn) => tx.savepoint(fn).then(() => "posted", (e) => e.message);
    const send = (lines, more = {}) => T.sendTransfer(tx, { mine: null, companyId, fromLocationId: from.id, toLocationId: to.id, docDate: SENT, lines, ...more });
    const receive = (t, lines, more = {}) => (s) => T.receiveTransfer(s, { companyId, transferId: t.id, docDate: GOT, lines, ...more });
    const way = (t) => T.transferOnWay(t.id, tx);
    const state = async (t) => { const w = await way(t); return T.wayState({ ...w, sent: (await one(tx`select sum(base_qty)::float as q from document_line where document_id = ${t.id}`)).q }); };

    console.log("\n  A  sent to another branch, 2 boxes of 12");
    const stock0 = await book("stock");
    const a = await send([{ itemId: goods.id, qty: 2, uomId: box.id }]);
    check("it waits for the other branch", a.waits && (await state(a)) === "WAY", a);
    check("off the sender's shelf, not on the receiver's", (await shelf(goods, from)) === 76 && (await shelf(goods, to)) === 0, [await shelf(goods, from), await shelf(goods, to)]);
    check("2,400 left Inventory and is on the way, still under the sender", (await book("stock")) === stock0 - 2400 && (await book("way")) === 2400, [await book("stock"), await book("way")]);
    const wa = await way(a), la = wa.open[0];
    check("the line says 24 pieces in boxes of 12", la.qty === 24 && la.factor === 12 && !!la.pack, la);
    const sold = await attempt((s) => P.postSalesInvoice({ companyId, partnerId: supplier.id, locationId: wa.binId, docDate: GOT, dueDate: GOT, paymentType: "CREDIT", lines: [{ itemId: goods.id, qty: 1, unitPrice: 200 }] }, s));
    check("nobody can sell it from there", sold !== "posted", sold);

    console.log("\n  B  counted in short, then the rest");
    await receive(a, [{ lineId: la.lineId, qty: 12 }])(tx);
    check("12 of 24 arrived: short", (await state(a)) === "SHORT" && (await shelf(goods, to)) === 12 && (await way(a)).open[0].qty === 12, await way(a));
    check("half the cost moved to the receiver's Inventory", (await book("way")) === 1200 && (await book("stock", south.id)) === 1200, [await book("way"), await book("stock", south.id)]);
    const ways = (await T.waysBetween(companyId, tx)).filter((x) => x.item_id === goods.id);
    check("the Stock page counts the other 12, out of one and into the other", ways.length === 1 && ways[0].qty === 12 && ways[0].from_id === from.id && ways[0].to_id === to.id, ways);
    const over = await attempt(receive(a, [{ lineId: la.lineId, qty: 13 }]));
    check("more than is on the way is refused", /no more than that/.test(over), over);
    const twice = await attempt(receive(a, [{ lineId: la.lineId, qty: 7 }, { lineId: la.lineId, qty: 7 }]));
    check("nor by naming the line twice", /no more than that/.test(twice), twice);
    await receive(a, [{ lineId: la.lineId, qty: 12 }])(tx);
    check("all of it: arrived, nothing on the way", (await state(a)) === "ARRIVED" && (await book("way")) === 0 && (await shelf(goods, to)) === 24, await way(a));
    const again = await attempt(receive(a, [{ lineId: la.lineId, qty: 1 }]));
    check("confirmed twice is refused", /still on the way/.test(again), again);
    const pack = await one(tx`select entered_qty::float as q, conversion_factor::float as f from document_line where document_id = ${(await way(a)).steps[0].id}`);
    check("a whole box counted in stays a box", pack.q === 1 && pack.f === 12, pack);

    console.log("\n  C  came back, and lost");
    const c = await send([{ itemId: goods.id, qty: 10 }]);
    await receive(c, [{ lineId: (await way(c)).open[0].lineId, qty: 6 }])(tx);
    const noWhy = await attempt((s) => T.transferCameBack(s, { companyId, transferId: c.id, docDate: GOT, reason: " " }));
    check("a reason is asked", /Say why/.test(noWhy), noWhy);
    const shelfC = await shelf(goods, from);
    await T.transferCameBack(tx, { companyId, transferId: c.id, docDate: GOT, reason: "Not needed" });
    check("the 4 left are on the sender's shelf again, the transfer finished", (await shelf(goods, from)) === shelfC + 4 && (await state(c)) === "ARRIVED" && (await book("way")) === 0, await way(c));
    const l = await send([{ itemId: goods.id, qty: 5 }]);
    const lost = await T.transferLost(tx, { companyId, transferId: l.id, docDate: GOT, reason: "Fell off the truck" });
    const [cost] = await tx`select a.name, jl.base_amount::float as v from document d join journal_line jl on jl.journal_entry_id = d.journal_entry_id join account a on a.id = jl.account_id
                             where d.id = ${lost.id} and jl.base_amount > 0`;
    check("lost: 500 charged to the sender's damage, nothing on the way", (await state(l)) === "LOST" && cost.v === 500 && /damage/i.test(cost.name) && (await book("way")) === 0, cost);

    console.log("\n  D  two transfers of one item, two batches, two costs");
    const d1 = await send([{ itemId: dated.id, qty: 5 }]);
    await P.postStockTransfer({ companyId, fromLocationId: back.id, toLocationId: from.id, docDate: SENT, lines: [{ itemId: dated.id, qty: 10 }] }, tx);
    const d2 = await send([{ itemId: dated.id, qty: 5, batches: [{ batchNo: "NEW", expiryDate: "2028-06-30", qty: 5 }] }]);
    await receive(d2, [{ lineId: (await way(d2)).open[0].lineId, qty: 5 }])(tx);
    const [got] = await tx`select batch_no, unit_cost::float as cost, qty_received::float as q from stock_lot where location_id = ${to.id} and item_id = ${dated.id}`;
    check("the second arrives first, with its own batch and cost", got.batch_no === "NEW" && got.cost === 300 && got.q === 5, got);
    check("the first is still on the way at its own cost", (await book("way")) === 500 && (await state(d1)) === "WAY", await book("way"));

    console.log("\n  E  phones");
    const e = await send([{ itemId: phone.id, qty: 2, serials: imei.slice(0, 2) }]), le = (await way(e)).open[0];
    const noImei = await attempt(receive(e, [{ lineId: le.lineId, qty: 1 }])), wrong = await attempt(receive(e, [{ lineId: le.lineId, qty: 1, serials: [imei[2]] }]));
    check("one of two needs its IMEI, and one that was sent", /IMEI/.test(noImei) && /IMEI/.test(wrong), [noImei, wrong]);
    await receive(e, [{ lineId: le.lineId, qty: 1, serials: [imei[1]] }])(tx);
    check("the other phone is the one still on the way", JSON.stringify((await way(e)).open[0].serials) === JSON.stringify([imei[0]]), (await way(e)).open);

    console.log("\n  F  refused");
    const early = await attempt(receive(e, [{ lineId: le.lineId, qty: 1 }], { docDate: NOV })), ahead = await attempt(receive(e, [{ lineId: le.lineId, qty: 1 }], { docDate: "2099-01-01" }));
    check("not before it was sent, not after today", /was sent on/.test(early) && /after today/.test(ahead), [early, ahead]);
    const bin = await attempt((s) => T.sendTransfer(s, { mine: null, companyId, fromLocationId: wa.binId, toLocationId: to.id, docDate: SENT, lines: [{ itemId: phone.id, qty: 1, serials: [imei[0]] }] }));
    check("goods on the way are not transferred again", /on the way/.test(bin), bin);
    const alien = await attempt((s) => T.receiveTransfer(s, { companyId: supplier.id, transferId: e.id, docDate: GOT, lines: [{ lineId: le.lineId, qty: 1 }] }));
    check("another company's transfer is not found", /not waiting/.test(alien), alien);

    console.log("\n  G  inside one branch");
    const g = await send([{ itemId: goods.id, qty: 3 }], { toLocationId: back.id }), north0 = await book("stock");
    check("it waits to be confirmed there too", g.waits && (await state(g)) === "WAY" && (await shelf(goods, back)) === 0, g);
    await receive(g, [{ lineId: (await way(g)).open[0].lineId, qty: 3 }])(tx);
    check("confirmed: on the other shelf, its cost in the same branch's Inventory", (await state(g)) === "ARRIVED" && (await shelf(goods, back)) === 3 && (await book("stock")) === north0 + 300, [await shelf(goods, back), await book("stock"), north0]);
    const quarantine = await place("SQRT", to.id, { is_quarantine: true });
    const q = await send([{ itemId: goods.id, qty: 1 }], { toLocationId: quarantine.id, memo: "Cracked" });
    check("and so does quarantine", !q.waits && (await shelf(goods, quarantine)) === 1, q);
    const northOnly = new Set([from.id, back.id]);
    const pushed = await attempt((s) => T.sendTransfer(s, { mine: northOnly, companyId, fromLocationId: from.id, toLocationId: quarantine.id, docDate: SENT, memo: "Cracked", lines: [{ itemId: goods.id, qty: 1 }] }));
    check("but not into another branch's, for somebody who works only here", /another branch/.test(pushed), pushed);
    const asked = await attempt((s) => T.sendTransfer(s, { mine: northOnly, companyId, fromLocationId: from.id, toLocationId: to.id, docDate: SENT, lines: [{ itemId: goods.id, qty: 1 }] }));
    check("they may still send to its warehouse, which confirms", asked === "posted", asked);

    const left = await shelf(goods, from);
    const tooMany = await attempt((s) => T.sendTransfer(s, { mine: null, companyId, fromLocationId: from.id, toLocationId: back.id, docDate: SENT, lines: [{ itemId: goods.id, qty: left + 1 }] }));
    check("more than is there is refused", /Not enough/.test(tooMany), tooMany);
    const order = await P.postSalesOrder({ companyId, partnerId: supplier.id, locationId: from.id, docDate: SENT, lines: [{ itemId: goods.id, qty: left, unitPrice: 200 }] }, tx);
    const kept = await attempt((s) => T.sendTransfer(s, { mine: null, companyId, fromLocationId: from.id, toLocationId: back.id, docDate: SENT, lines: [{ itemId: goods.id, qty: 1 }] }));
    check("nor what an order holds, and it says which order", kept.includes(order.docNo), kept);
    const aside = await place("NQRT", from.id, { is_quarantine: true });
    check("a broken one still goes to quarantine", (await attempt((s) => T.sendTransfer(s, { mine: null, companyId, fromLocationId: from.id, toLocationId: aside.id, docDate: SENT, memo: "Cracked", lines: [{ itemId: goods.id, qty: 1 }] }))) === "posted", 0);

    const [bad] = await tx`select gl_balance::float as gl, stock_value::float as st from v_check_inventory_reconciliation where company_id = ${companyId}`;
    check("stock and ledger agree at the end", !bad, bad);
    throw new Rollback();
  });
} catch (e) { if (!(e instanceof Rollback)) { console.error(e); failed++; } }
await sql.end();
console.log(failed ? `\n${failed} failed` : "\nAll passed");
process.exit(failed ? 1 : 0);
