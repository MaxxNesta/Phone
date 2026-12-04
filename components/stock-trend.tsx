"use client";

import { useState } from "react";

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

  const W = 1000, H = 280, top2 = 40, bot = 34, left = 56, right = 110;
  const max = Math.max(1, ...shown.flatMap((l) => l.v)) * 1.15;
  const x = (i: number) => left + (i * (W - left - right)) / (n - 1);
  const y = (v: number) => top2 + (1 - v / max) * (H - top2 - bot);
  const smooth = (pts: [number, number][]) => pts.map(([px, py], i) => {
    if (!i) return `M${px} ${py}`;
    const [qx, qy] = pts[i - 1]; const c = (px - qx) / 2;
    return `C${qx + c} ${qy} ${px - c} ${py} ${px} ${py}`;
  }).join(" ");
  const ticks = [0, 1, 2, 3, 4].map((k) => (max * k) / 4);
  const hi = hover ?? n - 1;
  const first = cur[0], now = cur[n - 1];
  const fmax = Math.max(1, ...flow.map((f) => Math.max(f.received, f.cogs)));
  const pct = (v: number, d: number) => `${(v / d) * 100}%`;
  const strong = sel.name === "Total" ? "var(--ink)" : "var(--st-accent)";
  // Line-end labels, lowest first, each nudged up clear of the one below.
  const ends = shown.map((l) => ({ name: l.name, y: y(l.v[n - 1]) })).sort((a, b) => b.y - a.y);
  for (let i = 1; i < ends.length; i++) if (ends[i - 1].y - ends[i].y < 16) ends[i].y = ends[i - 1].y - 16;
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    setHover(Math.max(0, Math.min(n - 1, Math.round(((px - left) / (W - left - right)) * (n - 1)))));
  };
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

      <div className="st-plot" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none" role="img"
          aria-label={`${sel.name} stock value, ${short(first)} to ${short(now)} over ${n} months`}>
          {ticks.map((t) => <line key={t} x1={left} x2={W - right} y1={y(t)} y2={y(t)} className="st-grid" vectorEffect="non-scaling-stroke" />)}
          {shown.filter((l) => l !== sel).map((l) => (
            <path key={l.name} d={smooth(l.v.map((v, i) => [x(i), y(v)]))} fill="none" stroke={l.c} strokeWidth="1.4" strokeOpacity={0.85} vectorEffect="non-scaling-stroke" />
          ))}
          <path d={smooth(cur.map((v, i) => [x(i), y(v)]))} fill="none" stroke={strong} strokeWidth="2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          <line x1={x(hi)} x2={x(hi)} y1={y(cur[hi]) + 30} y2={H - bot + 4} className="st-drop" vectorEffect="non-scaling-stroke" />
        </svg>
        {ticks.map((t) => <span key={t} className="st-yl" style={{ top: pct(y(t), H) }}>{short(t)}</span>)}
        {ends.filter((e) => !(e.name === sel.name && hi === n - 1)).map((e) => (
          <span key={e.name} className={`st-end${e.name === sel.name ? " on" : ""}`} style={{ top: pct(e.y, H), left: pct(x(n - 1) + 12, W) }}>{e.name}</span>
        ))}
        {cur.map((v, i) => i !== hi && <span key={i} className="st-pt" style={{ left: pct(x(i), W), top: pct(y(v), H), background: strong }} />)}
        <span className="st-bub" style={{ left: pct(x(hi), W), top: pct(y(cur[hi]), H) }}>{short(cur[hi])}</span>
        <span className="st-tri" style={{ left: pct(x(hi), W), top: pct(H - bot + 4, H) }} />
        <span className="st-ml" style={{ left: pct(x(hi), W) }}>{hm.m} {hm.y}</span>
      </div>

      <div className="st-legend">
        {lines.map((l) => (
          <button key={l.name} type="button" className={l === sel ? "on" : undefined} onClick={() => setPick(l.name)}>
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
