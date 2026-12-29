/**
 * Give free and Stock adjustment (0299): what the two pages read. Everything is
 * at stock cost, taken from what left the shelf, never from a selling price.
 */

import { sql } from "./db";
import type { SessionUser } from "./auth";
import { allowedLocations } from "./branch-scope";
import { goodsChips } from "./delivery-board";
import type { Place, Reason } from "./give-out-why";

/** The warehouses this person may take goods out of, by branch, as Branches & warehouses has them: never quarantine or a driver's bin. */
export async function outPlaces(user: SessionUser): Promise<Place[]> {
  const mine = await allowedLocations(user);
  const rows = await sql`
    select l.id, l.name, coalesce(b.id, l.id) as "branchId", coalesce(b.name, l.name) as branch from location l left join location b on b.id = l.parent_id
     where l.company_id = ${user.companyId} and l.is_active and l.is_stock_location and not l.is_quarantine and not l.is_transit order by coalesce(b.code, l.code), l.code`;
  return (rows as unknown as Place[]).filter((l) => !mine || mine.has(l.id));
}

export async function outReasons(companyId: string): Promise<Reason[]> {
  const rows = await sql`
    select r.id, r.code, r.account_id as "accountId", a.code || ' ' || a.name as account
      from foc_reason r join account a on a.id = r.account_id
     where r.company_id = ${companyId} and r.applies_to <> 'PURCHASE' order by r.name`;
  return rows as unknown as Reason[];
}

/** What the next one will be numbered. Reading it uses nothing up. */
export async function nextNo(companyId: string, type: "FREE_GOODS" | "STOCK_ADJUSTMENT"): Promise<string> {
  const [r] = await sql`select fn_peek_document_no(${companyId}, ${type}, fn_shop_today()) as no`;
  return (r?.no as string) ?? "";
}

/** "Head Office · Main Warehouse"; just the warehouse where there is one branch. */
const placeName = sql`case when b.id is not null and (select count(*) from location x where x.company_id = l.company_id and x.parent_id is null and x.is_active) > 1 then b.name || ' · ' else '' end || l.name`;

const goodsText = async (ids: string[]) => new Map([...await goodsChips(ids)]
  .map(([id, goods]) => [id, goods.map((g) => `${g.chips.map((c) => c.text).join(", ")} ${g.item}`).join(" · ")]));

export type GivenRow = {
  id: string; no: string; date: string; who: string; kind: "OLD" | "NEW" | "PUBLIC"; why: string; what: string; reference: string | null;
  cost: number; state: "GONE" | "WAITING" | "VOID"; after: { amount: number | null; date: string; total: number | null } | null; partnerId: string | null; place: string;
};

/**
 * Everything given free, newest first. An old customer had bought before that
 * day; what a new one bought after it says whether the sample worked.
 * shortcut: the whole list in one read, page it when a shop passes ~5,000.
 */
export async function givenFree(companyId: string, locs: string[] | null, seeSales: boolean): Promise<{ rows: GivenRow[]; monthCost: number }> {
  const seen = locs ? sql`and d.location_id = any(${locs})` : sql``;
  // At cost: what its deliveries took out, less what came back.
  const [rows, [month]] = await Promise.all([sql`
    select d.id, d.doc_no as no, d.doc_date::text as date, d.status, d.partner_id as "partnerId", coalesce(d.recipient, bp.name) as who, r.code as why, d.reference, ${placeName} as place,
           cost.v as cost, d.to_deliver and gone.q < want.q - 0.0001 as waiting,
           exists (select 1 from document i where i.company_id = d.company_id and i.partner_id = d.partner_id and i.doc_type = 'SALES_INVOICE' and i.status = 'POSTED' and i.reverses_document_id is null
                      and (i.doc_date, i.created_at) < (d.doc_date, d.created_at)) as old,
           nxt.amount as next_amount, nxt.date as next_date, nxt.total as next_total
      from document d join foc_reason r on r.id = d.foc_reason_id join location l on l.id = d.location_id left join location b on b.id = l.parent_id left join business_partner bp on bp.id = d.partner_id
      cross join lateral (select coalesce(-sum(m.total_cost), 0)::float as v from document g join stock_movement m on m.document_id = g.id
                           where g.status = 'POSTED' and g.doc_type in ('DELIVERY', 'SALES_RETURN') and g.source_document_id = any(array(
                                   select d.id union all select x.id from document x where x.source_document_id = d.id and x.doc_type = 'DELIVERY'))) cost
      cross join lateral (select coalesce(sum(gl.base_qty), 0) as q from document g join document_line gl on gl.document_id = g.id
                           where g.source_document_id = d.id and g.doc_type = 'DELIVERY' and g.status = 'POSTED') gone
      cross join lateral (select sum(dl.base_qty) as q from document_line dl where dl.document_id = d.id) want
      left join lateral (
        select (array_agg(i.gross_total::float order by i.doc_date, i.created_at))[1] as amount, min(i.doc_date)::text as date, sum(i.gross_total)::float as total
          from document i where i.company_id = d.company_id and i.partner_id = d.partner_id and i.doc_type = 'SALES_INVOICE' and i.status = 'POSTED' and i.reverses_document_id is null
           ${locs ? sql`and i.location_id = any(${locs})` : sql``} and (i.doc_date, i.created_at) > (d.doc_date, d.created_at)) nxt on true
     where d.company_id = ${companyId} and d.doc_type = 'FREE_GOODS' and d.reverses_document_id is null ${seen}
     order by d.doc_date desc, d.created_at desc`,
    sql`
    select coalesce(-sum(m.total_cost), 0)::float as v from document g join stock_movement m on m.document_id = g.id
      left join document via on via.id = g.source_document_id and g.doc_type = 'SALES_RETURN'
      join document d on d.id = coalesce(via.source_document_id, g.source_document_id) and d.doc_type = 'FREE_GOODS'
     where g.company_id = ${companyId} and g.doc_type in ('DELIVERY', 'SALES_RETURN') and g.status = 'POSTED' and g.reverses_document_id is null
       and g.posting_date >= date_trunc('month', fn_shop_today())::date and g.posting_date <= fn_shop_today() ${seen}`]);
  const what = await goodsText(rows.map((r) => r.id as string));
  return {
    monthCost: month.v as number,
    rows: rows.map((r) => ({
      id: r.id, no: r.no, date: r.date, who: r.who ?? "", kind: !r.partnerId ? "PUBLIC" : r.old ? "OLD" : "NEW", why: r.why, what: what.get(r.id) ?? "", reference: r.reference,
      cost: r.cost, state: r.status !== "POSTED" ? "VOID" : r.waiting ? "WAITING" : "GONE",
      after: r.next_date ? { amount: seeSales ? r.next_amount : null, date: r.next_date, total: seeSales ? r.next_total : null } : null, partnerId: r.partnerId, place: r.place,
    })),
  };
}

export type OutRow = { id: string; no: string; date: string; why: string; detail: string; what: string; place: string; cost: number; void: boolean };

/** Every stock adjustment. One from before reasons were kept is told apart by the account it reached. */
export async function takenOut(companyId: string, locs: string[] | null): Promise<OutRow[]> {
  const rows = await sql`
    select d.id, d.doc_no as no, d.doc_date::text as date, d.status, coalesce(r.code, old.why, 'COUNT') as why,
           concat_ws(' · ', nullif(d.recipient, ''), nullif(d.memo, '')) as detail, coalesce(${placeName}, '') as place,
           coalesce((select -sum(m.total_cost) from stock_movement m where m.document_id = d.id), 0)::float as cost
      from document d left join foc_reason r on r.id = d.foc_reason_id left join location l on l.id = d.location_id left join location b on b.id = l.parent_id
      left join lateral (select case s.role when 'INVENTORY_DAMAGE' then 'DAMAGED' end as why
                           from journal_line jl join system_account s on s.account_id = jl.account_id and s.company_id = d.company_id and s.role = 'INVENTORY_DAMAGE'
                          where jl.journal_entry_id = d.journal_entry_id limit 1) old on true
     where d.company_id = ${companyId} and d.doc_type = 'STOCK_ADJUSTMENT' and d.reverses_document_id is null
       ${locs ? sql`and d.location_id = any(${locs})` : sql``}
     order by d.doc_date desc, d.created_at desc`;
  const what = await goodsText(rows.map((r) => r.id as string));
  return rows.map((r) => ({ id: r.id, no: r.no, date: r.date, why: r.why, detail: r.detail, what: what.get(r.id) ?? "", place: r.place, cost: r.cost, void: r.status !== "POSTED" }));
}
