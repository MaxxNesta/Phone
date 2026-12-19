import { BranchScope } from "@/components/branch-scope";
import { branchLocations, reportBranches } from "@/lib/branch-scope";
import { BranchFilter } from "@/components/branch-filter";
import Link from "next/link";
import { money } from "@/lib/db";
import { sql } from "@/lib/db";
import {
  getCompany, getAging, getOpenItems, type AgingSide,
} from "@/lib/queries";
import { HelpHint } from "@/components/help-hint";
import { ArAgingBoard, type AgingPartner } from "@/components/ar-aging-board";

type Bucket = { aging_bucket: string; invoices: number; total: string };
type OpenItem = {
  document_id: string; doc_no: string; partner_id: string; partner_name: string;
  partner_code: string | null; posting_date: string | null; due_date: string | null;
  gross_total: string; outstanding: string; aging_bucket: string;
  days_overdue: number | null;
};

const n = (v: unknown) => Number(v ?? 0);

/**
 * A plain YYYY-MM-DD, whatever the driver handed over.
 *
 * v_open_item's date columns arrive as Date objects rather than strings —
 * getOpenItems selects them raw, unlike the queries that to_char them — and a
 * Date has no localeCompare, so sorting on one throws. Normalised once here
 * rather than changed in the shared query, which the receivables and payables
 * screens also read.
 */
const isoDay = (v: unknown): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString().slice(0, 10);
};

export default async function AgingPage({
  searchParams,
}: {
  searchParams: Promise<{ side?: string; branch?: string }>;
}) {
  const { side, branch } = await searchParams;
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;

  const showAp = side === "ap";
  const docType: AgingSide = showAp ? "PURCHASE_INVOICE" : "SALES_INVOICE";

  /**
   * The date every band is measured against, read from the database rather
   * than from this server's clock.
   *
   * v_open_item buckets on CURRENT_DATE, so that is the only date the figures
   * were actually compared with — and a page that printed its own idea of
   * today could name a different one. It is stated because the arithmetic is
   * otherwise invisible: the table shows issued and due, and a reader asked to
   * believe "90+ days" has no third date on screen to check it against.
   */
  const [locs, branches] = await Promise.all([branchLocations(branch), reportBranches()]);
  const [asOfRow] = await sql`select to_char(fn_shop_today(), 'DD Mon YYYY') as d`;
  const asOf = String(asOfRow?.d ?? "");

  const [ar, ap, items] = await Promise.all([
    getAging(company.id, "SALES_INVOICE", locs) as unknown as Promise<Bucket[]>,
    getAging(company.id, "PURCHASE_INVOICE", locs) as unknown as Promise<Bucket[]>,
    getOpenItems(company.id, docType, locs) as unknown as Promise<OpenItem[]>,
  ]);

  const sum = (b: Bucket[]) => b.reduce((t, x) => t + n(x.total), 0);
  // Overdue is a missed deadline. Neither the not-yet-due nor the
  // no-deadline-at-all band has missed one.
  const overdue = (b: Bucket[]) =>
    b.filter((x) => x.aging_bucket !== "CURRENT" && x.aging_bucket !== "NO_DUE_DATE")
     .reduce((t, x) => t + n(x.total), 0);

  const arTotal = sum(ar), apTotal = sum(ap);
  const sideOverdue = overdue(showAp ? ap : ar);

  /**
   * One row per partner, with the invoices that make it up carried along.
   *
   * Grouped here rather than asked for per partner: the bills are already
   * loaded to produce the totals, so an opened row costs nothing and can
   * never show a figure that disagrees with the line above it.
   */
  const byPartner = new Map<string, AgingPartner>();
  for (const it of items) {
    let p = byPartner.get(it.partner_id);
    if (!p) {
      p = {
        partnerId: it.partner_id,
        partnerCode: it.partner_code ?? "",
        partnerName: it.partner_name,
        buckets: {}, total: 0, worstDays: null, invoices: [],
      };
      byPartner.set(it.partner_id, p);
    }
    const amount = n(it.outstanding);
    p.buckets[it.aging_bucket] = (p.buckets[it.aging_bucket] ?? 0) + amount;
    p.total += amount;
    if (it.days_overdue !== null && it.days_overdue > (p.worstDays ?? -1)) {
      p.worstDays = it.days_overdue;
    }
    p.invoices.push({
      documentId: it.document_id, docNo: it.doc_no,
      postingDate: isoDay(it.posting_date), dueDate: isoDay(it.due_date),
      grossTotal: n(it.gross_total), outstanding: amount,
      bucket: it.aging_bucket, daysOverdue: it.days_overdue,
    });
  }
  const partners = [...byPartner.values()].sort((a, b) => b.total - a.total);
  for (const p of partners) {
    // Oldest first inside a partner: the one to chase is at the top.
    p.invoices.sort((a, b) => (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"));
  }

  const agingHref = (ap: boolean) => { const q = new URLSearchParams(); if (ap) q.set("side", "ap"); if (branch) q.set("branch", branch); return `/finance/aging${q.size ? `?${q}` : ""}`; };
  const backTo = agingHref(showAp);
  // Not yet due, but due inside a week: what to chase, or to pay, next.
  const dueWeek = items.filter((i) => i.days_overdue !== null && i.days_overdue <= 0 && i.days_overdue > -8)
    .reduce((t, i) => t + n(i.outstanding), 0);
  const tab = (isAp: boolean) => (
    <Link className={`seg${showAp === isAp ? " on" : ""}`} aria-current={showAp === isAp ? "page" : undefined}
          href={agingHref(isAp)}>
      {isAp ? "We owe suppliers" : "Customers owe us"}
      <small className="ax-seg-n">{money(isAp ? apTotal : arTotal)}</small>
    </Link>
  );

  return (
    <>
      <div className="page-head">
        <h1>AR / AP aging</h1>
        <BranchScope />
        <span className="actions">
          <span className="asof">Measured as at {asOf}</span>
        </span>
        <HelpHint>
          What is owed, sorted by how late it is. A band counts the days from
          an invoice&rsquo;s due date to today — so a bill issued on the 5th and
          due on the 14th of April is 160 days late by the 21st of September,
          and the nine days it was given to pay are not what is being measured.
          A bill lands in a band by its own due date — nothing here is entered or stored, so an invoice moves
          between bands on its own as the date passes and leaves the moment it
          is paid. Not yet due means the due date is still ahead; No due date
          means none was agreed. The figures are the same ones Receivables and Payables show,
          read from the same open items, so the three screens cannot disagree.
        </HelpHint>
      </div>

      <nav className="segmented ax-side" aria-label="Side">{tab(false)}{tab(true)}</nav>
      {branches.length > 1 && <div className="pl-strip-bar" style={{ width: "fit-content" }}><BranchFilter branches={branches} value={branch} /></div>}

      <ArAgingBoard key={showAp ? "ap" : "ar"} partners={partners} owedToUs={!showAp} backTo={backTo}
        overdue={sideOverdue} dueWeek={dueWeek} />
    </>
  );
}
