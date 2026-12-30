// Invoiced goods going out, through the buttons a person presses: Send, then Received (0300).
//
//   ALLOW_DESTRUCTIVE_TESTS=1 ./node_modules/.bin/tsx scripts/test-deliver-against-invoice.mjs
//
// What each step does to the ledger is test-sale-on-receipt's; two people
// pressing at once is test-delivery-races'. Here: the invoice, the order it
// bills and the shelf agree at every step, more than is there never goes, and
// the old way in (a delivery typed against an invoice) stays shut.

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.env.DATABASE_URL && existsSync(join(root, ".env"))) {
  for (const line of readFileSync(join(root, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
    if (m) { process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, ""); break; }
  }
}
const url = process.env.DATABASE_URL;
const sql = postgres(url, { ssl: url.includes("localhost") ? false : "require",
  prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });

let bad = 0;
const check = (label, ok, detail = "") => {
  if (!ok) bad++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`);
};
const n = (v) => Number(v ?? 0);
const refused = async (fn) => {
  try { await fn(); return null; } catch (e) { return e.message; }
};

try {
  const [co] = await sql`select id, name from company order by created_at limit 1`;
  const disposable = /—\s*DEV\b|\bDEV\b/i.test(String(co.name));
  const optedIn = process.env.ALLOW_DESTRUCTIVE_TESTS === "1";
  if (!disposable || !optedIn) {
    throw new Error(
      `This suite empties the transaction tables of whatever it runs against. `
      + (!disposable
        ? `"${co.name}" does not look like a disposable development database — `
          + `point .env at one. `
        : `"${co.name}" looks disposable. `)
      + (!optedIn ? `Set ALLOW_DESTRUCTIVE_TESTS=1 to say you mean it.` : ``));
  }
  await takeTestLock(sql, "test-deliver-against-invoice.mjs");

  const P = await import("../lib/posting.ts");
  const Q = await import("../lib/queries.ts");
  const A = await import("../lib/actions.ts");
  const { sendGoodsAction, receivedAction } = await import("../lib/cod-actions.ts");
  const { invoiceParcels } = await import("../lib/cod.ts");
  const { linesToSend } = await import("../lib/send-goods.ts");

  const [loc] = await sql`select id, code from location
     where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active order by code limit 1`;
  const [item] = await sql`select id, code from item
     where company_id = ${co.id} and is_stocked and not tracks_serial and is_active
       -- A product with variants is a name for a group and cannot be
       -- sold or received; fn_document_line_not_parent refuses it.
       and not exists (select 1 from item c where c.parent_item_id = item.id)
     -- A plain item first. These suites test ordering and fulfilment,
     -- not batch tracking, and a tracked item makes every receipt
     -- demand a lot number the suite has no reason to care about.
     order by tracks_batch, code limit 1`;
  const [supp] = await sql`select id from business_partner
     where company_id = ${co.id} and is_supplier order by code limit 1`;
  const [cust] = await sql`select id from business_partner
     where company_id = ${co.id} and is_customer order by code limit 1`;
  console.log(`\n  ${co.name}`);

  const wipe = () => resetTransactions(sql);
  const today = new Date().toISOString().slice(0, 10);
  const base = { companyId: co.id, locationId: loc.id, docDate: today };

  /** What an action answered. Refreshing a page has no page to refresh here, and it comes after the posting. */
  const press = async (action, fields) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ idempotency_key: crypto.randomUUID(), doc_date: today, ...fields })) fd.set(k, typeof v === "string" ? v : JSON.stringify(v));
    const error = await action(null, fd).then((r) => r?.error ?? null, (e) => String(e?.message ?? e));
    return error && /static generation store missing/.test(error) ? null : error;
  };
  let [driver] = await sql`select id from driver where company_id = ${co.id} and is_active limit 1`;
  if (!driver) [driver] = await sql`insert into driver (company_id, code, name) values (${co.id}, 'DAI', 'Test driver') returning id`;
  const send = (inv, lines, more = {}) => press(sendGoodsAction, { invoice_id: inv.id, collector: `D:${driver.id}`, lines, ...more });
  const parcelOf = async (inv) => (await invoiceParcels(inv.id)).at(-1);
  const receive = async (inv, more = {}) => {
    const p = await parcelOf(inv);
    return press(receivedAction, { parcel_id: p.id, lines: p.lines.map((l) => ({ lineId: l.lineId, qty: l.qty, serials: l.serials })), ...more });
  };
  const left = async (inv) => (await linesToSend(co.id, inv.id)).reduce((t, l) => t + n(l.qty), 0);
  const parcels = async () => n((await sql`select count(*)::int c from document where company_id = ${co.id} and doc_type = 'STOCK_TRANSFER' and status = 'POSTED'`)[0].c);
  const shelf = async () => n((await sql`select fn_qty_on_hand(${co.id}, ${item.id}, ${loc.id}) as q`)[0].q);

  const orderState = async (orderId) => {
    const [r] = await sql`
      select coalesce(sum(ordered), 0)::float o, coalesce(sum(fulfilled), 0)::float f,
             coalesce(sum(outstanding), 0)::float out
        from v_order_outstanding where company_id = ${co.id} and order_id = ${orderId}`;
    return { ordered: n(r.o), fulfilled: n(r.f), remaining: n(r.out) };
  };

  /** Stock on the shelf, an order, and an invoice raised from it to deliver later. */
  const setup = async ({ stock = 100, ordered = 50, invoiced = 50 } = {}) => {
    await wipe();
    await sql`update number_series set next_value = 1`;
    if (stock > 0) {
      await P.postGoodsReceipt({ ...base, partnerId: supp.id,
        lines: [{ itemId: item.id, qty: stock, unitCost: 400 }] });
    }
    const so = await P.postSalesOrder({ ...base, partnerId: cust.id, dueDate: today,
      lines: [{ itemId: item.id, qty: ordered, unitPrice: 900 }] });
    const [ol] = await sql`select id from document_line where document_id = ${so.id}`;
    const inv = await P.postSalesInvoice({ ...base, partnerId: cust.id, dueDate: today,
      toDeliver: true,
      lines: [{ itemId: item.id, qty: invoiced, unitPrice: 900, sourceLineId: ol.id }] });
    const [il] = await sql`select id from document_line where document_id = ${inv.id}`;
    return { so, ol, inv, invLineId: il.id };
  };

  console.log("\n  a sales invoice remembers which order it bills\n");
  {
    const { so, ol, inv, invLineId } = await setup();
    const [stored] = await sql`select source_line_id from document_line where id = ${invLineId}`;
    check("the invoice line names the order line", stored.source_line_id === ol.id);
    const rel = await Q.getRelatedDocuments(inv.id);
    check("  and Related documents shows the order", rel.source.some((g) => g.docs?.some((d) => d.docNo === so.docNo)));
  }

  console.log("\n  20 of the 50 go out\n");
  {
    const { so, inv, invLineId } = await setup();
    const sent = await send(inv, [{ lineId: invLineId, qty: 20 }]);
    check("Send posts it", sent === null, String(sent));
    check("  20 left the shelf", (await shelf()) === 80, `${await shelf()}`);
    check("  30 still to send", (await left(inv)) === 30, `${await left(inv)}`);
    const got = await receive(inv);
    check("Received posts it", got === null, String(got));
    const st = await orderState(so.id);
    check("  the order is 20 of 50", st.fulfilled === 20 && st.remaining === 30, `${st.fulfilled}/${st.remaining}`);
    check("  the shelf did not move again", (await shelf()) === 80, `${await shelf()}`);
    check("  still 30 to send", (await left(inv)) === 30, `${await left(inv)}`);
  }

  console.log("\n  the order moves before the goods do\n");
  {
    const { so, ol, inv, invLineId } = await setup();
    const amended = await P.amendDocument({ companyId: co.id, documentId: so.id, reason: "price was wrong",
      repost: (tx, amendOf) => P.postSalesOrder({ ...base, partnerId: cust.id, dueDate: today, amendOf,
        lines: [{ itemId: item.id, qty: 50, unitPrice: 950, supersedesLineId: ol.id }] }, tx) });
    const went = [await send(inv, [{ lineId: invLineId, qty: 20 }]), await receive(inv)];
    check("goods for a corrected order are sent and received", went.every((e) => e === null), String(went));
    const st = await orderState(amended.replacementId ?? amended.id);
    check("  and count on the version that stands", st.fulfilled === 20 && st.remaining === 30, `${st.fulfilled}/${st.remaining}`);
  }
  {
    const { so, inv, invLineId } = await setup();
    await P.closeOrderRemaining({ companyId: co.id, documentId: so.id, reason: "customer cancelled the remainder" });
    const no = await send(inv, [{ lineId: invLineId, qty: 20 }]);
    check("goods for a closed order do not leave", !!no && /Reopen/i.test(no), String(no));
    check("  nothing left the shelf", (await shelf()) === 100, `${await shelf()}`);
  }
  {
    const { so, inv, invLineId } = await setup();
    await send(inv, [{ lineId: invLineId, qty: 20 }]);
    await P.closeOrderRemaining({ companyId: co.id, documentId: so.id, reason: "closed with a truck out" });
    const no = await receive(inv);
    check("closed while they are on the truck: Received says to reopen it", !!no && /Reopen/i.test(no), String(no));
    await P.reopenOrder({ companyId: co.id, documentId: so.id, reason: "the goods arrived" });
    const got = await receive(inv);
    check("  and then it posts", got === null && (await orderState(so.id)).fulfilled === 20, String(got));
  }

  console.log("\n  more than is there never goes\n");
  {
    // 50 billed with 30 here: an invoice posted before the rule, or stock that went missing since.
    const { inv, invLineId } = await setup({ stock: 30 });
    const all = [{ lineId: invLineId, qty: 50 }];
    const no = await send(inv, all);
    check("50 with 30 on the shelf is refused", no !== null, String(no).slice(0, 110));
    const forced = await send(inv, all, { allow_negative_stock: "true", negative_stock_reason: "not entered yet" });
    check("  and the old confirmation no longer opens it", forced !== null, String(forced).slice(0, 60));
    check("  nothing moved", (await shelf()) === 30 && (await parcels()) === 0, `${await shelf()}/${await parcels()}`);
    const some = await send(inv, [{ lineId: invLineId, qty: 30 }]);
    check("the 30 that are there go", some === null && (await shelf()) === 0 && (await left(inv)) === 20, `${some} ${await shelf()} ${await left(inv)}`);
  }
  {
    const { inv, invLineId } = await setup();
    const typed = { partner_id: cust.id, location_id: loc.id, lines: [{ itemId: item.id, qty: 20, sourceLineId: invLineId }] };
    const named = await press(A.createDelivery, { ...typed, source_document_id: inv.id }), byLine = await press(A.createDelivery, typed);
    check("a delivery typed against an invoice is pointed to Send, named or by its line only", [named, byLine].every((e) => /press Send, then Delivered/.test(String(e))), `${named} / ${byLine}`);
    check("  nothing moved", (await shelf()) === 100, `${await shelf()}`);
  }

  console.log("\n  sent twice, and sent again\n");
  {
    const { so, inv, invLineId } = await setup();
    const line = [{ lineId: invLineId, qty: 30 }], key = { idempotency_key: crypto.randomUUID() };
    const twice = [await send(inv, line, key), await send(inv, line, key)];
    check("the same press sent twice is accepted", twice.every((e) => e === null), String(twice));
    check("  and goes out once", (await parcels()) === 1 && (await shelf()) === 70, `${await parcels()}/${await shelf()}`);
    const more = await send(inv, line);
    check("30 more of the 20 left is refused", /only .*20.* left/.test(String(more)), String(more));
    const got = { idempotency_key: crypto.randomUUID() }, p = await parcelOf(inv), had = { parcel_id: p.id, lines: [{ lineId: invLineId, qty: 30 }], ...got };
    const both = [await press(receivedAction, had), await press(receivedAction, had)];
    check("Received pressed twice counts once", both.every((e) => e === null) && (await orderState(so.id)).fulfilled === 30, `${both} ${(await orderState(so.id)).fulfilled}`);
  }
  {
    const { inv, invLineId } = await setup();
    const line = [{ lineId: invLineId, qty: 30 }];
    const [a, b] = await Promise.all([send(inv, line), send(inv, line)]);
    check("two people sending 30 of 50 at once: one goes", (a === null) !== (b === null) && (await shelf()) === 70, `${a} / ${b}`);
  }

  console.log("\n  free goods keep their own reason\n");
  {
    await setup();
    const reasons = await sql`select id from foc_reason where company_id = ${co.id} order by code limit 2`;
    if (reasons.length < 2) throw new Error("This suite needs two free-goods reasons.");
    const inv = await P.postSalesInvoice({ ...base, partnerId: cust.id, dueDate: today, toDeliver: true, lines: [
      { itemId: item.id, qty: 3, unitPrice: 900 }, { itemId: item.id, qty: 5, unitPrice: 0, focReasonId: reasons[0].id }] });
    const [free] = await sql`select id from document_line where document_id = ${inv.id} and foc_reason_id is not null`;
    const wrong = await refused(() => P.postDelivery({ ...base, partnerId: cust.id, sourceDocumentId: inv.id,
      lines: [{ itemId: item.id, qty: 5, sourceLineId: free.id, focReasonId: reasons[1].id }] }));
    check("a reason the invoice did not give is refused", wrong !== null, String(wrong).slice(0, 70));
    const went = [await send(inv, (await linesToSend(co.id, inv.id)).map((l) => ({ lineId: l.lineId, qty: l.qty }))), await receive(inv)];
    check("sold and free go out together", went.every((e) => e === null) && (await left(inv)) === 0, String(went));
    const [kept] = await sql`select dl.foc_reason_id as r, dl.base_qty::float as qty from document d join document_line dl on dl.document_id = d.id
      where d.source_document_id = ${inv.id} and d.doc_type = 'DELIVERY' and dl.source_line_id = ${free.id}`;
    check("  and the 5 free keep the invoice's reason", kept?.r === reasons[0].id && kept.qty === 5, JSON.stringify(kept));
  }

  // ---- a shortage a transfer made ----------------------------------------
  //
  // A transfer can go short too, and its goods are not gone: they are at the
  // destination, in a FIFO lot built at the provisional cost. Correcting the
  // inventory account without revaluing that lot leaves the two disagreeing,
  // and selling those goods afterwards charges the old figure. Until the lot
  // can be revalued, the receipt refuses rather than posting half a
  // settlement.

  console.log("\n  goods moved short between warehouses\n");
  {
    await wipe();
    await sql`update number_series set next_value = 1`;
    const locs = await sql`select id, code from location
       where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active order by code limit 2`;
    if (locs.length < 2) {
      check("two warehouses are needed for this case", false, "only one configured");
    } else {
      const [from, to] = locs;
      await P.postGoodsReceipt({ companyId: co.id, partnerId: supp.id,
        locationId: from.id, docDate: today,
        lines: [{ itemId: item.id, qty: 5, unitCost: 400 }] });
      await P.postStockTransfer({ companyId: co.id, docDate: today,
        fromLocationId: from.id, toLocationId: to.id,
        allowNegativeStock: true, negativeStockReason: "counted, paperwork pending",
        lines: [{ itemId: item.id, qty: 25 }] });

      const [tr] = await sql`select negative_stock_confirmed, negative_stock_confirmed_at,
                                    negative_stock_reason
        from document where company_id = ${co.id} and doc_type = 'STOCK_TRANSFER'
        order by doc_no desc limit 1`;
      check("the transfer records its confirmation", tr.negative_stock_confirmed === true
        && tr.negative_stock_confirmed_at !== null);
      check("  and the reason it was given",
        tr.negative_stock_reason === "counted, paperwork pending",
        String(tr.negative_stock_reason));

      const [ns] = await sql`select expense_account_id, to_location_id
        from negative_stock where company_id = ${co.id} order by created_at desc limit 1`;
      check("  the shortage knows nothing was expensed", ns.expense_account_id === null);
      check("  and where the goods went", ns.to_location_id === to.id);

      const refusal = await refused(() => P.postGoodsReceipt({ companyId: co.id,
        partnerId: supp.id, locationId: from.id, docDate: today,
        lines: [{ itemId: item.id, qty: 20, unitCost: 700 }] }));
      check("a receipt that would settle it is refused", refusal !== null,
        String(refusal).slice(0, 80));
      check("  naming the destination", !!refusal && refusal.includes(to.code));
      // No workaround is suggested, because reconciling from Negative stock
      // clears the shortage at the source and leaves the destination lot at
      // the old cost — it would silence this refusal rather than answer it.
      check("  and it points nowhere unsafe",
        !!refusal && !/Negative stock|Reconcile/i.test(refusal),
        refusal?.slice(0, 60));
      const receipts = n((await sql`select count(*)::int c from document
        where company_id = ${co.id} and doc_type = 'GOODS_RECEIPT'`)[0].c);
      check("  and nothing was posted — one receipt, not two", receipts === 1, `${receipts}`);

      /**
       * And the other door is shut too. Reconciling from Negative stock would
       * clear the shortage at the provisional figure and leave the
       * destination costed at it, which is how the receipt-side refusal would
       * be got round rather than answered.
       */
      const pending = await sql`select id from negative_stock
        where company_id = ${co.id} and to_location_id = ${to.id}`;
      const before = await sql`select
          (select count(*)::int from document where company_id = ${co.id}) as docs,
          (select count(*)::int from negative_stock_settlement where company_id = ${co.id}) as settled,
          (select coalesce(sum(total_cost), 0)::float from stock_movement
            where company_id = ${co.id}) as stock,
          (select count(*)::int from journal_entry where company_id = ${co.id}) as entries`;
      const stopped = await refused(() => P.reconcileNegativeStock({ companyId: co.id,
        negativeStockIds: pending.map((r) => r.id), docDate: today }));
      check("reconciling it is refused as well", stopped !== null, String(stopped).slice(0, 80));
      check("  saying it is not supported rather than offering a way round",
        !!stopped && /not supported/i.test(stopped));
      const after = await sql`select
          (select count(*)::int from document where company_id = ${co.id}) as docs,
          (select count(*)::int from negative_stock_settlement where company_id = ${co.id}) as settled,
          (select coalesce(sum(total_cost), 0)::float from stock_movement
            where company_id = ${co.id}) as stock,
          (select count(*)::int from journal_entry where company_id = ${co.id}) as entries`;
      check("  and nothing moved: documents, settlements, stock value, journals",
        before[0].docs === after[0].docs && before[0].settled === after[0].settled
        && Math.abs(n(before[0].stock) - n(after[0].stock)) < 0.005
        && before[0].entries === after[0].entries,
        `${before[0].docs}/${before[0].settled}/${n(before[0].stock)}/${before[0].entries}`
        + ` -> ${after[0].docs}/${after[0].settled}/${n(after[0].stock)}/${after[0].entries}`);

      // An ordinary shortage still reconciles, so the guard has not simply
      // closed the feature.
      await P.postDelivery({ companyId: co.id, partnerId: cust.id, locationId: to.id,
        docDate: today, allowNegativeStock: true, negativeStockReason: "count pending",
        lines: [{ itemId: item.id, qty: 40, unitPrice: 900 }] });
      const ordinary = await sql`select id from negative_stock
        where company_id = ${co.id} and to_location_id is null`;
      const went = await refused(() => P.reconcileNegativeStock({ companyId: co.id,
        negativeStockIds: ordinary.map((r) => r.id), docDate: today }));
      check("an ordinary shortage still reconciles", went === null, String(went).slice(0, 70));
    }
  }

  // ---- the legacy exemption, and what may not claim it --------------------
  //
  // Confirmations made before a reason was asked for cannot be given one now
  // without inventing it, so 0067 marks them and the check accepts them for
  // good. NOT VALID alone was not enough: it exempts a row when the
  // constraint is added and checks it again the moment anything updates it,
  // which is how a correction to one of these documents would begin.

  console.log("\n  a confirmation made before anybody was asked why\n");
  {
    await setup({ stock: 30 });
    await P.postDelivery({ ...base, partnerId: cust.id, allowNegativeStock: true, negativeStockReason: "supplier delivery not yet entered",
      lines: [{ itemId: item.id, qty: 50, unitPrice: 900 }] });
    const [d] = await sql`select id, doc_no from document where company_id = ${co.id}
      and doc_type = 'DELIVERY' order by doc_no desc limit 1`;

    // Made legacy the way 0067 does it, with the trigger stood down exactly
    // as the migration's own transaction has it stood down.
    await sql`alter table document disable trigger trg_negative_stock_legacy_is_historic`;
    await sql`update document set negative_stock_reason = null,
                                  negative_stock_reason_legacy = true where id = ${d.id}`;
    await sql`alter table document enable trigger trg_negative_stock_legacy_is_historic`;

    const touched = await refused(() => sql`update document set memo = 'touched'
      where id = ${d.id}`);
    check("a legacy row can still be edited", touched === null, String(touched).slice(0, 60));
    const voidReason = await refused(() => sql`update document
      set void_reason = 'entered in error' where id = ${d.id}`);
    check("  including recording a void reason on it", voidReason === null,
      String(voidReason).slice(0, 60));
    const [still] = await sql`select negative_stock_reason from document where id = ${d.id}`;
    check("  and no reason was invented for it", still.negative_stock_reason === null);

    const v = await sql`select reason_is_legacy from v_negative_stock
      where document_id = ${d.id}`;
    check("  the screen can tell it from a blank answer",
      v.length === 0 || v[0].reason_is_legacy === true,
      v.length ? `legacy=${v[0].reason_is_legacy}` : "(settled, not pending)");

    // And nothing new can claim the mark.
    const [ordinary] = await sql`select id from document where company_id = ${co.id}
      and not negative_stock_confirmed order by doc_no limit 1`;
    const claimed = await refused(() => sql`update document
      set negative_stock_reason_legacy = true where id = ${ordinary.id}`);
    check("  an ordinary document cannot claim it", claimed !== null,
      String(claimed).slice(0, 60));
    const inserted = await refused(() => sql`insert into document
      (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date, status,
       net_total, tax_total, gross_total, negative_stock_reason_legacy)
      select ${co.id}, 'DELIVERY', 'LEGACY-PROBE', fiscal_year_id, ${today}::date,
             ${today}::date, 'DRAFT', 0, 0, 0, true from document limit 1`);
    check("  and a new document cannot be inserted with it", inserted !== null,
      String(inserted).slice(0, 60));
  }
  const [tb] = await sql`select coalesce(sum(balance), 0)::float t from v_trial_balance where company_id = ${co.id}`;
  check("the books balance", Math.abs(n(tb.t)) < 0.005, `${n(tb.t)}`);

  await wipe();
  await sql`update number_series set next_value = 1`;

  console.log(bad === 0
    ? "\n  what leaves the building is what the screen said would\n"
    : `\n  ${bad} FAILED\n`);
  process.exitCode = bad === 0 ? 0 : 1;
} catch (e) {
  console.error("\n  error:", e.message, "\n");
  process.exitCode = 1;
} finally {
  await releaseTestLock(sql);
  await sql.end({ timeout: 5 });
}
