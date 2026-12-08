import { todayLocal, shortDate } from "@/lib/format";
import { scopedBranch, seenBranches } from "@/lib/branch-scope";
import Link from "next/link";
import { money, sql } from "@/lib/db";
import { CustomerScope } from "@/components/customer-scope";
import { DetailsCloser } from "@/components/details-closer";
import { DataTable, type DataRow } from "@/components/data-table";
import { Info } from "lucide-react";
import {
  getCompany, getBranches, getSalesBreakdown, getSalesOverview, getBrandsInUse, getSalesPivotFacts, PIVOT_CAP, UNASSIGNED_BRANCH,
  getSalesSeries, salesScope, getSalesTrend, getModelVariants,
  type SalesBreakdownBy, type SalesBreakdownRow,
} from "@/lib/queries";
import { requireUser, can } from "@/lib/auth";
import { opensPath } from "@/lib/nav-tree";
import { SalesPivot } from "@/components/sales-pivot";
import { RegionMap } from "@/components/region-map";
import {
  SxDefs, DotGrid, RoundBars, SegBar, Spark, OverviewCard, WeekHeat, PeriodList,
  RankBars, Quadrant, ModelStack, BrandView, CategoryColumns, CustomerColumns, TopCustomers, type BRow, type DayPoint,
} from "@/components/sales-report-charts";

/**
 * Sales report (detailed), redesigned 2026-12-07 from the owner-approved
 * preview: one header with When, a tools card (tabs, branch, compare), a
 * figure row with small charts, a chart that fits each tab, and the table at
 * the ledger standard with its own export. Figures and queries are the ones
 * the page always used (lib/queries.ts); everything the tab needs is read in
 * one parallel round, after the few lookups that decide what to read.
 */

type Tab = SalesBreakdownBy | "overview" | "pivot";

const TABS: [Tab, string, string][] = [
  ["overview", "Overview", "How the period compares with the one before"],
  ["item", "By item", "Which products earned it"],
  ["model", "By model", "Each model, every storage and colour together"],
  ["brand", "By brand", "Whose goods sold"],
  ["customer", "By customer", "Who it came from"],
  ["region", "By region", "Where the customers are"],
  ["category", "By category", "Which part of the catalogue"],
  ["pivot", "Pivot", "Group and compare any way: rows, columns, measures"],
];

const qty = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 4 });
const pct = (v: number | null) => (v === null ? "—" : `${v.toFixed(1)}%`);
const short = (v: number) => { const a = Math.abs(v); return (v < 0 ? "−" : "") + (a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${Math.round(a / 1e3)}K` : String(Math.round(a))); };
const isDay = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export default async function SalesReports({ searchParams }: {
  searchParams: Promise<{ by?: string; from?: string; to?: string; branch?: string; customer?: string; cmp?: string }>;
}) {
  const p = await searchParams;
  const [company, user] = await Promise.all([getCompany(), requireUser()]);
  if (!company) return <div className="empty">No company found.</div>;
  // Cost, gross profit and margin: only for those who may see cost.
  const seeCost = can(user, "cost.view");

  // The lookups that decide what to read, together: the customer asked for, the brands, the branches.
  const wantCustomer = p.customer && /^[0-9a-f-]{36}$/i.test(p.customer) ? p.customer : null;
  const [[customer], brands, allBranches] = await Promise.all([
    wantCustomer ? sql`select id, name from business_partner where id = ${wantCustomer} and company_id = ${company.id}` as unknown as Promise<{ id: string; name: string }[]> : Promise.resolve([] as { id: string; name: string }[]),
    getBrandsInUse(company.id),
    getBranches(company.id),
  ]);
  const multiBrand = brands.length > 1;
  const tabs = TABS.filter(([k]) => (k !== "brand" || multiBrand) && (!customer || ["item", "model", "brand", "category"].includes(k)));
  const tab = (tabs.find(([k]) => k === p.by)?.[0] ?? (customer ? "item" : "overview")) as Tab;
  const by = (tab === "overview" || tab === "pivot" ? "item" : tab) as SalesBreakdownBy;
  const today = todayLocal();
  const range = { from: isDay(p.from) ?? `${today.slice(0, 4)}-01-01`, to: isDay(p.to) ?? today };
  const cmp = p.cmp !== "off";
  const retail = Boolean(company.retail_mode);
  const branches = (await seenBranches(allBranches as unknown as { id: string }[])) as unknown as Array<{ id: string; code: string; name: string }>;
  const branchId = await scopedBranch(
    p.branch === UNASSIGNED_BRANCH ? UNASSIGNED_BRANCH : p.branch && branches.some((b) => b.id === p.branch) ? p.branch : null);
  const scope = salesScope(branchId);
  // The run of days just before, of equal length: worked out here so its series reads in the same round.
  const span = Math.round((Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / 86_400_000);
  const prevTo = addDays(range.from, -1), prevFrom = addDays(prevTo, -span);

  /* Only what the open tab needs, in one parallel round. */
  const breakdown = tab !== "overview" && tab !== "pivot";
  const [overview, daily, prevDaily, buyers, facts, rows, townRows, trend, variants] = await Promise.all([
    tab === "overview" ? getSalesOverview(company.id, range.from, range.to, branchId) : Promise.resolve(null),
    tab !== "pivot" ? getSalesSeries(company.id, range.from, range.to, scope) : Promise.resolve(null),
    tab === "overview" && cmp ? getSalesSeries(company.id, prevFrom, prevTo, scope) : Promise.resolve(null),
    tab === "overview" ? sql`
      select (select count(distinct d.partner_id) from document d
               where d.company_id = ${company.id} and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED'
                 and d.posting_date between ${range.from}::date and ${range.to}::date ${scope})::int as bought,
             (select count(*) from business_partner where company_id = ${company.id} and is_customer and is_active)::int as active` as unknown as Promise<{ bought: number; active: number }[]>
      : Promise.resolve(null),
    tab === "pivot" ? getSalesPivotFacts(company.id, range.from, range.to, branchId) : Promise.resolve(null),
    breakdown ? getSalesBreakdown(company.id, range.from, range.to, by, branchId, customer?.id) : Promise.resolve([] as SalesBreakdownRow[]),
    by === "region" && breakdown ? getSalesBreakdown(company.id, range.from, range.to, "township", branchId) : Promise.resolve([] as SalesBreakdownRow[]),
    breakdown && by !== "region" ? getSalesTrend(company.id, range.from, range.to, by, branchId, customer?.id) : Promise.resolve(new Map<string, number[]>()),
    by === "model" && breakdown ? getModelVariants(company.id, range.from, range.to, branchId, customer?.id) : Promise.resolve(new Map()),
  ]);

  const link = (over: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    const all = { by: tab, from: range.from, to: range.to, branch: branchId ?? undefined, customer: customer?.id, cmp: cmp ? undefined : "off", ...over };
    for (const [k, v] of Object.entries(all)) if (v) q.set(k, String(v));
    return `/sales/reports?${q.toString()}`;
  };
  const file = (what: string) => `sales-${what}-${range.from}-to-${range.to}`;
  const label = { item: "Item", model: "Model", brand: "Brand", customer: "Customer", region: "Region", township: "Township", category: "Category" }[by];
  const plural = { item: "items", customer: "customers", region: "regions", township: "townships", category: "categories", model: "models", brand: "brands" }[by];

  // When: presets and a custom range.
  const monthStart = (n: number) => { const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
  const presets: [string, string, string][] = [
    ["This month", monthStart(0), today], ["Last month", monthStart(-1), addDays(monthStart(0), -1)],
    ["Last 3 months", monthStart(-2), today], ["This year", `${today.slice(0, 4)}-01-01`, today], ["Last year", `${Number(today.slice(0, 4)) - 1}-01-01`, `${Number(today.slice(0, 4)) - 1}-12-31`],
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
  const tot = rows.reduce((t, r) => ({ qty: t.qty + r.qty, freeQty: t.freeQty + r.freeQty, revenue: t.revenue + r.revenue, cost: t.cost + r.cost, margin: t.margin + r.margin, discount: t.discount + r.discount, unmatched: t.unmatched + r.unmatched }),
    { qty: 0, freeQty: 0, revenue: 0, cost: 0, margin: 0, discount: 0, unmatched: 0 });

  const table: DataRow[] = rows.map((r) => ({
    key: r.key,
    searchText: `${r.code} ${r.name}`.toLowerCase(),
    sort: { code: r.code ?? "", name: (r.name ?? "").toLowerCase(), qty: r.qty, gross: r.gross, discount: r.discount, returned: r.returned,
      revenue: r.revenue, unmatched: r.unmatched, cost: r.cost, margin: r.margin, margin_pct: r.marginPct ?? -1e9, share: r.revenue },
    csv: { code: r.code, name: r.name, qty: r.qty, free_qty: r.freeQty, gross: r.gross, discount: r.discount, returned: r.returned, revenue: r.revenue,
      ...(retail ? {} : { unmatched: r.unmatched }),
      ...(seeCost ? { cost: r.cost, margin: r.margin, margin_pct: r.marginPct === null ? "" : r.marginPct.toFixed(2) } : {}),
      share: tot.revenue > 0 ? ((r.revenue / tot.revenue) * 100).toFixed(2) : "", invoices: r.invoices },
    node: (
      <tr>
        {by !== "region" && <td className="code salescode" title={r.code}><span className="ellip">{r.code}</span></td>}
        <td className="wrap salesname">
          {hrefOf.get(r.key) ? <Link href={hrefOf.get(r.key)!} className="clamp2" title={r.name}>{r.name}</Link> : <span className="clamp2" title={r.name}>{r.name}</span>}
          {r.freeQty > 0 && <div className="subline">{qty(r.freeQty)} given free</div>}
        </td>
        <td className="r">{qty(r.qty)}</td>
        <td className="r sx-sub">{money(String(r.gross))}</td>
        <td className="r sx-sub">{r.discount ? money(String(r.discount)) : "—"}</td>
        <td className="r sx-sub">{r.returned ? money(String(r.returned)) : "—"}</td>
        <td className="r"><strong>{money(String(r.revenue))}</strong></td>
        {seeCost && <td className="r sx-sub">{r.cost ? money(String(r.cost)) : "—"}</td>}
        {seeCost && <td className="r" style={{ color: r.margin < 0 ? "var(--bad)" : undefined }}>{money(String(r.margin))}</td>}
        {seeCost && <td className="r"><span className={`sx-m${r.marginPct !== null && r.marginPct < 2 ? " low" : r.marginPct !== null && r.marginPct > 4 ? " high" : ""}`}>{pct(r.marginPct)}</span></td>}
        {!retail && <td className="r" style={{ color: r.unmatched > 0 ? "var(--bad)" : undefined }}>{r.unmatched ? money(String(r.unmatched)) : "—"}</td>}
        <td className="r"><span className="sx-share"><i style={{ width: `${tot.revenue > 0 ? Math.min(100, (r.revenue / tot.revenue) * 400) : 0}%` }} /></span>{tot.revenue > 0 ? `${((r.revenue / tot.revenue) * 100).toFixed(1)}%` : "—"}</td>
        {by !== "region" && <td className="r"><Spark v={trend.get(r.key) ?? []} /></td>}
        <td className="r">{r.invoices}</td>
      </tr>
    ),
  }));

  const now = overview?.now, before = overview?.before;
  const periodRows: [string, number | null, number | null, boolean, boolean, string][] = now && before ? [
    ["Net sales", now.net, before.net, false, false, "What was invoiced, after discounts"],
    ["Units sold", now.units, before.units, false, false, "Free units excluded"],
    ...(seeCost ? [["Gross profit", now.profit, before.profit, false, false, "Net sales less the cost the invoices released"],
      ["Gross margin", now.marginPct, before.marginPct, true, false, "Profit as a share of net sales"]] as [string, number | null, number | null, boolean, boolean, string][] : []),
    ["Average selling price", now.avgPrice, before.avgPrice, false, false, "Net sales divided by units"],
    ...(!retail ? [["Not yet shipped", now.unmatched, before.unmatched, false, true, "Invoiced with no goods out against it yet"]] as [string, number | null, number | null, boolean, boolean, string][] : []),
    ["Discounts given", now.discount, before.discount, false, true, "Off the list price, all three kinds"],
    ["Returns", now.returned, before.returned, false, true, "Credited back to customers"],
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
          <h1>Sales report</h1>
          <p>What sold, who bought it and what it earned.
            <span className="ph-info" tabIndex={0} aria-label="Where these figures come from"><Info size={14} aria-hidden="true" />
              <span role="tooltip">Revenue is posted sales invoices in the period. Cost is the FIFO cost of the goods those invoices billed, released to cost of sales by the invoice itself, so both halves of a sale land together and the figures tie to the income statement.{!retail && " Not yet shipped is revenue invoiced before the goods went out; its cost appears when they do."} Free-of-charge lines earn nothing; they are counted as units given away.</span></span>
          </p>
        </div>
        <div className="ph-acts">
          <details className="ph-pop">
            <summary className="ph-when"><small>When</small>{whenLabel}</summary>
            <div className="ph-menu right">
              {presets.map(([l, f, t]) => <Link key={l} scroll={false} href={link({ from: f, to: t })} className={preset?.[0] === l ? "on" : undefined}>{l}</Link>)}
              <form method="get" className="ph-range">
                {hidden([])}
                <label><span>From</span><input type="date" name="from" defaultValue={range.from} /></label>
                <label><span>To</span><input type="date" name="to" defaultValue={range.to} /></label>
                <button type="submit" className="btn">Show</button>
              </form>
            </div>
          </details>
        </div>
      </header>

      <section className="ph-tools">
        <div className="ph-bar">
          <nav className="ph-tabs" aria-label="Report">
            {tabs.map(([k, t, hint]) => <Link key={k} scroll={false} href={link({ by: k })} title={hint} className={tab === k ? "on" : undefined}>{t}</Link>)}
          </nav>
        </div>
        {(branches.length > 1 || tab === "overview") && (
          <div className="ph-filters">
            {branches.length > 1 && (
              <details className="ph-pop">
                <summary className={`ph-pill${branchId ? " on" : ""}`}>{branchId ? <><small>Branch</small>{branches.find((b) => b.id === branchId)?.name ?? "No branch"}</> : "Branch"}</summary>
                <div className="ph-menu">
                  <Link scroll={false} href={link({ branch: undefined })} className={!branchId ? "on" : undefined}>Every branch</Link>
                  {branches.map((b) => <Link key={b.id} scroll={false} href={link({ branch: b.id })} className={branchId === b.id ? "on" : undefined}>{b.code} · {b.name}</Link>)}
                </div>
              </details>
            )}
            {tab === "overview" && (
              <Link scroll={false} href={link({ cmp: cmp ? "off" : undefined })} className={`ph-pill sx-cmppill${cmp ? " on" : ""}`}>
                {cmp ? <><small>Compare</small>{shortDate(prevFrom)} – {shortDate(prevTo)}</> : "Compare with the period before"}</Link>
            )}
          </div>
        )}
      </section>

      {customer && <CustomerScope id={customer.id} name={customer.name} what="What they bought" clearHref={link({ customer: undefined, by: "overview" })} />}

      {facts ? (
        <SalesPivot facts={facts.slice(0, PIVOT_CAP)} truncated={facts.length > PIVOT_CAP} currency={company.base_currency} />
      ) : now && before && daily ? (
        <>
          <section className="sx-kpis eq">
            {seeCost && <div className="sx-k"><small>Gross profit</small><b>{short(now.profit)}</b><span>{pct(now.marginPct)} margin{cmp && before.profit ? <> · {now.profit >= before.profit ? "▲" : "▼"} {Math.abs(((now.profit - before.profit) / Math.abs(before.profit)) * 100).toFixed(1)}%</> : null}</span><DotGrid v={days.slice(-28).map((d) => d.profit)} /></div>}
            <div className="sx-k"><small>Units sold</small><b>{qty(now.units)}</b><span>free units not counted</span><RoundBars v={weekly("units")} /></div>
            <div className="sx-k"><small>Customers who bought</small><b>{buyers?.[0]?.bought ?? 0}</b><span>of {buyers?.[0]?.active ?? 0} active customers</span><SegBar value={buyers?.[0]?.bought ?? 0} of={buyers?.[0]?.active ?? 0} /></div>
            <div className="sx-k"><small>Average selling price</small><b>{now.avgPrice === null ? "—" : short(now.avgPrice)}</b><span>per unit</span><RoundBars v={weekly("revenue").map((v, i) => { const u = weekly("units")[i]; return u ? v / u : 0; })} /></div>
          </section>
          <OverviewCard days={days} prev={prevDays} unit={daily.unit} cmp={cmp} seeCost={seeCost}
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
              <span className="sx-hk">Net sales · {rows.length} {rows.length === 1 ? label.toLowerCase() : plural}</span>
              <b>{short(tot.revenue)}<small>{company.base_currency}</small></b>
              <span className="sx-hs">{qty(tot.qty)} units{tot.freeQty > 0 ? ` · ${qty(tot.freeQty)} given free` : ""}{!retail && tot.unmatched > 0 ? ` · ${short(tot.unmatched)} not yet shipped` : ""}</span>
              <Spark v={days.map((d) => d.revenue)} w={180} color="rgba(255,255,255,.7)" />
            </div>
            {seeCost ? <div className="sx-k"><small>Gross profit</small><b>{short(tot.margin)}</b><span>cost {short(tot.cost)}</span><DotGrid v={days.slice(-28).map((d) => d.profit)} /></div>
              : <div className="sx-k"><small>Units sold</small><b>{qty(tot.qty)}</b><span>free units not counted</span><RoundBars v={weekly("units")} /></div>}
            {seeCost ? <div className="sx-k"><small>Margin</small><b>{tot.revenue ? `${((tot.margin / tot.revenue) * 100).toFixed(1)}%` : "—"}</b><span>{(() => { const n = rows.filter((r) => r.marginPct !== null && r.marginPct < 2 && r.revenue > 0).length; return `${n} ${n === 1 ? label.toLowerCase() : plural} under 2%`; })()}</span><SegBar value={tot.revenue ? (tot.margin / tot.revenue) * 100 : 0} of={10} /></div>
              : <div className="sx-k"><small>Average selling price</small><b>{tot.qty ? short(tot.revenue / tot.qty) : "—"}</b><span>per unit</span><RoundBars v={weekly("revenue")} /></div>}
            <div className="sx-k"><small>Discounts given</small><b>{short(tot.discount)}</b><span>{tot.revenue + tot.discount > 0 ? `${((tot.discount / (tot.revenue + tot.discount)) * 100).toFixed(2)}% off the list` : "none"}</span><RoundBars v={[...rows].sort((a, b) => b.discount - a.discount).slice(0, 8).map((r) => r.discount)} hi={0} /></div>
          </section>

          {rows.length > 0 && (
            by === "item" ? <div className="sx-two wide"><RankBars rows={brows} title="Top 10 items" seeCost={seeCost} />{seeCost ? <Quadrant rows={brows} /> : null}</div>
            : by === "model" ? <div className="sx-two wide"><ModelStack rows={brows} variants={Object.fromEntries(variants as Map<string, { name: string; revenue: number }[]>)} seeCost={seeCost} /><RankBars rows={brows} title="Models ranked" seeCost={seeCost} /></div>
            : by === "brand" ? <BrandView rows={brows} seeCost={seeCost} />
            : by === "category" ? <CategoryColumns rows={brows} seeCost={seeCost} />
            : by === "customer" ? <div className="sx-two wide"><CustomerColumns rows={brows} seeCost={seeCost} /><TopCustomers rows={brows} /></div>
            : by === "region" ? (
              <div className="sx-two wide">
                <section className="sx-card"><div className="sx-cardhead"><div><h2>Where it sold</h2><p>Net sales by region · click a region to see its townships</p></div></div>
                  <RegionMap currency={company.base_currency}
                    rows={rows.map((r) => ({ name: r.name, revenue: r.revenue, qty: r.qty, marginPct: seeCost ? r.marginPct : null }))}
                    towns={townRows.map((r) => ({ region: r.code, name: r.name, revenue: r.revenue, qty: r.qty, marginPct: seeCost ? r.marginPct : null }))} /></section>
                <RankBars rows={brows} title="Regions ranked" seeCost={seeCost} note="Every region the customers are in" />
              </div>
            ) : null
          )}

          <section className="sx-card">
            <div className="sx-cardhead"><div><h2>Every {label.toLowerCase()}</h2><p>{shortDate(range.from)} – {shortDate(range.to)} · click a column to sort{by === "item" && priceHistory ? " · an item opens its price history" : by === "customer" && partnerPage ? " · a name opens the customer" : ""}</p></div></div>
            <DataTable
              rows={table}
              tableClassName="pl-table sx-table"
              emptyLabel="Nothing was invoiced in this period."
              searchPlaceholder={`Search ${plural}…`}
              suggest={rows.map((r) => ({ c: by === "region" ? "" : String(r.code ?? ""), n: String(r.name ?? "") }))}
              defaultSort={{ key: "revenue", dir: "desc" }}
              defaultPageSize={20}
              csvFilename={`${file(by)}.csv`}
              columns={[
                ...(by === "region" ? [] : [{ key: "code", label: "Code", sortable: true }]),
                { key: "name", label, sortable: true },
                { key: "qty", label: "Units", sortable: true, align: "r" as const },
                { key: "gross", label: "Gross", sortable: true, align: "r" as const },
                { key: "discount", label: "Discounts", sortable: true, align: "r" as const },
                { key: "returned", label: "Returns", sortable: true, align: "r" as const },
                { key: "revenue", label: "Net sales", sortable: true, align: "r" as const },
                ...(seeCost ? [{ key: "cost", label: "Cost", sortable: true, align: "r" as const }, { key: "margin", label: "Gross profit", sortable: true, align: "r" as const }, { key: "margin_pct", label: "Margin", sortable: true, align: "r" as const }] : []),
                ...(retail ? [] : [{ key: "unmatched", label: "Not yet shipped", sortable: true, align: "r" as const }]),
                { key: "share", label: "Share", sortable: true, align: "r" as const },
                ...(by === "region" ? [] : [{ key: "trend", label: "Trend", align: "r" as const }]),
                { key: "invoices", label: "Invoices", align: "r" as const },
              ]}
            />
          </section>
        </>
      )}
    </div>
  );
}
