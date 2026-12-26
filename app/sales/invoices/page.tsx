import { CustomerScope } from "@/components/customer-scope";
import { seenLocations, reportBranches } from "@/lib/branch-scope";
import { BranchScope } from "@/components/branch-scope";
import Link from "next/link";
import { money, shortDate } from "@/lib/db";
import {
  invoiceDisplayStatus, INVOICE_STATUS_LABEL, INVOICE_STATUS_PILL,
  type InvoiceDisplayStatus,
} from "@/lib/format";
import { getCompany, getInvoiceList, getDocumentDrafts } from "@/lib/queries";
import { DataTable, type DataRow } from "@/components/data-table";
import { serverPage } from "@/lib/server-page";
import { SalesInvoiceExport } from "@/components/sales-invoice-export";
import { HelpHint } from "@/components/help-hint";
import { dateWindow, type DateRange } from "@/lib/date-range";
import { overview, parsePick, periodWords, previousWords } from "@/lib/invoice-overview";
import { InvoiceOverview, InvoicePeriod, InvoiceListLink, LIST_ID } from "@/components/invoice-overview";
import { PartnerCell } from "@/components/balance-hero";
import { withDayHeads } from "@/components/invoice-day-heads";
import { getTranslations } from "next-intl/server";

const toTime = (v: unknown) => (v ? new Date(v as string).getTime() : 0);
const dayOf = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : "");
const short = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(n / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M` : a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};
const DEFAULT_SORT = { key: "posting_date", dir: "desc" as const };

export default async function SalesInvoices({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const { status, customer } = sp;
  const t = await getTranslations("salesInvoices");
  const tc = await getTranslations("common");
  const CHANNEL: Record<string, string> = { POS: t("chPos"), INVOICE: t("chInvoice"), COD: t("chCod"), OPENING: t("chOpening") };
  const TABS: Array<["" | InvoiceDisplayStatus, string]> = [
    ["", t("tabAll")],
    ["DRAFT", t("tabDraft")],
    ["OPEN", t("tabPosted")],
    ["PARTIALLY_PAID", t("tabPartial")],
    ["PAID", t("tabPaid")],
    ["OVERDUE", t("tabOverdue")],
  ];
  const company = await getCompany();
  if (!company) return <div className="empty">{tc("noCompany")}</div>;

  // Independent reads, so in parallel: one wait, not two.
  const [locs, branches] = await Promise.all([seenLocations(), reportBranches()]);
  const [postedAll, draftsAll] = await Promise.all([
    getInvoiceList(company.id, "SALES_INVOICE", locs),
    getDocumentDrafts(company.id, "SALES_INVOICE", locs),
  ]);
  const posted_ = postedAll as any[];

  /**
   * Unfinished vouchers, wearing the same shape as the rest of the list.
   *
   * They live in their own table rather than in `document` (see migration
   * 0103), so they are joined on here instead of coming back from the same
   * query. Nil paid and nil outstanding are the truth, not placeholders: a
   * draft has never been a receivable.
   */
  const drafts = draftsAll as any[];
  const draftRows = drafts.map((d) => ({
    document_id: d.id, draft_id: d.id as string,
    doc_no: null, posting_date: d.doc_date, due_date: null,
    partner_id: null, partner_code: d.partner_code,
    partner_name: d.partner_name ?? t("noCustomerYet"),
    gross_total: d.total, paid: 0, outstanding: 0,
    doc_status: "DRAFT", payment_status: null, days_overdue: null,
    line_count: Number(d.line_count ?? 0), branch_id: d.branch_id ?? null,
  }));

  const withStatus = [...draftRows, ...posted_].map((r) => ({
    ...r,
    display: invoiceDisplayStatus({
      docStatus: r.doc_status, paymentStatus: r.payment_status,
      outstanding: r.outstanding, daysOverdue: r.days_overdue,
    }),
  }));

  // A draft has no partner_id on the row, so filtering by customer hides
  // them — which is right: that view is "this customer's invoices", and an
  // unposted one is not yet anybody's.
  const forCustomer = customer ? withStatus.filter((r) => r.partner_id === customer) : withStatus;
  const byKey = new Map(forCustomer.map((r) => [r.document_id as string, r]));
  // Paid is new money; an advance put against a bill is shown on its own.
  const advOf = (r: any) => Number(r.adv_applied ?? 0);
  const customerName = customer ? forCustomer[0]?.partner_name : null;

  const rowsAll: DataRow[] = forCustomer.map((i) => ({
    key: i.document_id,
    searchText: [i.doc_no, i.partner_name].filter(Boolean).join(" "),
    facet: { channel: i.channel ?? "INVOICE", customer: i.partner_id ?? "", branch: i.branch_id ?? "" },
    sort: {
      doc_no: i.doc_no ?? "",
      posting_date: toTime(i.posting_date),
      channel: i.channel ?? "INVOICE",
      due_date: toTime(i.due_date),
      partner_name: i.partner_name ?? "",
      gross_total: Number(i.gross_total),
      paid: Number(i.paid) - advOf(i),
      adv_applied: advOf(i),
      outstanding: Number(i.outstanding),
      display: INVOICE_STATUS_LABEL[i.display as InvoiceDisplayStatus],
    },
    // Built only when sent: of a long list, only the page on screen is.
    get node() {
      const ch = i.channel ?? "INVOICE";
      const late = i.display === "OVERDUE" ? Number(i.days_overdue ?? 0) : 0;
      const owed = Number(i.outstanding), total = Number(i.gross_total);
      return (
      <tr className="link">
        <td className="code">
          {/* A draft has no document to open — the link goes back to the
              form it came out of, which is the only thing you can do with
              one. */}
          <Link href={i.draft_id ? `/sales/new?draft=${i.draft_id}` : `/documents/${i.document_id}`}
                style={{ color: "var(--link)" }}>
            {i.doc_no ?? t("resume")}
          </Link>
          {!i.draft_id && <small className={`iv-ch ${ch}`}>{CHANNEL[ch]}</small>}
          {i.at_cost && <span className="pill atcost-pill">Purchase price</span>}
        </td>
        <td className="code">{shortDate(i.posting_date)}</td>
        <td>
          <span className={`pill ${ch === "POS" ? "posted" : ch === "COD" ? "warn" : "draft"}`}>{CHANNEL[ch]}</span>
        </td>
        <td className="code">
          {i.due_date ? shortDate(i.due_date) : "—"}
          {late > 0 && <small className="iv-late">{t("daysLate", { n: late })}</small>}
        </td>
        <td className="wrap">
          {i.draft_id ? (
            <>
              {i.partner_name}
              <div className="subline">
                {t("draftLines", { n: Number(i.line_count) })}
              </div>
            </>
          ) : (
            <Link href={`/sales/invoices?customer=${i.partner_id}`} className="iv-who">
              <PartnerCell id={i.partner_id} name={i.partner_name} code={i.partner_code ?? null} />
            </Link>
          )}
        </td>
        <td className="r">{money(i.gross_total)}</td>
        <td className="r pl-muted">{money(Number(i.paid) - advOf(i))}</td>
        <td className="r">{advOf(i) > 0.005 ? <span className="bal-adv">{money(advOf(i))}</span> : "—"}</td>
        <td className="r">
          <strong>{money(i.outstanding)}</strong>
          {owed > 0.005 && owed < total - 0.005 && <span className="iv-mini" aria-hidden="true"><i style={{ width: `${((total - owed) / total) * 100}%` }} /></span>}
        </td>
        <td>
          <span className={`pill ${INVOICE_STATUS_PILL[i.display as InvoiceDisplayStatus]}`}>
            {INVOICE_STATUS_LABEL[i.display as InvoiceDisplayStatus]}
          </span>
        </td>
        <td className="tight">
          {ch === "POS" && i.doc_status === "POSTED" && !i.draft_id && (
            <a href={`/pos/receipt/${i.document_id}?print=1`} target="_blank" rel="noopener" className="btn ghost tiny">
              {t("receipt")}
            </a>
          )}
          {i.doc_status === "POSTED" && Number(i.outstanding) > 0 && (
            <Link href={`/receivables/receive?partner=${i.partner_id}&invoice=${i.document_id}`} className="btn ghost tiny">
              {t("receive")}
            </Link>
          )}
        </td>
      </tr>
      );
    },
  }));

  /* Everything above the list adds up what it matches (2026-12-05): the
     period, the search and the filters, on every page — every status, so
     picking one does not empty the cards. Only what posted counts: a draft
     was never a receivable. One pass over rows already loaded. */
  const base = serverPage(rowsAll, sp, DEFAULT_SORT);
  const matched = base.matched.map((r) => byKey.get(r.key)!);
  const posted = matched.filter((r) => r.doc_status === "POSTED");
  const dates = { preset: sp.dp ?? "", from: sp.dfrom ?? "", to: sp.dto ?? "" } as DateRange;
  const win = dateWindow(dates);
  const ov = overview(posted.map((r) => ({
    // An opening receivable is still owed but was not sold in the period.
    date: dayOf(r.posting_date), total: r.channel === "OPENING" ? 0 : Number(r.gross_total), owed: Number(r.outstanding),
    overdue: r.display === "OVERDUE", late: r.display === "OVERDUE" ? Number(r.days_overdue ?? 0) : 0,
    partner_id: r.partner_id, partner_name: r.partner_name, channel: r.channel ?? "INVOICE", display: r.display,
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
    { key: "doc_no", label: t("colInvoiceNo"), sortable: true },
    { key: "posting_date", label: t("colDate"), sortable: true },
    { key: "channel", label: t("colChannel"), sortable: true },
    { key: "due_date", label: t("colDue"), sortable: true },
    { key: "partner_name", label: t("colCustomer"), sortable: true },
    { key: "gross_total", label: t("colTotal"), sortable: true, align: "r" as const },
    { key: "paid", label: t("colPaid"), sortable: true, align: "r" as const },
    { key: "adv_applied", label: t("colAdv"), sortable: true, align: "r" as const },
    { key: "outstanding", label: t("colBalance"), sortable: true, align: "r" as const },
    { key: "display", label: t("colStatus"), sortable: true },
    { key: "actions", label: "" },
  ];
  const shown = byDate ? withDayHeads(page.rows, dateOf, dayTotals, COLUMNS.length, [t("dayInvoice"), t("dayInvoices")], t("toCollect")) : page.rows;

  const href = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (v && k !== "page" && !(k in patch)) p.set(k, v);
    for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v);
    const s = p.toString();
    return `/sales/invoices${s ? `?${s}` : ""}`;
  };
  const count = (s: string) => matched.filter((r) => (!s || r.display === s) && inPick(r.document_id)).length;
  const draftsHere = matched.filter((r) => r.doc_status === "DRAFT");
  const words = periodWords(dates.preset, dates.from, dates.to);
  const lead = t(ov.count === 1 ? "leadOne" : "leadMany", { count: ov.count.toLocaleString("en-US"), words: words ? ` ${words}` : "", total: short(ov.total) })
    + (prevPct !== null ? t(prevPct >= 0 ? "leadUp" : "leadDown", { pct: String(Math.abs(prevPct)), prev: previousWords(dates.preset) }) : "")
    + t("leadOwed", { owed: short(ov.owed) });

  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">{lead}</span>
          <h1>{t("title")}</h1>
          <HelpHint>
            {t("help")}
          </HelpHint>
        </div>
        <span className="iv-head-acts">
          <BranchScope />
          <InvoicePeriod label={t("invoiceDate")} value={dates} />
          <Link href="/pos" className="pl-ghost ci-btn">{t("openPos")}</Link>
          <Link href="/sales/invoices/import" className="pl-ghost ci-btn">{t("importInvoices")}</Link>
          <Link href="/sales/new" className="pl-export">{t("newInvoice")}</Link>
        </span>
      </div>
      {customer && customerName && <CustomerScope id={customer} name={customerName} what={t("invoicesFor")} clearHref={href({ customer: null })} />}


      <InvoiceOverview sales ov={ov} prevPct={prevPct} prevName={previousWords(dates.preset)} received={totalPaid} adv={totalAdv}
        active={status ?? ""}
        pick={pick}
        hrefs={{ all: href({ status: null, pick: null }), paid: href({ status: "PAID", pick: null }), open: href({ status: "OPEN", pick: null }), overdue: href({ status: "OVERDUE", pick: null }), pay: "/receivables/receive",
          status: Object.fromEntries(["PAID", "PARTIALLY_PAID", "OPEN", "OVERDUE"].map((s) => [s, href({ status: s, pick: null })])) }}
        statusLabel={INVOICE_STATUS_LABEL} partnerBase="/sales/invoices?customer=" channelLabel={CHANNEL} />

      <section className="pl-main bal2 iv-list" id={LIST_ID}>
        <div className="pl-head">
          <div>
            <h2>{t("listTitle", { status: TABS.find(([v]) => v === (status ?? ""))?.[1] ?? t("tabAll") })}</h2>
            <p>{t(page.matched.length === 1 ? "countOne" : "countMany", { count: page.matched.length.toLocaleString("en-US") })}{pick ? <> · {pick.from === pick.to ? shortDate(pick.from) : `${shortDate(pick.from)} – ${shortDate(pick.to)}`} · <Link href={href({ pick: null })} scroll={false}>{t("showWholePeriod")}</Link></> : byDate ? t("newestFirst") : ""}</p>
          </div>
          <nav className="bal2-chips iv-chips" aria-label={t("statusNav")}>
            {TABS.map(([value, label]) => (
              <InvoiceListLink key={value} href={href({ status: value || null })} className={(status ?? "") === value ? "on" : ""}
                    active={(status ?? "") === value}>
                {label}<small>{count(value).toLocaleString("en-US")}</small>
              </InvoiceListLink>
            ))}
          </nav>
        </div>
        {draftsHere.length > 0 && status !== "DRAFT" && (
          <div className="iv-drafts"><span className="iv-dot" aria-hidden="true" />
            {t("draftsNotPosted", { count: t(draftsHere.length === 1 ? "countOne" : "countMany", { count: String(draftsHere.length) }), amount: money(draftsHere.reduce((s, r) => s + Number(r.gross_total ?? 0), 0)) })}
            <InvoiceListLink href={href({ status: "DRAFT" })}>{t("showDrafts")}</InvoiceListLink>
          </div>
        )}
        <DataTable
          tableClassName="pl-table iv-table"
          rows={shown}
          // The period is the page's own (above); the table keeps search, filters, columns and pages.
          server={{ ...page.server, dates: undefined }}
          dateKey="__none"
          defaultHidden={["channel"]}
          emptyLabel={t("noInvoices")}
          searchPlaceholder={t("searchInvoices")}
          defaultSort={DEFAULT_SORT}
          filters={[...(branches.length > 1 ? [{ key: "branch", allLabel: t("allBranches"), label: t("branch"), options: branches.map((b) => ({ value: b.id, label: b.name })) }] : []),
                    { key: "channel", allLabel: t("allChannels"),
                      options: [{ value: "POS", label: t("chPos") }, { value: "INVOICE", label: t("chInvoice") }, { value: "COD", label: t("chCod") }, { value: "OPENING", label: t("chOpening") }] },
                    // Some customers' invoices: what a statement or an export for a few shops starts from.
                    { key: "customer", allLabel: t("allCustomers"), label: t("customers"), multi: true,
                      options: [...new Map(forCustomer.filter((i) => i.partner_id && i.partner_name)
                        .map((i) => [i.partner_id as string, i.partner_name as string])).entries()]
                        .sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label })) }]}
          toolbarEnd={<SalesInvoiceExport />}
          columns={COLUMNS}
        />
      </section>
    </>
  );
}
