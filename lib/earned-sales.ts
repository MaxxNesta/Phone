import { sql } from "./db";

/**
 * A sale counts when the customer has the goods, not when it is invoiced
 * (owner 2026-12-30; IFRS 15). The Sales report, Sales & margin and the
 * dashboard all read it here, so they say what the ledger says.
 *
 * An invoice whose goods left with it is earned on its own day. One that is
 * delivered later, or paid on delivery, holds its price in
 * sales_revenue_deferred, and each delivery earns the share it released, on
 * the day the customer received it.
 */
type Sql = ReturnType<typeof sql>;

/**
 * Rows to select from, joined on line_id and invoice_id: what was earned
 * between two days. by_id is the delivery that earned it, null when the
 * invoice did.
 *
 * Free goods carry quantity and cost where the stock left: on the invoice, or
 * on a delivery of sold goods (the last part; there line_id is the delivery's
 * line, and invoice_id the delivery itself when no invoice came first). Free
 * goods for no sale at all are a cost of their reason, not of sales.
 */
export const earnedSales = (companyId: string, from: Sql, to: Sql) => sql`(
  select dl.id as line_id, d.id as invoice_id, null::uuid as by_id, d.posting_date as day, dl.foc_reason_id is not null as free,
         case when dl.foc_reason_id is null then dl.base_qty
              else coalesce((select -sum(m.qty) from stock_movement m where m.document_line_id = dl.id), 0) end as qty,
         coalesce(dl.revenue_amount, case when dl.foc_reason_id is null then dl.net_amount else 0 end) as revenue,
         case when dl.foc_reason_id is null
              then dl.base_qty * coalesce(dl.unit_price, 0) / coalesce(nullif(dl.conversion_factor, 0), 1) else 0 end as gross,
         coalesce(dl.discount_amount, 0) + coalesce(dl.volume_discount_amount, 0) + coalesce(dl.invoice_discount_amount, 0) as discount
    from document d
    join document_line dl on dl.document_id = d.id
   where d.company_id = ${companyId} and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED' and d.opening_batch_id is null
     and d.posting_date between ${from} and ${to}
     and not exists (select 1 from sales_revenue_deferred h where h.invoice_line_id = dl.id and h.document_id = d.id)
  union all
  select r.invoice_line_id, d.id, sent.id, sent.posting_date, false, -r.qty, -r.net, -(r.net + r.discount), -r.discount
    from document sent
    join sales_revenue_deferred r on r.document_id = sent.id and r.qty < 0
    join document_line dl on dl.id = r.invoice_line_id
    join document d on d.id = dl.document_id and d.status = 'POSTED'
   where sent.company_id = ${companyId} and sent.doc_type = 'DELIVERY' and sent.status = 'POSTED'
     and sent.posting_date between ${from} and ${to}
  union all
  select dl.id, case when src.doc_type = 'SALES_INVOICE' then src.id else sent.id end, sent.id, sent.posting_date, true, dl.base_qty, 0, 0, 0
    from document sent
    join document_line dl on dl.document_id = sent.id and dl.foc_reason_id is not null
    left join document src on src.id = sent.source_document_id
   where sent.company_id = ${companyId} and sent.doc_type = 'DELIVERY' and sent.status = 'POSTED'
     and sent.posting_date between ${from} and ${to}
     and case when src.id is null
              then exists (select 1 from document_line paid where paid.document_id = sent.id and paid.foc_reason_id is null)
              else src.doc_type <> 'FREE_GOODS' end
)`;

/** What the goods of one earned row cost: the claims of its own delivery, all the line's when the invoice earned it, or the stock a free line issued. */
export const earnedCost = (e: Sql) => sql`coalesce(case when ${e}.free
  then (select -sum(m.total_cost) from stock_movement m where m.document_line_id = ${e}.line_id)
  else (select sum(a.qty * a.unit_cost + a.landed_amount) from sales_cost_allocation a
         where a.invoice_line_id = ${e}.line_id and (${e}.by_id is null or a.posted_by_document_id = ${e}.by_id)) end, 0)`;

/** Invoiced and not yet with the customer at the end of a day, line by line: no sale yet. Older invoices still waiting are in it. */
export const notDelivered = (companyId: string, to: Sql) => sql`(
  select r.invoice_line_id as line_id, dl.document_id as invoice_id, sum(r.net) as net
    from sales_revenue_deferred r
    join document by_doc on by_doc.id = r.document_id and by_doc.status = 'POSTED' and by_doc.posting_date <= ${to}
    join document_line dl on dl.id = r.invoice_line_id
    join document d on d.id = dl.document_id and d.status = 'POSTED' and not d.at_cost
   where r.company_id = ${companyId}
   group by 1, 2
  having sum(r.net) > 0.005
)`;

/** The one figure under Sales: invoiced, not delivered yet. `scope` filters on d.location_id. */
export async function notDeliveredTotal(companyId: string, to: string, scope = sql``): Promise<number> {
  const [r] = await sql`
    select coalesce(sum(w.net), 0)::float as v from ${notDelivered(companyId, sql`${to}::date`)} w
      join document d on d.id = w.invoice_id where true ${scope}`;
  return Number(r.v);
}
