/**
 * Every screen that shows sales reads lib/earned-sales.ts. This holds it to
 * the ledger, document by document: what each invoice, delivery, return,
 * credit note, consignment settlement and void posted to the sales accounts
 * (all revenue but the delivery charge) and to Cost of Goods Sold, on its day,
 * against what the reports count for it. Returns the documents that differ.
 * `partnerId`: one customer's documents only. `q`: a transaction of lib/db,
 * for a suite that rolls back.
 */
export async function reportVsBooks(companyId, partnerId = null, q) {
  const { earnedSales } = await import("../lib/earned-sales.ts");
  const { sql } = await import("../lib/db.ts");
  return (q ?? sql)`
    with report as (
      select coalesce(e.by_id, e.invoice_id) as id, e.day, sum(e.revenue) as sales, sum(e.cost) as cost,
             sum(e.gross - e.discount - e.returned) as parts
        from ${earnedSales(companyId, sql`'2000-01-01'::date`, sql`'2100-01-01'::date`)} e
        join document d on d.id = e.invoice_id
       where ${partnerId}::uuid is null or d.partner_id = ${partnerId}
       group by 1, 2),
    settled as (select distinct settlement_document_id as id from consignment_settlement_line where company_id = ${companyId}),
    books as (
      select d.id, je.entry_date as day,
             -sum(jl.base_amount) filter (where a.account_type = 'REVENUE' and a.id not in
                (select account_id from system_account where company_id = ${companyId} and role = 'DELIVERY_INCOME')) as sales,
             sum(jl.base_amount) filter (where a.account_type = 'COGS' and a.id in
                (select account_id from account_determination where company_id = ${companyId} and role = 'COGS')) as cost
        from document d
        join journal_entry je on je.id = d.journal_entry_id
        join journal_line jl on jl.journal_entry_id = je.id
        join account a on a.id = jl.account_id
       where d.company_id = ${companyId} and d.opening_batch_id is null
         and (d.doc_type in ('SALES_INVOICE', 'DELIVERY', 'SALES_RETURN', 'CREDIT_NOTE')
              or d.id in (select id from settled) or d.reverses_document_id in (select id from settled))
         and (${partnerId}::uuid is null or d.partner_id = ${partnerId})
       group by 1, 2),
    -- A void on the document's own day: the reports show neither, the ledger both.
    net as (
      select b.id, b.day, coalesce(b.sales, 0) + coalesce(v.sales, 0) as sales, coalesce(b.cost, 0) + coalesce(v.cost, 0) as cost
        from books b join document d on d.id = b.id
        left join document rev on rev.id = d.reversed_by_document_id and rev.posting_date = d.posting_date
        left join books v on v.id = rev.id
       where not exists (select 1 from document o where o.id = d.reverses_document_id and o.posting_date = d.posting_date))
    select d.doc_type, d.doc_no, coalesce(r.day, b.day)::text as day,
           coalesce(r.sales, 0)::float as report_sales, coalesce(b.sales, 0)::float as books_sales,
           coalesce(r.cost, 0)::float as report_cost, coalesce(b.cost, 0)::float as books_cost
      from report r full join net b on b.id = r.id and b.day = r.day
      left join document d on d.id = coalesce(r.id, b.id)
     where abs(coalesce(r.sales, 0) - coalesce(b.sales, 0)) > 0.01 or abs(coalesce(r.cost, 0) - coalesce(b.cost, 0)) > 0.01
     order by 3, 2`;
}
