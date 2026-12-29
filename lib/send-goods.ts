/**
 * Goods leaving for a customer, whatever the invoice (0296): cash on delivery
 * goes out as a parcel (lib/cod.ts), anything already paid or on credit as a
 * delivery that names who carries it. One line at a time or all of it, one
 * invoice or several with the same driver.
 */

import type { TransactionSql } from "postgres";
import { sql } from "./db";
import { codDispatch, notHome, onePerLine, parcel, sendAgain, type ToSend } from "./cod";
import { postDelivery } from "./posting";
import { getPendingDeliveryLines } from "./queries";
import { soldAs } from "./pack-split";

/** Who takes it: a driver, a courier, or the customer picking it up at the shop. */
export type SentBy = { driverId?: string | null; courierId?: string | null; pickup?: boolean };
type Wanted = { lineId: string; qty: number; serials?: string[] };

/** An ordinary invoice's lines still to go out. */
export async function linesToSend(companyId: string, invoiceId: string): Promise<(ToSend & { focReasonId: string | null })[]> {
  const d = (await getPendingDeliveryLines(companyId)).find((x: { id: string }) => x.id === invoiceId);
  return (d?.lines ?? []).map((l: Record<string, unknown>) => ({
    lineId: l.lineId, itemId: l.itemId, item: l.itemName, serial: l.serial, qty: l.qty, base: l.base, pack: l.pack, factor: l.factor, focReasonId: l.focReasonId,
  })) as (ToSend & { focReasonId: string | null })[];
}

/** Sends an invoice's goods. Lines left out send everything still to go. */
export async function sendGoods(tx: TransactionSql, input: {
  companyId: string; invoiceId: string; docDate: string; by: SentBy; lines?: Wanted[]; userId?: string | null;
}) {
  const [inv] = await tx`
    select id, doc_no, partner_id, location_id, status, ar_on_handover, to_deliver from document
     where id = ${input.invoiceId} and company_id = ${input.companyId} and doc_type in ('SALES_INVOICE', 'FREE_GOODS') for update`;
  if (!inv || inv.status !== "POSTED") throw new Error("Only a posted invoice can be sent. It may have been voided: refresh the page.");
  if (inv.ar_on_handover) {
    if (input.by.pickup) throw new Error(`${inv.doc_no} is cash on delivery: choose the driver or courier who carries it and collects the money.`);
    return codDispatch(tx, { companyId: input.companyId, invoiceId: inv.id, docDate: input.docDate,
                             driverId: input.by.driverId ?? null, courierId: input.by.courierId ?? null, lines: input.lines });
  }
  if (!input.by.pickup && !!input.by.driverId === !!input.by.courierId) throw new Error("Choose who carries it, or that the customer picks it up.");
  if (input.by.driverId) {
    const [d] = await tx`select 1 from driver where id = ${input.by.driverId} and company_id = ${input.companyId} and is_active`;
    if (!d) throw new Error("That driver is not on the driver list.");
  }
  if (input.by.courierId) {
    const [k] = await tx`select 1 from business_partner where id = ${input.by.courierId} and company_id = ${input.companyId} and is_courier and is_active`;
    if (!k) throw new Error("That courier is not on the courier list.");
  }
  // Read with the invoice locked, so two people sending at once cannot send it twice.
  const open = await linesToSend(input.companyId, inv.id);
  const wanted = input.lines ?? open.map((l) => ({ lineId: l.lineId, qty: l.qty, serials: [] as string[] }));
  const lines = onePerLine(wanted.filter((w) => w.qty > 0)).map((w) => {
    const o = open.find((l) => l.lineId === w.lineId);
    if (!o) throw new Error("That line is not on this invoice, or all of it has gone.");
    if (w.qty > o.qty + 0.0001) throw new Error(`${o.item}: only ${soldAs(o.qty, o)} left to send.`);
    if (o.serial && (w.serials?.length ?? 0) !== w.qty) throw new Error(`${o.item}: scan the ${w.qty} IMEI${w.qty === 1 ? "" : "s"} going out.`);
    return { itemId: o.itemId, qty: w.qty, serials: o.serial ? w.serials : undefined, sourceLineId: o.lineId, focReasonId: o.focReasonId };
  });
  if (!lines.length) throw new Error(`Everything on ${inv.doc_no} has already gone.`);
  const d = await postDelivery({
    companyId: input.companyId, partnerId: inv.partner_id, locationId: inv.location_id, docDate: input.docDate,
    reference: inv.doc_no, sourceDocumentId: inv.id, driverId: input.by.driverId ?? null, courierId: input.by.courierId ?? null, lines,
  }, tx);
  if (input.by.pickup) {
    await tx`insert into dispatch_event (company_id, parcel_id, invoice_id, kind, acted_by)
             values (${input.companyId}, ${d.id}, ${inv.id}, 'DELIVERED', ${input.userId ?? null})`;
  }
  return d;
}

/** A delivery already posted (not cash on delivery) and still on its way, locked so two answers for it cannot both be kept. */
async function deliveryOut(tx: TransactionSql, companyId: string, id: string) {
  await tx`select id from document where id = ${id} and company_id = ${companyId} for update`;
  const [d] = await tx`
    select d.id, d.doc_no, d.source_document_id, d.location_id, dr.name as driver, cr.name as courier,
           exists (select 1 from dispatch_event e where e.parcel_id = d.id and e.kind in ('DELIVERED', 'HANDED_OVER')) as arrived,
           (select e.kind from dispatch_event e where e.parcel_id = d.id order by e.created_at desc, e.id desc limit 1) as last
      from document d left join driver dr on dr.id = d.driver_id left join business_partner cr on cr.id = d.courier_id
     where d.id = ${id} and d.company_id = ${companyId} and d.doc_type = 'DELIVERY' and d.status = 'POSTED' and d.reverses_document_id is null`;
  if (!d) throw new Error("That delivery is not posted. It may have been voided: refresh the page.");
  if (d.arrived) throw new Error(`${d.doc_no} has already been delivered.`);
  return d;
}

/** Nobody home, for a parcel or an ordinary delivery. */
export async function tryFailed(input: { companyId: string; id: string; reason: string; retryOn?: string | null; userId?: string | null }) {
  await sql.begin(async (tx) => {
    if (await parcel(input.id, tx)) return notHome(tx, { ...input, parcelId: input.id });
    const d = await deliveryOut(tx, input.companyId, input.id);
    const reason = input.reason.trim();
    if (!reason) throw new Error("Say what happened: nobody home, no answer, wrong address.");
    await tx`insert into dispatch_event (company_id, parcel_id, invoice_id, kind, reason, retry_on, holder, acted_by)
             values (${input.companyId}, ${d.id}, ${d.source_document_id}, 'NOT_HOME', ${reason}, ${input.retryOn || null}, ${d.driver ?? d.courier ?? null}, ${input.userId ?? null})`;
    await tx`update delivery_trip_stop set status = 'FAILED', failure_reason = ${reason} where document_id = ${d.id} and status = 'PENDING'`;
  });
}

/** Out for another try, for a parcel or an ordinary delivery. */
export async function tryAgain(input: { companyId: string; id: string; userId?: string | null }) {
  await sql.begin(async (tx) => {
    if (await parcel(input.id, tx)) return sendAgain(tx, { ...input, parcelId: input.id });
    const d = await deliveryOut(tx, input.companyId, input.id);
    if (d.last !== "NOT_HOME") throw new Error(`${d.doc_no} is not waiting for another try.`);
    await tx`insert into dispatch_event (company_id, parcel_id, invoice_id, kind, holder, acted_by)
             values (${input.companyId}, ${d.id}, ${d.source_document_id}, 'SENT', ${d.driver ?? d.courier ?? null}, ${input.userId ?? null})`;
  });
}

/** An ordinary delivery reached the customer. Said twice, it is kept once. */
export async function markDelivered(input: { companyId: string; id: string; userId?: string | null }) {
  await sql.begin(async (tx) => {
    const [d] = await tx`select id, source_document_id from document where id = ${input.id} and company_id = ${input.companyId} for update`;
    if (!d) throw new Error("That delivery no longer exists.");
    await tx`insert into dispatch_event (company_id, parcel_id, invoice_id, kind, acted_by)
             select ${input.companyId}, ${d.id}, ${d.source_document_id}, 'DELIVERED', ${input.userId ?? null}
              where not exists (select 1 from dispatch_event where parcel_id = ${d.id} and kind = 'DELIVERED')`;
    await tx`update delivery_trip_stop set status = 'DELIVERED', delivered_at = now() where document_id = ${d.id}`;
  });
}
