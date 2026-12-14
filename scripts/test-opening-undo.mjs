// Undo opening (2026-12-14): the whole batch voided together while nothing is
// built on it, the entries kept, and a corrected opening posted again, the
// same IMEIs included.
//
//   node --env-file=.env.test node_modules/tsx/dist/cli.mjs scripts/test-opening-undo.mjs
//
// Empties transactions like every suite here.

import postgres from "postgres";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";

const url = process.env.DATABASE_URL;
const local = url.includes("localhost") || url.includes("127.0.0.1");
const sql = postgres(url, { ssl: local ? false : "require", prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });
await takeTestLock(sql, "test-opening-undo.mjs");
const P = await import("../lib/posting.ts");

let bad = 0;
const check = (label, ok, detail = "") => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`); };
const n = (v) => Number(v ?? 0);
const one = async (q) => (await q)[0];
const refusal = (p) => p.then(() => null, (e) => e.message);
// A made-up IMEI that passes the check digit.
const imei = (body) => {
  const d = body.split("").map(Number);
  const s = d.reduce((t, x, i) => t + (i % 2 ? [0, 2, 4, 6, 8, 1, 3, 5, 7, 9][x] : x), 0);
  return body + ((10 - (s % 10)) % 10);
};

const [co] = await sql`select id, name from company order by created_at limit 1`;
try {
  console.log(`\n  ${co.name}\n`);
  await resetTransactions(sql);

  const wh = await one(sql`select id from location where company_id = ${co.id}
     and is_stock_location and not is_quarantine and not is_transit and is_active order by code limit 1`);
  const branch = await one(sql`select id from location where company_id = ${co.id} and parent_id is null and is_active order by code limit 1`);
  const plain = await one(sql`select id from item i where company_id = ${co.id} and is_stocked and not tracks_serial and is_active
       and not exists (select 1 from item c where c.parent_item_id = i.id) order by code limit 1`);
  let phone = await one(sql`select id from item i where company_id = ${co.id} and is_stocked and tracks_serial and identity = 'IMEI' and is_active
       and not exists (select 1 from item c where c.parent_item_id = i.id) order by code limit 1`);
  if (!phone) {
    const [{ item_group_id, base_uom_id }] = await sql`select item_group_id, base_uom_id from item where id = ${plain.id}`;
    phone = await one(sql`insert into item (company_id, item_group_id, serial, name, base_uom_id, is_stocked, tracks_serial, identity)
       values (${co.id}, ${item_group_id}, '902', 'Undo test phone', ${base_uom_id}, true, true, 'IMEI') returning id`);
  }
  const cust = await one(sql`select id from business_partner where company_id = ${co.id} and is_customer order by code limit 1`);
  const cash = await one(sql`select id from account where company_id = ${co.id} and is_cash_account and is_postable and is_active
       and currency is null order by code limit 1`);
  const unit = imei("35999000123456");

  const opening = {
    companyId: co.id, cutoverDate: "2026-09-01", memo: "Opening balances",
    stock: [{ itemId: plain.id, locationId: wh.id, qty: 10, unitCost: 600 },
            { itemId: phone.id, locationId: wh.id, qty: 1, unitCost: 900000, units: [{ serial: unit, imei2: null, unitCost: null }] }],
    receivables: [{ partnerId: cust.id, reference: "UNDO-1", amount: 100000, dueDate: "2026-09-30", locationId: branch.id }],
    accounts: [{ accountId: cash.id, amount: 1000000, locationId: branch.id }],
    draft: { cutover: "2026-09-01", note: "as typed" },
  };
  const first = await P.postOpeningBatch(opening);
  check("the opening posts", first.documents.length === 3, `${first.documents.length} documents`);

  const onShelf = async () => n((await one(sql`select count(*)::int as n from v_stock_serial_available where company_id = ${co.id} and serial_no = ${unit}`)).n);
  const qty = async () => n((await one(sql`select coalesce(fn_qty_on_hand(${co.id}, ${plain.id}, ${wh.id}), 0) as q`)).q);
  const tb = async () => n((await one(sql`select coalesce(sum(base_amount), 0) as v from journal_line where company_id = ${co.id}`)).v);
  const opened = async () => n((await one(sql`select coalesce(sum(jl.base_amount), 0) as v from journal_line jl
      where jl.company_id = ${co.id} and jl.account_id = ${cash.id}`)).v);

  check("a reason is required", /Say why/.test(await refusal(P.undoOpeningBatch({ companyId: co.id, reason: " " })) ?? ""));

  const undo = await P.undoOpeningBatch({ companyId: co.id, reason: "wrong stock count" });
  check("the opening is undone", undo.documents === 3, String(undo.documents));
  const b1 = await one(sql`select status, reverse_reason, draft from opening_batch where id = ${first.batchId}`);
  check("  the batch is marked reversed with its reason", b1.status === "REVERSED" && b1.reverse_reason === "wrong stock count", b1.status);
  check("  and keeps the entries as typed", b1.draft?.note === "as typed", JSON.stringify(b1.draft));
  const docs = await sql`select status from document where opening_batch_id = ${first.batchId}`;
  check("  every document is voided and stays", docs.length === 3 && docs.every((d) => d.status === "REVERSED"), docs.map((d) => d.status).join(" "));
  check("  the stock is off the shelf", await qty() === 0 && await onShelf() === 0, `${await qty()} units, IMEI on shelf ${await onShelf()}`);
  check("  the cash figure is back to nothing", await opened() === 0, String(await opened()));
  const owed = n((await one(sql`select coalesce(sum(outstanding), 0) as v from v_open_item where company_id = ${co.id}`)).v);
  check("  nobody owes anything", owed === 0, String(owed));
  check("  and the books still balance", Math.abs(await tb()) < 0.0001, String(await tb()));

  check("nothing left to undo", /no posted opening/.test(await refusal(P.undoOpeningBatch({ companyId: co.id, reason: "again" })) ?? ""));

  // The corrected opening, same start date, same handset.
  const second = await P.postOpeningBatch({ ...opening, stock: [{ ...opening.stock[0], qty: 12 }, opening.stock[1]] });
  check("the corrected opening posts on the same start date", Boolean(second.batchId), `${second.documents.length} documents`);
  check("  with the corrected count", await qty() === 12, String(await qty()));
  const units = n((await one(sql`select count(*)::int as n from stock_serial where company_id = ${co.id} and serial_no = ${unit}`)).n);
  check("  and the same IMEI back on the shelf, still one unit", await onShelf() === 1 && units === 1, `on shelf ${await onShelf()}, rows ${units}`);
  const ev = await one(sql`select e.event from stock_serial_event e join stock_serial s on s.id = e.serial_id
      where s.serial_no = ${unit} order by e.created_at desc limit 1`);
  check("  its history says it came back", ev?.event === "REACQUIRED", ev?.event);

  // Something built on it: a payment against the opening invoice.
  const inv = await one(sql`select id from document where opening_batch_id = ${second.batchId} and doc_type = 'SALES_INVOICE'`);
  await P.postCustomerReceipt({ companyId: co.id, partnerId: cust.id, docDate: "2026-09-03", locationId: branch.id,
    cashAccountId: cash.id, allocations: [{ invoiceId: inv.id, amount: 40000 }] });
  const refused = await refusal(P.undoOpeningBatch({ companyId: co.id, reason: "late change" }));
  check("once an opening invoice is paid, the undo is refused", /First clear what is built on it/.test(refused ?? ""), (refused ?? "").slice(0, 160));
  const b2 = await one(sql`select status from opening_batch where id = ${second.batchId}`);
  const still = n((await one(sql`select count(*)::int as n from document where opening_batch_id = ${second.batchId} and status = 'POSTED'`)).n);
  check("  and nothing changed", b2.status === "POSTED" && still === 3 && await qty() === 12, `${b2.status}, ${still} posted`);
} catch (e) {
  bad++;
  console.log(`  FAIL  ${e instanceof Error ? e.stack : e}`);
} finally {
  await resetTransactions(sql);
  await releaseTestLock(sql);
  await sql.end();
}
console.log(bad ? `\n  ${bad} failed\n` : "\n  an opening can be undone and posted again\n");
process.exit(bad ? 1 : 0);
