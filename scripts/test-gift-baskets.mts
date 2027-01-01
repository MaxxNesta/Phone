// Gift baskets (0303): bundled from goods on the shelf, sold like any product, taken apart again.
//
//   A  a new basket: its code, category and list
//   B  bundling: cost, batch, expiry, and goods that expire too soon stay out
//   C  what is refused: not enough, held for an order, phones, a basket inside itself
//   D  sold, returned, sold and voided: the batch and the expiry stay with it
//   E  moved to another warehouse and unbundled there
//   F  unbundled with something broken and the packing thrown away, twice, after the list changed
//   G  voids, both ways, and when they are refused
//   H  a later bill that corrects the cost follows the goods into the baskets and out again
//   I  pressed twice, and two people at once
//   J  the reports: nothing bundled is new stock, only what broke has gone
//   K  the same goods bought at two prices share the cost evenly; the list printed on the invoice
//
//   ALLOW_DESTRUCTIVE_TESTS=1 npx tsx scripts/test-gift-baskets.mts

import { randomUUID } from "node:crypto";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";
import { unitsOn } from "./units-switch.mjs";

const { sql } = await import("../lib/db");
await takeTestLock(sql, "test-gift-baskets.mts");
const P = await import("../lib/posting");
const B = await import("../lib/gift-baskets");
const Q = await import("../lib/queries");
const { freshUntil, takeLayers, opensPacks, mayGoIn, enoughFor } = await import("../lib/basket-math");
const { planVoid } = await import("../lib/void");
const { postOnce } = await import("../lib/idempotency");
const { stockReasons } = await import("../lib/stock-reasons");
const { todayLocal } = await import("../lib/format");
const { getReceipt } = await import("../lib/receipt");

let bad = 0;
const check = (label: string, ok: unknown, got?: unknown) => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `   (got ${JSON.stringify(got)})`}`); };
const refused = async (f: () => Promise<unknown>) => { try { await f(); return "posted"; } catch (e) { return String((e as Error).message ?? e); } };
const near = (a: number, b: number) => Math.abs(a - b) < 0.02;

let unitsBack: undefined | (() => Promise<void>);
try {
  const [co] = await sql`select id, name from company order by created_at limit 1`;
  if (!/\bDEV\b/i.test(String(co.name)) || process.env.ALLOW_DESTRUCTIVE_TESTS !== "1")
    throw new Error(`This suite empties the transaction tables. "${co.name}" must be a DEV database and ALLOW_DESTRUCTIVE_TESTS=1 set.`);
  await resetTransactions(sql);

  const day = todayLocal(), tag = String(Date.now() % 100000);
  const plus = (n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const user = { id: "t", name: "T", email: "t", role: "ADMIN", companyId: co.id, branchId: null } as never;
  const [wh] = await sql`select id, parent_id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active and parent_id is not null order by code limit 1`;
  const [wh2] = await sql`insert into location (company_id, code, name, parent_id, is_stock_location) values (${co.id}, ${"GB" + tag}, 'Second warehouse', ${wh.parent_id}, true) returning id`;
  const [grp] = await sql`select id from item_group where company_id = ${co.id} limit 1`;
  const [uom] = await sql`select id from uom where company_id = ${co.id} and code = 'PCS'`;
  const [ctn] = await sql`insert into uom (company_id, code, name) values (${co.id}, ${"C" + tag}, 'Test carton') returning id`;
  const item = async (name: string, more = {}) => (await sql`insert into item ${sql({ company_id: co.id, item_group_id: grp.id, code: name + tag, serial: name + tag, name, base_uom_id: uom.id, is_stocked: true, ...more })} returning id`)[0].id as string;
  const biscuit = await item("BISCUIT", { tracks_batch: true, tracks_expiry: true }), tea = await item("TEA"), ribbon = await item("RIBBON"), jam = await item("JAM", { tracks_batch: true, tracks_expiry: true });
  const phone = await item("PHONE", { tracks_serial: true, identity: "IMEI" });
  unitsBack = await unitsOn(sql);
  await sql`insert into item_uom (company_id, item_id, uom_id, factor) values (${co.id}, ${tea}, ${ctn.id}, 12)`;
  const [supp] = await sql`insert into business_partner (company_id, code, name, is_supplier) values (${co.id}, ${"GBS" + tag}, 'Basket supplier', true) returning id`;
  const [cust] = await sql`insert into business_partner (company_id, code, name, is_customer) values (${co.id}, ${"GBC" + tag}, 'Basket customer', true) returning id`;
  const base = { companyId: co.id as string, locationId: wh.id as string, docDate: day };
  const at = { companyId: co.id as string, locationId: wh.id as string, docDate: day };
  await P.postGoodsReceipt({ ...base, partnerId: supp.id, lines: [
    { itemId: biscuit, qty: 40, unitCost: 500, batchNo: "SOON", expiryDate: plus(30) }, { itemId: tea, qty: 4, uomId: ctn.id, unitCost: 12000 }, { itemId: ribbon, qty: 60, unitCost: 100 }] } as never);
  const gr2 = await P.postGoodsReceipt({ ...base, partnerId: supp.id, lines: [{ itemId: biscuit, qty: 60, unitCost: 600, batchNo: "LATE", expiryDate: "2029-01-01" }] } as never);

  const onHand = async (i: string, l = wh.id) => Number((await sql`select fn_qty_on_hand(${co.id}, ${i}, ${l}) as q`)[0].q);
  const lots = async (i: string, l = wh.id) => (await sql`select batch_no, to_char(expiry_date, 'YYYY-MM-DD') as exp, sum(qty_remaining)::float as qty, (sum(qty_remaining * unit_cost) / sum(qty_remaining))::float as cost
    from v_stock_lot_open where company_id = ${co.id} and item_id = ${i} and location_id = ${l} group by 1, 2 order by 2 nulls first, 1`) as unknown as { batch_no: string; exp: string; qty: number; cost: number }[];
  /** Stock as the movements, the open lots and the ledger each have it. */
  const ties = async (what: string) => {
    const [m] = await sql`select coalesce(sum(total_cost), 0)::float as v from stock_movement where company_id = ${co.id}`;
    const [l] = await sql`select coalesce(sum(qty_remaining * unit_cost), 0)::float as v from v_stock_lot_open where company_id = ${co.id}`;
    const [g] = await sql`select coalesce(sum(jl.base_amount), 0)::float as v from journal_line jl join account a on a.id = jl.account_id where jl.company_id = ${co.id} and a.subledger = 'INVENTORY'
      and a.id not in (select account_id from system_account where role in ('GOODS_TO_CUSTOMERS', 'GOODS_BETWEEN_BRANCHES'))`;
    const off = await sql`select * from v_check_unbalanced_entries limit 3`;
    const mix = await sql`select * from v_check_inventory_reconciliation where company_id = ${co.id} and abs(difference) > 0.02`;
    check(`${what}: movements, lots and ledger agree`, near(m.v, l.v) && near(m.v, g.v) && !off.length && !mix.length, { m: m.v, l: l.v, g: g.v, off, mix });
  };
  const accounts = async (doc: string) => Object.fromEntries((await sql`select coalesce(jl.memo, '') as memo, sum(jl.base_amount)::float as v from journal_line jl join document d on d.journal_entry_id = jl.journal_entry_id where d.id = ${doc} group by 1`).map((r) => [r.memo, r.v]));
  const closeOrder = async (id: string) => P.closeOrderRemaining({ companyId: co.id, documentId: id, reason: "test" } as never);
  await ties("goods received");

  console.log("\n  A  a new basket");
  const basket = randomUUID();
  const recipe = (more = {}) => ({ lines: [{ itemId: biscuit, qty: 2, uomId: uom.id as string, isPacking: false }, { itemId: tea, qty: 1, uomId: uom.id as string, isPacking: false }, { itemId: ribbon, qty: 1, uomId: uom.id as string, isPacking: true }], sellUntil: plus(10), ...more });
  const save = (id: string, change: object) => sql.begin((tx) => B.saveBasket(tx, co.id, id, { ...recipe(), ...change } as never));
  const next = await B.nextBasketCode(co.id);
  await save(basket, { fresh: { name: "New Year basket", code: "" }, price: 5000 });
  const [made] = await sql`select i.code, i.code_is_manual, i.tracks_batch, i.tracks_expiry, i.is_stocked, i.name, g.code as grp from item i join item_group g on g.id = i.item_group_id where i.id = ${basket}`;
  check("it takes the next code, in its own category", made.code === next.code && made.grp === "GB" && !made.code_is_manual && made.tracks_batch && made.is_stocked, { made, next });
  await save(basket, { fresh: { name: "New Year basket", code: "" } });
  check("saved twice is one basket", (await sql`select 1 from item where name = 'New Year basket' and company_id = ${co.id}`).length === 1);
  check("it has its price", (await B.basketList(co.id, null)).find((b) => b.id === basket)?.price === 5000, await B.basketList(co.id, null));
  const own = randomUUID(); await save(own, { fresh: { name: "Own code", code: "gift-7" } });
  check("a typed code is kept", (await sql`select code from item where id = ${own}`)[0].code === "GIFT-7", await sql`select code from item where id = ${own}`);
  check("a code in use is refused", /already belongs to/.test(await refused(() => save(randomUUID(), { fresh: { name: "Third", code: "GIFT-7" } }))));
  check("the next one counts on from the first", (await B.nextBasketCode(co.id)).code !== next.code);
  const seen = (await B.recipeOf(co.id, basket))!.seen;
  await save(basket, { sellUntil: plus(20) }); await save(basket, { sellUntil: plus(10) });
  check("a page open since before is told", /Somebody changed/.test(await refused(() => save(basket, { seen, sellUntil: plus(5) }))));
  check("saving what is already there changes nothing", (await refused(() => save(basket, { seen }))) === "posted");

  console.log("\n  B  bundling 10");
  const bundle = (qty: number, id = basket, more = {}) => sql.begin((tx) => B.bundleBaskets(tx, { ...at, basketId: id, qty, ...more }));
  const until = freshUntil(plus(10), day);
  check("60 days after the last day it sells", until === plus(70), until);
  const before = (await B.basketParts(user, wh.id, [biscuit, tea, ribbon])).map((p) => ({ ...p, ...mayGoIn(p, until) }));
  const enough = (parts: { itemId: string; name: string; free: number }[]) => enoughFor(recipe().lines.map((l) => { const p = parts.find((x) => x.itemId === l.itemId)!; return { name: p.name, each: l.qty, free: p.free }; }));
  check("60 biscuits may go in and 40 expire too soon", before[0].free === 60 && before[0].soon?.qty === 40 && before[0].soon.expiry === plus(30), before[0]);
  check("enough for 30 baskets, biscuits first", enough(before).n === 30 && enough(before).first === "BISCUIT", enough(before));
  check("the page works the cost out as the ledger will", takeLayers(before[0].layers, 20).cost === 12000 && takeLayers(before[1].layers, 10).cost === 10000, before.map((p) => p.layers));
  check("one carton of tea has to be opened", JSON.stringify(opensPacks(before[1].shelf, before[1].packs, before[1].base, 10)) === JSON.stringify([{ code: "C" + tag, n: 1 }]), { s: before[1].shelf, o: opensPacks(before[1].shelf, before[1].packs, before[1].base, 10) });
  const g1 = await bundle(10);
  check("they cost what went in: 23,000", g1.total === 23000 && /^GB/.test(g1.docNo), g1);
  check("one batch, named after it, good until the biscuits are", JSON.stringify(await lots(basket)) === JSON.stringify([{ batch_no: g1.docNo, exp: "2029-01-01", qty: 10, cost: 2300 }]), await lots(basket));
  check("the goods left the shelf, the ones that expire soon stayed", (await onHand(biscuit)) === 80 && (await lots(biscuit))[0].qty === 40 && (await onHand(tea)) === 38 && (await onHand(ribbon)) === 50, await lots(biscuit));
  const j = await accounts(g1.id);
  check("Inventory on both sides, each named", j["Gift baskets"] === 23000 && j.Goods === -22000 && j.Packing === -1000, j);
  check("it expires now, so the expiry pages list it", (await sql`select tracks_expiry from item where id = ${basket}`)[0].tracks_expiry === true);
  const inside = async (i: string, l = wh.id) => (await B.inBaskets(co.id)).filter((r) => r.item_id === i && r.location_id === l).reduce((s, r) => s + r.qty, 0);
  check("the Stock page says how many are in baskets", (await inside(biscuit)) === 20 && (await inside(tea)) === 10 && (await inside(ribbon)) === 10, await B.inBaskets(co.id));
  const firsts = async () => (await Q.getExpiringStock(co.id, null, null)).filter((l) => l.item_id === basket).map((l) => l.first_inside);
  check("the expiry report names what expires first, on baskets only", JSON.stringify(await firsts()) === '["BISCUIT"]' && (await Q.getExpiringStock(co.id, null, null)).filter((l) => l.item_id !== basket).every((l) => l.first_inside === null), await firsts());
  await ties("bundled");

  console.log("\n  C  refused");
  check("too few that stay good", /stay good long enough/.test(await refused(() => bundle(21))), await refused(() => bundle(21)));
  check("too few of all", /Not enough RIBBON|Not enough TEA|stay good/.test(await refused(() => bundle(60))), await refused(() => bundle(60)));
  check("half a basket", /whole number/.test(await refused(() => bundle(1.5))));
  const so = await P.postSalesOrder({ ...base, partnerId: cust.id, lines: [{ itemId: tea, qty: 30, unitPrice: 1500 }] } as never) as { id: string; docNo: string };
  const held = await refused(() => bundle(10));
  check("tea held for an order stays on the shelf", held.includes(so.docNo), held);
  check("and the page counts only the free 8", mayGoIn((await B.basketParts(user, wh.id, [tea]))[0], until).free === 8, (await B.basketParts(user, wh.id, [tea]))[0]);
  await closeOrder(so.id);
  check("a phone cannot go in", /IMEI/.test(await refused(() => save(basket, { lines: [{ itemId: phone, qty: 1, uomId: uom.id, isPacking: false }] }))));
  check("nor a basket inside itself", /inside itself/.test(await refused(() => save(basket, { lines: [{ itemId: basket, qty: 1, uomId: uom.id, isPacking: false }] }))));
  check("nor only packing", /at least one thing/.test(await refused(() => save(basket, { lines: [{ itemId: ribbon, qty: 1, uomId: uom.id, isPacking: true }] }))));
  check("nor the same item twice", /twice/.test(await refused(() => save(basket, { lines: [recipe().lines[0], recipe().lines[0]] }))));
  check("nothing was left behind", (await onHand(basket)) === 10 && (await onHand(tea)) === 38);

  console.log("\n  D  sold like any product");
  const sell = (qty: number, more = {}) => P.postSaleWithDelivery({ ...base, partnerId: cust.id, dueDate: day, memo: null, reference: null, cashIn: 0, cashAccountId: null, paymentType: "CREDIT",
    allowOverCreditLimit: true, creditOverrideReason: "test", lines: [{ itemId: basket, qty, unitPrice: 5000 }], ...more } as never) as Promise<{ id: string; docNo: string }>;
  const s1 = await sell(3);
  const cogs = async () => Number((await sql`select coalesce(sum(jl.base_amount), 0)::float as v from journal_line jl where jl.company_id = ${co.id} and jl.account_id = fn_resolve_account_for_item(${co.id}, 'COGS', ${basket})`)[0].v);
  check("cost of sales is what went in: 3 x 2,300", near(await cogs(), 6900) && (await onHand(basket)) === 7, [await cogs(), await onHand(basket)]);
  const shown = (await B.insideSold(s1.id)).get(basket)!;
  check("the invoice can list what is inside", shown.length === 3 && shown[0].name === "BISCUIT" && shown[0].qty === 2 && shown[2].isPacking, shown);
  await P.postSalesReturn({ ...base, partnerId: cust.id, sourceDocumentId: s1.id, lines: [{ itemId: basket, qty: 1, unitPrice: 5000 }] } as never);
  check("one returned is the same batch, good until the same day", JSON.stringify(await lots(basket)) === JSON.stringify([{ batch_no: g1.docNo, exp: "2029-01-01", qty: 8, cost: 2300 }]), await lots(basket));
  const s2 = await sell(2);
  await P.voidDocument({ documentId: s2.id, reason: "test", goodsBack: true });
  const drop = await sql`select id from document where doc_type = 'DELIVERY' and source_document_id = ${s2.id} and status = 'POSTED' and reverses_document_id is null`;
  for (const d of drop) await P.voidDocument({ documentId: d.id, reason: "test", goodsBack: true });
  check("a voided sale puts them back in their batch", JSON.stringify(await lots(basket)) === JSON.stringify([{ batch_no: g1.docNo, exp: "2029-01-01", qty: 8, cost: 2300 }]), await lots(basket));
  check("sold baskets take their goods with them", (await inside(biscuit)) === 16, await inside(biscuit));
  await ties("sold, returned, voided");

  console.log("\n  E  in another warehouse");
  await P.postStockTransfer({ companyId: co.id, fromLocationId: wh.id, toLocationId: wh2.id, docDate: day, lines: [{ itemId: basket, qty: 2 }] } as never);
  const unbundle = (qty: number, more = {}) => sql.begin((tx) => B.unbundleBaskets(tx, { ...at, basketId: basket, qty, batchNo: g1.docNo, lost: [], ...more } as never));
  check("the goods inside are counted where the baskets are", (await inside(biscuit, wh2.id)) === 4 && (await inside(biscuit)) === 12 && (await firsts()).every((f) => f === "BISCUIT"), await B.inBaskets(co.id));
  const there = await unbundle(2, { locationId: wh2.id });
  check("the goods come out where the baskets are, in their own batch", JSON.stringify(await lots(biscuit, wh2.id)) === JSON.stringify([{ batch_no: "LATE", exp: "2029-01-01", qty: 4, cost: 600 }]) && (await onHand(tea, wh2.id)) === 2 && there.loss === 0, await lots(biscuit, wh2.id));
  await ties("moved and unbundled");

  console.log("\n  F  something broken, after the list changed");
  await save(basket, { lines: [{ itemId: biscuit, qty: 1, uomId: uom.id, isPacking: false }, { itemId: tea, qty: 3, uomId: uom.id, isPacking: false }] });
  const wasBiscuit = await onHand(biscuit), wasTea = await onHand(tea), wasRibbon = await onHand(ribbon);
  const o1 = await unbundle(3, { lost: [{ itemId: biscuit, qty: 1 }, { itemId: ribbon, qty: 3 }] });
  check("what is inside comes from the bundling, not from today's list", (await onHand(biscuit)) === wasBiscuit + 5 && (await onHand(tea)) === wasTea + 3 && (await onHand(ribbon)) === wasRibbon, [await onHand(biscuit), await onHand(tea)]);
  check("3 baskets left hold what they were made with", (await inside(biscuit)) === 6 && (await inside(tea)) === 3 && (await inside(biscuit, wh2.id)) === 0, await B.inBaskets(co.id));
  const oj = await accounts(o1.id);
  check("6,900 out of baskets: 6,000 back, 600 broken, 300 packing", oj["Gift baskets"] === -6900 && oj.Goods === 6000 && oj.Broken === 600 && oj["Packing thrown away"] === 300 && o1.loss === 900, { oj, o1 });
  const received = await sql`select distinct l.received_date = g.received_date as same from stock_lot l join stock_movement m on m.id = l.stock_movement_id,
      (select l2.received_date from stock_lot l2 join stock_movement m2 on m2.id = l2.stock_movement_id where m2.document_id = ${gr2.id}) g where m.document_id = ${o1.id} and m.item_id = ${biscuit}`;
  check("they keep the day they were first received", received.length === 1 && received[0].same, received);
  check("more broken than there are is refused", /cannot be broken/.test(await refused(() => unbundle(1, { lost: [{ itemId: tea, qty: 2 }] }))));
  check("more baskets than there are is refused", /3 on hand here/.test(await refused(() => unbundle(4))), await refused(() => unbundle(4)));
  check("a batch nobody bundled is refused", /not recorded/.test(await refused(() => unbundle(1, { batchNo: "NOPE" }))));
  const order = await P.postSalesOrder({ ...base, partnerId: cust.id, lines: [{ itemId: basket, qty: 3, unitPrice: 5000 }] } as never) as { id: string; docNo: string };
  const kept = await refused(() => unbundle(1));
  check("baskets held for an order stay closed", kept.includes(order.docNo), kept);
  await closeOrder(order.id);
  await ties("unbundled with a loss");

  console.log("\n  G  voids");
  const plan = await planVoid(g1.id);
  check("baskets already sold: the void says to unbundle instead", plan!.blockers.some((b) => b.fix?.href === `/inventory/baskets?item=${basket}&view=unbundle`), plan!.blockers);
  await P.voidDocument({ documentId: o1.id, reason: "test", goodsBack: true });
  check("unbundling undone: the baskets are back, the loss too", (await onHand(basket)) === 6 && (await onHand(biscuit)) === wasBiscuit && (await onHand(tea)) === wasTea && (await lots(basket))[0].batch_no === g1.docNo, [await onHand(basket), await onHand(biscuit), await lots(basket)]);
  await ties("unbundling voided");
  await save(basket, {});
  const shelf0 = JSON.stringify([await lots(biscuit), await lots(tea), await lots(ribbon)]);
  const g2 = await bundle(2);
  const p2 = await planVoid(g2.id);
  check("baskets nobody touched can be voided", !p2!.blockers.length, p2!.blockers);
  await P.voidDocument({ documentId: g2.id, reason: "test", goodsBack: true });
  check("everything is back as it was, batch and expiry too", JSON.stringify([await lots(biscuit), await lots(tea), await lots(ribbon)]) === shelf0 && (await onHand(basket)) === 6, [shelf0, await lots(biscuit), await lots(tea), await lots(ribbon)]);
  await ties("bundling voided");
  const o2 = await unbundle(3);
  check("three more come out after a void, still 6 biscuits", (await onHand(biscuit)) === wasBiscuit + 6 && o2.total === 6900, [await onHand(biscuit), o2]);

  console.log("\n  H  the bill comes in at another price");
  const jams = await P.postGoodsReceipt({ ...base, partnerId: supp.id, lines: [{ itemId: jam, qty: 20, unitCost: 1000, batchNo: "J1", expiryDate: "2029-06-01" }] } as never);
  const jar = randomUUID(); await save(jar, { fresh: { name: "Jam basket", code: "" }, lines: [{ itemId: jam, qty: 2, uomId: uom.id, isPacking: false }, { itemId: ribbon, qty: 1, uomId: uom.id, isPacking: true }] });
  const g3 = await bundle(5, jar);
  await unbundle(1, { basketId: jar, batchNo: g3.docNo, lost: [{ itemId: jam, qty: 1 }] });
  const jl = (await sql`select id from document_line where document_id = ${jams.id}`)[0].id;
  await P.postPurchaseInvoice({ ...base, partnerId: supp.id, dueDate: day, goodsReceiptId: jams.id, lines: [{ itemId: jam, qty: 20, unitPrice: 1200, sourceLineId: jl }] } as never);
  const now = await lots(jar), loose = await lots(jam);
  check("a basket with two jars costs 400 more", now[0].qty === 4 && near(now[0].cost, 2500), now);
  // Shared by value over all that came out, so the ribbon beside it takes a few kyat of it.
  check("and so do the jars that came out of one", loose.reduce((t, l) => t + l.qty, 0) === 11 && loose.every((l) => Math.abs(l.cost - 1200) < 2), loose);
  await ties("cost corrected");
  const late = await planVoid(g3.id);
  check("its bundling is unbundled, not voided", late!.blockers.length > 0 && late!.blockers.every((b) => b.fix?.label === "Unbundle them instead" || !b.fix), late!.blockers);

  console.log("\n  I  twice, and two at once");
  const key = randomUUID(), n0 = await onHand(basket);
  const once = () => postOnce(co.id, key, (tx) => B.bundleBaskets(tx, { ...at, basketId: basket, qty: 1 }));
  const [x, y] = await Promise.all([once(), once()]);
  check("pressed twice bundles once", x.id === y.id && (await onHand(basket)) === n0 + 1, [x, y]);
  const can = enough((await B.basketParts(user, wh.id, [biscuit, tea, ribbon])).map((p) => ({ ...p, ...mayGoIn(p, until) }))).n;
  const race = await Promise.allSettled([bundle(can), bundle(can)]);
  check("two people after the last of it: one gets it", race.filter((r) => r.status === "fulfilled").length === 1 && (await lots(biscuit)).every((l) => l.qty > 0), race.map((r) => r.status === "fulfilled" ? "ok" : String(r.reason)));
  await ties("raced");

  console.log("\n  J  the reports");
  const recon = await Q.getInventoryCogsReconciliation(co.id, day, day, null) as never as { movement: never[]; cogsId: string; heldId: string; bal: { opening: string; closing: string } };
  const why = stockReasons(recon.movement, { cogsId: recon.cogsId, heldId: recon.heldId });
  const sum = (l: { value: number }[]) => l.reduce((t, r) => t + r.value, 0);
  check("bundling is not goods coming in", !why.additions.some((r) => /asket|undl/.test(r.label) && r.key !== "void-BASKET_OPENED"), why.additions);
  check("what broke has its own line", near(why.releases.find((r) => r.key === "basket-loss")?.value ?? 0, 900 + 1000), why.releases);
  check("opening, in and out make closing", near(Number(recon.bal.opening) + sum(why.additions) - sum(why.releases), Number(recon.bal.closing)), [recon.bal, sum(why.additions), sum(why.releases)]);
  const hist = await B.basketHistory(co.id, basket, null), tot = await B.basketTotals(co.id, basket, null);
  check("history: bundled, sold and unbundled in one list", ["BASKET_MADE", "BASKET_OPENED"].every((t) => hist.some((h) => h.type === t)) && hist.some((h) => h.who === "Basket customer"), hist.map((h) => [h.type, h.qty]));
  check("the totals are the shelf", tot.onHand === (await onHand(basket)) + (await onHand(basket, wh2.id)) && near(tot.lost, 0), tot);
  const sales = await B.basketSales(co.id, basket, null);
  check("2 sold after the return, at 5,000, costing 2,300", sales.sold === 2 && sales.revenue === 10000 && near(sales.cost, 4600), sales);
  const forSale = await B.basketForSale(user, jar, wh.id, day);
  check("an invoice short of baskets can bundle more, or is told what ran out", forSale!.inside.length === 2 && forSale!.more! >= 0 && forSale!.inside.every((l) => l.value === null), forSale);

  console.log("\n  K  the same goods at two prices, and the list on the invoice");
  const soap = await item("SOAP"), box = randomUUID();
  await P.postGoodsReceipt({ ...base, partnerId: supp.id, lines: [{ itemId: soap, qty: 10, unitCost: 700 }, { itemId: soap, qty: 14, unitCost: 620 }] } as never);
  await save(box, { fresh: { name: "Soap basket", code: "" }, lines: [{ itemId: soap, qty: 2, uomId: uom.id, isPacking: false }, { itemId: tea, qty: 1, uomId: uom.id, isPacking: false }] });
  const g4 = await bundle(12, box), whole = (await lots(box))[0].cost * 4, wasSoap = await onHand(soap);
  const o4 = await unbundle(4, { basketId: box, batchNo: g4.docNo, lost: [{ itemId: tea, qty: 1 }] }), went = await accounts(o4.id);
  const [broke] = await sql`select net_amount::float as v from document_line where document_id = ${o4.id} and foc_reason_id is not null`;
  check("a broken tea costs what tea cost, whichever soaps were in the basket", near(broke.v, 1000) && near(o4.total, whole) && (await onHand(soap)) === wasSoap + 8, [broke, o4, whole, went]);
  const bill = await sell(1, { lines: [{ itemId: box, qty: 1, unitPrice: 5000 }] });
  await sql`update document set print_contents = true where id = ${bill.id}`;
  const fixed = await P.amendInvoice({ companyId: co.id, documentId: bill.id, reason: "price", invoice: { ...base, partnerId: cust.id, dueDate: day, paymentType: "CREDIT", allowOverCreditLimit: true, creditOverrideReason: "test", lines: [{ itemId: box, qty: 1, unitPrice: 4500 }] } } as never) as { replacementId: string };
  const slip = await getReceipt(co.id, fixed.replacementId, null);
  check("a corrected invoice still prints what is inside, without the packing", slip!.lines[0].inside!.replace(/\u00a0/g, " ") === `2 PCS SOAP, 1 PCS TEA`, slip!.lines);
  await ties("two prices");
  const [shows] = await sql`select count(*)::int as n from document where company_id = ${co.id} and doc_type in ('BASKET_MADE', 'BASKET_OPENED') and (gross_total <> 0 or net_total <> 0)`;
  check("no basket document carries its cost as a total, where lists would show it", shows.n === 0, shows);
  check("another company's basket is not shown", (await B.basketForSale({ ...(user as object), companyId: randomUUID() } as never, box, wh.id, day)) === null && (await B.basketForSale(user, box, wh.id, day)) !== null);
  await P.postGoodsReceipt({ ...base, partnerId: supp.id, lines: [{ itemId: tea, qty: 24, unitCost: 1000 }] } as never);
  const mixed = await sell(1, { lines: [{ itemId: tea, qty: 1, unitPrice: 1500 }, { itemId: tea, qty: 1, uomId: ctn.id, unitPrice: 17000 }, { itemId: box, qty: 1, unitPrice: 5000 }] });
  const units = (await getReceipt(co.id, mixed.id, null))!.lines.map((l) => `${l.qty} ${l.unit}`).join(", ");
  check("a receipt names the unit of a product sold in two, and nothing for one sold in one", /^1 PCS, 1 C\w+, 1 null$/.test(units), units);
} catch (e) {
  bad++;
  console.log("  FAIL  stopped:", e);
} finally {
  await unitsBack?.();
  await releaseTestLock(sql);
  console.log(bad ? `\n  ${bad} FAILED\n` : "\n  all passed\n");
  await sql.end();
  process.exit(bad ? 1 : 0);
}
