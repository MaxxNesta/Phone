-- Repairs: a phone is taken in, repaired and handed back (owner, 2026-12-31).
--
-- The ticket is a record of the job. It posts nothing itself: what the customer
-- pays goes through an ordinary sales invoice, receipt or refund, and each of
-- those names the ticket (document.repair_id). What is paid and what is left is
-- read from them, never kept here.
--
-- Income is counted when the repair is finished and paid, whether or not the
-- phone is ever picked up. Handed over unpaid, it is money the customer owes.
-- Money taken before that is a deposit (Sale Advance).

create table if not exists repair_ticket (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references company(id),
  ticket_no     text not null,
  -- The warehouse its parts are taken from. Its branch is the service counter.
  location_id   uuid not null references location(id),
  partner_id    uuid not null references business_partner(id),
  device        text not null check (length(trim(device)) > 0),
  colour        text,
  imei          text,
  damage        text[] not null default '{}',
  problem       text,
  left_with     text[] not null default '{}',
  warranty      text not null default 'NO' check (warranty in ('NO', 'YES', 'OTHER')),
  note          text,
  taken_in_at   timestamptz not null default now(),
  taken_in_by   uuid references app_user(id) on delete set null,
  finished_at   timestamptz,
  finished_by   uuid references app_user(id) on delete set null,
  -- Finished without being repaired: nothing is charged.
  not_repaired  boolean not null default false,
  collected_at  timestamptz,
  collected_by  uuid references app_user(id) on delete set null,
  unique (company_id, ticket_no),
  constraint repair_ticket_in_order check (finished_at is not null or (collected_at is null and not not_repaired))
);
create index if not exists repair_ticket_here on repair_ticket (company_id, taken_in_at desc) where collected_at is null;
create index if not exists repair_ticket_partner on repair_ticket (partner_id);

create table if not exists repair_line (
  id          uuid primary key default gen_random_uuid(),
  ticket_id   uuid not null references repair_ticket(id) on delete cascade,
  line_no     int not null,
  item_id     uuid not null references item(id),
  qty         numeric(18,4) not null check (qty > 0),
  price       numeric(18,4) not null check (price >= 0)
);
create index if not exists repair_line_ticket on repair_line (ticket_id);

alter table document add column if not exists repair_id uuid references repair_ticket(id);
create index if not exists document_repair on document (repair_id) where repair_id is not null;

-- Parts put on a repair are for that phone until its invoice takes them out of stock.
create or replace view v_repair_part_held as
select t.company_id, t.id as ticket_id, t.ticket_no, t.location_id, l.item_id, sum(l.qty) as qty
  from repair_ticket t
  join repair_line l on l.ticket_id = t.id
  join item i on i.id = l.item_id and i.is_stocked
 where t.collected_at is null and not t.not_repaired
   and not exists (select 1 from document d where d.repair_id = t.id and d.doc_type = 'SALES_INVOICE'
                      and d.status = 'POSTED' and d.reverses_document_id is null)
 group by t.company_id, t.id, t.ticket_no, t.location_id, l.item_id;

-- A deposit can be paid back (CUSTOMER_REFUND naming the receipt), so what is
-- left of it is less that too. Same columns as before.
create or replace view v_partner_advance as
 select d.company_id, d.partner_id, p.code as partner_code, p.name as partner_name, d.doc_type,
        d.id as payment_id, d.doc_no, d.doc_date, d.location_id,
        d.gross_total as received,
        coalesce(al.applied, 0::numeric) as applied,
        d.gross_total - coalesce(al.applied, 0::numeric) as available,
        d.currency, d.exchange_rate,
        round((d.gross_total - coalesce(al.applied, 0::numeric)) / d.exchange_rate, 4) as fc_available
   from document d
   join business_partner p on p.id = d.partner_id
   left join (
     select x.payment_id, sum(x.used) as applied
       from (select pa.payment_id, pa.base_amount as used
               from payment_allocation pa
               join document inv on inv.id = pa.invoice_id
               left join document app on app.id = pa.applied_by_document_id
              where inv.status = 'POSTED' and (pa.applied_by_document_id is null or app.status = 'POSTED')
             union all
             select f.source_document_id, f.gross_total
               from document f
              where f.doc_type = 'CUSTOMER_REFUND' and f.status = 'POSTED' and f.reverses_document_id is null
                and f.source_document_id is not null) x
      group by x.payment_id
   ) al on al.payment_id = d.id
  where d.status = 'POSTED' and d.doc_type = any (array['CUSTOMER_RECEIPT', 'SUPPLIER_PAYMENT'])
    and (d.gross_total - coalesce(al.applied, 0::numeric)) > 0.0001;
