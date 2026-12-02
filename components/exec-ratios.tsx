import Link from "next/link";
import { money } from "@/lib/format";
import { compact } from "@/components/stat";
import { RATIO, type Kind } from "@/lib/ratio-info";
import type { RatioKey, RatioWindow } from "@/lib/financial-ratios";

/**
 * The Executive dashboard's Ratios tab (preview 2026-11-25): a sentence, four
 * figures, return on equity taken apart, then every ratio in four groups with
 * its change, its last twelve months and where it sits against a usual range.
 *
 * Read with care at the edges. A ratio whose divisor is below zero (current
 * liabilities, equity, sales…) has no meaning, whatever number the division
 * gives, so it is shown as "not meaningful" with the reason, and listed under
 * Needs a look. Turnovers and returns are put on a year's pace, so a month and
 * a year read alike and the usual ranges hold for both.
 */
type Group = { id: string; tab: string; title: string; question: string; rows: Row[] };
/* `of` names what a ratio divides by. `top` names what it divides, for the
   ratios where that cannot really be below zero: a loss makes a margin
   negative, but nobody holds less than no cash or owes less than nothing. */
type Row = { k: RatioKey; says: string; scale: [number, number]; band: [number, number]; annual?: boolean; of: string; top?: string };

const GROUPS: Group[] = [
  { id: "liq", tab: "liquidity", title: "Liquidity", question: "Can the bills be paid?", rows: [
    { k: "current", says: "Current assets over what falls due within a year.", scale: [0, 3], band: [1.2, 2], of: "current liabilities", top: "Current assets are" },
    { k: "quick", says: "The same, stock left out.", scale: [0, 1.5], band: [0.5, 1], of: "current liabilities", top: "Current assets other than stock are" },
    { k: "cash", says: "Cash and bank alone.", scale: [0, 1], band: [0.2, 0.5], of: "current liabilities", top: "Cash and bank are" },
  ] },
  { id: "eff", tab: "working-capital", title: "Working capital", question: "How fast does money turn?", rows: [
    { k: "receivableTurnover", says: "Sales a year per kyat customers owe.", scale: [0, 30], band: [12, 30], annual: true, of: "receivables", top: "Sales are" },
    { k: "debtorsTurnover", says: "Cash collected a year per kyat customers owe.", scale: [0, 30], band: [12, 30], annual: true, of: "receivables", top: "Cash collected from customers is" },
    { k: "creditorsTurnover", says: "Supplier bills a year per kyat owed to them.", scale: [0, 12], band: [3, 8], annual: true, of: "payables", top: "Supplier bills are" },
  ] },
  { id: "pro", tab: "profitability", title: "Profitability", question: "Is it worth it?", rows: [
    { k: "grossMargin", says: "Left of each sale after the cost of the goods.", scale: [0, 30], band: [10, 30], of: "sales" },
    { k: "operatingMargin", says: "After running costs, before interest.", scale: [0, 15], band: [4, 15], of: "sales" },
    { k: "netMargin", says: "Kept of every 100 kyat sold.", scale: [0, 15], band: [3, 15], of: "sales" },
    { k: "roa", says: "Profit a year on everything the business holds.", scale: [0, 25], band: [8, 25], annual: true, of: "assets" },
    { k: "roe", says: "Profit a year on the owners' money.", scale: [0, 40], band: [15, 40], annual: true, of: "equity" },
  ] },
  { id: "risk", tab: "risk", title: "Leverage and risk", question: "How much is borrowed?", rows: [
    { k: "debtToEquity", says: "Loans against the owners' equity.", scale: [0, 2], band: [0, 1], of: "equity", top: "Debt is" },
    { k: "liabilitiesToEquity", says: "Everything owed, suppliers included.", scale: [0, 3], band: [0, 1.5], of: "equity", top: "Liabilities are" },
    { k: "interestCover", says: "Times operating profit covers interest.", scale: [0, 30], band: [5, 30], of: "interest" },
  ] },
];
const ROWS = new Map(GROUPS.flatMap((g) => g.rows.map((r) => [r.k, r] as const)));

/** A ratio read off one window: its value, or why there is none. */
type Read = { v: number | null; bad?: string; nil?: string };
function read(w: RatioWindow, k: RatioKey): Read {
  const row = ROWS.get(k), [top, den] = RATIO[k].parts(w);
  if (Math.abs(den) < 0.0001) return { v: null, nil: `No ${row?.of ?? "base"} to divide by` };
  if (den < 0) return { v: null, bad: `${cap(row?.of ?? "the base")} ${row?.of.endsWith("s") ? "are" : "is"} below zero (${money(den)})` };
  if (row?.top && top < -0.0001) return { v: null, bad: `${row.top} below zero (${money(top)})` };
  const v = w.ratios[k];
  return { v: v == null ? null : row?.annual ? v * (365 / w.days) : v };
}
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** Figures stay short however far out they go: 1.97×, 26.3×, 367×, 12.4K×, −0.13×. */
function num(v: number, kind: Kind | "plain") {
  const a = Math.abs(v), s = v < 0 ? "−" : "";
  const body = a >= 10_000 ? compact(a) : a >= 100 || kind === "plain" ? Math.round(a).toLocaleString("en-US")
    : kind === "pct" ? a.toFixed(1) : a >= 10 ? a.toFixed(1) : a.toFixed(2);
  return s + body;
}
/* Past 999 a figure says nothing more (a margin on almost no sales, a cover on
   almost no interest): it shows as >999 and the exact figure is on hover. */
const show = (kind: Kind, v: number | null) => {
  if (v == null) return "—";
  const unit = kind === "pct" ? "%" : "×";
  return Math.abs(v) > 999 ? `${v > 0 ? ">" : "<−"}999${unit}` : `${num(v, kind)}${unit}`;
};
const exact = (kind: Kind, v: number | null) => (v != null && Math.abs(v) > 999 ? `${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}${kind === "pct" ? "%" : "×"}` : undefined);

/** Outside the usual range, and on the side that hurts. */
const worse = (r: Row, v: number, lower?: boolean) => (lower ? v > r.band[1] : v < r.band[0]);

export function ExecRatios({ now, before, months, from, to, phrase, spanMonths, fullReport }: {
  now: RatioWindow; before: RatioWindow; months: (RatioWindow & { month: string })[];
  from: string; to: string; phrase: string; spanMonths: number;
  /** The Financial ratios report is Advanced only: without it, nothing links there. */
  fullReport: boolean;
}) {
  const last = new Date(new Date(to).getTime() - 86_400_000).toISOString().slice(0, 10);
  const report = (tab: string) => fullReport ? `/reports/financial-ratios?${new URLSearchParams({ tab, from, to: last, compare: "previous" })}` : null;
  const R = (k: RatioKey) => read(now, k), B = (k: RatioKey) => read(before, k);
  const yearly = spanMonths < 12 ? " a year" : "";

  /* The headline: what the owners earn; the line under it: how the bills are covered. */
  const roe = R("roe"), cur = R("current");
  const title = roe.bad ? <>Return on equity <strong className="neg">cannot be read</strong></>
    : roe.v == null ? <>Not enough in the ledger yet</>
    : roe.v >= 0 ? <>Owners earn <strong>{show("pct", roe.v)}</strong>{yearly}</>
    : <>Owners lose <strong className="neg">{show("pct", -roe.v)}</strong>{yearly}</>;
  const sub = cur.bad ? `${now.currentAssets < 0 ? "Current assets" : "Current liabilities"} read below zero, which needs a look`
    : cur.v == null ? `Ratios for ${phrase}`
    : `${num(cur.v * 100, "plain")} kyat of current assets for every 100 due within a year`;

  /* Return on equity = net margin × asset turnover × leverage, on a year's pace. */
  const pace = 365 / now.days;
  const dupont = now.netSales > 0 && now.avgAssets > 0 && now.avgEquity > 0 ? {
    nm: (now.netProfit / now.netSales) * 100, at: (now.netSales / now.avgAssets) * pace, lev: now.avgAssets / now.avgEquity,
  } : null;
  const missing = now.netSales <= 0 ? "there were no sales" : now.avgAssets <= 0 ? "the assets read nil or below zero" : "the owners' equity is nil or below zero";

  const label = (k: RatioKey) => RATIO[k].label.replace(/ \(.*\)$/, "");
  const head = (k: RatioKey) => {
    const r = R(k);
    return <div key={k}><b className={r.bad ? "ex-nm" : r.v != null && r.v < 0 ? "neg" : undefined} title={exact(RATIO[k].kind, r.v)}>{r.bad ? "n/m" : show(RATIO[k].kind, r.v)}</b><span>{label(k)}</span></div>;
  };

  return (
    <>
      <section className="hrx-hello ex-hello">
        <div><h1>{title}</h1><p className="ex-sub">{sub}</p></div>
        <div className="hrx-heads">{(["current", "roe", "netMargin", "debtToEquity"] as RatioKey[]).map(head)}</div>
      </section>

      <article className="hrx-card ex-hero ex-wide">
        <div className="hrx-cardhead"><span className="hrx-h2">Return on equity, taken apart</span><span className="hrx-sub">a year&apos;s pace</span></div>
        {dupont ? (
          <div className="ex-eq">
            <div><b>{show("pct", dupont.nm)}</b><span>Net margin</span></div><i aria-hidden>×</i>
            <div><b>{show("x", dupont.at)}</b><span>Asset turnover</span></div><i aria-hidden>×</i>
            <div><b>{show("x", dupont.lev)}</b><span>Leverage</span></div><i aria-hidden>=</i>
            <div className="res"><b className={dupont.nm < 0 ? "neg" : undefined}>{show("pct", dupont.nm * dupont.at * dupont.lev)}</b><span>Return on equity</span></div>
          </div>
        ) : <p className="ex-hero-sub">Return on equity cannot be taken apart for {phrase}: {missing}.</p>}
      </article>

      <div className="ex-grid2r">
        {GROUPS.map((g) => (
          <article key={g.id} className="hrx-card">
            <div className="hrx-cardhead"><span className="hrx-h2">{g.title}</span>{report(g.tab) && <Link className="hrx-sub" href={report(g.tab)!}>Details</Link>}</div>
            {g.rows.map((row) => {
              const info = RATIO[row.k], r = R(row.k), [a, b] = row.scale;
              const at = (n: number) => Math.max(0, Math.min(100, ((n - a) / (b - a)) * 100));
              const hurts = r.v != null && worse(row, r.v, info.lowerIsBetter);
              return (
                <div key={row.k} className="ex-rr" title={`${row.says} Usual range ${show(info.kind, row.band[0])} to ${show(info.kind, row.band[1])}.`}>
                  <span>{label(row.k)}{(r.bad || r.nil) && <small className={r.bad ? "neg" : undefined}>{r.bad ?? r.nil}</small>}</span>
                  <b className={r.bad ? "ex-nm" : r.v != null && r.v < 0 ? "neg" : undefined} title={exact(info.kind, r.v)}>{r.bad ? "n/m" : show(info.kind, r.v)}</b>
                  <span className="ex-band" aria-hidden="true">
                    <s style={{ left: `${at(row.band[0])}%`, right: `${100 - at(row.band[1])}%` }} />
                    {r.v != null && <u className={hurts ? "off" : undefined} style={{ left: `${at(r.v)}%` }} />}
                  </span>
                </div>
              );
            })}
          </article>
        ))}
      </div>
      <p className="ex-note">Shaded: usual range. Red dot: on the side that hurts.{fullReport && <> <Link href={report("overview")!}>Full ratios report</Link></>}</p>
    </>
  );
}
