// Correcting an invoice that took its money when it was saved.
//
//   npx tsx scripts/test-correct-paid-invoice.mjs
//
// One transaction, rolled back at the end: nothing is kept.
//
//   1. Counter sale 18,000 cash, corrected to 15,000: v2 takes 15,000 cash (3,000 handed back), nothing owed.
//   2. Corrected again up to 20,000: the 15,000 paid stays, 5,000 is owed.
//   3. Bill paid at once 10,000, corrected to 8,000: v2 pays 8,000, nothing owed.
//   4. Credit sale with a separate receipt: the correction is refused until that payment is voided.
//   5. Paid in two parts when saved: refused with a way forward.
//   5b. Paid only with points: refused, and the points stay spent.
//   6. Bill whose goods arrived with it, paid at once (a plain item, then an IMEI phone): the receipt
//      stands under v2, the stock is worth the corrected price, and voiding v2 undoes all of it.

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.env.DATABASE_URL && existsSync(join(root, ".env"))) {
  for (const line of readFileSync(join(root, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
    if (m) { process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, ""); break; }
  }
}
const url = process.env.DATABASE_URL;
const sql = postgres(url, { ssl: url.includes("localhost") ? false : "require",
  prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });
const P = await import("../lib/posting.ts");

let bad = 0;
const check = (label, ok, detail = "") => {
  if (!ok) bad++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`);
};
const refused = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };

const ROLLBACK = new Error("rollback");
try {
  await sql.begin(async (tx) => {
    const [co] = await tx`select id, name from company order by created_at limit 1`;
    const [loc] = await tx`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active order by code limit 1`;
    const [item] = await tx`select id, code from item where company_id = ${co.id} and is_stocked and not tracks_serial and not tracks_batch and is_active
         and not exists (select 1 from item c where c.parent_item_id = item.id) order by code limit 1`;
    const [service] = await tx`select id, code from item where company_id = ${co.id} and not is_stocked and is_active order by code limit 1`;
    const [supp] = await tx`select id from business_partner where company_id = ${co.id} and is_supplier order by code limit 1`;
    const [cust] = await tx`select id from business_partner where company_id = ${co.id} and is_customer order by code limit 1`;
    const [cash] = await tx`select id from account where company_id = ${co.id} and is_cash_account and not is_bank_account and is_postable order by code limit 1`;
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    console.log(`\n  ${co.name}  ·  ${item.code} / ${service?.code ?? "no service item"}  ·  rolled back at the end\n`);

    const outstanding = async (id) => Number((await tx`select outstanding from v_open_item where document_id = ${id}`)[0]?.outstanding ?? 0);
    const cashOn = async () => Number((await tx`select coalesce(sum(base_amount), 0) as v from journal_line where account_id = ${cash.id}`)[0].v);
    const owned = async (id, type) => tx`select doc_no, gross_total::float as amount from document
                                          where lifecycle_owner_id = ${id} and doc_type = ${type} and status = 'POSTED'`;
    const saleInput = (price, extra = {}) => ({ companyId: co.id, partnerId: cust.id, locationId: loc.id,
      docDate: today, dueDate: today, paymentType: "CASH", allowOverCreditLimit: true, creditOverrideReason: "test",
      issueStock: true, lines: [{ itemId: item.id, qty: 1, unitPrice: price }], ...extra });
    const correctSale = (id, price, extra = {}) => P.amendInvoice({ companyId: co.id, documentId: id, reason: "test price",
      invoice: saleInput(price, extra) }, tx);

    await P.postGoodsReceipt({ companyId: co.id, partnerId: supp.id, locationId: loc.id, docDate: yesterday,
      lines: [{ itemId: item.id, qty: 10, unitCost: 1000 }] }, tx);

    // 1. Counter sale, corrected down.
    const cash0 = await cashOn();
    const s1 = await P.postSalesInvoice(saleInput(18000, { cashIn: 18000, cashAccountId: cash.id }), tx);
    const a1 = await correctSale(s1.id, 15000);
    const r1 = await owned(a1.replacementId, "CUSTOMER_RECEIPT");
    check("1. corrected counter sale takes the new total in cash", r1.length === 1 && r1[0].amount === 15000, JSON.stringify(r1));
    check("1. nothing owed on v2", await outstanding(a1.replacementId) === 0, String(await outstanding(a1.replacementId)));
    check("1. cash up by 15,000 overall (3,000 handed back)", await cashOn() - cash0 === 15000, String(await cashOn() - cash0));

    // 2. Corrected up: paid stays, the rest is owed.
    const a2 = await correctSale(a1.replacementId, 20000);
    const r2 = await owned(a2.replacementId, "CUSTOMER_RECEIPT");
    check("2. corrected up keeps the 15,000 paid", r2.length === 1 && r2[0].amount === 15000, JSON.stringify(r2));
    check("2. 5,000 owed on v3", await outstanding(a2.replacementId) === 5000, String(await outstanding(a2.replacementId)));
    check("2. cash still up by 15,000", await cashOn() - cash0 === 15000);

    // 3. Bill paid at once, corrected down.
    if (service) {
      const billInput = (price, extra = {}) => ({ companyId: co.id, partnerId: supp.id, locationId: loc.id,
        docDate: today, dueDate: today, lines: [{ itemId: service.id, qty: 1, unitPrice: price }], ...extra });
      const cashB = await cashOn();
      const b = await P.postPurchaseInvoice(billInput(10000, { cashOut: 10000, cashAccountId: cash.id }), tx);
      const ab = await P.amendInvoice({ companyId: co.id, documentId: b.id, reason: "test price", invoice: billInput(8000) }, tx);
      const pb = await owned(ab.replacementId, "SUPPLIER_PAYMENT");
      check("3. corrected bill pays the new total", pb.length === 1 && pb[0].amount === 8000, JSON.stringify(pb));
      check("3. nothing owed to the supplier", await outstanding(ab.replacementId) === 0, String(await outstanding(ab.replacementId)));
      check("3. cash down by 8,000 overall", cashB - await cashOn() === 8000, String(cashB - await cashOn()));
    } else check("3. skipped: no service item", true);

    // 4. Credit sale paid later: the payment blocks the correction.
    const s4 = await P.postSalesInvoice(saleInput(12000, { paymentType: "CREDIT" }), tx);
    await P.postCustomerReceipt({ companyId: co.id, partnerId: cust.id, docDate: today, cashAccountId: cash.id,
      locationId: loc.id, allocations: [{ invoiceId: s4.id, amount: 12000 }] }, tx);
    const e4 = await refused(() => correctSale(s4.id, 10000, { paymentType: "CREDIT" }));
    check("4. separate payment blocks the correction", /void that payment first/i.test(e4 ?? ""), e4 ?? "not refused");

    // 5. Two tenders when saved.
    const s5 = await P.postSalesInvoice(saleInput(10000, { cashIn: 6000, cashAccountId: cash.id }), tx);
    const r5 = await P.postCustomerReceipt({ companyId: co.id, partnerId: cust.id, docDate: today, cashAccountId: cash.id,
      locationId: loc.id, allocations: [{ invoiceId: s5.id, amount: 4000 }] }, tx);
    await tx`update document set lifecycle_owner_id = ${s5.id} where id = ${r5.id}`;
    const e5 = await refused(() => correctSale(s5.id, 9000));
    check("5. two tenders refused with a way forward", /paid in 2 parts.*Void it instead/i.test(e5 ?? ""), e5 ?? "not refused");

    // 5b. Points: money held in the customer's name.
    const [{ a: points }] = await tx`select fn_system_account(${co.id}, 'LOYALTY_POINTS_OUTSTANDING') as a`;
    const held = async () => Number((await tx`select coalesce(sum(base_amount), 0) as v from journal_line where account_id = ${points} and partner_id = ${cust.id}`)[0].v);
    const s6 = await P.postSalesInvoice(saleInput(10000), tx);
    const r6 = await P.postCustomerReceipt({ companyId: co.id, partnerId: cust.id, docDate: today, cashAccountId: points, cashPartnerId: cust.id,
      locationId: loc.id, allocations: [{ invoiceId: s6.id, amount: 10000 }] }, tx);
    await tx`update document set lifecycle_owner_id = ${s6.id} where id = ${r6.id}`;
    const spent = await held();
    const e6 = await refused(() => correctSale(s6.id, 9000));
    check("5b. paid with points refused, points stay spent", /Void it instead/.test(e6 ?? "") && await held() === spent, e6 ?? "not refused");

    // 6. Goods arriving with the bill.
    const [phone] = await tx`select id, code from item where company_id = ${co.id} and is_stocked and tracks_serial and is_active
         and not exists (select 1 from item c where c.parent_item_id = item.id) order by code limit 1`;
    const stockOf = async (id) => { const [r] = await tx`select coalesce(sum(qty), 0)::float as qty, coalesce(sum(total_cost), 0)::float as value from stock_movement where item_id = ${id}`; return r; };
    const grir = async () => Number((await tx`select coalesce(sum(jl.base_amount), 0) as v from journal_line jl where account_id = fn_system_account(${co.id}, 'GRIR_CLEARING')`)[0].v);
    for (const [it, serials] of [[item, null], [phone, ["356938035643809", "490154203237518"]]]) {
      if (!it) { check("6. skipped: no phone item", true); continue; }
      const tag = `6. ${it.code}${serials ? " (IMEI)" : ""}:`;
      const [cashB, stockB, grirB] = [await cashOn(), await stockOf(it.id), await grir()];
      const bill = (price, extra = {}) => ({ companyId: co.id, partnerId: supp.id, locationId: loc.id, docDate: today, dueDate: today,
        lines: [{ itemId: it.id, qty: 2, unitPrice: price, ...(serials ? { serials } : {}) }], ...extra });
      const v1 = await P.postPurchaseWithReceipt(bill(10000, { cashOut: 20000, cashAccountId: cash.id }), tx);
      const [gr] = await tx`select id, doc_no from document where lifecycle_owner_id = ${v1.id} and doc_type = 'GOODS_RECEIPT'`;
      const lines = (await tx`select source_line_id from document_line where document_id = ${v1.id}`)
        .map((l) => ({ itemId: it.id, qty: 2, unitPrice: 8000, sourceLineId: l.source_line_id }));
      const v2 = await P.amendInvoice({ companyId: co.id, documentId: v1.id, reason: "test price", invoice: { ...bill(8000), lines, goodsReceiptId: gr.id } }, tx);
      const pay = await owned(v2.replacementId, "SUPPLIER_PAYMENT");
      const own = await owned(v2.replacementId, "GOODS_RECEIPT");
      const st = await stockOf(it.id);
      check(`${tag} the receipt stands and goes with v2`, own.length === 1 && own[0].doc_no === gr.doc_no, JSON.stringify(own));
      check(`${tag} v2 pays 16,000`, pay.length === 1 && pay[0].amount === 16000 && await outstanding(v2.replacementId) === 0, JSON.stringify(pay));
      check(`${tag} 2 in stock worth 16,000`, st.qty - stockB.qty === 2 && Math.round(st.value - stockB.value) === 16000, JSON.stringify({ qty: st.qty - stockB.qty, value: st.value - stockB.value }));
      check(`${tag} GR/IR clears`, Math.abs(await grir() - grirB) < 0.01, String(await grir() - grirB));
      const v = await refused(() => P.voidDocument({ documentId: v2.replacementId, reason: "test", goodsBack: true }, tx));
      const af = await stockOf(it.id);
      check(`${tag} voiding v2 undoes goods and money`, v === null && await cashOn() === cashB && af.qty === stockB.qty, v ?? JSON.stringify({ cash: await cashOn() - cashB, qty: af.qty - stockB.qty }));
    }

    throw ROLLBACK;
  });
} catch (e) {
  if (e !== ROLLBACK) { console.error(e); bad++; }
}
await sql.end();
console.log(bad ? `\n  ${bad} failed\n` : "\n  all passed\n");
process.exit(bad ? 1 : 0);
