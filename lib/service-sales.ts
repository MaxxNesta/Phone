/**
 * Phone sells parts to Service (0309, owner 2027-01-01): one entry, made by the
 * shop the parts come from, at the price an outside customer pays there. The
 * goods land on Service's shelf with no purchase to write, and what they were
 * sold for is owed until Service pays.
 *
 * One company does not earn from itself, so the ledger keeps goods at cost and
 * the company's sales count a part once, when the customer pays. What each
 * shop earned is said from `branch_total` and `branch_price`.
 */

import type { TransactionSql } from "postgres";
import { sql } from "./db";
import { resolveTenders, type TenderIn } from "./payment-channels";
import { postCashTransfer, postStockTransfer, round4 } from "./posting";
import { priceFacts } from "./price-guard";
import { getReservedQty } from "./queries";
import { reservedProblem } from "./reserved-guard";

type Who = { companyId: string; id: string };
type Db = typeof sql | TransactionSql;
type Tr = (key: string, values?: Record<string, string | number>) => string;

/** A refusal with the page that puts it right. */
export class SaleStop extends Error { constructor(message: string, readonly fix: { label: string; href: string }) { super(message); } }

/** A Service branch and the shop its parts come from (Settings, Branches & warehouses). `toId` and `fromId` are the warehouses. */
export type Pair = { serviceId: string; service: string; toId: string; phoneId: string; phone: string; fromId: string };

/** shortcut: a Service branch with several warehouses gets its parts in the first; ask which when a shop has two. */
export async function servicePairs(companyId: string, db: Db = sql): Promise<Pair[]> {
  return (await db`
    select s.id as "serviceId", s.name as service, w.id as "toId", coalesce(fb.id, f.id) as "phoneId", coalesce(fb.name, f.name) as phone, f.id as "fromId"
      from company c cross join lateral jsonb_each_text(coalesce(c.features -> 'repairs_at', '{}'::jsonb)) k
      join location s on s.id = k.key::uuid and s.company_id = c.id and s.is_active
      join location f on f.id = k.value::uuid and f.company_id = c.id and f.is_active
      left join location fb on fb.id = f.parent_id
      join lateral (select l.id from location l where coalesce(l.parent_id, l.id) = s.id and l.is_stock_location and l.is_active and not l.is_quarantine and not l.is_transit order by l.code limit 1) w on true
     where c.id = ${companyId} and c.features ->> 'repairs' = 'true' and coalesce(f.parent_id, f.id) <> s.id
     order by s.code`) as unknown as Pair[];
}

/** Every sale, return and payment between two branches that still stands. Goods go to Service in a sale; a return, below zero, and a payment go from it. */
const between = (companyId: string) => sql`
  select d.id, d.doc_no, d.doc_type, d.doc_date, d.created_at, d.reference, d.net_total * sign(d.branch_total) as net_total, d.branch_total, d.posted_by_id,
         case when g.sale then coalesce(b.parent_id, b.id) else coalesce(a.parent_id, a.id) end as service, case when g.sale then coalesce(a.parent_id, a.id) else coalesce(b.parent_id, b.id) end as phone
    from document d join location a on a.id = d.location_id join location b on b.id = d.to_location_id
    cross join lateral (select d.doc_type = 'STOCK_TRANSFER' and d.branch_total >= 0 as sale) g
   where d.company_id = ${companyId} and d.branch_total is not null and d.status = 'POSTED'`;

/** What a Service branch still owes the shop for parts. Below zero: it has paid for parts taken back since. */
export async function serviceOwes(companyId: string, p: Pick<Pair, "serviceId" | "phoneId">, db: Db = sql): Promise<number> {
  const [r] = await db`select coalesce(sum(case when x.doc_type = 'STOCK_TRANSFER' then x.branch_total else -x.branch_total end), 0)::float as v from (${between(companyId)}) x where x.service = ${p.serviceId} and x.phone = ${p.phoneId}`;
  return r.v;
}

export type PairShare = { serviceId: string; service: string; phone: string; sold: number; cost: number; unpriced: number; owes: number };
/** For the sales report: what each shop sold to Service in these days and what that cost it (a part with no price was not sold, and is in neither), and what is owed now. `branchId` is either end. */
export async function soldToService(companyId: string, from: string, to: string, branchId?: string | null): Promise<PairShare[]> {
  return (await sql`
    with x as (${between(companyId)}), t as (
      select service, phone, coalesce(sum(branch_total) filter (where mine), 0)::float as sold, coalesce(sum((select sum(l.net_amount) * case when y.branch_total < 0 then -1 else 1 end from document_line l where l.document_id = y.id and l.branch_price is not null)) filter (where mine), 0)::float as cost,
             sum(case when doc_type = 'STOCK_TRANSFER' then branch_total else -branch_total end)::float as owes,
             coalesce(sum((select sum(l.base_qty) from document_line l where l.document_id = y.id and l.branch_price is null)) filter (where mine), 0)::float as unpriced
        from (select x.*, x.doc_type = 'STOCK_TRANSFER' and x.doc_date between ${from}::date and ${to}::date as mine from x) y group by service, phone)
    select t.service as "serviceId", s.name as service, p.name as phone, t.sold, t.cost, t.unpriced, t.owes
      from t join location s on s.id = t.service join location p on p.id = t.phone
     where ${branchId ?? null}::uuid is null or ${branchId ?? null}::uuid in (t.service, t.phone) order by s.code, p.code`) as unknown as PairShare[];
}

/** `amount` is below zero for parts taken back; `left`: some of this sale can still come back. */
export type BookRow = { id: string; no: string; date: string; paid: boolean; left: boolean; what: string; reference: string | null; by: string | null; amount: number; cost: number };
/** Sales, returns and payments, newest first. shortcut: the newest 500 in one read; page it when a shop looks further back than that. */
export async function serviceBook(companyId: string, p: Pick<Pair, "serviceId" | "phoneId">): Promise<BookRow[]> {
  return (await sql`
    select x.id, x.doc_no as no, x.doc_date::text as date, x.doc_type <> 'STOCK_TRANSFER' as paid, x.reference, u.name as by, x.branch_total::float as amount, x.net_total::float as cost,
           x.doc_type = 'STOCK_TRANSFER' and x.branch_total > 0 and x.branch_total > coalesce((select -sum(b.branch_total) from document b where b.source_document_id = x.id and b.branch_total < 0 and b.status = 'POSTED'), 0) as left,
           coalesce((select string_agg(trim_scale(l.base_qty) || ' ' || i.name, ', ' order by l.line_no) from document_line l join item i on i.id = l.item_id where l.document_id = x.id), '') as what
      from (${between(companyId)}) x left join app_user u on u.id = x.posted_by_id
     where x.service = ${p.serviceId} and x.phone = ${p.phoneId} order by x.doc_date desc, x.created_at desc limit 500`) as unknown as BookRow[];
}

export type SalePart = { id: string; code: string; name: string; unit: string; free: number; price: number | null };
/** What the shop can sell to Service: counted goods on its shelf that nobody holds, never a phone sold by its IMEI. */
export async function partsToSell(companyId: string, p: Pair): Promise<SalePart[]> {
  const rows = await sql`
    select i.id, i.code, i.name, u.code as unit,
           s.qty::float as qty
      from (select item_id, sum(qty_on_hand) as qty from v_stock_on_hand where company_id = ${companyId} and location_id = ${p.fromId} group by item_id) s
      join item i on i.id = s.item_id join uom u on u.id = i.base_uom_id left join item_group g on g.id = i.item_group_id
     where s.qty > 0 and i.is_active and i.is_stocked and i.identity = 'NONE' and not coalesce(g.purchase_only, false) order by i.name, i.code`;
  const [facts, kept] = await Promise.all([priceFacts(companyId, rows.map((r) => r.id as string), null, p.fromId), getReservedQty(companyId)]);
  const held = new Map<string, number>();
  for (const k of kept) if (k.location_id === p.fromId) held.set(k.item_id, (held.get(k.item_id) ?? 0) + Number(k.reserved_qty));
  return rows.map((r) => ({ id: r.id, code: r.code, name: r.name, unit: r.unit, free: Math.max(0, round4(r.qty - (held.get(r.id) ?? 0))), price: facts.get(r.id)?.price || null }));
}

export type BackLine = { lineId: string; itemId: string; name: string; unit: string; price: number; /** Sold on it and not taken back yet. */ left: number };
/** What of one sale can still be taken back. */
export async function saleLeft(companyId: string, p: Pair, saleId: string, db: Db = sql): Promise<BackLine[]> {
  return (await db`
    select l.id as "lineId", l.item_id as "itemId", i.name, u.code as unit, l.branch_price::float as price,
           (l.base_qty - coalesce((select sum(bl.base_qty) from document_line bl join document b on b.id = bl.document_id
                                    where bl.source_line_id = l.id and b.source_document_id = d.id and b.branch_total < 0 and b.status = 'POSTED'), 0))::float as left
      from document d join document_line l on l.document_id = d.id join item i on i.id = l.item_id join uom u on u.id = i.base_uom_id
     where d.id = ${saleId} and d.company_id = ${companyId} and d.doc_type = 'STOCK_TRANSFER' and d.status = 'POSTED' and d.branch_total >= 0 and d.location_id = ${p.fromId} and l.branch_price > 0
       and d.to_location_id in (select id from location where coalesce(parent_id, id) = ${p.serviceId}) order by l.line_no`).filter((l) => l.left > 0.00005) as unknown as BackLine[];
}

/** What Service last paid the shop for one of each, or nothing for a part that did not come from there. */
export async function lastBought(companyId: string, toId: string, itemIds: string[], db: Db = sql): Promise<Map<string, number>> {
  const rows = itemIds.length ? await db`
    select distinct on (l.item_id) l.item_id, l.branch_price::float as price from document d join document_line l on l.document_id = d.id
     where d.company_id = ${companyId} and d.branch_total is not null and d.doc_type = 'STOCK_TRANSFER' and d.status = 'POSTED' and d.to_location_id = ${toId} and l.branch_price is not null and l.item_id = any(${itemIds}::uuid[])
     order by l.item_id, d.doc_date desc, d.created_at desc` : [];
  return new Map(rows.map((r) => [r.item_id as string, r.price as number]));
}

const stamp = (tx: TransactionSql, u: Who, id: string, total: number) => tx`update document set branch_total = ${total}, created_by_id = ${u.id}, posted_by_id = ${u.id} where id = ${id}`;

/** The goods go over at cost, straight onto the other shelf, and the document says what they were sold for. */
export async function postBranchSale(tx: TransactionSql, u: Who, s: { fromId: string; toId: string; docDate: string; memo: string; reference?: string | null; lines: { itemId: string; qty: number; price: number | null }[] }) {
  const done = await postStockTransfer({ companyId: u.companyId, fromLocationId: s.fromId, toLocationId: s.toId, docDate: s.docDate, memo: s.memo, reference: s.reference ?? null,
    lines: s.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, branchPrice: l.price })) }, tx) as { id: string; docNo: string };
  await stamp(tx, u, done.id, round4(s.lines.reduce((n, l) => n + l.qty * (l.price ?? 0), 0)));
  return done;
}

/** Parts of one sale go back to the shop's shelf, and come off what is owed at the price they were sold for. */
export async function takePartsBack(tx: TransactionSql, u: Who, p: Pair, saleId: string, docDate: string, given: { lineId: string; qty: number }[]) {
  await notAhead(tx, docDate);
  // Two people taking back the same sale: the second sees what the first took.
  const [sale] = await tx`select doc_no, to_location_id, doc_date::text as date, ${docDate}::date < doc_date as before from document where id = ${saleId} and company_id = ${u.companyId} for update`;
  const left = sale ? await saleLeft(u.companyId, p, saleId, tx) : [], lines = given.filter((g) => g.qty > 0);
  if (!left.length) throw new Error("Nothing on that sale is left to take back. Reload the page.");
  if (sale.before) throw new Error(`${sale.doc_no} was sold on ${sale.date}, so this cannot be before that day.`);
  if (!lines.length) throw new Error("Say how many of at least one part come back.");
  if (new Set(lines.map((l) => l.lineId)).size !== lines.length) throw new Error("The same part is in the list twice. Put it on one line.");
  const back = lines.map((g) => {
    const l = left.find((x) => x.lineId === g.lineId);
    if (!l || g.qty > l.left + 0.00005) throw new Error(l ? `${l.name}: ${l.left} ${l.unit} of ${sale.doc_no} can come back, and ${g.qty} was typed.` : `That part is not on ${sale.doc_no}. Reload the page.`);
    return { ...l, qty: g.qty };
  });
  const held = await reservedProblem(tx, u.companyId, sale.to_location_id, back, { move: true });
  if (held) throw new Error(`At ${p.service}: ${held}`);
  const done = await postStockTransfer({ companyId: u.companyId, fromLocationId: sale.to_location_id, toLocationId: p.fromId, docDate, memo: `Parts of ${sale.doc_no} taken back from ${p.service}`, reference: sale.doc_no, sourceDocumentId: saleId,
    lines: back.map((l) => ({ itemId: l.itemId, qty: l.qty, branchPrice: l.price, sourceLineId: l.lineId })) }, tx) as { id: string; docNo: string };
  await stamp(tx, u, done.id, -round4(back.reduce((n, l) => n + l.qty * l.price, 0)));
  return done;
}

const notAhead = async (tx: TransactionSql, docDate: string) => {
  const [d] = await tx`select ${docDate}::date > fn_shop_today() as ahead`;
  if (d.ahead) throw new Error("The day cannot be after today.");
};

/** One sale to Service. The price is the shop's own, read here: nobody types it and nobody lowers it. */
export async function sellToService(tx: TransactionSql, u: Who, p: Pair, docDate: string, lines: { itemId: string; qty: number }[]) {
  await notAhead(tx, docDate);
  if (!lines.length) throw new Error("Add at least one part, with a quantity.");
  if (lines.some((l) => !(l.qty > 0))) throw new Error("Each part needs a quantity.");
  const ids = lines.map((l) => l.itemId);
  if (new Set(ids).size !== ids.length) throw new Error("The same part is in the list twice. Put it on one line.");
  const items = new Map((await tx`
    select i.id, i.name, i.identity, i.is_stocked, coalesce(g.purchase_only, false) as bought_only from item i left join item_group g on g.id = i.item_group_id
     where i.company_id = ${u.companyId} and i.is_active and i.id = any(${ids}::uuid[])`).map((i) => [i.id as string, i]));
  const facts = await priceFacts(u.companyId, ids, null, p.fromId);
  for (const id of ids) {
    const i = items.get(id);
    if (!i || !i.is_stocked || i.bought_only) throw new Error("A part in this list can no longer be sold. Take it out.");
    if (i.identity !== "NONE") throw new Error(`${i.name} is sold by its IMEI or serial number, so it cannot go to ${p.service} as a part. Move it with a stock transfer.`);
    if (!facts.get(id)?.price) throw new SaleStop(`${p.phone} has no sale price for ${i.name}. Set it first, then sell it.`, { label: "Price levels", href: "/items/prices" });
  }
  const held = await reservedProblem(tx, u.companyId, p.fromId, lines, { move: true });
  if (held) throw new Error(held);
  return postBranchSale(tx, u, { fromId: p.fromId, toId: p.toId, docDate, memo: `Parts sold to ${p.service}`, lines: lines.map((l) => ({ ...l, price: facts.get(l.itemId)!.price })) });
}

/** Service pays the shop: money from its drawer, or its wallet or bank, into the shop's own. Never more than is owed. */
export async function payForParts(tx: TransactionSql, u: Who, p: Pair, docDate: string, given: TenderIn[], tr: Tr): Promise<{ no: string; amount: number }> {
  await notAhead(tx, docDate);
  // Two people paying at once: the second sees what the first paid.
  await tx`select pg_advisory_xact_lock(hashtextextended('service-owes:' || ${p.serviceId}, 0))`;
  const owes = await serviceOwes(u.companyId, p, tx), amount = Math.round(given.reduce((n, t) => n + Number(t.amount), 0) * 100) / 100;
  if (!(amount > 0)) throw new Error("Type how much is paid.");
  if (amount > owes + 0.005) throw new Error(owes > 0.005 ? `${p.service} owes ${owes.toLocaleString("en-US")}, and ${amount.toLocaleString("en-US")} was typed.` : `${p.service} owes ${p.phone} nothing now. Reload the page.`);
  const out = await resolveTenders(u.companyId, p.toId, given, null, tx as never);
  if (!out.ok) throw new Error(tr(out.problem.key, out.problem.values));
  const into = await resolveTenders(u.companyId, p.fromId, given, null, tx as never);
  if (!into.ok) throw new Error(`${p.phone}: ${tr(into.problem.key, into.problem.values)}`);
  const nos: string[] = [];
  for (const [n, how] of out.tenders.entries()) {
    const done = await postCashTransfer({ companyId: u.companyId, docDate, amount: how.amount, fromAccountId: how.channel.accountId!, toAccountId: into.tenders[n].channel.accountId!,
      fromLocationId: p.serviceId, toLocationId: p.phoneId, memo: `${p.service} paid ${p.phone} for parts, ${how.channel.name}`, reference: how.reference }, tx);
    await tx`update document set location_id = ${p.serviceId}, to_location_id = ${p.phoneId} where id = ${done.id}`;
    await stamp(tx, u, done.id, how.amount);
    nos.push(done.docNo);
  }
  return { no: nos.join(", "), amount };
}
