// Withholding tax a customer keeps back (0292): the receipt settles the
// invoice in full, the money is less by the tax, the tax sits on Withholding
// Tax Receivable under the customer.
//
//   node --env-file=.env.test node_modules/tsx/dist/cli.mjs scripts/test-wht.mjs
//
// Writes documents (no wipe). Run against a scratch database.
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";

const { sql } = await import("../lib/db.ts");
await takeTestLock(sql, "test-wht.mjs");
const P = await import("../lib/posting.ts");
const Q = await import("../lib/queries.ts");

let bad = 0;
const check = (label, ok, detail = "") => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`); };
const refuses = async (label, fn, re) => {
  try { await fn(); check(label, false, "it posted"); } catch (e) { check(label, re.test(e.message), e.message.slice(0, 100)); }
};
const owes = async (id) => Number((await sql`select outstanding from v_open_item where document_id = ${id}`)[0]?.outstanding ?? 0);

try {
  const [co] = await sql`select id, name from company order by created_at limit 1`;
  console.log(`\n  ${co.name}\n`);
  const [{ day }] = await sql`select fn_shop_today()::text as day`;
  const [loc] = await sql`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active order by code limit 1`;
  const [item] = await sql`select id from item where company_id = ${co.id} and is_stocked and is_active and not tracks_serial
     and not exists (select 1 from item c where c.parent_item_id = item.id) order by tracks_batch, code limit 1`;
  const stamp = Date.now().toString().slice(-6);
  const [cust] = await sql`insert into business_partner ${sql({ company_id: co.id, code: `WHT${stamp}`, name: `WHT test ${stamp}`, is_customer: true })} returning id`;
  const [supp] = await sql`select id from business_partner where company_id = ${co.id} and is_supplier order by code limit 1`;
  const [cash] = await sql`select id from account where company_id = ${co.id} and is_cash_account and not is_bank_account and is_postable and currency is null order by code limit 1`;
  const [wht] = await sql`select fn_system_account(${co.id}, 'WHT_RECEIVABLE') as id`;
  check("Withholding Tax Receivable is set", Boolean(wht.id));

  const inv = await P.postSalesInvoice({ companyId: co.id, partnerId: cust.id, locationId: loc.id,
    docDate: day, dueDate: day, toDeliver: true, lines: [{ itemId: item.id, qty: 10, unitPrice: 10_000 }] });
  const G = await owes(inv.id);
  const W = Math.round(G * 0.02);
  const base = { companyId: co.id, partnerId: cust.id, docDate: day, cashAccountId: cash.id };

  await refuses("tax withheld must be less than what is settled",
    () => P.postCustomerReceipt({ ...base, allocations: [{ invoiceId: inv.id, amount: G }], withheld: G }), /less than/);
  await refuses("not on a customer advance",
    () => P.postCustomerReceipt({ ...base, locationId: loc.id, allocations: [], advance: 5_000, withheld: 100 }), /advance/);
  await refuses("not on a supplier payment",
    () => P.postSupplierPayment({ ...base, partnerId: supp.id, locationId: loc.id, allocations: [], advance: 5_000, withheld: 100 }), /customer receipt/);

  const r = await P.postCustomerReceipt({ ...base, allocations: [{ invoiceId: inv.id, amount: G }], withheld: W, withheldReference: "C-77" });
  check("the invoice is settled in full", Math.abs(await owes(inv.id)) < 0.01, String(await owes(inv.id)));
  const lines = await sql`select jl.account_id, jl.base_amount::float as v, jl.partner_id, jl.memo
    from document d join journal_line jl on jl.journal_entry_id = d.journal_entry_id where d.id = ${r.id}`;
  const cashLine = lines.find((l) => l.account_id === cash.id), whtLine = lines.find((l) => l.account_id === wht.id);
  check("cash in is the invoice less the tax", cashLine?.v === G - W, `${cashLine?.v} vs ${G - W}`);
  check("the tax is on Withholding Tax Receivable under the customer", whtLine?.v === W && whtLine?.partner_id === cust.id, JSON.stringify(whtLine));
  check("with the certificate number", whtLine?.memo === "WHT certificate C-77", whtLine?.memo);
  const [doc] = await sql`select gross_total::float as g from document where id = ${r.id}`;
  check("the receipt's total is what it settled", doc.g === G, String(doc.g));
  const [adv] = await sql`select count(*)::int as n from v_partner_advance where payment_id = ${r.id}`;
  check("no advance appears out of the tax", adv.n === 0);
  const money = await Q.settlementMoneySide(r.id);
  check("a correction reads the tax and certificate back", money?.withheld === W && money?.withheldReference === "C-77", JSON.stringify(money));

  const fixed = await P.amendSettlement({ companyId: co.id, documentId: r.id, reason: "test",
    settlement: { partnerId: cust.id, docDate: day, cashAccountId: cash.id, allocations: [{ invoiceId: inv.id, amount: G }], withheld: money.withheld, withheldReference: money.withheldReference } });
  const [w2] = await sql`select coalesce(sum(jl.base_amount), 0)::float as v from journal_line jl
     where jl.account_id = ${wht.id} and jl.partner_id = ${cust.id}`;
  check("after the correction the customer's tax credit is still the one amount", w2.v === W, String(w2.v));

  await P.voidDocument({ documentId: fixed.replacementId, reason: "test" });
  const [w3] = await sql`select coalesce(sum(jl.base_amount), 0)::float as v from journal_line jl
     where jl.account_id = ${wht.id} and jl.partner_id = ${cust.id}`;
  check("voiding the receipt takes the tax credit back", w3.v === 0, String(w3.v));
  check("and the invoice owes again", Math.abs(await owes(inv.id) - G) < 0.01, String(await owes(inv.id)));
} catch (e) {
  bad++; console.error(e);
} finally {
  await releaseTestLock(sql);
  await sql.end();
}
console.log(bad ? `\n  ${bad} FAILED\n` : "\n  all WHT tests pass\n");
process.exit(bad ? 1 : 0);
