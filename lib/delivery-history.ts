/**
 * The Deliveries page (2026-12-27): what has gone out, at the price it was
 * sold for. The delivery document itself is kept at cost, which is not what
 * anyone reading this list means by its value.
 */

import { sql } from "./db";
import { goodsChips, type BoardGoods } from "./delivery-board";
import { TRIP_DRIVER } from "./delivery-slip";
import { getOpenDeliveries, owedOn } from "./queries";

export const HISTORY_LIMIT = 300;
export type HistoryMark = "PART" | "UNBILLED" | "FREE" | "COD" | "CREDIT" | "PAID";
export type HistoryRow = {
  id: string; no: string; date: string; stage: "DELIVERED" | "ROAD" | "VOID"; marks: HistoryMark[];
  customerId: string; customer: string; from: string | null;
  /** The invoice or order it goes with. */
  sourceId: string | null; sourceNo: string | null;
  /** At the price sold for; null while nothing prices it. */
  value: number | null; goods: BoardGoods[]; carrier: string | null;
  /** The slip is the parcel's when it went out as one. */
  slipId: string;
};

/** Each line at its invoice's or order's price, or at the invoice raised from it later. A giveaway is worth nothing.
 *  An invoice whose goods left with it names the delivery but not its lines: those are priced by item. */
export const VALUE = sql`
  cross join lateral (
    select sum(case when dl.foc_reason_id is not null or sl.foc_reason_id is not null then 0
                    when sl.id is not null then sl.gross_amount * dl.base_qty / nullif(sl.base_qty, 0)
                    else coalesce(
                      (select sum(il.gross_amount) from document_line il join document i on i.id = il.document_id
                        where il.source_line_id = dl.id and i.doc_type = 'SALES_INVOICE' and i.status = 'POSTED'),
                      (select sum(il.gross_amount) * dl.base_qty / nullif(sum(il.base_qty), 0) from document_line il join document i on i.id = il.document_id
                        where i.source_document_id = d.id and i.doc_type = 'SALES_INVOICE' and i.status = 'POSTED' and i.reverses_document_id is null
                          and il.item_id = dl.item_id and il.source_line_id is null and il.foc_reason_id is null)) end)::float as value
      from document_line dl left join document_line sl on sl.id = dl.source_line_id where dl.document_id = d.id) v`;

/**
 * The latest deliveries. `road` are the ones still with a carrier, `part` the
 * invoices and orders with goods still to send, `unbilled` the ones no
 * invoice bills yet: each from the page's own loaders, so its cards and this
 * list say the same.
 */
export async function deliveryHistory(companyId: string, seen: string[] | null, is: { road: Set<string>; part: Set<string> }): Promise<HistoryRow[]> {
  const rows = await sql`
    select d.id, d.doc_no, d.doc_date::text as date, d.status, bp.id as customer_id, coalesce(d.recipient, bp.name) as customer,
           case when l.is_transit then pl.name else l.name end as from_name, src.id as src_id, src.doc_no as src_no, src.doc_type as src_type, v.value,
           coalesce(dr.name, cr.name, ${TRIP_DRIVER(sql`coalesce(ev.parcel_id, d.id)`)}) as carrier, ev.parcel_id,
           inv.ar_on_handover as cod, inv.payment_type, inv.id as inv_id, inv.doc_no as inv_no
      from (select * from document where company_id = ${companyId} and doc_type = 'DELIVERY' and reverses_document_id is null
               ${seen ? sql`and location_id = any(${seen})` : sql``}
             order by doc_date desc, created_at desc limit ${HISTORY_LIMIT}) d
      left join business_partner bp on bp.id = d.partner_id
      left join location l on l.id = d.location_id left join location pl on pl.id = l.parent_id
      left join document src on src.id = d.source_document_id
      left join lateral (select i.* from document i where i.doc_type = 'SALES_INVOICE' and i.status = 'POSTED' and i.reverses_document_id is null
                            and (i.id = d.source_document_id or i.source_document_id = d.id) order by i.doc_date, i.doc_no limit 1) inv on true
      left join lateral (select e.parcel_id from dispatch_event e where e.document_id = d.id and e.kind in ('HANDED_OVER', 'PART_RECEIVED') limit 1) ev on true
      left join document t on t.id = ev.parcel_id
      left join driver dr on dr.id = coalesce(d.driver_id, t.driver_id) left join business_partner cr on cr.id = coalesce(d.courier_id, t.courier_id)
      ${VALUE}
     order by d.doc_date desc, d.created_at desc`;
  const ids = rows.map((r) => r.id as string);
  const [goods, owed, stillToBill] = await Promise.all([
    goodsChips(ids), owedOn(rows.flatMap((r) => (r.inv_id ? [r.inv_id as string] : []))),
    // What each delivery still has to bill, read off the same function the
    // invoice form offers from — and which counts an invoice naming the
    // delivery as well as a delivery line naming the invoice. Either bills it.
    getOpenDeliveries(companyId, ids) as unknown as Promise<{ id: string }[]>,
  ]);
  const unbilled = new Set(stillToBill.map((d) => d.id));
  return rows.map((r) => {
    const stage = r.status !== "POSTED" ? "VOID" as const : is.road.has(r.id) ? "ROAD" as const : "DELIVERED" as const;
    const marks: HistoryMark[] = stage === "VOID" ? [] : [
      ...(is.part.has(r.src_id) || is.part.has(r.inv_id) ? ["PART" as const] : []),
      ...(unbilled.has(r.id) ? ["UNBILLED" as const] : []),
      ...(r.src_type === "FREE_GOODS" ? ["FREE" as const] : []),
      ...(r.cod ? ["COD" as const] : []),
      ...(!r.inv_id ? [] : (owed.get(r.inv_id) ?? 0) <= 0.005 ? ["PAID" as const] : r.payment_type === "CREDIT" ? ["CREDIT" as const] : []),
    ];
    return { id: r.id, no: r.doc_no, date: r.date, stage, marks, customerId: r.customer_id ?? r.id, customer: r.customer ?? "—", from: r.from_name,
      sourceId: r.src_id ?? r.inv_id ?? null, sourceNo: r.src_no ?? r.inv_no ?? null, value: r.value, goods: goods.get(r.id) ?? [], carrier: r.carrier, slipId: r.parcel_id ?? r.id };
  });
}

/** What reached customers on each of the last seven shop days, oldest first. */
export async function deliveredWeek(companyId: string, seen: string[] | null, road: string[]): Promise<{ date: string; value: number; n: number }[]> {
  const rows = await sql`
    select g.day::date::text as date, coalesce(sum(x.value), 0)::float as value, count(x.id)::int as n
      from generate_series(fn_shop_today() - 6, fn_shop_today(), interval '1 day') g(day)
      left join (select d.id, d.doc_date, v.value from document d ${VALUE}
                  where d.company_id = ${companyId} and d.doc_type = 'DELIVERY' and d.status = 'POSTED' and d.reverses_document_id is null
                    and d.doc_date >= fn_shop_today() - 6 and not (d.id = any(${road}::uuid[])) ${seen ? sql`and d.location_id = any(${seen})` : sql``}) x on x.doc_date = g.day::date
     group by g.day order by g.day`;
  return rows as unknown as { date: string; value: number; n: number }[];
}
