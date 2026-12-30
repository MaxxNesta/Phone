/**
 * The delivery pages' one picture (2026-12-27): every parcel and delivery with
 * where it stands, what is to be collected and who holds the money, and every
 * invoice with goods still to send. Parcels out, Deliveries, Driver cash and
 * COD couriers all read it from here, so they never disagree.
 *
 * Nothing is kept: times come from the documents and what happened to them
 * (dispatch_event), money from the receipts.
 */

import { sql } from "./db";
import { DISPLAY_TZ, todayLocal } from "./format";
import { boardParcels, codAwaitingDispatch, collectTotal, type Parcel, type ToSend } from "./cod";
import { deliveriesOut, partyOf } from "./delivery-slip";
import { soldUnits, type SoldLine } from "./pack-split";
import { getPendingDeliveryLines } from "./queries";

/** Where it stands. */
export type Stage = "WAITING" | "ROAD" | "RETRY" | "BACK" | "DELIVERED";
/** What else is true of it, each a filter of its own. */
export type Mark = "PART_SENT" | "PART_PAID" | "PAID_AHEAD" | "WITH_DRIVER" | "WITH_COURIER" | "CREDIT" | "CAME_BACK";
/** One unit of a product on a chip: "2 PKT", and how big it is (0 the biggest). */
export type Chip = { text: string; size: 0 | 1 | 2 };
export type BoardGoods = { item: string; chips: Chip[] };
export type When = { date: string; time: string; min: number; iso: string };

export type BoardRow = {
  key: string; kind: "COD" | "DELIVERY"; stage: Stage; marks: Mark[];
  /** The parcel or delivery; null while it waits. */
  id: string | null; no: string | null;
  invoiceId: string | null; invoiceNo: string | null; customerId: string; customer: string; phone: string | null; date: string;
  goods: BoardGoods[]; imeis: string[];
  carrier: { kind: "DRIVER" | "COURIER"; id: string | null; name: string } | null;
  /** When it last moved: sent, tried or delivered. */
  when: When | null;
  reason: string | null; retryOn: string | null;
  /** Minutes from sent to delivered, for a delivered one. */
  took: number | null;
  /** The same, the last time this customer had a delivery. */
  lastTook: number | null;
  /** What is to be collected, or was, and where that money is now. */
  money: { collect: number; ifLast: number | null; taken: number; holder: "DRIVER" | "COURIER" | "OFFICE" | null; terms: "COD" | "PAID" | "CASH" | "CREDIT" | "LATER" | "FREE"; paidBefore: number; owed: number };
  /** The driver's receipts for it, not handed in. */
  receipts: { ids: string[]; driverId: string; branchId: string } | null;
  parcel: Parcel | null;
  send: { lines: ToSend[]; by: string } | null;
};

export function whenOf(iso: string | Date): When {
  const d = new Date(iso);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: DISPLAY_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, min: Number(p.hour) * 60 + Number(p.minute), iso: d.toISOString() };
}

type RawLine = SoldLine & { item: string };

/** Lines as chips under each product: the unit each was sold in, the biggest unit darkest. */
export function chipsOf(lines: RawLine[]): BoardGoods[] {
  const by = new Map<string, RawLine[]>();
  for (const l of lines) by.set(l.item, [...(by.get(l.item) ?? []), l]);
  return [...by].map(([item, own]) => ({ item, chips: soldUnits(own).map((u, i) => ({
    text: `${u.n.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${u.unit}`, size: (u.factor <= 1 ? 2 : i === 0 ? 0 : 1) as Chip["size"] })) }));
}

/** What each document holds, in the units it was sold in. */
export async function goodsChips(ids: string[]): Promise<Map<string, BoardGoods[]>> {
  if (!ids.length) return new Map();
  const rows = await sql`
    select dl.document_id as doc, it.name as item, dl.base_qty::float as qty, bu.code as base,
           case when sl.conversion_factor > dl.conversion_factor then sl.conversion_factor else dl.conversion_factor end::float as factor,
           case when sl.conversion_factor > dl.conversion_factor then su.code else du.code end as pack
      from document_line dl join item it on it.id = dl.item_id join uom bu on bu.id = it.base_uom_id
      left join uom du on du.id = dl.entered_uom_id
      left join document_line sl on sl.id = dl.source_line_id left join uom su on su.id = sl.entered_uom_id
     where dl.document_id = any(${ids}::uuid[]) order by dl.document_id, dl.line_no`;
  const by = new Map<string, RawLine[]>();
  for (const r of rows) by.set(r.doc, [...(by.get(r.doc) ?? []), r as unknown as RawLine]);
  return new Map([...by].map(([doc, lines]) => [doc, chipsOf(lines)]));
}

type InvoiceMoney = { terms: "COD" | "CASH" | "CREDIT"; total: number; received: number; owed: number; deposit: number };

/** What each invoice comes to and what has come in for it, deposits included. */
export async function invoiceMoney(ids: string[]): Promise<Map<string, InvoiceMoney>> {
  if (!ids.length) return new Map();
  // Deposits and what is owed, each once for the whole list: asked per invoice, the views add up the whole shop each time.
  const rows = await sql`
    with dep as materialized (
      select a.source_document_id as id, sum(v.available) as v from v_partner_advance v join document a on a.id = v.payment_id
       where a.source_document_id = any(${ids}::uuid[]) and a.doc_type = 'CUSTOMER_RECEIPT' and a.status = 'POSTED' group by 1),
    owe as materialized (select document_id as id, outstanding from v_open_item where document_id = any(${ids}::uuid[]))
    select i.id, i.payment_type, i.ar_on_handover as cod, i.gross_total::float as gross, coalesce(o.outstanding, 0)::float as owed,
           (select coalesce(sum(il.gross_amount), 0) + coalesce(i.delivery_fee, 0) from document_line il
             where il.document_id = i.id and il.foc_reason_id is null)::float as whole,
           coalesce(dep.v, 0)::float as deposit,
           coalesce((select sum(h.amount) from sales_billed_on_handover h join document hd on hd.id = h.document_id and hd.status = 'POSTED'
                      where h.invoice_id = i.id), 0)::float as billed
      from document i left join owe o on o.id = i.id left join dep on dep.id = i.id
     where i.id = any(${ids}::uuid[])`;
  return new Map(rows.map((r) => [r.id as string, {
    terms: r.cod ? "COD" as const : r.payment_type === "CREDIT" ? "CREDIT" as const : "CASH" as const,
    total: r.cod ? r.whole : r.gross, owed: r.owed, deposit: r.deposit,
    received: r.cod ? r.billed - r.owed + r.deposit : r.gross - r.owed,
  }]));
}

/** Minutes from sent to delivered, the last time each customer had one. Under a minute is a counter pickup, not a trip. */
async function lastTimes(companyId: string, customers: string[]): Promise<Map<string, number>> {
  if (!customers.length) return new Map();
  const rows = await sql`
    select distinct on (t.partner_id) t.partner_id as id, extract(epoch from e.created_at - out.at)::float / 60 as min
      from dispatch_event e join document t on t.id = e.parcel_id left join document ed on ed.id = e.document_id
      cross join lateral (select coalesce(max(s.created_at), t.created_at) as at from dispatch_event s
                           where s.parcel_id = t.id and s.kind = 'SENT' and s.created_at < e.created_at) out
     where t.company_id = ${companyId} and t.partner_id = any(${customers}::uuid[]) and e.kind in ('HANDED_OVER', 'DELIVERED')
       and (e.document_id is null or ed.status = 'POSTED')
       and e.created_at - out.at between interval '1 minute' and interval '30 days'
     order by t.partner_id, e.created_at desc`;
  return new Map(rows.map((r) => [r.id as string, Math.round(r.min)]));
}

/** Who holds the money each handover took. A courier pays in oldest first, so what it still holds is its newest collections. */
async function handoverMoney(companyId: string, parcelIds: string[]) {
  if (!parcelIds.length) return new Map<string, { amount: number; holder: "DRIVER" | "COURIER" | "OFFICE"; receiptId: string; driverId: string | null }>();
  const rows = await sql`
    with roles as (select (select account_id from system_account where company_id = ${companyId} and role = 'CASH_WITH_DRIVERS') as driver,
                          (select account_id from system_account where company_id = ${companyId} and role = 'COD_RECEIVABLE') as courier),
    held as (select jl.partner_id, sum(jl.base_amount) as v from journal_line jl, roles where jl.company_id = ${companyId} and jl.account_id = roles.courier group by 1),
    taken as (select je.source_id, jl.partner_id, coalesce(sum(jl.base_amount) over (partition by jl.partner_id order by je.entry_date desc, je.created_at desc, je.id
                       rows between unbounded preceding and 1 preceding), 0) as newer
                from journal_line jl join journal_entry je on je.id = jl.journal_entry_id, roles
               where jl.company_id = ${companyId} and jl.account_id = roles.courier and jl.base_amount > 0)
    select e.parcel_id, r.id, r.gross_total::float as amount, r.driver_id, jl.account_id = roles.driver as to_driver, jl.account_id = roles.courier as to_courier,
           exists (select 1 from driver_handin_item h join document hd on hd.id = h.handin_id and hd.status = 'POSTED' where h.receipt_id = r.id) as handed_in,
           coalesce(taken.newer < held.v - 0.005, false) as courier_holds
      from roles, dispatch_event e join document r on r.id = e.receipt_id and r.status = 'POSTED'
      join journal_entry je on je.source_id = r.id join journal_line jl on jl.journal_entry_id = je.id and jl.base_amount > 0
      left join taken on taken.source_id = r.id left join held on held.partner_id = taken.partner_id
     where e.kind = 'HANDED_OVER' and e.parcel_id = any(${parcelIds}::uuid[])`;
  return new Map(rows.map((r) => [r.parcel_id as string, {
    amount: r.amount as number, receiptId: r.id as string, driverId: r.driver_id as string | null,
    holder: r.to_driver && !r.handed_in ? "DRIVER" as const : r.to_courier && r.courier_holds ? "COURIER" as const : "OFFICE" as const,
  }]));
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * The board. `since` is the first shop day whose delivered parcels are still
 * listed (today, unless asked); open ones, and ones whose driver still has the
 * cash, are listed whatever their age.
 */
export async function deliveryBoard(companyId: string, seen: string[] | null, opts: { since?: string; couriersOnly?: boolean } = {}): Promise<BoardRow[]> {
  const since = opts.since ?? todayLocal();
  const mine = (loc: string | null) => !seen || (!!loc && seen.includes(loc));
  const [parcels, dels, codWaiting, pending] = await Promise.all([
    boardParcels(companyId, since, opts.couriersOnly).then((l) => l.filter((p) => mine(p.warehouseId))),
    opts.couriersOnly ? [] : deliveriesOut(companyId, since)
      // Taken at the counter as it was sold: nobody carried it, so it was never out.
      .then((l) => l.filter((d) => mine(d.warehouseId) && !(d.state === "DONE" && !d.carrier && (d.took ?? 0) < 1))),
    opts.couriersOnly ? [] : codAwaitingDispatch(companyId).then((l) => l.filter((w) => mine(w.warehouseId))),
    opts.couriersOnly ? [] : getPendingDeliveryLines(companyId).then((l) => l.filter((p) => !p.ar_on_handover && mine(p.location_id))),
  ]);
  const invoices = [...new Set([...parcels.map((p) => p.invoiceId), ...dels.flatMap((d) => (d.invoiceId ? [d.invoiceId] : [])),
    ...codWaiting.map((w) => w.id), ...pending.map((p) => p.id as string)])];
  const customers = [...new Set([...parcels.map((p) => p.customerId), ...dels.map((d) => d.customerId), ...codWaiting.map((w) => w.customerId), ...pending.map((p) => p.partner_id as string)])].filter(Boolean);
  const [goods, party, money, last, took, back] = await Promise.all([
    goodsChips([...parcels.map((p) => p.id), ...dels.map((d) => d.id)]), partyOf(parcels.map((p) => p.id)),
    invoiceMoney(invoices), lastTimes(companyId, customers), handoverMoney(companyId, parcels.filter((p) => p.cod && p.state === "HANDED_OVER").map((p) => p.id)),
    // Came back from a try: refused, or brought back after nobody was home, and why.
    pending.length ? sql`
      select distinct on (e.invoice_id) e.invoice_id, coalesce(b.reason, '') as reason
        from dispatch_event e join document ed on ed.id = e.document_id and ed.status = 'POSTED'
        left join lateral (select x.reason from dispatch_event x where x.parcel_id = e.parcel_id and x.kind in ('REFUSED', 'NOT_HOME') order by x.created_at desc limit 1) b on true
       where e.kind = 'RETURNED' and e.invoice_id = any(${pending.map((p) => p.id as string)}::uuid[]) order by e.invoice_id, e.created_at desc` : [],
  ]);
  const cameBack = new Map(back.map((r) => [r.invoice_id as string, r.reason as string]));
  // Invoices with goods still in the warehouse; sent in part when something of them has gone.
  const goneOf = new Set([...parcels.filter((p) => p.state !== "RETURNED" && p.state !== "LOST").map((p) => p.invoiceId), ...pending.filter((p) => p.some_sent).map((p) => p.id as string)]);
  const waitingIds = new Set([...codWaiting.map((w) => w.id), ...pending.map((p) => p.id as string)]);
  const sentBefore = new Map(codWaiting.map((w) => [w.id, w.someSent]));
  const marksOf = (invoiceId: string | null, delivered: boolean): Mark[] => {
    if (!invoiceId) return [];
    const m = money.get(invoiceId), marks: Mark[] = [];
    const left = waitingIds.has(invoiceId);
    if (left && (goneOf.has(invoiceId) || sentBefore.get(invoiceId))) marks.push("PART_SENT");
    if (m && m.total > 0.005) {
      const paid = m.received > m.total - 0.005;
      if (!paid && m.received > 0.005) marks.push("PART_PAID");
      if (paid && (left || !delivered)) marks.push("PAID_AHEAD");
      if (m.terms === "CREDIT" && m.owed > 0.005) marks.push("CREDIT");
    }
    return marks;
  };
  const rows: BoardRow[] = [];

  for (const w of codWaiting) {
    const m = money.get(w.id);
    rows.push({ key: `w-${w.id}`, kind: "COD", stage: "WAITING", marks: [...marksOf(w.id, false), ...(w.cameBack !== null ? ["CAME_BACK" as const] : [])],
      id: null, no: null, invoiceId: w.id, invoiceNo: w.no, customerId: w.customerId, customer: w.customer, phone: w.phone, date: w.date,
      goods: chipsOf(w.lines), imeis: [], carrier: null, when: whenOf(w.at), reason: w.cameBack || null, retryOn: null, took: null, lastTook: last.get(w.customerId) ?? null,
      // What the goods still here are worth, less deposits: an open parcel collects its own.
      money: { collect: 0, ifLast: null, taken: 0, holder: null, terms: "COD", paidBefore: m?.deposit ?? 0, owed: 0 },
      receipts: null, parcel: null, send: { lines: w.lines, by: w.by } });
  }
  for (const p of pending) {
    const m = money.get(p.id);
    const lines = p.lines.map((l: Record<string, unknown>) => ({ lineId: l.lineId, itemId: l.itemId, item: l.itemName, serial: l.serial, qty: l.qty, base: l.base, pack: l.pack, factor: l.factor })) as ToSend[];
    rows.push({ key: `w-${p.id}`, kind: "DELIVERY", stage: "WAITING", marks: [...marksOf(p.id, false), ...(cameBack.has(p.id) ? ["CAME_BACK" as const] : [])], id: null, no: null, invoiceId: p.id, invoiceNo: p.doc_no,
      customerId: p.partner_id ?? "", customer: p.partner_name, phone: p.phone ?? null, date: whenOf(p.doc_date).date, goods: chipsOf(lines), imeis: [], carrier: null,
      when: null, reason: cameBack.get(p.id) || null, retryOn: null, took: null, lastTook: last.get(p.partner_id) ?? null,
      money: { collect: 0, ifLast: null, taken: 0, holder: null, terms: p.free ? "FREE" : !m || m.owed <= 0.005 ? "PAID" : m.terms === "CASH" ? "CASH" : "CREDIT", paidBefore: 0, owed: m?.owed ?? 0 },
      receipts: null, parcel: null, send: { lines, by: p.driver_id ? `D:${p.driver_id}` : p.courier_id ? `C:${p.courier_id}` : "" } });
  }
  for (const p of parcels) {
    if (p.state === "RETURNED" || p.state === "LOST") continue;
    const m = took.get(p.id), done = p.state === "HANDED_OVER", bill = money.get(p.invoiceId);
    const sent = p.sentAgainAt ?? p.sentAt;
    const x = party.get(p.id);
    rows.push({ key: p.id, kind: p.cod ? "COD" : "DELIVERY", stage: done ? "DELIVERED" : p.state === "REFUSED" ? "BACK" : p.state === "NOT_HOME" ? "RETRY" : "ROAD",
      marks: [...marksOf(p.invoiceId, done), ...(m?.holder === "DRIVER" ? ["WITH_DRIVER" as const] : m?.holder === "COURIER" ? ["WITH_COURIER" as const] : [])],
      id: p.id, no: p.no, invoiceId: p.invoiceId, invoiceNo: p.invoiceNo, customerId: p.customerId, customer: p.customer, phone: x?.phone ?? null, date: p.date,
      // Part received: only what is still on the way.
      goods: (p.part && !done ? chipsOf(p.lines.map((l) => ({ ...l, item: l.name }))) : goods.get(p.id)) ?? [], imeis: p.lines.flatMap((l) => l.serials),
      carrier: p.collector ?? (x?.trip_driver ? { kind: "DRIVER", id: null, name: x.trip_driver } : null),
      when: whenOf(p.state === "OUT" ? sent : p.lastAt ?? sent), reason: p.lastReason, retryOn: p.retryOn,
      took: done && p.lastAt ? Math.round((new Date(p.lastAt).getTime() - new Date(sent).getTime()) / 60000) : null, lastTook: last.get(p.customerId) ?? null,
      money: { collect: done || p.state === "REFUSED" ? 0 : p.collectNow, ifLast: !done && p.othersGoods > 0 && Math.abs(p.collectNow - p.collectLast) > 0.005 ? p.collectLast : null,
        taken: m?.amount ?? 0, holder: m?.holder ?? null,
        terms: p.cod ? "COD" : p.free ? "FREE" : !bill || bill.owed <= 0.005 ? "PAID" : bill.terms === "CASH" ? "CASH" : "CREDIT", paidBefore: done || !p.cod ? 0 : p.deposit, owed: p.cod ? 0 : bill?.owed ?? 0 },
      receipts: m?.holder === "DRIVER" && m.driverId ? { ids: [m.receiptId], driverId: m.driverId, branchId: p.branchId } : null,
      parcel: p, send: null });
  }
  for (const d of dels) {
    const m = d.invoiceId ? money.get(d.invoiceId) : undefined;
    rows.push({ key: d.id, kind: "DELIVERY", stage: d.state === "DONE" ? "DELIVERED" : d.state === "NOT_HOME" ? "RETRY" : "ROAD", marks: marksOf(d.invoiceId, d.state === "DONE"),
      id: d.id, no: d.no, invoiceId: d.invoiceId, invoiceNo: d.invoiceNo, customerId: d.customerId, customer: d.customer, phone: d.phone, date: d.date,
      goods: goods.get(d.id) ?? [], imeis: [], carrier: d.carrier ? { kind: d.carrierKind, id: null, name: d.carrier } : null,
      when: whenOf(d.at), reason: d.reason, retryOn: d.retryOn, took: d.took, lastTook: last.get(d.customerId) ?? null,
      money: { collect: 0, ifLast: null, taken: 0, holder: null, terms: d.free ? "FREE" : !d.invoiceId ? "LATER" : !m || m.owed <= 0.005 ? "PAID" : m.terms === "CASH" ? "CASH" : "CREDIT", paidBefore: 0, owed: m?.owed ?? 0 },
      receipts: null, parcel: null, send: null });
  }
  // What a waiting cash-on-delivery invoice will collect: all of it, less what was billed, paid ahead or is out already.
  for (const r of rows) {
    if (r.stage !== "WAITING" || r.kind !== "COD") continue;
    const m = money.get(r.invoiceId!)!;
    const out = collectTotal(parcels.filter((p) => p.invoiceId === r.invoiceId && (p.state === "OUT" || p.state === "NOT_HOME")));
    r.money.collect = round(Math.max(0, m.total - m.received - m.owed - out));
  }
  const order: Record<Stage, number> = { BACK: 0, RETRY: 1, WAITING: 2, ROAD: 3, DELIVERED: 4 };
  return rows.sort((a, b) => order[a.stage] - order[b.stage]
    || (a.stage === "DELIVERED" ? (b.when?.iso ?? "").localeCompare(a.when?.iso ?? "") : (a.when?.iso ?? a.date).localeCompare(b.when?.iso ?? b.date)));
}

/** Cash held by drivers and couriers now, and what came into the shop's own accounts from deliveries today, at the locations given (null = all). */
export async function deliveryCash(companyId: string, seen: string[] | null) {
  const here = seen ? sql`and jl.location_id = any(${seen})` : sql``;
  const [r] = await sql`
    with roles as (select (select account_id from system_account where company_id = ${companyId} and role = 'CASH_WITH_DRIVERS') as driver,
                          (select account_id from system_account where company_id = ${companyId} and role = 'COD_RECEIVABLE') as courier)
    select coalesce((select sum(jl.base_amount) from journal_line jl, roles where jl.company_id = ${companyId} and jl.account_id = roles.driver ${here}), 0)::float as drivers,
           coalesce((select sum(jl.base_amount) from journal_line jl, roles where jl.company_id = ${companyId} and jl.account_id = roles.courier ${here}), 0)::float as couriers,
           coalesce((select sum(jl.base_amount) from journal_line jl join journal_entry je on je.id = jl.journal_entry_id join account a on a.id = jl.account_id, roles
                      where jl.company_id = ${companyId} and je.entry_date = fn_shop_today() and (a.is_cash_account or a.is_bank_account) and a.id is distinct from roles.driver ${here}
                        and (exists (select 1 from journal_line o where o.journal_entry_id = je.id and o.account_id in (roles.driver, roles.courier))
                             or exists (select 1 from document d left join document i on i.id = d.source_document_id
                                         where d.id = je.source_id and d.doc_type = 'CUSTOMER_RECEIPT'
                                           and (coalesce(i.ar_on_handover, false) or exists (select 1 from dispatch_event e where e.receipt_id = d.id))))), 0)::float as office
      from roles`;
  return { drivers: Number(r?.drivers ?? 0), couriers: Number(r?.couriers ?? 0), office: Number(r?.office ?? 0) };
}
