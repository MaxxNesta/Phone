"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { breakdown } from "@/lib/price-trends";
import type { Slim, LevelSteps, ListChange } from "@/lib/price-product";
import { useTranslations } from "next-intl";

/**
 * One product's prices on one interactive chart (2026-12-06, owner-approved
 * preview v2): what it sold at (dots), what it was bought at (dashed line,
 * a square per bill), and each price level as steps. Hover snaps to the
 * nearest sale or bill and reads every line at that day; click pins it; drag
 * across zooms, double-click or Reset zooms out; arrow keys step, Enter pins,
 * Esc clears. Under it: the figures, the price by any grouping, every change.
 */

const INK = ["#1D1D1F", "#8E86E0", "#2F6BD9", "#D9822B", "#C2417A", "#3A9C9C", "#7A5A12", "#5B6B7F", "#A3202F", "#4B8F3A"];
const DAY = 86_400_000;
const t = (d: string) => Date.parse(`${d}T00:00:00Z`);
const dayName = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const money = (v: number) => Math.round(v).toLocaleString("en-US");
const short = (v: number) => (Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : Math.abs(v) >= 1e3 ? `${Math.round(v / 1e3)}K` : String(Math.round(v)));
const wavg = (r: Slim[]) => { const q = r.reduce((s, x) => s + x.qty, 0); return q ? r.reduce((s, x) => s + x.unit_base * x.qty, 0) / q : 0; };

type Pt = { at: number; v: number; kind: "sale" | "bill"; row: Slim };
type Change = { date: string; kind: "sale" | "buy" | "list"; what: string; a: number | null; b: number | null; ref: React.ReactNode };

/** A day's quantity-weighted price against the previous day's, wherever it moved. */
function dailyChanges(rows: Slim[], kind: "sale" | "buy"): Change[] {
  const days = new Map<string, Slim[]>();
  for (const r of rows) (days.get(r.date) ?? days.set(r.date, []).get(r.date)!).push(r);
  const out: Change[] = [];
  let prev: number | null = null;
  for (const d of [...days.keys()].sort()) {
    const v = wavg(days.get(d)!);
    if (prev !== null && Math.abs(v - prev) >= 0.5) {
      const docs = [...new Map(days.get(d)!.map((r) => [r.doc_id, r.doc_no])).entries()];
      out.push({ date: d, kind, what: kind, a: prev, b: v,
        ref: <>{docs.slice(0, 3).map(([id, no], i) => <span key={id}>{i > 0 && ", "}<Link href={`/documents/${id}`}>{no}</Link></span>)}{docs.length > 3 && ` +${docs.length - 3}`}</> });
    }
    prev = v;
  }
  return out;
}

export function PriceProduct({ sales, bills, levels, changes: listChanges, seeCost, uom }: {
  sales: Slim[]; bills: Slim[]; levels: LevelSteps[]; changes: ListChange[]; seeCost: boolean; uom: string;
}) {
  const tx = useTranslations("priceProduct");
  const priced = levels.filter((l) => l.steps.some((s) => s.price !== null));
  const ink = (name: string) => INK[levels.findIndex((l) => l.name === name) % INK.length];
  const [show, setShow] = useState({ sold: true, bought: seeCost });
  const [on, setOn] = useState<string[]>(priced.slice(0, 2).map((l) => l.name));
  const [hl, setHl] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [by, setBy] = useState<string>("pgroup");
  const [only, setOnly] = useState<"all" | "sale" | "buy" | "list">("all");

  const sold = wavg(sales), cost = wavg(bills);
  const groupings: [string, string, Slim[], (r: Slim) => string | null][] = [
    ["pgroup", tx("grpCustomerGroup"), sales, (r) => r.pgroup], ["level", tx("grpPriceLevel"), sales, (r) => r.level ?? tx("noLevel")],
    ["customer", tx("grpCustomer"), sales, (r) => r.partner], ["sbranch", tx("grpBranch"), sales, (r) => r.branch], ["disc", tx("grpDiscount"), sales, (r) => r.disc_kind ?? tx("noDiscount")],
    ...(seeCost ? [["supplier", tx("grpSupplier"), bills, (r: Slim) => r.partner], ["bbranch", tx("grpBranchBought"), bills, (r: Slim) => r.branch]] as [string, string, Slim[], (r: Slim) => string | null][] : []),
  ];
  const g = groupings.find((x) => x[0] === by) ?? groupings[0];
  const slices = breakdown(g[2].map((r) => ({ ...r, item_id: "", item: "", code: "", uom })), g[3] as never).slice(0, 10);
  const base = g[2] === bills ? cost : sold;
  const smax = Math.max(1, ...slices.map((x) => x.avg));

  const changes = useMemo(() => [
    ...dailyChanges(sales, "sale"), ...dailyChanges(bills, "buy"),
    ...listChanges.map((c) => ({ date: c.date, kind: "list" as const, what: c.level, a: c.before, b: c.after,
      ref: <>{c.who ?? tx("priceLevels")}{c.note ? ` · ${c.note}` : ""}</> })),
  ].sort((a, b) => b.date.localeCompare(a.date)), [sales, bills, listChanges, tx]);
  const whatOf = (c: Change) => (c.kind === "sale" ? tx("soldAt") : c.kind === "buy" ? tx("boughtAt") : tx("levelList", { level: c.what }));
  const shownChanges = changes.filter((c) => only === "all" || c.kind === only);
  const [cpage, setCpage] = useState(1);
  const PER = 15;

  return (
    <section className="pp-card">
      <div className="pp-toggles" role="group" aria-label={tx("linesOnChart")}>
        {([["sold", tx("soldAt"), "sold"], ...(seeCost ? [["bought", tx("boughtAt"), "cost"]] : [])] as [keyof typeof show, string, string][]).map(([k, l, c]) => (
          <button key={k} type="button" className={show[k] ? "on" : "off"} aria-pressed={show[k]} onClick={() => setShow({ ...show, [k]: !show[k] })}
            onMouseEnter={() => setHl(k)} onMouseLeave={() => setHl(null)} onFocus={() => setHl(k)} onBlur={() => setHl(null)}><i className={c} />{l}</button>
        ))}
        {priced.map((l) => (
          <button key={l.name} type="button" className={on.includes(l.name) ? "on" : "off"} aria-pressed={on.includes(l.name)}
            onClick={() => setOn((o) => (o.includes(l.name) ? o.filter((x) => x !== l.name) : [...o, l.name]))}
            onMouseEnter={() => setHl(l.name)} onMouseLeave={() => setHl(null)} onFocus={() => setHl(l.name)} onBlur={() => setHl(null)}>
            <i style={{ background: ink(l.name) }} />{l.name}</button>
        ))}
      </div>

      <Chart sales={show.sold ? sales : []} bills={show.bought ? bills : []} allBills={bills} seeCost={seeCost}
        levels={priced.filter((l) => on.includes(l.name)).map((l) => ({ ...l, ink: ink(l.name) }))} first={priced[0]}
        hl={hl} hover={hover} setHover={setHover} uom={uom} />

      <div className="pp-figs">
        <div><small>{tx("avgSold")}</small><b>{sales.length ? money(sold) : "—"}</b><span>{tx("avgSoldSub", { docs: new Set(sales.map((r) => r.doc_id)).size, qty: sales.reduce((s, r) => s + r.qty, 0).toLocaleString("en-US") })}</span></div>
        {seeCost && <div><small>{tx("avgBought")}</small><b>{bills.length ? money(cost) : "—"}</b><span>{tx("avgBoughtSub", { docs: new Set(bills.map((r) => r.doc_id)).size, qty: bills.reduce((s, r) => s + r.qty, 0).toLocaleString("en-US") })}</span></div>}
        {seeCost && <div><small>{tx("marginAvg")}</small><b>{sales.length && bills.length ? `${(((sold - cost) / sold) * 100).toFixed(1)}%` : "—"}</b><span>{sales.length && bills.length ? tx("aUnit", { amount: money(sold - cost) }) : tx("needsBoth")}</span></div>}
        <div><small>{tx("soldRange")}</small><b>{sales.length ? `${short(Math.min(...sales.map((r) => r.unit_base)))} – ${short(Math.max(...sales.map((r) => r.unit_base)))}` : "—"}</b><span>{tx("lowHigh")}</span></div>
      </div>

      <div className="pp-by">
        <div className="pp-subhead"><h3>{tx("avgBy")}</h3>
          <span className="pp-chips">{groupings.map(([k, l]) => <button key={k} type="button" className={by === k ? "on" : "off"} onClick={() => setBy(k)}>{l}</button>)}</span></div>
        {slices.length === 0 ? <p className="pp-none">{tx("nothingCompare")}</p> : slices.map((x) => (
          <div key={x.label} className="pp-bar">
            <span title={x.label}>{x.label}<small>{x.qty.toLocaleString("en-US")} {uom} · {tx("lines", { n: x.lines })}</small></span>
            <i><i className={g[2] === bills ? "buy" : undefined} style={{ width: `${(x.avg / smax) * 100}%` }} /></i>
            <b>{money(x.avg)}</b>
            <em className={x.avg >= base ? "up" : "down"}>{base ? `${x.avg >= base ? "+" : ""}${(((x.avg / base) - 1) * 100).toFixed(1)}%` : ""}</em>
          </div>
        ))}
      </div>

      <div className="pp-changes">
        <div className="pp-subhead"><h3>{tx("everyChange")} <small>{shownChanges.length}</small></h3>
          <span className="pp-chips">{([["all", tx("fAll")], ["sale", tx("fSales")], ...(seeCost ? [["buy", tx("fPurchases")]] : []), ["list", tx("fList")]] as [typeof only, string][]).map(([k, l]) =>
            <button key={k} type="button" className={only === k ? "on" : "off"} onClick={() => { setOnly(k); setCpage(1); }}>{l}</button>)}</span></div>
        {shownChanges.length === 0 ? <p className="pp-none">{tx("noMoved")}</p> : shownChanges.slice((cpage - 1) * PER, cpage * PER).map((c, i) => (
          <div key={`${c.kind}${c.date}${c.what}${i}`} className={`pp-change${hover === t(c.date) ? " on" : ""}`} onMouseEnter={() => setHover(t(c.date))} onMouseLeave={() => setHover(null)}>
            <span className="pp-cd">{dayName(t(c.date))}</span>
            <span className={`pp-lv ${c.kind}`}>{whatOf(c)}</span>
            <span>{c.a === null ? <small>{tx("new")}</small> : <s>{money(c.a)}</s>} → {c.b === null ? <small>{tx("removed")}</small> : <ins>{money(c.b)}</ins>}</span>
            <span className={`pp-delta ${c.a !== null && c.b !== null && c.b < c.a ? "down" : "up"}`}>{c.a && c.b !== null ? `${c.b > c.a ? "+" : ""}${(((c.b - c.a) / c.a) * 100).toFixed(1)}%` : ""}</span>
            <span className="pp-ref">{c.ref}</span>
          </div>
        ))}
        {shownChanges.length > PER && (
          <div className="pp-pager">
            <button type="button" className="pp-pg" disabled={cpage === 1} onClick={() => setCpage(cpage - 1)}>{tx("newer")}</button>
            <span>{(cpage - 1) * PER + 1}–{Math.min(shownChanges.length, cpage * PER)} of {shownChanges.length}</span>
            <button type="button" className="pp-pg" disabled={cpage * PER >= shownChanges.length} onClick={() => setCpage(cpage + 1)}>{tx("older")}</button>
          </div>
        )}
      </div>
    </section>
  );
}

function Chart({ sales, bills, allBills, seeCost, levels, first, hl, hover, setHover, uom }: {
  sales: Slim[]; bills: Slim[]; allBills: Slim[]; seeCost: boolean; levels: (LevelSteps & { ink: string })[]; first: LevelSteps | undefined;
  hl: string | null; hover: number | null; setHover: (v: number | null) => void; uom: string;
}) {
  const tx = useTranslations("priceProduct");
  const [zoom, setZoom] = useState<[number, number] | null>(null);
  const [drag, setDrag] = useState<[number, number] | null>(null);
  const [pin, setPin] = useState<Pt | null>(null);
  const W = 1120, H = 300, P = { l: 64, r: 16, t: 16, b: 28 };
  const pts: Pt[] = [...sales.map((r) => ({ at: t(r.date), v: r.unit_base, kind: "sale" as const, row: r })),
    ...bills.map((r) => ({ at: t(r.date), v: r.unit_base, kind: "bill" as const, row: r }))].sort((a, b) => a.at - b.at);
  const all = [...sales, ...allBills].map((r) => t(r.date));
  const d0 = all.length ? Math.min(...all) : Date.now(), d1 = all.length ? Math.max(...all) : Date.now();
  const [z0, z1] = zoom ?? [d0 - DAY / 2, Math.max(d1, d0 + DAY) + DAY / 2];
  const priceAt = (l: LevelSteps, at: number) => [...l.steps].reverse().find((s) => t(s.date) <= at)?.price ?? null;
  const costAt = (at: number) => { const b = [...allBills].sort((a, c) => a.date.localeCompare(c.date)).filter((r) => t(r.date) <= at); return b.length ? b[b.length - 1].unit_base : null; };
  const visible = pts.filter((p) => p.at >= z0 && p.at <= z1);
  const seen = [...visible.map((p) => p.v), ...levels.flatMap((l) => [priceAt(l, z0), priceAt(l, z1), ...l.steps.filter((s) => t(s.date) >= z0 && t(s.date) <= z1).map((s) => s.price)]).filter((v): v is number => v !== null)];
  const lo0 = seen.length ? Math.min(...seen) : 0, hi0 = seen.length ? Math.max(...seen) : 1;
  const pad = (hi0 - lo0) * 0.08 || hi0 * 0.02 || 1;
  const lo = lo0 - pad, hi = hi0 + pad;
  const x = (at: number) => P.l + ((at - z0) / (z1 - z0)) * (W - P.l - P.r);
  const y = (v: number) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  const atX = (cx: number) => Math.max(z0, Math.min(z1, z0 + ((cx - P.l) / (W - P.l - P.r)) * (z1 - z0)));
  const toSvg = (e: React.MouseEvent<SVGSVGElement>) => { const r = e.currentTarget.getBoundingClientRect(); return ((e.clientX - r.left) / r.width) * W; };
  const nearest = (at: number) => visible.reduce<Pt | null>((b, p) => (!b || Math.abs(p.at - at) < Math.abs(b.at - at) ? p : b), null);
  const focus = hover === null ? null : nearest(hover);
  const steps = (l: LevelSteps) => {
    const s = l.steps.filter((x) => x.price !== null);
    const startV = priceAt(l, z0);
    const pp: [number, number | null][] = [...(startV !== null ? [[z0, startV] as [number, number]] : []), ...l.steps.filter((x) => t(x.date) > z0 && t(x.date) <= z1).map((x) => [t(x.date), x.price] as [number, number | null])];
    let d = "";
    pp.forEach(([at, v], i) => { if (v === null) return; const nx = pp[i + 1]?.[0] ?? z1; d += `M${x(at)},${y(v)} L${x(nx)},${y(v)} `; if (pp[i + 1] && pp[i + 1][1] !== null) d += `L${x(nx)},${y(pp[i + 1][1]!)} `; });
    return s.length ? d : "";
  };
  const billDays = [...new Map(bills.map((r) => [r.date, r])).values()];
  const costLine = [...billDays].sort((a, b) => a.date.localeCompare(b.date)).map((r, i) => `${i ? "L" : "M"}${x(t(r.date))},${y(r.unit_base)}`).join(" ");
  const dim = (k: string) => (hl && hl !== k ? 0.15 : 1);
  const ticks = Array.from({ length: 5 }, (_, i) => z0 + ((z1 - z0) * i) / 4);
  const s1 = (at: number) => (first ? priceAt(first, at) : null);
  if (!pts.length && !levels.length) return <p className="pp-none">{tx("nothingSold")}</p>;

  return (
    <div className="pp-chart">
      <div className="pp-chartbar">
        <span>{zoom ? `${dayName(z0 + DAY / 2)} – ${dayName(z1 - DAY / 2)}` : tx("dragHint")}</span>
        {zoom && <button type="button" className="pl-ghost ci-btn" onClick={() => setZoom(null)}>{tx("resetZoom")}</button>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" tabIndex={0} aria-label={tx("chartLabel")}
        onMouseMove={(e) => { const cx = toSvg(e); if (drag) setDrag([drag[0], atX(cx)]); setHover(cx >= P.l && cx <= W - P.r ? atX(cx) : null); }}
        onMouseLeave={() => { setHover(null); setDrag(null); }}
        onMouseDown={(e) => { const a = atX(toSvg(e)); setDrag([a, a]); }}
        onMouseUp={(e) => {
          if (drag && Math.abs(drag[1] - drag[0]) >= DAY * 1.5) setZoom([Math.min(...drag), Math.max(...drag)]);
          else { const n = nearest(atX(toSvg(e))); setPin(n && Math.abs(x(n.at) - toSvg(e)) < 18 ? n : null); }
          setDrag(null);
        }}
        onDoubleClick={() => setZoom(null)}
        onKeyDown={(e) => {
          if (!visible.length) return;
          const i = focus ? visible.indexOf(focus) : -1;
          if (e.key === "ArrowRight") { e.preventDefault(); setHover(visible[Math.min(visible.length - 1, i + 1)].at); }
          if (e.key === "ArrowLeft") { e.preventDefault(); setHover(visible[Math.max(0, i - 1)].at); }
          if (e.key === "Enter" && focus) setPin(focus);
          if (e.key === "Escape") { setPin(null); setZoom(null); }
        }}>
        <defs><clipPath id="pp-plot"><rect x={P.l} y={0} width={W - P.l - P.r} height={H - P.b} /></clipPath></defs>
        {[0, 1, 2, 3].map((i) => { const v = lo + ((hi - lo) * i) / 3; return <g key={i}><line x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} className="pp-grid" /><text x={P.l - 8} y={y(v) + 4} textAnchor="end" className="pp-ax">{short(v)}</text></g>; })}
        {ticks.map((a, i) => <text key={i} x={x(a)} y={H - 6} textAnchor={i === 0 ? "start" : i === 4 ? "end" : "middle"} className="pp-ax">{dayName(a)}</text>)}
        <g clipPath="url(#pp-plot)">
          {bills.length > 0 && <g opacity={dim("bought")}><path d={costLine} className="pp-cost" />{bills.map((r, i) => <rect key={i} x={x(t(r.date)) - 4} y={y(r.unit_base) - 4} width={8} height={8} rx={1.5} className="pp-bill" />)}</g>}
          {[...levels].reverse().map((l) => <path key={l.name} d={steps(l)} fill="none" stroke={l.ink} strokeWidth={hl === l.name ? 3.2 : 2} opacity={dim(l.name)} />)}
          {sales.length > 0 && <g opacity={dim("sold")}>{sales.map((r, i) => <circle key={i} cx={x(t(r.date))} cy={y(r.unit_base)} r={4} className="pp-sold" />)}</g>}
          {focus && <circle cx={x(focus.at)} cy={y(focus.v)} r={8} className="pp-ring" />}
          {pin && <circle cx={x(pin.at)} cy={y(pin.v)} r={9} className="pp-pinring" />}
          {drag && Math.abs(drag[1] - drag[0]) > DAY / 3 && <rect x={x(Math.min(...drag))} y={P.t} width={Math.abs(x(drag[1]) - x(drag[0]))} height={H - P.t - P.b} className="pp-brush" />}
        </g>
        {focus && !drag && <line x1={x(focus.at)} x2={x(focus.at)} y1={P.t} y2={H - P.b} className="pp-hl" />}
      </svg>
      {focus && !drag && (
        <div className={`pp-tip${x(focus.at) / W > 0.6 ? " left" : ""}`} style={{ left: `${(x(focus.at) / W) * 100}%` }}>
          <b>{dayName(focus.at)}</b>
          <span><i className={focus.kind === "sale" ? "sold" : "cost"} />{focus.kind === "sale" ? tx("soldAt") : tx("boughtAt")} {money(focus.v)} · {focus.row.partner}</span>
          {seeCost && focus.kind === "sale" && costAt(focus.at) !== null && <span><i className="cost" />{tx("costThen", { cost: money(costAt(focus.at)!), pct: (((focus.v - costAt(focus.at)!) / focus.v) * 100).toFixed(1) })}</span>}
          {levels.map((l) => { const v = priceAt(l, focus.at); return v === null ? null : <span key={l.name}><i style={{ background: l.ink }} />{l.name} {money(v)}</span>; })}
          <em>{tx("clickPin")}</em>
        </div>
      )}
      {pin && (
        <div className="pp-pin">
          <span className={`pp-lv ${pin.kind === "sale" ? "sale" : "buy"}`}>{pin.kind === "sale" ? tx("soldAt") : tx("boughtAt")}</span>
          <span><b>{money(pin.v)}</b><small>{dayName(pin.at)} · {pin.row.qty.toLocaleString("en-US")} {uom} · {pin.row.partner}</small></span>
          {pin.kind === "sale" && s1(pin.at) !== null && <span><small>{tx("vsLevel", { level: first!.name })}</small><b className={pin.v < s1(pin.at)! ? "down" : "up"}>{(((pin.v - s1(pin.at)!) / s1(pin.at)!) * 100).toFixed(1)}%</b></span>}
          {seeCost && pin.kind === "sale" && costAt(pin.at) !== null && <span><small>{tx("margin")}</small><b>{(((pin.v - costAt(pin.at)!) / pin.v) * 100).toFixed(1)}%</b></span>}
          {pin.row.disc_kind && <span><small>{tx("discount")}</small><b>{pin.row.disc_kind}</b></span>}
          <Link href={`/documents/${pin.row.doc_id}`}>{pin.row.doc_no} →</Link>
          <button type="button" className="pp-x" onClick={() => setPin(null)} aria-label={tx("unpin")}>×</button>
        </div>
      )}
    </div>
  );
}
