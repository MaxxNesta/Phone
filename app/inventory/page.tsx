import { lowStockToday } from "@/lib/replenish-data";
import { lowStockHref, planIncludes } from "@/lib/plans";
import { getCompany } from "@/lib/queries";
import { packsOfItems, onHandInUnits } from "@/lib/item-packs";
import { unitPacksOn } from "@/lib/features";
import { seenLocations, seenRows } from "@/lib/branch-scope";
import Link from "next/link";
import { Box, Layers, Wallet, AlertTriangle, Search, Download, ChevronRight, CalendarClock, Repeat, Hourglass, ArrowRight } from "lucide-react";
import { agingReport, bucketRanges } from "@/lib/aging";
import { sql } from "@/lib/db";
import { requirePermission, can } from "@/lib/auth";
import { inventorySummary, catalogFacets, stripCost, foldToModels } from "@/lib/phone";
import { HelpHint } from "@/components/help-hint";
import { CatalogFilterFields, catalogSelection } from "@/components/catalog-filters";
import { AutoApply } from "@/components/auto-apply";
import { ShareDonut, MeasureBars } from "@/components/charts";
import { ChartTools } from "@/components/chart-tools";
import { StockTrend } from "@/components/stock-trend";
import { money } from "@/lib/format";
import { compact } from "@/components/stat";
import { paginate } from "@/lib/paging";
import { Pager } from "@/components/pager";
import { getTranslations } from "next-intl/server";

export async function generateMetadata() {
  return { title: (await getTranslations("nav"))("inventory") };
}

const TYPE: Record<string, [string, string]> = {
  GOODS_RECEIPT: ["GR", "ok"], SALES_INVOICE: ["Sale", "posted"], DELIVERY: ["Sale", "posted"],
  STOCK_TRANSFER: ["Transfer", "draft"], STOCK_ADJUSTMENT: ["Adjustment", "warn"],
  SALES_RETURN: ["Return", "warn"], PURCHASE_RETURN: ["To supplier", "warn"], BASKET_MADE: ["Bundled", "draft"], BASKET_OPENED: ["Unbundled", "draft"],
};

type Search = Record<string, string | undefined>;
/** The trend's month keys, oldest first. */
const trendRowsMonths = (rows: { month: string }[]) => rows.map((r) => r.month);
/** The query string a link or form carries, minus the keys it replaces. */
const qsWithout = (sp: Search, drop: string[], add: Record<string, string> = {}) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (v && !drop.includes(k)) q.set(k, v);
  for (const [k, v] of Object.entries(add)) q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : "";
};
/** The other form's choices, carried as hidden fields so each form keeps both. */
const Carry = ({ sp, keys }: { sp: Search; keys: string[] }) => (
  <>{keys.filter((k) => sp[k]).map((k) => <input key={k} type="hidden" name={k} value={sp[k]} />)}</>
);

/**
 * Inventory summary: what is on the shelves, what it is worth, and where it
 * is running out — for the branch and warehouse chosen at the top.
 *
 * The cards and charts answer for the whole of that branch; the search and
 * filters in Stock by product narrow only the table, so looking for one model
 * never makes the overview look as though the rest of the stock vanished.
 */
export default async function InventorySummary({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requirePermission("inventory.view");
  const t = await getTranslations("inventory");
  const c = await getTranslations("common");
  const tx = await getTranslations("inventoryUi");
  const sp = await searchParams;
  const co = user.companyId;
  const seeCost = can(user, "cost.view");
  const company = await getCompany();
  // The one full low-stock list lives on the Stock page; these are a preview of it.
  // Only "review and order" leads to the planner, where the package has one.
  const lowHref = "/items/stock#low-stock";
  const orderHref = company ? lowStockHref(company.plan) : "/items/stock";
  // Turnover, days of stock and stock cover: Standard and Advanced.
  const analysis = !company || planIncludes(company.plan, "inventory_analysis");
  // Low-stock alerts: Standard and Advanced (2026-11-25). Essential sees in stock and out of stock only.
  const alerts = !company || planIncludes(company.plan, "low_stock_alerts");

  // The warehouses this person may see, each with the branch it belongs to.
  const seen = await seenLocations();
  // A warehouse's bins (quarantine 0218, on the way 0300) are part of it, not a
  // warehouse of its own: it is never offered here, and its stock counts in
  // the warehouse it sits in.
  const allLocs = (await seenRows((await sql`
    select w.id, w.name, b.id as branch_id, b.name as branch_name
      from location w left join location b on b.id = w.parent_id
     where w.company_id = ${co} and w.is_stock_location and w.is_active and not w.is_quarantine and not w.is_transit
     order by b.code nulls first, w.code`) as unknown as Record<string, unknown>[], "id")) as any[];
  const bins = await sql`select id, parent_id from location where company_id = ${co} and (is_quarantine or is_transit)`;
  const withBins = (ids: string[]) => [...ids, ...bins.filter((b) => ids.includes(b.parent_id as string)).map((b) => b.id as string)];
  const branchOpts = [...new Map(allLocs.filter((l) => l.branch_id)
    .map((l) => [l.branch_id, { id: l.branch_id as string, name: l.branch_name as string }])).values()];
  const branch = branchOpts.some((b) => b.id === sp.branch) ? sp.branch! : "";
  const whOpts = branch ? allLocs.filter((l) => l.branch_id === branch) : allLocs;
  const warehouse = whOpts.some((l) => l.id === sp.wh) ? sp.wh! : "";
  // Where the figures come from: one warehouse, a branch's warehouses, or all seen.
  const scope = { locationId: undefined as string | undefined,
    locs: warehouse ? withBins([warehouse]) : branch ? withBins(whOpts.map((l) => l.id as string)) : seen };

  const facetsP = catalogFacets(co, sp.category || undefined, sp.brand || undefined);
  // The cards and the table read the same catalogue; only a filter on the
  // table makes it a second question. Unfiltered, it is answered once.
  const overviewP = inventorySummary(co, { ...scope, combine: true });
  const tableFiltered = Boolean(sp.q || sp.category || sp.status || sp.model || sp.brand
    || Object.keys(sp).some((k) => k.startsWith("a_") && sp[k]));
  const at = scope.locationId ? sql`and jl.location_id = ${scope.locationId}` : scope.locs ? sql`and jl.location_id = any(${scope.locs})` : sql``;
  // What of it waits in quarantine: still stock, not for sale.
  const quarantineP = sql`
    select coalesce(sum(qty_on_hand), 0)::float as units, coalesce(sum(value_on_hand), 0)::float as value
      from v_stock_on_hand
     where company_id = ${co} and is_quarantine ${scope.locs ? sql`and location_id = any(${scope.locs})` : sql``}`;
  const mvAt = scope.locs ? sql`and sm.location_id = any(${scope.locs})` : sql``;
  const [overview, table, facets, aging, groups, trend, flow, catTrend] = await Promise.all([
    overviewP,
    tableFiltered ? facetsP.then((f) => inventorySummary(co, {
      ...scope, combine: true, q: sp.q || undefined, groupId: sp.category || undefined, ...catalogSelection(sp, f),
    })) : overviewP,
    facetsP,
    // The shop's own age groups (Inventory Aging settings), for the bar.
    agingReport(co, seen, { branchId: branch || undefined }),
    sql`select id, name from item_group where company_id = ${co} and parent_id is null order by name`,
    // Each month: what the shelves were worth at its end, what came in, and
    // what went out as cost of sales. One pass over the ledger, grouped by
    // month, rather than a separate scan per month.
    seeCost ? sql`
      with months as (
        select generate_series(date_trunc('month', fn_shop_today()) - interval '11 months',
                               date_trunc('month', fn_shop_today()), interval '1 month')::date as m),
      entry as (
        select date_trunc('month', je.entry_date)::date as mon, je.source_type,
               sum(jl.base_amount) filter (where a.subledger = 'INVENTORY') as inv_net,
               sum(jl.base_amount) filter (where a.subledger = 'INVENTORY' and jl.base_amount > 0) as inv_in,
               sum(jl.base_amount) filter (where a.account_type = 'COGS') as cogs
          from journal_line jl
          join account a on a.id = jl.account_id
          join journal_entry je on je.id = jl.journal_entry_id
         where jl.company_id = ${co} and (a.subledger = 'INVENTORY' or a.account_type = 'COGS')
           and je.entry_date < date_trunc('month', fn_shop_today()) + interval '1 month'
           ${at}
         group by je.id),
      -- Moved between the places shown is not stock coming in: a transfer adds only what crossed over.
      agg as (
        select mon, sum(inv_net) as inv_net, sum(case when source_type in ('STOCK_TRANSFER', 'BASKET_MADE', 'BASKET_OPENED') then greatest(inv_net, 0) else inv_in end) as inv_in, sum(cogs) as cogs
          from entry group by mon),
      base as (select coalesce(sum(inv_net), 0) as b from agg where mon < (select min(m) from months))
      select to_char(months.m, 'YYYY-MM') as month,
             (base.b + sum(coalesce(agg.inv_net, 0)) over (order by months.m))::float as value,
             coalesce(agg.inv_in, 0)::float as received,
             coalesce(agg.cogs, 0)::float as cogs
        from months cross join base left join agg on agg.mon = months.m
       order by months.m` : Promise.resolve([]),
    // Turnover over the last 90 days: cost of goods sold against the average
    // of what the shelves were worth at the start and now.
    seeCost ? sql`
      select coalesce((select sum(jl.base_amount) from journal_line jl join account a on a.id = jl.account_id
                         join journal_entry je on je.id = jl.journal_entry_id
                        where jl.company_id = ${co} and a.account_type = 'COGS' ${at}
                          and je.entry_date > fn_shop_today() - 90 and je.entry_date <= fn_shop_today()), 0)::float as cogs,
             coalesce((select sum(jl.base_amount) from journal_line jl join account a on a.id = jl.account_id
                         join journal_entry je on je.id = jl.journal_entry_id
                        where jl.company_id = ${co} and a.subledger = 'INVENTORY' ${at}
                          and je.entry_date <= fn_shop_today() - 90), 0)::float as opening,
             coalesce((select sum(jl.base_amount) from journal_line jl join account a on a.id = jl.account_id
                         join journal_entry je on je.id = jl.journal_entry_id
                        where jl.company_id = ${co} and a.subledger = 'INVENTORY' ${at}
                          and je.entry_date <= fn_shop_today()), 0)::float as closing` : Promise.resolve([]),
    // Each top category's value at each month end, for the trend lines: one
    // pass over stock movements grouped by month and category, then a running
    // sum. Movements add up to the same stock value as the ledger.
    seeCost ? sql`
      with months as (
        select generate_series(date_trunc('month', fn_shop_today()) - interval '11 months',
                               date_trunc('month', fn_shop_today()), interval '1 month')::date as m),
      cat as (
        select i.id as item_id, coalesce(gp.name, g.name) as cat
          from item i join item_group g on g.id = i.item_group_id
          left join item_group gp on gp.id = g.parent_id
         where i.company_id = ${co}),
      mv as (
        select date_trunc('month', sm.movement_date)::date as mon, c.cat, sum(sm.total_cost) as v
          from stock_movement sm join cat c on c.item_id = sm.item_id
         where sm.company_id = ${co}
           and sm.movement_date < date_trunc('month', fn_shop_today()) + interval '1 month'
           ${mvAt}
         group by 1, 2),
      cats as (select distinct cat from mv),
      base as (select cat, sum(v) as b from mv where mon < (select min(m) from months) group by 1)
      select to_char(months.m, 'YYYY-MM') as mon, cats.cat,
             (coalesce(base.b, 0) + sum(coalesce(mv.v, 0)) over (partition by cats.cat order by months.m))::float as value
        from months cross join cats
        left join base on base.cat = cats.cat
        left join mv on mv.mon = months.m and mv.cat = cats.cat
       order by 1, 2` : Promise.resolve([]),
  ]);
  const trendMonths = trendRowsMonths(trend as { month: string }[]);
  const catLines = [...(catTrend as { mon: string; cat: string; value: number }[]).reduce((m, r) => {
    const arr = m.get(r.cat) ?? trendMonths.map(() => 0);
    const i = trendMonths.indexOf(r.mon);
    if (i >= 0) arr[i] = Number(r.value);
    return m.set(r.cat, arr);
  }, new Map<string, number[]>())].map(([name, values]) => ({ name, values }));
  const trendRows = (trend as { month: string; value: number; received: number; cogs: number }[]).map((t) => ({
    month: t.month, value: Number(t.value), received: Number(t.received), cogs: Math.abs(Number(t.cogs)),
  }));
  const valNow = trendRows.at(-1)?.value ?? 0;
  const valPrev = trendRows.at(-2)?.value ?? 0;
  const valStart = trendRows[0]?.value ?? 0;
  const sumIn = trendRows.reduce((t, r) => t + r.received, 0);
  const sumOut = trendRows.reduce((t, r) => t + r.cogs, 0);
  const pctMove = (now: number, then: number) => {
    if (!then) return null;
    const p = ((now - then) / Math.abs(then)) * 100;
    return { text: `${p >= 0 ? "▲" : "▼"} ${Math.abs(p).toFixed(1)}%`, good: p >= 0 };
  };
  const f0 = (flow as any[])[0];
  const avgInv = f0 ? (Number(f0.opening) + Number(f0.closing)) / 2 : 0;
  const turnover = f0 && avgInv > 0 ? Number(f0.cogs) / avgInv : null;
  const dio = turnover && turnover > 0 ? 90 / turnover : null;
  // The aging bar, by value where cost may be seen, by units otherwise.
  const age4 = [0, 1, 2, 3].map((b) => aging.rows.reduce((s, r) => s + Number((seeCost ? r.value4 : r.units4)[b]), 0));
  const ageTotal = age4.reduce((s, v) => s + v, 0);
  const ranges = bucketRanges(aging.rules.thresholds);

  // Cost is rendered only for cost.view, and not sent to anyone else either.
  // The summary is by product model; each variant has its own page (Stock).
  const [quarantine] = await quarantineP;
  const all = stripCost(foldToModels(overview.rows as any[]), seeCost) as any[];
  const rows = (stripCost(foldToModels(table.rows as any[]), seeCost) as any[])
    .filter((r) => !sp.status || r.status === sp.status);
  const onHand = all.filter((r) => Number(r.qty) > 0);
  const named = onHand.filter((r) => r.tracks_serial).reduce((s, r) => s + Number(r.qty), 0);
  const counted = onHand.filter((r) => !r.tracks_serial).reduce((s, r) => s + Number(r.qty), 0);
  const totalValue = all.reduce((s, r) => s + Number(r.value ?? 0), 0);
  const low = all.filter((r) => r.status === "LOW");
  const out = all.filter((r) => r.status === "OUT");
  const healthy = all.filter((r) => r.status === "HEALTHY");
  /* The alert preview is the Stock page's own list — the same products, the
     same reorder points — not the by-model catalogue status above. Already
     read once this request by inventorySummary, so this costs nothing. */
  const alert = (await lowStockToday(co)).rows;
  const alertLow = alert.filter((r) => r.reason === "below_reorder");
  const alertOut = alert.filter((r) => r.reason === "out_of_stock");

  // By top category, biggest first: value for the donut, units for the bars,
  // in the same order so a category keeps its colour across both.
  const cats = [...onHand.reduce((m, r) => {
    const k = r.top_category ?? r.category ?? tx("other");
    const e = m.get(k) ?? { value: 0, qty: 0 };
    e.value += Number(r.value ?? 0); e.qty += Number(r.qty);
    return m.set(k, e);
  }, new Map<string, { value: number; qty: number }>())]
    .map(([name, e]) => ({ name, ...e }))
    .sort((a, b) => (seeCost ? b.value - a.value : b.qty - a.qty));
  const top = cats.slice(0, 7);
  const rest = cats.slice(7);
  const donut = [...top.map((x) => ({ id: x.name, name: x.name, revenue: x.value })),
    ...(rest.length ? [{ id: "rest", name: tx("otherCategories", { n: rest.length }), revenue: rest.reduce((s, x) => s + x.value, 0), rest: true }] : [])];
  const bars = [...top.map((x) => ({ label: x.name, value: x.qty })),
    ...(rest.length ? [{ label: tx("otherN", { n: rest.length }), value: rest.reduce((s, x) => s + x.qty, 0) }] : [])];

  // The table: what is on the shelf, unless asked for the whole catalogue.
  const allItems = sp.all === "1" || sp.status === "OUT";
  const shown = allItems ? [...rows] : rows.filter((r) => Number(r.qty) > 0 || Number(r.reserved) > 0);
  const SORTS: Record<string, { num: boolean; v: (r: any) => number | string }> = {
    product: { num: false, v: (r) => String(r.model).toLowerCase() },
    onhand: { num: true, v: (r) => Number(r.qty) },
    category: { num: false, v: (r) => String(r.category ?? "").toLowerCase() },
    reserved: { num: true, v: (r) => Number(r.reserved) },
    available: { num: true, v: (r) => Number(r.available) },
    cost: { num: true, v: (r) => Number(r.avg_cost ?? -1) },
    value: { num: true, v: (r) => Number(r.value) },
    status: { num: false, v: (r) => ({ OUT: 0, LOW: 1, HEALTHY: 2 } as Record<string, number>)[r.status] ?? 3 },
  };
  if (!seeCost) { delete SORTS.cost; delete SORTS.value; }
  const sortKey = sp.sort && SORTS[sp.sort] ? sp.sort : null;
  const sortDir = sp.dir === "asc" || sp.dir === "desc" ? sp.dir : sortKey && SORTS[sortKey].num ? "desc" : "asc";
  if (sortKey) {
    const { v } = SORTS[sortKey];
    shown.sort((a, b) => { const x = v(a), y = v(b); const k = x < y ? -1 : x > y ? 1 : 0; return sortDir === "asc" ? k : -k; });
  }
  const Th = ({ k, label, num }: { k: string; label: string; num?: boolean }) => (
    <th className={num ? "num" : undefined} aria-sort={sortKey === k ? (sortDir === "asc" ? "ascending" : "descending") : undefined}>
      <Link href={`/inventory${qsWithout(sp, ["sort", "dir", "page"], {
        sort: k, dir: sortKey === k ? (sortDir === "asc" ? "desc" : "asc") : SORTS[k].num ? "desc" : "asc" })}`}
        className="sortbtn" scroll={false}>
        {label}
        {sortKey === k
          ? <span className="sortmark on" aria-hidden="true">{sortDir === "asc" ? "↑" : "↓"}</span>
          : <span className="sortmark" aria-hidden="true">↕</span>}
      </Link>
    </th>
  );
  const pg = paginate(shown, sp.page);
  // On hand in the units it was bought in. Variants pack differently, so a model of many says pieces only.
  const packs = await packsOfItems(unitPacksOn(company) ? pg.rows.filter((r) => r.variants === 1).map((r) => r.id as string) : []);
  const packed = pg.rows.filter((r) => packs.get(r.id as string)?.packs.length);
  const unitsOf = await onHandInUnits(packed.map((r) => ({ id: r.id as string, qty: Number(r.qty) })), packs, (loc) => !scope.locs || scope.locs.includes(loc));
  const inItsUnits = (r: { id: string; qty: unknown }) => {
    const n = Number(r.qty).toLocaleString("en-US"), counts = unitsOf.get(r.id), p = packs.get(r.id);
    if (!counts || !p) return n;
    const each = [...p.packs.map((x) => x.code), p.base].filter((u) => counts[u]).map((u) => `${counts[u].toLocaleString("en-US")} ${u}`);
    return <>{each.join(" · ") || `0 ${p.base}`}{p.packs.some((x) => counts[x.code]) && <div className="subline">= {n} {p.base}</div>}</>;
  };
  const asOf = new Date().toLocaleString("en-GB", { timeZone: "Asia/Yangon", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
  const statusPill = (s: string) => (
    <span className={`inv-status ${s === "HEALTHY" ? "ok" : s === "LOW" ? "low" : "out"}`}>
      {s === "HEALTHY" ? tx("inStock") : s === "LOW" ? c("lowStock") : c("outOfStock")}
    </span>
  );
  /** The Stock page's card: a quiet icon, the figure, and a "?" for the detail. */
  const kpi = (icon: React.ReactNode, label: string, value: React.ReactNode, hint: string, bad = false, href?: string) => {
    const body = (
      <>
        <span className="kpi-icon" style={{ color: "var(--ink)", background: "var(--line-soft)" }}>{icon}</span>
        <span className="kpi-body">
          <span className="kpi-label">{label} <HelpHint label={label}>{hint}</HelpHint></span>
          <span className="kpi-value" style={{ color: bad ? "var(--bad)" : undefined }}>{value}</span>
        </span>
      </>
    );
    return href ? <Link href={href} className="kpi">{body}</Link> : <div className="kpi">{body}</div>;
  };
  const TABLE_KEYS = ["q", "category", "brand", "model", "status", "all", "sort", "dir"];

  return (
    <div className="inv">
      <div className="inv-head">
        <div>
          <h1>{t("sum.title")} <HelpHint label={tx("aboutLabel")}>{tx("aboutText")}</HelpHint></h1>
        </div>
        {/* Where: branch and warehouse, for everything on the page. */}
        <form method="get" className="inv-scope">
          <Carry sp={sp} keys={TABLE_KEYS} />
          {branchOpts.length > 1 && (
            <select name="branch" defaultValue={branch} aria-label={tx("branch")}>
              <option value="">{tx("allBranches")}</option>
              {branchOpts.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          {whOpts.length > 1 && (
            <select name="wh" defaultValue={warehouse} aria-label={c("warehouse")}>
              <option value="">{tx("allWarehouses")}</option>
              {whOpts.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          )}
          <span className="inv-asof"><CalendarClock size={15} aria-hidden="true" /> {tx("asOf", { when: asOf })}</span>
          <AutoApply />
          <button className="btn ghost" data-apply>{c("filterBtn")}</button>
        </form>
      </div>

      {/* One card for the headline figures, as on the aging and receivables pages (2026-12-04). */}
      <section className="card ax-top">
        <div className="ax-sum">
          <div className="ax-sum-main">
            <span className="page-sub">{seeCost ? tx("stockAtCost") : tx("unitsOnHand")}</span>
            <span className="ax-big">{seeCost ? money(totalValue) : (named + counted).toLocaleString("en-US")}<small>{seeCost ? "MMK" : tx("units")}</small></span>
          </div>
          <div className="ax-facts">
            {seeCost && <span><small>{tx("unitsOnHand")}</small><b>{(named + counted).toLocaleString("en-US")}</b>
              {quarantine.units > 0 && <small className="inv-q">{tx("inQuarantine", { n: quarantine.units.toLocaleString("en-US") })}</small>}</span>}
            {seeCost && analysis && <span><small>{tx("turnover")} <HelpHint label={tx("turnoverLabel")}>{tx("turnoverHint")}</HelpHint></small><b>{turnover === null ? "—" : `${turnover.toFixed(1)}×`}</b></span>}
            {seeCost && analysis && <span><small>{tx("dio")} <HelpHint label={tx("dioLabel")}>{tx("dioHint")}</HelpHint></small><b>{dio === null ? "—" : Math.round(dio).toLocaleString("en-US")}</b></span>}
            <span><small>{tx("modelsInStock")}</small><b>{onHand.length.toLocaleString("en-US")} <small>{tx("ofN", { n: all.length.toLocaleString("en-US") })}</small></b></span>
            {alerts
              ? <span><small>{tx("lowOrOut")}</small><b className={alert.length ? "bad" : undefined}><Link href={lowHref} className="inv-factlink">{alert.length}</Link></b></span>
              : <span><small>{c("outOfStock")}</small><b className={out.length ? "bad" : undefined}>{out.length}</b></span>}
          </div>
        </div>
      </section>

      {/* Three charts in a row, one frame, one height; the value trend runs
          the full width under them. */}
      <section className="inv-charts inv-charts-two">
        {seeCost && (
          <div className="card inv-chart">
            <div className="card-head"><h2>{tx("valueByCat")}</h2><span className="page-sub">{tx("mmkAtCost")}</span>
              <ChartTools name="stock-value-by-category" rows={[[c("category"), tx("valueMmk")], ...donut.map((d) => [d.name, Math.round(Number(d.revenue))])]} /></div>
            <div className="card-body"><ShareDonut data={donut} currency="MMK" emptyLabel={tx("nothingInStock")} /></div>
          </div>
        )}
        <div className="card inv-chart">
          <div className="card-head"><h2>{tx("qtyByCat")}</h2><span className="page-sub">{tx("unitsOnHandLower")}</span>
            <ChartTools name="stock-quantity-by-category" rows={[[c("category"), tx("unitsCol")], ...bars.map((b) => [b.label, Number(b.value)])]} /></div>
          <div className="card-body">
            {bars.length ? <MeasureBars data={bars} format="plain" height={250} /> : <div className="empty">{tx("nothingInStock")}</div>}
          </div>
        </div>
        {seeCost && (
          <div className="card inv-chart inv-trend">
            <div className="card-head"><h2>{tx("stockValue")}</h2><span className="page-sub">{tx("trendSub")}</span>
              <ChartTools name="inventory-value-trend" rows={[[tx("month"), tx("valueMonthEnd"), tx("stockIn"), tx("costOfSales"), ...catLines.map((l) => l.name)],
                ...trendRows.map((t, i) => [t.month, Math.round(t.value), Math.round(t.received), Math.round(t.cogs), ...catLines.map((l) => Math.round(l.values[i] ?? 0))])]} /></div>
            <div className="card-body">
              <StockTrend months={trendMonths} categories={catLines} flow={trendRows.map((t) => ({ received: t.received, cogs: t.cogs }))} />
            </div>
          </div>
        )}
      </section>

      <section className="inv-row2">
        <Link href="/reports/phone-stock" className="card inv-aging" aria-label={tx("agingAria")}>
          <div className="card-head"><h2>{tx("aging")} <span className="inv-head-note">{seeCost ? tx("byValue") : tx("byUnits")}</span></h2>
            <span className="inv-go-link">{tx("viewAging")} <ArrowRight size={14} aria-hidden="true" /></span></div>
          <div className="card-body">
            <span className="ag-bar inv-aging-bar" role="img"
              aria-label={age4.map((v, i) => `${aging.rules.labels[i]} ${ageTotal ? Math.round((v / ageTotal) * 100) : 0}%`).join(", ")}>
              {age4.map((v, i) => v > 0 && <span key={i} className={`ag-b${i}`} style={{ flexGrow: v }} />)}
            </span>
            <ul className="ag-legend">
              {age4.map((v, i) => (
                <li key={i}>
                  <span className="ag-key"><i className={`ag-dot ag-b${i}`} /> {aging.rules.labels[i]}</span>
                  <span className="ag-range">{ranges[i]}</span>
                  <strong>{ageTotal ? Math.round((v / ageTotal) * 100) : 0}%</strong>
                  <small>{seeCost ? `${money(v)} MMK` : tx("nUnits", { n: v.toLocaleString("en-US") })}</small>
                </li>
              ))}
            </ul>
          </div>
        </Link>
      </section>

      <div className={`inv-row3${alerts ? "" : " solo"}`}>
      <section className="card inv-panel">
        <div className="inv-panel-head">
          <h2>{tx("productSummary")}</h2>
          <span className="page-sub">{shown.length === 1 ? tx("itemsCountOne") : tx("itemsCount", { shown: shown.length.toLocaleString("en-US") })}</span>
        </div>
        {/* What: search and filters for the table alone. */}
        <form method="get" className="inv-tools">
          <Carry sp={sp} keys={["branch", "wh", "sort", "dir"]} />
          <label className="inv-search">
            <Search size={15} aria-hidden="true" />
            <input name="q" defaultValue={sp.q ?? ""} placeholder={tx("searchPh")} aria-label={c("search")} />
          </label>
          <CatalogFilterFields groups={groups as never} facets={facets} sp={sp} prefix="i" />
          <div className="field">
            <label htmlFor="is">{t("sum.stockStatus")}</label>
            <select id="is" name="status" defaultValue={sp.status ?? ""}>
              <option value="">{c("all")}</option>
              <option value="HEALTHY">{tx("inStock")}</option>
              {alerts && <option value="LOW">{c("lowStock")}</option>}
              <option value="OUT">{c("outOfStock")}</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="ia">{tx("show")}</label>
            <select id="ia" name="all" defaultValue={sp.all ?? ""}>
              <option value="">{tx("onShelf")}</option>
              <option value="1">{tx("wholeCatalogue")}</option>
            </select>
          </div>
          <AutoApply />
          <button className="btn ghost" data-apply>{c("filterBtn")}</button>
          <span className="sp" />
          <a className="btn ghost inv-export" href={`/inventory/export${qsWithout(sp, ["page"])}`}>
            <Download size={15} aria-hidden="true" /> {tx("export")}
          </a>
        </form>
        <div className="tablewrap">
          <table className="inv-table">
            <thead>
              <tr>
                <Th k="product" label={c("product")} /><Th k="category" label={c("category")} />
                <Th k="onhand" label={t("onHand")} num />
                {seeCost && <Th k="value" label={tx("colValue")} num />}
                <Th k="status" label={c("status")} /><th aria-label={tx("open")} />
              </tr>
            </thead>
            <tbody>
              {pg.rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <span className="prod">
                      {r.photo && <span className="thumb"><img src={r.photo} alt="" /></span>}
                      <span className="prod-text">
                        <div className="prod-name clamp2" title={r.model}>{r.model}</div>
                        {/* Only a product that varies says how many it has; each one's detail is on the Stock page. */}
                        {r.variants > 1 && <Link className="subline inv-variants" href={`/items/stock?q=${encodeURIComponent(r.model)}`}>{tx("variants", { n: r.variants })}</Link>}
                      </span>
                    </span>
                  </td>
                  <td>{r.category}</td>
                  {/* On hand counts the quarantine bins (0218); when it does, it says so. */}
                  <td className="num">{inItsUnits(r)}{Number(r.quarantine) > 0 && <div className="subline">{tx("inclQuarantine", { n: Number(r.quarantine).toLocaleString("en-US") })}</div>}</td>
                  {seeCost && <td className="num">{money(r.value)}</td>}
                  <td>{statusPill(r.status)}</td>
                  <td className="inv-go"><Link href={`/items/${r.id}`} aria-label={tx("openName", { name: r.model })}><ChevronRight size={16} aria-hidden="true" /></Link></td>
                </tr>
              ))}
              {shown.length === 0 && (
                <tr><td colSpan={seeCost ? 6 : 5} className="page-sub">
                  {allItems ? t("sum.noMatch") : <>{t("sum.nothingInStock")} <Link href={`/inventory${qsWithout(sp, ["all", "page"], { all: "1" })}`}>{t("sum.showAllItems")}</Link></>}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
        <Pager p={pg} params={sp} />
      </section>

        {alerts && <section className="card inv-panel inv-repl">
          <div className="inv-panel-head">
            <h2>{c("lowStock")}</h2>
            <Link href={lowHref}>{c("viewAll")}</Link>
          </div>
          <div className="inv-repl-tabs">
            <Link href={lowHref}><span>{c("lowStock")}</span><b className={alertLow.length ? "warn" : undefined}>{alertLow.length}</b></Link>
            <Link href={lowHref}><span>{c("outOfStock")}</span><b className={alertOut.length ? "bad" : undefined}>{alertOut.length}</b></Link>
          </div>
          <table className="inv-mini">
            <colgroup><col style={{ width: "64%" }} /><col style={{ width: "18%" }} /><col style={{ width: "18%" }} /></colgroup>
            <thead><tr><th>{c("product")}</th><th className="num">{t("onHand")}</th><th className="num">{tx("reorder")}</th></tr></thead>
            <tbody>
              {alert.slice(0, 6).map((r) => (
                <tr key={r.item_id}>
                  <td className="clip" title={r.item_name}><Link href={lowHref}>{r.item_name}</Link></td>
                  <td className="num bad">{Number(r.qty_on_hand).toLocaleString("en-US")}</td>
                  <td className="num">{r.min_qty === null ? "—" : Number(r.min_qty).toLocaleString("en-US")}</td>
                </tr>
              ))}
              {alert.length === 0 && <tr><td colSpan={3} className="page-sub">{t("sum.nothingLow")}</td></tr>}
            </tbody>
          </table>
          {alert.length > 0 && (
            <Link href={orderHref} className="inv-repl-note">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{tx.rich("reorderNote", { n: alert.length, strong: (ch) => <strong>{ch}</strong> })}</span>
              <ChevronRight size={15} aria-hidden="true" />
            </Link>
          )}
        </section>}
      </div>
    </div>
  );
}
