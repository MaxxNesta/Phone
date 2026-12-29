import { sql } from "./db";
import { yangonToday } from "./overviews";
import { getDocumentDrafts, getOrderList, getDueWithin } from "./queries";
import { getAdvanceBalances } from "./partner-ledger";
import { openParcels } from "./cod";
import { unbilledReceipts, unbilledBySupplier } from "./unbilled";

/**
 * What a section's home page (Sales, Purchases; 2026-12-05) counts: what is
 * waiting to be done and where each of its pages stands. Read-only, each a
 * function the page behind the link already uses or a count over the same
 * documents, limited to the branches the reader sees.
 */
export type Waiting = { n: number; v: number; note?: string };

const docCounts = async (co: string, types: string[], locs: string[] | null) => {
  const today = yangonToday();
  const rows = await sql`
    select d.doc_type,
           count(*)::int as all_,
           count(*) filter (where d.posting_date >= ${`${today.slice(0, 7)}-01`}::date)::int as month
      from document d
     where d.company_id = ${co} and d.doc_type = any(${types}) and d.status = 'POSTED'
       and d.reverses_document_id is null and d.reversed_by_document_id is null
       ${locs ? sql`and d.location_id = any(${locs})` : sql``}
     group by 1`;
  return new Map(rows.map((r) => [r.doc_type as string, { all: Number(r.all_), month: Number(r.month) }]));
};

/** Open invoices or bills past their due date: how many, how much, how late the oldest. */
export const overdue = async (co: string, docType: string, locs: string[] | null) => {
  const today = yangonToday();
  const [r] = await sql`
    select count(*)::int as n, coalesce(sum(outstanding), 0)::float as v,
           coalesce(max(${today}::date - due_date), 0)::int as oldest
      from v_open_item
     where company_id = ${co} and doc_type = ${docType} and outstanding > 0.005 and due_date < ${today}::date
       ${locs ? sql`and document_id in (select id from document where location_id = any(${locs}))` : sql``}`;
  return { n: Number(r.n), v: Number(r.v), oldest: Number(r.oldest) };
};

/** Orders still to hand over: how many, what is left of their value, how many past needed-by. */
const openOrders = async (co: string, docType: "SALES_ORDER" | "PURCHASE_ORDER", locs: string[] | null) => {
  const today = yangonToday();
  const rows = (await getOrderList(co, docType, locs)) as any[];
  const open = rows.filter((o) => o.doc_status === "POSTED" && !o.is_closed && Number(o.ordered_qty) > 0
    && Number(o.fulfilled_qty) < Number(o.ordered_qty) - 0.0001);
  const left = (o: any) => Number(o.gross_total) * (1 - Math.min(1, Number(o.fulfilled_qty) / Number(o.ordered_qty)));
  return {
    n: open.length, v: open.reduce((t, o) => t + left(o), 0),
    late: open.filter((o) => o.due_date && new Date(o.due_date).toISOString().slice(0, 10) < today).length,
    month: rows.filter((o) => o.doc_status === "POSTED" && new Date(o.posting_date).toISOString().slice(0, 7) === today.slice(0, 7)).length,
  };
};

const drafts = async (co: string, docType: Parameters<typeof getDocumentDrafts>[1]) => {
  const d = (await getDocumentDrafts(co, docType)) as any[];
  return { n: d.length, v: d.reduce((t, x) => t + Number(x.total ?? 0), 0) };
};

export async function salesHub(co: string, locs: string[] | null, opts: { branch: string | null; cod: boolean }) {
  const [draft, orders, late, due, advances, parcels, counts] = await Promise.all([
    drafts(co, "SALES_INVOICE"),
    openOrders(co, "SALES_ORDER", locs),
    overdue(co, "SALES_INVOICE", locs),
    getDueWithin(co, "SALES_INVOICE", 7, locs),
    getAdvanceBalances(co, "CUSTOMER", opts.branch),
    opts.cod ? openParcels(co, null, locs) : Promise.resolve([]),
    docCounts(co, ["SALES_INVOICE", "DELIVERY", "SALES_RETURN", "CREDIT_NOTE", "CUSTOMER_REFUND"], locs),
  ]);
  const held = [...advances.values()].filter((v) => v > 0.005);
  const out = parcels.filter((p) => p.cod && (p.state === "OUT" || p.state === "NOT_HOME"));
  return {
    drafts: draft, orders, overdue: late,
    due: { n: Number(due.invoices), v: Number(due.total) },
    advances: { n: held.length, v: held.reduce((t, v) => t + v, 0) },
    cod: { n: out.length, v: out.reduce((t, p) => t + p.due, 0) },
    counts,
  };
}

export async function purchasesHub(co: string, locs: string[] | null, see: { payables: boolean }) {
  const [draft, orders, unbilled, late, due, counts] = await Promise.all([
    drafts(co, "PURCHASE_INVOICE"),
    openOrders(co, "PURCHASE_ORDER", locs),
    unbilledReceipts(co, locs),
    see.payables ? overdue(co, "PURCHASE_INVOICE", locs) : Promise.resolve({ n: 0, v: 0, oldest: 0 }),
    see.payables ? getDueWithin(co, "PURCHASE_INVOICE", 7, locs) : Promise.resolve({ total: 0, invoices: 0 }),
    docCounts(co, ["PURCHASE_INVOICE", "GOODS_RECEIPT", "PURCHASE_RETURN", "DEBIT_NOTE", "LANDED_COST"], locs),
  ]);
  const ub = unbilledBySupplier(unbilled);
  return {
    drafts: draft, orders, overdue: late,
    due: { n: Number(due.invoices), v: Number(due.total) },
    unbilled: { n: unbilled.length, v: ub.reduce((t, u) => t + u.value, 0) },
    counts,
  };
}
