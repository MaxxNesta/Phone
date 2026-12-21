// Other receivables and payables, per person (0290).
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
const N = await import("../lib/non-trade.ts");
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
  const base = { companyId: co.id, personId: person.id, docDate: day, locationId: branch.id };
  const pos = async () => {
    const p = (await N.nonTradePeople(co.id, null)).find((x) => x.id === person.id);
    return { owes: Math.round(p.receivable), owed: Math.round(p.payable) };
  };
  const same = (a, b) => a.owes === b.owes && a.owed === b.owed;

  check("Other Receivables and Other Payables are set", Boolean(acc.receivable && acc.payable));
  check("neither is Payable (Other), which couriers and landed costs keep", ![acc.receivable, acc.payable].includes(otherPayable?.account_id));

  const pay1 = await N.payNonTrade({ ...base, amount: 100_000, fromAccountId: cash.id });
  check("lend 100,000: they owe 100,000", same(await pos(), { owes: 100_000, owed: 0 }), JSON.stringify(await pos()));
  await N.receiveNonTrade({ ...base, amount: 30_000, toAccountId: cash.id });
  check("receive 30,000: they owe 70,000", same(await pos(), { owes: 70_000, owed: 0 }));
  await N.receiveNonTrade({ ...base, amount: 100_000, toAccountId: cash.id });
  check("receive 100,000: owed cleared, 30,000 borrowed", same(await pos(), { owes: 0, owed: 30_000 }), JSON.stringify(await pos()));
  await N.payNonTrade({ ...base, amount: 50_000, fromAccountId: cash.id });
  check("pay 50,000: the 30,000 owed cleared first, then they owe 20,000", same(await pos(), { owes: 20_000, owed: 0 }), JSON.stringify(await pos()));
  await N.recordNonTrade({ ...base, amount: 5_000, direction: "THEY_OWE", accountId: income.id });
  check("record 5,000 owed to us, no money: they owe 25,000", same(await pos(), { owes: 25_000, owed: 0 }));
  await N.recordNonTrade({ ...base, amount: 40_000, direction: "WE_OWE", accountId: expense.id });
  check("record 40,000 we owe (a bill they paid): we owe 15,000", same(await pos(), { owes: 0, owed: 15_000 }), JSON.stringify(await pos()));

  await P.voidDocument({ documentId: pay1.id, reason: "test" });
  const afterVoid = await pos();
  check("voiding the first loan takes 100,000 back", afterVoid.owes - afterVoid.owed === -115_000, JSON.stringify(afterVoid));

  await refuses("a recorded amount cannot be set against Payable (Other)",
    () => N.recordNonTrade({ ...base, amount: 1_000, direction: "WE_OWE", accountId: otherPayable.account_id }), /other side/);
  await refuses("nor against cash", () => N.recordNonTrade({ ...base, amount: 1_000, direction: "WE_OWE", accountId: cash.id }), /other side/);
  await refuses("a customer is not a Non-trade person",
    () => N.payNonTrade({ ...base, personId: customer.id, amount: 1_000, fromAccountId: cash.id }), /Non-trade/);
  await refuses("a journal line on Other Receivables without a person is refused",
    () => P.postJournalVoucher({ companyId: co.id, docDate: day, locationId: branch.id, memo: "test",
      lines: [{ accountId: acc.receivable, amount: 1_000 }, { accountId: income.id, amount: -1_000 }] }), /must name the person/);
  await refuses("nor naming a customer",
    () => P.postJournalVoucher({ companyId: co.id, docDate: day, locationId: branch.id, memo: "test",
      lines: [{ accountId: acc.payable, amount: -1_000, partnerId: customer.id }, { accountId: expense.id, amount: 1_000 }] }), /must name the person/);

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
  await refuses("a recorded amount cannot be set against Accounts Receivable",
    () => N.recordNonTrade({ ...base, amount: 1_000, direction: "THEY_OWE", accountId: ar.account_id }), /other side/);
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
  const people = await N.nonTradePeople(co.id, null);
  const sumPeople = people.reduce((s, p) => s + p.receivable - p.payable, 0);
  check("the people add up to the two accounts", Math.abs(sumPeople - t.accounts) < 0.01, `${sumPeople} vs ${t.accounts}`);
} finally {
  await releaseTestLock(sql);
  await sql.end();
}
console.log(failures ? `\n  ${failures} FAILED\n` : "\n  all passed\n");
process.exit(failures ? 1 : 0);
