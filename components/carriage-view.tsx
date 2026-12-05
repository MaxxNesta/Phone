"use client";

import Link from "next/link";
import { Fragment, useMemo, useState } from "react";
import { money, moneyOrTrace } from "@/lib/format";
import { DataTable, type DataRow } from "@/components/data-table";
import { DocRefs } from "@/components/doc-refs";

/**
 * The carriage inward tab (2026-12-05, after the owner's "Cash calendar"
 * reference): a month calendar of the bills (each day's charge and phones,
 * paid or open, the busiest day in cobalt, week totals beside it), the month
 * total with a bar a week, the usual rate a phone, and the bill list for the
 * month, day or week picked. Every figure comes from the bills the page
 * already loads; nothing is fetched here.
 */
export type CarriageBill = {
  id: string; partner_id: string; lc_id: string; lc_no: string; doc_date: string; reference: string | null;
  receipts: { id: string; no: string }[]; phones: number; owed: number; paid: number; open: number;
  courier: string | null; n: number;
};

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const isOpen = (b: CarriageBill) => b.open > 0.0001;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const dayLabel = (s: string) => new Date(s).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
const dayFull = (s: string) => new Date(s).toLocaleDateString("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });
const short = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e7 ? 1 : 2).replace(/\.?0+$/, "")}M`;
  return a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};
const isoWeek = (d: Date) => {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
};

type Pick = { day: string } | { week: number } | null;

export function CarriageView({ bills, many, named, today }: {
  bills: CarriageBill[]; many: boolean; named: boolean;
  /** The shop's today, from the server, so the page reads the same on both sides. */
  today: string;
}) {
  // Start on the month of the newest bill: a month with nothing in it says little.
  const startKey = (bills[0]?.doc_date ?? today).slice(0, 7);
  const [ym, setYm] = useState(startKey);
  const [pick, setPick] = useState<Pick>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [tab, setTab] = useState<"" | "open" | "paid">("");
  const y = Number(ym.slice(0, 4)), mo = Number(ym.slice(5, 7)) - 1;
  const step = (d: number) => {
    const t = new Date(Date.UTC(y, mo + d, 1));
    setYm(iso(t).slice(0, 7)); setPick(null); setHover(null);
  };

  const month = useMemo(() => bills.filter((b) => b.doc_date.startsWith(ym)), [bills, ym]);
  const byDay = useMemo(() => {
    const g = new Map<string, CarriageBill[]>();
    for (const b of month) g.set(b.doc_date, [...(g.get(b.doc_date) ?? []), b]);
    return g;
  }, [month]);
  const sum = (bs: CarriageBill[], f: (b: CarriageBill) => number) => bs.reduce((t, b) => t + f(b), 0);
  const dayAmt = (s: string) => sum(byDay.get(s) ?? [], (b) => b.owed);
  const peak = [...byDay.keys()].sort((a, b) => dayAmt(b) - dayAmt(a))[0];
  const dayMax = Math.max(1, ...[...byDay.keys()].map(dayAmt));

  // Monday-first weeks covering the month.
  const weeks = useMemo(() => {
    const first = new Date(Date.UTC(y, mo, 1));
    const d = new Date(first); d.setUTCDate(1 - ((first.getUTCDay() + 6) % 7));
    const out: Date[][] = [];
    do {
      const w: Date[] = [];
      for (let i = 0; i < 7; i++) { w.push(new Date(d)); d.setUTCDate(d.getUTCDate() + 1); }
      out.push(w);
    } while (d.getUTCMonth() === mo);
    return out;
  }, [y, mo]);
  const inMonth = (d: Date) => d.getUTCMonth() === mo;
  const weekBills = (i: number) => weeks[i].filter(inMonth).flatMap((d) => byDay.get(iso(d)) ?? []);
  const wsums = weeks.map((_, i) => sum(weekBills(i), (b) => b.owed));
  const wmax = Math.max(1, ...wsums);

  const total = sum(month, (b) => b.owed), paid = sum(month, (b) => b.paid), phones = sum(month, (b) => b.phones);
  const prevKey = iso(new Date(Date.UTC(y, mo - 1, 1))).slice(0, 7);
  const prevTotal = sum(bills.filter((b) => b.doc_date.startsWith(prevKey)), (b) => b.owed);
  const openAll = bills.filter(isOpen);
  const openAmt = sum(openAll, (b) => b.open);
  const oldest = openAll[openAll.length - 1];
  const oldDays = oldest ? Math.round((Date.parse(today) - Date.parse(oldest.doc_date)) / 864e5) : 0;

  // The usual rate: the charge a phone that most bills this month share.
  const rateOf = (b: CarriageBill) => (b.phones > 0 ? b.owed / b.phones : 0);
  const rates = month.filter((b) => b.phones > 0).map((b) => Math.round(rateOf(b)));
  const tally = new Map<number, number>();
  for (const r of rates) tally.set(r, (tally.get(r) ?? 0) + 1);
  const [usual, atUsual] = [...tally.entries()].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
  const offRate = (b: CarriageBill) => usual > 0 && atUsual > 1 && b.phones > 0 && Math.abs(rateOf(b) - usual) >= 1;
  const odd = month.filter(offRate);

  // The list: the month, narrowed to the picked day or week, then by status.
  const picked = pick && "day" in pick ? (byDay.get(pick.day) ?? []) : pick && "week" in pick ? weekBills(pick.week) : month;
  const list = picked.filter((b) => !tab || (tab === "open") === isOpen(b));
  const count = (t: "" | "open" | "paid") => picked.filter((b) => !t || (t === "open") === isOpen(b)).length;
  const hw = hover ?? (pick && "week" in pick ? pick.week : null);

  const rows: DataRow[] = list.map((b) => ({
    key: b.id,
    searchText: [b.lc_no, b.reference, b.courier, ...b.receipts.map((r) => r.no)].filter(Boolean).join(" "),
    sort: { n: b.n, date: b.doc_date, phones: b.phones, rate: rateOf(b), owed: b.owed, paid: b.paid, open: b.open },
    node: (
      <tr className={isOpen(b) ? "ci-open" : undefined}>
        <td className="r pl-muted">{b.n}</td>
        <td>{dayFull(b.doc_date)}</td>
        <td className="code">
          <Link href={`/purchases/landed-costs/${b.lc_id}`} style={{ color: "var(--link)" }}>{b.lc_no}</Link>
          {b.reference && <small className="ci-sub">{b.reference}</small>}
        </td>
        <td className="code"><Receipts refs={b.receipts} /></td>
        {named && <td>{b.courier ?? "—"}</td>}
        <td className="r">{b.phones}</td>
        <td className={`r${offRate(b) ? " ci-off" : " pl-muted"}`}>{b.phones > 0 ? money(rateOf(b)) : "—"}</td>
        <td className="r">{money(b.owed)}</td>
        <td className="r pl-muted">{b.paid > 0 ? money(b.paid) : "—"}</td>
        <td className="r"><strong>{isOpen(b) ? money(b.open) : "—"}</strong></td>
        <td>{!isOpen(b) ? <span className="pill ok">Paid</span> : b.paid > 0 ? <span className="pill warn">Part paid</span> : <span className="pill">Unpaid</span>}</td>
        <td className="tight">
          {isOpen(b) && <Link href={`/payables/couriers/pay?partner=${b.partner_id}&charge=${b.id}`} className="btn tiny">Pay</Link>}
        </td>
      </tr>
    ),
  }));

  return (
    <>
      <div className="pl-strip-bar">
        <div className="pl-seg ci-month"><small>Month</small>
          <span>
            <button type="button" onClick={() => step(-1)} aria-label="Previous month">‹</button>
            <b>{MONTHS[mo]} {y}</b>
            <button type="button" onClick={() => step(1)} aria-label="Next month">›</button>
          </span>
        </div>
        <span className="pl-seg pl-exp ci-acts" style={{ marginLeft: "auto" }}>
          <Link href="/payables/couriers/bill" className="pl-ghost ci-btn">{many ? "Record import cost" : "Record carriage inward"}</Link>
          {openAll.length > 0 && <Link href="/payables/couriers/pay" className="pl-export">Pay all open · {short(openAmt)}</Link>}
        </span>
      </div>

      <div className="pl-grid ci-grid">
        <section className="pl-main">
          <div className="pl-head">
            <div><h2>{MONTHS[mo]}</h2><p>{many ? "Import costs" : "Carriage"} charged on goods coming in, day by day</p></div>
            <span className="ci-legend" aria-hidden="true"><i className="c" />Paid<i className="o" />Open<i className="pk" />Busiest day</span>
          </div>
          <div className="pl-strip"><span><b>{money(paid)}</b>paid</span><span><b>{money(total - paid)}</b>still open</span></div>
          <div className="pl-dotline ci-dots" aria-hidden="true">
            {month.slice().reverse().map((b) => <i key={b.id} className={b.doc_date === peak ? "pk" : isOpen(b) ? "o" : "c"} />)}
          </div>

          {month.length === 0 ? (
            <p className="ci-empty">Nothing was charged in {MONTHS[mo]}. Use ‹ › to move to another month.</p>
          ) : (
            <div className="ci-cal" role="grid" aria-label={`${MONTHS[mo]} ${y}`}>
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <span key={d} className="ci-dow">{d}</span>)}
              <span className="ci-dow ci-wk-h" />
              {weeks.map((w, wi) => {
                const wOn = pick && "week" in pick && pick.week === wi;
                return (
                  <Fragment key={wi}>
                    {w.map((d) => {
                      const s = iso(d), bs = byDay.get(s) ?? [];
                      if (!inMonth(d)) return <span key={s} className="ci-day out">{dayLabel(s)}</span>;
                      if (!bs.length) return <span key={s} className={`ci-day none${wOn ? " wk" : ""}`}><em>{d.getUTCDate()}</em></span>;
                      const amt = sum(bs, (b) => b.owed), ph = sum(bs, (b) => b.phones), op = sum(bs, (b) => b.open);
                      const cls = s === peak ? "pk" : op > 0.0001 ? "o" : "c";
                      const sel = pick && "day" in pick && pick.day === s;
                      return (
                        <button key={s} type="button" className={`ci-day has ${cls}${sel ? " sel" : ""}${wOn ? " wk" : ""}`} aria-pressed={!!sel}
                          style={cls === "o" ? { background: `color-mix(in srgb, var(--ci-open) ${30 + Math.round((amt / dayMax) * 60)}%, var(--surface))` } : undefined}
                          onClick={() => setPick(sel ? null : { day: s })}
                          title={`${bs.length} ${bs.length === 1 ? "bill" : "bills"} · ${ph} phones · ${money(amt)}${op > 0.0001 ? ` · ${money(op)} open` : ""}`}>
                          <span className="ci-dtop"><em>{d.getUTCDate()}</em>
                            <span className="ci-stack" aria-hidden="true">{bs.slice(0, 3).map((b) => <i key={b.id} className={isOpen(b) ? "o" : undefined} />)}{bs.length > 3 && <small>+{bs.length - 3}</small>}</span>
                          </span>
                          <span className="ci-amt">{cls === "c" && <span aria-hidden="true">✓ </span>}{short(amt)}</span>
                          <small className="ci-ph">{ph} phones</small>
                        </button>
                      );
                    })}
                    <button type="button" className={`ci-wk${wsums[wi] === wmax && wmax > 1 ? " hi" : ""}${wOn ? " on" : ""}`} aria-pressed={!!wOn}
                      onClick={() => setPick(wOn ? null : { week: wi })} disabled={!wsums[wi]}>
                      <small>Week {isoWeek(w[0])}</small>
                      <b>{wsums[wi] ? short(wsums[wi]) : "—"}</b>
                      <i><b style={{ width: `${(wsums[wi] / wmax) * 100}%` }} /></i>
                    </button>
                  </Fragment>
                );
              })}
            </div>
          )}
        </section>

        <aside className="pl-side">
          <section className="pl-dark">
            <span className="pl-dark-k">{hw !== null ? `Week ${isoWeek(weeks[hw][0])}` : `${many ? "Import costs" : "Carriage"} in ${MONTHS[mo]}`}</span>
            <span className="pl-bignum">{money(hw !== null ? wsums[hw] : total)}<small>MMK</small></span>
            <span className="pl-dark-s">
              {hw !== null
                ? `${weekBills(hw).length} bills · ${sum(weekBills(hw), (b) => b.phones).toLocaleString("en-US")} phones · ${total ? Math.round((wsums[hw] / total) * 100) : 0}% of the month`
                : `${month.length} ${month.length === 1 ? "bill" : "bills"} · ${phones.toLocaleString("en-US")} phones${prevTotal && total ? ` · ${total >= prevTotal ? "up" : "down"} ${Math.abs(Math.round((total / prevTotal - 1) * 100))}% on ${MONTHS[(mo + 11) % 12]}` : ""}`}
            </span>
            {month.length > 0 && (
              <div className="pl-cols ci-cols" onPointerLeave={() => setHover(null)} role="group" aria-label="Weeks">
                {weeks.map((w, i) => {
                  const on = pick && "week" in pick && pick.week === i;
                  return (
                    <button key={i} type="button" className={`${wsums[i] === wmax ? "hi" : ""}${on ? " on" : ""}`} aria-pressed={!!on}
                      onPointerEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                      onClick={() => setPick(on ? null : { week: i })} disabled={!wsums[i]}
                      aria-label={`Week ${isoWeek(w[0])}: ${money(wsums[i])}`}>
                      <i style={{ height: `${Math.max(6, (wsums[i] / wmax) * 100)}%` }} /><small>W{isoWeek(w[0])}</small>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          <div className="pl-mini">
            <div><small>Usual rate</small><b>{usual ? money(usual) : "—"}</b><span className="ci-note">{usual ? `a phone · ${atUsual} of ${rates.length} bills` : "no phones this month"}</span></div>
            <div><small>Paid to date</small><b>{short(sum(bills, (b) => b.paid))}</b><span className="ci-note">all months</span></div>
          </div>

          {openAll.length > 0 ? (
            <div className="pl-suggest">
              <span className="pl-sug-k"><span className="pl-sug-ic">M</span>Suggestion</span>
              <b>{openAll.length} {openAll.length === 1 ? "bill" : "bills"} still open</b>
              <p>{moneyOrTrace(openAmt)} owed for {many ? "import costs" : "carriage"}. The oldest, {oldest.lc_no}, is {oldDays} {oldDays === 1 ? "day" : "days"} old.{openAll.length > 1 ? " Pay them together in one voucher." : ""}</p>
              <div className="pl-sug-row"><span className="pl-muted">{dayLabel(oldest.doc_date)}{openAll.length > 1 ? ` – ${dayLabel(openAll[0].doc_date)}` : ""}</span><Link href="/payables/couriers/pay" className="pl-export">Pay all open</Link></div>
            </div>
          ) : odd.length > 0 && (
            <div className="pl-suggest">
              <span className="pl-sug-k"><span className="pl-sug-ic">M</span>Worth a look</span>
              <b>{odd.length} {odd.length === 1 ? "bill is" : "bills are"} off the usual rate</b>
              <p>{odd[0].lc_no} on {dayLabel(odd[0].doc_date)} charged {money(rateOf(odd[0]))} a phone for {odd[0].phones} phones; most bills charged {money(usual)}.</p>
            </div>
          )}
        </aside>
      </div>

      <section className="pl-main bal2">
        <div className="pl-head">
          <div>
            <h2>{many ? "Import cost bills" : "Carriage inward bills"}</h2>
            <p>
              {pick ? <>{"day" in pick ? `Showing ${dayLabel(pick.day)}` : `Showing week ${isoWeek(weeks[pick.week][0])}`} · <button type="button" className="ci-clear" onClick={() => setPick(null)}>show the whole month</button></>
                : `${month.length} in ${MONTHS[mo]} ${y} · newest first`}
            </p>
          </div>
          <nav className="bal2-chips" aria-label="Show">
            {([["", "All"], ["open", "Open"], ["paid", "Paid"]] as const).map(([v, l]) => (
              <button key={v} type="button" className={tab === v ? "on" : undefined} aria-pressed={tab === v} onClick={() => setTab(v)}>
                {l}<small>{count(v)}</small>
              </button>
            ))}
          </nav>
        </div>
        <DataTable
          tableClassName="pl-table"
          rows={rows}
          emptyLabel={month.length ? "No bills here." : `Nothing owed for ${many ? "import costs" : "carriage inward"} in ${MONTHS[mo]}. A bill recorded as Pay later shows here until it is paid.`}
          searchPlaceholder="Search bills, receipts…"
          defaultSort={{ key: "n", dir: "desc" }}
          columns={[
            { key: "n", label: "#", sortable: true, align: "r" },
            { key: "date", label: "Date", sortable: true },
            { key: "lc", label: "Landed cost" },
            { key: "receipts", label: "Goods receipt" },
            ...(named ? [{ key: "courier", label: "Courier" }] : []),
            { key: "phones", label: "Phones", sortable: true, align: "r" as const },
            { key: "rate", label: "A phone", sortable: true, align: "r" as const },
            { key: "owed", label: "Charged", sortable: true, align: "r" as const },
            { key: "paid", label: "Paid", sortable: true, align: "r" as const },
            { key: "open", label: "Open", sortable: true, align: "r" as const },
            { key: "status", label: "Status" },
            { key: "actions", label: "" },
          ]}
          footer={
            <tr>
              <td colSpan={named ? 5 : 4}>Total · {list.length} {list.length === 1 ? "bill" : "bills"}</td>
              <td className="r">{sum(list, (b) => b.phones).toLocaleString("en-US")}</td>
              <td />
              <td className="r">{money(sum(list, (b) => b.owed))}</td>
              <td className="r">{money(sum(list, (b) => b.paid))}</td>
              <td className="r">{moneyOrTrace(sum(list, (b) => b.open))}</td>
              <td colSpan={2} />
            </tr>
          }
        />
      </section>
    </>
  );
}

/** The goods receipts: the first, and the rest behind "+N more". */
function Receipts({ refs }: { refs: { id: string; no: string }[] }) {
  const [all, setAll] = useState(false);
  if (refs.length <= 1) return <DocRefs refs={refs} />;
  return (
    <span className="ci-gr">
      <DocRefs refs={all ? refs : refs.slice(0, 1)} />
      <button type="button" className="ci-clear" onClick={() => setAll(!all)}>{all ? "show less" : `+${refs.length - 1} more`}</button>
    </span>
  );
}
