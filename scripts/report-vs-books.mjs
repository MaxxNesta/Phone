/**
 * The sales reports count a sale when the customer has the goods
 * (lib/earned-sales.ts). This holds them to the ledger: one customer's sales
 * and cost, day by day, against what the invoices and deliveries posted to
 * Sales (less Sales Discounts) and Cost of Goods Sold. Returns the days that differ.
 * `q`: a transaction of lib/db, for a suite that rolls back.
 */
export async function reportVsBooks(companyId, partnerId, q) {
  const { earnedSales, earnedCost } = await import("../lib/earned-sales.ts");
  const { sql } = await import("../lib/db.ts");
  return (q ?? sql)`
    with report as (
      select e.day, sum(e.revenue) as sales, sum(${earnedCost(sql`e`)}) as cost
        from ${earnedSales(companyId, sql`'2000-01-01'::date`, sql`'2100-01-01'::date`)} e
        join document d on d.id = e.invoice_id
       where d.partner_id = ${partnerId} group by 1),
    books as (
      select je.entry_date as day, -sum(jl.base_amount) filter (where a.code in ('4110', '4190')) as sales,
             sum(jl.base_amount) filter (where a.code = '5110') as cost
        from journal_entry je
        join document d on d.id = je.source_id and d.doc_type in ('SALES_INVOICE', 'DELIVERY')
        join journal_line jl on jl.journal_entry_id = je.id
        join account a on a.id = jl.account_id
       where je.company_id = ${companyId} and d.partner_id = ${partnerId} group by 1)
    select day::text, coalesce(r.sales, 0)::float as report_sales, coalesce(b.sales, 0)::float as books_sales,
           coalesce(r.cost, 0)::float as report_cost, coalesce(b.cost, 0)::float as books_cost
      from report r full join books b using (day)
     where abs(coalesce(r.sales, 0) - coalesce(b.sales, 0)) > 0.01 or abs(coalesce(r.cost, 0) - coalesce(b.cost, 0)) > 0.01
     order by day`;
}
