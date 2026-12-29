import { sql } from "./db";
import { getHealth } from "./queries";
import { reconciliationReport } from "./fa-reports";
import { getIndirectCashFlow } from "./indirect-cash-flow";

/**
 * Accounts that sit under a fixed asset heading but are not classified the
 * way IAS 7 needs: a heading holding a subcategory's cost or accumulated
 * account is investing / fixed asset; one holding its expense account is
 * operating / non-cash (added back). A heading that holds both kinds is
 * ambiguous and is left alone. Catches "Accumulated Dep; Gun" added to the
 * chart before its subcategory exists.
 */
export function chartMisfits(co: string, accountId?: string) {
  return sql`
    with fa as (
      select asset_account_id as id, 'FIX' as r from fa_category where company_id = ${co}
      union all select accum_account_id, 'FIX' from fa_category where company_id = ${co}
      union all select expense_account_id, 'DEP' from fa_category where company_id = ${co}
    ), heads as (
      select a.parent_id, min(fa.r) as r from fa join account a on a.id = fa.id
       where a.parent_id is not null group by a.parent_id having count(distinct fa.r) = 1
    )
    select a.id, a.code, a.name, a.cash_flow_class, a.indirect_role, h.r,
           case h.r when 'FIX' then 'INVESTING' else 'OPERATING' end as want_class,
           case h.r when 'FIX' then 'FIXED_ASSET' else 'NON_CASH' end as want_role
      from account a join heads h on h.parent_id = a.parent_id
     where a.company_id = ${co} and a.is_postable and a.is_active
       ${accountId ? sql`and a.id = ${accountId}` : sql``}
       and (a.cash_flow_class is distinct from case h.r when 'FIX' then 'INVESTING' else 'OPERATING' end
         or a.indirect_role is distinct from case h.r when 'FIX' then 'FIXED_ASSET' else 'NON_CASH' end)
     order by a.code`;
}

export type Check = {
  key: string; group: "ledger" | "stock" | "chart" | "assets" | "cash";
  ok: boolean; figure: string; unit: string; href: string;
};

/** Every check, run live. "ok" means the query that looks for a break found none. */
export async function booksHealth(co: string, opts: { assets: boolean; cashFlow: boolean }) {
  const [today] = await sql`select to_char(fn_shop_today(), 'YYYY-MM-DD') as d, to_char(date_trunc('year', fn_shop_today()), 'YYYY-MM-DD') as y`;
  const to = today.d as string, from = today.y as string;
  const [health, [tb], [je], [inv], misfits, [gain], [review], cats] = await Promise.all([
    getHealth(co),
    sql`select coalesce(sum(balance) filter (where balance > 0), 0)::float as dr, coalesce(-sum(balance) filter (where balance < 0), 0)::float as cr
          from v_trial_balance where company_id = ${co}`,
    sql`select count(*)::int as n from journal_entry where company_id = ${co} and entry_date >= ${from}::date`,
    // v_check_inventory_reconciliation's two sides, shown even when they agree.
    sql`select (select coalesce(sum(total_cost), 0) from stock_movement where company_id = ${co})::float as stock,
               (select coalesce(sum(jl.base_amount), 0) from journal_line jl
                 where jl.company_id = ${co} and jl.account_id in
                   (select account_id from account_determination where company_id = ${co} and role = 'INVENTORY'
                    union select account_id from system_account where company_id = ${co} and role in ('GOODS_TO_CUSTOMERS', 'GOODS_BETWEEN_BRANCHES')))::float as gl`,
    chartMisfits(co),
    // The gain account, the top heading it sits under, and the Other Income heading it belongs under.
    sql`with recursive up as (select a.id, a.parent_id, a.code, a.name, 0 as depth from fa_setting s join account a on a.id = s.gain_account_id where s.company_id = ${co}
                              union all select p.id, p.parent_id, p.code, p.name, up.depth + 1 from account p join up on p.id = up.parent_id)
        select count(*) > 0 as set, coalesce(bool_or(code in ('4-OI', '7')), false) as other,
               (select code || ' ' || name from up where depth = 0) as account,
               (select code || ' ' || name from up where parent_id is null) as heading,
               (select code || ' ' || name from account where company_id = ${co} and code in ('4-OI', '7') order by code = '7' desc limit 1) as target,
               exists (select 1 from account where company_id = ${co} and code in ('4-OI', '7')) as has_group from up`,
    sql`select count(*)::int as n, (select count(*)::int from account where company_id = ${co} and is_postable and is_active) as total
          from account where company_id = ${co} and is_postable and is_active and not cash_flow_confirmed`,
    opts.assets ? sql`select count(*)::int as n from fa_category where company_id = ${co}` : Promise.resolve([{ n: 0 }]),
  ]);
  const hasAssets = opts.assets && Number(cats[0].n) > 0;
  const [recon, cash] = await Promise.all([
    hasAssets ? reconciliationReport(co, { from, to, branches: null }) : Promise.resolve([]),
    opts.cashFlow ? getIndirectCashFlow(co, from, to, null) : Promise.resolve(null),
  ]);
  const off = (recon as { difference: string; category: string }[]).filter((r) => Math.abs(Number(r.difference)) >= 0.005);
  const gainOk = !gain.set || !gain.has_group || gain.other;

  const checks: Check[] = [
    { key: "trialBalance", group: "ledger", ok: health.trialBalance === 0, figure: String(Math.abs(health.trialBalance)), unit: "mmkOff", href: "/ledger" },
    { key: "journal", group: "ledger", ok: health.unbalanced === 0, figure: String(health.unbalanced), unit: "unbalanced", href: "/finance/journal" },
    { key: "stock", group: "stock", ok: health.inventoryBreaks === 0, figure: String(Math.round(Math.abs(inv.gl - inv.stock))), unit: "difference", href: "/inventory" },
    { key: "chartClass", group: "chart", ok: misfits.length === 0, figure: String(misfits.length), unit: "toFix", href: "/settings/accounts" },
    { key: "gainAccount", group: "chart", ok: gainOk, figure: gainOk ? "0" : "1", unit: "toFix", href: "/fixed-assets/settings" },
    ...(hasAssets ? [{ key: "assets", group: "assets" as const, ok: off.length === 0, figure: String(off.length), unit: "rowsOff", href: "/fixed-assets/reports?report=reconciliation" }] : []),
    ...(cash ? [{ key: "cashFlow", group: "cash" as const, ok: Math.abs(cash.difference) < 0.5, figure: String(Math.round(Math.abs(cash.difference))), unit: "mmkOff", href: `/finance/cash-flow` }] : []),
  ];

  const byCategory = new Map<string, boolean>();
  for (const r of recon as { difference: string; category: string }[])
    for (const name of r.category.split(", ")) byCategory.set(name, (byCategory.get(name) ?? true) && Math.abs(Number(r.difference)) < 0.005);

  return {
    from, to, checks,
    tb: { dr: tb.dr as number, cr: tb.cr as number },
    entries: je.n as number,
    gain: { account: gain.account as string | null, heading: gain.heading as string | null, target: gain.target as string | null },
    stock: { value: inv.stock as number, gl: inv.gl as number },
    misfits: misfits as unknown as { id: string; code: string; name: string; cash_flow_class: string | null; indirect_role: string | null; r: string }[],
    accounts: { total: review.total as number, suggested: review.n as number },
    assetCats: [...byCategory].map(([name, ok]) => ({ name, ok })),
    cash: cash ? { begin: cash.beginningCash, change: cash.netChange, end: cash.endingCash } : null,
  };
}
