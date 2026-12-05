"use client";

import { Fragment, useMemo, useState } from "react";
import { ChevronRight, Download } from "lucide-react";
import Link from "next/link";
import { money, shortDate } from "@/lib/format";
import { partnerLedgerLines } from "@/lib/ledger-lines";
import type { LedgerRow } from "@/lib/partner-ledger";
import { PartnerPick } from "@/components/partner-pick";
import type { Side, SummaryRow } from "@/lib/partner-ledger";
import { AutoSubmit } from "./auto-submit";
import { exportSummary, periodText } from "./ledger-workbook";

type Sum = Omit<SummaryRow, "partnerId" | "code" | "name" | "township">;
type Key = keyof Sum;
const KEYS = ["opening", "sale", "returned", "discount", "payment", "other", "prepaid", "balance"] as const;
const add = (rows: Sum[]): Sum => Object.fromEntries(KEYS.map((k) => [k, rows.reduce((t, r) => t + r[k], 0)])) as Sum;
type SortKey = "most" | "least" | "name";
const SORT: Record<SortKey, string> = { most: "Largest balance", least: "Smallest balance", name: "Name A–Z" };
const HUE = ["#DCD7FA", "#F8D9C2", "#CDE7D8", "#F6DCE4", "#D6E2F4"];
/** Dots in each column's grid: seven across, ten down. */
const CELLS = 70;
const short = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};
const initials = (name: string) => name.replace(/\(.*?\)/g, " ").split(/\s+/).filter((w) => /\p{L}|\d/u.test(w[0] ?? "")).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "·";

/**
 * The Outstanding Summary (redesigned 2026-12-05, after the owner's
 * references): the ledgers' filter strip with Export at its end; a band with
 * each column's grand total as a grid of dots on one scale (the largest
 * column fills its grid, the rest in proportion, worked out from these rows
 * on every load) beside the balance on a cobalt card with pills by township
 * (or, for suppliers, by supplier); then the ledgers' table style: a line a
 * partner, customers under their township with its totals, the whole at the
 * foot. Column names, figures, filters and Export are as before; Other
 * still shows only when something sits in it.
 */
export function OutstandingSummaryView({ side, rows, townships, branches = [], partners = [], sp, base }: {
  side: Side; rows: SummaryRow[];
  townships?: string[];
  branches?: { id: string; code: string; name: string }[];
  partners?: { id: string; code: string; name: string }[];
  sp: { township?: string; partner?: string; from?: string; to?: string; branch?: string; voided?: string };
  base: string;
}) {
  const cust = side === "CUSTOMER";
  const noun = (n: number) => (cust ? (n === 1 ? "customer" : "customers") : (n === 1 ? "supplier" : "suppliers"));
  const showOther = rows.some((r) => Math.abs(r.other) >= 0.005);
  const cols: [Key, string][] = [
    ["opening", "Opening"], ["sale", cust ? "Sale" : "Purchase"], ["returned", "Return"], ["discount", "Disc + FOC"],
    ["payment", "Payment"], ...(showOther ? [["other", "Other"] as [Key, string]] : []),
    ["prepaid", "Prepaid"], ["balance", "Balance"],
  ];
  const [group, setGroup] = useState<"town" | "flat">(cust ? "town" : "flat");
  const [sort, setSort] = useState<SortKey>("most");
  const [shut, setShut] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const groups = useMemo(() => {
    const cmp = sort === "most" ? (a: SummaryRow, b: SummaryRow) => b.balance - a.balance
      : sort === "least" ? (a: SummaryRow, b: SummaryRow) => a.balance - b.balance
      : (a: SummaryRow, b: SummaryRow) => a.name.localeCompare(b.name);
    if (!cust || group === "flat") return [{ township: null as string | null, rows: [...rows].sort(cmp) }];
    const towns = [...new Set(rows.map((r) => r.township ?? ""))].map((t) => ({ township: t as string | null, rows: rows.filter((r) => (r.township ?? "") === t).sort(cmp) }));
    const tb = (x: { rows: SummaryRow[] }) => add(x.rows).balance;
    return towns.sort(sort === "least" ? (a, b) => tb(a) - tb(b)
      : sort === "name" ? (a, b) => (a.township || "~").localeCompare(b.township || "~")
      : (a, b) => tb(b) - tb(a));
  }, [rows, cust, group, sort]);
  const all = add(rows);
  const top = Math.max(1, ...rows.map((r) => r.balance));

  // The grids: one scale for all of them, so they compare.
  const dotCols = cols.filter(([k]) => k !== "balance");
  const scale = Math.max(1, ...dotCols.map(([k]) => Math.abs(all[k]))) / CELLS;
  // The cobalt card's pills: the balance by township (by supplier for suppliers), largest first.
  const pills = (cust
    ? [...new Set(rows.map((r) => r.township ?? ""))].map((t) => ({ name: t || "No township", v: add(rows.filter((r) => (r.township ?? "") === t)).balance }))
    : rows.map((r) => ({ name: r.name, v: r.balance })))
    .filter((p) => p.v > 0.005).sort((a, b) => b.v - a.v).slice(0, 5);
  const pmax = Math.max(1, ...pills.map((p) => p.v));

  const cells = (s: Sum, total = false) => cols.map(([k]) => (
    <td key={k} className={[
      "r",
      !total && Math.abs(s[k]) < 0.005 && "os2-zero",
      k === "balance" && "pl-strong",
      k === "prepaid" && s.prepaid > 0.005 && "os2-pre",
      s[k] < -0.005 && "neg",
    ].filter(Boolean).join(" ")}>
      {money(s[k])}
      {!total && k === "balance" && <span className="os2-bar"><i style={{ width: `${Math.max(2, (Math.max(0, s.balance) / top) * 100)}%` }} /></span>}
    </td>
  ));
  // Each group's first serial number, so folding one does not renumber the rest.
  // A row opens into that partner's ledger lines for the same period (2026-12-05),
  // read when first opened and kept while the page is up.
  const [openRows, setOpenRows] = useState<Set<string>>(new Set());
  const [lines, setLines] = useState<Record<string, { opening: number; rows: LedgerRow[]; closing: number } | "loading" | "error">>({});
  const toggleRow = (id: string) => {
    setOpenRows((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    if (lines[id] && lines[id] !== "error") return;
    setLines((m) => ({ ...m, [id]: "loading" }));
    partnerLedgerLines(side, id, { from: sp.from, to: sp.to, branch: sp.branch, voided: sp.voided === "1" })
      .then((g) => setLines((m) => ({ ...m, [id]: g ?? "error" })))
      .catch(() => setLines((m) => ({ ...m, [id]: "error" })));
  };
  const neg = (n: number) => (n < 0 ? "neg" : "");
  const span = 3 + cols.length;
  const firstSr = groups.map((_, i) => 1 + groups.slice(0, i).reduce((t, g) => t + g.rows.length, 0));

  return (
    <>
      <form className="pl-strip-bar" action={base}>
        <AutoSubmit />
        {branches.length > 1 && (
          <label className="pl-seg">
            <small>Branch</small>
            <select name="branch" defaultValue={sp.branch ?? ""}>
              <option value="">All branches</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
        )}
        <div className="pl-seg grow">
          <small>{cust ? "Customers" : "Suppliers"}</small>
          <PartnerPick name="partner" value={sp.partner ?? ""} partners={partners}
            allLabel={cust ? "All customers" : "All suppliers"} label={cust ? "Customers" : "Suppliers"} />
        </div>
        {cust && townships && (
          <label className="pl-seg">
            <small>Township</small>
            <select name="township" defaultValue={sp.township ?? ""}>
              <option value="">All townships</option>
              {townships.map((t) => <option key={t} value={t}>{t}</option>)}
              <option value="-">No township</option>
            </select>
          </label>
        )}
        <div className="pl-seg pl-range">
          <small>Period</small>
          <span>
            <input name="from" type="date" aria-label="From" defaultValue={sp.from ?? ""} />
            <em aria-hidden="true">→</em>
            <input name="to" type="date" aria-label="To" defaultValue={sp.to ?? ""} />
          </span>
        </div>
        <label className="pl-seg pl-tog" title="A voided document and its void cancel out; off, both are left out (balances do not change)">
          <input type="checkbox" name="voided" value="1" defaultChecked={sp.voided === "1"} />
          <span className="pl-track" aria-hidden="true" />Show voided
        </label>
        <span className="pl-seg pl-exp">
          <button type="button" className="pl-export" disabled={busy || rows.length === 0}
            onClick={async () => { setBusy(true); try { await exportSummary(side, rows, periodText(sp.from, sp.to), showOther); } finally { setBusy(false); } }}>
            <Download size={15} aria-hidden="true" /> {busy ? "Exporting…" : "Export"}
          </button>
        </span>
      </form>

      {rows.length === 0 ? (
        <div className="card"><div className="empty">Nothing in this period.</div></div>
      ) : (
        <>
          <section className="os2-band" aria-label="Grand total">
            <div className="os2-dots">
              <div className="os2-dots-head">
                <div><b>Grand total</b><small>{rows.length.toLocaleString("en-US")} {noun(rows.length)} · each dot is about {short(scale)}</small></div>
                <span className="os2-legend">{dotCols.map(([k, l]) => <span key={k}><i className={`d-${k}`} />{l}</span>)}</span>
              </div>
              <div className="os2-grids" style={{ gridTemplateColumns: `repeat(${dotCols.length}, minmax(0, 1fr))` }}>
                {dotCols.map(([k, l]) => {
                  // Anything above zero shows at least one dot, so a small total is not read as none.
                  const on = Math.abs(all[k]) < 0.5 ? 0 : Math.max(1, Math.round(Math.abs(all[k]) / scale));
                  return (
                    <div key={k} className="os2-grid">
                      <div className="os2-matrix" aria-hidden="true">
                        {Array.from({ length: CELLS }, (_, i) => <i key={i} className={CELLS - i <= Math.min(on, CELLS) ? `d-${k}` : undefined} />)}
                      </div>
                      <b className={all[k] < -0.005 ? "neg" : undefined}>{money(all[k])}</b>
                      <small>{l}</small>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="pl-dark os2-dark">
              <span className="pl-dark-k">Balance</span>
              <span className="pl-bignum">{money(all.balance)}<small>MMK</small></span>
              <span className="pl-dark-s">The same as the {cust ? "customer" : "supplier"} ledger</span>
              {pills.length > 0 && (
                <>
                  <div className="os2-pills" aria-label={`Balance by ${cust ? "township" : "supplier"}`}>
                    {pills.map((p, i) => (
                      <span key={p.name} className={i === 0 ? "hi" : undefined} title={`${p.name}: ${money(p.v)}`}>
                        <i style={{ height: `${Math.max(12, (p.v / pmax) * 100)}%` }} /><small>{p.name}</small>
                      </span>
                    ))}
                  </div>
                  <span className="pl-dark-s">By {cust ? "township" : "supplier"}, largest first</span>
                </>
              )}
            </div>
          </section>

          <section className="pl-main" aria-label={cust ? "Customers" : "Suppliers"}>
            <div className="pl-head">
              <div>
                <h2>{cust ? "Customers" : "Suppliers"}</h2>
                <p>One line a {cust ? "customer" : "supplier"}{cust && group === "town" ? ", grouped by township" : ""}; the same figures as the {cust ? "customer" : "supplier"} ledger.</p>
              </div>
              <div className="pl-tools">
                {cust && (
                  <div className="segmented" role="group" aria-label="Group">
                    <button type="button" className={`seg${group === "town" ? " on" : ""}`} aria-pressed={group === "town"} onClick={() => setGroup("town")}>By township</button>
                    <button type="button" className={`seg${group === "flat" ? " on" : ""}`} aria-pressed={group === "flat"} onClick={() => setGroup("flat")}>By customer</button>
                  </div>
                )}
                <label className="pl-sort">Sort
                  <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
                    {(Object.keys(SORT) as SortKey[]).map((k) => <option key={k} value={k}>{SORT[k]}</option>)}
                  </select>
                </label>
              </div>
            </div>
            {cust && group === "town" && (
              <div className="pl-fold" role="group" aria-label="Fold">
                <button type="button" onClick={() => setShut(new Set())}>Expand all</button>
                <button type="button" onClick={() => setShut(new Set(groups.map((g) => g.township ?? "")))}>Townships only</button>
              </div>
            )}
            <div className="tablewrap">
              <table className="pl-table os2-table">
                <thead>
                  <tr><th>Sr.</th><th>Code</th><th>{cust ? "Customer" : "Supplier"}</th>
                    {cols.map(([k, l]) => <th key={k} className="r">{l}</th>)}</tr>
                </thead>
                {groups.map((g, gi) => {
                  const key = g.township ?? "";
                  const closed = shut.has(key);
                  return (
                    <tbody key={key || "all"}>
                      {g.township !== null && (
                        <tr className="pl-town" onClick={() => setShut((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; })} aria-expanded={!closed}>
                          <td colSpan={3}><ChevronRight size={15} className={closed ? "" : "on"} aria-hidden="true" /><b>{g.township || "No township"}</b>
                            <span className="pl-muted"> · {g.rows.length} {noun(g.rows.length)}</span></td>
                          {cells(add(g.rows), true)}
                        </tr>
                      )}
                      {!closed && g.rows.map((r, i) => {
                        const isOpen = openRows.has(r.partnerId), l = lines[r.partnerId];
                        return (
                          <Fragment key={r.partnerId}>
                            <tr className={`os2-row pl-row${isOpen ? " on" : ""}`} onClick={() => toggleRow(r.partnerId)}>
                              <td className="pl-muted">
                                <button type="button" className="os2-open" aria-expanded={isOpen} aria-label={`${isOpen ? "Hide" : "Show"} ${r.name}'s ledger lines`}
                                  onClick={(e) => { e.stopPropagation(); toggleRow(r.partnerId); }}>
                                  <ChevronRight size={14} className={isOpen ? "on" : ""} aria-hidden="true" />
                                </button>{firstSr[gi] + i}
                              </td>
                              <td className="code pl-muted">{r.code}</td>
                              <td><span className="pl-who"><span className="pl-av" style={{ background: HUE[i % HUE.length] }} aria-hidden="true">{initials(r.name)}</span><b>{r.name}</b></span></td>
                              {cells(r)}
                            </tr>
                            {isOpen && (
                              <tr className="pl-docs"><td colSpan={span}>
                                {l === "loading" || l === undefined ? <p className="os2-load">Reading the ledger…</p>
                                  : l === "error" ? <p className="os2-load">Could not read this ledger. Close and open the row to try again.</p>
                                  : (
                                  <table>
                                    <thead><tr><th>Date</th><th>Type</th><th>Document</th><th>Old ref</th><th>Description</th><th className="r">Increase</th><th className="r">Decrease</th><th className="r">Balance</th></tr></thead>
                                    <tbody>
                                      <tr className="pl-open"><td /><td>Opening</td><td colSpan={3} /><td className={`r ${neg(l.opening)}`}>{l.opening ? money(l.opening) : ""}</td><td /><td className={`r ${neg(l.opening)}`}>{money(l.opening)}</td></tr>
                                      {l.rows.length === 0 && <tr><td colSpan={8} className="pl-muted">Nothing in this period.</td></tr>}
                                      {l.rows.map((x) => (
                                        <tr key={`${x.entryNo}-${x.kind}`}>
                                          <td className="code">{shortDate(x.date)}</td>
                                          <td>{x.kind}</td>
                                          <td className="code">{x.docId ? <Link href={`/documents/${x.docId}`}>{x.docNo}</Link> : x.entryNo}</td>
                                          <td className="code pl-muted">{x.oldRef ?? ""}</td>
                                          <td className="pl-muted pl-desc" title={x.description}>{x.description}</td>
                                          <td className="r">{x.charge ? money(x.charge) : ""}</td>
                                          <td className="r">{x.settle ? money(x.settle) : ""}</td>
                                          <td className={`r ${neg(x.balance)}`}><b>{money(x.balance)}</b></td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                )}
                                {l && typeof l === "object" && <div className="os2-band-foot"><Link href={`${base.replace("/summary", "/ledger")}?partner=${r.partnerId}${sp.from ? `&from=${sp.from}` : ""}${sp.to ? `&to=${sp.to}` : ""}`}>Open in the ledger</Link></div>}
                              </td></tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  );
                })}
                <tfoot>
                  <tr><td colSpan={3}><b>Total</b><span className="pl-muted"> · {rows.length.toLocaleString("en-US")} {noun(rows.length)}</span></td>{cells(all, true)}</tr>
                </tfoot>
              </table>
            </div>
            <p className="hint os-note">
              Opening + {cust ? "sale" : "purchase"} − return − discount − payment{showOther ? " + other" : ""} = balance, the same as the ledger.
              Prepaid is the part {cust ? "received" : "paid"} ahead and not yet set against {cust ? "an invoice" : "a bill"}; it is already in the balance.
            </p>
          </section>
        </>
      )}
    </>
  );
}
