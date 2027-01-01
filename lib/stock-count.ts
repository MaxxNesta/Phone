import { sql } from "./db";
import type { TransactionSql } from "postgres";
import { lookupKeys } from "./imei";

/**
 * Stock counts (0261): the reads. What the books expect at a place, what a
 * count has found so far, and the record of a sent count. Classification of a
 * scan lives here too, so the screen and the server agree on what a scan is.
 *
 * A phone is counted by its IMEI or serial; anything not tracked by unit is
 * counted by quantity (its barcode, code or a pack's barcode adds to it).
 */

export type CountRow = {
  id: string; count_no: string; location_id: string; location_name: string; item_group_id: string | null; scope: string;
  blind: boolean; status: "OPEN" | "SENT" | "CLOSED"; note: string | null; summary: SummaryRow[] | null;
  started_at: string; started_by: string | null; sent_at: string | null; sent_by: string | null; closed_at: string | null; closed_by: string | null;
};
export type SummaryRow = { item_id: string; name: string; model: string; serial: boolean; system: number; counted: number; cost: number };
export type ExpectedUnit = { serial: string; item_id: string };
export type CountItem = { id: string; name: string; model: string; serial: boolean; system: number; cost: number; codes: string[] };
export type ScanKind = "FOUND" | "ELSEWHERE" | "UNKNOWN" | "QTY";

const SCOPE = (g: string | null) => sql`(${g}::uuid is null or i.item_group_id in (select id from item_group where id = ${g}::uuid or parent_id = ${g}::uuid))`;

export async function getCount(co: string, id: string): Promise<CountRow | null> {
  const [c] = await sql`
    select c.id, c.count_no, c.location_id, l.name as location_name, c.item_group_id, coalesce(g.name, 'Everything') as scope,
           c.blind, c.status, c.note, c.summary, c.started_at, c.sent_at, c.closed_at,
           su.name as started_by, se.name as sent_by, cl.name as closed_by
      from stock_count c join location l on l.id = c.location_id
      left join item_group g on g.id = c.item_group_id
      left join app_user su on su.id = c.started_by left join app_user se on se.id = c.sent_by left join app_user cl on cl.id = c.closed_by
     where c.company_id = ${co} and c.id = ${id}`;
  return (c as unknown as CountRow) ?? null;
}

export async function listCounts(co: string, locs: string[] | null) {
  return sql`
    select c.id, c.count_no, c.status, c.blind, c.started_at, c.sent_at, c.closed_at, l.name as location_name, coalesce(g.name, 'Everything') as scope,
           su.name as started_by,
           (select count(*) from stock_count_scan s where s.count_id = c.id)::int as scans,
           (select count(distinct s.user_id) from stock_count_scan s where s.count_id = c.id)::int as people,
           (select count(*) from stock_count_line x where x.count_id = c.id)::int as differences,
           (select count(*) from stock_count_line x where x.count_id = c.id and x.resolved_document_id is null and x.handled_at is null and x.reason <> 'NOT_CHECKED')::int as to_settle,
           (select coalesce(sum(x.qty * x.unit_cost), 0) from stock_count_line x where x.count_id = c.id)::float as value
      from stock_count c join location l on l.id = c.location_id
      left join item_group g on g.id = c.item_group_id
      left join app_user su on su.id = c.started_by
     where c.company_id = ${co} and (${locs}::uuid[] is null or c.location_id = any(${locs}::uuid[]))
     order by c.started_at desc limit 200`;
}

/** Units the books say are on this shelf now, in the count's scope. */
export async function expectedUnits(co: string, loc: string, group: string | null) {
  return sql`
    select s.imei as serial, s.item_id, s.unit_cost::float as cost
      from v_stock_serial s join item i on i.id = s.item_id
     where s.company_id = ${co} and s.location_id = ${loc} and s.status = 'IN_STOCK' and ${SCOPE(group)}` as unknown as Promise<(ExpectedUnit & { cost: number })[]>;
}

/**
 * The products in scope a count can meet: every tracked one with a unit
 * here, and every untracked one (with what the books hold here and the codes
 * a scan may use for it, packs counting their size).
 */
export async function countItems(co: string, loc: string, group: string | null): Promise<CountItem[]> {
  const rows = await sql`
    with here as (
      select item_id, sum(qty_on_hand)::float as qty, sum(value_on_hand)::float as value
        from v_stock_on_hand where company_id = ${co} and location_id = ${loc} group by item_id
    )
    select i.id, i.name, coalesce(p.name, i.name) as model, i.tracks_serial as serial,
           coalesce(h.qty, 0) as system, case when coalesce(h.qty, 0) > 0 then h.value / h.qty else 0 end as cost,
           array_remove(array[i.barcode, i.code], null)
             || coalesce((select array_agg(xb.barcode) from item_barcode xb where xb.item_id = i.id), '{}') as codes,
           coalesce((select json_agg(json_build_object('b', u.barcode, 'f', u.factor::float)) from v_item_pack u
                      where u.item_id = i.id and u.barcode is not null), '[]') as packs
      from item i
      left join item p on p.id = i.parent_item_id
      left join here h on h.item_id = i.id
     where i.company_id = ${co} and i.is_active and coalesce(i.is_stocked, true)
       and not exists (select 1 from item c where c.parent_item_id = i.id)
       and ${SCOPE(group)}
       and (h.qty is not null or not i.tracks_serial)
     order by model, i.name`;
  return rows.map((r: any) => ({
    id: r.id, name: r.name, model: r.model, serial: r.serial, system: Number(r.system), cost: Number(r.cost),
    codes: [...(r.codes as string[]).map((c) => `${c}`), ...(r.packs as { b: string; f: number }[]).map((p) => `${p.b}*${p.f}`)],
  }));
}

/**
 * What a scan is, judged by the server: expected here, a unit in stock
 * somewhere else, an untracked product counted by quantity, or nothing known.
 */
export async function classify(co: string, count: { location_id: string; item_group_id: string | null }, value: string) {
  const v = value.trim();
  const keys = lookupKeys(v);
  const [unit] = await sql`
    select s.imei, s.item_id, s.location_id, s.status, l.name as place
      from v_stock_serial s left join location l on l.id = s.location_id
     where s.company_id = ${co} and (s.imei = any(${keys}) or s.imei2 = any(${keys}) or s.device_serial = any(${keys}))
     order by (s.status = 'IN_STOCK') desc limit 1`;
  if (unit && unit.status === "IN_STOCK") {
    const [inScope] = await sql`select 1 from item i where i.id = ${unit.item_id} and ${SCOPE(count.item_group_id)}`;
    if (unit.location_id === count.location_id && inScope) return { kind: "FOUND" as ScanKind, itemId: unit.item_id as string, serial: unit.imei as string, qty: 1, note: null };
    return { kind: "ELSEWHERE" as ScanKind, itemId: unit.item_id as string, serial: unit.imei as string, qty: 1,
             note: unit.location_id === count.location_id ? "Here, but not part of this count" : `Booked at ${unit.place}` };
  }
  if (unit) return { kind: "UNKNOWN" as ScanKind, itemId: unit.item_id as string, serial: unit.imei as string, qty: 1,
                     note: unit.status === "SOLD" ? "Already sold in the books" : `Not in stock in the books (${String(unit.status).toLowerCase().replace(/_/g, " ")})` };
  const [item] = await sql`
    select i.id, coalesce(u.factor, 1)::float as qty from item i left join v_item_pack u on u.item_id = i.id and u.barcode = ${v}
     where i.company_id = ${co} and not i.tracks_serial and ${SCOPE(count.item_group_id)}
       and (i.barcode = ${v} or lower(i.code) = lower(${v}) or u.barcode is not null
            or exists (select 1 from item_barcode xb where xb.item_id = i.id and xb.barcode = ${v})) limit 1`;
  if (item) return { kind: "QTY" as ScanKind, itemId: item.id as string, serial: null, qty: Number(item.qty), note: null };
  return { kind: "UNKNOWN" as ScanKind, itemId: null, serial: /^\d{15}$/.test(v) ? v : null, qty: 1,
           note: /^\d{15}$/.test(v) ? "No purchase recorded this IMEI" : "Not an IMEI or a product code here" };
}

/** Everything counted so far, from every phone. */
export async function countState(countId: string) {
  const [found, qty, extra, people] = await Promise.all([
    sql`select distinct serial from stock_count_scan where count_id = ${countId} and kind = 'FOUND'`,
    sql`select item_id, sum(qty)::float as qty from stock_count_scan where count_id = ${countId} and kind = 'QTY' group by item_id`,
    sql`select distinct on (coalesce(s.serial, s.value)) coalesce(s.serial, s.value) as serial, s.kind, s.item_id, i.name as item
          from stock_count_scan s left join item i on i.id = s.item_id
         where s.count_id = ${countId} and s.kind in ('ELSEWHERE', 'UNKNOWN') order by coalesce(s.serial, s.value), s.scanned_at`,
    sql`select coalesce(u.name, 'Someone') as name, count(*)::int as n, max(s.scanned_at) as last
          from stock_count_scan s left join app_user u on u.id = s.user_id where s.count_id = ${countId} group by u.name order by n desc`,
  ]);
  return {
    found: found.map((r) => r.serial as string),
    qty: Object.fromEntries(qty.map((r) => [r.item_id as string, Number(r.qty)])) as Record<string, number>,
    extra: extra.map((r) => ({ serial: r.serial as string, kind: r.kind as ScanKind, item: (r.item as string) ?? null })),
    people: people.map((r) => ({ name: r.name as string, n: r.n as number })),
  };
}

export async function countLines(countId: string) {
  return sql`
    select x.id, x.kind, x.serial, x.qty::float as qty, x.unit_cost::float as cost, x.reason, x.item_id,
           i.name as item, coalesce(p.name, i.name) as model, bl.name as booked_at,
           x.resolved_document_id, d.doc_no as resolved_no, x.handled_at, hu.name as handled_by
      from stock_count_line x left join item i on i.id = x.item_id left join item p on p.id = i.parent_item_id
      left join location bl on bl.id = x.booked_at left join document d on d.id = x.resolved_document_id
      left join app_user hu on hu.id = x.handled_by
     where x.count_id = ${countId}
     order by x.kind, model, item, x.serial`;
}

export async function scanLog(countId: string) {
  return sql`
    select s.value, s.kind, s.qty::float as qty, s.scanned_at, coalesce(u.name, 'Someone') as by, i.name as item
      from stock_count_scan s left join app_user u on u.id = s.user_id left join item i on i.id = s.item_id
     where s.count_id = ${countId} order by s.scanned_at desc limit 500`;
}

/** Which reasons fit which difference, the first being the default. */
export const REASONS: Record<"MISSING" | "EXTRA_HERE" | "EXTRA_ELSEWHERE" | "SHORT" | "OVER", string[]> = {
  MISSING: ["NOT_CHECKED", "LOST", "DAMAGED", "SOLD", "MOVED", "REPAIR"],
  EXTRA_HERE: ["FOUND", "PURCHASE", "NOT_CHECKED"],
  EXTRA_ELSEWHERE: ["MOVED", "NOT_CHECKED"],
  SHORT: ["LOST", "DAMAGED", "SOLD", "NOT_CHECKED"],
  OVER: ["FOUND", "PURCHASE", "NOT_CHECKED"],
};
export const REASON_LABEL: Record<string, string> = {
  NOT_CHECKED: "Not checked yet", LOST: "Lost or stolen", DAMAGED: "Damaged", SOLD: "Sold, not recorded",
  MOVED: "Moved between branches", REPAIR: "At repair", FOUND: "Found, keep it", PURCHASE: "Bought, not entered",
};

/**
 * The adjustment opened from a count was posted: the differences it covered
 * are settled by it, in the same transaction. A phone by its IMEI; a
 * quantity by its product and direction.
 */
export async function settleCountLines(tx: TransactionSql, co: string, countId: string, damage: boolean, docId: string,
                                       lines: { itemId: string; qty: number; serials?: string[] }[]) {
  const serials = lines.flatMap((l) => l.serials ?? []);
  const qtyKeys = lines.filter((l) => !(l.serials?.length)).map((l) => `${l.itemId}:${l.qty < 0 ? "-" : "+"}`);
  await tx`
    update stock_count_line x set resolved_document_id = ${docId}
      from stock_count c
     where c.id = x.count_id and c.id = ${countId} and c.company_id = ${co} and c.status = 'SENT'
       and x.resolved_document_id is null and x.handled_at is null
       and ${damage ? tx`x.reason = 'DAMAGED'` : tx`x.reason in ('LOST', 'FOUND')`}
       and ((x.serial is not null and x.serial = any(${serials}::text[]))
         or (x.serial is null and (x.item_id::text || ':' || case when x.qty < 0 then '-' else '+' end) = any(${qtyKeys}::text[])))`;
}
