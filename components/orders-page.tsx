import Link from "next/link";
import { seenLocations } from "@/lib/branch-scope";
import { money, shortDate } from "@/lib/db";
import { orderDisplayStatus, ORDER_STATUS_LABEL, ORDER_STATUS_PILL, type OrderDisplayStatus } from "@/lib/format";
import { getCompany, getOrderList, getDocumentDrafts } from "@/lib/queries";
import { DataTable, type DataRow } from "@/components/data-table";
import { serverPage } from "@/lib/server-page";
import { HelpHint } from "@/components/help-hint";
import { dateWindow, type DateRange } from "@/lib/date-range";
import { parsePick, periodSlots, periodWords } from "@/lib/invoice-overview";
import { InvoicePeriod, InvoiceListLink, LIST_ID } from "@/components/invoice-overview";
import { OrderOverview, OrdersUpNext, type OrderNext } from "@/components/order-overview";
import { PartnerCell } from "@/components/balance-hero";

/**
 * The sales and purchase order lists (redesigned 2026-12-05): one page for
 * both, so they cannot drift. The figures above the list add up what it
 * matches (period, search), every status; a point on the chart narrows only
 * the list (?pick=). An order posts nothing on its own — stock and money move
 * on the delivery or receipt and the invoice that follow it.
 */
const toTime = (v: unknown) => (v ? new Date(v as string).getTime() : 0);
const dayOf = (v: unknown) => (v ? new Date(v as string).toISOString().slice(0, 10) : "");
const short = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(n / 1e6).toFixed(a >= 1e8 ? 0 : 1)}M` : a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};
const DEFAULT_SORT = { key: "posting_date", dir: "desc" as const };

/**
 * "Overdue" is not one of the fulfilment statuses and cannot be: it is an
 * open order whose own Needed-by date has passed, which is a fact about the
 * date, not about the goods. It sits beside them as a filter because that is
 * what someone is looking for when the dashboard says two orders are overdue.
 */
const OVERDUE = "overdue";
const isOverdue = (r: { display: string; due_date: unknown }) =>
  (r.display === "OPEN" || r.display === "PARTIALLY_FULFILLED")
  && r.due_date != null
  && new Date(String(r.due_date)) < new Date(new Date().toDateString());

export async function OrdersPage({ side, sp }: { side: "SALES" | "PURCHASE"; sp: Record<string, string | undefined> }) {
  const sales = side === "SALES";
  const base = sales ? "/sales/orders" : "/purchases/orders";
  const { status } = sp;
  const company = await getCompany();
  if (!company) return <div className="empty">No company found.</div>;
  const retail = sales && Boolean(company.retail_mode);
  const docType = sales ? "SALES_ORDER" : "PURCHASE_ORDER";

  const [savedAll, draftsAll] = await Promise.all([
    seenLocations().then((locs) => getOrderList(company.id, docType, locs)),
    getDocumentDrafts(company.id, docType),
  ]);
  // Unfinished orders, in the same shape as the rest of the list. They live in
  // their own table rather than in `document` (migration 0103), so they are
  // joined on here. Nil ordered and nil fulfilled are the truth: nothing has
  // been promised to anybody yet.
  const draftRows = (draftsAll as any[]).map((d) => ({
    document_id: d.id, draft_id: d.id as string,
    doc_no: null, posting_date: d.doc_date, due_date: null,
    partner_id: null, partner_code: null, partner_name: d.partner_name ?? "Nobody chosen yet",
    gross_total: d.total, ordered_qty: 0, fulfilled_qty: 0,
    doc_status: "DRAFT", line_count: Number(d.line_count ?? 0),
  }));
  const all = [...draftRows, ...(savedAll as any[])].map((r) => ({
    ...r,
    display: orderDisplayStatus({ docStatus: r.doc_status, orderedQty: r.ordered_qty, fulfilledQty: r.fulfilled_qty }),
  }));
  const byKey = new Map(all.map((r) => [r.document_id as string, r]));
  const actionOf = (o: any) => (o.display === "OPEN" || o.display === "PARTIALLY_FULFILLED")
    ? (sales ? (retail ? { href: `/sales/new?order=${o.document_id}`, label: "Invoice" } : { href: `/sales/deliver?order=${o.document_id}`, label: "Deliver" })
      : { href: `/purchases/receive?order=${o.document_id}`, label: "Receive" })
    : null;
  const label = (s: string) => (s === "PARTIALLY_FULFILLED" ? (sales ? "Partly delivered" : "Partly received")
    : s === "FULFILLED" ? (sales ? "Delivered" : "Received") : ORDER_STATUS_LABEL[s as OrderDisplayStatus]);

  const rowsAll: DataRow[] = all.map((o) => {
    const qty = Number(o.ordered_qty), got = Number(o.fulfilled_qty);
    return {
      key: o.document_id,
      searchText: [o.doc_no, o.partner_name, o.partner_code].filter(Boolean).join(" "),
      sort: {
        doc_no: o.doc_no ?? "",
        posting_date: toTime(o.posting_date),
        partner_name: o.partner_name ?? "",
        due_date: toTime(o.due_date),
        fulfilled: qty > 0 ? got / qty : 0,
        gross_total: Number(o.gross_total),
        display: label(o.display),
      },
      get node() {
        const act = actionOf(o), late = isOverdue(o);
        return (
          <tr className="link">
            <td className="code">
              {/* A draft has no document to open — the link goes back to the form it came out of. */}
              <Link href={o.draft_id ? `${base}/new?draft=${o.draft_id}` : `/documents/${o.document_id}`} style={{ color: "var(--link)" }}>
                {o.doc_no ?? "Resume"}
              </Link>
              <small className="iv-ch">{shortDate(o.posting_date)}{o.draft_id ? ` · ${o.line_count === 1 ? "1 line" : `${o.line_count} lines`}, not saved yet` : ""}</small>
            </td>
            <td className="code">{shortDate(o.posting_date)}</td>
            <td className="wrap">
              {o.partner_id ? <PartnerCell id={o.partner_id} name={o.partner_name} code={o.partner_code ?? null} /> : <span className="pl-muted">{o.partner_name}</span>}
            </td>
            {/* Why an order is overdue is a date, so the date is on the row — the same test the filter and the dashboard use. */}
            <td className="code">{o.due_date ? shortDate(o.due_date) : "—"}{late && <small className="od-late">past needed-by</small>}</td>
            <td>
              {o.draft_id || qty <= 0 ? <span className="pl-muted">—</span> : (
                <span className="od-fill"><span><i style={{ width: `${Math.min(100, (got / qty) * 100)}%` }} className={got >= qty ? "full" : undefined} /></span>
                  <small>{got.toLocaleString("en-US")} of {qty.toLocaleString("en-US")}</small></span>
              )}
            </td>
            <td className="r">{money(o.gross_total)}</td>
            <td><span className={`pill ${late ? "pill-status-overdue" : ORDER_STATUS_PILL[o.display as OrderDisplayStatus]}`}>{late ? "Overdue" : label(o.display)}</span></td>
            <td className="tight">{act && <Link href={act.href} className="btn ghost tiny">{act.label}</Link>}</td>
          </tr>
        );
      },
    };
  });

  // Everything above the list: the period and the search, every status.
  const baseMatch = serverPage(rowsAll, sp, DEFAULT_SORT);
  const matched = baseMatch.matched.map((r) => byKey.get(r.key)!);
  const saved = matched.filter((r) => r.doc_status === "POSTED");
  const dates = { preset: sp.dp ?? "", from: sp.dfrom ?? "", to: sp.dto ?? "" } as DateRange;
  const win = dateWindow(dates);
  const { unit, slots: sl, keyOf } = periodSlots(saved.map((r) => dayOf(r.posting_date)), win);
  const slots = sl.map((s) => ({ ...s, n: 0, value: 0, done: 0 }));
  const at = new Map(slots.map((s) => [keyOf(s.from), s]));
  const share = (r: any) => (Number(r.ordered_qty) > 0 ? Math.min(1, Number(r.fulfilled_qty) / Number(r.ordered_qty)) : 0);
  for (const r of saved) { const s = at.get(keyOf(dayOf(r.posting_date))); if (s) { s.n++; s.value += Number(r.gross_total); s.done += Number(r.gross_total) * share(r); } }
  const value = saved.reduce((t, r) => t + Number(r.gross_total), 0);
  const done = saved.reduce((t, r) => t + Number(r.gross_total) * share(r), 0);
  const waiting = saved.filter((r) => r.display === "OPEN" || r.display === "PARTIALLY_FULFILLED");
  const waitValue = waiting.reduce((t, r) => t + Number(r.gross_total) * (1 - share(r)), 0);
  const units = saved.reduce((t, r) => t + Number(r.ordered_qty), 0);
  const unitsDone = saved.reduce((t, r) => t + Math.min(Number(r.fulfilled_qty), Number(r.ordered_qty)), 0);
  let prevPct: number | null = null;
  if (win && Number.isFinite(win[0]) && Number.isFinite(win[1])) {
    const len = win[1] - win[0];
    const prev = serverPage(rowsAll, { ...sp, dp: "custom", dfrom: dayOf(win[0] - len), dto: dayOf(win[0] - 86_400_000) }, DEFAULT_SORT)
      .matched.filter((r) => byKey.get(r.key)?.doc_status === "POSTED").length;
    if (prev > 0) prevPct = Math.round((saved.length / prev - 1) * 100);
  }

  // The list: the status and a picked point on top of everything else.
  const pick = parsePick(sp.pick);
  const inPick = (k: string) => { if (!pick) return true; const d = dayOf(byKey.get(k)?.posting_date); return d >= pick.from && d <= pick.to; };
  const inStatus = (r: any) => !status || (status === OVERDUE ? isOverdue(r) : r.display === status);
  const listRows = rowsAll.filter((r) => inStatus(byKey.get(r.key)) && inPick(r.key));
  const page = serverPage(listRows, sp, DEFAULT_SORT);

  const href = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) if (v && k !== "page" && !(k in patch)) p.set(k, v);
    for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v);
    const s = p.toString();
    return `${base}${s ? `?${s}` : ""}`;
  };
  const TABS: Array<[string, string]> = [["", "All"], ["DRAFT", "Draft"], ["OPEN", "Open"], ["PARTIALLY_FULFILLED", label("PARTIALLY_FULFILLED")],
    [OVERDUE, "Past needed-by"], ["FULFILLED", label("FULFILLED")]];
  const count = (s: string) => matched.filter((r) => (!s || (s === OVERDUE ? isOverdue(r) : r.display === s)) && inPick(r.document_id)).length;
  const MIX = ["FULFILLED", "PARTIALLY_FULFILLED", "OPEN", "DRAFT"];

  // Up next: whatever is still to hand over, soonest needed first (every date, not just the period).
  const open = all.filter((r) => r.display === "OPEN" || r.display === "PARTIALLY_FULFILLED");
  const next: OrderNext[] = open.slice().sort((a, b) => (a.due_date ? toTime(a.due_date) : Infinity) - (b.due_date ? toTime(b.due_date) : Infinity))
    .slice(0, 5).map((o) => ({
      id: o.document_id, no: o.doc_no ?? "", name: o.partner_name, partnerId: o.partner_id ?? o.document_id,
      left: Math.max(0, Number(o.ordered_qty) - Number(o.fulfilled_qty)), qty: Number(o.ordered_qty),
      need: o.due_date ? dayOf(o.due_date) : null, late: isOverdue(o), href: actionOf(o)!.href,
    }));
  const lateN = open.filter(isOverdue).length;

  const words = periodWords(dates.preset, dates.from, dates.to);
  const lead = `${saved.length.toLocaleString("en-US")} ${saved.length === 1 ? "order" : "orders"}${words ? ` ${words}` : ""} for ${short(value)} · ${waiting.length} waiting to be ${sales ? "delivered" : "received"}`;
  const COLUMNS = [
    { key: "doc_no", label: "Order #", sortable: true },
    { key: "posting_date", label: "Date", sortable: true },
    { key: "partner_name", label: sales ? "Customer" : "Supplier", sortable: true },
    { key: "due_date", label: "Needed by", sortable: true },
    { key: "fulfilled", label: sales ? "Delivered" : "Received", sortable: true },
    { key: "gross_total", label: "Total", sortable: true, align: "r" as const },
    { key: "display", label: "Status", sortable: true },
    { key: "actions", label: "" },
  ];

  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">{sales ? "Sales" : "Purchases"} · {lead}</span>
          <h1>{sales ? "Sales Orders" : "Purchase Orders"}</h1>
          <HelpHint>
            {sales ? "What customers have committed to buy." : "What has been ordered from suppliers."} An order posts nothing on its
            own — stock and money move on the {sales ? "delivery" : "goods receipt"} and invoice that follow it. The figures above
            the list add up what it matches: the period and the search.
          </HelpHint>
        </div>
        <span className="iv-head-acts">
          <InvoicePeriod label="Order date" value={dates} />
          {open.length > 0 && !retail && <Link href={sales ? "/sales/deliver" : "/purchases/receive"} className="pl-ghost ci-btn">{open.length} awaiting {sales ? "delivery" : "receipt"}</Link>}
          <Link href={`${base}/new`} className="pl-export">+ New {sales ? "sales" : "purchase"} order</Link>
        </span>
      </div>

      <OrderOverview sales={sales} slots={slots} unit={unit} count={saved.length} value={value} done={done} prevPct={prevPct}
        waitValue={waitValue} waitPart={waiting.filter((r) => r.display === "PARTIALLY_FULFILLED").length} waitOpen={waiting.filter((r) => r.display === "OPEN").length}
        units={units} unitsDone={unitsDone}
        mix={MIX.map((s) => ({ status: s, n: matched.filter((r) => r.display === s).length }))}
        labels={Object.fromEntries(MIX.map((s) => [s, label(s)]))}
        hrefs={{ waiting: href({ status: "OPEN", pick: null }), ...Object.fromEntries(MIX.map((s) => [s, href({ status: s, pick: null })])) }}
        pick={pick} />

      <div className="od-bottom">
        <section className="pl-main bal2 iv-list" id={LIST_ID}>
          <div className="pl-head">
            <div>
              <h2>{TABS.find(([v]) => v === (status ?? ""))?.[1] ?? "All"} orders</h2>
              <p>{page.matched.length.toLocaleString("en-US")} {page.matched.length === 1 ? "order" : "orders"}
                {pick ? <> · {pick.from === pick.to ? shortDate(pick.from) : `${shortDate(pick.from)} – ${shortDate(pick.to)}`} · <Link href={href({ pick: null })} scroll={false}>show the whole period</Link></> : " · newest first"}</p>
            </div>
            <nav className="bal2-chips iv-chips" aria-label="Status">
              {TABS.map(([v, l]) => (
                <InvoiceListLink key={v} href={href({ status: v || null })} className={(status ?? "") === v ? "on" : undefined} active={(status ?? "") === v}>
                  {l}<small>{count(v).toLocaleString("en-US")}</small>
                </InvoiceListLink>
              ))}
            </nav>
          </div>
          <DataTable
            tableClassName="pl-table iv-table od-table"
            rows={page.rows}
            server={{ ...page.server, dates: undefined }}
            dateKey="__none"
            defaultHidden={["posting_date"]}
            emptyLabel={sales ? "No sales orders" : "No purchase orders"}
            searchPlaceholder="Search orders…"
            defaultSort={DEFAULT_SORT}
            columns={COLUMNS}
          />
        </section>
        <OrdersUpNext sales={sales} rows={next} lateN={lateN} action={sales ? (retail ? "Invoice" : "Deliver") : "Receive"}
          allHref={retail ? null : sales ? "/sales/deliver" : "/purchases/receive"} lateHref={href({ status: OVERDUE, pick: null })} />
      </div>
    </>
  );
}
