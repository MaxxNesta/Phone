"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { ChevronRight, Download, Search } from "lucide-react";
import { money } from "@/lib/format";
import { BUCKETS } from "@/components/aging-bands";
import { AgingStrip, AgingMix, downloadCsv } from "@/components/aging-strip";

export type AgingInvoice = {
  documentId: string; docNo: string; postingDate: string | null; dueDate: string | null;
  grossTotal: number; outstanding: number; bucket: string; daysOverdue: number | null;
};
export type AgingPartner = {
  partnerId: string; partnerCode: string; partnerName: string;
  buckets: Record<string, number>; total: number; worstDays: number | null; invoices: AgingInvoice[];
};

const bandOf = (b: string) => BUCKETS.find((x) => x.bucket === b);
const day = (iso: string | null) => (iso
  ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit" }) : null);
const late = (d: number | null) => (d === null ? "No due date" : d > 0 ? `${d} days late` : d === 0 ? "Due today" : `Due in ${-d} d`);

/**
 * One side of AR/AP aging: the strip of bands, and every partner with a
 * balance. A partner opens to its invoices as rows of the same table, each
 * amount under its own band. A picked band keeps the partners with money in
 * it, and of each only those invoices. Everything here was loaded with the
 * totals, so nothing is fetched and no figure can disagree with another.
 */
export function ArAgingBoard({ partners, owedToUs, backTo, overdue, dueWeek }: {
  partners: AgingPartner[];
  /** Past their due date, and falling due inside a week: the headline figures. */
  overdue: number;
  dueWeek: number;
  /** True on the customer side: they owe us. */
  owedToUs: boolean;
  /** Where a document's back arrow returns to. */
  backTo: string;
}) {
  const [pick, setPick] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<string>>(() => new Set(partners[0] ? [partners[0].partnerId] : []));
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const sums = BUCKETS.map((b) => ({
    ...b,
    amount: partners.reduce((t, p) => t + (p.buckets[b.bucket] ?? 0), 0),
    count: partners.reduce((t, p) => t + p.invoices.filter((i) => i.bucket === b.bucket).length, 0),
  }));
  const grand = sums.reduce((t, s) => t + s.amount, 0);
  const sel = pick ? sums.find((s) => s.bucket === pick)! : null;
  const needle = q.trim().toLowerCase();
  const shown = partners
    .filter((p) => !pick || (p.buckets[pick] ?? 0) > 0)
    .filter((p) => !needle || `${p.partnerName} ${p.partnerCode} ${p.invoices.map((i) => i.docNo).join(" ")}`.toLowerCase().includes(needle))
    .sort((a, b) => (pick ? (b.buckets[pick] ?? 0) - (a.buckets[pick] ?? 0) : b.total - a.total));
  const allOpen = shown.length > 0 && shown.every((p) => open.has(p.partnerId));
  const who = owedToUs ? "customer" : "supplier";

  const exportCsv = () => downloadCsv(owedToUs ? "customer-aging.csv" : "supplier-aging.csv",
    ["Code", owedToUs ? "Customer" : "Supplier", "Invoice", "Issued", "Due", "Band", "Invoiced", "Outstanding"],
    shown.flatMap((p) => p.invoices.filter((i) => !pick || i.bucket === pick).map((i) => [
      p.partnerCode, p.partnerName, i.docNo, i.postingDate ?? "", i.dueDate ?? "", bandOf(i.bucket)?.label ?? i.bucket,
      Math.round(i.grossTotal), Math.round(i.outstanding)])));

  return (
    <>
      <section className="card ax-top">
        <div className="ax-sum">
          <div className="ax-sum-main">
            <span className="page-sub">{owedToUs ? "Customers owe us" : "We owe suppliers"}</span>
            <span className="ax-big">{money(grand)}<small>MMK</small></span>
          </div>
          <div className="ax-facts">
            <span><small>Overdue</small><b className={overdue > 0 ? "bad" : undefined}>{money(overdue)}</b> <small>{grand ? Math.round((overdue / grand) * 100) : 0}%</small></span>
            <span><small>Due in the next 7 days</small><b>{money(dueWeek)}</b></span>
            <span><small>{owedToUs ? "Customers" : "Suppliers"} with a balance</small><b>{partners.length}</b></span>
          </div>
        </div>
        <AgingStrip label="Aging bands" pick={pick} onPick={setPick}
        bands={sums.map((s) => ({ key: s.bucket, label: s.label, band: s.band, ink: s.ink, amount: s.amount,
          value: money(s.amount), note: `${grand ? Math.round((s.amount / grand) * 100) : 0}% · ${s.count} invoice${s.count === 1 ? "" : "s"}` }))} />
      </section>

      <section className="card ax-card">
        <div className="ax-head">
          <div>
            <h2>{sel ? `${sel.label} · ${who}s` : `By ${who}`}</h2>
            <span className="page-sub">{sel
              ? `${shown.length} ${who}${shown.length === 1 ? "" : "s"} with money in this band, ${money(sel.amount)} in all`
              : "Click a name to see its invoices, oldest first"}</span>
          </div>
          <div className="ax-tools">
            {sel && <button type="button" className="btn ghost" onClick={() => setPick(null)}>Clear {sel.label}</button>}
            <button type="button" className="btn ghost" onClick={() => setOpen(allOpen ? new Set() : new Set(shown.map((p) => p.partnerId)))}>
              {allOpen ? "Collapse all" : "Expand all"}</button>
            <button type="button" className="btn ghost" onClick={exportCsv}><Download size={14} aria-hidden="true" /> Export</button>
            <label className="dt-search ax-search">
              <Search size={15} aria-hidden="true" />
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)}
                placeholder={owedToUs ? "Customer or invoice no." : "Supplier or bill no."} aria-label="Search" />
            </label>
          </div>
        </div>

        <div className="ax-wrap">
          <table className="ax-table">
            <thead>
              <tr>
                <th>{owedToUs ? "Customer" : "Supplier"}</th>
                {BUCKETS.map((b) => (
                  <th key={b.key} className="r ax-band">
                    <span className={`ax-colhead${pick === b.bucket ? " on" : ""}`}><i style={{ background: b.band }} />{b.label.replace(" days", "")}</span>
                  </th>
                ))}
                <th className="r">Total</th>
                <th className="r ax-band">Oldest</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => {
                const isOpen = open.has(p.partnerId);
                const invs = p.invoices.filter((i) => !pick || i.bucket === pick)
                  .sort((a, b) => (b.daysOverdue ?? -1e9) - (a.daysOverdue ?? -1e9));
                return (
                  <Fragment key={p.partnerId}>
                    <tr className="ax-p" data-open={isOpen || undefined} onClick={() => toggle(p.partnerId)}>
                      <td>
                        <span className="ax-who">
                          <button type="button" className="ax-exp" aria-expanded={isOpen}
                            aria-label={`${isOpen ? "Hide" : "Show"} invoices for ${p.partnerName}`}
                            onClick={(e) => { e.stopPropagation(); toggle(p.partnerId); }}>
                            <ChevronRight size={14} aria-hidden="true" />
                          </button>
                          <span>
                            <strong>{p.partnerName}</strong>
                            <small>{[p.partnerCode, `${p.invoices.length} invoice${p.invoices.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}</small>
                            <AgingMix parts={BUCKETS.map((b) => ({ band: b.band, amount: p.buckets[b.bucket] ?? 0 }))} />
                          </span>
                        </span>
                      </td>
                      {BUCKETS.map((b, i) => {
                        const v = p.buckets[b.bucket] ?? 0;
                        return <td key={b.key} className={`r ax-band ax-num${pick === b.bucket ? " on" : ""}`}
                          style={{ ["--t" as string]: v && i > 0 ? b.ink : undefined }}>{v ? money(v) : <span className="ax-nil">—</span>}</td>;
                      })}
                      <td className="r ax-num ax-total">{money(p.total)}<small className={`ax-narrow${p.worstDays && p.worstDays > 0 ? " late" : ""}`}>{late(p.worstDays)}</small></td>
                      <td className={`r ax-band ax-late${p.worstDays && p.worstDays > 90 ? " bad" : ""}`}>{late(p.worstDays)}</td>
                    </tr>
                    {isOpen && invs.map((inv) => {
                      const b = bandOf(inv.bucket);
                      const partly = inv.outstanding < inv.grossTotal - 0.5;
                      return (
                        <tr key={inv.documentId} className="ax-c">
                          <td>
                            <span className="ax-doc">
                              <Link href={`/documents/${inv.documentId}?back=${encodeURIComponent(backTo)}`}>{inv.docNo}</Link>
                              <small>Issued {day(inv.postingDate) ?? "—"}{inv.dueDate ? ` · due ${day(inv.dueDate)}` : " · no due date agreed"}</small>
                              {b && <span className="ax-tag ax-narrow" style={{ ["--b" as string]: b.band, ["--t" as string]: b.ink }}>{b.label}</span>}
                            </span>
                          </td>
                          {BUCKETS.map((bb, i) => (
                            <td key={bb.key} className={`r ax-band ax-num${pick === bb.bucket ? " on" : ""}`}
                              style={{ ["--t" as string]: i > 0 ? bb.ink : undefined }}>
                              {inv.bucket === bb.bucket
                                ? <>{money(inv.outstanding)}{partly && <small>of {money(inv.grossTotal)}</small>}</>
                                : <span className="ax-nil">—</span>}
                            </td>
                          ))}
                          <td className="r ax-num ax-total">{money(inv.outstanding)}{partly && <small className="ax-narrow">of {money(inv.grossTotal)}</small>}<small className={`ax-narrow${inv.daysOverdue && inv.daysOverdue > 0 ? " late" : ""}`}>{late(inv.daysOverdue)}</small></td>
                          <td className={`r ax-band ax-late${inv.daysOverdue && inv.daysOverdue > 90 ? " bad" : ""}`}>{late(inv.daysOverdue)}</td>
                        </tr>
                      );
                    })}
                  </Fragment>
                );
              })}
              {shown.length === 0 && (
                <tr><td colSpan={BUCKETS.length + 3} className="ax-empty">
                  {partners.length ? "Nothing matches. Clear the band or the search." : "Nothing outstanding on this side. An invoice appears here while it is unpaid and leaves when it is settled."}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="ax-foot">
          <span className="page-sub">{owedToUs ? "Total receivable" : "Total payable"}{sel ? ` in ${sel.label.toLowerCase()}` : ""}</span>
          <strong className="ax-num">{money(shown.reduce((t, p) => t + (pick ? p.buckets[pick] ?? 0 : p.total), 0))} MMK</strong>
        </div>
      </section>
    </>
  );
}
