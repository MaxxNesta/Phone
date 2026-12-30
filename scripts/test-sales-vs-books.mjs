// Every sales, cost and profit figure on every screen is the ledger's.
//
//   npx tsx scripts/test-sales-vs-books.mjs
//
// One shop, two months, everything that can happen to a sale: counter sales,
// goods sent later and in parts, cash on delivery, discounts of each kind,
// free goods, returns with and without an invoice, credit notes before and
// after delivery, consigned goods, sales at purchase price, corrections, and
// voids on the day and after the month closed. After each step the shared
// list (lib/earned-sales.ts) is held to the ledger document by document; at
// the end every screen's total is held to the Income statement.
//
// Empties the transaction tables: a scratch database only.

import postgres from "postgres";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";
import { reportVsBooks } from "./report-vs-books.mjs";

const url = process.env.DATABASE_URL ?? "";
if (!(url.includes("localhost") || url.includes("127.0.0.1")) || process.env.ALLOW_DESTRUCTIVE_TESTS !== "1") {
  console.error("  Refusing: a local scratch database only, with ALLOW_DESTRUCTIVE_TESTS=1.");
  process.exit(1);
}
const P = await import("../lib/posting.ts");
const C = await import("../lib/cod.ts");
const Q = await import("../lib/queries.ts");
const { sql: app } = await import("../lib/db.ts");
const { phoneSales, atCostSales } = await import("../lib/phone.ts");
const { monthPace } = await import("../lib/dashboard.ts");
const { getMarkets } = await import("../lib/markets.ts");
const { getFlows } = await import("../lib/supply-chain.ts");
const { stockLedgerMoney } = await import("../lib/movements.ts");
const { discountReport } = await import("../lib/discount-report.ts");
const { notDeliveredTotal } = await import("../lib/earned-sales.ts");

const sql = postgres(url, { ssl: false, onnotice: () => {}, max: 2 });
let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok || !detail ? "" : `  ${detail}`}`);
};
const n = (v) => Math.round(Number(v ?? 0) * 100) / 100;
const near = (a, b) => Math.abs(Number(a ?? 0) - Number(b ?? 0)) < 0.05;
const add = (rows, key) => n(rows.reduce((t, r) => t + Number(r[key] ?? 0), 0));

await takeTestLock(sql, "test-sales-vs-books.mjs");
let period;
try {
  await resetTransactions(sql);
  const [co] = await sql`select id from company order by created_at limit 1`;
  const [loc] = await sql`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine
                            and not is_transit and is_active and parent_id is not null order by code limit 1`;
  const [{ today, then, first, later }] = await sql`
    select fn_shop_today()::text as today, (date_trunc('month', fn_shop_today()) - interval '20 days')::date::text as "then",
           (date_trunc('month', fn_shop_today()) - interval '1 month')::date::text as first, (fn_shop_today() + 1)::text as later`;
  const stamp = String(Date.now()).slice(-6);
  const partner = async (code, cols) => (await sql`insert into business_partner ${sql({ company_id: co.id,
    code: code + stamp, name: `Books ${code}`, payment_terms_days: 30, ...cols })} returning id`)[0].id;
  const supp = await partner("BKS", { is_supplier: true }), owner = await partner("BKO", { is_supplier: true });
  const cust = await partner("BKC", { is_customer: true }), other = await partner("BKD", { is_customer: true });
  const branch = await partner("BKB", { is_customer: true, at_cost: true });
  // A group whose sales and costs land where a shop's do: some groups are for purchases only.
  const [grp] = await sql`select id from item_group where company_id = ${co.id} and not purchase_only order by code limit 1`;
  const [uom] = await sql`select id from uom where company_id = ${co.id} order by code limit 1`;
  const item = async (code, cols = {}) => (await sql`insert into item ${sql({ company_id: co.id, item_group_id: grp.id,
    code: code + stamp, serial: code + stamp, name: `Books ${code}`, base_uom_id: uom.id, is_stocked: true, tracks_serial: false, ...cols })} returning id`)[0].id;
  const A = await item("BKA"), B = await item("BKX"), PHONE = await item("BKP", { tracks_serial: true, identity: "SERIAL" });
  const FIX = await item("BKF", { is_stocked: false }), CON = await item("BKN");
  const [free] = await sql`select id from foc_reason where company_id = ${co.id} and applies_to = 'SALE' and code = 'PROMOTION'`;
  const imei = Array.from({ length: 8 }, (_, i) => `BK${stamp}${i}`);

  await P.postGoodsReceipt({ companyId: co.id, partnerId: supp, locationId: loc.id, docDate: first, lines: [
    { itemId: A, qty: 200, unitCost: 100 }, { itemId: B, qty: 200, unitCost: 37.5 }, { itemId: PHONE, qty: 8, unitCost: 5000, serials: imei }] });
  await P.postGoodsReceipt({ companyId: co.id, partnerId: supp, locationId: loc.id, docDate: first, lines: [{ itemId: A, qty: 200, unitCost: 130 }] });

  const on = (docDate, partnerId = cust) => ({ companyId: co.id, partnerId, locationId: loc.id, docDate, dueDate: docDate, paymentType: "CREDIT",
    allowOverCreditLimit: true, creditOverrideReason: "test" });
  const a = (qty, unitPrice = 250, more = {}) => ({ itemId: A, qty, unitPrice, ...more });
  const b = (qty, unitPrice = 90, more = {}) => ({ itemId: B, qty, unitPrice, ...more });
  const lineOf = async (id, itemId = A) => (await sql`select id from document_line where document_id = ${id} and item_id = ${itemId} order by line_no limit 1`)[0].id;
  const send = async (inv, qty, day = today, itemId = A) => P.postDelivery({ companyId: co.id, partnerId: cust, locationId: loc.id, docDate: day,
    sourceDocumentId: inv.id, lines: [{ itemId, qty, sourceLineId: await lineOf(inv.id, itemId) }] });
  const voided = (doc) => P.voidDocument({ documentId: doc.id, reason: "test", goodsBack: true });
  const held = async () => {
    const [r] = await sql`select coalesce(sum(jl.base_amount) filter (where s.role = 'SHIPPED_NOT_INVOICED'), 0)::float as cost,
        coalesce(sum(jl.base_amount) filter (where s.role = 'BILLED_NOT_DELIVERED'), 0)::float as sales
      from journal_line jl join system_account s on s.account_id = jl.account_id and s.company_id = jl.company_id`;
    return { cost: n(r.cost), sales: n(-r.sales) };
  };
  const step = async (label, fn) => {
    let out;
    try { out = await fn(); } catch (e) { check(label, false, e.message); return null; }
    const off = await reportVsBooks(co.id);
    check(label, off.length === 0, off.map((r) => JSON.stringify(r)).join("\n          "));
    return out;
  };

  console.log("\n  Last month\n");
  const s1 = await step("a counter sale with each kind of discount and a free unit", () => P.postRetailSale({ ...on(then), voucherDiscountAmount: 77,
    lines: [a(10, 250, { discountPct: 5 }), b(3), { itemId: B, qty: 2, unitPrice: 0, focReasonId: free.id }, { itemId: FIX, qty: 1, unitPrice: 400 }] }));
  const s2 = await step("phones sold by IMEI", () => P.postRetailSale({ ...on(then), lines: [{ itemId: PHONE, qty: 3, unitPrice: 7000, serials: imei.slice(0, 3) }] }));
  const s3 = await step("dispatched with the invoice", () => P.postSaleWithDelivery({ ...on(then), lines: [a(8)] }));
  const w1 = await step("invoiced, goods to go later, with a free unit and a voucher", () => P.postSalesInvoice({ ...on(then), toDeliver: true, deliveryFee: 500,
    voucherDiscountAmount: 100, lines: [a(20), { itemId: B, qty: 4, unitPrice: 0, focReasonId: free.id }] }));
  const w1a = await step("the first 5 sent", () => send(w1, 5, then));
  const w2 = await step("another waiting invoice", () => P.postSalesInvoice({ ...on(then), toDeliver: true, lines: [a(10), b(10)] }));
  const w3 = await step("and one that will be voided unsent", () => P.postSalesInvoice({ ...on(then), toDeliver: true, lines: [a(6)] }));
  const d1 = await step("goods out, no invoice yet", () => P.postDelivery({ companyId: co.id, partnerId: cust, locationId: loc.id, docDate: then, lines: [a(12), b(5)] }));
  await step("some of them come back before any bill", async () => P.postSalesReturn({ companyId: co.id, partnerId: cust, locationId: loc.id, docDate: then,
    sourceDocumentId: d1.id, lines: [{ ...a(2), sourceLineId: await lineOf(d1.id) }] }));
  const s4 = await step("a sale to void after the month closes", () => P.postRetailSale({ ...on(then, other), lines: [a(4), b(4, 90, { discountPct: 10 })] }));
  await step("a return against it", async () => P.postSalesReturn({ companyId: co.id, partnerId: cust, locationId: loc.id, docDate: then,
    sourceDocumentId: s1.id, lines: [{ ...a(1, 237.5), sourceLineId: await lineOf(s1.id) }] }));
  const w4 = await step("sent last month", () => P.postSalesInvoice({ ...on(then), toDeliver: true, lines: [a(3)] }));
  const w4a = await step("in full", () => send(w4, 3, then));

  [period] = await sql`select id, status from fiscal_period where company_id = ${co.id} and ${then}::date between start_date and end_date`;
  await sql`update fiscal_period set status = 'CLOSED' where id = ${period.id}`;

  console.log("\n  This month, last month closed\n");
  await step("last month's sale voided: taken off this month", () => voided(s4));
  await step("last month's delivery voided", () => voided(w4a));
  await step("and sent again", () => send(w4, 3));
  await step("the rest of the first invoice sent", () => send(w1, 15));
  const credit = (src, amount, category) => P.postCreditNote({ companyId: co.id, partnerId: cust, docDate: today, sourceDocumentId: src.id, amount, category, reason: "test" });
  const early = async (qty) => { try {
    await P.postSalesReturn({ companyId: co.id, partnerId: cust, locationId: loc.id, docDate: today, sourceDocumentId: w2.id,
      lines: [{ ...a(qty), sourceLineId: await lineOf(w2.id) }] }); return "posted"; } catch (e) { return e.message; } };
  check("goods not sent yet cannot come back", /not delivered yet/.test(await early(1)), await early(1));
  await step("a discount note before anything is sent", () => credit(w2, 200, "DISCOUNT"));
  const w2a = await step("part sent", () => send(w2, 4));
  await step("a note for more than is still waiting", () => credit(w2, 2500, "OTHER"));
  await step("that delivery undone", () => voided(w2a));
  await step("sent again", () => send(w2, 4));
  const more = await early(5);
  check("4 sent: 5 cannot come back", /has 4 of/.test(more), more);
  await step("but 1 can", () => early(1).then((r) => { if (r !== "posted") throw new Error(r); }));
  await step("and the rest", async () => { await send(w2, 6); await send(w2, 10, today, B); });
  await step("an unsent invoice voided", () => voided(w3));
  const cn = await step("a discount note after the sale", () => credit(s3, 150, "DISCOUNT"));
  await step("and one for the goods", () => credit(s3, 90, "BILLING_ERROR"));
  await step("the discount note voided", () => voided(cn));
  await step("billed this month for goods sent last month", () => P.postSalesInvoice({ ...on(today), deliveryId: d1.id, lines: [a(6), b(5)] }));
  await step("some of the billed goods come back", async () => P.postSalesReturn({ companyId: co.id, partnerId: cust, locationId: loc.id, docDate: today,
    sourceDocumentId: d1.id, lines: [{ ...b(2), sourceLineId: await lineOf(d1.id, B) }] }));
  await step("one phone comes back by IMEI", async () => P.postSalesReturn({ companyId: co.id, partnerId: cust, locationId: loc.id, docDate: today,
    sourceDocumentId: s2.id, lines: [{ itemId: PHONE, qty: 1, unitPrice: 7000, serials: [imei[1]], sourceLineId: await lineOf(s2.id, PHONE) }] }));
  await step("a free unit comes back", async () => P.postSalesReturn({ companyId: co.id, partnerId: cust, locationId: loc.id, docDate: today,
    sourceDocumentId: s1.id, lines: [{ itemId: B, qty: 1, unitPrice: 0, focReasonId: free.id,
      sourceLineId: (await sql`select id from document_line where document_id = ${s1.id} and foc_reason_id is not null`)[0].id }] }));
  await step("goods come back with no invoice named", () => P.postSalesReturn({ companyId: co.id, partnerId: other, locationId: loc.id, docDate: today, lines: [a(1, 200)] }));
  const s5 = await step("a sale voided the same day", () => P.postRetailSale({ ...on(today), lines: [a(5)] }));
  await step("is nowhere", () => voided(s5));
  const s6 = await step("a sale", () => P.postRetailSale({ ...on(today, other), lines: [a(7, 260), { itemId: PHONE, qty: 1, unitPrice: 6800, serials: [imei[3]] }] }));
  await step("corrected: a lower price", () => P.amendInvoice({ companyId: co.id, documentId: s6.id, reason: "price", invoice: { ...on(today, other),
    lines: [a(7, 240), { itemId: PHONE, qty: 1, unitPrice: 6500, serials: [imei[3]] }] } }));
  await step("given free on its own: no sale and no cost of sales", () => P.postFreeGoods({ companyId: co.id, partnerId: cust, focReasonId: free.id, locationId: loc.id,
    docDate: today, toDeliver: false, lines: [{ itemId: B, qty: 3 }] }));

  const [driver] = await sql`insert into driver (company_id, code, name) values (${co.id}, ${"BK" + stamp}, 'Books driver') returning id`;
  await step("cash on delivery: sent, paid at the door", () => app.begin(async (tx) => {
    const inv = await P.postSalesInvoice({ ...on(today), paymentType: "COD", codOnHandover: true, toDeliver: true, deliveryFee: 300, driverId: driver.id, lines: [a(4)] }, tx);
    const [l] = await tx`select id from document_line where document_id = ${inv.id}`;
    const parcel = await C.codDispatch(tx, { companyId: co.id, invoiceId: inv.id, docDate: today, driverId: driver.id, lines: [{ lineId: l.id, qty: 4 }] });
    await C.confirmHandover(tx, { companyId: co.id, parcelId: parcel.id, docDate: today, payment: { to: "DRIVER", amount: 1300 } });
  }));

  const [ag] = await sql`insert into consignment_agreement (company_id, partner_id) values (${co.id}, ${owner}) returning id`;
  const [agl] = await sql`insert into consignment_agreement_line (company_id, agreement_id, item_id, pricing_method, pricing_value)
    values (${co.id}, ${ag.id}, ${CON}, 'PERCENTAGE', 75) returning id`;
  await P.postConsignmentReceipt({ companyId: co.id, partnerId: owner, locationId: loc.id, docDate: today, lines: [{ itemId: CON, qty: 10, agreementLineId: agl.id }] });
  await step("a consigned accessory sold", () => P.postRetailSale({ ...on(today), lines: [a(1), { itemId: CON, qty: 3, unitPrice: 1000, source: "CONSIGNMENT", consignorId: owner }] }));
  await step("sold to a branch at purchase price", async () => {
    const [price] = await P.previewAtCost(co.id, loc.id, [{ itemId: PHONE, qty: 1, unitPrice: 0, serials: [imei[5]] }]);
    await P.postRetailSale({ ...on(today, branch), atCost: true, lines: [{ itemId: PHONE, qty: 1, unitPrice: price, serials: [imei[5]] }] });
  });
  await step("an invoice left waiting at the end", () => P.postSalesInvoice({ ...on(today), toDeliver: true, voucherDiscountAmount: 60, lines: [a(2)] }));
  void s1; void w1a;

  // ------------------------------------------------ every screen, one figure
  for (const [label, from, next] of [["last month", first, null], ["this month", today.slice(0, 8) + "01", later], ["both months", first, later]]) {
    console.log(`\n  Every screen, ${label}\n`);
    const end = next ?? (await sql`select date_trunc('month', fn_shop_today())::date::text as d`)[0].d;
    const [last] = await sql`select (${end}::date - 1)::text as d`;
    const is = await Q.getIncomeStatement(co.id, from, last.d);
    const roles = Object.fromEntries((await sql`select role, account_id from system_account where company_id = ${co.id}`).map((r) => [r.role, r.account_id]));
    const cogsIds = new Set((await sql`select account_id from account_determination where company_id = ${co.id} and role = 'COGS'`).map((r) => r.account_id));
    const at = await atCostSales(co.id, from, last.d);
    const books = {
      sales: n(is.filter((r) => r.account_type === "REVENUE" && r.id !== roles.DELIVERY_INCOME).reduce((t, r) => t + Number(r.amount), 0) - at.amount),
      cost: n(is.filter((r) => r.account_type === "COGS" && cogsIds.has(r.id)).reduce((t, r) => t + Number(r.amount), 0) - at.amount),
    };
    const o = await Q.getSalesOverview(co.id, from, last.d);
    check(`Sales report is the Income statement: ${books.sales.toLocaleString()} sales, ${books.cost.toLocaleString()} cost`,
      near(o.now.net, books.sales) && near(o.now.cost, books.cost), JSON.stringify([o.now, books]));
    const same = (what, sales, cost) => check(what, near(sales, books.sales) && (cost === undefined || near(cost, books.cost)), JSON.stringify([sales, cost, books]));
    for (const by of ["item", "customer", "category", "brand"]) {
      const rows = await Q.getSalesBreakdown(co.id, from, last.d, by, null);
      same(`Sales report by ${by}`, add(rows, "revenue"), add(rows, "cost"));
      const odd = rows.filter((r) => !near(r.gross - r.discount - r.returned, r.revenue));
      check("  and on every row gross less discounts and returns is net sales", odd.length === 0, JSON.stringify(odd));
    }
    const facts = await Q.getSalesPivotFacts(co.id, from, last.d);
    same("Pivot table", add(facts, "revenue"), add(facts, "cost"));
    const { rows: series } = await Q.getSalesSeries(co.id, from, last.d);
    same("Sales by day", add(series, "revenue"), n(add(series, "revenue") - add(series, "profit")));
    for (const by of ["model", "variant", "imei", "customer", "region", "branch", "salesperson", "day"]) {
      const rows = await phoneSales(co.id, from, last.d, by, false);
      same(`Sales & margin by ${by}`, add(rows, "revenue"), add(rows, "cost"));
    }
    same("Overview by state", add(await Q.getRevenueByRegion(co.id, from, end), "revenue"));
    same("Overview by customer type", add(await Q.getRevenueByCustomerCategory(co.id, from, end), "revenue"));
    same("Overview by category", add(await Q.getTopCategories(co.id, from, end, 999), "revenue"));
    // Only items that earned something: one with more given back than sold is not a top item.
    const net = (await phoneSales(co.id, from, last.d, "variant", false)).filter((r) => r.revenue > 0);
    check("Top items are the items that earned something", near(add(await Q.getTopItems(co.id, from, end, 999), "revenue"), add(net, "revenue")));
    const places = Object.values((await getMarkets(co.id, from, last.d)).regions);
    same("Sales map", add(places, "sales"), add(places, "sales") - add(places, "gp"));
    let rev = 0, cost = 0;
    for (const i of [A, B, PHONE, FIX, CON]) {
      const r = await stockLedgerMoney(co.id, i, { from, to: last.d, locs: null });
      rev += r.revenue; cost += r.cost;
    }
    same("By item stock view (purchase-price sales in it)", rev - at.amount, cost - at.amount);
    const out = (await getFlows(co.id, { from, to: last.d })).filter((f) => f.side === "out");
    same("Supply chain, goods to customers (purchase-price sales in it)", add(out, "value") - at.amount);
    const d = await discountReport(co.id, "sales", from, end, null);
    const cut = add(await Q.getSalesBreakdown(co.id, from, last.d, "item", null), "discount");
    check(`Discounts given ${n(d.totals.total)}, less ${n(d.totals.waiting)} waiting for delivery, is Sales Discounts in the ledger and in the Sales report`,
      near(d.totals.total - d.totals.waiting, d.ledger[0].v) && near(d.ledger[0].v, cut), JSON.stringify([d.totals, d.ledger, cut]));
    check("  and month by month", near(add(d.byMonth, "total"), d.totals.total) && near(add(d.byMonth, "ledger"), d.ledger[0].v), JSON.stringify(d.byMonth));
  }

  console.log("\n  What waits\n");
  const pace = await monthPace(co.id, null);
  const thisMonth = await Q.getSalesOverview(co.id, today.slice(0, 8) + "01", today);
  check("Dashboard month is the Sales report's", near(pace.now, thisMonth.now.net), JSON.stringify(pace));
  const h = await held();
  check("invoiced and not delivered, on screen and in Billed Not Delivered", near(await notDeliveredTotal(co.id, today), h.sales), JSON.stringify([await notDeliveredTotal(co.id, today), h]));
  const [view] = await sql`select coalesce(sum(value_unclaimed), 0)::float as v from v_delivery_cost_unclaimed where company_id = ${co.id}`;
  check("goods out with no invoice, on screen and in Shipped Not Invoiced", near(view.v, h.cost), JSON.stringify([view, h]));
  // 12 went out, 2 came back unbilled, 6 were billed: 4 of A are still owed a bill, and nothing else.
  check("  which is the 4 never billed, and none left behind by the delivery sent again", near(h.cost, 400) || near(h.cost, 520), JSON.stringify(h));
} catch (e) {
  failures++;
  console.error(e);
} finally {
  if (period) await sql`update fiscal_period set status = ${period.status} where id = ${period.id}`;
  await releaseTestLock(sql);
  await sql.end();
}
console.log(failures === 0 ? "\n  every sales figure is the ledger's\n" : `\n  ${failures} failed\n`);
process.exit(failures === 0 ? 0 : 1);
