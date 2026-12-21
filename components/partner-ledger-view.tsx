"use client";

import { HUE, initials } from "@/lib/initials";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowDownLeft, ArrowUpRight, ChevronRight, Download, Scale } from "lucide-react";
import { money, shortDate, todayLocal } from "@/lib/format";
import type { PartnerLedger, Side } from "@/lib/partner-ledger";
import { PartnerPick } from "@/components/partner-pick";
import { AutoSubmit } from "./auto-submit";
import { exportLedger, periodText } from "./ledger-workbook";

/**
 * The supplier or customer ledger (redesigned 2026-12-04 after the owner's
 * reference): hairline filters; a main card with the grand total at a glance,
 * a dot strip of what was settled against what is still open, and one row
 * per partner (customers under their township, or one list) that opens to its
 * documents with the running balance; beside it a dark card with the balance
 * and what was settled each month, a suggestion, and two small figures.
 *
 * Everything is read from the ledger the page already loads: no new query.
 * Sort and grouping live here, outside the filter form, so changing them does
 * not reload the page. Export is unchanged: the whole ledger, as before.
 */
type Entry = PartnerLedger[number];
type SortKey = "most" | "least" | "name" | "recent";
const SORT: Record<SortKey, string> = { most: "Largest balance", least: "Smallest balance", name: "Name A–Z", recent: "Last activity" };

const short = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};
const lastOf = (g: Entry) => g.rows.reduce((d, r) => (r.date > d ? r.date : d), "");
const sum = (list: Entry[]) => list.reduce((a, g) => ({ c: a.c + g.charges, s: a.s + g.settles, b: a.b + g.closing }), { c: 0, s: 0, b: 0 });
const cmpOf = (k: SortKey) => ({
  most: (a: Entry, b: Entry) => b.closing - a.closing,
  least: (a: Entry, b: Entry) => a.closing - b.closing,
  name: (a: Entry, b: Entry) => a.name.localeCompare(b.name),
  recent: (a: Entry, b: Entry) => lastOf(b).localeCompare(lastOf(a)),
}[k]);

/** What a line is called and what the money did, by side (Other receivables and payables since 0290). */
const TEXT: Record<Side, { one: string; many: string; title: string; who: string; sub: string; settled: string; dark: string;
  owe: string; nudge: string; link: [string, string] | null; ahead: string | null }> = {
  CUSTOMER: { one: "customer", many: "customers", title: "Customers", who: "Customer", sub: "Sales and payments", settled: "Collected", dark: "Owed to us",
    owe: "owe", nudge: " A call to each moves most of the balance.", link: ["/receivables", "Open receivables"], ahead: "Paid ahead" },
  SUPPLIER: { one: "supplier", many: "suppliers", title: "Suppliers", who: "Supplier", sub: "Purchases and payments", settled: "Paid", dark: "We owe",
    owe: "are owed", nudge: " Paying them first settles most of the balance.", link: ["/payables", "Open payables"], ahead: "Paid ahead" },
  OTHER_RECEIVABLE: { one: "person", many: "people", title: "People", who: "Person", sub: "Money lent, received back and amounts owed", settled: "Received back",
    dark: "Owed to us", owe: "owe", nudge: " Asking each for it back clears most of the balance.", link: null, ahead: null },
  OTHER_PAYABLE: { one: "person", many: "people", title: "People", who: "Person", sub: "Money borrowed, paid back and amounts owed", settled: "Paid back",
    dark: "We owe", owe: "are owed", nudge: " Paying them back first clears most of the balance.", link: null, ahead: null },
};

export function PartnerLedgerView({ side, ledger, partners, townships, branches = [], sp, base, actions, empty }: {
  side: Side; ledger: PartnerLedger;
  partners: { id: string; code: string; name: string }[];
  townships?: string[];
  /** The branches this person may pick from; one or none hides the choice. */
  branches?: { id: string; code: string; name: string }[];
  sp: { partner?: string; township?: string; from?: string; to?: string; branch?: string; voided?: string };
  base: string;
  /** Links to post from here, at the end of the filter row; the first is the main one. */
  actions?: ReactNode;
  /** Shown instead of "Nothing in this period" when there is no line at all. */
  empty?: ReactNode;
}) {
  const cust = side === "CUSTOMER";
  const T = TEXT[side];
  const noun = (n: number) => (n === 1 ? T.one : T.many);
  const neg = (n: number) => (n < 0 ? "neg" : "");
  const [group, setGroup] = useState<"town" | "flat">(cust ? "town" : "flat");
  const [sort, setSort] = useState<SortKey>("most");
  // A ledger narrowed to a partner or two opens; the whole list starts as one line each.
  const [open, setOpen] = useState<Set<string>>(() => new Set(ledger.length <= 3 ? ledger.map((g) => g.partnerId) : []));
  const [shutTowns, setShutTowns] = useState<Set<string>>(new Set());
  const [hideTip, setHideTip] = useState(false);
  const [busy, setBusy] = useState(false);
  const flip = (set: Set<string>, key: string, put: (s: Set<string>) => void) => {
    const next = new Set(set); if (next.has(key)) next.delete(key); else next.add(key); put(next);
  };

  const all = sum(ledger);
  const top = Math.max(1, ...ledger.map((g) => g.closing));
  const groups = useMemo(() => {
    const cmp = cmpOf(sort);
    if (!cust || group === "flat") return [{ township: null as string | null, partners: [...ledger].sort(cmp) }];
    const towns = [...new Set(ledger.map((g) => g.township ?? ""))]
      .map((t) => ({ township: t as string | null, partners: ledger.filter((g) => (g.township ?? "") === t).sort(cmp) }));
    // Townships follow the sort as their customers do: by what the township owes, by name, or by its latest entry.
    const tb = (x: { partners: Entry[] }) => sum(x.partners).b;
    return towns.sort(sort === "least" ? (a, b) => tb(a) - tb(b)
      : sort === "name" ? (a, b) => (a.township || "~").localeCompare(b.township || "~")
      : sort === "recent" ? (a, b) => lastOf(b.partners[0]).localeCompare(lastOf(a.partners[0]))
      : (a, b) => tb(b) - tb(a));
  }, [ledger, cust, group, sort]);

  // What was settled each month in the period, for the dark card: the last six months that have entries.
  const months = useMemo(() => {
    const by = new Map<string, number>();
    for (const g of ledger) for (const r of g.rows) if (r.settle) by.set(r.date.slice(0, 7), (by.get(r.date.slice(0, 7)) ?? 0) + r.settle);
    const keys = [...by.keys()].sort().slice(-6);
    return keys.map((k) => ({ k, label: new Date(`${k}-01T00:00:00Z`).toLocaleString("en-GB", { month: "short", timeZone: "UTC" }), v: by.get(k)! }));
  }, [ledger]);
  const mmax = Math.max(1, ...months.map((m) => m.v));

  const owing = ledger.filter((g) => g.closing > 0);
  const owingTotal = owing.reduce((t, g) => t + g.closing, 0);
  const big = [...owing].sort((a, b) => b.closing - a.closing).slice(0, 3);
  const bigShare = owingTotal > 0 ? Math.round((big.reduce((t, g) => t + g.closing, 0) / owingTotal) * 100) : 0;
  const ahead = ledger.filter((g) => g.closing < 0);
  const quietCut = (() => { const d = new Date(`${todayLocal()}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 90); return d.toISOString().slice(0, 10); })();
  const quiet = owing.filter((g) => (lastOf(g) || "0000") < quietCut);
  const dots = 60, done = all.s + Math.max(0, all.b) > 0 ? Math.round((all.s / (all.s + Math.max(0, all.b))) * dots) : 0;
  const settled = T.settled;

  return (
    <>
      {/* One strip in the cards' own style (2026-12-04): each filter a segment with its label over its value,
          hairlines between, Export at the end. Same form, same names, same auto-submit as before. */}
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
          <small>{T.title}</small>
          <PartnerPick name="partner" value={sp.partner ?? ""} partners={partners}
            allLabel={`All ${T.many}`} label={T.title} />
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
        <span className={`pl-seg pl-exp${actions ? " pl-acts" : ""}`}>
          {actions}
          <button type="button" className={actions ? "pl-ghost" : "pl-export"} disabled={busy || ledger.length === 0}
            onClick={async () => { setBusy(true); try { await exportLedger(side, ledger, periodText(sp.from, sp.to)); } finally { setBusy(false); } }}>
            <Download size={15} aria-hidden="true" /> {busy ? "Exporting…" : "Export"}
          </button>
        </span>
      </form>

      {ledger.length === 0 ? (
        <div className="card"><div className="empty">{empty && !sp.partner && !sp.from && !sp.to ? empty : "Nothing in this period."}</div></div>
      ) : (
        <div className="pl-grid">
          <section className="pl-main" aria-label={T.title}>
            <div className="pl-head">
              <div>
                <h2>{T.title}</h2>
                <p>{T.sub} with the running balance{cust && group === "town" ? ", township by township" : ""}.</p>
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

            {/* The grand total at a glance (owner, 2026-12-04); the table's foot repeats it. */}
            <div className="pl-totals" aria-label={`Grand total, ${ledger.length} ${noun(ledger.length)}`}>
              <div className="pl-tot-k"><span className="pl-live" aria-hidden="true" />Grand total · {ledger.length.toLocaleString("en-US")} {noun(ledger.length)}</div>
              <div className="pl-tot"><span className="pl-ic up" aria-hidden="true"><ArrowUpRight size={17} /></span><span><small>Increase</small><b>{money(all.c)}</b></span></div>
              <div className="pl-tot"><span className="pl-ic down" aria-hidden="true"><ArrowDownLeft size={17} /></span><span><small>Decrease</small><b>{money(all.s)}</b></span></div>
              <div className="pl-tot bal"><span className="pl-ic eq" aria-hidden="true"><Scale size={17} /></span><span><small>Balance</small><b className={neg(all.b)}>{money(all.b)}</b></span></div>
            </div>
            <div className="pl-strip"><span><b>{short(all.s)}</b> {settled.toLowerCase()} in the period</span><span><b>{short(Math.max(0, all.b))}</b> still owed</span></div>
            <div className="pl-dotline" aria-hidden="true">{Array.from({ length: dots }, (_, i) => <i key={i} className={i < done ? "c" : "o"} />)}</div>

            <div className="pl-fold" role="group" aria-label="Fold">
              <button type="button" onClick={() => { setShutTowns(new Set()); setOpen(new Set(ledger.map((g) => g.partnerId))); }}>Open all</button>
              <button type="button" onClick={() => { setShutTowns(new Set()); setOpen(new Set()); }}>{T.title} only</button>
              {cust && group === "town" && <button type="button" onClick={() => setShutTowns(new Set(groups.map((g) => g.township ?? "")))}>Townships only</button>}
            </div>

            <div className="tablewrap">
              <table className="pl-table">
                <thead><tr><th>{T.who}</th><th className="r">Increase</th><th className="r">Decrease</th><th className="r">Balance</th><th className="pl-barcol"><span className="sr-only">Share</span></th></tr></thead>
                {groups.map((grp) => {
                  const key = grp.township ?? "";
                  const townShut = shutTowns.has(key);
                  const t = sum(grp.partners);
                  return (
                    <tbody key={key || "all"}>
                      {grp.township !== null && (
                        <tr className="pl-town" onClick={() => flip(shutTowns, key, setShutTowns)} aria-expanded={!townShut}>
                          <td><ChevronRight size={15} className={townShut ? "" : "on"} aria-hidden="true" /><b>{grp.township || "No township"}</b>
                            <span className="pl-muted"> · {grp.partners.length} {noun(grp.partners.length)}</span></td>
                          <td className="r">{money(t.c)}</td><td className="r">{money(t.s)}</td>
                          <td className={`r pl-strong ${neg(t.b)}`}>{money(t.b)}</td>
                          <td className="pl-barcol"><span className="pl-bar town"><i style={{ width: `${Math.max(2, (Math.max(0, t.b) / Math.max(1, all.b)) * 100)}%` }} /></span></td>
                        </tr>
                      )}
                      {!townShut && grp.partners.map((g, i) => {
                        const isOpen = open.has(g.partnerId);
                        const last = lastOf(g);
                        return (
                          <Fragment key={g.partnerId}>
                            <tr className={`pl-row${isOpen ? " on" : ""}`} onClick={() => flip(open, g.partnerId, setOpen)} aria-expanded={isOpen}>
                              <td><span className="pl-who">
                                <span className="pl-av" style={{ background: HUE[i % HUE.length] }} aria-hidden="true">{initials(g.name)}</span>
                                <span><b>{g.name}</b><small>{g.code}{last ? ` · last ${shortDate(last)}` : ""}</small></span>
                              </span></td>
                              <td className="r">{g.charges ? money(g.charges) : "—"}</td>
                              <td className="r pl-muted">{g.settles ? money(g.settles) : "—"}</td>
                              <td className={`r pl-strong ${neg(g.closing)}`}>{money(g.closing)}</td>
                              <td className="pl-barcol"><span className="pl-bar"><i style={{ width: `${Math.max(1, (Math.max(0, g.closing) / top) * 100)}%` }} /></span></td>
                            </tr>
                            {isOpen && (
                              <tr className="pl-docs"><td colSpan={5}>
                                <table>
                                  <thead><tr><th>Date</th><th>Type</th><th>Document</th><th>Old ref</th><th>Description</th><th className="r">Increase</th><th className="r">Decrease</th><th className="r">Balance</th></tr></thead>
                                  <tbody>
                                    <tr className="pl-open"><td /><td>Opening</td><td colSpan={3} /><td className={`r ${neg(g.opening)}`}>{g.opening ? money(g.opening) : ""}</td><td /><td className={`r ${neg(g.opening)}`}>{money(g.opening)}</td></tr>
                                    {g.rows.map((r) => (
                                      <tr key={`${r.entryNo}-${r.partnerId}-${r.kind}`}>
                                        <td className="code">{shortDate(r.date)}</td>
                                        <td>{r.kind}</td>
                                        <td className="code">{r.docId ? <Link href={`/documents/${r.docId}`}>{r.docNo}</Link> : r.entryNo}</td>
                                        <td className="code pl-muted">{r.oldRef ?? ""}</td>
                                        <td className="pl-muted pl-desc" title={r.description}>{r.description}</td>
                                        <td className="r">{r.charge ? money(r.charge) : ""}</td>
                                        <td className="r">{r.settle ? money(r.settle) : ""}</td>
                                        <td className={`r ${neg(r.balance)}`}><b>{money(r.balance)}</b></td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </td></tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  );
                })}
                {/* Every partner in view, whatever is folded: the same figures as the tiles above. */}
                <tfoot>
                  <tr><td><b>Grand total</b><span className="pl-muted"> · {ledger.length.toLocaleString("en-US")} {noun(ledger.length)}</span></td>
                    <td className="r">{money(all.c)}</td><td className="r">{money(all.s)}</td>
                    <td className={`r pl-strong ${neg(all.b)}`}>{money(all.b)}</td><td /></tr>
                </tfoot>
              </table>
            </div>
          </section>

          <aside className="pl-side">
            <section className="pl-dark">
              <span className="pl-dark-k">{T.dark}</span>
              <span className="pl-bignum">{money(all.b)}<small>MMK</small></span>
              <span className="pl-dark-s">{owing.length.toLocaleString("en-US")} {noun(owing.length)} with a balance</span>
              {months.length > 0 && (
                <>
                  <div className="pl-cols" aria-label={`${settled} by month`}>
                    {months.map((m, i) => (
                      <span key={m.k} className={i === months.length - 1 ? "hi" : undefined} title={`${m.label}: ${money(m.v)}`}>
                        <i style={{ height: `${Math.max(8, (m.v / mmax) * 100)}%` }} /><small>{m.label}</small>
                      </span>
                    ))}
                  </div>
                  <span className="pl-dark-s">{settled} by month</span>
                </>
              )}
            </section>
            {!hideTip && big.length >= 2 && (
              <section className="pl-suggest">
                <span className="pl-sug-k"><span className="pl-sug-ic" aria-hidden="true">M</span>Suggestion</span>
                <b>{big.length === 3 ? "Three" : "Two"} {noun(big.length)} hold {bigShare}%</b>
                <p>{big.map((g) => g.name).join(", ")} {T.owe} {short(big.reduce((t, g) => t + g.closing, 0))} between them.
                  {T.nudge}</p>
                <div className="pl-sug-row">
                  <span className="pl-avs" aria-hidden="true">{big.map((g, i) => <span key={g.partnerId} className="pl-av" style={{ background: HUE[i] }}>{initials(g.name)}</span>)}</span>
                  <span>
                    <button type="button" className="pl-ghost" onClick={() => setHideTip(true)}>Not now</button>
                    {T.link && <Link className="pl-black" href={T.link[0]}>{T.link[1]}</Link>}
                  </span>
                </div>
              </section>
            )}
            <section className="pl-mini">
              {T.ahead && <div><small>{T.ahead}</small><b>{money(ahead.reduce((t, g) => t - g.closing, 0))}</b><small>{ahead.length} {noun(ahead.length)}</small></div>}
              <div><small>Quiet 90+ days</small><b className={quiet.length ? "pl-warn" : undefined}>{short(quiet.reduce((t, g) => t + g.closing, 0))}</b>
                <small>{quiet.length} {noun(quiet.length)} with nothing booked</small></div>
            </section>
          </aside>
        </div>
      )}
    </>
  );
}
