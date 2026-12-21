// Hundi agents in the opening (2026-12-16): held and owed per agent, refused
// when typed as a nameless account line, gone again with Undo opening. Also
// the column matcher's own checks (lib/ai-columns.ts) and the hundi paste.
//
//   node --env-file=.env.test node_modules/tsx/dist/cli.mjs scripts/test-opening-hundi.mjs
//
// Empties transactions like every suite here.
import postgres from "postgres";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";
const url = process.env.DATABASE_URL;
const local = url.includes("localhost") || url.includes("127.0.0.1");
const sql = postgres(url, { ssl: local ? false : "require", prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });
await takeTestLock(sql, "test-opening-hundi.mjs");
const P = await import("../lib/posting.ts");
const H = await import("../lib/hundi.ts");
const A = await import("../lib/ai-columns.ts");
const O = await import("../lib/opening-paste.ts");
let bad = 0;
const check = (label, ok, detail = "") => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`); };
const one = async (q) => (await q)[0];
const refusal = (p) => p.then(() => null, (e) => e.message);
const [co] = await sql`select id, name from company order by created_at limit 1`;
try {
  console.log(`\n  ${co.name}\n`);

  // ---- column matcher, no network ------------------------------------------
  check("mask hides long digit runs, keeps short numbers", A.mask("09-123456789 / 1,500") === "09-000000000 / 1,500");
  const m = A.readReply({ header_row: true, match: [2, null, 0] }, 3, 4);
  check("reply read", m.headerRow && m.pick.join() === "2,,0");
  check("a column used twice is refused", /does not fit/.test((() => { try { A.readReply({ match: [1, 1] }, 2, 3); } catch (e) { return e.message; } })() ?? ""));
  check("a column outside the sheet is refused", /does not fit/.test((() => { try { A.readReply({ match: [5] }, 1, 3); } catch (e) { return e.message; } })() ?? ""));
  check("a short answer is refused", /does not fit/.test((() => { try { A.readReply({ match: [0] }, 2, 3); } catch (e) { return e.message; } })() ?? ""));
  check("a sheet wider than the cap is refused before any call", /at most 40/.test(await A.matchColumns(["A"], [Array.from({ length: 41 }, () => "x")]).then(() => "", (e) => e.message)));
  const text = A.applyMatch([["Phone", "Balance", "Name"], ["0912345", "2,000,000", "Ko Aung"], ["", "", ""], ["x", "-50,000", "Ma Su\tWin"]],
    { headerRow: true, pick: [2, null, 1] });
  check("rows put in our order, headings and blank rows dropped, tabs in cells flattened",
    text === "Ko Aung\t\t2,000,000\nMa Su Win\t\t-50,000", JSON.stringify(text));

  await resetTransactions(sql);
  const stamp = String(Date.now()).slice(-6);
  const party = async (code, cols) => (await sql`insert into business_partner
    ${sql({ company_id: co.id, code: `${code}${stamp}`, name: `Opening hundi ${code} ${stamp}`, ...cols })} returning id, code, name`)[0];
  const agentA = await party("OA", { is_hundi: true });
  const agentB = await party("OB", { is_hundi: true });
  const supplier = await party("OS", { is_supplier: true });
  const owesUs = await party("ON", { is_non_trade: true });
  const weOwe = await party("OM", { is_non_trade: true });
  const branch = await one(sql`select id, code, name from location where company_id = ${co.id} and parent_id is null and is_active order by code limit 1`);
  const cash = await one(sql`select id from account where company_id = ${co.id} and is_cash_account and is_postable and is_active and currency is null order by code limit 1`);
  const acc = await P.hundiAccounts(sql, co.id);
  const nt = await P.nonTradeAccounts(sql, co.id);

  // ---- paste ---------------------------------------------------------------
  const pasted = O.parseHundiPaste(`Agent\tAmount\n${agentA.code}\t500,000\n${agentB.name}\t(200,000)\nNobody\t1`, [agentA, agentB], [branch], branch.id);
  check("hundi paste: held, owed in brackets, header skipped", pasted.rows.length === 2 && !pasted.rows[0].owe && pasted.rows[1].owe && pasted.rows[1].amount === "200000");
  check("hundi paste: unknown agent reported", pasted.errors.length === 1 && /no hundi agent/.test(pasted.errors[0].text));

  // ---- refusals ------------------------------------------------------------
  const base = { companyId: co.id, cutoverDate: "2026-09-01", memo: "Opening balances" };
  check("hundi account typed under Cash, bank & others is refused",
    /open per agent/.test(await refusal(P.postOpeningBatch({ ...base, accounts: [{ accountId: acc.advance, amount: 1000, locationId: branch.id }] })) ?? ""));
  check("a supplier is not a hundi agent",
    /not a hundi agent/.test(await refusal(P.postOpeningBatch({ ...base, hundi: [{ agentId: supplier.id, amount: 1000, locationId: branch.id }] })) ?? ""));

  check("Other Receivables typed under Cash, bank & others is refused",
    /person/i.test(await refusal(P.postOpeningBatch({ ...base, accounts: [{ accountId: nt.receivable, amount: 1000, locationId: branch.id }] })) ?? ""));
  check("a supplier is not a Non-trade person",
    /Non-trade/.test(await refusal(P.postOpeningBatch({ ...base, nonTrade: [{ partnerId: supplier.id, amount: 1000, locationId: branch.id }] })) ?? ""));

  // ---- post ----------------------------------------------------------------
  await P.postOpeningBatch({ ...base,
    accounts: [{ accountId: cash.id, amount: 1_000_000, locationId: branch.id }],
    hundi: [{ agentId: agentA.id, amount: 500_000, locationId: branch.id }, { agentId: agentB.id, amount: -200_000, locationId: branch.id }],
    nonTrade: [{ partnerId: owesUs.id, amount: 70_000, locationId: branch.id }, { partnerId: weOwe.id, amount: -30_000, locationId: branch.id }],
    draft: { cutover: "2026-09-01" } });
  const list = await H.hundiAgents(co.id, null);
  const a = list.find((x) => x.id === agentA.id), b = list.find((x) => x.id === agentB.id);
  check("agent A holds 500,000", a?.held === 500000 && a?.owed === 0, JSON.stringify(a));
  check("agent B is owed 200,000", b?.held === 0 && b?.owed === 200000, JSON.stringify(b));
  const lines = await sql`select a.code, jl.base_amount::float as amt, jl.partner_id from journal_line jl join account a on a.id = jl.account_id
     join journal_entry je on je.id = jl.journal_entry_id where je.source_type = 'OPENING_BALANCE' and jl.company_id = ${co.id}
       and jl.account_id in (${acc.advance}, ${acc.payable})`;
  check("lines name the agents on 1570 and 2170", lines.length === 2 && lines.every((l) => l.partner_id), JSON.stringify(lines));
  const eq = await one(sql`select coalesce(sum(jl.base_amount), 0)::float as v from journal_line jl
     where jl.company_id = ${co.id} and jl.account_id = fn_system_account(${co.id}, 'OPENING_BALANCE_EQUITY')`);
  check("Opening Balance Equity takes the rest: cash + held - owed + other", eq.v === -1_340_000, String(eq.v));
  // Each person's two balances, straight off Other Receivables and Other Payables.
  const ntOf = async (id) => one(sql`select ${id}::uuid as id,
      coalesce(sum(base_amount) filter (where account_id = ${nt.receivable}), 0)::float as receivable,
      -coalesce(sum(base_amount) filter (where account_id = ${nt.payable}), 0)::float as payable
     from journal_line where company_id = ${co.id} and partner_id = ${id}`);
  const p1 = await ntOf(owesUs.id), p2 = await ntOf(weOwe.id);
  check("Non-trade: one owes 70,000 on Other Receivables, we owe the other 30,000 on Other Payables",
    p1?.receivable === 70000 && p1?.payable === 0 && p2?.payable === 30000 && p2?.receivable === 0, JSON.stringify([p1, p2]));
  const moves = await H.hundiMovements(co.id, agentA.id, null);
  check("the agent page lists the opening", moves.length === 1 && moves[0].amount === 500000);

  // ---- undo ----------------------------------------------------------------
  await P.undoOpeningBatch({ companyId: co.id, reason: "test" });
  const after = (await H.hundiAgents(co.id, null)).filter((x) => x.id === agentA.id || x.id === agentB.id);
  check("undo clears both agents", after.every((x) => x.held === 0 && x.owed === 0), JSON.stringify(after));
  const ntAfter = [await ntOf(owesUs.id), await ntOf(weOwe.id)];
  check("undo clears the Non-trade people", ntAfter.every((x) => x.receivable === 0 && x.payable === 0), JSON.stringify(ntAfter));
} catch (e) {
  bad++; console.log("  FAIL  crashed:", e);
} finally {
  await releaseTestLock(sql);
  await sql.end();
}
console.log(bad ? `\n  ${bad} failed\n` : "\n  all opening hundi tests pass\n");
process.exit(bad ? 1 : 0);
