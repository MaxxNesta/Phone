"use client";

import { useState } from "react";
import Link from "next/link";
import { money } from "@/lib/format";
import { downloadCsv } from "@/components/export-csv";
import type { RatioKey, RatioWindow } from "@/lib/financial-ratios";
import { RATIO, health, markFor, type Kind, type Health } from "@/lib/ratio-info";

/*
 * Financial ratios, redesigned 2026-12-07 from the owner-approved preview:
 * a health score per ratio with a ring against its mark, a chart that
 * explains each tab (profit walk, what you own against what you owe, working
 * capital by month, gearing bars), calm month-end trends with the healthy
 * band, and the ledger-style tables with Export. Every chart answers a hover;
 * picking a score card, a gearing card or a table row puts that ratio on the
 * trend. Figures are the ones lib/financial-ratios.ts always read.
 */

export type RatioTab = "overview" | "liquidity" | "working-capital" | "profitability" | "risk";
type Point = { label: string; workingCapital: number } & Record<RatioKey, number | null>;
type Cycle = { ccc: number | null; dio: number | null; dso: number | null; dpo: number | null };

export const fmt = (kind: Kind, v: number | null) =>
  v === null ? "—" : kind === "pct" ? `${v.toFixed(1)}%` : `${v.toFixed(2)}×`;
export const short = (v: number) => {
  const a = Math.abs(v);
  return (v < 0 ? "−" : "") + (a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${Math.round(a / 1e3)}K` : String(Math.round(a)));
};
const WORD: Record<Health, string> = { ok: "Healthy", watch: "Watch", weak: "Weak" };
const TONE: Record<Health, string> = { ok: "#2E9A5C", watch: "#E8973B", weak: "#C4314B" };

/** The change, said the way it reads: points for percentages, days for days, and green when it moved the right way. */
export function Delta({ now, before, kind, lowerIsBetter = false }: {
  now: number | null; before: number | null; kind: Kind | "days" | "money"; lowerIsBetter?: boolean;
}) {
  if (now === null || before === null) return <span className="sx-d flat">—</span>;
  const d = now - before;
  if (Math.abs(d) < 1e-9) return <span className="sx-d flat">no change</span>;
  const good = lowerIsBetter ? d < 0 : d > 0;
  const text = kind === "pct" ? `${Math.abs(d).toFixed(1)} pp`
    : kind === "days" ? `${Math.abs(d).toFixed(1)} days`
    : kind === "money" ? (before === 0 ? "new" : `${Math.abs((d / Math.abs(before)) * 100).toFixed(1)}%`)
    : Math.abs(d).toFixed(2);
  return <span className={`sx-d ${good ? "up" : "down"}`}>{d > 0 ? "▲" : "▼"} {text}</span>;
}

/** A change for the CSV: signed, no arrows. */
const csvDelta = (a: number | null, b: number | null, kind: Kind | "money") =>
  a === null || b === null ? "" : kind === "money" ? (b === 0 ? "" : `${(((a - b) / Math.abs(b)) * 100).toFixed(1)}%`)
    : kind === "pct" ? `${(a - b).toFixed(1)} pp` : (a - b).toFixed(2);

function Word({ h, v }: { h: Health | null; v?: number | null }) {
  return h ? <span className={`fq-word ${h}`}>● {WORD[h]}</span> : <span className="fq-word">{v === null ? "Does not apply" : "No general mark"}</span>;
}

function Ring({ value, max, label, tone }: { value: number; max: number; label: string; tone: string }) {
  const r = 30, c = 2 * Math.PI * r, f = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <svg viewBox="0 0 80 80" className="fq-ring" aria-hidden="true">
      <circle cx="40" cy="40" r={r} fill="none" className="fq-ringbg" strokeWidth="7" />
      <circle cx="40" cy="40" r={r} fill="none" stroke={tone} strokeWidth="7" strokeLinecap="round" strokeDasharray={`${f * c} ${c}`} transform="rotate(-90 40 40)" />
      <text x="40" y="44" textAnchor="middle">{label}</text>
    </svg>
  );
}

/** A ratio as a card: value, a ring against its mark, the word, the change. Picking it shows it on the trend. */
function ScoreCard({ k, c, p, on, pick }: { k: RatioKey; c: RatioWindow; p: RatioWindow; on?: boolean; pick?: (k: RatioKey) => void }) {
  const r = RATIO[k], v = c.ratios[k], m = markFor(k, c.days), h = health(k, v, c.days);
  const max = m ? (r.lowerIsBetter ? m.watch * 1.5 : m.good * 2) : Math.max(Math.abs(v ?? 0), 1);
  const fill = v === null ? 0 : m && r.lowerIsBetter ? Math.max(0, max - v) : Math.abs(v);
  return (
    <button type="button" className={`fq-score${on ? " on" : " off"}`} onClick={() => pick?.(k)} title={`${r.meaning} Show it on the trend.`}>
      <span className="fq-sc">
        <small>{r.label}</small>
        <b>{fmt(r.kind, v)}</b>
        <Word h={h} v={v} />
        <span className="fq-sub">
          {m ? <>{r.lowerIsBetter ? "healthy under" : "healthy from"} {fmt(r.kind, m.good)} · </> : null}
          <Delta now={v} before={p.ratios[k]} kind={r.kind} lowerIsBetter={r.lowerIsBetter} />
        </span>
      </span>
      <Ring value={fill} max={max} label={fmt(r.kind, v)} tone={h ? TONE[h] : "var(--blue)"} />
    </button>
  );
}

/** Mouse position over an SVG drawn `W` wide, as the nearest of `n` points spread from `l` to `W - r`. */
const nearest = (e: React.MouseEvent<SVGSVGElement>, W: number, l: number, r: number, n: number) => {
  const b = e.currentTarget.getBoundingClientRect();
  const at = ((e.clientX - b.left) / b.width) * W;
  const i = n <= 1 ? 0 : Math.round(((at - l) / (W - l - r)) * (n - 1));
  return i >= 0 && i < n ? i : null;
};

/** A calm month-end line for one ratio at a time, the healthy band behind it; hover a month for its figure. */
function Trend({ title, keys, data, sel, setSel, days }: {
  title: string; keys: RatioKey[]; data: Point[]; sel: RatioKey; setSel: (k: RatioKey) => void; days: number;
}) {
  const [hv, setHv] = useState<number | null>(null);
  const k = keys.includes(sel) ? sel : keys[0];
  const r = RATIO[k];
  const n = data.length;
  const vals = data.map((d) => d[k]);
  // Returns grow through the period, so a fixed band would mislead: only marks that hold at any length are drawn.
  const m = RATIO[k] && !["roa", "roe", "roi"].includes(k) ? markFor(k, days) : null;
  const W = 760, H = 220, P = { l: 52, r: 30, t: 16, b: 26 };
  const nums = vals.filter((v): v is number => v !== null);
  const hi = Math.max(...nums, m ? m.good * 1.3 : 0, 0.0001) * 1.1;
  const lo = Math.min(...nums, 0);
  const x = (i: number) => (n <= 1 ? (P.l + W - P.r) / 2 : P.l + (i / (n - 1)) * (W - P.l - P.r));
  const y = (v: number) => P.t + (1 - (v - lo) / (hi - lo || 1)) * (H - P.t - P.b);
  const path = (close: boolean) => {
    const pts = vals.map((v, i) => (v === null ? null : [x(i), y(v)] as const)).filter(Boolean) as (readonly [number, number])[];
    if (!pts.length) return "";
    const d = pts.map(([a, b], i) => `${i ? "L" : "M"}${a},${b}`).join(" ");
    return close ? `${d} L${pts[pts.length - 1][0]},${y(Math.max(lo, 0))} L${pts[0][0]},${y(Math.max(lo, 0))} Z` : d;
  };
  const every = Math.max(1, Math.ceil(n / 12));
  return (
    <section className="sx-card fq-calm">
      <div className="sx-cardhead">
        <div><h2>{title}</h2><p>From the start of the period to each month end{m ? " · the band is healthy" : ""} · hover a month</p></div>
        {keys.length > 1 && (
          <span className="sx-chips">{keys.map((q) => <button key={q} type="button" className={k === q ? "on" : "off"} onClick={() => setSel(q)}>{RATIO[q].label}</button>)}</span>
        )}
      </div>
      {nums.length === 0 ? <p className="sx-none">No figures for {r.label.toLowerCase()} in this period.</p> : (
        <div className="fq-chart">
          <svg viewBox={`0 0 ${W} ${H}`} onMouseLeave={() => setHv(null)} onMouseMove={(e) => setHv(nearest(e, W, P.l, P.r, n))} role="img" aria-label={`${r.label} by month`}>
            {m && <>
              <rect x={P.l} width={W - P.l - P.r} y={r.lowerIsBetter ? y(Math.min(m.good, hi)) : P.t} height={Math.max(0, r.lowerIsBetter ? y(Math.max(lo, 0)) - y(Math.min(m.good, hi)) : y(Math.min(m.good, hi)) - P.t)} className="fq-band" />
              <line x1={P.l} x2={W - P.r} y1={y(m.good)} y2={y(m.good)} className="fq-goodl" />
              <text x={W - P.r} y={y(m.good) - 5} textAnchor="end" className="fq-goodt">healthy {r.lowerIsBetter ? "≤" : "≥"} {fmt(r.kind, m.good)}</text>
            </>}
            {[lo, (lo + hi) / 2, hi].map((t, i) => <text key={i} x={P.l - 8} y={y(t) + 4} textAnchor="end" className="fn-ax">{fmt(r.kind, t)}</text>)}
            {data.map((d, i) => (i % every === 0 || i === n - 1) && <text key={d.label} x={x(i)} y={H - 6} textAnchor="middle" className="fn-ax">{d.label}</text>)}
            {lo < 0 && <line x1={P.l} x2={W - P.r} y1={y(0)} y2={y(0)} className="fq-zero" />}
            <path d={path(true)} className="fq-area" />
            <path d={path(false)} className="fq-line" />
            {hv !== null && <line x1={x(hv)} x2={x(hv)} y1={P.t} y2={H - P.b} className="fq-cross" />}
            {vals.map((v, i) => v === null ? null : (
              <circle key={i} cx={x(i)} cy={y(v)} r={hv === i ? 6 : 3.5} className={`fq-dot ${health(k, v, days) ?? "none"}`} />
            ))}
          </svg>
          {hv !== null && (
            <div className={`fn-tip fq-tip${x(hv) / W > 0.6 ? " left" : ""}`} style={{ left: `${(x(hv) / W) * 100}%` }}>
              <b>{data[hv].label}</b>
              <span>{r.label} <strong>{fmt(r.kind, vals[hv])}</strong></span>
              {hv > 0 && <span>vs the month before <Delta now={vals[hv]} before={vals[hv - 1]} kind={r.kind} lowerIsBetter={r.lowerIsBetter} /></span>}
              {m && <span><Word h={health(k, vals[hv], days)} /></span>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** Each ratio with its formula and both its figures; a row puts the ratio on the trend. */
function RatioTable({ keys, c, p, currency, file, sel, pick }: {
  keys: RatioKey[]; c: RatioWindow; p: RatioWindow; currency: string; file: string; sel?: RatioKey; pick?: (k: RatioKey) => void;
}) {
  const csv = () => downloadCsv(file, [
    ["Ratio", "Formula", "This period", "Previous", "Change", "State", "Numerator", "Denominator", "Previous numerator", "Previous denominator"],
    ...keys.map((k) => {
      const r = RATIO[k], [a, b] = r.parts(c), [pa, pb] = r.parts(p), h = health(k, c.ratios[k], c.days);
      return [r.label, r.formula, fmt(r.kind, c.ratios[k]), fmt(r.kind, p.ratios[k]), csvDelta(c.ratios[k], p.ratios[k], r.kind), h ? WORD[h] : "", a, b, pa, pb];
    }),
  ]);
  return (
    <section className="sx-card">
      <div className="sx-cardhead">
        <div><h2>Ratio, formula and figures</h2><p>This period against the one before · amounts in {currency}{pick ? " · a row shows the ratio on the trend" : ""}</p></div>
        <button type="button" className="sx-export" onClick={csv}>Export</button>
      </div>
      <div className="fq-wrap">
        <table className="pl-table fq-table">
          <thead><tr><th>Ratio</th><th className="r">This period</th><th className="r">Before</th><th className="r">Change</th><th>State</th></tr></thead>
          <tbody>
            {keys.map((k) => {
              const r = RATIO[k], [a, b] = r.parts(c), [pa, pb] = r.parts(p);
              return (
                <tr key={k} className={`${pick ? "fq-pick" : ""}${sel === k ? " on" : ""}`} onClick={pick ? () => pick(k) : undefined}>
                  <td><b>{r.label}</b><small>{r.formula}</small></td>
                  <td className="r"><b>{fmt(r.kind, c.ratios[k])}</b><small>{money(a)} ÷ {money(b)}</small></td>
                  <td className="r fq-mute">{fmt(r.kind, p.ratios[k])}<small>{money(pa)} ÷ {money(pb)}</small></td>
                  <td className="r"><Delta now={c.ratios[k]} before={p.ratios[k]} kind={r.kind} lowerIsBetter={r.lowerIsBetter} /></td>
                  <td><Word h={health(k, c.ratios[k], c.days)} v={c.ratios[k]} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** A line's place in a statement: a subtotal shaded, the grand total under a rule. */
type Line = [label: string, now: number, before: number, role?: "sub" | "total", lowerIsBetter?: boolean];

function FiguresTable({ title, sub, rows, file }: { title: string; sub: string; rows: Line[]; file: string }) {
  const body = rows.filter(([, , , role]) => role !== "total"), foot = rows.filter(([, , , role]) => role === "total");
  const csv = () => downloadCsv(file, [["Line", "This period", "Previous", "Change"], ...rows.map(([l, a, b]) => [l, a, b, csvDelta(a, b, "money")])]);
  const row = ([l, a, b, role, low]: Line) => (
    <tr key={l} className={role === "sub" ? "fq-subt" : undefined}>
      <td>{role ? <b>{l}</b> : l}</td>
      <td className="r">{money(a)}</td>
      <td className="r fq-mute">{money(b)}</td>
      <td className="r"><Delta now={a} before={b} kind="money" lowerIsBetter={low} /></td>
    </tr>
  );
  return (
    <section className="sx-card">
      <div className="sx-cardhead"><div><h2>{title}</h2><p>{sub}</p></div><button type="button" className="sx-export" onClick={csv}>Export</button></div>
      <div className="fq-wrap">
        <table className="pl-table fq-table">
          <thead><tr><th>Line</th><th className="r">This period</th><th className="r">Before</th><th className="r">Change</th></tr></thead>
          <tbody>{body.map(row)}</tbody>
          {foot.length > 0 && <tfoot>{foot.map(row)}</tfoot>}
        </table>
      </div>
    </section>
  );
}

/** From net sales down to net profit: each step a bar on a square-root scale, costs hatched; hover a step for its share. */
function ProfitWalk({ c, p, currency, file }: { c: RatioWindow; p: RatioWindow; currency: string; file: string }) {
  const [hv, setHv] = useState<number | null>(null);
  const steps: [string, number, number, "total" | "minus" | "plus"][] = [
    ["Net sales", c.netSales, p.netSales, "total"],
    ["Cost of sales", -c.cogs, -p.cogs, "minus"],
    ["Gross profit", c.grossProfit, p.grossProfit, "total"],
    ["Operating expenses", -c.operatingExpenses, -p.operatingExpenses, "minus"],
    ["Operating profit", c.operatingProfit, p.operatingProfit, "total"],
    ["Interest expense", -c.interest, -p.interest, "minus"],
    ["Other income", c.otherIncome, p.otherIncome, "plus"],
    ["Net profit", c.netProfit, p.netProfit, "total"],
  ];
  const top = Math.sqrt(Math.max(...steps.map(([, v]) => Math.abs(v)), 1));
  const width = (v: number) => (v === 0 ? 0 : Math.max(1.5, (Math.sqrt(Math.abs(v)) / top) * 100));
  const of = (v: number) => (c.netSales ? `${((v / c.netSales) * 100).toFixed(1)}%` : "—");
  const sign = (v: number, kind: string) => (kind === "minus" && v ? "−" : kind === "plus" && v ? "+" : "") + money(Math.abs(v));
  const csv = () => downloadCsv(file, [["Step", "This period", "Previous", "Change", "Of net sales"],
    ...steps.map(([l, a, b]) => [l, a, b, csvDelta(a, b, "money"), of(Math.abs(a))])]);
  const h = hv === null ? null : steps[hv];
  return (
    <section className="sx-card">
      <div className="sx-cardhead">
        <div><h2>From sales to profit</h2><p>Each step and what is left · bars on a square-root scale so the small steps show · amounts in {currency}</p></div>
        <button type="button" className="sx-export" onClick={csv}>Export</button>
      </div>
      <div className="fq-wrap">
        <table className="pl-table fq-table fq-walk" onMouseLeave={() => setHv(null)}>
          <thead><tr><th>Step</th><th aria-label="Bar" /><th className="r">This period</th><th className="r">Before</th><th className="r fq-of">Of sales</th></tr></thead>
          <tbody>
            {steps.map(([l, v, b, kind], i) => (
              <tr key={l} className={`${kind}${i === steps.length - 1 ? " last" : ""}${hv === i ? " on" : ""}`} onMouseEnter={() => setHv(i)}>
                <td className="fq-wl">{l}</td>
                <td className="fq-wb"><i style={{ width: `${width(v)}%` }} /></td>
                <td className="r"><b>{sign(v, kind)}</b></td>
                <td className="r fq-mute">{sign(b, kind)}</td>
                <td className="r fq-of">{kind === "total" ? of(v) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="fq-read">{h ? <><b>{h[0]}</b> {h[1] === 0 ? "is nil this period" : <>{h[3] === "total" ? "is" : h[3] === "minus" ? "takes" : "adds"} {of(Math.abs(h[1]))} of net sales · <Delta now={Math.abs(h[1])} before={Math.abs(h[2])} kind="money" lowerIsBetter={h[3] === "minus"} /> against the period before</>}</>
        : c.netSales ? <>Every 1,000 of sales leaves <b>{Math.round((c.netProfit / c.netSales) * 1000).toLocaleString("en-US")}</b> of net profit. Hover a step for its share.</> : "No sales in this period."}</p>
    </section>
  );
}

/** Current assets against current liabilities as two stacked bars; hover a piece for its amount and share. */
function OwnOwe({ c, asOf }: { c: RatioWindow; asOf: string }) {
  const [hv, setHv] = useState<string | null>(null);
  const own: [string, number, string][] = [["Cash and bank", c.cash, "#2F6BD9"], ["Receivable", c.receivable, "#6E97E4"], ["Inventory", c.inventory, "#A9C2F0"], ["Other current assets", c.otherCurrentAssets, "#D3E0F8"]];
  const owe: [string, number, string][] = [["Payable", c.payable, "#E8973B"], ["Other current liabilities", c.otherCurrentLiabilities, "#F6CFA0"]];
  const max = Math.max(c.currentAssets, c.currentLiabilities, 1);
  const all = [...own.map((x) => [...x, c.currentAssets, "current assets"] as const), ...owe.map((x) => [...x, c.currentLiabilities, "current liabilities"] as const)];
  const h = all.find(([n]) => n === hv);
  return (
    <section className="sx-card">
      <div className="sx-cardhead"><div><h2>What you own against what you owe soon</h2><p>Current assets and current liabilities at {asOf} · hover a piece</p></div></div>
      {([["Current assets", own, c.currentAssets], ["Current liabilities", owe, c.currentLiabilities]] as const).map(([l, parts, total]) => (
        <div key={l} className="fq-bal">
          <span className="fq-wl"><b>{l}</b><small>{money(total)}</small></span>
          <span className="fq-stack" style={{ width: `${(Math.max(total, 0) / max) * 100}%` }} onMouseLeave={() => setHv(null)}>
            {parts.filter(([, v]) => v > 0).map(([n, v, col]) => (
              <i key={n} style={{ flex: v, background: col }} className={hv && hv !== n ? "dim" : undefined} onMouseEnter={() => setHv(n)} aria-label={`${n} ${money(v)}`} />
            ))}
          </span>
        </div>
      ))}
      <div className="fq-legend">{all.map(([n, v, col]) => <span key={n} onMouseEnter={() => setHv(n)} onMouseLeave={() => setHv(null)}><i style={{ background: col }} />{n} <b>{short(v)}</b></span>)}</div>
      <p className="fq-read">{h ? <><b>{h[0]}</b> {money(h[1])} · {h[3] ? ((h[1] / h[3]) * 100).toFixed(1) : "—"}% of {h[4]}</>
        : <>Take away the inventory and {short(c.currentAssets - c.inventory)} still covers {short(c.currentLiabilities)} owed: the quick ratio.</>}</p>
    </section>
  );
}

/** Working capital at each month end: past months hatched, the last in blue; hover a month for its figure. */
function WcColumns({ data }: { data: Point[] }) {
  const [hv, setHv] = useState<number | null>(null);
  const max = Math.max(...data.map((d) => Math.abs(d.workingCapital)), 1);
  const at = hv ?? data.length - 1;
  return (
    <div className="fq-cols" onMouseLeave={() => setHv(null)}>
      {data.map((d, i) => (
        <div key={d.label} className={`sx-col${i === data.length - 1 ? " on" : ""}${d.workingCapital < 0 ? " neg" : ""}`} onMouseEnter={() => setHv(i)}>
          <span className="sx-colbar"><span style={{ height: `${(Math.abs(d.workingCapital) / max) * 100}%` }}>{i === at && <em>{short(d.workingCapital)}</em>}</span></span>
          <small>{d.label}</small>
        </div>
      ))}
    </div>
  );
}

/** A lower-is-safer ratio as a row of segments against its healthy band; picking it shows it on the trend. */
function Gear({ k, c, on, pick }: { k: RatioKey; c: RatioWindow; on: boolean; pick: (k: RatioKey) => void }) {
  const r = RATIO[k], v = c.ratios[k], m = markFor(k, c.days), h = health(k, v, c.days);
  const max = Math.max(m ? m.watch * 1.6 : 0, (v ?? 0) * 1.15, 0.01);
  return (
    <button type="button" className={`fq-risk${on ? " on" : " off"}`} onClick={() => pick(k)} title={`${r.meaning} Show it on the trend.`}>
      <span className="fq-riskh"><span><b>{r.label}</b><small>{r.formula}</small></span><Word h={h} v={v} /></span>
      <b className="fq-riskv">{fmt(r.kind, v)}</b>
      <span className="fq-seg">{Array.from({ length: 24 }, (_, i) => {
        const x = (i / 24) * max;
        return <i key={i} className={v !== null && x <= v ? h ?? "none" : m && x <= m.good ? "band" : undefined} />;
      })}</span>
      <span className="fq-segk"><span>0</span>{m && <span>healthy under {fmt(r.kind, m.good)}</span>}<span>{fmt(r.kind, max)}</span></span>
    </button>
  );
}

export function FinancialRatios({ tab, current: c, previous: p, trend, cycle, currency, cycleHref, profitHref, rangeLabel }: {
  tab: RatioTab; current: RatioWindow; previous: RatioWindow; trend: Point[];
  cycle: { now: Cycle; before: Cycle } | null; currency: string; cycleHref: string; profitHref: string; rangeLabel: string;
}) {
  const asOf = new Date(new Date(c.to).getTime() - 86_400_000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const first: Record<RatioTab, RatioKey> = { overview: "current", liquidity: "current", "working-capital": "receivableTurnover", profitability: "grossMargin", risk: "liabilitiesToEquity" };
  const [sel, setSel] = useState<RatioKey>(first[tab]);
  const file = (s: string) => `financial-ratios-${s}`;
  const T = (title: string, keys: RatioKey[]) => <Trend title={title} keys={keys} data={trend} sel={sel} setSel={setSel} days={c.days} />;
  const card = (k: RatioKey) => <ScoreCard key={k} k={k} c={c} p={p} on={sel === k} pick={setSel} />;
  const table = (keys: RatioKey[], name: string) => <RatioTable keys={keys} c={c} p={p} currency={currency} file={file(name)} sel={sel} pick={setSel} />;

  if (tab === "overview") {
    const marked = (Object.keys(RATIO) as RatioKey[]).filter((k) => health(k, c.ratios[k], c.days) !== null);
    const weak = marked.filter((k) => health(k, c.ratios[k], c.days) !== "ok");
    const cc = cycle?.now;
    const perK = c.netSales ? Math.round((c.netProfit / c.netSales) * 1000) : null;
    return (
      <>
        <section className="fn fq-hero">
          <div className="fn-body">
            <div className="fn-left">
              <span className="fn-k">HEALTH · {rangeLabel.toUpperCase()}</span>
              <b className="fn-big">{marked.length - weak.length}<small>/{marked.length}</small></b>
              <span className="fn-pill">ratios in the healthy range</span>
              <p className="fn-sub">{weak.length ? <>Below their marks: {weak.slice(0, 4).map((k) => RATIO[k].label.toLowerCase()).join(", ")}{weak.length > 4 ? ` and ${weak.length - 4} more` : ""}.</> : "Every ratio with a general mark reads healthy."} Marks are common rules of thumb, not targets.</p>
            </div>
            <div className="fq-grid2">
              {card("current")}{card("quick")}{card("netMargin")}{card("roe")}
            </div>
          </div>
          <div className="fn-insight">
            <span className="fn-ico" aria-hidden="true">✦</span>
            <p>{perK !== null ? <>Every <b>1,000</b> of sales leaves <b>{perK.toLocaleString("en-US")}</b> of profit. </> : "No sales in this period. "}
              {cc && cc.ccc !== null ? <>Stock sits <b>{Math.round(cc.dio ?? 0)} days</b>, customers pay in <b>{Math.round(cc.dso ?? 0)}</b> and suppliers are paid in <b>{Math.round(cc.dpo ?? 0)}</b>, so {cc.ccc > 0 ? <>the cycle needs <b>{Math.round(cc.ccc)} days</b> of funding.</> : <>suppliers fund the cycle.</>}</> : null}</p>
            <Link href={cycleHref} className="fn-btn">See the cycle</Link>
            <Link href={profitHref} className="fn-btn2">Profitability →</Link>
          </div>
        </section>
        <div className="sx-two">
          <ProfitWalk c={c} p={p} currency={currency} file={file("profit-walk")} />
          {T("Month by month", ["current", "quick", "netMargin", "roe"])}
        </div>
        {table(["netMargin", "current", "quick", "roe"], "overview")}
      </>
    );
  }

  if (tab === "liquidity") {
    return (
      <>
        <div className="fq-grid4">{card("current")}{card("quick")}{card("cash")}{card("absolute")}</div>
        <div className="sx-two">
          <OwnOwe c={c} asOf={asOf} />
          {T("Liquidity ratios trend", ["current", "quick", "cash", "absolute"])}
        </div>
        {table(["current", "quick", "cash", "absolute"], "liquidity")}
      </>
    );
  }

  if (tab === "working-capital") {
    const cc = cycle?.now;
    const perDay = c.netSales / Math.max(1, c.days);
    return (
      <>
        <section className="fn">
          <div className="fn-body">
            <div className="fn-left">
              <span className="fn-k">WORKING CAPITAL · {asOf.toUpperCase()}</span>
              <b className="fn-big">{short(c.workingCapital)}</b>
              {p.workingCapital !== 0 && <span className="fn-pill">{c.workingCapital >= p.workingCapital ? "↑" : "↓"} {Math.abs(((c.workingCapital - p.workingCapital) / Math.abs(p.workingCapital)) * 100).toFixed(1)}% <em>vs the period before</em></span>}
              <dl className="fn-stats">
                <dt>Current assets</dt><dd>{short(c.currentAssets)}</dd>
                <dt>Current liabilities</dt><dd>{short(c.currentLiabilities)}</dd>
                <dt>Days of sales it funds</dt><dd>{perDay > 0 ? `${(c.workingCapital / perDay).toFixed(1)} days` : "—"}</dd>
              </dl>
            </div>
            <div className="fn-chart"><WcColumns data={trend} /></div>
          </div>
        </section>
        <FiguresTable title="Current assets and liabilities" sub={`At ${asOf} against the end of the period before · amounts in ${currency}`} file={file("working-capital")} rows={[
          ["Cash and bank", c.cash, p.cash],
          ["Trade receivables", c.receivable, p.receivable],
          ["Inventory", c.inventory, p.inventory],
          ["Other current assets", c.otherCurrentAssets, p.otherCurrentAssets],
          ["Total current assets", c.currentAssets, p.currentAssets, "sub"],
          ["Trade payables", c.payable, p.payable, undefined, true],
          ["Other current liabilities", c.otherCurrentLiabilities, p.otherCurrentLiabilities, undefined, true],
          ["Total current liabilities", c.currentLiabilities, p.currentLiabilities, "sub", true],
          ["Working capital", c.workingCapital, p.workingCapital, "total"],
        ]} />
        {cc && (
          <section className="sx-card fq-strip">
            <span><small>Cash conversion cycle</small><b>{cc.ccc === null ? "—" : `${Math.round(cc.ccc)} days`}</b></span>
            <span className="fq-mute">Inventory {cc.dio === null ? "—" : Math.round(cc.dio)} + receivable {cc.dso === null ? "—" : Math.round(cc.dso)} − payable {cc.dpo === null ? "—" : Math.round(cc.dpo)} days</span>
            <Delta now={cc.ccc} before={cycle!.before.ccc} kind="days" lowerIsBetter />
            <Link href={cycleHref} className="fn-btn2">The cycle in detail →</Link>
          </section>
        )}
        <div className="sx-two">
          {T("Turnover trend", ["receivableTurnover", "debtorsTurnover", "creditorsTurnover"])}
          {table(["receivableTurnover", "debtorsTurnover", "creditorsTurnover"], "turnover")}
        </div>
      </>
    );
  }

  if (tab === "profitability") {
    return (
      <>
        <div className="fq-grid4">{card("grossMargin")}{card("netMargin")}{card("roa")}{card("roe")}</div>
        <div className="sx-two">
          <ProfitWalk c={c} p={p} currency={currency} file={file("profit-and-loss")} />
          {T("Margins and returns", ["grossMargin", "operatingMargin", "netMargin", "roa", "roe", "roi"])}
        </div>
        {table(["grossMargin", "operatingMargin", "netMargin", "roa", "roe", "roi"], "profitability")}
      </>
    );
  }

  const gear: RatioKey[] = ["debtToEquity", "debtToAssets", "liabilitiesToEquity", "financialLeverage"];
  const ic = c.ratios.interestCover;
  return (
    <>
      <section className="sx-card">
        <div className="sx-cardhead"><div><h2>How geared the business is</h2><p>Lower is safer · the light band is the healthy range · pick one for its trend</p></div></div>
        <div className="fq-risks">{gear.map((k) => <Gear key={k} k={k} c={c} on={sel === k} pick={setSel} />)}</div>
        <p className="fq-read">{c.interest === 0
          ? "No finance costs in this period, so interest cover does not apply."
          : <>Operating profit covers the interest <b>{fmt("x", ic)}</b> · <Word h={health("interestCover", ic, c.days)} /> · <Delta now={ic} before={p.ratios.interestCover} kind="x" /></>}</p>
      </section>
      <div className="sx-two">
        {T("Leverage and coverage trend", ["liabilitiesToEquity", "debtToEquity", "debtToAssets", "financialLeverage", "interestCover", "operatingLeverage"])}
        <FiguresTable title="Key figures" sub={`At ${asOf} and for the period · amounts in ${currency}`} file={file("key-figures")} rows={[
          ["Total assets", c.totalAssets, p.totalAssets],
          ["Total liabilities", c.totalLiabilities, p.totalLiabilities, undefined, true],
          ["of which debt (loans under 23)", c.debt, p.debt, undefined, true],
          ["Operating profit", c.operatingProfit, p.operatingProfit],
          ["Interest expense", c.interest, p.interest, undefined, true],
          ["Total equity", c.equity, p.equity, "total"],
        ]} />
      </div>
      {table(["debtToEquity", "debtToAssets", "liabilitiesToEquity", "interestCover", "financialLeverage", "operatingLeverage"], "risk")}
    </>
  );
}
