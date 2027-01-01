// Goods that leave with no sale (0299): a sample, a gift, an event, a donation,
// and what the shop takes out for itself. Each is stock at its own cost, charged
// to its reason's account on the day it leaves; never revenue, never owed.
//
//   npx tsx scripts/test-give-free.mjs
//
// Posts real documents. Run against a scratch database.

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";
import { unitsOn } from "./units-switch.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.env.DATABASE_URL && existsSync(join(root, ".env"))) {
  for (const line of readFileSync(join(root, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
    if (m) process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, "");
  }
}
const { postGoodsReceipt, postFreeGoods, postStockAdjustment, postSalesReturn, costOfGoing, voidDocument } = await import("../lib/posting.ts");
const { sendGoods } = await import("../lib/send-goods.ts");
const { reservedProblem } = await import("../lib/reserved-guard.ts");
const { getReservedQty } = await import("../lib/queries.ts");
const { givenFree, takenOut } = await import("../lib/give-out.ts");
const { sql: app } = await import("../lib/db.ts");

const url = process.env.DATABASE_URL;
const local = url.includes("localhost") || url.includes("127.0.0.1");
const pooled = url.includes("-pooler.") || url.includes("pgbouncer=true");
const sql = postgres(url, { ssl: local ? false : "require", prepare: !pooled, onnotice: () => {}, max: 1 });
await takeTestLock(sql, "test-give-free.mjs");

let failures = 0;
const check = (label, ok, detail = "") => { if (!ok) failures++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail !== "" ? `  ${detail}` : ""}`); };
const refused = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };
const n = (v) => Number(v ?? 0);

let unitsBack;
try {
  await resetTransactions(sql);
  const [co] = await sql`select id from company order by created_at limit 1`;
  const [loc] = await sql`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit order by code limit 1`;
  const partner = async (code, side) => (await sql`select id from business_partner where company_id = ${co.id} and code = ${code}`)[0]
    ?? (await sql`insert into business_partner (company_id, code, name, ${sql(side)}) values (${co.id}, ${code}, ${code + " partner"}, true) returning id`)[0];
  const cust = await partner("GVF-C", "is_customer"), supp = await partner("GVF-S", "is_supplier");
  // One product, sold in pieces and in boxes of ten, that stands for the wholesale shop's.
  let [item] = await sql`select id from item where company_id = ${co.id} and name = 'Give free noodle'`;
  const uoms = await sql`select id, code from uom where company_id = ${co.id} order by code limit 2`;
  const box = uoms[1] ?? (await sql`insert into uom (company_id, code, name) values (${co.id}, 'GVB', 'Give box') returning id, code`)[0];
  if (!item) {
    const [grp] = await sql`select id from item_group where company_id = ${co.id} order by code limit 1`;
    [item] = await sql`insert into item (company_id, item_group_id, serial, code, name, base_uom_id) values (${co.id}, ${grp.id}, '991', 'GVF-1', 'Give free noodle', ${uoms[0].id}) returning id`;
    unitsBack = await unitsOn(sql);
    await sql`insert into item_uom (company_id, item_id, uom_id, factor) values (${co.id}, ${item.id}, ${box.id}, 10)`;
  }
  const why = Object.fromEntries((await sql`
    select r.code, r.id, a.code as account from foc_reason r join account a on a.id = r.account_id where r.company_id = ${co.id} and r.applies_to <> 'PURCHASE'`).map((r) => [r.code, r]));
  const D = "2026-11-30";
  await postGoodsReceipt({ companyId: co.id, partnerId: supp.id, locationId: loc.id, docDate: "2026-11-01", lines: [{ itemId: item.id, qty: 100, unitCost: 1000 }] });
  await postGoodsReceipt({ companyId: co.id, partnerId: supp.id, locationId: loc.id, docDate: "2026-11-02", lines: [{ itemId: item.id, qty: 100, unitCost: 1100 }] });

  const onHand = async () => n((await sql`select fn_qty_on_hand(${co.id}, ${item.id}, ${loc.id}) as q`)[0].q);
  const held = async () => n((await getReservedQty(co.id, [item.id])).find((r) => r.location_id === loc.id)?.reserved_qty);
  const entry = (ids) => sql`
    select a.code, sum(jl.base_amount)::float as v, min(je.entry_date)::text as day from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
      join account a on a.id = jl.account_id join document d on d.journal_entry_id = je.id where d.id = any(${ids}) group by a.code having abs(sum(jl.base_amount)) > 0.001 order by a.code`;
  const sentBy = async (id) => (await sql`select id from document where source_document_id = ${id} and doc_type = 'DELIVERY' order by created_at`).map((r) => r.id);
  const give = (code, over = {}) => postFreeGoods({ companyId: co.id, partnerId: cust.id, recipient: null, focReasonId: why[code].id, locationId: loc.id, docDate: D, toDeliver: false, lines: [{ itemId: item.id, qty: 7 }], ...over });
  const look = (code, qty) => sql.begin((tx) => costOfGoing(tx, { companyId: co.id, locationId: loc.id, focReasonId: why[code].id, lines: [{ itemId: item.id, qty }] }));

  console.log("\n  Accounts\n");
  for (const [code, account] of [["SAMPLE", "6210"], ["PROMOTION", "6230"], ["REWARD", "5110"], ["EVENT", "6250"], ["DONATION", "6332"], ["STAFF", "6319"], ["OFFICE", "6331"], ["DAMAGED", "5920"]])
    check(`${code} charges ${account}`, why[code]?.account === account, why[code]?.account);

  console.log("\n  They take it now\n");
  const preview = await look("SAMPLE", 7);
  const sample = await give("SAMPLE");
  const s = await entry(await sentBy(sample.id));
  check("a sample of 7 is 7,000 of expense, from inventory", s.length === 2 && s.some((r) => r.code === "6210" && r.v === 7000), JSON.stringify(s));
  check("the panel said the same", preview.total === 7000 && preview.debit.code === "6210" && s.some((r) => r.code === preview.credit[0].code && r.v === -preview.credit[0].amount));
  check("the goods left", (await onHand()) === 193);
  check("nothing is owed and nothing is sold", !(await sql`select 1 from v_open_item where partner_id = ${cust.id}`).length
    && !(await sql`select 1 from journal_line jl join account a on a.id = jl.account_id where a.account_type = 'REVENUE' or a.code like '12%'`).length);
  check("it does not wait for an invoice", !(await sql`select 1 from v_unbilled_delivery where document_id = any(${await sentBy(sample.id)})`).length);
  const event = await give("EVENT", { partnerId: null, recipient: "Thingyan stall", lines: [{ itemId: item.id, qty: 2, uomId: box.id }] });
  check("two boxes at a festival are 20,000 of events", (await entry(await sentBy(event.id))).some((r) => r.code === "6250" && r.v === 20000));
  const gift = await give("DONATION", { partnerId: null, recipient: "Primary school" });
  check("a donation needs no customer", (await entry(await sentBy(gift.id))).some((r) => r.code === "6332" && r.v === 7000));

  console.log("\n  A driver takes it\n");
  const at = await onHand();
  const later = await give("PROMOTION", { toDeliver: true, docDate: "2026-11-30", shipTo: "No. 8, 30th Street" });
  check("saved: still in stock, reserved, nothing charged", (await onHand()) === at && (await held()) === 7 && (await sentBy(later.id)).length === 0
    && !(await sql`select 1 from document where id = ${later.id} and journal_entry_id is not null`).length);
  const short = await app.begin((tx) => reservedProblem(tx, co.id, loc.id, [{ itemId: item.id, qty: at - 3 }]));
  check("nobody else may take those", !!short, short ?? "");
  const out = await app.begin((tx) => sendGoods(tx, { companyId: co.id, invoiceId: later.id, docDate: "2026-12-02", by: { pickup: true } }));
  const sent = await sentBy(later.id), e = await entry(sent);
  check("sent two days later: charged in December, not November", !!out && e.some((r) => r.code === "6230" && r.v === 7000 && r.day === "2026-12-02"), JSON.stringify(e));
  check("and no longer reserved", (await held()) === 0 && (await onHand()) === at - 7);
  check("the paper has the address", (await sql`select ship_to from document where id = ${sent[0]}`)[0].ship_to === "No. 8, 30th Street");
  const blocked = await refused(() => voidDocument({ documentId: later.id, reason: "test" }));
  check("a gift on the road is not voided under the driver", !!blocked, blocked ?? "");

  console.log("\n  Undone\n");
  const [line] = await sql`select id from document_line where document_id = ${sent[0]}`;
  await postSalesReturn({ companyId: co.id, partnerId: cust.id, locationId: loc.id, docDate: "2026-12-03", sourceDocumentId: sent[0], lines: [{ itemId: item.id, qty: 2, unitPrice: 0, sourceLineId: line.id, focReasonId: why.PROMOTION.id }] });
  const back = await sql`select a.code, sum(jl.base_amount)::float as v from journal_line jl join account a on a.id = jl.account_id where a.code in ('6230', '5110') group by a.code`;
  check("two brought back come off the gift's own account", back.length === 1 && back[0].code === "6230" && back[0].v === 5000, JSON.stringify(back));
  const before = await onHand();
  await voidDocument({ documentId: sample.id, reason: "test", goodsBack: true });
  check("voiding a sample puts the goods back and the cost to 0", (await onHand()) === before + 7
    && !(await sql`select 1 from journal_line jl join account a on a.id = jl.account_id where a.code = '6210' having abs(coalesce(sum(jl.base_amount), 0)) > 0.001`).length);

  console.log("\n  Taken out\n");
  for (const [code, account] of [["OFFICE", "6331"], ["STAFF", "6319"], ["DONATION", "6332"], ["DAMAGED", "5920"]]) {
    const say = await look(code, 10), was = await onHand();
    const r = await postStockAdjustment({ companyId: co.id, locationId: loc.id, docDate: D, memo: "note", focReasonId: why[code].id, recipient: "Ma Su", lines: [{ itemId: item.id, qty: -1, uomId: box.id }] });
    const j = await entry([r.id]), got = j.find((x) => x.code === account);
    check(`one box for ${code} posts what the panel said, at cost, to ${account}`, (await onHand()) === was - 10 && got?.v === say.total && got.v > 0 && say.debit.code === account, `${got?.v} = ${say.total}`);
  }

  console.log("\n  Refused\n");
  const all = await onHand();
  check("more than there is", !!(await refused(() => give("SAMPLE", { lines: [{ itemId: item.id, qty: all + 1 }] }))) && (await onHand()) === all);
  check("a supplier's reason", !!(await refused(async () => {
    const [p] = await sql`select id from foc_reason where company_id = ${co.id} and applies_to = 'PURCHASE' limit 1`;
    if (!p) throw new Error("none"); await give("SAMPLE", { focReasonId: p.id }); })));
  check("nobody named", !!(await refused(() => give("EVENT", { partnerId: null, recipient: " " }))));

  console.log("\n  A sales invoice that bills only the transport\n");
  {
    const X = await import("../lib/posting.ts");
    const { earnedSales } = await import("../lib/earned-sales.ts");
    const { sql: db } = await import("../lib/db.ts");
    await X.postGoodsReceipt({ companyId: co.id, partnerId: supp.id, locationId: loc.id, docDate: D, lines: [{ itemId: item.id, qty: 20, unitCost: 1000 }] });
    const bill = (over = {}) => X.postSalesInvoice({ companyId: co.id, partnerId: cust.id, locationId: loc.id, docDate: D, dueDate: D, paymentType: "CREDIT", allowOverCreditLimit: true, creditOverrideReason: "test",
      issueStock: true, deliveryFee: 2000, lines: [{ itemId: item.id, qty: 2, unitPrice: 0, focReasonId: why.SAMPLE.id }], ...over });
    const acct = async (ids, code) => n((await entry(ids)).find((r) => r.code === code)?.v);
    const costIn = async (id) => n((await db`select sum(e.cost) as v from ${earnedSales(co.id, db`${D}::date`, db`${D}::date`)} e where e.invoice_id = ${id}`)[0].v);
    const g1 = await bill();
    check("taken now: the sample's cost is a sample, not cost of sales", await acct([g1.id], "6210") > 0 && await acct([g1.id], "5110") === 0, JSON.stringify(await entry([g1.id])));
    check("and no sales report counts it", await costIn(g1.id) === 0, await costIn(g1.id));
    const g2 = await bill({ issueStock: false, toDeliver: true });
    const sentLine = (await sql`select id from document_line where document_id = ${g2.id}`)[0].id;
    const go = await X.postDelivery({ companyId: co.id, partnerId: cust.id, locationId: loc.id, docDate: D, sourceDocumentId: g2.id, lines: [{ itemId: item.id, qty: 2, focReasonId: why.SAMPLE.id, sourceLineId: sentLine }] });
    check("sent later: the same", await acct([g2.id, go.id], "6210") > 0 && await acct([g2.id, go.id], "5110") === 0, JSON.stringify(await entry([g2.id, go.id])));
    check("and no sales report counts it either", await costIn(g2.id) === 0 && await costIn(go.id) === 0);
    const sold = await bill({ deliveryFee: 0, lines: [{ itemId: item.id, qty: 1, unitPrice: 5000 }, { itemId: item.id, qty: 1, unitPrice: 0, focReasonId: why.SAMPLE.id }] });
    check("free with a sale is still cost of sales", await acct([sold.id], "6210") === 0 && await acct([sold.id], "5110") > 0 && await costIn(sold.id) > 0, JSON.stringify(await entry([sold.id])));
    const { discountReport: told } = await import("../lib/discount-report.ts");
    const cat = (await told(co.id, "sales", "2026-01-01", "2028-01-01", null)).free, of = (id) => cat.filter((f) => f.document_id === id).map((f) => f.category).join();
    check("Discounts & free goods tells them apart", of(g1.id) === "STANDALONE" && of(go.id) === "STANDALONE" && of(sold.id) === "WITH_SALE", [of(g1.id), of(go.id), of(sold.id)].join(" "));
    check("nothing to pay at all is refused, and says where to go", /Give free/.test(await refused(() => bill({ deliveryFee: 0 })) || ""));
    const g3 = await bill();
    const back = await X.postSalesReturn({ companyId: co.id, partnerId: cust.id, locationId: loc.id, docDate: D, sourceDocumentId: g3.id, lines: [{ itemId: item.id, qty: 1, unitPrice: 0, focReasonId: why.SAMPLE.id }] });
    check("one brought back comes off the sample, not cost of sales", await acct([back.id], "6210") < 0 && await acct([back.id], "5110") === 0 && await costIn(back.id) === 0, JSON.stringify(await entry([back.id])));
    for (const id of [g1.id, go.id, g2.id, sold.id]) await voidDocument({ documentId: id, reason: "test", goodsBack: true });
    const all = (await sql`select id from document where id = any(${[g1.id, go.id, g2.id, sold.id]}) or reverses_document_id = any(${[g1.id, go.id, g2.id, sold.id]})`).map((r) => r.id);
    check("voided, nothing is left of any of them", (await entry(all)).length === 0, JSON.stringify(await entry(all)));
  }

  console.log("\n  History\n");
  // The next invoice after the sample: money only for someone who may see sales, and only their own branches' sales.
  const P = await import("../lib/posting.ts");
  const [home] = await sql`select location_id as id from document where id = ${sample.id}`;
  const [other] = await sql`select id from location where company_id = ${co.id} and id <> ${home.id} and is_stock_location and not is_quarantine and not is_transit order by code limit 1`;
  const sellAt = async (locationId, unitPrice) => {
    await P.postGoodsReceipt({ companyId: co.id, partnerId: supp.id, locationId, docDate: "2026-12-20", lines: [{ itemId: item.id, qty: 1, unitCost: 1000 }] });
    await P.postSaleWithDelivery({ companyId: co.id, partnerId: cust.id, locationId, docDate: "2026-12-20", dueDate: "2026-12-20", paymentType: "CREDIT",
      allowOverCreditLimit: true, creditOverrideReason: "test", lines: [{ itemId: item.id, qty: 1, unitPrice }] });
  };
  await sellAt(home.id, 5500); await sellAt(other.id, 7700);
  const after = async (locs, may) => (await givenFree(co.id, locs, may)).rows.find((r) => r.id === sample.id)?.after;
  const full = await after(null, true), blind = await after(null, false), own = await after([home.id], true);
  check("what they bought after is shown to someone who may see sales", full?.total >= 13200 && full.amount > 0, JSON.stringify(full));
  check("a stock keeper sees the day, not the money", !!blind?.date && blind.amount === null && blind.total === null, JSON.stringify(blind));
  check("another branch's sale is not told to someone who sees only this one", full.total - (own?.total ?? 0) === 7700, JSON.stringify(own));
  const past = await givenFree(co.id, null, true), took = await takenOut(co.id, null);
  const row = (id) => past.rows.find((r) => r.id === id);
  const { discountReport } = await import("../lib/discount-report.ts");
  const told = (await discountReport(co.id, "sales", "2026-01-01", "2027-01-01", null)).free;
  check("Discounts & free goods calls it a giveaway, not part of a sale", told.length > 0 && told.every((f) => f.category === "STANDALONE"), told.map((f) => `${f.doc_no} ${f.category}`).join(", "));
  check("each gift is listed with what it really cost", row(event.id).cost === 20000 && row(event.id).kind === "PUBLIC" && row(later.id).cost === 5000 && row(sample.id).state === "VOID", JSON.stringify([row(event.id).cost, row(later.id).cost, row(sample.id).state]));
  check("each thing taken out too", took.length === 4 && took.every((r) => r.cost > 0 && r.detail === "Ma Su · note"), took.map((r) => `${r.why} ${r.cost}`).join(", "));

  console.log("");
  check("trial balance still nets to zero", Math.abs(n((await sql`select coalesce(sum(balance), 0) as v from v_trial_balance`)[0].v)) < 0.0001);
  check("no unbalanced entries", !(await sql`select 1 from v_check_unbalanced_entries`).length);
  check("inventory still reconciles to the stock ledger", !(await sql`select 1 from v_check_inventory_reconciliation`).length);
  console.log(failures === 0 ? "\n  all give free tests pass\n" : `\n  ${failures} failed\n`);
} catch (err) {
  console.error(`\n  error: ${err.stack}\n`); failures++;
} finally {
  await unitsBack?.();
  await releaseTestLock(sql);
  await Promise.all([sql.end({ timeout: 5 }), app.end({ timeout: 5 })]);
}
process.exit(failures === 0 ? 0 : 1);
