// Fixed assets in the cash flow statement, both methods (IAS 7), 2026-12-12.
//
//   npx tsx --env-file=.env.test scripts/test-cash-flow-fixed-assets.mjs
//
//   Bought on credit: no cash flow on the day (IAS 7.43).
//   Paid later: investing, "purchase of fixed assets", not "paid to suppliers".
//   A bill half asset, half office things: the payment splits the same way.
//   Sold at a gain: the whole cash received is investing (7.16(b)) and the
//   gain comes out of operating (7.20(c)). Scrapped at a loss: no cash, the
//   loss added back.
//   The indirect statement still reconciles to the ledger's cash.
//
// Empties transactions at the end (local test database only).

import postgres from "postgres";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";

const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) throw new Error("Run this against the local test database only.");
const sql = postgres(url, { ssl: false, onnotice: () => {}, max: 1 });
await takeTestLock(sql, "test-cash-flow-fixed-assets.mjs");
const P = await import("../lib/posting.ts");
const Q = await import("../lib/queries.ts");
const I = await import("../lib/indirect-cash-flow.ts");

let bad = 0;
const near = (a, b) => Math.abs(a - b) < 0.5;
const check = (label, ok, detail = "") => {
  if (!ok) bad++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`);
};
let saved = null;

try {
  const [co] = await sql`select id from company order by created_at limit 1`;
  const [branch] = await sql`select id from location where company_id = ${co.id} and parent_id is null and is_active order by code limit 1`;
  const day = "2026-12-12";
  const one = async (q) => (await q)[0];
  const acct = (code) => one(sql`select id, code from account where company_id = ${co.id} and code = ${code}`);
  const cash = await one(sql`select id from account where company_id = ${co.id} and is_cash_account and not is_bank_account and is_postable and is_active order by code limit 1`);
  const [cost, accum, gain, loss] = await Promise.all([acct("1625"), acct("1725"), acct("7110"), acct("6999").then((a) => a ?? null)]);
  const lossAcct = loss ?? await one(sql`select id from account where company_id = ${co.id} and account_type = 'EXPENSE' and is_postable and is_active and indirect_role is distinct from 'NON_CASH' order by code limit 1`);
  const [fxa] = await sql`select i.id from item i join item_group g on g.id = i.item_group_id where g.code = 'FXA-1625' limit 1`;
  const [ofc] = await sql`select id from item where code = 'OFC-001'`;
  const [supplier] = await sql`select id from business_partner where company_id = ${co.id} and is_supplier order by code limit 1`;
  if (!cost || !accum || !gain || !fxa || !ofc || !supplier || !cash) throw new Error("test chart is missing 1625/1725/7110, the FXA-1625 or OFC-001 item, a supplier or cash");

  [saved] = await sql`select gain_account_id, loss_account_id from fa_setting where company_id = ${co.id}`;
  await sql`insert into fa_setting (company_id, gain_account_id, loss_account_id) values (${co.id}, ${gain.id}, ${lossAcct.id})
            on conflict (company_id) do update set gain_account_id = excluded.gain_account_id, loss_account_id = excluded.loss_account_id`;

  const direct = async () => {
    const cf = await Q.getCashFlowStatement(co.id, day, day, null);
    const by = (c) => cf.rows.filter((r) => r.category === c).reduce((s, r) => s + Number(r.amount), 0);
    return { fa: by("Purchase / sale of fixed assets"), suppliers: by("Paid to suppliers"), customers: by("Received from customers"),
             expenses: by("Operating expenses paid"), total: cf.rows.reduce((s, r) => s + Number(r.amount), 0) };
  };
  const indirect = async () => {
    const s = await I.getIndirectCashFlow(co.id, day, day, null);
    const line = (k) => [...s.operating, ...s.investing, ...s.financing].find((x) => x.key === k)?.amount ?? 0;
    return { buy: line("inv:purchase"), sell: line("inv:proceeds"), ap: line("wc:ap"), nonCash: line("noncash"),
             gl: line("gl"), np: line("np"), ops: s.netOperating, diff: s.difference };
  };
  const step = async (f) => {
    const [d0, i0] = [await direct(), await indirect()];
    await f();
    const [d1, i1] = [await direct(), await indirect()];
    const dd = Object.fromEntries(Object.keys(d1).map((k) => [k, d1[k] - d0[k]]));
    const di = Object.fromEntries(Object.keys(i1).map((k) => [k, k === "diff" ? i1[k] : i1[k] - i0[k]]));
    return { d: dd, i: di };
  };
  const base = { companyId: co.id, partnerId: supplier.id, locationId: branch.id, docDate: day, dueDate: null };

  console.log("\n  bought on credit, 1,000,000 of office equipment\n");
  let inv;
  let r = await step(async () => { inv = await P.postPurchaseInvoice({ ...base, lines: [{ itemId: fxa.id, qty: 1, unitPrice: 1000000 }] }); });
  check("direct: no cash flow on the day", near(r.d.total, 0), String(r.d.total));
  check("indirect: no purchase of fixed assets yet", near(r.i.buy, 0), String(r.i.buy));
  check("indirect: payables do not move working capital", near(r.i.ap, 0), String(r.i.ap));
  check("indirect: nothing shows as a non-cash item", near(r.i.nonCash, 0), String(r.i.nonCash));

  console.log("\n  paid in full\n");
  r = await step(() => P.postSupplierPayment({ ...base, cashAccountId: cash.id, allocations: [{ invoiceId: inv.id, amount: 1000000 }], advance: 0 }));
  check("direct: 1,000,000 out under purchase of fixed assets", near(r.d.fa, -1000000), String(r.d.fa));
  check("direct: nothing under paid to suppliers", near(r.d.suppliers, 0), String(r.d.suppliers));
  check("indirect: purchase of fixed assets -1,000,000", near(r.i.buy, -1000000), String(r.i.buy));
  check("indirect: payables change nothing in operating", near(r.i.ap, 0), String(r.i.ap));

  console.log("\n  one bill, 600,000 equipment and 400,000 office things, paid\n");
  let mixed;
  await P.postPurchaseInvoice({ ...base, lines: [{ itemId: fxa.id, qty: 1, unitPrice: 600000 }, { itemId: ofc.id, qty: 1, unitPrice: 400000 }] }).then((x) => { mixed = x; });
  r = await step(() => P.postSupplierPayment({ ...base, cashAccountId: cash.id, allocations: [{ invoiceId: mixed.id, amount: 1000000 }], advance: 0 }));
  check("direct: 600,000 investing", near(r.d.fa, -600000), String(r.d.fa));
  check("direct: 400,000 paid to suppliers", near(r.d.suppliers, -400000), String(r.d.suppliers));
  check("indirect: 600,000 purchase of fixed assets", near(r.i.buy, -600000), String(r.i.buy));
  check("indirect: 400,000 decrease in payables (operating)", near(r.i.ap, -400000), String(r.i.ap));

  console.log("\n  sold for 500,000: cost 1,000,000, depreciation 600,000, gain 100,000\n");
  r = await step(() => P.postJournalVoucher({ companyId: co.id, locationId: branch.id, docDate: day, memo: "disposal test",
    lines: [{ accountId: cash.id, amount: 500000 }, { accountId: accum.id, amount: 600000 },
            { accountId: cost.id, amount: -1000000 }, { accountId: gain.id, amount: -100000 }] }));
  check("direct: 500,000 in under fixed assets", near(r.d.fa, 500000), String(r.d.fa));
  check("direct: nothing received from customers", near(r.d.customers, 0), String(r.d.customers));
  check("indirect: proceeds 500,000 (gross)", near(r.i.sell, 500000), String(r.i.sell));
  check("indirect: gain of 100,000 taken out of operating", near(r.i.gl, -100000), String(r.i.gl));
  check("indirect: operating unchanged by the sale", near(r.i.ops, 0), String(r.i.ops));

  console.log("\n  scrapped: cost 1,000,000, depreciation 600,000, loss 400,000\n");
  r = await step(() => P.postJournalVoucher({ companyId: co.id, locationId: branch.id, docDate: day, memo: "scrap test",
    lines: [{ accountId: accum.id, amount: 600000 }, { accountId: lossAcct.id, amount: 400000 }, { accountId: cost.id, amount: -1000000 }] }));
  check("direct: no cash flow", near(r.d.total, 0), String(r.d.total));
  check("indirect: loss of 400,000 added back", near(r.i.gl, 400000), String(r.i.gl));
  check("indirect: operating unchanged", near(r.i.ops, 0), String(r.i.ops));

  console.log("\n  a month's depreciation, 16,667 (Dr 6425, Cr 1725)\n");
  const depExp = await acct("6425");
  r = await step(() => P.postJournalVoucher({ companyId: co.id, locationId: branch.id, docDate: day, memo: "depreciation test",
    lines: [{ accountId: depExp.id, amount: 16667 }, { accountId: accum.id, amount: -16667 }] }));
  check("direct: no cash flow", near(r.d.total, 0), String(r.d.total));
  check("indirect: investing unchanged (no cash moved)", near(r.i.buy, 0) && near(r.i.sell, 0), `${r.i.buy} / ${r.i.sell}`);
  check("indirect: operating unchanged (profit -16,667, add-back +16,667)", near(r.i.ops, 0) && near(r.i.np, -16667), `${r.i.ops}, profit ${r.i.np}`);
  check("indirect: still reconciles", near(r.i.diff, 0), String(r.i.diff));

  const end = await indirect();
  check("indirect statement reconciles to the ledger's cash", near(end.diff, 0), String(end.diff));
  const d = await Q.getCashFlowStatement(co.id, day, day, null);
  check("direct statement reconciles to the ledger's cash",
    near(Number(d.beginningCash) + d.rows.reduce((s, x) => s + Number(x.amount), 0), Number(d.endingCash)));
} catch (e) {
  console.error("\n  error:", e.message, "\n");
  bad++;
} finally {
  await resetTransactions(sql);
  if (saved) await sql`update fa_setting set gain_account_id = ${saved.gain_account_id}, loss_account_id = ${saved.loss_account_id}
                        where company_id = (select id from company order by created_at limit 1)`;
  await releaseTestLock(sql);
  console.log(bad ? `\n  ${bad} failed\n` : "\n  all passed\n");
  process.exitCode = bad ? 1 : 0;
  await sql.end({ timeout: 5 });
}
