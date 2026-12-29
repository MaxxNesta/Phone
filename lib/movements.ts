import { sql } from "./db";

/**
 * Stock movements, read for the redesigned page (2026-12-06, owner-approved
 * preview): each movement typed by the document that made it, the window's
 * flow in and out by day, and the list a page at a time. Filters, totals and
 * paging all happen in the database, so the page stays quick however many
 * years of movements there are.
 */

export const KINDS = ["received", "sold", "returned", "transfer", "free", "counted", "cost"] as const;
export type MoveKind = (typeof KINDS)[number];
export const KIND_LABEL: Record<MoveKind, string> = {
  received: "Received", sold: "Sold", returned: "Returned", transfer: "Transferred", free: "Given or used", counted: "Counted", cost: "Cost changes",
};

/** What kind of movement a row is. A row that moves value and no units (landed cost, a bill at a different price) is a cost change. */
const kindOf = sql`case
  when sm.qty = 0 then 'cost'
  -- Left with no sale (0299): given free, or taken out for a reason. And back again, when that is voided.
  when d.foc_reason_id is not null
    or d.doc_type in ('DELIVERY', 'SALES_RETURN') and exists (select 1 from document f where f.id = d.source_document_id and f.doc_type = 'FREE_GOODS')
    or d.reverses_document_id is not null and exists (
         select 1 from document o left join document f on f.id = o.source_document_id
          where o.id = d.reverses_document_id and (f.doc_type = 'FREE_GOODS' or o.foc_reason_id is not null)) then 'free'
  when d.doc_type in ('GOODS_RECEIPT', 'CONSIGNMENT_RECEIPT', 'OPENING_BALANCE') then 'received'
  when d.doc_type in ('DELIVERY', 'SALES_INVOICE', 'CONSIGNMENT_SETTLEMENT') then 'sold'
  when d.doc_type in ('SALES_RETURN', 'PURCHASE_RETURN') then 'returned'
  when d.doc_type = 'STOCK_TRANSFER' then 'transfer'
  else 'counted' end`;

export type MoveFilter = {
  itemId: string | null; categoryId: string | null; locs: string[] | null;
  from: string; to: string; cond: "GOOD" | "DEFECTIVE" | null; q: string | null;
};

/** The rows any question starts from: the window, the item or its variants, the category, the branches, the condition, the search. */
function base(co: string, f: MoveFilter) {
  const like = f.q ? `%${f.q}%` : null;
  return sql`
    from stock_movement sm
    left join document d on d.id = sm.document_id
    join location l on l.id = sm.location_id
    join item i on i.id = sm.item_id
   where sm.company_id = ${co}
     and sm.kind is null
     and sm.movement_date between ${f.from}::date and ${f.to}::date
     ${f.locs ? sql`and sm.location_id = any(${f.locs})` : sql``}
     ${f.itemId ? sql`and sm.item_id in (select ${f.itemId}::uuid union all select id from item where parent_item_id = ${f.itemId})` : sql``}
     ${f.categoryId ? sql`and i.item_group_id = ${f.categoryId}` : sql``}
     ${f.cond ? sql`and l.is_quarantine = ${f.cond === "DEFECTIVE"}` : sql``}
     ${like ? sql`and (d.doc_no ilike ${like} or i.code ilike ${like} or i.name ilike ${like} or sm.batch_no ilike ${like})` : sql``}`;
}

export type Bucket = "day" | "week" | "month";
export const bucketFor = (from: string, to: string): Bucket => {
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  return days <= 62 ? "day" : days <= 400 ? "week" : "month";
};

/**
 * Units in and out per day (or week, or month for a long window), per kind.
 * One grouped query; the chart, the kind cards and the day headings all read it.
 */
export async function movementFlow(co: string, f: MoveFilter, bucket: Bucket) {
  const rows = await sql`
    select date_trunc(${bucket}, sm.movement_date)::date::text as at, ${kindOf} as kind,
           coalesce(sum(sm.qty) filter (where sm.qty > 0), 0)::float as inn,
           coalesce(-sum(sm.qty) filter (where sm.qty < 0), 0)::float as out,
           count(*)::int as n
      ${base(co, f)}
     group by 1, 2`;
  return rows as unknown as { at: string; kind: MoveKind; inn: number; out: number; n: number }[];
}

export type MoveRow = {
  id: string; movement_date: string; qty: number; unit_cost: number; total_cost: number; batch_no: string | null;
  doc_no: string | null; doc_type: string | null; document_id: string | null; reversal: boolean;
  base: string; factor: number | null; pack: string | null;
  location_code: string; is_quarantine: boolean; item_code: string; item_name: string; kind: MoveKind;
  /** Running balance from the window's start (one item only); add the opening balance. */
  run: number; total: number;
};

/**
 * One page of movements. The running balance is taken over every movement in
 * the window before the kind or day filters narrow it, so a filtered stock
 * card still shows the balance as it truly stood after each row.
 */
export async function movementList(co: string, f: MoveFilter, o: { kind: MoveKind | null; day: string | null; newestFirst: boolean; limit: number; offset: number }) {
  const order = o.newestFirst ? sql`movement_date desc, created_at desc, id desc` : sql`movement_date, created_at, id`;
  const rows = await sql`
    with page as (select *, count(*) over ()::int as total from (
      select sm.id, sm.movement_date::text, sm.qty::float, sm.unit_cost::float, sm.total_cost::float, sm.batch_no, sm.created_at,
             d.doc_no, d.doc_type, d.id as document_id, (d.reverses_document_id is not null) as reversal,
             l.code as location_code, l.is_quarantine, i.code as item_code, i.name as item_name, ${kindOf} as kind,
             sm.item_id, sm.document_line_id as line_id,
             sum(sm.qty) over (order by sm.movement_date, sm.created_at, sm.id)::float as run
        ${base(co, f)}
    ) x
     where (${o.kind}::text is null or x.kind = ${o.kind})
       and (${o.day}::date is null or x.movement_date::date = ${o.day}::date)
     order by ${order}
     limit ${o.limit} offset ${o.offset})
    -- The unit it was bought, sold or sent in: its own line's pack, or the one of the line it answers.
    select page.*, bu.code as base, case when dl.conversion_factor > 1 then dl.conversion_factor else sl.conversion_factor end::float as factor,
           case when dl.conversion_factor > 1 then du.code else su.code end as pack
      from page join item i on i.id = page.item_id join uom bu on bu.id = i.base_uom_id
      left join document_line dl on dl.id = page.line_id left join uom du on du.id = dl.entered_uom_id
      left join document_line sl on sl.id = dl.source_line_id and sl.item_id = dl.item_id left join uom su on su.id = sl.entered_uom_id
     order by ${order}`;
  return rows as unknown as MoveRow[];
}

/** The months that have any movement, newest first, for the period menu; and the last day anything moved. */
export async function movementMonths(co: string, locs: string[] | null) {
  const rows = await sql`
    select to_char(date_trunc('month', movement_date), 'YYYY-MM') as m, min(movement_date)::text as first, max(movement_date)::text as last
      from stock_movement
     where company_id = ${co} and kind is null ${locs ? sql`and location_id = any(${locs})` : sql``}
     group by 1 order by 1 desc`;
  return rows as unknown as { m: string; first: string; last: string }[];
}

/** A movement's column in the stock ledger. Stock loaded at the start is Opening whatever its date. */
const ledgerKind = sql`case
  when d.doc_type = 'OPENING_BALANCE' then 'open'
  when d.doc_type = 'PURCHASE_RETURN' then 'buy'
  when d.doc_type = 'SALES_RETURN' then 'sold'
  else case ${kindOf} when 'received' then 'buy' when 'cost' then 'buy' when 'sold' then 'sold' when 'transfer' then 'move' else 'adjust' end end`;

export type LedgerWindow = { from: string; to: string; locs: string[] | null };
type Pair = { q: number; v: number };
export type LedgerItem = {
  id: string; code: string; name: string; category: string; brand: string; unit: string; price: number | null; moved: boolean;
  /** Signed as the stock went: sold is minus, so the four add to closing. */
  open: Pair; buy: Pair; sold: Pair; adjust: Pair; move: Pair; close: Pair;
};

/**
 * The stock ledger: each item's opening, purchase, sales at cost, adjustments
 * and closing for a window, straight from the movements, so closing is always
 * what is on hand that day. One query; the opening part never reads a document.
 */
export async function stockLedger(co: string, w: LedgerWindow & { categoryId: string | null }): Promise<LedgerItem[]> {
  const here = w.locs ? sql`and sm.location_id = any(${w.locs})` : sql``;
  const rows = await sql`
    with m as (
      select sm.item_id, 'open' as k, sum(sm.qty) as q, sum(sm.total_cost) as v
        from stock_movement sm
       where sm.company_id = ${co} and sm.kind is null and sm.movement_date < ${w.from}::date ${here}
       group by 1
      union all
      select x.item_id, x.k, sum(x.qty), sum(x.total_cost) from (
        select sm.item_id, sm.qty, sm.total_cost, ${ledgerKind} as k
          from stock_movement sm left join document d on d.id = sm.document_id
         where sm.company_id = ${co} and sm.kind is null and sm.movement_date between ${w.from}::date and ${w.to}::date ${here}) x
       group by 1, 2)
    , t as (
      select item_id, bool_or(k <> 'open') as moved, sum(q)::float as cq, sum(v)::float as cv,
             coalesce(sum(q) filter (where k = 'open'), 0)::float as oq, coalesce(sum(v) filter (where k = 'open'), 0)::float as ov,
             coalesce(sum(q) filter (where k = 'buy'), 0)::float as bq, coalesce(sum(v) filter (where k = 'buy'), 0)::float as bv,
             coalesce(sum(q) filter (where k = 'sold'), 0)::float as sq, coalesce(sum(v) filter (where k = 'sold'), 0)::float as sv,
             coalesce(sum(q) filter (where k = 'adjust'), 0)::float as aq, coalesce(sum(v) filter (where k = 'adjust'), 0)::float as av,
             coalesce(sum(q) filter (where k = 'move'), 0)::float as tq, coalesce(sum(v) filter (where k = 'move'), 0)::float as tv
        from m group by 1)
    select t.*, i.code, i.name, g.name as category, coalesce(b.name, '') as brand, u.code as unit, sp.price::float as price
      from t join item i on i.id = t.item_id join uom u on u.id = i.base_uom_id
      left join item_group g on g.id = i.item_group_id left join brand b on b.id = i.brand_id
      left join lateral (
        select ip.price from item_price ip join price_level pl on pl.id = ip.price_level_id
         where ip.company_id = i.company_id and ip.item_id = i.id and ip.uom_id = i.base_uom_id and ip.valid_from <= fn_shop_today()
         order by pl.sort_order, pl.code, ip.valid_from desc limit 1) sp on true
     where (t.moved or abs(t.cq) > 0.0001 or abs(t.cv) > 0.5)
       ${w.categoryId ? sql`and i.item_group_id in (select id from item_group where id = ${w.categoryId} or parent_id = ${w.categoryId})` : sql``}
     order by i.code`;
  const p = (q: number, v: number): Pair => ({ q: Math.round(q * 1e4) / 1e4, v: Math.round(v * 100) / 100 });
  return (rows as any[]).map((r) => ({
    id: r.item_id, code: r.code, name: r.name, category: r.category ?? "", brand: r.brand, unit: r.unit, price: r.price, moved: r.moved,
    open: p(r.oq, r.ov), buy: p(r.bq, r.bv), sold: p(r.sq, r.sv), adjust: p(r.aq, r.av), move: p(r.tq, r.tv), close: p(r.cq, r.cv),
  }));
}

/** What one piece costs: what is left at cost, else what went out, else what it opened with. Null when nothing gives a cost. */
export function costEach(r: Pick<LedgerItem, "open" | "sold" | "close">): number | null {
  const at = [r.close, r.sold, r.open].find((x) => Math.abs(x.q) > 0.0001);
  const c = at ? at.v / at.q : 0;
  return c > 0.005 ? c : null;
}
/** A cost worth a second look: none at all, more than the item sells for, or under a tenth of it. */
export function oddCost(r: Pick<LedgerItem, "open" | "sold" | "close" | "price">): "none" | "above" | "low" | null {
  const c = costEach(r);
  if (c === null) return r.close.q > 0.0001 ? "none" : null;
  if (!r.price) return null;
  return c > r.price ? "above" : c < r.price / 10 ? "low" : null;
}

export type LedgerEvent = {
  date: string; kind: MoveKind; back: boolean; docId: string | null; docNo: string | null; qty: number; value: number;
};

/** One item's window, a line per document: what the opened row draws and lists. */
export async function stockLedgerEvents(co: string, itemId: string, w: LedgerWindow): Promise<{ opening: number; events: LedgerEvent[] }> {
  const here = w.locs ? sql`and sm.location_id = any(${w.locs})` : sql``;
  const rows = await sql`
    select * from (
      select null::text as date, 'open' as k, null as kind, false as back, null::uuid as doc_id, null as doc_no,
             coalesce(sum(sm.qty), 0)::float as qty, 0::float as value, null::timestamptz as at
        from stock_movement sm
       where sm.company_id = ${co} and sm.item_id = ${itemId} and sm.kind is null and sm.movement_date < ${w.from}::date ${here}
      union all
      select sm.movement_date::text, ${ledgerKind}, ${kindOf}, d.reverses_document_id is not null, d.id, d.doc_no,
             sum(sm.qty)::float, sum(sm.total_cost)::float, min(sm.created_at)
        from stock_movement sm left join document d on d.id = sm.document_id
       where sm.company_id = ${co} and sm.item_id = ${itemId} and sm.kind is null
         and sm.movement_date between ${w.from}::date and ${w.to}::date ${here}
       group by 1, 2, 3, 4, 5, 6) x
     order by x.date nulls first, x.at`;
  const list = rows as unknown as { date: string | null; k: string; kind: MoveKind; back: boolean; doc_id: string | null; doc_no: string | null; qty: number; value: number }[];
  return {
    opening: list.reduce((t, r) => t + (r.k === "open" ? r.qty : 0), 0),
    // Moved from one shelf to another inside the places asked for: nothing came or went.
    events: list.filter((r) => r.k !== "open" && (Math.abs(r.qty) > 0.0001 || Math.abs(r.value) > 0.005))
      .map((r) => ({ date: r.date!, kind: r.kind, back: r.back, docId: r.doc_id, docNo: r.doc_no, qty: r.qty, value: r.value })),
  };
}

/**
 * What the item's invoices in the window brought in, and what those same
 * pieces cost. Only pieces that have left count on both sides: `billed` of
 * them, with `waiting` more invoiced and still here. Returns come off both.
 */
export async function stockLedgerMoney(co: string, itemId: string, w: LedgerWindow): Promise<{ revenue: number; cost: number; billed: number; waiting: number }> {
  const at = w.locs ? sql`and d.location_id = any(${w.locs})` : sql``;
  const [r] = await sql`
    with sale as (
      select coalesce(dl.revenue_amount, case when dl.foc_reason_id is null then dl.net_amount else 0 end) as rev, dl.base_qty,
             coalesce(a.qty, f.qty, 0) as gone, coalesce(a.cost, f.cost, 0) as cost
        from document_line dl join document d on d.id = dl.document_id
        left join lateral (select sum(c.qty) as qty, sum(c.qty * c.unit_cost) as cost from sales_cost_allocation c where c.invoice_line_id = dl.id) a on true
        -- A free line claims no cost layers of its own: it cost the stock it took.
        left join lateral (select -sum(m.qty) as qty, -sum(m.total_cost) as cost from stock_movement m
                            where dl.foc_reason_id is not null and m.document_line_id = dl.id) f on true
       where dl.company_id = ${co} and dl.item_id = ${itemId} and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED'
         and d.posting_date between ${w.from}::date and ${w.to}::date and dl.base_qty > 0 ${at})
    , back as (
      select coalesce(sum(dl.net_amount), 0) as rev, coalesce(sum(m.cost), 0) as cost, coalesce(sum(dl.base_qty), 0) as qty
        from document_line dl join document d on d.id = dl.document_id
        left join lateral (select sum(sm.total_cost) as cost from stock_movement sm where sm.document_line_id = dl.id) m on true
       where dl.company_id = ${co} and dl.item_id = ${itemId} and d.doc_type = 'SALES_RETURN' and d.status = 'POSTED'
         and d.posting_date between ${w.from}::date and ${w.to}::date ${at})
    select (coalesce(sum(s.rev * least(s.gone / s.base_qty, 1)), 0) - (select rev from back))::float as revenue,
           (coalesce(sum(s.cost), 0) - (select cost from back))::float as cost,
           (coalesce(sum(least(s.gone, s.base_qty)), 0) - (select qty from back))::float as billed,
           coalesce(sum(greatest(s.base_qty - s.gone, 0)), 0)::float as waiting
      from sale s`;
  return r as unknown as { revenue: number; cost: number; billed: number; waiting: number };
}
