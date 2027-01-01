import Link from "next/link";
import { ClickRow } from "@/components/click-row";
import { DetailsCloser } from "@/components/details-closer";
import { ArrowLeft, Download, Info } from "lucide-react";
import { sql } from "@/lib/db";
import { requirePermission, can } from "@/lib/auth";
import { levelSeen, reportBranches, scopedBranch, seenLocations, seenRows } from "@/lib/branch-scope";
import { getPriceHistory, getOrderInvoiceVariance, type PriceSide, type PriceRow } from "@/lib/queries";
import { OrderVariance } from "./variance";
import { money, shortDate, todayLocal } from "@/lib/format";
import { paginate } from "@/lib/paging";
import { Pager } from "@/components/pager";
import { PricePicker } from "@/components/price-picker";
import { PriceSearch } from "@/components/price-search";
import { PriceProduct } from "@/components/price-product";
import { productPrices } from "@/lib/price-product";
import { productTrends, priceChanges, type ProductTrend, type PriceChange } from "@/lib/price-trends";

const pct = (c: number) => `${(Math.abs(c) * 100).toFixed(Math.abs(c) < 0.001 ? 2 : 1)}%`;
/** Flat only when the price did not move by a whole kyat. */
const flat = (t: ProductTrend) => Math.abs(t.last - t.first) < 0.5;
const moved = (t: ProductTrend) => t.spark.length > 1 && t.change !== null && !flat(t);

/** Up, down or flat, said in words and an arrow as well as colour. */
function Change({ t }: { t: ProductTrend }) {
  const c = t.spark.length > 1 ? t.change : null;
  if (c === null) return <span className="page-sub">—</span>;
  if (flat(t)) return <span className="ph-flat">No change</span>;
  return c > 0
    ? <span className="ph-up"><span aria-hidden="true">▲</span> {pct(c)}<span className="sr-only"> up</span></span>
    : <span className="ph-down"><span aria-hidden="true">▼</span> {pct(c)}<span className="sr-only"> down</span></span>;
}

/** A day-by-day line small enough for a table cell; one day is a dot. */
function Spark({ v }: { v: number[] }) {
  const w = 96, h = 24, lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
  const pts = v.map((y, i) => `${v.length === 1 ? w / 2 : (i / (v.length - 1)) * w},${h - 3 - ((y - lo) / span) * (h - 6)}`);
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" className="ph-spark">
      {v.length > 1 ? <polyline points={pts.join(" ")} fill="none" stroke="var(--chart-1)" strokeWidth={1.5} strokeLinejoin="round" />
        : <circle cx={w / 2} cy={h / 2} r={2} fill="var(--chart-1)" />}
    </svg>
  );
}

export const metadata = { title: "Price history" };

type Search = Record<string, string | undefined>;

const firstOfLastMonth = () => {
  const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1);
  return d.toISOString().slice(0, 10);
};

/** Columns of the product table that sort, and how. */
const SORTS: Record<string, (t: ProductTrend) => number | string> = {
  product: (t) => t.item.toLowerCase(), orders: (t) => t.orders, qty: (t) => t.qty, avg: (t) => t.avg,
  low: (t) => t.low, high: (t) => t.high, range: (t) => t.high - t.low, change: (t) => (moved(t) ? Math.abs(t.change!) : -1),
};

/**
 * What each unit was actually bought and sold for. Two views of one set of
 * lines: an overview of every product — how often, how much, and how far its
 * price moved — and, once a product is picked, that product alone: its price
 * over time and how it differed by customer group, price level, branch,
 * customer or supplier, and discount.
 */
/** A link's id, or nothing: a hand-typed ?category=x must not reach the database as a uuid. */
const uuid = (v: string | undefined) => (v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : undefined);

export default async function PriceHistory({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requirePermission("reports.view");
  const sp = await searchParams;
  const co = user.companyId;
  // What was paid for stock is cost: shown only to those who may see cost.
  const seeCost = can(user, "cost.view");
  const side: PriceSide = sp.side === "sale" || !seeCost ? "sale" : sp.side === "receipt" ? "receipt" : "purchase";
  // Order against invoice: purchase prices, so cost-only too.
  const variance = seeCost && sp.side === "variance";
  // The price list's own changes (0236/0237): every dated price, against the one before it.
  const listTab = sp.side === "list";
  const tab = listTab ? "list" : variance ? "variance" : side;
  const buying = side !== "sale";
  const isDay = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const range = { from: isDay(sp.from) ?? firstOfLastMonth(), to: isDay(sp.to) ?? todayLocal() };

  const filters = {
    q: sp.q || undefined, partnerId: uuid(sp.partner), currency: sp.currency || undefined,
    locationId: uuid(sp.location), from: range.from, to: range.to,
    categoryId: uuid(sp.category), brandId: uuid(sp.brand), branchId: (await scopedBranch(uuid(sp.branch))) ?? undefined,
  };
  const [rows, vrows, partners, currencies, locations, categories, brands, branches] = await Promise.all([
    variance || listTab ? Promise.resolve([] as PriceRow[]) : getPriceHistory(co, side, filters),
    variance ? getOrderInvoiceVariance(co, filters) : Promise.resolve([]),
    buying
      ? sql`select id, name from business_partner where company_id = ${co} and is_supplier and is_active order by name`
      : sql`select id, name from business_partner where company_id = ${co} and is_customer and is_active order by name`,
    sql`select code from currency order by code`,
    sql`select id, name from location where company_id = ${co} and is_stock_location and is_active order by code`.then((r) => seenRows(r as unknown as { id: string }[], "id")),
    sql`select id, name from item_group where company_id = ${co} and is_active order by name`,
    sql`select id, name from brand where company_id = ${co} and is_active order by name`,
    reportBranches(),
  ]);

  // Every save of the price list (0260), a same-day replacement included,
  // against the price before it: the one it replaced, else the save before.
  const listChanges = listTab ? await sql`
    select * from (
      select to_char(c.valid_from, 'YYYY-MM-DD') as date, c.changed_at, i.id as item_id, i.code, i.name,
             (c.changed_at at time zone coalesce(co.timezone, 'Asia/Yangon'))::date as saved_on,
             u.code as uom, (c.uom_id = i.base_uom_id) as is_base, pl.name as level, pl.sort_order,
             c.price::float as price, c.note, coalesce(us.name, us.email) as who,
             (c.actor_id is null and c.changed_at = c.valid_from::timestamp at time zone coalesce(co.timezone, 'Asia/Yangon')) as time_unknown,
             coalesce(c.old_price, lag(c.price) over w)::float as prev,
             (c.old_price is not null or lag(c.changed_at) over w is not null) as had_prev,
             i.item_group_id, i.brand_id
        from item_price_change c
        join company co on co.id = c.company_id
        join item i on i.id = c.item_id
        join uom u on u.id = c.uom_id
        join price_level pl on pl.id = c.price_level_id
        left join app_user us on us.id = c.actor_id
       where c.company_id = ${co} and ${levelSeen(await seenLocations())}
      window w as (partition by c.item_id, c.price_level_id, c.uom_id order by c.changed_at)
    ) x
     where x.saved_on between ${range.from}::date and ${range.to}::date
       and (${filters.q ?? null}::text is null or x.code ilike ${"%" + (filters.q ?? "") + "%"} or x.name ilike ${"%" + (filters.q ?? "") + "%"})
       and (${filters.categoryId ?? null}::uuid is null or x.item_group_id = ${filters.categoryId ?? null}::uuid)
       and (${filters.brandId ?? null}::uuid is null or x.brand_id = ${filters.brandId ?? null}::uuid)
     order by x.changed_at desc, x.code, x.is_base desc, x.uom, x.sort_order
     limit 1000` as unknown as ListChange[] : [];

  const trends = productTrends(rows);
  const byLines = [...trends].sort((a, b) => b.lines - a.lines || a.item.localeCompare(b.item));
  // A product view opens when one is picked, or when the Product search names
  // one: an exact SKU, or a search that leaves a single product.
  const needle = (sp.q ?? "").trim().toLowerCase();
  const searched = needle ? (byLines.find((t) => t.code.toLowerCase() === needle) ?? (trends.length === 1 ? trends[0] : undefined)) : undefined;
  const focus: ProductTrend | undefined = trends.find((t) => t.key === sp.item) ?? searched;

  const keep = (over: Search) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...sp, page: undefined, ...over })) if (v) q.set(k, v);
    return `?${q}`;
  };
  const exportHref = `/reports/price-history/export${keep({ side: tab })}`;
  const partnerLabel = buying ? "Supplier" : "Customer";
  const pick = (k: string) => keep({ item: k, view: undefined, sort: undefined, products: undefined });
  // The product list offers every product in the period, not only what the
  // Product search left: arriving by searching one SKU must still let you
  // switch to another. Read again without the search only in that case.
  const pickFrom = focus && filters.q ? productTrends(await getPriceHistory(co, side, { ...filters, q: undefined }))
    .sort((a, b) => b.lines - a.lines || a.item.localeCompare(b.item)) : byLines;
  const pickerOptions = pickFrom.map((t) => ({ key: t.key, item: t.item, code: t.code, uom: t.uom, lines: t.lines, change: moved(t) ? t.change : null }));
  /* The header and tools (2026-12-06, owner-approved preview): When as a menu,
     the note behind an (i), tabs beside the search, filters as pills — the
     three most used in view, the rest under More with chips for what is set.
     Plain links and GET forms: every choice stays in the URL. */
  const today = todayLocal();
  const ymd = (d: Date) => d.toISOString().slice(0, 10);
  const monthStart = (n: number) => { const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return ymd(d); };
  const presets: [string, string, string][] = [
    ["This month", monthStart(0), today],
    ["Last month", monthStart(-1), ymd(new Date(Date.parse(`${monthStart(0)}T00:00:00Z`) - 86_400_000))],
    ["Last 3 months", monthStart(-2), today],
    ["This year", `${today.slice(0, 4)}-01-01`, today],
    ["All time", "2000-01-01", today],
  ];
  const preset = presets.find(([, f, t]) => f === range.from && t === range.to);
  const whenLabel = preset?.[0] ?? `${shortDate(range.from)} – ${shortDate(range.to)}`;
  type Opt = { id: string; name: string };
  const named = (opts: unknown, id?: string) => (opts as Opt[]).find((o) => o.id === id)?.name;
  const pills: [string, string, Opt[]][] = [
    ...(!listTab ? [["partner", partnerLabel, partners as unknown as Opt[]]] as [string, string, Opt[]][] : []),
    ...(!variance ? [["category", "Category", categories as unknown as Opt[]], ["brand", "Brand", brands as unknown as Opt[]]] as [string, string, Opt[]][] : []),
  ];
  const moreFields: [string, string, Opt[]][] = !listTab ? [
    ["currency", "Currency", (currencies as unknown as { code: string }[]).map((c) => ({ id: c.code, name: c.code }))],
    ["location", "Warehouse", locations as unknown as Opt[]],
    ...(!variance ? [["branch", "Branch", branches as unknown as Opt[]]] as [string, string, Opt[]][] : []),
  ] : [];
  const moreSet = moreFields.filter(([k]) => sp[k]);
  const anyFilter = [...pills, ...moreFields].some(([k]) => sp[k]);
  const hidden = (skip: string[]) => Object.entries({ ...sp, side: tab, page: undefined }).filter(([k, v]) => v && !skip.includes(k))
    .map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);

  return (
    <div className="ph">
      <DetailsCloser selector="details.ph-pop" />
      <header className="ph-head">
        <div>
          <h1>Price history</h1>
          <p>{listTab ? "Changes to the price list, as they were." : "What things actually sold and were bought for, and how the price list moved."}
            <span className="ph-info" tabIndex={0} aria-label="How prices are measured"><Info size={14} aria-hidden="true" />
              <span role="tooltip">{listTab
                ? "Every save to the price list, by level and unit, with who and when, against the price before it. A second save for the same day is listed too, against the price it replaced."
                : variance
                ? "Supplier bills against the purchase order behind them. A bill raised straight from an order is held to its price, so a difference comes from goods received first and billed later at another price."
                : "Net unit price after line discounts, before tax. Converted at each document's own saved exchange rate, so a later rate change does not alter history."}</span></span>
          </p>
        </div>
        <div className="ph-acts">
          <details className="ph-pop">
            <summary className="ph-when"><small>When</small>{whenLabel}</summary>
            <div className="ph-menu right">
              {presets.map(([l, f, t]) => <Link key={l} scroll={false} href={keep({ from: f, to: t })} className={preset?.[0] === l ? "on" : ""}>{l}</Link>)}
              <form method="get" className="ph-range">
                {hidden(["from", "to"])}
                <label><span>From</span><input type="date" name="from" defaultValue={range.from} /></label>
                <label><span>To</span><input type="date" name="to" defaultValue={range.to} /></label>
                <button type="submit" className="btn">Show</button>
              </form>
            </div>
          </details>
          {!listTab && <a href={exportHref} className="pl-ghost ci-btn"><Download size={15} aria-hidden="true" /> Export</a>}
        </div>
      </header>

      <section className="ph-tools">
        <div className="ph-bar">
          <nav className="ph-tabs" aria-label="What to look at">
            {seeCost && <Link scroll={false} className={!variance && !listTab && side === "purchase" ? "on" : ""} href={keep({ side: "purchase", partner: undefined })}>Purchases</Link>}
            {seeCost && <Link scroll={false} className={!variance && !listTab && side === "receipt" ? "on" : ""} href={keep({ side: "receipt", partner: undefined })}>Goods receipts</Link>}
            <Link scroll={false} className={!variance && !listTab && side === "sale" ? "on" : ""} href={keep({ side: "sale", partner: undefined })}>Sales</Link>
            <Link scroll={false} className={listTab ? "on" : ""} href={keep({ side: "list", partner: undefined, item: undefined })}>Price list</Link>
            {seeCost && <Link scroll={false} className={variance ? "on" : ""} href={keep({ side: "variance", partner: undefined, item: undefined })}>Order vs invoice</Link>}
          </nav>
          <PriceSearch key={`${sp.q ?? ""}|${focus?.key ?? ""}`} options={pickerOptions} value={sp.q ?? ""}
            base={keep({ q: undefined, item: undefined })} current={focus ? { code: focus.code, item: focus.item } : null} />
        </div>
        {(pills.length > 0 || moreFields.length > 0) && (
          <div className="ph-filters">
            {pills.filter(([, , opts]) => opts.length > 1).map(([k, label, opts]) => (
              <details key={k} className="ph-pop">
                <summary className={`ph-pill${sp[k] ? " on" : ""}`}>{sp[k] ? <><small>{label}</small>{named(opts, sp[k]) ?? "—"}</> : label}</summary>
                <div className="ph-menu">
                  <Link scroll={false} href={keep({ [k]: undefined })} className={!sp[k] ? "on" : ""}>Any {label.toLowerCase()}</Link>
                  {opts.map((o) => <Link key={o.id} scroll={false} href={keep({ [k]: o.id })} className={sp[k] === o.id ? "on" : ""}>{o.name}</Link>)}
                </div>
              </details>
            ))}
            {moreFields.length > 0 && (
              <details className="ph-pop">
                <summary className={`ph-pill${moreSet.length ? " on" : ""}`}>More{moreSet.length ? ` · ${moreSet.length}` : ""}</summary>
                <form method="get" className="ph-menu wide">
                  {hidden(moreFields.map(([k]) => k))}
                  {moreFields.map(([k, label, opts]) => (
                    <label key={k}><span>{label}</span>
                      <select name={k} defaultValue={sp[k] ?? ""}>
                        <option value="">Any {label.toLowerCase()}</option>
                        {opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                      </select></label>
                  ))}
                  <button type="submit" className="btn">Done</button>
                </form>
              </details>
            )}
            {moreSet.map(([k, label, opts]) => (
              <span key={k} className="ph-chip">{label}: <b>{named(opts, sp[k]) ?? sp[k]}</b>
                <Link scroll={false} href={keep({ [k]: undefined })} aria-label={`Remove ${label}`}>×</Link></span>
            ))}
            {anyFilter && <Link scroll={false} className="ph-clear" href={keep(Object.fromEntries([...pills, ...moreFields].map(([k]) => [k, undefined])))}>Clear all</Link>}
          </div>
        )}
      </section>

      {listTab ? <ListChanges rows={listChanges} />
        : variance ? <OrderVariance rows={vrows} all={sp.only === "all"} keep={keep} />
        : focus ? <ProductView focus={focus} co={co} seeCost={seeCost} keep={keep} sp={sp}
            pickerOptions={pickerOptions} range={range} filters={filters} />
        : <Overview rows={rows} trends={trends} side={side} sp={sp} keep={keep} pick={pick} partnerLabel={partnerLabel} range={range} />}
    </div>
  );
}

type ListChange = { date: string; item_id: string; code: string; name: string; uom: string; is_base: boolean;
  level: string; price: number | null; prev: number | null; had_prev: boolean; note?: string | null;
  changed_at?: string | Date; who?: string | null; time_unknown?: boolean };

/** The price list's changes: each dated price beside the one before it, at its level and unit. */
function ListChanges({ rows }: { rows: ListChange[] }) {
  if (rows.length === 0) return <div className="card"><div className="empty">No price list changes in this period.</div></div>;
  return (
    <div className="card">
      <div className="card-head"><h2>Price list changes</h2><span className="page-sub">{rows.length} change{rows.length === 1 ? "" : "s"}</span></div>
      <div className="tablewrap">
        <table>
          <thead>
            <tr><th>Saved</th><th>Product</th><th>Unit</th><th>Level</th><th>From</th><th className="r">Before</th><th className="r">After</th><th className="r">Change</th><th>Note</th></tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const pct = r.price != null && r.prev != null && r.prev > 0 ? ((r.price - r.prev) / r.prev) * 100 : null;
              return (
                <tr key={`${r.item_id}-${r.uom}-${r.level}-${r.date}-${i}`}>
                  <td className="code">{r.changed_at && !r.time_unknown ? new Date(r.changed_at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : r.date}
                    {r.who && <div className="subline">{r.who}</div>}</td>
                  <td><Link href={`/items/${r.item_id}`}>{r.code}</Link><div className="subline">{r.name}</div></td>
                  <td>{r.uom}</td>
                  <td>{r.level}</td>
                  <td className="code">{r.date}</td>
                  <td className="r">{!r.had_prev ? <span className="subline">new</span> : r.prev == null ? <span className="subline">no price</span> : money(r.prev)}</td>
                  <td className="r">{r.price == null ? <span className="subline">removed</span> : <strong>{money(r.price)}</strong>}</td>
                  <td className="r">{pct == null ? "—" : <span style={{ color: pct > 0 ? "var(--link)" : pct < 0 ? "var(--bad)" : undefined }}>{pct > 0 ? "+" : ""}{pct.toFixed(1)}%</span>}</td>
                  <td className="subline">{r.note ?? ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Every product: tiles, the product table, then price changes and lines. */
function Overview({ rows, trends, side, sp, keep, pick, partnerLabel, range }: {
  rows: PriceRow[]; trends: ProductTrend[]; side: PriceSide; sp: Search; range: { from: string; to: string };
  keep: (o: Search) => string; pick: (k: string) => string; partnerLabel: string;
}) {
  const changes = priceChanges(rows);
  const up = trends.filter((t) => moved(t) && t.change! > 0).length;
  const down = trends.filter((t) => moved(t) && t.change! < 0).length;
  const allProducts = sp.products === "all";
  const desc = (sp.sort ?? "-change").startsWith("-");
  const key = (sp.sort ?? "-change").replace(/^-/, "");
  const by = SORTS[key] ?? SORTS.change;
  const list = (allProducts ? trends : trends.filter(moved)).sort((a, b) => {
    const x = by(a), y = by(b);
    return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1) || b.lines - a.lines;
  });
  const pgp = paginate(list, sp.ppage, 15);
  const head = (k: string, label: string, r = true) => {
    const on = key === k;
    return (
      <th className={r ? "r" : undefined} aria-sort={on ? (desc ? "descending" : "ascending") : undefined}>
        <Link scroll={false} className="ph-sort" href={keep({ sort: on && desc ? k : `-${k}`, ppage: undefined })}>
          {label}{on && <span aria-hidden="true"> {desc ? "↓" : "↑"}</span>}
        </Link>
      </th>
    );
  };
  if (trends.length === 0) return <ChangesAndLines rows={rows} changes={changes} side={side} sp={sp} keep={keep} pick={pick} partnerLabel={partnerLabel} />;
  return (
    <>
      {/* The summary as one cobalt card and three plain figures (2026-12-06, preview v2). */}
      <section className="pp-kpis">
        <div className="pl-dark pp-hero">
          <span className="pp-tk">{side === "sale" ? "Sold at" : side === "receipt" ? "Received at" : "Bought at"} · {shortDate(range.from)} – {shortDate(range.to)}</span>
          <b>{changes.length.toLocaleString("en-US")}<small>price changes</small></b>
          <span className="pp-split"><span><i className="d" />{down} products down</span><span><i className="u" />{up} up</span></span>
        </div>
        <div className="pp-k"><small>Products {side === "sale" ? "sold" : "bought"}</small><b>{trends.length.toLocaleString("en-US")}</b><span>{trends.filter(moved).length} changed price</span></div>
        <div className="pp-k"><small>Posted lines</small><b>{rows.length.toLocaleString("en-US")}</b><span>net of discount, before tax</span></div>
        {(() => {
          const w = trends.filter((t) => t.low > 0).sort((a, b) => (b.high - b.low) / b.low - (a.high - a.low) / a.low)[0];
          return <div className="pp-k"><small>Widest range</small><b>{w ? pct((w.high - w.low) / w.low) : "—"}</b><span>{w ? `${w.item}, ${money(w.low)} – ${money(w.high)}` : "no product yet"}</span></div>;
        })()}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Products<span className="page-sub"> · pick one to see its prices in detail</span></h2>
          <div className="scopetabs" role="tablist" aria-label="Products">
            <Link scroll={false} className="scopetab" data-active={!allProducts} href={keep({ products: undefined, ppage: undefined })}>Price changed <span className="scopetab-n">{trends.filter(moved).length}</span></Link>
            <Link scroll={false} className="scopetab" data-active={allProducts} href={keep({ products: "all", ppage: undefined })}>All products <span className="scopetab-n">{trends.length}</span></Link>
          </div>
        </div>
        <div className="tablewrap">
          <table className="ph-table">
            <thead>
              <tr>
                {head("product", "Product / item code", false)}<th>Unit</th>
                {head("orders", side === "sale" ? "Invoices" : "Bills")}{head("qty", "Qty")}{head("avg", "Average")}
                {head("low", "Lowest")}{head("high", "Highest")}{head("range", "Range")}{head("change", "Change")}<th>Trend</th>
              </tr>
            </thead>
            <tbody>
              {pgp.rows.map((t) => (
                <ClickRow key={t.key} className="ph-pick-row" href={pick(t.key)}>
                  <td className="wrapcell"><Link scroll={false} href={pick(t.key)} className="ph-prod">{t.item}</Link><div className="ph-sku">{t.code}</div></td>
                  <td>{t.uom}</td>
                  <td className="r">{t.orders}</td>
                  <td className="r">{t.qty.toLocaleString("en-US")}</td>
                  <td className="r ph-base">{money(t.avg)}</td>
                  <td className="r">{money(t.low)}</td>
                  <td className="r">{money(t.high)}</td>
                  <td className="r">{t.high - t.low >= 0.5 ? <>{money(t.high - t.low)}<div className="ph-sku">{t.low > 0 ? pct((t.high - t.low) / t.low) : ""}</div></> : "—"}</td>
                  <td className="r"><Change t={t} /></td>
                  <td><Spark v={t.spark} /></td>
                </ClickRow>
              ))}
              {list.length === 0 && <tr><td colSpan={10} className="page-sub" style={{ textAlign: "center", padding: 24 }}>No product&rsquo;s price moved in these filters. All products shows every one.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="ph-foot">
          <span className="page-sub">Average is quantity-weighted. Range is highest less lowest. Change is the first day&rsquo;s price against the last.</span>
          <Pager p={pgp} params={sp} name="ppage" />
        </div>
      </section>

      <ChangesAndLines rows={rows} changes={changes} side={side} sp={sp} keep={keep} pick={pick} partnerLabel={partnerLabel} />
    </>
  );
}

/**
 * One product (2026-12-06, owner-approved preview v2): today's prices across
 * every price level, then what it sold at, was bought at and was listed at on
 * one interactive chart, the price by any grouping, and every change. Sales,
 * purchases and the price list together, whichever tab it was opened from.
 */
async function ProductView({ focus, co, seeCost, keep, sp, pickerOptions, range, filters }: {
  focus: ProductTrend; co: string; seeCost: boolean; keep: (o: Search) => string; sp: Search;
  pickerOptions: { key: string; item: string; code: string; uom: string; lines: number; change: number | null }[];
  range: { from: string; to: string };
  filters: { partnerId?: string; currency?: string; locationId?: string; branchId?: string };
}) {
  const [itemId, uom] = focus.key.split(":");
  const d = await productPrices(co, itemId, uom, range, { currency: filters.currency, locationId: filters.locationId, branchId: filters.branchId }, seeCost);
  const first = d.current.find((l) => l.price !== null);
  const clear = keep({ item: undefined, q: sp.q && sp.q.trim().toLowerCase() === focus.code.toLowerCase() ? undefined : sp.q });
  return (
    <div className="pp">
      <header className="pp-head">
        <div>
          <Link scroll={false} href={clear} className="pp-back"><ArrowLeft size={16} aria-hidden="true" /> All products</Link>
          <span className="pp-code">{focus.code} · per {uom}</span>
          <h2>{focus.item}</h2>
        </div>
        <PricePicker value={focus.key} baseQuery={keep({ item: undefined, q: undefined })} options={pickerOptions} />
      </header>

      <section className="pl-dark pp-today">
        <span className="pp-tk">Today</span>
        <div className="pp-levels" role="list" aria-label="Price levels today">
          {d.current.map((l) => <span key={l.name} role="listitem"><small>{l.name}</small><b>{l.price === null ? "—" : money(l.price)}</b></span>)}
        </div>
        <div className="pp-tvals">
          {seeCost && <span><small>Last cost</small><b>{d.lastCost ? money(d.lastCost.price) : "—"}</b></span>}
          {seeCost && <span><small>Margin on {first?.name ?? "the list"}</small><b>{first?.price && d.lastCost ? `${(((first.price - d.lastCost.price) / first.price) * 100).toFixed(1)}%` : "—"}</b></span>}
          <span><small>Last sold at</small><b>{d.lastSale ? money(d.lastSale.price) : "—"}</b></span>
        </div>
        <Link href="/items/prices" className="pp-btn">Change prices in Price levels →</Link>
      </section>

      <PriceProduct sales={d.sales} bills={d.bills} levels={d.levels} changes={d.changes} seeCost={seeCost} uom={uom} />
    </div>
  );
}

/** The days prices moved, or every posted line — one switch. */
function ChangesAndLines({ rows, changes, side, sp, keep, pick, partnerLabel }: {
  rows: PriceRow[]; changes: PriceChange[]; side: PriceSide; sp: Search;
  keep: (o: Search) => string; pick: ((k: string) => string) | null; partnerLabel: string;
}) {
  const showAll = sp.view === "all";
  const pg = paginate(rows, sp.page, 25);
  const pgc = paginate(changes, sp.page, 25);
  const docs = side === "sale" ? "Sales invoice" : side === "receipt" ? "Goods receipt" : "Purchase invoice";
  return (
    <div className="card">
      <div className="card-head">
        <h2>{showAll ? "All lines" : "Price changes"}</h2>
        <div className="scopetabs" role="tablist" aria-label="Show">
          <Link scroll={false} className="scopetab" data-active={!showAll} href={keep({ view: undefined })}>Price changes <span className="scopetab-n">{changes.length}</span></Link>
          <Link scroll={false} className="scopetab" data-active={showAll} href={keep({ view: "all" })}>All lines <span className="scopetab-n">{rows.length}</span></Link>
        </div>
      </div>
      {!showAll ? (
        <>
          <div className="tablewrap">
            <table className="ph-table">
              <thead>
                <tr>
                  <th>Date</th>{pick && <th>Product / item code</th>}<th className="r">Previous price</th><th className="r">New price</th>
                  <th className="r">Change</th><th>{docs}s</th>
                </tr>
              </thead>
              <tbody>
                {pgc.rows.map((c) => (
                  <tr key={`${c.key}-${c.date}`}>
                    <td>{shortDate(c.date)}</td>
                    {pick && <td className="wrapcell"><Link scroll={false} href={pick(c.key)} className="ph-prod">{c.item}</Link><div className="ph-sku">{c.code} · per {c.uom}</div></td>}
                    <td className="r">{money(c.prev)}<div className="ph-sku">{shortDate(c.prevDate)}</div></td>
                    <td className="r ph-base">{money(c.next)}</td>
                    <td className="r">
                      <span className={c.change > 0 ? "ph-up" : "ph-down"}><span aria-hidden="true">{c.change > 0 ? "▲" : "▼"}</span> {money(Math.abs(c.change))}<span className="sr-only">{c.change > 0 ? " up" : " down"}</span></span>
                      {c.pct !== null && <div className="ph-sku">{pct(c.pct)}</div>}
                    </td>
                    <td>{c.docs.slice(0, 3).map((d, i) => <span key={d.id}>{i > 0 && ", "}<Link href={`/documents/${d.id}`}>{d.no}</Link></span>)}{c.docs.length > 3 && <span className="ph-sku"> +{c.docs.length - 3}</span>}</td>
                  </tr>
                ))}
                {changes.length === 0 && <tr><td colSpan={pick ? 6 : 5} className="page-sub" style={{ textAlign: "center", padding: 24 }}>No price moved in these filters{rows.length > 0 ? ". All lines shows what was posted." : "."}</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="ph-foot">
            <span className="page-sub">{changes.length.toLocaleString("en-US")} price change{changes.length === 1 ? "" : "s"} · a day whose price (quantity-weighted) differs from that product&rsquo;s previous day in the period</span>
            <Pager p={pgc} params={sp} />
          </div>
        </>
      ) : (
        <>
          <div className="tablewrap">
            <table className="ph-table">
              <thead>
                <tr>
                  <th>Date</th><th>Product / item code</th><th>{partnerLabel}</th><th>{docs}</th>
                  <th className="r">Qty / Unit</th><th className="r">Actual unit price</th>
                  <th className="r">FX rate to MMK</th><th className="r">Unit price (MMK)</th>
                </tr>
              </thead>
              <tbody>
                {pg.rows.map((r, i) => (
                  <tr key={`${r.doc_id}-${i}`}>
                    <td>{shortDate(r.date)}</td>
                    <td className="wrapcell"><div className="ph-prod">{r.item}</div><div className="ph-sku">{r.code}</div></td>
                    <td>{r.partner}</td>
                    <td><Link href={`/documents/${r.doc_id}`}>{r.doc_no}</Link></td>
                    <td className="r">{r.qty.toLocaleString("en-US")} {r.uom}</td>
                    <td className="r"><span className="ph-cur">{r.currency}</span> {r.currency === "MMK" ? money(r.unit_fc) : r.unit_fc.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                    <td className="r">{r.rate.toLocaleString("en-US", { maximumFractionDigits: 4 })}</td>
                    <td className="r ph-base">{money(r.unit_base)}</td>
                  </tr>
                ))}
                {rows.length === 0 && <tr><td colSpan={8} className="page-sub" style={{ textAlign: "center", padding: 24 }}>No {side === "sale" ? "sales" : "purchases"} match these filters.</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="ph-foot">
            <span className="page-sub">Showing {rows.length.toLocaleString("en-US")} line{rows.length === 1 ? "" : "s"}{rows.length >= 5000 ? " — the latest 5,000; narrow the dates for more" : ""}</span>
            <Pager p={pg} params={sp} />
          </div>
        </>
      )}
    </div>
  );
}
