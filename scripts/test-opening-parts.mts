// An opening in two parts, stock and balances, and balances added later (0287).
// Local test DB only; everything runs in one transaction that is rolled back.
//   npx tsx --env-file=.env.test scripts/test-opening-parts.mts
import postgres from "postgres";
import { addToOpeningBatch, postCreditNote, postDebitNote, postOpeningBatch, postStockAdjustment, undoOpeningBatch } from "../lib/posting.ts";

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
    await tx`update opening_batch set status = 'REVERSED', reversed_at = now() where company_id = ${companyId} and status = 'POSTED'`;
    const [a] = await tx`insert into location (company_id, code, name, is_stock_location) values (${companyId}, 'PA', 'Parts A', false) returning id`;
    const [aw] = await tx`insert into location (company_id, parent_id, code, name, is_stock_location) values (${companyId}, ${a.id}, 'PA-WH', 'Parts A WH', true) returning id`;
    const [b] = await tx`insert into location (company_id, code, name, is_stock_location) values (${companyId}, 'PB', 'Parts B', false) returning id`;
    const [bw] = await tx`insert into location (company_id, parent_id, code, name, is_stock_location) values (${companyId}, ${b.id}, 'PB-WH', 'Parts B WH', true) returning id`;
    const [item] = await tx`select id from item i where company_id = ${companyId} and is_stocked and not tracks_serial and is_active
                              and not exists (select 1 from item c where c.parent_item_id = i.id) order by code limit 1`;
    const [cust] = await tx`select id from business_partner where company_id = ${companyId} and is_customer and is_active order by code limit 1`;
    const [supp] = await tx`select id from business_partner where company_id = ${companyId} and is_supplier and is_active order by code limit 1`;
    const stock = (loc: string) => [{ itemId: item.id as string, locationId: loc, qty: 2, unitCost: 1000 }];
    const owes = (ref: string, amount: number, loc = a.id as string) => [{ partnerId: cust.id as string, reference: ref, amount, locationId: loc }];
    const owed = (ref: string, amount: number, loc = a.id as string) => [{ partnerId: supp.id as string, reference: ref, amount, locationId: loc }];
    const cutoverDate = "2026-12-01";
    const custOpen = async () => Number((await tx`select coalesce(sum(o.outstanding), 0) as v from v_open_item o join document d on d.id = o.document_id
                                                where o.company_id = ${companyId} and d.partner_id = ${cust.id}
                                                  and d.opening_batch_id in (select id from opening_batch where location_id = ${a.id})`)[0].v);
    const arGl = async () => Number((await tx`select coalesce(sum(jl.base_amount), 0) as v from journal_line jl
                                              join account_determination d on d.account_id = jl.account_id and d.role = 'AR_CONTROL' and d.company_id = jl.company_id
                                              join journal_entry je on je.id = jl.journal_entry_id join document doc on doc.id = je.source_id
                                             where jl.company_id = ${companyId} and doc.opening_batch_id in (select id from opening_batch where location_id = ${a.id})`)[0].v);

    // ---- each part holds only its own lines --------------------------------
    const mixed = await refused(() => postOpeningBatch({ companyId, cutoverDate, branchId: a.id, part: "STOCK", stock: stock(aw.id), receivables: owes("X", 1) }, tx as never));
    check("the stock part refuses customer balances", /holds stock only/.test(mixed), mixed.slice(0, 70));
    const stockIn = await refused(() => postOpeningBatch({ companyId, cutoverDate, branchId: a.id, part: "BALANCES", stock: stock(aw.id) }, tx as never));
    check("the balances part refuses stock", /Stock goes in the stock opening/.test(stockIn), stockIn.slice(0, 70));

    // ---- stock first, balances later, on the same date ---------------------
    await postOpeningBatch({ companyId, cutoverDate, branchId: a.id, part: "STOCK", stock: stock(aw.id) }, tx as never);
    check("the stock part posts alone", true);
    const twice = await refused(() => postOpeningBatch({ companyId, cutoverDate, branchId: a.id, part: "STOCK", stock: stock(aw.id) }, tx as never));
    check("the stock part cannot post twice", /stock opening was already posted/.test(twice), twice.slice(0, 70));
    const whole = await refused(() => postOpeningBatch({ companyId, cutoverDate, branchId: a.id, stock: stock(aw.id) }, tx as never));
    check("an opening of both is refused beside a part", /already posted/.test(whole), whole.slice(0, 70));
    const otherDay = await refused(() => postOpeningBatch({ companyId, cutoverDate: "2026-12-05", branchId: a.id, part: "BALANCES", receivables: owes("INV-1", 50000) }, tx as never));
    check("the balances part must take the stock's start date", /starts 2026-12-01/.test(otherDay), otherDay.slice(0, 80));

    const ar0 = await arGl();
    await postOpeningBatch({ companyId, cutoverDate, branchId: a.id, part: "BALANCES",
      receivables: owes("INV-1", 50000), payables: owed("BILL-1", 30000),
      draft: { cutover: cutoverDate, receivables: [{ key: 1, partnerId: cust.id, reference: "INV-1", amount: "50000" }] } }, tx as never);
    check("the balances part posts beside the stock", true);
    check("the customer's balance is an open item at once", await custOpen() === 50000, String(await custOpen()));
    check("the AR control account moved with it", await arGl() - ar0 === 50000, String(await arGl() - ar0));
    const parts = await tx`select part from opening_batch where company_id = ${companyId} and status = 'POSTED' and location_id = ${a.id} order by part`;
    check("the branch has two posted parts", parts.map((p) => p.part).join() === "BALANCES,STOCK", parts.map((p) => p.part).join());

    // ---- balances added to the posted opening ------------------------------
    const [bal] = await tx`select id from opening_batch where company_id = ${companyId} and status = 'POSTED' and location_id = ${a.id} and part = 'BALANCES'`;
    const added = await addToOpeningBatch({ companyId, branchId: a.id, receivables: owes("INV-2", 20000),
      draftRows: { receivables: [{ key: 1, partnerId: cust.id, reference: "INV-2", amount: "20000" }] } }, tx as never);
    check("a left-out customer balance is added", added.documents.length === 1);
    check("  dated the day before the start", added.docDate === "2026-11-30", added.docDate);
    const [doc] = await tx`select opening_batch_id, to_char(doc_date, 'YYYY-MM-DD') as d from document where id = ${added.documents[0].id}`;
    check("  and part of the balances opening", doc.opening_batch_id === bal.id);
    check("  the customer's balance grows", await custOpen() === 70000, String(await custOpen()));
    check("  and so does the AR control account", await arGl() - ar0 === 70000, String(await arGl() - ar0));
    const [kept] = await tx`select jsonb_array_length(draft->'receivables') as n from opening_batch where id = ${bal.id}`;
    check("  the added row is kept for an undo to bring back", Number(kept.n) === 2, String(kept.n));
    const dupe = await refused(() => addToOpeningBatch({ companyId, branchId: a.id, receivables: owes("INV-1", 1) }, tx as never));
    check("an invoice already in the opening is refused", /already in the opening/.test(dupe), dupe.slice(0, 70));
    const elsewhere = await refused(() => addToOpeningBatch({ companyId, branchId: a.id, receivables: owes("INV-9", 1, b.id as string) }, tx as never));
    check("a balance of another branch is refused", /another branch/.test(elsewhere), elsewhere.slice(0, 70));
    const stranger = await refused(() => addToOpeningBatch({ companyId, branchId: a.id,
      receivables: owes("INV-9", 1).map((l) => ({ ...l, partnerId: crypto.randomUUID() })) }, tx as never));
    check("a customer from outside the company is refused", /not in this company/.test(stranger), stranger.slice(0, 70));
    const none = await refused(() => addToOpeningBatch({ companyId, branchId: b.id, receivables: owes("INV-9", 1, b.id as string) }, tx as never));
    check("nothing is added where no balances opening is posted", /no posted balances opening/.test(none), none.slice(0, 70));

    // Branch B: stock-only opening still refuses additions.
    await postOpeningBatch({ companyId, cutoverDate: "2026-12-10", branchId: b.id, part: "STOCK", stock: stock(bw.id) }, tx as never);
    const stockOnly = await refused(() => addToOpeningBatch({ companyId, branchId: b.id, receivables: owes("INV-9", 1, b.id as string) }, tx as never));
    check("a stock opening takes no added balances", /no posted balances opening/.test(stockOnly), stockOnly.slice(0, 70));

    // ---- undo one part, the other stays ------------------------------------
    await undoOpeningBatch({ companyId, reason: "test", branchId: a.id, part: "BALANCES" }, tx as never);
    const left = await tx`select part from opening_batch where company_id = ${companyId} and status = 'POSTED' and location_id = ${a.id}`;
    check("undoing the balances leaves the stock standing", left.map((p) => p.part).join() === "STOCK", left.map((p) => p.part).join());
    const [voided] = await tx`select count(*) filter (where status = 'REVERSED')::int as r, count(*)::int as n from document where opening_batch_id = ${bal.id}`;
    check("  the added balance is voided with it", voided.r === voided.n && voided.n === 3, `${voided.r}/${voided.n}`);
    check("  the customer owes nothing from the opening", await custOpen() === 0, String(await custOpen()));
    const [stockLeft] = await tx`select coalesce(sum(qty), 0) as q from stock_movement where location_id = ${aw.id}`;
    check("  the stock is still on the shelf", Number(stockLeft.q) === 2, String(stockLeft.q));

    // Balances first this time; the stock then takes their date.
    await undoOpeningBatch({ companyId, reason: "test", branchId: a.id, part: "STOCK" }, tx as never);
    await postOpeningBatch({ companyId, cutoverDate: "2026-12-03", branchId: a.id, part: "BALANCES", receivables: owes("INV-3", 1000) }, tx as never);
    const late = await refused(() => postOpeningBatch({ companyId, cutoverDate, branchId: a.id, part: "STOCK", stock: stock(aw.id) }, tx as never));
    check("balances first: the stock must take their date", /balances opening starts 2026-12-03/.test(late), late.slice(0, 80));
    await postOpeningBatch({ companyId, cutoverDate: "2026-12-03", branchId: a.id, part: "STOCK", stock: stock(aw.id) }, tx as never);
    check("  and posts on it", true);

    // An opening of both, as before 0287, still works and stands for both parts.
    const [c] = await tx`insert into location (company_id, code, name, is_stock_location) values (${companyId}, 'PC', 'Parts C', false) returning id`;
    const [cw] = await tx`insert into location (company_id, parent_id, code, name, is_stock_location) values (${companyId}, ${c.id}, 'PC-WH', 'Parts C WH', true) returning id`;
    await postOpeningBatch({ companyId, cutoverDate, branchId: c.id, stock: stock(cw.id), receivables: owes("INV-C", 500, c.id as string),
      payables: owed("BILL-C", 400, c.id as string) }, tx as never);
    // A wrong opening figure corrected by a note: against Opening Balance Equity, not this period's returns.
    const opened = async (t: string) => (await tx`select d.id from document d join opening_batch b on b.id = d.opening_batch_id
      where b.location_id = ${c.id} and d.doc_type = ${t} and d.status = 'POSTED'`)[0].id as string;
    const lines = async (docId: string) => tx`select coalesce(s.role, d.role, 'other') as role, sum(jl.base_amount)::float as v
      from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
      left join system_account s on s.account_id = jl.account_id and s.company_id = jl.company_id
      left join account_determination d on d.account_id = jl.account_id and d.company_id = jl.company_id and d.item_group_id is null
      where je.source_id = ${docId} group by 1 order by 1`;
    const cn = await postCreditNote({ companyId, partnerId: cust.id, docDate: "2026-12-02", sourceDocumentId: await opened("SALES_INVOICE"),
      amount: 100, category: "BILLING_ERROR", reason: "opening was 400" }, tx as never) as { id?: string; documentId?: string };
    const cnLines = await lines((cn.id ?? cn.documentId) as string);
    check("a credit note on an opening receivable goes against Opening Balance Equity",
      cnLines.some((l) => l.role === "OPENING_BALANCE_EQUITY" && l.v === 100) && !cnLines.some((l) => l.role === "SALES_RETURN"), JSON.stringify(cnLines));
    const dn = await postDebitNote({ companyId, partnerId: supp.id, docDate: "2026-12-02", sourceDocumentId: await opened("PURCHASE_INVOICE"),
      amount: 150, category: "BILLING_ERROR", reason: "opening was 250" }, tx as never) as { id?: string; documentId?: string };
    const dnLines = await lines((dn.id ?? dn.documentId) as string);
    check("a debit note on an opening payable goes against Opening Balance Equity",
      dnLines.some((l) => l.role === "OPENING_BALANCE_EQUITY" && l.v === -150) && !dnLines.some((l) => l.role === "PURCHASE_RETURN"), JSON.stringify(dnLines));
    const partAfterAll = await refused(() => postOpeningBatch({ companyId, cutoverDate, branchId: c.id, part: "BALANCES", receivables: owes("INV-D", 5, c.id as string) }, tx as never));
    check("an opening of both blocks a second part", /already posted/.test(partAfterAll), partAfterAll.slice(0, 70));
    const toAll = await addToOpeningBatch({ companyId, branchId: c.id, receivables: owes("INV-E", 700, c.id as string) }, tx as never);
    check("balances can be added to an opening of both", toAll.documents.length === 1);

    // A wrong opening count, put right later: against Opening Balance Equity, not profit.
    const adjust = (loc: string, qty: number, extra = {}) => postStockAdjustment({ companyId, locationId: loc, docDate: "2026-12-02",
      openingCount: true, lines: [{ itemId: item.id as string, qty, unitCost: 1000 }], ...extra }, tx as never) as Promise<{ id: string }>;
    const lessLines = await lines((await adjust(cw.id as string, -1)).id);
    check("an opening miscount (one fewer) is charged to Opening Balance Equity",
      lessLines.some((l) => l.role === "OPENING_BALANCE_EQUITY" && l.v === 1000) && !lessLines.some((l) => l.role === "STOCK_ADJUSTMENT"), JSON.stringify(lessLines));
    const moreLines = await lines((await adjust(cw.id as string, 1)).id);
    check("  and one more found credits it back",
      moreLines.some((l) => l.role === "OPENING_BALANCE_EQUITY" && l.v === -1000) && !moreLines.some((l) => l.role === "STOCK_ADJUSTMENT"), JSON.stringify(moreLines));
    const [d] = await tx`insert into location (company_id, code, name, is_stock_location) values (${companyId}, 'PD', 'Parts D', false) returning id`;
    const [dw] = await tx`insert into location (company_id, parent_id, code, name, is_stock_location) values (${companyId}, ${d.id}, 'PD-WH', 'Parts D WH', true) returning id`;
    const noOpening = await refused(() => adjust(dw.id as string, 1));
    check("  refused where the branch has no stock opening", /no posted stock opening/.test(noOpening), noOpening.slice(0, 70));
    const both = await refused(() => adjust(cw.id as string, -1, { writeOff: true }));
    check("  and never together with a write-off", /Opening Balance Equity only/.test(both), both.slice(0, 70));

    // Drafts are kept per part.
    await tx`insert into opening_draft (company_id, location_id, part, draft) values (${companyId}, ${b.id}, 'BALANCES', '{}'::jsonb)`;
    await tx`insert into opening_draft (company_id, location_id, part, draft) values (${companyId}, ${a.id}, 'STOCK', '{}'::jsonb), (${companyId}, ${a.id}, 'BALANCES', '{}'::jsonb)`;
    check("a branch keeps a draft for each part", true);
    throw new Rollback();
  });
} catch (e) {
  if (!(e instanceof Rollback)) { console.error(e); failed++; }
}
await sql.end();
console.log(failed ? `\n${failed} FAILED` : "\nAll passed.");
process.exit(failed ? 1 : 0);
