"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronRight, CircleHelp, Download, Search, X } from "lucide-react";
import { money } from "@/lib/format";
import { bucketOf, type AgingLot, type Pace } from "@/lib/aging-rules";
import { AgingStrip, AgingMix, downloadCsv } from "@/components/aging-strip";
import { AutoApply } from "@/components/auto-apply";
import { UnitChoice, useUnitText } from "@/components/unit-stock";
import type { PackSize } from "@/lib/pack-split";

import { SearchSelect } from "@/components/search-select";
/** One variant at one branch, as agingReport gives it. */
export type StockAgingRow = {
  key: string; id: string; code: string; model: string; variant: string | null; brand: string | null;
  category: string; branch: string; units: number; value: number; units4: number[]; value4: number[];
  avgAge: number; oldest: number; sold30: number; sold90: number; pace: Pace; cover: number | null;
  thresholds: [number, number, number]; lots: AgingLot[];
  /** What it is counted and packed in, in a shop that trades in packs. */
  base?: string; packs?: PackSize[];
};

// The ramp the AR/AP bands use: the same debt, or the same stock, later.
const RAMP = [
  { band: "#7FBF9B", ink: "#2F6B4F" }, { band: "#F2D06B", ink: "#7A5E00" },
  { band: "#F0A868", ink: "#9A5316" }, { band: "#D9566B", ink: "#B4283C" },
];
const PACES: Pace[] = ["FAST", "MODERATE", "SLOW", "NONE"];
const PACE_LABEL: Record<Pace, string> = { FAST: "Fast", MODERATE: "Moderate", SLOW: "Slow", NONE: "No sales" };
const HOW: Record<string, string> = {
  PURCHASE_INVOICE: "Purchase", GOODS_RECEIPT: "Goods receipt", STOCK_TRANSFER: "Transfer in",
  SALES_RETURN: "Customer return", STOCK_ADJUSTMENT: "Stock count", OPENING_STOCK: "Opening stock",
  LANDED_COST: "Landed cost · re-costed, age kept from its receipt",
  DELIVERY: "Put back from a delivery · age kept from its receipt",
  BASKET_MADE: "Bundled here", BASKET_OPENED: "Out of a gift basket · age kept from its receipt",
};
const n0 = (v: number) => Math.round(v).toLocaleString("en-US");

type Group = { key: string; model: string; brand: string | null; variants: StockAgingRow[] };

/**
 * Inventory aging: the strip of the shop's four age groups, the pace filter,
 * what the words mean, and every product on hand. A product opens to its
 * variants, a variant to the receipts its units came in on.
 */
type Option = { id: string; name: string };

export function StockAgingBoard({ rows, labels, ranges, seeCost, pace, multiBranch, categories, branches, category, branch, inPacks }: {
  rows: StockAgingRow[];
  labels: [string, string, string, string];
  ranges: string[];
  seeCost: boolean;
  pace: { fastDays: number; slowDays: number };
  multiBranch: boolean;
  /** Bottles, pieces and cartons do not add up: each product is said in its own unit, and a total counts products. */
  inPacks: boolean;
  /** The server filters, shown in the table head: a change reloads the page. */
  categories: Option[]; branches: Option[]; category: string; branch: string;
}) {
  const [byValue, setByValue] = useState(seeCost);
  const [pick, setPick] = useState<number | null>(null);
  const [paceF, setPaceF] = useState<Pace | null>(null);
  const [q, setQ] = useState("");
  const [help, setHelp] = useState(false);
  const helpRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = helpRef.current;
    if (!d) return;
    if (help && !d.open) d.showModal();
    if (!help && d.open) d.close();
  }, [help]);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const unitText = useUnitText();
  const m4 = (r: { units4: number[]; value4: number[] }) => (byValue ? r.value4 : r.units4);
  /** A count of one product, or of products that share a unit; the plain number where units are not used. */
  const cnt = (v: number, of: StockAgingRow[]) => {
    const a = of[0];
    if (!inPacks || !a?.base || of.some((r) => r.base !== a.base)) return n0(v);
    const same = of.every((r) => JSON.stringify(r.packs) === JSON.stringify(a.packs));
    return unitText(v, same ? a.packs ?? [] : [], a.base);
  };
  const cell = (v: number, of: StockAgingRow[]) => (byValue ? money(v) : cnt(v, of));
  const products = (rs: StockAgingRow[]) => new Set(rs.map((r) => r.id)).size;
  const nProducts = (n: number) => `${n0(n)} product${n === 1 ? "" : "s"}`;
  const counts4 = [0, 1, 2, 3].map((b) => (inPacks ? products(rows.filter((r) => r.units4[b] > 0)) : rows.reduce((t, r) => t + r.units4[b], 0)));
  const countText = (n: number) => (inPacks ? nProducts(n) : `${n0(n)} units`);
  const totals = byValue || !inPacks ? [0, 1, 2, 3].map((b) => rows.reduce((t, r) => t + m4(r)[b], 0)) : counts4;
  const value4 = [0, 1, 2, 3].map((b) => rows.reduce((t, r) => t + r.value4[b], 0));
  const grand = totals.reduce((t, v) => t + v, 0);
  const units = rows.reduce((t, r) => t + r.units, 0);
  const avgAge = units ? Math.round(rows.reduce((t, r) => t + r.avgAge * r.units, 0) / units) : 0;
  // A product can hold stock in two groups, so shares of a product count are of all products.
  const whole = inPacks && !byValue ? products(rows) : grand;
  const pct = (v: number) => (whole > 0 ? Math.round((v / whole) * 100) : 0);
  const noSale = rows.filter((r) => r.pace === "NONE").length;
  const cut = rows[0]?.thresholds ?? [30, 60, 90];

  // A picked group keeps the variants holding stock in it, and their receipts in it.
  const needle = q.trim().toLowerCase();
  const kept = rows
    .filter((r) => pick === null || r.units4[pick] > 0)
    .filter((r) => !paceF || r.pace === paceF)
    .filter((r) => !needle || `${r.model} ${r.variant ?? ""} ${r.code} ${r.brand ?? ""} ${r.branch}`.toLowerCase().includes(needle));
  const groups: Group[] = [];
  for (const r of kept) {
    const key = `${r.brand ?? ""}|${r.model}`;
    let g = groups.find((x) => x.key === key);
    if (!g) groups.push((g = { key, model: r.model, brand: r.brand, variants: [] }));
    g.variants.push(r);
  }
  const sum = (vs: StockAgingRow[], f: (r: StockAgingRow) => number) => vs.reduce((t, r) => t + f(r), 0);
  const gSort = (g: Group) => sum(g.variants, (r) => (pick !== null ? m4(r)[pick] : byValue ? r.value : r.units));
  groups.sort((a, b) => gSort(b) - gSort(a));
  for (const g of groups) g.variants.sort((a, b) => (pick !== null ? m4(b)[pick] - m4(a)[pick] : (byValue ? b.value - a.value : b.units - a.units)));
  const allOpen = groups.length > 0 && groups.every((g) => open.has(g.key));
  const footTotal = kept.reduce((t, r) => t + (pick !== null ? m4(r)[pick] : byValue ? r.value : r.units), 0);
  const label = (i: number) => labels[i];

  const exportCsv = () => downloadCsv("inventory-aging.csv",
    ["Product", "Variant", "Code", "Branch", "Units", ...(inPacks ? ["Unit", "In packs"] : []), ...(seeCost ? ["Value"] : []), ...labels.map((l) => `${l} (units)`),
      "Average age", "Oldest", "Sold 30d", "Sold 90d", "Pace"],
    kept.map((r) => [r.model, r.variant ?? "", r.code, r.branch, n0(r.units), ...(inPacks ? [r.base ?? "", cnt(r.units, [r])] : []), ...(seeCost ? [Math.round(r.value)] : []),
      ...r.units4.map(n0), r.avgAge, r.oldest, r.sold30, r.sold90, PACE_LABEL[r.pace]]));

  const paceCell = (r: { pace: Pace; cover: number | null }) => (
    <span className={`ax-pace ${r.pace.toLowerCase()}`} title={r.cover === null ? "Nothing sold in 90 days" : `${r.cover} days of stock at the 90-day rate`}>
      {PACE_LABEL[r.pace]}{r.cover !== null ? ` · ${r.cover} d` : ""}
    </span>
  );
  const groupCells = (parts: number[], of: StockAgingRow[]) => RAMP.map((c, i) => (
    <td key={i} className={`r ax-band ax-num${pick === i ? " on" : ""}`} style={{ ["--t" as string]: parts[i] && i > 0 ? c.ink : undefined }}>
      {parts[i] ? cell(parts[i], of) : <span className="ax-nil">—</span>}
    </td>
  ));
  const amountCell = (u: number, v: number, age: string, of: StockAgingRow[]) => (
    <td className="r ax-num ax-total">{cell(byValue ? v : u, of)}
      {byValue && <small>{inPacks ? cnt(u, of) : `${n0(u)} unit${Math.round(u) === 1 ? "" : "s"}`}</small>}
      {!byValue && inPacks && of[0]?.packs?.length && cnt(u, of) !== `${n0(u)} ${of[0].base}` ? <small>= {n0(u)} {of[0].base}</small> : null}
      <small className="ax-narrow">{age}</small>
    </td>
  );

  return (
    <>
      <section className="card ax-top">
        <div className="ax-sum">
          <div className="ax-sum-main">
            <span className="page-sub">{byValue ? "Stock on hand at cost" : inPacks ? "Products on hand" : "Units on hand"}</span>
            <span className="ax-big">{byValue ? money(grand) : n0(inPacks ? products(rows) : units)}<small>{byValue ? "MMK" : inPacks ? "products" : "units"}</small></span>
          </div>
          <div className="ax-facts">
            <span><small>Average age</small><b>{avgAge} days</b></span>
            <span><small>Over {cut[2]} days</small><b className={totals[3] > 0 ? "bad" : undefined}>{byValue ? money(totals[3]) : countText(counts4[3])}</b> <small>{pct(totals[3])}%</small></span>
            <span><small>No sale in 90 days</small><b>{noSale} item{noSale === 1 ? "" : "s"}</b></span>
          </div>
          <div className="ax-sum-tools">
          <button type="button" className="ghost tiny helplink" onClick={() => setHelp(true)}>
            <CircleHelp size={14} aria-hidden="true" /> How aging is measured
          </button>
          {seeCost && (
            <div className="segmented" role="group" aria-label="Measure">
              <button type="button" className={`seg${byValue ? " on" : ""}`} aria-pressed={byValue} onClick={() => setByValue(true)}>By value</button>
              <button type="button" className={`seg${!byValue ? " on" : ""}`} aria-pressed={!byValue} onClick={() => setByValue(false)}>By units</button>
            </div>
          )}
          <UnitChoice />
          </div>
        </div>
        <AgingStrip label="Age groups" pick={pick === null ? null : String(pick)} onPick={(k) => setPick(k === null ? null : Number(k))}
          bands={[0, 1, 2, 3].map((i) => ({ key: String(i), label: label(i), range: ranges[i], band: RAMP[i].band, ink: RAMP[i].ink,
            amount: totals[i], value: byValue ? money(totals[i]) : countText(totals[i]),
            note: `${pct(totals[i])}% · ${byValue ? countText(counts4[i]) : seeCost ? `${money(value4[i])} MMK` : countText(totals[i])}` }))} />
      </section>

      {/* What the words mean, with the shop's own cut-offs in them: the voucher pages' help dialog. */}
      <dialog ref={helpRef} className="confirm" onCancel={(e) => { e.preventDefault(); setHelp(false); }}
        onClick={(e) => { if (e.target === helpRef.current) setHelp(false); }}>
        <div className="confirm-panel helppanel">
          <div className="card-head" style={{ margin: "-1px -1px 0", borderRadius: 0 }}>
            <h2>How aging is measured</h2>
            <button type="button" className="ghost tiny" aria-label="Close" onClick={() => setHelp(false)}><X size={14} aria-hidden="true" /></button>
          </div>
          <div className="card-body" style={{ textAlign: "left" }}>
            <p className="eyebrow" style={{ marginBottom: "0.35rem" }}>What age means</p>
            <ul className="helplist ok">
              <li>Days since the goods first came into the shop, counted from the receipt they were bought on</li>
              <li>Moving them to another branch does not make them new: a transfer keeps the age of what it took</li>
              <li>An item with its own number keeps the receipt it was first bought on, even after a return</li>
              <li>A row&rsquo;s age is the average over its units; oldest is its oldest receipt</li>
            </ul>
            <p className="eyebrow" style={{ margin: "1rem 0 0.35rem" }}>Age groups</p>
            <ul className="helplist ax-help-groups">
              {[0, 1, 2, 3].map((i) => <li key={i} style={{ ["--b" as string]: RAMP[i].band }}><b>{label(i)}</b> {ranges[i]}</li>)}
            </ul>
            <p className="eyebrow" style={{ margin: "1rem 0 0.35rem" }}>Sales pace</p>
            <ul className="helplist ok">
              <li>Days the stock would last at the last 90 days&rsquo; selling rate: on hand ÷ (sold in 90 days ÷ 90)</li>
              <li><b>Fast</b> up to {pace.fastDays} days · <b>Moderate</b> {pace.fastDays + 1}–{pace.slowDays} · <b>Slow</b> over {pace.slowDays} · <b>No sales</b> nothing sold in 90 days</li>
              <li>A separate question from age: an item that came in last week and has not sold is fresh but slow</li>
            </ul>
            <p className="hint" style={{ marginTop: "1rem" }}>Example: 10 units received 15 Aug, 6 sold: the 4 left are 110 days old, and still 110 days old if they move to another branch on 3 Nov. The group names and cut-offs are the shop&rsquo;s own, in Inventory aging settings.</p>
          </div>
          <div className="actions" style={{ padding: "0 1rem 1rem" }}>
            <button type="button" onClick={() => setHelp(false)}>Got it</button>
          </div>
        </div>
      </dialog>

      <section className="card ax-card">
        <div className="ax-head">
          <div>
            <h2>{pick !== null ? `${label(pick)} · ${ranges[pick]}` : "By product"}</h2>
            {pick !== null && <span className="page-sub">Items holding stock in this group, and the receipts it came in on</span>}
          </div>
          <div className="ax-tools">
            <form method="get" className="ag-filters">
              <SearchSelect name="category" defaultValue={category} aria-label="Category" className={`dt-filter${category ? " dt-filter-on" : ""}`}>
                <option value="">All categories</option>
                {categories.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </SearchSelect>
              {multiBranch && (
                <select name="branch" defaultValue={branch} aria-label="Branch" className={`dt-filter${branch ? " dt-filter-on" : ""}`}>
                  <option value="">All branches</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              )}
              <AutoApply />
            </form>
            {pick !== null && <button type="button" className="btn ghost" onClick={() => setPick(null)}>Clear {label(pick)}</button>}
            <button type="button" className="btn ghost" onClick={() => setOpen(allOpen ? new Set() : new Set([...groups.map((g) => g.key), ...kept.map((r) => r.key)]))}>
              {allOpen ? "Collapse all" : "Expand all"}</button>
            <button type="button" className="btn ghost" onClick={exportCsv}><Download size={14} aria-hidden="true" /> Export</button>
            <label className="dt-search ax-search">
              <Search size={15} aria-hidden="true" />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Product, variant or code" aria-label="Search" />
            </label>
          </div>
        </div>
        <div className="ax-paceflt" role="group" aria-label="Sales pace">
          <span className="page-sub">Pace</span>
          {PACES.map((p) => (
            <button key={p} type="button" className="ax-chip" aria-pressed={paceF === p} onClick={() => setPaceF((x) => (x === p ? null : p))}>
              {PACE_LABEL[p]} <span>{rows.filter((r) => r.pace === p).length}</span>
            </button>
          ))}
        </div>

        <div className="ax-wrap">
          <table className="ax-table">
            <thead>
              <tr>
                <th>Product</th>
                {[0, 1, 2, 3].map((i) => (
                  <th key={i} className="r ax-band"><span className={`ax-colhead${pick === i ? " on" : ""}`}><i style={{ background: RAMP[i].band }} />{label(i)}</span></th>
                ))}
                <th className="r">{byValue ? "Value" : "Units"}</th>
                <th className="r ax-band">Age</th>
                <th className="r ax-band">Sold 30/90</th>
                <th className="r ax-band">Pace</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const vs = g.variants;
                const gu = sum(vs, (r) => r.units);
                const gAvg = gu ? Math.round(sum(vs, (r) => r.avgAge * r.units) / gu) : 0;
                const gOld = Math.max(...vs.map((r) => r.oldest));
                const g4 = [0, 1, 2, 3].map((i) => sum(vs, (r) => m4(r)[i]));
                const isOpen = open.has(g.key);
                const one = vs.length === 1;
                return (
                  <Fragment key={g.key}>
                    <tr className="ax-p" data-open={isOpen || undefined} onClick={() => toggle(g.key)}>
                      <td>
                        <span className="ax-who">
                          <button type="button" className="ax-exp" aria-expanded={isOpen} aria-label={`${isOpen ? "Hide" : "Show"} ${g.model}`}
                            onClick={(e) => { e.stopPropagation(); toggle(g.key); }}><ChevronRight size={14} aria-hidden="true" /></button>
                          <span>
                            <strong>{g.model}</strong>
                            <small>{[g.brand, one ? vs[0].variant ?? vs[0].code : `${vs.length} items`].filter(Boolean).join(" · ")}</small>
                            <AgingMix parts={g4.map((a, i) => ({ band: RAMP[i].band, amount: a }))} />
                          </span>
                        </span>
                      </td>
                      {groupCells(g4, vs)}
                      {amountCell(gu, sum(vs, (r) => r.value), `avg ${gAvg} d`, vs)}
                      <td className={`r ax-band ax-late${gAvg > cut[2] ? " bad" : ""}`}>avg {gAvg} d<small>oldest {gOld} d</small></td>
                      <td className="r ax-band ax-num">{n0(sum(vs, (r) => r.sold30))} / {n0(sum(vs, (r) => r.sold90))}{inPacks && vs.every((r) => r.base === vs[0].base) && <small>{vs[0].base}</small>}</td>
                      <td className="r ax-band">{one ? paceCell(vs[0]) : <span className="ax-nil">—</span>}</td>
                    </tr>
                    {isOpen && vs.map((r) => {
                      const vOpen = open.has(r.key);
                      const lots = r.lots.filter((l) => pick === null || bucketOf(l.age, r.thresholds) === pick);
                      return (
                        <Fragment key={r.key}>
                          <tr className="ax-p ax-c" onClick={() => toggle(r.key)}>
                            <td>
                              <span className="ax-who" style={{ paddingLeft: 22 }}>
                                <button type="button" className="ax-exp" aria-expanded={vOpen} aria-label={`${vOpen ? "Hide" : "Show"} receipts for ${r.variant ?? r.code}`}
                                  onClick={(e) => { e.stopPropagation(); toggle(r.key); }}><ChevronRight size={14} aria-hidden="true" /></button>
                                <span>
                                  <Link href={`/items/${r.id}`} onClick={(e) => e.stopPropagation()} className="ax-link"><strong>{r.variant ?? r.model}</strong></Link>
                                  <small>{[r.code, multiBranch ? r.branch : null].filter(Boolean).join(" · ")}</small>
                                  <AgingMix parts={m4(r).map((a, i) => ({ band: RAMP[i].band, amount: a }))} />
                                  <span className="ax-narrow">{paceCell(r)}</span>
                                </span>
                              </span>
                            </td>
                            {groupCells(m4(r), [r])}
                            {amountCell(r.units, r.value, `avg ${r.avgAge} d`, [r])}
                            <td className={`r ax-band ax-late${r.avgAge > r.thresholds[2] ? " bad" : ""}`}>avg {r.avgAge} d<small>oldest {r.oldest} d</small></td>
                            <td className="r ax-band ax-num">{n0(r.sold30)} / {n0(r.sold90)}{inPacks && <small>{r.base}</small>}</td>
                            <td className="r ax-band">{paceCell(r)}</td>
                          </tr>
                          {vOpen && lots.map((l, li) => {
                            const b = bucketOf(l.age, r.thresholds);
                            const parts = [0, 0, 0, 0]; parts[b] = byValue ? l.value : l.units;
                            const how = HOW[l.docType ?? ""] ?? (l.docType ? l.docType.toLowerCase().replace(/_/g, " ") : "Received");
                            return (
                              <tr key={`${l.docId}-${l.age}-${li}`} className="ax-c">
                                <td>
                                  <span className="ax-doc" style={{ paddingLeft: 56 }}>
                                    {l.docId ? <Link href={`/documents/${l.docId}`}>{l.docNo}</Link> : <span>{l.docNo ?? "—"}</span>}
                                    <small>{how}{l.docType === "STOCK_TRANSFER" ? " · aged from its first receipt" : ""}</small>
                                    <span className="ax-tag ax-narrow" style={{ ["--b" as string]: RAMP[b].band, ["--t" as string]: RAMP[b].ink }}>{label(b)}</span>
                                  </span>
                                </td>
                                {groupCells(parts, [r])}
                                {amountCell(l.units, l.value, `${l.age} days`, [r])}
                                <td className={`r ax-band ax-late${l.age > r.thresholds[2] ? " bad" : ""}`}>{l.age} days</td>
                                <td className="r ax-band"><span className="ax-nil">—</span></td>
                                <td className="r ax-band"><span className="ax-nil">—</span></td>
                              </tr>
                            );
                          })}
                        </Fragment>
                      );
                    })}
                  </Fragment>
                );
              })}
              {groups.length === 0 && (
                <tr><td colSpan={9} className="ax-empty">{rows.length ? "Nothing matches. Clear the group, the pace or the search." : "Nothing on hand matches."}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="ax-foot">
          <span className="page-sub">{pick !== null ? `${label(pick)} total` : "Total on hand"}</span>
          <strong className="ax-num">{byValue ? `${money(footTotal)} MMK` : inPacks ? nProducts(products(kept)) : `${n0(footTotal)} units`}</strong>
        </div>
      </section>
    </>
  );
}
