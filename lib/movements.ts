import { sql } from "./db";

/**
 * Stock movements, read for the redesigned page (2026-12-06, owner-approved
 * preview): each movement typed by the document that made it, the window's
 * flow in and out by day, and the list a page at a time. Filters, totals and
 * paging all happen in the database, so the page stays quick however many
 * years of movements there are.
 */

export const KINDS = ["received", "sold", "returned", "transfer", "counted", "cost"] as const;
export type MoveKind = (typeof KINDS)[number];
export const KIND_LABEL: Record<MoveKind, string> = {
  received: "Received", sold: "Sold", returned: "Returned", transfer: "Transferred", counted: "Counted", cost: "Cost changes",
};

/** What kind of movement a row is. A row that moves value and no units (landed cost, a bill at a different price) is a cost change. */
const kindOf = sql`case
  when sm.qty = 0 then 'cost'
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
