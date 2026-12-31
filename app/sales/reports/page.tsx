import { todayLocal, shortDate } from "@/lib/format";
import { scopedBranch, seenBranches } from "@/lib/branch-scope";
import Link from "next/link";
import { money, sql } from "@/lib/db";
import { CustomerScope } from "@/components/customer-scope";
import { DetailsCloser } from "@/components/details-closer";
import { DataTable, type DataRow } from "@/components/data-table";
import { Info } from "lucide-react";
import { getTranslations } from "next-intl/server";
import {
  getCompany, getBranches, getSalesBreakdown, getSalesOverview, getBrandsInUse, getSalesPivotFacts, PIVOT_CAP, UNASSIGNED_BRANCH,
  getSalesSeries, salesScope, getSalesTrend, getModelVariants, getServiceSales, sellsServices,
  type SalesBreakdownBy, type SalesBreakdownRow,
} from "@/lib/queries";
import { requireUser, can } from "@/lib/auth";
import { opensPath } from "@/lib/nav-tree";
import { AtCostNote } from "@/components/at-cost-note";
import { BranchFilter } from "@/components/branch-filter";
import { BranchScope } from "@/components/branch-scope";
import { atCostSales } from "@/lib/phone";
import { earnedSales } from "@/lib/earned-sales";
import { ordersAndDeliveriesOn } from "@/lib/features";
import { SalesPivot } from "@/components/sales-pivot";
import { ServiceSales } from "@/components/service-sales";
import { RegionMap } from "@/components/region-map";
import {
  SxDefs, DotGrid, RoundBars, SegBar, Spark, OverviewCard, WeekHeat, PeriodList,
  RankBars, Quadrant, ModelStack, BrandView, CategoryColumns, CustomerColumns, TopCustomers, type BRow, type DayPoint,
} from "@/components/sales-report-charts";

/**
 * Sales report (detailed), redesigned 2026-12-07 from the owner-approved
 * preview: one header with Branch and When, a tools card (tabs, compare), a
 * figure row with small charts, a chart that fits each tab, and the table at
 * the ledger standard with its own export. Figures and queries are the ones
 * the page always used (lib/queries.ts); everything the tab needs is read in
 * one parallel round, after the few lookups that decide what to read.
 */

type Tab = SalesBreakdownBy | "overview" | "pivot" | "service";

// The tabs, in order; their names and hints are under salesReports.tab / tabHint.
const TAB_IDS: Tab[] = ["overview", "item", "model", "brand", "customer", "region", "category", "service", "pivot"];

const qty = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 4 });
const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);
const short = (v: number) => { const a = Math.abs(v); return (v < 0 ? "−" : "") + (a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${Math.round(a / 1e3)}K` : String(Math.round(a))); };
const isDay = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export default async function SalesReports({ searchParams }: {
  searchParams: Promise<{ by?: string; from?: string; to?: string; branch?: string; customer?: string; cmp?: string }>;
}) {
  const p = await searchParams;
  const tr = await getTranslations("salesReports");
  const tc = await getTranslations("common");
  const TABS: [Tab, string, string][] = TAB_IDS.map((k) => [k, tr(`tab.${k}`), tr(`tabHint.${k}`)]);
  const [company, user] = await Promise.all([getCompany(), requireUser()]);
  if (!company) return <div className="empty">{tc("noCompany")}</div>;
  // Cost, gross profit and margin: only for those who may see cost.
  const seeCost = can(user, "cost.view");

  // The lookups that decide what to read, together: the customer asked for, the brands, the branches.
  const wantCustomer = p.customer && /^[0-9a-f-]{36}$/i.test(p.customer) ? p.customer : null;
  const [[customer], brands, allBranches, services] = await Promise.all([
    wantCustomer ? sql`select id, name from business_partner where id = ${wantCustomer} and company_id = ${company.id}` as unknown as Promise<{ id: string; name: string }[]> : Promise.resolve([] as { id: string; name: string }[]),
    getBrandsInUse(company.id),
    getBranches(company.id),
    sellsServices(company.id),
  ]);
  const multiBrand = brands.length > 1;
  const tabs = TABS.filter(([k]) => (k !== "brand" || multiBrand) && (k !== "service" || services) && (!customer || ["item", "model", "brand", "category"].includes(k)));
  const tab = (tabs.find(([k]) => k === p.by)?.[0] ?? (customer ? "item" : "overview")) as Tab;
  const by = (tab === "overview" || tab === "pivot" || tab === "service" ? "item" : tab) as SalesBreakdownBy;
  const today = todayLocal();
  const range = { from: isDay(p.from) ?? `${today.slice(0, 4)}-01-01`, to: isDay(p.to) ?? today };
  const cmp = p.cmp !== "off";
  // Only a shop that delivers later has anything invoiced and not delivered.
  const later = ordersAndDeliveriesOn(company);
  const branches = (await seenBranches(allBranches as unknown as { id: string }[])) as unknown as Array<{ id: string; code: string; name: string }>;
  const branchId = await scopedBranch(
    p.branch === UNASSIGNED_BRANCH ? UNASSIGNED_BRANCH : p.branch && branches.some((b) => b.id === p.branch) ? p.branch : null);
  const scope = salesScope(branchId);
  // The run of days just before, of equal length: worked out here so its series reads in the same round.
  const span = Math.round((Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / 86_400_000);
  const prevTo = addDays(range.from, -1), prevFrom = addDays(prevTo, -span);

  /* Only what the open tab needs, in one parallel round. */
  const breakdown = tab !== "overview" && tab !== "pivot" && tab !== "service";
  const [overview, daily, prevDaily, buyers, facts, rows, townRows, trend, variants, atCost, done] = await Promise.all([
    tab === "overview" ? getSalesOverview(company.id, range.from, range.to, branchId) : Promise.resolve(null),
    tab !== "pivot" && tab !== "service" ? getSalesSeries(company.id, range.from, range.to, scope) : Promise.resolve(null),
    tab === "overview" && cmp ? getSalesSeries(company.id, prevFrom, prevTo, scope) : Promise.resolve(null),
    tab === "overview" ? sql`
      select (select count(distinct d.partner_id) from ${earnedSales(company.id, sql`${range.from}::date`, sql`${range.to}::date`)} e
                join document d on d.id = e.invoice_id where e.sold and not d.at_cost ${scope})::int as bought,
             (select count(*) from business_partner where company_id = ${company.id} and is_customer and is_active)::int as active` as unknown as Promise<{ bought: number; active: number }[]>
      : Promise.resolve(null),
    tab === "pivot" ? getSalesPivotFacts(company.id, range.from, range.to, branchId) : Promise.resolve(null),
    breakdown ? getSalesBreakdown(company.id, range.from, range.to, by, branchId, customer?.id) : Promise.resolve([] as SalesBreakdownRow[]),
    by === "region" && breakdown ? getSalesBreakdown(company.id, range.from, range.to, "township", branchId) : Promise.resolve([] as SalesBreakdownRow[]),
    breakdown && by !== "region" ? getSalesTrend(company.id, range.from, range.to, by, branchId, customer?.id) : Promise.resolve(new Map<string, number[]>()),
    by === "model" && breakdown ? getModelVariants(company.id, range.from, range.to, branchId, customer?.id) : Promise.resolve(new Map()),
    // One customer's report counts everything they bought, so there is nothing to say apart.
    customer ? null : atCostSales(company.id, range.from, range.to, scope as never),
    tab === "service" ? getServiceSales(company.id, range.from, range.to, branchId) : null,
  ]);

  const link = (over: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    const all = { by: tab, from: range.from, to: range.to, branch: branchId ?? undefined, customer: customer?.id, cmp: cmp ? undefined : "off", ...over };
    for (const [k, v] of Object.entries(all)) if (v) q.set(k, String(v));
    return `/sales/reports?${q.toString()}`;
  };
  const file = (what: string) => `sales-${what}-${range.from}-to-${range.to}`;
  const label = tr(`by.${by}`);
  const plural = tr(`byPlural.${by}`);

  // When: presets and a custom range.
  const monthStart = (n: number) => { const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
  const presets: [string, string, string][] = [
    [tr("thisMonth"), monthStart(0), today], [tr("lastMonth"), monthStart(-1), addDays(monthStart(0), -1)],
    [tr("last3"), monthStart(-2), today], [tr("thisYear"), `${today.slice(0, 4)}-01-01`, today], [tr("lastYear"), `${Number(today.slice(0, 4)) - 1}-01-01`, `${Number(today.slice(0, 4)) - 1}-12-31`],
  ];
  const preset = presets.find(([, f, t]) => f === range.from && t === range.to);
  const whenLabel = preset?.[0] ?? `${shortDate(range.from)} – ${shortDate(range.to)}`;
  const hidden = (skip: string[]) => Object.entries({ by: tab, branch: branchId ?? undefined, customer: customer?.id, cmp: cmp ? undefined : "off" })
    .filter(([k, v]) => v && !skip.includes(k)).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);

  const days: DayPoint[] = (daily?.rows ?? []).map((r) => ({ day: r.day, revenue: r.revenue, profit: r.profit, units: r.units ?? 0, customers: r.customers }));
  const prevDays: DayPoint[] = (prevDaily?.rows ?? []).map((r) => ({ day: r.day, revenue: r.revenue, profit: r.profit, units: r.units ?? 0, customers: r.customers }));
  const weekly = (k: keyof DayPoint) => Array.from({ length: Math.ceil(days.length / 7) }, (_, w) => days.slice(w * 7, w * 7 + 7).reduce((s, d) => s + (d[k] as number), 0)).slice(-10);

  // Where a row's name leads, if the reader may go there.
  const priceHistory = opensPath("/reports/price-history", user, company);
  const partnerPage = opensPath("/partners", user, company);
  const brows: BRow[] = rows.map((r) => ({
    key: r.key, name: r.name, sub: r.code, qty: r.qty, revenue: r.revenue, cost: r.cost, margin: r.margin, marginPct: r.marginPct,
    discount: r.discount, invoices: r.invoices, trend: trend.get(r.key),
    href: by === "item" && priceHistory ? `/reports/price-history?side=sale&from=${range.from}&to=${range.to}&q=${encodeURIComponent(r.code)}`
      : by === "customer" && partnerPage && /^[0-9a-f-]{36}$/i.test(r.key) ? `/partners/${r.key}` : null,
  }));
  const hrefOf = new Map(brows.map((b) => [b.key, b.href]));
  // The charts and the count are about sales; what is only invoiced so far, or only came back, has its row in the table.
  const sold = brows.filter((b) => b.revenue > 0 || b.qty > 0);
  const tot = rows.reduce((t, r) => ({ qty: t.qty + r.qty, freeQty: t.freeQty + r.freeQty, revenue: t.revenue + r.revenue, cost: t.cost + r.cost, margin: t.margin + r.margin, discount: t.discount + r.discount, unmatched: t.unmatched + r.unmatched }),
    { qty: 0, freeQty: 0, revenue: 0, cost: 0, margin: 0, discount: 0, unmatched: 0 });

  const table: DataRow[] = rows.map((r) => ({
    key: r.key,
    searchText: `${r.code} ${r.name}`.toLowerCase(),
    sort: { code: r.code ?? "", name: (r.name ?? "").toLowerCase(), qty: r.qty, gross: r.gross, discount: r.discount, returned: r.returned,
      revenue: r.revenue, unmatched: r.unmatched, cost: r.cost, margin: r.margin, margin_pct: r.marginPct ?? -1e9, share: r.revenue },
    csv: { code: r.code, name: r.name, qty: r.qty, free_qty: r.freeQty, gross: r.gross, discount: r.discount, returned: r.returned, revenue: r.revenue,
      ...(later ? { unmatched: r.unmatched } : {}),
      ...(seeCost ? { cost: r.cost, margin: r.margin, margin_pct: r.marginPct === null ? "" : r.marginPct.toFixed(2) } : {}),
      share: tot.revenue > 0 ? ((r.revenue / tot.revenue) * 100).toFixed(2) : "", invoices: r.invoices },
    node: (
      <tr>
        {by !== "region" && <td className="code salescode" title={r.code}><span className="ellip">{r.code}</span></td>}
        <td className="wrap salesname">
          {hrefOf.get(r.key) ? <Link href={hrefOf.get(r.key)!} className="clamp2" title={r.name}>{r.name}</Link> : <span className="clamp2" title={r.name}>{r.name}</span>}
          {r.freeQty > 0 && <div className="subline">{tr("givenFree", { n: qty(r.freeQty) })}</div>}
        </td>
        <td className="r">{qty(r.qty)}</td>
        <td className="r sx-sub">{money(String(r.gross))}</td>
        <td className="r sx-sub">{r.discount ? money(String(r.discount)) : "—"}</td>
        <td className="r sx-sub">{r.returned ? money(String(r.returned)) : "—"}</td>
        <td className="r"><strong>{money(String(r.revenue))}</strong></td>
        {seeCost && <td className="r sx-sub">{r.cost ? money(String(r.cost)) : "—"}</td>}
        {seeCost && <td className="r" style={{ color: r.margin < 0 ? "var(--bad)" : undefined }}>{money(String(r.margin))}</td>}
        {seeCost && <td className="r"><span className={`sx-m${r.marginPct !== null && r.marginPct < 2 ? " low" : r.marginPct !== null && r.marginPct > 4 ? " high" : ""}`}>{pct(r.marginPct)}</span></td>}
        {later && <td className="r sx-sub">{r.unmatched ? money(String(r.unmatched)) : "—"}</td>}
        <td className="r"><span className="sx-share"><i style={{ width: `${tot.revenue > 0 ? Math.min(100, (r.revenue / tot.revenue) * 400) : 0}%` }} /></span>{tot.revenue > 0 ? `${((r.revenue / tot.revenue) * 100).toFixed(1)}%` : "—"}</td>
        {by !== "region" && <td className="r"><Spark v={trend.get(r.key) ?? []} /></td>}
        <td className="r">{r.invoices}</td>
      </tr>
    ),
  }));

  const now = overview?.now, before = overview?.before;
  const periodRows: [string, number | null, number | null, boolean, boolean, string][] = now && before ? [
    [tr("pNet"), now.net, before.net, false, false, tr("pNetHint")],
    [tr("pUnits"), now.units, before.units, false, false, tr("pUnitsHint")],
    ...(seeCost ? [[tr("pProfit"), now.profit, before.profit, false, false, tr("pProfitHint")],
      [tr("pMargin"), now.marginPct, before.marginPct, true, false, tr("pMarginHint")]] as [string, number | null, number | null, boolean, boolean, string][] : []),
    [tr("pAsp"), now.avgPrice, before.avgPrice, false, false, tr("pAspHint")],
    ...(later ? [[tr("pUnshipped"), now.unmatched, before.unmatched, false, true, tr("pUnshippedHint")]] as [string, number | null, number | null, boolean, boolean, string][] : []),
    [tr("pDiscounts"), now.discount, before.discount, false, true, tr("pDiscountsHint")],
    [tr("pReturns"), now.returned, before.returned, false, true, tr("pReturnsHint")],
  ] : [];

  const sat = days.length ? (() => { const wd = Array.from({ length: 7 }, (_, w) => days.filter((d) => new Date(`${d.day}T00:00:00Z`).getUTCDay() === w));
    const avg = wd.map((a) => (a.length ? a.reduce((s, d) => s + d.revenue, 0) / a.length : 0)); const top = avg.indexOf(Math.max(...avg));
    const bestOfTop = [...wd[top]].sort((a, b) => b.revenue - a.revenue)[0]; return bestOfTop ? `/sales/invoices?dp=custom&dfrom=${bestOfTop.day}&dto=${bestOfTop.day}` : null; })() : null;

  return (
    <div className="ph sx">
      <DetailsCloser selector="details.ph-pop" />
      <SxDefs />
      <header className="ph-head">
        <div>
          <h1>{tr("title")}</h1>
          <p>{tr("lead")}
            <span className="ph-info" tabIndex={0} aria-label={tr("sourceLabel")}><Info size={14} aria-hidden="true" />
              <span role="tooltip">{tr("srcA")}{later && tr("srcShipped")}{tr("srcB")}</span></span>
          </p>
        </div>
        <div className="ph-acts">
          <BranchScope />
          <BranchFilter branches={branchId === UNASSIGNED_BRANCH ? [...branches, { id: UNASSIGNED_BRANCH, name: tr("noBranch") }] : branches} value={branchId} className="ph-when ph-branch" />
          <details className="ph-pop">
            <summary className="ph-when"><small>{tr("when")}</small>{whenLabel}</summary>
            <div className="ph-menu right">
              {presets.map(([l, f, t]) => <Link key={l} scroll={false} href={link({ from: f, to: t })} className={preset?.[0] === l ? "on" : ""}>{l}</Link>)}
              <form method="get" className="ph-range">
                {hidden([])}
                <label><span>{tr("from")}</span><input type="date" name="from" defaultValue={range.from} /></label>
                <label><span>{tr("to")}</span><input type="date" name="to" defaultValue={range.to} /></label>
                <button type="submit" className="btn">{tr("show")}</button>
              </form>
            </div>
          </details>
        </div>
      </header>

      <section className="ph-tools">
        <div className="ph-bar">
          <nav className="ph-tabs" aria-label={tr("reportNav")}>
            {tabs.map(([k, t, hint]) => <Link key={k} scroll={false} href={link({ by: k })} title={hint} className={tab === k ? "on" : ""}>{t}</Link>)}
          </nav>
        </div>
        {tab === "overview" && (
          <div className="ph-filters">
            <Link scroll={false} href={link({ cmp: cmp ? "off" : undefined })} className={`ph-pill sx-cmppill${cmp ? " on" : ""}`}>
              {cmp ? <><small>{tr("compare")}</small>{shortDate(prevFrom)} – {shortDate(prevTo)}</> : tr("compareBefore")}</Link>
          </div>
        )}
      </section>

      {customer && <CustomerScope id={customer.id} name={customer.name} what={tr("whatTheyBought")} clearHref={link({ customer: undefined, by: "overview" })} />}

      {atCost && <AtCostNote {...atCost} />}

      {facts ? (
        <SalesPivot facts={facts.slice(0, PIVOT_CAP)} truncated={facts.length > PIVOT_CAP} currency={company.base_currency} />
      ) : done ? (
        <ServiceSales data={done} seeCost={seeCost} currency={company.base_currency} when={`${shortDate(range.from)} – ${shortDate(range.to)}`} file={`${file("service")}.csv`} />
      ) : now && before && daily ? (
        <>
          <section className="sx-kpis eq">
            {seeCost && <div className="sx-k"><small>{tr("kGrossProfit")}</small><b>{short(now.profit)}</b><span>{tr("kMarginOf", { pct: pct(now.marginPct) })}{cmp && before.profit ? <> · {now.profit >= before.profit ? "▲" : "▼"} {Math.abs(((now.profit - before.profit) / Math.abs(before.profit)) * 100).toFixed(1)}%</> : null}</span><DotGrid v={days.slice(-28).map((d) => d.profit)} /></div>}
            <div className="sx-k"><small>{tr("kUnitsSold")}</small><b>{qty(now.units)}</b><span>{tr("kFreeNotCounted")}</span><RoundBars v={weekly("units")} /></div>
            <div className="sx-k"><small>{tr("kCustomersBought")}</small><b>{buyers?.[0]?.bought ?? 0}</b><span>{tr("kOfActive", { n: String(buyers?.[0]?.active ?? 0) })}</span><SegBar value={buyers?.[0]?.bought ?? 0} of={buyers?.[0]?.active ?? 0} /></div>
            <div className="sx-k"><small>{tr("kAsp")}</small><b>{now.avgPrice === null ? "—" : short(now.avgPrice)}</b><span>{tr("kPerUnit")}</span><RoundBars v={weekly("revenue").map((v, i) => { const u = weekly("units")[i]; return u ? v / u : 0; })} /></div>
          </section>
          <OverviewCard days={days} prev={prevDays} unit={daily.unit} cmp={cmp} seeCost={seeCost}
            waiting={now.unmatched > 0 ? tr("heroUnshipped", { amount: short(now.unmatched) }) : null}
            now={{ net: now.net, profit: now.profit, units: now.units, marginPct: now.marginPct }} before={{ net: before.net, profit: before.profit, units: before.units }}
            saturdayHref={opensPath("/sales/invoices", user, company) ? sat : null} itemHref={link({ by: "item" })} />
          <div className="sx-two">
            {daily.unit === "day" && <WeekHeat days={days} />}
            <PeriodList rows={periodRows} prevLabel={`${shortDate(prevFrom)} – ${shortDate(prevTo)}`} file={file("summary")} />
          </div>
        </>
      ) : (
        <>
          <section className="sx-kpis">
            <div className="pl-dark sx-hero">
              <span className="sx-hk">{tr("heroNet", { n: String(sold.length), what: sold.length === 1 ? label.toLowerCase() : plural })}</span>
              <b>{short(tot.revenue)}<small>{company.base_currency}</small></b>
              <span className="sx-hs">{tr("heroUnits", { n: qty(tot.qty) })}{tot.freeQty > 0 ? tr("heroFree", { n: qty(tot.freeQty) }) : ""}</span>
              {tot.unmatched > 0 && <span className="sx-hs">{tr("heroUnshipped", { amount: short(tot.unmatched) })}</span>}
              <Spark v={days.map((d) => d.revenue)} w={180} color="rgba(255,255,255,.7)" />
            </div>
            {seeCost ? <div className="sx-k"><small>{tr("kGrossProfit")}</small><b>{short(tot.margin)}</b><span>{tr("kCost", { amount: short(tot.cost) })}</span><DotGrid v={days.slice(-28).map((d) => d.profit)} /></div>
              : <div className="sx-k"><small>{tr("kUnitsSold")}</small><b>{qty(tot.qty)}</b><span>{tr("kFreeNotCounted")}</span><RoundBars v={weekly("units")} /></div>}
            {seeCost ? <div className="sx-k"><small>{tr("kMargin")}</small><b>{tot.revenue ? `${((tot.margin / tot.revenue) * 100).toFixed(1)}%` : "—"}</b><span>{(() => { const n = rows.filter((r) => r.marginPct !== null && r.marginPct < 2 && r.revenue > 0).length; return tr("underTwo", { n: String(n), what: n === 1 ? label.toLowerCase() : plural }); })()}</span><SegBar value={tot.revenue ? (tot.margin / tot.revenue) * 100 : 0} of={10} /></div>
              : <div className="sx-k"><small>{tr("kAsp")}</small><b>{tot.qty ? short(tot.revenue / tot.qty) : "—"}</b><span>{tr("kPerUnit")}</span><RoundBars v={weekly("revenue")} /></div>}
            <div className="sx-k"><small>{tr("kDiscounts")}</small><b>{short(tot.discount)}</b><span>{tot.revenue + tot.discount > 0 ? tr("offList", { pct: ((tot.discount / (tot.revenue + tot.discount)) * 100).toFixed(2) }) : tr("none")}</span><RoundBars v={[...rows].sort((a, b) => b.discount - a.discount).slice(0, 8).map((r) => r.discount)} hi={0} /></div>
          </section>

          {rows.length > 0 && (
            // With no variants to split, the two model cards would be the same ranking twice.
            by === "item" || (by === "model" && ![...variants.values()].some((v) => v.length > 1))
              ? <div className="sx-two wide"><RankBars rows={sold} title={tr(by === "item" ? "top10" : "modelsRanked")} seeCost={seeCost} />{seeCost ? <Quadrant rows={sold} /> : null}</div>
            : by === "model" ? <div className="sx-two wide"><ModelStack rows={sold} variants={Object.fromEntries(variants as Map<string, { name: string; revenue: number }[]>)} seeCost={seeCost} /><RankBars rows={sold} title={tr("modelsRanked")} seeCost={seeCost} /></div>
            : by === "brand" ? <BrandView rows={sold} seeCost={seeCost} />
            : by === "category" ? <CategoryColumns rows={sold} seeCost={seeCost} />
            : by === "customer" ? <div className="sx-two wide"><CustomerColumns rows={sold} seeCost={seeCost} /><TopCustomers rows={sold} /></div>
            : by === "region" ? (
              <div className="sx-two wide">
                <section className="sx-card"><div className="sx-cardhead"><div><h2>{tr("whereSold")}</h2><p>{tr("whereSoldSub")}</p></div></div>
                  <RegionMap currency={company.base_currency}
                    rows={rows.map((r) => ({ name: r.name, revenue: r.revenue, qty: r.qty, marginPct: seeCost ? r.marginPct : null }))}
                    towns={townRows.map((r) => ({ region: r.code, name: r.name, revenue: r.revenue, qty: r.qty, marginPct: seeCost ? r.marginPct : null }))} /></section>
                <RankBars rows={sold} title={tr("regionsRanked")} seeCost={seeCost} note={tr("everyRegion")} />
              </div>
            ) : null
          )}

          <section className="sx-card">
            <div className="sx-cardhead"><div><h2>{tr("every", { what: label.toLowerCase() })}</h2><p>{shortDate(range.from)} – {shortDate(range.to)}{tr("clickSort")}{by === "item" && priceHistory ? tr("itemOpens") : by === "customer" && partnerPage ? tr("nameOpens") : ""}</p></div></div>
            <DataTable
              rows={table}
              tableClassName="pl-table sx-table"
              emptyLabel={tr("empty")}
              searchPlaceholder={tr("search", { what: plural })}
              suggest={rows.map((r) => ({ c: by === "region" ? "" : String(r.code ?? ""), n: String(r.name ?? "") }))}
              defaultSort={{ key: "revenue", dir: "desc" }}
              defaultPageSize={20}
              csvFilename={`${file(by)}.csv`}
              columns={[
                ...(by === "region" ? [] : [{ key: "code", label: tr("colCode"), sortable: true }]),
                { key: "name", label, sortable: true },
                { key: "qty", label: tr("colUnits"), sortable: true, align: "r" as const },
                { key: "gross", label: tr("colGross"), sortable: true, align: "r" as const },
                { key: "discount", label: tr("colDiscounts"), sortable: true, align: "r" as const },
                { key: "returned", label: tr("colReturns"), sortable: true, align: "r" as const },
                { key: "revenue", label: tr("colNet"), sortable: true, align: "r" as const },
                ...(seeCost ? [{ key: "cost", label: tr("colCost"), sortable: true, align: "r" as const }, { key: "margin", label: tr("colProfit"), sortable: true, align: "r" as const }, { key: "margin_pct", label: tr("colMargin"), sortable: true, align: "r" as const }] : []),
                ...(later ? [{ key: "unmatched", label: tr("colUnshipped"), sortable: true, align: "r" as const }] : []),
                { key: "share", label: tr("colShare"), sortable: true, align: "r" as const },
                ...(by === "region" ? [] : [{ key: "trend", label: tr("colTrend"), align: "r" as const }]),
                { key: "invoices", label: tr("colInvoices"), align: "r" as const },
              ]}
            />
          </section>
        </>
      )}
    </div>
  );
}
