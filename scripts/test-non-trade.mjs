// Other receivables and payables, per person (0290), through the ordinary
// Cash payment / Cash receipt / Journal vouchers: a line on Other Receivables
// or Other Payables names the person.
//
//   npx tsx scripts/test-non-trade.mjs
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
await takeTestLock(sql, "test-non-trade.mjs");
const P = await import("../lib/posting.ts");
const L = await import("../lib/partner-ledger.ts");

let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
};
const refuses = async (label, fn, re) => {
  try { await fn(); check(label, false, "it posted"); }
  catch (e) { check(label, re.test(e.message), e.message.slice(0, 100)); }
};

try {
  const [co] = await sql`select id, name from company order by created_at limit 1`;
  console.log(`\n  ${co.name}\n`);
  const stamp = Date.now().toString().slice(-6);
  const [{ day }] = await sql`select fn_shop_today()::text as day`;
  const [branch] = await sql`select id from location where company_id = ${co.id} and parent_id is null and is_active order by code limit 1`;
  const acct = async (code) => (await sql`select id from account where company_id = ${co.id} and code = ${code}`)[0];
  const cash = (await sql`select id from account where company_id = ${co.id} and is_cash_account and not is_bank_account and is_postable and currency is null order by code limit 1`)[0];
  const income = await acct("4110");
  const [expense] = await sql`select id from account where company_id = ${co.id} and account_type = 'EXPENSE' and is_postable and is_active order by code limit 1`;
  const party = async (code, cols) => (await sql`insert into business_partner
    ${sql({ company_id: co.id, code: `${code}${stamp}`, name: `Non-trade test ${code} ${stamp}`, ...cols })} returning id`)[0];
  const person = await party("NT", { is_non_trade: true });
  const customer = await party("NC", { is_customer: true });
  const acc = await P.nonTradeAccounts(sql, co.id);
  const [otherPayable] = await sql`select account_id from system_account where company_id = ${co.id} and role = 'OTHER_PAYABLE'`;
  const v = { companyId: co.id, docDate: day, locationId: branch.id, memo: "test", partnerId: person.id };
  // Cash out / cash in on one of the person's accounts, as the Other tabs open them.
  const cashOut = (account, amount) => P.postCashVoucher({ ...v, lines: [
    { accountId: account, amount, partnerId: person.id }, { accountId: cash.id, amount: -amount }] });
  const cashIn = (account, amount) => P.postCashVoucher({ ...v, lines: [
    { accountId: cash.id, amount }, { accountId: account, amount: -amount, partnerId: person.id }] });
  const pos = async () => {
    const [b] = await sql`select
        coalesce(sum(base_amount) filter (where account_id = ${acc.receivable}), 0)::float as owes,
        -coalesce(sum(base_amount) filter (where account_id = ${acc.payable}), 0)::float as owed
       from journal_line where company_id = ${co.id} and partner_id = ${person.id}`;
    return { owes: Math.round(b.owes), owed: Math.round(b.owed) };
  };
  const same = (a, b) => a.owes === b.owes && a.owed === b.owed;

  check("Other Receivables and Other Payables are set", Boolean(acc.receivable && acc.payable));
  check("neither is Payable (Other), which couriers and landed costs keep", ![acc.receivable, acc.payable].includes(otherPayable?.account_id));

  const pay1 = await cashOut(acc.receivable, 100_000);
  check("cash out 100,000 on Other Receivables (a loan): they owe 100,000", same(await pos(), { owes: 100_000, owed: 0 }), JSON.stringify(await pos()));
  const [doc1] = await sql`select partner_id from document where id = ${pay1.id}`;
  check("the voucher carries the person", doc1.partner_id === person.id);
  await cashIn(acc.receivable, 30_000);
  check("cash in 30,000 on Other Receivables: they owe 70,000", same(await pos(), { owes: 70_000, owed: 0 }));
  await cashIn(acc.payable, 50_000);
  check("cash in 50,000 on Other Payables (borrowed): we owe 50,000 as well", same(await pos(), { owes: 70_000, owed: 50_000 }));
  await P.postJournalVoucher({ ...v, lines: [{ accountId: expense.id, amount: 40_000 }, { accountId: acc.payable, amount: -40_000, partnerId: person.id }] });
  check("journal: a 40,000 bill they paid for us: we owe 90,000", same(await pos(), { owes: 70_000, owed: 90_000 }), JSON.stringify(await pos()));
  await P.postJournalVoucher({ ...v, lines: [{ accountId: acc.receivable, amount: 5_000, partnerId: person.id }, { accountId: income.id, amount: -5_000 }] });
  check("journal: 5,000 owed to us with no money: they owe 75,000", same(await pos(), { owes: 75_000, owed: 90_000 }));

  await P.voidDocument({ documentId: pay1.id, reason: "test" });
  const afterVoid = await pos();
  check("voiding the first loan takes 100,000 back", afterVoid.owes - afterVoid.owed === -115_000, JSON.stringify(afterVoid));

  await refuses("a customer is not a Non-trade person",
    () => P.postCashVoucher({ ...v, partnerId: customer.id, lines: [
      { accountId: acc.receivable, amount: 1_000, partnerId: customer.id }, { accountId: cash.id, amount: -1_000 }] }), /must be a partner marked Non-trade/);
  // A lump sum with no name (2026-12-22): allowed, and nobody's balance moves.
  const before = await pos();
  const lump = await P.postCashVoucher({ companyId: co.id, docDate: day, locationId: branch.id, memo: "test lump sum",
    lines: [{ accountId: acc.receivable, amount: 7_000 }, { accountId: cash.id, amount: -7_000 }] });
  check("a lump sum on Other Receivables with no name posts", Boolean(lump?.id));
  check("and moves nobody's balance", same(await pos(), before));
  await P.voidDocument({ documentId: lump.id, reason: "test" });
  await refuses("a payable line naming a customer is refused",
    () => P.postJournalVoucher({ companyId: co.id, docDate: day, locationId: branch.id, memo: "test",
      lines: [{ accountId: acc.payable, amount: -1_000, partnerId: customer.id }, { accountId: expense.id, amount: 1_000 }] }), /must be a partner marked Non-trade/);

  // Trade and non-trade never mixed (owner, 2026-12-21).
  await refuses("a partner cannot be customer and Non-trade at once",
    () => sql`insert into business_partner ${sql({ company_id: co.id, code: `NX${stamp}`, name: "Both", is_customer: true, is_non_trade: true })}`,
    /non_trade_alone/);
  await refuses("nor become a customer later",
    () => sql`update business_partner set is_customer = true where id = ${person.id}`, /non_trade_alone/);
  await refuses("a Non-trade person cannot be put on Payable (Other)",
    () => P.postJournalVoucher({ companyId: co.id, docDate: day, locationId: branch.id, memo: "test",
      lines: [{ accountId: otherPayable.account_id, amount: -1_000, partnerId: person.id }, { accountId: expense.id, amount: 1_000 }] }), /trade and non-trade/);
  const [custAdv] = await sql`select account_id from system_account where company_id = ${co.id} and role = 'CUSTOMER_ADVANCE'`;
  await refuses("nor on Customer advances",
    () => P.postJournalVoucher({ companyId: co.id, docDate: day, locationId: branch.id, memo: "test",
      lines: [{ accountId: custAdv.account_id, amount: -1_000, partnerId: person.id }, { accountId: expense.id, amount: 1_000 }] }), /trade and non-trade/);
  const [ar] = await sql`select fn_resolve_control_account(${co.id}, 'AR_CONTROL', ${customer.id}) as account_id`;
  await refuses("nor on Accounts Receivable",
    () => P.postJournalVoucher({ companyId: co.id, docDate: day, locationId: branch.id, memo: "test",
      lines: [{ accountId: ar.account_id, amount: 1_000, partnerId: person.id }, { accountId: income.id, amount: -1_000 }] }), /trade and non-trade|subledger|control/i);
  const custLedger = await L.getPartnerLedger(co.id, "CUSTOMER", {});
  check("the customer ledger has no Non-trade person", !custLedger.some((g) => g.partnerId === person.id));
  const other = (await L.getPartnerLedger(co.id, "OTHER_PAYABLE", { partnerIds: [person.id] }))[0];
  check("the Other payables ledger shows the person, what we owe them as the balance", Math.round(other?.closing ?? 0) === 115_000, String(other?.closing));
  check("and Other receivables leaves them out: each tab holds its own side",
    !(await L.getPartnerLedger(co.id, "OTHER_RECEIVABLE", { partnerIds: [person.id] })).length);

  // Payable (Other) keeps working exactly as before: a line there needs no Non-trade person.
  const courierLike = await P.postJournalVoucher({ companyId: co.id, docDate: day, locationId: branch.id, memo: "test Payable (Other)",
    lines: [{ accountId: expense.id, amount: 2_000 }, { accountId: otherPayable.account_id, amount: -2_000 }] });
  check("Payable (Other) still posts as before", Boolean(courierLike?.id));
  await P.voidDocument({ documentId: courierLike.id, reason: "test" });

  // Per person adds up to the two accounts.
  const [t] = await sql`
    select (select coalesce(sum(base_amount), 0) from journal_line where account_id = ${acc.receivable})::float
         - (select coalesce(sum(-base_amount), 0) from journal_line where account_id = ${acc.payable})::float as accounts`;
  const [{ sum_people: sumPeople }] = await sql`
    select coalesce(sum(jl.base_amount), 0)::float as sum_people from journal_line jl
      join business_partner p on p.id = jl.partner_id and p.is_non_trade
     where jl.account_id in (${acc.receivable}, ${acc.payable})`;
  check("the people add up to the two accounts", Math.abs(sumPeople - t.accounts) < 0.01, `${sumPeople} vs ${t.accounts}`);
} finally {
  await releaseTestLock(sql);
  await sql.end();
}
console.log(failures ? `\n  ${failures} FAILED\n` : "\n  all passed\n");
process.exit(failures ? 1 : 0);
