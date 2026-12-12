import { sql } from "./db";
import { SPEND_12M } from "./members";

/**
 * What the four retail screens show (0271): offers, members, gift cards. Read
 * only. Sales are posted, current, non-opening invoices; a reversal is never
 * counted as a sale of its own.
 */

const SALE = sql`d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED' and d.opening_batch_id is null and d.reverses_document_id is null`;

export type OfferRow = {
  id: string; code: string; name: string; kind: "BUY_GET" | "BUNDLE" | "AMOUNT_OFF" | "PCT_OFF";
  scope: string | null; get_name: string | null; bundle: string | null;
  discount_pct: number | null; amount_off: number | null; bundle_price: number | null; buy_qty: number | null; free_qty: number | null;
  members_only: boolean; tier: string | null; valid_from: string; valid_to: string | null; is_active: boolean; note: string | null;
  item_id: string | null; item_group_id: string | null; get_item_id: string | null; min_tier_id: string | null;
  bundle_items: { item_id: string; qty: number }[];
  used: number; given: number; free_units: number; state: "LIVE" | "PLANNED" | "ENDED" | "OFF";
  days_gone: number; days_total: number | null;
};

export async function promotionsSpace(co: string) {
  const offers = (await sql`
    select p.id, p.code, p.name, p.kind, p.note, p.is_active, p.members_only, p.item_id, p.item_group_id, p.get_item_id, p.min_tier_id,
           coalesce(i.name, g.name) as scope, gi.name as get_name, t.name as tier,
           p.discount_pct::float, p.amount_off::float, p.bundle_price::float, p.buy_qty::float, p.free_qty::float,
           to_char(p.valid_from, 'YYYY-MM-DD') as valid_from, to_char(p.valid_to, 'YYYY-MM-DD') as valid_to,
           (select string_agg(case when pi.qty <> 1 then pi.qty::int || '× ' else '' end || x.name, ' + ' order by x.name)
              from promotion_item pi join item x on x.id = pi.item_id where pi.promotion_id = p.id) as bundle,
           coalesce((select json_agg(json_build_object('item_id', pi.item_id, 'qty', pi.qty::float)) from promotion_item pi where pi.promotion_id = p.id), '[]') as bundle_items,
           coalesce(u.used, 0)::int as used, coalesce(u.given, 0)::float as given, coalesce(u.free_units, 0)::float as free_units,
           case when not p.is_active then 'OFF' when p.valid_from > fn_shop_today() then 'PLANNED'
                when p.valid_to is not null and p.valid_to < fn_shop_today() then 'ENDED' else 'LIVE' end as state,
           greatest(0, fn_shop_today() - p.valid_from + 1) as days_gone,
           case when p.valid_to is null then null else p.valid_to - p.valid_from + 1 end as days_total
      from promotion p
      left join item i on i.id = p.item_id
      left join item_group g on g.id = p.item_group_id
      left join item gi on gi.id = p.get_item_id
      left join member_tier t on t.id = p.min_tier_id
      left join lateral (
        select count(distinct d.id) as used, sum(l.offer_discount_amount) as given,
               sum(l.base_qty) filter (where l.foc_reason_id is not null) as free_units
          from document_line l join document d on d.id = l.document_id
         where l.promotion_id = p.id and ${SALE}) u on true
     where p.company_id = ${co}
     order by (case when not p.is_active then 3 when p.valid_to is not null and p.valid_to < fn_shop_today() then 2
                    when p.valid_from > fn_shop_today() then 1 else 0 end), p.valid_from desc, p.code`) as unknown as OfferRow[];

  const [month] = await sql`
    select count(*)::int as bills,
           count(*) filter (where exists (select 1 from document_line l where l.document_id = d.id and l.promotion_id is not null))::int as with_offer,
           coalesce(sum(d.net_total) filter (where exists (select 1 from document_line l where l.document_id = d.id and l.promotion_id is not null)), 0)::float as offer_sales,
           coalesce((select sum(l.offer_discount_amount) from document_line l join document x on x.id = l.document_id
                      where x.company_id = ${co} and x.doc_type = 'SALES_INVOICE' and x.status = 'POSTED' and x.reverses_document_id is null
                        and x.doc_date >= date_trunc('month', fn_shop_today())), 0)::float as money_off,
           coalesce((select sum(l.base_qty) from document_line l join document x on x.id = l.document_id
                      where x.company_id = ${co} and x.doc_type = 'SALES_INVOICE' and x.status = 'POSTED' and x.reverses_document_id is null
                        and l.promotion_id is not null and l.foc_reason_id is not null
                        and x.doc_date >= date_trunc('month', fn_shop_today())), 0)::float as free_units
      from document d
     where d.company_id = ${co} and ${SALE} and d.doc_date >= date_trunc('month', fn_shop_today())`;

  const weeks = await sql`
    select to_char(w, 'YYYY-MM-DD') as week,
           coalesce((select sum(d.net_total) from document d
                      where d.company_id = ${co} and ${SALE} and d.doc_date >= w and d.doc_date < w + 7
                        and exists (select 1 from document_line l where l.document_id = d.id and l.promotion_id is not null)), 0)::float as value
      from (select g::date as w from generate_series(date_trunc('week', fn_shop_today())::date - 49, date_trunc('week', fn_shop_today())::date, interval '7 days') g) s`;
  return { offers, month, weeks: weeks as unknown as { week: string; value: number }[] };
}

export type MemberRow = {
  id: string; code: string; name: string; card: string; tier_id: string | null; tier: string | null; locked: boolean;
  spent: number; next_name: string | null; next_at: number | null; points: number; last_visit: string | null;
};

export async function membersSpace(co: string) {
  const tiers = await sql`
    select t.id, t.code, t.name, t.min_spend::float, t.discount_pct::float, t.points_per_1000::float, t.price_level_id, t.sort_order, t.is_active,
           pl.name as price_level
      from member_tier t left join price_level pl on pl.id = t.price_level_id
     where t.company_id = ${co} order by t.sort_order, t.min_spend`;
  const members = (await sql`
    with spend as (${SPEND_12M(co)}),
    pts as (select jl.partner_id, -sum(jl.base_amount)::float as held from journal_line jl
             where jl.company_id = ${co} and jl.account_id = fn_system_account(${co}, 'LOYALTY_POINTS_OUTSTANDING') group by jl.partner_id)
    select bp.id, bp.code, bp.name, bp.member_card_id as card, bp.member_tier_locked as locked,
           coalesce(bp.member_tier_id, (select x.id from member_tier x where x.company_id = ${co} and x.is_active order by x.sort_order, x.min_spend limit 1)) as tier_id,
           coalesce(sp.spent, 0)::float as spent, coalesce(pts.held, 0)::float as points,
           (select to_char(max(d.doc_date), 'YYYY-MM-DD') from document d where d.partner_id = bp.id and ${SALE}) as last_visit
      from business_partner bp
      left join spend sp on sp.partner_id = bp.id
      left join pts on pts.partner_id = bp.id
     where bp.company_id = ${co} and bp.is_customer and nullif(trim(bp.member_card_id), '') is not null and bp.code <> 'WALKIN'
     order by coalesce(sp.spent, 0) desc, bp.name`) as unknown as MemberRow[];
  const byId = new Map(tiers.map((t) => [t.id as string, t]));
  for (const m of members) {
    m.tier = (byId.get(m.tier_id ?? "")?.name as string) ?? null;
    // The next tier is above the one they hold, however they came to hold it.
    const floor = Math.max(m.spent, (byId.get(m.tier_id ?? "")?.min_spend as number) ?? 0);
    const next = tiers.find((t) => t.is_active && (t.min_spend as number) > floor);
    m.next_name = (next?.name as string) ?? null;
    m.next_at = (next?.min_spend as number) ?? null;
  }
  const [m] = await sql`
    select coalesce(sum(d.net_total), 0)::float as all_sales,
           coalesce(sum(d.net_total) filter (where nullif(trim(bp.member_card_id), '') is not null), 0)::float as member_sales
      from document d join business_partner bp on bp.id = d.partner_id
     where d.company_id = ${co} and ${SALE} and d.doc_date >= date_trunc('month', fn_shop_today())`;
  const months = await sql`
    select to_char(mo, 'YYYY-MM-DD') as month,
           coalesce(-sum(jl.base_amount) filter (where jl.base_amount < 0), 0)::float as earned,
           coalesce(sum(jl.base_amount) filter (where jl.base_amount > 0 and d.doc_type = 'CUSTOMER_RECEIPT'), 0)::float as spent,
           coalesce(sum(jl.base_amount) filter (where jl.base_amount > 0 and d.doc_type <> 'CUSTOMER_RECEIPT'), 0)::float as lapsed
      from generate_series(date_trunc('month', fn_shop_today())::date - interval '5 months', date_trunc('month', fn_shop_today())::date, interval '1 month') mo
      left join journal_entry je on je.company_id = ${co} and je.entry_date >= mo and je.entry_date < mo + interval '1 month'
      left join journal_line jl on jl.journal_entry_id = je.id and jl.account_id = fn_system_account(${co}, 'LOYALTY_POINTS_OUTSTANDING')
      left join document d on d.journal_entry_id = je.id
     group by mo order by mo`;
  const [year] = await sql`
    select coalesce(-sum(jl.base_amount) filter (where jl.base_amount < 0), 0)::float as earned,
           coalesce(sum(jl.base_amount) filter (where jl.base_amount > 0), 0)::float as used
      from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
     where jl.company_id = ${co} and jl.account_id = fn_system_account(${co}, 'LOYALTY_POINTS_OUTSTANDING')
       and je.entry_date >= date_trunc('year', fn_shop_today())`;
  return { tiers, members, month: m, months: months as unknown as { month: string; earned: number; spent: number; lapsed: number }[], year };
}
