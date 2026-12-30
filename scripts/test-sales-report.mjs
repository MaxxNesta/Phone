// What a sales report counts: the goods customers have received.
//
//   npx tsx scripts/test-sales-profitability.mjs
//
// Posts real documents and empties the transaction tables first. Run against
// a scratch database.
//
// A sale counts when the customer has the goods (lib/earned-sales.ts, owner
// 2026-12-30), as the ledger does. What is invoiced and not delivered stands
// beside the figures and is in none of them.
//
// So the cases are the ones where invoice and goods part ways: goods out in
// one month billed in the next, a bill with nothing shipped against it, a
// part shipment, one delivery billed twice, free goods sent later, a price
// lowered before delivery, and a delivery undone. After each, the report has
// to say what the ledger says.

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

if (!process.env.DATABASE_URL && existsSync(join(root, ".env"))) {
  for (const line of readFileSync(join(root, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
    if (m) process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, "");
  }
}

const P = await import("../lib/posting.ts");
const { getSalesBreakdown, getSalesOverview, getSalesSeries, getSalesPivotFacts } = await import("../lib/queries.ts");
const { phoneSales } = await import("../lib/phone.ts");
const { reportVsBooks } = await import("./report-vs-books.mjs");

const url = process.env.DATABASE_URL;
const local = url.includes("localhost") || url.includes("127.0.0.1");
const pooled = url.includes("-pooler.") || url.includes("pgbouncer=true");
const sql = postgres(url, { ssl: local ? false : "require", prepare: !pooled, onnotice: () => {}, max: 1 });

await takeTestLock(sql, "test-sales-profitability.mjs");
let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
};
const n = (v) => Number(v ?? 0);
const r4 = (v) => Math.round(n(v) * 10000) / 10000;

const JUNE = "2026-06-10";
const JULY = "2026-07-10";
const Q2 = ["2026-04-01", "2026-06-30"];
const Q3 = ["2026-07-01", "2026-09-30"];
const YEAR = ["2026-01-01", "2026-12-31"];

try {
  const [co] = await sql`select id from company order by created_at limit 1`;
  const [loc] = await sql`
    select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit order by code limit 1`;

  await resetTransactions(sql);

  const party = async (code, name, cols) => {
    const [found] = await sql`
      select id from business_partner where company_id = ${co.id} and code = ${code}`;
    if (found) return found;
    return (await sql`
      insert into business_partner ${sql({ company_id: co.id, code, name, ...cols })}
      returning id`)[0];
  };
  const cust = await party("SPB-C", "Basis Customer", { is_customer: true, payment_terms_days: 30 });
  const other = await party("SPB-D", "Basis Customer Two", { is_customer: true, payment_terms_days: 30 });
  const supp = await party("SPB-S", "Basis Supplier", { is_supplier: true });

  const [item] = await sql`
    select id, code from item where company_id = ${co.id} and is_stocked and not tracks_serial order by code limit 1`;
  if (!item) throw new Error("This suite needs one stocked item.");

  const base = { companyId: co.id, locationId: loc.id };
  const buy = (qty, cost, day) => P.postGoodsReceipt({
    ...base, partnerId: supp.id, docDate: day,
    lines: [{ itemId: item.id, qty, unitCost: cost }] });

  /** Every cut of the report, as one set of totals. */
  const totals = async ([from, to]) => {
    const cuts = {};
    for (const by of ["item", "customer", "category", "brand"]) {
      const rows = await getSalesBreakdown(co.id, from, to, by, null);
      cuts[by] = {
        revenue: r4(rows.reduce((t, r) => t + r.revenue, 0)),
        cost: r4(rows.reduce((t, r) => t + r.cost, 0)),
        unmatched: r4(rows.reduce((t, r) => t + r.unmatched, 0)),
        qty: r4(rows.reduce((t, r) => t + r.qty, 0)),
        freeQty: r4(rows.reduce((t, r) => t + r.freeQty, 0)),
        rows,
      };
    }
    return { ...cuts.item, cuts };
  };

  /** Both customers' sales and cost, day by day, as the ledger posted them. */
  const booksAgree = async (label) => {
    const off = [...await reportVsBooks(co.id, cust.id), ...await reportVsBooks(co.id, other.id)];
    check(`${label}: the report says what the ledger says`, off.length === 0, off.length ? JSON.stringify(off) : "");
  };

  /** The same figure however the report is sliced, or the report is lying. */
  const agrees = (t, label) => {
    const keys = ["revenue", "cost", "unmatched", "qty"];
    const bad = Object.entries(t.cuts).filter(([, c]) =>
      keys.some((k) => c[k] !== t.cuts.item[k]));
    check(`${label}: every cut shows the same totals`, bad.length === 0,
      bad.map(([k, c]) => `${k} ${c.revenue}/${c.cost}`).join(" "));
  };

  // ----------------------------------------------- goods and bill together
  console.log("\n  a counter sale, where nothing is out of step\n");
  await buy(100, 1000, JUNE);
  await P.postSaleWithDelivery({ ...base, partnerId: cust.id, docDate: JUNE, dueDate: JUNE,
    paymentType: "CREDIT", lines: [{ itemId: item.id, qty: 10, unitPrice: 2500 }] });

  let r = await totals(Q2);
  check("the revenue is there", r.revenue === 25000, `${r.revenue}`);
  check("and the cost of the goods behind it", r.cost === 10000, `${r.cost}`);
  check("nothing is waiting to be shipped", r.unmatched === 0, `${r.unmatched}`);
  agrees(r, "counter sale");
  await booksAgree("counter sale");

  // ------------------------------------------- goods in June, bill in July
  console.log("\n  goods out in June, billed in July\n");
  const juneDelivery = await P.postDelivery({ ...base, partnerId: cust.id, docDate: JUNE,
    lines: [{ itemId: item.id, qty: 20, unitPrice: 2500 }] });
  await P.postSalesInvoice({ ...base, partnerId: cust.id, docDate: JULY, dueDate: JULY,
    paymentType: "CREDIT", deliveryId: juneDelivery.id,
    lines: [{ itemId: item.id, qty: 20, unitPrice: 2500 }] });

  r = await totals(Q3);
  /* The case the report used to need two readings for. Cost was recognised
     when the goods left, so June carried the cost and July the revenue and
     neither month told the truth on its own. Cost of sales moved to the
     invoice (docs/03-decisions.md, D8), so both halves now land in July
     together and one reading is enough. */
  check("July has the cost behind its revenue",
    r.revenue === 50000 && r.cost === 20000, `${r.revenue} / ${r.cost}`);
  check("and nothing of it is waiting to ship", r.unmatched === 0, `${r.unmatched}`);

  r = await totals(Q2);
  check("June keeps only its own sale, not July's cost",
    r.revenue === 25000 && r.cost === 10000, `${r.revenue} / ${r.cost}`);
  agrees(r, "June");

  // ---------------------------------------------- a bill with nothing sent
  console.log("\n  a bill with nothing shipped against it\n");
  await P.postSalesInvoice({ ...base, partnerId: other.id, docDate: JULY, dueDate: JULY,
    paymentType: "CREDIT", toDeliver: true,
    lines: [{ itemId: item.id, qty: 8, unitPrice: 3000 }] });

  r = await totals(Q3);
  check("it is no sale yet: the customer has nothing",
    r.revenue === 50000, `${r.revenue}`);
  check("it stands beside as invoiced, not delivered yet", r.unmatched === 24000, `${r.unmatched}`);
  check("and no cost is invented for it", r.cost === 20000, `${r.cost}`);
  const unbilled = r.cuts.customer.rows.find((x) => x.code === "SPB-D");
  check("the customer has a row all the same, with no sale and no cost",
    unbilled && unbilled.revenue === 0 && unbilled.cost === 0 && unbilled.marginPct === null,
    `${unbilled?.revenue} / ${unbilled?.cost}`);
  check("  and the whole of it as not delivered",
    unbilled && unbilled.unmatched === 24000, `${unbilled?.unmatched}`);
  agrees(r, "undelivered bill");
  await booksAgree("undelivered bill");

  // ------------------------------------------------------- a part shipment
  console.log("\n  half the goods go out\n");
  const [pending] = await sql`
    select id from document where company_id = ${co.id}
      and doc_type = 'SALES_INVOICE' and partner_id = ${other.id}`;
  await P.postDelivery({ ...base, partnerId: other.id, docDate: JULY,
    sourceDocumentId: pending.id,
    lines: [{ itemId: item.id, qty: 6, unitPrice: 3000 }] });

  r = await totals(Q3);
  check("the six delivered are sold",
    r.revenue === 50000 + 18000 && r.qty === 26, `${r.revenue} / ${r.qty}`);
  check("two eighths of it is still owed as goods",
    r.unmatched === 6000, `${r.unmatched}`);
  check("and the cost of the six has been recognised",
    r.cost === 20000 + 6000, `${r.cost}`);
  agrees(r, "part shipment");
  await booksAgree("part shipment");

  // --------------------------------------------- one delivery, two invoices
  console.log("\n  one delivery billed across two invoices\n");
  const split = await P.postDelivery({ ...base, partnerId: cust.id, docDate: JULY,
    lines: [{ itemId: item.id, qty: 10, unitPrice: 2500 }] });
  for (const qty of [4, 6]) {
    await P.postSalesInvoice({ ...base, partnerId: cust.id, docDate: JULY, dueDate: JULY,
      paymentType: "CREDIT", deliveryId: split.id,
      lines: [{ itemId: item.id, qty, unitPrice: 2500 }] });
  }

  const after = await totals(Q3);
  check("the goods are costed once, not once per invoice",
    after.cost === 26000 + 10000, `${after.cost}`);
  check("and both invoices count as revenue",
    after.revenue === 68000 + 25000 && after.unmatched === 6000,
    `${after.revenue} / ${after.unmatched}`);
  agrees(after, "split billing");

  // -------------------------------------------------------- a giveaway
  console.log("\n  a giveaway, which earns nothing and costs elsewhere\n");
  const [promo] = await sql`
    select id from foc_reason where company_id = ${co.id} and code = 'PROMOTION'`;
  await P.postDelivery({ ...base, partnerId: cust.id, docDate: JULY,
    lines: [{ itemId: item.id, qty: 5, focReasonId: promo.id }] });

  const gift = await totals(Q3);
  check("it changes neither revenue nor cost of sales",
    gift.revenue === after.revenue && gift.cost === after.cost,
    `${gift.revenue} / ${gift.cost}`);

  // --------------------------------------------------- the whole year ties
  console.log("\n  over a window wide enough to hold all of it\n");
  const year = await totals(YEAR);
  check("everything delivered is counted", year.revenue === 118000, `${year.revenue}`);
  check("the cost released against them is too", year.cost === 46000, `${year.cost}`);
  check("and what has still not shipped is flagged",
    year.unmatched === 6000, `${year.unmatched}`);
  agrees(year, "year");
  await booksAgree("year");

  // ------------------------------------------------------------- overview
  console.log("\n  the overview agrees with the tables\n");
  const ov = await getSalesOverview(co.id, YEAR[0], YEAR[1], null);
  check("net sales match", r4(ov.now.net) === year.revenue, `${r4(ov.now.net)}`);
  check("cost matches", r4(ov.now.cost) === year.cost, `${r4(ov.now.cost)}`);
  check("and so does what has not shipped",
    r4(ov.now.unmatched) === year.unmatched, `${r4(ov.now.unmatched)}`);
  const monthNet = r4(ov.series.reduce((t, m) => t + n(m.net), 0));
  check("the monthly series adds up to the period",
    monthNet === year.revenue, `${monthNet} vs ${year.revenue}`);
  const july = ov.series.find((m) => m.month === "2026-07");
  check("July carries what was delivered in July",
    r4(july.net) === 93000, `${r4(july.net)}`);

  const margin = async () => (await phoneSales(co.id, YEAR[0], YEAR[1], "customer", false)).reduce((t, x) => ({ revenue: t.revenue + n(x.revenue), cost: t.cost + n(x.cost) }), { revenue: 0, cost: 0 });
  const everywhere = async (label) => {
    const t = await totals(YEAR), m = await margin(), o = (await getSalesOverview(co.id, YEAR[0], YEAR[1], null)).now;
    const s = (await getSalesSeries(co.id, YEAR[0], YEAR[1])).rows.reduce((a, x) => ({ revenue: a.revenue + n(x.revenue), profit: a.profit + n(x.profit) }), { revenue: 0, profit: 0 });
    const f = (await getSalesPivotFacts(co.id, YEAR[0], YEAR[1])).reduce((a, x) => ({ revenue: a.revenue + n(x.revenue), cost: a.cost + n(x.cost) }), { revenue: 0, cost: 0 });
    const said = { report: [t.revenue, t.cost], overview: [o.net, o.cost], margin: [m.revenue, m.cost], chart: [s.revenue, s.revenue - s.profit], pivot: [f.revenue, f.cost] };
    check(`${label}: Sales report, Sales & margin, the charts and the pivot agree`,
      Object.values(said).every(([a, b]) => r4(a) === t.revenue && r4(b) === t.cost), JSON.stringify(said));
    await booksAgree(label);
    return t;
  };
  await everywhere("so far");

  // ------------------------------------ free goods, a lower price, a void
  console.log("\n  sent in August with free ones, after a lower price, then undone\n");
  const AUG = "2026-08-10", Q3END = "2026-09-30";
  const promised = await P.postSalesInvoice({ ...base, partnerId: other.id, docDate: JULY, dueDate: JULY,
    paymentType: "CREDIT", toDeliver: true,
    lines: [{ itemId: item.id, qty: 10, unitPrice: 3000 }, { itemId: item.id, qty: 2, unitPrice: 0, focReasonId: promo.id }] });
  let t = await everywhere("billed in July");
  check("nothing of it is a sale, and no free unit has left", t.revenue === 118000 && t.unmatched === 36000 && t.freeQty === 0, `${t.revenue} / ${t.unmatched} / ${t.freeQty}`);
  await P.postCreditNote({ companyId: co.id, partnerId: other.id, sourceDocumentId: promised.id, docDate: JULY, amount: 5000, reason: "price agreed lower", category: "BILLING_ERROR" });
  t = await everywhere("price lowered");
  check("a lower price before delivery comes off what waits, not off sales", t.revenue === 118000 && t.unmatched === 31000, `${t.revenue} / ${t.unmatched}`);
  const lines = await sql`select id, foc_reason_id from document_line where document_id = ${promised.id} order by line_no`;
  const sent = await P.postDelivery({ ...base, partnerId: other.id, docDate: AUG, sourceDocumentId: promised.id,
    lines: [{ itemId: item.id, qty: 10, unitPrice: 3000, sourceLineId: lines[0].id }, { itemId: item.id, qty: 2, focReasonId: promo.id, sourceLineId: lines[1].id }] });
  t = await everywhere("delivered in August");
  check("the sale is 25,000, with the cost of the two free ones in it", t.revenue === 143000 && t.cost === 46000 + 12000 && t.freeQty === 2 && t.unmatched === 6000,
    `${t.revenue} / ${t.cost} / ${t.freeQty} / ${t.unmatched}`);
  check("July still does not have it", (await totals([Q3[0], "2026-07-31"])).revenue === 93000 && (await totals(["2026-08-01", Q3END])).revenue === 25000);
  check("and July's own report says 31,000 of it was waiting then", (await totals([Q3[0], "2026-07-31"])).unmatched === 31000);
  await P.voidDocument({ companyId: co.id, documentId: sent.id, reason: "wrong address", goodsBack: true });
  t = await everywhere("delivery undone");
  check("undone, it is waiting again", t.revenue === 118000 && t.unmatched === 31000 && t.freeQty === 0, `${t.revenue} / ${t.unmatched} / ${t.freeQty}`);

  // ------------------------------------------ a shop that tracks no serials
  console.log("\n  by product: every product where nothing has a serial number, only phones where they do\n");
  const [{ features }] = await sql`select features from company where id = ${co.id}`;
  const byModel = async (on) => {
    await sql`update company set features = coalesce(features, '{}'::jsonb) || ${sql.json({ serial_tracking: on })} where id = ${co.id}`;
    return r4((await getSalesBreakdown(co.id, YEAR[0], YEAR[1], "model")).reduce((t, r) => t + n(r.revenue), 0));
  };
  try {
    const off = await byModel(false), on = await byModel(true);
    check("without serials it adds up to all sales", off === year.revenue, `${off} vs ${year.revenue}`);
    check("with serials, goods sold by quantity stay out", on < off, `${on} vs ${off}`);
  } finally { await sql`update company set features = ${features === null ? null : sql.json(features)} where id = ${co.id}`; }

  console.log(`\n${failures === 0 ? "All checks passed." : `${failures} check(s) failed.`}\n`);
} finally {
  await releaseTestLock(sql);
  await sql.end();
}
process.exit(failures === 0 ? 0 : 1);
