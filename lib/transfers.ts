/**
 * Stock transfers that wait for their receiver (0300).
 *
 * Goods sent to another warehouse, of any branch, leave the shelf at once and wait in a bin on
 * the way, where nobody can sell them, until somebody there counts them in.
 * The transfer names its final place; its goods sit in transit_location_id.
 *
 *   sendTransfer      Dr Goods on the Way between Warehouses / Cr Inventory, at cost
 *   receiveTransfer   counted in, all or part: Dr Inventory there / Cr on the way
 *   transferCameBack  what is left goes back on the sender's shelf
 *   transferLost      what is left is written off, borne by the sender
 *
 * Each of the last three is a document whose source is the transfer and whose
 * lines name its lines, so what is still on the way is always worked out and
 * never kept: sent, less every line that answers it. A short count simply
 * stays on the way until it is received, brought back or written off.
 *
 * Moves in or out of quarantine land at once as before.
 */

import { sql } from "./db";
import type { TransactionSql } from "postgres";
import { soldAs } from "./pack-split";
import { onePerLine } from "./cod";
import { reservedProblem } from "./reserved-guard";
import { servicePairs } from "./service-sales";
import { postStockAdjustment, postStockTransfer, round4, type TransferInput } from "./posting";

type Db = typeof sql | TransactionSql;

export type WayLine = {
  lineId: string; itemId: string; item: string;
  /** Pieces: what was sent, and what is still on the way. */
  sent: number; qty: number;
  serials: string[]; base: string; pack: string | null; packUomId: string; factor: number;
};
export type Way = {
  id: string; no: string; date: string; fromId: string; from: string; toId: string; to: string; binId: string;
  sent: number; received: number; back: number; lost: number;
  /** Lines with something still on the way. */
  open: WayLine[];
  /** What was done about it since, oldest first. */
  steps: { id: string; no: string; date: string; kind: "ARRIVED" | "BACK" | "LOST"; qty: number; by: string | null; memo: string | null }[];
};

export type WayState = "WAY" | "SHORT" | "ARRIVED" | "BACK" | "LOST";
/** One word for where a transfer stands, from its figures alone. */
export const wayState = (w: { sent: number; received: number; back: number; lost: number }): WayState =>
  w.sent - w.received - w.back - w.lost > 0.00005 ? (w.received + w.back + w.lost > 0.00005 ? "SHORT" : "WAY")
    : w.received > 0.00005 ? "ARRIVED" : w.lost > 0.00005 ? "LOST" : "BACK";

/** The documents that answer a transfer: `t` is the transfer. */
const ANSWERS = sql`c.source_document_id = t.id and c.status = 'POSTED' and c.reverses_document_id is null`;

/** One transfer that waits for its receiver, or null for any other document. */
export const transferOnWay = async (transferId: string, db: Db = sql): Promise<Way | null> => (await transfersOnWay([transferId], db)).get(transferId) ?? null;

/** Several at once, for a list: two reads however many. */
export async function transfersOnWay(ids: string[], db: Db = sql): Promise<Map<string, Way>> {
  if (!ids.length) return new Map();
  const heads = await db`
    select t.id, t.doc_no as no, t.doc_date::text as date, t.location_id as "fromId", f.name as from, t.to_location_id as "toId", d.name as to,
           t.transit_location_id as "binId"
      from document t join location f on f.id = t.location_id join location d on d.id = t.to_location_id
     where t.id = any(${ids}::uuid[]) and t.doc_type = 'STOCK_TRANSFER' and t.status = 'POSTED' and t.transit_location_id is not null`;
  if (!heads.length) return new Map();
  const [allSteps, allLines] = await Promise.all([db`
    select t.id as "transferId", c.id, c.doc_no as no, c.doc_date::text as date, c.memo, u.name as by,
           case when c.doc_type = 'STOCK_ADJUSTMENT' then 'LOST' when c.to_location_id = t.to_location_id then 'ARRIVED' else 'BACK' end as kind,
           (select sum(abs(cl.base_qty)) from document_line cl where cl.document_id = c.id)::float as qty
      from document t join document c on ${ANSWERS}
      left join app_user u on u.id = coalesce(c.posted_by_id, c.created_by_id)
     where t.id = any(${ids}::uuid[]) order by c.created_at`, db`
    select l.document_id as "transferId", l.id as "lineId", l.item_id as "itemId", i.code || ' · ' || i.name as item, l.base_qty::float as sent, bu.code as base,
           case when pk.factor > 1 then pu.code end as pack, l.entered_uom_id as "packUomId", coalesce(pk.factor, 1)::float as factor,
           (l.base_qty - coalesce((select sum(abs(cl.base_qty)) from document t join document c on ${ANSWERS} join document_line cl on cl.document_id = c.id
                                    where t.id = l.document_id and cl.source_line_id = l.id), 0))::float as qty,
           array(select s.serial_no from stock_movement m join stock_serial_issue si on si.stock_movement_id = m.id join stock_serial s on s.id = si.serial_id
                  where m.document_line_id = l.id and m.qty < 0
                    and not exists (select 1 from document t join document c on ${ANSWERS} join stock_movement cm on cm.document_id = c.id
                                      join stock_serial_issue ci on ci.stock_movement_id = cm.id
                                     where t.id = l.document_id and ci.serial_id = si.serial_id)
                  order by s.serial_no) as serials
      from document_line l join item i on i.id = l.item_id join uom bu on bu.id = i.base_uom_id join uom pu on pu.id = l.entered_uom_id
      -- Its pack while the product still has it at that size; else the rest goes in pieces.
      left join v_item_pack pk on pk.item_id = l.item_id and pk.uom_id = l.entered_uom_id and pk.factor = l.conversion_factor
     where l.document_id = any(${ids}::uuid[]) order by l.line_no`]);
  return new Map(heads.map((t) => {
    const steps = allSteps.filter((s) => s.transferId === t.id) as unknown as Way["steps"], lines = allLines.filter((l) => l.transferId === t.id) as unknown as WayLine[];
    const total = (k: string) => round4(steps.filter((s) => s.kind === k).reduce((n, s) => n + s.qty, 0));
    return [t.id as string, { ...(t as unknown as Way), steps, sent: round4(lines.reduce((n, l) => n + l.sent, 0)), received: total("ARRIVED"), back: total("BACK"), lost: total("LOST"),
             open: lines.filter((l) => l.qty > 0.00005).map((l) => ({ ...l, qty: round4(l.qty) })) }];
  }));
}

/** What is on the way between warehouses now, by product and the two ends: one read of the bins, which hold only that. */
export const waysBetween = (companyId: string, db: Db = sql) => db<{ item_id: string; from_id: string; to_id: string; qty: number }[]>`
  select m.item_id, t.location_id as from_id, t.to_location_id as to_id, sum(m.qty)::float as qty
    from location bin join stock_movement m on m.location_id = bin.id
    join document d on d.id = m.document_id join document t on t.id = coalesce(d.source_document_id, d.id)
   where bin.company_id = ${companyId} and bin.transit_for = 'BRANCH'
   group by 1, 2, 3 having sum(m.qty) > 0.00005`;

export type TransferRow = {
  id: string; no: string; date: string; from: string; to: string; toId: string; memo: string | null; reference: string | null;
  state: WayState | "VOIDED"; units: number; items: number; value: number;
  /** The first line, to name what is in it. */
  first: { itemId: string; name: string; qty: number };
  /** Pieces and cost still on the way, and how many days it has waited. */
  left: number; leftValue: number; days: number;
};
export const TRANSFER_SORTS = { date: sql`doc_date`, no: sql`doc_no`, value: sql`net_total`, from: sql`from_name`, to: sql`to_name` } as const;

/**
 * One page of the history between warehouses, with how many stand in each
 * state, in one read. A transfer still on the way comes first unless another
 * order is asked for. Parcels to customers and the documents that answer a
 * transfer are not transfers of their own here.
 */
export async function transferPage(companyId: string, f: {
  seen: string[] | null; mine: string[] | null; q?: string; state?: string; from?: string; to?: string; period?: { from: string; to: string } | null;
  sort?: keyof typeof TRANSFER_SORTS | null; dir?: "asc" | "desc"; page: number; size: number;
}) {
  const like = f.q?.trim() ? `%${f.q.trim().replace(/[\\%_]/g, "\\$&")}%` : null, dir = f.dir === "asc" ? sql`asc` : sql`desc`;
  const [r] = await sql`
    with t as (
      select d.id, d.doc_no, d.doc_date, d.created_at, d.status, d.memo, d.reference, d.net_total, d.transit_location_id as bin, d.location_id, d.to_location_id,
             a.name as from_name, b.name as to_name
        from document d join location a on a.id = d.location_id join location b on b.id = d.to_location_id
       where d.company_id = ${companyId} and d.doc_type = 'STOCK_TRANSFER' and d.reverses_document_id is null and not a.is_transit and not b.is_transit
         ${f.seen ? sql`and (d.location_id = any(${f.seen}::uuid[]) or d.to_location_id = any(${f.seen}::uuid[]))` : sql``}
         ${f.period ? sql`and d.doc_date >= ${f.period.from}::date and d.doc_date < ${f.period.to}::date` : sql``}
         ${f.from ? sql`and d.location_id = ${f.from}` : sql``} ${f.to ? sql`and d.to_location_id = ${f.to}` : sql``}
         ${like ? sql`and (d.doc_no ilike ${like} or d.memo ilike ${like} or d.reference ilike ${like} or a.name ilike ${like} or b.name ilike ${like}
                           or exists (select 1 from document_line sl join item si on si.id = sl.item_id where sl.document_id = d.id and (si.code ilike ${like} or si.name ilike ${like})))` : sql``}
    ), sent as (
      select t.id, sum(l.base_qty) as qty from t join document_line l on l.document_id = t.id where t.bin is not null group by t.id
    ), ans as (
      select t.id, sum(abs(l.base_qty)) as qty, sum(l.base_qty) filter (where c.doc_type = 'STOCK_TRANSFER' and c.to_location_id = t.to_location_id) as arrived,
             bool_or(c.doc_type = 'STOCK_ADJUSTMENT') as lost, sum(abs(l.net_amount)) as value
        from t join document c on ${ANSWERS} join document_line l on l.document_id = c.id
       where t.bin is not null group by t.id
    ), s as (
      select t.*, greatest(sent.qty - coalesce(ans.qty, 0), 0) as left_qty, t.net_total - coalesce(ans.value, 0) as left_value,
             case when t.status <> 'POSTED' then 'VOIDED' when t.bin is null then 'ARRIVED'
                  when sent.qty - coalesce(ans.qty, 0) > 0.00005 then case when ans.qty > 0 then 'SHORT' else 'WAY' end
                  when ans.arrived > 0 then 'ARRIVED' when ans.lost then 'LOST' else 'BACK' end as state
        from t left join sent on sent.id = t.id left join ans on ans.id = t.id
    ), picked as (select * from s ${f.state ? sql`where ${f.state === "OPEN" ? sql`state in ('WAY', 'SHORT')` : sql`state = ${f.state}`}` : sql``})
    select (select coalesce(json_object_agg(state, n), '{}'::json) from (select state, count(*) as n from s group by state) c) as counts,
           (select count(*) from picked)::int as total,
           -- What this person's own branch has to count in.
           (select count(*) from s where state in ('WAY', 'SHORT') ${f.mine ? sql`and to_location_id = any(${f.mine}::uuid[])` : sql``})::int as "toCount",
           (select json_build_object('qty', coalesce(sum(left_qty), 0), 'value', coalesce(sum(left_value), 0)) from s where state in ('WAY', 'SHORT')) as waiting,
           (select coalesce(json_agg(p), '[]'::json) from (
              select id, doc_no as no, doc_date::text as date, from_name as from, to_name as to, to_location_id as "toId", memo, reference, state,
                     net_total::float as value, coalesce(left_qty, 0)::float as left, case when state in ('WAY', 'SHORT') then left_value else 0 end::float as "leftValue",
                     (fn_shop_today() - doc_date)::int as days,
                     (select sum(l.base_qty) from document_line l where l.document_id = picked.id)::float as units,
                     (select count(*) from document_line l where l.document_id = picked.id)::int as items,
                     (select json_build_object('itemId', i.id, 'name', i.name, 'qty', l.base_qty::float) from document_line l join item i on i.id = l.item_id
                       where l.document_id = picked.id order by l.line_no limit 1) as first
                from picked
               order by ${f.sort ? sql`${TRANSFER_SORTS[f.sort]} ${dir},` : sql`state in ('WAY', 'SHORT') desc,`} doc_date desc, created_at desc, id
               limit ${f.size} offset ${(f.page - 1) * f.size}) p) as rows`;
  return { counts: r.counts as Record<string, number>, total: r.total as number, toCount: r.toCount as number, waiting: r.waiting as { qty: number; value: number }, rows: r.rows as TransferRow[] };
}

/** Sends stock to another warehouse, where it waits to be confirmed. In or out of quarantine it lands at once. */
export async function sendTransfer(tx: TransactionSql, input: TransferInput & {
  /** The warehouses this person works at, or null for every one. */
  mine: Set<string> | null }) {
  const ends = await tx`
    select id, name, is_quarantine, is_transit, coalesce(parent_id, id) as branch from location
     where company_id = ${input.companyId} and id = any(${[input.fromLocationId, input.toLocationId]}::uuid[])`;
  const from = ends.find((l) => l.id === input.fromLocationId), to = ends.find((l) => l.id === input.toLocationId);
  if (!from || !to) throw new Error("Choose two of your own warehouses.");
  if (from.is_transit || to.is_transit) throw new Error("Goods on the way are counted in, or brought back, on the transfer or invoice that sent them.");
  const waits = !from.is_quarantine && !to.is_quarantine;
  // Quarantine lands at once, with nobody at the other end to count it in: so not into a branch that is not theirs.
  if (from.branch !== to.branch && !waits && input.mine && !input.mine.has(to.id))
    throw new Error(`${to.name} belongs to another branch, and nobody there would be asked to confirm it. ${from.is_quarantine ? "Release it to a shelf at your own branch first, then" : "Instead,"} send it to that branch's own warehouse; they confirm it and put it in quarantine themselves.`);
  // Parts go to a Service branch by a sale (0309): moved plainly, nothing would be owed for them. A phone with an IMEI is no part.
  const pair = waits ? (await servicePairs(input.companyId, tx)).find((p) => p.phoneId === from.branch && p.serviceId === to.branch) : undefined;
  if (pair && (await tx`select 1 from item where id = any(${input.lines.map((l) => l.itemId)}::uuid[]) and identity = 'NONE' limit 1`).length)
    throw new Error(`${pair.phone} sells parts to ${pair.service}, so what ${pair.service} owes stays right. Open Sales, Parts for Service, and choose Sell to ${pair.service}.`);
  // What an order holds here is not sent away from it. Faulty goods are moved aside whoever they were kept for.
  const held = waits ? await reservedProblem(tx, input.companyId, from.id, input.lines, { move: true }) : null;
  if (held) throw new Error(held);
  const [bin] = waits ? await tx`select fn_transit_bin(${from.id}, 'BRANCH') as id` : [];
  return { ...await postStockTransfer({ ...input, transitLocationId: (bin?.id as string | undefined) ?? null }, tx), waits, to: to.name as string };
}

/** The transfer, locked: two people counting the same goods queue here, and the second sees what the first took. */
async function lockedWay(tx: TransactionSql, companyId: string, transferId: string, docDate: string): Promise<Way> {
  const [lock] = await tx`select id from document where id = ${transferId} and company_id = ${companyId} for update`;
  const w = lock ? await transferOnWay(transferId, tx) : null;
  if (!w) throw new Error("That transfer is not waiting for anyone. Refresh the page.");
  if (!w.open.length) throw new Error(`Nothing on ${w.no} is still on the way.`);
  const [day] = await tx`select ${docDate}::date > fn_shop_today() as ahead, ${docDate}::date < ${w.date}::date as before`;
  if (day.ahead) throw new Error("The day cannot be after today.");
  if (day.before) throw new Error(`${w.no} was sent on ${w.date}, so this cannot be before that day.`);
  return w;
}

/** A quantity in pieces, kept in the pack it was sent in when it is whole packs. */
const inPack = (l: WayLine, qty: number) => {
  const n = round4(qty / l.factor);
  return l.factor > 1 && Number.isInteger(n) ? { qty: n, uomId: l.packUomId, factor: l.factor } : undefined;
};

type Settle = { companyId: string; transferId: string; docDate: string };

/** Counted in at the other end. What was not counted stays on the way. */
export async function receiveTransfer(tx: TransactionSql, input: Settle & { lines: { lineId: string; qty: number; serials?: string[] }[]; memo?: string | null }) {
  const w = await lockedWay(tx, input.companyId, input.transferId, input.docDate);
  const got = onePerLine(input.lines.filter((l) => l.qty > 0)).map((g) => {
    const l = w.open.find((x) => x.lineId === g.lineId);
    if (!l) throw new Error(`That line is not on the way on ${w.no}. Refresh the page.`);
    if (g.qty > l.qty + 0.0001) throw new Error(`${l.item}: ${soldAs(l.qty, l)} is on the way, so no more than that can be received. If more came, transfer the extra separately.`);
    const serials = l.serials.length === 0 ? undefined : g.qty >= l.qty ? l.serials : [...new Set(g.serials ?? [])];
    if (serials && (serials.length !== g.qty || serials.some((s) => !l.serials.includes(s)))) throw new Error(`${l.item}: choose the ${g.qty} that arrived, by IMEI.`);
    return { l, qty: g.qty, serials };
  });
  if (!got.length) throw new Error("Count at least one item that arrived. If nothing came, the sender brings it back or writes it off.");
  const whole = w.open.every((l) => (got.find((g) => g.l === l)?.qty ?? 0) >= l.qty - 0.0001);
  const doc = await postStockTransfer({
    companyId: input.companyId, fromLocationId: w.binId, toLocationId: w.toId, docDate: input.docDate, broughtBy: w.id,
    memo: input.memo?.trim() || `Arrived from ${w.from}: ${w.no}`, reference: w.no, sourceDocumentId: w.id,
    lines: got.map((g) => ({ itemId: g.l.itemId, qty: g.qty, entered: inPack(g.l, g.qty), serials: g.serials, sourceLineId: g.l.lineId })),
  }, tx);
  return { ...doc, whole };
}

/** Whatever is still on the way is back on the shelf it left. */
export async function transferCameBack(tx: TransactionSql, input: Settle & { reason: string }) {
  if (!input.reason.trim()) throw new Error("Say why it came back.");
  const w = await lockedWay(tx, input.companyId, input.transferId, input.docDate);
  return postStockTransfer({
    companyId: input.companyId, fromLocationId: w.binId, toLocationId: w.fromId, docDate: input.docDate, broughtBy: w.id,
    memo: `Came back from the way to ${w.to}: ${w.no} (${input.reason.trim()})`, reference: w.no, sourceDocumentId: w.id,
    lines: w.open.map((l) => ({ itemId: l.itemId, qty: l.qty, entered: inPack(l, l.qty), serials: l.serials.length ? l.serials : undefined, sourceLineId: l.lineId })),
  }, tx);
}

/** Whatever is still on the way is lost: written off to Inventory Damage at the branch that sent it. */
export async function transferLost(tx: TransactionSql, input: Settle & { reason: string }) {
  if (!input.reason.trim()) throw new Error("Say what happened: stolen, broken, or never found.");
  const w = await lockedWay(tx, input.companyId, input.transferId, input.docDate);
  return postStockAdjustment({
    companyId: input.companyId, locationId: w.binId, journalLocationId: w.fromId, docDate: input.docDate, broughtBy: w.id,
    writeOff: true, sourceDocumentId: w.id, memo: `Lost on the way to ${w.to}: ${w.no} (${input.reason.trim()})`, reference: w.no,
    lines: w.open.map((l) => ({ itemId: l.itemId, qty: -l.qty, serials: l.serials.length ? l.serials : undefined, sourceLineId: l.lineId })),
  }, tx);
}
