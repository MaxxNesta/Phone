import { sql } from "./db";

/**
 * A sale counts when the customer has the goods, not when it is invoiced
 * (owner 2026-12-30; IFRS 15). Every screen that shows sales, their cost or
 * their profit reads it here, so they agree with each other and with what the
 * ledger posted to Sales, Sales Discounts, Sales Returns and Cost of Goods
 * Sold (scripts/test-sales-vs-books.mjs holds them to it, document by document and
 * screen by screen).
 */
type Sql = ReturnType<typeof sql>;

/**
 * The documents of a type that count between two days, each on the day the
 * ledger has it. One voided on its own date never happened. One voided later,
 * its month already closed, stays where it was and is taken off (sign -1) on
 * the day of the void, by the void itself.
 */
export const counted = (companyId: string, type: string, from: Sql, to: Sql, of: Sql = sql``) => sql`(
  select d.id, d.posting_date as day, 1 as sign, d.id as posted_by
    from document d left join document v on v.id = d.reversed_by_document_id
   where d.company_id = ${companyId} and d.doc_type = ${type} and d.posting_date between ${from} and ${to}
     and d.opening_batch_id is null and d.reverses_document_id is null
     and (d.status = 'POSTED' or v.posting_date <> d.posting_date) ${of}
  union all
  select d.id, v.posting_date, -1, v.id
    from document v join document d on d.id = v.reverses_document_id and d.posting_date <> v.posting_date
   where v.company_id = ${companyId} and v.doc_type = ${type} and v.posting_date between ${from} and ${to}
     and d.opening_batch_id is null ${of}
)`;

/** The cost a document claimed for an invoice line: delivered goods, layer by layer, with the freight they already carried. */
const claimed = (line: Sql, by: Sql) => sql`(select sum(a.qty * a.unit_cost + a.landed_amount) from sales_cost_allocation a
  where a.invoice_line_id = ${line} and a.posted_by_document_id = ${by})`;
/** The cost of the stock a line took out itself; negative for goods it brought back. */
const issued = (line: Sql) => sql`(select -sum(m.total_cost) from stock_movement m where m.document_line_id = ${line})`;
/** Whether a document sells anything. An invoice of free goods only, with no order behind them, just bills the transport. */
export const sellsGoods = (doc: Sql) => sql`exists (select 1 from document_line paid where paid.document_id = ${doc} and (paid.foc_reason_id is null or paid.source_line_id is not null))`;
/** Whether a delivery's or an invoice's free goods went with a sale. Given for no sale at all, they are a cost of their reason, not of sales. */
const withSale = (doc: Sql) => sql`(select case when f.doc_type = 'FREE_GOODS' then false
    when f.id is null or g.doc_type = 'SALES_INVOICE' then ${sellsGoods(sql`g.id`)}
    when f.doc_type = 'SALES_INVOICE' then ${sellsGoods(sql`f.id`)} else true end
  from document g left join document f on f.id = g.source_document_id where g.id = ${doc})`;

/**
 * Rows to select from: what was earned, given back and undone between two
 * days. Join document_line on line_id for the product, and document on
 * invoice_id for the customer, the branch and `at_cost` (goods sold at
 * purchase price are no shop sale: leave them out, atCostSales says them).
 *
 * invoice_id is the invoice, or the return or credit note itself when that is
 * what the row is; by_id is the document that posted it when that is not the
 * invoice. `sold` marks goods going to a customer: count invoices and
 * customers on it. revenue = gross - discount - returned, on every row: gross
 * is what the ledger put in Sales, so a free unit that carries a share of its
 * bill (IFRS 15) has that share in gross. `free` units are in
 * qty, so leave them out of units sold. `partnerId`: one customer's rows only.
 */
export const earnedSales = (companyId: string, from: Sql, to: Sql, partnerId?: string | null) => {
  const docs = (type: string) => counted(companyId, type, from, to,
    partnerId && type !== "PURCHASE_INVOICE" ? sql`and d.partner_id = ${partnerId}` : sql``);
  return sql`(
  -- Goods that left with their invoice, and services: on the invoice's day.
  select dl.id as line_id, c.id as invoice_id, nullif(c.posted_by, c.id) as by_id, c.day, c.sign = 1 as sold, dl.foc_reason_id is not null as free,
         c.sign * case when dl.foc_reason_id is null then dl.base_qty
              else coalesce((select -sum(m.qty) from stock_movement m where m.document_line_id = dl.id), 0) end as qty,
         c.sign * coalesce(dl.revenue_amount, case when dl.foc_reason_id is null then dl.net_amount else 0 end) as revenue,
         c.sign * (coalesce(dl.revenue_amount, case when dl.foc_reason_id is null then dl.net_amount else 0 end)
              + coalesce(dl.discount_amount, 0) + coalesce(dl.volume_discount_amount, 0) + coalesce(dl.invoice_discount_amount, 0)) as gross,
         c.sign * (coalesce(dl.discount_amount, 0) + coalesce(dl.volume_discount_amount, 0) + coalesce(dl.invoice_discount_amount, 0)) as discount,
         0::numeric as returned,
         c.sign * coalesce(${issued(sql`dl.id`)}, ${claimed(sql`dl.id`, sql`c.id`)}, 0) as cost
    from ${docs("SALES_INVOICE")} c
    join document_line dl on dl.document_id = c.id
   where not exists (select 1 from sales_revenue_deferred h where h.invoice_line_id = dl.id and h.document_id = c.id)
     and (dl.foc_reason_id is null or ${sellsGoods(sql`c.id`)})
  union all
  -- Goods delivered after their invoice, or paid on delivery: the share each delivery released, on its day.
  select r.invoice_line_id, dl.document_id, c.posted_by, c.day, c.sign = 1, false, c.sign * -r.qty, c.sign * -r.net,
         c.sign * -(r.net + r.discount), c.sign * -r.discount, 0, c.sign * coalesce(${claimed(sql`r.invoice_line_id`, sql`c.id`)}, 0)
    from ${docs("DELIVERY")} c
    join sales_revenue_deferred r on r.document_id = c.id and r.qty < 0
    join document_line dl on dl.id = r.invoice_line_id
  union all
  -- Billed in full on the invoice's day, sent later: only the cost comes with the delivery.
  select a.invoice_line_id, dl.document_id, c.posted_by, c.day, false, false, 0, 0, 0, 0, 0, c.sign * sum(a.qty * a.unit_cost + a.landed_amount)
    from ${docs("DELIVERY")} c
    join sales_cost_allocation a on a.posted_by_document_id = c.id
    join document_line dl on dl.id = a.invoice_line_id
   where not exists (select 1 from sales_revenue_deferred r where r.invoice_line_id = a.invoice_line_id and r.document_id = c.id and r.qty < 0)
   group by a.invoice_line_id, dl.document_id, c.posted_by, c.day, c.sign
  union all
  -- Sent with none on record to draw from: that part's cost was charged at once, claimed by no invoice.
  select dl.id, coalesce(inv.id, c.id), c.posted_by, c.day, false, false, 0, 0, 0, 0, 0,
         c.sign * (${issued(sql`dl.id`)} - coalesce((select sum(lot.qty * lot.unit_cost) from stock_movement m
           join stock_lot_consumption lot on lot.stock_movement_id = m.id where m.document_line_id = dl.id), 0))
    from ${docs("DELIVERY")} c
    join (select distinct document_id from negative_stock where company_id = ${companyId}) short on short.document_id = c.id
    join document sent on sent.id = c.id
    join document_line dl on dl.document_id = c.id and dl.foc_reason_id is null
    left join document inv on inv.id = sent.source_document_id and inv.doc_type = 'SALES_INVOICE'
  union all
  -- Free goods sent with a sale.
  select dl.id, case when src.doc_type = 'SALES_INVOICE' then src.id else c.id end, c.posted_by, c.day, c.sign = 1, true,
         c.sign * dl.base_qty, 0, 0, 0, 0, c.sign * coalesce(${issued(sql`dl.id`)}, 0)
    from ${docs("DELIVERY")} c
    join document sent on sent.id = c.id
    join document_line dl on dl.document_id = c.id and dl.foc_reason_id is not null
    left join document src on src.id = sent.source_document_id
   where ${withSale(sql`c.id`)}
  union all
  -- Goods that came back, at the price given back and the cost they returned
  -- at. Taken back before anyone was billed, they were no sale and no cost yet.
  select dl.id, c.id, c.posted_by, c.day, false, dl.foc_reason_id is not null, -c.sign * (dl.base_qty - coalesce(held.qty, 0)),
         -c.sign * dl.net_amount, 0, 0, c.sign * dl.net_amount, c.sign * (coalesce(${issued(sql`dl.id`)}, 0) + coalesce(held.cost, 0))
    from ${docs("SALES_RETURN")} c
    join document ret on ret.id = c.id
    join document_line dl on dl.document_id = c.id
    left join document src on src.id = ret.source_document_id
    left join (select return_line_id, sum(qty) as qty, sum(qty * unit_cost + landed_amount) as cost
                 from delivery_cost_return where company_id = ${companyId} group by 1) held on held.return_line_id = dl.id
   where dl.foc_reason_id is null or ${withSale(sql`coalesce(src.id, c.id)`)}
  union all
  -- Credit notes, spread over the invoice's lines by what each sold for. What a
  -- note takes off goods not delivered yet was never a sale: the delivery earns less.
  -- shortcut: spread over every line, delivered or not; by delivered lines only if part deliveries with large notes become common.
  select dl.id, c.id, c.posted_by, c.day, false, false, 0, -c.sign * n.v, 0,
         case when n.kind = 'DISCOUNT' then c.sign * n.v else 0 end, case when n.kind = 'DISCOUNT' then 0 else c.sign * n.v end, 0
    from ${docs("CREDIT_NOTE")} c
    cross join lateral (
      select l.id, note.adjustment_reason as kind,
             (note.net_total + coalesce((select sum(r.net) from sales_revenue_deferred r where r.document_id = note.id), 0))
               * coalesce(l.revenue_amount, l.net_amount) / nullif(sum(coalesce(l.revenue_amount, l.net_amount)) over (), 0) as v
        from document note
        join document inv on inv.id = note.source_document_id and inv.opening_batch_id is null
        join document_line l on l.document_id = inv.id
       where note.id = c.id) n
    join document_line dl on dl.id = n.id
   where n.v <> 0
  union all
  -- Consigned goods cost what their owner is owed, settled as they are billed.
  select dl.id, bill.source_document_id, c.posted_by, c.day, false, false, 0, 0, 0, 0, 0, c.sign * dl.net_amount
    from ${docs("PURCHASE_INVOICE")} c
    join (select distinct settlement_document_id as id from consignment_settlement_line where company_id = ${companyId}) k on k.id = c.id
    join document bill on bill.id = c.id
    join document_line dl on dl.document_id = c.id
)`;
};

/** Invoiced and not yet with the customer at the end of a day, line by line: no sale yet. Older invoices still waiting are in it. */
export const notDelivered = (companyId: string, to: Sql) => sql`(
  select r.invoice_line_id as line_id, dl.document_id as invoice_id, sum(r.net) as net, sum(r.qty) as qty
    from sales_revenue_deferred r
    join document by_doc on by_doc.id = r.document_id and by_doc.posting_date <= ${to}
    left join document undone on undone.id = by_doc.reversed_by_document_id
    join document_line dl on dl.id = r.invoice_line_id
    join document d on d.id = dl.document_id and not d.at_cost
   where r.company_id = ${companyId} and (by_doc.status = 'POSTED' or undone.posting_date > ${to})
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
