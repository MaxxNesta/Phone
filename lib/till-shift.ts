import type { Sql, TransactionSql } from "postgres";
import { sql } from "./db";
import { postCashVoucher, postCashTransfer } from "./posting";
import { channelsAt } from "./payment-channels";

/**
 * Closing a till's shift (0271). A shift runs from the last close at the
 * till's branch to now. The drawer should hold what the ledger says its cash
 * account holds for that branch; the cashier counts it, a gap goes to Cash
 * Excess/ Deficit (6321) with a note, and anything taken out to the safe or
 * the bank is a cash transfer. The figures are kept as they stood at the
 * close, like a printed Z report.
 */

export const NOTES = [10000, 5000, 1000, 500, 200, 100, 50] as const;
/** A gap larger than this needs a manager (discount.unlimited) to close. */
export const GAP_NEEDS_MANAGER = 10000;

export type ZReport = {
  from: string; to: string;
  bills: number; gross: number; discounts: number; net: number; tax: number;
  returns: number; returnsCount: number;
  takings: { name: string; amount: number; bills: number }[];
  refunds: number; giftCardsSold: number; pointsUsed: number;
  floatIn: number; cashIn: number; cashOut: number; expected: number;
};

type Db = Sql | TransactionSql;

async function drawer(db: Db, co: string, locationId: string) {
  const cash = (await channelsAt(co, locationId, db as Sql)).find((c) => c.kind === "CASH" && c.accountId);
  if (!cash) throw new Error("This branch has no cash payment method with an account.");
  const [last] = await db`
    select to_char(closed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as closed_at
      from till_shift
     where company_id = ${co} and fn_location_branch(location_id) = fn_location_branch(${locationId}::uuid)
     order by closed_at desc limit 1`;
  const [d] = await db`select to_char((fn_shop_today()::timestamp at time zone 'Asia/Yangon') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as start`;
  return { accountId: cash.accountId!, accountName: cash.accountName ?? cash.name, from: (last?.closed_at as string) ?? (d.start as string) };
}

/** The open shift at a till: since when, what the drawer should hold, and the Z report so far. */
export async function shiftReport(db: Db, co: string, locationId: string): Promise<ZReport & { accountId: string; accountName: string }> {
  const dr = await drawer(db, co, locationId);
  const branch = db`fn_location_branch(${locationId}::uuid)`;
  const here = (col: string) => db`fn_location_branch(${db(col)}) = ${branch}`;
  const [cash] = await db`
    select coalesce(sum(jl.base_amount) filter (where je.created_at <= ${dr.from}::timestamptz), 0)::float as before,
           coalesce(sum(jl.base_amount) filter (where je.created_at > ${dr.from}::timestamptz and jl.base_amount > 0), 0)::float as cin,
           coalesce(-sum(jl.base_amount) filter (where je.created_at > ${dr.from}::timestamptz and jl.base_amount < 0), 0)::float as cout
      from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
     where jl.company_id = ${co} and jl.account_id = ${dr.accountId}
       and (jl.location_id is null or ${here("jl.location_id")})`;
  const [s] = await db`
    select count(*)::int as bills, coalesce(sum(d.net_total), 0)::float as net, coalesce(sum(d.tax_total), 0)::float as tax,
           coalesce(sum((select sum(l.discount_amount + l.offer_discount_amount + l.member_discount_amount
                                    + l.volume_discount_amount + l.invoice_discount_amount)
                           from document_line l where l.document_id = d.id)), 0)::float as discounts
      from document d
     where d.company_id = ${co} and d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED' and d.opening_batch_id is null
       and d.reverses_document_id is null and d.posted_at > ${dr.from}::timestamptz and ${here("d.location_id")}`;
  const [r] = await db`
    select count(*)::int as n, coalesce(sum(gross_total), 0)::float as amount from document d
     where d.company_id = ${co} and d.doc_type = 'SALES_RETURN' and d.status = 'POSTED' and d.reverses_document_id is null
       and d.posted_at > ${dr.from}::timestamptz and ${here("d.location_id")}`;
  const takings = await db`
    select coalesce(c.name, case when d.gift_card_id is not null then 'Gift card'
                                 when jl.account_id = fn_system_account(${co}, 'LOYALTY_POINTS_OUTSTANDING') then 'Points'
                                 else a.name end) as name,
           sum(d.gross_total)::float as amount, count(distinct coalesce(d.lifecycle_owner_id, d.source_document_id, d.id))::int as bills
      from document d
      left join payment_channel c on c.id = d.payment_channel_id
      left join lateral (select x.account_id from journal_line x where x.journal_entry_id = d.journal_entry_id and x.base_amount > 0 limit 1) jl on true
      left join account a on a.id = jl.account_id
     where d.company_id = ${co} and d.doc_type = 'CUSTOMER_RECEIPT' and d.status = 'POSTED' and d.reverses_document_id is null
       and d.posted_at > ${dr.from}::timestamptz and ${here("d.location_id")}
     group by 1 order by 2 desc`;
  const [x] = await db`
    select coalesce((select sum(gross_total) from document d where d.company_id = ${co} and d.doc_type = 'CUSTOMER_REFUND'
                       and d.status = 'POSTED' and d.reverses_document_id is null and d.posted_at > ${dr.from}::timestamptz and ${here("d.location_id")}), 0)::float as refunds,
           coalesce((select sum(g.value) from gift_card g join document v on v.id = g.sale_doc_id and v.status = 'POSTED'
                      where g.company_id = ${co} and g.created_at > ${dr.from}::timestamptz
                        and fn_location_branch(g.location_id) = ${branch}), 0)::float as cards`;
  const points = takings.find((t) => t.name === "Points")?.amount ?? 0;
  const expected = Math.round((cash.before + cash.cin - cash.cout) * 100) / 100;
  return {
    accountId: dr.accountId, accountName: dr.accountName,
    from: dr.from, to: new Date().toISOString(),
    bills: s.bills, gross: s.net + s.discounts, discounts: s.discounts, net: s.net, tax: s.tax,
    returns: r.amount, returnsCount: r.n,
    takings: takings.map((t) => ({ name: t.name as string, amount: t.amount as number, bills: t.bills as number })),
    refunds: x.refunds, giftCardsSold: x.cards, pointsUsed: points,
    floatIn: cash.before, cashIn: cash.cin, cashOut: cash.cout, expected,
  };
}

/** Past closes at a till's branch, newest first. */
export async function pastShifts(co: string, locationId: string, limit = 12) {
  return sql`
    select s.id, to_char(s.opened_at at time zone 'Asia/Yangon', 'YYYY-MM-DD HH24:MI') as opened,
           to_char(s.closed_at at time zone 'Asia/Yangon', 'YYYY-MM-DD HH24:MI') as closed,
           u.name as cashier, s.expected::float, s.counted::float, (s.counted - s.expected)::float as gap,
           (s.report->>'net')::float as net, s.note
      from till_shift s left join app_user u on u.id = s.closed_by_id
     where s.company_id = ${co} and fn_location_branch(s.location_id) = fn_location_branch(${locationId}::uuid)
     order by s.closed_at desc limit ${limit}`;
}

/**
 * Close the shift: count against expected, book the gap, move what leaves
 * the drawer, keep the report. Serialised per branch so two closes cannot
 * both count the same takings.
 */
export async function closeShift(p: {
  companyId: string; userId: string; isManager: boolean; locationId: string;
  counts: Record<string, number>; note: string | null;
  takeOut: { amount: number; accountId: string } | null;
}) {
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('till_shift:' || fn_location_branch(${p.locationId}::uuid)::text))`;
    const z = await shiftReport(tx, p.companyId, p.locationId);
    const counted = NOTES.reduce((t, n) => t + n * Math.max(0, Math.floor(Number(p.counts[String(n)]) || 0)), 0);
    const gap = Math.round((counted - z.expected) * 100) / 100;
    if (gap !== 0 && !p.note?.trim()) throw new Error("Say why the drawer does not match.");
    if (Math.abs(gap) > GAP_NEEDS_MANAGER && !p.isManager) {
      throw new Error(`A gap over ${GAP_NEEDS_MANAGER.toLocaleString("en-US")} needs a manager to close the shift.`);
    }
    const out = p.takeOut && p.takeOut.amount > 0 ? p.takeOut : null;
    if (out && out.amount > counted + 0.005) throw new Error("You cannot take out more than you counted.");
    const [d] = await tx`select to_char(fn_shop_today(), 'YYYY-MM-DD') as today`;
    let gapDoc: string | null = null;
    if (gap !== 0) {
      const v = await postCashVoucher({
        companyId: p.companyId, docDate: d.today, locationId: p.locationId,
        memo: `Till ${gap > 0 ? "over" : "short"} at shift close: ${p.note?.trim()}`,
        lines: [
          { accountId: z.accountId, amount: gap },
          { accountId: (await tx`select fn_system_account(${p.companyId}, 'CASH_OVER_SHORT') as a`)[0].a, amount: -gap },
        ],
      }, tx);
      gapDoc = v.id;
    }
    if (out) {
      await postCashTransfer({
        companyId: p.companyId, docDate: d.today, fromAccountId: z.accountId, toAccountId: out.accountId,
        fromLocationId: p.locationId, toLocationId: p.locationId, amount: out.amount, memo: "Taken out at shift close",
      }, tx);
    }
    const [s] = await tx`
      insert into till_shift (company_id, location_id, cash_account_id, opened_at, closed_at, closed_by_id, float_in,
                              expected, counted, left_in_drawer, counts, note, approved_by_id, gap_doc_id, report)
      -- Stamped after the gap and the transfer are written, so they fall in this shift, not the next.
      values (${p.companyId}, ${p.locationId}, ${z.accountId}, ${z.from}::timestamptz, clock_timestamp(), ${p.userId}, ${z.floatIn},
              ${z.expected}, ${counted}, ${counted - (out?.amount ?? 0)}, ${tx.json(p.counts)}, ${p.note?.trim() || null},
              ${Math.abs(gap) > GAP_NEEDS_MANAGER ? p.userId : null}, ${gapDoc}, ${tx.json(z as never)})
      returning id`;
    return { id: s.id as string, gap, counted, expected: z.expected };
  });
}
