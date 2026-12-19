"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Download, Search } from "lucide-react";
import { money } from "@/lib/format";
import { HelpHint } from "@/components/help-hint";
import { downloadCsv } from "@/components/export-csv";
import { BranchFilter } from "@/components/branch-filter";

/**
 * The cash book and the bank book (2026-12-05, after the owner's references):
 * one line saying what the month did, the accounts as cards, the balance at
 * the end of each day, money in and out by week, a month calendar, where the
 * money came from and went, and every line with its running balance. All of
 * it is drawn from the account ledger view: the daily sums for the cards and
 * the calendar, the lines for the month below them.
 */
export type BookLine = {
  date: string; entry_no: string; journal_entry_id: string | null; doc_no: string | null; source_id: string | null;
  memo: string | null; partner: string | null; inn: number; out: number; balance: number | null;
  account_code: string | null; account_name: string | null;
  /** The kind of document that moved it, as the where-it-came-from panel groups them. */
  type: string;
};
type Daily = { account_id: string; d: string; dr: number; cr: number; n: number };
type Acc = { id: string; code: string; name: string };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const TYPE_NAME: Record<string, [string, string]> = {
  CUSTOMER_RECEIPT: ["Customer receipts", "Refunds to customers"],
  SUPPLIER_PAYMENT: ["Supplier refunds", "Supplier payments"],
  CASH_TRANSFER: ["Transfers in", "Transfers out"],
  BANK_VOUCHER: ["Bank vouchers in", "Bank vouchers out"],
  CASH_VOUCHER: ["Cash vouchers in", "Cash vouchers out"],
  SALES_INVOICE: ["Cash sales", "Sales reversed"],
  CUSTOMER_REFUND: ["Refunds reversed", "Refunds to customers"],
  SUPPLIER_REFUND: ["Supplier refunds", "Supplier refunds reversed"],
  OPENING_BALANCE: ["Opening balance", "Opening balance"],
};
const typeName = (t: string, side: 0 | 1) => TYPE_NAME[t]?.[side] ?? `${t.charAt(0)}${t.slice(1).toLowerCase().replace(/_/g, " ")}${side ? " out" : " in"}`;
const short = (n: number) => {
  const a = Math.abs(n), s = n < 0 ? "−" : "";
  if (a >= 1e9) return `${s}${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}${(a / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  return a >= 1e3 ? `${s}${Math.round(a / 1e3)}K` : `${s}${Math.round(a)}`;
};
const iso = (d: Date) => d.toISOString().slice(0, 10);
const dayLabel = (s: string) => new Date(s).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
const dayFull = (s: string) => new Date(s).toLocaleDateString("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });
const isoWeek = (d: Date) => {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
};

export function CashBook({ kind, accounts, selected, month, daily, lines, types, branches = [], branch = "" }: {
  kind: "cash" | "bank"; accounts: Acc[]; selected: string; month: string;
  daily: Daily[]; lines: BookLine[]; types: { t: string; dr: number; cr: number }[];
  branches?: { id: string; name: string }[]; branch?: string;
}) {
  const base = kind === "cash" ? "/finance/cash-detail" : "/finance/bank-detail";
  const all = selected === "all";
  const ids = all ? accounts.map((a) => a.id) : [selected];
  const sel = accounts.find((a) => a.id === selected);
  const y = Number(month.slice(0, 4)), mo = Number(month.slice(5, 7)) - 1;
  const href = (acc: string, m: string) => `${base}?account=${acc}&month=${m}${branch ? `&branch=${branch}` : ""}`;
  const shift = (d: number) => iso(new Date(Date.UTC(y, mo + d, 1))).slice(0, 7);
  const [day, setDay] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [more, setMore] = useState(25);
  // A line of where-it-came-from (side 0) or where-it-went (side 1), narrowing the movements to it.
  const [src, setSrc] = useState<{ name: string; side: 0 | 1 } | null>(null);
  // A day or a kind picked anywhere above brings the movements into view (2026-12-05, owner).
  const firstPick = useRef(true);
  useEffect(() => {
    if (firstPick.current) { firstPick.current = false; return; }
    if (day || src) document.getElementById("cb-moves")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [day, src?.name, src?.side]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickSrc = (name: string, side: 0 | 1) => { setSrc(src && src.name === name && src.side === side ? null : { name, side }); setMore(25); };

  const monthEnd = iso(new Date(Date.UTC(y, mo + 1, 0)));
  const prevEnd = iso(new Date(Date.UTC(y, mo, 0)));
  const balOf = (accIds: string[], upto: string) => daily.filter((r) => accIds.includes(r.account_id) && r.d <= upto).reduce((t, r) => t + r.dr - r.cr, 0);
  const byDay = useMemo(() => {
    const g = new Map<string, { inn: number; out: number; n: number }>();
    for (const r of daily) if (ids.includes(r.account_id) && r.d.startsWith(month)) {
      const x = g.get(r.d) ?? { inn: 0, out: 0, n: 0 };
      x.inn += r.dr; x.out += r.cr; x.n += r.n; g.set(r.d, x);
    }
    return g;
  }, [daily, selected, month]);
  const inn = [...byDay.values()].reduce((t, x) => t + x.inn, 0), out = [...byDay.values()].reduce((t, x) => t + x.out, 0);
  const opening = balOf(ids, prevEnd), closing = balOf(ids, monthEnd);
  const busiest = [...byDay.entries()].sort((a, b) => (b[1].inn + b[1].out) - (a[1].inn + a[1].out))[0]?.[0];
  const flowMax = Math.max(1, ...[...byDay.values()].map((x) => x.inn + x.out));

  // The balance at the end of each day of the month.
  const days = Array.from({ length: new Date(Date.UTC(y, mo + 1, 0)).getUTCDate() }, (_, i) => iso(new Date(Date.UTC(y, mo, i + 1))));
  let run = opening;
  const series = days.map((d) => { const x = byDay.get(d); run += (x?.inn ?? 0) - (x?.out ?? 0); return { d, bal: run, inn: x?.inn ?? 0, out: x?.out ?? 0 }; });
  const bmax = Math.max(...series.map((s) => s.bal), 0), bmin = Math.min(...series.map((s) => s.bal), 0);
  const hs = hover === null ? null : series[hover];

  // Monday-first weeks covering the month.
  const weeks = useMemo(() => {
    const first = new Date(Date.UTC(y, mo, 1));
    const d = new Date(first); d.setUTCDate(1 - ((first.getUTCDay() + 6) % 7));
    const outW: Date[][] = [];
    do { const w: Date[] = []; for (let i = 0; i < 7; i++) { w.push(new Date(d)); d.setUTCDate(d.getUTCDate() + 1); } outW.push(w); } while (d.getUTCMonth() === mo);
    return outW;
  }, [y, mo]);
  const wk = weeks.map((w) => w.filter((d) => d.getUTCMonth() === mo).reduce((t, d) => {
    const x = byDay.get(iso(d)); return { inn: t.inn + (x?.inn ?? 0), out: t.out + (x?.out ?? 0) };
  }, { inn: 0, out: 0 }));
  const wmax = Math.max(1, ...wk.map((w) => Math.max(w.inn, w.out)));

  // Where it came from and went.
  const agg = (side: 0 | 1) => {
    const g = new Map<string, number>();
    for (const t of types) { const v = side ? t.cr : t.dr; if (v > 0.005) g.set(typeName(t.t, side), (g.get(typeName(t.t, side)) ?? 0) + v); }
    return [...g.entries()].sort((a, b) => b[1] - a[1]);
  };
  const ins = agg(0), outs = agg(1);

  // The cards: each account's balance at the month's end and what moved in it.
  const cards = [{ id: "all", code: "", name: `All ${kind} accounts` }, ...accounts].map((a) => {
    const accIds = a.id === "all" ? accounts.map((x) => x.id) : [a.id];
    const n = daily.filter((r) => accIds.includes(r.account_id) && r.d.startsWith(month)).reduce((t, r) => t + r.n, 0);
    return { ...a, bal: balOf(accIds, monthEnd), n };
  });
  const most = Math.max(0, ...cards.slice(1).map((c) => c.n));
  const short1 = cards.slice(1).filter((c) => c.bal < -0.005).sort((a, b) => a.bal - b.bal)[0];
  const lowest = cards.slice(1).filter((c) => c.n > 0 || Math.abs(c.bal) > 0.005).sort((a, b) => a.bal - b.bal)[0];

  const lead = all
    ? `${accounts.length} ${kind} accounts hold ${money(closing)} MMK at the end of ${MONTHS[mo]}`
    : byDay.size === 0
      ? `Nothing moved on ${sel?.name} in ${MONTHS[mo]}`
      : `${sel?.name} ${closing >= opening ? "gained" : "lost"} ${short(Math.abs(closing - opening))} in ${MONTHS[mo]}${busiest ? `; the busiest day was ${dayLabel(busiest)}` : ""}`;

  const needle = q.trim().toLowerCase();
  const fromSrc = (x: BookLine) => !src || (typeName(x.type, src.side) === src.name && (src.side ? x.out : x.inn) > 0.005);
  const list = lines.filter((x) => (!day || x.date === day) && fromSrc(x) && (!needle || [x.entry_no, x.doc_no, x.memo, x.partner, x.account_code, x.account_name]
    .some((s) => s && s.toLowerCase().includes(needle)))).slice().reverse();

  const exportCsv = () => {
    const csv: (string | number)[][] = [["Date", ...(all ? ["Account code", "Account"] : []), "Entry", "Document", "Narration", "Partner", "In", "Out", ...(all ? [] : ["Balance"])]];
    for (const x of lines) csv.push([x.date, ...(all ? [x.account_code ?? "", x.account_name ?? ""] : []), x.entry_no, x.doc_no ?? "", x.memo ?? "", x.partner ?? "", x.inn || "", x.out || "", ...(all ? [] : [x.balance ?? ""])]);
    downloadCsv(`${kind}-book-${all ? "all" : sel?.code}-${month}`, csv);
  };

  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">{lead}</span>
          <h1>{kind === "cash" ? "Cash book" : "Bank book"}</h1>
          <HelpHint>
            Every movement on the account with a running balance, whatever
            document caused it. The entry and document numbers are links — the
            entry opens the full double entry, the document opens what caused it.
            <br /><br />
            <strong>All accounts</strong> lists every {kind} account together and
            drops the running balance, because a balance running across two
            {kind === "cash" ? " tills" : " accounts"} is the sum of things
            nobody holds together. Each account&apos;s own balance is on its card.
          </HelpHint>
        </div>
        <nav className="vtabs pay-tabs" aria-label="Book">
          <Link href="/finance/cash-detail" className={kind === "cash" ? "on" : ""} aria-current={kind === "cash" ? "page" : undefined}>Cash book</Link>
          <Link href="/finance/bank-detail" className={kind === "bank" ? "on" : ""} aria-current={kind === "bank" ? "page" : undefined}>Bank book</Link>
        </nav>
      </div>

      <div className="pl-strip-bar">
        <BranchFilter branches={branches} value={branch} />
        <div className="pl-seg ci-month"><small>Month</small>
          <span>
            <Link href={href(selected, shift(-1))} aria-label="Previous month" className="cb-step">‹</Link>
            <b>{MONTHS[mo]} {y}</b>
            <Link href={href(selected, shift(1))} aria-label="Next month" className="cb-step">›</Link>
          </span>
        </div>
        <span className="pl-seg pl-exp ci-acts" style={{ marginLeft: "auto" }}>
          <button type="button" className="pl-ghost ci-btn" onClick={exportCsv} disabled={lines.length === 0}><Download size={14} aria-hidden="true" /> Export</button>
          <Link href="/finance/transfer" className="pl-ghost ci-btn">Transfer</Link>
          <Link href={kind === "cash" ? "/finance/cash-payment" : "/finance/bank-payment"} className="pl-ghost ci-btn">+ {kind === "cash" ? "Cash" : "Bank"} payment</Link>
          <Link href={kind === "cash" ? "/finance/cash-receipt" : "/finance/bank-receipt"} className="pl-export">+ {kind === "cash" ? "Cash" : "Bank"} receipt</Link>
        </span>
      </div>

      {/* The accounts as cards, in place of the picker: each one's balance at the month's end. */}
      <nav className="cb-accs" aria-label="Account">
        {cards.map((c) => {
          const tag = c.id === "all" ? null : c.bal < -0.005 ? ["Overdrawn", "l"] : c.n === 0 ? ["Quiet", "q"] : c.n === most && most > 0 ? ["Busiest", "b"] : null;
          return (
            <Link key={c.id} href={href(c.id, month)} className={`cb-acc${selected === c.id ? " on" : ""}`} aria-current={selected === c.id ? "page" : undefined}>
              <span className="cb-acc-top"><small>{c.id === "all" ? "Together" : c.code}</small><span className="cb-arrow" aria-hidden="true"><ArrowUpRight size={13} /></span></span>
              <b>{c.name}</b>
              <span className="cb-acc-bal">{money(c.bal)}</span>
              <span className="cb-acc-foot">{c.n} {c.n === 1 ? "line" : "lines"} in {MONTHS[mo].slice(0, 3)}{tag && <em className={`cb-tag ${tag[1]}`}>{tag[0]}</em>}</span>
            </Link>
          );
        })}
      </nav>

      <div className="cb-top">
        <section className="pl-main cb-bal">
          <div className="pl-head">
            <div><h2>{all ? `All ${kind} accounts` : `${sel?.code} · ${sel?.name}`}</h2><p>Balance at the end of each day</p></div>
            <span className="cb-pills"><span>Opening <b>{short(opening)}</b></span><span className="in">In <b>{short(inn)}</b></span><span>Out <b>{short(out)}</b></span></span>
          </div>
          <div className="cb-bal-row">
            <div className="cb-bal-num">
              <span className={`bh-big${(hs ? hs.bal : closing) < -0.005 ? " cb-neg" : ""}`}>{money(hs ? hs.bal : closing)}<small>MMK</small></span>
              <span className="cb-bal-k">{hs ? `End of ${dayLabel(hs.d)} · in ${short(hs.inn)} · out ${short(hs.out)}` : Math.abs(closing - opening) < 0.5 ? "Closing balance · unchanged on the month" : `Closing balance · ${closing > opening ? "+" : "−"}${short(Math.abs(closing - opening))} on the month`}</span>
            </div>
            {/* A zero line: a balance above zero stands on it, one below hangs under it in red. */}
            <div className="cb-bars" onPointerLeave={() => setHover(null)} role="group" aria-label="Balance at the end of each day"
              style={{ ["--up" as string]: `${bmax - bmin > 0 ? (bmax / (bmax - bmin)) * 100 : 100}%` }}>
              {series.map((s, i) => {
                const range = bmax - bmin || 1;
                const h = Math.max(s.bal ? 1.5 : 0.8, (Math.abs(s.bal) / range) * 100);
                return (
                  <button key={s.d} type="button" className={`${(day ? s.d === day : i === series.length - 1) ? "on" : ""}${hover === i ? " hv" : ""}${s.bal < -0.005 ? " neg" : ""}`}
                    onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                    onClick={() => setDay(day === s.d ? null : s.d)} aria-label={`${dayLabel(s.d)}: ${money(s.bal)}`}>
                    <i style={{ height: `${h}%` }} />
                  </button>
                );
              })}
            </div>
          </div>
          <div className="cb-axis"><span>{dayLabel(days[0])}</span><span>{dayLabel(days[Math.floor(days.length / 2)])}</span><span>{dayLabel(days[days.length - 1])}</span></div>
        </section>

        <section className="pl-dark cb-dark">
          <span className="pl-dark-k">Net in {MONTHS[mo]}</span>
          <span className="pl-bignum">{Math.abs(inn - out) < 0.5 ? "" : inn - out > 0 ? "+" : "−"}{money(Math.abs(inn - out))}<small>MMK</small></span>
          <span className="pl-dark-s">{money(inn)} in − {money(out)} out</span>
          <span className="cb-net-note">{Math.abs(inn - out) < 0.5 ? "Balance unchanged" : `Balance ${inn > out ? "up" : "down"} ${money(Math.abs(inn - out))}`} · {byDay.size} {byDay.size === 1 ? "day" : "days"} with movement</span>
          <div className="cb-pairs">
            {weeks.map((w, i) => (
              <span key={i} title={`Week ${isoWeek(w[0])}: in ${money(wk[i].inn)}, out ${money(wk[i].out)}`}>
                <span className="cb-pair"><i className="in" style={{ height: `${Math.max(3, (wk[i].inn / wmax) * 100)}%` }} /><i className="out" style={{ height: `${Math.max(3, (wk[i].out / wmax) * 100)}%` }} /></span>
                <small>W{isoWeek(w[0])}</small>
              </span>
            ))}
          </div>
          <span className="cb-leg"><i className="in" />In<i className="out" />Out</span>
        </section>
      </div>

      <div className="pl-grid cb-grid">
        <section className="pl-main">
          <div className="pl-head">
            <div><h2>{MONTHS[mo]}</h2><p>Money in and out, day by day · click a day for its lines</p></div>
            <span className="ci-legend" aria-hidden="true"><i className="cb-in" />In<i className="c" />Out<i className="pk" />Busiest day</span>
          </div>
          {byDay.size === 0 ? <p className="ci-empty">Nothing moved in {MONTHS[mo]}. Use ‹ › to move to another month.</p> : (
            <div className="ci-cal cb-cal" role="grid" aria-label={`${MONTHS[mo]} ${y}`}>
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <span key={d} className="ci-dow">{d}</span>)}
              <span className="ci-dow ci-wk-h" />
              {weeks.map((w, wi) => (
                <Fragment key={wi}>
                  {w.map((d) => {
                    const s = iso(d), x = byDay.get(s);
                    if (d.getUTCMonth() !== mo) return <span key={s} className="ci-day out">{dayLabel(s)}</span>;
                    if (!x) return <span key={s} className="ci-day none"><em>{d.getUTCDate()}</em></span>;
                    const pk = s === busiest;
                    return (
                      <button key={s} type="button" className={`ci-day has cb-day${pk ? " pk" : ""}${day === s ? " sel" : ""}`} aria-pressed={day === s}
                        onClick={() => setDay(day === s ? null : s)} title={`${x.n} ${x.n === 1 ? "line" : "lines"} · in ${money(x.inn)} · out ${money(x.out)}`}
                        style={pk ? undefined : { background: `color-mix(in srgb, var(--ci-open) ${Math.round(((x.inn + x.out) / flowMax) * 55)}%, var(--surface))` }}>
                        <span className="ci-dtop"><em>{d.getUTCDate()}</em><small className="cb-n">{x.n}</small></span>
                        <span className="cb-flow">{x.inn > 0.005 && <span className="in">+{short(x.inn)}</span>}{x.out > 0.005 && <span className="out">−{short(x.out)}</span>}</span>
                      </button>
                    );
                  })}
                  <span className="ci-wk cb-wk">
                    <small>Week {isoWeek(w[0])}</small>
                    <b className={wk[wi].inn - wk[wi].out >= 0 ? "pos" : "neg"}>{!(wk[wi].inn || wk[wi].out) ? "—" : Math.abs(wk[wi].inn - wk[wi].out) < 0.5 ? "0" : `${wk[wi].inn - wk[wi].out >= 0 ? "+" : "−"}${short(Math.abs(wk[wi].inn - wk[wi].out))}`}</b>
                    <small>net</small>
                  </span>
                </Fragment>
              ))}
            </div>
          )}
        </section>

        <aside className="pl-side">
          <section className="pl-main cb-src">
            <h2>Where it came from</h2>
            <p className="cb-src-hint">Click one to list its lines below</p>
            {ins.length ? ins.map(([n, v], i) => (
              <button key={n} type="button" className={`cb-src-row${src?.side === 0 && src.name === n ? " on" : ""}`} aria-pressed={src?.side === 0 && src.name === n} onClick={() => pickSrc(n, 0)}><span>{n}</span><b>{short(v)}</b><i><b className={`c${Math.min(i, 2)}`} style={{ width: `${(v / ins[0][1]) * 100}%` }} /></i></button>
            )) : <span className="pl-muted">Nothing came in.</span>}
            <h2 className="cb-src-h">Where it went</h2>
            {outs.length ? outs.map(([n, v], i) => (
              <button key={n} type="button" className={`cb-src-row${src?.side === 1 && src.name === n ? " on" : ""}`} aria-pressed={src?.side === 1 && src.name === n} onClick={() => pickSrc(n, 1)}><span>{n}</span><b>{short(v)}</b><i><b className={`o${Math.min(i, 3)}`} style={{ width: `${(v / outs[0][1]) * 100}%` }} /></i></button>
            )) : <span className="pl-muted">Nothing went out.</span>}
          </section>
          {(short1 || lowest) && (
            <div className="pl-suggest">
              <span className="pl-sug-k"><span className="pl-sug-ic cb-ic">!</span>Worth a look</span>
              {short1 ? (
                <><b>{short1.name} is overdrawn</b><p>It stands at {money(short1.bal)} at the end of {MONTHS[mo]}. A transfer in brings it back above zero.</p></>
              ) : (
                <><b>Lowest: {lowest!.name}</b><p>It holds {money(lowest!.bal)} at the end of {MONTHS[mo]}. Top it up before a payment goes out from it.</p></>
              )}
              <div className="pl-sug-row"><span className="pl-muted">{(short1 ?? lowest)!.code}</span><Link href="/finance/transfer" className="pl-export">Transfer</Link></div>
            </div>
          )}
        </aside>
      </div>

      <section className="pl-main bal2 cb-moves" id="cb-moves">
        <div className="pl-head">
          <div>
            <h2>Movements</h2>
            <p>{day || src ? <>Showing {[src?.name, day && dayLabel(day)].filter(Boolean).join(" · ")} · {list.length} {list.length === 1 ? "line" : "lines"} · <button type="button" className="ci-clear" onClick={() => { setDay(null); setSrc(null); }}>show all of {MONTHS[mo]}</button></> : `${lines.length} ${lines.length === 1 ? "line" : "lines"} in ${MONTHS[mo]} · newest first`}</p>
          </div>
          <label className="dt-search av-search">
            <Search size={15} aria-hidden="true" />
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search entry, document, narration" aria-label="Search movements" />
          </label>
        </div>
        {list.length === 0 ? (
          <div className="empty">{lines.length === 0 ? `Nothing moved in ${MONTHS[mo]}.` : "No line matches."}</div>
        ) : (
          <div className="tablewrap">
            <table className="pl-table">
              <thead>
                <tr><th>Date</th>{all && <th>Account</th>}<th>Entry</th><th>Document</th><th>Narration</th><th className="r">In</th><th className="r">Out</th>{!all && <th className="r">Balance</th>}</tr>
              </thead>
              <tbody>
                {list.slice(0, more).map((x, i) => (
                  <tr key={`${x.entry_no}-${i}`}>
                    <td className="pl-muted">{dayFull(x.date)}</td>
                    {all && <td>{x.account_code}<small className="ci-sub">{x.account_name}</small></td>}
                    <td>{x.journal_entry_id ? <Link href={`/finance/general-ledger/${x.journal_entry_id}`} style={{ color: "var(--link)" }}>{x.entry_no}</Link> : x.entry_no}</td>
                    <td>{x.doc_no && x.source_id ? <Link href={`/documents/${x.source_id}`} style={{ color: "var(--link)" }}>{x.doc_no}</Link> : (x.doc_no ?? "—")}</td>
                    <td className="wrap">{x.memo ?? "—"}{x.partner && <small className="ci-sub">{x.partner}</small>}</td>
                    <td className="r cb-in-t">{x.inn ? money(x.inn) : ""}</td>
                    <td className="r">{x.out ? money(x.out) : ""}</td>
                    {!all && <td className="r"><strong>{money(x.balance ?? 0)}</strong></td>}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={all ? 5 : 4}>Total · {list.length} {list.length === 1 ? "line" : "lines"}{list.length > more ? ` · ${more} shown` : ""}</td>
                  <td className="r cb-in-t">{money(list.reduce((t, x) => t + x.inn, 0))}</td>
                  <td className="r">{money(list.reduce((t, x) => t + x.out, 0))}</td>
                  {!all && <td className="r">{src ? "" : money(day ? (list[0]?.balance ?? 0) : closing)}</td>}
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        {list.length > more && <div className="cb-more"><button type="button" className="pl-ghost" onClick={() => setMore(more + 25)}>Show 25 more</button></div>}
      </section>
    </>
  );
}
