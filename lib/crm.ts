import { sql } from "./db";
import { earnedSales } from "./earned-sales";
import { holidayOn, cleanHolidays, type Holiday } from "./crm-days";

/**
 * Customer follow-up (0254): the reads behind /crm, and the space's own
 * housekeeping. Balances, overdue days and purchases are never stored here:
 * they come from the ledger views (v_open_item, documents) the rest of the
 * ERP reads, so a payment posted anywhere shows at once.
 */

export type CrmSetting = {
  steps: number[]; default_terms: number; usd_rate: number | null; holidays: Holiday[]; sunday_off: boolean;
  statement_name: string | null; pay_to: string | null;
};

export async function crmSettings(co: string): Promise<CrmSetting> {
  const [s] = await sql`select steps, default_terms, usd_rate::float as usd_rate, holidays, sunday_off, statement_name, pay_to from crm_setting where company_id = ${co}`;
  return s ? { steps: (s.steps as number[]).slice().sort((a, b) => a - b), default_terms: s.default_terms, usd_rate: s.usd_rate,
               holidays: cleanHolidays(s.holidays), sunday_off: s.sunday_off, statement_name: s.statement_name, pay_to: s.pay_to }
    : { steps: [1, 15, 30], default_terms: 30, usd_rate: null, holidays: [], sunday_off: false, statement_name: null, pay_to: null };
}

/** Today's holiday name, or null on a working day. */
export async function holidayToday(co: string, s?: CrmSetting) {
  const set = s ?? await crmSettings(co);
  const [{ d }] = await sql`select fn_shop_today()::text as d`;
  return { today: d as string, holiday: holidayOn(d, set.holidays, set.sunday_off) };
}

/**
 * Open sales invoices with how late each is: past its own due date, or, when
 * it has none, past the customer's credit term (the space's default, 30 days,
 * when the customer has none either).
 */
export const lateItems = (co: string, defaultTerms: number) => sql`
  select v.partner_id, v.document_id, v.outstanding,
         fn_shop_today() - coalesce(v.due_date, v.posting_date + coalesce(bp.payment_terms_days, ${defaultTerms}::int)) as days_late,
         coalesce(v.due_date, v.posting_date + coalesce(bp.payment_terms_days, ${defaultTerms}::int)) as due
    from v_open_item v join business_partner bp on bp.id = v.partner_id
   where v.company_id = ${co} and v.doc_type = 'SALES_INVOICE' and v.outstanding > 0.5`;

// ------------------------------------------------------------ housekeeping --

const lastRun = new Map<string, number>();

/**
 * What the space does by itself, at most every five minutes per company,
 * when someone opens it: settle promises whose day has passed, make the
 * collection-step follow-ups, and flag customers who have gone quiet. Each
 * step is idempotent (a unique index keeps one open automatic follow-up per
 * kind and step), so two people opening it at once do no harm.
 * ponytail: runs on page open, not on a timer; a cron route if follow-ups must appear before anyone looks.
 */
export async function refreshCrm(co: string, force = false) {
  const now = Date.now();
  if (!force && now - (lastRun.get(co) ?? 0) < 5 * 60_000) return;
  lastRun.set(co, now);
  const s = await crmSettings(co);
  // Holidays (0257): nothing is made or settled; it all happens on the next
  // working day, with the days between counted for promises.
  if ((await holidayToday(co, s)).holiday) return;
  await sql.begin(async (tx) => {
    // 1. Promises whose day has passed, checked on the first working day after:
    // what came in from the day it was made until yesterday decides kept or
    // broken (a payment made over a holiday still counts).
    const settled = await tx`
      with due as (
        select p.id, p.partner_id, p.amount, p.created_at::date as from_d, p.due_date
          from crm_promise p where p.company_id = ${co} and p.status = 'OPEN' and p.due_date < fn_shop_today()
         for update of p),
      got as (
        select d.id, coalesce(sum(doc.gross_total), 0) as paid
          from due d left join document doc on doc.partner_id = d.partner_id and doc.company_id = ${co}
           and doc.doc_type = 'CUSTOMER_RECEIPT' and doc.status = 'POSTED' and doc.reverses_document_id is null and doc.reversed_by_document_id is null
           and doc.posting_date between d.from_d and fn_shop_today() - 1
         group by d.id)
      update crm_promise p set status = case when g.paid >= p.amount then 'KEPT' else 'BROKEN' end, paid = g.paid, settled_at = now()
        from got g where g.id = p.id
      returning p.id, p.partner_id, p.status, p.amount, p.due_date`;
    for (const p of settled as any[]) {
      await tx`update crm_followup set done_at = now() where promise_id = ${p.id} and done_at is null`;
      if (p.status === "BROKEN") {
        await tx`insert into crm_followup (company_id, partner_id, kind, due_date, reason, owner_user_id, promise_id)
                 select ${co}, ${p.partner_id}, 'BROKEN', fn_shop_today(),
                        'Promised ' || to_char(${p.amount}::numeric, 'FM999,999,999,990') || ' by ' || to_char(${p.due_date}::date, 'Dy DD Mon') || '. Not paid in full.',
                        bp.owner_user_id, ${p.id}
                   from business_partner bp where bp.id = ${p.partner_id} and bp.crm_paused_at is null
                 on conflict do nothing`;
      }
    }
    // 2. Collection steps: the highest step a customer's oldest overdue
    // invoice has reached, once per overdue spell (since that invoice fell due).
    if (s.steps.length) {
      await tx`
        with od as (
          select l.partner_id, max(l.days_late) as days, min(l.due) as since, sum(l.outstanding) as overdue
            from (${lateItems(co, s.default_terms)}) l join business_partner bp on bp.id = l.partner_id
           where l.days_late > 0 and bp.crm_paused_at is null
           group by l.partner_id),
        st as (
          select od.*, (select max(x) from unnest(${s.steps}::int[]) x where x <= od.days) as step from od)
        insert into crm_followup (company_id, partner_id, kind, step, due_date, reason, owner_user_id)
        select ${co}, st.partner_id, 'OVERDUE', st.step, fn_shop_today(),
               st.step || '+ days overdue · ' || to_char(st.overdue, 'FM999,999,999,990') || ' overdue, oldest ' || st.days || ' days',
               bp.owner_user_id
          from st join business_partner bp on bp.id = st.partner_id
         where st.step is not null
           and not exists (select 1 from crm_followup f where f.partner_id = st.partner_id and f.kind = 'OVERDUE'
                             and f.step = st.step and f.created_at >= st.since)
        on conflict do nothing`;
    }
    // 3. Slipping: three or more purchases, and quiet for twice the usual gap
    // (at least 30 days). Once a month at most; not for customers owing late money.
    await tx`
      with b as (
        select partner_id, count(*) as n, min(posting_date) as first, max(posting_date) as last
          from document where company_id = ${co} and doc_type = 'SALES_INVOICE' and status = 'POSTED'
           and reverses_document_id is null and reversed_by_document_id is null and partner_id is not null
         group by partner_id having count(*) >= 3)
      insert into crm_followup (company_id, partner_id, kind, due_date, reason, owner_user_id)
      select ${co}, b.partner_id, 'SLIPPING', fn_shop_today(),
             'Not bought in ' || (fn_shop_today() - b.last) || ' days · usually every ' || greatest(1, round((b.last - b.first)::numeric / (b.n - 1))) || ' days',
             bp.owner_user_id
        from b join business_partner bp on bp.id = b.partner_id
       where bp.crm_paused_at is null and bp.is_active
         and fn_shop_today() - b.last >= greatest(30, 2 * (b.last - b.first)::numeric / (b.n - 1))
         and not exists (select 1 from crm_followup f where f.partner_id = b.partner_id and f.kind = 'SLIPPING'
                           and f.created_at > now() - interval '30 days')
         -- A customer being chased for money is not also "slipping": collection covers them.
         and not exists (select 1 from crm_followup f where f.partner_id = b.partner_id and f.kind in ('OVERDUE', 'BROKEN', 'PROMISE')
                           and (f.done_at is null or f.created_at > now() - interval '30 days'))
      on conflict do nothing`;
  });
}

// ------------------------------------------------------------------ reads --

export type Facts = {
  id: string; code: string; name: string; name_my: string | null; phone: string | null; township: string | null; region: string | null;
  owner_id: string | null; owner: string | null; pin: string | null; paused_at: string | null; pause_note: string | null;
  terms: number | null; credit_limit: number | null;
  owes: number; overdue: number; oldest: number | null; next_due: string | null; last_bought: string | null; bought_90: number; bought_prev_90: number;
  last_contact: string | null; kept: number; broken: number;
};

/** One customer's facts for the follow-up space, from the ledger views and the space's own records. */
export async function customerFacts(co: string, ids?: string[], defaultTerms = 30): Promise<Facts[]> {
  return (await sql`
    with oi as (
      select partner_id, sum(outstanding)::float as owes,
             coalesce(sum(outstanding) filter (where days_late > 0), 0)::float as overdue,
             max(days_late) filter (where days_late > 0) as oldest,
             min(due) filter (where days_late <= 0)::text as next_due
        from (${lateItems(co, defaultTerms)}) l
       ${ids ? sql`where partner_id = any(${ids})` : sql``}
       group by partner_id),
    buy as (
      select partner_id, max(posting_date)::text as last_bought
        from document where company_id = ${co} and doc_type = 'SALES_INVOICE' and status = 'POSTED' and opening_batch_id is null
         and reverses_document_id is null and reversed_by_document_id is null
         ${ids ? sql`and partner_id = any(${ids})` : sql``}
       group by partner_id),
    -- What they received, less what they sent back: the Sales report's figures.
    got as (
      select d.partner_id, sum(e.revenue) filter (where e.day > fn_shop_today() - 90)::float as b90,
             sum(e.revenue) filter (where e.day <= fn_shop_today() - 90)::float as bp90
        from ${earnedSales(co, sql`fn_shop_today() - 179`, sql`fn_shop_today()`, ids?.length === 1 ? ids[0] : null)} e
        join document d on d.id = e.invoice_id
       group by 1),
    ct as (select partner_id, max(happened_at) as last_contact from crm_contact where company_id = ${co}
            ${ids ? sql`and partner_id = any(${ids})` : sql``} group by partner_id),
    pr as (select partner_id, count(*) filter (where status = 'KEPT')::int as kept, count(*) filter (where status = 'BROKEN')::int as broken
             from crm_promise where company_id = ${co} ${ids ? sql`and partner_id = any(${ids})` : sql``} group by partner_id)
    select bp.id, bp.code, bp.name, bp.name_my, bp.phone, bp.township, bp.region, bp.owner_user_id as owner_id, u.name as owner,
           bp.crm_pin as pin, bp.crm_paused_at as paused_at, bp.crm_pause_note as pause_note,
           bp.payment_terms_days as terms, bp.credit_limit::float as credit_limit,
           coalesce(oi.owes, 0) as owes, coalesce(oi.overdue, 0) as overdue, oi.oldest, oi.next_due,
           buy.last_bought, coalesce(got.b90, 0) as bought_90, coalesce(got.bp90, 0) as bought_prev_90,
           ct.last_contact, coalesce(pr.kept, 0) as kept, coalesce(pr.broken, 0) as broken
      from business_partner bp
      left join app_user u on u.id = bp.owner_user_id
      left join oi on oi.partner_id = bp.id left join buy on buy.partner_id = bp.id left join got on got.partner_id = bp.id
      left join ct on ct.partner_id = bp.id left join pr on pr.partner_id = bp.id
     where bp.company_id = ${co} and bp.is_customer
       ${ids ? sql`and bp.id = any(${ids})` : sql`and (oi.owes is not null or ct.last_contact is not null or buy.last_bought is not null)`}`) as unknown as Facts[];
}

export type OpenInvoice = { doc_no: string; posting_date: string; due: string; outstanding: number; days_late: number };

/** A customer's unpaid invoices, oldest first, for the statement picture. */
export async function openInvoices(co: string, partnerId: string, defaultTerms: number): Promise<OpenInvoice[]> {
  return (await sql`
    select d.doc_no, d.posting_date::text, l.due::text, l.outstanding::float, l.days_late
      from (${lateItems(co, defaultTerms)}) l join document d on d.id = l.document_id
     where l.partner_id = ${partnerId} order by l.due, d.doc_no limit 30`) as unknown as OpenInvoice[];
}

export type FollowUp = {
  id: string; partner_id: string; kind: string; step: number | null; due_date: string; reason: string | null;
  owner_id: string | null; owner: string | null; promise_id: string | null; created_at: string;
};

/** Open follow-ups, oldest due first; one person's or everyone's. */
export async function openFollowUps(co: string, ownerId: string | null): Promise<FollowUp[]> {
  return (await sql`
    select f.id, f.partner_id, f.kind, f.step, f.due_date::text, f.reason, f.owner_user_id as owner_id, u.name as owner, f.promise_id, f.created_at
      from crm_followup f left join app_user u on u.id = f.owner_user_id
      join business_partner bp on bp.id = f.partner_id
     where f.company_id = ${co} and f.done_at is null and bp.crm_paused_at is null
       ${ownerId ? sql`and (f.owner_user_id = ${ownerId} or f.owner_user_id is null)` : sql``}
     order by f.due_date, f.created_at`) as unknown as FollowUp[];
}

export type Tl = { at: string; kind: string; title: string; sub: string | null; who: string | null; amount: number | null; doc_id: string | null; tone: string | null };

/** A customer's story: invoices, receipts and returns from the ERP beside calls, notes, promises and money received. */
export async function timeline(co: string, partnerId: string, limit = 60): Promise<Tl[]> {
  return (await sql`
    (select d.posting_date::timestamptz as at, lower(d.doc_type) as kind, d.doc_no as title,
            case d.doc_type when 'SALES_INVOICE' then case when d.due_date is not null then 'Due ' || to_char(d.due_date, 'DD Mon') end
                            else d.reference end as sub,
            null::text as who, d.gross_total::float as amount, d.id::text as doc_id, null::text as tone
       from document d
      where d.company_id = ${co} and d.partner_id = ${partnerId} and d.status = 'POSTED' and d.reverses_document_id is null and d.reversed_by_document_id is null
        and d.doc_type in ('SALES_INVOICE', 'CUSTOMER_RECEIPT', 'SALES_RETURN', 'CREDIT_NOTE')
      order by d.posting_date desc limit ${limit})
    union all
    (select c.happened_at, lower(c.channel), initcap(lower(c.channel)) || coalesce(' · ' || replace(initcap(lower(c.outcome)), '_', ' '), ''),
            c.note, u.name, null, null, null
       from crm_contact c left join app_user u on u.id = c.user_id
      where c.company_id = ${co} and c.partner_id = ${partnerId} order by c.happened_at desc limit ${limit})
    union all
    (select p.created_at, 'promise', 'Promise ' || to_char(p.amount, 'FM999,999,999,990') || ' by ' || to_char(p.due_date, 'Dy DD Mon'),
            case p.status when 'OPEN' then 'Open' when 'KEPT' then 'Kept · paid ' || to_char(coalesce(p.paid, 0), 'FM999,999,999,990')
                          when 'BROKEN' then 'Broken · paid ' || to_char(coalesce(p.paid, 0), 'FM999,999,999,990') else 'Cancelled' end,
            u.name, null, null, case p.status when 'KEPT' then 'ok' when 'BROKEN' then 'bad' end
       from crm_promise p left join app_user u on u.id = p.created_by
      where p.company_id = ${co} and p.partner_id = ${partnerId})
    union all
    (select m.received_at, 'money', 'Money received · ' || initcap(lower(m.method)),
            coalesce(m.reference, '') || case m.status when 'WAITING' then ' · waiting for a check' when 'REJECTED' then ' · not found in the account' else ' · seen in the account' end,
            u.name, m.amount::float, m.receipt_document_id::text, case m.status when 'SEEN' then 'ok' when 'REJECTED' then 'bad' end
       from crm_payment m left join app_user u on u.id = m.received_by
      where m.company_id = ${co} and m.partner_id = ${partnerId})
    order by at desc limit ${limit}`) as unknown as Tl[];
}

export type Waiting = { id: string; partner_id: string; name: string; amount: number; method: string; reference: string | null; received_at: string; by: string | null };

export async function paymentsToCheck(co: string): Promise<Waiting[]> {
  return (await sql`
    select m.id, m.partner_id, bp.name, m.amount::float, m.method, m.reference, m.received_at, u.name as by
      from crm_payment m join business_partner bp on bp.id = m.partner_id left join app_user u on u.id = m.received_by
     where m.company_id = ${co} and m.status = 'WAITING' order by m.received_at`) as unknown as Waiting[];
}

/** This week's results: from logged contacts, settled promises and checked money. */
export async function weekOutcomes(co: string) {
  const [r] = await sql`
    select
      (select count(*) from crm_promise where company_id = ${co} and status = 'BROKEN' and settled_at > date_trunc('week', now()))::int as broken,
      (select count(*) from crm_promise where company_id = ${co} and status = 'KEPT' and settled_at > date_trunc('week', now()))::int as kept,
      (select count(*) from crm_contact where company_id = ${co} and outcome = 'PROMISED' and happened_at > date_trunc('week', now()))::int as promised,
      (select count(*) from crm_contact where company_id = ${co} and outcome = 'NO_ANSWER' and happened_at > date_trunc('week', now()))::int as no_answer,
      (select count(*) from crm_contact where company_id = ${co} and outcome = 'WILL_ORDER' and happened_at > date_trunc('week', now()))::int as will_order,
      (select count(*) from crm_payment where company_id = ${co} and status = 'SEEN' and checked_at > date_trunc('week', now()))::int as seen,
      (select count(*) from crm_promise where company_id = ${co} and status = 'KEPT' and settled_at > date_trunc('month', now()))::int as kept_m,
      (select count(*) from crm_promise where company_id = ${co} and status = 'BROKEN' and settled_at > date_trunc('month', now()))::int as broken_m`;
  return r as { broken: number; kept: number; promised: number; no_answer: number; will_order: number; seen: number; kept_m: number; broken_m: number };
}

/** People who may own customers: active logins with the space. */
export async function crmPeople(co: string) {
  return (await sql`select id, name from app_user where company_id = ${co} and is_active
                     and role in ('ADMIN', 'MANAGER', 'SALESPERSON', 'CASHIER', 'ACCOUNTANT') order by name`) as unknown as { id: string; name: string }[];
}

/** The team's week: per owner. */
export async function teamWeek(co: string) {
  return (await sql`
    select u.id, u.name,
      (select count(*) from business_partner bp where bp.company_id = ${co} and bp.owner_user_id = u.id)::int as customers,
      (select count(*) from crm_followup f where f.company_id = ${co} and f.done_by = u.id and f.done_at > date_trunc('week', now()))::int as done,
      (select count(*) from crm_followup f join business_partner bp on bp.id = f.partner_id
        where f.company_id = ${co} and f.owner_user_id = u.id and f.done_at is null and f.due_date < fn_shop_today() and bp.crm_paused_at is null)::int as late,
      (select count(*) from crm_contact c where c.company_id = ${co} and c.user_id = u.id and c.happened_at > date_trunc('week', now()))::int as contacts,
      (select count(*) from crm_promise p where p.company_id = ${co} and p.created_by = u.id and p.status = 'KEPT' and p.settled_at > date_trunc('month', now()))::int as kept,
      (select count(*) from crm_promise p where p.company_id = ${co} and p.created_by = u.id and p.status = 'BROKEN' and p.settled_at > date_trunc('month', now()))::int as broken,
      (select coalesce(sum(l.outstanding), 0)::float from (${lateItems(co, 30)}) l join business_partner bp on bp.id = l.partner_id
        where l.days_late > 0 and bp.owner_user_id = u.id and bp.crm_paused_at is null) as overdue
      from app_user u where u.company_id = ${co} and u.is_active and u.role in ('ADMIN', 'MANAGER', 'SALESPERSON', 'CASHIER', 'ACCOUNTANT')
     order by u.name`) as unknown as { id: string; name: string; customers: number; done: number; late: number; contacts: number; kept: number; broken: number; overdue: number }[];
}
