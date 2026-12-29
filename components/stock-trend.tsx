"use client";

import { useState } from "react";
import { TrendPlot } from "@/components/trend-plot";

/**
 * Stock value over time, as clean trend lines (owner, 2026-12-04): Total and
 * the top three categories by their latest value, the rest summed as Others.
 * The picked line is dark (Total) or cobalt (a category) with dots, and a
 * cobalt bubble rides it on hover, with a dashed drop to the month. Picking a
 * category shows it alone on its own scale so its shape reads. Under it, each
 * month's stock in and cost of sales as slim pale bars.
 *
 * All figures arrive from the page (one query for the category values, one
 * for the flow); nothing is fetched here.
 */
export type StockTrendProps = {
  /** Month keys, oldest first: "2026-01". Twelve of them. */
  months: string[];
  /** Month-end value per top category, aligned with `months`. */
  categories: { name: string; values: number[] }[];
  /** Stock in and cost of sales per month, aligned with `months`. */
  flow: { received: number; cogs: number }[];
};

// Theme-aware: Total is the page's ink, the categories cobalt shades (lighter in dark mode, app/globals.css).
const LINE = ["var(--ink)", "var(--st-c1)", "var(--st-c2)", "var(--st-c3)", "var(--st-c4)"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const short = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};
const label = (key: string) => {
  const [y, m] = key.split("-").map(Number);
  return { m: MON[m - 1] ?? key, y };
};

export function StockTrend({ months: allMonths, categories, flow: allFlow }: StockTrendProps) {
  const [range, setRange] = useState<6 | 12>(12);
  const [pick, setPick] = useState("Total");
  const [hover, setHover] = useState<number | null>(null);
  const n = Math.min(range, allMonths.length);
  const from = allMonths.length - n;
  const months = allMonths.slice(from);
  const last = allMonths.length - 1;

  // Top three by the latest month; everything else as Others.
  const ranked = [...categories].sort((a, b) => (b.values[last] ?? 0) - (a.values[last] ?? 0));
  const top = ranked.slice(0, 3), rest = ranked.slice(3);
  const sumAt = (list: typeof categories, i: number) => list.reduce((t, c) => t + (c.values[i] ?? 0), 0);
  const lines = [
    { name: "Total", v: allMonths.map((_, i) => sumAt(categories, i)) },
    ...top.map((c) => ({ name: c.name, v: c.values })),
    ...(rest.length ? [{ name: "Others", v: allMonths.map((_, i) => sumAt(rest, i)) }] : []),
  ].map((l, i) => ({ ...l, c: LINE[i], v: l.v.slice(from) }));
  const sel = lines.find((l) => l.name === pick) ?? lines[0];
  const shown = sel.name === "Total" ? lines : [sel];
  const cur = sel.v;
  const flow = allFlow.slice(from);

  if (n < 2) return <div className="empty">Not enough months of stock yet to draw a trend.</div>;

  const hi = hover ?? n - 1;
  const first = cur[0], now = cur[n - 1];
  const fmax = Math.max(1, ...flow.map((f) => Math.max(f.received, f.cogs)));
  const strong = sel.name === "Total" ? "var(--ink)" : "var(--st-accent)";
  const hm = label(months[hi]);

  return (
    <div className="st">
      <div className="st-top">
        <div className="st-kpi">
          <span className="st-delta">{now >= first ? "+" : "−"}{short(Math.abs(now - first))} over {n} months</span>
          <span className="st-big">{short(cur[hi])}<small>MMK</small></span>
          <span className="st-sub">{sel.name === "Total" ? "All stock" : sel.name} · {hover === null ? "now" : `end of ${hm.m}`}</span>
        </div>
        <div className="st-ctl">
          <div className="st-picks" role="group" aria-label="Line">
            {lines.map((l) => (
              <button key={l.name} type="button" className="st-chip" aria-pressed={sel.name === l.name} onClick={() => setPick(l.name)}>
                <i style={{ background: l.c }} aria-hidden="true" />{l.name}
              </button>
            ))}
          </div>
          <div className="segmented" role="group" aria-label="Range">
            {([6, 12] as const).map((r) => (
              <button key={r} type="button" className={`seg${range === r ? " on" : ""}`} aria-pressed={range === r}
                onClick={() => { setRange(r); setHover(null); }}>{r}M</button>
            ))}
          </div>
        </div>
      </div>

      <TrendPlot lines={shown} sel={sel} strong={strong} labels={months.map((m) => { const l = label(m); return `${l.m} ${l.y}`; })} fmt={short}
        hover={hover} setHover={setHover} aria={`${sel.name} stock value, ${short(first)} to ${short(now)} over ${n} months`} />

      <div className="st-legend">
        {lines.map((l) => (
          <button key={l.name} type="button" className={l === sel ? "on" : ""} onClick={() => setPick(l.name)}>
            <i style={{ background: l.c }} aria-hidden="true" /><span>{l.name}</span><b>{short(l.v[hi])}</b>
          </button>
        ))}
      </div>

      <div className="st-flow">
        <div className="st-flow-k"><span><i className="in" />Stock in</span><span><i className="out" />Cost of sales</span>
          <span className="st-flow-now">{hm.m}: in {short(flow[hi]?.received ?? 0)} · out {short(flow[hi]?.cogs ?? 0)}</span></div>
        <div className="st-flow-bars">
          {months.map((m, i) => (
            <div key={m} className={`st-fb${i === hi ? " on" : ""}`} onPointerEnter={() => setHover(i)}
              title={`${label(m).m}: in ${short(flow[i]?.received ?? 0)}, out ${short(flow[i]?.cogs ?? 0)}`}>
              <i className="in" style={{ height: `${((flow[i]?.received ?? 0) / fmax) * 100}%` }} />
              <i className="out" style={{ height: `${((flow[i]?.cogs ?? 0) / fmax) * 100}%` }} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
