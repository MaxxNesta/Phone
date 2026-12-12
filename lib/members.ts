import type { Sql, TransactionSql } from "postgres";
import { sql } from "./db";
import { postJournalVoucher } from "./posting";
import { tierOf } from "./offers";

/**
 * Members (0271): tiers by what a card holder spent in the last 12 months,
 * points earned on what they pay, and points that lapse when a member stops
 * buying. Points are money in the books, so the balance is read from the
 * ledger (2270 by customer), never kept beside it.
 */

const role = async (db: Sql | TransactionSql, co: string, r: string) =>
  (await db`select fn_system_account(${co}, ${r}) as a`)[0].a as string;

export type LoyaltySetting = { pointValue: number; lapseMonths: number; reviewedFor: string | null };

export async function loyaltySetting(co: string, db: Sql | TransactionSql = sql): Promise<LoyaltySetting> {
  const [s] = await db`
    select point_value::float as v, lapse_months as m, to_char(reviewed_for, 'YYYY-MM-DD') as r
      from loyalty_setting where company_id = ${co}`;
  return { pointValue: s?.v ?? 1, lapseMonths: s?.m ?? 12, reviewedFor: s?.r ?? null };
}

/** What each customer spent in the last 12 months: sales less returns and credit notes, opening balances left out. */
export const SPEND_12M = (co: string) => sql`
  select d.partner_id,
         sum(case when d.doc_type = 'SALES_INVOICE' then d.net_total else -d.net_total end)::float as spent
    from document d
   where d.company_id = ${co} and d.status = 'POSTED' and d.opening_batch_id is null and d.reverses_document_id is null
     and d.doc_type in ('SALES_INVOICE', 'SALES_RETURN', 'CREDIT_NOTE')
     and d.doc_date > fn_shop_today() - interval '12 months'
   group by d.partner_id`;

/** A customer's points, in money (2270 credit by customer). */
export async function pointsHeld(db: Sql | TransactionSql, co: string, partnerId: string): Promise<number> {
  const [r] = await db`
    select -coalesce(sum(jl.base_amount), 0)::float as held
      from journal_line jl
     where jl.company_id = ${co} and jl.partner_id = ${partnerId}
       and jl.account_id = fn_system_account(${co}, 'LOYALTY_POINTS_OUTSTANDING')`;
  return Math.max(0, Math.round((r?.held ?? 0) * 100) / 100);
}

/**
 * Points for a till sale, posted in the sale's own transaction and owned by
 * it, so voiding the sale takes them back. Earned on what the member paid,
 * less anything paid with points. Returns the money value booked.
 */
export async function earnPoints(tx: TransactionSql, p: {
  companyId: string; partnerId: string; saleId: string; docNo: string; docDate: string;
  locationId: string; base: number;
}): Promise<number> {
  const tier = await tierOf(tx as never, p.companyId, p.partnerId);
  if (!tier || !(tier.pointsPer1000 > 0) || !(p.base > 0)) return 0;
  const { pointValue } = await loyaltySetting(p.companyId, tx);
  const points = Math.floor((p.base / 1000) * tier.pointsPer1000);
  const value = Math.round(points * pointValue * 100) / 100;
  if (!(value > 0)) return 0;
  const v = await postJournalVoucher({
    companyId: p.companyId, docDate: p.docDate, locationId: p.locationId, partnerId: p.partnerId,
    memo: `Points earned on ${p.docNo} (${points.toLocaleString("en-US")})`, reference: p.docNo,
    lines: [
      { accountId: await role(tx, p.companyId, "LOYALTY_POINTS_DEFERRED"), amount: value, partnerId: p.partnerId },
      { accountId: await role(tx, p.companyId, "LOYALTY_POINTS_OUTSTANDING"), amount: -value, partnerId: p.partnerId },
    ],
  }, tx);
  await tx`update document set lifecycle_owner_id = ${p.saleId}, source_document_id = ${p.saleId} where id = ${v.id}`;
  return value;
}

/**
 * Once a month (the first time anything asks after the 1st): move each card
 * holder to the tier their last 12 months of spending reaches, unless their
 * tier was set by hand, and let the points of members who bought nothing for
 * lapse_months lapse (Dr 2270, Cr 4192). `force` runs it again now.
 * Never throws into a page: a failure is logged and tried again next time.
 */
export async function reviewTiers(co: string, force = false): Promise<{ moved: number; lapsed: number } | null> {
  try {
    const [due] = await sql`
      select (s.reviewed_for is null or s.reviewed_for < date_trunc('month', fn_shop_today())::date) as due
        from loyalty_setting s where s.company_id = ${co}`;
    if (!due || (!due.due && !force)) return null;
    return await sql.begin(async (tx) => {
      const [s] = await tx`
        select reviewed_for < date_trunc('month', fn_shop_today())::date or reviewed_for is null as due,
               lapse_months, to_char(fn_shop_today(), 'YYYY-MM-DD') as today
          from loyalty_setting where company_id = ${co} for update`;
      if (!s.due && !force) return null;
      const moved = await tx`
        with spend as (${SPEND_12M(co)}),
        best as (
          select bp.id,
                 (select t.id from member_tier t
                   where t.company_id = ${co} and t.is_active and t.min_spend <= coalesce(sp.spent, 0)
                   order by t.min_spend desc, t.sort_order desc limit 1) as tier
            from business_partner bp left join spend sp on sp.partner_id = bp.id
           where bp.company_id = ${co} and nullif(trim(bp.member_card_id), '') is not null
             and not bp.member_tier_locked)
        update business_partner bp set member_tier_id = best.tier
          from best where bp.id = best.id and bp.member_tier_id is distinct from best.tier
        returning bp.id`;

      const pts = await role(tx, co, "LOYALTY_POINTS_OUTSTANDING");
      const deferred = await role(tx, co, "LOYALTY_POINTS_DEFERRED");
      const idle = await tx`
        select jl.partner_id, -sum(jl.base_amount)::float as held,
               (select d.location_id from document d
                 where d.partner_id = jl.partner_id and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED'
                 order by d.doc_date desc limit 1) as location_id
          from journal_line jl
         where jl.company_id = ${co} and jl.account_id = ${pts} and jl.partner_id is not null
         group by jl.partner_id
        having -sum(jl.base_amount) > 0.005
           and not exists (select 1 from document d
                            where d.partner_id = jl.partner_id and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED'
                              and d.doc_date > fn_shop_today() - make_interval(months => ${s.lapse_months}::int))`;
      for (const r of idle) {
        await postJournalVoucher({
          companyId: co, docDate: s.today, locationId: r.location_id ?? null, partnerId: r.partner_id,
          memo: `Points lapsed: nothing bought in ${s.lapse_months} months`,
          lines: [
            { accountId: pts, amount: r.held, partnerId: r.partner_id },
            { accountId: deferred, amount: -r.held, partnerId: r.partner_id },
          ],
        }, tx);
      }
      await tx`update loyalty_setting set reviewed_for = date_trunc('month', fn_shop_today())::date where company_id = ${co}`;
      return { moved: moved.length, lapsed: idle.length };
    });
  } catch (e) {
    console.error("member tier review failed", e);
    return null;
  }
}
