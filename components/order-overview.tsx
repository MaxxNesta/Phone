"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { money } from "@/lib/format";
import { InvoiceListLink as ToList, LIST_ID } from "@/components/invoice-overview";
import { useTranslations } from "next-intl";

/**
 * The top of the sales and purchase order lists (2026-12-05, after the
 * owner's "Investment Intelligence" and "Orbit" references). Calmer than the
 * invoice lists: an order has no money due, only goods to hand over. A dark
 * card with what was ordered over the period (striped area) and what of it
 * has been delivered (dashed line); four small tiles each with a mini chart;
 * a donut of where the orders stand; and, beside the list, what to deliver
 * next by needed-by date. A point on the chart picks its day or week for the
 * list, as a bar does on the invoice lists.
 */
export type OrderSlot = { from: string; to: string; label: string; n: number; value: number; done: number };
export type OrderNext = { id: string; no: string; name: string; partnerId: string; left: number; qty: number; need: string | null; late: boolean; href: string };

const short = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M`;
  return a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};
const HUE = ["#DCD7FA", "#F8D9C2", "#CDE7D8", "#F6DCE4", "#D6E2F4"];
const hueOf = (id: string) => HUE[[...id].reduce((t, c) => t + c.charCodeAt(0), 0) % HUE.length];
const initials = (name: string) => name.replace(/\(.*?\)/g, " ").split(/\s+/).filter((w) => /\p{L}|\d/u.test(w[0] ?? "")).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "·";
const dayLabel = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
const COL: Record<string, string> = { FULFILLED: "var(--blue)", PARTIALLY_FULFILLED: "#7A6FE0", OPEN: "#C9C2F0", DRAFT: "color-mix(in srgb, var(--ink) 12%, var(--surface))" };
const showList = () => document.getElementById(LIST_ID)?.scrollIntoView({ behavior: "smooth", block: "start" });

export function OrderOverview({ sales, slots, unit, count, value, done, prevPct, waitValue, waitPart, waitOpen, units, unitsDone, mix, labels, hrefs, pick }: {
  sales: boolean; slots: OrderSlot[]; unit: "day" | "week" | "month";
  count: number; value: number; done: number; prevPct: number | null;
  waitValue: number; waitPart: number; waitOpen: number; units: number; unitsDone: number;
  mix: { status: string; n: number }[]; labels: Record<string, string>;
  hrefs: Record<string, string>;
  pick: { from: string; to: string } | null;
}) {
  const t = useTranslations("orderOverview");
  const router = useRouter();
  const [busy, start] = useTransition();
  const [hover, setHover] = useState<number | null>(null);
  const nav = (patch: Record<string, string | null>) => {
    const u = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(patch)) { if (v) u.set(k, v); else u.delete(k); }
    u.delete("page");
    const qs = u.toString();
    start(() => router.replace(`${window.location.pathname}${qs ? `?${qs}` : ""}`, { scroll: false }));
  };
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } if (pick) showList(); }, [pick?.from, pick?.to]); // eslint-disable-line react-hooks/exhaustive-deps

  const delivered = sales ? t("deliveredLc") : t("receivedLc");
  const unitWord = unit === "day" ? t("unitDay") : unit === "week" ? t("unitWeek") : t("unitMonth");
  const picked = pick ? slots.find((s) => s.from === pick.from && s.to === pick.to) ?? null : null;
  const focus = (hover !== null ? slots[hover] : null) ?? picked;

  // The chart: a smooth line through each slot, the area under it striped.
  const W = 600, H = 170;
  const vmax = Math.max(1, ...slots.map((s) => s.value));
  const x = (i: number) => (slots.length > 1 ? (i / (slots.length - 1)) * W : W / 2);
  const y = (v: number) => H - 6 - (v / vmax) * (H - 20);
  const curve = (vals: number[]) => vals.map((v, i) => {
    if (i === 0) return `M${x(0).toFixed(1)},${y(v).toFixed(1)}`;
    const cx = (x(i - 1) + x(i)) / 2;
    return `C${cx.toFixed(1)},${y(vals[i - 1]).toFixed(1)} ${cx.toFixed(1)},${y(v).toFixed(1)} ${x(i).toFixed(1)},${y(v).toFixed(1)}`;
  }).join(" ");
  const top = curve(slots.map((s) => s.value));
  const line = curve(slots.map((s) => s.done));
  const at = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(slots.length - 1, Math.round(((e.clientX - r.left) / r.width) * (slots.length - 1))));
  };

  // Tiles: the last twelve slots for their mini charts.
  const mini = slots.slice(-12);
  const nmax = Math.max(1, ...mini.map((s) => s.n)), mvmax = Math.max(1, ...mini.map((s) => s.value));
  const fill = units > 0 ? Math.round((unitsDone / units) * 100) : 0;
  const total = Math.max(1, mix.reduce((t, m) => t + m.n, 0));
  let acc = 0;
  const ring = mix.map((m) => { const a = acc; acc += (m.n / total) * 100; return `${COL[m.status]} ${a}% ${acc}%`; }).join(", ");
  const fulfilledN = mix.find((m) => m.status === "FULFILLED")?.n ?? 0;

  return (
    <div className="od-top" aria-busy={busy || undefined}>
      <section className="od-dark">
        <div className="od-dark-head"><span>{t("ordered")}{focus ? ` · ${focus.label}` : ""}</span><span className="od-dark-leg"><i className="a" />{t("ordered")}<i className="l" />{sales ? t("delivered") : t("received")}</span></div>
        <div className="od-dark-num">
          <b>{money(focus ? focus.value : value)}<small>MMK</small></b>
          <span>{focus ? t("focusLine", { orders: t("orders", { n: focus.n }), amount: short(focus.done), done: delivered }) : t("soFarLine", { orders: t("orders", { n: count }), amount: short(done), done: delivered })}</span>
        </div>
        {slots.length > 0 && count > 0 ? (
          <>
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="od-chart" role="img" aria-label={t("chartLabel", { done: delivered, unit: unitWord })}
              onPointerLeave={() => setHover(null)} onPointerMove={(e) => setHover(at(e))}
              onClick={(e) => { const s = slots[at(e)]; if (!s?.n) return; nav({ pick: picked === s ? null : `${s.from}_${s.to}` }); }}>
              <defs><pattern id="od-stripe" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="2.2" height="6" fill="rgba(201,194,240,.75)" /></pattern></defs>
              <path d={`${top} L${W},${H} L0,${H} Z`} fill="url(#od-stripe)" />
              <path d={top} fill="none" stroke="rgba(201,194,240,.9)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
              <path d={line} fill="none" stroke="#9FE3B9" strokeWidth="2" strokeDasharray="5 5" vectorEffect="non-scaling-stroke" />
              {picked && <line x1={x(slots.indexOf(picked))} x2={x(slots.indexOf(picked))} y1="0" y2={H} stroke="#fff" strokeWidth="2" vectorEffect="non-scaling-stroke" />}
              {hover !== null && <line x1={x(hover)} x2={x(hover)} y1="0" y2={H} stroke="rgba(255,255,255,.4)" vectorEffect="non-scaling-stroke" />}
            </svg>
            <div className="od-axis"><span>{slots[0].label}</span><span>{t("clickPoint")}</span><span>{slots[slots.length - 1].label}</span></div>
          </>
        ) : <p className="od-empty">{t("noOrders")}</p>}
        {pick && <button type="button" className="od-whole" onClick={() => nav({ pick: null })}><X size={13} aria-hidden="true" /> {t("wholePeriod")}</button>}
      </section>

      <div className="od-tiles">
        <div className="od-tile"><small>{t("ordersTile")}</small><b>{count.toLocaleString("en-US")}</b>
          {prevPct !== null && <em className={prevPct >= 0 ? "up" : "dn"}>{prevPct >= 0 ? "↑" : "↓"} {t("onPrev", { pct: Math.abs(prevPct) })}</em>}
          <span className="od-dots" aria-hidden="true">{mini.map((s, i) => <span key={i}>{Array.from({ length: 5 }, (_, j) => <i key={j} className={j < Math.round((s.n / nmax) * 5) ? "on" : undefined} />)}</span>)}</span></div>
        <div className="od-tile"><small>{t("orderValue")}</small><b>{short(value)}</b>
          <span className="od-bars" aria-hidden="true">{mini.map((s, i) => <i key={i} style={{ height: `${Math.max(6, (s.value / mvmax) * 100)}%` }} />)}</span></div>
        <ToList href={hrefs.waiting} className="od-tile od-tile-link"><small>{sales ? t("waitingDelivered") : t("waitingReceived")}</small><b>{short(waitValue)}</b><em className="mute">{t("orders", { n: waitPart + waitOpen })}</em>
          {waitPart + waitOpen > 0 && <span className="od-seg" aria-hidden="true"><i style={{ flexGrow: waitPart }} className="p" /><i style={{ flexGrow: waitOpen }} className="o" /></span>}
          <span className="od-seg-leg">{t("partNotStarted", { part: waitPart, open: waitOpen })}</span></ToList>
        <div className="od-tile"><small>{sales ? t("delivered") : t("received")}</small><b>{fill}<span className="od-of"> / 100</span></b><em className="mute">{t("ofUnitsOrdered")}</em>
          <span className="od-meter" aria-hidden="true">{Array.from({ length: 20 }, (_, i) => <i key={i} className={i < Math.round(fill / 5) ? "on" : undefined} />)}</span></div>
      </div>

      <section className="pl-main od-donut">
        <h2>{t("whereStand")}</h2>
        <div className="od-ring" style={{ background: count ? `conic-gradient(${ring})` : undefined }} role="img" aria-label={t("pctDone", { pct: Math.round((fulfilledN / total) * 100), done: delivered })}>
          <span><b>{Math.round((fulfilledN / total) * 100)}%</b><small>{delivered}</small></span>
        </div>
        <div className="od-ring-leg">
          {mix.map((m) => (
            <ToList key={m.status} href={hrefs[m.status]} className="od-leg-row"><i style={{ background: COL[m.status] }} />{labels[m.status]}<b>{m.n}</b></ToList>
          ))}
        </div>
      </section>
    </div>
  );
}

/** What to hand over next, by needed-by date, beside the list. */
export function OrdersUpNext({ sales, rows, lateN, action, allHref, lateHref }: {
  sales: boolean; rows: OrderNext[]; lateN: number; action: string; allHref: string | null; lateHref: string;
}) {
  const t = useTranslations("orderOverview");
  return (
    <aside className="od-next">
      <div className="od-next-head"><h2>{t("upNext")}</h2><span className="pl-muted">{t("byNeededBy")}</span></div>
      {rows.length === 0 && <p className="pl-muted od-none">{sales ? t("nothingDelivered") : t("nothingReceived")}</p>}
      {rows.map((o) => (
        <div key={o.id} className="od-next-row">
          <span className="pl-av" style={{ background: hueOf(o.partnerId) }} aria-hidden="true">{initials(o.name)}</span>
          <span className="od-next-who" title={o.no}><b>{o.name}</b><small>{t("leftOf", { left: o.left.toLocaleString("en-US"), qty: o.qty.toLocaleString("en-US") })}</small></span>
          <span className={`od-when${o.late ? " late" : ""}`}>{o.need ? dayLabel(o.need) : "—"}</span>
          <Link href={o.href} className="btn ghost tiny">{action}</Link>
        </div>
      ))}
      {lateN > 0 && <ToList href={lateHref} className="od-note">{t("lateNote", { n: lateN })}</ToList>}
      {allHref && <Link href={allHref} className="pl-export od-all">{sales ? t("openDeliveries") : t("openReceipts")}</Link>}
    </aside>
  );
}
