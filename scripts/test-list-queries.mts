// Lists the database pages, searches and adds up (2026-12-30) say the same as
// asking document by document, item by item, branch by branch.
//
// It COMMITS (the lists read through their own connection), so it runs only
// against a local copy: bash scripts/local-test-db.sh, then
//
//   DATABASE_URL=postgresql://...@localhost:.../copy npx tsx scripts/test-list-queries.mts
const url = process.env.DATABASE_URL ?? "";
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) { console.error("Refusing: this check commits; point DATABASE_URL at a local copy."); process.exit(1); }

const { sql } = await import("../lib/db.ts");
const P = await import("../lib/posting.ts");
const Q = await import("../lib/queries.ts");
const { channelsAt, channelsFor } = await import("../lib/payment-channels.ts");
const { getPartnerLedger } = await import("../lib/partner-ledger.ts");
const { invoiceMoney } = await import("../lib/delivery-board.ts");

let failed = 0;
const check = (what: string, ok: boolean, got?: unknown) => { console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}${ok ? "" : `   (got ${JSON.stringify(got)})`}`); if (!ok) failed++; };
type Row = { id: string };
const one = async (q: Promise<unknown>) => ((await q) as Row[])[0];

const co = (await one(sql`select id from company order by created_at limit 1`)).id, tag = Date.now() % 100000;
const branch = await one(sql`insert into location ${sql({ company_id: co, code: "LQ" + tag, name: "LQ" + tag, is_stock_location: false })} returning id`);
const wh = await one(sql`insert into location ${sql({ company_id: co, code: "LQW" + tag, name: "LQW" + tag, parent_id: branch.id, is_stock_location: true })} returning id`);
const grp = await one(sql`select id from item_group where company_id = ${co} limit 1`), uom = await one(sql`select id from uom where company_id = ${co} limit 1`);
const item = await one(sql`insert into item ${sql({ company_id: co, item_group_id: grp.id, code: "LQ" + tag, serial: "LQ" + tag, name: "List goods", base_uom_id: uom.id, is_stocked: true })} returning id`);
const person = (name: string, more = {}) => one(sql`insert into business_partner ${sql({ company_id: co, code: name + tag, name: `${name} ${tag}`, is_supplier: true, is_customer: true, ...more })} returning id`);
// One customer keeps an account of their own instead of Accounts Receivable.
const own = await one(sql`insert into account (company_id, code, name, account_type, parent_id, is_control)
  select company_id, ${"9" + tag}, 'Own receivable', account_type, parent_id, true from account where id = fn_resolve_account(${co}, 'AR_CONTROL') returning id`);
const [party, special] = [await person("Aye"), await person("Zaw", { ar_control_id: own.id })];
const [{ day, before }] = await sql`select fn_shop_today()::text as day, (fn_shop_today() - 1)::text as before`;

const buy = (unitPrice: number, docDate: string) => P.postPurchaseInvoice({ companyId: co, partnerId: party.id, locationId: wh.id, docDate, lines: [{ itemId: item.id, qty: 50, unitPrice }] } as never) as Promise<Row>;
const sell = (who: Row, qty: number, docDate = day) => P.postSaleWithDelivery({ companyId: co, partnerId: who.id, locationId: wh.id, docDate, dueDate: day, paymentType: "CREDIT", lines: [{ itemId: item.id, qty, unitPrice: 200 }] } as never) as Promise<Row>;
await P.postGoodsReceipt({ companyId: co, partnerId: party.id, locationId: wh.id, docDate: before, lines: [{ itemId: item.id, qty: 90, unitCost: 100 }] } as never);
await buy(120, day); await buy(150, day); await buy(90, before);
const sales: string[] = [];
for (const [who, qty] of [[party, 1], [special, 2], [party, 3], [special, 4], [party, 5]] as [Row, number][]) sales.push((await sell(who, qty, qty < 3 ? before : day)).id);
const gone = await sell(party, 9);
await P.voidDocument({ documentId: gone.id, reason: "test", goodsBack: true });

// All documents: every page together is the plain list, in its order.
const f = { locs: [wh.id], q: "", named: [] as string[], from: null, until: null };
const types = await Q.getDocumentTypes(co, f), all = await Q.getDocuments(co, undefined, undefined, [wh.id]);
const opts = { types: [...new Set(types.map((t) => t.type))], hideComposed: false, sort: "posting_date" as const, desc: true };
const paged: string[] = [];
for (let offset = 0; offset < all.length; offset += 4) paged.push(...(await Q.getDocumentPage(co, { ...f, ...opts, limit: 4, offset })).map((r) => r.id as string));
check("the pages together are the whole list, in order", paged.join() === all.map((r) => r.id).join(), [paged.length, all.length]);
check("the counts by type add up to it", types.reduce((n, t) => n + t.n, 0) === all.length, types);
check("a voided sale and its reversal are in neither", !paged.includes(gone.id) && types.find((t) => t.type === "SALES_INVOICE")?.n === 5, types);
const plain = await Q.getDocumentPage(co, { ...f, ...opts, hideComposed: true, limit: 100, offset: 0 });
check("the deliveries invoices made themselves can be left out", plain.length === all.length - types.filter((t) => t.composed).reduce((n, t) => n + t.n, 0) && plain.every((r) => r.doc_type !== "DELIVERY"), plain.length);
const ranked = await Q.getDocumentPage(co, { ...f, ...opts, sort: "gross_total", limit: 100, offset: 0, unranked: ["DELIVERY"] }), isCost = ranked.map((r) => r.doc_type === "DELIVERY");
check("by amount, totals a person may not see come last and in date order, not by cost", isCost.includes(true) && !isCost.slice(isCost.indexOf(true)).includes(false)
  && ranked.filter((r) => r.doc_type === "DELIVERY").map((r) => r.id).join() === paged.filter((id) => all.find((r) => r.id === id)?.doc_type === "DELIVERY").join(), ranked.map((r) => `${r.doc_type} ${r.gross_total}`));
const found = await Q.getDocumentTypes(co, { ...f, q: `zaw ${tag}` });
check("a search by customer finds their sales only", found.find((t) => t.type === "SALES_INVOICE")?.n === 2 && !found.some((t) => t.type === "PURCHASE_INVOICE"), found);
check("a search by kind finds the kind", (await Q.getDocumentTypes(co, { ...f, q: "purchase inv", named: ["PURCHASE_INVOICE"] })).map((t) => `${t.type} ${t.n}`).join() === "PURCHASE_INVOICE 3");
check("a percent sign is only a character", (await Q.getDocumentTypes(co, { ...f, q: "%" })).length === 0);
check("the dates narrow it", (await Q.getDocumentTypes(co, { ...f, from: day })).find((t) => t.type === "SALES_INVOICE")?.n === 3);

// Read once for a list, the same as asked one by one.
const owed = await Q.owedOn(sales), each = await Promise.all(sales.map((id) => Q.getDocumentOutstanding(id)));
check("what each invoice owes", sales.every((id, i) => (owed.get(id) ?? 0) === each[i] && each[i] === 200 * (i + 1)), [...owed]);
const board = await invoiceMoney(sales);
check("and on the delivery board", sales.every((id, i) => board.get(id)?.owed === each[i] && board.get(id)?.deposit === 0), [...board]);
const goods = (await Q.getItems(co)).find((r) => r.id === item.id);
check("the last purchase price is the latest bill's, not the last one typed", Number(goods?.last_purchase_price) === 150, goods?.last_purchase_price);
check("the last supplier", (await Q.getItemSupply(co)).find((r) => r.item_id === item.id)?.supplier_id === party.id);
check("the invoice list names the branch over the warehouse", (await Q.getInvoiceList(co, "SALES_INVOICE")).filter((r) => sales.includes(r.document_id)).every((r) => r.branch_id === branch.id));
const both = await channelsFor(co, [branch.id, wh.id, branch.id]);
check("payment methods for several places at once", JSON.stringify(both.get(wh.id)) === JSON.stringify(await channelsAt(co, wh.id)) && both.size === 2, [...both.keys()]);

// A customer with an account of their own is read on it.
const ledger = await getPartnerLedger(co, "CUSTOMER", { partnerIds: [party.id, special.id] });
check("the customer ledger, the usual account", ledger.find((g) => g.partnerId === party.id)?.closing === 1800, ledger.map((g) => g.closing));
check("and an account of their own", ledger.find((g) => g.partnerId === special.id)?.closing === 1200, ledger.map((g) => g.closing));

console.log(failed ? `\n${failed} failed` : "\nAll list checks passed");
process.exit(failed ? 1 : 0);
