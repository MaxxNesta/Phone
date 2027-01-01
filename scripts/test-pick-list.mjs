// Picking lists (0298): the goods of several invoices added up, fixed once printed.
//
//   A  2 cartons and 3 cartons are 5; loose pieces stay loose, and a full carton of them is said
//   B  printed: the list never grows, a later invoice waits for the next one
//   C  pressed twice, two people at once, two warehouses, another branch
//   D  sent in part, sent, voided, cancelled, brought back
//
//   ALLOW_DESTRUCTIVE_TESTS=1 npx tsx scripts/test-pick-list.mjs

import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";
import { unitsOn } from "./units-switch.mjs";

const { sql } = await import("../lib/db.ts");
await takeTestLock(sql, "test-pick-list.mjs");
const P = await import("../lib/posting.ts");
const C = await import("../lib/cod.ts");
const S = await import("../lib/send-goods.ts");
const L = await import("../lib/pick-list.ts");
const { packSize, pickRows } = await import("../lib/pick-rows.ts");

let bad = 0;
const check = (label, ok, got) => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `   (got ${JSON.stringify(got)})`}`); };
const refused = async (f) => { try { await f(); return null; } catch (e) { return String(e.message ?? e); } };

let unitsBack;
try {
  const [co] = await sql`select id, name from company order by created_at limit 1`;
  if (!/\bDEV\b/i.test(String(co.name)) || process.env.ALLOW_DESTRUCTIVE_TESTS !== "1")
    throw new Error(`This suite empties the transaction tables. "${co.name}" must be a DEV database and ALLOW_DESTRUCTIVE_TESTS=1 set.`);
  await resetTransactions(sql);
  const companyId = co.id, tag = String(Date.now() % 100000), day = new Date().toISOString().slice(0, 10);
  const [wh, wh2] = await sql`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit
                               and is_active and parent_id is not null order by code limit 2`;
  const [grp] = await sql`select id from item_group where company_id = ${co.id} limit 1`;
  const [pcs] = await sql`select id from uom where company_id = ${co.id} and code = 'PCS'`;
  const unit = async (code, name) => (await sql`insert into uom (company_id, code, name) values (${co.id}, ${code + tag}, ${name}) returning id`)[0].id;
  const ctn = await unit("C", "Carton"), pkt = await unit("P", "Packet");
  const item = async (name, packs) => {
    const [i] = await sql`insert into item (company_id, item_group_id, code, serial, name, base_uom_id, is_stocked) values (${co.id}, ${grp.id}, ${name + tag}, ${name + tag}, ${name}, ${pcs.id}, true) returning id`;
    unitsBack = await unitsOn(sql);
    for (const [u, f] of packs) await sql`insert into item_uom (company_id, item_id, uom_id, factor) values (${co.id}, ${i.id}, ${u}, ${f})`;
    return i.id;
  };
  const noodle = await item("PLN", [[ctn, 180], [pkt, 30]]), soap = await item("PLS", [[ctn, 24]]);
  const partner = async (code, col) => (await sql`insert into business_partner ${sql({ company_id: co.id, code: code + tag, name: code, [col]: true })} returning id`)[0].id;
  const supplier = await partner("PLX", "is_supplier"), ma = await partner("PLA", "is_customer"), ko = await partner("PLB", "is_customer");
  const [driver] = await sql`insert into driver (company_id, code, name) values (${co.id}, ${"PL" + tag}, 'List driver') returning id`;
  for (const l of [wh, wh2]) await P.postGoodsReceipt({ companyId, locationId: l.id, docDate: day, partnerId: supplier, lines: [{ itemId: noodle, qty: 5000, unitCost: 100 }, { itemId: soap, qty: 1000, unitCost: 100 }] });
  const bill = (partnerId, lines, { cod = false, at = wh.id } = {}) => P.postSalesInvoice({ companyId, locationId: at, docDate: day, dueDate: day, partnerId, toDeliver: true, allowOverCreditLimit: true, creditOverrideReason: "test",
    ...(cod ? { paymentType: "COD", codOnHandover: true } : {}), lines });
  const board = (open, seen = null) => L.pickBoard(companyId, seen, open);
  const make = (ids, seen = null) => sql.begin((tx) => L.makePickList(tx, { companyId, seen, invoiceIds: ids }));
  const say = (b, invoices, itemId) => pickRows(invoices.flatMap((d) => d.lines), b.items).find((r) => r.item.id === itemId)?.units.map((u) => `${u.n} ${u.unit.en}`).join(" + ");
  const nos = (b) => b.toPick.map((d) => d.id);

  console.log("\n  A  added up");
  const one = await bill(ma, [{ itemId: noodle, qty: 2, uomId: ctn, unitPrice: 9000 }, { itemId: soap, qty: 10, unitPrice: 500 }]);
  const two = await bill(ko, [{ itemId: noodle, qty: 3, uomId: ctn, unitPrice: 9000 }, { itemId: noodle, qty: 4, unitPrice: 60 }, { itemId: soap, qty: 14, unitPrice: 500 }], { cod: true });
  let b = await board();
  check("both invoices wait", nos(b).length === 2, nos(b));
  check("2 cartons and 3 cartons are 5, and 4 loose stay 4", say(b, b.toPick, noodle) === "5 Carton + 4 Piece", say(b, b.toPick, noodle));
  const soapRow = pickRows(b.toPick.flatMap((d) => d.lines), b.items).find((r) => r.item.id === soap);
  check("10 and 14 loose are 24 pieces, said to be 1 carton", soapRow.units[0].n === 24 && soapRow.units[0].whole.map((w) => `${w.n} ${w.unit.en}`).join() === "1 Carton", soapRow.units);
  check("pack sizes: 1x6x30 and 1x24", packSize(b.items[noodle].packs) === "1x6x30" && packSize(b.items[soap].packs) === "1x24", [packSize(b.items[noodle].packs), packSize(b.items[soap].packs)]);
  check("terms: credit and collect cash", b.toPick.map((d) => d.terms).join() === "CREDIT,COD", b.toPick.map((d) => d.terms));

  console.log("\n  B  printed, it stays as it is");
  const stock = async () => (await sql`select coalesce(sum(qty_on_hand), 0)::float as q from v_stock_on_hand where item_id = ${noodle}`)[0].q;
  const before = await stock();
  const p1 = await make([one.id, two.id]);
  check("the first list of the day is PL-01, and no stock moved", p1.no === "PL-01" && (await stock()) === before, [p1.no, await stock()]);
  const three = await bill(ma, [{ itemId: noodle, qty: 1, uomId: ctn, unitPrice: 9000 }]);
  b = await board(p1.id);
  check("a new invoice waits for the next list", nos(b).join() === three.id && b.next === "PL-02", [nos(b), b.next]);
  check("the printed list still says 5 cartons, for two invoices", say(b, b.shown.of, noodle) === "5 Carton + 4 Piece" && b.shown.of.length === 2, say(b, b.shown.of, noodle));

  console.log("\n  C  who may take what");
  check("an invoice on a list cannot go on another", /already on a list/.test(await refused(() => make([one.id]))), 0);
  const race = await Promise.allSettled([make([three.id]), make([three.id])]);
  check("printed twice at once: one list", race.filter((r) => r.status === "fulfilled").length === 1, race.map((r) => r.reason?.message ?? r.value));
  const far = await bill(ko, [{ itemId: soap, qty: 1, uomId: ctn, unitPrice: 9000 }], { at: wh2.id }), near = await bill(ko, [{ itemId: soap, qty: 1, uomId: ctn, unitPrice: 9000 }]);
  check("two warehouses are two papers", /different warehouses/.test(await refused(() => make([far.id, near.id]))), 0);
  check("another branch's invoice is not seen or taken", !nos(await board(null, [wh.id])).includes(far.id) && (await refused(() => make([far.id], [wh.id]))) !== null, 0);
  const seesOnly = await refused(() => sql.begin((tx) => L.makePickList(tx, { companyId, seen: null, mine: [wh2.id], invoiceIds: [near.id] })));
  check("seeing every branch is not printing for every branch", /another branch/.test(seesOnly), seesOnly);
  check("nor its list", (await board(p1.id, [wh2.id])).shown === null, 0);

  console.log("\n  D  afterwards");
  const line = async (inv, i) => (await sql`select id from document_line where document_id = ${inv.id} and item_id = ${i} order by line_no`)[0].id;
  const send = (inv, lines) => sql.begin((tx) => S.sendGoods(tx, { companyId, invoiceId: inv.id, docDate: day, by: { driverId: driver.id }, lines }));
  await send(one, [{ lineId: await line(one, noodle), qty: 180 }]);
  b = await board(p1.id);
  check("sent in part: still on its list, not asked for again", !nos(b).includes(one.id) && b.shown.of.find((d) => d.id === one.id).state === "WAITING" && b.shown.sent === 0, b.shown);
  await send(one); const parcel = await send(two);
  b = await board(p1.id);
  check("all sent: 2 of 2, the paper unchanged", b.shown.sent === 2 && say(b, b.shown.of, noodle) === "5 Carton + 4 Piece", b.shown.sent);
  await sql.begin((tx) => C.refused(tx, { companyId, parcelId: parcel.id, reason: "Changed their mind" }));
  const [{ counted }] = await sql`select json_object_agg(source_line_id, base_qty) as counted from document_line where document_id = ${parcel.id}`;
  await sql.begin((tx) => C.receiveReturn(tx, { companyId, parcelId: parcel.id, docDate: day, scanned: [], counted: Object.fromEntries(Object.entries(counted).map(([k, v]) => [k, Number(v)])) }));
  b = await board(p1.id);
  check("brought back: waits to be picked again, the old list stays done", nos(b).includes(two.id) && b.shown.sent === 2, [nos(b).includes(two.id), b.shown.sent]);
  const p3 = await make([two.id, near.id]);
  b = await board(p3.id);
  check("listed again: open on the new list only", !nos(b).includes(two.id) && b.shown.sent === 0 && b.lists.find((l) => l.id === p1.id).sent === 2, b.lists);
  await P.voidDocument({ companyId, documentId: near.id, docDate: day, reason: "test" });
  b = await board(p3.id);
  check("voided after printing: named, and out of the count", b.shown.of.find((d) => d.id === near.id)?.state === "VOIDED" && b.shown.invoices === 1, b.shown);
  await sql`update pick_list set cancelled_at = now() where id = ${p3.id}`;
  b = await board(p3.id);
  check("cancelled: its invoice waits again, its number is not reused", nos(b).includes(two.id) && b.shown.cancelled && b.next === "PL-04", [nos(b), b.next]);
} catch (e) {
  bad++; console.error("  error:", e.stack ?? e);
} finally {
  await unitsBack?.();
  await releaseTestLock(sql);
  await sql.end();
}
console.log(bad ? `\n  ${bad} FAILED\n` : "\n  all passed\n");
process.exitCode = bad ? 1 : 0;
