"use client";

import Link from "next/link";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { deliveredMargin, marginTop } from "@/lib/margin-scale";

/**
 * The sales report's charts (2026-12-07, owner-approved preview): a card
 * per tab that fits what the tab compares, instead of the same two rankings
 * and a donut everywhere. Every ranking keeps the measure switch: net sales,
 * units, gross profit, margin %, discounts (cost-based ones only for those
 * who may see cost). Figures come from lib/queries.ts, unchanged.
 */

const BLUE = "#2F6BD9";
const short = (v: number) => { const a = Math.abs(v); return (v < 0 ? "−" : "") + (a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${Math.round(a / 1e3)}K` : String(Math.round(a))); };
const money = (v: number) => Math.round(v).toLocaleString("en-US");
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WDS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
const wdOf = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();

/** The hatched track every bar sits in: one pattern, drawn once per page. */
export function SxDefs() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true"><defs>
      <pattern id="sx-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#F1F1F4" /><line x1="0" y1="0" x2="0" y2="6" stroke="#D9D8DE" strokeWidth="2.4" /></pattern>
      <pattern id="sx-hatchB" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#DCE6FA" /><line x1="0" y1="0" x2="0" y2="6" stroke={BLUE} strokeWidth="2" /></pattern>
    </defs></svg>
  );
}

/* ------------------------------------------------------------ micro charts */
export function DotGrid({ v }: { v: number[] }) {
  const max = Math.max(1, ...v);
  return <svg viewBox={`0 0 ${Math.max(1, v.length) * 9} 40`} className="mc" aria-hidden="true">{v.map((n, i) => Array.from({ length: 5 }, (_, j) =>
    <rect key={`${i}-${j}`} x={i * 9} y={34 - j * 8} width="6" height="6" rx="1.5" fill={j < Math.round((Math.max(0, n) / max) * 5) ? BLUE : "#ECEBF0"} />))}</svg>;
}
export function RoundBars({ v, hi }: { v: number[]; hi?: number }) {
  const max = Math.max(1, ...v);
  const h = hi ?? v.indexOf(Math.max(...v));
  return <svg viewBox={`0 0 ${Math.max(1, v.length) * 14} 40`} className="mc" aria-hidden="true">{v.map((n, i) =>
    <rect key={i} x={i * 14} y={40 - (Math.max(0, n) / max) * 38} width="10" height={Math.max(1, (Math.max(0, n) / max) * 38)} rx="4" fill={i === h ? BLUE : "#D6E2F7"} />)}</svg>;
}
export function SegBar({ value, of }: { value: number; of: number }) {
  const on = of > 0 ? Math.round((Math.min(value, of) / of) * 20) : 0;
  return <span className="mc-seg" aria-hidden="true">{Array.from({ length: 20 }, (_, i) => <i key={i} className={i < on ? "on" : ""} />)}</span>;
}
export function Spark({ v, w = 60, color = BLUE }: { v: number[]; w?: number; color?: string }) {
  if (v.length < 2) return <span className="mc-none">—</span>;
  const max = Math.max(...v), min = Math.min(...v);
  return <svg viewBox={`0 0 ${w} 24`} className="mc-spark" style={{ width: w }} aria-hidden="true"><path d={v.map((n, i) => `${i ? "L" : "M"}${(i / (v.length - 1)) * w},${22 - ((n - min) / (max - min || 1)) * 19}`).join(" ")} stroke={color} /></svg>;
}
function Delta({ p, invert }: { p: number | null; invert?: boolean }) {
  if (p === null || !Number.isFinite(p)) return <span className="sx-d flat">new</span>;
  const good = invert ? p <= 0 : p >= 0;
  return <span className={`sx-d ${good ? "up" : "down"}`}>{p >= 0 ? "▲" : "▼"} {Math.abs(p).toFixed(1)}%</span>;
}
const change = (a: number, b: number) => (b ? ((a - b) / Math.abs(b)) * 100 : null);

/* -------------------------------------------------------------- overview */
export type DayPoint = { day: string; revenue: number; profit: number; units: number; customers: number };

/** The overview card (Fieldnote reference): big thin number, lime pill, a few figures, a dot-matrix of the days, an insight. */
export function OverviewCard({ days, prev, unit, cmp, now, before, seeCost, saturdayHref, itemHref }: {
  days: DayPoint[]; prev: DayPoint[]; unit: "day" | "week"; cmp: boolean;
  now: { net: number; profit: number; units: number; marginPct: number | null }; before: { net: number; profit: number; units: number };
  seeCost: boolean; saturdayHref: string | null; itemHref: string;
}) {
  type M = "revenue" | "profit" | "units" | "customers";
  const [metric, setMetric] = useState<M>("revenue");
  const [view, setView] = useState<"dots" | "line">("dots");
  const [hover, setHover] = useState<number | null>(null);
  const N = days.length;
  if (!N) return null;
  const vals = days.map((d) => d[metric]);
  const pv = days.map((_, i) => prev[i]?.[metric] ?? 0);
  const total = vals.reduce((a, b) => a + b, 0), ptotal = pv.reduce((a, b) => a + b, 0);
  const best = vals.indexOf(Math.max(...vals)), quiet = vals.indexOf(Math.min(...vals));
  const isMoney = metric === "revenue" || metric === "profit";
  const fmt = (n: number) => (isMoney ? short(n) : Math.round(n).toLocaleString("en-US"));
  const name = { revenue: "Net sales", profit: "Gross profit", units: "Units sold", customers: "Customers a day, added up" }[metric];
  // The weekday that sells best, against an average day, for the facts list and the insight.
  const byWd = Array.from({ length: 7 }, (_, w) => days.filter((d) => wdOf(d.day) === w).map((d) => d.revenue));
  const avgDay = days.reduce((s, d) => s + d.revenue, 0) / N;
  const wdAvg = byWd.map((a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0));
  const topWd = wdAvg.indexOf(Math.max(...wdAvg));
  const ratio = avgDay ? wdAvg[topWd] / avgDay : 0;
  const netCh = change(now.net, before.net), unitCh = change(now.units, before.units);
  const story = netCh === null || unitCh === null ? null
    : netCh >= 0 && unitCh < 0 ? "so the rise came from price, not volume"
    : netCh < 0 && unitCh >= 0 ? "so more was sold at lower prices"
    : netCh >= 0 ? "with both price and volume up" : "with both price and volume down";

  const ROWS = 14, max = Math.max(1, ...vals, ...(cmp ? pv : [])), step = max / ROWS;
  const W = 760, H = 250, P = { l: 6, r: 6, t: 30, b: 22 };
  const cw = (W - P.l - P.r) / N, dr = Math.max(1.4, Math.min(cw * 0.34, 4.2));
  const cx = (i: number) => P.l + i * cw + cw / 2, cy = (k: number) => H - P.b - (k + 0.5) * ((H - P.t - P.b) / ROWS);
  const ly = (v: number) => H - P.b - (v / max) * (H - P.t - P.b);
  const ticks = [0, Math.round(N / 4), Math.round(N / 2), Math.round((3 * N) / 4), N - 1];
  return (
    <section className="fn">
      <header className="fn-head">
        <div className="fn-title"><b>{name}</b>
          <span className="fn-legend"><i className="d" />THIS PERIOD{cmp && <><i className="o" />PERIOD BEFORE</>}<i className="b" />BEST {unit === "day" ? "DAY" : "WEEK"}</span></div>
        <div className="fn-tools">
          <span className="fn-view" role="group" aria-label="View">
            <button type="button" className={view === "dots" ? "on" : "off"} onClick={() => setView("dots")} aria-label="Dots" aria-pressed={view === "dots"}>⠿</button>
            <button type="button" className={view === "line" ? "on" : "off"} onClick={() => setView("line")} aria-label="Line" aria-pressed={view === "line"}>∿</button>
          </span>
          <span className="sx-chips">{([["revenue", "Net sales"], ...(seeCost ? [["profit", "Gross profit"]] : []), ["units", "Units"], ["customers", "Customers"]] as [M, string][]).map(([k, l]) =>
            <button key={k} type="button" className={metric === k ? "on" : "off"} onClick={() => setMetric(k)}>{l}</button>)}</span>
        </div>
      </header>
      <div className="fn-body">
        <div className="fn-left">
          <b className="fn-big">{fmt(total)}</b>
          {cmp && ptotal > 0 && <span className="fn-pill">{total >= ptotal ? "↑" : "↓"} {Math.abs((total / ptotal - 1) * 100).toFixed(1)}% <em>vs the period before</em></span>}
          <p className="fn-sub">{isMoney ? "MMK · " : ""}{dayLabel(days[0].day)} – {dayLabel(days[N - 1].day)} · {fmt(total / N)} a {unit} on average</p>
          <dl className="fn-stats">
            {seeCost && <><dt>Gross margin</dt><dd>{now.marginPct === null ? "—" : `${now.marginPct.toFixed(1)}%`}</dd></>}
            <dt>Best {unit}</dt><dd>{dayLabel(days[best].day)}</dd>
            {unit === "day" && <><dt>Busiest weekday</dt><dd>{WDS[topWd].slice(0, -1)}</dd></>}
            <dt>Quietest {unit}</dt><dd>{dayLabel(days[quiet].day)}</dd>
          </dl>
        </div>
        <div className="fn-chart">
          <svg viewBox={`0 0 ${W} ${H}`} onMouseLeave={() => setHover(null)} role="img" aria-label={`${name} by ${unit}`}
            onMouseMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); const i = Math.floor((((e.clientX - r.left) / r.width) * W - P.l) / cw); setHover(i >= 0 && i < N ? i : null); }}>
            {view === "dots" ? days.map((_, i) => {
              const n = vals[i] > 0 ? Math.max(1, Math.round(vals[i] / step)) : 0, pn = cmp ? Math.round(pv[i] / step) : 0;
              return (
                <g key={i} opacity={hover !== null && hover !== i ? 0.35 : 1}>
                  {Array.from({ length: Math.max(n, pn) }, (_, k) => k < n
                    ? <circle key={k} cx={cx(i)} cy={cy(k)} r={dr} className={i === best ? "fn-db" : "fn-d"} />
                    : <circle key={k} cx={cx(i)} cy={cy(k)} r={Math.max(1, dr - 0.8)} className="fn-o" />)}
                </g>
              );
            }) : (
              <>
                <path d={`${vals.map((v, i) => `${i ? "L" : "M"}${cx(i)},${ly(v)}`).join(" ")} L${cx(N - 1)},${H - P.b} L${cx(0)},${H - P.b} Z`} className="fn-area" />
                {cmp && <path d={pv.map((v, i) => `${i ? "L" : "M"}${cx(i)},${ly(v)}`).join(" ")} className="fn-prev" />}
                <path d={vals.map((v, i) => `${i ? "L" : "M"}${cx(i)},${ly(v)}`).join(" ")} className="fn-line" />
              </>
            )}
            {ticks.map((d, i) => <text key={i} x={cx(d)} y={H - 4} textAnchor={i === 0 ? "start" : i === 4 ? "end" : "middle"} className="fn-ax">{dayLabel(days[d].day).toUpperCase()}</text>)}
            <g transform={`translate(${Math.min(W - 70, Math.max(70, cx(best)))}, 12)`}><rect x={-52} y={-10} width={104} height={20} rx={10} className="fn-now" /><text y={4} textAnchor="middle" className="fn-nowt">BEST · {dayLabel(days[best].day).toUpperCase()}</text></g>
            <line x1={cx(best)} x2={cx(best)} y1={22} y2={H - P.b} className="fn-nowl" />
            {hover !== null && <line x1={cx(hover)} x2={cx(hover)} y1={P.t - 6} y2={H - P.b} className="fn-hl" />}
          </svg>
          {hover !== null && (
            <div className={`fn-tip${cx(hover) / W > 0.62 ? " left" : ""}`} style={{ left: `${(cx(hover) / W) * 100}%` }}>
              <b>{dayLabel(days[hover].day).toUpperCase()}{unit === "day" ? ` · ${WD[wdOf(days[hover].day)].toUpperCase()}` : ""}</b>
              <span>{name} <strong>{isMoney ? money(vals[hover]) : vals[hover].toLocaleString("en-US")}</strong></span>
              {cmp && prev[hover] && <span>Before <strong>{isMoney ? money(pv[hover]) : pv[hover].toLocaleString("en-US")}</strong>
                {pv[hover] > 0 && <em className={vals[hover] >= pv[hover] ? "up" : "down"}>{vals[hover] >= pv[hover] ? "↑" : "↓"} {Math.abs((vals[hover] / pv[hover] - 1) * 100).toFixed(0)}%</em>}</span>}
            </div>
          )}
        </div>
      </div>
      {(story || ratio > 1.2) && (
        <div className="fn-insight">
          <span className="fn-ico" aria-hidden="true">✦</span>
          <p>{unit === "day" && ratio > 1.2 && <>{WDS[topWd]} bring <b>{ratio.toFixed(1)}×</b> a usual day. </>}
            {story && netCh !== null && unitCh !== null && <>Net sales are {netCh >= 0 ? "up" : "down"} <b>{Math.abs(netCh).toFixed(1)}%</b> while units are {unitCh >= 0 ? "up" : "down"} <b>{Math.abs(unitCh).toFixed(1)}%</b>, {story}.</>}</p>
          {saturdayHref && unit === "day" && <Link href={saturdayHref} className="fn-btn">See that day&rsquo;s invoices</Link>}
          <Link href={itemHref} className="fn-btn2">By item →</Link>
        </div>
      )}
    </section>
  );
}

/** Net sales by weekday, week by week, in cobalt steps. */
export function WeekHeat({ days }: { days: { day: string; revenue: number }[] }) {
  if (days.length < 7) return null;
  const STEP = ["#EEF2FA", "#D3E0F8", "#A9C2F0", "#6E97E4", BLUE];
  // Weeks start on Monday, as the rows do: Monday is column offset 0.
  const first = (new Date(`${days[0].day}T00:00:00Z`).getUTCDay() + 6) % 7;
  const weeks = Math.ceil((days.length + first) / 7);
  const max = Math.max(1, ...days.map((d) => d.revenue));
  const avg = days.reduce((s, d) => s + d.revenue, 0) / days.length;
  const wdAvg = Array.from({ length: 7 }, (_, w) => { const a = days.filter((d) => wdOf(d.day) === w); return a.length ? a.reduce((s, d) => s + d.revenue, 0) / a.length : 0; });
  const top = wdAvg.indexOf(Math.max(...wdAvg));
  // Each day's place: its week (counting from the first day's weekday) and its weekday.
  const cell = new Map(days.map((d, i) => [`${Math.floor((i + first) / 7)}:${wdOf(d.day)}`, d]));
  return (
    <section className="sx-card">
      <div className="sx-cardhead"><div><h2>When it sells</h2><p>Net sales by weekday, week by week · darker is busier</p></div>
        {avg > 0 && <span className="sx-callout">{WDS[top]} are {(wdAvg[top] / avg).toFixed(1)}× a usual day</span>}</div>
      <div className="sx-heat" style={{ gridTemplateColumns: `36px repeat(${weeks}, minmax(0, 1fr))` }}>
        {[1, 2, 3, 4, 5, 6, 0].map((wd) => (
          <div key={wd} className="sx-heatrow" style={{ display: "contents" }}>
            <span className="sx-heatl">{WD[wd]}</span>
            {Array.from({ length: weeks }, (_, w) => {
              const d = cell.get(`${w}:${wd}`);
              return <i key={w} title={d ? `${dayLabel(d.day)}: ${money(d.revenue)}` : ""} style={{ background: d ? STEP[Math.min(4, Math.floor((d.revenue / max) * 5))] : "transparent" }} />;
            })}
          </div>
        ))}
      </div>
      <div className="sx-heatkey"><span>Quieter</span>{STEP.map((c) => <i key={c} style={{ background: c }} />)}<span>Busier</span></div>
    </section>
  );
}

/** This period against the one before, as a list, with a CSV export. */
export function PeriodList({ rows, prevLabel, file }: {
  rows: [string, number | null, number | null, boolean, boolean, string][]; prevLabel: string; file: string;
}) {
  const csv = () => {
    const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const text = [["Metric", "This period", "Previous period", "Change %", "What it means"].map(q).join(","),
      ...rows.map(([l, a, b, points, , note]) => [l, a ?? "", b ?? "", a !== null && b !== null ? (points ? (a - b).toFixed(2) + " pp" : (change(a, b) ?? "") === "" ? "" : change(a, b)?.toFixed(2)) : "", note].map(q).join(","))].join("\n");
    const url = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = `${file}.csv`; a.click(); URL.revokeObjectURL(url);
  };
  return (
    <section className="sx-card">
      <div className="sx-cardhead"><div><h2>This period against the one before</h2><p>against {prevLabel}</p></div>
        <button type="button" className="sx-export" onClick={csv}>Export</button></div>
      {rows.map(([l, a, b, points, invert, note]) => (
        <div key={l} className="sx-cmp">
          <span><b>{l}</b><small>{note}</small></span>
          <span className="num">{a === null ? "—" : points ? `${a.toFixed(1)}%` : money(a)}</span>
          <span className="num sub">{b === null ? "—" : points ? `${b.toFixed(1)}%` : money(b)}</span>
          {a === null || b === null ? <span className="sx-d flat">—</span>
            : points ? <span className={`sx-d ${(invert ? a <= b : a >= b) ? "up" : "down"}`}>{a >= b ? "▲" : "▼"} {Math.abs(a - b).toFixed(1)} pp</span>
            : <Delta p={change(a, b)} invert={invert} />}
        </div>
      ))}
    </section>
  );
}

/* ------------------------------------------------------------ breakdowns */
export type BRow = { key: string; name: string; sub: string; qty: number; revenue: number; cost: number; margin: number; marginPct: number | null; discount: number; invoices: number; /** Invoiced, not delivered yet: revenue with no cost behind it. */ unmatched?: number; href?: string | null; trend?: number[] };
export type Metric = "revenue" | "qty" | "margin" | "marginPct" | "discount";
const METRICS: [Metric, string, boolean][] = [["revenue", "Net sales", false], ["qty", "Units", false], ["margin", "Gross profit", true], ["marginPct", "Margin %", true], ["discount", "Discounts", false]];
export const val = (r: BRow, m: Metric) => (m === "marginPct" ? r.marginPct ?? 0 : r[m]);
const fmtM = (v: number, m: Metric) => (m === "marginPct" ? `${v.toFixed(1)}%` : m === "qty" ? v.toLocaleString("en-US") : short(v));

function useMetric(seeCost: boolean) {
  const [metric, setMetric] = useState<Metric>("revenue");
  const switcher = <span className="sx-chips">{METRICS.filter(([, , c]) => seeCost || !c).map(([k, l]) =>
    <button key={k} type="button" className={metric === k ? "on" : "off"} onClick={() => setMetric(k)}>{l}</button>)}</span>;
  return [metric, switcher] as const;
}
const Name = ({ r, children }: { r: BRow; children: React.ReactNode }) => (r.href ? <Link href={r.href}>{children}</Link> : <>{children}</>);

/** Ranked bars in a hatched track, the leader in solid cobalt. */
export function RankBars({ rows, title, seeCost, note }: { rows: BRow[]; title: string; seeCost: boolean; note?: string }) {
  const [metric, switcher] = useMetric(seeCost);
  const top = [...rows].sort((a, b) => val(b, metric) - val(a, metric)).slice(0, 10);
  const max = Math.max(1e-9, ...top.map((r) => val(r, metric)));
  return (
    <section className="sx-card">
      <div className="sx-cardhead"><div><h2>{title}</h2><p>{note ?? "Top ten · a name opens it"}</p></div>{switcher}</div>
      {top.map((r, i) => (
        <div key={r.key} className="sx-rb">
          <span className="sx-rbn" title={r.name}><Name r={r}>{r.name}</Name></span>
          <svg viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="12" rx="6" fill="url(#sx-hatch)" /><rect width={Math.max(2, (Math.max(0, val(r, metric)) / max) * 100)} height="12" rx="6" fill={i === 0 ? BLUE : "#9DB8EC"} /></svg>
          <b>{fmtM(val(r, metric), metric)}</b>
        </div>
      ))}
      {top.length === 0 && <p className="sx-none">Nothing was invoiced in this period.</p>}
    </section>
  );
}

/** Sales against margin, an item a dot: big and thin, small and rich. Margin capped at 8%, higher ones named at the top. */
export function Quadrant({ rows }: { rows: BRow[] }) {
  const [hv, setHv] = useState<BRow | null>(null);
  const sold = rows.filter((r) => r.revenue > 0 && r.marginPct !== null).map((r) => ({ ...r, marginPct: deliveredMargin(r) }));
  const pts = sold.filter((r) => r.marginPct !== null), waiting = sold.length - pts.length;
  if (pts.length < 3) return null;
  const W = 460, H = 300, P = 36, T = 28, ymax = marginTop(pts.map((r) => r.marginPct!));
  // Units sold run to thousands of pieces at a wholesaler: the largest dot stays a dot.
  const dot = Math.min(1 / 3, 14 / Math.sqrt(Math.max(1, ...pts.map((r) => r.qty))));
  const xs = pts.map((r) => r.revenue), ys = pts.map((r) => r.marginPct!);
  const xmax = Math.max(...xs) * 1.1;
  const x = (v: number) => P + (Math.sqrt(v) / Math.sqrt(xmax)) * (W - P - 10), y = (v: number) => H - P - (Math.max(0, Math.min(v, ymax)) / ymax) * (H - P - T);
  const med = (a: number[]) => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)];
  const midY = Math.min(ymax * 0.9, med(ys)), midX = x(med(xs));
  const over = pts.filter((r) => r.marginPct! > ymax);
  return (
    <section className="sx-card">
      <div className="sx-cardhead"><div><h2>Sales against margin</h2><p>Each dot an item · size is units · split at the middle item</p></div></div>
      <div className="sx-rel">
        <svg viewBox={`0 0 ${W} ${H}`} className="sx-svg">
          <rect x={midX} y={T} width={W - midX - 10} height={y(midY) - T} fill="#EEF5EF" /><rect x={P} y={y(midY)} width={midX - P} height={H - P - y(midY)} fill="#F7F7F9" />
          <rect x={midX} y={y(midY)} width={W - midX - 10} height={H - P - y(midY)} fill="#FDF3EE" />
          <text x={W - 14} y={12} textAnchor="end" className="sx-qt g">Sells well, earns well</text><text x={W - 14} y={H - P - 8} textAnchor="end" className="sx-qt o">Sells well, thin margin</text>
          <text x={P + 6} y={12} className="sx-qt">Small, good margin</text><text x={P + 6} y={H - P - 8} className="sx-qt">Small, thin</text>
          <line x1={P} x2={W - 10} y1={y(midY)} y2={y(midY)} className="sx-qline" /><line x1={midX} x2={midX} y1={T} y2={H - P} className="sx-qline" />
          {pts.map((r) => <circle key={r.key} cx={x(r.revenue)} cy={y(r.marginPct!)} r={4 + Math.sqrt(Math.max(0, r.qty)) * dot} className="sx-qdot" onMouseEnter={() => setHv(r)} onMouseLeave={() => setHv(null)} />)}
          <text x={P} y={H - 10} className="sx-ax">Net sales →</text><text x={6} y={H - P} className="sx-ax">0%</text><text x={6} y={T + 4} className="sx-ax">{ymax}%{over.length ? "+" : ""}</text>
        </svg>
        {over.length > 0 && <p className="sx-hint">Above {ymax}%, drawn on the top edge: {over.slice(0, 6).map((r) => `${r.sub || r.name} ${r.marginPct!.toFixed(0)}%`).join(" · ")}{over.length > 6 ? ` and ${over.length - 6} more` : ""}</p>}
        {waiting > 0 && <p className="sx-hint">{waiting} {waiting === 1 ? "item is" : "items are"} not shown: nothing delivered yet, so {waiting === 1 ? "its" : "their"} cost is not known.</p>}
        {hv && <div className="sx-tip" style={{ left: `${(x(hv.revenue) / W) * 100}%` }}><b>{hv.name}</b><span>Net sales {short(hv.revenue)} · {hv.qty.toLocaleString("en-US")} units</span><span>Margin {hv.marginPct!.toFixed(1)}%{hv.unmatched ? " on what was delivered" : ""}</span></div>}
      </div>
    </section>
  );
}

/** Each model's bar split into its variants. */
export function ModelStack({ rows, variants, seeCost }: { rows: BRow[]; variants: Record<string, { name: string; revenue: number }[]>; seeCost: boolean }) {
  const t = useTranslations("salesReports");
  const [metric, switcher] = useMetric(seeCost);
  const [hv, setHv] = useState<string | null>(null);
  const top = [...rows].sort((a, b) => val(b, metric) - val(a, metric)).slice(0, 10);
  const max = Math.max(1e-9, ...top.map((r) => val(r, metric)));
  const SH = ["#2F6BD9", "#5B8BE3", "#86A9EC", "#B0C8F3", "#D3E0F8", "#E8EFFB"];
  return (
    <section className="sx-card">
      <div className="sx-cardhead"><div><h2>{t("stackTitle")}</h2><p>{t("stackSub")}</p></div>{switcher}</div>
      {top.map((r) => {
        const all = variants[r.key] ?? [];
        const parts = all.length > 6 ? [...all.slice(0, 5), { name: `${all.length - 5} more`, revenue: all.slice(5).reduce((s, v) => s + v.revenue, 0) }] : all;
        const ptot = parts.reduce((s, v) => s + Math.max(0, v.revenue), 0) || 1;
        return (
          <div key={r.key} className="sx-st">
            <span className="sx-rbn"><Name r={r}><b>{r.name}</b></Name><small>{all.length} {all.length === 1 ? "variant" : "variants"}</small></span>
            <span className="sx-stbar"><span style={{ width: `${Math.max(3, (Math.max(0, val(r, metric)) / max) * 100)}%` }}>
              {(parts.length ? parts : [{ name: r.name, revenue: 1 }]).map((v, i) => <i key={v.name} style={{ flex: Math.max(0.0001, v.revenue), background: SH[i] }}
                onMouseEnter={() => setHv(`${v.name}: ${Math.round((Math.max(0, v.revenue) / ptot) * 100)}% of ${r.name}`)} onMouseLeave={() => setHv(null)} />)}
            </span></span>
            <b className="num">{fmtM(val(r, metric), metric)}</b>
          </div>
        );
      })}
      <p className="sx-hint">{hv ?? "The darkest piece is the best-selling variant"}</p>
    </section>
  );
}

/** Share by brand (one hatched slice) and each brand's weekly line. */
export function BrandView({ rows, seeCost }: { rows: BRow[]; seeCost: boolean }) {
  const [metric, switcher] = useMetric(seeCost);
  const tot = rows.reduce((s, r) => s + Math.max(0, val(r, metric)), 0) || 1;
  const C = [BLUE, "url(#sx-hatchB)", "#C7C6CC", "#9DB8EC", "#E3E2E8", "#6E97E4"];
  const LC = [BLUE, "#9DB8EC", "#C7C6CC", "#9DB8EC", "#E3E2E8", "#6E97E4"];
  const p = (t: number, r: number) => `${70 + r * Math.sin(t * 2 * Math.PI)},${70 - r * Math.cos(t * 2 * Math.PI)}`;
  let acc = 0;
  const share = metric !== "marginPct";
  return (
    <div className="sx-two wide">
      <section className="sx-card">
        <div className="sx-cardhead"><div><h2>Share by brand</h2><p>{METRICS.find(([k]) => k === metric)![1]}</p></div>{switcher}</div>
        <div className="sx-donutwrap">
          {share ? (
            <svg viewBox="0 0 140 140" className="sx-donut">
              {rows.slice(0, 6).map((r, i) => { const a0 = acc / tot, a1 = (acc += Math.max(0, val(r, metric))) / tot; const lg = a1 - a0 > 0.5 ? 1 : 0;
                return a1 - a0 < 0.0005 ? null : <path key={r.key} d={`M${p(a0, 62)} A62,62 0 ${lg} 1 ${p(Math.min(a1, 0.9999), 62)} L${p(Math.min(a1, 0.9999), 40)} A40,40 0 ${lg} 0 ${p(a0, 40)} Z`} fill={C[i]} stroke="#fff" strokeWidth="2" />; })}
              <text x="70" y="66" textAnchor="middle" className="sx-dk">{rows[0]?.name ?? ""}</text><text x="70" y="82" textAnchor="middle" className="sx-dv">{rows[0] ? `${Math.round((Math.max(0, val(rows[0], metric)) / tot) * 100)}%` : ""}</text>
            </svg>
          ) : <p className="sx-none">Margin is a rate, so it has no share; the list gives each brand&rsquo;s.</p>}
          <div className="sx-legend">{rows.slice(0, 6).map((r, i) => <span key={r.key}><i style={{ background: LC[i] }} />{r.name}<b>{share ? `${Math.round((Math.max(0, val(r, metric)) / tot) * 100)}%` : fmtM(val(r, metric), metric)}</b></span>)}</div>
        </div>
      </section>
      <section className="sx-card">
        <div className="sx-cardhead"><div><h2>Each brand, week by week</h2><p>Net sales in the period</p></div></div>
        {rows.slice(0, 6).map((r) => (
          <div key={r.key} className="sx-brand"><span className="sx-bt">{r.name.slice(0, 1).toUpperCase()}</span><span><b><Name r={r}>{r.name}</Name></b><small>{fmtM(val(r, metric), metric)}</small></span><Spark v={r.trend ?? []} w={140} /></div>
        ))}
      </section>
    </div>
  );
}

/** Hatched columns, the top one in cobalt with its value. Square-root heights, said on the chart. */
export function CategoryColumns({ rows, seeCost }: { rows: BRow[]; seeCost: boolean }) {
  const [metric, switcher] = useMetric(seeCost);
  const top = [...rows].sort((a, b) => val(b, metric) - val(a, metric)).slice(0, 12);
  const max = Math.max(1e-9, ...top.map((r) => val(r, metric)));
  const h = (v: number) => Math.max(6, (Math.sqrt(Math.max(0, v)) / Math.sqrt(max)) * 100);
  return (
    <section className="sx-card">
      <div className="sx-cardhead"><div><h2>Categories</h2><p>Heights on a square-root scale so small categories show · exact figures under each</p></div>{switcher}</div>
      <div className="sx-cols">
        {top.map((r, i) => (
          <div key={r.key} className={`sx-col${i === 0 ? " on" : ""}`}>
            <span className="sx-colbar"><span style={{ height: `${h(val(r, metric))}%` }}>{i === 0 && <em>{fmtM(val(r, metric), metric)}</em>}</span></span>
            <small title={r.name}>{r.name}</small><b>{fmtM(val(r, metric), metric)}</b>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Who the sales come from: a named column each, its share on top, a bracket over those making 80%. */
export function CustomerColumns({ rows, seeCost }: { rows: BRow[]; seeCost: boolean }) {
  const [metric, switcher] = useMetric(seeCost);
  const s = [...rows].sort((a, b) => val(b, metric) - val(a, metric)).filter((r) => val(r, metric) > 0);
  const shown = s.slice(0, 15);
  const tot = s.reduce((a, r) => a + val(r, metric), 0) || 1;
  const max = Math.max(1e-9, ...shown.map((r) => val(r, metric)));
  let acc = 0;
  const n80 = s.findIndex((r) => (acc += val(r, metric)) / tot >= 0.8) + 1;
  const what = metric === "qty" ? "the units" : metric === "discount" ? "the discounts" : metric === "margin" ? "the gross profit" : "sales";
  if (metric === "marginPct") return <RankBars rows={rows} title="Margin by customer" seeCost={seeCost} note="Margin is a rate, so it is ranked, not added up" />;
  return (
    <section className="sx-card">
      <div className="sx-cardhead"><div><h2>{n80} {n80 === 1 ? "customer makes" : "customers make"} 80% of {what}</h2><p>The other {Math.max(0, s.length - n80)} share the last 20%{s.length > shown.length ? ` · the top ${shown.length} shown` : ""}</p></div>{switcher}</div>
      <div className="sx-cc" style={{ gridTemplateColumns: `repeat(${shown.length}, minmax(0, 1fr))` }}>
        {n80 > 0 && n80 <= shown.length && <span className="sx-cc-br" style={{ gridColumn: `1 / ${n80 + 1}` }}><em>80% of {what}</em></span>}
        {shown.map((r, i) => (
          <div key={r.key} className={`sx-ccol${i < n80 ? " top" : ""}`} title={`${r.name}: ${fmtM(val(r, metric), metric)}`}>
            <small>{((val(r, metric) / tot) * 100).toFixed((val(r, metric) / tot) * 100 < 10 ? 1 : 0)}%</small>
            <span className="sx-ccbar"><span style={{ height: `${Math.max(4, (val(r, metric) / max) * 100)}%` }} /></span>
            <b><Name r={r}>{r.name}</Name></b>
          </div>
        ))}
      </div>
    </section>
  );
}

const HUE = ["#DCD7FA", "#F8D9C2", "#CDE7D8", "#F6DCE4", "#D6E2F4"];
export function TopCustomers({ rows }: { rows: BRow[] }) {
  const s = [...rows].sort((a, b) => b.revenue - a.revenue).slice(0, 6);
  return (
    <section className="sx-card">
      <div className="sx-cardhead"><div><h2>Top customers</h2><p>Net sales · a name opens their page</p></div></div>
      {s.map((r, i) => (
        <div key={r.key} className="sx-cust">
          <span className="sx-ct" style={{ background: HUE[i % 5] }}>{r.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase()}</span>
          <span><b><Name r={r}>{r.name}</Name></b><small>{r.sub ? `${r.sub} · ` : ""}{r.invoices} {r.invoices === 1 ? "invoice" : "invoices"}</small></span>
          <span className="sx-cv"><b>{short(r.revenue)}</b><Spark v={r.trend ?? []} w={70} /></span>
        </div>
      ))}
    </section>
  );
}
