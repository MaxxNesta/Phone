"use client";

import Link from "next/link";
import { useState } from "react";
import { Users, Package, ShoppingBag, CircleDollarSign, ArrowUpRight, Download } from "lucide-react";
import type { SpaceConsignor } from "@/lib/consignment-space";

/**
 * The consignment space (2026-12-08), from the owner-approved preview in the
 * owner's reference style: white tiles with an icon ring and big light
 * numbers, one black band of dials (how much of each consignor's goods has
 * sold), a pastel yellow card for sales of their goods and a pastel blue one
 * for what is owed, then the chosen consignor's products and history.
 */
const TONES = ["#F2D98B", "#BFD2EE", "#E8A27F", "#B9DCC4", "#D9C3EC", "#F3C1C9"];
const money = (v: number) => Math.round(v).toLocaleString("en-US");
const short = (v: number) => (Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : Math.abs(v) >= 1e3 ? `${Math.round(v / 1e3)}K` : String(Math.round(v)));
const rule = (m: string, v: number) => (m === "PERCENTAGE" ? `${v}% of selling price` : `${money(v)} a unit`);
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

function Ring({ children }: { children: React.ReactNode }) { return <span className="csg-ic" aria-hidden="true">{children}</span>; }

function Dial({ pct, color }: { pct: number; color: string }) {
  return (
    <div className="csg-dial" style={{ ["--p" as string]: pct, ["--c" as string]: color }} aria-hidden="true">
      <i className="t1" /><i className="t2" /><i className="t3" /><i className="t4" /><i className="t5" /><i className="t6" />
      <div className="csg-dial-face"><span className="csg-dial-needle" /></div>
    </div>
  );
}

export function ConsignmentSpace({ consignors, month, weeks, canPay, seeMoney }: {
  consignors: SpaceConsignor[]; month: { value: number; share: number; units: number };
  weeks: { week: string; value: number }[]; canPay: boolean; seeMoney: boolean;
}) {
  const [pick, setPick] = useState("all");
  const [open, setOpen] = useState(consignors[0]?.id ?? "");
  const tone = (id: string) => TONES[Math.max(0, consignors.findIndex((c) => c.id === id)) % TONES.length];
  const onHand = consignors.reduce((a, c) => a + c.onHand, 0);
  const owed = consignors.reduce((a, c) => a + c.owed, 0);
  const paid = consignors.reduce((a, c) => a + c.paid, 0);
  const received = consignors.reduce((a, c) => a + c.received, 0);
  const sold = consignors.reduce((a, c) => a + c.sold, 0);
  const shown = pick === "all" ? consignors : consignors.filter((c) => c.id === pick);
  const sel = consignors.find((c) => c.id === open);
  const top = Math.max(1, ...weeks.map((w) => w.value));

  return (
    <div className="csg">
      <header className="csg-head">
        <div><h1>Consignment</h1><p>Goods suppliers leave with you. You pay only for what sells, and it sells at the till like anything else.</p></div>
        <div className="csg-acts">
          <a href="#agreements" className="csg-pill ghost">Agreements</a>
          <Link href="/inventory/consignment/receive" className="csg-pill"><Download size={16} aria-hidden="true" /> Receive goods</Link>
        </div>
      </header>

      <section className="csg-tiles">
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Users size={17} /></Ring><span>Consignors</span></div><b>{consignors.length}</b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Package size={17} /></Ring><span>On hand, theirs</span></div><b>{money(onHand)}<small>units</small></b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><ShoppingBag size={17} /></Ring><span>Sold this month</span></div>
          <b>{seeMoney ? short(month.value) : money(month.units)}<small>{seeMoney ? "MMK" : "units"}</small></b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><CircleDollarSign size={17} /></Ring><span>Owed now</span></div>
          <b>{seeMoney ? short(owed) : "—"}<small>{seeMoney ? "MMK" : ""}</small></b></div>
      </section>

      {consignors.length === 0 ? (
        <section className="csg-card csg-empty">
          <b>No consigned goods yet</b>
          <p>Make an agreement with a supplier below (what you pay them for each product), then receive their goods.</p>
        </section>
      ) : (<>
        <section className="csg-band" aria-label="Consignors">
          <div className="csg-band-h">
            <span className="csg-band-t"><Ring><Users size={17} /></Ring>Consignors</span>
            <div className="csg-chips" role="group" aria-label="Show">
              {[["all", "All"], ...consignors.map((c) => [c.id, c.name.split(" ")[0]])].map(([k, l]) =>
                <button key={k} type="button" aria-pressed={pick === k} className={pick === k ? "on" : ""} onClick={() => setPick(k)}>{l}</button>)}
            </div>
            <span className="csg-band-n"><b>{received ? Math.round((sold / received) * 100) : 0}</b>% sold</span>
          </div>
          <div className="csg-dials">
            {shown.map((c) => {
              const pct = c.received ? Math.round((c.sold / c.received) * 100) : 0;
              return (
                <button key={c.id} type="button" className={`csg-dcard${open === c.id ? " on" : ""}`} aria-pressed={open === c.id} onClick={() => setOpen(c.id)}>
                  <span className="csg-dpct">{pct}<small>%</small></span>
                  <Dial pct={pct} color={tone(c.id)} />
                  <span className="csg-dname">{c.name}</span>
                  <span className="csg-dsub">{money(c.sold)} of {money(c.received)} sold{seeMoney && c.owed > 0 ? ` · owe ${short(c.owed)}` : ""}</span>
                </button>);
            })}
          </div>
        </section>

        {seeMoney && (
          <div className="csg-pair">
            <section className="csg-card yellow">
              <div className="csg-card-h"><span className="csg-card-t"><Ring><ShoppingBag size={17} /></Ring>Sales of their goods</span><span className="csg-sub">This month</span></div>
              <div className="csg-rev">
                <div><small>Sold for</small><b>{money(month.value)}<i> MMK</i></b></div>
                <dl><dt>Your margin</dt><dd>{short(month.value - month.share)}</dd><dt>Their share</dt><dd>{short(month.share)}</dd><dt>Units sold</dt><dd>{money(month.units)}</dd></dl>
              </div>
              {weeks.length > 0 ? <>
                <div className="csg-bars" aria-label="Sales of consigned goods by week">{weeks.map((w, i) =>
                  <span key={w.week} title={`Week of ${day(w.week)}: ${money(w.value)} MMK`} style={{ height: `${Math.max(4, (w.value / top) * 100)}%` }} className={i >= weeks.length - 3 ? "dots" : ""} />)}</div>
                <div className="csg-bars-x"><span>{day(weeks[0].week)}</span><span>{day(weeks[weeks.length - 1].week)}</span></div>
              </> : <p className="csg-fine">No sales of consigned goods in the last eight weeks.</p>}
            </section>
            <section className="csg-card blue">
              <div className="csg-card-h"><span className="csg-card-t"><Ring><CircleDollarSign size={17} /></Ring>Owed to consignors</span>
                {canPay && <Link href="/payables/pay" className="csg-round" aria-label="Pay a consignor"><ArrowUpRight size={18} color="#fff" /></Link>}</div>
              <div className="csg-arc">
                <svg viewBox="0 0 220 120" aria-hidden="true">
                  <path d="M20 110 A90 90 0 0 1 200 110" className="a0" />
                  {paid > 0 && <path d="M20 110 A90 90 0 0 1 200 110" className="a1" strokeDasharray={`${(paid / (paid + owed)) * 283} 283`} />}
                </svg>
                <div><b>{short(owed)}</b><small>to pay now</small></div>
              </div>
              <div className="csg-arc-legend">
                <span><b>{short(paid)}</b><small><i className="dot navy" />Paid</small></span>
                <span><b>{short(owed)}</b><small><i className="dot white" />Owed</small></span>
                <span><b>{consignors.filter((c) => c.owed > 0).length}</b><small><i className="dot coral" />To pay</small></span>
              </div>
            </section>
          </div>)}

        {sel && (
          <section className="csg-card">
            <div className="csg-card-h">
              <span className="csg-card-t"><Ring><Users size={17} /></Ring>{sel.name}</span>
              <span className="csg-sub">{sel.since ? `Since ${day(sel.since)}` : ""}{seeMoney ? ` · billed ${money(sel.billed)} · owe ${money(sel.owed)} MMK` : ""}{sel.sellFirst ? ` · sells ${sel.sellFirst === "OWN" ? "your own" : "theirs"} first` : ""}</span>
              {canPay && seeMoney && sel.owed > 0 && <Link className="csg-pill sm" href={`/payables/pay?partner=${sel.id}`}>Pay {short(sel.owed)}</Link>}
            </div>
            <div className="csg-tablewrap"><table className="csg-table">
              <thead><tr><th>Product</th><th>You pay them</th><th className="n">Received</th><th className="n">Sold</th><th className="n">On hand</th>{seeMoney && <th className="n">Billed for sold</th>}</tr></thead>
              <tbody>{sel.lines.map((l) => (
                <tr key={l.itemId + l.method + l.value}><td><b>{l.name}</b><small>{l.code}</small></td><td>{rule(l.method, l.value)}</td>
                  <td className="n">{money(l.received)}</td><td className="n">{money(l.sold)}</td><td className="n"><b>{money(l.onHand)}</b></td>
                  {seeMoney && <td className="n">{money(l.billed)}</td>}</tr>))}</tbody>
            </table></div>
            {sel.history.length > 0 && (
              <div className="csg-hist">{sel.history.map((h) => (
                <div key={h.id} className="csg-hrow"><time>{day(h.at)}</time>
                  <span className={`csg-tag ${h.kind === "PAID" ? "paid" : h.kind === "BILLED" ? "billed" : "in"}`}>{h.kind === "RECEIVED" ? "Received" : h.kind === "BILLED" ? "Billed" : "Paid"}</span>
                  <Link href={`/documents/${h.id}`}>{h.no}{h.kind === "RECEIVED" ? ` · ${money(h.units)} units` : ""}</Link>
                  <em>{seeMoney && h.amount ? (h.kind === "PAID" ? `−${money(h.amount)}` : money(h.amount)) : ""}</em></div>))}</div>)}
          </section>)}
      </>)}
    </div>
  );
}
