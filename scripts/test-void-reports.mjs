// A voided sale or purchase leaves every report as if it never happened.
//
//   npx tsx scripts/test-void-reports.mjs
//
// A void keeps the original (status REVERSED) and posts a reversal: a new
// document of the same type, POSTED, with negative totals and no lines. A
// report that sums header totals of POSTED documents therefore drops the
// original but keeps the reversal, and shows the sale as minus itself. This
// suite posts sales, a correction and a purchase, voids them, and asks the
// report functions the screens use to be back where they started.
//
// Writes documents (no wipe). Run against a scratch database.

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.env.DATABASE_URL && existsSync(join(root, ".env"))) {
  for (const line of readFileSync(join(root, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
    if (m) { process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, ""); break; }
  }
}

const { sql } = await import("../lib/db.ts");
await takeTestLock(sql, "test-void-reports.mjs");
const P = await import("../lib/posting.ts");
const Q = await import("../lib/queries.ts");
const { salesOverview, purchasesOverview } = await import("../lib/overviews.ts");
const { monthPace } = await import("../lib/dashboard.ts");
const { executiveData } = await import("../lib/executive.ts");

let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
};
const n = (v) => Math.round(Number(v ?? 0) * 100) / 100;
const total = (rows, key) => n(rows.reduce((s, r) => s + Number(r[key] ?? 0), 0));

try {
  const [co] = await sql`select id, name from company order by created_at limit 1`;
  console.log(`\n  ${co.name}\n`);
  const stamp = Date.now().toString().slice(-6);
  const [{ day, from, to }] = await sql`
    select fn_shop_today()::text as day, date_trunc('month', fn_shop_today())::date::text as from,
           (fn_shop_today() + 1)::text as to`;
  const [wh] = await sql`select id from location where company_id = ${co.id} and is_stock_location and is_active
                          order by code limit 1`;
  const party = async (code, cols) => (await sql`insert into business_partner
    ${sql({ company_id: co.id, code: `${code}${stamp}`, name: `Void report ${code} ${stamp}`, ...cols })} returning id`)[0];
  const cust = await party("VRC", { is_customer: true, payment_terms_days: 30 });
  const supp = await party("VRS", { is_supplier: true });
  const [grp] = await sql`select id from item_group where company_id = ${co.id} and not purchase_only order by code limit 1`;
  const [uom] = await sql`select id from uom where company_id = ${co.id} limit 1`;
  const item = async (code, cols) => (await sql`insert into item ${sql({ company_id: co.id, item_group_id: grp.id,
    code: `${code}${stamp}`, serial: `${code}${stamp}`, name: `Void report ${code}`, base_uom_id: uom.id, is_stocked: true, ...cols })}
    returning id`)[0];
  const phone = await item("VRP", { tracks_serial: true, identity: "SERIAL" });
  const acc = await item("VRA", { tracks_serial: false });
  const imeis = [`VR-${stamp}-1`, `VR-${stamp}-2`];

  await P.postGoodsReceipt({ companyId: co.id, partnerId: supp.id, locationId: wh.id, docDate: day,
    lines: [{ itemId: phone.id, qty: 2, unitCost: 800_000, serials: imeis },
            { itemId: acc.id, qty: 10, unitCost: 5_000 }] });

  // Every figure a screen shows for sales or purchases, plus the ledger.
  const snapshot = async () => {
    const [so, po, pace, exec, so2, series, branch, region, cat, top, rcpt, spend, scat, is, bs, tb] = await Promise.all([
      salesOverview(co.id, null), purchasesOverview(co.id, null, { payables: true, stock: true }),
      monthPace(co.id, null), executiveData(co.id, from, to),
      Q.getSalesOverview(co.id, from, to), Q.getSalesSeries(co.id, from, to),
      Q.getRevenueByBranch(co.id, from, to), Q.getRevenueByRegion(co.id, from, to),
      Q.getRevenueByCustomerCategory(co.id, from, to), Q.getTopCustomers(co.id, 1, 1000),
      Q.getReceiptsByAccount(co.id, from, to), Q.getSupplierSpend(co.id, from, day),
      Q.getSpendBySupplierCategory(co.id, from, to), Q.getIncomeStatement(co.id, from, day),
      Q.getBalanceSheet(co.id, day),
      sql`select account_id, sum(base_amount)::float as bal from journal_line where company_id = ${co.id}
           group by 1 having sum(base_amount) <> 0 order by 1`,
    ]);
    const mine = top.find((r) => r.id === cust.id);
    const supplier = spend.find((r) => r.partner_id === supp.id);
    const stock = await sql`select item_id, sum(qty)::float as q from stock_movement
                             where item_id in (${phone.id}, ${acc.id}) group by 1 order by 1`;
    const units = await sql`select imei, status from v_stock_serial where imei in ${sql(imeis)} order by imei`;
    return {
      "sales overview (count, revenue, cost)": [so.kpi.sales, n(so.kpi.revenue), n(so.kpi.cost)],
      "sales overview 7-day chart": so.week.map((w) => n(w.revenue)),
      "sales overview takings": total(so.takings, "revenue"),
      "dashboard month pace": [n(pace.now), pace.sales, pace.weeks.map((w) => n(w.v))],
      "executive busy-hours": [total(exec.hours, "sales"), total(exec.hours, "amount")],
      "sales report overview": JSON.stringify(so2),
      "sales report series": JSON.stringify(series),
      "revenue by branch": [total(branch, "revenue"), total(branch, "invoices")],
      "revenue by region": [total(region, "revenue"), total(region, "invoices")],
      "revenue by customer category": [total(cat, "revenue"), total(cat, "invoices")],
      "this customer in top customers": mine ? [n(mine.revenue), mine.invoices] : null,
      "takings by channel": total(rcpt, "revenue"),
      "purchases overview month": [po.month.invoices, n(po.month.spend)],
      "this supplier's spend": supplier ? [n(supplier.spend), supplier.invoices] : null,
      "spend by supplier category": [total(scat, "revenue"), total(scat, "invoices")],
      "income statement": JSON.stringify(is),
      "balance sheet": JSON.stringify(bs),
      "trial balance": JSON.stringify(tb),
      "stock on hand": JSON.stringify(stock),
      "IMEI units": JSON.stringify(units),
    };
  };
  const sameAs = (label, base, now) => {
    const off = Object.keys(base).filter((k) => JSON.stringify(base[k]) !== JSON.stringify(now[k]));
    check(label, off.length === 0, off.map((k) => `\n          ${k}: ${JSON.stringify(base[k]).slice(0, 120)} -> ${JSON.stringify(now[k]).slice(0, 120)}`).join(""));
  };

  const base = await snapshot();

  // ---- a cash counter sale and a credit sale, then both voided -----------
  console.log("  sales voided\n");
  const cashSale = await P.postRetailSale({ companyId: co.id, partnerId: cust.id, locationId: wh.id,
    docDate: day, dueDate: day, paymentType: "CASH",
    lines: [{ itemId: phone.id, qty: 1, unitPrice: 1_000_000, serials: [imeis[0]] },
            { itemId: acc.id, qty: 2, unitPrice: 10_000 }] });
  const creditSale = await P.postRetailSale({ companyId: co.id, partnerId: cust.id, locationId: wh.id,
    docDate: day, dueDate: day, paymentType: "CREDIT",
    lines: [{ itemId: phone.id, qty: 1, unitPrice: 1_100_000, serials: [imeis[1]] }] });

  const sold = await snapshot();
  check("the sales show up first (dashboard month up by 2,120,000)",
    n(sold["dashboard month pace"][0] - base["dashboard month pace"][0]) === 2_120_000,
    JSON.stringify([base["dashboard month pace"][0], sold["dashboard month pace"][0]]));
  check("  and the customer has 2 invoices", JSON.stringify(sold["this customer in top customers"]) === "[2120000,2]",
    JSON.stringify(sold["this customer in top customers"]));
  check("  both IMEIs sold", sold["IMEI units"].split("SOLD").length === 3, sold["IMEI units"]);

  await P.voidDocument({ documentId: cashSale.id, reason: "test", goodsBack: true });
  await P.voidDocument({ documentId: creditSale.id, reason: "test", goodsBack: true });
  const voided = await snapshot();
  sameAs("after the voids every report and the ledger are back to the start", base, voided);

  // ---- a correction: void + replacement, counted once --------------------
  console.log("\n  invoice corrected\n");
  const toFix = await P.postRetailSale({ companyId: co.id, partnerId: cust.id, locationId: wh.id,
    docDate: day, dueDate: day, paymentType: "CREDIT",
    lines: [{ itemId: phone.id, qty: 1, unitPrice: 1_300_000, serials: [imeis[0]] }] });
  const fixed = await P.amendInvoice({ companyId: co.id, documentId: toFix.id, reason: "price agreed",
    invoice: { companyId: co.id, partnerId: cust.id, locationId: wh.id, docDate: day, dueDate: day,
      paymentType: "CREDIT", lines: [{ itemId: phone.id, qty: 1, unitPrice: 1_250_000, serials: [imeis[0]] }] } });
  const amended = await snapshot();
  check("the corrected sale counts once, at the new price",
    JSON.stringify(amended["this customer in top customers"]) === "[1250000,1]",
    JSON.stringify(amended["this customer in top customers"]));
  check("  dashboard month up by 1,250,000 only",
    n(amended["dashboard month pace"][0] - base["dashboard month pace"][0]) === 1_250_000);
  check("  revenue by branch up by 1,250,000 and one invoice",
    n(amended["revenue by branch"][0] - base["revenue by branch"][0]) === 1_250_000
    && amended["revenue by branch"][1] - base["revenue by branch"][1] === 1);
  const [cogs] = await sql`select count(*)::int as c, coalesce(sum(qty), 0)::float as q from stock_movement
                            where item_id = ${phone.id} and qty < 0
                              and document_id in (select id from document where status = 'POSTED')`;
  check("  the handset leaves stock once", cogs.q === -1, JSON.stringify(cogs));
  await P.voidDocument({ documentId: fixed.replacementId, reason: "test", goodsBack: true });
  sameAs("voiding the correction too puts everything back", base, await snapshot());

  // ---- a purchase invoice with its receipt, voided ------------------------
  console.log("\n  purchase voided\n");
  const pi = await P.postPurchaseWithReceipt({ companyId: co.id, partnerId: supp.id, locationId: wh.id,
    docDate: day, dueDate: day, lines: [{ itemId: acc.id, qty: 5, unitPrice: 6_000 }] });
  const bought = await snapshot();
  check("the purchase shows up first (supplier spend 30,000 on 1 invoice)",
    JSON.stringify(bought["this supplier's spend"]) === "[30000,1]", JSON.stringify(bought["this supplier's spend"]));
  check("  purchases month +30,000", n(bought["purchases overview month"][1] - base["purchases overview month"][1]) === 30_000);
  await P.voidDocument({ documentId: pi.id, reason: "test", goodsBack: true });
  sameAs("after the void every report, the stock and the ledger are back to the start", base, await snapshot());
} catch (e) {
  failures++;
  console.error(e);
} finally {
  await releaseTestLock(sql);
}
console.log(failures === 0 ? "\n  all void report tests pass\n" : `\n  ${failures} failure(s)\n`);
process.exit(failures === 0 ? 0 : 1);
