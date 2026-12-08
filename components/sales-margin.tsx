"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Search, Download } from "lucide-react";
import { downloadCsv } from "@/components/export-csv";
import { useSuggest } from "@/components/search-suggest";

/**
 * Reports → Sales & margin (redesigned 2026-12-08). The page reads the
 * figures; this draws them: the summary band, the groupings, the top eight
 * as roomy rows, the full table, the insights, search with suggestions and
 * export. Cost, profit and margin are null for a role without cost access
 * (stripCost on the server), and everything about them stays hidden.
 */

export type SmRow = { key: string; code: string | null; units: number; revenue: number; cost: number | null };
type Tab = { key: string; label: string; href: string };

const money = (v: number) => Math.round(v).toLocaleString("en-US");
const short = (v: number) => {
  const a = Math.abs(v), s = v < 0 ? "−" : "";
  return s + (a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M` : a >= 1e3 ? `${Math.round(a / 1e3)}K` : String(Math.round(a)));
};
const gp = (r: SmRow) => (r.cost === null ? null : r.revenue - r.cost);
const pct = (r: SmRow) => (r.cost === null || !r.revenue ? null : ((r.revenue - r.cost) / r.revenue) * 100);
const band = (m: number | null) => (m === null ? "" : m < 2 ? "thin" : m >= 5 ? "good" : "ok");
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const TOP = 8;

export function SalesMarginView({ rows, by, label, seeCost, tabs, more, months, devices, file }: {
  rows: SmRow[]; by: string; label: string; seeCost: boolean; tabs: Tab[]; more: Tab[];
  months: { month: string; revenue: number }[]; devices: { units: number; revenue: number; cost: number | null }; file: string;
}) {
  const [sort, setSort] = useState<"revenue" | "profit" | "margin">("revenue");
  const [all, setAll] = useState(false);
  const [q, setQ] = useState("");
  const listOnly = by === "imei" || by === "variant" || by === "colour" || by === "day";
  const tot = useMemo(() => rows.reduce((a, r) => ({ units: a.units + r.units, revenue: a.revenue + r.revenue, cost: a.cost + (r.cost ?? 0) }), { units: 0, revenue: 0, cost: 0 }), [rows]);
  const totGp = seeCost ? tot.revenue - tot.cost : null;
  const margin = seeCost && tot.revenue ? (totGp! / tot.revenue) * 100 : null;
  const sorted = useMemo(() => {
    const k = (r: SmRow) => (sort === "revenue" ? r.revenue : sort === "profit" ? gp(r) ?? 0 : pct(r) ?? -1e9);
    return [...rows].sort((a, b) => k(b) - k(a));
  }, [rows, sort]);
  const needle = q.trim().toLowerCase();
  const shown = needle ? sorted.filter((r) => `${r.code ?? ""} ${r.key}`.toLowerCase().includes(needle)) : sorted;
  const items = useMemo(() => rows.map((r) => ({ c: r.code ?? "", n: r.key })), [rows]);
  const sug = useSuggest(q, items, (x) => setQ(x.c || x.n));
  const maxRev = Math.max(1, ...shown.map((r) => r.revenue));
  const top = shown.slice(0, TOP);
  const showTable = all || listOnly || (needle !== "" && shown.length > TOP);

  // Insights, in plain words.
  const mostProfit = seeCost ? [...rows].sort((a, b) => (gp(b) ?? 0) - (gp(a) ?? 0))[0] : undefined;
  const big = rows.filter((r) => r.revenue >= tot.revenue * 0.1 && pct(r) !== null);
  const thin = seeCost ? [...big].sort((a, b) => (pct(a) ?? 0) - (pct(b) ?? 0))[0] : undefined;
  const acc = { revenue: tot.revenue - devices.revenue, profit: seeCost && devices.cost !== null ? (tot.revenue - tot.cost) - (devices.revenue - devices.cost) : null };
  const accRev = tot.revenue ? (acc.revenue / tot.revenue) * 100 : 0;
  const accGp = acc.profit !== null && totGp ? (acc.profit / totGp) * 100 : null;
  const maxMonth = Math.max(1, ...months.map((m) => m.revenue));

  const exportCsv = () => downloadCsv(file, [
    ["Code", label, "Units", "Revenue", ...(seeCost ? ["Cost of sales", "Gross profit", "Margin %"] : [])],
    ...sorted.map((r) => [r.code ?? "", r.key, r.units, Math.round(r.revenue * 100) / 100,
      ...(seeCost ? [Math.round((r.cost ?? 0) * 100) / 100, Math.round((gp(r) ?? 0) * 100) / 100, pct(r) === null ? "" : (pct(r)!).toFixed(1)] : [])]),
    ["", "Total", tot.units, Math.round(tot.revenue * 100) / 100, ...(seeCost ? [Math.round(tot.cost * 100) / 100, Math.round((totGp ?? 0) * 100) / 100, margin === null ? "" : margin.toFixed(1)] : [])],
  ]);
  const inMore = more.find((m) => m.key === by);

  return (
    <>
      <section className="smg-band">
        <div className="smg-fig lead">
          <small>Revenue</small><b>{short(tot.revenue)}<i>MMK</i></b>
          {months.length > 1 && (
            <div className="smg-months" aria-label="Revenue by month">
              {months.slice(-12).map((m, i, a) => <span key={m.month} className={i === a.length - 1 ? "now" : undefined} style={{ height: `${Math.max(6, (m.revenue / maxMonth) * 100)}%` }} title={`${MONTH[Number(m.month.slice(5)) - 1]} ${m.month.slice(0, 4)}: ${money(m.revenue)}`}><em>{MONTH[Number(m.month.slice(5)) - 1]}</em></span>)}
            </div>
          )}
        </div>
        {seeCost && <div className="smg-fig"><small>Gross profit</small><b>{short(totGp ?? 0)}<i>MMK</i></b><span>after the cost of what was sold</span></div>}
        {seeCost && <div className="smg-fig"><small>Margin</small><b>{margin === null ? "—" : margin.toFixed(1)}<i>%</i></b>
          <span className="smg-gauge" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(100, (margin ?? 0) * 10))}%` }} /></span><span>of every sale is profit</span></div>}
        <div className="smg-fig"><small>Units sold</small><b>{money(tot.units)}</b><span>{money(devices.units)} devices · {money(Math.max(0, tot.units - devices.units))} other</span></div>
      </section>

      <div className={`smg-grid${seeCost ? "" : " one"}`}>
        <section className="smg-card smg-main">
          <div className="smg-tools">
            <nav className="smg-tabs" aria-label="Group by">
              {tabs.map((t) => <Link key={t.key} href={t.href} scroll={false} className={by === t.key ? "on" : undefined}>{t.label}</Link>)}
              <details className="ph-pop">
                <summary className={inMore ? "on" : undefined}>{inMore?.label ?? "More"}</summary>
                <div className="ph-menu">{more.map((t) => <Link key={t.key} href={t.href} scroll={false} className={by === t.key ? "on" : undefined}>{t.label}</Link>)}</div>
              </details>
            </nav>
            <div className="smg-tools-r">
              <label className="smg-find"><Search size={15} aria-hidden="true" />
                <input value={q} placeholder={`Find ${by === "model" || by === "variant" ? "a code or " : ""}${label.toLowerCase()}…`} aria-label={`Find a ${label.toLowerCase()}`}
                  {...sug.inputProps} onChange={(e) => { setQ(e.target.value); sug.typed(); }} />
                {q && <button type="button" className="smg-x" onClick={() => setQ("")} aria-label="Clear">×</button>}
                {sug.listbox}
              </label>
              {seeCost && <span className="smg-sort" role="group" aria-label="Sort"><small>Sort</small>
                {(["revenue", "profit", "margin"] as const).map((k) => <button key={k} type="button" className={sort === k ? "on" : undefined} onClick={() => setSort(k)}>{k[0].toUpperCase() + k.slice(1)}</button>)}</span>}
              <button type="button" className="smg-export" onClick={exportCsv} disabled={!rows.length}><Download size={15} aria-hidden="true" />Export</button>
            </div>
          </div>

          <h2 className="smg-h2">{needle ? `Matching “${q.trim()}”` : "Where the money comes from"} <span>by {label.toLowerCase()} · {shown.length}</span></h2>
          {rows.length === 0 && <p className="smg-note">Nothing was sold in this period.</p>}
          {rows.length > 0 && shown.length === 0 && <p className="smg-note">No {label.toLowerCase()} matches “{q.trim()}”.</p>}
          {listOnly && rows.length > 0 && !needle && <p className="smg-note">{label} has too many lines to picture well — here is the full list.</p>}

          {!listOnly && !showTable && shown.length > 0 && (
            <ol className="smg-rows">
              {top.map((r, i) => { const m = pct(r); return (
                <li key={r.key}>
                  <span className="smg-rank">{i + 1}</span>
                  <span className="smg-name">{r.code && <code>{r.code}</code>}<b>{r.key}</b><small>{money(r.units)} sold</small></span>
                  <span className="smg-bar" aria-hidden="true"><i style={{ width: `${Math.max(1, (r.revenue / maxRev) * 100)}%` }} /></span>
                  <span className="smg-num"><b>{short(r.revenue)}</b>{seeCost && <small>profit {short(gp(r) ?? 0)}</small>}</span>
                  {seeCost && <span className={`smg-m ${band(m)}`}>{m === null ? "—" : `${m.toFixed(1)}%`}{band(m) === "thin" && <em>Thin</em>}{band(m) === "good" && <em>Good</em>}</span>}
                </li>); })}
            </ol>
          )}
          {!listOnly && !showTable && shown.length > TOP && <button type="button" className="smg-all" onClick={() => setAll(true)}>See all {shown.length} <span>↓</span></button>}

          {showTable && shown.length > 0 && (
            <div className="smg-tablewrap">
              <table className="smg-table">
                <thead><tr><th>Code</th><th>{label}</th><th className="n">Units</th><th className="n">Revenue</th>
                  {seeCost && <><th className="n">Cost of sales</th><th className="n">Gross profit</th><th className="n">Margin</th></>}</tr></thead>
                <tbody>{shown.map((r) => (
                  <tr key={r.key}><td className="smg-code">{r.code ?? "—"}</td><td className={by === "imei" ? "m" : undefined}>{r.key}</td><td className="n">{money(r.units)}</td><td className="n">{money(r.revenue)}</td>
                    {seeCost && <><td className="n">{money(r.cost ?? 0)}</td><td className="n">{money(gp(r) ?? 0)}</td><td className={`n smg-mt ${band(pct(r))}`}>{pct(r) === null ? "—" : `${pct(r)!.toFixed(1)}%`}</td></>}</tr>))}</tbody>
                {!needle && <tfoot><tr><td /><td>Total</td><td className="n">{money(tot.units)}</td><td className="n">{money(tot.revenue)}</td>
                  {seeCost && <><td className="n">{money(tot.cost)}</td><td className="n">{money(totGp ?? 0)}</td><td className="n">{margin === null ? "—" : `${margin.toFixed(1)}%`}</td></>}</tr></tfoot>}
              </table>
              {all && !listOnly && <button type="button" className="smg-all" onClick={() => setAll(false)}>Show the top {TOP} only <span>↑</span></button>}
            </div>
          )}
        </section>

        {seeCost && rows.length > 0 && (
          <aside className="smg-side">
            {mostProfit && (gp(mostProfit) ?? 0) > 0 && (
              <section className="smg-card smg-ins">
                <small>Most profit</small><b>{mostProfit.key}</b>
                <p>{short(gp(mostProfit)!)} profit on {short(mostProfit.revenue)} sold — {totGp ? Math.round((gp(mostProfit)! / totGp) * 100) : 0}% of all profit in the period.</p>
              </section>
            )}
            {thin && (
              <section className={`smg-card smg-ins${(pct(thin) ?? 0) < 2 ? " warn" : ""}`}>
                <small>{(pct(thin) ?? 0) < 2 ? "Thin margin on big sales" : "Lowest margin among the big ones"}</small><b>{thin.key}</b>
                <p>{pct(thin)!.toFixed(1)}% on {short(thin.revenue)}. Half a point more here would add {short(thin.revenue * 0.005)}.</p>
              </section>
            )}
            {acc.revenue > 0 && accGp !== null && (
              <section className="smg-card smg-ins">
                <small>Devices and the rest</small>
                <b>Other items: {accRev.toFixed(0)}% of sales, {accGp.toFixed(0)}% of profit</b>
                <div className="smg-mix">
                  <span><em>Sales</em><i><u style={{ width: `${100 - accRev}%` }} /><s style={{ width: `${accRev}%` }} /></i></span>
                  <span><em>Profit</em><i><u style={{ width: `${Math.max(0, 100 - accGp)}%` }} /><s style={{ width: `${Math.max(0, Math.min(100, accGp))}%` }} /></i></span>
                </div>
                <p className="smg-key"><u /> Devices (by IMEI or serial) <s /> Accessories and the rest</p>
              </section>
            )}
          </aside>
        )}
      </div>
    </>
  );
}
