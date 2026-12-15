// Hundi agents (0282): kyat handed to an agent who pays the shop's suppliers.
//
//   npx tsx scripts/test-hundi.mjs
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
await takeTestLock(sql, "test-hundi.mjs");
const P = await import("../lib/posting.ts");
const H = await import("../lib/hundi.ts");
const Q = await import("../lib/queries.ts");

let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
};
const refuses = async (label, fn, re) => {
  try { await fn(); check(label, false, "it posted"); }
  catch (e) { check(label, re.test(e.message), e.message.slice(0, 90)); }
};

try {
  const [co] = await sql`select id, name from company order by created_at limit 1`;
  console.log(`\n  ${co.name}\n`);
  const stamp = Date.now().toString().slice(-6);
  const [{ day, from }] = await sql`select fn_shop_today()::text as day, date_trunc('month', fn_shop_today())::date::text as from`;
  const [wh] = await sql`select id from location where company_id = ${co.id} and is_stock_location and is_active order by code limit 1`;
  const [branch] = await sql`select id from location where company_id = ${co.id} and parent_id is null and is_active order by code limit 1`;
  const acct = async (code) => (await sql`select id from account where company_id = ${co.id} and code = ${code}`)[0];
  const bank = await acct("1121"), income = await acct("4110");
  const party = async (code, cols) => (await sql`insert into business_partner
    ${sql({ company_id: co.id, code: `${code}${stamp}`, name: `Hundi test ${code} ${stamp}`, ...cols })} returning id`)[0];
  const agent = await party("HA", { is_hundi: true });
  const other = await party("HB", { is_supplier: true });
  const supp = await party("HS", { is_supplier: true });
  const [grp] = await sql`select id from item_group where company_id = ${co.id} and not purchase_only order by code limit 1`;
  const [uom] = await sql`select id from uom where company_id = ${co.id} limit 1`;
  const [item] = await sql`insert into item ${sql({ company_id: co.id, item_group_id: grp.id, code: `HI${stamp}`, serial: `HI${stamp}`,
    name: "Hundi test goods", base_uom_id: uom.id, is_stocked: true })} returning id`;
  const bill = (price) => P.postPurchaseWithReceipt({ companyId: co.id, partnerId: supp.id, locationId: wh.id,
    docDate: day, dueDate: day, lines: [{ itemId: item.id, qty: 1, unitPrice: price }] });
  const billA = await bill(80_000), billB = await bill(50_000);
  const owedOn = async (id) => Number((await Q.getOpenItems(co.id, "PURCHASE_INVOICE")).find((r) => r.document_id === id)?.outstanding ?? 0);
  const pos = () => P.hundiBalances(sql, co.id, agent.id);
  const bal = async (id) => Number((await sql`select coalesce(sum(base_amount), 0) as v from journal_line where account_id = ${id}`)[0].v);
  const acc = await P.hundiAccounts(sql, co.id);
  const bank0 = await bal(bank.id);
  const flow = async () => (await Q.getCashFlowStatement(co.id, from, day)).rows
    .find((r) => r.category === "Paid to suppliers")?.amount ?? 0;
  const paid0 = Number(await flow());
  const payBy = (invoiceId, amount) => P.postSupplierPayment({ companyId: co.id, partnerId: supp.id, docDate: day,
    cashAccountId: acc.advance, cashPartnerId: agent.id, allocations: [{ invoiceId, amount }] });

  console.log("  hand over, pay, owe, clear\n");
  await H.giveToHundi({ companyId: co.id, agentId: agent.id, fromAccountId: bank.id, amount: 100_000, docDate: day, locationId: branch.id });
  let p = await pos();
  check("100,000 handed over: the agent holds it, the bank is down", p.held === 100_000 && p.owed === 0 && (await bal(bank.id)) - bank0 === -100_000);
  check("  and it is cash paid to suppliers in the cash flow", Number(await flow()) - paid0 === -100_000, String(Number(await flow()) - paid0));

  await payBy(billA.id, 80_000);
  p = await pos();
  check("agent pays bill A 80,000: bill settled, agent holds 20,000", (await owedOn(billA.id)) === 0 && p.held === 20_000 && p.owed === 0);
  check("  and no more cash left the shop", Number(await flow()) - paid0 === -100_000);

  const payB = await payBy(billB.id, 50_000);
  p = await pos();
  check("agent pays bill B 50,000 with 20,000 held: holds 0, shop owes it 30,000",
    (await owedOn(billB.id)) === 0 && p.held === 0 && p.owed === 30_000, JSON.stringify({ held: p.held, owed: p.owed }));

  await H.giveToHundi({ companyId: co.id, agentId: agent.id, fromAccountId: bank.id, amount: 35_000, fee: 1_000, docDate: day, locationId: branch.id });
  p = await pos();
  check("35,000 handed over, 1,000 of it the fee: debt cleared, 4,000 held", p.owed === 0 && p.held === 4_000, JSON.stringify({ held: p.held, owed: p.owed }));

  await refuses("cannot take back more than it holds", () => H.hundiReturned({ companyId: co.id, agentId: agent.id,
    toAccountId: bank.id, amount: 5_000, docDate: day, locationId: branch.id }), /holds only/);
  await H.hundiReturned({ companyId: co.id, agentId: agent.id, toAccountId: bank.id, amount: 4_000, docDate: day, locationId: branch.id });
  p = await pos();
  check("4,000 came back: the agent holds nothing, is owed nothing", p.held === 0 && p.owed === 0);
  check("  bank: -100,000 -35,000 +4,000", (await bal(bank.id)) - bank0 === -131_000);

  console.log("\n  guards\n");
  const jv = (partnerId) => P.postJournalVoucher({ companyId: co.id, locationId: branch.id, docDate: day,
    lines: [{ accountId: acc.advance, amount: 1_000, partnerId }, { accountId: income.id, amount: -1_000 }] });
  await refuses("a journal line on Hundi Advance without an agent is refused", () => jv(null), /name the hundi agent/);
  await refuses("  and one naming a partner who is not an agent", () => jv(other.id), /name the hundi agent/);
  await refuses("the agent pays kyat bills, not yuan ones", () => P.postSupplierPayment({ companyId: co.id, partnerId: supp.id,
    docDate: day, currency: "CNY", exchangeRate: 600, cashAccountId: acc.advance, cashPartnerId: agent.id,
    allocations: [{ invoiceId: billA.id, amount: 1 }] }), /kyat|settled|owe|more than/i);

  console.log("\n  voids\n");
  await P.voidDocument({ documentId: payB.id, reason: "test" });
  p = await pos();
  check("voiding bill B's payment: bill B owed again, the agent's 50,000 back on its side",
    (await owedOn(billB.id)) === 50_000 && p.held - p.owed === 50_000, JSON.stringify({ held: p.held, owed: p.owed }));
  const agents = await H.hundiAgents(co.id, null);
  const mine = agents.find((a) => a.id === agent.id);
  check("the agents list shows the same", mine && mine.held === p.held && mine.owed === p.owed);

  // The void left the payable in debit (-30,000): the next movements use it up first.
  await H.hundiReturned({ companyId: co.id, agentId: agent.id, toAccountId: bank.id, amount: 40_000, docDate: day, locationId: branch.id });
  p = await pos();
  check("money back after the void comes off the payable debit first: holds 10,000, owed 0",
    p.held === 10_000 && p.owed === 0, JSON.stringify({ held: p.held, owed: p.owed }));
  // Editing an agent-paid payment: the correction stays with the agent.
  const payA2 = await payBy(billB.id, 30_000);
  const side = await Q.settlementMoneySide(payA2.id);
  check("an agent-paid payment's money side is the agent", side?.agentId === agent.id && side?.accountId === acc.advance);
  const before = await pos();
  const fixed = await P.amendSettlement({ companyId: co.id, documentId: payA2.id, reason: "amount",
    settlement: { partnerId: supp.id, docDate: day, cashAccountId: side.accountId, cashPartnerId: side.agentId,
      allocations: [{ invoiceId: billB.id, amount: 20_000 }] } });
  const after = await pos();
  check("  edited from 30,000 to 20,000: the agent is 10,000 better off, bill B owes 30,000",
    (after.held - after.owed) - (before.held - before.owed) === 10_000 && (await owedOn(billB.id)) === 30_000,
    JSON.stringify({ before, after }));
  check("  and the edit is still paid by the agent", (await Q.settlementMoneySide(fixed.replacementId))?.agentId === agent.id);
  const s = P.hundiSplit;
  check("split: paying 50 with 20 held and a 30 payable debit uses the debit, then the held",
    JSON.stringify(s({ held: 20, owed: -30 }, 50, false)) === JSON.stringify({ advance: 20, payable: 30 }));
  check("split: handing 50 to an agent at -10 held and 15 owed fills, clears, holds",
    JSON.stringify(s({ held: -10, owed: 15 }, 50, true)) === JSON.stringify({ advance: 35, payable: 15 }));
} catch (e) {
  failures++;
  console.error(e);
} finally {
  await releaseTestLock(sql);
}
console.log(failures === 0 ? "\n  all hundi tests pass\n" : `\n  ${failures} failure(s)\n`);
process.exit(failures === 0 ? 0 : 1);
