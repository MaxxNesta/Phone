"use client";

import Link from "next/link";
import { useState } from "react";
import { Users, Package, ShoppingBag, CircleDollarSign, ArrowUpRight, Download } from "lucide-react";
import type { SpaceConsignor } from "@/lib/consignment-space";
import { useTranslations } from "next-intl";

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
  const t = useTranslations("consignmentSpace");
  const rule = (m: string, v: number) => (m === "PERCENTAGE" ? t("rulePct", { v }) : t("ruleFixed", { v: money(v) }));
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
        <div><h1>{t("title")}</h1><p>{t("sub")}</p></div>
        <div className="csg-acts">
          <a href="#agreements" className="csg-pill ghost">{t("agreements")}</a>
          <Link href="/inventory/consignment/receive" className="csg-pill"><Download size={16} aria-hidden="true" /> {t("receive")}</Link>
        </div>
      </header>

      <section className="csg-tiles">
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Users size={17} /></Ring><span>{t("consignors")}</span></div><b>{consignors.length}</b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><Package size={17} /></Ring><span>{t("onHandTheirs")}</span></div><b>{money(onHand)}<small>{t("units")}</small></b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><ShoppingBag size={17} /></Ring><span>{t("soldThisMonth")}</span></div>
          <b>{seeMoney ? short(month.value) : money(month.units)}<small>{seeMoney ? "MMK" : t("units")}</small></b></div>
        <div className="csg-tile"><div className="csg-tile-h"><Ring><CircleDollarSign size={17} /></Ring><span>{t("owedNow")}</span></div>
          <b>{seeMoney ? short(owed) : "—"}<small>{seeMoney ? "MMK" : ""}</small></b></div>
      </section>

      {consignors.length === 0 ? (
        <section className="csg-card csg-empty">
          <b>{t("emptyTitle")}</b>
          <p>{t("emptyText")}</p>
        </section>
      ) : (<>
        <section className="csg-band" aria-label={t("consignors")}>
          <div className="csg-band-h">
            <span className="csg-band-t"><Ring><Users size={17} /></Ring>{t("consignors")}</span>
            <div className="csg-chips" role="group" aria-label={t("show")}>
              {[["all", t("all")], ...consignors.map((c) => [c.id, c.name.split(" ")[0]])].map(([k, l]) =>
                <button key={k} type="button" aria-pressed={pick === k} className={pick === k ? "on" : ""} onClick={() => setPick(k)}>{l}</button>)}
            </div>
            <span className="csg-band-n">{t.rich("pctSold", { pct: received ? Math.round((sold / received) * 100) : 0, b: (ch) => <b>{ch}</b> })}</span>
          </div>
          <div className="csg-dials">
            {shown.map((c) => {
              const pct = c.received ? Math.round((c.sold / c.received) * 100) : 0;
              return (
                <button key={c.id} type="button" className={`csg-dcard${open === c.id ? " on" : ""}`} aria-pressed={open === c.id} onClick={() => setOpen(c.id)}>
                  <span className="csg-dpct">{pct}<small>%</small></span>
                  <Dial pct={pct} color={tone(c.id)} />
                  <span className="csg-dname">{c.name}</span>
                  <span className="csg-dsub">{t("soldOf", { sold: money(c.sold), received: money(c.received) })}{seeMoney && c.owed > 0 ? t("owe", { amount: short(c.owed) }) : ""}</span>
                </button>);
            })}
          </div>
        </section>

        {seeMoney && (
          <div className="csg-pair">
            <section className="csg-card yellow">
              <div className="csg-card-h"><span className="csg-card-t"><Ring><ShoppingBag size={17} /></Ring>{t("salesOfTheirs")}</span><span className="csg-sub">{t("thisMonth")}</span></div>
              <div className="csg-rev">
                <div><small>{t("soldFor")}</small><b>{money(month.value)}<i> MMK</i></b></div>
                <dl><dt>{t("yourMargin")}</dt><dd>{short(month.value - month.share)}</dd><dt>{t("theirShare")}</dt><dd>{short(month.share)}</dd><dt>{t("unitsSold")}</dt><dd>{money(month.units)}</dd></dl>
              </div>
              {weeks.length > 0 ? <>
                <div className="csg-bars" aria-label={t("barsAria")}>{weeks.map((w, i) =>
                  <span key={w.week} title={t("weekTitle", { day: day(w.week), amount: money(w.value) })} style={{ height: `${Math.max(4, (w.value / top) * 100)}%` }} className={i >= weeks.length - 3 ? "dots" : ""} />)}</div>
                <div className="csg-bars-x"><span>{day(weeks[0].week)}</span><span>{day(weeks[weeks.length - 1].week)}</span></div>
              </> : <p className="csg-fine">{t("noSales")}</p>}
            </section>
            <section className="csg-card blue">
              <div className="csg-card-h"><span className="csg-card-t"><Ring><CircleDollarSign size={17} /></Ring>{t("owedToConsignors")}</span>
                {canPay && <Link href="/payables/pay" className="csg-round" aria-label={t("payAConsignor")}><ArrowUpRight size={18} color="#fff" /></Link>}</div>
              <div className="csg-arc">
                <svg viewBox="0 0 220 120" aria-hidden="true">
                  <path d="M20 110 A90 90 0 0 1 200 110" className="a0" />
                  {paid > 0 && <path d="M20 110 A90 90 0 0 1 200 110" className="a1" strokeDasharray={`${(paid / (paid + owed)) * 283} 283`} />}
                </svg>
                <div><b>{short(owed)}</b><small>{t("toPayNow")}</small></div>
              </div>
              <div className="csg-arc-legend">
                <span><b>{short(paid)}</b><small><i className="dot navy" />{t("paid")}</small></span>
                <span><b>{short(owed)}</b><small><i className="dot white" />{t("owed")}</small></span>
                <span><b>{consignors.filter((c) => c.owed > 0).length}</b><small><i className="dot coral" />{t("toPay")}</small></span>
              </div>
            </section>
          </div>)}

        {sel && (
          <section className="csg-card">
            <div className="csg-card-h">
              <span className="csg-card-t"><Ring><Users size={17} /></Ring>{sel.name}</span>
              <span className="csg-sub">{sel.since ? t("since", { day: day(sel.since) }) : ""}{seeMoney ? t("billedOwe", { billed: money(sel.billed), owed: money(sel.owed) }) : ""}{sel.sellFirst ? (sel.sellFirst === "OWN" ? t("sellsOwnFirst") : t("sellsTheirsFirst")) : ""}</span>
              {canPay && seeMoney && sel.owed > 0 && <Link className="csg-pill sm" href={`/payables/pay?partner=${sel.id}`}>{t("pay", { amount: short(sel.owed) })}</Link>}
            </div>
            <div className="csg-tablewrap"><table className="csg-table">
              <thead><tr><th>{t("colProduct")}</th><th>{t("colYouPay")}</th><th className="n">{t("colReceived")}</th><th className="n">{t("colSold")}</th><th className="n">{t("colOnHand")}</th>{seeMoney && <th className="n">{t("colBilled")}</th>}</tr></thead>
              <tbody>{sel.lines.map((l) => (
                <tr key={l.itemId + l.method + l.value}><td><b>{l.name}</b><small>{l.code}</small></td><td>{rule(l.method, l.value)}</td>
                  <td className="n">{money(l.received)}</td><td className="n">{money(l.sold)}</td><td className="n"><b>{money(l.onHand)}</b></td>
                  {seeMoney && <td className="n">{money(l.billed)}</td>}</tr>))}</tbody>
            </table></div>
            {sel.history.length > 0 && (
              <div className="csg-hist">{sel.history.map((h) => (
                <div key={h.id} className="csg-hrow"><time>{day(h.at)}</time>
                  <span className={`csg-tag ${h.kind === "PAID" ? "paid" : h.kind === "BILLED" ? "billed" : "in"}`}>{h.kind === "RECEIVED" ? t("colReceived") : h.kind === "BILLED" ? t("billed") : t("paid")}</span>
                  <Link href={`/documents/${h.id}`}>{h.no}{h.kind === "RECEIVED" ? t("nUnits", { n: money(h.units) }) : ""}</Link>
                  <em>{seeMoney && h.amount ? (h.kind === "PAID" ? `−${money(h.amount)}` : money(h.amount)) : ""}</em></div>))}</div>)}
          </section>)}
      </>)}
    </div>
  );
}
