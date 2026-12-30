import { serialTrackingOn } from "@/lib/features";
import { getCompany } from "@/lib/queries";
import Link from "next/link";
import { Info } from "lucide-react";
import { BranchScope } from "@/components/branch-scope";
import { branchLocations, reportBranches } from "@/lib/branch-scope";
import { BranchFilter } from "@/components/branch-filter";
import { requirePermission, can } from "@/lib/auth";
import { notDeliveredTotal } from "@/lib/earned-sales";
import { phoneSales, atCostSales, SALES_DIMENSIONS, type SalesDimension, stripCost } from "@/lib/phone";
import { todayLocal, shortDate } from "@/lib/format";
import { AtCostNote } from "@/components/at-cost-note";
import { locScope } from "@/lib/queries";
import { DetailsCloser } from "@/components/details-closer";
import { SalesMarginView, type SmRow } from "@/components/sales-margin";

export const metadata = { title: "Sales & margin" };

/*
 * Sales & margin, redesigned 2026-12-08 from the owner-approved preview: one
 * calm summary band, five groupings plus More, the top eight as roomy rows
 * with the margin coloured, three plain-words insights, the full table one
 * tap away, a search with suggestions and an export. Same figures as before:
 * what customers received less what they returned, at the cost each sale carried.
 */

type Search = { from?: string; to?: string; by?: string; scope?: string; branch?: string };
const TABS: SalesDimension[] = ["model", "customer", "salesperson", "storage"];
const MORE: SalesDimension[] = ["brand", "variant", "ram", "colour", "region", "branch", "day", "imei"];
const isDate = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export default async function PhoneSalesReport({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requirePermission("reports.view");
  const sp = await searchParams;
  const today = todayLocal();
  const from = isDate(sp.from) ? sp.from! : today.slice(0, 8) + "01";
  let to = isDate(sp.to) ? sp.to! : today;
  if (to < from) to = from;
  const by = (sp.by && sp.by in SALES_DIMENSIONS ? sp.by : "model") as SalesDimension;
  const seeCost = can(user, "cost.view"), serials = serialTrackingOn(await getCompany());
  const dimName = (k: SalesDimension) => (k === "model" && !serials ? "Product" : SALES_DIMENSIONS[k]);
  const shown = (k: SalesDimension) => serials || !["imei", "storage", "ram"].includes(k);
  const [locs, branches] = await Promise.all([branchLocations(sp.branch), reportBranches()]);

  // The grouping asked for, the days for the month bars, and devices alone for the mix: one round.
  const [raw, days, devices, atCost, waiting] = await Promise.all([
    phoneSales(user.companyId, from, to, by, false, locs),
    by === "day" ? null : phoneSales(user.companyId, from, to, "day", false, locs),
    phoneSales(user.companyId, from, to, "brand", true, locs),
    atCostSales(user.companyId, from, to, locScope(locs) as never),
    notDeliveredTotal(user.companyId, to, locScope(locs) as never),
  ]);
  const dayRows = (by === "day" ? raw : days ?? []) as any[];
  const rows = (stripCost(raw as Record<string, any>[], seeCost) as any[]).map((r): SmRow => ({
    key: String(r.key), code: r.code ?? null, units: Number(r.units ?? 0), revenue: Number(r.revenue ?? 0),
    cost: seeCost ? Number(r.cost ?? 0) : null,
  }));
  const months = new Map<string, number>();
  for (const d of dayRows) months.set(String(d.key).slice(0, 7), (months.get(String(d.key).slice(0, 7)) ?? 0) + Number(d.revenue ?? 0));
  const dev = (devices as any[]).reduce((a, r) => ({ units: a.units + Number(r.units), revenue: a.revenue + Number(r.revenue), cost: a.cost + Number(r.cost ?? 0) }), { units: 0, revenue: 0, cost: 0 });

  const link = (over: Partial<Search>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ from, to, by, scope: sp.scope, branch: sp.branch, ...over })) if (v) q.set(k, String(v));
    return `/reports/phone-sales?${q.toString()}`;
  };
  const monthStart = (n: number) => { const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
  const year = Number(today.slice(0, 4));
  const presets: [string, string, string][] = [
    ["This month", monthStart(0), today], ["Last month", monthStart(-1), addDays(monthStart(0), -1)],
    ["Last 3 months", monthStart(-2), today], ["This year", `${year}-01-01`, today], ["Last year", `${year - 1}-01-01`, `${year - 1}-12-31`],
  ];
  const preset = presets.find(([, f, t]) => f === from && t === to);

  return (
    <div className="ph smg">
      <DetailsCloser selector="details.ph-pop" />
      <header className="ph-head">
        <div>
          <h1>Sales &amp; margin</h1>
          <p>What sold, what it earned{seeCost ? ", and where the margin is thin" : ""}.
            <span className="ph-info" tabIndex={0} aria-label="How these figures are worked out"><Info size={14} aria-hidden="true" />
              <span role="tooltip">Goods customers have received, less what they returned: a sale over the counter on its own day, a delivery on the day it is delivered. Cost is what the same goods cost, free items given with them too, as the ledger has it.</span></span>
          </p>
        </div>
        <div className="ph-acts">
          <BranchScope />
          <BranchFilter branches={branches} value={sp.branch} className="ph-when ph-branch" />
          <details className="ph-pop">
            <summary className="ph-when"><small>When</small>{preset?.[0] ?? `${shortDate(from)} – ${shortDate(to)}`}</summary>
            <div className="ph-menu right">
              {presets.map(([l, f, t]) => <Link key={l} scroll={false} href={link({ from: f, to: t })} className={preset?.[0] === l ? "on" : ""}>{l}</Link>)}
              <form method="get" className="ph-range">
                <input type="hidden" name="by" value={by} />
                {sp.scope && <input type="hidden" name="scope" value={sp.scope} />}
                {sp.branch && <input type="hidden" name="branch" value={sp.branch} />}
                <label><span>From</span><input type="date" name="from" defaultValue={from} /></label>
                <label><span>To</span><input type="date" name="to" defaultValue={to} /></label>
                <button type="submit" className="btn">Show</button>
              </form>
            </div>
          </details>
        </div>
      </header>

      <AtCostNote {...atCost} />
      <SalesMarginView
        rows={rows} waiting={waiting} by={by} label={dimName(by)} seeCost={seeCost}
        tabs={TABS.filter(shown).map((k) => ({ key: k, label: dimName(k), href: link({ by: k }) }))}
        more={MORE.filter(shown).map((k) => ({ key: k, label: dimName(k), href: link({ by: k }) }))}
        months={[...months.entries()].sort().map(([m, v]) => ({ month: m, revenue: v }))}
        devices={seeCost ? dev : { units: dev.units, revenue: dev.revenue, cost: null }}
        file={`sales-margin-by-${by}-${from}-to-${to}`}
      />
    </div>
  );
}
