"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useState } from "react";
import { ChevronRight, Download, Search } from "lucide-react";
import { money, shortDate } from "@/lib/format";
import type { AdvanceRow } from "@/lib/queries";
import { downloadCsv } from "@/components/export-csv";
import { DateFilter, ANY_DATE, inDateRange, type DateRange } from "@/components/date-filter";

/**
 * Customer and supplier advances (2026-12-05): the money held as one figure
 * and where the rest went, what can be set against open invoices now, and one
 * table that switches between By customer (each opening into its advances)
 * and Every advance (each opening into the bills it went to). Nothing is
 * stored: taken is the document, applied the allocations that still stand,
 * what is left the difference. The date and the search narrow the figures and
 * both tables; "Can use now" always reads every advance, as it is an action.
 */
const HUE = ["#DCD7FA", "#F8D9C2", "#CDE7D8", "#F6DCE4", "#D6E2F4"];
const hueOf = (id: string) => HUE[[...id].reduce((t, c) => t + c.charCodeAt(0), 0) % HUE.length];
const initials = (name: string) => name.replace(/\(.*?\)/g, " ").split(/\s+/).filter((w) => /\p{L}|\d/u.test(w[0] ?? "")).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "·";
const short = (n: number) => {
  const a = Math.abs(n);
  if (a >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  return a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};
const PAGE_SIZES = [10, 25, 50, 100];

type ByRow = { id: string; code: string; name: string; mine: AdvanceRow[]; taken: number; applied: number; left: number; last: string; owed: number; usable: number };

function group(rows: AdvanceRow[], owed: Record<string, number>): ByRow[] {
  const by = new Map<string, ByRow>();
  for (const a of rows) {
    const g = by.get(a.partner_id) ?? { id: a.partner_id, code: a.partner_code, name: a.partner_name, mine: [], taken: 0, applied: 0, left: 0, last: a.doc_date, owed: owed[a.partner_id] ?? 0, usable: 0 };
    g.mine.push(a); g.taken += a.taken; g.applied += a.applied; g.left += a.remaining;
    if (a.doc_date > g.last) g.last = a.doc_date;
    by.set(a.partner_id, g);
  }
  for (const g of by.values()) g.usable = Math.max(0, Math.min(g.left, g.owed));
  return [...by.values()].sort((a, b) => b.left - a.left || b.taken - a.taken);
}

function Who({ id, name, code }: { id: string; name: string; code: string }) {
  return (
    <span className="pl-who">
      <span className="pl-av" style={{ background: hueOf(id) }} aria-hidden="true">{initials(name)}</span>
      <span><b>{name}</b><small>{code}</small></span>
    </span>
  );
}

export function AdvancesView({ side, advances, owed }: {
  side: "CUSTOMER" | "SUPPLIER"; advances: AdvanceRow[];
  /** What each partner still owes on open invoices or bills, by partner id. */
  owed: Record<string, number>;
}) {
  const sales = side === "CUSTOMER";
  const who = sales ? "Customer" : "Supplier";
  const docs = sales ? "invoices" : "bills";
  const base = sales ? "/receivables/receive" : "/payables/pay";
  const [view, setView] = useState<"by" | "all">("by");
  const [tab, setTab] = useState<"" | "open" | "spent">("");
  const [q, setQ] = useState("");
  const [dates, setDates] = useState<DateRange>(ANY_DATE);
  const [open, setOpen] = useState<string | null>(null);
  const [size, setSize] = useState(10);
  const [page, setPage] = useState(0);

  // One search for the partner and the documents; it and the dates narrow the figures and both tables.
  const scoped = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return advances.filter((r) => inDateRange(r.doc_date, dates) && (!needle || [r.partner_code, r.partner_name, r.doc_no, r.old_ref, r.account, r.reference,
      ...r.applications.flatMap((a) => [a.invoice_no, a.invoice_ref, a.application_no])].some((x) => x && String(x).toLowerCase().includes(needle))));
  }, [advances, q, dates]);
  const state = (r: AdvanceRow) => (r.remaining > 0.0001 ? "open" : "spent");
  const shown = useMemo(() => scoped.filter((r) => !tab || state(r) === tab), [scoped, tab]);
  useEffect(() => setPage(0), [tab, q, dates, size, view]);
  const pages = Math.max(1, Math.ceil(shown.length / size));
  const pageRows = shown.slice(page * size, page * size + size);
  const byRows = useMemo(() => group(scoped, owed), [scoped, owed]);

  const taken = scoped.reduce((s, r) => s + r.taken, 0);
  const applied = scoped.reduce((s, r) => s + r.applied, 0);
  const held = scoped.reduce((s, r) => s + r.remaining, 0);
  const waiting = byRows.filter((r) => r.left > 0.005 && r.owed < 0.005);
  const pct = (n: number) => (taken > 0 ? Math.round((n / taken) * 100) : 0);
  // An action, so it reads every advance whatever the filters say.
  const can = useMemo(() => group(advances, owed).filter((r) => r.usable > 0.005).sort((a, b) => b.usable - a.usable), [advances, owed]);
  const canAmt = can.reduce((t, r) => t + r.usable, 0);
  const oldest = advances.filter((a) => a.remaining > 0.0001).sort((a, b) => a.doc_date.localeCompare(b.doc_date))[0];
  const count = (t: "" | "open" | "spent") => scoped.filter((r) => !t || state(r) === t).length;
  const holders = byRows.filter((r) => r.left > 0.005).length;

  // The export keeps what the screen folds under each advance: one line for the
  // money, then one per invoice it went to — so the file answers "which bills".
  const exportCsv = () => {
    const csv: (string | number)[][] = [[
      "Line", "Date", "Document", "Old ref", `${who} code`, who, "Branch", sales ? "Received into" : "Paid from",
      sales ? "Advance received" : "Advance paid", "Applied", "Remaining", "Applied on", "Application", "Invoice", "Invoice old ref", "Amount applied",
    ]];
    for (const r of shown) {
      const lead = [r.doc_date, r.doc_no, r.old_ref ?? "", r.partner_code, r.partner_name, r.branch ?? "", r.account ?? ""];
      csv.push(["Advance", ...lead, r.taken, r.applied, r.remaining, "", "", "", "", ""]);
      for (const a of r.applications) csv.push(["Applied", ...lead, "", "", "", a.applied_on, a.application_no ?? "when taken", a.invoice_no, a.invoice_ref ?? "", a.amount]);
    }
    downloadCsv(sales ? "customer-advances" : "supplier-advances", csv);
  };

  const account = (r: AdvanceRow) => {
    const [code, ...rest] = (r.account ?? "").split(" · ");
    return rest.length ? <>{rest.join(" · ")}<small className="ci-sub">{code}</small></> : (r.account ?? "—");
  };

  return (
    <>
      <div className="pl-strip-bar">
        <div className="pl-seg"><small>{sales ? "Received" : "Paid"}</small><DateFilter value={dates} onChange={setDates} /></div>
        <span className="pl-seg pl-exp ci-acts" style={{ marginLeft: "auto" }}>
          <button type="button" className="pl-ghost ci-btn" onClick={exportCsv} disabled={shown.length === 0}><Download size={14} aria-hidden="true" /> Export</button>
          <Link href={base} className="pl-export">{sales ? "Receive payment" : "Pay supplier"}</Link>
        </span>
      </div>

      <section className="av-hero">
        <div className="bh-main av-main">
          <span className="bh-k">{sales ? "Held for customers" : "Held by suppliers"}</span>
          <span className="bh-big">{money(held)}<small>MMK</small></span>
          <span className="av-sub">{sales
            ? "Taken before any invoice. A liability until it goes onto an invoice, never a receivable."
            : "Paid before any bill. An asset until it goes onto a bill, never a payable."}</span>
          {taken > 0 && (
            <div className="av-split" role="img" aria-label={`${pct(applied)}% applied, ${pct(held)}% still held`}>
              <i className="ap" style={{ flexGrow: applied }} /><i className="hd" style={{ flexGrow: held }} />
            </div>
          )}
          <div className="av-facts">
            <span><i className="tk" /><small>{sales ? "Received ahead" : "Paid ahead"}</small><b>{money(taken)}</b><em>{scoped.length} {scoped.length === 1 ? "advance" : "advances"}</em></span>
            <span><i className="ap" /><small>Applied</small><b>{money(applied)}</b><em>{pct(applied)}% gone onto {docs}</em></span>
            <span><i className="hd" /><small>Still held</small><b>{money(held)}</b><em>{pct(held)}% on account · {holders} {sales ? (holders === 1 ? "customer" : "customers") : (holders === 1 ? "supplier" : "suppliers")}</em></span>
            <span><i className="wt" /><small>Waiting for {sales ? "an invoice" : "a bill"}</small><b>{money(waiting.reduce((t, r) => t + r.left, 0))}</b><em>{waiting.length} with nothing to set it against</em></span>
          </div>
        </div>

        <section className="pl-dark av-dark">
          <span className="pl-dark-k">Can use now</span>
          <span className="pl-bignum">{money(canAmt)}<small>MMK</small></span>
          <span className="pl-dark-s">{can.length
            ? `${can.length} ${sales ? (can.length === 1 ? "customer has" : "customers have") : (can.length === 1 ? "supplier has" : "suppliers have")} money on account and open ${docs}`
            : `Nothing on account matches an open ${sales ? "invoice" : "bill"}`}</span>
          {can.length > 0 && (
            <ul className="av-can">
              {can.slice(0, 4).map((r) => (
                <li key={r.id}><span className="av-pill" title={r.name}>{r.name}</span><b>{short(r.usable)}</b><Link href={`${base}?partner=${r.id}&advance=1`}>Use</Link></li>
              ))}
            </ul>
          )}
          {oldest && <span className="pl-dark-s av-old">Longest held: {oldest.doc_no}, {oldest.partner_name}, since {shortDate(oldest.doc_date)}</span>}
        </section>
      </section>

      <section className="pl-main bal2 av-card">
        <div className="pl-head">
          <div>
            <nav className="bal2-chips av-view" aria-label="View">
              <button type="button" className={view === "by" ? "on" : undefined} aria-pressed={view === "by"} onClick={() => { setView("by"); setOpen(null); }}>By {who.toLowerCase()}<small>{byRows.length}</small></button>
              <button type="button" className={view === "all" ? "on" : undefined} aria-pressed={view === "all"} onClick={() => { setView("all"); setOpen(null); }}>Every advance<small>{scoped.length}</small></button>
            </nav>
            <p>{view === "by" ? "Most left on account first · open one to see its advances" : "Newest first · open one to see where it went"}</p>
          </div>
          <span className="av-tools">
            {view === "all" && (
              <nav className="bal2-chips" aria-label="Show">
                {([["", "All"], ["open", "Unapplied"], ["spent", "Fully applied"]] as const).map(([v, l]) => (
                  <button key={v} type="button" className={tab === v ? "on" : undefined} aria-pressed={tab === v} onClick={() => setTab(v)}>{l}<small>{count(v)}</small></button>
                ))}
              </nav>
            )}
            <label className="dt-search av-search">
              <Search size={15} aria-hidden="true" />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${who.toLowerCase()} or document`} aria-label={`Search advances by ${who.toLowerCase()}, document or old reference`} />
            </label>
          </span>
        </div>

        <div className="tablewrap">
          {view === "by" ? (
            <table className="pl-table av-table">
              <thead><tr><th className="av-chev" /><th>{who}</th><th className="r">Advances</th><th>Last</th><th className="r">{sales ? "Received" : "Paid"} ahead</th><th>Applied</th><th className="r">Left on account</th><th className="r">Open {docs}</th><th /></tr></thead>
              <tbody>
                {byRows.length === 0 && <tr><td colSpan={9} className="empty">No {who.toLowerCase()} advances</td></tr>}
                {byRows.map((r) => {
                  const on = open === r.id;
                  return (
                    <Fragment key={r.id}>
                      <tr className={`pl-row${on ? " on" : ""}`} onClick={() => setOpen(on ? null : r.id)}>
                        <td className="av-chev"><button type="button" className="vicon" aria-expanded={on} aria-label={`${on ? "Hide" : "Show"} ${r.name}'s advances`} onClick={(e) => { e.stopPropagation(); setOpen(on ? null : r.id); }}><ChevronRight size={16} className={on ? "av-rot" : undefined} /></button></td>
                        <td><Who id={r.id} name={r.name} code={r.code} /></td>
                        <td className="r">{r.mine.length}</td>
                        <td className="pl-muted">{shortDate(r.last)}</td>
                        <td className="r">{money(r.taken)}</td>
                        <td className="av-barc"><span className="av-mini" aria-hidden="true"><i style={{ width: `${r.taken > 0 ? (r.applied / r.taken) * 100 : 0}%` }} /></span><small>{r.applied > 0.005 ? money(r.applied) : "—"}</small></td>
                        <td className="r">{r.left > 0.005 ? <strong className="bal-adv">{money(r.left)}</strong> : <span className="pl-muted">0</span>}</td>
                        <td className="r">{r.owed > 0.005 ? money(r.owed) : "—"}</td>
                        <td className="r" onClick={(e) => e.stopPropagation()}>
                          {r.usable > 0.005
                            ? <Link href={`${base}?partner=${r.id}&advance=1`} className="pl-export av-use">Use {short(r.usable)} on {docs}</Link>
                            : <span className="pl-muted av-note">{r.left > 0.005 ? `Waiting for ${sales ? "an invoice" : "a bill"}` : "Fully applied"}</span>}
                        </td>
                      </tr>
                      {on && (
                        <tr className="pl-docs"><td colSpan={9}>
                          <table>
                            <thead><tr><th>Date</th><th>Document</th><th>{sales ? "Received into" : "Paid from"}</th><th className="r">{sales ? "Received" : "Paid"}</th><th className="r">Applied</th><th className="r">Remaining</th></tr></thead>
                            <tbody>
                              {r.mine.map((a) => (
                                <tr key={a.id}>
                                  <td className="pl-muted">{shortDate(a.doc_date)}</td>
                                  <td><Link href={`/documents/${a.id}`} style={{ color: "var(--link)" }}>{a.doc_no}</Link>{a.old_ref && <small className="ci-sub">{a.old_ref}</small>}</td>
                                  <td className="pl-muted">{account(a)}</td>
                                  <td className="r">{money(a.taken)}</td>
                                  <td className="r pl-muted">{a.applied > 0.005 ? money(a.applied) : "—"}</td>
                                  <td className="r"><strong>{a.remaining > 0.0001 ? money(a.remaining) : "0"}</strong></td>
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
              {byRows.length > 1 && (
                <tfoot><tr><td /><td>Total · {byRows.length}</td><td className="r">{scoped.length}</td><td /><td className="r">{money(taken)}</td><td>{money(applied)}</td><td className="r">{money(held)}</td><td colSpan={2} /></tr></tfoot>
              )}
            </table>
          ) : (
            <table className="pl-table av-table">
              <thead><tr><th className="av-chev" /><th>Date</th><th>Document</th><th>{who}</th><th>{sales ? "Received into" : "Paid from"}</th><th className="r">{sales ? "Advance received" : "Advance paid"}</th><th className="r">Applied</th><th className="r">Remaining</th></tr></thead>
              <tbody>
                {pageRows.length === 0 && <tr><td colSpan={8} className="empty">{tab === "spent" ? "None fully applied yet" : tab === "open" ? "Nothing unapplied" : `No ${who.toLowerCase()} advances`}</td></tr>}
                {pageRows.map((r) => {
                  const on = open === r.id, can = r.applications.length > 0;
                  return (
                    <Fragment key={r.id}>
                      <tr className={`pl-row${on ? " on" : ""}`} onClick={() => can && setOpen(on ? null : r.id)} style={can ? { cursor: "pointer" } : undefined}>
                        <td className="av-chev">
                          {/* Nothing applied yet, nothing to show: no arrow rather than a dead one. */}
                          {can && <button type="button" className="vicon" aria-expanded={on} aria-label={`${on ? "Hide" : "Show"} where ${r.doc_no} went`} onClick={(e) => { e.stopPropagation(); setOpen(on ? null : r.id); }}><ChevronRight size={16} className={on ? "av-rot" : undefined} /></button>}
                        </td>
                        <td className="pl-muted">{shortDate(r.doc_date)}</td>
                        <td><Link href={`/documents/${r.id}`} style={{ color: "var(--link)" }} onClick={(e) => e.stopPropagation()}>{r.doc_no}</Link>{r.old_ref && <small className="ci-sub">{r.old_ref}</small>}</td>
                        <td><Who id={r.partner_id} name={r.partner_name} code={r.partner_code} /></td>
                        <td className="pl-muted">{account(r)}</td>
                        <td className="r">{money(r.taken)}</td>
                        <td className="r pl-muted">{r.applied > 0.005 ? money(r.applied) : "—"}</td>
                        <td className="r">{r.remaining > 0.0001 ? <strong className="bal-adv">{money(r.remaining)}</strong> : <span className="pl-muted">0</span>}</td>
                      </tr>
                      {on && (
                        <tr className="pl-docs"><td colSpan={8}>
                          <table>
                            <thead><tr><th>Applied on</th><th>{sales ? "Invoice" : "Bill"}</th><th>By</th><th className="r">Amount</th></tr></thead>
                            <tbody>
                              {r.applications.map((a) => (
                                <tr key={a.invoice_id + (a.application_id ?? "")}>
                                  <td className="pl-muted">{shortDate(a.applied_on)}</td>
                                  <td><Link href={`/documents/${a.invoice_id}`} style={{ color: "var(--link)" }}>{a.invoice_no}</Link>{a.invoice_ref && <span className="pl-muted"> · {a.invoice_ref}</span>}</td>
                                  <td className="pl-muted">{a.application_no ? <Link href={`/documents/${a.application_id}`} style={{ color: "var(--link)" }}>{a.application_no}</Link> : "when taken"}</td>
                                  <td className="r">{money(a.amount)}</td>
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
              {shown.length > 1 && (
                <tfoot><tr><td /><td colSpan={4}>Total · {shown.length} {shown.length === 1 ? "advance" : "advances"}</td><td className="r">{money(shown.reduce((t, r) => t + r.taken, 0))}</td><td className="r">{money(shown.reduce((t, r) => t + r.applied, 0))}</td><td className="r">{money(shown.reduce((t, r) => t + r.remaining, 0))}</td></tr></tfoot>
              )}
            </table>
          )}
        </div>

        {view === "all" && (
          <div className="adv-foot av-foot">
            <span className="page-sub">{shown.length} advance{shown.length === 1 ? "" : "s"}</span>
            <span className="adv-pager">
              {pages > 1 && (
                <>
                  <button type="button" className="ghost tiny" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
                  <span className="page-sub">{page + 1} / {pages}</span>
                  <button type="button" className="ghost tiny" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</button>
                </>
              )}
              <select value={size} onChange={(e) => setSize(Number(e.target.value))} aria-label="Rows per page">
                {PAGE_SIZES.map((n) => <option key={n} value={n}>{n} per page</option>)}
              </select>
            </span>
          </div>
        )}
      </section>
    </>
  );
}
