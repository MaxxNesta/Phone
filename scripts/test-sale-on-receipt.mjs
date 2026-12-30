// A sale is earned when the customer receives the goods, not when the truck leaves (0300).
//
//   A  invoiced in November, received in December: November has no profit
//   B  part received: only that part is sold, the rest stays on the way
//   C  paid first, received after
//   D  the same parcel received twice, or on an impossible day
//   E  refused: back in stock, nothing sold
//   F  the customer's own transport: sold as it leaves
//   G  a gift: charged when it is received
//
// One transaction, always rolled back: safe on a database with real data.
//
//   npx tsx scripts/test-sale-on-receipt.mjs

const { sql } = await import("../lib/db.ts");
const P = await import("../lib/posting.ts");
const C = await import("../lib/cod.ts");
const { sendGoods } = await import("../lib/send-goods.ts");
const { VALUE } = await import("../lib/delivery-history.ts");

let failed = 0;
const check = (what, ok, got) => { console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}${ok ? "" : `   (got ${JSON.stringify(got)})`}`); if (!ok) failed++; };
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.01;
class Rollback extends Error {}

try {
  await sql.begin(async (tx) => {
    const one = async (q) => (await q)[0];
    const companyId = (await one(tx`select id from company order by created_at limit 1`)).id;
    const wh = await one(tx`select id from location where company_id = ${companyId} and is_stock_location and not is_quarantine and not is_transit
                             and is_active and parent_id is not null order by code limit 1`);
    const tag = Date.now() % 100000;
    const [grp] = await tx`select id from item_group where company_id = ${companyId} limit 1`;
    const [uom] = await tx`select id from uom where company_id = ${companyId} limit 1`;
    const item = (code, serial) => one(tx`insert into item (company_id, item_group_id, code, serial, name, base_uom_id, is_stocked, tracks_serial)
      values (${companyId}, ${grp.id}, ${code + tag}, ${code + tag}, ${code}, ${uom.id}, true, ${serial}) returning id`);
    const goods = await item("RCVG", false), phone = await item("RCVP", true);
    const partner = (code, col) => one(tx`insert into business_partner ${tx({ company_id: companyId, code: code + tag, name: code, [col]: true })} returning id`);
    const supplier = await partner("RCVS", "is_supplier"), cust = await partner("RCVC", "is_customer");
    const driver = await one(tx`insert into driver (company_id, code, name) values (${companyId}, ${"RV" + tag}, 'Receipt driver') returning id`);
    const imei = [0, 1, 2].map((i) => `36${String(tag).padStart(5, "0")}${String(i).padStart(8, "0")}`);
    const till = await one(tx`select id from account where company_id = ${companyId} and is_cash_account and not is_bank_account and is_postable order by code limit 1`);
    const NOV = "2026-11-28", SENT = "2026-11-30", GOT = "2026-12-02";
    await P.postGoodsReceipt({ companyId, partnerId: supplier.id, locationId: wh.id, docDate: "2026-11-01",
      lines: [{ itemId: goods.id, qty: 100, unitCost: 1000 }, { itemId: phone.id, qty: 3, unitCost: 1000, serials: imei }] }, tx);

    const role = async (r) => (await one(tx`select account_id as a from system_account where company_id = ${companyId} and role = ${r}`)).a;
    const of = async (r) => (await one(tx`select fn_resolve_account_for_item(${companyId}, ${r}, ${goods.id}) as a`)).a;
    const acct = { way: await role("GOODS_TO_CUSTOMERS"), unearned: await role("BILLED_NOT_DELIVERED"), stock: await of("INVENTORY"), sales: await of("REVENUE"), cogs: await of("COGS"),
                   ar: (await one(tx`select fn_resolve_control_account(${companyId}, 'AR_CONTROL', ${cust.id}) as a`)).a };
    const read = async (to) => Object.fromEntries(await Promise.all(Object.entries(acct).map(async ([k, a]) =>
      [k, (await one(tx`select coalesce(sum(jl.base_amount), 0)::float as v from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
                         where jl.account_id = ${a} and je.entry_date <= ${to}::date`)).v])));
    let from = {};
    const start = async () => { from = { [SENT]: await read(SENT), [GOT]: await read(GOT) }; };
    /** What this case alone has moved, account by account, up to a day. Nil accounts are left out. */
    const moved = async (to = GOT) => { const now = await read(to); return Object.fromEntries(Object.keys(acct).map((k) => [k, Math.round(now[k] - from[to][k])]).filter(([, v]) => v !== 0)); };
    const is = async (what, want, to) => { const got = await moved(to); check(what, JSON.stringify(Object.entries(got).sort()) === JSON.stringify(Object.entries(want).sort()), got); };
    const attempt = (fn) => tx.savepoint(fn).then(() => "posted", (e) => e.message);

    const bill = (itemId, qty) => P.postSalesInvoice({ companyId, partnerId: cust.id, locationId: wh.id, docDate: NOV, dueDate: NOV, paymentType: "CREDIT", toDeliver: true,
      allowOverCreditLimit: true, creditOverrideReason: "test", lines: [{ itemId, qty, unitPrice: 1500 }] }, tx);
    const send = async (inv, by = { driverId: driver.id }, lines) => {
      await sendGoods(tx, { companyId, invoiceId: inv.id, docDate: SENT, by, lines });
      return (await C.invoiceParcels(inv.id, tx)).at(-1);
    };
    const receive = (p, more = {}) => (s) => C.confirmReceived(s, { companyId, parcelId: p.id, docDate: GOT, ...more });
    const onShelf = async () => Number((await one(tx`select fn_qty_on_hand(${companyId}, ${goods.id}, ${wh.id}) as q`)).q);

    console.log("\n  A  invoiced in November, received in December");
    await start();
    const a = await bill(goods.id, 10);
    await is("the invoice alone: owed and unearned, no sale and no cost", { ar: 15000, unearned: -15000 });
    const pa = await send(a);
    await is("the truck leaves: the cost moves to Goods on the Way, still no sale", { ar: 15000, unearned: -15000, stock: -10000, way: 10000 });
    await receive(pa)(tx);
    await is("November still shows no sale and no cost", { ar: 15000, unearned: -15000, stock: -10000, way: 10000 }, SENT);
    await is("December has the sale 15,000 and its cost 10,000", { ar: 15000, sales: -15000, cogs: 10000, stock: -10000 });

    console.log("\n  B  part received");
    await start();
    const b = await bill(goods.id, 10), pb = await send(b);
    await receive(pb, { lines: [{ lineId: pb.lines[0].lineId, qty: 6 }] })(tx);
    await is("6 of 10: sale 9,000, cost 6,000, the other 4 still on the way", { ar: 15000, unearned: -6000, sales: -9000, cogs: 6000, stock: -10000, way: 4000 });
    const rest = await C.parcel(pb.id, tx);
    check("the parcel is still out, with 4", rest.state === "OUT" && rest.part && rest.lines[0].qty === 4, [rest.state, rest.lines]);
    const over = await attempt(receive(pb, { lines: [{ lineId: pb.lines[0].lineId, qty: 5 }] }));
    check("receiving 5 of the 4 left is refused", /no more than that/.test(over), over);
    await receive(pb)(tx);
    await is("the rest received: all of it sold", { ar: 15000, sales: -15000, cogs: 10000, stock: -10000 });
    const b2 = await bill(phone.id, 2), pb2 = await send(b2, undefined, [{ lineId: (await one(tx`select id from document_line where document_id = ${b2.id}`)).id, qty: 2, serials: imei.slice(0, 2) }]);
    const noImei = await attempt(receive(pb2, { lines: [{ lineId: pb2.lines[0].lineId, qty: 1 }] }));
    check("one phone of two needs its IMEI", /IMEI/.test(noImei), noImei);
    await receive(pb2, { lines: [{ lineId: pb2.lines[0].lineId, qty: 1, serials: [imei[1]] }] })(tx);
    check("the IMEI the customer took is the one sold; the other is still on the way",
      JSON.stringify((await C.parcel(pb2.id, tx)).lines[0].serials) === JSON.stringify([imei[0]]), (await C.parcel(pb2.id, tx)).lines[0].serials);

    console.log("\n  C  paid first");
    await start();
    const c = await bill(goods.id, 10);
    await P.postCustomerReceipt({ companyId, partnerId: cust.id, docDate: NOV, cashAccountId: till.id, locationId: wh.id, allocations: [{ invoiceId: c.id, amount: 15000 }] }, tx);
    const pc = await send(c);
    await is("paid in full and on the truck: still not a sale", { unearned: -15000, stock: -10000, way: 10000 });
    await receive(pc)(tx);
    await is("received: the sale and its cost, nothing owed", { sales: -15000, cogs: 10000, stock: -10000 });

    console.log("\n  D  twice, or on an impossible day");
    await start();
    const d = await bill(goods.id, 1), pd = await send(d);
    const early = await attempt(receive(pd, { docDate: NOV })), ahead = await attempt(receive(pd, { docDate: "2099-01-01" }));
    check("not before it left, not after today", /left on/.test(early) && /after today/.test(ahead), [early, ahead]);
    const cod = await attempt((s) => C.confirmHandover(s, { companyId, parcelId: pd.id, docDate: GOT, payment: { to: "DRIVER", amount: 1500 } }));
    check("a parcel on credit is not handed over for cash", cod !== "posted", cod);
    await receive(pd)(tx);
    const again = await attempt(receive(pd));
    check("received twice is refused", /already delivered/.test(again), again);
    await is("and it is sold once", { ar: 1500, sales: -1500, cogs: 1000, stock: -1000 });

    console.log("\n  E  refused at the door");
    await start();
    const e = await bill(goods.id, 5), shelf = await onShelf(), pe = await send(e);
    check("on the truck it is not on the shelf", (await onShelf()) === shelf - 5, await onShelf());
    await C.refused(tx, { companyId, parcelId: pe.id, reason: "Wrong colour" });
    await C.receiveReturn(tx, { companyId, parcelId: pe.id, docDate: GOT, scanned: [], counted: { [pe.lines[0].lineId]: 5 } });
    check("back on the shelf", (await onShelf()) === shelf, await onShelf());
    await is("nothing sold, the invoice still unearned", { ar: 7500, unearned: -7500 });

    console.log("\n  F  the customer's own transport");
    await start();
    const f = await bill(goods.id, 10);
    await send(f, { pickup: true });
    await is("sold as it leaves, in November", { ar: 15000, sales: -15000, cogs: 10000, stock: -10000 }, SENT);
    check("and nothing is left to receive", (await C.invoiceParcels(f.id, tx)).length === 0, 0);

    console.log("\n  G  a gift with our driver");
    await start();
    const [why] = await tx`select id, account_id from foc_reason where company_id = ${companyId} and code = 'SAMPLE'`;
    acct.gift = why.account_id; await start();
    const g = await P.postFreeGoods({ companyId, partnerId: cust.id, focReasonId: why.id, locationId: wh.id, docDate: NOV, toDeliver: true, lines: [{ itemId: goods.id, qty: 3 }] }, tx);
    const pg = await send(g);
    await is("on the truck: no expense yet", { stock: -3000, way: 3000 });
    await receive(pg)(tx);
    await is("received: 3,000 charged to samples, no sale", { stock: -3000, gift: 3000 });

    console.log("\n  H  what Delivery history says a delivery is worth");
    const worth = async (inv) => (await tx`select v.value from document d ${VALUE} join document i on i.id = ${inv.id}
      where d.doc_type = 'DELIVERY' and d.id in (i.source_document_id, (select x.id from document x where x.doc_type = 'DELIVERY' and x.source_document_id = i.id))`).map((r) => r.value);
    const h = await P.postSaleWithDelivery({ companyId, partnerId: cust.id, locationId: wh.id, docDate: NOV, dueDate: NOV, paymentType: "CREDIT", allowOverCreditLimit: true, creditOverrideReason: "test",
      lines: [{ itemId: goods.id, qty: 2, unitPrice: 1500 }, { itemId: goods.id, qty: 1, unitPrice: 1200 }, { itemId: goods.id, qty: 4, unitPrice: 0, focReasonId: why.id }] }, tx);
    const taken = await worth(h), sent = await worth(f);
    check("taken with the sale: 4,200, the free ones nothing", taken.length === 1 && near(taken[0], 4200), taken);
    check("sent later: its invoice's 15,000", sent.length === 1 && near(sent[0], 15000), sent);

    const { reportVsBooks } = await import("./report-vs-books.mjs");
    const off = await reportVsBooks(companyId, cust.id, tx);
    check("the sales reports say what the ledger says, each day's sales and cost", off.length === 0, off);

    const [tb] = await tx`select coalesce(sum(balance), 0)::float as v from v_trial_balance where company_id = ${companyId}`;
    check("the trial balance nets to zero", near(tb.v, 0), tb.v);
    check("stock and the ledger agree, goods on the way included", (await tx`select 1 from v_check_inventory_reconciliation where company_id = ${companyId}`).length === 0, 0);
    throw new Rollback();
  });
} catch (e) {
  if (!(e instanceof Rollback)) { console.error("  error:", e.stack ?? e.message); failed++; }
} finally {
  await sql.end();
}
console.log(failed ? `\n  ${failed} failed\n` : "\n  all passed, rolled back, nothing kept\n");
process.exitCode = failed ? 1 : 0;
