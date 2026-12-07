"use client";

import { useState } from "react";
import { money } from "@/lib/format";
import { downloadCsv } from "@/components/export-csv";
import { Delta } from "@/components/financial-ratios";

/*
 * Cash conversion cycle, redesigned 2026-12-07: the cycle as a timeline, like
 * a schedule (stock sits, customers pay, we pay suppliers; the gap is what
 * must be funded), the month-by-month cycle as dots you can switch between
 * DIO, DSO, DPO and the cycle, and the tables with Export. Figures are the
 * ones getCashConversionCycle always read.
 */

type Metrics = {
  from: string; to: string; days: number;
  revenue: number; cogs: number;
  inventory: number; receivable: number; payable: number;
  inventoryOpen: number; inventoryClose: number;
  receivableOpen: number; receivableClose: number;
  payableOpen: number; payableClose: number;
  currentAssets: number; currentLiabilities: number; stockInCurrent: number;
  dio: number | null; dso: number | null; dpo: number | null; ccc: number | null;
  currentRatio: number | null; quickRatio: number | null;
};
type Point = { label: string; ccc: number | null; dio: number | null; dso: number | null; dpo: number | null; revenue: number; cogs: number };
type Span = "ccc" | "dio" | "dso" | "dpo";

const d1 = (v: number | null) => (v === null ? "—" : v.toFixed(1));
const pct = (num: number, den: number) => (Math.abs(den) > 0.0001 ? `${((num / den) * 100).toFixed(1)}%` : "—");
const r2 = (v: number | null) => (v === null ? "—" : v.toFixed(2));
const SPANS: [Span, string, string][] = [["ccc", "Cycle", "#1D1D1F"], ["dio", "Inventory", "#2F6BD9"], ["dso", "Receivable", "#6E97E4"], ["dpo", "Payable", "#E8973B"]];

/** The month-by-month cycle as columns of dots; switch the span, hover a month for all four. */
function Dots({ trend }: { trend: Point[] }) {
  const [on, setOn] = useState<Span>("ccc");
  const [hv, setHv] = useState<number | null>(null);
  const vals = trend.map((t) => t[on]);
  const top = Math.max(...vals.map((v) => Math.abs(v ?? 0)), 1);
  const unit = Math.max(1, Math.ceil(top / 14));
  const colour = SPANS.find(([k]) => k === on)![2];
  const csv = () => downloadCsv("cash-conversion-cycle-by-month", [["To the start of", "Revenue", "Cost of sales", "DIO", "DSO", "DPO", "CCC"],
    ...trend.map((t) => [t.label, t.revenue, t.cogs, d1(t.dio), d1(t.dso), d1(t.dpo), d1(t.ccc)])]);
  const h = hv === null ? null : trend[hv];
  return (
    <section className="sx-card fq-calm">
      <div className="sx-cardhead">
        <div><h2>The cycle, month by month</h2><p>Each month looks back twelve months · one dot is {unit} {unit === 1 ? "day" : "days"} · hover a month</p></div>
        <span className="fq-heads">
          <span className="sx-chips">{SPANS.map(([k, l]) => <button key={k} type="button" className={on === k ? "on" : "off"} onClick={() => setOn(k)}>{l}</button>)}</span>
          <button type="button" className="sx-export" onClick={csv}>Export</button>
        </span>
      </div>
      <div className="fq-dots" onMouseLeave={() => setHv(null)} style={{ gridTemplateColumns: `repeat(${trend.length}, minmax(0, 1fr))` }}>
        {trend.map((t, i) => {
          const v = t[on];
          return (
            <div key={t.label} className={`fq-dcol${hv === i ? " hv" : ""}`} onMouseEnter={() => setHv(i)}>
              <span>{Array.from({ length: v === null ? 0 : Math.min(14, Math.round(Math.abs(v) / unit)) }, (_, k) => (
                <i key={k} style={{ background: v !== null && v < 0 ? "#2E9A5C" : i === trend.length - 1 ? "#2F6BD9" : colour }} />
              ))}</span>
              <small>{t.label}</small><b>{v === null ? "—" : Math.round(v)}</b>
            </div>
          );
        })}
      </div>
      <p className="fq-read">{h ? <><b>{h.label}</b> · inventory {d1(h.dio)} + receivable {d1(h.dso)} − payable {d1(h.dpo)} = <b>{d1(h.ccc)} days</b> · revenue {money(h.revenue)}</>
        : "Green dots are days the suppliers fund: paid before you pay."}</p>
      <details className="fq-more">
        <summary>The months as a table</summary>
        <div className="fq-wrap">
          <table className="pl-table fq-table">
            <thead><tr><th>To the start of</th><th className="r">Revenue</th><th className="r">Cost of sales</th><th className="r">DIO</th><th className="r">DSO</th><th className="r">DPO</th><th className="r">CCC</th></tr></thead>
            <tbody>{trend.map((t) => (
              <tr key={t.label}><td>{t.label}</td><td className="r">{money(t.revenue)}</td><td className="r">{money(t.cogs)}</td><td className="r">{d1(t.dio)}</td><td className="r">{d1(t.dso)}</td><td className="r">{d1(t.dpo)}</td><td className="r"><b>{d1(t.ccc)}</b></td></tr>
            ))}</tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

export function CashCycle({ current: c, previous: p, trend, currency }: {
  current: Metrics; previous: Metrics; trend: Point[]; currency: string;
}) {
  const [hv, setHv] = useState<number | null>(null);
  const rows = [
    { key: "dio", label: "Days inventory", sub: "Goods sit on the shelf", formula: "Avg inventory ÷ cost of sales × days",
      now: c.dio, before: p.dio, lower: true, open: c.inventoryOpen, close: c.inventoryClose, balance: c.inventory, base: c.cogs, baseLabel: "Cost of sales" },
    { key: "dso", label: "Days receivable", sub: "Customers take to pay", formula: "Avg receivable ÷ revenue × days",
      now: c.dso, before: p.dso, lower: true, open: c.receivableOpen, close: c.receivableClose, balance: c.receivable, base: c.revenue, baseLabel: "Revenue" },
    { key: "dpo", label: "Days payable", sub: "We take to pay suppliers", formula: "Avg payable ÷ cost of sales × days",
      now: c.dpo, before: p.dpo, lower: false, open: c.payableOpen, close: c.payableClose, balance: c.payable, base: c.cogs, baseLabel: "Cost of sales" },
  ];
  const figures: { label: string; now: string; before: string; strong?: boolean }[] = [
    { label: "Days in period", now: String(c.days), before: String(p.days) },
    { label: "Revenue", now: money(c.revenue), before: money(p.revenue) },
    { label: "Cost of sales", now: money(c.cogs), before: money(p.cogs) },
    { label: "Gross profit", now: money(c.revenue - c.cogs), before: money(p.revenue - p.cogs), strong: true },
    { label: "Gross margin", now: pct(c.revenue - c.cogs, c.revenue), before: pct(p.revenue - p.cogs, p.revenue) },
    { label: "Current assets", now: money(c.currentAssets), before: money(p.currentAssets) },
    { label: "Current liabilities", now: money(c.currentLiabilities), before: money(p.currentLiabilities) },
    { label: "Inventory in current assets", now: money(c.stockInCurrent), before: money(p.stockInCurrent) },
    { label: "Working capital", now: money(c.currentAssets - c.currentLiabilities), before: money(p.currentAssets - p.currentLiabilities), strong: true },
    { label: "Current ratio", now: r2(c.currentRatio), before: r2(p.currentRatio) },
    { label: "Quick ratio", now: r2(c.quickRatio), before: r2(p.quickRatio) },
  ];
  const suspicious = (c.dso !== null && c.dso > 120) || (c.dpo !== null && c.dpo > 120) || (c.dio !== null && c.dio > 180);

  const dio = c.dio ?? 0, dso = c.dso ?? 0, dpo = c.dpo ?? 0, ccc = c.ccc ?? 0;
  const span = Math.max(dio + dso, dpo, 1) * 1.12;
  const x = (d: number) => (d / span) * 100;
  const step = [1, 2, 5, 10, 15, 30, 60, 90, 120, 180, 365].find((s) => span / s <= 8) ?? 365;
  const bars: [string, string, number, number, string][] = [
    ["Goods sit on the shelf", "Days inventory (DIO)", 0, dio, "#2F6BD9"],
    ["Customers take to pay", "Days receivable (DSO)", dio, dio + dso, "#6E97E4"],
    ["We take to pay suppliers", "Days payable (DPO)", 0, dpo, "#E8973B"],
  ];
  const read = hv === null ? null : hv < 3 ? rows[hv] : null;
  const csvMetrics = () => downloadCsv("cash-conversion-cycle", [
    ["Metric", "Formula", "Days", "Previous", "Opening", "Closing", "Average", "Divided by", "Divided by (what)"],
    ...rows.map((r) => [r.label, r.formula, d1(r.now), d1(r.before), r.open, r.close, r.balance, r.base, r.baseLabel]),
    ["Cash conversion cycle", "DIO + DSO − DPO", d1(c.ccc), d1(p.ccc), "", "", "", "", ""],
  ]);
  const csvFigures = () => downloadCsv("cash-conversion-cycle-figures", [["Figure", "This period", "Previous"], ...figures.map((f) => [f.label, f.now, f.before])]);

  return (
    <>
      <section className="fn">
        <div className="fn-body fq-cycle">
          <div className="fn-left">
            <span className="fn-k">CASH CONVERSION CYCLE</span>
            {c.ccc === null ? <p className="fn-sub">No revenue or cost of sales in this period, so there is no cycle to work out.</p> : <>
              <b className="fn-big">{d1(c.ccc)}<small> days</small></b>
              {p.ccc !== null && <span className="fn-pill">{c.ccc <= p.ccc ? "↓" : "↑"} {Math.abs(c.ccc - p.ccc).toFixed(1)} days <em>vs the period before</em></span>}
              <p className="fn-sub">{c.ccc > 0 ? `Money is out of the till for ${d1(c.ccc)} days between paying for stock and being paid for it: funded from working capital.` : `Suppliers fund the cycle: you are paid ${d1(-c.ccc)} days before you pay them.`}</p>
            </>}
          </div>
          {c.ccc !== null && (
            <div className="fq-tl" onMouseLeave={() => setHv(null)}>
              <div className="fq-tlaxis">{Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => i * step).map((d) => <span key={d} style={{ left: `${x(d)}%` }}>{d}d</span>)}</div>
              {bars.map(([l, s, a, b, col], i) => (
                <div key={l} className={`fq-tlrow${hv === i ? " hv" : ""}`} onMouseEnter={() => setHv(i)}>
                  <span className="fq-tll"><b>{l}</b><small>{s}</small></span>
                  <span className="fq-tltrack"><i style={{ left: `${x(a)}%`, width: `${x(b - a)}%`, background: col }}><em>{(b - a).toFixed(1)} days</em></i></span>
                </div>
              ))}
              <div className={`fq-tlrow${hv === 3 ? " hv" : ""}`} onMouseEnter={() => setHv(3)}>
                <span className="fq-tll"><b>{ccc >= 0 ? "Cash is tied up" : "Suppliers fund it"}</b><small>The cycle = DIO + DSO − DPO</small></span>
                <span className="fq-tltrack"><i className={ccc >= 0 ? "gap" : "fund"} style={{ left: `${x(Math.min(dpo, dio + dso))}%`, width: `${x(Math.abs(ccc))}%` }}><em>{Math.abs(ccc).toFixed(1)} days</em></i></span>
              </div>
              <p className="fq-read">{read ? <><b>{read.label}</b> {d1(read.now)} days = average {money(read.balance)} ÷ {read.baseLabel.toLowerCase()} {money(read.base)} × {c.days} days · <Delta now={read.now} before={read.before} kind="days" lowerIsBetter={read.lower} /></>
                : hv === 3 ? <>{d1(dio)} + {d1(dso)} − {d1(dpo)} = <b>{d1(c.ccc)} days</b> · <Delta now={c.ccc} before={p.ccc} kind="days" lowerIsBetter /></>
                : "Hover a bar for how it is worked out."}</p>
            </div>
          )}
        </div>
      </section>

      {suspicious && <p className="fq-read caution"><b>These spans look long.</b> Usually open invoices or bills on a young ledger — see the balances below.</p>}

      <section className="sx-card">
        <div className="sx-cardhead"><div><h2>Key metrics</h2><p>{c.days} days · amounts in {currency}</p></div><button type="button" className="sx-export" onClick={csvMetrics}>Export</button></div>
        <div className="fq-wrap">
          <table className="pl-table fq-table fq-wide">
            <thead><tr><th>Metric</th><th className="r">Days</th><th className="r">Before</th><th className="r">Change</th><th className="r">Opening</th><th className="r">Closing</th><th className="r">Average</th><th className="r">Divided by</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td><b>{r.label}</b><small>{r.formula}</small></td>
                  <td className="r"><b>{d1(r.now)}</b></td>
                  <td className="r fq-mute">{d1(r.before)}</td>
                  <td className="r"><Delta now={r.now} before={r.before} kind="days" lowerIsBetter={r.lower} /></td>
                  <td className="r">{money(r.open)}</td>
                  <td className="r">{money(r.close)}</td>
                  <td className="r"><b>{money(r.balance)}</b></td>
                  <td className="r">{money(r.base)}<small>{r.baseLabel}</small></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr><td>Cash conversion cycle{c.ccc === null ? "" : ` — ${d1(c.dio)} + ${d1(c.dso)} − ${d1(c.dpo)}`}</td><td className="r">{d1(c.ccc)}</td><td className="r">{d1(p.ccc)}</td><td className="r"><Delta now={c.ccc} before={p.ccc} kind="days" lowerIsBetter /></td><td colSpan={4} /></tr></tfoot>
          </table>
        </div>
      </section>

      <div className="sx-two">
        <Dots trend={trend} />
        <section className="sx-card">
          <div className="sx-cardhead"><div><h2>Figures behind it</h2><p>This period beside the one before</p></div><button type="button" className="sx-export" onClick={csvFigures}>Export</button></div>
          <div className="fq-wrap">
            <table className="pl-table fq-table">
              <thead><tr><th>Figure</th><th className="r">This period</th><th className="r">Before</th></tr></thead>
              <tbody>{figures.map((f) => (
                <tr key={f.label} className={f.strong ? "fq-subt" : undefined}><td>{f.strong ? <b>{f.label}</b> : f.label}</td><td className="r">{f.strong ? <b>{f.now}</b> : f.now}</td><td className="r fq-mute">{f.before}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}
