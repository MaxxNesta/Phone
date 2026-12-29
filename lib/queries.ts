import { soldAs, type Goods } from "./pack-split";
import { cache } from "react";
import type { TransactionSql } from "postgres";
import { sql } from "./db";
import { grirMatcher, type MatchableLine, type DraftDocType } from "./posting";
import { capPlan, type Plan } from "./plans";

export type Company = { id: string; code: string; name: string; name_my: string | null;
  base_currency: string;
  /** Assumed when a supplier has none of its own, and for an item nobody
   *  has bought yet. Replenishment turns it into a date to order by. */
  default_lead_time_days: number;
  /** Which package this company is on. Read by lib/plans.ts to decide what
   *  is offered — never to decide what may be posted. */
  plan: Plan;
  /** This reader works at a branch the shop's add-ons were not bought for (features.addons_at). */
  addons_off?: boolean;
  /** Counter retail (the default here) or the trading flow — 0117. */
  retail_mode: boolean;
  /** Set by the provider's console (0217): the subscription's last day, and
   *  whether the shop may post (read_only and suspended may only look). */
  access_until: string | null;
  access_status: "active" | "grace" | "read_only" | "suspended";
  /** Active stock locations. One means nothing ever moves between them. */
  warehouses: number;
  /** Offline till sales waiting for a manager (0279): the menu shows their list only then. */
  offline_to_check: boolean;
  /** The modules bought (0194); lib/plans.ts hasModule reads it. */
  modules: string[];
  /** The company's own package; `plan` above is the reader's level (0198). */
  company_plan: Plan;
  /** The reader's seat: package, or the one module they see. */
  seat: string;
  /** Switched-on features (0200); read through lib/features.ts. */
  features: import("./features").CompanyFeatures };

/** The company. Once per request: the layout, the page and the signed-in
 *  owner all ask, and the answer cannot change between them. */
export const getCompany = cache(async (): Promise<Company | null> => {
  const rows = await sql<Company[]>`
    select id, code, name, name_my, base_currency, default_lead_time_days, plan, retail_mode, modules, features, consignment_sell_first,
           to_char(access_until, 'YYYY-MM-DD') as access_until, access_status,
           (select count(*)::int from location l
             where l.company_id = c.id and l.is_stock_location and l.is_active and not l.is_quarantine and not l.is_transit) as warehouses,
           exists (select 1 from till_offline_sale o where o.company_id = c.id and o.handled_at is null) as offline_to_check
      from company c order by created_at limit 1`;
  const c = rows[0];
  if (!c) return null;
  // `plan` is what this reader's seat allows: the company's package, or a
  // lower level their package seat was bought at. Every gate reads `plan`,
  // so each person sees their own level without any gate knowing seats.
  // `seat` likewise narrows the modules: a module seat sees only its module.
  let me: { seatPlan?: string | null; seat?: string; branchId?: string | null } | null = null;
  try { me = await (await import("./auth")).currentUser(); } catch { /* outside a request */ }
  // Add-ons bought for some branches only (owner 2026-12-19: Artharwaddy's main store, not Pyin Oo Lwin).
  const at = (c.features as { addons_at?: string[] } | null)?.addons_at;
  const addons_off = Boolean(at && me?.branchId && !at.includes(me.branchId));
  return { ...c, company_plan: c.plan, plan: capPlan((me?.seatPlan ?? null) as Plan | null, c.plan), seat: me?.seat ?? "package", addons_off };
});

export async function getKpis(companyId: string) {
  const [stock] = await sql`
    select coalesce(sum(value_on_hand), 0) as value, coalesce(sum(qty_on_hand), 0) as qty
      from v_stock_on_hand where company_id = ${companyId}`;

  const [ar] = await sql`
    select coalesce(sum(outstanding), 0) as total, count(*)::int as n
      from v_open_item where company_id = ${companyId} and doc_type = 'SALES_INVOICE'`;

  const [ap] = await sql`
    select coalesce(sum(outstanding), 0) as total, count(*)::int as n
      from v_open_item where company_id = ${companyId} and doc_type = 'PURCHASE_INVOICE'`;

  const [cash] = await sql`
    select coalesce(sum(jl.base_amount), 0) as total
      from journal_line jl
      join account a on a.id = jl.account_id
     where jl.company_id = ${companyId} and a.is_cash_account`;

  /**
   * Money that has changed hands with no invoice against it yet — customers'
   * deposits and what we have paid suppliers up front. Worth its own figure
   * because it is neither receivable nor payable and would otherwise be
   * invisible: cash that is in the bank but already spoken for, and cash that
   * has left but bought nothing yet.
   */
  const [advances] = await sql`
    select
      coalesce(sum(available) filter (where doc_type = 'CUSTOMER_RECEIPT'), 0) as customer,
      coalesce(sum(available) filter (where doc_type = 'SUPPLIER_PAYMENT'), 0) as supplier,
      count(*) filter (where doc_type = 'CUSTOMER_RECEIPT')::int as customer_n,
      count(*) filter (where doc_type = 'SUPPLIER_PAYMENT')::int as supplier_n
      from v_partner_advance where company_id = ${companyId}`;

  return { stock, ar, ap, cash, advances };
}

/**
 * Counts of open commitments, for the dashboard's "action required" summary
 * — how many orders/receipts are still waiting on something, not the line-
 * level detail getOpenSalesOrders/getOpenPurchaseOrders/getPendingDeliveries
 * return for the fulfilment forms themselves.
 */
/**
 * "Open" and "overdue" are different questions. An order with no items
 * delivered yet is completely normal mid-workflow — the customer or
 * supplier may just not want it until later. It only becomes something to
 * act on once its own "Needed by" date has actually passed, still with
 * something outstanding. Same split for GR/IR: sitting open a few days is
 * how the pattern is supposed to work, not a problem — GRIR_AGE_DAYS is
 * where the dashboard draws the line into "this has been open too long."
 */
const GRIR_AGE_DAYS = 7;

export async function getActionItems(companyId: string) {
  /**
   * What each order still expects, from v_order_outstanding — the one
   * reckoning every screen now shares. It counts goods that name the order,
   * goods linked to it afterwards, and nothing at all once the order is
   * closed as no longer expected. This file used to carry its own copy of
   * that sum, which is how the dashboard and the order lists came to
   * disagree about the same order.
   */
  const orderStats = (docType: "SALES_ORDER" | "PURCHASE_ORDER") => sql`
    with per_order as (
      select order_id, due_date,
             sum(fulfilled) as done,
             sum(outstanding) as remaining
        from v_order_outstanding
       where company_id = ${companyId} and doc_type = ${docType}
       group by order_id, due_date
    )
    select
      count(*)::int as open,
      count(*) filter (where done < 0.0001)::int as not_started,
      count(*) filter (where done >= 0.0001)::int as partial,
      count(*) filter (where due_date is not null and due_date < fn_shop_today())::int as overdue
      from per_order
     where remaining > 0.0001`;

  const [so] = await orderStats("SALES_ORDER");
  const [po] = await orderStats("PURCHASE_ORDER");


  // Counted the same way the delivery screen counts, or the dashboard says
  // nothing is waiting while that page lists an invoice with 900 units still
  // to ship. "Any delivery exists" was never the question; "anything left to
  // deliver" is.
  const pendingRows = await getPendingDeliveryLines(companyId);
  const pd = { n: pendingRows.length };

  /**
   * Billed, owed for, and still in the warehouse after too long.
   *
   * Same line GR/IR draws: invoicing a day before the van leaves is the
   * normal shape of "deliver later", so only the ones that have sat past
   * GRIR_AGE_DAYS are worth calling out. Below that it is business in
   * progress, not a customer paying for goods they never got.
   */
  const pdAgeDays = (r: { doc_date: unknown }) =>
    Math.floor((Date.now() - new Date(r.doc_date as string).getTime()) / 86400000);
  const pdAgedRows = (pendingRows as unknown as { doc_date: unknown }[])
    .filter((r) => pdAgeDays(r) > GRIR_AGE_DAYS);

  // Same both-directions check as getOpenDeliveries — a delivery already
  // linked to an invoice either way (composed atomically, or fulfilling a
  // "deliver later" invoice afterward) isn't waiting on anything.
  const [openDeliv] = await sql`
    select count(*)::int as n,
           count(*) filter (
             where fn_shop_today() - d.doc_date > ${GRIR_AGE_DAYS})::int as aged,
           coalesce(sum(d.gross_total) filter (
             where fn_shop_today() - d.doc_date > ${GRIR_AGE_DAYS}), 0) as aged_total,
           coalesce(max(fn_shop_today() - d.doc_date), 0)::int as oldest_days
      from document d
     where d.company_id = ${companyId} and d.doc_type = 'DELIVERY' and d.status = 'POSTED' and d.reverses_document_id is null
       and not exists (
         select 1 from document si
          where si.doc_type = 'SALES_INVOICE' and si.status = 'POSTED'
            and (si.source_document_id = d.id or d.source_document_id = si.id)
       )
       and not exists (select 1 from document f where f.id = d.source_document_id and f.doc_type = 'FREE_GOODS')`;

  /**
   * Money somebody could actually pay.
   *
   * An invoice for 1,601,071.471 settled with 1,601,071 leaves 0.471 kyat
   * outstanding, and the kyat has no subunit — nobody can pay it, ever. It
   * stays in the ledger because it really is in the receivables control
   * account and the reconciliation check ties the two together; what it must
   * not do is stand at the top of the dashboard asking for action. It was
   * doing exactly that, as "1 customer invoice overdue" with an amount that
   * rendered as "0", which reads as a bug in the figure rather than a
   * half-kyat nobody will ever collect.
   *
   * Half the currency's smallest unit is the line, taken from the currency
   * rather than assumed: 0.5 for the kyat, 0.005 for the dollar.
   */
  const overdueFor = (docType: "SALES_INVOICE" | "PURCHASE_INVOICE") => sql`
    select coalesce(sum(oi.outstanding), 0) as total, count(*)::int as n
      from v_open_item oi
      join currency c on c.code = oi.currency
     where oi.company_id = ${companyId}
       and oi.doc_type = ${docType}
       -- Overdue means a deadline was missed. An invoice with no due date
       -- has missed nothing; it is unknown, not late, and counting it here
       -- would put a figure nobody agreed into the overdue total.
       and oi.aging_bucket not in ('CURRENT', 'NO_DUE_DATE')
       and abs(oi.outstanding) >= 0.5 / power(10, c.decimal_places)`;

  const [custOverdue] = await overdueFor("SALES_INVOICE");
  const [supOverdue] = await overdueFor("PURCHASE_INVOICE");

  const grirRows = await sql`
    select d.doc_type,
           count(*)::int as open,
           coalesce(sum(g.balance), 0) as open_total,
           count(*) filter (where g.days_open > ${GRIR_AGE_DAYS})::int as aged,
           coalesce(sum(g.balance) filter (where g.days_open > ${GRIR_AGE_DAYS}), 0) as aged_total,
           coalesce(max(g.days_open), 0)::int as oldest_days
      from v_grir_balance g
      join document d on d.id = g.document_id
     where g.company_id = ${companyId}
     group by d.doc_type`;
  const grirRow = (t: string) => {
    const r = grirRows.find((x: any) => x.doc_type === t);
    return {
      open: Number(r?.open ?? 0), openTotal: Math.abs(Number(r?.open_total ?? 0)),
      aged: Number(r?.aged ?? 0), agedTotal: Math.abs(Number(r?.aged_total ?? 0)),
      oldestDays: Number(r?.oldest_days ?? 0),
    };
  };

  return {
    // open counts every order with something still to come; notStarted and
    // partial split that same set the way the order lists label it, so the
    // dashboard and the list can never appear to disagree.
    salesOrders: {
      open: Number(so.open), overdue: Number(so.overdue),
      notStarted: Number(so.not_started), partial: Number(so.partial),
    },
    purchaseOrders: {
      open: Number(po.open), overdue: Number(po.overdue),
      notStarted: Number(po.not_started), partial: Number(po.partial),
    },
    pendingDeliveryInvoices: pd.n as number,
    openDeliveries: openDeliv.n as number,
    // The aged subsets the dashboard alerts on, kept beside the plain counts
    // the work-in-progress panel shows — the same documents, one asking for
    // action and one just saying what is in flight.
    deliveriesUninvoiced: {
      n: Number(openDeliv.aged), total: Math.abs(Number(openDeliv.aged_total)),
      oldestDays: Number(openDeliv.oldest_days),
    },
    invoicesUndelivered: {
      n: pdAgedRows.length,
      oldestDays: pdAgedRows.reduce((m, r) => Math.max(m, pdAgeDays(r)), 0),
    },
    customerInvoicesOverdue: { n: Number(custOverdue.n), total: Number(custOverdue.total) },
    supplierBillsOverdue: { n: Number(supOverdue.n), total: Number(supOverdue.total) },
    goodsReceipts: grirRow("GOODS_RECEIPT"),
    purchaseInvoicesAwaitingGoods: grirRow("PURCHASE_INVOICE"),
  };
}

/**
 * Where a brand-new company is in its setup, for the dashboard's getting
 * started checklist. Categories, items and a partner are hard prerequisites
 * — nothing can post without them. Opening balances and opening stock are
 * not required to trade, but skipping them is what makes a mid-year takeover
 * come out wrong, so they are shown as steps rather than left to be
 * discovered later.
 *
 * Deliberately no "opening receivables" step: AR/AP are control accounts and
 * the ledger guard refuses a lump-sum balance on them. Carried-over invoices
 * have to be entered as real invoices, one per partner, which is what keeps
 * aging and payment matching meaningful.
 */
export async function getOnboardingStatus(companyId: string) {
  const [r] = await sql`
    select
      (select count(*)::int from item_group where company_id = ${companyId}) as categories,
      (select count(*)::int from item where company_id = ${companyId}) as items,
      (select count(*)::int from business_partner
        where company_id = ${companyId} and is_customer) as customers,
      (select count(*)::int from business_partner
        where company_id = ${companyId} and is_supplier) as suppliers,
      (select count(*)::int from document
        where company_id = ${companyId} and doc_type = 'OPENING_BALANCE') as openings,
      (select count(*)::int from v_stock_on_hand where company_id = ${companyId}) as stock_rows,
      (select count(*)::int from document
        where company_id = ${companyId} and doc_type <> 'OPENING_BALANCE') as documents`;

  return {
    categories: Number(r.categories),
    items: Number(r.items),
    customers: Number(r.customers),
    suppliers: Number(r.suppliers),
    openings: Number(r.openings),
    stockRows: Number(r.stock_rows),
    documents: Number(r.documents),
  };
}

// The invariants, run live. Every one of these should come back clean.
export async function getHealth(companyId: string) {
  // Three independent checks, asked at once rather than one after another.
  const [unbalanced, inventory, [tb]] = await Promise.all([
    sql`select * from v_check_unbalanced_entries where company_id = ${companyId}`,
    sql`select * from v_check_inventory_reconciliation where company_id = ${companyId}`,
    sql`select coalesce(sum(balance), 0) as total from v_trial_balance where company_id = ${companyId}`,
  ]);

  return {
    unbalanced: unbalanced.length,
    inventoryBreaks: inventory.length,
    trialBalance: Number(tb?.total ?? 0),
  };
}

export type AgingSide = "SALES_INVOICE" | "PURCHASE_INVOICE";

/** The five buckets, in order, for one side of the ledger. */
export async function getAging(
  companyId: string, docType: AgingSide = "SALES_INVOICE",
  locs: string[] | null = null
) {
  return sql`
    select aging_bucket,
           count(*)::int          as invoices,
           sum(outstanding)       as total
      from v_open_item
     where company_id = ${companyId} and doc_type = ${docType}
       ${locs ? sql`and document_id in (select id from document where location_id = any(${locs}))` : sql``}
     group by aging_bucket
     order by case aging_bucket
       when 'CURRENT' then 0 when '1-30' then 1 when '31-60' then 2
       when '61-90' then 3 when '90+' then 4 else 5 end`;
}

/**
 * One row per partner, spread across the same five buckets.
 *
 * Every figure comes from v_open_item, so it is the same arithmetic the
 * receivables and payables screens use and cannot drift from them — the
 * bucket is decided by the invoice's own due date, and what is still owed is
 * gross less what has been allocated and returned.
 *
 * Partners with nothing outstanding do not appear: an aging report is a list
 * of what is owed, and a customer who has paid is not part of the answer.
 */
export async function getPartnerAging(
  companyId: string, docType: AgingSide = "SALES_INVOICE",
) {
  return sql`
    select partner_id, partner_code, partner_name,
           count(*)::int as open_invoices,
           sum(outstanding) as total,
           sum(outstanding) filter (where aging_bucket = 'CURRENT') as current_amt,
           sum(outstanding) filter (where aging_bucket = '1-30')    as d1_30,
           sum(outstanding) filter (where aging_bucket = '31-60')   as d31_60,
           sum(outstanding) filter (where aging_bucket = '61-90')   as d61_90,
           sum(outstanding) filter (where aging_bucket = '90+')     as d90,
           sum(outstanding) filter (where aging_bucket = 'NO_DUE_DATE') as no_due,
           max(days_overdue) as worst_days,
           to_char(max(due_date), 'YYYY-MM-DD') as latest_due
      from v_open_item
     where company_id = ${companyId} and doc_type = ${docType}
     group by partner_id, partner_code, partner_name
     order by sum(outstanding) desc`;
}

/**
 * What falls due in the next seven days and is not already late.
 *
 * Separate from the buckets rather than derived from CURRENT, which holds
 * everything not yet due however far off. The question this answers is what
 * has to be found money for this week.
 */
export async function getDueWithin(
  companyId: string, docType: AgingSide, days = 7,
  locs: string[] | null = null
) {
  const [row] = await sql`
    select coalesce(sum(outstanding), 0) as total, count(*)::int as invoices
      from v_open_item
     where company_id = ${companyId} and doc_type = ${docType}
       ${locs ? sql`and document_id in (select id from document where location_id = any(${locs}))` : sql``}
       and due_date is not null
       and due_date >= fn_shop_today()
       and due_date <= fn_shop_today() + ${days}::int`;
  return { total: Number(row?.total ?? 0), invoices: Number(row?.invoices ?? 0) };
}

/**
 * Every invoice of one type, posted or not, for a management list screen —
 * distinct from getOpenItems, which only returns what is still owed.
 * Posted rows come from v_invoice_status (paid, outstanding, payment_status,
 * days_overdue all precomputed there); draft/cancelled/reversed rows carry
 * zero paid/outstanding, since neither ever had a ledger effect, but their
 * gross_total is still shown for reference. Nothing in the app leaves an
 * invoice in those states today, so this half of the union returns nothing
 * in practice -- it is here so the list stays correct if that changes.
 */
/**
 * Lists below take `locs`: the locations the reader may see (seenLocations), or
 * null for every one. Someone limited to their own branch sees its documents only.
 */
/**
 * Per invoice, how much of what is paid came from an advance already on
 * account: the allocations an advance application made, while it stands.
 * One grouped pass for the company, to join against.
 */
export const advAppliedByInvoice = (companyId: string) => sql`(
  select pa.invoice_id, sum(pa.amount) as adv
    from payment_allocation pa
    join document app on app.id = pa.applied_by_document_id
   where pa.company_id = ${companyId} and app.status = 'POSTED'
   group by pa.invoice_id)`;

export async function getInvoiceList(companyId: string, docType: "SALES_INVOICE" | "PURCHASE_INVOICE",
                                     locs: string[] | null = null) {
  return sql`
    select v.document_id, v.doc_no, v.posting_date, v.due_date,
           v.partner_id, v.partner_code, v.partner_name,
           v.gross_total, v.paid, v.outstanding, 'POSTED' as doc_status,
           v.payment_status, v.days_overdue,
           -- Which channel made the sale. The till stamps its own reference
           -- (POS:<attempt>, how it recognises a resent sale), so the channel
           -- is read from that rather than stored twice.
           case when d.opening_batch_id is not null then 'OPENING' when d.reference like 'POS:%' then 'POS' when d.payment_type = 'COD' then 'COD' else 'INVOICE' end as channel,
           coalesce(q.item_qty, 0)::float as item_qty,
           d.source_ref, d.at_cost,
           coalesce(a.adv, 0)::float as adv_applied,
           fn_location_branch(d.location_id) as branch_id
      -- Joined once each, not looked up per row: a busy till makes this list
      -- thousands of invoices long, and four lookups a row added up.
      from v_invoice_status v
      join document d on d.id = v.document_id
      left join (select dl.document_id, sum(dl.entered_qty) as item_qty
                   from document_line dl join document x on x.id = dl.document_id
                  where x.company_id = ${companyId} and x.doc_type = ${docType} and dl.item_id is not null
                  group by dl.document_id) q on q.document_id = v.document_id
      left join ${advAppliedByInvoice(companyId)} a on a.invoice_id = v.document_id
     where v.company_id = ${companyId} and v.doc_type = ${docType}
       ${locs ? sql`and d.location_id = any(${locs})` : sql``}

     union all

     select d.id as document_id, d.doc_no, d.posting_date, d.due_date,
            d.partner_id, p.code as partner_code, p.name as partner_name,
            d.gross_total, 0::numeric as paid, 0::numeric as outstanding,
            d.status as doc_status, null as payment_status, null::int as days_overdue,
            'INVOICE' as channel,
            (select coalesce(sum(dl.entered_qty), 0)::float from document_line dl
              where dl.document_id = d.id and dl.item_id is not null) as item_qty,
            d.source_ref, d.at_cost, 0::float as adv_applied,
            fn_location_branch(d.location_id) as branch_id
       from document d
       join business_partner p on p.id = d.partner_id
      -- Drafts only. This half used to admit anything not POSTED, which in
      -- practice meant REVERSED — a voided invoice and the mirror that undid
      -- it, both listed, for a sale that no longer stands. Voided documents
      -- belong in the history log, which is the one place that shows them.
      where d.company_id = ${companyId} and d.doc_type = ${docType} and d.status = 'DRAFT'
        ${locs ? sql`and d.location_id = any(${locs})` : sql``}

     order by posting_date desc, doc_no desc`;
}

/**
 * Unfinished vouchers of one type, newest first.
 *
 * Deliberately separate from getInvoiceList: a draft has no number, no
 * status worth colouring and nothing owing, so putting it in that union
 * would mean four columns of nulls on every row for the sake of one list.
 */
export async function getDocumentDrafts(
  companyId: string, docType: DraftDocType, locs: string[] | null = null,
) {
  // locs: the form's own location field; a draft saved before one was chosen still shows.
  return sql`
    select dd.id, dd.doc_date, dd.total, dd.line_count, dd.updated_at,
           dd.payload->>'draft_order_id' as source_id,
           p.name as partner_name, p.code as partner_code,
           case when dd.payload->>'location_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                then fn_location_branch((dd.payload->>'location_id')::uuid) end as branch_id
      from document_draft dd
      left join business_partner p on p.id = dd.partner_id
     where dd.company_id = ${companyId} and dd.doc_type = ${docType}
       ${locs ? sql`and (coalesce(dd.payload->>'location_id', '') = '' or dd.payload->>'location_id' = any(${locs}))` : sql``}
     order by dd.updated_at desc`;
}

/** The half-scanned receipt kept for this order, if any — one per order. */
export async function getReceiptDraftForOrder(companyId: string, orderId: string) {
  const [d] = await sql`
    select id, payload->>'draft_state' as state from document_draft
     where company_id = ${companyId} and doc_type = 'GOODS_RECEIPT'
       and payload->>'draft_order_id' = ${orderId}
     order by updated_at desc limit 1`;
  return d ? { id: d.id as string, state: String(d.state ?? "") } : null;
}

/** One draft's payload, to put back on the form it came from. */
export async function getDocumentDraft(companyId: string, id: string) {
  const [row] = await sql`
    select id, doc_type, payload
      from document_draft
     where company_id = ${companyId} and id = ${id}`;
  return row ?? null;
}

/**
 * The files kept beside one document.
 *
 * The row is the record — it says a file exists, what it was called and how
 * big it is. The bytes are in the private bucket and are only ever fetched
 * through this app, so nothing here hands out a location.
 */
export async function getDocumentAttachments(companyId: string, documentId: string) {
  return sql`
    select a.id, a.filename, a.mime, a.size_bytes, a.note, a.uploaded_at,
           u.name as uploaded_by_name
      from document_attachment a
      left join app_user u on u.id = a.uploaded_by
     where a.company_id = ${companyId} and a.document_id = ${documentId}
     order by a.uploaded_at desc`;
}

/** One attachment, for the route that streams it. */
export async function getAttachment(companyId: string, id: string) {
  const [row] = await sql`
    select id, document_id, r2_key, filename, mime, size_bytes
      from document_attachment
     where company_id = ${companyId} and id = ${id}`;
  return row ?? null;
}

/** The attributes a product may vary by, each with its values in order. */
export async function getVariantAttributes(companyId: string) {
  const attributes = await sql`
    select id, code, name, identities, not_for_brands from variant_attribute
     where company_id = ${companyId} and is_active
     order by sort_order, name`;
  if (attributes.length === 0) return [];
  const options = await sql`
    select id, attribute_id, code, name, physical_value from variant_option
     where company_id = ${companyId} and is_active
     order by sort_order, name`;
  return attributes.map((a: any) => ({
    ...a,
    options: options.filter((o: any) => o.attribute_id === a.id),
  }));
}

/**
 * A parent and the variants under it, with what each one is.
 *
 * The label reads in the order the parent declared its attributes, so a
 * shirt is "M / Red" and never "Red / M".
 */
/**
 * Every variant that exists, with what it is and what is on the shelf.
 *
 * One row per variant, flat — the grouping is done in the page, because the
 * same rows are read two ways: colours with their sizes under them, and
 * sizes with their colours. Asking the database for both would be two
 * queries returning the same facts in two shapes.
 *
 * Not filtered to items holding stock. "No Black left in M" is the answer
 * somebody is looking for, and a row missing because it is zero cannot say
 * it.
 */
/** Variants with their stock; `parentId` keeps it to one model's family (a product page) instead of the catalogue. */
/** locs: only stock at these locations (a branch-limited reader); null for everywhere. */
export async function getVariantStock(companyId: string, parentId: string | null = null, locs: string[] | null = null) {
  return sql`
    select i.id, i.code, i.name, i.is_active,
           i.parent_item_id,
           p.code as parent_code, p.name as parent_name,
           g.name as category_name,
           to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS') as photo_version,
           to_char(p.photo_updated_at, 'YYYYMMDDHH24MISSMS') as parent_photo_version,
           coalesce(s.qty, 0) as qty_on_hand,
           coalesce(s.val, 0) as value_on_hand,
           u.code as uom_code,
           -- Which option of which attribute this variant is, carrying the
           -- ids so the page can group on them without matching by name.
           json_agg(json_build_object(
                      'attributeId', attr.id, 'attribute', attr.name, 'attributeCode', attr.code,
                      'optionId', o.id, 'option', o.name,
                      -- Hand-kept, because S/M/L/XL is not alphabetical.
                      'optionSort', o.sort_order,
                      'attributeSort', coalesce(iva.sort_order, 0))
                    order by coalesce(iva.sort_order, 0), attr.name) as parts
      from item i
      join item p on p.id = i.parent_item_id
      join item_group g on g.id = i.item_group_id
      join uom u on u.id = i.base_uom_id
      join item_variant_option ivo on ivo.item_id = i.id
      join variant_option o on o.id = ivo.option_id
      join variant_attribute attr on attr.id = o.attribute_id
      left join item_variant_attribute iva
             on iva.item_id = i.parent_item_id and iva.attribute_id = attr.id
      left join (
            select item_id, sum(qty_on_hand) as qty, sum(value_on_hand) as val
              from v_stock_on_hand
             where (${parentId}::uuid is null or item_id in (select id from item where parent_item_id = ${parentId}::uuid))
               ${locs ? sql`and location_id = any(${locs})` : sql``}
             group by item_id
      ) s on s.item_id = i.id
     where i.company_id = ${companyId} and i.is_active
       and (${parentId}::uuid is null or i.parent_item_id = ${parentId}::uuid)
     group by i.id, i.code, i.name, i.is_active, i.parent_item_id,
              p.code, p.name, p.photo_updated_at, g.name, i.photo_updated_at, s.qty, s.val, u.code
     order by p.code, i.code`;
}


export async function getItemVariants(companyId: string, parentId: string) {
  return sql`
    select i.id, i.code, i.name, i.barcode, i.is_active,
           coalesce(s.qty_on_hand, 0) as on_hand,
           -- Each variant has its own picture: a red shirt and a black one
           -- are two things, and one photograph on the parent would show
           -- the wrong colour beside half the rows.
           to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS') as photo_version,
           string_agg(o.name, ' / ' order by va.sort_order) as variant,
           -- The same thing with the attribute kept alongside its value, so
           -- a tag can say which "Small" it means.
           json_agg(json_build_object('a', attr.name, 'o', o.name)
                    order by va.sort_order) filter (where o.id is not null)
             as variant_parts
      from item i
      left join item_variant_option ivo on ivo.item_id = i.id
      left join variant_option o on o.id = ivo.option_id
      left join variant_attribute attr on attr.id = o.attribute_id
      left join item_variant_attribute va
             on va.item_id = i.parent_item_id and va.attribute_id = o.attribute_id
      left join (select item_id, sum(qty_on_hand) as qty_on_hand
                   from v_stock_on_hand group by item_id) s on s.item_id = i.id
     where i.company_id = ${companyId} and i.parent_item_id = ${parentId}
     group by i.id, i.code, i.name, i.barcode, i.is_active, s.qty_on_hand,
              i.photo_updated_at
     order by i.code`;
}

/** What each customer/supplier owes or is owed, for a per-partner rollup. */
export async function getPartnerBalances(companyId: string, docType: "SALES_INVOICE" | "PURCHASE_INVOICE",
                                         locs: string[] | null = null,
                                         posted: { from: string; to: string } | null = null) {
  // v_partner_balance is one total per partner and cannot be cut by branch or
  // date, so someone who sees only their own branch, or asks for invoices
  // posted in a period ([from, to), YYYY-MM-DD), gets the same arithmetic over
  // those invoices alone.
  const balances = locs || posted ? sql`(
    select v.company_id, v.partner_id, v.partner_code, v.partner_name, v.doc_type,
           count(*) filter (where v.outstanding <> 0)::int as open_invoices,
           sum(v.gross_total) as invoiced, sum(v.paid) as paid, sum(v.outstanding) as outstanding,
           sum(v.outstanding) filter (where v.due_date is not null and v.days_overdue > 0) as overdue,
           sum(v.outstanding) filter (where v.due_date is not null and v.days_overdue <= 0
                                        and v.due_date <= fn_shop_today() + 7) as due_soon,
           max(p.credit_limit) as credit_limit
      from v_invoice_status v join business_partner p on p.id = v.partner_id
     where v.company_id = ${companyId} and v.doc_type = ${docType}
       ${locs ? sql`and v.document_id in (select id from document where location_id = any(${locs}))` : sql``}
       ${posted ? sql`and v.posting_date >= ${posted.from}::date and v.posting_date < ${posted.to}::date` : sql``}
     group by v.company_id, v.partner_id, v.partner_code, v.partner_name, v.doc_type
    having sum(v.outstanding) <> 0)` : sql`v_partner_balance`;
  return sql`
    select b.partner_id, b.partner_code, b.partner_name,
           b.open_invoices, b.invoiced, b.paid, b.outstanding, b.overdue,
           b.due_soon, b.credit_limit,
           -- Whether what is left is enough for anyone to pay. A balance
           -- below the currency's smallest unit is a rounding remnant, not a
           -- debt, and listing it under "Overdue" beside a figure that prints
           -- as 0 tells the reader their screen is broken.
           (abs(b.overdue) >= 0.5 / power(10, c.decimal_places)) as overdue_material,
           (abs(b.outstanding) >= 0.5 / power(10, c.decimal_places)) as outstanding_material
      from ${balances} b
      join company co on co.id = b.company_id
      join currency c on c.code = co.base_currency
     where b.company_id = ${companyId} and b.doc_type = ${docType}
     order by b.outstanding desc`;
}

export async function getOpenItems(companyId: string, docType: string, locs: string[] | null = null) {
  return sql`
    select document_id, doc_no, partner_id, partner_name, posting_date, due_date,
           gross_total, allocated, outstanding, aging_bucket, days_overdue
      from v_open_item
     where company_id = ${companyId} and doc_type = ${docType}
       ${locs ? sql`and document_id in (select id from document where location_id = any(${locs}))` : sql``}
     order by due_date nulls last`;
}

/**
 * Notes of one kind, with the correction they record.
 *
 * getDocuments is the generic list and carries neither the category nor the
 * sentence, which on a note are the two columns worth reading — a list of
 * note numbers and amounts answers nothing that the invoice did not already
 * say. Kept separate rather than widening getDocuments, which feeds a dozen
 * screens that have no adjustment_reason to show.
 */
export async function getNotes(companyId: string, kind: "CREDIT_NOTE" | "DEBIT_NOTE", locs: string[] | null = null) {
  return sql`
    select d.id, d.doc_no, d.doc_date, d.posting_date, d.status,
           d.net_total, d.tax_total, d.gross_total,
           d.memo, d.adjustment_reason, d.reference, d.posted_at,
           p.name as partner_name, p.code as partner_code,
           src.id as source_id, src.doc_no as source_doc_no
      from document d
      left join business_partner p on p.id = d.partner_id
      left join document       src on src.id = d.source_document_id
     where d.company_id = ${companyId}
       ${locs ? sql`and d.location_id = any(${locs})` : sql``}
       and d.doc_type = ${kind}
       -- Same exclusion as every other list: neither half of a void is a
       -- correction that stands.
       and d.status <> 'REVERSED'
       and d.reverses_document_id is null
     order by d.posting_date desc, d.created_at desc`;
}

/** `limit` only when a caller wants the newest few — the dashboard's five. */
export async function getDocuments(companyId: string, docType?: string, openGrirOnly?: boolean, limit?: number,
                                   locs: string[] | null = null,
                                   /** Leave out the deliveries and goods receipts an invoice composed (see below). */
                                   hideComposed = false) {
  return sql`
    select d.id, d.doc_type, d.doc_no, d.doc_date, d.posting_date, d.due_date,
           d.status, d.gross_total, d.currency, d.posted_at,
           -- Made by the system for an invoice, not by a person: the delivery
           -- a counter sale writes (SI…) and the goods receipt a bill received
           -- now writes (STR…). lifecycle_owner_id (0074) is exactly that fact.
           (d.lifecycle_owner_id is not null and d.doc_type in ('DELIVERY', 'GOODS_RECEIPT')) as composed,
           p.name  as partner_name,
           l.code  as location_code,
           src.doc_no as source_doc_no,
           je.entry_no
      from document d
      left join business_partner p  on p.id = d.partner_id
      left join location         l  on l.id = d.location_id
      left join document        src on src.id = d.source_document_id
      left join journal_entry   je  on je.id = d.journal_entry_id
     where d.company_id = ${companyId}
       ${docType ? sql`and d.doc_type = ${docType}` : sql``}
       ${openGrirOnly ? sql`and exists (select 1 from v_grir_balance g where g.document_id = d.id)` : sql``}
       ${locs ? sql`and d.location_id = any(${locs})` : sql``}
       -- Neither half of a void. The document that was undone is not a
       -- transaction any more, and the mirror that undid it is not one
       -- either — nobody raised it, and listing both makes one cancelled
       -- sale look like two entries. The history log shows them; this is
       -- the list of what stands.
       and d.status <> 'REVERSED'
       -- A discarded landed-cost draft is not a document anyone needs to find.
       and d.status <> 'CANCELLED'
       and d.reverses_document_id is null
       ${hideComposed ? sql`and not (d.lifecycle_owner_id is not null and d.doc_type in ('DELIVERY', 'GOODS_RECEIPT'))` : sql``}
     -- Newest first, by the date the document carries, then by when it was
     -- actually entered.
     --
     -- The tie-break is the fix. posting_date is a date with no time, so
     -- everything dated today tied on it and fell through to doc_no — which
     -- sorts alphabetically by prefix, so a bill entered an hour ago (DP…)
     -- sat above a receipt entered a moment ago (STR…) for no reason a
     -- reader could see. created_at is the only column that knows which came
     -- first.
     --
     -- Business date stays the primary key rather than entry time, because
     -- this is a register: the date on screen is posting_date, and a list
     -- sorted by a column it does not show reads as unsorted. It also keeps
     -- back-dated work in its place — opening balances entered today belong
     -- with the day they open, not above this week's trading, and a bulk
     -- repair or an import would otherwise take the whole top of the list.
     -- "What happened just now" is the History log, which is its own screen.
     order by d.posting_date desc, d.created_at desc, d.doc_no desc
     ${limit ? sql`limit ${limit}` : sql``}`;
}

/**
 * Sales invoices and deliveries a customer return can be posted against, so
 * the return can be costed at what those units actually sold for instead of
 * an estimate. Only what a return could plausibly reference — posted,
 * customer-facing, stock-moving document types.
 */
export async function getReturnableSales(companyId: string, include?: string | null) {
  // The latest 500, plus the sale the return was opened from however old it
  // is: a walk-in customer's counter sales pass 500 quickly.
  return sql`
    (select d.id, d.doc_type, d.doc_no, d.doc_date, d.partner_id
       from document d
      where d.company_id = ${companyId}
        and d.doc_type in ('SALES_INVOICE', 'DELIVERY')
        and d.status = 'POSTED'
      order by d.doc_date desc, d.doc_no desc
      limit 500)
    union
    select d.id, d.doc_type, d.doc_no, d.doc_date, d.partner_id
      from document d
     where d.id = ${include ?? null}::uuid and d.company_id = ${companyId}
       and d.doc_type in ('SALES_INVOICE', 'DELIVERY') and d.status = 'POSTED'
    order by doc_date desc, doc_no desc`;
}

/**
 * What has gone back to the supplier off this receipt.
 *
 * A receipt keeps its posting status when goods are returned — it did post,
 * and the goods did arrive — so the fact that half of them went back is not
 * visible in that status and has to be said separately. Read from the returns
 * themselves rather than stored, like everything else here.
 */
export async function getReturnedAgainst(documentId: string) {
  const [row] = await sql`
    select
      coalesce((select sum(dl.base_qty) from document_line dl
                 where dl.document_id = ${documentId}), 0)::float as received,
      coalesce((select sum(rl.base_qty)
                  from document_line rl
                  join document r on r.id = rl.document_id
                 where r.doc_type = 'PURCHASE_RETURN'
                   and r.status = 'POSTED'
                   and r.source_document_id = ${documentId}), 0)::float as returned`;
  const received = Number(row?.received ?? 0);
  const returned = Number(row?.returned ?? 0);
  return {
    received,
    returned,
    state: returned <= 0.0001 ? "NONE"
      : returned >= received - 0.0001 ? "ALL"
        : "SOME" as "NONE" | "SOME" | "ALL",
  };
}

/**
 * Purchases a supplier return can be sent back against.
 *
 * The purchase-side mirror of getReturnableSales, and the thing that was
 * missing: the engine has always accepted a goods receipt or a bill here, and
 * the form never offered either, so every supplier return was raised against
 * nothing. Which meant it could only guess at what the return gives back —
 * and guessed payables, for suppliers who had never invoiced anything.
 */
export async function getReturnablePurchases(companyId: string) {
  return sql`
    select d.id, d.doc_type, d.doc_no, d.doc_date, d.partner_id,
           -- A purchase in yuan is returned in yuan, at its own rate.
           d.currency, d.exchange_rate::float as exchange_rate,
           -- What a receipt accrued, per item, quantity-weighted where an
           -- item arrived on more than one line. A return against a receipt
           -- clears an accrual of a known size, so the price is the
           -- receipt's, not the returner's, and the form shows the figure it
           -- is actually going to post rather than the item's next_cost.
           -- Carried for invoices too, harmlessly: nothing reads it there.
           (select coalesce(jsonb_object_agg(x.item_id, x.rate), '{}'::jsonb)
              from (select dl.item_id,
                           sum(dl.net_amount) / sum(dl.base_qty) as rate
                      from document_line dl
                     where dl.document_id = d.id
                     group by dl.item_id
                    having sum(dl.base_qty) > 0) x) as rates
      from document d
     where d.company_id = ${companyId}
       and d.doc_type in ('PURCHASE_INVOICE', 'GOODS_RECEIPT')
       and d.status = 'POSTED'
     order by d.doc_date desc, d.doc_no desc
     limit 500`;
}

/**
 * Goods receipts a purchase invoice can match against — only the ones
 * still sitting unresolved in GR/IR clearing (v_grir_balance), each with
 * its own lines so the invoice form can pre-fill and compare quantities.
 */
/**
 * Whether this specific document still has an outstanding GR/IR clearing
 * balance — the only documents "create the matching invoice/receipt" should
 * ever offer. Documents predating this clearing-account pattern (an old
 * purchase invoice that posted straight to Inventory instead of GR/IR
 * Clearing, say) never touch v_grir_balance at all and must not be offered
 * a match: there's nothing to clear, and matching one to a fresh receipt
 * would double the stock it already recorded.
 */
export async function isGrirOutstanding(documentId: string): Promise<boolean> {
  const [row] = await sql`select 1 from v_grir_balance where document_id = ${documentId}`;
  return !!row;
}

/**
 * How much of its source each answering document actually took.
 *
 * One invoice can be answered by several shipments and they share it: 50 then
 * 80 against a bill for 100 is 100 answered and 30 left over, not 130 twice.
 * So the source is drawn down once, in the order the answers were posted, and
 * each answer is told only what was still there for it.
 *
 * Every answer is replayed, not only the ones a caller happens to be showing.
 * A list capped at the newest 200 documents would otherwise credit a later
 * shipment with quantity an earlier one had already taken.
 */
async function sharedSourceLines(
  companyId: string,
  answeringType: "GOODS_RECEIPT" | "DELIVERY",
  sourceIds: readonly (string | null)[]
): Promise<Map<string, { itemId: string; qty: number }[]>> {
  const out = new Map<string, { itemId: string; qty: number }[]>();
  const ids = [...new Set(sourceIds.filter(Boolean) as string[])];
  if (ids.length === 0) return out;

  const srcLines = await sql`
    select dl.id, dl.document_id, dl.item_id, dl.base_qty as qty, dl.net_amount as net
      from document_line dl
     where dl.document_id = any(${ids})
     order by dl.line_no`;

  const answers = await sql`
    select d.id, d.source_document_id as src_id, dl.item_id,
           dl.base_qty as qty, dl.source_line_id
      from document_line dl
      join document d on d.id = dl.document_id
     where d.company_id = ${companyId}
       and d.doc_type = ${answeringType} and d.status = 'POSTED'
       and d.source_document_id = any(${ids})
     order by d.posting_date, d.doc_no, dl.line_no`;

  for (const srcId of ids) {
    const draw = grirMatcher(
      srcLines.filter((l: any) => l.document_id === srcId) as unknown as MatchableLine[]);
    for (const a of answers.filter((x: any) => x.src_id === srcId)) {
      const got = draw(a.item_id, Number(a.qty), a.source_line_id)
        .taken.reduce((t: number, x: any) => t + x.qty, 0);
      if (got > 0) {
        const list = out.get(a.id) ?? [];
        list.push({ itemId: a.item_id, qty: got });
        out.set(a.id, list);
      }
    }
  }
  return out;
}

/** One side of a suspected double: goods waiting on a bill, or a bill waiting on goods. */
export type GrirCollisionLine = {
  partner_id: string;
  side: "GOODS" | "BILL";
  document_id: string;
  doc_no: string;
  doc_date: string;
  item_id: string;
  item_name: string;
  uom_code: string;
  qty: number;
};

/**
 * Goods waiting on a bill and a bill waiting on goods, for the same items
 * from the same supplier — which is usually one purchase entered twice.
 *
 * A purchase invoice can only name a goods receipt, never an order. So a bill
 * that arrives before the goods is an orphan: nothing connects it to the
 * order it pays for, the order still reads as owed the goods, and each door
 * then produces a receipt of its own. Two receipts, twice the stock, two
 * payables, and every document individually correct.
 *
 * The receive form already warns while an order is still owed goods. This is
 * the state *after* that warning goes quiet — the order has just been
 * satisfied, so nothing is outstanding on it, and what is left is a receipt
 * holding a credit in GR/IR and a bill holding a debit for the same goods.
 * The ledger cannot net them: GR/IR is matched by the link documents record
 * about each other, and these two never named each other.
 *
 * Read from the clearing account, not from names or dates: a receipt awaiting
 * a bill credits GR/IR, a bill awaiting goods debits it, and a pair that did
 * find each other nets to zero and drops out of v_grir_balance by itself.
 * Restricted to items appearing on both sides, because a supplier who is
 * genuinely owed a bill for one thing while billing ahead for another is
 * doing nothing wrong and must not be told they are.
 */
export async function getGrirCollisions(companyId: string) {
  const rows = await sql`
    with open_grir as (
        select g.partner_id, g.document_id, d.doc_type, d.doc_no, d.doc_date
          from v_grir_balance g
          join document d on d.id = g.document_id
         where g.company_id = ${companyId}
           and d.doc_type in ('GOODS_RECEIPT', 'PURCHASE_INVOICE')
           and g.partner_id is not null
    ),
    named as (
        select o.partner_id, o.document_id, o.doc_type, o.doc_no,
               to_char(o.doc_date, 'YYYY-MM-DD') as doc_date,
               dl.item_id, i.name as item_name, u.code as uom_code,
               sum(dl.base_qty) as qty
          from open_grir o
          join document_line dl on dl.document_id = o.document_id
          join item i on i.id = dl.item_id
          join uom u on u.id = i.base_uom_id
         group by o.partner_id, o.document_id, o.doc_type, o.doc_no, o.doc_date,
                  dl.item_id, i.name, u.code
    ),
    -- Only where the same item is on both sides. One of each is the whole
    -- signal; a bill for paint and goods for cement are two purchases.
    both_sides as (
        select partner_id, item_id
          from named
         group by partner_id, item_id
        having count(distinct doc_type) = 2
    )
    select n.partner_id,
           case when n.doc_type = 'GOODS_RECEIPT' then 'GOODS' else 'BILL' end as side,
           n.document_id, n.doc_no, n.doc_date,
           n.item_id, n.item_name, n.uom_code, n.qty::float as qty
      from named n
      join both_sides b on b.partner_id = n.partner_id and b.item_id = n.item_id
     order by n.partner_id, side, n.doc_date, n.doc_no`;

  return rows as unknown as GrirCollisionLine[];
}

/**
 * Goods receipts that still have something to bill, with each line's
 * remaining quantity rather than its original one.
 *
 * Offering the full received quantity was wrong the moment any of it had
 * been invoiced: prefilling an invoice from a receipt already half billed
 * would bill the same goods twice. Remaining is replayed through the same
 * matcher the ledger settles with, so what the form offers and what GR/IR
 * still holds are the same figure.
 */
export async function getOpenGoodsReceipts(companyId: string, limit: number | null = 200,
                                           locs: string[] | null = null) {
  const docs = await sql`
    select d.id, d.doc_no, d.doc_date, d.partner_id,
           (select bp.name from business_partner bp where bp.id = d.partner_id) as partner_name,
           (select bp.code from business_partner bp where bp.id = d.partner_id) as partner_code,
           -- Where the goods went. An invoice raised from this receipt bills
           -- for stock in that warehouse, so the form should not make somebody
           -- pick it again from a list they cannot get wrong.
           d.location_id, d.currency, d.exchange_rate::float as exchange_rate,
           -- The purchase order this receipt came in against, so an invoice
           -- billing it can show which of our orders it belongs to.
           src.doc_no as source_no,
           case when src.doc_type = 'PURCHASE_INVOICE' then src.id end as billed_by_id
      from document d
      left join v_grir_balance g on g.document_id = d.id and g.company_id = d.company_id
      left join document src on src.id = d.source_document_id
     where d.company_id = ${companyId} and d.doc_type = 'GOODS_RECEIPT' and d.status = 'POSTED'
       ${locs ? sql`and d.location_id = any(${locs})` : sql``}
       -- Either the receipt anchors its own clearing balance, or it was
       -- matched to an invoice and cleared through that invoice's anchor.
       -- Receipts from before GR/IR clearing existed have neither, and must
       -- not be offered a match: there is nothing of theirs to clear.
       and (g.document_id is not null or src.doc_type = 'PURCHASE_INVOICE')
     order by d.doc_date desc, d.doc_no desc
     ${limit === null ? sql`` : sql`limit ${limit}`}`;
  if (docs.length === 0) return [];

  const ids = docs.map((d: any) => d.id);

  const lines = await sql`
    select dl.id, dl.document_id, dl.item_id, dl.base_qty as qty, dl.net_amount as net,
           -- The unit the goods were received in, and how many base units it
           -- holds. Matching counts in base units, as it must; the price is
           -- per received unit, so a bill raised from this receipt has to
           -- quote both in the same unit or it multiplies a carton price by
           -- a count of pieces.
           dl.entered_uom_id, dl.conversion_factor,
           dl.unit_price, i.code as item_code, i.name as item_name,
           -- What the order said this would cost, where the receipt came in
           -- against one. Carried so the bill can be checked against the
           -- agreement, not only against the quantity that arrived: a
           -- supplier billing 1,300 for goods ordered at 1,000 is the case
           -- the three-way match exists to catch, and it is invisible if the
           -- form only ever shows the receipt's own figure.
           -- In the unit the receipt was counted in, as its own price is.
           ol.unit_price / coalesce(nullif(ol.conversion_factor, 0), 1) * coalesce(nullif(dl.conversion_factor, 0), 1) as order_price,
           ord.id as order_id, ord.doc_no as order_no
      from document_line dl
      join item i on i.id = dl.item_id
      left join document_line ol on ol.id = dl.source_line_id
      left join document ord on ord.id = ol.document_id
                            and ord.doc_type = 'PURCHASE_ORDER'
     where dl.document_id = any(${ids})
       -- Sent free by the supplier: there is nothing to bill.
       and dl.foc_reason_id is null
     order by dl.line_no`;

  const invoiced = await sql`
    select d.source_document_id as receipt_id, dl.item_id,
           dl.base_qty as qty, dl.source_line_id
      from document_line dl
      join document d on d.id = dl.document_id
     where d.company_id = ${companyId}
       and d.doc_type = 'PURCHASE_INVOICE'
       and d.status = 'POSTED'
       and d.source_document_id = any(${ids})
     order by d.posting_date, d.doc_no, dl.line_no`;

  /**
   * And what went back. Goods returned to the supplier are not billable: the
   * receipt brought them in and the return sent them out, and nothing in
   * between asked for money.
   *
   * Counted the same way an invoice is, through the same matcher, so a
   * partial return leaves exactly the remainder billable — and a receipt
   * returned in full offers nothing at all, rather than continuing to offer
   * goods that are back with the supplier.
   */
  const returned = await sql`
    select d.source_document_id as receipt_id, dl.item_id,
           dl.base_qty as qty, dl.source_line_id
      from document_line dl
      join document d on d.id = dl.document_id
     where d.company_id = ${companyId}
       and d.doc_type = 'PURCHASE_RETURN'
       and d.status = 'POSTED'
       and d.source_document_id = any(${ids})
     order by d.posting_date, d.doc_no, dl.line_no`;

  // The other direction: a receipt matched to a bill that came first is
  // billed by that bill, for whatever it covers. What it covers is not
  // necessarily everything on the receipt — a mixed receipt brings in items
  // the invoice never mentioned, and those are still waiting to be billed.
  const share = await sharedSourceLines(
    companyId, "GOODS_RECEIPT", docs.map((d: any) => d.billed_by_id));

  return docs
    .map((d: any) => {
      const own = lines.filter((l: any) => l.document_id === d.id);
      const draw = grirMatcher(own as unknown as MatchableLine[]);
      const billed = new Map<string, number>();

      for (const inv of invoiced.filter((i: any) => i.receipt_id === d.id)) {
        for (const t of draw(inv.item_id, Number(inv.qty), inv.source_line_id).taken) {
          billed.set(t.lineId, (billed.get(t.lineId) ?? 0) + t.qty);
        }
      }

      // Returned units draw the receipt down alongside billed ones: both are
      // reasons a line has nothing left to invoice.
      for (const ret of returned.filter((r: any) => r.receipt_id === d.id)) {
        for (const t of draw(ret.item_id, Number(ret.qty), ret.source_line_id).taken) {
          billed.set(t.lineId, (billed.get(t.lineId) ?? 0) + t.qty);
        }
      }
      for (const bl of share.get(d.id) ?? []) {
        for (const t of draw(bl.itemId, bl.qty, null).taken) {
          billed.set(t.lineId, (billed.get(t.lineId) ?? 0) + t.qty);
        }
      }

      const open = own
        .map((l: any) => ({
          lineId: l.id,
          itemId: l.item_id,
          itemCode: l.item_code,
          itemName: l.item_name,
          // Remaining in base units, for every check that counts stock…
          qty: Math.round((Number(l.qty) - (billed.get(l.id) ?? 0)) * 10000) / 10000,
          // …and the same remainder in the unit it was received in, which is
          // the unit its price belongs to.
          uomId: (l.entered_uom_id as string) ?? null,
          factor: Number(l.conversion_factor ?? 1) || 1,
          enteredQty: Math.round(
            ((Number(l.qty) - (billed.get(l.id) ?? 0)) / (Number(l.conversion_factor ?? 1) || 1))
            * 10000) / 10000,
          unitPrice: Number(l.unit_price),
          orderPrice: l.order_price === null ? null : Number(l.order_price),
          orderId: (l.order_id as string) ?? null,
          orderNo: (l.order_no as string) ?? null,
        }))
        .filter((l) => l.qty > 0);

      return { ...d, lines: open };
    })
    // A receipt whose every line is billed has nothing left to offer, even if
    // GR/IR still carries a rounding or price difference against it.
    .filter((d: any) => d.lines.length > 0);
}

/**
 * Purchase invoices a goods receipt can match against — the mirror of
 * getOpenGoodsReceipts, for when the bill arrived before the goods did.
 *
 * With each line's remaining quantity, not its original one. Offering the
 * whole invoice was wrong the moment any of it had arrived: a bill for 1,000
 * units with 100 already received went on offering 1,000, and the receipt
 * form fills its lines from what is offered — so the obvious next action was
 * to receive the same 1,000 again. The other direction was given remaining
 * quantities when the same mistake was found there; this is the same fix on
 * the side that did not get it.
 */
/**
 * Everything the receiving screen needs about one supplier bill.
 *
 * Receiving against a bill is the invoice-first half of a purchase, and the
 * screen for it has to answer three separate questions without conflating
 * them: what this bill still awaits, which order it was raised from, and what
 * posting a given quantity would do to each.
 *
 * The first two are relationships that already exist and are read here. The
 * third is a calculation and belongs to the caller, because an existing link
 * does not license a promise: a bill linked to an order does not mean every
 * carton now arriving answers that order. What travels from here is the
 * order line each bill line was raised from, and that line's own ordered and
 * fulfilled figures — the inputs the posting rules work from — not a
 * conclusion about them.
 *
 * Received-so-far comes off grirMatcher, the same drawdown the ledger settles
 * with, rather than from an assumption that quantities line up in order.
 */
export async function getBillReceiptContext(companyId: string, invoiceId: string) {
  const [bill] = await sql`
    select d.id, d.doc_no, d.doc_date, d.partner_id, d.location_id,
           p.code as partner_code, p.name as partner_name
      from document d
      join business_partner p on p.id = d.partner_id
     where d.id = ${invoiceId} and d.company_id = ${companyId}
       and d.doc_type = 'PURCHASE_INVOICE' and d.status = 'POSTED'`;
  if (!bill) return null;

  const own = await sql`
    select dl.id, dl.item_id, dl.base_qty as qty, dl.net_amount as net,
           -- Per piece, like the quantity: a bill in cartons keeps a carton price.
           dl.unit_price / coalesce(nullif(dl.conversion_factor, 0), 1) as unit_price, dl.source_line_id,
           i.code as item_code, i.name as item_name, u.code as uom_code, i.tracks_serial, i.identity
      from document_line dl
      join item i on i.id = dl.item_id
      join uom u on u.id = i.base_uom_id
     where dl.document_id = ${invoiceId}
       and i.is_stocked
     order by dl.line_no`;

  const received = await sql`
    select dl.item_id, dl.base_qty as qty, dl.source_line_id
      from document_line dl
      join document d on d.id = dl.document_id
     where d.company_id = ${companyId}
       and d.doc_type = 'GOODS_RECEIPT'
       and d.status = 'POSTED'
       and d.source_document_id = ${invoiceId}
     order by d.posting_date, d.doc_no, dl.line_no`;

  const draw = grirMatcher(own as unknown as MatchableLine[]);
  const arrived = new Map<string, number>();
  for (const r of received) {
    for (const t of draw(r.item_id, Number(r.qty), r.source_line_id).taken) {
      arrived.set(t.lineId, (arrived.get(t.lineId) ?? 0) + t.qty);
    }
  }

  // The order line each bill line was raised from, and where that order line
  // stands now. Null where the bill names no order — a direct bill, which is
  // ordinary and must not be dressed up as a fulfilment.
  const orderLineIds = own.map((l: any) => l.source_line_id).filter(Boolean);
  const orderLines = orderLineIds.length === 0 ? [] : await sql`
    select ol.id as order_line_id, ol.item_id,
           fn_current_document(o.id) as order_id, o.doc_no as order_no,
           v.ordered, v.fulfilled, v.outstanding
      from document_line ol
      join document o on o.id = ol.document_id
      left join v_order_outstanding v
             on v.order_id = fn_current_document(o.id) and v.item_id = ol.item_id
     where ol.id = any(${orderLineIds})
       and o.doc_type = 'PURCHASE_ORDER'`;
  const byOrderLine = new Map(orderLines.map((r: any) => [r.order_line_id, r]));

  const lines = own.map((l: any) => {
    const got = arrived.get(l.id) ?? 0;
    const ol = l.source_line_id ? byOrderLine.get(l.source_line_id) : null;
    return {
      lineId: l.id as string,
      itemId: l.item_id as string,
      itemCode: l.item_code as string,
      tracksSerial: Boolean(l.tracks_serial),
      optionalSerial: l.identity === "OPTIONAL",
      itemName: l.item_name as string,
      uomCode: (l.uom_code ?? null) as string | null,
      billedQty: Number(l.qty),
      receivedQty: round4ish(got),
      remainingQty: round4ish(Number(l.qty) - got),
      unitPrice: Number(l.unit_price),
      orderLineId: (l.source_line_id ?? null) as string | null,
      orderId: (ol?.order_id ?? null) as string | null,
      orderNo: (ol?.order_no ?? null) as string | null,
      orderOrdered: ol ? Number(ol.ordered ?? 0) : null,
      orderFulfilled: ol ? Number(ol.fulfilled ?? 0) : null,
      orderRemaining: ol ? Number(ol.outstanding ?? 0) : null,
    };
  });

  return {
    id: bill.id as string,
    docNo: bill.doc_no as string,
    docDate: String(bill.doc_date),
    partnerId: bill.partner_id as string,
    partnerCode: bill.partner_code as string,
    partnerName: bill.partner_name as string,
    locationId: (bill.location_id ?? null) as string | null,
    lines,
  };
}

/** Four decimal places, the schema's own precision. */
function round4ish(n: number) {
  return Math.round(n * 10000) / 10000;
}

export async function getOpenPurchaseInvoices(companyId: string, limit: number | null = 200) {
  const docs = await sql`
    select d.id, d.doc_no, d.doc_date, d.partner_id, d.location_id
      from document d
      join v_grir_balance g on g.document_id = d.id and g.company_id = d.company_id
     where d.company_id = ${companyId} and d.doc_type = 'PURCHASE_INVOICE' and d.status = 'POSTED'
     order by d.doc_date desc, d.doc_no desc
     ${limit === null ? sql`` : sql`limit ${limit}`}`;
  if (docs.length === 0) return [];

  const ids = docs.map((d: any) => d.id);

  const lines = await sql`
    select dl.id, dl.document_id, dl.item_id, dl.base_qty as qty, dl.net_amount as net,
           -- Per piece, like the quantity: a bill in cartons keeps a carton price.
           dl.unit_price / coalesce(nullif(dl.conversion_factor, 0), 1) as unit_price, i.code as item_code, i.name as item_name,
           -- The order line this bill line was raised from, so a receipt
           -- matched to the bill can say which order line the goods answer.
           -- Without it the receipt names the bill and nothing else, and the
           -- order behind the bill stays at zero received.
           case when o.doc_type = 'PURCHASE_ORDER' then dl.source_line_id end as order_line_id
      from document_line dl
      join item i on i.id = dl.item_id
      left join document_line ol on ol.id = dl.source_line_id
      left join document o on o.id = ol.document_id
     where dl.document_id = any(${ids})
     order by dl.line_no`;

  // Everything already received against these invoices, oldest first, so the
  // same matcher the ledger settles with decides which line each shipment
  // came off — not an assumption that quantities line up in order.
  const received = await sql`
    select d.source_document_id as invoice_id, dl.item_id,
           dl.base_qty as qty, dl.source_line_id
      from document_line dl
      join document d on d.id = dl.document_id
     where d.company_id = ${companyId}
       and d.doc_type = 'GOODS_RECEIPT'
       and d.status = 'POSTED'
       and d.source_document_id = any(${ids})
     order by d.posting_date, d.doc_no, dl.line_no`;

  return docs
    .map((d: any) => {
      const own = lines.filter((l: any) => l.document_id === d.id);
      const draw = grirMatcher(own as unknown as MatchableLine[]);
      const arrived = new Map<string, number>();

      for (const r of received.filter((x: any) => x.invoice_id === d.id)) {
        for (const t of draw(r.item_id, Number(r.qty), r.source_line_id).taken) {
          arrived.set(t.lineId, (arrived.get(t.lineId) ?? 0) + t.qty);
        }
      }

      const open = own
        .map((l: any) => ({
          lineId: l.id,
          itemId: l.item_id,
          itemCode: l.item_code,
          itemName: l.item_name,
          qty: Math.round((Number(l.qty) - (arrived.get(l.id) ?? 0)) * 10000) / 10000,
          unitPrice: Number(l.unit_price),
          orderLineId: (l.order_line_id ?? null) as string | null,
        }))
        .filter((l) => l.qty > 0);

      return { ...d, lines: open };
    })
    // Fully received, even if GR/IR still carries a difference against it.
    .filter((d: any) => d.lines.length > 0);
}

/**
 * Which open bills were raised from which orders.
 *
 * A bill filled from an order names that order's lines, and that link is
 * what makes "receive against the bill and the order closes itself" true —
 * the receipt carries the allocation forward. A bill that merely happens to
 * be for the same supplier and the same item promises nothing of the kind,
 * and a screen that says otherwise is guessing on the reader's behalf.
 *
 * Resolved across versions, since a bill keeps naming the lines of the
 * version of the order it was raised against.
 */
export async function getBillsRaisedFromOrders(companyId: string) {
  const rows = await sql`
    select distinct inv.id as bill_id, fn_current_document(o.id) as order_id
      from document_line il
      join document inv on inv.id = il.document_id
      join document_line ol on ol.id = il.source_line_id
      join document o on o.id = ol.document_id
     where inv.company_id = ${companyId}
       and inv.doc_type = 'PURCHASE_INVOICE'
       and inv.status = 'POSTED'
       and o.doc_type = 'PURCHASE_ORDER'`;
  return rows as unknown as { bill_id: string; order_id: string }[];
}

/**
 * Deliveries no sales invoice has been written against yet — the sales-side
 * mirror of getOpenGoodsReceipts, for when stock left before the bill did.
 * Unlike a goods receipt, a delivery carries no price (it moves stock at
 * cost, not at what the customer is charged), so lines here have no
 * unitPrice — the invoice looks that up the normal way, from item_price.
 *
 * The link runs in whichever direction each path actually wrote it: a
 * delivery composed atomically with its invoice (postSaleWithDelivery) has
 * the invoice's source_document_id point at the delivery, but one fulfilling
 * a "deliver later" invoice (sendGoods) has the delivery's own
 * source_document_id point at the invoice instead — checking only one
 * direction would wrongly offer to re-invoice an already-billed delivery.
 */
export async function getOpenDeliveries(companyId: string, limit: number | null = 200) {
  const docs = limit === null
    ? await sql`
      select d.id, d.doc_no, d.doc_date, d.partner_id, d.location_id,
             src.doc_no as source_no,
             case when src.doc_type = 'SALES_INVOICE' then src.id end as billed_by_id
        from document d
        left join document src on src.id = d.source_document_id
       where d.company_id = ${companyId} and d.doc_type = 'DELIVERY' and d.status = 'POSTED'
         and src.doc_type is distinct from 'FREE_GOODS'
       order by d.doc_date desc, d.doc_no desc`
    : await sql`
      select d.id, d.doc_no, d.doc_date, d.partner_id, d.location_id,
             -- The order this delivery was raised from, so an invoice made
             -- from it can show which of our orders it belongs to rather
             -- than making someone go and look it up.
             src.doc_no as source_no,
             case when src.doc_type = 'SALES_INVOICE' then src.id end as billed_by_id
        from document d
        left join document src on src.id = d.source_document_id
       where d.company_id = ${companyId} and d.doc_type = 'DELIVERY' and d.status = 'POSTED'
         and src.doc_type is distinct from 'FREE_GOODS'
       order by d.doc_date desc, d.doc_no desc
       limit ${limit}`;
  if (docs.length === 0) return [];

  const ids = docs.map((d: any) => d.id);

  const lines = await sql`
    select dl.id, dl.document_id, dl.item_id, dl.base_qty as qty, dl.net_amount as net,
           -- Free of charge, and therefore not billable. Without this the
           -- giveaway was offered for invoicing like any other line, at
           -- whatever the price list said, while its cost had already gone
           -- to the expense account its reason resolves to — revenue with
           -- no cost against it, for goods nobody agreed to pay for.
           dl.foc_reason_id,
           i.code as item_code, i.name as item_name,
           -- What the sales order agreed for these goods, where the delivery
           -- came out of one. A delivery moves stock at cost and carries no
           -- selling price of its own, so without this the invoice falls back
           -- to the price list — and an order agreed at 1,200 bills at
           -- whatever the list happens to say today. What was agreed is what
           -- is billed.
           ol.unit_price as order_price,
           -- That price is per unit the order was typed in. The unit comes
           -- along, or a carton price is charged for every piece.
           pk.uom_id as order_uom_id, coalesce(nullif(ol.conversion_factor, 0), 1) as order_factor,
           ord.id as order_id, ord.doc_no as order_no
      from document_line dl
      join item i on i.id = dl.item_id
      left join document_line ol on ol.id = dl.source_line_id
      left join v_item_pack pk on pk.item_id = ol.item_id and pk.uom_id = ol.entered_uom_id
                              and pk.factor = ol.conversion_factor
      left join document ord on ord.id = ol.document_id
                            and ord.doc_type = 'SALES_ORDER'
     where dl.document_id = any(${ids})
     order by dl.line_no`;

  // Invoices raised from a delivery, and invoices a delivery was raised for:
  // both directions bill it, and checking only one would offer to invoice
  // goods already billed.
  const billed = await sql`
    select d.source_document_id as delivery_id, dl.item_id,
           dl.base_qty as qty, dl.source_line_id
      from document_line dl
      join document d on d.id = dl.document_id
     where d.company_id = ${companyId}
       and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED'
       and d.source_document_id = any(${ids})
     order by d.posting_date, d.doc_no, dl.line_no`;

  const share = await sharedSourceLines(
    companyId, "DELIVERY", docs.map((d: any) => d.billed_by_id));

  // What each already counts for against its customer's credit limit, so a bill
  // for it is not counted on top.
  const exposed = new Map((await sql`
    select document_id, value::float as value from v_unbilled_delivery where document_id = any(${ids})`)
    .map((r) => [r.document_id as string, r.value as number]));

  // The phones on each delivery line that no invoice has billed yet, so the
  // invoice can say which ones it bills and each is costed at what it cost.
  const unbilledUnits = await sql`
    select sm.document_line_id as line_id, s.serial_no
      from v_delivery_cost_unclaimed v
      join stock_serial_issue si on si.consumption_id = v.consumption_id
      join stock_serial s on s.id = si.serial_id
      join stock_movement sm on sm.id = v.stock_movement_id
     where v.company_id = ${companyId} and v.document_id = any(${ids})
     order by si.created_at, s.serial_no`;

  return docs
    .map((d: any) => {
      const own = lines.filter((l: any) => l.document_id === d.id);
      const draw = grirMatcher(own as unknown as MatchableLine[]);
      const gone = new Map<string, number>();

      for (const b of billed.filter((x: any) => x.delivery_id === d.id)) {
        for (const t of draw(b.item_id, Number(b.qty), b.source_line_id).taken) {
          gone.set(t.lineId, (gone.get(t.lineId) ?? 0) + t.qty);
        }
      }
      for (const b of share.get(d.id) ?? []) {
        for (const t of draw(b.itemId, b.qty, null).taken) {
          gone.set(t.lineId, (gone.get(t.lineId) ?? 0) + t.qty);
        }
      }

      const open = own
        .map((l: any) => ({
          lineId: l.id,
          itemId: l.item_id,
          itemCode: l.item_code,
          itemName: l.item_name,
          // In the order's unit where what is left makes whole packs of it,
          // so the agreed price is billed exactly; otherwise in pieces.
          ...inOrderUnit(Math.round((Number(l.qty) - (gone.get(l.id) ?? 0)) * 10000) / 10000,
            l.foc_reason_id ? null : l.order_uom_id, Number(l.order_factor),
            l.foc_reason_id ? 0 : (l.order_price === null ? null : Number(l.order_price))),
          // Free of charge, and billed as such: the line goes on the
          // invoice at nothing, so the customer's paperwork shows what
          // they were given rather than quietly omitting it. Before this
          // the reason was not even selected, so the giveaway was offered
          // at the price list like any other line.
          focReasonId: (l.foc_reason_id ?? null) as string | null,
          orderId: (l.order_id as string) ?? null,
          orderNo: (l.order_no as string) ?? null,
          serials: unbilledUnits.filter((u: any) => u.line_id === l.id).map((u: any) => u.serial_no as string),
        }))
        .filter((l) => l.qty > 0);

      return { ...d, exposed: exposed.get(d.id) ?? 0, lines: open };
    })
    // Fully billed — including a delivery raised to fulfil an invoice that
    // covered everything on it.
    .filter((d: any) => d.lines.length > 0);
}

export async function getDocument(id: string) {
  const [doc] = await sql`
    select d.*, p.code as partner_code,
           -- Goods given to an event or as a donation have a name and no partner.
           coalesce(p.name, case when d.doc_type in ('FREE_GOODS', 'DELIVERY') then d.recipient end) as partner_name,
           (select pc.name from payment_channel pc where pc.id = d.payment_channel_id) as payment_channel_name,
           (select c.name from business_partner c where c.id = d.courier_id) as courier_name,
           (select r.name from driver r where r.id = d.driver_id) as driver_name,
           -- Which column of the price list filled this document, as it was
           -- named on the day. Read from the level rather than stored as
           -- text: a renamed level should read by its current name, since it
           -- is the same column of the same list.
           (select pl.name from price_level pl where pl.id = d.price_level_id) as price_level_name,
           -- Where to send it. The printed document is the one place these
           -- are read, so they travel with the document rather than needing
           -- a second query from the print view.
           coalesce(d.ship_to, p.address) as partner_address, case when d.ship_to is null then p.township end as partner_township,
           p.phone as partner_phone,
           fr.code as why_code, fa.code || ' ' || fa.name as why_account, src.doc_type as source_doc_type,
           l.code as location_code, l.name as location_name,
           (select tl.name from location tl where tl.id = d.to_location_id) as to_location_name,
           src.doc_no as source_doc_no, src.id as source_id,
           je.entry_no,
           sm.name as salesman_name, sm.code as salesman_code
      from document d
      left join business_partner p  on p.id = d.partner_id
      left join location         l  on l.id = d.location_id
      left join document        src on src.id = d.source_document_id
      left join journal_entry   je  on je.id = d.journal_entry_id
      left join salesman        sm  on sm.id = d.salesman_id
      left join foc_reason      fr  on fr.id = coalesce(d.foc_reason_id, case when src.doc_type = 'FREE_GOODS' then src.foc_reason_id end)
      left join account         fa  on fa.id = fr.account_id
     where d.id = ${id}`;
  return doc ?? null;
}

/**
 * The units a goods receipt refused (docs/06 D-P7): its lines that went to
 * quarantine, each with why, what the supplier is to do, and the IMEIs it
 * received. The IMEIs are read from the receipt's own RECEIVED events, so a
 * unit that has since moved is still named as the one that arrived broken;
 * `still_held` says which are in quarantine now, waiting to go back.
 */
export async function rejectedOnReceipt(receiptId: string) {
  // Two kinds of row (D-P7): units refused at the door, each a receipt line of
  // its own received straight into quarantine (source REFUSED); and units
  // that passed the door and were found faulty later (0224, source FOUND),
  // written beside the line they came in on and moved to the bin since.
  const rows = await sql`
    select 'REFUSED' as source, dl.id as line_id, dl.item_id, i.code as item_code, i.name as item_name, i.identity as item_identity,
           dl.base_qty::float as qty, dl.entered_qty::float as entered_qty, dl.entered_uom_id as uom_id,
           u.code as uom_code, dl.unit_price::float as unit_cost,
           (dl.unit_price / coalesce(nullif(dl.conversion_factor, 0), 1))::float as piece_cost, dl.location_id,
           dl.reject_reason, dl.reject_outcome, dl.source_line_id, dl.line_no,
           coalesce((select sum(r.base_qty) from document_line r
                       join document rd on rd.id = r.document_id
                      where r.source_line_id = dl.id and rd.doc_type = 'PURCHASE_RETURN'
                        and rd.status = 'POSTED' and rd.reverses_document_id is null), 0)::float as returned,
           coalesce((select -sum(w.base_qty) from document_line w
                       join document wd on wd.id = w.document_id
                      where w.source_line_id = dl.id and wd.doc_type = 'STOCK_ADJUSTMENT'
                        and wd.status = 'POSTED' and wd.reverses_document_id is null), 0)::float as written_off,
           coalesce((
             select json_agg(json_build_object('imei', s.serial_no,
                      'stillHeld', exists (select 1 from v_stock_serial v
                                            where v.serial_id = s.id and v.status = 'IN_STOCK'
                                              and v.location_id = dl.location_id),
                      'writtenOff', exists (select 1 from v_stock_serial v
                                             where v.serial_id = s.id and v.status = 'WRITTEN_OFF'))
                    order by s.serial_no)
               from stock_serial_event e
               join stock_serial s on s.id = e.serial_id
               join stock_lot l on l.id = e.lot_id
               join stock_movement sm on sm.id = l.stock_movement_id
              where e.document_id = dl.document_id and e.event = 'RECEIVED'
                and sm.document_line_id = dl.id), '[]'::json) as units
      from document_line dl
      join item i on i.id = dl.item_id
      left join uom u on u.id = dl.entered_uom_id
     where dl.document_id = ${receiptId} and dl.reject_reason is not null

    union all

    select 'FOUND', dl.id, dl.item_id, i.code, i.name, i.identity,
           sum(fr.qty)::float, sum(fr.qty)::float, i.base_uom_id,
           bu.code, (dl.unit_price / coalesce(nullif(dl.conversion_factor, 0), 1))::float,
           (dl.unit_price / coalesce(nullif(dl.conversion_factor, 0), 1))::float, fr.bin_location_id,
           fr.reason, fr.outcome, dl.source_line_id, dl.line_no,
           -- No units named: what is no longer in the bin has gone back,
           -- less what a write-off (0225) took out of it.
           case when bool_and(fr.serial_id is null)
                then greatest(sum(fr.qty) - fn_qty_on_hand(dl.company_id, dl.item_id, fr.bin_location_id)
                              - coalesce((select -sum(w.base_qty) from document_line w
                       join document wd on wd.id = w.document_id
                      where w.source_line_id = dl.id and w.location_id = fr.bin_location_id
                        and wd.doc_type = 'STOCK_ADJUSTMENT' and wd.status = 'POSTED'
                        and wd.reverses_document_id is null), 0), 0)
                else 0 end::float,
           coalesce((select -sum(w.base_qty) from document_line w
                       join document wd on wd.id = w.document_id
                      where w.source_line_id = dl.id and w.location_id = fr.bin_location_id
                        and wd.doc_type = 'STOCK_ADJUSTMENT' and wd.status = 'POSTED'
                        and wd.reverses_document_id is null), 0)::float,
           coalesce(json_agg(json_build_object('imei', s.serial_no,
                      'stillHeld', exists (select 1 from v_stock_serial v
                                            where v.serial_id = s.id and v.status = 'IN_STOCK'
                                              and v.location_id = fr.bin_location_id),
                      'writtenOff', exists (select 1 from v_stock_serial v
                                             where v.serial_id = s.id and v.status = 'WRITTEN_OFF'))
                    order by s.serial_no) filter (where s.id is not null), '[]'::json)
      from fault_report fr
      join document_line dl on dl.id = fr.receipt_line_id
      join item i on i.id = dl.item_id
      left join uom bu on bu.id = i.base_uom_id
      left join stock_serial s on s.id = fr.serial_id
     where dl.document_id = ${receiptId}
     group by dl.id, i.id, bu.code, fr.bin_location_id, fr.reason, fr.outcome
     order by line_no, source desc`;

  // Counted goods sent back against the bill name no receipt line, so what has
  // gone back is read from the bill's returns out of the bin, else the same bad
  // box is offered for return again while another waits beside it (2026-12-26).
  const counted = rows.filter((r) => (r.units as unknown[]).length === 0);
  if (counted.length === 0) return rows;
  // shortcut: a bill covering several receipts is left out (its returns do not
  // say whose box went back); name the receipt line on the return if that comes up.
  const back = await sql`
    select l.item_id, l.location_id, sum(l.base_qty)::float as qty
      from document d
      join document_line l on l.document_id = d.id and l.source_line_id is null
     where d.doc_type = 'PURCHASE_RETURN' and d.status = 'POSTED' and d.reverses_document_id is null
       and d.source_document_id in (
         select b.id from document b
          where b.doc_type = 'PURCHASE_INVOICE' and b.status = 'POSTED'
            and (fn_current_document(b.source_document_id) = fn_current_document(${receiptId})
              or b.id = fn_current_document((select source_document_id from document where id = ${receiptId})))
            and not exists (select 1 from document_line bl join document_line gl on gl.id = bl.source_line_id
                              join document g on g.id = gl.document_id and g.doc_type = 'GOODS_RECEIPT'
                             where bl.document_id = b.id and g.id <> ${receiptId})
         union select ${receiptId}::uuid)
     group by l.item_id, l.location_id`;
  for (const b of back) {
    let left = Number(b.qty);
    const mine = counted.filter((r) => r.item_id === b.item_id && r.location_id === b.location_id)
      .sort((x, y) => Number(y.reject_outcome === "CREDIT") - Number(x.reject_outcome === "CREDIT"));
    for (const r of mine) {
      const named = r.source === "REFUSED" ? Number(r.returned) : 0; // those naming the line are counted above
      const take = Math.min(left, Math.max(0, Number(r.qty) - Number(r.written_off) - named));
      left -= take;
      r.returned = Math.max(Number(r.returned), named + take);
    }
  }
  return rows;
}

/** A document's lines. A delivery or dispatch keeps its count in pieces; it reads in the unit its invoice sold: 60 PCS is 2 PKT. */
export async function getDocumentLines(id: string) {
  return sql`
    select dl.*, i.code as item_code, i.name as item_name, i.identity as item_identity,
           coalesce(sold.qty, dl.entered_qty) as entered_qty, coalesce(sold.factor, dl.conversion_factor) as conversion_factor,
           dl.unit_price * coalesce(sold.factor, 1) as unit_price,
           coalesce(sold.uom, u.code) as uom_code, (select bu.code from uom bu where bu.id = i.base_uom_id) as base_uom_code, f.name as foc_reason, b.name as brand_name, pr.name as promotion_name
      from document_line dl
      left join item i on i.id = dl.item_id
      left join item p on p.id = i.parent_item_id
      left join brand b on b.id = coalesce(p.brand_id, i.brand_id)
      left join uom  u on u.id = dl.entered_uom_id
      left join foc_reason f on f.id = dl.foc_reason_id
      left join promotion pr on pr.id = dl.promotion_id
      left join lateral (
        select dl.base_qty / s.conversion_factor as qty, s.conversion_factor as factor, su.code as uom
          from document_line s join document sd on sd.id = s.document_id and sd.doc_type in ('SALES_INVOICE', 'FREE_GOODS')
          join uom su on su.id = s.entered_uom_id join document own on own.id = dl.document_id
         where s.id = dl.source_line_id and s.item_id = dl.item_id and own.doc_type in ('DELIVERY', 'STOCK_TRANSFER')
           and dl.conversion_factor = 1 and s.conversion_factor > 1 and mod(dl.base_qty, s.conversion_factor) = 0) sold on true
     where dl.document_id = ${id}
     order by dl.line_no`;
}

/**
 * Which batches a document moved, for items that keep lots.
 *
 * Goods arriving carry their batch on the movement itself — one receipt line
 * is one batch, because that is what a receipt is. Goods leaving may draw
 * several, so the batch is read back through the layers consumed rather than
 * stored a second time on the issue: the consumption rows already say which
 * lot each unit came out of, and duplicating that onto the movement would
 * create a second version of a fact that can drift from the first.
 *
 * Empty for a document that touched no tracked item, which is most of them.
 */
export async function getDocumentBatches(documentId: string) {
  // A sale whose goods left with it moved them on the delivery it made: those are the invoice's batches too.
  const docs = sql`select id from document where id = ${documentId} or (lifecycle_owner_id = ${documentId} and doc_type = 'DELIVERY')`;
  return sql`
    -- Goods in: the batch is on the movement.
    select m.item_id, m.batch_no,
           to_char(m.expiry_date, 'YYYY-MM-DD') as expiry_date,
           sum(m.qty)                            as qty
      from stock_movement m
      join item i on i.id = m.item_id
     where m.document_id in (${docs}) and i.tracks_batch
       and m.qty > 0 and m.batch_no is not null
     group by m.item_id, m.batch_no, m.expiry_date

    union all

    -- Goods out: the batches are whichever layers were drawn.
    select m.item_id, l.batch_no,
           to_char(l.expiry_date, 'YYYY-MM-DD') as expiry_date,
           -sum(c.qty)                           as qty
      from stock_movement m
      join stock_lot_consumption c on c.stock_movement_id = m.id
      join stock_lot l on l.id = c.lot_id
      join item i on i.id = m.item_id
     where m.document_id in (${docs}) and i.tracks_batch
       and l.batch_no is not null
     group by m.item_id, l.batch_no, l.expiry_date

     order by 2`;
}

export async function getJournalForDocument(journalEntryId: string | null) {
  if (!journalEntryId) return [];
  return sql`
    select line_no, account_code, account_name, account_type,
           debit, credit, currency, memo, amount::float as fc_amount, exchange_rate::float as fc_rate
      from v_journal_line
     where journal_entry_id = ${journalEntryId}
     order by line_no`;
}

/**
 * A voucher's lines as the correction editor needs them: the account id, not
 * just its code.
 *
 * v_journal_line carries the code and the name because that is what a reader
 * wants; a correction has to repost, and reposting needs the id. Signed the
 * way the engine takes them — positive debit, negative credit — so what comes
 * out of here goes straight back in.
 */
export async function getVoucherLines(journalEntryId: string | null) {
  if (!journalEntryId) return [];
  return sql`
    select jl.account_id, a.code as account_code, a.name as account_name,
           jl.base_amount as amount, jl.memo, jl.partner_id
      from journal_line jl
      join account a on a.id = jl.account_id
     where jl.journal_entry_id = ${journalEntryId}
     order by jl.line_no`;
}

/**
 * A voucher to start a new one from: its lines, narration and kind. Payroll
 * and other HR vouchers are not copied — they are made in HR, and their lines
 * are pay. Where it goes: a cash or bank voucher by its direction, from the
 * sign of its money line.
 */
export async function voucherToCopy(companyId: string, docId: string) {
  const [d] = await sql`
    select d.id, d.doc_type, d.memo, d.location_id, d.journal_entry_id, fn_hr_restricted(d.id) as hr
      from document d
     where d.id = ${docId} and d.company_id = ${companyId}
       and d.doc_type in ('CASH_VOUCHER', 'BANK_VOUCHER', 'JOURNAL_VOUCHER')`;
  if (!d || d.hr) return null;
  const lines = (await sql`
    select jl.account_id, jl.base_amount::float8 as amount, jl.memo, jl.partner_id, a.is_cash_account, a.is_bank_account
      from journal_line jl join account a on a.id = jl.account_id
     where jl.journal_entry_id = ${d.journal_entry_id}
     order by jl.line_no`) as unknown as { account_id: string; amount: number; memo: string | null; partner_id: string | null; is_cash_account: boolean; is_bank_account: boolean }[];
  const kind = d.doc_type === "CASH_VOUCHER" ? "cash" : d.doc_type === "BANK_VOUCHER" ? "bank" : "journal";
  const money = kind === "journal" ? undefined
    : lines.find((l) => (kind === "cash" ? l.is_cash_account && !l.is_bank_account : l.is_bank_account));
  return {
    kind: kind as "cash" | "bank" | "journal",
    direction: money ? (money.amount > 0 ? "in" : "out") as "in" | "out" : undefined,
    initial: {
      memo: (d.memo as string | null) ?? "",
      locationId: (d.location_id as string | null) ?? undefined,
      moneyId: money?.account_id,
      lines: lines.filter((l) => l !== money).map((l) => ({ accountId: l.account_id, amount: l.amount, memo: l.memo ?? "", ...(l.partner_id ? { partnerId: l.partner_id } : {}) })),
    },
  };
}

/**
 * A voucher started from Other receivables or Other payables (0290): a line
 * on that account, for the person if one was chosen; a journal (no cash) also
 * gets a blank line for the other side.
 */
export function otherVoucherStart(other: string | undefined, person: string | undefined, nonTrade: { receivable: string | null; payable: string | null }, journal = false): VoucherCopy | undefined {
  const accountId = other === "receivable" ? nonTrade.receivable : other === "payable" ? nonTrade.payable : null;
  if (!accountId) return undefined;
  const line = { accountId, amount: 0, memo: "", ...(person ? { partnerId: person } : {}) };
  return { memo: "", lines: journal ? [line, { accountId: "", amount: 0, memo: "" }] : [line] } as VoucherCopy;
}
export type VoucherCopy = NonNullable<Awaited<ReturnType<typeof voucherToCopy>>>["initial"];

/** A bank statement line the books have never seen, as a voucher to post (2026-12-13). */
export async function statementLineToVoucher(companyId: string, lineId: string) {
  const [l] = await sql`
    select l.id, l.txn_date::text as date, l.description, l.reference, l.amount::float8 as amount, s.account_id
      from bank_statement_line l join bank_statement s on s.id = l.statement_id
     where l.id = ${lineId} and s.company_id = ${companyId} and s.status = 'OPEN' and l.status = 'UNMATCHED'`;
  if (!l) return null;
  return {
    lineId: l.id as string, date: l.date as string, reference: (l.reference as string | null) ?? "",
    direction: (Number(l.amount) < 0 ? "out" : "in") as "in" | "out",
    initial: {
      memo: (l.description as string | null) ?? "",
      locationId: undefined as string | undefined,
      moneyId: l.account_id as string,
      lines: [{ accountId: "", amount: Math.abs(Number(l.amount)), memo: "" }],
    },
  };
}

/**
 * What a receipt or payment correction needs to show.
 *
 * Not simply the open invoices. The invoice this document already pays reads
 * as owing nothing — this document is what settles it — so the entry form's
 * "outstanding <> 0" would hide the very row somebody opened the screen to
 * change. The list is therefore every open invoice for the partner PLUS
 * whatever this document allocates to, however settled that looks now.
 *
 * And `available` is what each invoice would owe if this document did not
 * exist, which is the figure a correction is working against. Showing today's
 * outstanding instead would tell somebody an invoice is fully paid at the
 * moment they are trying to move the payment off it.
 */
export async function getSettlementForCorrection(documentId: string) {
  const [doc] = await sql`
    select d.id, d.company_id, d.doc_no, d.doc_type, d.version, d.partner_id,
           d.memo, d.reference, d.location_id, d.source_document_id,
           to_char(d.doc_date, 'YYYY-MM-DD') as doc_date,
           p.name as partner_name
      from document d
      left join business_partner p on p.id = d.partner_id
     where d.id = ${documentId}`;
  if (!doc) return null;

  const invoiceType = doc.doc_type === "SUPPLIER_PAYMENT"
    ? "PURCHASE_INVOICE" : "SALES_INVOICE";

  const invoices = await sql`
    select vi.document_id, d.doc_no,
           to_char(vi.due_date, 'YYYY-MM-DD') as due_date,
           vi.gross_total, vi.outstanding,
           coalesce(mine.amt, 0) as allocated_here,
           (vi.outstanding + coalesce(mine.amt, 0)) as available
      from v_invoice_status vi
      join document d on d.id = vi.document_id
      left join (
        select invoice_id, sum(amount) as amt
          from payment_allocation
         where payment_id = ${documentId}
         group by invoice_id
      ) mine on mine.invoice_id = vi.document_id
     where vi.company_id = ${doc.company_id}
       and vi.doc_type = ${invoiceType}
       and vi.partner_id = ${doc.partner_id}
       and (vi.outstanding <> 0 or mine.amt is not null)
     order by vi.due_date nulls last, d.doc_no`;

  const [cashAccounts, money] = await Promise.all([sql`
    select id, code, name from account
     where company_id = ${doc.company_id} and is_cash_account and is_active
     order by code`, settlementMoneySide(documentId)]);

  // Paid by a hundi agent (0282): corrected through the same agent, nothing else offered.
  if (money?.agentId) {
    return { doc, invoices, cashAccountId: money.accountId,
      cashAccounts: [{ id: money.accountId, code: "Hundi", name: `paid by ${money.agentName}` }] };
  }
  return { doc, invoices, cashAccounts, cashAccountId: money?.accountId ?? null };
}

/**
 * The money side of a receipt or payment: the cash or bank account it went
 * through, or for one a hundi agent paid (0282), Hundi Advance and the agent.
 */
export async function settlementMoneySide(documentId: string) {
  const [m] = await sql`
    select jl.account_id, jl.partner_id, bp.name as agent_name, s.role
      from document d
      join journal_line jl on jl.journal_entry_id = d.journal_entry_id
      join account a on a.id = jl.account_id
      left join system_account s on s.account_id = a.id and s.company_id = d.company_id
                                and s.role in ('HUNDI_ADVANCE', 'HUNDI_PAYABLE')
      left join business_partner bp on bp.id = jl.partner_id
     where d.id = ${documentId} and (a.is_cash_account or s.role is not null)
     order by s.role is null, jl.line_no
     limit 1`;
  if (!m) return null;
  // Tax the customer kept back (0292), carried into a correction.
  const [w] = await sql`
    select sum(jl.base_amount)::float as withheld, max(jl.memo) as memo
      from document d join journal_line jl on jl.journal_entry_id = d.journal_entry_id
      join system_account s on s.account_id = jl.account_id and s.company_id = d.company_id and s.role = 'WHT_RECEIVABLE'
     where d.id = ${documentId}`;
  const wht = { withheld: Number(w?.withheld ?? 0), withheldReference: (w?.memo as string | null)?.replace(/^WHT certificate /, "").replace(/^Tax withheld$/, "") || null };
  if (!m.role) return { accountId: m.account_id as string, agentId: null, agentName: null, ...wht };
  const [adv] = await sql`select s.account_id from system_account s join document d on d.company_id = s.company_id
                           where d.id = ${documentId} and s.role = 'HUNDI_ADVANCE'`;
  return { accountId: adv.account_id as string, agentId: m.partner_id as string, agentName: m.agent_name as string, ...wht };
}

export async function getDownstream(documentId: string) {
  return sql`
    select id, doc_type, doc_no, posting_date, status, gross_total
      from document
     where source_document_id in (${versionsOf(documentId)})
     order by posting_date`;
}

/** What's still unpaid on an invoice — 0 for anything that isn't one. */
export async function getDocumentOutstanding(documentId: string): Promise<number> {
  const [row] = await sql`select outstanding from v_open_item where document_id = ${documentId}`;
  return row ? Number(row.outstanding) : 0;
}

/**
 * Every version of the document this id belongs to, as a subquery.
 *
 * A correction keeps the number and posts the next version, so "raised
 * against this order" has to mean "raised against any version of it" — a
 * receipt that named v1 still answers the order after it becomes v2, and the
 * link it recorded is deliberately never rewritten.
 *
 * Written as a family of ids rather than as `fn_current_document(...) =
 * fn_current_document(...)`, which says the same thing and cannot use an
 * index: wrapping the column in a function makes every such lookup a
 * sequential scan of `document`. This form reads (company, doc_no) through
 * the unique index and then `source_document_id` through its own.
 */
function versionsOf(documentId: string) {
  return sql`
    select v.id from document v
      join document self on self.id = ${documentId}
     where v.company_id = self.company_id and v.doc_no = self.doc_no`;
}

/**
 * Every document in this one's own chain — the real documents behind a
 * diagram like PO → GR → PI → Payment, so the detail page can link each
 * stage to whatever actually exists instead of just labelling the stage
 * names. Two separate walks, not one connected-component search: a
 * shared ancestor can have more than one
 * child — a purchase order with two receipts, say. Expanding outward from
 * that ancestor would surface a *sibling's* invoice as if it belonged to
 * the receipt actually being viewed. Walking down only from the document
 * itself, never through an ancestor found along the way, rules that out.
 */
export async function getChainDocuments(documentId: string) {
  type Row = { id: string; doc_type: string; doc_no: string; source_document_id: string | null };
  const seen = new Map<string, Row>();

  const [self] = (await sql`
    select id, doc_type, doc_no, source_document_id from document where id = ${documentId}`) as Row[];
  if (!self) return [];
  seen.set(self.id, self);

  /* Three ways one document answers another, the same three the related
     documents panel reads: the document's own source, a line raised from
     another document's line (a receipt against a bill, a bill raised from an
     order), and a fulfilment_link written when a receipt or delivery is
     linked to its order afterwards. Walking only the first left a receipt
     linked later with no order on its flow, and the order with no receipt. */
  let up = [self.id];
  for (let hop = 0; hop < 3 && up.length > 0; hop++) {
    const rows = (await sql`
      select id, doc_type, doc_no, source_document_id from document
       where id in (
         select fn_current_document(x.pid) from (
           select c.source_document_id as pid from document c
            where c.id = any(${up}::uuid[]) and c.source_document_id is not null
           union
           select pl.document_id from document_line cl
             join document_line pl on pl.id = cl.source_line_id
            where cl.document_id = any(${up}::uuid[])
           union
           select ol.document_id from fulfilment_link fl
             join document_line fdl on fdl.id = fl.fulfilment_line_id
             join document_line ol on ol.id = fl.order_line_id
            where fdl.document_id = any(${up}::uuid[])) x)`) as Row[];
    up = [];
    for (const r of rows) if (!seen.has(r.id)) { seen.set(r.id, r); up.push(r.id); }
  }

  let frontier = [self.id];
  for (let hop = 0; hop < 3 && frontier.length > 0; hop++) {
    const rows = (await sql`
      with mine as (
        select v.id from document v
          join document self on self.company_id = v.company_id and self.doc_no = v.doc_no
         where self.id = any(${frontier}::uuid[]))
      select id, doc_type, doc_no, source_document_id
        from document
       where superseded_by_document_id is null
         and id in (
           select c.id from document c where c.source_document_id in (select id from mine)
           union
           select cl.document_id from document_line cl
             join document_line pl on pl.id = cl.source_line_id
            where pl.document_id in (select id from mine)
           union
           select fdl.document_id from fulfilment_link fl
             join document_line ol on ol.id = fl.order_line_id
             join document_line fdl on fdl.id = fl.fulfilment_line_id
            where ol.document_id in (select id from mine))`) as Row[];
    const next: string[] = [];
    for (const r of rows) {
      if (!seen.has(r.id)) {
        seen.set(r.id, r);
        next.push(r.id);
      }
    }
    frontier = next;
  }

  return [...seen.values()];
}

export type RelatedDoc = {
  id: string;
  docType: string;
  docNo: string;
  docDate: string;
  status: string;
  amount: number;
  /** Units on that document. A delivery against an order is read as "6
   *  units" long before anyone reads its value, so the quantity is the more
   *  useful figure on a link between two stock documents. */
  qty: number;
  /** How it is related, in the words the screen shows. */
  note?: string | null;
};
export type RelatedDocuments = {
  /** What this document came from. */
  source: { label: string; docs: RelatedDoc[] }[];
  /** What was raised from it, or settled against it. */
  downstream: { label: string; docs: RelatedDoc[] }[];
};

const REL_LABEL: Record<string, string> = {
  SALES_ORDER: "Sales order",
  DELIVERY: "Delivery",
  SALES_INVOICE: "Sales invoice",
  CUSTOMER_RECEIPT: "Receive payment",
  CUSTOMER_REFUND: "Customer refund",
  SUPPLIER_REFUND: "Supplier refund",
  FREE_GOODS: "Goods given free",
  SALES_RETURN: "Customer return",
  PURCHASE_ORDER: "Purchase order",
  GOODS_RECEIPT: "Goods receipt",
  PURCHASE_INVOICE: "Purchase invoice",
  SUPPLIER_PAYMENT: "Supplier payment",
  PURCHASE_RETURN: "Purchase return",
};

/**
 * What this document is actually linked to, in both directions.
 *
 * Distinct from the workflow pipeline above it, which draws the shape a sale
 * or a purchase usually takes. This states only what exists: a heading with
 * nothing under it says "None", because a document raised without an order is
 * an ordinary thing here and must not read as an incomplete one. A missing
 * link is not an error unless some particular operation needs it.
 *
 * Two kinds of link, deliberately kept apart. `source_document_id` is the
 * document this was raised from; `payment_allocation` is money settled
 * against an invoice, which is not a parent-child relationship at all — a
 * payment is not "made from" an invoice, it is applied to one, and several
 * payments can be applied to the same bill.
 */
export async function getRelatedDocuments(documentId: string): Promise<RelatedDocuments> {
  const [doc] = await sql`
    select id, company_id, doc_type, source_document_id, to_deliver
      from document where id = ${documentId}`;
  if (!doc) return { source: [], downstream: [] };

  const shape = (rows: readonly unknown[]): RelatedDoc[] =>
    ([...rows] as {
      id: string; doc_type: string; doc_no: string; doc_date: string;
      status: string; gross_total: string; qty?: string; note?: string;
    }[]).map((r) => ({
      id: r.id, docType: r.doc_type, docNo: r.doc_no, docDate: String(r.doc_date),
      status: r.status, amount: Number(r.gross_total), qty: Number(r.qty ?? 0),
      note: r.note ?? null,
    }));


  // Resolved to the version that stands, both ways. The stored link still
  // names the version it was raised against — that record is never rewritten
  // — but a panel headed "what this is linked to" that offers a cancelled
  // document reads as a broken link rather than as history. History is
  // reached from the version trail on the document itself.
  const parent = doc.source_document_id
    ? shape(await sql`
        -- The document this was raised from, and the one that was raised
        -- from — an invoice billing a delivery that answered an order is
        -- linked to that order, one hop further up. Saying "Sales order:
        -- None" beside a chain strip naming the order was the panel
        -- contradicting the rest of the page about the same fact.
        with lineage as (
          select fn_current_document(${doc.source_document_id}) as id
          union
          select fn_current_document(p.source_document_id)
            from document p
           where p.id = fn_current_document(${doc.source_document_id})
             and p.source_document_id is not null
        )
        select d.id, d.doc_type, d.doc_no, to_char(d.doc_date,'YYYY-MM-DD') as doc_date,
               d.status, d.gross_total,
               coalesce((select sum(dl.base_qty) from document_line dl
                          where dl.document_id = d.id), 0) as qty
          from lineage l join document d on d.id = l.id
         order by d.posting_date, d.doc_no`)
    : [];

  /**
   * What was built on this one.
   *
   * An order is answered three ways, and this panel used to see only the
   * first: a receipt raised straight from the order, a receipt whose lines
   * name the order's lines, and a receipt linked to it afterwards. The other
   * two are how goods reach an order that was billed first — the receipt is
   * raised against the bill, and the order is reached through the lines — so
   * a page could say "30 of 50 received" in its own heading and "Goods
   * receipt: None" a few inches below, about the same thirty cartons. Two
   * queries answering the same question differently, which reads as the page
   * being broken rather than as a link being missing.
   *
   * The same three routes v_order_outstanding counts, so the panel and the
   * figure above it now agree by construction rather than by coincidence.
   */
  const isOrder = doc.doc_type === "SALES_ORDER" || doc.doc_type === "PURCHASE_ORDER";

  /**
   * The orders this document answers, looked at from the other end.
   *
   * A receipt raised from a bill names the bill, and the order it fulfils is
   * reached another way entirely — so the panel said "Purchase order: None"
   * on a receipt that had just fulfilled twenty units of one. A bill whose
   * lines were raised from an order has the same blind spot: the document
   * carries no link, only its lines do.
   *
   * Both routes are asked, and both are verified links rather than
   * resemblances — a line naming an order line, or a fulfilment_link written
   * when the goods were allocated. Nothing here matches on supplier and item.
   *
   * Deduplicated by document. A receipt line can be reached through its own
   * source line and through a fulfilment_link at the same time, and finding a
   * document twice does not make it two documents. Quantities are not summed
   * here at all: this answers "what is this joined to", and how much of it
   * was allocated is a different question with a different answer.
   */
  const answeredOrders = isOrder ? [] : shape(await sql`
    select d.id, d.doc_type, d.doc_no, to_char(d.doc_date,'YYYY-MM-DD') as doc_date,
           d.status, d.gross_total,
           coalesce((select sum(dl.base_qty) from document_line dl
                      where dl.document_id = d.id), 0) as qty
      from document d
     where d.company_id = ${doc.company_id}
       and d.doc_type in ('PURCHASE_ORDER', 'SALES_ORDER')
       and d.id in (
         select fn_current_document(ol.document_id)
           from document_line dl
           join document_line ol on ol.id = dl.source_line_id
           join document o on o.id = ol.document_id
          where dl.document_id = ${documentId}
            and o.doc_type in ('PURCHASE_ORDER', 'SALES_ORDER')
         union
         select fn_current_document(ol.document_id)
           from fulfilment_link fl
           join document_line fdl on fdl.id = fl.fulfilment_line_id
           join document_line ol on ol.id = fl.order_line_id
          where fdl.document_id = ${documentId}
       )
     order by d.doc_date, d.doc_no`);

  /** One document, however many relationships led to it. */
  const merge = (...groups: RelatedDoc[][]) => {
    const seen = new Map<string, RelatedDoc>();
    for (const g of groups) for (const d of g) if (!seen.has(d.id)) seen.set(d.id, d);
    return [...seen.values()];
  };
  const children = shape(await sql`
    select d.id, d.doc_type, d.doc_no, to_char(d.doc_date,'YYYY-MM-DD') as doc_date,
           d.status, d.gross_total,
           coalesce((select sum(dl.base_qty) from document_line dl
                      where dl.document_id = d.id), 0) as qty
      from document d
     where d.company_id = ${doc.company_id}
       and d.id in (
         select c.id from document c
          where c.source_document_id in (${versionsOf(documentId)})
         ${isOrder ? sql`
         union
         -- Lines that name one of this order's lines: how a receipt raised
         -- against a bill still says which order it answers.
         select dl.document_id
           from document_line dl
           join document_line ol on ol.id = dl.source_line_id
          where ol.document_id in (${versionsOf(documentId)})
         union
         -- Linked to the order afterwards, from the receipt or from here.
         select fdl.document_id
           from fulfilment_link fl
           join document_line ol on ol.id = fl.order_line_id
           join document_line fdl on fdl.id = fl.fulfilment_line_id
          where ol.document_id in (${versionsOf(documentId)})` : sql``}
       )
     order by d.doc_date, d.doc_no`);

  // Money applied to this invoice, or the invoices this payment was applied
  // to — whichever way round this document sits.
  const isInvoice = doc.doc_type === "SALES_INVOICE" || doc.doc_type === "PURCHASE_INVOICE";
  const settlements = shape(
    isInvoice
      ? await sql`
          select d.id, d.doc_type, d.doc_no, to_char(d.doc_date,'YYYY-MM-DD') as doc_date,
                 d.status, sum(pa.amount) as gross_total
            from payment_allocation pa
            join document d on d.id = pa.payment_id
           where pa.invoice_id = ${documentId} and d.status = 'POSTED'
           group by d.id
           order by d.doc_date, d.doc_no`
      : await sql`
          select d.id, d.doc_type, d.doc_no, to_char(d.doc_date,'YYYY-MM-DD') as doc_date,
                 d.status, sum(pa.amount) as gross_total
            from payment_allocation pa
            join document d on d.id = pa.invoice_id
           where pa.payment_id = ${documentId} and d.status = 'POSTED'
           group by d.id
           order by d.doc_date, d.doc_no`
  );

  /* Stock written off out of what a receipt brought in, and the other way
     round (2026-11-27). Not a stored link — a write-off is raised from the
     shelf, not from a receipt — but the lots know: the adjustment consumed
     lots this receipt created. The seized iPads' receipt then shows the
     write-off that took them, and the write-off names the receipt. */
  const goods = doc.doc_type === "GOODS_RECEIPT" || doc.doc_type === "PURCHASE_INVOICE";
  const writtenOff = goods ? shape(await sql`
    select d.id, d.doc_type, d.doc_no, to_char(d.doc_date,'YYYY-MM-DD') as doc_date,
           d.status, d.gross_total, sum(c.qty) as qty
      from stock_movement rm
      join stock_lot l on l.stock_movement_id = rm.id
      join stock_lot_consumption c on c.company_id = ${doc.company_id} and c.lot_id = l.id
      join stock_movement cm on cm.id = c.stock_movement_id
      join document d on d.id = cm.document_id
     where rm.document_id in (
             select id from document where id in (${versionsOf(documentId)}) or source_document_id in (${versionsOf(documentId)})
             union select ${doc.source_document_id ?? null}::uuid)
       and d.doc_type = 'STOCK_ADJUSTMENT' and d.status = 'POSTED'
     group by d.id
     order by d.doc_date, d.doc_no`) : [];
  const takenFrom = doc.doc_type === "STOCK_ADJUSTMENT" ? shape(await sql`
    select d.id, d.doc_type, d.doc_no, to_char(d.doc_date,'YYYY-MM-DD') as doc_date,
           d.status, d.gross_total, sum(c.qty) as qty
      from stock_movement cm
      join stock_lot_consumption c on c.stock_movement_id = cm.id
      join stock_lot l on l.id = c.lot_id
      join stock_movement rm on rm.id = l.stock_movement_id
      join document d on d.id = rm.document_id
     where cm.document_id = ${documentId}
     group by d.id
     order by d.doc_date, d.doc_no`) : [];

  // Headings are listed even when empty, so the answer to "was there an
  // order?" is visible rather than absent. Which headings belong depends on
  // the document: an invoice can come from an order or a delivery, a payment
  // comes from neither.
  const group = (label: string, docs: RelatedDoc[]) => ({ label, docs });
  const byType = (docs: RelatedDoc[], type: string) => docs.filter((d) => d.docType === type);

  const sales = ["SALES_ORDER", "DELIVERY", "SALES_INVOICE", "CUSTOMER_RECEIPT", "SALES_RETURN"]
    .includes(doc.doc_type);

  const source: RelatedDocuments["source"] = [];
  const downstream: RelatedDocuments["downstream"] = [];

  if (doc.doc_type === "SALES_INVOICE" || doc.doc_type === "PURCHASE_INVOICE") {
    const orderType = sales ? "SALES_ORDER" : "PURCHASE_ORDER";
    const moveType = sales ? "DELIVERY" : "GOODS_RECEIPT";
    source.push(group(REL_LABEL[orderType],
      merge(byType(parent, orderType), byType(answeredOrders, orderType))));
    source.push(group(REL_LABEL[moveType], byType(parent, moveType)));
    downstream.push(group(sales ? "Payments" : "Payments made", settlements));
    downstream.push(group(REL_LABEL[sales ? "SALES_RETURN" : "PURCHASE_RETURN"],
      byType(children, sales ? "SALES_RETURN" : "PURCHASE_RETURN")));
    // Only where goods are still owed. An invoice that already names its
    // delivery as a source has nothing pending, and a "Delivery — None" under
    // Downstream would read as something missing rather than something that
    // already happened further up the panel.
    // `to_deliver` says how the invoice was raised, not whether the goods
    // have since gone: a deliver-later invoice that has since been delivered
    // still carries the flag, so the source link has to be checked too or the
    // heading contradicts the one printed above it.
    if (byType(children, moveType).length > 0
        || (doc.to_deliver && byType(parent, moveType).length === 0)) {
      downstream.push(group(REL_LABEL[moveType], byType(children, moveType)));
    }
    if (writtenOff.length) downstream.push(group("Stock adjustment", writtenOff));
  } else if (doc.doc_type === "DELIVERY" || doc.doc_type === "GOODS_RECEIPT") {
    const orderType = sales ? "SALES_ORDER" : "PURCHASE_ORDER";
    const invType = sales ? "SALES_INVOICE" : "PURCHASE_INVOICE";
    source.push(group(REL_LABEL[orderType],
      merge(byType(parent, orderType), byType(answeredOrders, orderType))));
    source.push(group(REL_LABEL[invType], byType(parent, invType)));
    downstream.push(group(REL_LABEL[invType], byType(children, invType)));
    downstream.push(group(REL_LABEL[sales ? "SALES_RETURN" : "PURCHASE_RETURN"],
      byType(children, sales ? "SALES_RETURN" : "PURCHASE_RETURN")));
    if (writtenOff.length) downstream.push(group("Stock adjustment", writtenOff));
  } else if (doc.doc_type === "SALES_ORDER" || doc.doc_type === "PURCHASE_ORDER") {
    const moveType = sales ? "DELIVERY" : "GOODS_RECEIPT";
    const invType = sales ? "SALES_INVOICE" : "PURCHASE_INVOICE";
    downstream.push(group(REL_LABEL[moveType], byType(children, moveType)));
    downstream.push(group(REL_LABEL[invType], byType(children, invType)));
  } else if (doc.doc_type === "CUSTOMER_RECEIPT" || doc.doc_type === "SUPPLIER_PAYMENT") {
    // A payment is applied to invoices; it is not raised from one. Shown as
    // "applied to" rather than as a parent, because calling an invoice the
    // payment's source would be the wrong relationship.
    source.push(group("Applied to", settlements));
  } else {
    if (takenFrom.length) source.push(group("Stock from", takenFrom));
    if (parent.length) source.push(group("Raised from", parent));
    if (children.length) downstream.push(group("Raised from this", children));
  }

  return { source, downstream };
}

/**
 * Every posted payment against any of these invoices, oldest first — an
 * invoice paid in two goes, or two bills on one receipt, each with its own.
 */
export async function getSettlingPayments(invoiceIds: string[]) {
  if (invoiceIds.length === 0) return [];
  return sql`
    select d.id, d.doc_type, d.doc_no
      from document d
     where d.status = 'POSTED'
       and d.id in (select pa.payment_id from payment_allocation pa
                     where pa.invoice_id = any(${invoiceIds}::uuid[]))
     order by d.posting_date, d.doc_no`;
}

/** The invoices a payment was applied to, for tracing it back up its chain. */
export async function getPaidInvoices(paymentId: string) {
  return sql`
    select distinct d.id
      from payment_allocation pa
      join document d on d.id = pa.invoice_id
     where pa.payment_id = ${paymentId}`;
}

export async function getStock(companyId: string) {
  return sql`
    select item_code, item_name, location_code,
           qty_on_hand, value_on_hand,
           case when qty_on_hand <> 0
                then value_on_hand / qty_on_hand else 0 end as unit_cost
      from v_stock_on_hand
     where company_id = ${companyId}
     order by item_code`;
}

/** Raw item×location on-hand and value, for pages that filter a company-wide view down to one warehouse. */
export async function getStockByLocation(companyId: string) {
  return sql`
    select item_id, location_id, qty_on_hand, value_on_hand
      from v_stock_on_hand
     where company_id = ${companyId}`;
}

/** Every partner of the company, or just one (`id`): the same fields either way. */
export async function getPartners(companyId: string, id?: string) {
  return sql`
    select bp.id, bp.code, bp.name, bp.name_my, bp.company_name, bp.member_card_id,
           bp.contact_person, bp.email, bp.notes, bp.created_at,
           bp.is_customer, bp.is_supplier, bp.is_courier, bp.is_hundi, bp.is_non_trade, bp.cod_fee_mode, bp.is_active,
           bp.region, bp.township, bp.city, bp.place_code, bp.address, bp.phone,
           bp.payment_terms_days, bp.currency, bp.lead_time_days, bp.credit_limit, bp.price_level_id, bp.at_cost,
           (select pl.name from price_level pl where pl.id = coalesce(bp.price_level_id, fn_default_price_level(bp.company_id))) as price_level_name,
           bp.category_id,
           (select pc.name from partner_category pc where pc.id = bp.category_id) as category_name,
           bp.supplier_category_id,
           (select pc.name from partner_category pc
             where pc.id = bp.supplier_category_id) as supplier_category_name,
           coalesce(oi.outstanding, 0) as outstanding,
           -- What a customer is actually using of their limit, and what is
           -- left. Both come from the same view the posting engine reads, so
           -- the number on this list is the one that will stop a sale.
           cc.exposure, cc.available
      from business_partner bp
      left join (
            select partner_id, sum(outstanding) as outstanding
              from v_open_item ${id ? sql`where partner_id = ${id}` : sql``} group by partner_id
      ) oi on oi.partner_id = bp.id
      left join v_customer_credit cc on cc.partner_id = bp.id
     where bp.company_id = ${companyId} ${id ? sql`and bp.id = ${id}` : sql``}
     order by bp.code`;
}

export async function getItems(companyId: string) {
  return sql`
    select i.id, i.code, i.name, i.name_my, i.short_name, i.item_group_id, i.brand_id,
           i.base_uom_id, i.is_stocked, i.is_active,
           i.tracks_batch, i.tracks_expiry, i.tracks_serial, i.identity,
           i.parent_item_id,
           -- How many things on a shelf this one product is. Zero for an
           -- ordinary item, which is nearly all of them; the catalogue folds
           -- the rest away so a shirt is one line and not twelve.
           (select count(*)::int from item c where c.parent_item_id = i.id) as variant_count,
           -- What this one is, when it is a variant: Colour Red, Size M, in
           -- the order its parent declared them so a shirt reads "M / Red"
           -- and never "Red / M". Null for an ordinary item, which is most.
           (select json_agg(json_build_object('a', attr.name, 'o', o.name)
                            order by coalesce(iva.sort_order, 0), attr.name)
              from item_variant_option ivo
              join variant_option o on o.id = ivo.option_id
              join variant_attribute attr on attr.id = o.attribute_id
              left join item_variant_attribute iva
                     on iva.item_id = i.parent_item_id and iva.attribute_id = attr.id
             where ivo.item_id = i.id) as variant,
           -- Not the picture — just whether there is one and when it changed.
           -- The bytes are served from their own URL, keyed by this; selecting
           -- them here would put every photo in the catalogue into one query.
           to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS') as photo_version,
           i.barcode,
           g.name as group_name, g.parent_id as group_parent_id,
           pg.id as parent_group_id, pg.name as parent_group_name,
           b.name as brand_name,
           u.code as uom_code,
           coalesce(s.qty, 0) as qty_on_hand, coalesce(s.val, 0) as value_on_hand,
           sp.price as sale_price,
           lp.unit_price as last_purchase_price,
           lp.id        as last_purchase_document_id,
           lp.doc_no    as last_purchase_doc_no,
           to_char(lp.doc_date, 'YYYY-MM-DD') as last_purchase_date
      from item i
      join item_group g on g.id = i.item_group_id
      left join item_group pg on pg.id = g.parent_id
      left join brand b on b.id = i.brand_id
      join uom u on u.id = i.base_uom_id
      left join (
            select item_id, sum(qty_on_hand) as qty, sum(value_on_hand) as val
              from v_stock_on_hand group by item_id
      ) s on s.item_id = i.id

      -- The default selling price: the first price level by sort_order, which
      -- is the same "first level wins" rule the item form writes with, and its
      -- most recent price that has actually come into effect.
      --
      -- Laterally, and limited to one row. A plain join on item_price has no
      -- such limit: an item priced at both Retail and Wholesale would come
      -- back twice and appear twice in the catalogue, with whichever price the
      -- planner happened to reach first. Two price levels already exist, so
      -- that was waiting for the first item to be given a second price.
      left join lateral (
            select ip.price
              from item_price ip
              join price_level pl on pl.id = ip.price_level_id
             where ip.company_id = i.company_id
               and ip.item_id = i.id and ip.uom_id = i.base_uom_id
               and ip.valid_from <= fn_shop_today()
             order by pl.sort_order, pl.code, ip.valid_from desc
             limit 1
      ) sp on true

      -- What was last paid for it, read from the supplier's invoice rather
      -- than the receipt: the invoice is what the supplier actually charged,
      -- and where the two differ it is the invoice that is the price. It is
      -- deliberately null for goods received but not yet billed — that gap is
      -- real, it is what GR/IR holds, and inventing a figure for it would hide
      -- exactly the thing worth noticing.
      --
      -- Never stored. A purchase price kept on the item master is a second
      -- source of truth that goes stale the next time the supplier changes it.
      left join lateral (
            select dl.unit_price / coalesce(nullif(dl.conversion_factor, 0), 1) as unit_price, d.id, d.doc_no, d.doc_date
              from document_line dl
              join document d on d.id = dl.document_id
             where dl.item_id = i.id
               and d.company_id = i.company_id
               and d.doc_type = 'PURCHASE_INVOICE'
               and d.status = 'POSTED'
             order by d.doc_date desc, d.created_at desc, dl.line_no desc
             limit 1
      ) lp on true

     where i.company_id = ${companyId}
     order by i.code`;
}

// ------------------------------------------------------ chart of accounts --

/**
 * The whole chart, with everything the admin screen needs to know before it
 * lets someone change an account: whether the posting engine resolves it by
 * role, whether a determination rule points at it, whether anything has been
 * posted to it, and whether it has children. All four are reasons to refuse
 * a delete or a deactivation.
 */
export async function getChartOfAccounts(companyId: string) {
  return sql`
    select a.id, a.code, a.name, a.name_my, a.account_type, a.parent_id,
           a.is_postable, a.is_control, a.is_active, a.currency,
           a.is_cash_account, a.is_bank_account,
           a.cash_flow_class, a.indirect_role, a.cash_flow_confirmed,
           -- A fixed asset subcategory's account: its cash flow comes from the subcategory (0270).
           (select string_agg(c.name, ', ') from fa_category c where c.company_id = a.company_id
              and a.id in (c.asset_account_id, c.accum_account_id, c.expense_account_id)) as fa_category,
           coalesce(sa.roles, array[]::text[])  as system_roles,
           coalesce(ad.roles, array[]::text[])  as rule_roles,
           coalesce(jl.n, 0)::int               as posting_count,
           coalesce(kids.n, 0)::int             as child_count
      from account a
      left join (
        select account_id, array_agg(role order by role) as roles
          from system_account where company_id = ${companyId} group by account_id
      ) sa on sa.account_id = a.id
      left join (
        select account_id, array_agg(distinct role order by role) as roles
          from account_determination where company_id = ${companyId} group by account_id
      ) ad on ad.account_id = a.id
      left join (
        select account_id, count(*) as n
          from journal_line where company_id = ${companyId} group by account_id
      ) jl on jl.account_id = a.id
      left join (
        select parent_id, count(*) as n
          from account where company_id = ${companyId} and parent_id is not null
         group by parent_id
      ) kids on kids.parent_id = a.id
     where a.company_id = ${companyId}
     order by a.code`;
}

// --------------------------------------------------- orders & fulfilment --

/** Open sales order lines — ordered less delivered so far, only where that's still positive. */
/**
 * Every order of one type, at whatever stage of fulfilment, for a
 * management list -- distinct from getOpenSalesOrders/getOpenPurchaseOrders,
 * which return only the still-open lines a delivery/receipt worklist needs.
 * ordered_qty and fulfilled_qty are summed once per order here (rather than
 * left per line) so orderDisplayStatus can classify the whole document.
 */
export async function getOrderList(
  companyId: string,
  docType: "SALES_ORDER" | "PURCHASE_ORDER",
  locs: string[] | null = null,
) {
  // One reckoning, shared with the dashboard and the fulfilment forms: goods
  // that name the order, goods linked to it afterwards, and nothing left
  // outstanding once it is closed as no longer expected.
  return sql`
    select o.id as document_id, o.doc_no, o.posting_date, o.due_date,
           o.partner_id, p.code as partner_code, p.name as partner_name,
           o.gross_total, o.status as doc_status,
           coalesce(x.ordered, 0)   as ordered_qty,
           coalesce(x.fulfilled, 0) as fulfilled_qty,
           coalesce(x.is_closed, false) as is_closed
      from document o
      join business_partner p on p.id = o.partner_id
      left join (
            select order_id,
                   sum(ordered) as ordered,
                   sum(fulfilled) as fulfilled,
                   bool_or(is_closed) as is_closed
              from v_order_outstanding
             where company_id = ${companyId} and doc_type = ${docType}
             group by order_id
      ) x on x.order_id = o.id
     where o.company_id = ${companyId} and o.doc_type = ${docType}
       ${locs ? sql`and o.location_id = any(${locs})` : sql``}
     order by o.posting_date desc, o.doc_no desc`;
}

export async function getOpenSalesOrders(companyId: string) {
  return sql`
    select o.id as order_id, o.doc_no as order_no, o.partner_id, p.name as partner_name,
           o.location_id, o.due_date,
           l.code as location_code, l.name as location_name,
           ol.id as line_id, ol.item_id, i.code as item_code, i.name as item_name,
           u.code as uom_code,
           -- As on the purchase side: remaining stays in base units, the
           -- unit the order was written in is shown beside it.
           ol.entered_qty as entered_qty, ol.conversion_factor as conversion_factor,
           eu.code as entered_uom_code,
           -- Null when the item no longer has that pack: it goes out in pieces.
           pk.uom_id as pack_uom_id,
           ol.base_qty as ordered_qty,
           coalesce(d.delivered_qty, 0) as delivered_qty,
           ol.base_qty - coalesce(d.delivered_qty, 0) - coalesce(fl.linked_qty, 0) as remaining_qty
      from document o
      join document_line ol on ol.document_id = o.id
      join item i on i.id = ol.item_id
      join uom u on u.id = i.base_uom_id
      left join uom eu on eu.id = ol.entered_uom_id
      left join v_item_pack pk on pk.item_id = ol.item_id and pk.uom_id = ol.entered_uom_id
                              and pk.factor = ol.conversion_factor
      join business_partner p on p.id = o.partner_id
      left join location l on l.id = o.location_id
      left join (
        -- Named only where no link already speaks for the same delivery
        -- line — the fix 0099 gave v_order_outstanding, repeated here
        -- because this query keeps its own per-line tally rather than
        -- reading that view, which aggregates by item and loses the line.
        -- Without it, a delivery both named on the order line and linked
        -- via fulfilment_link was subtracted twice: one delivery of 20 read
        -- as 40 gone, and a partly-fulfilled order looked fully delivered —
        -- "nothing left to deliver" here while its own document page,
        -- reading the fixed view, still showed the true remainder.
        select dl.source_line_id, sum(dl.base_qty) as delivered_qty
          from document_line dl join document dd on dd.id = dl.document_id
         where dd.doc_type = 'DELIVERY' and dd.status = 'POSTED'
           and not exists (
                 select 1 from fulfilment_link fl2
                  where fl2.fulfilment_line_id = dl.id
                    and fl2.order_line_id is not distinct from dl.source_line_id)
         group by dl.source_line_id
      ) d on d.source_line_id = ol.id
      left join (
            select order_line_id, sum(qty) as linked_qty
              from fulfilment_link group by order_line_id
      ) fl on fl.order_line_id = ol.id
     where o.company_id = ${companyId} and o.doc_type = 'SALES_ORDER' and o.status = 'POSTED'
       -- Goods linked to this order line after the fact count as arrived,
       -- and a closed order is expecting nothing at all.
       and (ol.base_qty - coalesce(d.delivered_qty, 0) - coalesce(fl.linked_qty, 0)) > 0
       and not exists (
             select 1 from v_order_outstanding v
              where v.order_id = o.id and v.is_closed
       )
     order by o.doc_no, ol.line_no`;
}

/** Open purchase order lines — ordered less received so far. */
export async function getOpenPurchaseOrders(companyId: string) {
  return sql`
    select o.id as order_id, o.doc_no as order_no, o.partner_id, p.name as partner_name,
           o.location_id, o.due_date, o.currency, o.exchange_rate,
           l.code as location_code, l.name as location_name,
           ol.id as line_id, ol.item_id, i.code as item_code, i.name as item_name,
           i.tracks_serial,
           -- The uom table was already joined and never read from. "40" means
           -- nothing next to a bill awaiting goods; "40 CTN" means something.
           u.code as uom_code,
           -- Remaining is counted in base units, and must stay that way: a
           -- part-received carton is not a whole number of cartons. But the
           -- buyer ordered in cartons, so the screen says both rather than
           -- silently reframing what they asked for.
           ol.entered_qty as entered_qty, ol.conversion_factor as conversion_factor,
           eu.code as entered_uom_code,
           -- The pack it was ordered in, while the item still has it; a phone is received by the piece.
           case when not i.tracks_serial and exists (select 1 from v_item_pack pk where pk.item_id = ol.item_id and pk.uom_id = ol.entered_uom_id
                                                              and pk.factor = ol.conversion_factor)
                then ol.entered_uom_id end as pack_uom_id,
           ol.unit_price as expected_price,
           ol.base_qty as ordered_qty,
           coalesce(r.received_qty, 0) as received_qty,
           ol.base_qty - coalesce(r.received_qty, 0) - coalesce(fl.linked_qty, 0) as remaining_qty
      from document o
      join document_line ol on ol.document_id = o.id
      join item i on i.id = ol.item_id
      join uom u on u.id = i.base_uom_id
      left join uom eu on eu.id = ol.entered_uom_id
      join business_partner p on p.id = o.partner_id
      left join location l on l.id = o.location_id
      left join (
        -- Named only where no link already speaks for the same receipt line
        -- — see getOpenSalesOrders for why: without this, a receipt both
        -- named on the order line and linked via fulfilment_link was
        -- subtracted twice, and a partly-received order looked fully
        -- received here while its own document page still showed the truth.
        select dl.source_line_id, sum(dl.base_qty) as received_qty
          from document_line dl join document dd on dd.id = dl.document_id
         where dd.doc_type = 'GOODS_RECEIPT' and dd.status = 'POSTED'
           and not exists (
                 select 1 from fulfilment_link fl2
                  where fl2.fulfilment_line_id = dl.id
                    and fl2.order_line_id is not distinct from dl.source_line_id)
         group by dl.source_line_id
      ) r on r.source_line_id = ol.id
      left join (
            select order_line_id, sum(qty) as linked_qty
              from fulfilment_link group by order_line_id
      ) fl on fl.order_line_id = ol.id
     where o.company_id = ${companyId} and o.doc_type = 'PURCHASE_ORDER' and o.status = 'POSTED'
       -- Goods linked to this order line after the fact count as arrived,
       -- and a closed order is expecting nothing at all.
       and (ol.base_qty - coalesce(r.received_qty, 0) - coalesce(fl.linked_qty, 0)) > 0
       and not exists (
             select 1 from v_order_outstanding v
              where v.order_id = o.id and v.is_closed
       )
     order by o.doc_no, ol.line_no`;
}

/** One order and one item on it, still awaited and untouched. */
export type AwaitingLine = {
  order_id: string;
  doc_no: string;
  partner_id: string;
  posting_date: string;
  due_date: string | null;
  item_id: string;
  item_code: string;
  item_name: string;
  uom_code: string;
  outstanding: number;
  /** The order line itself, and the price agreed on it — what a bill raised
   *  from this order should be filled with. */
  order_line_id: string;
  /** `outstanding` is in pieces. These two go with unit_price: the same goods
   *  in the order's own unit when they make whole packs of it. */
  bill_qty: number;
  bill_uom_id: string | null;
  bill_uom_code: string | null;
  unit_price: number;
};

/**
 * What is left of an order line, in pieces, turned into the unit its price is
 * for. Part of a carton stays in pieces, at the price of one piece.
 */
export function inOrderUnit(qty: number, uomId: string | null, factor: number, price: number | null) {
  const packs = qty / factor;
  if (uomId && factor > 1 && Math.abs(packs - Math.round(packs)) < 0.000001) {
    return { qty: Math.round(packs), uomId, orderPrice: price };
  }
  return { qty, uomId: null, orderPrice: price === null ? null : Math.round((price / factor) * 10000) / 10000 };
}

/**
 * Orders already out to this partner that nothing has happened to yet.
 *
 * The mistake this exists to prevent — ordering goods that are already
 * coming — is made at one moment, by someone who has no reason to suspect
 * it: the supplier is chosen on a blank order and the last one, placed nine
 * days ago by somebody else, is nowhere on the screen. So the answer has to
 * arrive unasked, at that moment, and it has to be specific: not "this
 * supplier has open orders" but "100 BOX of Item A is already coming".
 *
 * "Untouched" is deliberately strict. Goods still outstanding, not closed,
 * nothing received against any line of it, and no posted document naming the
 * order or anything raised from it. An order that is half received, or
 * already billed, is a different conversation — it has a receipt or an
 * invoice to answer to, and re-ordering the missing half may be exactly the
 * right thing to do. Listing those too would make a reminder that fires on
 * orders nobody can act on, which is how a reminder stops being read.
 *
 * Outstanding comes from v_order_outstanding, the same reckoning the
 * dashboard and the receive form use, so this cannot disagree with them
 * about what is still owed.
 */
async function ordersStillAwaited(
  companyId: string,
  docType: "SALES_ORDER" | "PURCHASE_ORDER",
  onlyUntouched: boolean,
  db: Sql = sql
) {
  const rows = await db`
    with touched as (
        -- Anything posted that names the order, resolved to the version
        -- standing now, then one hop further for whatever names that.
        -- Today only a receipt or a delivery names an order — an invoice
        -- names the receipt, never the order — so this is wider than the
        -- paths that exist. Deliberately: the list prints the sentence
        -- "nothing has been received, invoiced or paid against these", and
        -- that has to stay true the day something bills an order directly.
        select fn_current_document(c.source_document_id) as order_id
          from document c
         where c.company_id = ${companyId}
           and c.status = 'POSTED'
           and c.source_document_id is not null
        union
        select fn_current_document(s.source_document_id) as order_id
          from document c
          join document s on s.id = c.source_document_id
         where c.company_id = ${companyId}
           and c.status = 'POSTED'
           and s.source_document_id is not null
    )
    select v.order_id, o.doc_no, o.partner_id, o.location_id,
           to_char(o.posting_date, 'YYYY-MM-DD') as posting_date,
           to_char(o.due_date, 'YYYY-MM-DD') as due_date,
           v.item_id, i.code as item_code, i.name as item_name,
           u.code as uom_code,
           (v.outstanding - coalesce(oi.qty, 0))::float as outstanding,
           ol.id as order_line_id,
           ol.unit_price::float as order_price, ol.uom_id as order_uom_id, ol.uom_code as order_uom_code, ol.factor::float as order_factor
      from v_order_outstanding v
      join document o on o.id = v.order_id
      join item i on i.id = v.item_id
      join uom u on u.id = i.base_uom_id
      -- The order's own line for this item, for the price it agreed. One
      -- line per item on an order is the ordinary case; where an item is on
      -- two lines at different prices this takes the first, and the reader
      -- is billing from the order in front of them either way.
      join lateral (
            select dl.id, dl.unit_price, pk.uom_id, pu.code as uom_code,
                   coalesce(nullif(dl.conversion_factor, 0), 1) as factor
              from document_line dl
              left join v_item_pack pk on pk.item_id = dl.item_id and pk.uom_id = dl.entered_uom_id
                                      and pk.factor = dl.conversion_factor
              left join uom pu on pu.id = pk.uom_id
             where dl.document_id = v.order_id and dl.item_id = v.item_id
             order by dl.line_no
             limit 1
      ) ol on true
      -- Already on an invoice of its own: nothing left of it to bill.
      left join (
            select l.document_id, l.item_id, sum(i.qty) as qty
              from (${orderInvoiced(companyId, docType === "SALES_ORDER" ? "SALES_INVOICE" : "PURCHASE_INVOICE")}) i
              join document_line l on l.id = i.order_line_id group by 1, 2
      ) oi on oi.document_id = v.order_id and oi.item_id = v.item_id
     where v.company_id = ${companyId}
       and v.doc_type = ${docType}
       and v.outstanding - coalesce(oi.qty, 0) > 0
       and not v.is_closed
       ${onlyUntouched
      ? db`-- Nothing arrived against any line of it, named or linked after.
            and not exists (
                  select 1 from v_order_outstanding f
                   where f.order_id = v.order_id and f.fulfilled > 0)
            and v.order_id not in (
                  select order_id from touched where order_id is not null)`
      : db``}
     order by o.due_date nulls last, o.posting_date, o.doc_no, i.name`;

  return rows.map((r: any) => {
    const b = inOrderUnit(Number(r.outstanding), r.order_uom_id, Number(r.order_factor), Number(r.order_price));
    return { ...r, bill_qty: b.qty, bill_uom_id: b.uomId, bill_uom_code: b.uomId ? r.order_uom_code : null, unit_price: b.orderPrice };
  }) as unknown as AwaitingLine[];
}

/**
 * For the form that would place another order: only orders nothing has
 * happened to. See above for why a part-received one is left out.
 */
export async function getUntouchedOpenOrders(
  companyId: string,
  docType: "SALES_ORDER" | "PURCHASE_ORDER"
) {
  return ordersStillAwaited(companyId, docType, true);
}

/**
 * For the form that would bill or ship without going through the order:
 * every order with goods still owed, part-received ones included.
 *
 * A different question, so a different set. Placing a second order for goods
 * already half arrived can be exactly right — the other half is late, and the
 * order it belongs to is the one to chase. But billing outside the order, or
 * shipping outside it, is how the same goods get recorded twice: the bill
 * raises its own receipt, the order is still owed the goods, and both then
 * look unfinished to the screen that reads them. That risk does not care
 * whether some of the goods have already landed.
 *
 * Fully received orders are out — outstanding > 0 — because the answer there
 * is to match the receipt waiting on a bill, which the form says already, and
 * two hints for one situation is how a reader learns to skip both.
 */
export async function getOpenOrdersAwaitingGoods(
  companyId: string,
  docType: "SALES_ORDER" | "PURCHASE_ORDER",
  db: Sql = sql
) {
  return ordersStillAwaited(companyId, docType, false, db);
}

/**
 * Goods receipts already posted, newest first.
 *
 * A receiving screen that only lists what is still owed shows nothing at all
 * on the ordinary day when every order has arrived — and nothing is also what
 * it shows when something has gone wrong, so the two are indistinguishable.
 * What has been received is the answer to both.
 *
 * Whether the supplier has billed for each one comes from the same GR/IR
 * balance the ledger settles against, not from a flag: goods received and not
 * yet invoiced are exactly a non-zero clearing balance anchored on the
 * receipt. A receipt raised against an invoice that came first anchors on
 * that invoice instead, and correctly reads as billed.
 */
export async function getGoodsReceiptHistory(companyId: string, locs: string[] | null = null) {
  return sql`
    select d.id, d.doc_no, d.doc_date, d.status, d.gross_total, d.reverses_document_id,
           d.partner_id, p.name as partner_name,
           l.code as location_code,
           src.id as source_id, src.doc_no as source_no, src.doc_type as source_type,
           (select count(*)::int from document_line dl where dl.document_id = d.id) as line_count,
           coalesce(g.balance, 0) as grir_open
      from document d
      left join business_partner p on p.id = d.partner_id
      left join location l on l.id = d.location_id
      left join document src on src.id = d.source_document_id
      left join v_grir_balance g
             on g.document_id = d.id and g.company_id = d.company_id
     where d.company_id = ${companyId} and d.doc_type = 'GOODS_RECEIPT'
       ${locs ? sql`and d.location_id = any(${locs})` : sql``}
     order by d.doc_date desc, d.doc_no desc
     limit 300`;
}

/**
 * The two sides of GR/IR, separately.
 *
 * The account nets, and a net balance hides which way each part of it points.
 * A bill for 70,000 with 7,000 of it received, plus 40 of goods nobody billed
 * for, leaves 62,960 — a number that looks like an odd version of 63,000
 * until it is split:
 *
 *     invoiced, not yet received    63,000
 *     received, not yet invoiced        40
 *     net                           62,960
 *
 * Both are derived from the documents, never stored. Awaited is what invoice
 * lines still have quantity outstanding; unbilled is receipt lines answering
 * no invoice line — the ones a mixed receipt brought in alongside.
 */
export async function getGrirPositions(companyId: string) {
  // Read off the same two functions the forms offer from, so what a screen
  // says is outstanding and what a form lets you receive or bill cannot
  // disagree. Both are derived from documents; neither is stored.
  // Every open document, not the newest page of them. A form can show the
  // most recent 200 and still be useful; a total that quietly stops at 200
  // is a total that stops reconciling to the account it claims to explain.
  const [invoices, receipts] = await Promise.all([
    getOpenPurchaseInvoices(companyId, null) as unknown as Promise<
      { lines: { qty: number; unitPrice: number }[] }[]>,
    getOpenGoodsReceipts(companyId, null) as unknown as Promise<
      { lines: { qty: number; enteredQty: number; unitPrice: number }[] }[]>,
  ]);
  return grirTotals(invoices, receipts);
}

/** `enteredQty` is there when the price is for the unit the line was entered in, not for a piece. */
type OpenDocs = { lines: { qty: number; enteredQty?: number; unitPrice: number }[] }[];
/** The two GRIR positions from lists already loaded in full (getOpenPurchaseInvoices / getOpenGoodsReceipts with no limit). */
export function grirTotals(invoices: OpenDocs, receipts: OpenDocs) {
  const total = (ds: OpenDocs) => ds.reduce((s, d) => s + d.lines.reduce((t, l) => t + (l.enteredQty ?? l.qty) * l.unitPrice, 0), 0);
  return { awaited: total(invoices), unbilled: total(receipts) };
}

/**
 * What this receipt or delivery could still be said to have fulfilled, and
 * which order lines are waiting for it.
 *
 * Both halves in one place because they are one question: these goods, that
 * order. A line offers only what it has not already allocated — the same
 * units answering two orders would close both — and only orders from the same
 * partner, for the same item, that still expect something.
 */
export async function getLinkableOrders(companyId: string, documentId: string) {
  const [doc] = await sql`
    select id, doc_type, partner_id, status from document
     where id = ${documentId} and company_id = ${companyId}`;
  if (!doc || doc.status !== "POSTED") return { lines: [], openLines: [] };
  const orderType =
    doc.doc_type === "GOODS_RECEIPT" ? "PURCHASE_ORDER"
    : doc.doc_type === "DELIVERY" ? "SALES_ORDER"
    : null;
  if (!orderType) return { lines: [], openLines: [] };

  const lines = await sql`
    select dl.id as "lineId", dl.item_id as "itemId",
           i.code as "itemCode", i.name as "itemName",
           dl.base_qty::float as qty,
           coalesce((select sum(fl.qty) from fulfilment_link fl
                      where fl.fulfilment_line_id = dl.id), 0)::float as allocated
      from document_line dl
      join item i on i.id = dl.item_id
     where dl.document_id = ${documentId}
     order by dl.line_no`;

  const openLines = await sql`
    select o.id as "orderId", o.doc_no as "orderNo", ol.id as "orderLineId",
           ol.item_id as "itemId",
           (ol.base_qty
            - coalesce((select sum(dl.base_qty) from document_line dl
                          join document dd on dd.id = dl.document_id
                         where dl.source_line_id = ol.id and dd.status = 'POSTED'), 0)
            - coalesce((select sum(fl.qty) from fulfilment_link fl
                         where fl.order_line_id = ol.id), 0))::float as outstanding,
           to_char(o.due_date, 'YYYY-MM-DD') as "dueDate"
      from document o
      join document_line ol on ol.document_id = o.id
     where o.company_id = ${companyId} and o.doc_type = ${orderType}
       and o.status = 'POSTED' and o.partner_id = ${doc.partner_id}
       and not exists (
             select 1 from v_order_outstanding v
              where v.order_id = o.id and v.is_closed
       )
     order by o.doc_no, ol.line_no`;

  return { lines, openLines: (openLines as any[]).filter((o) => o.outstanding > 0.0001) };
}

/**
 * Goods already recorded that could answer this order — the same question as
 * getLinkableOrders, asked from the order's side.
 *
 * Somebody standing on an order that reads "40 of 100 received" wants to say
 * "the other sixty came in on that receipt", and the receipt is where they
 * would otherwise have to go to say it. Offered here: every posted receipt
 * (or delivery, for a sales order) from the same partner, for an item this
 * order still expects, with whatever it has not already allocated elsewhere.
 */
export async function getLinkableFulfilments(companyId: string, orderId: string) {
  const [order] = await sql`
    select id, doc_type, partner_id, status from document
     where id = ${orderId} and company_id = ${companyId}`;
  if (!order || order.status !== "POSTED") return { orderLines: [], candidates: [] };
  const fulfilmentType =
    order.doc_type === "PURCHASE_ORDER" ? "GOODS_RECEIPT"
    : order.doc_type === "SALES_ORDER" ? "DELIVERY"
    : null;
  if (!fulfilmentType) return { orderLines: [], candidates: [] };

  // What each line still expects, by the reckoning every screen shares.
  const orderLines = await sql`
    select ol.id as "orderLineId", ol.item_id as "itemId",
           i.code as "itemCode", i.name as "itemName",
           (ol.base_qty
            - coalesce((select sum(dl.base_qty) from document_line dl
                          join document dd on dd.id = dl.document_id
                         where dl.source_line_id = ol.id and dd.status = 'POSTED'), 0)
            - coalesce((select sum(fl.qty) from fulfilment_link fl
                         where fl.order_line_id = ol.id), 0))::float as outstanding
      from document_line ol
      join item i on i.id = ol.item_id
     where ol.document_id = ${orderId}
     order by ol.line_no`;
  const open = (orderLines as any[]).filter((l) => l.outstanding > 0.0001);
  if (open.length === 0) return { orderLines: [], candidates: [] };

  // Lines on documents that moved those goods, less anything already spoken
  // for. A receipt that named this order on the way in is excluded by the
  // source_line_id test: it is not spare, it is already counted.
  const candidates = await sql`
    select dl.id as "lineId", dl.item_id as "itemId",
           d.id as "documentId", d.doc_no as "docNo",
           to_char(d.doc_date, 'YYYY-MM-DD') as "docDate",
           src.doc_no as "relatedNo",
           -- What links took, and the whole line where another order it was
           -- raised from already counts it: the engine's own reckoning, so a
           -- delivery already closing one order is not offered to a second.
           (dl.base_qty
            - coalesce((select sum(fl.qty) from fulfilment_link fl
                         where fl.fulfilment_line_id = dl.id), 0)
            - case when own.doc_type in ('PURCHASE_ORDER', 'SALES_ORDER')
                    and not exists (select 1 from fulfilment_link fl2
                                     where fl2.fulfilment_line_id = dl.id
                                       and fl2.order_line_id is not distinct from dl.source_line_id)
                   then least(dl.base_qty, coalesce(sl.base_qty, dl.base_qty)) else 0 end)::float as spare
      from document_line dl
      join document d on d.id = dl.document_id
      left join document src on src.id = d.source_document_id
      left join document_line sl on sl.id = dl.source_line_id
      left join document own on own.id = coalesce(sl.document_id, d.source_document_id)
     where d.company_id = ${companyId} and d.doc_type = ${fulfilmentType}
       and d.status = 'POSTED' and d.partner_id = ${order.partner_id}
       and dl.item_id = any(${open.map((l) => l.itemId)})
       and coalesce(dl.source_line_id, '00000000-0000-0000-0000-000000000000'::uuid)
             not in (select ol2.id from document_line ol2 where ol2.document_id = ${orderId})
     order by d.doc_date desc, d.doc_no desc`;

  return {
    orderLines: open,
    candidates: (candidates as any[]).filter((c) => c.spare > 0.0001),
  };
}

/** Whether an order has been closed, and what it is still owed. */
export async function getOrderOutstanding(companyId: string, documentId: string) {
  const [r] = await sql`
    select coalesce(sum(outstanding), 0)::float as outstanding,
           bool_or(is_closed) as is_closed
      from v_order_outstanding
     where company_id = ${companyId} and order_id = ${documentId}`;
  return { outstanding: Number(r?.outstanding ?? 0), isClosed: !!r?.is_closed };
}

/** Why an order was closed, and when — shown on the order itself. */
export async function getOrderClosure(documentId: string) {
  // Matched along the version chain, not on one exact id. Correcting an
  // order posts a new document under the same number, and a closure made
  // against the version before it still closes this one — the same rule
  // v_order_outstanding applies, and it has to be the same or the banner and
  // the figure beside it disagree.
  const [r] = await sql`
    select oc.reason, oc.closed_by, oc.closed_at, oc.is_open,
           oc.fulfilled_at_closure, oc.outstanding_at_closure
      from order_closure oc
     where fn_current_document(oc.document_id) = fn_current_document(${documentId})
     order by oc.closed_at desc limit 1`;
  if (!r) return null;

  /**
   * Which kind of closure this was, from what was true when it happened.
   *
   * Not from today's fulfilment: that keeps moving. A receipt gets returned,
   * a delivery reversed, the order itself corrected — and an order cancelled
   * with nothing received would start reading as a remainder closure the
   * moment anything was linked to it, quietly rewriting its own history.
   *
   * Null means the closure predates the column, so nothing was recorded and
   * nothing is claimed. Reading null as zero would label every closure made
   * before then an outright cancellation, which is a confident statement
   * drawn from missing data.
   */
  const snap = r.fulfilled_at_closure;
  const kind: "CANCELLED" | "REMAINDER_CLOSED" | "UNKNOWN" =
    snap === null || snap === undefined ? "UNKNOWN"
      : Number(snap) <= 0.0001 ? "CANCELLED"
        : "REMAINDER_CLOSED";

  return {
    reason: r.reason as string,
    closed_by: (r.closed_by ?? null) as string | null,
    closed_at: r.closed_at as Date,
    is_open: !!r.is_open,
    kind,
    fulfilledAtClosure: snap === null || snap === undefined ? null : Number(snap),
    outstandingAtClosure: r.outstanding_at_closure === null || r.outstanding_at_closure === undefined
      ? null : Number(r.outstanding_at_closure),
  };
}

/**
 * What closing this order would give up, and what it would leave alone.
 *
 * The preview behind "Cancel order" and "Close remaining". Closing writes one
 * row saying the rest is not expected; it moves no stock, cancels no invoice
 * and refunds no payment, and it never should. But an order with a bill or a
 * deposit against it is one where somebody has to deal with those separately,
 * and the moment to say so is before the closure, not after — so they are
 * listed here rather than left to be discovered.
 */
export async function getOrderCancellation(companyId: string, documentId: string) {
  const [totals] = await sql`
    select coalesce(sum(ordered), 0)::float     as ordered,
           coalesce(sum(fulfilled), 0)::float   as fulfilled,
           coalesce(sum(outstanding), 0)::float as outstanding,
           bool_or(is_closed)                   as is_closed
      from v_order_outstanding
     where company_id = ${companyId} and order_id = ${documentId}`;

  // Anything that names this order, in either direction, and whatever named
  // those in turn — a payment is against the invoice, not the order, so an
  // order with a paid bill shows the payment too or the preview understates
  // what is entangled.
  const documents = await sql`
    with recursive direct as (
      select d.id, d.doc_type, d.doc_no, d.doc_date, d.gross_total, d.status
        from document d
       where d.company_id = ${companyId}
         and d.status = 'POSTED'
         and fn_current_document(d.source_document_id) = fn_current_document(${documentId})
      union
      select d.id, d.doc_type, d.doc_no, d.doc_date, d.gross_total, d.status
        from document d
        join document_line dl on dl.document_id = d.id
        join document_line ol on ol.id = dl.source_line_id
       where d.company_id = ${companyId}
         and d.status = 'POSTED'
         and fn_current_document(ol.document_id) = fn_current_document(${documentId})
      union
      select d.id, d.doc_type, d.doc_no, d.doc_date, d.gross_total, d.status
        from fulfilment_link fl
        join document_line ol on ol.id = fl.order_line_id
        join document_line dl on dl.id = fl.fulfilment_line_id
        join document d on d.id = dl.document_id
       where d.company_id = ${companyId}
         and d.status = 'POSTED'
         and fn_current_document(ol.document_id) = fn_current_document(${documentId})
    ),
    -- Everything hanging off those, however many steps away. An order's
    -- goods receipt carries a bill, and the bill carries a payment: joining
    -- only one step out found the bill and missed the money, which is the
    -- half somebody most needs to see before giving the order up.
    chain as (
      select * from direct
      union
      select d.id, d.doc_type, d.doc_no, d.doc_date, d.gross_total, d.status
        from document d
        join chain c on fn_current_document(d.source_document_id) = c.id
       where d.company_id = ${companyId} and d.status = 'POSTED'
    ),
    -- Payments attach to an invoice by allocation, not by source, so they
    -- are reached separately once the chain has found the invoice.
    paid as (
      select pay.id, pay.doc_type, pay.doc_no, pay.doc_date, pay.gross_total, pay.status
        from payment_allocation pa
        join document pay on pay.id = pa.payment_id
        join chain c on c.id = pa.invoice_id
       where pay.company_id = ${companyId} and pay.status = 'POSTED'
    )
    select * from (
      select * from chain
      union
      select * from paid
    ) everything
    order by doc_date, doc_no`;

  const ordered = Number(totals?.ordered ?? 0);
  const fulfilled = Number(totals?.fulfilled ?? 0);

  return {
    ordered,
    fulfilled,
    outstanding: Number(totals?.outstanding ?? 0),
    // A closed order reports nothing outstanding — that is what closing it
    // means, and the view says so. Reopening therefore has to ask a different
    // question: what would be owed again afterwards. Ordered less fulfilled,
    // which is what the closure gave up, brought up to date with anything
    // that arrived while it was closed rather than the figure frozen at
    // closure time.
    reopensTo: Math.max(ordered - fulfilled, 0),
    isClosed: !!totals?.is_closed,
    documents,
  };
}

/**
 * The people side of a document: who raised it, who posted it, what is still
 * owed on it and by whom, and what has happened to it since.
 *
 * One query rather than four, because every document screen shows all of it
 * together in the same rail, and four round trips for one panel is three too
 * many.
 */
export async function getDocumentPeople(documentId: string) {
  const [doc] = await sql`
    select d.id,
           cu.name as created_by, cu.initials as created_initials,
           pu.name as posted_by,  pu.initials as posted_initials,
           d.posted_at, d.created_at
      from document d
      left join app_user cu on cu.id = d.created_by_id
      left join app_user pu on pu.id = d.posted_by_id
     where d.id = ${documentId}`;

  const tasks = await sql`
    select t.id, t.task, t.due_date, t.done_at, t.aspect,
           u.name as responsible, u.initials,
           (t.done_at is null and t.due_date is not null and t.due_date < fn_shop_today())
             as overdue,
           (fn_shop_today() - t.due_date) as days_late
      from document_task t
      left join app_user u on u.id = t.responsible_id
     -- Across versions. A task is an obligation about the thing — chase the
     -- delivery, get the bill approved — not about the piece of paper it was
     -- written on, so correcting the document must not take it off somebody's
     -- list. Before this, an overdue chase silently moved to the retired
     -- version the moment the price was corrected, and nobody saw it again.
     where t.document_id in (${versionsOf(documentId)})
     order by t.due_date nulls last, t.created_at`;

  // Across versions too: this panel says "who did what, and when" about
  // this document, and a correction does not start the story over. Shown on
  // v2, the posting of v1 is exactly the history somebody is looking for; the
  // version trail above says which version each belongs to. Posted, voided
  // and corrected come from document_history, with the person (0253); a
  // document posted before that has its posting read off the document.
  const activity = await sql`
    select * from (
      select a.kind, a.note, a.happened_at, u.name as actor, u.initials
        from document_activity a
        left join app_user u on u.id = a.actor_id
       where a.document_id in (${versionsOf(documentId)})
      union all
      select case when h.action in ('VOID', 'REVERSE') then 'VOIDED' when h.action = 'AMEND' then 'CORRECTED'
                  when h.action = 'POST' then 'POSTED' else h.action end,
             case when h.action in ('VOID', 'REVERSE') then 'voided it' || coalesce(': ' || nullif(h.reason, ''), '')
                  when h.action = 'AMEND' then 'corrected it' || coalesce(': ' || nullif(h.reason, ''), '') end,
             h.acted_at, u.name, u.initials
        from document_history h
        left join app_user u on u.id = h.acted_by
       where h.document_id in (${versionsOf(documentId)})
      union all
      select 'POSTED', null, d.posted_at, u.name, u.initials
        from document d left join app_user u on u.id = d.posted_by_id
       where d.id = ${documentId} and d.posted_at is not null
         and not exists (select 1 from document_history x where x.document_id = d.id and x.action = 'POST')
      union all
      select 'CREATED', null, d.created_at, u.name, u.initials
        from document d left join app_user u on u.id = d.created_by_id
       where d.id = ${documentId}
    ) e
     order by e.happened_at desc
     limit 20`;

  return { doc: doc ?? null, tasks, activity };
}

/** Payments somebody planned against this supplier, which are not payments. */
export async function getPaymentSchedules(companyId: string, partnerId: string | null) {
  if (!partnerId) return [];
  return sql`
    select s.schedule_no, s.planned_date, s.amount, s.executed, s.overdue,
           d.doc_no as executed_by
      from v_payment_schedule_status s
      left join document d on d.id = s.executed_by_document_id
     where s.company_id = ${companyId} and s.partner_id = ${partnerId}
     order by s.planned_date`;
}

/**
 * The two halves of a purchase invoice, which run independently.
 *
 * Goods can be outstanding while the money is settled, and the money can be
 * outstanding while every box has arrived. Reading one number for "the
 * invoice" hides whichever of the two is the problem — which is exactly how
 * an invoice paid in full sat looking finished with sixty boxes never
 * delivered.
 *
 * Goods are counted through the same matcher the ledger settles GR/IR with,
 * so what this calls outstanding is what the clearing account still holds.
 * Money comes from the allocations against it. Neither is re-derived here
 * with a rule of its own.
 *
 * The sales side is the same document read the other way round: goods still
 * to go out rather than come in, money still to collect rather than pay. One
 * function, because they are one shape — and a customer invoice that is paid
 * in full with nothing delivered is exactly as wrong as the purchase case.
 */
export async function getInvoiceProgress(companyId: string, documentId: string) {
  const [doc] = await sql`
    select d.id, d.doc_type, d.due_date, d.gross_total, d.partner_id
      from document d where d.id = ${documentId} and d.company_id = ${companyId}`;
  if (!doc) return null;

  const match = await getMatchStatus(documentId);
  const matchLines = match?.lines ?? [];
  const billed = matchLines.reduce((t, l) => t + Number(l.qty), 0);
  const arrived = matchLines.reduce((t, l) => t + Number(l.settled), 0);
  const goodsOutstanding = Math.max(Math.round((billed - arrived) * 10000) / 10000, 0);
  const [unit] = await sql`
    select u.code from document_line dl
      join item i on i.id = dl.item_id
      join uom u on u.id = i.base_uom_id
     where dl.document_id = ${documentId} limit 1`;

  const paid = await getDocumentOutstanding(documentId);

  /**
   * When the goods were expected. An invoice has no delivery date of its own,
   * so this is the order's, where the goods were ordered — and nothing at all
   * where they were not. An invented date would make a supplier look late on
   * a promise nobody recorded them making.
   */
  const orderType = doc.doc_type === "SALES_INVOICE" ? "SALES_ORDER" : "PURCHASE_ORDER";
  const [anyOrder] = await sql`
    select o.doc_no, o.due_date from document o
     where o.company_id = ${companyId} and o.doc_type = ${orderType}
       and o.partner_id = ${doc.partner_id} and o.status = 'POSTED'
       and exists (select 1 from v_order_outstanding v
                    where v.order_id = o.id and v.outstanding > 0)
     order by o.due_date nulls last limit 1`;

  const tasks = await sql`
    select t.aspect, t.task, t.due_date, u.name as responsible, u.initials
      from document_task t
      left join app_user u on u.id = t.responsible_id
     where t.document_id in (${versionsOf(documentId)}) and t.done_at is null`;
  const forAspect = (a: string) =>
    (tasks as any[]).find((t) => t.aspect === a) ?? null;

  const today = new Date(new Date().toDateString());
  const asDate = (v: unknown) => (v ? new Date(String(v)) : null);
  const goodsDue = asDate(anyOrder?.due_date);
  const payDue = asDate(doc.due_date);

  return {
    unit: unit?.code ?? null,
    goods: {
      outstanding: goodsOutstanding,
      billed,
      arrived,
      /**
       * Goods are counted against this invoice only where a receipt names it.
       * A shipment received against the order instead is invisible from here,
       * which is why the card says so rather than letting "100 outstanding"
       * be read as the supplier owing another hundred. The cure is the same
       * relationship receipts and orders now have, applied to invoices — not
       * a rule here that guesses which goods were for which bill.
       */
      unmatched: arrived === 0 && billed > 0,
      expectedDate: anyOrder?.due_date ? String(anyOrder.due_date) : null,
      expectedFrom: anyOrder?.doc_no ?? null,
      overdue: goodsOutstanding > 0 && !!goodsDue && goodsDue < today,
      ...(forAspect("GOODS") ?? {}),
    },
    payment: {
      outstanding: paid,
      total: Number(doc.gross_total),
      dueDate: doc.due_date ? String(doc.due_date) : null,
      overdue: paid > 0 && !!payDue && payDue < today,
      ...(forAspect("PAYMENT") ?? {}),
    },
  };
}

/**
 * Sales invoices marked "to deliver" with goods still to go, line by line.
 *
 * "Still to go" used to mean no delivery existed at all. Two things followed
 * from that. An invoice for 1,000 with 100 delivered vanished from the list
 * with 900 undelivered — the customer is owed 900 units and the screen said
 * there was nothing to do. And because the test never looked at the
 * delivery's status, voiding that delivery did not bring the invoice back:
 * the goods were on the shelf again, the invoice was still billed, and
 * nothing anywhere said so.
 *
 * Remaining is derived through the same matcher the ledger settles with, so
 * what this offers and what a delivery can actually fulfil are the same
 * quantities. Voided deliveries are not deliveries.
 */
/**
 * Everything the delivering screen needs about one sales invoice.
 *
 * The mirror of getBillReceiptContext, and deliberately not a copy of it.
 * The two sides ask different questions of the same shape:
 *
 *   A receipt is told what the goods cost by the bill, and the cost is the
 *   figure that matters. A delivery is told what the customer is charged by
 *   the invoice, and that price is not what the goods cost — the cost is
 *   drawn FIFO from the lots actually on the shelf, at posting, and cannot be
 *   known here. Showing the selling price in a "unit cost" column would be
 *   the delivery screen's version of the error the receipt screen was fixed
 *   for.
 *
 *   A receipt adds to stock and can always do so. A delivery takes stock away
 *   and can run out, so what is on hand at this location is part of the
 *   answer rather than a detail.
 *
 *   And a line may not be ours to ship at all. Consigned goods are held, not
 *   owned, and they come from a separate pool that a sale must draw
 *   explicitly — so the screen has to say which pool each line will take
 *   from rather than let the difference pass silently.
 */
export async function getInvoiceDeliveryContext(companyId: string, invoiceId: string) {
  const [inv] = await sql`
    select d.id, d.doc_no, d.doc_date, d.partner_id, d.location_id, d.to_deliver,
           p.code as partner_code, p.name as partner_name,
           l.code as location_code, l.name as location_name
      from document d
      join business_partner p on p.id = d.partner_id
      left join location l on l.id = d.location_id
     where d.id = ${invoiceId} and d.company_id = ${companyId}
       and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED'`;
  if (!inv) return null;

  const own = await sql`
    select dl.id, dl.item_id, dl.base_qty as qty, dl.net_amount as net,
           -- Per piece, like the quantity: an invoice in cartons keeps a carton price.
           dl.unit_price / coalesce(nullif(dl.conversion_factor, 0), 1) as unit_price, dl.foc_reason_id, dl.source_line_id, dl.is_consignment,
           i.code as item_code, i.name as item_name, u.code as uom_code
      from document_line dl
      join item i on i.id = dl.item_id
      join uom u on u.id = i.base_uom_id
     where dl.document_id = ${invoiceId} and i.is_stocked
     order by dl.line_no`;
  if (own.length === 0) return null;

  const delivered = await sql`
    select dl.item_id, dl.base_qty as qty, dl.source_line_id
      from document_line dl
      join document d on d.id = dl.document_id
     where d.company_id = ${companyId}
       and d.doc_type = 'DELIVERY'
       and d.status = 'POSTED'
       and d.source_document_id = ${invoiceId}
     order by d.posting_date, d.doc_no, dl.line_no`;

  const draw = grirMatcher(own as unknown as MatchableLine[]);
  const gone = new Map<string, number>();
  for (const d of delivered) {
    for (const t of draw(d.item_id, Number(d.qty), d.source_line_id).taken) {
      gone.set(t.lineId, (gone.get(t.lineId) ?? 0) + t.qty);
    }
  }

  // The order line behind each invoice line, where the invoice was raised
  // from one, and where that order line stands now.
  const orderLineIds = own.map((l: any) => l.source_line_id).filter(Boolean);
  const orderLines = orderLineIds.length === 0 ? [] : await sql`
    select ol.id as order_line_id, ol.item_id,
           fn_current_document(o.id) as order_id, o.doc_no as order_no,
           v.ordered, v.fulfilled, v.outstanding
      from document_line ol
      join document o on o.id = ol.document_id
      left join v_order_outstanding v
             on v.order_id = fn_current_document(o.id) and v.item_id = ol.item_id
     where ol.id = any(${orderLineIds})
       and o.doc_type = 'SALES_ORDER'`;
  const byOrderLine = new Map(orderLines.map((r: any) => [r.order_line_id, r]));

  // What is actually on the shelf where this invoice ships from. Asked per
  // item rather than assumed: the delivery is refused without it, and finding
  // that out after typing a quantity is the wrong moment.
  const itemIds = [...new Set(own.map((l: any) => l.item_id as string))];
  const onHand = inv.location_id ? await sql`
    select i as item_id, fn_qty_on_hand(${companyId}, i, ${inv.location_id})::float as qty
      from unnest(${itemIds}::uuid[]) as i` : [];
  const stock = new Map(onHand.map((r: any) => [r.item_id as string, Number(r.qty)]));

  const lines = own.map((l: any) => {
    const sent = gone.get(l.id) ?? 0;
    const ol = l.source_line_id ? byOrderLine.get(l.source_line_id) : null;
    return {
      lineId: l.id as string,
      itemId: l.item_id as string,
      itemCode: l.item_code as string,
      itemName: l.item_name as string,
      uomCode: (l.uom_code ?? null) as string | null,
      invoicedQty: Number(l.qty),
      deliveredQty: round4ish(sent),
      remainingQty: round4ish(Number(l.qty) - sent),
      // What the customer is charged. Shown as the price it is, never as a
      // cost: the cost is drawn FIFO at posting from the lots on the shelf.
      unitPrice: Number(l.unit_price),
      isFree: !!l.foc_reason_id,
      // Which reason makes it free. The screen said "free of charge" and sent
      // nothing, so the engine charged ordinary cost of sales instead of the
      // expense account that reason resolves to — a giveaway booked as a sale
      // with no revenue against it.
      focReasonId: (l.foc_reason_id ?? null) as string | null,
      // Held rather than owned, and drawn from its own pool.
      consigned: !!l.is_consignment,
      onHand: stock.get(l.item_id as string) ?? 0,
      orderLineId: (l.source_line_id ?? null) as string | null,
      orderId: (ol?.order_id ?? null) as string | null,
      orderNo: (ol?.order_no ?? null) as string | null,
      orderOrdered: ol ? Number(ol.ordered ?? 0) : null,
      orderFulfilled: ol ? Number(ol.fulfilled ?? 0) : null,
      orderRemaining: ol ? Number(ol.outstanding ?? 0) : null,
    };
  });

  return {
    id: inv.id as string,
    docNo: inv.doc_no as string,
    docDate: String(inv.doc_date),
    partnerId: inv.partner_id as string,
    partnerCode: inv.partner_code as string,
    partnerName: inv.partner_name as string,
    locationId: (inv.location_id ?? null) as string | null,
    locationCode: (inv.location_code ?? null) as string | null,
    locationName: (inv.location_name ?? null) as string | null,
    lines,
  };
}

export async function getPendingDeliveryLines(companyId: string, invoiceId: string | null = null, db: Sql = sql) {
  const docs = await db`
    select inv.id, inv.doc_no, inv.doc_date, inv.partner_id, inv.location_id, inv.ar_on_handover, inv.driver_id, inv.courier_id,
           coalesce(inv.recipient, p.name) as partner_name, p.phone, inv.doc_type = 'FREE_GOODS' as free
      from document inv
      left join business_partner p on p.id = inv.partner_id
     where inv.company_id = ${companyId} and inv.doc_type in ('SALES_INVOICE', 'FREE_GOODS')
       and inv.to_deliver and inv.status = 'POSTED' ${invoiceId ? db`and inv.id = ${invoiceId}` : db``}
       -- Only those with something of an item still to go: every invoice ever sent later stays marked to_deliver.
       and exists (select 1 from document_line il join item ii on ii.id = il.item_id and ii.is_stocked
                    where il.document_id = inv.id
                    group by il.item_id
                   having sum(il.base_qty) > 0.00005 + coalesce((
                     select sum(v.qty) from v_goods_sent v where v.invoice_id = inv.id and v.item_id = il.item_id), 0))
     order by inv.doc_date`;
  if (docs.length === 0) return [];

  const ids = docs.map((d: any) => d.id);

  // Only stocked lines: a service line on a to-deliver invoice has nothing
  // to ship, and counting it would keep the invoice on the list forever.
  const lines = await db`
    select dl.id, dl.document_id, dl.item_id, dl.base_qty as qty, dl.net_amount as net,
           dl.unit_price, dl.foc_reason_id, i.code as item_code, i.name as item_name,
           bu.code as base, iu.code as pack, dl.conversion_factor::float as factor, i.tracks_serial as serial
      from document_line dl
      join item i on i.id = dl.item_id
      join uom bu on bu.id = i.base_uom_id
      left join uom iu on iu.id = dl.entered_uom_id
     where dl.document_id = any(${ids}) and i.is_stocked
     order by dl.line_no`;

  // What has left the warehouse for them: out with a driver counts, brought back or lost does not (0300).
  const delivered = await db`
    select invoice_id, item_id, sum(qty) as qty, source_line_id from v_goods_sent
     where invoice_id = any(${ids}) group by invoice_id, item_id, source_line_id having sum(qty) > 0
     order by source_line_id nulls last`;

  const byDoc = (rows: any, key: string) => {
    const m = new Map<string, any[]>();
    for (const r of rows) (m.get(r[key]) ?? m.set(r[key], []).get(r[key])!).push(r);
    return m;
  };
  const linesOf = byDoc(lines, "document_id"), sentOf = byDoc(delivered, "invoice_id");

  return docs
    .map((d: any) => {
      const own = linesOf.get(d.id) ?? [];
      const draw = grirMatcher(own as unknown as MatchableLine[]);
      const gone = new Map<string, number>();

      for (const del of sentOf.get(d.id) ?? []) {
        for (const t of draw(del.item_id, Number(del.qty), del.source_line_id).taken) {
          gone.set(t.lineId, (gone.get(t.lineId) ?? 0) + t.qty);
        }
      }

      const open = own
        .map((l: any) => ({
          lineId: l.id,
          itemId: l.item_id,
          itemCode: l.item_code,
          itemName: l.item_name,
          focReasonId: l.foc_reason_id as string | null,
          base: l.base as string, pack: l.pack as string | null, factor: l.factor as number, serial: !!l.serial,
          qty: Math.round((Number(l.qty) - (gone.get(l.id) ?? 0)) * 10000) / 10000,
        }))
        .filter((l) => l.qty > 0);

      return { ...d, lines: open, some_sent: gone.size > 0 };
    })
    .filter((d: any) => d.lines.length > 0);
}

/** The same, counted, for the list that only shows how much is outstanding. */
export async function getPendingDeliveries(companyId: string) {
  const pending = await getPendingDeliveryLines(companyId);
  return pending.map((d: any) => ({
    id: d.id, doc_no: d.doc_no, doc_date: d.doc_date, partner_name: d.partner_name,
    lines: d.lines.length, location_id: d.location_id as string, ar_on_handover: !!d.ar_on_handover,
    total_qty: d.lines.reduce((s: number, l: any) => s + l.qty, 0),
    goods: d.lines.map((l: any) => ({ item: l.itemName as string, counted: soldAs(l.qty, l) })) as Goods[],
  }));
}

/**
 * Reserved and incoming quantity per item, for the stock position — demand
 * committed but not yet delivered (sales orders and to-deliver invoices),
 * and supply committed but not yet received (purchase orders).
 */
/** Every movement of one item, oldest first — a stock card. */
/**
 * The stock ledger, for one item or for everything.
 *
 * Null itemId is every item — a log rather than a stock card. The two read
 * differently on purpose: a running balance belongs to one item, and adding
 * shirts to tins would produce a column of numbers that mean nothing.
 *
 * Dates are inclusive on both ends, because a person asking for September
 * means the whole of it.
 */
/**
 * How fast an item actually leaves, per warehouse.
 *
 * Deliveries only, net of customer returns. Not every outflow is demand: a
 * transfer moves goods between our own shelves and a stocktake write-off is
 * stock that was never there. Counting those would let one adjustment of a
 * hundred and sixty units teach the system to buy a hundred and sixty more.
 *
 * Returned as the total issued over the window rather than a rate, because
 * the window is the caller's choice and a rate hides how much it rests on —
 * three units over ninety days is not the same claim as three over three.
 */
/**
 * Profit matched to the units that earned it.
 *
 * Not revenue for a period set against whatever cost the period happened to
 * release — that is the reconciliation report, and it answers a different
 * question. This follows each invoice line to the goods it billed and takes
 * what those goods actually cost, layer by layer.
 *
 *   invoice line
 *     -> source_line_id, the delivery line it names            (exact)
 *     -> else the linked delivery, same item                   (by item)
 *     -> else nothing                                          (unmatched)
 *
 * stock_lot_consumption is where the truth is: it records which FIFO layers
 * a movement drew on and at what cost. So the cost of a line is a sum of
 * real layers, never an average across a catalogue.
 *
 * Where an invoice bills only part of what was delivered, the cost is
 * apportioned by quantity across that delivery's own consumption. That is
 * still the cost of those goods — not a blended figure from elsewhere — but
 * it is apportioned, and the report says so rather than implying exactness
 * it does not have.
 *
 * Nothing that cannot be matched is quietly given a cost. It is returned
 * unmatched and counted, because a margin invented from nothing is worse
 * than a gap somebody can see.
 */
export async function getMatchedProfitability(
  companyId: string, from: string, to: string, locationId?: string | null,
) {
  return sql`
    with line_cost as (
      -- What a delivery line actually cost, from the layers it consumed.
      select sm.document_line_id as line_id,
             sum(slc.qty * slc.unit_cost) as cost,
             sum(slc.qty) as qty
        from stock_lot_consumption slc
        join stock_movement sm on sm.id = slc.stock_movement_id
       where slc.company_id = ${companyId} and sm.document_line_id is not null
       group by sm.document_line_id
    ),
    inv as (
      select dl.id, dl.item_id, dl.base_qty, dl.net_amount,
             dl.source_line_id, d.id as invoice_id, d.source_document_id
        from document_line dl
        join document d on d.id = dl.document_id
       where d.company_id = ${companyId}
         and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED'
         and d.posting_date >= ${from}::date and d.posting_date < ${to}::date
         -- The warehouse the invoice line was raised against.
         and (${locationId ?? null}::uuid is null
              or dl.location_id = ${locationId ?? null})
    ),
    found as (
      select inv.*,
             coalesce(named.cost, byitem.cost)     as src_cost,
             coalesce(named.qty,  byitem.qty)      as src_qty,
             case when named.cost is not null then 'exact'
                  when byitem.cost is not null then 'by item'
                  else 'unmatched' end             as basis
        from inv
        left join lateral (
              select lc.cost, lc.qty from line_cost lc
               where lc.line_id = inv.source_line_id
        ) named on true
        left join lateral (
              /*
               * Both directions.
               *
               * An invoice raised against a delivery names it in
               * source_document_id. An invoice raised first — billed ahead
               * of shipping — is named BY the delivery instead, and looking
               * only one way reported those as wholly unmatched even though
               * the goods had since gone out.
               */
              select sum(lc.cost) as cost, sum(lc.qty) as qty
                from line_cost lc
                join document_line ddl on ddl.id = lc.line_id
                join document dd on dd.id = ddl.document_id
               where ddl.item_id = inv.item_id
                 and dd.doc_type = 'DELIVERY' and dd.status = 'POSTED'
                 and (dd.id = inv.source_document_id
                      or dd.source_document_id = inv.invoice_id)
        ) byitem on true
    ),
    returned as (
      /*
       * Goods that came back.
       *
       * A sales return is its own document type, and its movement is an
       * inflow — it creates lots rather than consuming them — so neither
       * half of the matching above can see it. Left out, a product sold
       * eight and returned three reported the profit of eight.
       *
       * Both sides are reversed together. The cost is the movement's own,
       * because the engine returns stock at the cost the original sale
       * drew it out at rather than at today's, so what comes off is what
       * went on.
       */
      select dl.item_id,
             -dl.base_qty                  as base_qty,
             -dl.net_amount                as net_amount,
             'return'                      as basis,
             -coalesce((select sum(sm.total_cost) from stock_movement sm
                         where sm.document_line_id = dl.id), 0) as cost,
             -dl.net_amount                as revenue_matched,
             false                         as part_shipped
        from document_line dl
        join document d on d.id = dl.document_id
       where d.company_id = ${companyId}
         and d.doc_type = 'SALES_RETURN' and d.status = 'POSTED'
         and d.posting_date >= ${from}::date and d.posting_date < ${to}::date
         and (${locationId ?? null}::uuid is null
              or dl.location_id = ${locationId ?? null})
    ),
    costed as (
      /*
       * Only the units that have both a price and a cost are matched.
       *
       * Ten invoiced against six delivered is six units of trade and four
       * units of promise. Scaling the six units' cost up to ten would
       * invent cost for goods still on the shelf; leaving all ten unmatched
       * would throw away a margin that is genuinely known. So the matched
       * quantity is the lesser of the two, revenue is taken in that
       * proportion, and the rest is reported unmatched.
       */
      select f.item_id, f.base_qty, f.net_amount, f.basis,
             case when f.src_cost is null then null
                  else f.src_cost
                       * (least(f.base_qty, f.src_qty) / nullif(f.src_qty, 0))
             end as cost,
             case when f.src_cost is null then 0
                  else f.net_amount
                       * (least(f.base_qty, f.src_qty) / nullif(f.base_qty, 0))
             end as revenue_matched,
             coalesce(f.src_qty, 0) < f.base_qty as part_shipped
        from found f
      union all
      select item_id, base_qty, net_amount, basis, cost, revenue_matched, part_shipped
        from returned
    )
    select i.id, i.code, i.name, u.code as uom_code,
           to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS') as photo_version,
           sum(c.base_qty)                                   as qty,
           sum(c.net_amount)                                 as revenue,
           sum(c.cost)                                       as cost,
           /*
            * Margin over the matched part only, and null when nothing
            * matched.
            *
            * Coalescing an absent cost to nought made an unmatched line
            * read as pure profit — 5,000 of revenue showing a 5,000 margin
            * because the goods had not shipped yet. A hundred per cent
            * margin is a more dangerous lie than a negative one: nobody
            * questions good news.
            */
           nullif(sum(c.revenue_matched), 0)                 as revenue_matched,
           case when sum(c.revenue_matched) = 0 then null
                else sum(c.revenue_matched) - coalesce(sum(c.cost), 0)
           end                                               as margin,
           count(*) filter (where c.basis = 'exact')::int     as n_exact,
           count(*) filter (where c.basis = 'by item')::int   as n_by_item,
           count(*) filter (where c.basis = 'unmatched')::int as n_unmatched,
           count(*) filter (where c.basis = 'return')::int    as n_returned,
           count(*) filter (where c.part_shipped)::int        as n_part_shipped,
           sum(c.net_amount - c.revenue_matched)              as revenue_unmatched,
           (select jsonb_agg(jsonb_build_object('a', attr.name, 'o', o.name)
                             order by coalesce(iva.sort_order, 0), attr.name)
              from item_variant_option ivo
              join variant_option o on o.id = ivo.option_id
              join variant_attribute attr on attr.id = o.attribute_id
              left join item_variant_attribute iva
                     on iva.item_id = i.parent_item_id and iva.attribute_id = attr.id
             where ivo.item_id = i.id) as variant
      from costed c
      join item i on i.id = c.item_id
      join uom u on u.id = i.base_uom_id
     group by i.id, i.code, i.name, u.code, i.photo_updated_at
     order by (coalesce(sum(c.revenue_matched), 0)
               - coalesce(sum(c.cost), 0)) desc`;
}

/**
 * What each item earned and what it cost, over a period.
 *
 * Revenue is dl.net_amount on a posted sales invoice — the same expression
 * getTopItems uses, so the two screens cannot disagree about what a product
 * sold for. Cost is what the stock ledger actually released: total_cost on
 * the movements a delivery made, which is the figure the COGS posting is
 * built from and therefore ties to the profit and loss exactly.
 *
 * A FULL JOIN, deliberately. Revenue lives on the invoice and cost on the
 * delivery, and they are not always the same document or even the same
 * month — bill in September, ship in October, and the two halves land in
 * different windows. An inner join would quietly drop those rows and show
 * a tidy, wrong answer. Here they appear with one side empty, which is the
 * truth and is worth seeing.
 */
export async function getVariantProfitability(
  companyId: string, from: string, to: string, locationId?: string | null,
) {
  return sql`
    with revenue as (
      select dl.item_id, sum(dl.base_qty) as qty_sold,
             sum(coalesce(dl.revenue_amount, dl.net_amount)) as revenue
        from document_line dl
        join document d on d.id = dl.document_id
       where d.company_id = ${companyId}
         and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED'
         and d.posting_date >= ${from}::date and d.posting_date < ${to}::date
         and (${locationId ?? null}::uuid is null
              or dl.location_id = ${locationId ?? null})
       group by dl.item_id
    ),
    cost as (
      select sm.item_id, sum(-sm.qty) as qty_shipped,
             sum(-sm.total_cost) as cogs
        from stock_movement sm
        join document d on d.id = sm.document_id
       where sm.company_id = ${companyId}
         and d.doc_type = 'DELIVERY' and d.status = 'POSTED' and sm.qty < 0
         -- Given free with no sale: an expense, not what a sale cost (0299).
         and not exists (select 1 from document f where f.id = d.source_document_id and f.doc_type = 'FREE_GOODS')
         and sm.movement_date >= ${from}::date and sm.movement_date < ${to}::date
         and (${locationId ?? null}::uuid is null
              or sm.location_id = ${locationId ?? null})
       group by sm.item_id
    )
    select i.id, i.code, i.name, i.parent_item_id,
           p.code as parent_code, p.name as parent_name,
           u.code as uom_code,
           coalesce(r.qty_sold, 0)  as qty_sold,
           coalesce(r.revenue, 0)   as revenue,
           coalesce(c.qty_shipped, 0) as qty_shipped,
           coalesce(c.cogs, 0)      as cogs,
           coalesce(r.revenue, 0) - coalesce(c.cogs, 0) as margin,
           to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS') as photo_version,
           json_agg(json_build_object('a', attr.name, 'o', o.name)
                    order by coalesce(iva.sort_order, 0), attr.name)
             filter (where o.id is not null) as variant
      from revenue r
      full join cost c on c.item_id = r.item_id
      join item i on i.id = coalesce(r.item_id, c.item_id)
      join uom u on u.id = i.base_uom_id
      left join item p on p.id = i.parent_item_id
      left join item_variant_option ivo on ivo.item_id = i.id
      left join variant_option o on o.id = ivo.option_id
      left join variant_attribute attr on attr.id = o.attribute_id
      left join item_variant_attribute iva
             on iva.item_id = i.parent_item_id and iva.attribute_id = attr.id
     where i.company_id = ${companyId}
     group by i.id, i.code, i.name, i.parent_item_id, p.code, p.name, u.code,
              r.qty_sold, r.revenue, c.qty_shipped, c.cogs, i.photo_updated_at
     order by (coalesce(r.revenue, 0) - coalesce(c.cogs, 0)) desc`;
}

/**
 * How long what is on the shelf has been sitting there.
 *
 * Read from the open FIFO layers, which is the only place that knows when
 * a particular unit arrived — an item's on-hand figure is a single number
 * and cannot say whether it is last week's delivery or last year's.
 *
 * Because it reads the same layers the costing does, it reconciles with
 * stock on hand by construction, in quantity and in value. That is the
 * point: an aging report that does not add up to the stock figure is two
 * answers to one question.
 *
 * Consigned goods are absent, and should be: they sit in consignment_lot,
 * they are somebody else's, and no capital of ours is tied up in them.
 *
 * The average age is weighted by value rather than by units, because the
 * question behind this report is how much money has been sitting still.
 */
export async function getInventoryAging(
  companyId: string, locationId?: string | null,
) {
  return sql`
    with layers as (
      select l.item_id,
             l.qty_remaining as qty,
             l.qty_remaining * l.unit_cost as value,
             -- received_date is a timestamptz; both sides go to a local
             -- date first, or the subtraction is an interval and the cast
             -- fails. Yangon, like every other date this app computes.
             ((now() at time zone 'Asia/Yangon')::date
                - (l.received_date at time zone 'Asia/Yangon')::date) as age,
             l.received_date
        from v_stock_lot_open l
       where l.company_id = ${companyId} and l.qty_remaining > 0
         and (${locationId ?? null}::uuid is null
              or l.location_id = ${locationId ?? null})
    )
    select i.id, i.code, i.name, u.code as uom_code,
           to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS') as photo_version,
           sum(x.qty) as qty, sum(x.value) as value,
           to_char(min(x.received_date) at time zone 'Asia/Yangon', 'YYYY-MM-DD') as oldest,
           max(x.age) as oldest_days,
           round(sum(x.age * x.value) / nullif(sum(x.value), 0)) as avg_age,
           sum(x.value) filter (where x.age <= 30)                as v0,
           sum(x.value) filter (where x.age > 30 and x.age <= 60) as v30,
           sum(x.value) filter (where x.age > 60 and x.age <= 90) as v60,
           sum(x.value) filter (where x.age > 90 and x.age <= 180) as v90,
           sum(x.value) filter (where x.age > 180)                as v180,
           /*
            * A subquery, not a join.
            *
            * Joining the variant tables here multiplied every lot by the
            * number of attributes the item has — a shirt with a size and a
            * colour counted its stock twice, and the report stopped adding
            * up to the stock figure. Reconciling against v_stock_on_hand is
            * what caught it.
            */
           (select jsonb_agg(jsonb_build_object('a', attr.name, 'o', o.name)
                             order by coalesce(iva.sort_order, 0), attr.name)
              from item_variant_option ivo
              join variant_option o on o.id = ivo.option_id
              join variant_attribute attr on attr.id = o.attribute_id
              left join item_variant_attribute iva
                     on iva.item_id = i.parent_item_id
                    and iva.attribute_id = attr.id
             where ivo.item_id = i.id) as variant
      from layers x
      join item i on i.id = x.item_id
      join uom u on u.id = i.base_uom_id
     where i.company_id = ${companyId}
     group by i.id, i.code, i.name, u.code, i.photo_updated_at
     order by round(sum(x.age * x.value) / nullif(sum(x.value), 0)) desc nulls last`;
}

export async function getConsumptionRate(companyId: string, days: number) {
  // A counter sale moves its own stock (the retail invoice issues it), so
  // SALES_INVOICE belongs here beside DELIVERY — without it every till sale
  // was invisible to replenishment. The mirror that voids a document is left
  // out with the original it undoes.
  return sql`
    select sm.item_id, sm.location_id, sum(-sm.qty) as issued
      from stock_movement sm
      join document d on d.id = sm.document_id
     where sm.company_id = ${companyId}
       and d.doc_type in ('SALES_INVOICE', 'DELIVERY', 'SALES_RETURN')
       and d.status = 'POSTED' and d.reverses_document_id is null
       and sm.movement_date >= ((now() at time zone 'Asia/Yangon')::date - ${days}::int)
     group by sm.item_id, sm.location_id
    having sum(-sm.qty) > 0`;
}

/**
 * How long a supplier actually takes, measured rather than typed.
 *
 * The gap between the day an order was placed and the day the goods landed,
 * for the last ten receipts that answered one of their orders. Same reason
 * the purchase price is not kept on the item master: a figure somebody
 * typed once is a second source of truth, and it goes stale the first time
 * the supplier gets slower without telling anyone.
 *
 * Quantity-weighted, which is the answer to the partial-receipt question:
 * a supplier who sends 90% in five days and the last 10% in thirty is not
 * a five-day supplier (first receipt flatters them) nor a thirty-day one
 * (final receipt condemns them). Weighting by how much actually arrived on
 * each date is the only reading that does not bias in one direction.
 *
 * Calendar days throughout, here and in every date this app computes. A
 * working-day convention would need a holiday calendar the app does not
 * have, and half the arithmetic would silently use the other convention.
 *
 * A cancelled remainder contributes nothing: only receipts that happened
 * are measured, so an order closed short is measured on what arrived.
 *
 * ADVISORY ONLY. This never sets the lead time a suggestion uses — that
 * comes from what somebody configured. It is here so a manager can see
 * their expectation drifting from reality and decide what to do about it.
 *
 * Both ways a receipt can answer an order are counted, the same as
 * everywhere else, and the named route is skipped where a link already
 * speaks for it so one receipt is not measured twice. A receipt dated
 * before its own order is somebody backdating, and is left out rather than
 * contributing a negative lead time.
 */
/**
 * The recorded exceptions, with what they are an exception to.
 *
 * The supplier's own figure travels alongside so a screen can show what
 * the override is overriding — "21 days where they usually take 14" is a
 * sentence somebody can check; "21 days" alone is not.
 */
export async function getSupplierItems(companyId: string) {
  return sql`
    select si.id, si.supplier_id, si.item_id, si.lead_time_days,
           si.supplier_sku, si.note,
           bp.code as supplier_code, bp.name as supplier_name,
           bp.lead_time_days as supplier_default_days,
           i.code as item_code, i.name as item_name
      from supplier_item si
      join business_partner bp on bp.id = si.supplier_id
      join item i on i.id = si.item_id
     where si.company_id = ${companyId}
     order by bp.code, i.code`;
}

export async function getSupplierLeadTimes(companyId: string) {
  return sql`
    with pairs as (
      select po.partner_id, (gr.doc_date - po.doc_date)::int as days,
             gl.base_qty as qty, gr.doc_date
        from document gr
        join document_line gl on gl.document_id = gr.id
        join document_line ol on ol.id = gl.source_line_id
        join document po on po.id = ol.document_id
       where gr.company_id = ${companyId}
         and gr.doc_type = 'GOODS_RECEIPT' and gr.status = 'POSTED'
         and po.doc_type = 'PURCHASE_ORDER'
         and not exists (
               select 1 from fulfilment_link fl2
                where fl2.fulfilment_line_id = gl.id
                  and fl2.order_line_id is not distinct from gl.source_line_id)
      union all
      select po.partner_id, (gr.doc_date - po.doc_date)::int as days,
             fl.qty as qty, gr.doc_date
        from fulfilment_link fl
        join document_line gl on gl.id = fl.fulfilment_line_id
        join document gr on gr.id = gl.document_id
        join document_line ol on ol.id = fl.order_line_id
        join document po on po.id = ol.document_id
       where fl.company_id = ${companyId}
         and gr.doc_type = 'GOODS_RECEIPT' and gr.status = 'POSTED'
         and po.doc_type = 'PURCHASE_ORDER'
    ),
    recent as (
      select partner_id, days, qty,
             row_number() over (partition by partner_id order by doc_date desc) as rn
        from pairs
       where days >= 0 and qty > 0
    )
    select partner_id,
           round(sum(days * qty) / nullif(sum(qty), 0))::int as observed_days,
           count(*)::int as sample
      from recent
     where rn <= 20
     group by partner_id`;
}

/**
 * Who last sold us this, and how long they take.
 *
 * There is no supplier on the item master, deliberately — the same reason
 * there is no purchase price there: it would be a second source of truth
 * that goes stale. Who supplies something is answered by who last did.
 *
 * The lead time falls back to the company's, so a suggestion still gets a
 * date to order by for an item nobody has ever bought.
 */
export async function getItemSupply(companyId: string) {
  return sql`
    select i.id as item_id,
           lp.partner_id as supplier_id,
           bp.code as supplier_code, bp.name as supplier_name,
           bp.lead_time_days as supplier_days,
           si.lead_time_days as item_days,
           si.moq, si.order_multiple
      from item i
      left join lateral (
            select d.partner_id
              from document_line dl
              join document d on d.id = dl.document_id
             where dl.item_id = i.id and d.company_id = i.company_id
               and d.doc_type in ('PURCHASE_INVOICE', 'GOODS_RECEIPT', 'PURCHASE_ORDER')
               and d.status = 'POSTED' and d.partner_id is not null
             order by d.doc_date desc, d.created_at desc
             limit 1
      ) lp on true
      left join business_partner bp on bp.id = lp.partner_id
      -- The exception, where somebody recorded one for this pairing.
      left join supplier_item si
             on si.company_id = i.company_id
            and si.supplier_id = lp.partner_id
            and si.item_id = i.id
     where i.company_id = ${companyId}`;
}

export async function getStockMovements(
  companyId: string,
  itemId: string | null,
  from?: string | null,
  to?: string | null,
  locs: string[] | null = null,
  categoryId: string | null = null,
) {
  return sql`
    select sm.id, sm.movement_date, sm.qty, sm.unit_cost, sm.total_cost,
           sm.batch_no, sm.expiry_date, sm.created_at,
           d.doc_no, d.doc_type, d.id as document_id,
           l.code as location_code, l.is_quarantine,
           i.code as item_code, i.name as item_name
      from stock_movement sm
      left join document d on d.id = sm.document_id
      join location l on l.id = sm.location_id
      join item i on i.id = sm.item_id
     where sm.company_id = ${companyId}
       -- A cost-layer split moves a phone onto a layer of its own, not
       -- anywhere: it is not stock coming or going, so it is not listed.
       and sm.kind is null
       ${locs ? sql`and sm.location_id = any(${locs})` : sql``}
       -- An item, or a model's variants: the model itself never moves (it
       -- cannot be on a document line), its variants are what moved.
       and (${itemId ?? null}::uuid is null
            or sm.item_id in (select ${itemId ?? null}::uuid union all select id from item where parent_item_id = ${itemId ?? null}))
       and (${categoryId}::uuid is null or i.item_group_id = ${categoryId})
       and (${from ?? null}::date is null or sm.movement_date >= ${from ?? null})
       and (${to ?? null}::date is null or sm.movement_date <= ${to ?? null})
     order by sm.movement_date, sm.created_at`;
}

/**
 * What the balance already was before the window opens.
 *
 * A stock card filtered to September that starts its running balance at
 * nought says the item was empty on the first, which is a different claim
 * from the one the filter made. The figure carried in is what makes the
 * column true.
 */
export async function getStockOpeningBalance(
  companyId: string, itemId: string, before: string, locs: string[] | null = null,
) {
  const [row] = await sql`
    select coalesce(sum(qty), 0) as qty
      from stock_movement
     where company_id = ${companyId}
       and item_id in (select ${itemId}::uuid union all select id from item where parent_item_id = ${itemId})
       and movement_date < ${before} ${locs ? sql`and location_id = any(${locs})` : sql``}`;
  return Number(row?.qty ?? 0);
}

/**
 * Order lines already on an invoice that names them, less what has gone against
 * that invoice. Those goods are the invoice's to hold (dispatched later, cash on
 * delivery) or left with it over the counter, so the order neither holds nor
 * offers them again.
 */
const orderInvoiced = (companyId: string, invoice: "SALES_INVOICE" | "PURCHASE_INVOICE") => sql`
  select fn_current_line(ol.id) as order_line_id, sum(greatest(il.base_qty - coalesce(g.qty, 0), 0)) as qty
    from document inv
    join document_line il on il.document_id = inv.id
    join document_line ol on ol.id = il.source_line_id
    join document o on o.id = ol.document_id and o.doc_type in ('SALES_ORDER', 'PURCHASE_ORDER')
    left join lateral (
          select sum(dl.base_qty) as qty from document_line dl join document d on d.id = dl.document_id
           where dl.source_line_id = il.id and d.status = 'POSTED' and d.doc_type in ('DELIVERY', 'GOODS_RECEIPT')
    ) g on true
   where inv.company_id = ${companyId} and inv.doc_type = ${invoice} and inv.status = 'POSTED'
   group by 1`;

/** Reserved stock, one rule for every shop: open sales orders, invoices waiting to go out, and phones held by IMEI. `itemIds` keeps it to those items (one product's page) instead of the whole catalogue. */
export async function getReservedQty(companyId: string, itemIds: string[] | null = null, db: Sql = sql) {
  return db`
    -- The last word on each order that was ever closed, as v_order_outstanding reads it.
    with closed as (
      select distinct on (c.order_id) c.order_id, c.is_open
        from (select fn_current_document(oc.document_id) as order_id, oc.is_open, oc.closed_at from order_closure oc) c
       order by c.order_id, c.closed_at desc
    ),
    so_remaining as (
      /*
       * What an open order still holds back.
       *
       * Both ways a delivery can answer an order line are counted, the same
       * way getOpenSalesOrders counts them: the line that names the order,
       * and a fulfilment_link written when somebody matched them up
       * afterwards. Only the first was subtracted here, so goods shipped
       * against a hand-matched order never released their reservation —
       * the order list called it fulfilled while the stock page went on
       * committing the stock, permanently.
       *
       * The named route is ignored where a link already speaks for the same
       * delivery line, or one delivery of twenty would be subtracted twice.
       *
       * greatest(..., 0) is per line: over-delivering one line does not free
       * stock reserved by another line of the same item.
       */
      select o.partner_id, ol.item_id, ol.location_id,
             sum(greatest(ol.base_qty - coalesce(d.delivered_qty, 0)
                                      - coalesce(fl.linked_qty, 0) - coalesce(oi.qty, 0), 0)) as qty
        from document o
        join document_line ol on ol.document_id = o.id
        -- Asked per order line: added up for every delivery there has ever been, it grows with the shop's history.
        left join lateral (
          select sum(dl.base_qty) as delivered_qty
            from document_line dl join document dd on dd.id = dl.document_id
           where dl.source_line_id = ol.id and dd.doc_type = 'DELIVERY' and dd.status = 'POSTED'
             and not exists (
                   select 1 from fulfilment_link fl2
                    where fl2.fulfilment_line_id = dl.id
                      and fl2.order_line_id is not distinct from dl.source_line_id)
        ) d on true
        left join (
              select order_line_id, sum(qty) as linked_qty
                from fulfilment_link group by order_line_id
        ) fl on fl.order_line_id = ol.id
        left join (${orderInvoiced(companyId, "SALES_INVOICE")}) oi on oi.order_line_id = ol.id
       where o.company_id = ${companyId} and o.doc_type = 'SALES_ORDER' and o.status = 'POSTED'
         ${itemIds ? sql`and ol.item_id = any(${itemIds}::uuid[])` : sql``}
         -- An order closed short is expecting nothing more, so it commits
         -- nothing more either.
         and not exists (select 1 from closed c where c.order_id = o.id and not c.is_open)
       group by o.partner_id, ol.item_id, ol.location_id
    ),
    -- Committed to a customer and not yet shipped. Per invoice and item,
    -- because "no delivery at all" both over-reserved (the whole invoice
    -- stayed reserved while nothing had shipped, which is right) and then
    -- under-reserved to nothing the moment one unit went out — releasing 900
    -- units that are still owed to that customer.
    invoice_billed as (
      select inv.id as inv_id, il.item_id, il.location_id, sum(il.base_qty) as qty
        from document inv
        join document_line il on il.document_id = inv.id
       where inv.company_id = ${companyId} and inv.doc_type in ('SALES_INVOICE', 'FREE_GOODS')
         and inv.to_deliver and inv.status = 'POSTED'
         ${itemIds ? sql`and il.item_id = any(${itemIds}::uuid[])` : sql``}
       group by inv.id, il.item_id, il.location_id
    ),
    invoice_shipped as (
      select d.source_document_id as inv_id, dl.item_id, sum(dl.base_qty) as qty
        from document d
        join document_line dl on dl.document_id = d.id
       where d.company_id = ${companyId} and d.doc_type = 'DELIVERY'
         and d.status = 'POSTED' and d.source_document_id in (select inv_id from invoice_billed)
         ${itemIds ? sql`and dl.item_id = any(${itemIds}::uuid[])` : sql``}
       group by d.source_document_id, dl.item_id
    ),
    -- Cash on delivery, with the driver: still the customer's, but in the
    -- Out for delivery bin and no longer in the warehouse. Held there, or the
    -- warehouse is short by goods that already left it.
    invoice_on_road as (
      select d.source_document_id as inv_id, m.item_id, m.location_id, sum(m.qty) as qty
        from location bin
        join stock_movement m on m.location_id = bin.id
        join document d on d.id = m.document_id
       where bin.company_id = ${companyId} and bin.is_transit
         and d.status = 'POSTED' and d.reverses_document_id is null
         and d.source_document_id in (select inv_id from invoice_billed)
       group by d.source_document_id, m.item_id, m.location_id
      having sum(m.qty) > 0
    ),
    invoice_pending as (
      select b.item_id, b.location_id,
             sum(greatest(b.qty - coalesce(s.qty, 0) - coalesce(r.qty, 0), 0)) as qty
        from invoice_billed b
        left join invoice_shipped s
               on s.inv_id = b.inv_id and s.item_id = b.item_id
        left join (select inv_id, item_id, sum(qty) as qty from invoice_on_road group by 1, 2) r
               on r.inv_id = b.inv_id and r.item_id = b.item_id
       group by b.item_id, b.location_id
    )
    select item_id, location_id, sum(qty) as reserved_qty
      from (select item_id, location_id, qty from so_remaining union all select * from invoice_pending
            union all select item_id, location_id, qty from invoice_on_road
            -- A phone put aside for somebody, or in repair: nobody else can be sold it.
            -- Put aside for a customer whose order already holds it, it is one phone, not two.
            union all select h.item_id, h.location_id,
                             greatest(h.qty - coalesce((select sum(r.qty) from so_remaining r where r.partner_id = h.partner_id
                                                           and r.item_id = h.item_id and r.location_id = h.location_id), 0), 0)
                        from (select h.partner_id, s.item_id, l.location_id, count(*) as qty
                                from stock_serial_hold h join stock_serial s on s.id = h.serial_id
                                join stock_lot l on l.id = s.stock_lot_id join location loc on loc.id = l.location_id
                               where h.company_id = ${companyId} and h.released_at is null and not loc.is_quarantine
                               group by h.partner_id, s.item_id, l.location_id) h) x
     where ${itemIds}::uuid[] is null or item_id = any(${itemIds}::uuid[])
     group by item_id, location_id
    having sum(qty) > 0`;
}

/**
 * What went out, day by day, over the last 91 days: one row per item,
 * location and day ago (0 = today). Replenishment sums it for the rate,
 * buckets it into 13 weeks for the variability behind safety stock and the
 * sparkline, and weighs it at cost for ABC. Same documents and the same
 * void rule as getConsumptionRate; read with the (company_id,
 * movement_date) index.
 */
export async function getDemandDays(companyId: string) {
  return sql`
    select sm.item_id, sm.location_id,
           ((now() at time zone 'Asia/Yangon')::date - sm.movement_date)::int as ago,
           sum(-sm.qty)::float as qty, sum(-sm.total_cost)::float as cost
      from stock_movement sm
      join document d on d.id = sm.document_id
     where sm.company_id = ${companyId}
       and sm.movement_date > (now() at time zone 'Asia/Yangon')::date - 91
       and sm.kind is null
       and d.doc_type in ('SALES_INVOICE', 'DELIVERY', 'SALES_RETURN')
       and d.status = 'POSTED' and d.reverses_document_id is null
     group by 1, 2, 3`;
}

/**
 * Every purchase order line still bringing something, with its order's
 * dates — what is incoming, and which of it is late. Outstanding is
 * worked out exactly as getIncomingQty does (both ways a receipt can
 * answer a line; closed orders expect nothing more).
 */
export async function getOpenPurchaseLines(companyId: string) {
  return sql`
    select o.id as order_id, o.doc_no, o.doc_date, o.due_date, o.partner_id,
           bp.name as supplier, ol.item_id, ol.location_id,
           greatest(ol.base_qty - coalesce(r.received_qty, 0)
                                - coalesce(fl.linked_qty, 0), 0)::float as outstanding
      from document o
      join document_line ol on ol.document_id = o.id
      left join business_partner bp on bp.id = o.partner_id
      left join (
        select dl.source_line_id, sum(dl.base_qty) as received_qty
          from document_line dl join document dd on dd.id = dl.document_id
         where dd.doc_type = 'GOODS_RECEIPT' and dd.status = 'POSTED'
           and not exists (
                 select 1 from fulfilment_link fl2
                  where fl2.fulfilment_line_id = dl.id
                    and fl2.order_line_id is not distinct from dl.source_line_id)
         group by dl.source_line_id
      ) r on r.source_line_id = ol.id
      left join (
            select order_line_id, sum(qty) as linked_qty
              from fulfilment_link group by order_line_id
      ) fl on fl.order_line_id = ol.id
     where o.company_id = ${companyId} and o.doc_type = 'PURCHASE_ORDER' and o.status = 'POSTED'
       and not exists (
             select 1 from v_order_outstanding v
              where v.order_id = o.id and v.is_closed)
       and ol.base_qty - coalesce(r.received_qty, 0) - coalesce(fl.linked_qty, 0) > 0
     order by o.due_date nulls last, o.doc_no`;
}

export async function getIncomingQty(companyId: string) {
  return sql`
    /*
     * What is still coming, counting both ways a receipt can answer a
     * purchase order line — the line that names it, and a fulfilment_link
     * written when the two were matched up afterwards.
     *
     * The same gap reservation had, in the other direction: goods already
     * on the shelf went on being counted as on their way. Overstated
     * incoming is the more dangerous half of the pair, because anything
     * deciding what to buy subtracts it and therefore orders too little.
     *
     * The named route is ignored where a link already speaks for the same
     * receipt line, or one receipt of twenty is subtracted twice.
     */
    select ol.item_id, ol.location_id,
           sum(greatest(ol.base_qty - coalesce(r.received_qty, 0)
                                    - coalesce(fl.linked_qty, 0), 0)) as incoming_qty
      from document o
      join document_line ol on ol.document_id = o.id
      left join (
        select dl.source_line_id, sum(dl.base_qty) as received_qty
          from document_line dl join document dd on dd.id = dl.document_id
         where dd.doc_type = 'GOODS_RECEIPT' and dd.status = 'POSTED'
           and not exists (
                 select 1 from fulfilment_link fl2
                  where fl2.fulfilment_line_id = dl.id
                    and fl2.order_line_id is not distinct from dl.source_line_id)
         group by dl.source_line_id
      ) r on r.source_line_id = ol.id
      left join (
            select order_line_id, sum(qty) as linked_qty
              from fulfilment_link group by order_line_id
      ) fl on fl.order_line_id = ol.id
     where o.company_id = ${companyId} and o.doc_type = 'PURCHASE_ORDER' and o.status = 'POSTED'
       -- A purchase order closed short is not bringing the rest.
       and not exists (
             select 1 from v_order_outstanding v
              where v.order_id = o.id and v.is_closed)
     group by ol.item_id, ol.location_id
    having sum(greatest(ol.base_qty - coalesce(r.received_qty, 0)
                                    - coalesce(fl.linked_qty, 0), 0)) > 0`;
}

/**
 * The brands the active catalogue actually carries. One brand (an Apple
 * shop) means brand tells nobody anything, so every filter, column and
 * report tab for it stays hidden; a second brand turns them all on.
 */
export const getBrandsInUse = cache(async (companyId: string) =>
  sql<{ id: string; code: string; name: string }[]>`
    select distinct b.id, b.code, b.name
      from item i
      left join item p on p.id = i.parent_item_id
      join brand b on b.id = coalesce(p.brand_id, i.brand_id)
     where i.company_id = ${companyId} and i.is_active
     order by b.name`);

export async function getBrands(companyId: string) {
  return sql`
    select id, code, name, name_my, is_active
      from brand
     where company_id = ${companyId}
     order by name`;
}

export async function getLocations(companyId: string) {
  return sql`
    select l.id, l.code, l.name, l.name_my, l.parent_id, l.is_stock_location, l.is_active,
           l.is_quarantine, l.is_transit, l.address, l.phone, l.price_level_id, p.name as parent_name
      from location l
      left join location p on p.id = l.parent_id
     where l.company_id = ${companyId}
     order by l.code`;
}

// -------------------------------------------------------- three statements --

/**
 * Revenue less COGS less expense, for a date range. `amount` is always
 * shown natural-positive per account — revenue's credit balance and an
 * expense's debit balance both read as a plain positive number, and the
 * three section totals combine with plain subtraction.
 */
/**
 * Branches: the top of the location tree. A branch is a site that holds no
 * stock itself and sits under nothing; the warehouses that do hold stock are
 * its children. Both live in `location` — they are separate rows in a
 * parent/child relationship, not one row playing two roles, so a branch can
 * hold many warehouses and a warehouse belongs to exactly one branch.
 */
export async function getBranches(companyId: string) {
  return sql`
    select b.id, b.code, b.name,
           count(w.id) filter (where w.is_stock_location)::int as warehouse_count
      from location b
      left join location w on w.parent_id = b.id
     where b.company_id = ${companyId} and b.parent_id is null and b.is_active
     group by b.id, b.code, b.name
     order by b.code`;
}

/**
 * Restricts a ledger query to one branch, or to everything when no branch is
 * chosen. A journal line carries the warehouse it happened at, so rolling up
 * to a branch means walking one step up the tree — and a line posted against
 * the branch itself (an expense booked centrally, say) counts as its own
 * branch, which is what coalesce(parent_id, id) says.
 */
export const UNASSIGNED_BRANCH = "none";

function branchFilter(branchId?: string | null) {
  return branchFilterOn(sql`jl`, branchId);
}

/**
 * Journal lines belonging to a void, left out of a ledger report.
 *
 * A void writes a mirror of the document it undoes, so the ledger carries
 * both: the original entry and an equal, opposite one. The balances are right
 * either way — the pair nets to nothing — but the debit and credit columns
 * count a 5,000 expense that no longer stands as 10,000 of movement, and the
 * account reads as three entries where one transaction happened.
 *
 * The pair is excluded together or not at all. Dropping one side alone would
 * leave debits unequal to credits, which is not an untidy report but a broken
 * one, and it is the hole migration 0023 closed from the other direction:
 * hiding a document without hiding what offsets it puts two reports out of
 * step and neither looks wrong.
 *
 * Which is why the dates must match. A document voided after its period
 * closed gets a reversal dated today (see lib/void.ts), so the two sit in
 * different periods: hiding both would rewrite a closed period's figures,
 * which is the one thing closing a period is for. When the dates differ, both
 * stay — the original where it always was, and the reversal in the period
 * that actually undid it.
 */
function liveEntriesOnly(showVoided?: boolean) {
  if (showVoided) return sql``;
  return sql`
    and not exists (
      select 1
        from document d0
        join document d1
          on d1.id = coalesce(d0.reversed_by_document_id, d0.reverses_document_id)
       where d0.id = je.source_id
         and d0.posting_date = d1.posting_date
    )`;
}

/**
 * The same rule against whichever alias the caller is using. A branch is a
 * top-level location and its warehouses are its children, so a line stamped
 * with a warehouse belongs to the branch above it — comparing the line's
 * location straight to a branch id matches nothing and reads as "this branch
 * has no activity", which is worse than an error.
 */
export function branchFilterOn(alias: ReturnType<typeof sql>, branchId?: string | null) {
  if (!branchId) return sql``;
  // Entries posted before the branch dimension was stamped carry no location
  // and belong to no branch. They still count in the consolidated company
  // figures, so without a way to see them the branches would silently fail to
  // add up to the company total and there would be nothing on screen saying
  // why. This makes that remainder selectable instead of invisible.
  if (branchId === UNASSIGNED_BRANCH) return sql`and ${alias}.location_id is null`;
  return sql`and exists (
          select 1 from location w
           where w.id = ${alias}.location_id
             and coalesce(w.parent_id, w.id) = ${branchId})`;
}

/**
 * How much activity carries no branch at all, so a report can say so.
 *
 * This is the difference between the company total and the branches added
 * together, and a report that shows the first two without the third is asking
 * to be disbelieved: MAIN plus MDY comes to less than the company, and the
 * screen offers no account of where the rest went. Opening balances carry no
 * branch at all, and a voucher could be posted without one, so the remainder
 * is real rather than theoretical.
 */
export async function getUnassignedBranchActivity(companyId: string) {
  const [r] = await sql`
    select count(*)::int as lines,
           coalesce(sum(case when jl.base_amount > 0 then jl.base_amount else 0 end), 0) as debits
      from journal_line jl
      join journal_entry je on je.id = jl.journal_entry_id
      -- Left, not inner: history from before the branch dimension can have an
      -- entry and no document, and it is exactly what this figure is for.
      left join document d on d.journal_entry_id = je.id
     where jl.company_id = ${companyId} and jl.location_id is null
       -- A document that has been reversed, and the reversal itself, are not
       -- activity belonging to no branch: together they net to nothing on
       -- every account. Counting them would mean the one repair available
       -- for a branchless entry — reverse it, post it again naming the
       -- branch — made this figure worse, since the mirror image of a
       -- branchless line is another branchless line. The same reason 0070
       -- takes reversed documents out of the open items.
       --
       -- Keyed on the document because that is where a void is recorded:
       -- journal_entry has reverses_entry_id and reversed_by_entry_id and
       -- voidDocument sets neither, so testing those matched nothing at all.
       and (d.id is null
            or (d.status <> 'REVERSED' and d.reverses_document_id is null))`;
  return { lines: Number(r?.lines ?? 0), debits: Number(r?.debits ?? 0) };
}

/**
 * The chart itself — every account, postable or not, with its parent.
 *
 * The statements group by account_type and list postable accounts flat, which
 * throws away the structure the chart already has: 4000 Sales and 4100 Other
 * Income both sit under 4-SA, and the Selling and Administration expenses are
 * separate groups under 6-EX. A reader looking for "what did administration
 * cost" had to add the rows up themselves.
 *
 * Returned whole rather than joined into the figures, because a group with no
 * postings in the period still has to exist for its children to hang from —
 * and because both statements need the same tree.
 */
export async function getAccountTree(companyId: string) {
  return sql`
    select id, code, name, parent_id, account_type, is_postable
      from account
     where company_id = ${companyId}
     order by code`;
}

export async function getIncomeStatement(
  companyId: string, from: string, to: string, branchId?: string | null
) {
  return sql`
    select a.id, a.code, a.name, a.account_type,
           case when fn_is_debit_normal(a.account_type)
                then sum(jl.base_amount) else -sum(jl.base_amount) end as amount
      from journal_line jl
      join journal_entry je on je.id = jl.journal_entry_id
      join account a on a.id = jl.account_id
     where jl.company_id = ${companyId}
       and a.account_type in ('REVENUE', 'COGS', 'EXPENSE')
       and je.entry_date between ${from}::date and ${to}::date
       ${branchFilter(branchId)}
     group by a.id, a.code, a.name, a.account_type
    having sum(jl.base_amount) <> 0
     order by a.account_type, a.code`;
}

/**
 * The income statement's accounts split by month, quarter or year
 * (2026-11-28): the same lines as getIncomeStatement, each with the period
 * it fell in, for the comparison view. One read for every column.
 */
export async function getIncomeStatementByPeriod(
  companyId: string, from: string, to: string, grain: "month" | "quarter" | "year", branchId?: string | null
) {
  return sql`
    select a.id, to_char(date_trunc(${grain}, je.entry_date), 'YYYY-MM-DD') as period,
           case when fn_is_debit_normal(a.account_type)
                then sum(jl.base_amount) else -sum(jl.base_amount) end as amount
      from journal_line jl
      join journal_entry je on je.id = jl.journal_entry_id
      join account a on a.id = jl.account_id
     where jl.company_id = ${companyId}
       and a.account_type in ('REVENUE', 'COGS', 'EXPENSE')
       and je.entry_date between ${from}::date and ${to}::date
       ${branchFilter(branchId)}
     group by a.id, 2, a.account_type
    having sum(jl.base_amount) <> 0` as unknown as Promise<{ id: string; period: string; amount: string }[]>;
}

/**
 * Revenue by calendar month for the trailing `months` months, including
 * months with no postings at all — a chart needs the empty gaps to show a
 * true trend rather than silently compressing the x-axis to whichever
 * months happened to have activity.
 */
/**
 * Monthly revenue, ending at `anchor`'s month and reaching `months` back.
 *
 * The anchor exists so that picking one month to look at does not reduce the
 * chart to a single bar: the month sits at the right-hand end of half a
 * year, which is the only way a figure for it means anything.
 */
export async function getRevenueTrend(
  companyId: string, months: number = 6, anchor: string | null = null,
) {
  return sql`
    with anchor as (
      select date_trunc('month', coalesce(${anchor}::date, fn_shop_today())) as m
    ),
    months as (
      select (select m from anchor) - (n || ' months')::interval as month
        from generate_series(0, ${months} - 1) as n
    ),
    monthly_revenue as (
      select date_trunc('month', je.entry_date) as month,
             sum(-jl.base_amount) as revenue
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
        join account a on a.id = jl.account_id
       where jl.company_id = ${companyId}
         and a.account_type = 'REVENUE'
       group by date_trunc('month', je.entry_date)
    )
    select to_char(m.month, 'YYYY-MM') as month, coalesce(r.revenue, 0) as revenue
      from months m
      left join monthly_revenue r on r.month = m.month
     order by m.month`;
}

/**
 * Best-selling items by revenue over one window, sales invoices only
 * (returns not netted out).
 *
 * `from` is inclusive and `to` exclusive, both first-of-month, so a month
 * belongs to exactly one window and no invoice is counted twice at a
 * boundary.
 */
export async function getTopItems(
  companyId: string, from: string, to: string, limit: number = 6,
) {
  return sql`
    select i.id, i.code, i.name,
           sum(dl.base_qty) as qty,
           sum(coalesce(dl.revenue_amount, dl.net_amount)) as revenue
      from document_line dl
      join document d on d.id = dl.document_id
      join item i on i.id = dl.item_id
     where d.company_id = ${companyId}
       and d.doc_type = 'SALES_INVOICE'
       and d.status = 'POSTED' and not d.at_cost
       and d.posting_date >= ${from}::date and d.posting_date < ${to}::date
     group by i.id, i.code, i.name
     order by revenue desc
     limit ${limit}`;
}

/**
 * The same revenue as getTopItems, gathered by the category each item is
 * filed under — same document filter, same date window, same basis — so the
 * pie and the ranked list beside it can never tell different stories about
 * one month's trading.
 *
 * Items filed under nothing are their own slice rather than dropped: a
 * category chart that silently omits revenue is worse than one that shows
 * where the filing has not been done.
 */
export async function getTopCategories(
  companyId: string, from: string, to: string, limit: number = 6,
) {
  return sql`
    select coalesce(g.id::text, 'none')          as id,
           coalesce(g.name, 'Uncategorised')     as name,
           sum(dl.base_qty)                      as qty,
           sum(coalesce(dl.revenue_amount, dl.net_amount))                    as revenue
      from document_line dl
      join document d on d.id = dl.document_id
      join item i on i.id = dl.item_id
      left join item_group g on g.id = i.item_group_id
     where d.company_id = ${companyId}
       and d.doc_type = 'SALES_INVOICE'
       and d.status = 'POSTED' and not d.at_cost
       and d.posting_date >= ${from}::date and d.posting_date < ${to}::date
     group by 1, 2
     having sum(coalesce(dl.revenue_amount, dl.net_amount)) > 0
     order by revenue desc
     limit ${limit}`;
}

/**
 * Revenue by the region the customer is in.
 *
 * Invoice totals rather than line amounts, because a region is a property of
 * the customer rather than of the goods — the whole invoice was sold there,
 * delivery charge included.
 *
 * Customers with no region set are one honest bucket rather than being
 * dropped: a map of where the money came from that quietly omits half of it
 * is worse than one that says how much is unaccounted for.
 */
/**
 * Customers who owe more than they are allowed to.
 *
 * A limit is not only a gate on the next sale: a customer can pass it by
 * standing still while a payment fails to arrive, or by a delivery going out
 * against an old order. Nothing blocks that, so the dashboard has to say it.
 */
/**
 * What is on the shelf, batch by batch, for the items that keep lots.
 *
 * One row per batch per warehouse, with the earliest expiry first — the
 * order the goods should actually leave in, so the list reads as a picking
 * order rather than as a filing cabinet.
 *
 * Only tracked items appear. An item that keeps no batches has nothing to
 * say here, and padding the result with a "no batch" row for every other
 * item would make the common case pay for the rare one.
 */
export async function getStockBatches(companyId: string) {
  return sql`
    select l.item_id, l.location_id, loc.code as location_code,
           l.batch_no,
           to_char(l.expiry_date, 'YYYY-MM-DD')        as expiry_date,
           (l.expiry_date - fn_shop_today())              as days_left,
           sum(l.qty_received
               - coalesce((select sum(c.qty) from stock_lot_consumption c
                            where c.lot_id = l.id), 0))  as qty
      from stock_lot l
      join item i on i.id = l.item_id
      join location loc on loc.id = l.location_id
     where l.company_id = ${companyId} and i.tracks_batch
     group by l.item_id, l.location_id, loc.code, l.batch_no, l.expiry_date
    having sum(l.qty_received
               - coalesce((select sum(c.qty) from stock_lot_consumption c
                            where c.lot_id = l.id), 0)) > 0.0001
     order by l.expiry_date nulls last, l.batch_no`;
}

/**
 * Stock on hand by how much shelf life it has left.
 *
 * Value at cost rather than quantity: a hundred units of something cheap and
 * ten of something dear are not the same problem, and the figure a
 * distributor acts on is what the write-off would cost.
 *
 * Returns nothing at all for a company that tracks no expiry, which is what
 * lets the screen hide the whole card rather than draw an empty one — most
 * of a trading catalogue never expires, and a permanent zero is a question
 * nobody asked being kept on the screen forever.
 */
export async function getExpiryBands(companyId: string, locs: string[] | null = null) {
  return sql`
    select ${expiryBand()} as band, count(*)::int as batches,
           sum(o.qty_remaining) as qty, sum(o.qty_remaining * o.unit_cost) as value
      from v_stock_lot_open o join item i on i.id = o.item_id
     where o.company_id = ${companyId} and i.tracks_batch and i.tracks_expiry and o.expiry_date is not null
       ${locs ? sql`and o.location_id = any(${locs})` : sql``}
     group by 1`;
}

/** An open layer's shelf-life band; `o` is v_stock_lot_open. */
const expiryBand = () => sql`case
  when o.expiry_date < fn_shop_today() then 'EXPIRED' when o.expiry_date <= fn_shop_today() + 30 then 'D0_30'
  when o.expiry_date <= fn_shop_today() + 60 then 'D31_60' when o.expiry_date <= fn_shop_today() + 90 then 'D61_90' else 'OVER_90' end`;

export type ExpiringLot = {
  lot_id: string; item_id: string; code: string; name: string; category: string; batch_no: string | null;
  expiry_date: string; days_left: number; qty: number; value: number; warehouse: string;
  receipt_id: string | null; receipt_no: string | null; receipt_type: string | null; received: string | null;
  supplier: string | null; bills: { id: string; no: string }[];
};

/**
 * The same layers one by one, with the paper each came in on. Goods moved
 * between warehouses, returned or counted in sit on a layer of their own: they
 * name the receipt their batch first came in on, where there is one. The
 * purchase invoice is found from either side, as a bill may be entered before
 * its receipt or after it.
 */
export async function getExpiringStock(companyId: string, locs: string[] | null, band: string | null) {
  return await sql`
    select o.lot_id, i.id as item_id, i.code, i.name, coalesce(gp.name, g.name) as category, o.batch_no,
           to_char(o.expiry_date, 'YYYY-MM-DD') as expiry_date, (o.expiry_date - fn_shop_today())::int as days_left,
           o.qty_remaining::float as qty, (o.qty_remaining * o.unit_cost)::float as value, loc.name as warehouse,
           d.id as receipt_id, d.doc_no as receipt_no, d.doc_type as receipt_type, to_char(d.posting_date, 'YYYY-MM-DD') as received,
           bp.name as supplier, coalesce(b.bills, '[]'::json) as bills
      from v_stock_lot_open o
      join item i on i.id = o.item_id
      join item_group g on g.id = i.item_group_id left join item_group gp on gp.id = g.parent_id
      join location loc on loc.id = o.location_id
      join stock_lot l on l.id = o.lot_id
      left join stock_movement m on m.id = l.stock_movement_id
      left join document md on md.id = m.document_id
      left join lateral (
        select m1.document_id, m1.document_line_id
          from stock_lot l1 join stock_movement m1 on m1.id = l1.stock_movement_id
          join document d1 on d1.id = m1.document_id and d1.doc_type = 'GOODS_RECEIPT' and d1.status = 'POSTED'
         where md.doc_type is distinct from 'GOODS_RECEIPT'
           and l1.company_id = o.company_id and l1.item_id = o.item_id and l1.batch_no = o.batch_no and l1.expiry_date = o.expiry_date
         order by l1.received_date, l1.id limit 1) f on true
      left join document d on d.id = coalesce(f.document_id, m.document_id)
      left join document_line r on r.id = coalesce(f.document_line_id, m.document_line_id)
      left join business_partner bp on bp.id = d.partner_id
      left join lateral (
        select json_agg(json_build_object('id', x.id, 'no', x.doc_no) order by x.doc_no) as bills
          from (select distinct bd.id, bd.doc_no from document_line bl join document bd on bd.id = bl.document_id
                 where (bl.source_line_id = r.id or bl.id = r.source_line_id)
                   and bd.doc_type = 'PURCHASE_INVOICE' and bd.status = 'POSTED') x) b on true
     where o.company_id = ${companyId} and i.tracks_batch and i.tracks_expiry and o.expiry_date is not null
       ${locs ? sql`and o.location_id = any(${locs})` : sql``}
       ${band ? sql`and ${expiryBand()} = ${band}` : sql``}
     order by o.expiry_date, i.name` as unknown as ExpiringLot[];
}

/**
 * The layers an issue would draw, in the order the engine draws them.
 *
 * Ordered identically to the picking query in lib/posting.ts — earliest
 * expiry first, nulls before dates, then oldest received. That is the whole
 * value of it: a preview ordered any other way would show the picker one
 * batch and hand the customer another.
 *
 * Untracked layers are included, with a null batch, because on a tracked
 * item they are the stock that leaves first and a preview that hid them
 * would be wrong about the next hundred units.
 */
export async function getPickOrder(companyId: string) {
  return sql`
    select l.item_id, l.location_id, l.batch_no,
           to_char(l.expiry_date, 'YYYY-MM-DD') as expiry_date,
           sum(l.qty_received
               - coalesce((select sum(c.qty) from stock_lot_consumption c
                            where c.lot_id = l.id), 0)) as qty
      from stock_lot l
      join item i on i.id = l.item_id
     where l.company_id = ${companyId} and i.tracks_batch
     group by l.item_id, l.location_id, l.batch_no, l.expiry_date,
              l.received_date, l.created_at
    having sum(l.qty_received
               - coalesce((select sum(c.qty) from stock_lot_consumption c
                            where c.lot_id = l.id), 0)) > 0.0001
     order by l.expiry_date asc nulls first, l.received_date, l.created_at`;
}

/** The same, per item, for the list beneath the bands. */
export async function getExpiryByItem(companyId: string) {
  return sql`
    select l.item_id,
           min(l.expiry_date - fn_shop_today())::int as soonest_days,
           count(*) filter (where l.expiry_date < fn_shop_today())::int as expired_batches,
           sum((l.qty_received
                - coalesce((select sum(c.qty) from stock_lot_consumption c
                             where c.lot_id = l.id), 0)) * l.unit_cost)
             filter (where l.expiry_date < fn_shop_today())             as expired_value
      from stock_lot l
      join item i on i.id = l.item_id
     where l.company_id = ${companyId}
       and i.tracks_batch and i.tracks_expiry and l.expiry_date is not null
       and (l.qty_received
            - coalesce((select sum(c.qty) from stock_lot_consumption c
                         where c.lot_id = l.id), 0)) > 0.0001
     group by l.item_id`;
}

/**
 * The price list: every item, and what it sells for at each level today.
 *
 * "Today" because a price is a dated series — the latest one that had begun
 * by now is the one a voucher fills in. Earlier rows stay where they are,
 * describing the invoices raised under them.
 */
export async function getPriceList(companyId: string) {
  // One row per product, unit and level (0236): the piece, then each pack
  // smallest first, each with today's price and every dated price before it,
  // newest first, as they were. item_price is read once, grouped, rather
  // than looked up again for every cell.
  return sql`
    with h as (
      select item_id, price_level_id, uom_id,
             (array_agg(price order by valid_from desc) filter (where valid_from <= fn_shop_today()))[1] as price,
             (array_agg(valid_from order by valid_from desc) filter (where valid_from <= fn_shop_today()))[1] as valid_from
        from item_price
       where company_id = ${companyId}
       group by item_id, price_level_id, uom_id
    ), log as (
      -- Every save (0260), a same-day replacement included: newest effective
      -- date first, and within a day the latest save first.
      select c.item_id, c.price_level_id, c.uom_id,
             count(*)::int as prices,
             json_agg(json_build_object('price', c.price::float, 'old', c.old_price::float, 'from', to_char(c.valid_from, 'YYYY-MM-DD'),
                                        'note', c.note, 'who', coalesce(u.name, u.email),
                                        -- Back-filled by 0260 (shop midnight, no one): the save time is not known.
                                        'at', case when c.actor_id is null and c.changed_at = c.valid_from::timestamp at time zone coalesce(co.timezone, 'Asia/Yangon')
                                                   then null else c.changed_at end)
                      order by c.valid_from desc, c.changed_at desc) as history
        from item_price_change c
        join company co on co.id = c.company_id
        left join app_user u on u.id = c.actor_id
       where c.company_id = ${companyId}
       group by c.item_id, c.price_level_id, c.uom_id
    ), un as (
      select i.id as item_id, i.base_uom_id as uom_id, 1::float as factor, true as is_base
        from item i where i.company_id = ${companyId} and i.is_active
         and not exists (select 1 from item c where c.parent_item_id = i.id)
         -- Bought for the business, never sold: nothing to price (0267).
         and not exists (select 1 from item_group g where g.id = i.item_group_id and g.purchase_only)
      union all
      select iu.item_id, iu.uom_id, iu.factor::float, false
        from item_uom iu join item i on i.id = iu.item_id
       where i.company_id = ${companyId} and i.is_active
         and not exists (select 1 from item c where c.parent_item_id = i.id)
         and not exists (select 1 from item_group g where g.id = i.item_group_id and g.purchase_only)
    )
    select i.id as item_id, i.code, i.name, i.base_uom_id, i.parent_item_id,
           (select p.name from item p where p.id = i.parent_item_id) as model_name,
           un.uom_id, u.code as uom_code, un.factor, un.is_base, bu.code as base_code,
           pl.id as level_id, pl.name as level_name, pl.sort_order,
           h.price, to_char(h.valid_from, 'YYYY-MM-DD') as valid_from,
           coalesce(log.prices, 0) as prices, log.history
      from un
      join item i on i.id = un.item_id
      join uom u on u.id = un.uom_id
      join uom bu on bu.id = i.base_uom_id
      cross join price_level pl
      left join h on h.item_id = un.item_id and h.price_level_id = pl.id and h.uom_id = un.uom_id
      left join log on log.item_id = un.item_id and log.price_level_id = pl.id and log.uom_id = un.uom_id
     where pl.company_id = ${companyId}
     order by i.code, un.factor, pl.sort_order`;
}

export async function getOverCreditLimit(companyId: string) {
  return sql`
    select partner_id, partner_code, partner_name,
           credit_limit, exposure, exposure - credit_limit as over
      from v_customer_credit
     where company_id = ${companyId}
       and credit_limit is not null
       and exposure > credit_limit
     order by exposure - credit_limit desc`;
}

export async function getRevenueByRegion(companyId: string, from: string, to: string) {
  return sql`
    select coalesce(p.region, 'Region not set') as name,
           coalesce(p.region, 'none')           as id,
           sum(d.net_total)                     as revenue,
           count(*)::int                        as invoices
      from document d
      join business_partner p on p.id = d.partner_id
     where d.company_id = ${companyId}
       and d.doc_type = 'SALES_INVOICE' and d.opening_batch_id is null and not d.at_cost
       and d.status = 'POSTED' and d.reverses_document_id is null
       and d.posting_date >= ${from}::date and d.posting_date < ${to}::date
     group by 1, 2
     having sum(d.net_total) > 0
     order by revenue desc`;
}

/**
 * Revenue by the branch each sale was made at — the retail counterpart of
 * getRevenueByRegion. A sale is posted against a warehouse, so it rolls up one
 * step to its branch (a sale booked at the branch itself is its own branch),
 * the same walk getBranches and the ledger filters use.
 *
 * `locs` is the set of locations the reader may see (seenLocations), or null
 * for all of them: somebody limited to one branch must not be handed the
 * others' takings by a chart.
 */
export async function getRevenueByBranch(
  companyId: string, from: string, to: string, locs: string[] | null = null,
) {
  return sql`
    select br.id::text as id, br.name as name,
           sum(d.net_total) as revenue,
           count(*)::int    as invoices
      from document d
      join location l  on l.id  = d.location_id
      join location br on br.id = coalesce(l.parent_id, l.id)
     where d.company_id = ${companyId}
       and d.doc_type = 'SALES_INVOICE' and d.opening_batch_id is null and not d.at_cost
       and d.status = 'POSTED' and d.reverses_document_id is null
       and d.posting_date >= ${from}::date and d.posting_date < ${to}::date
       ${locs ? sql`and d.location_id = any(${locs})` : sql``}
     group by 1, 2
     having sum(d.net_total) > 0
     order by revenue desc`;
}

/**
 * Money received in the window, by the cash or bank account it went into.
 *
 * Every tender at the till — and every later collection from a customer — is
 * a posted customer receipt whose journal entry debits one cash or bank
 * account. Grouping by that account is what tells KBZPay from AYA Pay from
 * MMQR from cash: each is simply an account, so a shop that keeps one per
 * wallet gets the breakdown with no extra data, and one that keeps a single
 * "bank" account sees a single slice.
 *
 * Voided receipts are skipped (only POSTED documents count), and `locs` limits
 * the reader to the locations they may see.
 */
export async function getReceiptsByAccount(
  companyId: string, from: string, to: string, locs: string[] | null = null,
) {
  return sql`
    -- By payment channel (0141); a receipt from before channels by its account.
    -- Refunds count against their channel: the cash line is the money's own sign.
    select coalesce(pc.id, a.id)::text as id, coalesce(pc.name, a.name) as name,
           sum(jl.base_amount) as revenue,
           count(distinct d.id)::int as receipts
      from document d
      join journal_line jl on jl.journal_entry_id = d.journal_entry_id
      join account a on a.id = jl.account_id and a.is_cash_account
      left join payment_channel pc on pc.id = d.payment_channel_id
     where d.company_id = ${companyId}
       and d.doc_type in ('CUSTOMER_RECEIPT', 'CUSTOMER_REFUND')
       and d.status = 'POSTED' and d.reverses_document_id is null
       and d.posting_date >= ${from}::date and d.posting_date < ${to}::date
       ${locs ? sql`and d.location_id = any(${locs})` : sql``}
     group by 1, 2
     having sum(jl.base_amount) > 0
     order by revenue desc`;
}

/** Best customers by revenue over the trailing `months` months, sales invoices only. */
export async function getTopCustomers(companyId: string, months: number = 6, limit: number = 6) {
  return sql`
    select p.id, p.code, p.name,
           sum(d.net_total) as revenue,
           count(*)::int as invoices
      from document d
      join business_partner p on p.id = d.partner_id
     where d.company_id = ${companyId}
       and d.doc_type = 'SALES_INVOICE' and d.opening_batch_id is null and not d.at_cost
       and d.status = 'POSTED' and d.reverses_document_id is null
       and d.posting_date >= date_trunc('month', fn_shop_today()) - (${months} - 1 || ' months')::interval
     group by p.id, p.code, p.name
     order by revenue desc
     limit ${limit}`;
}

/**
 * Item/location pairs needing attention: below a configured reorder point,
 * OR sitting at zero or negative on hand regardless of whether anyone ever
 * configured one — a stockout is alarming on its own, not only once someone
 * has gotten around to setting a threshold. v_stock_on_hand excludes any
 * item/location that nets to exactly zero movement and value (it reads as
 * "never stocked here", not "stocked out"), so this reads the raw movement
 * ledger directly for the out-of-stock half of the check instead.
 */
export async function getLowStock(companyId: string) {
  return sql`
    with stock as (
      select item_id, location_id, sum(qty) as qty_on_hand
        from stock_movement
       where company_id = ${companyId}
       group by item_id, location_id
    ),
    keys as (
      select item_id, location_id from item_reorder where company_id = ${companyId}
      union
      select s.item_id, s.location_id
        from stock s
        join item i on i.id = s.item_id
       where i.company_id = ${companyId} and i.is_stocked and i.is_active
    )
    select i.id as item_id, i.code as item_code, i.name as item_name,
           l.id as location_id, l.code as location_code,
           coalesce(s.qty_on_hand, 0) as qty_on_hand,
           r.min_qty,
           case when r.min_qty is not null and coalesce(s.qty_on_hand, 0) < r.min_qty
                then 'below_reorder' else 'out_of_stock' end as reason
      from keys k
      join item i on i.id = k.item_id
      join location l on l.id = k.location_id
      left join stock s on s.item_id = k.item_id and s.location_id = k.location_id
      left join item_reorder r on r.item_id = k.item_id and r.location_id = k.location_id and r.company_id = ${companyId}
     where (r.min_qty is not null and coalesce(s.qty_on_hand, 0) < r.min_qty)
        or coalesce(s.qty_on_hand, 0) <= 0
     order by (case when r.min_qty is not null then r.min_qty - coalesce(s.qty_on_hand, 0)
                     else -coalesce(s.qty_on_hand, 0) end) desc`;
}

/** Every configured reorder point, for the management list on the Stock page — not just the ones currently violated. */
export async function getReorderPoints(companyId: string) {
  return sql`
    select r.id, r.item_id, r.location_id, r.min_qty, r.max_qty, r.method, r.safety_qty,
           i.code as item_code, i.name as item_name,
           l.code as location_code
      from item_reorder r
      join item i on i.id = r.item_id
      join location l on l.id = r.location_id
     where r.company_id = ${companyId}
     order by i.code, l.code`;
}

/**
 * Asset/liability/equity balances as of a date, cumulative from inception —
 * a balance sheet is a snapshot, not a period. Revenue/COGS/expense accounts
 * are never closed to equity here, so their cumulative net (through asOf)
 * is folded in as a "Retained earnings" line — without it Assets would not
 * equal Liabilities + Equity.
 */
/**
 * Every account's balance before `from` and its movement in each period to
 * `to` (2026-11-28), raw debit-positive, for the balance sheet's comparison:
 * the column for a period is the opening plus every movement up to it. One
 * read whatever the number of columns. Revenue and expense come too — their
 * running net is the unclosed earnings each column folds into equity.
 */
export async function getBalanceSheetByPeriod(
  companyId: string, from: string, to: string, grain: "month" | "quarter" | "year", branchId?: string | null
) {
  return sql`
    select a.id, a.code, a.name, a.account_type,
           case when je.entry_date < ${from}::date then 'open'
                else to_char(date_trunc(${grain}, je.entry_date), 'YYYY-MM-DD') end as period,
           sum(jl.base_amount) as raw
      from journal_line jl
      join journal_entry je on je.id = jl.journal_entry_id
      join account a on a.id = jl.account_id
     where jl.company_id = ${companyId}
       and je.entry_date <= ${to}::date
       ${branchFilter(branchId)}
     group by a.id, a.code, a.name, a.account_type, 5
    having sum(jl.base_amount) <> 0` as unknown as Promise<{ id: string; code: string; name: string; account_type: string; period: string; raw: string }[]>;
}

/**
 * The clearing and tax accounts (2026-11-28): GR/IR, landed cost and trade-in
 * clearing, goods shipped not invoiced, input and output tax. The exported
 * statements fold them into "Other current assets / liabilities" rather than
 * giving each a line of its own.
 */
export async function getClearingAndTaxAccounts(companyId: string): Promise<string[]> {
  const rows = await sql`select account_id from system_account
    where company_id = ${companyId} and role ~ '(CLEARING|TAX|SHIPPED_NOT_INVOICED)'`;
  return rows.map((r) => r.account_id as string);
}

export async function getBalanceSheet(companyId: string, asOf: string, branchId?: string | null) {
  const [rows, netIncomeRows] = await Promise.all([
    sql`
      select a.id, a.code, a.name, a.account_type,
             case when fn_is_debit_normal(a.account_type)
                  then sum(jl.base_amount) else -sum(jl.base_amount) end as amount
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
        join account a on a.id = jl.account_id
       where jl.company_id = ${companyId}
         and a.account_type in ('ASSET', 'LIABILITY', 'EQUITY')
         and je.entry_date <= ${asOf}::date
         ${branchFilter(branchId)}
       group by a.id, a.code, a.name, a.account_type
      having sum(jl.base_amount) <> 0
       order by a.account_type, a.code`,
    sql`
      select coalesce(-sum(jl.base_amount), 0) as net_income
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
        join account a on a.id = jl.account_id
       where jl.company_id = ${companyId}
         and a.account_type in ('REVENUE', 'COGS', 'EXPENSE')
         and je.entry_date <= ${asOf}::date
         ${branchFilter(branchId)}`,
  ]);

  return { rows, netIncome: Number(netIncomeRows[0]?.net_income ?? 0) };
}

/**
 * Every classified piece of cash movement in a period: one row per cash line
 * per contra line of its entry, with the category and section it counts
 * under and its share of the cash. The statement sums these; the drill-down
 * lists them. One definition, so a line on the statement and the
 * transactions shown behind it cannot disagree.
 *
 * Each cash movement counted once. Joining every cash line to every contra
 * line and summing the contra repeated the entry once per cash line: Dr Cash
 * 60,000 + Dr Bank 40,000 / Cr Capital 100,000 reported 200,000 of financing
 * inflow against 100,000 of actual cash. So the amount is the cash line's own
 * movement, apportioned across the entry's contra lines in proportion to
 * them. The parts always add back to the cash line.
 *
 * Attributed by the OTHER side of the entry rather than the cash side, and
 * cash-to-cash contra lines excluded, so internal transfers are not counted.
 */
/**
 * An entry of the opening batch (2026-12-12). Opening balances are not cash
 * flows: their cash is the cash the business already had, so it counts in the
 * beginning balance and none of their lines is a receipt, payment or change in
 * working capital — even when the cutover falls inside the period shown.
 */
export const openingEntry = (je: ReturnType<typeof sql>) =>
  sql`exists (select 1 from document y where y.journal_entry_id = ${je}.id and y.opening_batch_id is not null)`;

/**
 * The fixed-asset part of what is owed to suppliers (2026-12-12, IAS 7.16(a),
 * 7.43). An asset bought on a purchase invoice (0265: Dr asset, Cr supplier)
 * is no cash flow when bought; paying for it is investing, not "paid to
 * suppliers". One row per supplier line of a purchase invoice that carries
 * asset lines, of a payment allocated to one, or of a reversal of either:
 * that line times the asset share of the invoice (or of what the payment
 * settled). Everything else owed to suppliers stays operating.
 */
export const capexPayables = (companyId: string) => sql`
  with inv as (
    select d.id as doc_id, d.journal_entry_id, sum(jl.base_amount) as capex
      from journal_line jl
      join account a on a.id = jl.account_id and a.cash_flow_class = 'INVESTING'
      join document d on d.journal_entry_id = jl.journal_entry_id
                     and d.doc_type = 'PURCHASE_INVOICE' and d.reverses_document_id is null
     where jl.company_id = ${companyId} and jl.base_amount > 0
     group by d.id, d.journal_entry_id
  ),
  inv_ratio as (
    select i.doc_id, least(i.capex / nullif(-(select sum(jl.base_amount) from journal_line jl join account a on a.id = jl.account_id
                                               where jl.journal_entry_id = i.journal_entry_id and a.subledger = 'SUPPLIER'), 0), 1) as r
      from inv i
  ),
  pay as (
    select pa.payment_id as doc_id, sum(pa.base_amount * ir.r) as paid
      from payment_allocation pa join inv_ratio ir on ir.doc_id = pa.invoice_id
     where pa.company_id = ${companyId}
     group by pa.payment_id
  ),
  pay_ratio as (
    select p.doc_id, least(p.paid / nullif((select sum(jl.base_amount) from journal_line jl join account a on a.id = jl.account_id
                                             where jl.journal_entry_id = d.journal_entry_id and a.subledger = 'SUPPLIER'), 0), 1) as r
      from pay p join document d on d.id = p.doc_id
  ),
  ratio as (select doc_id, r from inv_ratio where r > 0 union all select doc_id, r from pay_ratio where r > 0)
  select jl.id as line_id, jl.journal_entry_id as entry_id, jl.account_id, jl.base_amount * x.r as amount
    from document d
    join ratio x on x.doc_id = coalesce(d.reverses_document_id, d.id)
    join journal_line jl on jl.journal_entry_id = d.journal_entry_id
    join account a on a.id = jl.account_id and a.subledger = 'SUPPLIER'
   where d.company_id = ${companyId}`;

/** Cash and bank, and what restates foreign cash at month end (0275): the cash a cash flow statement explains. */
const isCash = sql`(a.is_cash_account or a.is_bank_account or a.cash_flow_class = 'CASH')`;
const fxAccounts = (companyId: string) => sql`
  select account_id from system_account
   where company_id = ${companyId} and role in ('FX_GAIN', 'FX_LOSS', 'FX_UNREALISED_GAIN', 'FX_UNREALISED_LOSS', 'FX_UNREALISED_CASH')`;
/** The direct statement's line for it: after the net change, in section 'fx'. */
export const FX_EFFECT = "Effect of exchange rate changes on cash";

/** The disposal gain and loss accounts, counted with the sale only in an entry that removes a fixed asset. */
const faGainLoss = (companyId: string) => sql`
  select gain_account_id as id from fa_setting where company_id = ${companyId} and gain_account_id is not null
  union select loss_account_id from fa_setting where company_id = ${companyId} and loss_account_id is not null`;

function cashFlowPieces(companyId: string, from: string, to: string, branchId?: string | null) {
  return sql`
    with cash_line as (
      select jl.id, jl.journal_entry_id, jl.base_amount, jl.location_id, jl.account_id
        from journal_line jl
        join account a on a.id = jl.account_id
       where jl.company_id = ${companyId}
         and ${isCash}
    ),
    contra as (
      select jl.id as line_id, jl.journal_entry_id, jl.base_amount, a.account_type, a.cash_flow_class,
             a.id in (${fxAccounts(companyId)}) as fx,
             -- A gain or loss on disposal is part of the sale's proceeds (IAS 7.16(b)).
             case when a.id in (${faGainLoss(companyId)}) then exists (
               select 1 from journal_line j2 join account a2 on a2.id = j2.account_id
                where j2.journal_entry_id = jl.journal_entry_id and a2.indirect_role = 'FIXED_ASSET') else false end as disposal
        from journal_line jl
        join account a on a.id = jl.account_id
       where jl.company_id = ${companyId}
         and not ${isCash}
    ),
    capex as (${capexPayables(companyId)}),
    contra_total as (
      -- fx_only: the entry is cash and exchange lines only — cash exchanged or
      -- restated at another rate, the effect of a rate change (IAS 7.28).
      select journal_entry_id, sum(base_amount) as total, bool_and(fx) as fx_only
        from contra group by journal_entry_id
    )
    select
      c.journal_entry_id, c.account_id as cash_account_id,
      je.entry_no, je.entry_date, je.source_type, je.source_id,
      case
        -- A revaluation's cash lines are foreign cash restated, whatever else it restates.
        when ct.fx_only or je.source_type = 'FX_REVALUATION' then ${FX_EFFECT}
        when part.capex or k.disposal then 'Purchase / sale of fixed assets'
        when je.source_type in ('CUSTOMER_RECEIPT', 'CUSTOMER_REFUND', 'SALES_INVOICE') then 'Received from customers'
        when je.source_type = 'SUPPLIER_PAYMENT' then 'Paid to suppliers'
        when k.account_type = 'REVENUE' then 'Received from customers'
        when k.account_type = 'COGS' then 'Paid to suppliers'
        when k.account_type = 'EXPENSE' then 'Operating expenses paid'
        -- An asset or liability moves cash the way its account says: a
        -- fixed asset is investing, a loan or owner's money financing, and a
        -- clearing or payable account (freight into Landed Cost Clearing, a
        -- courier paid from Payable (Other)) is trade, so operating. The
        -- type alone only decides for an account nobody has classified.
        when k.cash_flow_class = 'INVESTING' then 'Purchase / sale of fixed assets'
        when k.cash_flow_class = 'FINANCING' and k.account_type = 'EQUITY' then 'Owner contributions / drawings'
        when k.cash_flow_class = 'FINANCING' then 'Loans and other liabilities'
        when k.cash_flow_class = 'OPERATING' and k.account_type in ('ASSET', 'LIABILITY') then
          case when c.base_amount < 0 then 'Paid to suppliers' else 'Received from customers' end
        when k.account_type = 'EQUITY' then 'Owner contributions / drawings'
        when k.account_type = 'LIABILITY' then 'Loans and other liabilities'
        when k.account_type = 'ASSET' then 'Purchase / sale of fixed assets'
        else 'Other'
      end as category,
      case
        when ct.fx_only or je.source_type = 'FX_REVALUATION' then 'fx'
        when part.capex or k.disposal then 'investing'
        when je.source_type in ('CUSTOMER_RECEIPT', 'CUSTOMER_REFUND', 'SALES_INVOICE', 'SUPPLIER_PAYMENT')
          or k.account_type in ('REVENUE', 'COGS', 'EXPENSE') then 'operating'
        when k.cash_flow_class = 'INVESTING' then 'investing'
        when k.cash_flow_class = 'FINANCING' then 'financing'
        when k.cash_flow_class = 'OPERATING' then 'operating'
        when k.account_type = 'ASSET' then 'investing'
        when k.account_type in ('EQUITY', 'LIABILITY') then 'financing'
        else 'operating'
      end as section,
      c.base_amount * k.base_amount / nullif(ct.total, 0) * part.f as amount
      from cash_line c
      join journal_entry je on je.id = c.journal_entry_id
      join contra k on k.journal_entry_id = c.journal_entry_id
      join contra_total ct on ct.journal_entry_id = c.journal_entry_id
      -- A supplier line split: the share paid for fixed assets, and the rest.
      left join capex cx on cx.line_id = k.line_id
      cross join lateral (values (false, 1 - coalesce(cx.amount / nullif(k.base_amount, 0), 0)),
                                 (true, coalesce(cx.amount / nullif(k.base_amount, 0), 0))) part(capex, f)
     where part.f <> 0
       and je.entry_date between ${from}::date and ${to}::date
       and not ${openingEntry(sql`je`)}
       ${liveEntriesOnly()}
       ${branchFilterOn(sql`c`, branchId)}`;
}

/** Direct-method cash flow: the classified pieces, summed by category. */
export async function getCashFlowStatement(
  companyId: string, from: string, to: string, branchId?: string | null
) {
  const [rows, beginning, ending] = await Promise.all([
    sql`
      select category, section, sum(amount) as amount
        from (${cashFlowPieces(companyId, from, to, branchId)}) p
       group by category, section
       order by section, category`,
    sql`
      select coalesce(sum(jl.base_amount), 0) as balance
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
        join account a on a.id = jl.account_id
       where jl.company_id = ${companyId}
         and ${isCash}
         and (je.entry_date < ${from}::date or (je.entry_date <= ${to}::date and ${openingEntry(sql`je`)}))
         ${branchFilter(branchId)}`,
    sql`
      select coalesce(sum(jl.base_amount), 0) as balance
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
        join account a on a.id = jl.account_id
       where jl.company_id = ${companyId}
         and ${isCash}
         and je.entry_date <= ${to}::date
         ${branchFilter(branchId)}`,
  ]);

  return {
    rows,
    beginningCash: Number(beginning[0]?.balance ?? 0),
    endingCash: Number(ending[0]?.balance ?? 0),
  };
}

/**
 * The direct cash flow statement by month, quarter or year (2026-11-28): the
 * statement's own pieces, each in the period it fell in, and the cash and
 * bank balance before the range with its movement each period — so every
 * column has its beginning and ending cash. Two reads whatever the columns.
 */
export async function getCashFlowByPeriod(
  companyId: string, from: string, to: string, grain: "month" | "quarter" | "year", branchId?: string | null
) {
  const [rows, cash] = await Promise.all([
    sql`
      select category, section, to_char(date_trunc(${grain}, p.entry_date), 'YYYY-MM-DD') as period, sum(amount) as amount
        from (${cashFlowPieces(companyId, from, to, branchId)}) p
       group by 1, 2, 3`,
    sql`
      -- Opening balances inside the range are the beginning cash of the column
      -- they fall in ("ob:" + its period), never of an earlier one.
      select case when je.entry_date < ${from}::date then 'open'
                  when ${openingEntry(sql`je`)} then 'ob:' || to_char(date_trunc(${grain}, je.entry_date), 'YYYY-MM-DD')
                  else to_char(date_trunc(${grain}, je.entry_date), 'YYYY-MM-DD') end as period,
             coalesce(sum(jl.base_amount), 0) as balance
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
        join account a on a.id = jl.account_id
       where jl.company_id = ${companyId}
         and ${isCash}
         and je.entry_date <= ${to}::date
         ${branchFilter(branchId)}
       group by 1`,
  ]);
  return {
    rows: rows as unknown as { category: string; section: string; period: string; amount: string }[],
    cash: cash as unknown as { period: string; balance: string }[],
  };
}

export type CashFlowTransaction = {
  entryId: string; entryNo: string | null; date: string;
  documentId: string | null; docNo: string | null; docType: string | null;
  partner: string | null; method: string; amount: number;
};

/**
 * What one line of the cash flow statement is made of: the same pieces the
 * statement summed for that category, one row per entry and cash account,
 * with the document, the customer or supplier, and where the money went.
 */
export async function getCashFlowTransactions(
  companyId: string, from: string, to: string, branchId: string | null, category: string,
): Promise<CashFlowTransaction[]> {
  const rows = await sql`
    select p.journal_entry_id::text as entry_id, p.entry_no, p.entry_date::text as date,
           d.id::text as document_id, d.doc_no, d.doc_type,
           coalesce(bp.name, (select bp2.name from journal_line jl
                                join business_partner bp2 on bp2.id = jl.partner_id
                               where jl.journal_entry_id = p.journal_entry_id and jl.partner_id is not null
                               limit 1)) as partner,
           acc.name as method, sum(p.amount)::float as amount
      from (${cashFlowPieces(companyId, from, to, branchId)}) p
      join account acc on acc.id = p.cash_account_id
      left join document d on d.id = p.source_id
      left join business_partner bp on bp.id = d.partner_id
     where p.category = ${category}
     group by p.journal_entry_id, p.entry_no, p.entry_date, d.id, d.doc_no, d.doc_type, bp.name, acc.name
    having abs(sum(p.amount)) > 0.004
     order by p.entry_date desc, p.entry_no desc`;
  return rows.map((r) => ({
    entryId: r.entry_id as string, entryNo: r.entry_no as string | null, date: r.date as string,
    documentId: r.document_id as string | null, docNo: r.doc_no as string | null,
    docType: r.doc_type as string | null, partner: r.partner as string | null,
    method: r.method as string, amount: Number(r.amount),
  }));
}

// ------------------------------------------------------------ delivery trips --

export async function getVehicles(companyId: string) {
  return sql`
    select v.id, v.code, v.plate_no, v.name, v.capacity_note, v.is_active,
           (select count(*) from delivery_trip t where t.vehicle_id = v.id) as trips
      from vehicle v
     where v.company_id = ${companyId}
     order by v.code`;
}

export async function getDrivers(companyId: string) {
  return sql`
    select d.id, d.code, d.name, d.name_my, d.phone, d.licence_no, d.is_active,
           (select count(*) from delivery_trip t where t.driver_id = d.id) as trips
      from driver d
     where d.company_id = ${companyId}
     order by d.code`;
}

// ------------------------------------------------------- discounts given --

/**
 * What was given away, and to whom.
 *
 * The general ledger cannot answer this, and deliberately: sales post net,
 * so revenue is already the discounted figure and no account holds the
 * difference. The lines do hold it, which is where this reads from — the
 * answer the gross method would have given, without the gross method's cost
 * of restating every sale.
 */
export async function getDiscountsGiven(companyId: string, from: string, to: string,
                                         locs: string[] | null = null) {
  return sql`
    select * from v_discount_given
     where company_id = ${companyId}
       ${locs ? sql`and document_id in (select id from document where location_id = any(${locs}))` : sql``}
       and posting_date >= ${from}::date and posting_date < ${to}::date
     order by posting_date desc, doc_no desc`;
}

/** The same thing totalled per customer, which is the question usually meant. */
export async function getDiscountsByPartner(companyId: string, from: string, to: string,
                                         locs: string[] | null = null) {
  return sql`
    select partner_id, partner_name,
           count(distinct document_id)::int as invoices,
           sum(line_discount)     as line_discount,
           sum(volume_discount)   as volume_discount,
           sum(invoice_discount)  as invoice_discount,
           sum(total_discount)    as total_discount,
           sum(gross_before_discount) as gross_before_discount,
           -- What proportion of what was asked never got collected.
           case when sum(gross_before_discount) > 0
                then sum(total_discount) / sum(gross_before_discount) * 100
                else 0 end as discount_pct
      from v_discount_given
     where company_id = ${companyId}
       ${locs ? sql`and document_id in (select id from document where location_id = any(${locs}))` : sql``}
       and posting_date >= ${from}::date and posting_date < ${to}::date
     group by partner_id, partner_name
     order by total_discount desc`;
}

// ------------------------------------------------- cash conversion cycle --

/**
 * How long a kyat spends tied up before it comes back.
 *
 *   DIO  days the goods sit on the shelf      inventory / cost of sales
 *   DSO  days a customer takes to pay         receivables / revenue
 *   DPO  days we take to pay a supplier       payables / cost of sales
 *   CCC  = DIO + DSO − DPO
 *
 * Lower is better; negative means suppliers are funding the business.
 * Year-end closes are left out of revenue and cost of sales (a window holding
 * the close would otherwise sum to nil), and balances are the average of the
 * window's opening and closing, not the closing alone.
 */
export type CycleMetrics = {
  from: string; to: string; days: number;
  revenue: number; cogs: number;
  inventory: number; receivable: number; payable: number;
  inventoryOpen: number; inventoryClose: number;
  receivableOpen: number; receivableClose: number;
  payableOpen: number; payableClose: number;
  currentAssets: number; currentLiabilities: number; stockInCurrent: number;
  dio: number | null; dso: number | null; dpo: number | null; ccc: number | null;
  currentRatio: number | null; quickRatio: number | null;
};

/** The cycle reads through the pool, or a transaction a test rolls back. */
type Sql = typeof sql | TransactionSql;

/** Running totals of everything the cycle needs, up to (not including) a date. */
type Totals = { rev: number; cogs: number; inv: number; ar: number; ap: number; ca: number; cl: number; caInv: number };

const ratio = (num: number, den: number, days: number) =>
  den > 0.0001 ? (num / den) * days : null;

/**
 * The running totals at every date asked for, from one pass over the ledger.
 *
 * Lines are added up per day first, then each date takes the sum of the days
 * before it. A window's revenue is then the total at its end less the total
 * at its start, and a balance is the total at the date, so fourteen windows
 * cost one scan instead of three each.
 */
async function totalsAt(db: Sql, companyId: string, dates: string[]) {
  const last = dates.reduce((m, d) => (d > m ? d : m));
  const rows = await db`
    with ctl as (
      select role, account_id from account_determination
       where company_id = ${companyId} and role in ('INVENTORY', 'AR_CONTROL', 'AP_CONTROL')
       group by role, account_id
      -- Goods on the way are still stock (0300).
      union select 'INVENTORY', account_id from system_account
       where company_id = ${companyId} and role in ('GOODS_TO_CUSTOMERS', 'GOODS_BETWEEN_BRANCHES')
    ),
    -- Current assets and liabilities are a place in the chart, not a type.
    tree as (select id, parent_id, code from account where company_id = ${companyId}),
    heads as (
      select t.id, h.code as heading
        from tree t
        join lateral (
          with recursive up(id, parent_id, code) as (
            select t.id, t.parent_id, t.code
            union all
            select p.id, p.parent_id, p.code from tree p join up on p.id = up.parent_id
          )
          select code from up where code in ('1-CA', '2-CL', '11', '12', '13', '14', '15', '21', '22', '23', '24', '26') limit 1
        ) h on true
    ),
    closes as (
      select distinct journal_entry_id from document
       where company_id = ${companyId} and doc_type = 'YEAR_END_CLOSE' and journal_entry_id is not null
    ),
    daily as (
      select je.entry_date as d,
        -coalesce(sum(jl.base_amount) filter (where a.account_type = 'REVENUE' and yc.journal_entry_id is null), 0) as rev,
         coalesce(sum(jl.base_amount) filter (where a.account_type = 'COGS' and yc.journal_entry_id is null), 0) as cogs,
         coalesce(sum(jl.base_amount) filter (where jl.account_id in (select account_id from ctl where role = 'INVENTORY')), 0) as inv,
         coalesce(sum(jl.base_amount) filter (where jl.account_id in (select account_id from ctl where role = 'AR_CONTROL')), 0) as ar,
        -coalesce(sum(jl.base_amount) filter (where jl.account_id in (select account_id from ctl where role = 'AP_CONTROL')), 0) as ap,
         coalesce(sum(jl.base_amount) filter (where h.heading in ('1-CA', '11', '12', '13', '14', '15')), 0) as ca,
        -coalesce(sum(jl.base_amount) filter (where h.heading in ('2-CL', '21', '22', '23', '24', '26')), 0) as cl,
         coalesce(sum(jl.base_amount) filter (where h.heading in ('1-CA', '11', '12', '13', '14', '15')
                    and jl.account_id in (select account_id from ctl where role = 'INVENTORY')), 0) as ca_inv
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
        join account a on a.id = jl.account_id
        left join heads h on h.id = jl.account_id
        left join closes yc on yc.journal_entry_id = je.id
       where jl.company_id = ${companyId} and je.entry_date < ${last}::date
       group by je.entry_date
    )
    select to_char(b.on_date, 'YYYY-MM-DD') as on_date,
           coalesce(sum(rev), 0)::float as rev, coalesce(sum(cogs), 0)::float as cogs,
           coalesce(sum(inv), 0)::float as inv, coalesce(sum(ar), 0)::float as ar,
           coalesce(sum(ap), 0)::float as ap, coalesce(sum(ca), 0)::float as ca,
           coalesce(sum(cl), 0)::float as cl, coalesce(sum(ca_inv), 0)::float as ca_inv
      from unnest(${[...new Set(dates)]}::date[]) as b(on_date)
      left join daily on daily.d < b.on_date
     group by b.on_date`;
  const at = new Map<string, Totals>();
  for (const r of rows) {
    at.set(r.on_date as string, {
      rev: r.rev, cogs: r.cogs, inv: r.inv, ar: r.ar, ap: r.ap, ca: r.ca, cl: r.cl, caInv: r.ca_inv,
    } as Totals);
  }
  return at;
}

/** One window's figures, read off the running totals at its two ends. */
function windowOf(at: Map<string, Totals>, from: string, to: string): CycleMetrics {
  const o = at.get(from)!, c = at.get(to)!;
  const days = Math.max(1, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000));
  const revenue = c.rev - o.rev, cogs = c.cogs - o.cogs;
  const inventory = (o.inv + c.inv) / 2, receivable = (o.ar + c.ar) / 2, payable = (o.ap + c.ap) / 2;
  const dio = ratio(inventory, cogs, days), dso = ratio(receivable, revenue, days), dpo = ratio(payable, cogs, days);
  return {
    from, to, days, revenue, cogs, inventory, receivable, payable,
    inventoryOpen: o.inv, inventoryClose: c.inv, receivableOpen: o.ar, receivableClose: c.ar,
    payableOpen: o.ap, payableClose: c.ap,
    currentAssets: c.ca, currentLiabilities: c.cl, stockInCurrent: c.caInv,
    dio, dso, dpo,
    ccc: dio !== null && dso !== null && dpo !== null ? dio + dso - dpo : null,
    currentRatio: c.cl > 0.0001 ? c.ca / c.cl : null,
    quickRatio: c.cl > 0.0001 ? (c.ca - c.caInv) / c.cl : null,
  };
}

/**
 * The cash conversion cycle, the same-length period before it, and twelve
 * rolling twelve-month points to the window's end — all from one query.
 */
export async function getCashConversionCycle(companyId: string, from: string, to: string, db: Sql = sql) {
  const span = new Date(to).getTime() - new Date(from).getTime();
  const prevFrom = new Date(new Date(from).getTime() - span).toISOString().slice(0, 10);

  // A single month of a seasonal trade reads as brilliance or disaster, so
  // each point looks back a whole year from the first of its month.
  const end = new Date(to);
  const months: { label: string; to: string; from: string }[] = [];
  for (let i = 11; i >= 0; i--) {
    const mEnd = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - i, 1));
    const mFrom = new Date(Date.UTC(mEnd.getUTCFullYear() - 1, mEnd.getUTCMonth(), 1));
    months.push({
      label: mEnd.toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" }),
      from: mFrom.toISOString().slice(0, 10),
      to: mEnd.toISOString().slice(0, 10),
    });
  }

  const at = await totalsAt(db, companyId, [from, to, prevFrom, ...months.flatMap((m) => [m.from, m.to])]);
  const trend = months.map((m) => {
    const w = windowOf(at, m.from, m.to);
    return { label: m.label, ccc: w.ccc, dio: w.dio, dso: w.dso, dpo: w.dpo, revenue: w.revenue, cogs: w.cogs };
  });
  return { current: windowOf(at, from, to), previous: windowOf(at, prevFrom, from), trend };
}

// -------------------------------------------------------------- year end --

/** Every fiscal year, what it would close, and whether it already has. */
export async function getYearEndPositions(companyId: string) {
  return sql`
    select p.*, d.doc_no as close_doc_no,
           -- What the close actually moved. Once a year is shut its profit
           -- and loss accounts read zero — correct, and no use to anybody
           -- asking what the year made. The closing document is the only
           -- surviving record of the figure, so the screen reads it there.
           d.gross_total as closed_result,
           to_char(d.posting_date, 'YYYY-MM-DD') as closed_on
      from v_year_end_position p
      left join document d on d.id = p.closed_by_document_id
     where p.company_id = ${companyId}
     order by p.start_date desc`;
}

// ------------------------------------------------------ bank reconciliation --

export async function getBankStatements(companyId: string) {
  return sql`
    select * from v_bank_statement
     where company_id = ${companyId}
     order by to_date desc, statement_no desc`;
}

/** A statement, its lines, and what each matched line is matched to. */
export async function getBankStatement(companyId: string, statementId: string) {
  const [statement] = await sql`
    select * from v_bank_statement
     where company_id = ${companyId} and id = ${statementId}`;
  if (!statement) return null;

  const lines = await sql`
    select l.id, l.line_no, l.txn_date, l.description, l.reference,
           l.amount, l.balance, l.status, l.ignore_reason,
           m.id as match_id, m.journal_line_id, m.note as match_note,
           v.entry_no, v.entry_date, v.doc_no, v.doc_type,
           v.partner_name, v.memo as ledger_memo, v.amount as ledger_amount,
           v.document_id
      from bank_statement_line l
      left join bank_reconciliation_match m on m.statement_line_id = l.id
      left join v_bank_ledger_line v on v.journal_line_id = m.journal_line_id
     where l.statement_id = ${statementId}
     order by l.line_no`;

  return { statement, lines };
}

/**
 * The ledger side: every bank movement in the window that no statement line
 * has claimed yet.
 *
 * Widened past the statement's own dates on purpose. A cheque written on the
 * 28th and presented on the 3rd is the ordinary case of a reconciling item,
 * and a candidate list that stopped at the statement's first date could
 * never offer it.
 */
export async function getBankLedgerCandidates(
  companyId: string, accountId: string, from: string, to: string,
) {
  return sql`
    select v.journal_line_id, v.entry_no, v.entry_date, v.doc_no, v.doc_type,
           v.partner_name, v.memo, v.amount, v.document_id
      from v_bank_ledger_line v
     where v.company_id = ${companyId}
       and v.account_id = ${accountId}
       and v.match_id is null
       and v.entry_date >= (${from}::date - interval '45 days')
       and v.entry_date <= (${to}::date + interval '15 days')
     order by v.entry_date, v.entry_no`;
}

// ------------------------------------------------------- partner categories --

export async function getPartnerCategories(companyId: string, kind?: "CUSTOMER" | "SUPPLIER") {
  return sql`
    select * from v_partner_category
     where company_id = ${companyId}
       ${kind ? sql`and kind = ${kind}` : sql``}
     order by kind, sort_order, name`;
}

/**
 * Sales by the kind of shop it came from, for the period on the dashboard.
 *
 * Uncategorised is a row rather than a filter. A breakdown that silently
 * dropped it would total less than revenue does and send somebody looking
 * for the missing money.
 */
export async function getRevenueByCustomerCategory(
  companyId: string, from: string, to: string,
) {
  return sql`
    select coalesce(c.name, 'Not categorised') as name,
           coalesce(c.id::text, 'none')        as id,
           sum(d.net_total)                    as revenue,
           count(*)::int                       as invoices
      from document d
      join business_partner p on p.id = d.partner_id
      left join partner_category c on c.id = p.category_id and c.kind = 'CUSTOMER'
     where d.company_id = ${companyId}
       and d.doc_type = 'SALES_INVOICE' and d.opening_batch_id is null and not d.at_cost
       and d.status = 'POSTED' and d.reverses_document_id is null
       and d.posting_date >= ${from}::date and d.posting_date < ${to}::date
     group by 1, 2
     having sum(d.net_total) > 0
     order by revenue desc`;
}

/**
 * Spend by the kind of supplier it went to, for the period on the dashboard.
 *
 * The mirror of the customer breakdown, and it has to read the second of the
 * two category columns: a partner that both buys and sells is filed twice,
 * as the kind of shop it is when we sell and the kind of supplier it is when
 * we buy. Reading category_id here would file a wholesaler you also sell to
 * under whatever kind of customer it is.
 *
 * Invoice totals rather than line amounts, matching the customer side: the
 * category belongs to the partner, not to the goods, so the whole bill was
 * spent with that kind of supplier, carriage included.
 */
export async function getSpendBySupplierCategory(
  companyId: string, from: string, to: string,
) {
  return sql`
    select coalesce(c.name, 'Not categorised') as name,
           coalesce(c.id::text, 'none')        as id,
           sum(d.net_total)                    as revenue,
           count(*)::int                       as invoices
      from document d
      join business_partner p on p.id = d.partner_id
      left join partner_category c
             on c.id = p.supplier_category_id and c.kind = 'SUPPLIER'
     where d.company_id = ${companyId}
       and d.doc_type = 'PURCHASE_INVOICE' and d.opening_batch_id is null
       and d.status = 'POSTED' and d.reverses_document_id is null
       and d.posting_date >= ${from}::date and d.posting_date < ${to}::date
     group by 1, 2
     having sum(d.net_total) > 0
     order by revenue desc`;
}

// ------------------------------------------------------------------ routes --

export async function getRoutes(companyId: string) {
  return sql`
    select * from v_route
     where company_id = ${companyId}
     order by code`;
}

/** One route, the shops on it in order, and when it last ran. */
export async function getRoute(companyId: string, routeId: string) {
  const [route] = await sql`
    select * from v_route where company_id = ${companyId} and id = ${routeId}`;
  if (!route) return null;

  const stops = await sql`
    select rs.id, rs.seq, rs.note,
           p.id as partner_id, p.code as partner_code, p.name as partner_name,
           p.township, p.region, p.phone,
           -- Goods already waiting for this shop, so somebody planning the
           -- beat can see which calls have a load behind them.
           (select count(*) from document d
             where d.company_id = ${companyId}
               and d.doc_type = 'DELIVERY' and d.status = 'POSTED'
               and d.partner_id = p.id
               and d.reverses_document_id is null
               and not exists (
                     select 1 from delivery_trip_stop s2
                       join delivery_trip t2 on t2.id = s2.trip_id
                      where s2.document_id = d.id
                        and t2.status in ('PLANNED','DISPATCHED'))) as waiting
      from route_stop rs
      join business_partner p on p.id = rs.partner_id
     where rs.route_id = ${routeId}
     order by rs.seq`;

  const runs = await sql`
    select id, trip_no, trip_date, status from delivery_trip
     where route_id = ${routeId}
     order by trip_date desc limit 10`;

  return { route, stops, runs };
}

/** Customers not yet on this route, to add to it. */
export async function getRouteCandidates(companyId: string, routeId: string) {
  return sql`
    select p.id, p.code, p.name, p.township, p.region
      from business_partner p
     where p.company_id = ${companyId}
       and p.is_customer and p.is_active
       and not exists (
             select 1 from route_stop rs
              where rs.route_id = ${routeId} and rs.partner_id = p.id)
     order by p.code`;
}

/** Every trip with its stops already counted, newest first. */
export async function getTrips(companyId: string) {
  return sql`
    select * from v_delivery_trip
     where company_id = ${companyId}
     order by trip_date desc, trip_no desc`;
}

/** One trip, its stops in running order, and what each stop is carrying. */
export async function getTrip(companyId: string, tripId: string) {
  const [trip] = await sql`
    select * from v_delivery_trip where company_id = ${companyId} and id = ${tripId}`;
  if (!trip) return null;

  /* Left join: a stop generated from a route is a call at a shop with no
     goods yet, so document_id is null and an inner join would drop it from
     the sheet the driver is holding. The partner comes from the stop's own
     column, which is set either way. */
  const stops = await sql`
    select s.id, s.seq, s.status, s.delivered_at, s.failure_reason, s.note,
           s.document_id, d.doc_no, d.doc_date, d.source_document_id,
           coalesce((select i.ar_on_handover from document i join location b on b.id = d.to_location_id and b.transit_for = 'CUSTOMER' where i.id = d.source_document_id), false) as cod_parcel,
           coalesce(d.gross_total, 0) as gross_total,
           p.id as partner_id, p.name as partner_name,
           p.township, p.region, p.phone, p.address
      from delivery_trip_stop s
      left join document d on d.id = s.document_id
      left join business_partner p
             on p.id = coalesce(s.partner_id, d.partner_id)
     where s.trip_id = ${tripId}
     order by s.seq`;

  // What the driver is to do at each stop (0233): collect for COD, nothing for credit.
  const [{ carriedMany }, { collectTotal }] = await Promise.all([import("./delivery-slip"), import("./cod-collect")]);
  const told = await carriedMany(companyId, stops.flatMap((s) => (s.document_id ? [String(s.document_id)] : [])));
  // Cash the driver should come back with: every COD parcel still out on this trip, deposits and charges once per invoice.
  const cashToCollect = collectTotal([...told.values()].flatMap((c) => (c.parcel && c.state !== "DONE" && c.state !== "REFUSED" ? [c.parcel] : [])));
  return { trip: { ...trip, cash_to_collect: cashToCollect },
           stops: stops.map((s) => ({ ...s, instruction: s.document_id ? told.get(String(s.document_id))?.instruction ?? null : null })) };
}

/**
 * Deliveries that could go on a trip: posted, and not already carried by one
 * that is still running.
 *
 * A delivery on a closed trip is offered again deliberately — a stop that
 * failed comes back tomorrow, and that second attempt is a real journey
 * rather than a correction of the first.
 */
export async function getUncarriedDeliveries(companyId: string, tripId?: string) {
  return sql`
    select d.id, d.doc_no, d.doc_date, d.gross_total,
           coalesce(d.recipient, p.name) as partner_name, p.township, p.region,
           l.code as location_code
      from document d
      left join business_partner p on p.id = d.partner_id
      left join location l on l.id = d.location_id
     where d.company_id = ${companyId}
       and d.status = 'POSTED'
       and d.reverses_document_id is null
       -- A delivery, or a parcel still out (0233). What was handed over from
       -- the bin is already in the customer's hands.
       and ((d.doc_type = 'DELIVERY'
             and not exists (select 1 from location b where b.id = d.location_id and b.is_transit))
            or (d.doc_type = 'STOCK_TRANSFER'
                and exists (select 1 from location b where b.id = d.to_location_id and b.transit_for = 'CUSTOMER')
                and not exists (select 1 from dispatch_event e join document ed on ed.id = e.document_id and ed.status = 'POSTED'
                                 where e.parcel_id = d.id and e.kind in ('HANDED_OVER', 'RETURNED', 'LOST'))))
       and not exists (
             select 1
               from delivery_trip_stop s
               join delivery_trip t on t.id = s.trip_id
              where s.document_id = d.id
                and t.status in ('PLANNED','DISPATCHED')
                ${tripId ? sql`and t.id <> ${tripId}` : sql``})
     order by d.doc_date desc, d.doc_no desc
     limit 200`;
}

export async function getSalesmen(companyId: string) {
  return sql`
    select s.id, s.code, s.name, s.name_my, s.phone, s.location_id,
           s.commission_pct, s.is_active,
           l.name as location_name
      from salesman s
      left join location l on l.id = s.location_id
     where s.company_id = ${companyId}
     order by s.code`;
}

/**
 * A trial balance lists each account's closing balance on the side it
 * naturally falls, and the two columns must agree — that agreement is the
 * whole point of the report.
 *
 * Balances are stored signed (positive debit), so a liability comes back
 * negative. Presenting that raw would show Accounts Payable as -450,000
 * rather than a 450,000 credit. The split below puts each balance in the
 * right column, and an account carrying an abnormal balance — an overdrawn
 * bank, say — correctly lands on the other side rather than being hidden.
 */
export async function getTrialBalance(companyId: string) {
  return sql`
    select a.code, a.name, a.account_type,
           sum(tb.debit)   as debit_movement,
           sum(tb.credit)  as credit_movement,
           sum(tb.balance) as signed_balance,
           case when sum(tb.balance) > 0 then  sum(tb.balance) else 0 end as closing_debit,
           case when sum(tb.balance) < 0 then -sum(tb.balance) else 0 end as closing_credit,
           fn_is_debit_normal(a.account_type) as debit_normal
      from v_trial_balance tb
      join account a on a.id = tb.account_id
     where tb.company_id = ${companyId}
     group by a.code, a.name, a.account_type
    having sum(tb.balance) <> 0
     order by a.code`;
}


// ------------------------------------------------- GR/IR line-level status --

export type MatchedBy = { docId: string; docNo: string; docDate: string; qty: number; value: number;
  /** A bill settles by billing; a purchase return by sending the goods back. */
  kind?: "INVOICE" | "RETURN" };
export type MatchLineStatus = {
  lineId: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  uomCode: string | null;
  qty: number;          // what this line carries
  settled: number;      // how much of it the counterpart documents have covered
  /** Goods receipt only: refused at the door (D-P7), so never to be billed. */
  rejected: number;
  /** Goods receipt only: sent back on a purchase return against this line. */
  returned: number;
  remaining: number;
  matchedBy: MatchedBy[];
};
export type MatchStatus = {
  state: "NONE" | "PARTIAL" | "FULL";
  lines: MatchLineStatus[];
};

/**
 * How much of a goods receipt has been invoiced, or of a purchase invoice
 * received — line by line, and by which counterpart documents.
 *
 * This does not re-derive the answer with a rule of its own. It replays the
 * counterpart documents through `grirMatcher`, the same function the posting
 * engine settles GR/IR with, in the same order. So a receipt line the screen
 * calls fully invoiced is a line the ledger has actually released, and a
 * partial one shows the quantity that is genuinely still open.
 *
 * That matters most for documents posted before invoices recorded which line
 * they billed: those name only the item, and the matcher drains them oldest
 * layer first. Displaying them any other way would put the screen and the
 * accounts into disagreement over the same receipt.
 */
export async function getMatchStatus(documentId: string): Promise<MatchStatus | null> {
  const [doc] = await sql`
    select id, company_id, doc_type, status, source_document_id
      from document where id = ${documentId}`;
  if (!doc || doc.status !== "POSTED") return null;

  // The sales side is the same shape in different vocabulary: goods move on
  // one document, the money is billed on another, and either can come first.
  // A delivery is to a sales invoice what a goods receipt is to a purchase
  // invoice, so it is tracked by the same code rather than a parallel copy
  // that would drift.
  const counterpartType =
    doc.doc_type === "GOODS_RECEIPT"   ? "PURCHASE_INVOICE"
    : doc.doc_type === "PURCHASE_INVOICE" ? "GOODS_RECEIPT"
    : doc.doc_type === "DELIVERY"      ? "SALES_INVOICE"
    : doc.doc_type === "SALES_INVOICE" ? "DELIVERY"
    : null;
  if (!counterpartType) return null;

  const lines = await sql`
    select dl.id, dl.item_id, dl.base_qty as qty, dl.net_amount as net,
           dl.source_line_id, dl.reject_reason is not null as rejected,
           i.code as item_code, i.name as item_name, u.code as uom_code
      from document_line dl
      join item i on i.id = dl.item_id
      left join uom u on u.id = dl.entered_uom_id
     where dl.document_id = ${documentId}
       -- Only goods are received or delivered: a non-stock line (a service, an
       -- office or asset purchase) is settled by the invoice alone. Nor is
       -- anything owed for units a receipt says came free.
       and i.is_stocked ${doc.doc_type === "GOODS_RECEIPT" ? sql`and dl.foc_reason_id is null` : sql``}
     order by dl.line_no`;
  if (lines.length === 0) return null;

  /* A receipt is settled two ways, not one. A bill settles what it bills;
     a purchase return against the receipt settles what went back — the
     engine's over-billing check counts it the same way (assertNotOverBilled),
     so a unit sent back was never "awaiting invoice" here either. And a line
     refused at the door (D-P7) is replaced or credited, never billed. One
     query, on the document's source index. */
  const returns = doc.doc_type === "GOODS_RECEIPT" ? await sql`
    select d.id, d.doc_no, d.doc_date, dl.base_qty as qty, dl.source_line_id
      from document_line dl
      join document d on d.id = dl.document_id
     where d.company_id = ${doc.company_id}
       and d.doc_type = 'PURCHASE_RETURN' and d.status = 'POSTED'
       and d.source_document_id = ${documentId}
     order by d.posting_date, d.doc_no, dl.line_no` : [];

  // Counterpart documents in the order they posted, which is the order the
  // ledger settled them in.
  //
  // Both directions, because the chain is only ever built one way: a receipt
  // is posted, and the invoice billing it names the receipt as its source.
  // Nothing points back. Looking only for "documents whose source is me"
  // therefore answers correctly from the receipt and wrongly from the
  // invoice, which reported the goods it was raised from as never having
  // arrived — and then offered a button to receive them a second time.
  const counterparts = await sql`
    select d.id, d.doc_no, d.doc_date, dl.id as line_id, dl.item_id,
           dl.base_qty as qty, dl.source_line_id
      from document_line dl
      join document d on d.id = dl.document_id
     where d.company_id = ${doc.company_id}
       and d.doc_type = ${counterpartType}
       and d.status = 'POSTED'
       and (d.source_document_id = ${documentId}
            or d.id = ${doc.source_document_id ?? null})
     order by d.posting_date, d.doc_no, dl.line_no`;

  const draw = grirMatcher(lines as unknown as MatchableLine[]);

  // Looking down the chain, a counterpart line names the line it settles.
  // Looking up it, this document's lines name theirs — so the same link read
  // backwards is what identifies the counterpart, and line-level matching
  // stays exact rather than falling back to oldest-first.
  const inverse = new Map<string, string>();
  for (const l of lines as any[]) {
    if (l.source_line_id) inverse.set(l.source_line_id, l.id);
  }

  const settled = new Map<string, number>();
  const matchedBy = new Map<string, MatchedBy[]>();

  for (const c of counterparts) {
    const { taken } = draw(c.item_id, Number(c.qty), inverse.get(c.line_id) ?? c.source_line_id);
    for (const t of taken) {
      settled.set(t.lineId, (settled.get(t.lineId) ?? 0) + t.qty);
      const list = matchedBy.get(t.lineId) ?? [];
      const existing = list.find((m) => m.docId === c.id);
      if (existing) {
        existing.qty += t.qty;
        existing.value += t.value;
      } else {
        list.push({
          docId: c.id,
          docNo: c.doc_no,
          docDate: String(c.doc_date),
          qty: t.qty,
          value: t.value,
        });
      }
      matchedBy.set(t.lineId, list);
    }
  }

  // What went back, against the line it went back against.
  const returnedBy = new Map<string, number>();
  for (const r of returns as any[]) {
    if (!r.source_line_id) continue;
    returnedBy.set(r.source_line_id, (returnedBy.get(r.source_line_id) ?? 0) + Number(r.qty));
    const list = matchedBy.get(r.source_line_id) ?? [];
    const existing = list.find((m) => m.docId === r.id);
    if (existing) existing.qty += Number(r.qty);
    else list.push({ docId: r.id, docNo: r.doc_no, docDate: String(r.doc_date), qty: Number(r.qty), value: 0, kind: "RETURN" });
    matchedBy.set(r.source_line_id, list);
  }

  const out: MatchLineStatus[] = lines.map((l: any) => {
    const qty = Number(l.qty);
    const done = settled.get(l.id) ?? 0;
    const rejected = l.rejected ? qty : 0;
    const returned = l.rejected ? 0 : Math.min(qty, returnedBy.get(l.id) ?? 0);
    return {
      lineId: l.id,
      itemId: l.item_id,
      itemCode: l.item_code,
      itemName: l.item_name,
      uomCode: l.uom_code ?? null,
      qty,
      settled: done,
      rejected,
      returned,
      remaining: Math.max(0, Math.round((qty - rejected - returned - done) * 10000) / 10000),
      matchedBy: (matchedBy.get(l.id) ?? []).map((m) => ({ kind: "INVOICE" as const, ...m })),
    };
  });

  const totalRemaining = out.reduce((s, l) => s + l.remaining, 0);
  const totalSettled = out.reduce((s, l) => s + l.settled + l.returned + l.rejected, 0);

  return {
    state: totalSettled === 0 ? "NONE" : totalRemaining === 0 ? "FULL" : "PARTIAL",
    lines: out,
  };
}

/**
 * An order's lines with how much of each has actually been fulfilled.
 *
 * Fulfilment is derived from `source_line_id` on the delivery or receipt
 * lines, which is the same reference GR/IR matching uses — so the figure on
 * the order agrees with the one the ledger settled against, rather than
 * being a second count of the same thing.
 *
 * Invoiced quantity is deliberately absent. On this chain an invoice points
 * at the *delivery*, not the order, so an invoiced-per-order-line figure
 * needs a second hop that would only sometimes resolve. A column that is
 * right most of the time is worse here than no column.
 */
export async function getOrderProgress(orderId: string, docType: string) {
  const fulfilmentType = docType === "SALES_ORDER" ? "DELIVERY" : "GOODS_RECEIPT";

  const lines = await sql`
    select ol.id, ol.line_no, ol.item_id,
           i.code as item_code, i.name as item_name, i.name_my as item_name_my,
           u.code as uom_code, bu.code as base_uom_code, coalesce(nullif(ol.conversion_factor, 0), 1)::float as factor,
           ol.base_qty as ordered, ol.unit_price, ol.net_amount
      from document_line ol
      join item i on i.id = ol.item_id
      left join uom u on u.id = ol.entered_uom_id
      left join uom bu on bu.id = i.base_uom_id
     where ol.document_id = ${orderId}
     order by ol.line_no`;

  // Matched across versions, not by id. A receipt raised against v1 of this
  // order still answered it after the order was corrected to v2 — the link it
  // recorded is the truth about what happened and is deliberately never
  // rewritten, so the reading follows the chain instead. Without this a
  // corrected order reads as nothing received, with the goods sitting on a
  // receipt that says it received them.
  const fulfilled = await sql`
    select dl.item_id, dl.base_qty as qty, dl.source_line_id
      from document_line dl
      join document d on d.id = dl.document_id
     where d.doc_type = ${fulfilmentType}
       and d.status = 'POSTED'
       -- Raised from the order, or a line that names one of the order's lines
       -- (a receipt raised against the bill reaches its order that way). The
       -- same routes v_order_outstanding and the related-documents panel count.
       and (d.source_document_id in (${versionsOf(orderId)})
            or exists (select 1 from document_line x
                        where x.id = dl.source_line_id
                          and x.document_id in (${versionsOf(orderId)})))
     order by d.posting_date, d.doc_no, dl.line_no`;

  // A fulfilment line that names the order line it satisfies is credited to
  // that line. One that does not — anything posted before the reference
  // existed, and everything the seed writes — names only the item, so it is
  // spread across that item's order lines in line order, capped at what each
  // asked for. Same rule the GR/IR matcher uses for the same reason: the
  // alternative is a screen that reports nothing delivered while the chain
  // plainly shows a delivery.
  // Goods linked to this order after the fact — the receipt or delivery names
  // its own source, or none at all, and somebody said afterwards that these
  // goods answered this order. They count exactly as much as the ones that
  // named it: v_order_outstanding has always counted them, so leaving them out
  // here made the figures above the line table disagree with the line table.
  const linked = await sql`
    select fl.order_line_id, ol.item_id, sum(fl.qty) as qty
      from fulfilment_link fl
      join document_line ol on ol.id = fl.order_line_id
      join document_line dl on dl.id = fl.fulfilment_line_id
      join document dd on dd.id = dl.document_id
     where ol.document_id in (${versionsOf(orderId)})
       and dd.status = 'POSTED'
       -- A line made from this order already counts through its own
       -- reference below; a link on top of it would count it twice.
       and not exists (select 1 from document_line x
                        where x.id = dl.source_line_id
                          and x.document_id in (${versionsOf(orderId)}))
     group by fl.order_line_id, ol.item_id`;

  const done = new Map<string, number>();
  const pool = new Map<string, number>();

  // A line id belongs to one version of the order. A fulfilment that names a
  // line of the version this one replaced cannot be credited to a line here —
  // there is no such line — so it goes to the item, and is spread the same way
  // as anything that named no line at all.
  const mine = new Set(lines.map((l: any) => l.id as string));
  const credit = (lineId: string | null, itemId: string, q: number) => {
    if (lineId && mine.has(lineId)) {
      done.set(lineId, (done.get(lineId) ?? 0) + q);
    } else {
      pool.set(itemId, (pool.get(itemId) ?? 0) + q);
    }
  };

  for (const l of linked) {
    credit(l.order_line_id as string, l.item_id as string, Number(l.qty));
  }

  for (const f of fulfilled) {
    credit(f.source_line_id as string | null, f.item_id as string, Number(f.qty));
  }

  // A unit sent back for replacement (0220, 0224) is wanted again: it comes
  // off the order line its receipt line answered, as in v_order_outstanding.
  if (fulfilmentType === "GOODS_RECEIPT") {
    const sentBack = await sql`
      select order_line_id, sum(qty) as qty from (
        select coalesce((select fl.order_line_id from fulfilment_link fl where fl.fulfilment_line_id = rl.id limit 1),
                        rl.source_line_id) as order_line_id, retl.base_qty as qty
          from document_line retl
          join document rd on rd.id = retl.document_id
          join document_line rl on rl.id = retl.source_line_id
         where rd.doc_type = 'PURCHASE_RETURN' and rd.status = 'POSTED' and rd.reverses_document_id is null
           and retl.for_replacement) x
       where order_line_id = any(${[...mine]}::uuid[])
       group by order_line_id`;
    for (const b of sentBack) {
      if (b.order_line_id && mine.has(b.order_line_id as string)) {
        done.set(b.order_line_id as string, (done.get(b.order_line_id as string) ?? 0) - Number(b.qty));
      }
    }
  }

  return lines.map((l: any) => {
    const ordered = Number(l.ordered);
    let got = done.get(l.id) ?? 0;

    const spare = pool.get(l.item_id) ?? 0;
    if (spare > 0 && got < ordered) {
      const take = Math.min(spare, ordered - got);
      pool.set(l.item_id, spare - take);
      got += take;
    }

    // Counted in pieces above; read in the unit the line was ordered in, which its name and price are for.
    const inUnit = (n: number) => Math.round((n / l.factor) * 10000) / 10000;
    return { ...l, ordered: inUnit(ordered), fulfilled: inUnit(got) };
  });
}

export type OriginFulfilment =
  | { state: "NOT_REQUIRED" }
  | { state: "PENDING" }
  | { state: "PARTIAL"; outstanding: number; unit: string | null }
  | { state: "DONE" };

export type TransactionOrigin = {
  /** Where this piece of work actually began. */
  startedFrom: "ORDER" | "FULFILMENT" | "INVOICE";
  startDoc: { id: string; doc_no: string; doc_type: string } | null;
  order:
    | { state: "USED"; doc: { id: string; doc_no: string } }
    /** One or more orders the goods were allocated to after the event. */
    | { state: "LINKED_LATER"; docs: { id: string; doc_no: string }[] }
    | { state: "NOT_USED" };
  fulfilment: OriginFulfilment;
  /** Goods documents this invoice was raised from — they came first. */
  fulfilmentBefore: { id: string; doc_no: string; doc_type: string }[];
  /** Goods documents raised from this invoice — they came after. */
  fulfilmentAfter: { id: string; doc_no: string; doc_type: string }[];
  payment: "PAID" | "PARTIAL" | "UNPAID";
  /** Where a correction to this transaction belongs. */
  correctAt: { kind: "ORDER"; doc: { id: string; doc_no: string } } | { kind: "SELF" };
  sales: boolean;
};

/**
 * How this transaction came about, and where correcting it belongs.
 *
 * An invoice with no order is not an unfinished one — a walk-in sale and a
 * phoned-in purchase are ordinary, complete business — but every screen that
 * draws the chain as a row of stages makes the missing stage look like a gap.
 * So the document says which route it actually took, and names the difference
 * between three things a blank space cannot distinguish:
 *
 *   not used      an optional stage this transaction skipped
 *   pending       a stage this transaction needs and has not reached
 *   not required  a stage that does not apply at all, as for a service
 *
 * Read from what the documents record about each other — the chain they were
 * raised through, and the links somebody made afterwards — never from matching
 * names or dates, which is guessing dressed as fact.
 *
 * The starting point survives a correction. A correction re-posts the document
 * against the same source it was raised from, so the route it took is the
 * route it still took; and an order attached after the fact is reported
 * separately rather than rewriting where the work began, because it did not
 * begin there.
 */
export async function getTransactionOrigin(
  companyId: string, documentId: string,
): Promise<TransactionOrigin | null> {
  const [doc] = await sql`
    select id, doc_type, source_document_id, to_deliver, gross_total
      from document where id = ${documentId} and company_id = ${companyId}`;
  if (!doc) return null;

  const sales = doc.doc_type === "SALES_INVOICE";
  const orderType = sales ? "SALES_ORDER" : "PURCHASE_ORDER";
  const moveType = sales ? "DELIVERY" : "GOODS_RECEIPT";

  // The chain this document was raised through, walked upward. At most two
  // hops: invoice → delivery or receipt → order.
  const chain: { id: string; doc_no: string; doc_type: string }[] = [];
  let cursor = doc.source_document_id as string | null;
  for (let hop = 0; hop < 3 && cursor; hop++) {
    const [row] = await sql`
      select id, doc_no, doc_type, source_document_id
        from document where id = fn_current_document(${cursor})`;
    if (!row) break;
    chain.push({ id: row.id as string, doc_no: row.doc_no as string,
                 doc_type: row.doc_type as string });
    cursor = row.source_document_id as string | null;
  }

  /**
   * The order this document was raised from, where it was raised from one
   * without a delivery or receipt in between.
   *
   * An invoice's source slot holds the goods it bills, so a bill raised
   * straight from an order cannot put the order there — it names the order's
   * lines on its own lines instead, which is what "fill from this order"
   * writes and what amendInvoice and the correction cascade already read.
   * Without this the card called such a bill a direct invoice, contradicting
   * both of them about the same document.
   */
  const [fromOrderLines] = chain.some((c) => c.doc_type === orderType) ? [] : await sql`
    select distinct o.id, o.doc_no, o.doc_type
      from document_line il
      join document_line ol on ol.id = il.source_line_id
      join document o on o.id = fn_current_document(ol.document_id)
     where il.document_id in (${versionsOf(documentId)})
       and o.doc_type = ${orderType}
     order by o.doc_no
     limit 1`;

  const orderInChain = chain.find((c) => c.doc_type === orderType)
    ?? (fromOrderLines as { id: string; doc_no: string; doc_type: string } | undefined)
    ?? null;

  /**
   * Orders the goods were allocated to after the event, reported as what they
   * are: not where this began.
   *
   * Both directions, because goods reach an invoice both ways. Billing a
   * delivery, the invoice's lines name the delivery's lines and the link hangs
   * off those — upstream. Billing first and shipping later, the delivery is
   * raised *from* the invoice and carries the link itself — downstream, which
   * the upstream query cannot see and which used to read as "Order: Not used"
   * on a transaction that plainly had one.
   *
   * All of them, not the first. Goods from one receipt can answer two orders,
   * and naming one of them is worse than naming none: it reads as the whole
   * answer.
   */
  const linkedLater = orderInChain ? [] : await sql`
    select distinct o.id, o.doc_no
      from fulfilment_link k
      join document_line ol on ol.id = k.order_line_id
      join document o on o.id = fn_current_document(ol.document_id)
      join document_line fl on fl.id = k.fulfilment_line_id
     where o.doc_type = ${orderType}
       and (
         -- upstream: this document bills a goods line that was linked
         exists (
           select 1 from document_line il
            where il.document_id in (${versionsOf(documentId)})
              and il.source_line_id = fl.id)
         -- downstream: goods raised from this document, linked afterwards
         or fl.document_id in (
           select d.id from document d
            where d.source_document_id in (${versionsOf(documentId)})
              and d.status = 'POSTED')
       )
     order by o.doc_no`;

  const order: TransactionOrigin["order"] =
    orderInChain ? { state: "USED", doc: orderInChain }
    : linkedLater.length > 0
      ? { state: "LINKED_LATER",
          docs: (linkedLater as unknown as { id: string; doc_no: string }[])
            .map((o) => ({ id: o.id, doc_no: o.doc_no })) }
      : { state: "NOT_USED" };

  // Everything that moved goods for this invoice, in either direction: the
  // one it was raised from, and any raised from it afterwards.
  const movedFrom = chain.filter((c) => c.doc_type === moveType);
  const movedAfter = await sql`
    select id, doc_no, doc_type from document
     where company_id = ${companyId} and doc_type = ${moveType} and status = 'POSTED'
       and source_document_id in (${versionsOf(documentId)})
     order by doc_no`;
  const fulfilmentAfter =
    movedAfter as unknown as { id: string; doc_no: string; doc_type: string }[];
  const fulfilmentDocs = [...movedFrom, ...fulfilmentAfter];

  // Nothing physical to deliver. A service invoice is complete with no
  // delivery and must not be drawn as waiting for one.
  const [stocked] = await sql`
    select count(*)::int as n
      from document_line dl join item i on i.id = dl.item_id
     where dl.document_id = ${documentId} and i.is_stocked`;

  let fulfilment: OriginFulfilment;
  if (Number(stocked.n) === 0) {
    fulfilment = { state: "NOT_REQUIRED" };
  } else {
    // The same reckoning the two halves of the invoice use, rather than a
    // second opinion about the same goods.
    const progress = await getInvoiceProgress(companyId, documentId);
    const outstanding = Number(progress?.goods.outstanding ?? 0);
    fulfilment =
      fulfilmentDocs.length === 0 ? { state: "PENDING" }
      : outstanding > 0.0001
        ? { state: "PARTIAL", outstanding, unit: progress?.unit ?? null }
        : { state: "DONE" };
  }

  const owed = await getDocumentOutstanding(documentId);
  const gross = Number(doc.gross_total);
  const payment: TransactionOrigin["payment"] =
    owed <= 0.0001 ? "PAID" : owed >= gross - 0.0001 ? "UNPAID" : "PARTIAL";

  return {
    startedFrom: orderInChain ? "ORDER" : chain.length > 0 ? "FULFILMENT" : "INVOICE",
    startDoc: orderInChain ?? chain[chain.length - 1] ?? null,
    order,
    fulfilment,
    fulfilmentBefore: movedFrom,
    fulfilmentAfter,
    payment,
    // The tester's rule, said on the document rather than discovered by
    // pressing a button that is not there: an order-based invoice is
    // corrected at the order.
    correctAt: orderInChain ? { kind: "ORDER", doc: orderInChain } : { kind: "SELF" },
    sales,
  };
}

/**
 * Money this partner has on account, for an invoice that could use it.
 *
 * Matched to the invoice's own kind: a customer's receipt settles a sales
 * invoice and a supplier payment a purchase one, which is the same rule
 * ordinary settlement follows and stops a deposit from one side being offered
 * against the other's bill.
 */
export async function getAdvancesFor(companyId: string, documentId: string) {
  const [doc] = await sql`
    select partner_id, doc_type, currency from document
     where id = ${documentId} and company_id = ${companyId}`;
  if (!doc) return [];
  const kind = doc.doc_type === "PURCHASE_INVOICE" ? "SUPPLIER_PAYMENT" : "CUSTOMER_RECEIPT";

  // Only advances paid in the bill's own currency can settle it; for a
  // foreign one, what is left is shown in that currency.
  return sql`
    select payment_id, doc_no, to_char(doc_date, 'YYYY-MM-DD') as doc_date,
           case when currency = 'MMK' then available else fc_available end as available
      from v_partner_advance
     where company_id = ${companyId}
       and partner_id = ${doc.partner_id}
       and doc_type = ${kind}
       and currency = ${doc.currency}
     order by doc_date, doc_no`;
}

/** One application of one advance: which invoice took it, and when. */
export type AdvanceApplication = {
  invoice_id: string;
  invoice_no: string;
  /** The invoice's old-system id (s126010015), when it was imported. */
  invoice_ref: string | null;
  application_id: string | null;
  application_no: string | null;
  applied_on: string;
  amount: number;
};

/** One advance, with what has become of it. */
export type AdvanceRow = {
  id: string;
  doc_no: string;
  doc_date: string;
  partner_id: string;
  partner_code: string;
  partner_name: string;
  branch: string | null;
  /** How the money came in or went out (0141), and the wallet or bank's own ID. */
  method: string | null;
  method_kind: string | null;
  reference: string | null;
  /** The old system's reference for the payment itself (sa26010001), when it has one. */
  old_ref: string | null;
  /** The cash or bank account it moved through. */
  account: string | null;
  taken: number;
  applied: number;
  remaining: number;
  applications: AdvanceApplication[];
};

/**
 * Every advance taken from a customer or paid to a supplier, and what became
 * of each.
 *
 * v_partner_advance answers a different question — what is still available to
 * apply — and so drops an advance the moment it is fully spent. That is right
 * for the apply panel, which must not offer money that is gone, and wrong for
 * anyone asking what happened to a deposit: the fully spent one is exactly
 * the case where "when was it applied" is the whole question, and until now
 * it left the screens entirely.
 *
 * What makes a receipt an advance is not a flag but where it posted: to the
 * advances account rather than to the control account, because it relieved no
 * invoice. So that is what this asks. A flag would be a second opinion about
 * something the ledger already states, and the two would drift.
 *
 * Applications count only while both the application and the invoice stand,
 * the same condition v_partner_advance and v_open_item apply — so a voided
 * application puts the money back here too, and stops being listed under the
 * advance it once spent.
 */
export async function getAdvanceLedger(
  companyId: string,
  side: "CUSTOMER" | "SUPPLIER",
  locs: string[] | null = null
) {
  const kind = side === "CUSTOMER" ? "CUSTOMER_RECEIPT" : "SUPPLIER_PAYMENT";
  const role = side === "CUSTOMER" ? "CUSTOMER_ADVANCE" : "SUPPLIER_ADVANCE";

  // Joined through system_account rather than fn_system_account, which raises
  // when the role is not configured: a company set up before the advance
  // accounts existed should see an empty list, not an error page.
  const advances = sql`
    select d.id
      from document d
     where d.company_id = ${companyId}
       ${locs ? sql`and d.location_id = any(${locs})` : sql``}
       and d.doc_type = ${kind}
       and d.status = 'POSTED'
       -- Voiding a receipt reverses it: the original goes to REVERSED, which
       -- the status test above drops, and a mirror document is posted for the
       -- negative. That mirror is not an advance anybody holds, and counting
       -- it would subtract returned money from the deposits still held.
       and d.reverses_document_id is null
       and exists (
             select 1 from journal_line jl
               join system_account sa
                 on sa.account_id = jl.account_id
                and sa.company_id = d.company_id
                and sa.role = ${role}
              where jl.journal_entry_id = d.journal_entry_id)`;

  const rows = await sql`
    select d.id, d.doc_no, to_char(d.doc_date, 'YYYY-MM-DD') as doc_date,
           d.partner_id, p.code as partner_code, p.name as partner_name,
           l.name as branch,
           pc.name as method, pc.kind as method_kind, d.payment_reference as reference, d.reference as old_ref,
           (select x.code || ' · ' || x.name from journal_line jl join account x on x.id = jl.account_id
             where jl.journal_entry_id = d.journal_entry_id and x.is_cash_account limit 1) as account,
           d.gross_total::float                                    as taken,
           coalesce(a.applied, 0)::float                           as applied,
           (d.gross_total - coalesce(a.applied, 0))::float         as remaining
      from document d
      join business_partner p on p.id = d.partner_id
      left join location l on l.id = d.location_id
      left join payment_channel pc on pc.id = d.payment_channel_id
      left join (
            select pa.payment_id, sum(pa.amount) as applied
              from payment_allocation pa
              join document inv on inv.id = pa.invoice_id
              left join document app on app.id = pa.applied_by_document_id
             where inv.status = 'POSTED'
               and (pa.applied_by_document_id is null or app.status = 'POSTED')
             group by pa.payment_id
      ) a on a.payment_id = d.id
     where d.id in (${advances})
     order by d.doc_date desc, d.doc_no desc`;

  const applied = await sql`
    select pa.payment_id,
           pa.invoice_id, inv.doc_no as invoice_no, inv.source_ref as invoice_ref,
           pa.applied_by_document_id as application_id,
           app.doc_no as application_no,
           -- The application document's own date where there is one. An
           -- allocation made at the moment the money was taken has no
           -- application document and no date of its own but the payment's.
           to_char(coalesce(app.doc_date, pa.created_at::date), 'YYYY-MM-DD') as applied_on,
           pa.amount::float as amount
      from payment_allocation pa
      join document inv on inv.id = pa.invoice_id
      left join document app on app.id = pa.applied_by_document_id
     where pa.company_id = ${companyId}
       and pa.payment_id in (${advances})
       and inv.status = 'POSTED'
       and (pa.applied_by_document_id is null or app.status = 'POSTED')
     order by 6, app.doc_no, inv.doc_no`;

  const byPayment = new Map<string, AdvanceApplication[]>();
  for (const a of applied as unknown as (AdvanceApplication & { payment_id: string })[]) {
    const list = byPayment.get(a.payment_id) ?? [];
    list.push(a);
    byPayment.set(a.payment_id, list);
  }

  return (rows as unknown as AdvanceRow[]).map((r) => ({
    ...r, applications: byPayment.get(r.id) ?? [],
  }));
}

/**
 * Every version of a document number, oldest first.
 *
 * A correction keeps the number and posts the next version, so the number on
 * a customer's copy has to lead to all of them: the one standing now, and
 * every one it replaced, each with the reason it was replaced and by whom.
 * That last part is the point — a version history without the reason is a
 * list of numbers that changed, which tells nobody anything.
 *
 * The AMEND row sits on the version that was replaced, not on its
 * replacement, so the reason reads as "why this one stopped being right".
 */
export async function getDocumentVersions(companyId: string, docNo: string | null) {
  if (!docNo) return [];
  return sql`
    select d.id, d.version, d.status, d.gross_total, d.doc_date,
           d.superseded_by_document_id is not null as superseded,
           h.reason, h.acted_at,
           u.name as edited_by, u.initials as edited_initials
      from document d
      left join document_history h
             on h.document_id = d.id and h.action = 'AMEND'
      left join app_user u on u.id = h.acted_by
     where d.company_id = ${companyId} and d.doc_no = ${docNo}
     order by d.version`;
}

// ------------------------------------------------------- consignment --

/**
 * Every consignment agreement, with its item lines nested — the settlement
 * rule each item is received under, and how much of it is currently on
 * consigned stock (received minus consumed, derived rather than stored, the
 * same as every other on-hand figure in this app).
 */
export async function getConsignmentAgreements(companyId: string) {
  return sql`
    -- Quoted, so Postgres keeps the capitals. The keys inside the lines below
    -- are built camelCase by json_build_object and the screens read them that
    -- way; these three came back partner_name and friends, so every consignor
    -- rendered blank — and worse, the receive form's dropdown carried an
    -- undefined value, so choosing a consignor matched no agreement and the
    -- items section with the quantity box never appeared at all.
    select ag.id, ag.memo, ag.created_at,
           p.id as "partnerId", p.code as "partnerCode", p.name as "partnerName",
           coalesce(json_agg(json_build_object(
             'lineId', al.id,
             'itemId', i.id, 'itemCode', i.code, 'itemName', i.name,
             'pricingMethod', al.pricing_method, 'pricingValue', al.pricing_value,
             'isActive', al.is_active,
             'onHand', coalesce(lot.on_hand, 0)
           ) order by i.code) filter (where al.id is not null), '[]') as lines
      from consignment_agreement ag
      join business_partner p on p.id = ag.partner_id
      left join consignment_agreement_line al on al.agreement_id = ag.id
      left join item i on i.id = al.item_id
      left join lateral (
            select sum(cl.qty_received) - coalesce(sum(consumed.qty), 0) as on_hand
              from consignment_lot cl
              left join lateral (
                    select sum(c.qty) as qty from consignment_lot_consumption c
                     where c.lot_id = cl.id
              ) consumed on true
             where cl.agreement_line_id = al.id
      ) lot on true
     where ag.company_id = ${companyId}
     group by ag.id, ag.memo, ag.created_at, p.id, p.code, p.name
     order by p.name`;
}

/**
 * Suppliers with a consignment agreement on file — the only partners a
 * consignment receipt can legally name, so this is the receive form's
 * supplier list rather than every supplier in the company.
 */
/**
 * Suppliers a new consignment agreement could be made with: every active
 * supplier that does not already have one, since consignment_agreement is
 * unique per (company, partner).
 *
 * This deliberately reads from business_partner rather than from the
 * agreements themselves. Sourcing it from consignment_agreement — as it was
 * originally written — meant the "new agreement" dropdown only ever offered
 * consignors who already had an agreement, so the first one could never be
 * created through the UI on a database that had suppliers but no agreements.
 */
export async function getConsignmentSupplierChoices(companyId: string) {
  return sql`
    select p.id, p.code, p.name
      from business_partner p
     where p.company_id = ${companyId}
       and p.is_supplier
       and p.is_active
       and not exists (
             select 1 from consignment_agreement ag
              where ag.company_id = p.company_id and ag.partner_id = p.id
           )
     order by p.code`;
}

/**
 * Consigned stock currently on hand, item by item, with the consignor(s) and
 * rate(s) behind it — the breakdown a consignment sale needs to preview its
 * settlement, and what the inventory screen shows to make ownership visible
 * rather than folding consigned units into one on-hand figure that does not
 * say whose they are.
 */
export async function getConsignedStockOnHand(companyId: string) {
  return sql`
    select i.id as item_id, i.code as item_code, i.name as item_name,
           l.id as location_id, l.code as location_code, l.name as location_name,
           p.id as consignor_id, p.code as consignor_code, p.name as consignor_name,
           al.pricing_method, al.pricing_value,
           sum(cl.qty_received) - coalesce(sum(consumed.qty), 0) as on_hand
      from consignment_lot cl
      join item i on i.id = cl.item_id
      join location l on l.id = cl.location_id
      join consignment_agreement_line al on al.id = cl.agreement_line_id
      join consignment_agreement ag on ag.id = al.agreement_id
      join business_partner p on p.id = ag.partner_id
      left join lateral (
            select sum(c.qty) as qty from consignment_lot_consumption c
             where c.lot_id = cl.id
      ) consumed on true
     where cl.company_id = ${companyId}
     group by i.id, i.code, i.name, l.id, l.code, l.name,
              p.id, p.code, p.name, al.pricing_method, al.pricing_value
    having sum(cl.qty_received) - coalesce(sum(consumed.qty), 0) > 0.0001
     order by i.code, l.code`;
}

/**
 * Owned on-hand for the same items that carry consigned stock, joined
 * alongside it — what makes "owned 100 / consigned 50" possible to show as
 * one line rather than two screens the reader has to reconcile by hand.
 */
export async function getOwnedStockForItems(companyId: string, itemIds: string[]) {
  if (itemIds.length === 0) return [];
  return sql`
    select item_id, location_id, qty_on_hand
      from v_stock_on_hand
     where company_id = ${companyId} and item_id = any(${itemIds})`;
}

/**
 * Everything the spreadsheet importer checks a row against. One round trip,
 * because the validator is pure and needs the whole picture in hand before it
 * can say anything about a file.
 */
export async function getImportMasterData(companyId: string) {
  const [items, categories, brands, uoms, attributes, options, variantOptions] = await Promise.all([
    // Hidden ones too: they still own their code and barcode, and a row naming one brings it back.
    sql`select id, code, serial, name, barcode, item_group_id, brand_id, base_uom_id, parent_item_id, code_is_manual,
               not is_active as hidden
          from item where company_id = ${companyId}`,
    sql`select id, code, name, parent_id, identity from item_group
          where company_id = ${companyId} and is_active`,
    sql`select id, code, name from brand where company_id = ${companyId} and is_active`,
    sql`select id, code, name from uom where company_id = ${companyId} and is_active`,
    // What a product can vary by (Storage, Colour…), for the Model rows of the sheet.
    sql`select id, code, name, sort_order, identities from variant_attribute
          where company_id = ${companyId} and is_active order by sort_order, name`,
    sql`select id, attribute_id, code, name, physical_value from variant_option
          where company_id = ${companyId} and is_active`,
    sql`select o.item_id, o.option_id from item_variant_option o join item i on i.id = o.item_id
          where i.company_id = ${companyId} and i.is_active`,
  ]);
  return { items, categories, brands, uoms, attributes, options, variantOptions };
}

/**
 * Everything that has been voided or edited, newest first.
 *
 * The log is the point of the feature: a document that vanished from a list
 * with no trace is indistinguishable from one that was never entered, and
 * that is precisely the property this system is sold as not having. So every
 * void and every edit is readable here, with what the document said before,
 * what replaced or reversed it, and when.
 *
 * `acted_by` is selected even though nothing sets it yet. When there are
 * users, rows written from that day carry one and older rows keep their
 * honest null — which is a better answer than attributing them to whoever
 * happened to be added first.
 */
export async function getDocumentHistory(companyId: string, limit = 200) {
  return sql`
    select h.id, h.action, h.reason, h.detail, h.acted_by, h.acted_at,
           d.id            as document_id,
           d.doc_no        as document_no,
           d.doc_type,
           d.status,
           to_char(d.doc_date, 'YYYY-MM-DD') as doc_date,
           d.gross_total,
           p.name          as partner_name,
           r.id            as related_document_id,
           r.doc_no        as related_no,
           r.doc_type      as related_type
      from document_history h
      join document d on d.id = h.document_id
      left join document r on r.id = h.related_id
      left join business_partner p on p.id = d.partner_id
     where h.company_id = ${companyId}
     order by h.acted_at desc
     limit ${limit}`;
}

/**
 * Negative Stock — Pending Reconciliation.
 *
 * Stock that went out before anything recorded it arriving, still awaiting a
 * receipt or an adjustment. Each row carries the price it was charged out at
 * and the document that price came from, so the reconciliation screen states
 * both rather than asking someone to supply a figure.
 */
export async function getNegativeStock(companyId: string) {
  return sql`
    select * from v_negative_stock
     where company_id = ${companyId}
     order by created_at`;
}

/** Past imports, newest first, with what each one actually created. */
export async function getImportBatches(companyId: string) {
  return sql`
    select b.id, b.ref, b.filename, b.row_count, b.status, b.created_at,
           (select count(*)::int from item i where i.import_batch_id = b.id) as items_created,
           (select count(*)::int from document d where d.import_batch_id = b.id) as documents
      from import_batch b
     where b.company_id = ${companyId}
     order by b.created_at desc`;
}

/** Everything the cash/bank receipt importer checks a row against. */
export async function getVoucherImportMasterData(companyId: string) {
  const [accounts, locations, openPeriods] = await Promise.all([
    sql`select id, code, name, is_postable, is_control, is_cash_account, is_bank_account
          from account where company_id = ${companyId} and is_active order by code`,
    sql`select id, code, name, parent_id, is_active
          from location where company_id = ${companyId}`,
    // Checked up front so a date in a closed period is reported against its
    // row, rather than failing the whole import at the moment of posting.
    sql`select to_char(start_date, 'YYYY-MM-DD') as start_date,
               to_char(end_date, 'YYYY-MM-DD') as end_date
          from fiscal_period where company_id = ${companyId} and status = 'OPEN'`,
  ]);
  return { accounts, locations, openPeriods };
}

// ------------------------------------------------------- journal entries --

export type JournalEntryFilters = {
  from?: string;
  to?: string;
  accountId?: string;
  locationId?: string;
  docType?: string;
  docNo?: string;
  q?: string;
};

/**
 * Every posted entry, newest first, with its own debit and credit totals —
 * the ledger read chronologically rather than one account at a time.
 *
 * The general ledger answers "what happened to this account". This answers
 * "what has been posted", which is the question someone asks when they are
 * looking for a document rather than reconciling a balance, and it was the
 * one screen the app had no answer for.
 *
 * Filtering is done here rather than in the browser because the entry list
 * grows with every document ever posted, unlike the master-data lists that
 * DataTable filters client-side.
 */
export async function getJournalEntries(companyId: string, f: JournalEntryFilters = {}) {
  const like = (v?: string) => (v && v.trim() ? `%${v.trim()}%` : null);
  const docNo = like(f.docNo);
  const q = like(f.q);

  return sql`
    select je.id, je.entry_no,
           to_char(je.entry_date, 'YYYY-MM-DD') as entry_date,
           je.memo, je.source_type,
           d.id as document_id, d.doc_no, d.doc_type, d.status,
           p.name as partner_name,
           sum(case when jl.base_amount > 0 then  jl.base_amount else 0 end) as debit,
           sum(case when jl.base_amount < 0 then -jl.base_amount else 0 end) as credit
      from journal_entry je
      join journal_line jl on jl.journal_entry_id = je.id
      left join document d on d.id = je.source_id
      left join business_partner p on p.id = d.partner_id
     where je.company_id = ${companyId}
       ${f.from ? sql`and je.entry_date >= ${f.from}::date` : sql``}
       ${f.to ? sql`and je.entry_date <= ${f.to}::date` : sql``}
       ${f.docType ? sql`and d.doc_type = ${f.docType}` : sql``}
       ${docNo ? sql`and d.doc_no ilike ${docNo}` : sql``}
       ${q ? sql`and (je.memo ilike ${q} or d.doc_no ilike ${q} or je.entry_no ilike ${q})` : sql``}
       -- An account or a branch filter asks whether the entry touches one,
       -- not whether every line does: an entry is the unit here, and showing
       -- half of one would make it look unbalanced.
       ${f.accountId ? sql`
         and exists (select 1 from journal_line x
                      where x.journal_entry_id = je.id and x.account_id = ${f.accountId})` : sql``}
       ${f.locationId ? sql`
         and exists (select 1 from journal_line x
                      where x.journal_entry_id = je.id
                        ${branchFilterOn(sql`x`, f.locationId)})` : sql``}
     group by je.id, je.entry_no, je.entry_date, je.memo, je.source_type,
              d.id, d.doc_no, d.doc_type, d.status, p.name
     order by je.entry_date desc, je.entry_no desc
     limit 500`;
}

/** The lines behind a set of entries, for the rows the list expands. */
export async function getJournalEntryLines(companyId: string, entryIds: string[]) {
  if (entryIds.length === 0) return [];
  return sql`
    select jl.journal_entry_id, jl.line_no, jl.base_amount, jl.memo,
           a.code as account_code, a.name as account_name,
           p.name as partner_name, l.code as location_code
      from journal_line jl
      join account a on a.id = jl.account_id
      left join business_partner p on p.id = jl.partner_id
      left join location l on l.id = jl.location_id
     where jl.company_id = ${companyId} and jl.journal_entry_id = any(${entryIds})
     order by jl.journal_entry_id, jl.line_no`;
}

/** One entry, its lines, and the document that wrote it. */
export async function getJournalEntry(companyId: string, entryId: string) {
  const [entry] = await sql`
    select je.id, je.entry_no, je.memo, je.source_type,
           to_char(je.entry_date, 'YYYY-MM-DD') as entry_date,
           d.id as document_id, d.doc_no, d.doc_type, d.status,
           d.gross_total, p.name as partner_name, p.code as partner_code
      from journal_entry je
      left join document d on d.id = je.source_id
      left join business_partner p on p.id = d.partner_id
     where je.company_id = ${companyId} and je.id = ${entryId}`;
  if (!entry) return null;

  const lines = await sql`
    select jl.line_no, jl.base_amount, jl.memo,
           a.id as account_id, a.code as account_code, a.name as account_name,
           p.name as partner_name, l.code as location_code
      from journal_line jl
      join account a on a.id = jl.account_id
      left join business_partner p on p.id = jl.partner_id
      left join location l on l.id = jl.location_id
     where jl.company_id = ${companyId} and jl.journal_entry_id = ${entryId}
     order by jl.line_no`;

  return { entry, lines };
}

// --------------------------------------------------------- trial balance --

export type TrialBalanceFilters = {
  asOf?: string;
  locationId?: string;
  accountType?: string;
  /** Put the two halves of every void back on the report. */
  showVoided?: boolean;
};

/**
 * Every account that has moved, with its closing balance on the side it
 * naturally falls.
 *
 * Written against journal_line rather than v_trial_balance because that view
 * groups by fiscal period and has no date bound — a trial balance is always
 * "as at", and asking for one as at the 30th is the normal case, not a
 * variant. The Type column is the section the chart files the account under,
 * not the six-member account_type enum: a chart draws finer distinctions than
 * the enum does, and "Current Assets" is what an accountant expects to read.
 */
export async function getTrialBalanceAsOf(companyId: string, f: TrialBalanceFilters = {}) {
  return sql`
    select a.id, a.code, a.name, a.account_type,
           coalesce(sec.name, initcap(lower(a.account_type::text))) as section,
           sum(case when jl.base_amount > 0 then  jl.base_amount else 0 end) as debit,
           sum(case when jl.base_amount < 0 then -jl.base_amount else 0 end) as credit,
           sum(jl.base_amount) as balance,
           -- The period-end adjusting entries' part (0171): the unadjusted
           -- trial balance is the whole less this.
           sum(case when adj.is_adjusting and jl.base_amount > 0 then  jl.base_amount else 0 end) as adj_debit,
           sum(case when adj.is_adjusting and jl.base_amount < 0 then -jl.base_amount else 0 end) as adj_credit,
           sum(case when adj.is_adjusting then jl.base_amount else 0 end) as adj_balance
      from journal_line jl
      join journal_entry je on je.id = jl.journal_entry_id
      join account a on a.id = jl.account_id
      left join account sec on sec.id = a.parent_id
      left join lateral (select d.is_adjusting from document d where d.id = je.source_id) adj on true
     where jl.company_id = ${companyId}
       -- Before closing: the year-end close empties income and expense into
       -- retained earnings, which is a step after the trial balance, not in it.
       and je.source_type <> 'YEAR_END_CLOSE'
       ${f.asOf ? sql`and je.entry_date <= ${f.asOf}::date` : sql``}
       ${branchFilter(f.locationId)}
       ${liveEntriesOnly(f.showVoided)}
       ${f.accountType ? sql`and a.account_type = ${f.accountType}` : sql``}
     group by a.id, a.code, a.name, a.account_type, sec.name
     -- An account that moved and came back to nil is still part of the
     -- period's story, so it stays: only accounts that never moved are out.
     having sum(case when jl.base_amount > 0 then jl.base_amount else 0 end) <> 0
         or sum(case when jl.base_amount < 0 then jl.base_amount else 0 end) <> 0
     order by a.code`;
}

/**
 * One account's movements, optionally within one branch, with a running
 * balance computed over exactly the rows returned.
 *
 * v_account_ledger cannot do this: its running balance is a window over every
 * movement on the account, so filtering rows out from under it leaves a
 * balance that disagrees with its own column. Computing the window after the
 * filter gives the branch's own running balance, which is the figure someone
 * asking for one branch is actually after.
 */
/**
 * One account's movements, or several read together.
 *
 * Several, because "what happened to this account" is often really "what
 * happened to cash", and cash is four accounts. Reading them one at a time
 * and adding up by hand is the work this is supposed to do. The account each
 * line belongs to comes back with it, since a combined ledger that does not
 * say which account a row is from is just a list.
 *
 * The running balance is over the set as a whole, in date order, which is
 * the figure somebody picking a set of related accounts is after.
 */
export async function getAccountLedgerFiltered(
  companyId: string, accountId: string | string[],
  f: { from?: string; to?: string; branchId?: string | null; showVoided?: boolean } = {},
) {
  const ids = Array.isArray(accountId) ? accountId : [accountId];
  return sql`
    select je.entry_no, je.entry_date, je.memo, jl.memo as line_memo, je.source_type,
           a.code as account_code, a.name as account_name, a.id as account_id,
           d.doc_no, d.doc_type, p.name as partner_name, l.code as location_code,
           case when jl.base_amount > 0 then  jl.base_amount else 0 end as debit,
           case when jl.base_amount < 0 then -jl.base_amount else 0 end as credit,
           sum(jl.base_amount) over (
             order by je.entry_date, je.entry_no, jl.line_no
             rows between unbounded preceding and current row
           ) as running_balance
      from journal_line jl
      join journal_entry je on je.id = jl.journal_entry_id
      join account a on a.id = jl.account_id
      left join document d on d.id = je.source_id
      left join business_partner p on p.id = jl.partner_id
      left join location l on l.id = jl.location_id
     where jl.company_id = ${companyId} and jl.account_id = any(${ids})
       ${f.from ? sql`and je.entry_date >= ${f.from}::date` : sql``}
       ${f.to ? sql`and je.entry_date <= ${f.to}::date` : sql``}
       ${branchFilter(f.branchId)}
       ${liveEntriesOnly(f.showVoided)}
     order by je.entry_date, je.entry_no, jl.line_no`;
}

/**
 * The four figures that frame those movements. Opening is its own sum rather
 * than the first row's running balance — that balance already includes its
 * own row, so reading it would double-count the first movement of the period.
 */
export async function getAccountSummary(
  companyId: string, accountId: string | string[],
  f: { from?: string; to?: string; branchId?: string | null; showVoided?: boolean } = {},
) {
  const ids = Array.isArray(accountId) ? accountId : [accountId];
  const [row] = await sql`
    select
      coalesce(sum(case when ${f.from ? sql`je.entry_date < ${f.from}::date` : sql`false`}
                        then jl.base_amount else 0 end), 0) as opening,
      coalesce(sum(case when jl.base_amount > 0
                         and ${f.from ? sql`je.entry_date >= ${f.from}::date` : sql`true`}
                         and ${f.to ? sql`je.entry_date <= ${f.to}::date` : sql`true`}
                        then jl.base_amount else 0 end), 0) as debits,
      coalesce(sum(case when jl.base_amount < 0
                         and ${f.from ? sql`je.entry_date >= ${f.from}::date` : sql`true`}
                         and ${f.to ? sql`je.entry_date <= ${f.to}::date` : sql`true`}
                        then -jl.base_amount else 0 end), 0) as credits,
      coalesce(sum(case when ${f.to ? sql`je.entry_date <= ${f.to}::date` : sql`true`}
                        then jl.base_amount else 0 end), 0) as closing
      from journal_line jl
      join journal_entry je on je.id = jl.journal_entry_id
     where jl.company_id = ${companyId} and jl.account_id = any(${ids})
       ${branchFilter(f.branchId)}
       ${liveEntriesOnly(f.showVoided)}`;
  return {
    opening: Number(row?.opening ?? 0),
    debits: Number(row?.debits ?? 0),
    credits: Number(row?.credits ?? 0),
    closing: Number(row?.closing ?? 0),
  };
}

/**
 * General Ledger Details [Account], the legacy report: one block per account
 * in code order, each with its movements in the period, the period's total,
 * and its opening and closing. The accounts that hold customers and suppliers
 * (AR and AP control, advances, other payables) split into one block per
 * partner — "Accounts Receivable – ANS Mobile" — from the partner every line
 * on them already carries; the chart keeps one control account. An account
 * with an opening balance and no movement still gets its block.
 */
export async function getLedgerDetails(
  companyId: string, accountId: string | string[],
  f: { from?: string; to?: string; branchId?: string | null; showVoided?: boolean } = {},
) {
  const ids = Array.isArray(accountId) ? accountId : [accountId];
  const splitRows = await sql`
    select fn_resolve_control_account(${companyId}, 'AR_CONTROL', null) as a
    union select fn_resolve_control_account(${companyId}, 'AP_CONTROL', null)
    union select account_id from system_account
     where company_id = ${companyId} and role in ('CUSTOMER_ADVANCE', 'SUPPLIER_ADVANCE', 'OTHER_PAYABLE')
    union select ar_control_id from business_partner where company_id = ${companyId} and ar_control_id is not null
    union select ap_control_id from business_partner where company_id = ${companyId} and ap_control_id is not null`;
  const split = new Set((splitRows as any[]).map((r) => r.a as string).filter(Boolean));

  const [lines, openings, accounts] = await Promise.all([
    sql`
      select jl.account_id, jl.partner_id, p.code as partner_code, p.name as partner_name,
             to_char(je.entry_date, 'YYYY-MM-DD') as entry_date, je.entry_no, je.memo, jl.memo as line_memo,
             d.id as doc_id, d.doc_no, d.doc_type, d.source_ref, d.payment_type,
             case when jl.base_amount > 0 then  jl.base_amount else 0 end::float as debit,
             case when jl.base_amount < 0 then -jl.base_amount else 0 end::float as credit,
             -- The other side: the accounts on the opposite side of this line,
             -- largest first, each with its amount (a sale reads 4110 Sales).
             (select json_agg(json_build_object('account', oa.code || ' ' || oa.name, 'amount', abs(o.amt),
                                                'money', case when oa.is_bank_account then 'Bank' when oa.is_cash_account then 'Cash' end)
                      order by abs(o.amt) desc)
                from (select o.account_id, sum(o.base_amount)::float as amt from journal_line o
                       where o.journal_entry_id = jl.journal_entry_id and o.account_id <> jl.account_id
                         and sign(o.base_amount) = -sign(jl.base_amount)
                       group by o.account_id) o
                join account oa on oa.id = o.account_id) as contra
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
        left join document d on d.id = je.source_id
        left join business_partner p on p.id = jl.partner_id
       where jl.company_id = ${companyId} and jl.account_id = any(${ids})
         ${f.from ? sql`and je.entry_date >= ${f.from}::date` : sql``}
         ${f.to ? sql`and je.entry_date <= ${f.to}::date` : sql``}
         ${branchFilter(f.branchId)}
         ${liveEntriesOnly(f.showVoided)}
       order by je.entry_date, je.entry_no, jl.line_no`,
    f.from ? sql`
      select jl.account_id, jl.partner_id, p.code as partner_code, p.name as partner_name, sum(jl.base_amount)::float as opening
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
        left join business_partner p on p.id = jl.partner_id
       where jl.company_id = ${companyId} and jl.account_id = any(${ids}) and je.entry_date < ${f.from}::date
         ${branchFilter(f.branchId)}
         ${liveEntriesOnly(f.showVoided)}
       group by jl.account_id, jl.partner_id, p.code, p.name
      having sum(jl.base_amount) <> 0` : Promise.resolve([]),
    sql`select id, code, name from account where company_id = ${companyId} and id = any(${ids})`,
  ]);
  const acct = new Map((accounts as any[]).map((a) => [a.id as string, a]));

  type Line = { date: string; entryNo: string; docId: string | null; docNo: string | null; docType: string | null;
                sourceRef: string | null; paymentType: string | null;
                contra: { account: string; amount: number; money?: "Bank" | "Cash" | null }[]; memo: string | null; lineMemo: string | null; debit: number; credit: number };
  type Block = { accountId: string; accountCode: string; accountName: string;
                 partnerId: string | null; partnerCode: string | null; partnerName: string | null;
                 opening: number; debits: number; credits: number; lines: Line[] };
  const blocks = new Map<string, Block>();
  const at = (accountId: string, partnerId: string | null, partnerCode: string | null, partnerName: string | null) => {
    const byPartner = split.has(accountId);
    const k = `${accountId}|${byPartner ? partnerId ?? "" : ""}`;
    if (!blocks.has(k)) {
      const a = acct.get(accountId);
      blocks.set(k, { accountId, accountCode: a?.code ?? "", accountName: a?.name ?? "",
        partnerId: byPartner ? partnerId : null, partnerCode: byPartner ? partnerCode : null,
        partnerName: byPartner ? partnerName : null, opening: 0, debits: 0, credits: 0, lines: [] });
    }
    return blocks.get(k)!;
  };
  for (const o of openings as any[]) at(o.account_id, o.partner_id, o.partner_code, o.partner_name).opening += Number(o.opening);
  for (const r of lines as any[]) {
    const b = at(r.account_id, r.partner_id, r.partner_code, r.partner_name);
    b.debits += Number(r.debit); b.credits += Number(r.credit);
    b.lines.push({ date: r.entry_date, entryNo: r.entry_no, docId: r.doc_id, docNo: r.doc_no, docType: r.doc_type,
                   sourceRef: r.source_ref ?? null, paymentType: r.payment_type ?? null,
                   contra: (r.contra ?? []) as Line["contra"],
                   memo: r.memo, lineMemo: r.line_memo, debit: Number(r.debit), credit: Number(r.credit) });
  }
  const r4 = (n: number) => Math.round(n * 10000) / 10000;
  return [...blocks.values()]
    .map((b) => ({ ...b, opening: r4(b.opening), closing: r4(b.opening + b.debits - b.credits) }))
    // Account code ascending, as the legacy report; within a split account, partners by name, none last.
    .sort((x, y) => x.accountCode.localeCompare(y.accountCode, undefined, { numeric: true })
      || (x.partnerName == null ? 1 : y.partnerName == null ? -1 : x.partnerName.localeCompare(y.partnerName)));
}

// -------------------------------------------------------------- cutover --

/** The posted cutover, if this company has had one. */
export async function getOpeningBatch(companyId: string, branchId?: string | null, part?: "STOCK" | "BALANCES" | null) {
  // A branch's own opening, or the company-wide one that stands for every branch (0285);
  // with a part (0287), that part's batch, or an ALL batch, which stands for both.
  const [batch] = await sql`
    select id, to_char(cutover_date, 'YYYY-MM-DD') as cutover_date, to_char(cutover_date - 1, 'YYYY-MM-DD') as as_at, memo, posted_at, location_id, part
      from opening_batch
     where company_id = ${companyId} and status = 'POSTED'
       and (${branchId ?? null}::uuid is null or location_id is null or location_id = ${branchId ?? null}::uuid)
       and (${part ?? null}::text is null or part in (${part ?? null}, 'ALL'))
     order by location_id nulls last, (part = 'ALL') desc
     limit 1`;
  if (!batch) return null;
  const documents = await sql`
    select d.id, d.doc_no, d.doc_type, d.gross_total, d.reference, d.status,
           to_char(d.doc_date, 'YYYY-MM-DD') as doc_date, p.name as partner_name,
           r.id as reversal_id, r.doc_no as reversal_no,
           -- Added to the posted opening later (0287): the opening's own documents share its posting moment.
           case when d.posted_at > ${batch.posted_at}::timestamptz + interval '1 minute' then to_char(d.posted_at, 'YYYY-MM-DD') end as added_on
      from document d
      left join business_partner p on p.id = d.partner_id
      left join document r on r.id = d.reversed_by_document_id
     where d.opening_batch_id = ${batch.id}
     order by d.doc_type, d.doc_no`;
  // What the stock part holds, for its summary.
  const [stock] = await sql`
    select count(*)::int as lines, coalesce(sum(m.qty), 0) as units, coalesce(sum(m.total_cost), 0) as value
      from stock_movement m join document d on d.id = m.document_id
     where d.opening_batch_id = ${batch.id} and d.status = 'POSTED'`;
  return { batch, documents, stock };
}

/**
 * Each branch's opening (0285): posted (and when), being prepared (a shared
 * draft), or not started. A company-wide opening counts as every branch's.
 */
export async function getOpeningBranches(companyId: string) {
  // Per part (0287): an ALL batch, the branch's or the company-wide one, counts as both parts posted.
  return (await sql`
    select l.id, l.code, l.name,
           (select to_char(b.cutover_date, 'YYYY-MM-DD') from opening_batch b
             where b.company_id = l.company_id and b.status = 'POSTED' and (b.location_id = l.id or b.location_id is null)
               and b.part in ('STOCK', 'ALL') order by b.location_id nulls last limit 1) as stock_start,
           (select to_char(b.cutover_date, 'YYYY-MM-DD') from opening_batch b
             where b.company_id = l.company_id and b.status = 'POSTED' and (b.location_id = l.id or b.location_id is null)
               and b.part in ('BALANCES', 'ALL') order by b.location_id nulls last limit 1) as balances_start,
           (select to_char(d.saved_at, 'DD Mon') from opening_draft d where d.company_id = l.company_id and d.location_id = l.id and d.part = 'STOCK') as stock_draft,
           (select to_char(d.saved_at, 'DD Mon') from opening_draft d where d.company_id = l.company_id and d.location_id = l.id and d.part = 'BALANCES') as balances_draft,
           (select d.draft->>'cutover' from opening_draft d where d.company_id = l.company_id and d.location_id = l.id
             order by d.saved_at desc limit 1) as draft_start
      from location l
     where l.company_id = ${companyId} and l.parent_id is null and l.is_active
     order by l.code`) as unknown as { id: string; code: string; name: string; stock_start: string | null; balances_start: string | null;
       stock_draft: string | null; balances_draft: string | null; draft_start: string | null }[];
}

export async function getOpeningDraft(companyId: string, branchId: string, part: "STOCK" | "BALANCES") {
  const [d] = await sql`select draft, to_char(saved_at, 'DD Mon HH24:MI') as saved_at from opening_draft
                         where company_id = ${companyId} and location_id = ${branchId} and part = ${part}`;
  return d ? { draft: d.draft as unknown, savedAt: d.saved_at as string } : null;
}

// --------------------------------------------------- stock by ownership --

/**
 * What is physically on the shelf, split by who owns it.
 *
 * A hundred shirts in one place can be sixty of yours and forty of two
 * consignors', and the difference is not visible in the warehouse — only
 * here. Owned stock is an asset on the balance sheet; consigned stock is
 * somebody else's goods you are holding, and selling the wrong one posts the
 * wrong accounting. So the split has to be readable before the sale, not
 * reconstructed from the ledger after it.
 */
export async function getStockByOwnership(
  companyId: string, itemId: string, locationId: string,
) {
  const [owned] = await sql`
    select coalesce(fn_qty_on_hand(${companyId}, ${itemId}, ${locationId}), 0) as qty`;

  const consigned = await sql`
    select d.partner_id as consignor_id, p.code as consignor_code, p.name as consignor_name,
           sum(cl.qty_received - coalesce(c.used, 0)) as qty
      from consignment_lot cl
      join document d on d.id = cl.receipt_document_id
      join business_partner p on p.id = d.partner_id
      left join (
        select lot_id, sum(qty) as used from consignment_lot_consumption group by lot_id
      ) c on c.lot_id = cl.id
     where cl.company_id = ${companyId} and cl.item_id = ${itemId}
       and cl.location_id = ${locationId}
     group by d.partner_id, p.code, p.name
    having sum(cl.qty_received - coalesce(c.used, 0)) > 0.0001
     order by p.code`;

  return {
    owned: Number(owned?.qty ?? 0),
    consigned: consigned.map((r: any) => ({
      consignorId: r.consignor_id as string,
      code: r.consignor_code as string,
      name: r.consignor_name as string,
      qty: Number(r.qty),
    })),
  };
}

/** The same split for every item a location holds, for the picker to read. */
export async function getOwnershipMap(companyId: string) {
  const owned = await sql`
    select item_id, location_id, qty_on_hand as qty
      from v_stock_on_hand where company_id = ${companyId}`;
  const consigned = await sql`
    select cl.item_id, cl.location_id, d.partner_id as consignor_id,
           p.code as consignor_code, p.name as consignor_name,
           sum(cl.qty_received - coalesce(c.used, 0)) as qty
      from consignment_lot cl
      join document d on d.id = cl.receipt_document_id
      join business_partner p on p.id = d.partner_id
      left join (
        select lot_id, sum(qty) as used from consignment_lot_consumption group by lot_id
      ) c on c.lot_id = cl.id
     where cl.company_id = ${companyId}
     group by cl.item_id, cl.location_id, d.partner_id, p.code, p.name
    having sum(cl.qty_received - coalesce(c.used, 0)) > 0.0001`;
  return { owned, consigned };
}

/** Consigned goods on this delivery with no settlement standing against them. */
export async function getUnsettledConsignment(companyId: string, deliveryId: string) {
  const rows = await sql`
    select u.consumption_id, u.qty, i.code as item_code, i.name as item_name,
           p.name as consignor_name
      from v_consignment_unsettled u
      join item i on i.id = u.item_id
      join business_partner p on p.id = u.consignor_id
     where u.company_id = ${companyId} and u.delivery_document_id = ${deliveryId}`;
  return rows as unknown as {
    consumption_id: string; qty: string;
    item_code: string; item_name: string; consignor_name: string;
  }[];
}

// ---------------------------------------------------------------------------
// Supplier performance
//
// Six queries, each returning observations rather than scores. Nothing here
// normalizes, weights or decides what counts as enough data — that is
// lib/supplier-metrics.ts, so the radar, the detail table and the CSV all
// reach the same conclusion from the same numbers. These only read posted
// documents and say what happened.
//
// Two rules run through all of them. Amended orders resolve through
// fn_current_document, because a correction retires the version a receipt
// names and counting the retired one reports an order as wholly outstanding.
// And a receipt reaches its order by two routes — named on the line, or
// linked afterwards — so every pairing here is the union of both with the
// same anti-double-count guard v_order_outstanding uses.
// ---------------------------------------------------------------------------

/**
 * Purchase order lines with what the supplier committed to and what arrived.
 *
 * Returns rows, not a figure: the commitment rules are arithmetic over a
 * conversation and live in lib/supplier-commitments.ts where they can be
 * tested without a database. This only fetches the conversation.
 *
 * `to` bounds the receipts as well as the orders, so re-running a past
 * period gives the answer it gave then rather than one improved by what has
 * arrived since.
 */
export async function getSupplierCommitmentData(
  companyId: string, from: string, to: string, supplierIds: string[] | null = null,
) {
  const rows = await sql`
    with ord as (
      select fn_current_document(o.id) as order_id, o.partner_id,
             ol.id as order_line_id, ol.item_id, ol.base_qty as ordered_qty,
             o.doc_date as order_date
        from document o
        join document_line ol on ol.document_id = o.id
       where o.company_id = ${companyId}
         and o.doc_type = 'PURCHASE_ORDER' and o.status = 'POSTED'
         and o.partner_id is not null
         and o.doc_date <= ${to}::date
         ${supplierIds ? sql`and o.partner_id = any(${supplierIds}::uuid[])` : sql``}
    ),
    -- Both routes from a receipt back to the order line it answers.
    recv as (
      select ol.id as order_line_id, gr.doc_date as receipt_date, gl.base_qty as qty
        from document gr
        join document_line gl on gl.document_id = gr.id
        join document_line ol on ol.id = gl.source_line_id
       where gr.company_id = ${companyId}
         and gr.doc_type = 'GOODS_RECEIPT' and gr.status = 'POSTED'
         and gr.doc_date <= ${to}::date
         and not exists (
               select 1 from fulfilment_link fl2
                where fl2.fulfilment_line_id = gl.id
                  and fl2.order_line_id is not distinct from gl.source_line_id)
      union all
      select fl.order_line_id, gr.doc_date, fl.qty
        from fulfilment_link fl
        join document_line gl on gl.id = fl.fulfilment_line_id
        join document gr on gr.id = gl.document_id
       where fl.company_id = ${companyId}
         and gr.doc_type = 'GOODS_RECEIPT' and gr.status = 'POSTED'
         and gr.doc_date <= ${to}::date
    ),
    -- An order closed with a reason is a cancellation, and a cancelled line
    -- is not a supplier failure. Latest closure row wins, as everywhere else.
    closed as (
      select distinct on (fn_current_document(oc.document_id))
             fn_current_document(oc.document_id) as order_id, oc.is_open
        from order_closure oc
       where oc.company_id = ${companyId}
       order by fn_current_document(oc.document_id), oc.closed_at desc
    )
    select ord.order_id, ord.partner_id, ord.order_line_id, ord.item_id,
           ord.ordered_qty::text, ord.order_date,
           bp.code as partner_code, bp.name as partner_name,
           coalesce(cl.is_open, true) as order_open,
           coalesce((
             select json_agg(json_build_object(
                      'id', pc.id, 'qty', pc.qty::float8,
                      'confirmedDate', to_char(pc.confirmed_date, 'YYYY-MM-DD'),
                      'kind', pc.kind,
                      'recordedOn', to_char(pc.recorded_at, 'YYYY-MM-DD'))
                    order by pc.recorded_at, pc.id)
               from purchase_confirmation pc
              where pc.order_line_id = ord.order_line_id
                -- Recorded after the cutoff is a fact this period did not
                -- know; excluding it keeps a historical run reproducible.
                and pc.recorded_at < (${to}::date + 1)
           ), '[]'::json) as confirmations,
           coalesce((
             select json_agg(json_build_object(
                      'date', to_char(rv.receipt_date, 'YYYY-MM-DD'),
                      'qty', rv.qty::float8) order by rv.receipt_date)
               from recv rv where rv.order_line_id = ord.order_line_id
           ), '[]'::json) as receipts
      from ord
      join business_partner bp on bp.id = ord.partner_id
      left join closed cl on cl.order_id = ord.order_id
     where exists (
             select 1 from purchase_confirmation pc
              where pc.order_line_id = ord.order_line_id
                and pc.confirmed_date >= ${from}::date
                and pc.confirmed_date <= ${to}::date)`;

  return rows as unknown as {
    order_id: string; partner_id: string; order_line_id: string; item_id: string;
    ordered_qty: string; order_date: string; order_open: boolean;
    partner_code: string; partner_name: string;
    confirmations: { id: string; qty: number; confirmedDate: string;
                     kind: string; recordedOn: string }[];
    receipts: { date: string; qty: number }[];
  }[];
}

/**
 * Quantity ordered and quantity received, per supplier, for order fulfilment.
 *
 * The cohort is order lines due by the cutoff — an order still within its
 * lead time has not failed to arrive. Over-receipts are capped at the
 * quantity ordered so a supplier cannot score above 100 by sending too much,
 * and a closed order leaves the denominator because a cancellation the buyer
 * asked for is not a supplier's miss.
 */
export async function getSupplierFulfilment(
  companyId: string, from: string, to: string,
) {
  const rows = await sql`
    with ord as (
      select fn_current_document(o.id) as order_id, o.partner_id,
             ol.id as order_line_id, ol.base_qty as ordered_qty
        from document o
        join document_line ol on ol.document_id = o.id
       where o.company_id = ${companyId}
         and o.doc_type = 'PURCHASE_ORDER' and o.status = 'POSTED'
         and o.partner_id is not null
         and o.doc_date >= ${from}::date and o.doc_date <= ${to}::date
    ),
    closed as (
      select distinct on (fn_current_document(oc.document_id))
             fn_current_document(oc.document_id) as order_id, oc.is_open
        from order_closure oc
       where oc.company_id = ${companyId}
       order by fn_current_document(oc.document_id), oc.closed_at desc
    ),
    recv as (
      select ol.id as order_line_id, sum(gl.base_qty) as qty
        from document gr
        join document_line gl on gl.document_id = gr.id
        join document_line ol on ol.id = gl.source_line_id
       where gr.company_id = ${companyId}
         and gr.doc_type = 'GOODS_RECEIPT' and gr.status = 'POSTED'
         and gr.doc_date <= ${to}::date
         and not exists (
               select 1 from fulfilment_link fl2
                where fl2.fulfilment_line_id = gl.id
                  and fl2.order_line_id is not distinct from gl.source_line_id)
       group by ol.id
      union all
      select fl.order_line_id, sum(fl.qty)
        from fulfilment_link fl
        join document_line gl on gl.id = fl.fulfilment_line_id
        join document gr on gr.id = gl.document_id
       where fl.company_id = ${companyId}
         and gr.doc_type = 'GOODS_RECEIPT' and gr.status = 'POSTED'
         and gr.doc_date <= ${to}::date
       group by fl.order_line_id
    )
    select ord.partner_id, bp.code as partner_code, bp.name as partner_name,
           sum(ord.ordered_qty)::text as ordered,
           -- least(), so 12 delivered against 10 ordered is 10 fulfilled and
           -- not 120% of a promise.
           sum(least(coalesce(rv.qty, 0), ord.ordered_qty))::text as received,
           count(*)::int as lines
      from ord
      join business_partner bp on bp.id = ord.partner_id
      left join closed cl on cl.order_id = ord.order_id
      left join lateral (
            select sum(qty) as qty from recv where recv.order_line_id = ord.order_line_id
      ) rv on true
     where coalesce(cl.is_open, true)
     group by ord.partner_id, bp.code, bp.name`;

  return rows as unknown as {
    partner_id: string; partner_code: string; partner_name: string;
    ordered: string; received: string; lines: number;
  }[];
}

/**
 * Every order-to-receipt duration, for lead-time consistency.
 *
 * One row per pairing rather than an average, because the metric is about
 * the spread and an average has thrown that away. Weighted by quantity at
 * the point of use, so a token early box does not count as much as the bulk
 * of the order arriving late.
 */
export async function getSupplierLeadTimeObservations(
  companyId: string, from: string, to: string,
) {
  const rows = await sql`
    select po.partner_id, (gr.doc_date - po.doc_date)::int as days,
           gl.base_qty::text as qty,
           to_char(gr.doc_date, 'YYYY-MM') as month
      from document gr
      join document_line gl on gl.document_id = gr.id
      join document_line ol on ol.id = gl.source_line_id
      join document po on po.id = ol.document_id
     where gr.company_id = ${companyId}
       and gr.doc_type = 'GOODS_RECEIPT' and gr.status = 'POSTED'
       and po.doc_type = 'PURCHASE_ORDER'
       and gr.doc_date >= ${from}::date and gr.doc_date <= ${to}::date
       and gr.doc_date >= po.doc_date
       and not exists (
             select 1 from fulfilment_link fl2
              where fl2.fulfilment_line_id = gl.id
                and fl2.order_line_id is not distinct from gl.source_line_id)
    union all
    select po.partner_id, (gr.doc_date - po.doc_date)::int, fl.qty::text,
           to_char(gr.doc_date, 'YYYY-MM')
      from fulfilment_link fl
      join document_line gl on gl.id = fl.fulfilment_line_id
      join document gr on gr.id = gl.document_id
      join document_line ol on ol.id = fl.order_line_id
      join document po on po.id = ol.document_id
     where fl.company_id = ${companyId}
       and gr.doc_type = 'GOODS_RECEIPT' and gr.status = 'POSTED'
       and po.doc_type = 'PURCHASE_ORDER'
       and gr.doc_date >= ${from}::date and gr.doc_date <= ${to}::date
       and gr.doc_date >= po.doc_date`;

  return rows as unknown as {
    partner_id: string; days: number; qty: string; month: string;
  }[];
}

/**
 * What each supplier charged for each item, for the two price metrics.
 *
 * Grouped to item and supplier so competitiveness can compare across
 * suppliers and stability can compare a supplier with itself. Currency is
 * carried through and grouped on rather than assumed: posting writes MMK at
 * rate 1 today, but a price comparison that silently mixed currencies if
 * that ever changed would be wrong in a way nobody would notice.
 *
 * Unit prices are per base unit, so an item bought by the box from one
 * supplier and by the piece from another compares honestly.
 */
export async function getSupplierPriceObservations(
  companyId: string, from: string, to: string,
) {
  const rows = await sql`
    select d.partner_id, dl.item_id, d.currency,
           dl.base_qty::text as qty,
           -- net_amount is after trade discount, which is what was paid.
           (dl.net_amount / nullif(dl.base_qty, 0))::text as unit_price,
           d.doc_date
      from document d
      join document_line dl on dl.document_id = d.id
     where d.company_id = ${companyId}
       and d.doc_type = 'PURCHASE_INVOICE' and d.status = 'POSTED'
       and d.partner_id is not null
       and d.doc_date >= ${from}::date and d.doc_date <= ${to}::date
       and dl.item_id is not null
       and dl.base_qty > 0 and dl.net_amount > 0`;

  return rows as unknown as {
    partner_id: string; item_id: string; currency: string;
    qty: string; unit_price: string; doc_date: string;
  }[];
}

/**
 * How many receipts each completed order took, for delivery completeness.
 *
 * Only orders fully received within the period are eligible: one still
 * arriving has not yet failed to arrive at once.
 */
/**
 * Per supplier, over the goods receipts in the period: units received, units
 * refused at the door (a refused receipt line, D-P7), and units reported
 * faulty after the receipt posted (fault_report, 0224). One pass, grouped;
 * the receipt's (company, type, date) index and fault_report's line index.
 */
export async function getSupplierQuality(companyId: string, from: string, to: string) {
  return sql`
    select gr.partner_id,
           count(distinct gr.id)::int as receipts,
           coalesce(sum(gl.base_qty), 0)::float as received,
           coalesce(sum(gl.base_qty) filter (where gl.reject_reason is not null), 0)::float as refused,
           coalesce(sum(f.qty), 0)::float as faulty
      from document gr
      join document_line gl on gl.document_id = gr.id
      left join (select receipt_line_id, sum(qty) as qty from fault_report
                  where company_id = ${companyId} group by receipt_line_id) f on f.receipt_line_id = gl.id
     where gr.company_id = ${companyId} and gr.doc_type = 'GOODS_RECEIPT' and gr.status = 'POSTED'
       and gr.partner_id is not null
       and gr.doc_date >= ${from}::date and gr.doc_date <= ${to}::date
     group by gr.partner_id` as unknown as Promise<{ partner_id: string; receipts: number; received: number; refused: number; faulty: number }[]>;
}

export async function getSupplierDeliveryCompleteness(
  companyId: string, from: string, to: string,
) {
  const rows = await sql`
    with ord as (
      select fn_current_document(o.id) as order_id, o.partner_id,
             ol.id as order_line_id, ol.base_qty as ordered_qty
        from document o
        join document_line ol on ol.document_id = o.id
       where o.company_id = ${companyId}
         and o.doc_type = 'PURCHASE_ORDER' and o.status = 'POSTED'
         and o.partner_id is not null and o.doc_date <= ${to}::date
    ),
    recv as (
      select ol.id as order_line_id, gr.id as receipt_id, gr.doc_date,
             gl.base_qty as qty
        from document gr
        join document_line gl on gl.document_id = gr.id
        join document_line ol on ol.id = gl.source_line_id
       where gr.company_id = ${companyId}
         and gr.doc_type = 'GOODS_RECEIPT' and gr.status = 'POSTED'
         and gr.doc_date <= ${to}::date
         and not exists (
               select 1 from fulfilment_link fl2
                where fl2.fulfilment_line_id = gl.id
                  and fl2.order_line_id is not distinct from gl.source_line_id)
      union all
      select fl.order_line_id, gr.id, gr.doc_date, fl.qty
        from fulfilment_link fl
        join document_line gl on gl.id = fl.fulfilment_line_id
        join document gr on gr.id = gl.document_id
       where fl.company_id = ${companyId}
         and gr.doc_type = 'GOODS_RECEIPT' and gr.status = 'POSTED'
         and gr.doc_date <= ${to}::date
    ),
    -- Collapsed to one row per order line BEFORE joining to the order.
    -- Joining the two directly multiplies each line by its own receipts, so
    -- a line for 100 delivered in two runs sums as 200 ordered against 100
    -- received and never registers as complete. The same fan-out overstated
    -- inventory aging by 78% once; pre-aggregating is the fix in both cases.
    per_line as (
      select order_line_id, sum(qty) as qty,
             count(distinct receipt_id) as receipts,
             max(doc_date) as last_receipt
        from recv
       group by order_line_id
    ),
    per_order as (
      select ord.order_id, ord.partner_id,
             sum(ord.ordered_qty) as ordered,
             coalesce(sum(pl.qty), 0) as received,
             -- Receipts across the whole order, not per line: an order of
             -- three lines that arrived together came in one shipment.
             (select count(distinct rv2.receipt_id)
                from recv rv2
                join ord o2 on o2.order_line_id = rv2.order_line_id
               where o2.order_id = ord.order_id) as receipts,
             max(pl.last_receipt) as completed_on
        from ord
        left join per_line pl on pl.order_line_id = ord.order_line_id
       group by ord.order_id, ord.partner_id
    )
    select partner_id,
           count(*)::int as completed_orders,
           count(*) filter (where receipts = 1)::int as single_receipt_orders
      from per_order
     where received >= ordered and ordered > 0
       and completed_on >= ${from}::date and completed_on <= ${to}::date
     group by partner_id`;

  return rows as unknown as {
    partner_id: string; completed_orders: number; single_receipt_orders: number;
  }[];
}

/**
 * Invoices that disagree with the order or the receipt behind them.
 *
 * An investigative figure, not an accusation: nothing distinguishes a
 * supplier overcharging from our own buyer keying the order wrong, or from
 * a price change both sides agreed and nobody recorded. It says where to go
 * and look.
 *
 * Counted per invoice rather than per line, so one invoice with nine wrong
 * lines is one thing to investigate rather than nine. A receipt invoiced
 * twice is counted once for the same reason.
 */
export async function getSupplierMatchingVariance(
  companyId: string, from: string, to: string,
) {
  const rows = await sql`
    with inv as (
      select d.id, d.partner_id, dl.id as line_id, dl.item_id,
             dl.base_qty, dl.unit_price / coalesce(nullif(dl.conversion_factor, 0), 1) as unit_price
        from document d
        join document_line dl on dl.document_id = d.id
       where d.company_id = ${companyId}
         and d.doc_type = 'PURCHASE_INVOICE' and d.status = 'POSTED'
         and d.partner_id is not null and dl.item_id is not null
         and d.doc_date >= ${from}::date and d.doc_date <= ${to}::date
    ),
    -- What the order said, reached through whichever line the invoice names.
    ordered as (
      select inv.line_id,
             ol.unit_price / coalesce(nullif(ol.conversion_factor, 0), 1) as ordered_price, ol.base_qty as ordered_qty
        from inv
        join document_line il on il.id = inv.line_id
        join document_line ol on ol.id = il.source_line_id
        join document po on po.id = ol.document_id
       where po.doc_type = 'PURCHASE_ORDER'
    ),
    flagged as (
      select inv.id, inv.partner_id,
             bool_or(
               o.ordered_price is not null
               and abs(inv.unit_price - o.ordered_price)
                   > greatest(o.ordered_price * 0.005, 0.01)
             ) as price_variance,
             bool_or(
               o.ordered_qty is not null and inv.base_qty > o.ordered_qty
             ) as qty_variance
        from inv
        left join ordered o on o.line_id = inv.line_id
       group by inv.id, inv.partner_id
    )
    select partner_id,
           count(*)::int as invoices,
           count(*) filter (where price_variance or qty_variance)::int as with_variance
      from flagged
     group by partner_id`;

  return rows as unknown as {
    partner_id: string; invoices: number; with_variance: number;
  }[];
}

/** Purchase spend per supplier in the period, for the KPI row and weighting. */
export async function getSupplierSpend(
  companyId: string, from: string, to: string,
) {
  const rows = await sql`
    select d.partner_id, bp.code, bp.name,
           sum(d.net_total)::text as spend,
           count(*)::int as invoices
      from document d
      join business_partner bp on bp.id = d.partner_id
     where d.company_id = ${companyId}
       and d.doc_type = 'PURCHASE_INVOICE' and d.opening_batch_id is null and d.status = 'POSTED' and d.reverses_document_id is null
       and d.doc_date >= ${from}::date and d.doc_date <= ${to}::date
     group by d.partner_id, bp.code, bp.name`;

  return rows as unknown as {
    partner_id: string; code: string; name: string; spend: string; invoices: number;
  }[];
}

/**
 * One order's lines with every delivery date its supplier has given.
 *
 * Powers the panel on the order itself: what was promised, what it was
 * changed to, and who changed it. The resolution into a schedule is done in
 * lib/supplier-commitments.ts, the same code the metric uses, so the order
 * screen and the scoreboard can never tell different stories about the same
 * supplier.
 */
export async function getOrderConfirmations(documentId: string) {
  const rows = await sql`
    select dl.id as order_line_id, dl.line_no, dl.base_qty::text as ordered_qty,
           i.code as item_code, i.name as item_name,
           coalesce((
             select json_agg(json_build_object(
                      'id', pc.id, 'qty', pc.qty::float8,
                      'confirmedDate', to_char(pc.confirmed_date, 'YYYY-MM-DD'),
                      'kind', pc.kind,
                      'recordedOn', to_char(pc.recorded_at, 'YYYY-MM-DD'),
                      'source', pc.source, 'note', pc.note)
                    order by pc.recorded_at, pc.id)
               from purchase_confirmation pc
              where pc.order_line_id = dl.id
           ), '[]'::json) as confirmations
      from document_line dl
      left join item i on i.id = dl.item_id
     where dl.document_id = ${documentId}
     order by dl.line_no`;

  return rows as unknown as {
    order_line_id: string; line_no: number; ordered_qty: string;
    item_code: string | null; item_name: string | null;
    confirmations: {
      id: string; qty: number; confirmedDate: string; kind: string;
      recordedOn: string; source: string | null; note: string | null;
    }[];
  }[];
}

/**
 * What this company decided good looks like.
 *
 * Returns the stored object as-is and leaves merging with the defaults to
 * lib/supplier-metrics.ts. Storing a partial object matters: a company that
 * has set only an on-time target should pick up a later change to the other
 * defaults, and a row full of copied defaults would freeze them forever.
 */
export async function getSupplierPerformanceSetting(companyId: string) {
  const [row] = await sql`
    select thresholds, targets, calc_version, updated_at
      from supplier_performance_setting where company_id = ${companyId}`;
  return (row ?? null) as {
    thresholds: Record<string, number>; targets: Record<string, number>;
    calc_version: number; updated_at: string;
  } | null;
}

/** Saved radar layouts, the default first. */
export async function getRadarPresets(companyId: string) {
  const rows = await sql`
    select id, name, axes, is_default, updated_at
      from supplier_radar_preset
     where company_id = ${companyId}
     order by is_default desc, name`;
  return rows as unknown as {
    id: string; name: string; axes: string[]; is_default: boolean;
    updated_at: string;
  }[];
}

/**
 * Month-by-month figures for one supplier, for the trend strip.
 *
 * Only the metrics that genuinely have a monthly value. A price premium is
 * measured against what *other* suppliers charged in the same window, and a
 * month in which nobody else bought the item has no reference price at all
 * — a monthly line for it would be mostly gaps joined by straight lines
 * that look like measurements. Those metrics have no trend rather than a
 * misleading one.
 */
export async function getSupplierFulfilmentByMonth(
  companyId: string, partnerId: string, from: string, to: string,
) {
  const rows = await sql`
    with ord as (
      select fn_current_document(o.id) as order_id,
             to_char(o.doc_date, 'YYYY-MM') as month,
             ol.id as order_line_id, ol.base_qty as ordered_qty
        from document o
        join document_line ol on ol.document_id = o.id
       where o.company_id = ${companyId}
         and o.doc_type = 'PURCHASE_ORDER' and o.status = 'POSTED'
         and o.partner_id = ${partnerId}
         and o.doc_date >= ${from}::date and o.doc_date <= ${to}::date
    ),
    closed as (
      select distinct on (fn_current_document(oc.document_id))
             fn_current_document(oc.document_id) as order_id, oc.is_open
        from order_closure oc
       where oc.company_id = ${companyId}
       order by fn_current_document(oc.document_id), oc.closed_at desc
    ),
    -- Pre-aggregated per line before it meets the order, or one line with
    -- two receipts would count its ordered quantity twice.
    recv as (
      select order_line_id, sum(qty) as qty from (
        select ol.id as order_line_id, gl.base_qty as qty
          from document gr
          join document_line gl on gl.document_id = gr.id
          join document_line ol on ol.id = gl.source_line_id
         where gr.company_id = ${companyId}
           and gr.doc_type = 'GOODS_RECEIPT' and gr.status = 'POSTED'
           and gr.doc_date <= ${to}::date
           and not exists (
                 select 1 from fulfilment_link fl2
                  where fl2.fulfilment_line_id = gl.id
                    and fl2.order_line_id is not distinct from gl.source_line_id)
        union all
        select fl.order_line_id, fl.qty
          from fulfilment_link fl
          join document_line gl on gl.id = fl.fulfilment_line_id
          join document gr on gr.id = gl.document_id
         where fl.company_id = ${companyId}
           and gr.doc_type = 'GOODS_RECEIPT' and gr.status = 'POSTED'
           and gr.doc_date <= ${to}::date
      ) x group by order_line_id
    )
    select ord.month,
           sum(ord.ordered_qty)::text as ordered,
           sum(least(coalesce(rv.qty, 0), ord.ordered_qty))::text as received
      from ord
      left join closed cl on cl.order_id = ord.order_id
      left join recv rv on rv.order_line_id = ord.order_line_id
     where coalesce(cl.is_open, true)
     group by ord.month
     order by ord.month`;

  return rows as unknown as { month: string; ordered: string; received: string }[];
}

/**
 * Inventory and cost of sales, reconciled two ways.
 *
 * This is perpetual FIFO: a purchase debits Inventory and never reaches the
 * income statement, and cost of sales is recognised per delivery from the
 * layers actually consumed. So the familiar
 *
 *     COGS = opening inventory + purchases - closing inventory
 *
 * is not how anything here is computed. It is an identity that should fall
 * out, and this report exists to show whether it does — and, where it does
 * not, to name the reason rather than bury it.
 *
 * It does not reconcile by itself whenever stock leaves for a reason that is
 * not a sale. A promotional giveaway credits Inventory and debits promotion
 * expense; a write-off debits inventory adjustment. Both are "opening plus
 * purchases less closing" and neither is cost of goods sold, so every
 * release is shown against the account it was actually charged to.
 *
 * Nothing here is a plug. Where the two sides disagree the difference is
 * reported as a difference.
 */
export async function getInventoryCogsReconciliation(
  companyId: string, from: string, to: string, branchId?: string | null,
) {
  // The accounts by the role they play, never by account_type. 5010 Purchase
  // Return, 5020 Purchase Discounts and 5300 Inventory Adjustment are all
  // typed COGS and not one of them is cost of goods sold; summing the type
  // would overstate it by every write-off in the period.
  const [roles] = (await sql`
    select fn_resolve_account(${companyId}, 'INVENTORY', null, null, null) as inventory,
           fn_resolve_account(${companyId}, 'COGS',      null, null, null) as cogs,
           fn_system_account(${companyId}, 'SHIPPED_NOT_INVOICED') as held,
           -- Goods on the way are still stock (0300): leaving on the truck is a transfer, not an issue.
           (select coalesce(array_agg(account_id), '{}') from system_account
             where company_id = ${companyId} and role in ('GOODS_TO_CUSTOMERS', 'GOODS_BETWEEN_BRANCHES')) as on_way,
           -- Optional: a chart without one simply has no carriage line.
           (select account_id from system_account
             where company_id = ${companyId} and role = 'CARRIAGE_INWARD') as carriage`) as unknown as
    Array<{ inventory: string | null; cogs: string | null; held: string | null; on_way: string[]; carriage: string | null }>;

  if (!roles?.inventory) return null;
  const inventoryIds = [roles.inventory, ...roles.on_way];
  const cogsId = roles.cogs;
  const heldId = roles.held;

  /* Opening is everything posted before the period opens, closing everything
     up to and including its last day — the same account, read at two dates,
     so the two can never be measured on different bases. */
  const p_bal = (async () => {
    const [bal] = (await sql`
      select
        coalesce(sum(jl.base_amount) filter (
          where je.entry_date < ${from}::date), 0) as opening,
        coalesce(sum(jl.base_amount) filter (
          where je.entry_date <= ${to}::date), 0) as closing
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
       where jl.company_id = ${companyId}
         and jl.account_id = any(${inventoryIds}::uuid[])
         ${branchFilter(branchId)}`) as unknown as
      Array<{ opening: string; closing: string }>;

    /* Every movement through the inventory account inside the period, against
       whatever sat on the other side of it.

       Three rules, tried in order, because the journal answers the question
       with different certainty depending on the entry.

       An entry with one counter-account is unambiguous: stock moved and its
       cost went there.

       An entry with several is not, in general — but often one of them
       exactly offsets the inventory movement, and that one is the answer. A
       sales return credits cost of sales, credits the return account and
       debits a customer advance all at once; the 2,000 of stock coming back
       pairs with the 2,000 credited to cost of sales and with nothing else.
       Matching on that is the difference between reporting the return where
       it belongs and reporting it as "returned by customer" and leaving the
       reader to work it out.

       Where neither holds, the movement is reported against the kind of
       document that made it rather than split across candidates. An earlier
       draft allocated in proportion, which turned that same 2,000 return into
       333.33 of cost of sales — a precise-looking answer to a question the
       journal cannot settle. Totals are exact under all three; what varies is
       how finely they can honestly be attributed.

       An entry with no counter-account at all is a transfer: one warehouse's
       inventory credited, another's debited, the same account both times. It
       has nowhere to be attributed and is reported as itself rather than
       dropped, which is what the first draft did. */
    return bal;
  })();
  const p_movement = (async () => {
    const movement = (await sql`
      with inv as (
        select je.id as entry_id, je.source_type,
               -- A void's mirror: stock moving because a document was undone, which
               -- the report names as such rather than as more of the same kind.
               bool_or(d.reverses_document_id is not null) as voided,
               sum(jl.base_amount) as net,
               sum(case when jl.base_amount > 0 then jl.base_amount else 0 end) as into_stock,
               sum(case when jl.base_amount < 0 then -jl.base_amount else 0 end) as out_of_stock
          from journal_line jl
          join journal_entry je on je.id = jl.journal_entry_id
          left join document d on d.id = je.source_id
         where jl.company_id = ${companyId}
           and jl.account_id = any(${inventoryIds}::uuid[])
           and je.entry_date between ${from}::date and ${to}::date
           ${branchFilter(branchId)}
         group by je.id, je.source_type
      ),
      counter as (
        select jl.journal_entry_id as entry_id, jl.account_id,
               sum(jl.base_amount) as amount
          from journal_line jl
         where jl.journal_entry_id in (select entry_id from inv)
           and jl.account_id <> all(${inventoryIds}::uuid[])
         group by jl.journal_entry_id, jl.account_id
      ),
      only_one as (
        select entry_id, min(account_id::text)::uuid as account_id
          from counter group by entry_id having count(*) = 1
      ),
      exact as (
        -- The single counter-account that offsets the inventory movement
        -- exactly. Only where there is one: two lines of the same size would
        -- be a coin toss, and a coin toss is not an attribution.
        select c.entry_id, min(c.account_id::text)::uuid as account_id
          from counter c
          join inv i on i.entry_id = c.entry_id
         where c.amount = -i.net and i.net <> 0
         group by c.entry_id having count(*) = 1
      )
      select a.id as account_id, a.code, a.name, a.account_type, inv.source_type, inv.voided,
             sum(inv.into_stock) as into_stock,
             sum(inv.out_of_stock) as out_of_stock,
             count(*)::int as entries
        from inv
        left join only_one o on o.entry_id = inv.entry_id
        left join exact    e on e.entry_id = inv.entry_id
        left join account  a on a.id = coalesce(o.account_id, e.account_id)
       group by a.id, a.code, a.name, a.account_type, inv.source_type, inv.voided
      having sum(inv.into_stock) + sum(inv.out_of_stock) <> 0
       order by a.code nulls last, inv.source_type`) as unknown as Array<{
        account_id: string | null; code: string | null; name: string | null;
        account_type: string | null; source_type: string; voided: boolean | null;
        into_stock: string; out_of_stock: string; entries: number;
      }>;

    /* The FIFO side, which is the stock ledger's own answer and owes nothing to
       the journal. Consigned goods are deliberately absent: they live in
       consignment_lot, never in stock_lot, and a consigned delivery posts no
       inventory movement at all, so they are out of both sides by construction
       rather than by being filtered here. */
    return movement;
  })();
  const p_fifo = (async () => {
    const [fifo] = (await sql`
      select coalesce(sum(o.qty_remaining * o.unit_cost), 0) as value,
             count(*) filter (where o.qty_remaining > 0)::int as lots
        from v_stock_lot_open o
        join location l on l.id = o.location_id
       where o.company_id = ${companyId}
         and o.qty_remaining <> 0
         ${branchId ? sql`and (l.id = ${branchId} or l.parent_id = ${branchId})` : sql``}`
    ) as unknown as Array<{ value: string; lots: number }>;

    /* Goods issued that no layer covered. They carry a provisional cost until a
       receipt arrives, so they are a real part of what the shelf is worth and
       the commonest honest reason the two sides differ on any given day. */
    return fifo;
  })();
  const p_negative = (async () => {
    const [negative] = (await sql`
      select coalesce(sum(n.qty * n.provisional_unit_cost), 0) as value,
             coalesce(sum(n.qty), 0) as qty
        from v_negative_stock n
        join location l on l.id = n.location_id
       where n.company_id = ${companyId}
         ${branchId ? sql`and (l.id = ${branchId} or l.parent_id = ${branchId})` : sql``}`
    ) as unknown as Array<{ value: string; qty: string }>;

    /* Cost of sales as the stock ledger recorded it, consumption by consumption.
       expense_account_id is what makes this exact: every consumption records
       where its cost was charged, so a giveaway separates from a sale by what
       was written at the time rather than by inference now. */
    return negative;
  })();
  const p_consumption = (async () => {
    const consumption = (await sql`
      select a.id as account_id, a.code, a.name, d.doc_type,
             -- Drawn by a document since undone: its stock came back as a new
             -- layer while this consumption stays on record.
             (d.status = 'REVERSED') as reversed,
             -- Given free with the sale (a FOC line): its cost goes straight to
             -- cost of sales, since no invoice will ever bill it (2026-11-29).
             (dl.foc_reason_id is not null) as free,
             coalesce(sum(c.qty * c.unit_cost), 0) as value
        from stock_lot_consumption c
        join stock_movement sm on sm.id = c.stock_movement_id
        join location l on l.id = sm.location_id
        left join document d on d.id = sm.document_id
        left join document_line dl on dl.id = sm.document_line_id
        left join account a on a.id = c.expense_account_id
       where c.company_id = ${companyId}
         and sm.movement_date between ${from}::date and ${to}::date
         ${branchId ? sql`and (l.id = ${branchId} or l.parent_id = ${branchId})` : sql``}
       group by a.id, a.code, a.name, d.doc_type, (d.status = 'REVERSED'), (dl.foc_reason_id is not null)
       having coalesce(sum(c.qty * c.unit_cost), 0) <> 0
       order by a.code`) as unknown as Array<{
        account_id: string | null; code: string | null; name: string | null; doc_type: string | null; reversed: boolean | null; free: boolean | null; value: string;
      }>;

    /* Goods put back by a customer return credit cost of sales, so the ledger's
       figure is net of them. The stock ledger records the return as a new layer
       rather than as a negative consumption, so consumption alone is gross —
       and comparing a gross figure with a net one reports a difference that is
       not there. The returns are taken off here, from the same journal the
       posted figure comes from. */
    return consumption;
  })();
  const p_returnedToCogs = (async () => {
    const [returnedToCogs] = cogsId ? (await sql`
      select coalesce(-sum(jl.base_amount), 0) as value
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
       where jl.company_id = ${companyId}
         and jl.account_id = ${cogsId}
         and jl.base_amount < 0
         and je.entry_date between ${from}::date and ${to}::date
         ${branchFilter(branchId)}`) as unknown as Array<{ value: string }>
      : [{ value: "0" }];

    /* What the general ledger says cost of sales was, for the same period. */
    return returnedToCogs;
  })();
  const p_postedCogs = (async () => {
    const [postedCogs] = cogsId ? (await sql`
      select coalesce(sum(jl.base_amount), 0) as value
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
       where jl.company_id = ${companyId}
         and jl.account_id = ${cogsId}
         and je.entry_date between ${from}::date and ${to}::date
         ${branchFilter(branchId)}`) as unknown as Array<{ value: string }>
      : [{ value: "0" }];

    /* The step between inventory and cost of sales.

       Stock leaving no longer becomes cost of sales in one move. It goes to
       1090 when the goods leave and reaches 5000 when the invoice bills them,
       so the reconciliation has to show three accounts and two steps rather
       than two accounts and one — otherwise a month that shipped more than it
       billed looks like inventory that went nowhere.

       `shippedIn` is what deliveries put there in the period, `invoicedOut`
       what invoices took to cost of sales, and `unclaimed` is what the
       allocation rows say is still sitting there. Closing and unclaimed must
       agree; where they do not, cost reached the account by a route nothing
       claimed, or a claim exists for cost that never arrived. */
    /* The two movements are not read off the signs of the journal lines.
       A reversal debits this account, so "every positive line" is not
       "goods shipped" — it is goods shipped plus every invoice anybody
       voided. And a delivery sent against a bill already raised credits the
       account in its own entry, so "every negative line" is not "invoices"
       either.
       What is released is exactly what the claims say: every allocation row
       carries the cost it moved and the document whose entry moved it. What
       was shipped in then follows from the account itself — where it
       started, where it ended, and what left it — which needs no attribution
       at all. */
    return postedCogs;
  })();
  const p_heldBal = (async () => {
    const heldBal = heldId
      ? ((await sql`
          select
            coalesce(sum(jl.base_amount) filter (
              where je.entry_date < ${from}::date), 0) as opening,
            coalesce(sum(jl.base_amount) filter (
              where je.entry_date <= ${to}::date), 0) as closing
            from journal_line jl
            join journal_entry je on je.id = jl.journal_entry_id
           where jl.company_id = ${companyId}
             and jl.account_id = ${heldId}
             ${branchFilter(branchId)}`) as unknown as Array<{
               opening: string; closing: string }>)[0]
      : null;

    return heldBal;
  })();
  const p_releasedRow = (async () => {
    const [releasedRow] = heldId
      ? ((await sql`
          -- Claims, plus what invoices booked ahead of their goods and less what
          -- deliveries released of it (0178): all of it left 1090 for cost of sales.
          -- Counter sales are left out: the till invoice takes its goods and their
          -- cost in one entry (Dr cost of sales / Cr inventory) and its claim rows
          -- point at its own layers, so nothing of it ever passed through 1090.
          select (select coalesce(sum(al.qty * al.unit_cost), 0)
                    from sales_cost_allocation al
                    join document pd on pd.id = al.posted_by_document_id
                    join stock_lot_consumption sc on sc.id = al.consumption_id
                    join stock_movement ssm on ssm.id = sc.stock_movement_id
                   where al.company_id = ${companyId}
                     -- …nor the void of one, whose negative claim rows point at the
                     -- original sale's own layers.
                     and not (pd.doc_type = 'SALES_INVOICE'
                              and (ssm.document_id = pd.id or ssm.document_id is not distinct from pd.reverses_document_id))
                     and pd.posting_date between ${from}::date and ${to}::date
                     ${branchId ? sql`and (pd.location_id = ${branchId} or exists (
                 select 1 from location l where l.id = pd.location_id
                  and l.parent_id = ${branchId}))` : sql``})
               + (select coalesce(sum(b.amount), 0)
                    from sales_cost_booked b
                    join document pd on pd.id = b.document_id
                   where b.company_id = ${companyId}
                     and pd.posting_date between ${from}::date and ${to}::date
                     ${branchId ? sql`and (pd.location_id = ${branchId} or exists (
                 select 1 from location l where l.id = pd.location_id
                  and l.parent_id = ${branchId}))` : sql``}) as value`) as unknown as
          Array<{ value: string }>)
      : [{ value: "0" }];

    /* Cost of sales that arrived by a claim being released, which is what
       the allocation rows should equal.
       Named precisely, because 5000 has other legitimate sources and
       comparing against all of them would make this check fail for reasons
       that are not faults: a customer return credits it, a repriced receipt
       corrects it, and goods issued before they were received debit it
       directly because there is no layer for an invoice to claim. A release
       always posts cost of sales and the holding account in the same entry,
       so that pairing is the thing to look for. */
    return releasedRow;
  })();
  const p_cogsFromSales = (async () => {
    const [cogsFromSales] = cogsId && heldId
      ? ((await sql`
          select coalesce(sum(jl.base_amount), 0) as value
            from journal_line jl
            join journal_entry je on je.id = jl.journal_entry_id
           where jl.company_id = ${companyId}
             and jl.account_id = ${cogsId}
             and je.entry_date between ${from}::date and ${to}::date
             and exists (
               select 1 from document d
                where d.journal_entry_id = je.id
                  and (exists (select 1 from sales_cost_allocation a
                                 join stock_lot_consumption sc on sc.id = a.consumption_id
                                 join stock_movement ssm on ssm.id = sc.stock_movement_id
                                where a.posted_by_document_id = d.id
                                  -- not a counter sale costing its own goods (see above)
                                  and not (d.doc_type = 'SALES_INVOICE'
                                           and (ssm.document_id = d.id or ssm.document_id is not distinct from d.reverses_document_id)))
                       or exists (select 1 from sales_cost_booked b where b.document_id = d.id)))
             ${branchFilter(branchId)}`) as unknown as Array<{ value: string }>)
      : [{ value: "0" }];

    return cogsFromSales;
  })();
  const p_unclaimed = (async () => {
    const [unclaimed] = heldId
      ? ((await sql`
          -- Less what invoices booked ahead of goods not yet sent (0178): 1090 holds both.
          select (select coalesce(sum(value_unclaimed), 0)
                    from v_delivery_cost_unclaimed
                   where company_id = ${companyId}
                     and posting_date <= ${to}::date
                     ${branchId ? sql`and (location_id = ${branchId} or exists (
                 select 1 from location l where l.id = location_id
                  and l.parent_id = ${branchId}))` : sql``})
               - (select coalesce(sum(value_ahead), 0)
                    from v_invoice_cost_booked_ahead
                   where company_id = ${companyId}
                     and posting_date <= ${to}::date
                     ${branchId ? sql`and (location_id = ${branchId} or exists (
                 select 1 from location l where l.id = location_id
                  and l.parent_id = ${branchId}))` : sql``}) as value`) as unknown as
          Array<{ value: string }>)
      : [{ value: "0" }];

    // The codes as this company's chart numbers them, for the labels.
    return unclaimed;
  })();
  const p_codes = (async () => {
    const [codes] = (await sql`
      select (select code from account where id = ${heldId}) as held,
             (select code from account where id = ${cogsId}) as cogs`) as unknown as
      Array<{ held: string | null; cogs: string | null }>;

    return codes;
  })();
  /* Carriage inward left in expense for the period: a courier's bill booked to
     5120 and not (yet) spread onto the goods it brought (0162). Net, so what
     was spread back onto inventory is not counted twice. */
  const p_carriage = (async () => {
    if (!roles.carriage) return null;
    const [c] = (await sql`
      select a.code, a.name,
             (select coalesce(sum(jl.base_amount), 0)
                from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
               where jl.company_id = ${companyId} and jl.account_id = a.id
                 and je.entry_date between ${from}::date and ${to}::date
                 ${branchFilter(branchId)}) as net
        from account a where a.id = ${roles.carriage}`) as unknown as
      Array<{ code: string; name: string; net: string }>;
    return c ?? null;
  })();
  /* Every query above depends only on the roles, so they all go to the
     database at once: two round trips for the whole report instead of a
     dozen in a row, which is most of its time from far away. */
  const [bal, movement, fifo, negative, consumption, returnedToCogs, postedCogs, heldBal, releasedRow, cogsFromSales, unclaimed, codes, carriage] = await Promise.all([
    p_bal, p_movement, p_fifo, p_negative, p_consumption, p_returnedToCogs, p_postedCogs, p_heldBal, p_releasedRow, p_cogsFromSales, p_unclaimed, p_codes, p_carriage,
  ]);
  const held = heldBal
    ? {
        opening: heldBal.opening,
        closing: heldBal.closing,
        invoiced_out: releasedRow.value,
        cogs_from_sales: cogsFromSales.value,
        shipped_in: String(
          Number(heldBal.closing) - Number(heldBal.opening) + Number(releasedRow.value)),
      }
    : null;

  return {
    inventoryIds, cogsId, heldId, bal, movement, fifo, negative, consumption,
    postedCogs, returnedToCogs, carriage,
    heldCode: codes?.held ?? "Shipped not invoiced", cogsCode: codes?.cogs ?? "cost of sales",
    held: held ? { ...held, unclaimed: unclaimed.value } : null,
  };
}

/** How a sales report is cut. */
/** township is not a tab: it feeds the region map's zoom, code = the region, name = the township. */
export type SalesBreakdownBy = "item" | "model" | "brand" | "customer" | "region" | "township" | "category";

/** One row of a sales breakdown. */
export type SalesBreakdownRow = {
  key: string; code: string; name: string;
  /** Units invoiced in the period, free goods excluded. */
  qty: number;
  freeQty: number;
  invoices: number;
  gross: number;
  discount: number;
  /** Net sales invoiced in the period. */
  revenue: number;
  /** Invoiced in the period with no goods out behind it yet. */
  unmatched: number;
  returned: number;
  cost: number;
  margin: number;
  marginPct: number | null;
};

/**
 * The grouping, as the key the halves of a sales report are joined on.
 * Category means the top of the tree an item is filed under, not the
 * sub-category, because "which categories sell" is asked about the top level.
 */
/**
 * The model an item with no parent product belongs to, read off its name:
 * "iPhone 16 256GB Black" is an iPhone 16. Everything from the storage on
 * is the variant; a name with no storage in it is its own model.
 */
const MODEL_OF_NAME = sql`regexp_replace(i.name, ' +[0-9]+ *(GB|TB)( .*)?$', '', 'i')`;

function salesDimension(by: SalesBreakdownBy) {
  return {
    dim: {
      item:     sql`i.id::text`,
      customer: sql`d.partner_id::text`,
      region:   sql`coalesce(p.region, '')`,
      township: sql`coalesce(p.region, '') || '|' || coalesce(p.township, '')`,
      category: sql`coalesce(pg.id, g.id)::text`,
      model:    sql`coalesce(m.id::text, 'n:' || ${MODEL_OF_NAME})`,
      brand:    sql`coalesce(b.id::text, 'none')`,
    }[by],
    code: {
      item:     sql`i.code`,
      customer: sql`p.code`,
      region:   sql`coalesce(p.region, '—')`,
      township: sql`coalesce(p.region, '')`,
      category: sql`coalesce(pg.code, g.code)`,
      model:    sql`coalesce(m.code, ${MODEL_OF_NAME})`,
      brand:    sql`coalesce(b.code, '—')`,
    }[by],
    name: {
      item:     sql`i.name`,
      customer: sql`p.name`,
      region:   sql`coalesce(p.region, 'No region')`,
      township: sql`coalesce(p.township, '')`,
      category: sql`coalesce(pg.name, g.name)`,
      model:    sql`coalesce(m.name, ${MODEL_OF_NAME})`,
      brand:    sql`coalesce(b.name, 'No brand')`,
    }[by],
    // A model is a product with variants, or a phone tracked by its serial:
    // an accessory sold by quantity is neither, so the Models view leaves it out (owner 2026-12-19).
    joins: sql`
      join item i on i.id = dl.item_id
       ${by === "model" ? sql`and (i.parent_item_id is not null or i.identity <> 'NONE')` : sql``}
      left join item_group g on g.id = i.item_group_id
      left join item_group pg on pg.id = g.parent_id
      left join item m on m.id = i.parent_item_id
      left join brand b on b.id = coalesce(m.brand_id, i.brand_id)
      left join business_partner p on p.id = d.partner_id`,
  };
}

/**
 * Net sales per key, week by week, for the small trend lines in the sales
 * report (2026-12-07): one grouped query for every row on the page.
 */
export async function getSalesTrend(
  companyId: string, from: string, to: string, by: SalesBreakdownBy,
  branchId?: string | null, partnerId?: string | null,
): Promise<Map<string, number[]>> {
  const { dim, joins } = salesDimension(by);
  const rows = await sql`
    select ${dim} as key, (date_trunc('week', d.posting_date)::date - date_trunc('week', ${from}::date)::date) / 7 as w,
           sum(dl.net_amount)::float as v
      from document_line dl
      join document d on d.id = dl.document_id
      ${joins}
     where d.company_id = ${companyId} and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED'
       and d.posting_date between ${from}::date and ${to}::date and dl.foc_reason_id is null
       ${salesBranch(sql`d.location_id`, branchId)} ${partnerId ? sql`and d.partner_id = ${partnerId}` : sql`and not d.at_cost`}
     group by 1, 2` as unknown as { key: string; w: number; v: number }[];
  const weeks = Math.max(1, Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / (7 * 86_400_000)) + 1);
  const out = new Map<string, number[]>();
  for (const r of rows) {
    const a = out.get(r.key) ?? out.set(r.key, Array(weeks).fill(0)).get(r.key)!;
    if (r.w >= 0 && r.w < weeks) a[r.w] += r.v;
  }
  return out;
}

/** Each model's net sales split by its variants (the items under it), for the stacked bars. */
export async function getModelVariants(
  companyId: string, from: string, to: string, branchId?: string | null, partnerId?: string | null,
): Promise<Map<string, { name: string; revenue: number }[]>> {
  const { dim, joins } = salesDimension("model");
  const rows = await sql`
    select ${dim} as key, i.name, sum(dl.net_amount)::float as revenue
      from document_line dl
      join document d on d.id = dl.document_id
      ${joins}
     where d.company_id = ${companyId} and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED'
       and d.posting_date between ${from}::date and ${to}::date and dl.foc_reason_id is null
       ${salesBranch(sql`d.location_id`, branchId)} ${partnerId ? sql`and d.partner_id = ${partnerId}` : sql`and not d.at_cost`}
     group by 1, 2 order by 3 desc` as unknown as { key: string; name: string; revenue: number }[];
  const out = new Map<string, { name: string; revenue: number }[]>();
  for (const r of rows) (out.get(r.key) ?? out.set(r.key, []).get(r.key)!).push({ name: r.name, revenue: r.revenue });
  return out;
}

/** A document is in a branch if it is that branch or a warehouse under it. */
function salesBranch(col: ReturnType<typeof sql>, branchId?: string | null) {
  if (!branchId) return sql``;
  return sql`and (${col} = ${branchId} or exists (
    select 1 from location l where l.id = ${col} and l.parent_id = ${branchId}))`;
}

/** One invoice line's worth of sale, with however much of it has shipped. */
type MatchedSale = {
  invoiceId: string;
  month: string;
  key: string; code: string; name: string;
  qty: number; gross: number; discount: number; revenue: number;
  matchedQty: number; matchedRevenue: number; matchedCost: number;
};

/**
 * Sales invoiced in the period, each line set against the cost of the goods
 * behind it.
 *
 * Read from the allocation rows, which are the ledger's own answer. When an
 * invoice bills delivered goods it claims the exact FIFO layers they went
 * out on and posts their cost to 5000; those claims are what this reads. No
 * matching is reconstructed here and no FIFO is recomputed — the engine
 * already decided, at posting time, which layers this sale consumed, and a
 * report that worked it out again could disagree with the ledger.
 *
 * Revenue with no claim behind it is revenue for goods that have not gone
 * out. It is reported separately rather than counted as pure margin.
 *
 * Goods that are not stocked — services, fees, anything with no layers to
 * consume — are matched in full at no cost. They are earned when invoiced
 * and there is no delivery owing on them, so holding their revenue outside
 * the margin for ever would be the wrong answer, not a cautious one.
 */
async function matchInvoicedSales(
  companyId: string, from: string, to: string,
  by: SalesBreakdownBy, branchId?: string | null,
): Promise<MatchedSale[]> {
  const { dim, code, name, joins } = salesDimension(by);

  const rows = (await sql`
    select d.id as invoice_id,
           to_char(d.posting_date, 'YYYY-MM') as month,
           ${dim} as key, ${code} as code, ${name} as name,
           sum(dl.base_qty) as qty,
           sum(dl.base_qty * coalesce(dl.unit_price, 0) / coalesce(nullif(dl.conversion_factor, 0), 1)) as gross,
           sum(coalesce(dl.discount_amount, 0)
             + coalesce(dl.volume_discount_amount, 0)
             + coalesce(dl.invoice_discount_amount, 0)) as discount,
           sum(dl.net_amount) as net,
           -- Stocked goods are matched by what was claimed against them.
           -- Anything not stocked has nothing to claim and nothing owing.
           sum(case when i.is_stocked then coalesce(alloc.qty, 0)
                    else dl.base_qty end) as matched_qty,
           coalesce(sum(alloc.cost), 0) as matched_cost
      from document_line dl
      join document d on d.id = dl.document_id
      ${joins}
      left join lateral (
        select sum(a.qty) as qty, sum(a.qty * a.unit_cost) as cost
          from sales_cost_allocation a
         where a.invoice_line_id = dl.id
      ) alloc on true
     where d.company_id = ${companyId}
       and d.doc_type = 'SALES_INVOICE'
       and d.status = 'POSTED'
       and d.posting_date between ${from}::date and ${to}::date
       and dl.foc_reason_id is null
       ${salesBranch(sql`d.location_id`, branchId)}
     group by 1, 2, 3, 4, 5`) as unknown as Array<{
       invoice_id: string; month: string; key: string; code: string; name: string;
       qty: string; gross: string; discount: string; net: string;
       matched_qty: string; matched_cost: string;
     }>;

  return rows.map((r) => {
    const qty = Number(r.qty);
    const revenue = Number(r.net);
    const matchedQty = Number(r.matched_qty);
    return {
      invoiceId: r.invoice_id, month: r.month,
      key: r.key, code: r.code, name: r.name,
      qty, gross: Number(r.gross), discount: Number(r.discount), revenue,
      matchedQty,
      // Revenue follows the goods: bill ten, ship six, and six tenths of
      // what was charged has been earned against cost that is known.
      matchedRevenue: qty > 0 ? revenue * (matchedQty / qty) : 0,
      matchedCost: Number(r.matched_cost),
    };
  });
}

/**
 * Sales for a period, cut whichever way the reader needs, on whichever
 * basis the question calls for.
 *
 * On the `period` basis revenue comes from posted sales invoices and cost
 * from the deliveries that moved goods in the same window, each counted
 * where the books recognise it and neither matched to the other. On the
 * `profitability` basis the invoices in the window are set against the goods
 * that actually went out for them, whenever that was, and revenue with
 * nothing behind it is reported separately instead of flattering the margin.
 *
 * Free units in a bundle are counted as quantity given away, not sold; their
 * share of the bill stays in revenue and their cost in cost, as the ledger has it.
 */
export async function getSalesBreakdown(
  companyId: string, from: string, to: string,
  by: SalesBreakdownBy, branchId?: string | null,
  /** One customer's sales only: the customer page's "What they bought" link. */
  partnerId?: string | null,
): Promise<SalesBreakdownRow[]> {
  const { dim, code, name, joins } = salesDimension(by);
  const branch = sql`${salesBranch(sql`d.location_id`, branchId)} ${partnerId ? sql`and d.partner_id = ${partnerId}` : sql`and not d.at_cost`}`;

  /* Credited back to the customer in the same period. Its own query rather
     than a negative sale: a return is a document of its own, and folding it
     into revenue would hide both the gross and the fact it came back. On
     both bases this is the period's returns — a credit note is settled when
     it is raised, and there is nothing to match it to. */
  const p_returned = sql`
    select ${dim} as key, sum(dl.net_amount) as returned
      from document_line dl
      join document d on d.id = dl.document_id
      ${joins}
     where d.company_id = ${companyId}
       and d.doc_type = 'SALES_RETURN'
       and d.status = 'POSTED'
       and d.posting_date between ${from}::date and ${to}::date
       ${branch}
     group by 1`;

  const p_revenue = sql`
    select ${dim} as key, ${code} as code, ${name} as name,
           sum(case when dl.foc_reason_id is null then dl.base_qty else 0 end) as qty,
           sum(case when dl.foc_reason_id is null then dl.base_qty else 0 end
               * coalesce(dl.unit_price, 0) / coalesce(nullif(dl.conversion_factor, 0), 1)) as gross,
           sum(coalesce(dl.discount_amount, 0)
             + coalesce(dl.volume_discount_amount, 0)
             + coalesce(dl.invoice_discount_amount, 0)) as discount,
           sum(coalesce(dl.revenue_amount, case when dl.foc_reason_id is null then dl.net_amount else 0 end)) as revenue,
           sum(case when dl.foc_reason_id is not null then dl.base_qty else 0 end) as free_qty,
           count(distinct d.id)::int as invoices
      from document_line dl
      join document d on d.id = dl.document_id
      ${joins}
     where d.company_id = ${companyId}
       and d.doc_type = 'SALES_INVOICE'
       and d.status = 'POSTED'
       and d.posting_date between ${from}::date and ${to}::date
       ${branch}
     group by 1, 2, 3`;

  /* What those sales cost, from the claims the invoices made on delivered
     goods.
     Read from the allocation rows rather than from consumption, because
     cost of sales is recognised by the invoice now: a delivery puts cost in
     1090 and the invoice moves it to 5000, so "what the deliveries consumed
     in this period" stopped being the same question as "what this period
     cost". Attributed to the document whose journal entry actually carried
     it — the invoice normally, the delivery where the bill came first — so
     this basis ties to the income statement, which is the whole reason it
     exists. */
  const p_cost = sql`
    select ${dim} as key, ${code} as code, ${name} as name,
           sum(a.qty * a.unit_cost) as cost
      from sales_cost_allocation a
      join document_line dl on dl.id = a.invoice_line_id
      join document d on d.id = dl.document_id
      join document pd on pd.id = a.posted_by_document_id
      ${joins}
     where a.company_id = ${companyId}
       /* Not filtered to posted documents. A voided invoice is REVERSED,
          and dropping it would take its claim out while leaving the
          release its reversal wrote — subtracting a cost that was never
          added. The two rows net to nothing together, which is what a void
          means, and each falls in the period it was posted in. */
       and pd.posting_date between ${from}::date and ${to}::date
       ${branchId ? sql`and (pd.location_id = ${branchId} or exists (
             select 1 from location l where l.id = pd.location_id and l.parent_id = ${branchId}))` : sql``}
       ${partnerId ? sql`and d.partner_id = ${partnerId}` : sql`and not d.at_cost`}
     group by 1, 2, 3`

  /* Revenue invoiced in the period with no goods behind it yet.
     Not an alternative reading of the report — the figures above are the
     books' own, and this sits beside them as a warning. An invoice raised
     before the goods go out earns revenue the ledger cannot yet put a cost
     against, and that is the one way revenue and cost still part company
     now that both are recognised on the invoice.
     Goods that are not stocked are never awaiting shipment, so they are
     left out rather than reported as permanently unmatched. */
  const p_unmatched = sql`
    select ${dim} as key,
           sum(dl.net_amount * (1 - least(
             case when dl.base_qty > 0
                  then coalesce(alloc.qty, 0) / dl.base_qty else 1 end, 1))) as unmatched
      from document_line dl
      join document d on d.id = dl.document_id
      ${joins}
      left join lateral (
        select sum(a.qty) as qty from sales_cost_allocation a
         where a.invoice_line_id = dl.id
      ) alloc on true
     where d.company_id = ${companyId}
       and d.doc_type = 'SALES_INVOICE'
       and d.status = 'POSTED'
       and d.posting_date between ${from}::date and ${to}::date
       and dl.foc_reason_id is null
       and i.is_stocked
       ${branch}
     group by 1`;

  /* A free unit in a bundle: its share of the bill is in revenue above and
     its cost went to COGS, but posting writes no claim rows for free lines,
     so its cost is the stock it issued.
     shortcut: posted invoices only, so a void in a later month drops the cost
     from the original month too; read the reversal's movements if that matters. */
  const p_free_cost = sql`
    select ${dim} as key, ${code} as code, ${name} as name,
           -sum(fm.total_cost) as cost
      from stock_movement fm
      join document_line dl on dl.id = fm.document_line_id
      join document d on d.id = dl.document_id
      ${joins}
     where d.company_id = ${companyId}
       and d.doc_type = 'SALES_INVOICE'
       and d.status = 'POSTED'
       and d.posting_date between ${from}::date and ${to}::date
       and dl.foc_reason_id is not null
       ${branch}
     group by 1, 2, 3`;
  // Independent reads, one round trip's wait rather than five.
  const [returnedRows, revenue, claimed, unmatched, freeCost] = await Promise.all([p_returned, p_revenue, p_cost, p_unmatched, p_free_cost]);
  const cost = [...(claimed as unknown as unknown[]), ...(freeCost as unknown as unknown[])];
  const returned = returnedRows as unknown as Array<{ key: string; returned: string }>;
  const returnBy = new Map(returned.map((c) => [c.key, Number(c.returned)]));
  const unmatchedBy = new Map(
    (unmatched as unknown as Array<{ key: string; unmatched: string }>)
      .map((u) => [u.key, Number(u.unmatched)]));

  const costBy = new Map<string, number>();
  for (const c of cost as Array<{ key: string; cost: string }>) costBy.set(c.key, (costBy.get(c.key) ?? 0) + Number(c.cost));

  /* Every key either side knows, not just the ones with revenue.
     Building the rows from the revenue query alone dropped the cost of
     anything delivered in the period and not yet billed — on pilot, an
     item delivered but uninvoiced took 75,000,000 of cost of sales out of
     the total, and only on the cuts where it had no company: by customer
     and by brand it landed on a row that existed for another reason, so
     the same report showed two different costs depending on how it was
     sliced, and neither matched the ledger.
     Goods out and not yet billed is an ordinary state of affairs. It
     belongs on the report as a row with cost and no revenue — which is
     also what it looks like in the books until the invoice follows. */
  const rows = new Map<string, { key: string; code: string; name: string }>();
  const revRows = revenue as unknown as Array<{
    key: string; code: string; name: string; qty: string; gross: string;
    discount: string; revenue: string; free_qty: string; invoices: number;
  }>;
  const costRows = cost as unknown as Array<{
    key: string; code: string; name: string; cost: string;
  }>;
  for (const r of revRows) rows.set(r.key, { key: r.key, code: r.code, name: r.name });
  for (const c of costRows) {
    if (!rows.has(c.key)) rows.set(c.key, { key: c.key, code: c.code, name: c.name });
  }
  const revBy = new Map(revRows.map((r) => [r.key, r]));

  return [...rows.values()].map((k) => {
    const r = revBy.get(k.key);
    const rev = Number(r?.revenue ?? 0);
    const cost = costBy.get(k.key) ?? 0;
    const q = Number(r?.qty ?? 0);
    return {
      key: k.key, code: k.code, name: k.name,
      qty: q, freeQty: Number(r?.free_qty ?? 0),
      invoices: r?.invoices ?? 0,
      gross: Number(r?.gross ?? 0), discount: Number(r?.discount ?? 0),
      revenue: rev, unmatched: unmatchedBy.get(k.key) ?? 0,
      returned: returnBy.get(k.key) ?? 0,
      cost, margin: rev - cost,
      // No revenue means no margin to express as a share of it. A row that
      // has only cost is not a 0% margin, it is a question.
      marginPct: rev === 0 ? null : ((rev - cost) / rev) * 100,
    };
  }).sort((a, b) => b.revenue - a.revenue || b.cost - a.cost);
}

/**
 * Sales for a period against the period before it.
 *
 * "Up or down" is the question this answers, so every figure comes with the
 * same figure for the run of days immediately before — same length, so a
 * 30-day month is never compared with a 31-day one and called a decline.
 *
 * Both bases are answered here, and both windows are read on the same one:
 * comparing a matched month with an unmatched one would turn a change of
 * question into a change of fortune.
 */
export async function getSalesOverview(
  companyId: string, from: string, to: string, branchId?: string | null,
) {
  const branch = (alias: ReturnType<typeof sql>) => salesBranch(alias, branchId);

  /* The run of days immediately before, of equal length, so the comparison
     is like for like rather than an accident of the calendar. */
  /* As text, deliberately. A date column comes back as a Date object, and
     String(d).slice(0, 10) on one of those is "Thu Jul 02" — which is not a
     date, so the comparison window silently matched nothing and every
     figure read as new. */
  const [span] = (await sql`
    select (${to}::date - ${from}::date) as days,
           to_char(${from}::date - 1 - (${to}::date - ${from}::date), 'YYYY-MM-DD') as prev_from,
           to_char(${from}::date - 1, 'YYYY-MM-DD') as prev_to`) as unknown as
    Array<{ days: number; prev_from: string; prev_to: string }>;

  const totals = async (a: string, b: string) => {
    const [ret] = (await sql`
      select coalesce(sum(dl.net_amount), 0) as returned
        from document_line dl
        join document d on d.id = dl.document_id
       where d.company_id = ${companyId} and d.doc_type = 'SALES_RETURN'
         and d.status = 'POSTED'
         and d.posting_date between ${a}::date and ${b}::date
         and not d.at_cost ${branch(sql`d.location_id`)}`) as unknown as Array<{ returned: string }>;

    const [rev] = (await sql`
      select coalesce(sum(coalesce(dl.revenue_amount, case when dl.foc_reason_id is null then dl.net_amount else 0 end)), 0) as net,
             coalesce(sum(case when dl.foc_reason_id is null then dl.base_qty else 0 end), 0) as units,
             coalesce(sum(coalesce(dl.discount_amount, 0)
                        + coalesce(dl.volume_discount_amount, 0)
                        + coalesce(dl.invoice_discount_amount, 0)), 0) as discount,
             coalesce(sum(case when dl.foc_reason_id is null and i.is_stocked
                  then dl.net_amount * (1 - least(
                    case when dl.base_qty > 0
                         then coalesce(alloc.qty, 0) / dl.base_qty else 1 end, 1))
                  else 0 end), 0) as unmatched
        from document_line dl
        join document d on d.id = dl.document_id
        join item i on i.id = dl.item_id
        left join lateral (
          select sum(al.qty) as qty from sales_cost_allocation al
           where al.invoice_line_id = dl.id
        ) alloc on true
       where d.company_id = ${companyId} and d.doc_type = 'SALES_INVOICE'
         and d.status = 'POSTED'
         and d.posting_date between ${a}::date and ${b}::date
         and not d.at_cost ${branch(sql`d.location_id`)}`) as unknown as
      Array<{ net: string; units: string; discount: string; unmatched: string }>;

    /* What hit cost of sales in the window, from the claims that carried
       it there. Cost of sales is recognised by the invoice now, so the
       deliveries' consumption is no longer the same question. */
    const [cost] = (await sql`
      select coalesce(sum(al.qty * al.unit_cost), 0) as cost
        from sales_cost_allocation al
        join document pd on pd.id = al.posted_by_document_id
       where al.company_id = ${companyId}
         and pd.posting_date between ${a}::date and ${b}::date
         and not pd.at_cost ${branch(sql`pd.location_id`)}`) as unknown as Array<{ cost: string }>;

    const net = Number(rev.net);
    const units = Number(rev.units);
    const c = Number(cost.cost);
    const discount = Number(rev.discount);
    const unmatched = Number(rev.unmatched);

    return {
      net, units, cost: c, profit: net - c,
      marginPct: net === 0 ? null : ((net - c) / net) * 100,
      avgPrice: units === 0 ? null : net / units,
      discount, unmatched,
      returned: Number(ret.returned),
    };
  };

  const [now, before] = await Promise.all([
    totals(from, to),
    totals(span.prev_from, span.prev_to),
  ]);

  /* Month by month across the period, for the two charts. Months with no
     trade keep their place at zero: a gap is information, and a chart that
     drops the month says the opposite of what happened. */
  const series = (await sql`
      with months as (
        select to_char(generate_series(date_trunc('month', ${from}::date),
                                       date_trunc('month', ${to}::date),
                                       interval '1 month'), 'YYYY-MM') as month
      ),
      rev as (
        select to_char(d.posting_date, 'YYYY-MM') as month,
               sum(coalesce(dl.revenue_amount, case when dl.foc_reason_id is null then dl.net_amount else 0 end)) as net
          from document_line dl
          join document d on d.id = dl.document_id
         where d.company_id = ${companyId} and d.doc_type = 'SALES_INVOICE'
           and d.status = 'POSTED'
           and d.posting_date between ${from}::date and ${to}::date
           and not d.at_cost ${branch(sql`d.location_id`)}
         group by 1
      ),
      cst as (
        select to_char(pd.posting_date, 'YYYY-MM') as month,
               sum(al.qty * al.unit_cost) as cost
          from sales_cost_allocation al
          join document pd on pd.id = al.posted_by_document_id
         where al.company_id = ${companyId}
           and pd.posting_date between ${from}::date and ${to}::date
           and not pd.at_cost ${branch(sql`pd.location_id`)}
         group by 1
      )
      select m.month,
             coalesce(rev.net, 0) as net,
             coalesce(rev.net, 0) - coalesce(cst.cost, 0) as profit
        from months m
        left join rev on rev.month = m.month
        left join cst on cst.month = m.month
       order by m.month`) as unknown as Array<{ month: string; net: string; profit: string }>;

  return {
    now, before, series,
    prevFrom: span.prev_from,
    prevTo: span.prev_to,
  };
}

/** The five bands a shipped-not-invoiced delivery passes through. */
export type ShippedBucket = "0-7" | "8-30" | "31-60" | "61-90" | "90+";

export const SHIPPED_BUCKETS: ShippedBucket[] = ["0-7", "8-30", "31-60", "61-90", "90+"];

const shippedBucketOf = (days: number): ShippedBucket =>
  days <= 7 ? "0-7"
  : days <= 30 ? "8-30"
  : days <= 60 ? "31-60"
  : days <= 90 ? "61-90"
  : "90+";

export type ShippedNotInvoicedRow = {
  deliveryId: string;
  docNo: string;
  postingDate: string;
  days: number;
  bucket: ShippedBucket;
  partnerCode: string | null;
  partnerName: string | null;
  items: number;
  qty: number;
  value: number;
  /** The delivery opened up, so a row can be checked rather than trusted. */
  lines: Array<{ itemCode: string; itemName: string; qty: number; value: number }>;
};

/**
 * Goods that left and were never billed, aged by how long ago they left.
 *
 * Read straight from `v_delivery_cost_unclaimed`, which is the same thing
 * account 1090 holds — delivered FIFO cost no invoice has claimed. That is
 * deliberate: the report, the view and the account are one figure seen three
 * ways, and a report that worked it out its own way could disagree with the
 * ledger and leave nobody knowing which to believe.
 *
 * What the view leaves out, it leaves out for cause. A free-of-charge line
 * was never going to be billed and its cost went to the reason's account
 * when the goods left. A consignment line moves goods somebody else owns.
 * Neither is waiting for an invoice, so neither belongs in a worklist of
 * sales nobody has asked to be paid for.
 *
 * The operational question is "what did we ship and forget to invoice", and
 * the longer a row sits the less likely anyone remembers the sale. Valued at
 * what the goods cost rather than what they would fetch, because that is the
 * figure the books carry.
 */
export async function getShippedNotInvoiced(
  companyId: string, branchId?: string | null,
) {
  const branch = branchId
    ? sql`and (v.location_id = ${branchId} or exists (
        select 1 from location l where l.id = v.location_id
         and l.parent_id = ${branchId}))`
    : sql``;

  /* One row per delivery and item, so a delivery can be opened up and read
     line by line rather than taken on trust. */
  const rows = (await sql`
    select v.document_id as delivery_id,
           v.doc_no,
           to_char(v.posting_date, 'YYYY-MM-DD') as posting_date,
           (fn_shop_today() - v.posting_date)::int as days,
           p.code as partner_code, p.name as partner_name,
           v.item_id, i.code as item_code, i.name as item_name,
           sum(v.qty_unclaimed) as qty,
           sum(v.value_unclaimed) as value
      from v_delivery_cost_unclaimed v
      join item i on i.id = v.item_id
      left join business_partner p on p.id = v.partner_id
     where v.company_id = ${companyId}
       ${branch}
     group by 1, 2, 3, 4, 5, 6, 7, 8, 9
     -- By position: posting_date itself is not grouped, only the two
     -- expressions built from it, so naming the column here is an error.
     order by 3, 2, 8`) as unknown as Array<{
       delivery_id: string; doc_no: string; posting_date: string; days: number;
       partner_code: string | null; partner_name: string | null;
       item_id: string; item_code: string; item_name: string;
       qty: string; value: string;
     }>;

  const byDelivery = new Map<string, ShippedNotInvoicedRow>();
  for (const r of rows) {
    const row = byDelivery.get(r.delivery_id) ?? {
      deliveryId: r.delivery_id, docNo: r.doc_no, postingDate: r.posting_date,
      days: Number(r.days), bucket: shippedBucketOf(Number(r.days)),
      partnerCode: r.partner_code, partnerName: r.partner_name,
      items: 0, qty: 0, value: 0, lines: [],
    };
    row.items += 1;
    row.qty += Number(r.qty);
    row.value += Number(r.value);
    row.lines.push({
      itemCode: r.item_code, itemName: r.item_name,
      qty: Number(r.qty), value: Number(r.value),
    });
    byDelivery.set(r.delivery_id, row);
  }

  const out = [...byDelivery.values()].sort((a, b) => b.days - a.days || b.value - a.value);

  const buckets = SHIPPED_BUCKETS.map((bucket) => {
    const inBand = out.filter((r) => r.bucket === bucket);
    return {
      bucket,
      deliveries: inBand.length,
      qty: inBand.reduce((t, r) => t + r.qty, 0),
      value: inBand.reduce((t, r) => t + r.value, 0),
    };
  });

  return {
    rows: out,
    buckets,
    total: out.reduce((t, r) => t + r.value, 0),
    qty: out.reduce((t, r) => t + r.qty, 0),
    deliveries: out.length,
    oldestDays: out.reduce((t, r) => Math.max(t, r.days), 0),
  };
}

/**
 * What 1090 Goods Shipped Not Invoiced actually holds.
 *
 * Read rather than assumed, so the page that reports unbilled deliveries
 * cannot go on claiming the account is empty after the day it stops being
 * empty. Once cost of sales moves to the invoice the two should agree, and
 * the difference is then worth showing rather than hiding.
 */
export async function getShippedNotInvoicedBalance(companyId: string) {
  const [row] = (await sql`
    select a.id, a.code, a.name,
           coalesce((select sum(jl.base_amount) from journal_line jl
                      where jl.account_id = a.id), 0) as balance,
           coalesce((select sum(v.value_ahead) from v_invoice_cost_booked_ahead v
                      where v.company_id = a.company_id), 0) as ahead
      from account a
      join system_account s on s.account_id = a.id and s.role = 'SHIPPED_NOT_INVOICED'
     where a.company_id = ${companyId}`) as unknown as
    Array<{ id: string; code: string; name: string; balance: string; ahead: string }>;
  if (!row) return null;
  return { ...row, balance: Number(row.balance), ahead: Number(row.ahead) };
}


/** One posted sales-invoice line, with everything a pivot can group it by. */
export type SalesFact = {
  doc_id: string; doc_no: string; date: string; month: string;
  item: string; model: string; brand: string; category: string;
  customer: string; branch: string; salesman: string;
  /** Variant options by attribute — { Storage: "128 GB", Colour: "Black" }. */
  opts: Record<string, string> | null;
  qty: number; revenue: number; cost: number;
};

/**
 * The sales pivot's raw rows: every posted invoice line in the period and
 * branch, priced as the breakdown tabs price it (net of discounts, free lines
 * carrying no revenue) and costed from the invoice's own cost claims. The
 * grouping happens in the browser, so changing rows or columns costs no
 * round trip.
 */
export const PIVOT_CAP = 20000;

export async function getSalesPivotFacts(
  companyId: string, from: string, to: string, branchId?: string | null,
): Promise<SalesFact[]> {
  const rows = await sql`
    select d.id as doc_id, d.doc_no, d.posting_date::text as date, to_char(d.posting_date, 'YYYY-MM') as month,
           i.name as item, coalesce(m.name, i.name) as model,
           coalesce(b.name, 'No brand') as brand, coalesce(pg.name, g.name, '—') as category,
           coalesce(p.name, 'Walk-in') as customer, coalesce(br.name, loc.name, '—') as branch,
           coalesce(sm.name, '—') as salesman,
           (select json_object_agg(a.name, o.name)
              from item_variant_option ivo
              join variant_option o on o.id = ivo.option_id
              join variant_attribute a on a.id = o.attribute_id
             where ivo.item_id = i.id) as opts,
           case when dl.foc_reason_id is null then dl.base_qty else 0 end::float as qty,
           coalesce(dl.revenue_amount, case when dl.foc_reason_id is null then dl.net_amount else 0 end)::float as revenue,
           coalesce((select sum(a.qty * a.unit_cost) from sales_cost_allocation a
                      where a.invoice_line_id = dl.id), 0)::float as cost
      from document_line dl
      join document d on d.id = dl.document_id
      join item i on i.id = dl.item_id
      left join item m on m.id = i.parent_item_id
      left join brand b on b.id = coalesce(m.brand_id, i.brand_id)
      left join item_group g on g.id = i.item_group_id
      left join item_group pg on pg.id = g.parent_id
      left join business_partner p on p.id = d.partner_id
      left join location loc on loc.id = d.location_id
      left join location br on br.id = loc.parent_id
      left join salesman sm on sm.id = d.salesman_id
     where d.company_id = ${companyId}
       and d.doc_type = 'SALES_INVOICE'
       and d.status = 'POSTED' and not d.at_cost
       and d.posting_date between ${from}::date and ${to}::date
       ${salesBranch(sql`d.location_id`, branchId)}
     order by d.posting_date
     -- ponytail: whole period in the browser; aggregate in SQL past ~20k lines.
     -- One over the cap, so the page can tell a full period from a cut one.
     limit ${PIVOT_CAP + 1}`;
  return rows as unknown as SalesFact[];
}

export type PriceRow = {
  doc_id: string; doc_no: string; date: string; item_id: string; item: string; code: string;
  partner: string; location: string; uom: string; qty: number;
  currency: string; rate: number;
  /** Net of every discount, before tax, per entered unit — in the document's currency and in kyat. */
  unit_fc: number; unit_base: number;
  /** Per entered unit, in kyat: tax on it, and the discounts taken off before unit_base. */
  unit_tax: number; unit_disc: number;
  /** Which discount, if any: Volume, Invoice or Line. */
  disc_kind: string | null;
  partner_id: string | null;
  /** The product's category and brand; the partner's group; the sale's price level; the branch. */
  category: string | null; brand: string | null; pgroup: string | null; level: string | null; branch: string | null;
};
export type PriceSide = "purchase" | "receipt" | "sale";

/**
 * What each unit actually went for, line by line: bought on a supplier's bill
 * (or received on a goods receipt), or sold on an invoice. Lines are stored in
 * kyat; the document keeps the currency and rate it was entered at, so the
 * foreign price is the stored one divided back by that rate.
 */
export async function getPriceHistory(companyId: string, side: PriceSide, f: {
  q?: string; itemId?: string; partnerId?: string; from: string; to: string;
  currency?: string; locationId?: string;
  categoryId?: string; brandId?: string; branchId?: string;
}): Promise<PriceRow[]> {
  const docType = side === "sale" ? "SALES_INVOICE" : side === "receipt" ? "GOODS_RECEIPT" : "PURCHASE_INVOICE";
  const like = f.q ? `%${f.q.trim()}%` : null;
  const rows = await sql`
    select d.id as doc_id, d.doc_no, d.posting_date::text as date,
           i.id as item_id, i.name as item, i.code,
           coalesce(p.name, 'Walk-in') as partner, coalesce(l.name, '—') as location,
           coalesce(u.code, bu.code) as uom, coalesce(dl.entered_qty, dl.base_qty)::float as qty,
           d.currency, coalesce(d.exchange_rate, 1)::float as rate,
           (dl.net_amount / nullif(coalesce(dl.entered_qty, dl.base_qty), 0))::float as unit_base,
           (coalesce(dl.tax_amount, 0) / nullif(coalesce(dl.entered_qty, dl.base_qty), 0))::float as unit_tax,
           ((coalesce(dl.discount_amount, 0) + coalesce(dl.volume_discount_amount, 0) + coalesce(dl.invoice_discount_amount, 0))
              / nullif(coalesce(dl.entered_qty, dl.base_qty), 0))::float as unit_disc,
           case when coalesce(dl.volume_discount_amount, 0) <> 0 then 'Volume discount'
                when coalesce(dl.invoice_discount_amount, 0) <> 0 then 'Invoice discount'
                when coalesce(dl.discount_amount, 0) <> 0 then 'Line discount' end as disc_kind,
           d.partner_id, g.name as category, b.name as brand, pc.name as pgroup, pl.name as level,
           coalesce(br.name, l.name) as branch
      from document_line dl
      join document d on d.id = dl.document_id
      join item i on i.id = dl.item_id
      join uom bu on bu.id = i.base_uom_id
      left join uom u on u.id = dl.entered_uom_id
      left join business_partner p on p.id = d.partner_id
      left join location l on l.id = coalesce(dl.location_id, d.location_id)
      -- A warehouse's branch is its parent; a branch is its own.
      left join location br on br.id = l.parent_id
      left join item_group g on g.id = i.item_group_id
      left join brand b on b.id = i.brand_id
      left join partner_category pc on pc.id = p.category_id
      left join price_level pl on pl.id = d.price_level_id
     where d.company_id = ${companyId}
       and d.doc_type = ${docType}
       and d.status = 'POSTED'
       and dl.foc_reason_id is null
       and coalesce(dl.entered_qty, dl.base_qty) > 0
       and d.posting_date between ${f.from}::date and ${f.to}::date
       and (${like}::text is null or i.name ilike ${like} or i.code ilike ${like} or i.barcode = ${f.q ?? null})
       and (${f.itemId ?? null}::uuid is null or i.id = ${f.itemId ?? null})
       and (${f.partnerId ?? null}::uuid is null or d.partner_id = ${f.partnerId ?? null})
       and (${f.currency ?? null}::text is null or d.currency = ${f.currency ?? null})
       and (${f.locationId ?? null}::uuid is null or coalesce(dl.location_id, d.location_id) = ${f.locationId ?? null})
       and (${f.categoryId ?? null}::uuid is null or i.item_group_id = ${f.categoryId ?? null})
       and (${f.brandId ?? null}::uuid is null or i.brand_id = ${f.brandId ?? null})
       and (${f.branchId ?? null}::uuid is null or coalesce(l.parent_id, l.id) = ${f.branchId ?? null})
     order by d.posting_date desc, d.doc_no desc
     limit 5000`;
  return (rows as unknown as Omit<PriceRow, "unit_fc">[]).map((r) => ({
    ...r, unit_base: Number(r.unit_base) || 0,
    unit_fc: r.rate > 0 ? (Number(r.unit_base) || 0) / r.rate : Number(r.unit_base) || 0,
  }));
}

/**
 * Customer returns that still owe the customer money back, and how much:
 * the credit each left (on its invoice, below zero, or on account), less
 * refunds already raised from it. The same rule postCustomerRefund applies.
 */
export async function getRefundableReturns(companyId: string, locs: string[] | null = null, onlyId: string | null = null) {
  return sql`
    with r as (
      select d.id, d.doc_no, d.posting_date, d.partner_id, d.location_id, d.gross_total::float as total,
             fn_current_document(d.source_document_id) as invoice_id,
             coalesce((select sum(f.gross_total) from document f
                        where f.source_document_id = d.id and f.doc_type = 'CUSTOMER_REFUND'
                          and f.status = 'POSTED'), 0)::float as refunded
        from document d
       where d.company_id = ${companyId} and d.doc_type in ('SALES_RETURN', 'CREDIT_NOTE') and d.status = 'POSTED'
         and d.reversed_by_document_id is null and d.reverses_document_id is null
         ${locs ? sql`and d.location_id = any(${locs})` : sql``}
         ${onlyId ? sql`and d.id = ${onlyId}` : sql``}
    )
    select r.id, r.doc_no, to_char(r.posting_date, 'YYYY-MM-DD') as date, r.partner_id, p.name as customer,
           r.location_id, r.total, r.refunded, i.doc_no as invoice_no,
           greatest(0, least(r.total - r.refunded,
             case when r.invoice_id is not null
                  then greatest(0, -coalesce((select o.outstanding from v_open_item o where o.document_id = r.invoice_id), 0))
                  else greatest(0, -coalesce((select sum(jl.base_amount) from journal_line jl
                          where jl.company_id = ${companyId} and jl.partner_id = r.partner_id
                            and jl.account_id = fn_system_account(${companyId}, 'CUSTOMER_ADVANCE')), 0))
             end))::float as refundable
      from r
      join business_partner p on p.id = r.partner_id
      left join document i on i.id = r.invoice_id
     order by r.posting_date desc, r.doc_no desc`;
}

/** One open invoice for the payables and receivables lists, paid split into money and advance. */
export type OpenBill = {
  id: string; doc_no: string; date: string; due: string | null; total: number;
  paid: number; adv: number; outstanding: number; late: number | null;
};

/**
 * Every open invoice per partner, oldest first: what the expanded row on
 * Payables and Receivables lists. Paid is new money; adv is the part an
 * advance already on account settled.
 */
export async function openBillsByPartner(companyId: string, docType: "SALES_INVOICE" | "PURCHASE_INVOICE",
                                         locs: string[] | null = null) {
  const rows = await sql`
    select s.partner_id, s.document_id as id, s.doc_no, to_char(s.posting_date, 'YYYY-MM-DD') as date,
           to_char(s.due_date, 'YYYY-MM-DD') as due, s.gross_total::float as total,
           s.outstanding::float as outstanding, s.days_overdue as late,
           s.paid::float as paid_all, coalesce(a.adv, 0)::float as adv
      from v_invoice_status s
      left join ${advAppliedByInvoice(companyId)} a on a.invoice_id = s.document_id
     where s.company_id = ${companyId} and s.doc_type = ${docType} and s.outstanding <> 0
       ${locs ? sql`and s.document_id in (select id from document where location_id = any(${locs}))` : sql``}
     order by s.posting_date, s.doc_no`;
  const out = new Map<string, OpenBill[]>();
  for (const r of rows as any[]) {
    const list = out.get(r.partner_id) ?? [];
    list.push({ id: r.id, doc_no: r.doc_no, date: r.date, due: r.due, total: r.total,
      paid: r.paid_all - r.adv, adv: r.adv, outstanding: r.outstanding, late: r.late });
    out.set(r.partner_id, list);
  }
  return out;
}

/** One invoiced line that came from a purchase order: what was agreed and what was billed. */
export type OrderVarianceRow = {
  doc_id: string; doc_no: string; date: string; order_id: string; order_no: string; order_date: string;
  partner: string; item: string; code: string; uom: string; qty: number; currency: string;
  /** Per the invoice's own unit, in kyat — the order's price converted to it when the units differ. */
  order_price: number; invoice_price: number;
};

/**
 * Supplier invoice lines against the purchase order behind them. An invoice
 * line names its order line directly (billed from the order) or through the
 * goods receipt line it bills (order → receipt → invoice); both are followed.
 * Prices are the unit price before discounts on both sides, the same figure
 * the supplier-performance matching check compares, and per the invoice's
 * unit: an order in cartons billed in pieces is compared per piece.
 */
export async function getOrderInvoiceVariance(companyId: string, f: {
  q?: string; partnerId?: string; from: string; to: string; currency?: string; locationId?: string;
}, db: typeof sql | TransactionSql = sql): Promise<OrderVarianceRow[]> {
  const like = f.q ? `%${f.q.trim()}%` : null;
  const rows = await db`
    select d.id as doc_id, d.doc_no, d.posting_date::text as date,
           po.id as order_id, po.doc_no as order_no, po.doc_date::text as order_date,
           coalesce(p.name, '—') as partner, i.name as item, i.code,
           coalesce(u.code, bu.code) as uom, coalesce(dl.entered_qty, dl.base_qty)::float as qty, d.currency,
           (ol.unit_price / nullif(ol.conversion_factor, 0) * dl.conversion_factor)::float as order_price,
           dl.unit_price::float as invoice_price
      from document d
      join document_line dl on dl.document_id = d.id
      join item i on i.id = dl.item_id
      join uom bu on bu.id = i.base_uom_id
      left join uom u on u.id = dl.entered_uom_id
      left join business_partner p on p.id = d.partner_id
      join document_line s1 on s1.id = dl.source_line_id
      join document s1d on s1d.id = s1.document_id
      join document_line ol on ol.id = case when s1d.doc_type = 'PURCHASE_ORDER' then s1.id else s1.source_line_id end
      join document po on po.id = ol.document_id and po.doc_type = 'PURCHASE_ORDER'
     where d.company_id = ${companyId}
       and d.doc_type = 'PURCHASE_INVOICE' and d.status = 'POSTED'
       and dl.foc_reason_id is null
       and d.posting_date between ${f.from}::date and ${f.to}::date
       and (${like}::text is null or i.name ilike ${like} or i.code ilike ${like} or i.barcode = ${f.q ?? null})
       and (${f.partnerId ?? null}::uuid is null or d.partner_id = ${f.partnerId ?? null})
       and (${f.currency ?? null}::text is null or d.currency = ${f.currency ?? null})
       and (${f.locationId ?? null}::uuid is null or coalesce(dl.location_id, d.location_id) = ${f.locationId ?? null})
     order by d.posting_date desc, d.doc_no desc
     limit 5000`;
  return rows as unknown as OrderVarianceRow[];
}

/**
 * Sales by day (or by week over a long range) for the combined chart:
 * net sales, gross profit and how many customers bought. Cost is what each
 * invoice line's own allocation carried, as the dashboard tiles read it.
 *
 * Customers: distinct named customers, and every walk-in sale counted once,
 * since the walk-in account is one partner standing for many people.
 *
 * `scope` is the caller's location filter on d.location_id, already as SQL.
 */
export async function getSalesSeries(
  companyId: string, from: string, to: string, scope: ReturnType<typeof salesBranch> = sql``,
) {
  // Worked out here, not asked of the database: one round trip, not two.
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000;
  const unit = days > 120 ? "week" : "day";
  const rows = await sql`
    with buckets as (
      select date_trunc(${unit}, g)::date as b
        from generate_series(${from}::date, ${to}::date, interval '1 day') g
       group by 1
    ),
    s as (
      select date_trunc(${unit}, d.posting_date)::date as b,
             sum(coalesce(dl.revenue_amount, dl.net_amount)) as revenue,
             sum(coalesce(dl.revenue_amount, dl.net_amount) - coalesce(c.cost, 0)) as profit,
             sum(case when dl.foc_reason_id is null then dl.base_qty else 0 end) as units,
             count(distinct case when bp.code = 'WALKIN' then d.id::text else d.partner_id::text end) as customers
        from document d
        join business_partner bp on bp.id = d.partner_id
        join document_line dl on dl.document_id = d.id
        left join lateral (select sum(a.qty * a.unit_cost) as cost from sales_cost_allocation a
                            where a.invoice_line_id = dl.id) c on true
       where d.company_id = ${companyId} and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED' and not d.at_cost
         and d.posting_date between ${from}::date and ${to}::date ${scope}
       group by 1
    )
    select to_char(buckets.b, 'YYYY-MM-DD') as day,
           coalesce(s.revenue, 0)::float as revenue,
           coalesce(s.profit, 0)::float as profit,
           coalesce(s.units, 0)::float as units,
           coalesce(s.customers, 0)::int as customers
      from buckets left join s on s.b = buckets.b
     order by buckets.b`;
  return { unit: unit as "day" | "week", rows: rows as unknown as SalesPoint[] };
}
export type SalesPoint = { day: string; revenue: number; profit: number; customers: number; units?: number };

/** The branch filter the sales report uses, for callers outside this file. */
export const salesScope = (branchId?: string | null) => salesBranch(sql`d.location_id`, branchId);

/** The location filter the dashboards use: the locations this user may see. */
export const locScope = (locs: string[] | null) => locs ? sql`and d.location_id = any(${locs})` : sql``;

/** Sixty days ending today (Yangon): the last thirty to draw, the thirty before to compare. */
export async function salesLast30(companyId: string, locs: string[] | null) {
  const to = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Yangon" });
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - 59 * 86400000).toISOString().slice(0, 10);
  const { rows } = await getSalesSeries(companyId, from, to, locScope(locs));
  const prev = rows.slice(0, 30), now = rows.slice(30);
  const sum = (r: SalesPoint[], k: "revenue" | "profit" | "customers") => r.reduce((t, x) => t + Number(x[k]), 0);
  return {
    from: now[0]?.day ?? to, to, rows: now,
    /** The thirty days before, for a sixty-day view (2026-12-05). */
    prevRows: prev,
    now: { revenue: sum(now, "revenue"), profit: sum(now, "profit"), customers: sum(now, "customers") },
    before: { revenue: sum(prev, "revenue"), profit: sum(prev, "profit"), customers: sum(prev, "customers") },
  };
}

/**
 * Kyat each partner has paid in advance and not yet used, by partner: the
 * figure the invoice forms offer on posting (2026-11-25). One read of the
 * advance view, grouped.
 */
export async function getAdvanceTotals(companyId: string, docType: "CUSTOMER_RECEIPT" | "SUPPLIER_PAYMENT") {
  const rows = await sql`
    select partner_id, sum(available)::float as amount from v_partner_advance
     where company_id = ${companyId} and doc_type = ${docType} and currency = 'MMK' and available > 0.005
     group by partner_id`;
  return Object.fromEntries(rows.map((r) => [r.partner_id as string, Number(r.amount)])) as Record<string, number>;
}

/** Where a not-for-sale category's purchases may post (0268+): any expense
 *  account, or a fixed-asset account (the same test fn_fa_seed_categories uses). */
export async function getNotForSaleAccounts(companyId: string) {
  return (await sql`
    select a.id, a.code, a.name, a.account_type as type
      from account a left join account p on p.id = a.parent_id
     where a.company_id = ${companyId} and a.is_postable and a.is_active
       and (a.account_type = 'EXPENSE'
            or (a.account_type = 'ASSET' and p.indirect_role = 'FIXED_ASSET'
                and lower(a.name) !~ 'accumulated|amortisation|amortization'))
     order by a.code`) as unknown as { id: string; code: string; name: string; type: string }[];
}
