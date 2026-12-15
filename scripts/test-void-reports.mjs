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
const { monthPace, collected30 } = await import("../lib/dashboard.ts");
const { getIndirectCashFlow } = await import("../lib/indirect-cash-flow.ts");
const { getPartnerLedger } = await import("../lib/partner-ledger.ts");
const { bankRecPosition } = await import("../lib/bank-rec.ts");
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
  const acct = async (code) => (await sql`select id from account where company_id = ${co.id} and code = ${code}`)[0];
  const cash = await acct("1110"), bank = await acct("1121");
  const [expense] = await sql`select id from account where company_id = ${co.id} and account_type = 'EXPENSE'
                               and is_postable and is_active and not is_cash_account order by code limit 1`;
  const [income] = await sql`select id from account where company_id = ${co.id} and account_type = 'REVENUE'
                              and is_postable and is_active order by code limit 1`;
  const [branch] = await sql`select id from location where company_id = ${co.id} and parent_id is null and is_active
                              order by code limit 1`;
  // A bank statement for the month, so the reconciliation proof is in the snapshot.
  const [stmt] = await sql`insert into bank_statement (company_id, account_id, statement_no, from_date, to_date)
    values (${co.id}, ${bank.id}, ${`VR-${stamp}`}, ${from}::date, ${day}::date) returning id`;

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
    const money = await Promise.all([
      Q.getAging(co.id, "SALES_INVOICE"), Q.getAging(co.id, "PURCHASE_INVOICE"),
      // Sorted here: rows with the same date come back in no fixed order.
      ...["SALES_INVOICE", "PURCHASE_INVOICE"].map(async (t) => [...await Q.getOpenItems(co.id, t)]
        .sort((a, b) => String(a.document_id).localeCompare(String(b.document_id)))),
      Q.getCashFlowStatement(co.id, from, day), getIndirectCashFlow(co.id, from, day, null),
      Q.getAccountLedgerFiltered(co.id, [cash.id, bank.id], { from, to: day }),
      getPartnerLedger(co.id, "CUSTOMER", { partnerIds: [cust.id] }),
      getPartnerLedger(co.id, "SUPPLIER", { partnerIds: [supp.id] }),
      Q.getAdvanceLedger(co.id, "CUSTOMER"), bankRecPosition(co.id, stmt.id),
      collected30(co.id, null),
    ]);
    const moneyNames = ["receivables aging", "payables aging", "open receivables", "open payables",
      "cash flow statement", "indirect cash flow", "cash and bank ledger", "customer ledger", "supplier ledger",
      "customer advances", "bank reconciliation proof", "dashboard collected 30 days"];
    const mine = top.find((r) => r.id === cust.id);
    const supplier = spend.find((r) => r.partner_id === supp.id);
    const stock = await sql`select item_id, sum(qty)::float as q from stock_movement
                             where item_id in (${phone.id}, ${acc.id}) group by 1 order by 1`;
    const units = await sql`select imei, status from v_stock_serial where imei in ${sql(imeis)} order by imei`;
    return {
      "sales overview (count, revenue, cost)": [so.kpi.sales, n(so.kpi.revenue), n(so.kpi.cost)],
      "sales overview 7-day chart": so.week.map((w) => n(w.revenue)),
      "sales overview takings": total(so.takings, "revenue"),
      "sales overview receivables": JSON.stringify(so.ar),
      "purchases overview open and due bills": JSON.stringify([po.open, po.due]),
      "executive cash, AR, AP": [n(exec.cash), n(exec.ar), n(exec.arOverdue), n(exec.ap), n(exec.apDue7)],
      ...Object.fromEntries(moneyNames.map((k, i) => [k, JSON.stringify(money[i])])),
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
    // Where the two first differ, with a little either side.
    const at = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return Math.max(0, i - 40); };
    check(label, off.length === 0, off.map((k) => {
      const a = JSON.stringify(base[k]), b = JSON.stringify(now[k]), i = at(a, b);
      return `\n          ${k}: …${a.slice(i, i + 140)}\n            now …${b.slice(i, i + 140)}`;
    }).join(""));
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

  // ---- receipts, payments, vouchers and transfers: void and edit ----------
  console.log("\n  receipts, payments and vouchers\n");
  const inv = await P.postRetailSale({ companyId: co.id, partnerId: cust.id, locationId: wh.id,
    docDate: day, dueDate: day, paymentType: "CREDIT", lines: [{ itemId: acc.id, qty: 4, unitPrice: 250_000 }] });
  const bill = await P.postPurchaseWithReceipt({ companyId: co.id, partnerId: supp.id, locationId: wh.id,
    docDate: day, dueDate: day, lines: [{ itemId: acc.id, qty: 2, unitPrice: 300_000 }] });
  const owed = async (type, id) => n((await Q.getOpenItems(co.id, type)).find((r) => r.document_id === id)?.outstanding ?? 0);
  const bal = async (id) => n((await sql`select coalesce(sum(base_amount), 0) as v from journal_line where account_id = ${id}`)[0].v);
  const base2 = await snapshot();
  const cash0 = await bal(cash.id), bank0 = await bal(bank.id), exp0 = await bal(expense.id);
  const voidAndCheck = async (label, id) => {
    await P.voidDocument({ documentId: id, reason: "test" });
    sameAs(`  voided: ${label} — every report back to before`, base2, await snapshot());
  };

  // Customer receipt.
  const rc = await P.postCustomerReceipt({ companyId: co.id, partnerId: cust.id, docDate: day,
    cashAccountId: cash.id, allocations: [{ invoiceId: inv.id, amount: 400_000 }] });
  check("customer receipt settles the invoice and adds the cash",
    (await owed("SALES_INVOICE", inv.id)) === 600_000 && (await bal(cash.id)) - cash0 === 400_000);
  await voidAndCheck("customer receipt", rc.id);
  check("  the invoice is owed in full again", (await owed("SALES_INVOICE", inv.id)) === 1_000_000);
  const rc2 = await P.postCustomerReceipt({ companyId: co.id, partnerId: cust.id, docDate: day,
    cashAccountId: cash.id, allocations: [{ invoiceId: inv.id, amount: 400_000 }] });
  const rcFix = await P.amendSettlement({ companyId: co.id, documentId: rc2.id, reason: "was by bank, and more",
    settlement: { partnerId: cust.id, docDate: day, cashAccountId: bank.id, allocations: [{ invoiceId: inv.id, amount: 700_000 }] } });
  check("edited receipt counts once: invoice owes 300,000, bank +700,000, cash unchanged",
    (await owed("SALES_INVOICE", inv.id)) === 300_000 && (await bal(bank.id)) - bank0 === 700_000
    && (await bal(cash.id)) === cash0,
    JSON.stringify([await owed("SALES_INVOICE", inv.id), (await bal(bank.id)) - bank0, (await bal(cash.id)) - cash0]));
  await voidAndCheck("edited customer receipt", rcFix.replacementId);

  // Advance from the customer, nothing to settle yet.
  const adv = await P.postCustomerReceipt({ companyId: co.id, partnerId: cust.id, docDate: day,
    cashAccountId: cash.id, locationId: branch.id, allocations: [], advance: 150_000 });
  check("advance receipt adds the cash", (await bal(cash.id)) - cash0 === 150_000);
  await voidAndCheck("customer advance", adv.id);

  // Supplier payment.
  const pay = await P.postSupplierPayment({ companyId: co.id, partnerId: supp.id, docDate: day,
    cashAccountId: bank.id, allocations: [{ invoiceId: bill.id, amount: 200_000 }] });
  check("supplier payment settles the bill and takes the bank",
    (await owed("PURCHASE_INVOICE", bill.id)) === 400_000 && (await bal(bank.id)) - bank0 === -200_000);
  await voidAndCheck("supplier payment", pay.id);
  const pay2 = await P.postSupplierPayment({ companyId: co.id, partnerId: supp.id, docDate: day,
    cashAccountId: bank.id, allocations: [{ invoiceId: bill.id, amount: 200_000 }] });
  const payFix = await P.amendSettlement({ companyId: co.id, documentId: pay2.id, reason: "paid in full",
    settlement: { partnerId: supp.id, docDate: day, cashAccountId: bank.id, allocations: [{ invoiceId: bill.id, amount: 600_000 }] } });
  check("edited payment counts once: bill paid, bank -600,000",
    (await owed("PURCHASE_INVOICE", bill.id)) === 0 && (await bal(bank.id)) - bank0 === -600_000);
  await voidAndCheck("edited supplier payment", payFix.replacementId);

  // Cash, bank and journal vouchers, and a transfer: each voided, then edited and voided.
  const vouchers = [
    ["cash voucher", P.postCashVoucher, cash.id, expense.id],
    ["bank voucher", P.postBankVoucher, bank.id, expense.id],
    ["journal voucher", P.postJournalVoucher, income.id, expense.id],
  ];
  for (const [label, post, from_, to_] of vouchers) {
    const lines = (amt) => [{ accountId: to_, amount: amt }, { accountId: from_, amount: -amt }];
    const v = await post({ companyId: co.id, locationId: branch.id, docDate: day, memo: label, lines: lines(50_000) });
    check(`${label} books 50,000 of expense`, (await bal(expense.id)) - exp0 === 50_000);
    await voidAndCheck(label, v.id);
    const v2 = await post({ companyId: co.id, locationId: branch.id, docDate: day, memo: label, lines: lines(50_000) });
    const fix = await P.amendVoucher({ companyId: co.id, documentId: v2.id, reason: "amount",
      voucher: { locationId: branch.id, docDate: day, memo: label, lines: lines(80_000) } });
    check(`  edited ${label} counts once: expense +80,000`, (await bal(expense.id)) - exp0 === 80_000,
      String((await bal(expense.id)) - exp0));
    await voidAndCheck(`edited ${label}`, fix.replacementId);
  }
  const tr = await P.postCashTransfer({ companyId: co.id, docDate: day, fromAccountId: cash.id, toAccountId: bank.id,
    fromLocationId: branch.id, toLocationId: branch.id, amount: 100_000 });
  check("transfer moves 100,000 from cash to bank",
    (await bal(cash.id)) - cash0 === -100_000 && (await bal(bank.id)) - bank0 === 100_000);
  await voidAndCheck("cash transfer", tr.id);
  const tr2 = await P.postCashTransfer({ companyId: co.id, docDate: day, fromAccountId: cash.id, toAccountId: bank.id,
    fromLocationId: branch.id, toLocationId: branch.id, amount: 100_000 });
  const trFix = await P.amendVoucher({ companyId: co.id, documentId: tr2.id, reason: "amount",
    voucher: { locationId: branch.id, docDate: day, lines: [{ accountId: bank.id, amount: 150_000 }, { accountId: cash.id, amount: -150_000 }] } });
  check("  edited transfer counts once: 150,000 moved",
    (await bal(cash.id)) - cash0 === -150_000 && (await bal(bank.id)) - bank0 === 150_000);
  await voidAndCheck("edited cash transfer", trFix.replacementId);

  // A cheque that bounced: the receipt reached the bank and was matched, then
  // voided. Its void is on the bank too, so it must stay to be matched.
  const chq = await P.postCustomerReceipt({ companyId: co.id, partnerId: cust.id, docDate: day,
    cashAccountId: bank.id, allocations: [{ invoiceId: inv.id, amount: 90_000 }] });
  const [chqLine] = await sql`select journal_line_id from v_bank_ledger_line
                               where document_id = ${chq.id} and account_id = ${bank.id}`;
  const [sl] = await sql`insert into bank_statement_line (statement_id, line_no, txn_date, amount, status)
                          values (${stmt.id}, 1, ${day}::date, 90000, 'MATCHED') returning id`;
  await sql`insert into bank_reconciliation_match (company_id, statement_line_id, journal_line_id)
            values (${co.id}, ${sl.id}, ${chqLine.journal_line_id})`;
  const bounced = await P.voidDocument({ documentId: chq.id, reason: "cheque bounced" });
  const pos = await bankRecPosition(co.id, stmt.id);
  check("a matched receipt's void stays on the reconciliation, to be matched",
    pos.booksOnly.some((b) => b.document_id === bounced.reversalId));
} catch (e) {
  failures++;
  console.error(e);
} finally {
  await sql`delete from bank_reconciliation_match where statement_line_id in (select l.id from bank_statement_line l
              join bank_statement s on s.id = l.statement_id where s.statement_no like 'VR-%')`;
  await sql`delete from bank_statement where statement_no like 'VR-%'`;
  await releaseTestLock(sql);
}
console.log(failures === 0 ? "\n  all void report tests pass\n" : `\n  ${failures} failure(s)\n`);
process.exit(failures === 0 ? 0 : 1);
