"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, X } from "lucide-react";
import { money } from "@/lib/format";
import { DateFilter, type DateRange } from "@/components/date-filter";
import type { Overview } from "@/lib/invoice-overview";
import { useTranslations } from "next-intl";

/**
 * The top of the sales and purchase invoice lists (2026-12-05, after the
 * owner's references): four cards that open the list at a status, a bar a
 * day (or week, or month) with what was collected solid and what is still to
 * collect hatched, the cobalt card for what is still owed, the top customers
 * or suppliers and where the period stands. Every figure arrives worked out
 * from the rows the list matched.
 *
 * A bar picks its day (2026-12-05, owner): the chart stays whole, the big
 * figure and the cobalt card turn to that day, and the list below shows that
 * day's invoices and comes into view. Anything that filters the list brings
 * it into view; "Show the whole period" puts the pick back.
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

/** Where the list sits; anything that filters it brings it into view. */
export const LIST_ID = "iv-list";
const showList = () => document.getElementById(LIST_ID)?.scrollIntoView({ behavior: "smooth", block: "start" });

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

/** The period for the whole page, as a pill beside the title; written where the list reads it (dp, dfrom, dto). */
/** `anyAs`: what to write for "Any date" on a page whose own default is a narrower period (the audit trail: "all"). */
export function InvoicePeriod({ label, value, anyAs }: { label: string; value: DateRange; anyAs?: string }) {
  const { nav } = useNav();
  const [v, setV] = useState(value);
  return (
    <span className="iv-period" title={label}>
      <small>{label}</small>
      <DateFilter value={v} onChange={(d) => {
        setV(d);
        // A custom range waits for at least one day before it narrows anything.
        if (d.preset === "custom" && !d.from && !d.to) return;
        nav({ dp: d.preset || anyAs || null, dfrom: d.preset === "custom" ? d.from || null : null, dto: d.preset === "custom" ? d.to || null : null, pick: null });
      }} />
    </span>
  );
}

/** A link that filters the list and then brings it into view. */
export function InvoiceListLink({ href, className, children, active }: { href: string; className?: string; children: React.ReactNode; active?: boolean }) {
  const router = useRouter();
  return (
    <Link href={href} scroll={false} className={className} aria-current={active ? "true" : undefined}
      onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); router.replace(href, { scroll: false }); setTimeout(showList, 60); }}>
      {children}
    </Link>
  );
}
const ToList = InvoiceListLink;

export function InvoiceOverview({ sales, ov, prevPct, prevName, received, adv, hrefs, active, statusLabel, partnerBase, channelLabel, pick }: {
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
  /** The bar picked, if any (?pick=). */
  pick: { from: string; to: string } | null;
}) {
  const t = useTranslations("invoiceOverview");
  const { nav, busy } = useNav();
  const [hover, setHover] = useState<number | null>(null);
  const docs = sales ? t("invoices") : t("bills");
  const doc = sales ? t("invoice") : t("bill");
  const still = sales ? t("stillCollect") : t("stillPay");
  const stillLc = sales ? t("stillCollectLc") : t("stillPayLc");
  const done = sales ? t("collectedLc") : t("paidLc");
  const unitWord = ov.unit === "day" ? t("unitDay") : ov.unit === "week" ? t("unitWeek") : t("unitMonth");
  const dmax = Math.max(1, ...ov.buckets.map((b) => b.total));
  const picked = pick ? ov.buckets.find((b) => b.from === pick.from && b.to === pick.to) ?? null : null;
  // What the big figure and the cobalt card read: the bar under the pointer, else the one picked, else the period.
  const focus = (hover !== null ? ov.buckets[hover] : null) ?? picked;
  const f = focus
    ? { label: focus.label, n: focus.n, total: focus.total, owed: focus.owed, od: focus.od, odN: focus.odN }
    : { label: "", n: ov.count, total: ov.total, owed: ov.owed, od: ov.overdue, odN: ov.overdueN };
  const pct = (t: number, o: number) => (t > 0.005 ? Math.round(((t - o) / t) * 100) : 0);
  const collected = pct(ov.total, ov.owed);
  const fPct = pct(f.total, f.owed);
  const mixMax = Math.max(1, ...ov.mix.map((x) => x.total));

  // A pick that arrives (a bar clicked) brings the list into view once the page has it.
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } if (pick) showList(); }, [pick?.from, pick?.to]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="iv-over" aria-busy={busy || undefined}>
      <div className="iv-cards">
        <ToList href={hrefs.all} className={`iv-card${active === "" ? " on" : ""}`} active={active === ""}>
          <span className="iv-card-top"><small>{sales ? t("cardInvoices") : t("cardBills")}</small><span className="cb-arrow" aria-hidden="true"><ArrowUpRight size={13} /></span></span>
          <b>{ov.count.toLocaleString("en-US")}</b>
          <span className="iv-card-foot"><span>{short(ov.total)}</span>{prevPct !== null && <em className={`cb-tag ${prevPct >= 0 ? "b" : "q"}`} title={t("onPrev", { name: prevName })}>{prevPct >= 0 ? "▲" : "▼"} {Math.abs(prevPct)}%</em>}</span>
        </ToList>
        <ToList href={hrefs.paid} className={`iv-card${active === "PAID" ? " on" : ""}`} active={active === "PAID"}>
          <span className="iv-card-top"><small>{sales ? t("received") : t("paid")}</small><span className="cb-arrow" aria-hidden="true"><ArrowUpRight size={13} /></span></span>
          <b>{short(received)}</b>
          <span className="iv-card-foot"><span>{adv > 0.005 ? t("fromAdvances", { amount: short(adv) }) : t("ofTotal", { amount: short(ov.total) })}</span><em className="cb-tag b">{t("pctDone", { pct: collected, done })}</em></span>
        </ToList>
        <ToList href={hrefs.open} className={`iv-card${active === "OPEN" ? " on" : ""}`} active={active === "OPEN"}>
          <span className="iv-card-top"><small>{t("outstanding")}</small><span className="cb-arrow" aria-hidden="true"><ArrowUpRight size={13} /></span></span>
          <b>{short(ov.owed)}</b>
          <span className="iv-card-foot"><span>{t("openDocs", { n: ov.openN.toLocaleString("en-US"), docs })}</span></span>
        </ToList>
        <ToList href={hrefs.overdue} className={`iv-card${active === "OVERDUE" ? " on" : ""}`} active={active === "OVERDUE"}>
          <span className="iv-card-top"><small>{t("overdue")}</small><span className="cb-arrow" aria-hidden="true"><ArrowUpRight size={13} /></span></span>
          <b className={ov.overdue > 0.005 ? "bad" : undefined}>{short(ov.overdue)}</b>
          <span className="iv-card-foot"><span>{t("pastDueDate", { n: ov.overdueN.toLocaleString("en-US") })}</span>{ov.overdue > 0.005 && <em className="cb-tag l">{sales ? t("needsCall") : t("dueToPay")}</em>}</span>
        </ToList>
      </div>

      <div className="cb-top">
        <section className="pl-main iv-hero">
          <div className="pl-head">
            <div><h2>{sales ? t("invoiced") : t("billed")}</h2><p>{t("heroSub", { unit: unitWord, done, still: stillLc, docs })}</p></div>
            <span className="ci-legend" aria-hidden="true"><i className="c" />{sales ? t("legendCollected") : t("paid")}<i className="iv-h" />{still}</span>
          </div>
          <div className="iv-hero-row">
            <div className="cb-bal-num">
              {focus && <span className="iv-focus">{focus.label}</span>}
              <span className="bh-big">{money(f.total)}<small>MMK</small></span>
              <span className="cb-bal-k">{t("focusLine", { n: f.n.toLocaleString("en-US"), docs: f.n === 1 ? doc : docs, pct: fPct, done })}{f.owed > 0.005 ? t("focusOwed", { amount: short(f.owed), still: stillLc }) : ""}</span>
              {pick && <button type="button" className="iv-whole" onClick={() => nav({ pick: null })}><X size={13} aria-hidden="true" /> {t("wholePeriod")}</button>}
            </div>
            {ov.buckets.length > 0 && ov.count > 0 ? (
              <div className="iv-chart">
                {ov.groups.length > 0 && (
                  <div className="iv-wks">{ov.groups.map((g, i) => (
                    <span key={i} style={{ flex: g.n }} title={t("groupTitle", { name: g.name, pct: g.pct ?? 0, done })}>{g.n >= 3 && <><small>{g.name}</small><b>{g.pct === null ? "—" : `${g.pct}%`}</b></>}</span>
                  ))}</div>
                )}
                <div className={`iv-bars${picked ? " picked" : ""}`} onPointerLeave={() => setHover(null)} role="group" aria-label={t("barsLabel", { what: sales ? t("invoiced") : t("billed"), unit: unitWord })}>
                  {ov.buckets.map((b, i) => {
                    const on = picked === b;
                    return (
                      <button key={b.from} type="button" className={`${hover === i ? "hv" : ""}${on ? " on" : ""}`} aria-pressed={on}
                        style={{ height: `${Math.max(b.total ? 4 : 1, (b.total / dmax) * 100)}%` }}
                        onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                        onClick={() => { if (!b.n) return; nav({ pick: on ? null : `${b.from}_${b.to}` }); }}
                        aria-label={t("barLabel", { label: b.label, n: b.n, docs, total: money(b.total), owed: money(b.owed), still: stillLc })}>
                        {b.total > 0.005 && <><i className="paid" style={{ height: `${((b.total - b.owed) / b.total) * 100}%` }} /><i className="owed" style={{ height: `${(b.owed / b.total) * 100}%` }} /></>}
                      </button>
                    );
                  })}
                </div>
                <div className="cb-axis iv-axis"><span>{ov.buckets[0].label}</span><span>{ov.buckets[ov.buckets.length - 1].label}</span></div>
              </div>
            ) : <p className="ci-empty">{t("noDocs", { docs })}</p>}
          </div>
        </section>

        <section className="pl-dark iv-dark">
          <div className="iv-dark-top">
            <span className="pl-dark-k">{still}{focus ? ` · ${focus.label}` : ""}</span>
            <span className="iv-ring" style={{ ["--p" as string]: `${fPct}%` }} role="img" aria-label={t("pctDone", { pct: fPct, done })}><b>{fPct}%</b><small>{done}</small></span>
          </div>
          <span className="pl-bignum">{money(f.owed)}<small>MMK</small></span>
          <div className="iv-dark-boxes">
            <span><small>{t("overdue")}</small><b>{short(f.od)}</b></span>
            <span><small>{t("notYetDue")}</small><b>{short(f.owed - f.od)}</b></span>
          </div>
          <span className="pl-dark-s">{t("pastDueDocs", { n: f.odN.toLocaleString("en-US"), docs: f.odN === 1 ? doc : docs })}{!focus && ov.oldest > 0 ? t("oldestDays", { d: ov.oldest }) : ""}{t("ofDocs", { n: f.n.toLocaleString("en-US"), docs: f.n === 1 ? doc : docs })}</span>
          <Link href={hrefs.pay} className="iv-dark-btn">{sales ? t("receivePayment") : t("paySupplier")}</Link>
        </section>
      </div>

      <div className="iv-two">
        <section className="pl-main cb-src">
          <h2>{sales ? t("topCustomers") : t("topSuppliers")}</h2>
          {ov.top.length ? ov.top.map((p, i) => (
            <ToList key={p.id} href={`${partnerBase}${p.id}`} className="cb-src-row iv-top">
              <span className="pl-who"><span className="pl-av" style={{ background: hueOf(p.id) }} aria-hidden="true">{initials(p.name)}</span>
                <span><b>{p.name}</b><small>{t("countDocs", { n: p.n, docs: p.n === 1 ? doc : docs })}{p.owed > 0.005 ? (sales ? t("toCollect", { amount: short(p.owed) }) : t("toPay", { amount: short(p.owed) })) : t("allPaid")}</small></span></span>
              <b>{short(p.total)}</b>
              <i><b className={`o${Math.min(i, 3)}`} style={{ width: `${(p.total / ov.top[0].total) * 100}%` }} /></i>
            </ToList>
          )) : <span className="pl-muted">{t("nothingPosted")}</span>}
        </section>
        <section className="pl-main cb-src">
          <h2>{t("whereStands")}</h2>
          {ov.total > 0.005 && <div className="iv-mix">{ov.mix.filter((x) => x.n).map((x) => <i key={x.status} className={`st-${x.status}`} style={{ flexGrow: x.total / mixMax }} title={`${statusLabel[x.status]}: ${x.n}`} />)}</div>}
          {ov.mix.map((x) => (
            <ToList key={x.status} href={hrefs.status[x.status]} className="iv-mix-row"><span><i className={`st-${x.status}`} />{statusLabel[x.status]}</span><span className="pl-muted">{x.n.toLocaleString("en-US")}</span><b>{short(x.total)}</b></ToList>
          ))}
          {channelLabel && ov.channels.length > 1 && (<>
            <h2 className="cb-src-h">{t("byChannel")}</h2>
            {ov.channels.map((c) => <div key={c.channel} className="iv-mix-row static"><span>{channelLabel[c.channel] ?? c.channel}</span><span className="pl-muted">{c.n.toLocaleString("en-US")}</span><b>{short(c.total)}</b></div>)}
          </>)}
        </section>
      </div>
    </div>
  );
}
