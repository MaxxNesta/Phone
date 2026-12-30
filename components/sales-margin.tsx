"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Search, Download } from "lucide-react";
import { downloadCsv } from "@/components/export-csv";
import { useSuggest } from "@/components/search-suggest";
import { useTranslations } from "next-intl";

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
const pct = (r: SmRow) => (r.cost === null || r.revenue <= 0 ? null : ((r.revenue - r.cost) / r.revenue) * 100);
const band = (m: number | null) => (m === null ? "" : m < 2 ? "thin" : m >= 5 ? "good" : "ok");
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const TOP = 8;

export function SalesMarginView({ rows, waiting, by, label, seeCost, tabs, more, months, devices, file }: {
  rows: SmRow[]; /** Invoiced, not delivered yet: in no figure here. */ waiting: number; by: string; label: string; seeCost: boolean; tabs: Tab[]; more: Tab[];
  months: { month: string; revenue: number }[]; devices: { units: number; revenue: number; cost: number | null }; file: string;
}) {
  const tx = useTranslations("salesMargin");
  const lc = label.toLowerCase();
  const [sort, setSort] = useState<"revenue" | "profit" | "margin">("revenue");
  const [all, setAll] = useState(false);
  const [q, setQ] = useState("");
  const listOnly = by === "imei" || by === "variant" || by === "colour" || by === "day";
  const tot = useMemo(() => rows.reduce((a, r) => ({ units: a.units + r.units, revenue: a.revenue + r.revenue, cost: a.cost + (r.cost ?? 0) }), { units: 0, revenue: 0, cost: 0 }), [rows]);
  const totGp = seeCost ? tot.revenue - tot.cost : null;
  const margin = seeCost && tot.revenue > 0 ? (totGp! / tot.revenue) * 100 : null;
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
          <small>{tx("revenue")}</small><b>{short(tot.revenue)}<i>MMK</i></b>
          {waiting > 0 && <span>{tx("waiting", { amount: short(waiting) })}</span>}
          {months.length > 1 && (
            <div className="smg-months" aria-label={tx("byMonth")}>
              {months.slice(-12).map((m, i, a) => <span key={m.month} className={i === a.length - 1 ? "now" : undefined} style={{ height: `${Math.max(6, (m.revenue / maxMonth) * 100)}%` }} title={`${MONTH[Number(m.month.slice(5)) - 1]} ${m.month.slice(0, 4)}: ${money(m.revenue)}`}><em>{MONTH[Number(m.month.slice(5)) - 1]}</em></span>)}
            </div>
          )}
        </div>
        {seeCost && <div className="smg-fig"><small>{tx("grossProfit")}</small><b>{short(totGp ?? 0)}<i>MMK</i></b><span>{tx("afterCost")}</span></div>}
        {seeCost && <div className="smg-fig"><small>{tx("margin")}</small><b>{margin === null ? "—" : margin.toFixed(1)}<i>%</i></b>
          <span className="smg-gauge" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(100, (margin ?? 0) * 10))}%` }} /></span><span>{tx("ofEverySale")}</span></div>}
        <div className="smg-fig"><small>{tx("unitsSold")}</small><b>{money(tot.units)}</b><span>{devices.units > 0 && tx("devicesOther", { devices: money(devices.units), other: money(Math.max(0, tot.units - devices.units)) })}</span></div>
      </section>

      <div className={`smg-grid${seeCost ? "" : " one"}`}>
        <section className="smg-card smg-main">
          <div className="smg-tools">
            <nav className="smg-tabs" aria-label={tx("groupBy")}>
              {tabs.map((t) => <Link key={t.key} href={t.href} scroll={false} className={by === t.key ? "on" : ""}>{t.label}</Link>)}
              <details className="ph-pop">
                <summary className={inMore ? "on" : ""}>{inMore?.label ?? tx("more")}</summary>
                <div className="ph-menu">{more.map((t) => <Link key={t.key} href={t.href} scroll={false} className={by === t.key ? "on" : ""}>{t.label}</Link>)}</div>
              </details>
            </nav>
            <div className="smg-tools-r">
              <label className="smg-find"><Search size={15} aria-hidden="true" />
                <input value={q} placeholder={by === "model" || by === "variant" ? tx("findCode", { label: lc }) : tx("find", { label: lc })} aria-label={tx("findLabel", { label: lc })}
                  {...sug.inputProps} onChange={(e) => { setQ(e.target.value); sug.typed(); }} />
                {q && <button type="button" className="smg-x" onClick={() => setQ("")} aria-label={tx("clear")}>×</button>}
                {sug.listbox}
              </label>
              {seeCost && <span className="smg-sort" role="group" aria-label={tx("sort")}><small>{tx("sort")}</small>
                {(["revenue", "profit", "margin"] as const).map((k) => <button key={k} type="button" className={sort === k ? "on" : ""} onClick={() => setSort(k)}>{k === "revenue" ? tx("sortRevenue") : k === "profit" ? tx("sortProfit") : tx("sortMargin")}</button>)}</span>}
              <button type="button" className="smg-export" onClick={exportCsv} disabled={!rows.length}><Download size={15} aria-hidden="true" />{tx("export")}</button>
            </div>
          </div>

          <h2 className="smg-h2">{needle ? tx("matching", { q: q.trim() }) : tx("whereMoney")} <span>{tx("byLabel", { label: lc, n: shown.length })}</span></h2>
          {rows.length === 0 && <p className="smg-note">{tx("nothingSold")}</p>}
          {rows.length > 0 && shown.length === 0 && <p className="smg-note">{tx("noMatch", { label: lc, q: q.trim() })}</p>}
          {listOnly && rows.length > 0 && !needle && <p className="smg-note">{tx("tooMany", { label })}</p>}

          {!listOnly && !showTable && shown.length > 0 && (
            <ol className="smg-rows">
              {top.map((r, i) => { const m = pct(r); return (
                <li key={r.key}>
                  <span className="smg-rank">{i + 1}</span>
                  <span className="smg-name">{r.code && <code>{r.code}</code>}<b>{r.key}</b><small>{r.units < 0 ? tx("cameBack", { n: money(-r.units) }) : tx("sold", { n: money(r.units) })}</small></span>
                  <span className="smg-bar" aria-hidden="true"><i style={{ width: `${Math.max(1, (r.revenue / maxRev) * 100)}%` }} /></span>
                  <span className="smg-num"><b>{short(r.revenue)}</b>{seeCost && <small>{tx("profitAmt", { amount: short(gp(r) ?? 0) })}</small>}</span>
                  {seeCost && <span className={`smg-m ${band(m)}`}>{m === null ? "—" : `${m.toFixed(1)}%`}{band(m) === "thin" && <em>{tx("thin")}</em>}{band(m) === "good" && <em>{tx("good")}</em>}</span>}
                </li>); })}
            </ol>
          )}
          {!listOnly && !showTable && shown.length > TOP && <button type="button" className="smg-all" onClick={() => setAll(true)}>{tx("seeAll", { n: shown.length })} <span>↓</span></button>}

          {showTable && shown.length > 0 && (
            <div className="smg-tablewrap">
              <table className="smg-table">
                <thead><tr><th>{tx("colCode")}</th><th>{label}</th><th className="n">{tx("colUnits")}</th><th className="n">{tx("colRevenue")}</th>
                  {seeCost && <><th className="n">{tx("colCost")}</th><th className="n">{tx("colProfit")}</th><th className="n">{tx("colMargin")}</th></>}</tr></thead>
                <tbody>{shown.map((r) => (
                  <tr key={r.key}><td className="smg-code">{r.code ?? "—"}</td><td className={by === "imei" ? "m" : undefined}>{r.key}</td><td className="n">{money(r.units)}</td><td className="n">{money(r.revenue)}</td>
                    {seeCost && <><td className="n">{money(r.cost ?? 0)}</td><td className="n">{money(gp(r) ?? 0)}</td><td className={`n smg-mt ${band(pct(r))}`}>{pct(r) === null ? "—" : `${pct(r)!.toFixed(1)}%`}</td></>}</tr>))}</tbody>
                {!needle && <tfoot><tr><td /><td>{tx("total")}</td><td className="n">{money(tot.units)}</td><td className="n">{money(tot.revenue)}</td>
                  {seeCost && <><td className="n">{money(tot.cost)}</td><td className="n">{money(totGp ?? 0)}</td><td className="n">{margin === null ? "—" : `${margin.toFixed(1)}%`}</td></>}</tr></tfoot>}
              </table>
              {all && !listOnly && <button type="button" className="smg-all" onClick={() => setAll(false)}>{tx("topOnly", { n: TOP })} <span>↑</span></button>}
            </div>
          )}
        </section>

        {seeCost && rows.length > 0 && (
          <aside className="smg-side">
            {mostProfit && (gp(mostProfit) ?? 0) > 0 && (
              <section className="smg-card smg-ins">
                <small>{tx("mostProfit")}</small><b>{mostProfit.key}</b>
                <p>{tx("mostProfitText", { profit: short(gp(mostProfit)!), sold: short(mostProfit.revenue), pct: totGp ? Math.round((gp(mostProfit)! / totGp) * 100) : 0 })}</p>
              </section>
            )}
            {thin && (
              <section className={`smg-card smg-ins${(pct(thin) ?? 0) < 2 ? " warn" : ""}`}>
                <small>{(pct(thin) ?? 0) < 2 ? tx("thinBig") : tx("lowestBig")}</small><b>{thin.key}</b>
                <p>{tx("thinText", { pct: pct(thin)!.toFixed(1), sold: short(thin.revenue), add: short(thin.revenue * 0.005) })}</p>
              </section>
            )}
            {devices.units > 0 && acc.revenue > 0 && accGp !== null && (
              <section className="smg-card smg-ins">
                <small>{tx("devicesRest")}</small>
                <b>{tx("otherItems", { sales: accRev.toFixed(0), profit: accGp.toFixed(0) })}</b>
                <div className="smg-mix">
                  <span><em>{tx("mixSales")}</em><i><u style={{ width: `${100 - accRev}%` }} /><s style={{ width: `${accRev}%` }} /></i></span>
                  <span><em>{tx("mixProfit")}</em><i><u style={{ width: `${Math.max(0, 100 - accGp)}%` }} /><s style={{ width: `${Math.max(0, Math.min(100, accGp))}%` }} /></i></span>
                </div>
                <p className="smg-key"><u /> {tx("keyDevices")} <s /> {tx("keyRest")}</p>
              </section>
            )}
          </aside>
        )}
      </div>
    </>
  );
}
