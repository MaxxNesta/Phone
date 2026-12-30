import Link from "next/link";
import { ArrowRight, Info, X } from "lucide-react";
import { sql } from "@/lib/db";
import { requirePermission, can } from "@/lib/auth";
import { reportBranches, scopedBranch } from "@/lib/branch-scope";
import { money, shortDate, todayLocal } from "@/lib/format";
import { BranchFilter } from "@/components/branch-filter";
import { BranchScope } from "@/components/branch-scope";
import { DetailsCloser } from "@/components/details-closer";
import { SupplyCanvas } from "@/components/supply-canvas";
import { CategoryAdd } from "@/components/category-add";
import { getFlows, buildCanvas, categoryStats, CAT_COLORS } from "@/lib/supply-chain";

export const metadata = { title: "Supply chain" };

type Search = Record<string, string | undefined>;
const jan1 = () => `${new Date().getFullYear()}-01-01`;

/**
 * Goods through the business by product category, as a flow: suppliers on
 * the left (goods receipts), the chosen categories in the middle, customers
 * on the right (what they received, less returns). One category to start — the busiest in the
 * period — and more added as needed, so the canvas stays readable.
 */
export default async function SupplyChain({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requirePermission("reports.view");
  const sp = await searchParams;
  const co = user.companyId;
  // What goods came in at is cost: kyat on the supplier side only for those who may see cost.
  const seeCost = can(user, "cost.view");
  const measure: "qty" | "value" = sp.measure === "value" && seeCost ? "value" : "qty";
  const unit = measure === "qty" ? "units" : "MMK";
  const day = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const range = { from: day(sp.from) ?? jan1(), to: day(sp.to) ?? todayLocal() };

  const [flows, groups, branches] = await Promise.all([
    scopedBranch(sp.branch).then((branchId) => getFlows(co, { ...range, branchId })),
    sql`select id, name from item_group where company_id = ${co} and is_active order by name`,
    reportBranches(),
  ]);
  const cats = (groups as unknown as { id: string; name: string }[]).map((g) => ({
    ...g, units: flows.filter((f) => f.cat === g.id).reduce((t, f) => t + f.qty, 0),
    both: flows.some((f) => f.cat === g.id && f.side === "in") && flows.some((f) => f.cat === g.id && f.side === "out"),
  }));
  // The default is a category with goods both in and out — the whole chain —
  // and of those the busiest; a category only bought or only sold is half a picture.
  const busiest = [...cats].sort((a, b) => Number(b.both) - Number(a.both) || b.units - a.units)[0];
  const chosenIds = (sp.cats ? sp.cats.split(",") : busiest && busiest.units > 0 ? [busiest.id] : [])
    .filter((id, i, all) => cats.some((c) => c.id === id) && all.indexOf(id) === i).slice(0, CAT_COLORS.length);
  const chosen = chosenIds.map((id) => cats.find((c) => c.id === id)!);
  const canvas = buildCanvas(flows, chosen, measure);
  const focusId = chosenIds.includes(sp.focus ?? "") ? sp.focus! : chosenIds[0] ?? null;
  const focusCat = canvas.cats.find((c) => c.id === focusId) ?? null;
  // The panel can be closed; picking a category opens it again.
  const panelOpen = sp.panel !== "off";
  const stats = focusId ? categoryStats(flows, focusId) : null;

  const keep = (over: Search) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...sp, ...over })) if (v) q.set(k, v);
    return `?${q}`;
  };
  const without = (id: string) => {
    const rest = chosenIds.filter((x) => x !== id);
    return keep({ cats: rest.length ? rest.join(",") : "none", focus: sp.focus === id ? undefined : sp.focus });
  };
  const n = (v: number) => (measure === "qty" ? Math.round(v).toLocaleString("en-US") : money(v));
  const net = (a: number, b: number) => `${a - b >= 0 ? "+" : "−"}${n(Math.abs(a - b))}`;

  const today = todayLocal(), month = (n: number) => {
    const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10);
  };
  const lastMonthEnd = new Date(Date.parse(`${month(0)}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10), thisYear = Number(today.slice(0, 4));
  const presets: [string, string, string][] = [
    ["This month", month(0), today], ["Last month", month(-1), lastMonthEnd], ["Last 3 months", month(-2), today],
    ["This year", `${thisYear}-01-01`, today], ["Last year", `${thisYear - 1}-01-01`, `${thisYear - 1}-12-31`],
  ];
  const preset = presets.find(([, f, t]) => f === range.from && t === range.to);

  return (
    <div className="ph">
      <DetailsCloser selector="details.ph-pop" />
      <header className="ph-head">
        <div>
          <h1>Supply chain</h1>
          <p>Goods in from suppliers and out to customers, by product category.
            <span className="ph-info" tabIndex={0} aria-label="How these figures are worked out"><Info size={14} aria-hidden="true" />
              <span role="tooltip">A wider ribbon is more {measure === "qty" ? "units" : "money"}. In is what goods receipts brought; out is what customers received, less what they returned.</span></span>
          </p>
        </div>
        <div className="ph-acts">
          <BranchScope />
          <BranchFilter branches={branches} value={sp.branch} className="ph-when ph-branch" />
          <details className="ph-pop" key={`${range.from}${range.to}`}>
            <summary className="ph-when"><small>When</small>{preset?.[0] ?? `${shortDate(range.from)} – ${shortDate(range.to)}`}</summary>
            <div className="ph-menu right">
              {presets.map(([l, f, t]) => <Link key={l} scroll={false} href={keep({ from: f, to: t })} className={preset?.[0] === l ? "on" : ""}>{l}</Link>)}
              <form method="get" className="ph-range">
                {Object.entries(sp).filter(([k, v]) => v && k !== "from" && k !== "to").map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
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
          {seeCost && (
            <nav className="ph-tabs" aria-label="Show">
              <Link scroll={false} aria-current={measure === "qty" ? "page" : undefined} className={measure === "qty" ? "on" : ""} href={keep({ measure: undefined })}>Units</Link>
              <Link scroll={false} aria-current={measure === "value" ? "page" : undefined} className={measure === "value" ? "on" : ""} href={keep({ measure: "value" })}>Value</Link>
            </nav>
          )}
          <div className="sc-cats" aria-label="Categories on the canvas">
            {canvas.cats.map((c) => (
              <span key={c.id} className="sc-chip" data-on={c.id === focusId || undefined}>
                <i style={{ background: c.color }} aria-hidden="true" />
                <Link scroll={false} href={keep({ focus: c.id, panel: undefined })}>{c.name}</Link>
                <Link scroll={false} href={without(c.id)} className="sc-chip-x" aria-label={`Remove ${c.name}`}><X size={13} aria-hidden="true" /></Link>
              </span>
            ))}
            {chosenIds.length < CAT_COLORS.length && <CategoryAdd options={cats} current={chosenIds} baseQuery={keep({ cats: undefined, focus: sp.focus })} />}
          </div>
        </div>
      </section>

      <div className="sc-board" data-panel={(panelOpen && !!focusCat) || undefined}>
        <section className="card sc-canvas" data-wide={!panelOpen || undefined}>
          {chosen.length === 0 ? (
            <div className="empty">{cats.some((c) => c.units > 0) ? "Add a category to see where its goods came from and went." : "No goods were received or sold in this period."}</div>
          ) : canvas.links.length === 0 ? (
            <div className="empty">Nothing in {chosen.map((c) => c.name).join(", ")} was received or sold in this period.</div>
          ) : (
            <SupplyCanvas left={canvas.left} cats={canvas.cats} right={canvas.right} links={canvas.links} unit={unit}
              focus={focusId} baseQuery={keep({ focus: undefined, panel: undefined })}
              fileName={`supply-chain-${range.from}-to-${range.to}`} />
          )}
        </section>

        {focusCat && stats && panelOpen && (
          <aside className="card sc-panel" aria-label={`${focusCat.name} details`}>
            <Link scroll={false} href={keep({ panel: "off" })} className="sc-close" aria-label="Close details" title="Close"><X size={16} aria-hidden="true" /></Link>
            <h2><i style={{ background: focusCat.color }} aria-hidden="true" />{focusCat.name}</h2>
            <p className="page-sub">Category · {shortDate(range.from)} – {shortDate(range.to)}</p>
            <dl className="sc-dl">
              <div><dt>Received</dt><dd>{stats.inQty.toLocaleString("en-US")} units</dd></div>
              <div><dt>Sold</dt><dd>{stats.outQty.toLocaleString("en-US")} units</dd></div>
              <div><dt>Net stock movement</dt><dd className="sc-strong">{stats.inQty - stats.outQty >= 0 ? "+" : "−"}{Math.abs(stats.inQty - stats.outQty).toLocaleString("en-US")} units</dd></div>
              <div><dt>Suppliers</dt><dd>{stats.suppliers}{stats.topSupplier && <small>most: {stats.topSupplier}</small>}</dd></div>
              <div><dt>Customers</dt><dd>{stats.customers}{stats.topCustomer && <small>most: {stats.topCustomer}</small>}</dd></div>
            </dl>
            <div className="sc-links">
              <Link href={`/inventory/movements?category=${focusCat.id}&from=${range.from}&to=${range.to}`}>Stock movements <ArrowRight size={14} aria-hidden="true" /></Link>
              <Link href={`/reports/price-history?side=sale&category=${focusCat.id}&from=${range.from}&to=${range.to}`}>Price history <ArrowRight size={14} aria-hidden="true" /></Link>
            </div>
          </aside>
        )}
      </div>

      {canvas.cats.length > 0 && (
        <section className="card">
          <div className="card-head"><h2>Selected categories</h2><span className="page-sub">{measure === "qty" ? "Units" : "MMK"}</span></div>
          <div className="tablewrap">
            <table className="ph-table">
              <thead><tr><th>Category</th><th className="r">Received</th><th className="r">Sold</th><th className="r">Net movement</th><th className="r">Suppliers</th><th className="r">Customers</th></tr></thead>
              <tbody>
                {canvas.cats.map((c) => {
                  const s = categoryStats(flows, c.id);
                  return (
                    <tr key={c.id} data-active={c.id === focusId || undefined}>
                      <td><span className="sc-dot" style={{ background: c.color }} aria-hidden="true" /><Link scroll={false} href={keep({ focus: c.id, panel: undefined })} className="ph-prod">{c.name}</Link></td>
                      <td className="r">{n(c.inTotal)}</td>
                      <td className="r">{n(c.outTotal)}</td>
                      <td className="r"><strong>{net(c.inTotal, c.outTotal)}</strong></td>
                      <td className="r">{s.suppliers}</td>
                      <td className="r">{s.customers}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="ph-foot"><span className="page-sub">Sold is less customer returns; goods sent back to suppliers are not taken off. Net movement is received less sold in the period, not stock on hand.</span></div>
        </section>
      )}
    </div>
  );
}
