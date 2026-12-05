"use client";

import Link from "next/link";
import { useState } from "react";
import { money } from "@/lib/format";

/**
 * The two interactive pieces of the main dashboard (2026-12-05): sales and
 * gross profit over thirty or sixty days with customers a day in its own
 * panel underneath (like MACD under a price chart: own scale, same days, one
 * hover), and phones sold a week, each week opening that week's invoices.
 */
type Point = { day: string; revenue: number; profit: number; customers: number };
const dl = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
const short = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};

export function SalesProfitChart({ now, before, showProfit, reportHref }: {
  now: Point[]; before: Point[]; showProfit: boolean; reportHref: string | null;
}) {
  const [range, setRange] = useState<30 | 60>(30);
  const [hover, setHover] = useState<number | null>(null);
  const series = range === 30 ? now : [...before, ...now];
  const prior = range === 30 ? before : [];
  const W = 760, H = 210, CH = 64;
  const n = series.length;
  const vmax = Math.max(1, ...series.map((s) => Number(s.revenue)));
  const x = (i: number) => (n > 1 ? (i / (n - 1)) * W : W / 2);
  const y = (v: number) => H - 10 - (v / vmax) * (H - 30);
  const smooth = (vals: number[]) => vals.map((_, i) => { const w = vals.slice(Math.max(0, i - 1), i + 2); return w.reduce((t, v) => t + v, 0) / w.length; });
  const curve = (vals: number[]) => vals.map((v, i) => {
    if (!i) return `M0,${y(v).toFixed(1)}`;
    const cx = (x(i - 1) + x(i)) / 2;
    return `C${cx.toFixed(1)},${y(vals[i - 1]).toFixed(1)} ${cx.toFixed(1)},${y(v).toFixed(1)} ${x(i).toFixed(1)},${y(v).toFixed(1)}`;
  }).join(" ");
  const sv = smooth(series.map((s) => Number(s.revenue)));
  const sg = smooth(series.map((s) => Number(s.profit)));
  const total = series.reduce((t, s) => t + Number(s.revenue), 0);
  const cust = series.reduce((t, s) => t + Number(s.customers), 0);
  const custBefore = prior.reduce((t, s) => t + Number(s.customers), 0);
  const cmax = Math.max(1, ...series.map((s) => Number(s.customers)));
  const cAvg = n ? cust / n : 0;
  const hp = hover === null ? null : series[hover];
  const at = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))));
  };

  return (
    <article className="db-card">
      <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>Sales{showProfit ? " and gross profit" : ""}
        <span className="db-seg" role="group" aria-label="Days">
          <button type="button" className={range === 30 ? "on" : undefined} aria-pressed={range === 30} onClick={() => setRange(30)}>30 days</button>
          <button type="button" className={range === 60 ? "on" : undefined} aria-pressed={range === 60} onClick={() => setRange(60)}>60 days</button>
        </span>
      </div>
      <div className="db-chart-top">
        <div className="db-bignum">{money(hp ? Number(hp.revenue) : total)}<small>MMK</small></div>
        <div className="db-legend">
          <span><i className="s" />Sales</span>{showProfit && <span><i className="g" />Gross profit</span>}<span><i className="c" />Customers</span>
          {hp ? <span className="db-hp">{dl(hp.day)} · {short(Number(hp.revenue))}{showProfit ? ` · GP ${short(Number(hp.profit))}` : ""} · {hp.customers} customers</span>
            : reportHref && <Link href={reportHref} className="db-hp">Sales report ↗</Link>}
        </div>
      </div>
      {n === 0 ? <p className="db-empty">No sales yet.</p> : (
        <>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="db-chart" role="img" aria-label={`Sales over ${range} days`}
            onPointerLeave={() => setHover(null)} onPointerMove={(e) => setHover(at(e))}>
            <defs><pattern id="db-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="1.4" height="6" fill="#DCD7F5" /></pattern></defs>
            <path d={`${curve(sv)} L${W},${H} L0,${H} Z`} fill="url(#db-hatch)" />
            <path d={curve(sv)} fill="none" stroke="var(--ink)" strokeWidth="2" strokeDasharray="5 5" vectorEffect="non-scaling-stroke" />
            {showProfit && <path d={curve(sg)} fill="none" stroke="#5FA882" strokeWidth="1.8" vectorEffect="non-scaling-stroke" />}
            {hover !== null && <><line x1={x(hover)} x2={x(hover)} y1="0" y2={H} stroke="#C9C6BE" vectorEffect="non-scaling-stroke" /><circle cx={x(hover)} cy={y(sv[hover])} r="5" fill="#5FA882" stroke="#fff" strokeWidth="2" /></>}
          </svg>
          <div className="db-macd-h"><span>Customers a day</span>
            <span><b>{cust.toLocaleString("en-US")}</b> in {range} days{custBefore > 0 && <em className={cust >= custBefore ? "up" : "dn"}> {cust >= custBefore ? "↑" : "↓"} {Math.abs(Math.round((cust / custBefore - 1) * 100))}%</em>} · average {cAvg.toFixed(1)}</span></div>
          <svg viewBox={`0 0 ${W} ${CH}`} preserveAspectRatio="none" className="db-macd" role="img" aria-label="Customers a day"
            onPointerLeave={() => setHover(null)} onPointerMove={(e) => setHover(at(e))}>
            <line x1="0" x2={W} y1={CH - (cAvg / cmax) * (CH - 6)} y2={CH - (cAvg / cmax) * (CH - 6)} stroke="#C9C6BE" strokeDasharray="3 4" vectorEffect="non-scaling-stroke" />
            {series.map((s, i) => {
              const bw = W / n, h = (Number(s.customers) / cmax) * (CH - 6);
              return <rect key={s.day} x={i * bw + bw * 0.2} y={CH - h} width={bw * 0.6} height={h} rx="1.5"
                fill={i === hover ? "#3F8F66" : Number(s.customers) >= cAvg ? "#8CC5A6" : "#D6EADF"} />;
            })}
          </svg>
          <div className="db-axis"><span>{dl(series[0].day)}</span><span>{dl(series[Math.floor(n / 2)].day)}</span><span>Today</span></div>
        </>
      )}
    </article>
  );
}

/** Phones sold a week; hover for the week, click for its invoices. */
export function PhonesWeeks({ weeks, label }: { weeks: { week: string; n: number }[]; label: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...weeks.map((w) => w.n));
  const last = weeks.length - 1;
  const end = (w: string) => new Date(Date.parse(`${w}T00:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);
  const hw = hover === null ? null : weeks[hover];
  const avg = weeks.length ? Math.round(weeks.reduce((t, w) => t + w.n, 0) / weeks.length) : 0;
  return (
    <>
      <div className="db-three">
        <span><small>{hw ? `Week of ${dl(hw.week)}` : "This week"}</small><b>{(hw ? hw.n : weeks[last]?.n ?? 0).toLocaleString("en-US")}</b></span>
        <span><small>Last week</small><b>{(weeks[last - 1]?.n ?? 0).toLocaleString("en-US")}</b></span>
        <span><small>Week average</small><b>{avg.toLocaleString("en-US")}</b></span>
      </div>
      <div className="db-cols" onPointerLeave={() => setHover(null)} role="group" aria-label={`${label} a week`}>
        {weeks.map((w, i) => (
          <Link key={w.week} href={`/sales/invoices?dp=custom&dfrom=${w.week}&dto=${end(w.week)}`} className={`${i === last ? "now" : ""}${hover === i ? " hv" : ""}`}
            onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
            aria-label={`Week of ${dl(w.week)}: ${w.n} ${label.toLowerCase()}`}>
            {Array.from({ length: 10 }, (_, j) => <i key={j} className={j < Math.round((w.n / max) * 10) ? "on" : undefined} />)}
            <small>{dl(w.week)}</small>
          </Link>
        ))}
      </div>
    </>
  );
}
