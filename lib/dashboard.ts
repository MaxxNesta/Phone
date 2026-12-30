import { sql } from "./db";
import { earnedSales } from "./earned-sales";

/**
 * The few figures the main dashboard (redesigned 2026-12-05) reads beyond
 * retailDashboard and salesLast30. Read-only, limited to the branches the
 * reader sees, on the shop's own today (fn_shop_today).
 */

/** Phones sold (every unit where serial numbers are off) a week, the last eight weeks, Monday first. */
export async function phonesByWeek(co: string, locs: string[] | null, serials: boolean) {
  const rows = await sql`
    select to_char(w, 'YYYY-MM-DD') as week, coalesce(s.n, 0)::int as n
      from generate_series(date_trunc('week', fn_shop_today())::date - 49, date_trunc('week', fn_shop_today())::date, interval '7 days') w
      left join (
        select date_trunc('week', e.day)::date as wk, sum(e.qty) as n
          from ${earnedSales(co, sql`date_trunc('week', fn_shop_today())::date - 49`, sql`fn_shop_today()`)} e
          join document_line dl on dl.id = e.line_id
          join document d on d.id = e.invoice_id
          join item i on i.id = dl.item_id
         where not d.at_cost and not e.free
           and (i.tracks_serial or not ${serials})
           ${locs ? sql`and d.location_id = any(${locs})` : sql``}
         group by 1) s on s.wk = w::date
     order by w`;
  return rows.map((r) => ({ week: r.week as string, n: Number(r.n) }));
}

/** This month so far against the same days of last month, and the month's sales by week. */
export async function monthPace(co: string, locs: string[] | null) {
  const at = locs ? sql`and d.location_id = any(${locs})` : sql``;
  const [[r], weeks] = await Promise.all([
    sql`select
          coalesce(sum(e.revenue) filter (where e.day >= date_trunc('month', fn_shop_today())::date), 0)::float as now,
          (count(distinct e.invoice_id) filter (where e.sold and d.doc_type = 'SALES_INVOICE' and e.day >= date_trunc('month', fn_shop_today())::date))::int as sales,
          coalesce(sum(e.revenue) filter (where e.day <= (fn_shop_today() - interval '1 month')::date), 0)::float as before
          from ${earnedSales(co, sql`(date_trunc('month', fn_shop_today()) - interval '1 month')::date`, sql`fn_shop_today()`)} e
          join document d on d.id = e.invoice_id
         where not d.at_cost ${at}`,
    sql`select to_char(date_trunc('week', e.day), 'YYYY-MM-DD') as week, sum(e.revenue)::float as v
          from ${earnedSales(co, sql`date_trunc('month', fn_shop_today())::date`, sql`fn_shop_today()`)} e
          join document d on d.id = e.invoice_id
         where not d.at_cost ${at}
         group by 1 order by 1`,
  ]);
  return { now: Number(r.now), before: Number(r.before), sales: Number(r.sales), weeks: weeks.map((w) => ({ week: w.week as string, v: Number(w.v) })) };
}

/** Of the last thirty days' sales invoices, how much has been collected. */
export async function collected30(co: string, locs: string[] | null) {
  const [r] = await sql`
    select coalesce(sum(v.gross_total), 0)::float as invoiced, coalesce(sum(v.outstanding), 0)::float as owed
      from v_invoice_status v
     where v.company_id = ${co} and v.doc_type = 'SALES_INVOICE' and v.posting_date > fn_shop_today() - 30
       ${locs ? sql`and v.document_id in (select id from document where location_id = any(${locs}))` : sql``}`;
  return { invoiced: Number(r.invoiced), owed: Number(r.owed) };
}
