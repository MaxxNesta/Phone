// Goods an order holds are that order's to bill, and nobody else's (owner, 2026-12-27).
//
//   A  order 100 of 100: its own invoice may take them, any other line may not
//   B  the invoice that takes them closes the order and lets go of the goods
//   C  an order dispatched later is held once, not twice, and is off the cards
//   D  a phone put aside for the customer whose order holds it is one phone
//   E  packs; F  the POS offers only what is free; G  a purchase order already billed
//   H  a delivery takes what its own invoice or order holds, and no more
//   I  two people selling the last free pieces at once: one of them
//   J  nothing is sold that is not here, billed now or to go later
//
//   ALLOW_DESTRUCTIVE_TESTS=1 npx tsx scripts/test-order-goods.mjs

import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";
import { unitsOn } from "./units-switch.mjs";

const { sql } = await import("../lib/db.ts");
await takeTestLock(sql, "test-order-goods.mjs");
const P = await import("../lib/posting.ts");
const Q = await import("../lib/queries.ts");
const { reservedProblem } = await import("../lib/reserved-guard.ts");
const { posSearch } = await import("../lib/phone.ts");

let bad = 0;
const check = (label, ok, got) => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `   (got ${JSON.stringify(got)})`}`); };
const refused = async (f) => { try { await f(); return null; } catch (e) { return String(e.message ?? e); } };

let unitsBack;
try {
  const [co] = await sql`select id, name from company order by created_at limit 1`;
  if (!/\bDEV\b/i.test(String(co.name)) || process.env.ALLOW_DESTRUCTIVE_TESTS !== "1")
    throw new Error(`This suite empties the transaction tables. "${co.name}" must be a DEV database and ALLOW_DESTRUCTIVE_TESTS=1 set.`);
  await resetTransactions(sql);

  const [wh] = await sql`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit
                          and is_active and parent_id is not null order by code limit 1`;
  const [grp] = await sql`select id from item_group where company_id = ${co.id} limit 1`;
  const [uom] = await sql`select id from uom where company_id = ${co.id} and code = 'PCS'`;
  const tag = String(Date.now() % 100000), day = new Date().toISOString().slice(0, 10);
  const item = async (name, serial = false) => (await sql`insert into item (company_id, item_group_id, code, serial, name, base_uom_id, is_stocked, tracks_serial)
    values (${co.id}, ${grp.id}, ${name + tag}, ${name + tag}, ${name}, ${uom.id}, true, ${serial}) returning id`)[0].id;
  const partner = async (name, supplier = false) => (await sql`insert into business_partner (company_id, code, name, is_supplier, is_customer)
    values (${co.id}, ${name + tag}, ${name}, ${supplier}, ${!supplier}) returning id`)[0].id;
  const [cable, phone, noodle, late] = [await item("OGC"), await item("OGP", true), await item("OGN"), await item("OGL")];
  const supplier = await partner("OGS", true), mine = await partner("OGA"), other = await partner("OGB");
  const base = { companyId: co.id, locationId: wh.id, docDate: day };
  const pk = (await sql`insert into uom (company_id, code, name) values (${co.id}, ${"P" + tag}, 'Test packet') returning id`)[0].id;
  unitsBack = await unitsOn(sql);
  await sql`insert into item_uom (company_id, item_id, uom_id, factor) values (${co.id}, ${noodle}, ${pk}, 30)`;
  await P.postGoodsReceipt({ ...base, partnerId: supplier, lines: [
    { itemId: cable, qty: 100, unitCost: 1000 }, { itemId: noodle, qty: 90, unitCost: 100 }, { itemId: late, qty: 20, unitCost: 100 },
    { itemId: phone, qty: 4, unitCost: 500000, serials: [1, 2, 3, 4].map((i) => `35${tag.padStart(5, "0")}0000000${i}`) }] });

  const order = async (partnerId, itemId, qty, unitPrice, more = {}) => {
    const { id, docNo } = await P.postSalesOrder({ ...base, partnerId, lines: [{ itemId, qty, unitPrice, ...more }] });
    return { id, docNo, line: (await sql`select id from document_line where document_id = ${id}`)[0].id };
  };
  const held = async (itemId) => (await Q.getReservedQty(co.id, [itemId])).filter((r) => r.location_id === wh.id).reduce((s, r) => s + Number(r.reserved_qty), 0);
  const card = async (o, type = "SALES_ORDER") => (await Q.getOpenOrdersAwaitingGoods(co.id, type)).filter((r) => r.order_id === o.id).map((r) => Number(r.outstanding));
  const why = (...lines) => sql.begin((tx) => reservedProblem(tx, co.id, wh.id, lines));
  const whyFrom = (from, ...lines) => sql.begin((tx) => reservedProblem(tx, co.id, wh.id, lines, { from }));

  console.log("\n  A  order 100, stock 100");
  const a = await order(mine, cable, 100, 1500);
  check("the order holds all 100", (await held(cable)) === 100, await held(cable));
  check("its own line may take them", (await why({ itemId: cable, qty: 100, sourceLineId: a.line })) === null, await why({ itemId: cable, qty: 100, sourceLineId: a.line }));
  const typed = await why({ itemId: cable, qty: 100 });
  check("a typed line may not, and is told which order", typed?.includes(a.docNo) && typed.includes("0 free here"), typed);
  check("not even one", (await why({ itemId: cable, qty: 1 })) !== null, null);
  check("nor one more beside the order's own 100", (await why({ itemId: cable, qty: 100, sourceLineId: a.line }, { itemId: cable, qty: 1 })) !== null, null);
  check("a product nobody ordered is free", (await why({ itemId: late, qty: 20 })) === null, null);

  console.log("\n  B  the invoice from the order");
  await P.postSaleWithDelivery({ ...base, partnerId: mine, dueDate: day, memo: null, reference: null, cashIn: 0, cashAccountId: null, paymentType: "CREDIT",
    allowOverCreditLimit: true, creditOverrideReason: "test", lines: [{ itemId: cable, qty: 60, unitPrice: 1500, sourceLineId: a.line }] });
  check("60 billed and taken: 40 still held", (await held(cable)) === 40, await held(cable));
  check("and the card asks for 40", (await card(a)).join() === "40", await card(a));
  await P.postSaleWithDelivery({ ...base, partnerId: mine, dueDate: day, memo: null, reference: null, cashIn: 0, cashAccountId: null, paymentType: "CREDIT",
    allowOverCreditLimit: true, creditOverrideReason: "test", lines: [{ itemId: cable, qty: 40, unitPrice: 1500, sourceLineId: a.line }] });
  check("the rest billed: nothing held, no card", (await held(cable)) === 0 && !(await card(a)).length, [await held(cable), await card(a)]);

  console.log("\n  C  billed now, sent later");
  const c = await order(mine, late, 10, 500);
  const inv = await P.postSalesInvoice({ ...base, partnerId: mine, dueDate: day, toDeliver: true, allowOverCreditLimit: true, creditOverrideReason: "test",
    lines: [{ itemId: late, qty: 10, unitPrice: 500, sourceLineId: c.line }] });
  check("consigned goods are not billed to go later", await P.postSalesInvoice({ ...base, partnerId: mine, dueDate: day, toDeliver: true, allowOverCreditLimit: true, creditOverrideReason: "test",
    lines: [{ itemId: late, qty: 1, unitPrice: 500, source: "CONSIGNMENT" }] }).then(() => false, (e) => /Consigned goods cannot be billed/.test(e.message)));
  check("10 held, not 20", (await held(late)) === 10, await held(late));
  check("the order is not offered to bill again", !(await card(c)).length, await card(c));
  const [il] = await sql`select id from document_line where document_id = ${inv.id}`;
  await P.postDelivery({ ...base, partnerId: mine, sourceDocumentId: inv.id, lines: [{ itemId: late, qty: 4, sourceLineId: il.id }] });
  check("4 sent: 6 held", (await held(late)) === 6 && !(await card(c)).length, [await held(late), await card(c)]);
  await P.postDelivery({ ...base, partnerId: mine, sourceDocumentId: inv.id, lines: [{ itemId: late, qty: 6, sourceLineId: il.id }] });
  check("all sent: nothing held, no card", (await held(late)) === 0 && !(await card(c)).length, [await held(late), await card(c)]);

  console.log("\n  D  a phone put aside");
  await order(mine, phone, 2, 700000);
  const unit = await sql`select id from stock_serial where item_id = ${phone} order by id`;
  const aside = (serial, who) => sql`insert into stock_serial_hold (company_id, serial_id, kind, partner_id) values (${co.id}, ${serial}, 'RESERVED', ${who})`;
  await aside(unit[0].id, mine);
  check("for the customer whose order holds two: still two", (await held(phone)) === 2, await held(phone));
  await aside(unit[1].id, other);
  check("for somebody else: three", (await held(phone)) === 3, await held(phone));

  console.log("\n  E  packs, and F  the POS");
  const e = await order(mine, noodle, 2, 3000, { uomId: pk });
  check("2 packets of 30 hold 60 pieces", (await held(noodle)) === 60, await held(noodle));
  check("1 packet is free, 31 pieces are not", (await why({ itemId: noodle, qty: 1, uomId: pk })) === null && (await why({ itemId: noodle, qty: 31 })) !== null,
    [await why({ itemId: noodle, qty: 1, uomId: pk }), await why({ itemId: noodle, qty: 31 })]);
  check("the order's packets go with the free one", (await why({ itemId: noodle, qty: 2, uomId: pk, sourceLineId: e.line }, { itemId: noodle, qty: 30 })) === null, 0);
  const shelf = (await posSearch(co.id, wh.id, "OGN" + tag)).items.find((i) => i.id === noodle);
  check("the POS offers 30, not 90", shelf?.on_hand === 30, shelf?.on_hand);

  console.log("\n  G  a purchase order billed before the goods come");
  const po = await P.postPurchaseOrder({ ...base, partnerId: supplier, lines: [{ itemId: late, qty: 5, unitPrice: 100 }] });
  const [pl] = await sql`select id from document_line where document_id = ${po.id}`;
  check("waits as a card", (await card(po, "PURCHASE_ORDER")).join() === "5", await card(po, "PURCHASE_ORDER"));
  const billed = await refused(() => P.postPurchaseInvoice({ ...base, partnerId: supplier, dueDate: day, lines: [{ itemId: late, qty: 5, unitPrice: 100, sourceLineId: pl.id }] }));
  check("billed: no card, so it is not billed twice", billed === null && !(await card(po, "PURCHASE_ORDER")).length, [billed, await card(po, "PURCHASE_ORDER")]);

  console.log("\n  H  New delivery");
  const [box, last] = [await item("OGD"), await item("OGR")];
  await P.postGoodsReceipt({ ...base, partnerId: supplier, lines: [{ itemId: box, qty: 10, unitCost: 100 }, { itemId: last, qty: 10, unitCost: 100 }] });
  const two = await P.postSalesOrder({ ...base, partnerId: other, lines: [{ itemId: box, qty: 3, unitPrice: 500 }, { itemId: box, qty: 2, unitPrice: 400 }] });
  const twoLines = (await sql`select id from document_line where document_id = ${two.id} order by line_no`).map((r) => r.id);
  const waits = await P.postSalesInvoice({ ...base, partnerId: mine, dueDate: day, toDeliver: true, allowOverCreditLimit: true, creditOverrideReason: "test", lines: [{ itemId: box, qty: 5, unitPrice: 500 }] });
  const [wl] = await sql`select id from document_line where document_id = ${waits.id}`;
  check("an order of 5 and an invoice of 5 hold all 10", (await held(box)) === 10, await held(box));
  check("the invoice's own 5 may go, named by its line or by the invoice", (await whyFrom(waits.id, { itemId: box, qty: 5, sourceLineId: wl.id })) === null && (await whyFrom(waits.id, { itemId: box, qty: 5 })) === null,
    await whyFrom(waits.id, { itemId: box, qty: 5, sourceLineId: wl.id }));
  const sixth = await whyFrom(waits.id, { itemId: box, qty: 6, sourceLineId: wl.id });
  check("a sixth is the order's", sixth?.includes(two.docNo), sixth);
  check("the order's two lines of one product may both go", (await whyFrom(two.id, { itemId: box, qty: 3, sourceLineId: twoLines[0] }, { itemId: box, qty: 2, sourceLineId: twoLines[1] })) === null,
    await whyFrom(two.id, { itemId: box, qty: 3, sourceLineId: twoLines[0] }, { itemId: box, qty: 2, sourceLineId: twoLines[1] }));
  const none = await why({ itemId: box, qty: 1 });
  check("a delivery for nobody's order takes none, and is told the order and the invoice", none?.includes(two.docNo) && none.includes(waits.docNo), none);
  check("consigned goods are not what an order holds", (await why({ itemId: box, qty: 1, source: "CONSIGNMENT", consignorId: supplier })) === null, 0);

  console.log("\n  I  at the same moment");
  await order(other, last, 8, 500);
  const sell = () => sql.begin(async (tx) => {
    const no = await reservedProblem(tx, co.id, wh.id, [{ itemId: last, qty: 2 }]);
    if (no) throw new Error(no);
    return P.postSaleWithDelivery({ ...base, partnerId: mine, dueDate: day, memo: null, reference: null, cashIn: 0, cashAccountId: null, paymentType: "CREDIT",
      allowOverCreditLimit: true, creditOverrideReason: "test", lines: [{ itemId: last, qty: 2, unitPrice: 500 }] }, tx);
  });
  const both = await Promise.allSettled([sell(), sell()]);
  check("two free, two people wanting two: one is told they are reserved", both.filter((r) => r.status === "fulfilled").length === 1
    && both.some((r) => /is reserved/.test(r.reason?.message)), both.map((r) => r.reason?.message ?? "kept"));

  console.log("\n  J  no more than is here");
  const few = await item("OGF");
  check("none here: refused, with a sales order offered", /Not enough OGF.*sales order/.test(await why({ itemId: few, qty: 1 })), await why({ itemId: few, qty: 1 }));
  await P.postGoodsReceipt({ ...base, partnerId: supplier, lines: [{ itemId: few, qty: 10, unitCost: 100 }] });
  check("10 here: 10 yes, 11 no", (await why({ itemId: few, qty: 10 })) === null && /11 PCS needed, 10 on hand/.test(await why({ itemId: few, qty: 11 })), await why({ itemId: few, qty: 11 }));
  const loud = await sql.begin((tx) => reservedProblem(tx, co.id, wh.id.toUpperCase(), [{ itemId: noodle.toUpperCase(), qty: 2, uomId: pk.toUpperCase() }]));
  check("ids in capitals are the same goods, packs and warehouse", loud !== null, loud);
  for (const odd of [`{${noodle}}`, noodle.replaceAll("-", "")])
    check("an id spelt another way is refused", await why({ itemId: odd, qty: 1 }).then(() => false, (e) => /Could not read/.test(e.message)), odd);
  check("naming a consignor does not make the shop's own goods consigned", await why({ itemId: noodle, qty: 2, uomId: pk, source: "OWNED", consignorId: co.id }) !== null);
  check("nor 11 over two lines", (await why({ itemId: few, qty: 6 }, { itemId: few, qty: 5 })) !== null, 0);
  const big = await order(mine, few, 25, 500);
  check("an order may ask for 25, and bill the 10 that came", (await why({ itemId: few, qty: 10, sourceLineId: big.line })) === null && (await why({ itemId: few, qty: 25, sourceLineId: big.line })) !== null,
    await why({ itemId: few, qty: 10, sourceLineId: big.line }));
  const sold = await P.postSalesInvoice({ ...base, partnerId: other, dueDate: day, toDeliver: true, allowOverCreditLimit: true, creditOverrideReason: "test", lines: [{ itemId: few, qty: 7, unitPrice: 500 }] });
  const rest = await why({ itemId: few, qty: 4, sourceLineId: big.line });
  check("7 billed to somebody else are not there for it: 3 yes, 4 no, and it says whose", (await why({ itemId: few, qty: 3, sourceLineId: big.line })) === null && rest?.includes(sold.docNo), rest);

  const [tb] = await sql`select coalesce(sum(balance), 0)::float as v from v_trial_balance where company_id = ${co.id}`;
  check("the trial balance nets to zero", Math.abs(tb.v) < 0.01, tb.v);
} catch (e) {
  bad++; console.error("  error:", e.stack ?? e);
} finally {
  await unitsBack?.();
  await releaseTestLock(sql);
  await sql.end();
}
console.log(bad ? `\n  ${bad} FAILED\n` : "\n  all passed\n");
process.exitCode = bad ? 1 : 0;
