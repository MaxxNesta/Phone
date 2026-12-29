// Two people pressing the same delivery button at the same moment: one is kept, the other is told.
//
//   ALLOW_DESTRUCTIVE_TESTS=1 npx tsx scripts/test-delivery-races.mjs

import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";

const { sql } = await import("../lib/db.ts");
await takeTestLock(sql, "test-delivery-races.mjs");
const P = await import("../lib/posting.ts");
const C = await import("../lib/cod.ts");
const S = await import("../lib/send-goods.ts");

let bad = 0;
const check = (label, ok, got) => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : `   (got ${JSON.stringify(got)})`}`); };
/** Runs it twice at once: how many were kept, and what the other was told. */
const both = async (f) => {
  const r = await Promise.allSettled([f(), f()]);
  return { kept: r.filter((x) => x.status === "fulfilled").length, told: r.filter((x) => x.status === "rejected").map((x) => String(x.reason.message ?? x.reason)).join() };
};

try {
  const [co] = await sql`select id, name from company order by created_at limit 1`;
  if (!/\bDEV\b/i.test(String(co.name)) || process.env.ALLOW_DESTRUCTIVE_TESTS !== "1")
    throw new Error(`This suite empties the transaction tables. "${co.name}" must be a DEV database and ALLOW_DESTRUCTIVE_TESTS=1 set.`);
  await resetTransactions(sql);
  const one = async (q) => (await q)[0];
  const wh = await one(sql`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit
                             and is_active and parent_id is not null order by code limit 1`);
  const [grp] = await sql`select id from item_group where company_id = ${co.id} limit 1`;
  const [uom] = await sql`select id from uom where company_id = ${co.id} and code = 'PCS'`;
  const tag = String(Date.now() % 100000), day = new Date().toISOString().slice(0, 10), companyId = co.id;
  const item = await one(sql`insert into item (company_id, item_group_id, code, serial, name, base_uom_id, is_stocked)
    values (${co.id}, ${grp.id}, ${"RC" + tag}, ${"RC" + tag}, 'Race test', ${uom.id}, true) returning id`);
  const partner = (code, col) => one(sql`insert into business_partner ${sql({ company_id: co.id, code: code + tag, name: code, [col]: true })} returning id`);
  const supplier = await partner("RCS", "is_supplier"), cust = await partner("RCC", "is_customer");
  const driver = await one(sql`insert into driver (company_id, code, name) values (${co.id}, ${"RC" + tag}, 'Race driver') returning id`);
  const till = await one(sql`select id from account where company_id = ${co.id} and is_cash_account and not is_bank_account and is_postable order by code limit 1`);
  const base = { companyId, locationId: wh.id, docDate: day };
  await P.postGoodsReceipt({ ...base, partnerId: supplier.id, lines: [{ itemId: item.id, qty: 100, unitCost: 100 }] });
  const bill = (cod) => P.postSalesInvoice({ ...base, partnerId: cust.id, dueDate: day, toDeliver: true, allowOverCreditLimit: true, creditOverrideReason: "test",
    ...(cod ? { paymentType: "COD", codOnHandover: true } : {}), lines: [{ itemId: item.id, qty: 10, unitPrice: 200 }] });
  const out = async (type, inv) => (await one(sql`select coalesce(sum(l.base_qty), 0)::float as q from document d join document_line l on l.document_id = d.id
    where d.source_document_id = ${inv.id} and d.doc_type = ${type} and d.status = 'POSTED'`)).q;
  const events = async (id, kind) => (await one(sql`select count(*)::int as n from dispatch_event where parcel_id = ${id} and kind = ${kind}`)).n;

  const inv = await bill(false);
  const sent = await both(() => sql.begin((tx) => S.sendGoods(tx, { companyId, invoiceId: inv.id, docDate: day, by: { driverId: driver.id } })));
  check("an invoice sent twice goes out once", sent.kept === 1 && (await out("STOCK_TRANSFER", inv)) === 10, [sent, await out("STOCK_TRANSFER", inv)]);
  const d = await one(sql`select id from document where source_document_id = ${inv.id} and doc_type = 'STOCK_TRANSFER'`);
  await S.tryFailed({ companyId, id: d.id, reason: "Nobody home" });
  const again = await both(() => S.tryAgain({ companyId, id: d.id }));
  check("sent again twice counts one more try", again.kept === 1, again);
  const took = await both(() => sql.begin((tx) => C.confirmReceived(tx, { companyId, parcelId: d.id, docDate: day })));
  check("received pressed twice is sold once", took.kept === 1 && (await events(d.id, "HANDED_OVER")) === 1 && (await out("DELIVERY", inv)) === 10, [took, await out("DELIVERY", inv)]);

  const cod = await bill(true);
  const disp = await both(() => sql.begin((tx) => C.codDispatch(tx, { companyId, invoiceId: cod.id, docDate: day, driverId: driver.id })));
  check("a parcel dispatched twice goes out once", disp.kept === 1 && (await out("STOCK_TRANSFER", cod)) === 10, [disp, await out("STOCK_TRANSFER", cod)]);
  const pc = await one(sql`select id from document where source_document_id = ${cod.id} and doc_type = 'STOCK_TRANSFER'`);
  await S.tryFailed({ companyId, id: pc.id, reason: "Nobody home" });
  const codAgain = await both(() => S.tryAgain({ companyId, id: pc.id }));
  check("a parcel sent again twice counts one more try", codAgain.kept === 1, codAgain);
  const hand = await both(() => sql.begin((tx) => C.confirmHandover(tx, { companyId, parcelId: pc.id, docDate: day, payment: { to: "DRIVER", amount: 2000 } })));
  check("handed over twice bills once", hand.kept === 1 && /already handed over/.test(hand.told), hand);
  const ids = (await C.driversCash(companyId)).find((x) => x.driverId === driver.id).collections.map((c) => c.id);
  const pay = await both(() => C.receiveFromDriver({ companyId, driverId: driver.id, docDate: day, locationId: wh.id, tillAccountId: till.id, counted: 2000, receiptIds: ids }));
  check("the driver's cash counted in twice is taken once", pay.kept === 1, pay);

  const back = await bill(true);
  const bp = await sql.begin((tx) => C.codDispatch(tx, { companyId, invoiceId: back.id, docDate: day, driverId: driver.id }));
  const clash = await Promise.allSettled([
    sql.begin((tx) => C.confirmHandover(tx, { companyId, parcelId: bp.id, docDate: day, payment: { to: "DRIVER", amount: 2000 } })),
    sql.begin((tx) => C.refused(tx, { companyId, parcelId: bp.id, reason: "Changed their mind" }))]);
  check("handed over and refused at once: only one is true", clash.filter((r) => r.status === "fulfilled").length === 1, clash.map((r) => r.reason?.message ?? "kept"));

  const tb = await one(sql`select coalesce(sum(balance), 0)::float as v from v_trial_balance where company_id = ${co.id}`);
  check("the trial balance nets to zero", Math.abs(tb.v) < 0.01, tb.v);
} catch (e) {
  bad++; console.error("  error:", e.stack ?? e);
} finally {
  await releaseTestLock(sql);
  await sql.end();
}
console.log(bad ? `\n  ${bad} FAILED\n` : "\n  all passed\n");
process.exitCode = bad ? 1 : 0;
