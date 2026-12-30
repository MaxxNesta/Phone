import { cache } from "react";
import { sql } from "./db";
import { seenLocations } from "./branch-scope";
import { todayLocal } from "./format";

/** A courier usually pays in once a week, so its cash is late after this many days. A driver's is late the next day. */
const COURIER_DAYS = 7;

export type CashLate = { id: string; name: string; amount: number; since: string };
export type CashWaiting = { drivers: CashLate[]; couriers: CashLate[] };

/**
 * Cash on delivery that should have reached the office by now: the reminder in
 * the menu, on the dashboard and on the two cash pages (owner, 2026-12-30).
 * Drivers: collections from before today not handed in. A shortage or a loss
 * the driver is paying back is not one, or the reminder would never clear.
 * Couriers: what is left of money collected 7 days ago or earlier, the oldest
 * paid in first.
 */
export async function lateCash(companyId: string, seen: string[] | null, today: string, db: typeof sql = sql): Promise<CashWaiting> {
  // On every page, so the two accounts are looked up first: given the account itself, the database goes straight to its few lines.
  const roles = await db`select role, account_id from system_account where company_id = ${companyId} and role in ('CASH_WITH_DRIVERS', 'COD_RECEIVABLE')`;
  const account = (role: string) => (roles.find((r) => r.role === role)?.account_id as string | undefined) ?? null;
  const [drivers, couriers] = await Promise.all([db`
    select dr.id, dr.name, least(x.held, x.late)::float as amount, x.since::text as since
      from (select d.driver_id, sum(jl.base_amount) as held, sum(jl.base_amount) filter (where w.late) as late, min(d.doc_date) filter (where w.late) as since
              from journal_line jl join journal_entry je on je.id = jl.journal_entry_id join document d on d.id = je.source_id
              cross join lateral (select d.doc_type = 'CUSTOMER_RECEIPT' and d.status = 'POSTED' and d.reverses_document_id is null and jl.base_amount > 0 and d.doc_date < ${today}::date
                     and not exists (select 1 from driver_handin_item h join document hd on hd.id = h.handin_id and hd.status = 'POSTED' where h.receipt_id = d.id) as late) w
             where jl.company_id = ${companyId} and d.driver_id is not null
               and jl.account_id = ${account("CASH_WITH_DRIVERS")}
               ${seen ? db`and coalesce(jl.location_id, d.location_id) = any(${seen})` : db``}
             group by d.driver_id) x
      join driver dr on dr.id = x.driver_id
     where x.held > 0.005 and x.late > 0.005
     order by x.since, dr.name`, db`
    with days as (
      select jl.partner_id, je.entry_date as day, coalesce(sum(jl.base_amount) filter (where jl.base_amount > 0), 0) as came, sum(jl.base_amount) as net
        from journal_line jl join journal_entry je on je.id = jl.journal_entry_id join document d on d.id = je.source_id
       where jl.company_id = ${companyId} and jl.partner_id is not null and d.status = 'POSTED' and d.reverses_document_id is null
         and jl.account_id = ${account("COD_RECEIVABLE")}
         ${seen ? db`and jl.location_id = any(${seen})` : db``}
       group by jl.partner_id, je.entry_date),
    run as (select partner_id, day, came, sum(came) over (partition by partner_id order by day) as so_far,
                   sum(came - net) over (partition by partner_id) as paid from days)
    select bp.id, bp.name, (max(r.so_far) - max(r.paid))::float as amount, (min(r.day) filter (where r.so_far > r.paid + 0.005))::text as since
      from run r join business_partner bp on bp.id = r.partner_id
     where r.day <= ${today}::date - ${COURIER_DAYS}::int
     group by bp.id, bp.name
    having max(r.so_far) - max(r.paid) > 0.005
     order by 4, bp.name`]);
  return { drivers: drivers as unknown as CashLate[], couriers: couriers as unknown as CashLate[] };
}

/** For the signed-in person's branch, once per request. A reminder never breaks the page it is on. */
export const cashWaiting = cache(async (companyId: string): Promise<CashWaiting> => {
  try { return await lateCash(companyId, await seenLocations(), todayLocal()); }
  catch (e) { console.error("cash reminder", e); return { drivers: [], couriers: [] }; }
});
