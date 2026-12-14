// Fixed assets in the opening come from the register (2026-12-11): cost and
// depreciation to the month before the start are posted and linked to each
// asset, so the register and the ledger agree with nothing to reconcile.
//
//   node --env-file=.env.test node_modules/tsx/dist/cli.mjs scripts/test-opening-assets.mjs
//
// Empties transactions like every suite here. The company's own assets are
// parked as drafts for the run and put back after it.

import postgres from "postgres";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";

const url = process.env.DATABASE_URL;
const local = url.includes("localhost") || url.includes("127.0.0.1");
const sql = postgres(url, { ssl: local ? false : "require", prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });
await takeTestLock(sql, "test-opening-assets.mjs");
const P = await import("../lib/posting.ts");
const { loadSchedules } = await import("../lib/fa-schedule.ts");
const { unregisteredPurchases } = await import("../lib/fa-reconcile.ts");

let bad = 0;
const check = (label, ok, detail = "") => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`); };
const n = (v) => Number(v ?? 0);
let parked = [];
const mine = ["TST-OPEN-1", "TST-OPEN-2", "TST-OPEN-3"];
const cleanup = async (co) => {
  const ids = (await sql`select id from fixed_asset where company_id = ${co} and code = any(${mine})`).map((r) => r.id);
  // Links and depreciation go with the transactions (posted ones refuse a delete).
  await resetTransactions(sql);
  if (ids.length) {
    await sql`delete from fa_event where asset_id = any(${ids})`;
    await sql`delete from fixed_asset where id = any(${ids})`;
  }
};

const [co] = await sql`select id, name from company order by created_at limit 1`;
try {
  console.log(`\n  ${co.name}\n`);
  await cleanup(co.id);
  parked = await sql`select id, status from fixed_asset where company_id = ${co.id} and status <> 'DRAFT'`;
  await sql`update fixed_asset set status = 'DRAFT' where id = any(${parked.map((p) => p.id)})`;

  const [branch] = await sql`select id from location where company_id = ${co.id} and parent_id is null and is_active order by code limit 1`;
  const [computers] = await sql`select c.id, c.asset_account_id, c.accum_account_id from fa_category c join account a on a.id = c.asset_account_id where c.company_id = ${co.id} order by a.code offset 2 limit 1`;
  const [tables] = await sql`select c.id, c.asset_account_id, c.accum_account_id from fa_category c join account a on a.id = c.asset_account_id where c.company_id = ${co.id} order by a.code offset 1 limit 1`;
  const [cash] = await sql`select a.id from account a where a.company_id = ${co.id} and a.code = '1111'`;
  const asset = (code, cat, f) => sql`insert into fixed_asset (company_id, code, name, category_id, branch_id, acquisition_date, in_service_date,
      acquisition_cost, residual_value, useful_life_months, status, depreciation_start, opening_accumulated, opening_through)
    values (${co.id}, ${code}, ${"Opening test " + code}, ${cat.id}, ${branch.id}, ${f.acquired}, ${f.acquired}, ${f.cost}, 0, ${f.life}, 'ACTIVE',
            ${f.start ?? null}, ${f.opening ?? null}, ${f.through ?? null}) returning id`;
  // 280,000 carried to December 2025, then 1,080,000 over the 36 months left: 30,000 a month.
  const [a1] = await asset("TST-OPEN-1", computers, { acquired: "2024-01-10", cost: 1360000, life: 60, start: "2024-01-01", opening: 280000, through: "2025-12-01" });
  // Bought after the start: its purchase posts as itself.
  await asset("TST-OPEN-2", computers, { acquired: "2026-10-05", cost: 500000, life: 36 });
  // No opening figure: March to August by its schedule, 10,000 a month.
  const [a3] = await asset("TST-OPEN-3", tables, { acquired: "2026-03-01", cost: 120000, life: 12 });

  // Before the opening their cost is not on the books, so no depreciation may
  // post (2026-12-14: mytest posted August for such an asset and the opening
  // then refused its start date).
  const FA = await import("../lib/fa-post.ts");
  const offered = await FA.readyToPost(co.id, null, "2026-08");
  check("the popup offers nothing for assets not on the books", offered.length === 0, offered.map((o) => o.month).join(" "));
  const early = await FA.draftRun(co.id, branch.id, "2026-08", null, "MANUAL", "2026-08").then(() => null, (e) => e.message);
  check("  and posting their depreciation is refused", /not on the books/.test(early ?? ""), early);

  const refused = await P.postOpeningBatch({ companyId: co.id, cutoverDate: "2026-09-01", fixedAssets: true,
    accounts: [{ accountId: computers.asset_account_id, amount: 100, locationId: branch.id }] }).then(() => null, (e) => e.message);
  check("an asset account typed by hand is refused alongside the register", /asset register/.test(refused ?? ""), refused);

  const batch = await P.postOpeningBatch({ companyId: co.id, cutoverDate: "2026-09-01", fixedAssets: true,
    accounts: [{ accountId: cash.id, amount: 1000000, locationId: branch.id }] });
  check("the opening posts with the register", Boolean(batch.batchId), `${batch.documents.length} documents`);

  const bal = async (acc) => n((await sql`select coalesce(sum(jl.base_amount), 0) as v from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
    join document d on d.journal_entry_id = je.id where d.company_id = ${co.id} and d.doc_type = 'OPENING_BALANCE' and jl.account_id = ${acc}`)[0].v);
  check("cost lands on the asset account", await bal(computers.asset_account_id) === 1360000, String(await bal(computers.asset_account_id)));
  check("depreciation: the carried figure plus the months after it", await bal(computers.accum_account_id) === -520000, String(await bal(computers.accum_account_id)));
  check("an asset with no opening figure opens with its schedule to August", await bal(tables.accum_account_id) === -60000, String(await bal(tables.accum_account_id)));
  check("the asset bought after the start is left out", await bal(computers.asset_account_id) === 1360000);

  const [link] = await sql`select amount from fa_journal_link where asset_id = ${a1.id} and kind = 'ACQUISITION'`;
  check("the cost is linked as the acquisition", n(link?.amount) === 1360000, link?.amount);
  const [dep] = await sql`select to_char(period_month, 'YYYY-MM') as m, amount from fa_depreciation where asset_id = ${a1.id} and source = 'OPENING'`;
  check("the depreciation is linked as the opening figure to August", dep?.m === "2026-08" && n(dep.amount) === 520000, `${dep?.m} ${dep?.amount}`);

  const [ev] = await sql`select count(*)::int as n from fa_event where asset_id = ${a1.id} and event_type = 'HISTORY_LINKED'
                           and jsonb_typeof(detail) = 'object' and detail->>'opening' = 'true'`;
  check("each link leaves its history on the asset", ev.n === 2, String(ev.n));
  const [s1] = await loadSchedules(co.id, { assetId: a1.id });
  const sep = s1.rows.find((r) => r.month === "2026-09");
  check("September carries on from there: 30,000", sep && n(sep.amount) / 10000 === 30000, String(sep && n(sep.amount) / 10000));
  check("  and nothing before September is owed again", !s1.rows.some((r) => r.month < "2026-09" && r.state === "PLANNED"));
  const [s3] = await loadSchedules(co.id, { assetId: a3.id });
  const sep3 = s3.rows.find((r) => r.month === "2026-09");
  check("the scheduled asset carries on too: 10,000", sep3 && n(sep3.amount) / 10000 === 10000, String(sep3 && n(sep3.amount) / 10000));

  // Voiding the opening that carries them would leave the register on the books and the ledger without the cost.
  const { planVoid } = await import("../lib/void.ts");
  const [ob] = await sql`select d.id from document d where d.opening_batch_id = ${batch.batchId}
    and exists (select 1 from fa_journal_link k join journal_line jl on jl.id = k.journal_line_id where jl.journal_entry_id = d.journal_entry_id)`;
  const plan = await planVoid(ob.id);
  check("the opening document carrying the assets cannot be voided", plan && !plan.canVoid && plan.blockers.some((b) => /Fixed assets? TST-OPEN/.test(b.reason)),
    plan?.blockers.map((b) => b.reason).join(" | "));

  // An idle (inactive) asset still depreciates, and the popup counts it as the posting does.
  await sql`update fixed_asset set status = 'INACTIVE' where id = ${a3.id}`;
  const after = await FA.readyToPost(co.id, null, "2026-09");
  check("once the opening links them, September is offered, idle asset included", after.some((o) => o.month === "2026-09" && o.assets === 2),
    after.map((o) => `${o.month}:${o.assets}`).join(" "));

  const waiting = await unregisteredPurchases(co.id, {});
  check("nothing shows as bought and not registered", waiting.length === 0, String(waiting.length));

  // Undo opening: the register keeps the assets, the links go with the opening.
  await P.undoOpeningBatch({ companyId: co.id, reason: "test" });
  const [gone] = await sql`select (select count(*) from fa_journal_link where asset_id = ${a1.id})::int as links,
      (select count(*) from fa_depreciation where asset_id = ${a1.id} and source = 'OPENING')::int as opening,
      (select count(*) from fixed_asset where id = any(${[a1.id, a3.id]}))::int as assets`;
  check("undo opening takes the links, keeps the assets", gone.links === 0 && gone.opening === 0 && gone.assets === 2, JSON.stringify(gone));
  check("  so nothing is offered to depreciate", (await FA.readyToPost(co.id, null, "2026-09")).length === 0);
  const again = await P.postOpeningBatch({ companyId: co.id, cutoverDate: "2026-09-01", fixedAssets: true,
    accounts: [{ accountId: cash.id, amount: 1000000, locationId: branch.id }] });
  check("the corrected opening links them again", (await sql`select 1 from fa_journal_link where asset_id = ${a1.id}`).length === 1, String(again.documents.length));
  const run = await FA.draftRun(co.id, branch.id, "2026-09", null, "MANUAL", "2026-09");
  await FA.postRun(co.id, run.id, null, "2026-09");
  const late = await P.undoOpeningBatch({ companyId: co.id, reason: "too late" }).then(() => null, (e) => e.message);
  check("once September depreciation is posted, the undo is refused", /posted depreciation .* TST-OPEN-1/.test(late ?? ""), (late ?? "").slice(0, 140));
  check("  and the links stay", (await sql`select 1 from fa_journal_link where asset_id = ${a1.id}`).length === 1);
} catch (e) {
  bad++;
  console.log(`  FAIL  ${e instanceof Error ? e.stack : e}`);
} finally {
  await cleanup(co.id);
  for (const p of parked) await sql`update fixed_asset set status = ${p.status} where id = ${p.id}`;
  await releaseTestLock(sql);
  await sql.end();
}
console.log(bad ? `\n  ${bad} failed\n` : "\n  the register opens the books\n");
process.exit(bad ? 1 : 0);
