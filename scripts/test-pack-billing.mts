// An order in cartons, delivered in pieces the way the delivery screen sends
// it, billed at the carton price once. Rolled back, so it leaves nothing.
//
//   npx tsx --env-file=.env.test scripts/test-pack-billing.mts
import { unitsOn } from "./units-switch.mjs";
import postgres from "postgres";
const url = process.env.DATABASE_URL!;
const sql = postgres(url, { ssl: /localhost|127\.0\.0\.1/.test(url) ? false : "require", prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });
const P = await import("../lib/posting.ts");
const { inOrderUnit } = await import("../lib/queries.ts");
const { correctedUnit } = await import("../lib/pack-split.ts");
let bad = 0;
const check = (label: string, ok: boolean, d: unknown = "") => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}  ${d}`); };
class Rollback extends Error {}

check("144 pieces of a 12-carton is 12 cartons at the carton price", JSON.stringify(inOrderUnit(144, "c", 12, 9000)) === '{"qty":12,"uomId":"c","orderPrice":9000}');
check("a broken carton stays in pieces at the piece price", JSON.stringify(inOrderUnit(20, "c", 12, 9000)) === '{"qty":20,"uomId":null,"orderPrice":750}');
check("a pack since removed falls back to pieces", inOrderUnit(144, null, 12, 9000).orderPrice === 750);
check("no price agreed stays unpriced", inOrderUnit(5, null, 1, null).orderPrice === null);

const inCtn = { uomId: "c", baseUomId: "p", factor: 12, samePack: true }, typed = { qty: 3, unitPrice: 9000 };
const same = (label: string, got: unknown, want: unknown) => check(label, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
same("a corrected line left alone keeps its carton", correctedUnit(inCtn, typed), { ...typed, uomId: "c" });
same("the same unit sent back changes nothing", correctedUnit(inCtn, { ...typed, uomId: "c" }), { ...typed, uomId: "c" });
same("moved to pieces is taken as typed", correctedUnit(inCtn, { ...typed, uomId: null }), { ...typed, uomId: null });
same("a carton that has since changed size is restated in pieces", correctedUnit({ ...inCtn, samePack: false }, { ...typed, uomId: "c" }), { qty: 36, unitPrice: 750, uomId: null });
same("...but another unit chosen for it is taken as typed", correctedUnit({ ...inCtn, samePack: false }, { ...typed, uomId: "b" }), { ...typed, uomId: "b" });
same("the piece named by its own id is no change", correctedUnit({ ...inCtn, uomId: "p", factor: 1 }, { ...typed, uomId: null }), { ...typed, uomId: "p" });

try {
  await sql.begin(async (tx) => {
    const [co] = await tx`select id from company order by created_at limit 1`;
    const [loc] = await tx`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active order by code limit 1`;
    const [grp] = await tx`select id from item_group where company_id = ${co.id} and not purchase_only limit 1`;
    const uoms = await tx`insert into uom (company_id, code, name) values (${co.id}, 'ZZP', 'Probe piece'), (${co.id}, 'ZZC', 'Probe carton') returning id`;
    const [pc, ctn] = [uoms[0].id, uoms[1].id];
    const [item] = await tx`insert into item (company_id, item_group_id, code, name, base_uom_id, serial, is_stocked, identity, code_is_manual)
      values (${co.id}, ${grp.id}, 'CHK-PACK', 'Pack probe', ${pc}, 'CHK-PACK', true, 'NONE', true) returning id`;
    await unitsOn(tx);
    await tx`insert into item_uom (company_id, item_id, uom_id, factor) values (${co.id}, ${item.id}, ${ctn}, 12)`;
    const [cust] = await tx`insert into business_partner (company_id, code, name, is_customer, credit_limit) values (${co.id}, 'CHK-PC', 'Probe shop', true, 110000) returning id`;
    const [supp] = await tx`insert into business_partner (company_id, code, name, is_supplier) values (${co.id}, 'CHK-PS', 'Probe supplier', true) returning id`;
    const day = "2026-12-01", b = { companyId: co.id as string, locationId: loc.id as string, docDate: day };
    await P.postGoodsReceipt({ ...b, partnerId: supp.id, lines: [{ itemId: item.id, qty: 50, uomId: ctn, unitCost: 7200 }] }, tx);
    const line = async (id: string) => (await tx`select id from document_line where document_id = ${id}`)[0].id as string;
    const credit = async () => { const [r] = await tx`select unbilled_deliveries::float as u, outstanding::float as o from v_customer_credit where partner_id = ${cust.id}`; return r; };
    const refused = async (label: string, want: RegExp, f: (x: typeof tx) => Promise<unknown>) => {
      let m = ""; try { await tx.savepoint((x) => f(x as never)); } catch (e) { m = (e as Error).message; }
      check(label, want.test(m), m.slice(0, 130));
    };

    await refused("20 cartons sent with no order weigh 144,000 of credit, not 12,000", /adds 144,000/, (x) =>
      P.postDelivery({ ...b, partnerId: cust.id, lines: [{ itemId: item.id, qty: 20, uomId: ctn }] }, x));

    const so = await P.postSalesOrder({ ...b, partnerId: cust.id, lines: [{ itemId: item.id, qty: 12, uomId: ctn, unitPrice: 9000 }] }, tx);
    const dv = await P.postDelivery({ ...b, partnerId: cust.id, sourceDocumentId: so.id, lines: [{ itemId: item.id, qty: 144, sourceLineId: await line(so.id) }] }, tx);
    check("144 pieces out against 12 cartons is 108,000 of credit", (await credit()).u === 108000, (await credit()).u);

    const src = await line(dv.id);
    const bill = (qty: number, x: typeof tx, uomId: string | null = ctn, unitPrice = 9000) => P.postSalesInvoice({ ...b, partnerId: cust.id, dueDate: day, paymentType: "CREDIT",
      deliveryId: dv.id, lines: [{ itemId: item.id, qty, uomId, unitPrice, sourceLineId: src }] }, x);
    await refused("13 cartons cannot be billed when 12 went out", /left to bill/, (x) => bill(13, x));
    await refused("a carton price on pieces is refused", /agreed 750 for these goods/, (x) => bill(144, x, null, 9000));
    let part = ""; try { await tx.savepoint(async (x) => { await bill(20, x as never, null, 750); throw new Rollback(); }); } catch (e) { part = e instanceof Rollback ? "" : (e as Error).message; }
    check("20 loose pieces bill at 750 each", part === "", part.slice(0, 130));
    // The limit is 110,000: this passes only if billing replaces the delivery's exposure instead of adding to it.
    const inv = await bill(12, tx);
    const [doc] = await tx`select gross_total::float as g from document where id = ${inv.id}`;
    check("12 cartons bill at 108,000", doc.g === 108000, doc.g);
    const after = await credit();
    check("billed goods are owed once", after.o === 108000 && after.u === 0, JSON.stringify(after));
    await refused("nothing is left to bill", /left to bill/, (x) => bill(1, x, null, 750));

    // Straight from the order, with no delivery in between.
    await tx`update business_partner set credit_limit = null where id = ${cust.id}`;
    const so2 = await P.postSalesOrder({ ...b, partnerId: cust.id, lines: [{ itemId: item.id, qty: 2, uomId: ctn, unitPrice: 9000 }] }, tx);
    const ol2 = await line(so2.id);
    const direct = (qty: number, uomId: string | null, unitPrice: number, x: typeof tx) => P.postSalesInvoice({ ...b, partnerId: cust.id, dueDate: day, paymentType: "CREDIT", toDeliver: true,
      lines: [{ itemId: item.id, qty, uomId, unitPrice, sourceLineId: ol2 }] }, x);
    await refused("from the order: a carton price on pieces is refused", /agreed 750/, (x) => direct(24, null, 9000, x));
    await refused("from the order: 3 cartons when 2 were ordered are refused", /./, (x) => direct(3, ctn, 9000, x));
    await direct(12, null, 750, tx);
    await refused("from the order: 2 more cartons when 1 is left are refused", /./, (x) => direct(2, ctn, 9000, x));
    await direct(1, ctn, 9000, tx);
    check("from the order: 12 pieces and then 1 carton bill it exactly", true);

    const later = await P.postSalesInvoice({ ...b, partnerId: cust.id, dueDate: day, paymentType: "CREDIT", toDeliver: true, allowOverCreditLimit: true, creditOverrideReason: "probe",
      lines: [{ itemId: item.id, qty: 2, uomId: ctn, unitPrice: 9000 }] }, tx);
    const ll = await line(later.id);
    await refused("3 cartons cannot leave against a bill for 2", /left to deliver/, (x) =>
      P.postDelivery({ ...b, partnerId: cust.id, sourceDocumentId: later.id, lines: [{ itemId: item.id, qty: 3, uomId: ctn, sourceLineId: ll }] }, x));

    // Correcting an order in cartons, and the invoice made from it, keeps the cartons.
    const so3 = await P.postSalesOrder({ ...b, partnerId: cust.id, lines: [{ itemId: item.id, qty: 5, uomId: ctn, unitPrice: 9000 }] }, tx);
    const ol3 = await line(so3.id);
    const inv3 = await P.postSalesInvoice({ ...b, partnerId: cust.id, dueDate: day, paymentType: "CREDIT", toDeliver: true,
      lines: [{ itemId: item.id, qty: 24, uomId: null, unitPrice: 750, sourceLineId: ol3 }] }, tx);
    const fixed = await P.amendOrder({ companyId: co.id, documentId: so3.id, reason: "probe", cascade: true,
      order: { ...b, partnerId: cust.id, lines: [{ itemId: item.id, qty: 5, uomId: ctn, unitPrice: 8400, supersedesLineId: ol3 }] } }, tx);
    check("a corrected order of 5 cartons at 8,400 is 42,000", fixed.totalAfter === 42000, fixed.totalAfter);
    const [now3] = await tx`select gross_total::float as g from document where supersedes_document_id = ${inv3.id}`;
    check("its invoice of 24 pieces follows at 700 each", now3?.g === 16800, now3?.g);

    // The wrong unit on an order: 5 cartons should have been 5 pieces, unless goods have gone out against it.
    const lineOf = async (id: string) => (await tx`select id, base_qty::float as b, entered_uom_id as u from document_line where document_id = ${id}`)[0];
    const so4 = await P.postSalesOrder({ ...b, partnerId: cust.id, lines: [{ itemId: item.id, qty: 5, uomId: ctn, unitPrice: 9000 }] }, tx);
    const ol4 = await line(so4.id);
    const toUnit = (doc: string, src: string, qty: number, uomId: string | null, unitPrice: number, x: typeof tx) => P.amendOrder({ companyId: co.id, documentId: doc, reason: "probe", cascade: true,
      order: { ...b, partnerId: cust.id, lines: [{ itemId: item.id, qty, uomId, unitPrice, supersedesLineId: src }] } }, x);
    const v2 = await toUnit(so4.id, ol4, 5, null, 750, tx);
    const l4 = await lineOf(v2.replacementId);
    check("an order corrected from 5 cartons to 5 pieces asks for 5 pieces at 3,750", v2.totalAfter === 3750 && l4.b === 5 && l4.u === pc, JSON.stringify([v2.totalAfter, l4.b]));
    const so5 = await P.postSalesOrder({ ...b, partnerId: cust.id, lines: [{ itemId: item.id, qty: 5, uomId: ctn, unitPrice: 9000 }] }, tx);
    const ol5 = await line(so5.id);
    await P.postDelivery({ ...b, partnerId: cust.id, sourceDocumentId: so5.id, lines: [{ itemId: item.id, qty: 24, sourceLineId: ol5 }] }, tx);
    await refused("with 2 cartons out it cannot become 5 pieces", /24 of CHK-PACK has already been fulfilled/, (x) => toUnit(so5.id, ol5, 5, null, 750, x));
    const v5 = await toUnit(so5.id, ol5, 30, null, 750, tx);
    check("30 pieces still cover them", v5.totalAfter === 22500, v5.totalAfter);

    // An invoice whose goods wait: its unit may change, and what is left to deliver follows.
    const { goodsMovedFor } = await import("../lib/item-packs.ts");
    check("an unknown invoice has moved nothing", (await goodsMovedFor(co.id)) === false);
    const inv6 = await P.postSalesInvoice({ ...b, partnerId: cust.id, dueDate: day, paymentType: "CREDIT", toDeliver: true, lines: [{ itemId: item.id, qty: 2, uomId: ctn, unitPrice: 9000 }] }, tx);
    const v6 = await P.amendInvoice({ companyId: co.id, documentId: inv6.id, reason: "probe", invoice: { ...b, partnerId: cust.id, dueDate: day, paymentType: "CREDIT", toDeliver: true,
      lines: [{ itemId: item.id, qty: 2, uomId: null, unitPrice: 750, supersedesLineId: await line(inv6.id) }] } as never }, tx);
    const l6 = await lineOf(v6.replacementId);
    check("an invoice waiting to go, 2 cartons to 2 pieces, bills 1,500", v6.totalAfter === 1500 && l6.b === 2, JSON.stringify([v6.totalAfter, l6.b]));

    // Sold before anything was received: what the supplier billed for a carton is not the cost of a piece.
    const [item2] = await tx`insert into item (company_id, item_group_id, code, name, base_uom_id, serial, is_stocked, identity, code_is_manual)
      values (${co.id}, ${grp.id}, 'CHK-PACK2', 'Pack probe 2', ${pc}, 'CHK-PACK2', true, 'NONE', true) returning id`;
    await tx`insert into item_uom (company_id, item_id, uom_id, factor) values (${co.id}, ${item2.id}, ${ctn}, 12)`;
    await P.postPurchaseInvoice({ ...b, partnerId: supp.id, dueDate: day, lines: [{ itemId: item2.id, qty: 2, uomId: ctn, unitPrice: 7200 }] } as never, tx);
    await P.postDelivery({ ...b, partnerId: cust.id, allowNegativeStock: true, negativeStockReason: "probe", lines: [{ itemId: item2.id, qty: 1 }] } as never, tx);
    const [neg] = await tx`select provisional_unit_cost::float as c from negative_stock where item_id = ${item2.id}`;
    check("a piece sold ahead of its stock costs 600, not a carton's 7,200", neg?.c === 600, neg?.c);

    // Received in cartons, billed in cartons: the same price changes nothing, and GR/IR ends at nothing.
    const buy = async (code: string) => (await tx`insert into item (company_id, item_group_id, code, name, base_uom_id, serial, is_stocked, identity, code_is_manual)
      values (${co.id}, ${grp.id}, ${code}, ${code}, ${pc}, ${code}, true, 'NONE', true) returning id`)[0].id as string;
    const grir = async () => Number((await tx`select coalesce(sum(jl.base_amount), 0)::float as v from journal_line jl
      where jl.company_id = ${co.id} and jl.account_id = fn_system_account(${co.id}, 'GRIR_CLEARING')`)[0].v);
    const cost = async (id: string) => (await tx`select round(sum(qty_remaining * unit_cost), 2)::float as v from v_stock_lot_open where item_id = ${id}`)[0].v;
    const start = await grir();
    for (const [code, bills, want] of [
      ["CHK-B1", [[10, ctn, 7200]], 72000], ["CHK-B2", [[4, ctn, 7200], [72, null, 600]], 72000],
      ["CHK-B3", [[10, ctn, 8400]], 84000], ["CHK-B4", [[5, ctn, 8400], [5, ctn, 7200]], 78000],
    ] as [string, [number, string | null, number][], number][]) {
      const id = await buy(code);
      await tx`insert into item_uom (company_id, item_id, uom_id, factor) values (${co.id}, ${id}, ${ctn}, 12)`;
      const gr = await P.postGoodsReceipt({ ...b, partnerId: supp.id, lines: [{ itemId: id, qty: 10, uomId: ctn, unitCost: 7200 }] }, tx);
      const gl = await line(gr.id);
      for (const [qty, uomId, unitPrice] of bills) {
        await P.postPurchaseInvoice({ ...b, partnerId: supp.id, dueDate: day, goodsReceiptId: gr.id, lines: [{ itemId: id, qty, uomId, unitPrice, sourceLineId: gl }] } as never, tx);
      }
      check(`10 cartons at 7,200 billed ${bills.map(([q, u, p]) => `${q} ${u ? "CTN" : "PCS"} at ${p}`).join(" + ")} are worth ${want}`, (await cost(id)) === want, await cost(id));
      check("  and nothing waits in GR/IR", Math.abs((await grir()) - start) < 0.01, (await grir()) - start);
    }
    throw new Rollback();
  });
} catch (e) { if (!(e instanceof Rollback)) { bad++; console.log("  FAIL  stopped:", (e as Error).message); } }
await sql.end();
console.log(bad ? `\n${bad} failed` : "\nall passed");
process.exit(bad ? 1 : 0);
