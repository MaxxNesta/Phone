import { seenLocations } from "@/lib/branch-scope";
import Link from "next/link";
import { money, shortDate } from "@/lib/db";
import {
  invoiceDisplayStatus, INVOICE_STATUS_LABEL, INVOICE_STATUS_PILL,
  type InvoiceDisplayStatus,
} from "@/lib/format";
import { getCompany, getInvoiceList, getDocumentDrafts } from "@/lib/queries";
import { PurchaseInvoiceExport } from "@/components/sales-invoice-export";
import { DataTable, type DataRow } from "@/components/data-table";
import { serverPage } from "@/lib/server-page";
import { HelpHint } from "@/components/help-hint";
import { getImportedInvoiceRows } from "@/lib/historical-purchases";
import { dateWindow, type DateRange } from "@/lib/date-range";
import { overview, parsePick, periodWords, previousWords } from "@/lib/invoice-overview";
import { InvoiceOverview, InvoicePeriod, InvoiceListLink, LIST_ID } from "@/components/invoice-overview";
import { PartnerCell } from "@/components/balance-hero";
import { withDayHeads } from "@/components/invoice-day-heads";

const toTime = (v: unknown) => (v ? new Date(v as string).getTime() : 0);
const dayOf = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : "");
const short = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(n / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M` : a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};
const DEFAULT_SORT = { key: "posting_date", dir: "desc" as const };

/** Imported from the old system: a record, never a payable, so a status of its own. */
type ListStatus = InvoiceDisplayStatus | "IMPORTED";
const LABEL: Record<ListStatus, string> = { ...INVOICE_STATUS_LABEL, IMPORTED: "History" };
const PILL: Record<ListStatus, string> = { ...INVOICE_STATUS_PILL, IMPORTED: "info" };

const TABS: Array<["" | ListStatus, string]> = [
  ["", "All"],
  ["DRAFT", "Draft"],
  ["OPEN", "Posted"],
  ["PARTIALLY_PAID", "Partially Paid"],
  ["PAID", "Paid"],
  ["OVERDUE", "Overdue"],
  ["IMPORTED", "History records"],
];

export default async function PurchaseInvoices({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const { status, supplier } = sp;
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;

  // Independent reads, so in parallel: one wait, not three.
  const locs = await seenLocations();
  const [posted0, drafts0, imported0] = await Promise.all([
    getInvoiceList(company.id, "PURCHASE_INVOICE", locs),
    getDocumentDrafts(company.id, "PURCHASE_INVOICE"),
    getImportedInvoiceRows(company.id, locs),
  ]);
  const postedRows = posted0 as any[];

  // Unfinished bills, in the same shape as the rest of the list. They live in
  // their own table rather than in `document` (migration 0103), so they are
  // joined on here. Nil paid and nil outstanding are the truth: a draft has
  // never been a payable.
  const drafts = drafts0 as any[];
  const draftRows = drafts.map((d) => ({
    document_id: d.id, draft_id: d.id as string,
    doc_no: null, posting_date: d.doc_date, due_date: null,
    partner_id: null, partner_code: d.partner_code,
    partner_name: d.partner_name ?? "No supplier yet",
    gross_total: d.total, paid: 0, outstanding: 0,
    doc_status: "DRAFT", payment_status: null, days_overdue: null,
    line_count: Number(d.line_count ?? 0),
  }));

  // Imported from the old system. Nothing paid, nothing owing: they never
  // were payables here, so they stay out of every total above the list.
  const importedRows = (imported0 as any[]).map((h) => ({
    document_id: h.id, imported: true, old_ref: h.old_ref as string,
    doc_no: h.invoice_no, posting_date: h.doc_date, due_date: null,
    partner_id: h.partner_id, partner_code: h.partner_code, partner_name: h.partner_name,
    gross_total: h.net_total, paid: 0, outstanding: 0,
    doc_status: "IMPORTED", payment_status: null, days_overdue: null, item_qty: h.item_qty,
  }));

  const withStatus = ([...draftRows, ...postedRows, ...importedRows] as any[]).map((r) => ({
    ...r,
    display: (r.imported ? "IMPORTED" : invoiceDisplayStatus({
      docStatus: r.doc_status, paymentStatus: r.payment_status,
      outstanding: r.outstanding, daysOverdue: r.days_overdue,
    })) as ListStatus,
  }));

  const forSupplier = supplier ? withStatus.filter((r) => r.partner_id === supplier) : withStatus;
  const byKey = new Map(forSupplier.map((r) => [r.document_id as string, r]));
  // Paid is new money; an advance put against a bill is shown on its own.
  const advOf = (r: any) => Number(r.adv_applied ?? 0);
  const supplierName = supplier ? forSupplier[0]?.partner_name : null;

  const rowsAll: DataRow[] = forSupplier.map((i) => ({
    key: i.document_id,
    searchText: [i.doc_no, i.old_ref, i.source_ref, i.partner_name].filter(Boolean).join(" "),
    facet: { supplier: i.partner_id ?? "" },
    sort: {
      doc_no: i.doc_no ?? "",
      kind: i.imported ? "Imported historical" : i.source_ref ? "Imported" : "Normal",
      old_ref: i.old_ref ?? i.source_ref ?? "",
      item_qty: Number(i.item_qty ?? 0),
      posting_date: toTime(i.posting_date),
      due_date: toTime(i.due_date),
      partner_name: i.partner_name ?? "",
      gross_total: Number(i.gross_total),
      paid: Number(i.paid) - advOf(i),
      adv_applied: advOf(i),
      outstanding: Number(i.outstanding),
      display: LABEL[i.display as ListStatus],
    },
    // Built only when sent: of a long list, only the page on screen is.
    get node() {
      const late = i.display === "OVERDUE" ? Number(i.days_overdue ?? 0) : 0;
      const owed = Number(i.outstanding), total = Number(i.gross_total);
      return (
      <tr className="link">
        <td className="code">
          {/* A draft has no document to open — the link goes back to the
              form it came out of. */}
          <Link href={i.draft_id ? `/purchases/new?draft=${i.draft_id}`
                      : i.imported ? `/purchases/invoices/imported?q=${encodeURIComponent(i.doc_no)}` : `/documents/${i.document_id}`}
                style={{ color: "var(--link)" }}>
            {i.doc_no ?? "Resume"}
          </Link>
        </td>
        <td className="narrow">{i.imported ? "Imported historical" : i.channel === "OPENING" ? "Opening balance" : i.source_ref ? "Imported" : "Normal"}</td>
        <td className="code narrow">{i.old_ref ?? i.source_ref ?? "—"}</td>
        <td className="code">{shortDate(i.posting_date)}</td>
        <td className="code">
          {i.due_date ? shortDate(i.due_date) : "—"}
          {late > 0 && <small className="iv-late">{late} {late === 1 ? "day" : "days"} late</small>}
        </td>
        <td className="wrap">
          {i.draft_id ? (
            <>
              {i.partner_name}
              <div className="subline">
                {i.line_count === 1 ? "1 line" : `${i.line_count} lines`} · not posted
              </div>
            </>
          ) : (
            <Link href={`/purchases/invoices?supplier=${i.partner_id}`} className="iv-who">
              <PartnerCell id={i.partner_id} name={i.partner_name} code={i.partner_code ?? null} />
            </Link>
          )}
        </td>
        <td className="r narrow">{i.draft_id ? "—" : Number(i.item_qty ?? 0).toLocaleString("en-US")}</td>
        <td className="r">{money(i.gross_total)}</td>
        <td className="r pl-muted">{i.imported ? "—" : money(Number(i.paid) - advOf(i))}</td>
        <td className="r">{advOf(i) > 0.005 ? <span className="bal-adv">{money(advOf(i))}</span> : "—"}</td>
        <td className="r">
          {i.imported ? "—" : <strong>{money(i.outstanding)}</strong>}
          {!i.imported && owed > 0.005 && owed < total - 0.005 && <span className="iv-mini" aria-hidden="true"><i style={{ width: `${((total - owed) / total) * 100}%` }} /></span>}
        </td>
        <td>
          <span className={`pill ${PILL[i.display as ListStatus]}`}>
            {LABEL[i.display as ListStatus]}
          </span>
        </td>
        <td className="tight">
          {i.doc_status === "POSTED" && Number(i.outstanding) > 0 && (
            <Link href={`/payables/pay?partner=${i.partner_id}&invoice=${i.document_id}`} className="btn ghost tiny">
              Pay
            </Link>
          )}
        </td>
      </tr>
      );
    },
  }));

  /* Everything above the list adds up what it matches (2026-12-05): the
     period, the search and the filters, on every page — every status, so
     picking one does not empty the cards. Posted bills only: drafts were never
     payables and history records stay out of every total. No query of its own. */
  const base = serverPage(rowsAll, sp, DEFAULT_SORT);
  const matched = base.matched.map((r) => byKey.get(r.key)!);
  const posted = matched.filter((r) => r.doc_status === "POSTED");
  const dates = { preset: sp.dp ?? "", from: sp.dfrom ?? "", to: sp.dto ?? "" } as DateRange;
  const win = dateWindow(dates);
  const ov = overview(posted.map((r) => ({
    // An opening payable is still owed but was not bought in the period.
    date: dayOf(r.posting_date), total: r.channel === "OPENING" ? 0 : Number(r.gross_total), owed: Number(r.outstanding),
    overdue: r.display === "OVERDUE", late: r.display === "OVERDUE" ? Number(r.days_overdue ?? 0) : 0,
    partner_id: r.partner_id, partner_name: r.partner_name, display: r.display,
  })), win, ["PAID", "PARTIALLY_PAID", "OPEN", "OVERDUE"]);
  const totalAdv = posted.reduce((s, r) => s + advOf(r), 0);
  const totalPaid = posted.reduce((s, r) => s + Number(r.paid), 0) - totalAdv;
  // The same filters over the period just before, for the comparison.
  let prevPct: number | null = null;
  if (win && Number.isFinite(win[0]) && Number.isFinite(win[1])) {
    const len = win[1] - win[0];
    const prev = serverPage(rowsAll, { ...sp, dp: "custom", dfrom: dayOf(win[0] - len), dto: dayOf(win[0] - 86_400_000) }, DEFAULT_SORT)
      .matched.map((r) => byKey.get(r.key)!).filter((r) => r.doc_status === "POSTED").reduce((t, r) => t + Number(r.gross_total), 0);
    if (prev > 0.005) prevPct = Math.round((ov.total / prev - 1) * 100);
  }

  // The list: the status on top of everything else, then the page on screen.
  // A bar picked above (?pick=) narrows the list to its days; the figures above keep the whole period.
  const pick = parsePick(sp.pick);
  const inPick = (k: string) => { if (!pick) return true; const d = dayOf(byKey.get(k)?.posting_date); return d >= pick.from && d <= pick.to; };
  const listRows = rowsAll.filter((r) => (!status || byKey.get(r.key)?.display === status) && inPick(r.key));
  const page = serverPage(listRows, sp, DEFAULT_SORT);
  const dateOf = new Map(page.matched.map((r) => [r.key, dayOf(byKey.get(r.key)?.posting_date)]));
  const dayTotals = new Map<string, { n: number; total: number; owed: number }>();
  for (const r of page.matched) {
    const i = byKey.get(r.key)!, d = dateOf.get(r.key)!;
    const t = dayTotals.get(d) ?? { n: 0, total: 0, owed: 0 };
    t.n++; if (i.doc_status === "POSTED") { t.total += Number(i.gross_total); t.owed += Number(i.outstanding); }
    dayTotals.set(d, t);
  }
  const byDate = !page.server.sort || page.server.sort.key === "posting_date";
  const COLUMNS = [
    { key: "doc_no", label: "Invoice #", sortable: true },
    { key: "kind", label: "Type", sortable: true },
    { key: "old_ref", label: "Old document ID", sortable: true },
    { key: "posting_date", label: "Date", sortable: true },
    { key: "due_date", label: "Due Date", sortable: true },
    { key: "partner_name", label: "Supplier", sortable: true },
    { key: "item_qty", label: "Items", sortable: true, align: "r" as const },
    { key: "gross_total", label: "Total", sortable: true, align: "r" as const },
    { key: "paid", label: "Paid", sortable: true, align: "r" as const },
    { key: "adv_applied", label: "Adv. applied", sortable: true, align: "r" as const },
    { key: "outstanding", label: "Balance", sortable: true, align: "r" as const },
    { key: "display", label: "Status", sortable: true },
    { key: "actions", label: "" },
  ];
  const shown = byDate ? withDayHeads(page.rows, dateOf, dayTotals, COLUMNS.length, ["bill", "bills"], "to pay") : page.rows;

  const href = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (v && k !== "page" && !(k in patch)) p.set(k, v);
    for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v);
    const s = p.toString();
    return `/purchases/invoices${s ? `?${s}` : ""}`;
  };
  const count = (s: string) => matched.filter((r) => (!s || r.display === s) && inPick(r.document_id)).length;
  const draftsHere = matched.filter((r) => r.doc_status === "DRAFT");
  const words = periodWords(dates.preset, dates.from, dates.to);
  const lead = `${ov.count.toLocaleString("en-US")} ${ov.count === 1 ? "bill" : "bills"}${words ? ` ${words}` : ""} for ${short(ov.total)}`
    + (prevPct !== null ? `, ${prevPct >= 0 ? "up" : "down"} ${Math.abs(prevPct)}% on ${previousWords(dates.preset)}` : "")
    + ` · ${short(ov.owed)} still to pay`;

  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">{lead}</span>
          <h1>Purchase Invoices</h1>
          <HelpHint>
            {supplierName ? (
              <>
                Filtered to <strong>{supplierName}</strong>.{" "}
                <Link href="/purchases/invoices" style={{ color: "var(--link)" }}>Clear</Link>
              </>
            ) : (
              "Every supplier bill. The cards, the bars and the panels add up what the list below matches: the period, the search and the filters. History records from the old system stay out of every total."
            )}
          </HelpHint>
        </div>
        <span className="iv-head-acts">
          <InvoicePeriod label="Bill date" value={dates} />
          {supplierName && <span className="iv-chip">Supplier: {supplierName} <Link href={href({ supplier: null })} aria-label="Clear">×</Link></span>}
          <Link href="/purchases/invoices/import" className="pl-ghost ci-btn">Import invoices</Link>
          <Link href="/purchases/new" className="pl-export">+ New purchase invoice</Link>
        </span>
      </div>


      <InvoiceOverview sales={false} ov={ov} prevPct={prevPct} prevName={previousWords(dates.preset)} received={totalPaid} adv={totalAdv}
        active={status ?? ""}
        pick={pick}
        hrefs={{ all: href({ status: null, pick: null }), paid: href({ status: "PAID", pick: null }), open: href({ status: "OPEN", pick: null }), overdue: href({ status: "OVERDUE", pick: null }), pay: "/payables/pay",
          status: Object.fromEntries(["PAID", "PARTIALLY_PAID", "OPEN", "OVERDUE"].map((s) => [s, href({ status: s, pick: null })])) }}
        statusLabel={LABEL} partnerBase="/purchases/invoices?supplier=" />

      <section className="pl-main bal2 iv-list" id={LIST_ID}>
        <div className="pl-head">
          <div>
            <h2>{TABS.find(([v]) => v === (status ?? ""))?.[1] ?? "All"}{status === "IMPORTED" ? "" : " bills"}</h2>
            <p>{page.matched.length.toLocaleString("en-US")} {page.matched.length === 1 ? "bill" : "bills"}{pick ? <> · {pick.from === pick.to ? shortDate(pick.from) : `${shortDate(pick.from)} – ${shortDate(pick.to)}`} · <Link href={href({ pick: null })} scroll={false}>show the whole period</Link></> : byDate ? " · newest first, by day" : ""}</p>
          </div>
          <nav className="bal2-chips iv-chips" aria-label="Status">
            {TABS.map(([value, label]) => (
              <InvoiceListLink key={value} href={href({ status: value || null })} className={(status ?? "") === value ? "on" : undefined}
                    active={(status ?? "") === value}>
                {label}<small>{count(value).toLocaleString("en-US")}</small>
              </InvoiceListLink>
            ))}
          </nav>
        </div>
        {draftsHere.length > 0 && status !== "DRAFT" && (
          <div className="iv-drafts"><span className="iv-dot" aria-hidden="true" />
            {draftsHere.length} {draftsHere.length === 1 ? "bill" : "bills"} not posted yet · {money(draftsHere.reduce((t, r) => t + Number(r.gross_total ?? 0), 0))} MMK
            <InvoiceListLink href={href({ status: "DRAFT" })}>Show drafts</InvoiceListLink>
          </div>
        )}
        <DataTable
          tableClassName="pl-table iv-table"
          rows={shown}
          // The period is the page's own (above); the table keeps search, filters, columns and pages.
          server={{ ...page.server, dates: undefined }}
          dateKey="__none"
          emptyLabel="No purchase invoices"
          searchPlaceholder="Search invoices…"
          defaultSort={DEFAULT_SORT}
          filters={[{ key: "supplier", allLabel: "All suppliers", label: "Suppliers", multi: true,
            options: [...new Map(forSupplier.filter((i) => i.partner_id && i.partner_name)
              .map((i) => [i.partner_id as string, i.partner_name as string])).entries()]
              .sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label })) }]}
          toolbarEnd={<PurchaseInvoiceExport />}
          columns={COLUMNS}
        />
      </section>
    </>
  );
}
