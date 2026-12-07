import { todayLocal, shortDate } from "@/lib/format";
import Link from "next/link";
import { Info } from "lucide-react";
import { scopedBranch, seenBranches } from "@/lib/branch-scope";
import { getCompany, getBranches, getCashConversionCycle } from "@/lib/queries";
import { getFinancialRatios, type Compare } from "@/lib/financial-ratios";
import { CashCycle } from "@/components/cash-cycle";
import { FinancialRatios, type RatioTab } from "@/components/financial-ratios";
import { DetailsCloser } from "@/components/details-closer";

/*
 * Financial ratios, redesigned 2026-12-07 from the owner-approved preview,
 * in the Sales report's language: one header with When, a tools card (tabs,
 * Compare, Branch), a picture per tab and the ledger tables with Export.
 * What the open tab needs is read in one parallel round.
 */

type Tab = RatioTab | "ccc";

const TABS: [Tab, string][] = [
  ["overview", "Overview"],
  ["liquidity", "Liquidity"],
  ["working-capital", "Working capital"],
  ["ccc", "Cash conversion cycle"],
  ["profitability", "Profitability"],
  ["risk", "Risk & leverage"],
];

const isDate = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export default async function FinancialRatiosPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; from?: string; to?: string; compare?: string; branch?: string }>;
}) {
  const p = await searchParams;
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;

  const tab = (TABS.find(([k]) => k === p.tab)?.[0] ?? "overview") as Tab;
  const today = todayLocal();
  const from = isDate(p.from) ? p.from! : `${today.slice(0, 4)}-01-01`;
  let to = isDate(p.to) ? p.to! : today;
  if (to < from) to = from;
  const compare: Compare = p.compare === "year" ? "year" : "previous";

  const branches = (await seenBranches((await getBranches(company.id)) as unknown as { id: string }[])) as unknown as Array<{
    id: string; code: string; name: string;
  }>;
  const branchId = await scopedBranch(p.branch && branches.some((b) => b.id === p.branch) ? p.branch : null);

  const link = (over: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    const all = { tab, from, to, compare, branch: branchId ?? undefined, ...over };
    for (const [k, v] of Object.entries(all)) if (v) q.set(k, String(v));
    return `/reports/financial-ratios?${q.toString()}`;
  };

  // Only what the open tab needs, read together: the cycle and the ratios are one ledger pass each.
  const end = addDays(to, 1);
  const [cycle, ratios] = await Promise.all([
    tab === "ccc" || tab === "overview" || tab === "working-capital" ? getCashConversionCycle(company.id, from, end) : null,
    tab === "ccc" ? null : getFinancialRatios(company.id, { from, to: end, compare, branchId }),
  ]);

  // When: presets and a custom range, as on the Sales report.
  const monthStart = (n: number) => { const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
  const year = Number(today.slice(0, 4));
  const presets: [string, string, string][] = [
    ["This month", monthStart(0), today], ["Last month", monthStart(-1), addDays(monthStart(0), -1)],
    ["Last 3 months", monthStart(-2), today], ["This year", `${year}-01-01`, today], ["Last year", `${year - 1}-01-01`, `${year - 1}-12-31`],
  ];
  const preset = presets.find(([, f, t]) => f === from && t === to);
  const rangeLabel = `${shortDate(from)} – ${shortDate(to)}`;
  const hidden = Object.entries({ tab, compare, branch: branchId ?? undefined })
    .filter(([, v]) => v).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);
  const prev = ratios?.previous;
  const branch = branches.find((b) => b.id === branchId);

  return (
    <div className="ph sx">
      <DetailsCloser selector="details.ph-pop" />
      <header className="ph-head">
        <div>
          <h1>Financial ratios</h1>
          <p>How liquid, efficient, profitable and geared the business is, read straight off the ledger.
            <span className="ph-info" tabIndex={0} aria-label="How these figures are worked out"><Info size={14} aria-hidden="true" />
              <span role="tooltip">Balances are at the period&apos;s end, flows within it. Equity is assets less liabilities, so this year&apos;s unclosed profit counts. Year-end closing entries are left out of every flow. Healthy, Watch and Weak are common rules of thumb, not targets; returns are scaled to the period&apos;s length.</span></span>
          </p>
        </div>
        <div className="ph-acts">
          <details className="ph-pop">
            <summary className="ph-when"><small>When</small>{preset?.[0] ?? rangeLabel}</summary>
            <div className="ph-menu right">
              {presets.map(([l, f, t]) => <Link key={l} scroll={false} href={link({ from: f, to: t })} className={preset?.[0] === l ? "on" : undefined}>{l}</Link>)}
              <form method="get" className="ph-range">
                {hidden}
                <label><span>From</span><input type="date" name="from" defaultValue={from} /></label>
                <label><span>To</span><input type="date" name="to" defaultValue={to} /></label>
                <button type="submit" className="btn">Show</button>
              </form>
            </div>
          </details>
        </div>
      </header>

      <section className="ph-tools">
        <div className="ph-bar">
          <nav className="ph-tabs" aria-label="Ratios">
            {TABS.map(([k, t]) => <Link key={k} scroll={false} href={link({ tab: k })} className={tab === k ? "on" : undefined}>{t}</Link>)}
          </nav>
        </div>
        <div className="ph-filters">
          {tab === "ccc" ? (
            <span className="ph-pill on fq-static"><small>Compare</small>the {cycle?.current.days ?? ""} days before</span>
          ) : (
            <details className="ph-pop">
              <summary className="ph-pill on"><small>Compare</small>{compare === "year" ? "same period last year" : "the period before"}{prev ? <span className="fq-cmpd"> · {shortDate(prev.from)} – {shortDate(addDays(prev.to, -1))}</span> : null}</summary>
              <div className="ph-menu">
                <Link scroll={false} href={link({ compare: "previous" })} className={compare === "previous" ? "on" : undefined}>The period before</Link>
                <Link scroll={false} href={link({ compare: "year" })} className={compare === "year" ? "on" : undefined}>Same period last year</Link>
              </div>
            </details>
          )}
          {tab !== "ccc" && branches.length > 1 && (
            <details className="ph-pop">
              <summary className={`ph-pill${branchId ? " on" : ""}`}>{branch ? <><small>Branch</small>{branch.name}</> : "Branch"}</summary>
              <div className="ph-menu">
                <Link scroll={false} href={link({ branch: undefined })} className={!branchId ? "on" : undefined}>Every branch</Link>
                {branches.map((b) => <Link key={b.id} scroll={false} href={link({ branch: b.id })} className={branchId === b.id ? "on" : undefined}>{b.code} · {b.name}</Link>)}
              </div>
            </details>
          )}
        </div>
      </section>

      {tab === "ccc" ? (
        <CashCycle current={cycle!.current} previous={cycle!.previous} trend={cycle!.trend} currency={company.base_currency} />
      ) : (
        <FinancialRatios
          key={tab}
          tab={tab}
          current={ratios!.current}
          previous={ratios!.previous}
          trend={ratios!.trend}
          cycle={cycle ? { now: cycle.current, before: cycle.previous } : null}
          currency={company.base_currency}
          cycleHref={link({ tab: "ccc" })}
          profitHref={link({ tab: "profitability" })}
          rangeLabel={rangeLabel}
        />
      )}
    </div>
  );
}
