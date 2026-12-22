// One opening per branch (0285). Local test DB only; everything runs in one
// transaction that is rolled back, so the data stays as it was.
//   npx tsx --env-file=.env.test scripts/test-opening-per-branch.mts
import postgres from "postgres";
import { giveOpeningToItsBranch, postOpeningBatch, undoOpeningBatch } from "../lib/posting.ts";

const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1):55433\//.test(url)) { console.error("Refused: local test DB only"); process.exit(2); }
const sql = postgres(url, { max: 1 });
let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failed++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`); };
const refused = async (fn: () => Promise<unknown>) => { try { await fn(); return ""; } catch (e) { return (e as Error).message; } };

class Rollback extends Error {}
try {
  await sql.begin(async (tx) => {
    const [co] = await tx`select id from company order by created_at limit 1`;
    const companyId = co.id as string;
    // A clean slate inside the transaction: no opening posted yet.
    await tx`update opening_batch set status = 'REVERSED', reversed_at = now() where company_id = ${companyId} and status = 'POSTED'`;
    const [a] = await tx`insert into location (company_id, code, name, is_stock_location) values (${companyId}, 'TA', 'Test A', false) returning id`;
    const [aw] = await tx`insert into location (company_id, parent_id, code, name, is_stock_location) values (${companyId}, ${a.id}, 'TA-WH', 'Test A WH', true) returning id`;
    const [b] = await tx`insert into location (company_id, code, name, is_stock_location) values (${companyId}, 'TB', 'Test B', false) returning id`;
    const [bw] = await tx`insert into location (company_id, parent_id, code, name, is_stock_location) values (${companyId}, ${b.id}, 'TB-WH', 'Test B WH', true) returning id`;
    const [item] = await tx`select id from item i where company_id = ${companyId} and is_stocked and not tracks_serial and is_active
                              and not exists (select 1 from item c where c.parent_item_id = i.id) order by code limit 1`;
    const line = (loc: string) => [{ itemId: item.id as string, locationId: loc, qty: 2, unitCost: 1000 }];
    const cutoverDate = "2026-12-01";

    await postOpeningBatch({ companyId, cutoverDate, branchId: a.id, stock: line(aw.id) }, tx as never);
    check("a branch opens", true);
    const again = await refused(() => postOpeningBatch({ companyId, cutoverDate, branchId: a.id, stock: line(aw.id) }, tx as never));
    check("the same branch cannot open twice", /already posted for this branch/.test(again), again.slice(0, 80));
    const wrong = await refused(() => postOpeningBatch({ companyId, cutoverDate, branchId: b.id, stock: line(aw.id) }, tx as never));
    check("another branch's stock is refused", /belongs? to another branch/.test(wrong), wrong.slice(0, 80));
    await postOpeningBatch({ companyId, cutoverDate: "2026-12-10", branchId: b.id, stock: line(bw.id) }, tx as never);
    check("the second branch opens later, on its own date", true);
    // Each branch's documents are held to its own start (0288), not to whichever branch opened first.
    const [cur] = await tx`select currency from document where company_id = ${companyId} and currency is not null limit 1`;
    const at = (loc: string, date: string) => refused(() => tx.savepoint((sp) => sp`
      insert into document (company_id, doc_type, doc_no, doc_date, posting_date, currency, status, location_id)
      values (${companyId}, 'JOURNAL_VOUCHER', ${`T0288-${date}-${loc.slice(0, 4)}`}, ${date}, ${date}, ${cur.currency}, 'POSTED', ${loc}) returning id`));
    const earlyA = await at(aw.id, "2026-12-05");
    check("a branch that opened earlier posts before the other's start", earlyA === "", earlyA.slice(0, 80));
    const earlyB = await at(bw.id, "2026-12-05");
    check("a branch posts nothing before its own start", /Opening balances start on 10 Dec 2026/.test(earlyB), earlyB.slice(0, 80));
    await undoOpeningBatch({ companyId, reason: "test", branchId: b.id }, tx as never);
    const [left] = await tx`select count(*)::int as n from opening_batch where company_id = ${companyId} and status = 'POSTED' and location_id = ${a.id}`;
    const [gone] = await tx`select count(*)::int as n from opening_batch where company_id = ${companyId} and status = 'POSTED' and location_id = ${b.id}`;
    check("undoing one branch leaves the other standing", left.n === 1 && gone.n === 0, `${left.n} / ${gone.n}`);
    const whole = await refused(() => postOpeningBatch({ companyId, cutoverDate, stock: line(bw.id) }, tx as never));
    check("a company-wide opening is refused while a branch has one", /already posted/.test(whole), whole.slice(0, 80));

    // Posted whole-company while there was one branch, then a second branch is added.
    await undoOpeningBatch({ companyId, reason: "test", branchId: a.id }, tx as never);
    for (const part of ["STOCK", "BALANCES"] as const) {
      const [cash] = await tx`select id from account where company_id = ${companyId} and is_cash_account and is_postable order by code limit 1`;
      await postOpeningBatch({ companyId, cutoverDate, part, ...(part === "STOCK" ? { stock: line(aw.id) }
        : { accounts: [{ accountId: cash.id as string, amount: 5000, locationId: a.id as string }] }) }, tx as never);
    }
    const blocked = await refused(() => tx.savepoint((sp) => postOpeningBatch({ companyId, cutoverDate, branchId: b.id, part: "STOCK", stock: line(bw.id) }, sp as never)));
    check("a whole-company opening blocks the new branch", /already posted for this company/.test(blocked), blocked.slice(0, 80));
    const given = await giveOpeningToItsBranch(tx as never, companyId);
    check("adding a branch gives both parts to the branch they are in", given.length === 2 && given.every((g) => g.location_id === a.id), String(given.length));
    await postOpeningBatch({ companyId, cutoverDate: "2026-12-10", branchId: b.id, part: "STOCK", stock: line(bw.id) }, tx as never);
    check("and the new branch opens on its own", true);
    throw new Rollback();
  });
} catch (e) {
  if (!(e instanceof Rollback)) { console.error(e); failed++; }
}
await sql.end();
console.log(failed ? `\n${failed} FAILED` : "\nAll passed.");
process.exit(failed ? 1 : 0);
