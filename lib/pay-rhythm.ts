import { sql } from "./db";

/**
 * How customers pay (2026-12-06, owner: "our receivables doesn't tell much
 * about behaviour"). For each customer, their last credit invoices that are
 * settled: how many days from the invoice to the receipt that cleared it,
 * against the days they were given. Read from what posting wrote — invoices,
 * payment allocations — nothing stored. One query for every customer.
 *
 * An invoice counts once it is paid in full (its allocations cover it); the
 * paying day is the last of those receipts. Paid the same day is a cash sale
 * and says nothing about credit, so only invoices settled on a later day, or
 * given terms, count. Terms are the invoice's own (due date) or else the
 * customer's credit days. "On time" allows GRACE_DAYS past terms.
 */
export const GRACE_DAYS = 5;
export const RHYTHM_INVOICES = 18;

export type PayStick = { no: string; id: string; on: string; days: number; terms: number; late: boolean };
export type PayHabit = {
  /** Settled credit invoices, oldest first (up to RHYTHM_INVOICES). */
  sticks: PayStick[];
  avgDays: number | null;
  onTimePct: number | null;
  lateCount: number;
  lastPaid: string | null;
};

export async function payHabits(co: string, partnerIds?: string[]): Promise<Map<string, PayHabit>> {
  const rows = await sql`
    with inv as (
      select d.id, d.doc_no, d.partner_id, d.posting_date, d.gross_total,
             coalesce(d.due_date - d.posting_date, 0) as own_terms,
             greatest(coalesce(d.due_date - d.posting_date, 0), coalesce(bp.payment_terms_days, 0)) as terms,
             row_number() over (partition by d.partner_id order by d.posting_date desc, d.created_at desc) as rn
        from document d
        join business_partner bp on bp.id = d.partner_id
       where d.company_id = ${co} and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED'
         and d.reverses_document_id is null and d.reversed_by_document_id is null
         and d.gross_total > 0
         ${partnerIds ? sql`and d.partner_id = any(${partnerIds})` : sql``}
    ),
    paid as (
      select i.id, i.doc_no, i.partner_id, i.posting_date, i.terms, i.own_terms, i.gross_total,
             sum(pa.amount) as settled, max(pay.posting_date) as paid_on
        from inv i
        join payment_allocation pa on pa.company_id = ${co} and pa.invoice_id = i.id
        join document pay on pay.id = pa.payment_id and pay.status = 'POSTED' and pay.reversed_by_document_id is null
        left join document app on app.id = pa.applied_by_document_id
       where i.rn <= ${RHYTHM_INVOICES * 2}
         and (pa.applied_by_document_id is null or app.status = 'POSTED')
       group by i.id, i.doc_no, i.partner_id, i.posting_date, i.terms, i.own_terms, i.gross_total
    )
    select partner_id, id, doc_no, posting_date::text as on, (paid_on - posting_date) as days, terms
      from paid
     where settled >= gross_total - 0.005 and (paid_on > posting_date or own_terms > 0)
     order by partner_id, posting_date desc`;
  const by = new Map<string, PayStick[]>();
  for (const r of rows as any[]) {
    const list = by.get(r.partner_id) ?? [];
    if (list.length >= RHYTHM_INVOICES) continue;
    const days = Math.max(0, Number(r.days)), terms = Number(r.terms);
    list.push({ no: r.doc_no, id: r.id, on: r.on, days, terms, late: days > terms + GRACE_DAYS });
    by.set(r.partner_id, list);
  }
  const out = new Map<string, PayHabit>();
  for (const [pid, list] of by) {
    const sticks = list.reverse();
    const late = sticks.filter((s) => s.late).length;
    out.set(pid, {
      sticks,
      avgDays: Math.round(sticks.reduce((s, x) => s + x.days, 0) / sticks.length),
      onTimePct: Math.round(((sticks.length - late) / sticks.length) * 100),
      lateCount: late,
      lastPaid: sticks.reduce<string | null>((m, x) => (!m || x.on > m ? x.on : m), null),
    });
  }
  return out;
}

/** When each customer last bought (any posted sale), for the list. */
export type Bought = { last: string; total: number; n: number; first: string };
/** When each customer last bought, and how much in all (posted, not voided). One grouped query. */
export async function lastBought(co: string, partnerId?: string): Promise<Map<string, Bought>> {
  const rows = await sql`
    select partner_id, max(posting_date)::text as last, min(posting_date)::text as first,
           sum(gross_total)::float as total, count(*)::int as n
      from document
     where company_id = ${co} and doc_type = 'SALES_INVOICE' and status = 'POSTED' and opening_batch_id is null
       and reverses_document_id is null and reversed_by_document_id is null and partner_id is not null
       ${partnerId ? sql`and partner_id = ${partnerId}` : sql``}
     group by partner_id`;
  return new Map((rows as any[]).map((r) => [r.partner_id as string, { last: r.last, first: r.first, total: Number(r.total), n: r.n }]));
}
