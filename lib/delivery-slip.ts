/**
 * What the person carrying goods is told (0233): for a COD parcel, how much
 * to collect; for a delivery on credit, cash or an order, that nothing is
 * collected. One place for the slip, the parcel worklist and the trip sheet,
 * so the three never disagree.
 *
 * Who carries it: the driver or courier the dispatch names, else the driver
 * of the trip it rides on, else the one the invoice names.
 */

import { sql } from "./db";
import { owedOn } from "./queries";
import { invoiceParcels, parcel as codParcel, collectText, type Parcel } from "./cod";

export type Carried = {
  id: string; no: string; date: string; kind: "COD" | "DELIVERY";
  invoiceId: string | null; invoiceNo: string | null;
  customer: string; phone: string | null; address: string | null;
  carrier: string | null;
  /** OUT, NOT_HOME (retry), REFUSED (coming back), or done. */
  state: "OUT" | "NOT_HOME" | "REFUSED" | "DONE";
  instruction: string;
  /** Who signs: the customer, or the shop when goods come back. */
  signer: string;
  warehouseId: string;
  parcel: Parcel | null;
};

export const TRIP_DRIVER = (doc: ReturnType<typeof sql>) => sql`(
  select dr.name from delivery_trip_stop ts join delivery_trip tr on tr.id = ts.trip_id join driver dr on dr.id = tr.driver_id
   where ts.document_id = ${doc} and tr.status <> 'CANCELLED' order by tr.trip_date desc, tr.created_at desc limit 1)`;

/** What the carrier is told when nothing is paid on delivery terms. */
function carryText(d: { arrived: boolean; free: boolean; invoiced: boolean; cash: boolean; owed: number }) {
  return d.arrived ? "Delivered"
    : d.free ? "Free of charge · collect 0 MMK"
    : !d.invoiced ? "Deliver · invoice to follow · collect nothing"
    : d.owed <= 0.005 ? "Paid at the shop · collect nothing"
    : d.cash ? `Collect ${d.owed.toLocaleString("en-US", { maximumFractionDigits: 0 })} MMK`
    : "Credit sale · collect nothing";
}

function fromParcel(p: Parcel, tripDriver: string | null, phone: string | null, address: string | null): Carried {
  const state = p.state === "HANDED_OVER" || p.state === "RETURNED" || p.state === "LOST" ? "DONE" : p.state;
  return {
    id: p.id, no: p.no, date: p.date, kind: p.cod ? "COD" : "DELIVERY", invoiceId: p.invoiceId, invoiceNo: p.invoiceNo,
    customer: p.customer, phone, address, carrier: p.collector?.name ?? tripDriver,
    state, instruction: p.cod ? collectText(p) : p.state === "REFUSED" ? "Bring it back to the shop" : carryText({ ...p, arrived: state === "DONE", invoiced: true }),
    signer: p.state === "REFUSED" ? "Checked back in by (shop)" : "Received by (customer)",
    warehouseId: p.warehouseId, parcel: p,
  };
}

/** A delivery that posted as it left, with what the board shows of it. */
type OutDelivery = Carried & { free: boolean; customerId: string; carrierKind: "DRIVER" | "COURIER"; at: string; reason: string | null; retryOn: string | null; took: number | null };

/** Deliveries still out, and those that arrived on or after `since` (a shop day). */
export const deliveriesOut = (companyId: string, since: string) => deliveries(companyId, null, since);

/** Deliveries from a warehouse (not what a parcel handed over) by id, or every one still out when ids is null (and those arrived since a day, when given). */
async function deliveries(companyId: string, ids: string[] | null, since: string | null = null): Promise<OutDelivery[]> {
  const rows = await sql`
    select d.id, d.doc_no, d.doc_date::text as date, d.location_id,
           coalesce(d.recipient, bp.name) as customer, bp.phone,
           coalesce(d.ship_to, concat_ws(', ', nullif(bp.address, ''), nullif(bp.township, ''), nullif(bp.region, ''))) as address,
           inv.doc_type = 'FREE_GOODS' as free, coalesce(dr.name, cr.name, ${TRIP_DRIVER(sql`d.id`)}, idr.name, icr.name) as carrier,
           inv.id as invoice_id, inv.doc_no as invoice_no, inv.payment_type,
           exists (select 1 from dispatch_event e where e.parcel_id = d.id and e.kind in ('DELIVERED', 'HANDED_OVER'))
             or exists (select 1 from delivery_trip_stop ts where ts.document_id = d.id and ts.status = 'DELIVERED') as arrived,
           -- Not home: the last thing said about it, or a trip stop that failed since it was last sent out (0296).
           coalesce(ev.kind = 'NOT_HOME', false) or exists (select 1 from delivery_trip_stop ts join delivery_trip tr on tr.id = ts.trip_id
                    where ts.document_id = d.id and ts.status = 'FAILED' and (ev.kind is distinct from 'SENT' or ts.created_at > ev.created_at)) as failed,
           d.partner_id, coalesce(d.driver_id, idr.id) is null and coalesce(d.courier_id, inv.courier_id) is not null as by_courier,
           coalesce(ev.created_at, d.created_at) as at, coalesce(sent.at, d.created_at) as sent_at, ev.reason, ev.retry_on::text as retry_on,
           (select max(ts.delivered_at) from delivery_trip_stop ts where ts.document_id = d.id and ts.status = 'DELIVERED') as stop_at
      -- Cut down first to the ones not marked delivered and the ones touched since that day: the rest of the history is never opened.
      from (select x.* from document x where x.company_id = ${companyId} and x.doc_type = 'DELIVERY' and x.status = 'POSTED' ${ids || !since ? sql`` : sql`
              and (x.id not in (select e.parcel_id from dispatch_event e where e.company_id = ${companyId} and e.kind in ('DELIVERED', 'HANDED_OVER'))
                   or x.id in (select e.parcel_id from dispatch_event e where e.company_id = ${companyId} and (e.created_at at time zone 'Asia/Yangon')::date >= ${since}::date)
                   or (x.created_at at time zone 'Asia/Yangon')::date >= ${since}::date)`}) d
      left join business_partner bp on bp.id = d.partner_id
      left join driver dr on dr.id = d.driver_id
      left join business_partner cr on cr.id = d.courier_id
      -- The invoice billing it: the one it was raised from, or the one billing it after. Or the free goods it carries.
      left join lateral (select i.* from document i
                          where i.doc_type in ('SALES_INVOICE', 'FREE_GOODS') and i.status = 'POSTED' and i.reverses_document_id is null
                            and (i.id = d.source_document_id or i.source_document_id = d.id)
                          order by i.doc_date, i.doc_no limit 1) inv on true
      left join driver idr on idr.id = inv.driver_id
      left join business_partner icr on icr.id = inv.courier_id
      left join lateral (select e.kind, e.created_at, e.reason, e.retry_on from dispatch_event e where e.parcel_id = d.id
                          order by e.created_at desc, e.id desc limit 1) ev on true
      left join lateral (select max(e.created_at) as at from dispatch_event e where e.parcel_id = d.id and e.kind = 'SENT') sent on true
     where d.company_id = ${companyId} and d.doc_type = 'DELIVERY' and d.status = 'POSTED'
       and d.reverses_document_id is null and not exists (select 1 from location b where b.id = d.location_id and b.is_transit)
       ${ids ? sql`and d.id = any(${ids}::uuid[])` : since ? sql`
       and ((not exists (select 1 from dispatch_event e where e.parcel_id = d.id and e.kind in ('DELIVERED', 'HANDED_OVER'))
             and not exists (select 1 from delivery_trip_stop ts where ts.document_id = d.id and ts.status = 'DELIVERED'))
            or (coalesce(ev.created_at, d.created_at) at time zone 'Asia/Yangon')::date >= ${since}::date)` : sql`
       and not exists (select 1 from dispatch_event e where e.parcel_id = d.id and e.kind in ('DELIVERED', 'HANDED_OVER'))
       and not exists (select 1 from delivery_trip_stop ts where ts.document_id = d.id and ts.status = 'DELIVERED')`}
     order by d.doc_date, d.doc_no`;
  const owedBy = await owedOn(rows.flatMap((r) => (r.invoice_id ? [r.invoice_id as string] : [])));
  return rows.map((r) => {
    const instruction = carryText({ arrived: !!r.arrived, free: !!r.free, invoiced: !!r.invoice_id, cash: r.payment_type === "CASH", owed: owedBy.get(r.invoice_id) ?? 0 });
    return {
      id: r.id as string, no: r.doc_no as string, date: r.date as string, kind: "DELIVERY" as const,
      invoiceId: (r.invoice_id as string) ?? null, invoiceNo: (r.invoice_no as string) ?? null,
      customer: r.customer as string, phone: r.phone as string | null, address: (r.address as string) || null,
      carrier: r.carrier as string | null,
      state: r.arrived ? "DONE" as const : r.failed ? "NOT_HOME" as const : "OUT" as const,
      instruction, signer: "Received by (customer)", warehouseId: r.location_id as string, parcel: null,
      free: !!r.free, customerId: (r.partner_id as string) ?? "", carrierKind: r.by_courier ? "COURIER" as const : "DRIVER" as const,
      at: new Date(r.arrived && r.stop_at ? r.stop_at : r.at).toISOString(), reason: (r.reason as string) ?? null, retryOn: (r.retry_on as string) ?? null,
      took: r.arrived ? Math.round((new Date(r.stop_at ?? r.at).getTime() - new Date(r.sent_at).getTime()) / 60000) : null,
    };
  });
}

export async function partyOf(ids: string[]) {
  if (!ids.length) return new Map<string, { phone: string | null; address: string | null; trip_driver: string | null }>();
  const rows = await sql`
    select t.id, bp.phone, coalesce(i.ship_to, concat_ws(', ', nullif(bp.address, ''), nullif(bp.township, ''), nullif(bp.region, ''))) as address,
           ${TRIP_DRIVER(sql`t.id`)} as trip_driver
      from document t left join business_partner bp on bp.id = t.partner_id left join document i on i.id = t.source_document_id where t.id = any(${ids}::uuid[])`;
  return new Map(rows.map((r) => [r.id as string, r as unknown as { phone: string | null; address: string | null; trip_driver: string | null }]));
}

/** One slip: a parcel or a delivery, by id. */
export async function carriedOne(companyId: string, id: string): Promise<Carried | null> {
  const p = await codParcel(id);
  if (p) {
    const [c] = await sql`select company_id from document where id = ${id}`;
    if (c?.company_id !== companyId) return null;
    const x = (await partyOf([id])).get(id);
    return fromParcel(p, x?.trip_driver ?? null, x?.phone ?? null, x?.address || null);
  }
  return (await deliveries(companyId, [id]))[0] ?? null;
}

/** Instructions for a trip's stops, by document id. */
export async function carriedMany(companyId: string, ids: string[]): Promise<Map<string, Carried>> {
  if (ids.length === 0) return new Map();
  const [dels, parcelIds] = await Promise.all([
    deliveries(companyId, ids),
    sql`select t.id, t.source_document_id from document t join location b on b.id = t.to_location_id and b.transit_for = 'CUSTOMER'
         where t.id = any(${ids}::uuid[]) and t.company_id = ${companyId}`,
  ]);
  const invoices = [...new Set(parcelIds.map((r) => r.source_document_id as string))];
  const parcels = (await Promise.all(invoices.map((i) => invoiceParcels(i)))).flat().filter((p) => ids.includes(p.id));
  const party = await partyOf(parcels.map((p) => p.id));
  const map = new Map<string, Carried>(dels.map((d) => [d.id, d]));
  for (const p of parcels) {
    const x = party.get(p.id);
    map.set(p.id, fromParcel(p, x?.trip_driver ?? null, x?.phone ?? null, x?.address || null));
  }
  return map;
}

