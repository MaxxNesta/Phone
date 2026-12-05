"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight } from "lucide-react";
import { money } from "@/lib/format";
import { DateFilter, type DateRange } from "@/components/date-filter";
import type { Overview } from "@/lib/invoice-overview";

/**
 * The top of the sales and purchase invoice lists (2026-12-05, after the
 * owner's references): the period filter for the whole page, four cards that
 * open the list at a status, a bar a day (or week, or month) with what was
 * collected solid and what is still to collect hatched, the cobalt card for
 * what is still owed, the top customers or suppliers and where the period
 * stands. Every figure arrives worked out from the rows the list matched.
 */
const short = (n: number) => {
  const a = Math.abs(n), s = n < 0 ? "−" : "";
  if (a >= 1e9) return `${s}${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}${(a / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M`;
  return a >= 1e3 ? `${s}${Math.round(a / 1e3)}K` : `${s}${Math.round(a)}`;
};
const HUE = ["#DCD7FA", "#F8D9C2", "#CDE7D8", "#F6DCE4", "#D6E2F4"];
const hueOf = (id: string) => HUE[[...id].reduce((t, c) => t + c.charCodeAt(0), 0) % HUE.length];
const initials = (name: string) => name.replace(/\(.*?\)/g, " ").split(/\s+/).filter((w) => /\p{L}|\d/u.test(w[0] ?? "")).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "·";

/** Change the address, keeping every other parameter; back to page 1. */
function useNav() {
  const router = useRouter();
  const [busy, start] = useTransition();
  const nav = (patch: Record<string, string | null>) => {
    const u = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(patch)) { if (v) u.set(k, v); else u.delete(k); }
    u.delete("page");
    const qs = u.toString();
    start(() => router.replace(`${window.location.pathname}${qs ? `?${qs}` : ""}`, { scroll: false }));
  };
  return { nav, busy };
}

/** The period for the whole page, written where the list already reads it (dp, dfrom, dto). */
export function InvoicePeriod({ label, value }: { label: string; value: DateRange }) {
  const { nav } = useNav();
  const [v, setV] = useState(value);
  return (
    <div className="pl-seg iv-period"><small>{label}</small>
      <DateFilter value={v} onChange={(d) => {
        setV(d);
        // A custom range waits for at least one day before it narrows anything.
        if (d.preset === "custom" && !d.from && !d.to) return;
        nav({ dp: d.preset || null, dfrom: d.preset === "custom" ? d.from || null : null, dto: d.preset === "custom" ? d.to || null : null });
      }} />
    </div>
  );
}

export function InvoiceOverview({ sales, ov, prevPct, prevName, received, adv, hrefs, active, statusLabel, partnerBase, channelLabel }: {
  sales: boolean; ov: Overview;
  /** Change on the period before, in percent; null when there is nothing to compare. */
  prevPct: number | null; prevName: string;
  received: number; adv: number;
  hrefs: { all: string; paid: string; open: string; overdue: string; pay: string; status: Record<string, string> };
  active: string;
  statusLabel: Record<string, string>;
  /** The list narrowed to one partner, with the id appended. */
  partnerBase: string;
  channelLabel?: Record<string, string>;
}) {
  const { nav, busy } = useNav();
  const [hover, setHover] = useState<number | null>(null);
  const docs = sales ? "invoices" : "bills";
  const still = sales ? "Still to collect" : "Still to pay";
  const collected = ov.total > 0.005 ? Math.round(((ov.total - ov.owed) / ov.total) * 100) : 0;
  const dmax = Math.max(1, ...ov.buckets.map((b) => b.total));
  const hb = hover === null ? null : ov.buckets[hover];
  const mixMax = Math.max(1, ...ov.mix.map((x) => x.total));

  return (
    <div className="iv-over" aria-busy={busy || undefined}>
      <div className="iv-cards">
        <Link href={hrefs.all} className={`iv-card${active === "" ? " on" : ""}`}>
          <span className="iv-card-top"><small>{sales ? "Invoices" : "Bills"}</small><span className="cb-arrow" aria-hidden="true"><ArrowUpRight size={13} /></span></span>
          <b>{ov.count.toLocaleString("en-US")}</b>
          <span className="iv-card-foot"><span>{short(ov.total)}</span>{prevPct !== null && <em className={`cb-tag ${prevPct >= 0 ? "b" : "q"}`} title={`On ${prevName}`}>{prevPct >= 0 ? "▲" : "▼"} {Math.abs(prevPct)}%</em>}</span>
        </Link>
        <Link href={hrefs.paid} className={`iv-card${active === "PAID" ? " on" : ""}`}>
          <span className="iv-card-top"><small>{sales ? "Received" : "Paid"}</small><span className="cb-arrow" aria-hidden="true"><ArrowUpRight size={13} /></span></span>
          <b>{short(received)}</b>
          <span className="iv-card-foot"><span>{adv > 0.005 ? `+ ${short(adv)} from advances` : `of ${short(ov.total)}`}</span><em className="cb-tag b">{collected}% {sales ? "collected" : "paid"}</em></span>
        </Link>
        <Link href={hrefs.open} className={`iv-card${active === "OPEN" ? " on" : ""}`}>
          <span className="iv-card-top"><small>Outstanding</small><span className="cb-arrow" aria-hidden="true"><ArrowUpRight size={13} /></span></span>
          <b>{short(ov.owed)}</b>
          <span className="iv-card-foot"><span>{ov.openN.toLocaleString("en-US")} {docs} open</span></span>
        </Link>
        <Link href={hrefs.overdue} className={`iv-card${active === "OVERDUE" ? " on" : ""}`}>
          <span className="iv-card-top"><small>Overdue</small><span className="cb-arrow" aria-hidden="true"><ArrowUpRight size={13} /></span></span>
          <b className={ov.overdue > 0.005 ? "bad" : undefined}>{short(ov.overdue)}</b>
          <span className="iv-card-foot"><span>{ov.overdueN.toLocaleString("en-US")} past their due date</span>{ov.overdue > 0.005 && <em className="cb-tag l">{sales ? "Needs a call" : "Due to pay"}</em>}</span>
        </Link>
      </div>

      <div className="cb-top">
        <section className="pl-main iv-hero">
          <div className="pl-head">
            <div><h2>{sales ? "Invoiced" : "Billed"}</h2><p>A bar a {ov.unit}: {sales ? "collected" : "paid"} solid, {still.toLowerCase()} hatched · click one to narrow the page to it</p></div>
            <span className="ci-legend" aria-hidden="true"><i className="c" />{sales ? "Collected" : "Paid"}<i className="iv-h" />{still}</span>
          </div>
          <div className="iv-hero-row">
            <div className="cb-bal-num">
              <span className="bh-big">{money(hb ? hb.total : ov.total)}<small>MMK</small></span>
              <span className="cb-bal-k">{hb ? `${hb.label} · ${hb.n} ${docs} · ${short(hb.owed)} ${still.toLowerCase()}` : `${ov.count.toLocaleString("en-US")} ${docs} · ${collected}% ${sales ? "collected" : "paid"} so far`}</span>
            </div>
            {ov.buckets.length > 0 && ov.count > 0 ? (
              <div className="iv-chart">
                {ov.groups.length > 0 && (
                  <div className="iv-wks">{ov.groups.map((g, i) => (
                    <span key={i} style={{ flex: g.n }} title={`${g.name}: ${g.pct ?? 0}% ${sales ? "collected" : "paid"}`}>{g.n >= 3 && <><small>{g.name}</small><b>{g.pct === null ? "—" : `${g.pct}%`}</b></>}</span>
                  ))}</div>
                )}
                <div className="iv-bars" onPointerLeave={() => setHover(null)} role="group" aria-label={`${sales ? "Invoiced" : "Billed"} by ${ov.unit}`}>
                  {ov.buckets.map((b, i) => (
                    <button key={b.from} type="button" className={hover === i ? "hv" : undefined}
                      style={{ height: `${Math.max(b.total ? 4 : 1, (b.total / dmax) * 100)}%` }}
                      onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                      onClick={() => nav({ dp: "custom", dfrom: b.from, dto: b.to })}
                      aria-label={`${b.label}: ${money(b.total)}, ${money(b.owed)} ${still.toLowerCase()}`}>
                      {b.total > 0.005 && <><i className="paid" style={{ height: `${((b.total - b.owed) / b.total) * 100}%` }} /><i className="owed" style={{ height: `${(b.owed / b.total) * 100}%` }} /></>}
                    </button>
                  ))}
                </div>
                <div className="cb-axis iv-axis"><span>{ov.buckets[0].label}</span><span>{ov.buckets[ov.buckets.length - 1].label}</span></div>
              </div>
            ) : <p className="ci-empty">No {docs} in this period.</p>}
          </div>
        </section>

        <section className="pl-dark iv-dark">
          <span className="pl-dark-k">{still}</span>
          <div className="iv-ring-row">
            <span className="pl-bignum">{money(ov.owed)}<small>MMK</small></span>
            <span className="iv-ring" style={{ ["--p" as string]: `${collected}%` }} role="img" aria-label={`${collected}% ${sales ? "collected" : "paid"}`}><b>{collected}%</b><small>{sales ? "collected" : "paid"}</small></span>
          </div>
          <div className="iv-dark-boxes">
            <span><small>Overdue</small><b>{short(ov.overdue)}</b></span>
            <span><small>Not yet due</small><b>{short(ov.owed - ov.overdue)}</b></span>
          </div>
          <span className="pl-dark-s">{ov.overdueN.toLocaleString("en-US")} {docs} past due{ov.oldest > 0 ? ` · oldest ${ov.oldest} days` : ""}</span>
          <Link href={hrefs.pay} className="iv-dark-btn">{sales ? "Receive payment" : "Pay supplier"}</Link>
        </section>
      </div>

      <div className="iv-two">
        <section className="pl-main cb-src">
          <h2>Top {sales ? "customers" : "suppliers"}</h2>
          {ov.top.length ? ov.top.map((t, i) => (
            <Link key={t.id} href={`${partnerBase}${t.id}`} className="cb-src-row iv-top">
              <span className="pl-who"><span className="pl-av" style={{ background: hueOf(t.id) }} aria-hidden="true">{initials(t.name)}</span>
                <span><b>{t.name}</b><small>{t.n} {t.n === 1 ? docs.slice(0, -1) : docs}{t.owed > 0.005 ? ` · ${short(t.owed)} ${sales ? "to collect" : "to pay"}` : " · all paid"}</small></span></span>
              <b>{short(t.total)}</b>
              <i><b className={`o${Math.min(i, 3)}`} style={{ width: `${(t.total / ov.top[0].total) * 100}%` }} /></i>
            </Link>
          )) : <span className="pl-muted">Nothing posted in this period.</span>}
        </section>
        <section className="pl-main cb-src">
          <h2>Where it stands</h2>
          {ov.total > 0.005 && <div className="iv-mix">{ov.mix.filter((x) => x.n).map((x) => <i key={x.status} className={`st-${x.status}`} style={{ flexGrow: x.total / mixMax }} title={`${statusLabel[x.status]}: ${x.n}`} />)}</div>}
          {ov.mix.map((x) => (
            <Link key={x.status} href={hrefs.status[x.status]} className="iv-mix-row"><span><i className={`st-${x.status}`} />{statusLabel[x.status]}</span><span className="pl-muted">{x.n.toLocaleString("en-US")}</span><b>{short(x.total)}</b></Link>
          ))}
          {channelLabel && ov.channels.length > 1 && (<>
            <h2 className="cb-src-h">By channel</h2>
            {ov.channels.map((c) => <div key={c.channel} className="iv-mix-row static"><span>{channelLabel[c.channel] ?? c.channel}</span><span className="pl-muted">{c.n.toLocaleString("en-US")}</span><b>{short(c.total)}</b></div>)}
          </>)}
        </section>
      </div>
    </div>
  );
}
