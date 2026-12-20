-- 0287: a branch opens in two parts, stock and balances (owner, 2026-12-20).
--
-- A shop starts selling as soon as its stock is in, and brings its debts,
-- money and assets in when it knows them. So a branch's opening is now two
-- batches, each posted once and undone on its own:
--
--   STOCK     stock and IMEIs
--   BALANCES  customers, suppliers, hundi agents, fixed assets, cash, bank
--             and other accounts
--   ALL       both at once: every opening posted before this one
--
-- Both parts of a branch sit on the same day (the second takes the first's
-- start date), and an ALL batch stands for both: the posting checks that,
-- since it spans two rows the index below cannot see together.

alter table opening_batch add column if not exists part text not null default 'ALL';
alter table opening_batch drop constraint if exists opening_batch_part_check;
alter table opening_batch add constraint opening_batch_part_check check (part in ('ALL', 'STOCK', 'BALANCES'));
comment on column opening_batch.part is
  'STOCK or BALANCES: one part of a branch''s opening (0287); ALL: both at once, as every opening before 0287.';

drop index if exists opening_batch_one_posted_per_branch;
create unique index if not exists opening_batch_one_posted_per_branch_part
    on opening_batch (company_id, coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid), part)
 where status = 'POSTED';

-- Drafts per part as well. A draft saved before this is split: its stock rows
-- become the stock draft, everything else the balances draft; an empty half
-- is not kept.
alter table opening_draft add column if not exists part text not null default 'ALL';
alter table opening_draft drop constraint if exists opening_draft_part_check;
alter table opening_draft add constraint opening_draft_part_check check (part in ('ALL', 'STOCK', 'BALANCES'));
alter table opening_draft drop constraint if exists opening_draft_pkey;
alter table opening_draft add primary key (company_id, location_id, part);

-- A row counts when it names something: blank rows are the screen's empty lines.
create or replace function pg_temp.named(rows jsonb, k text) returns boolean language sql immutable as $$
  select exists (select 1 from jsonb_array_elements(coalesce(rows, '[]'::jsonb)) r where coalesce(r->>k, '') <> '')
$$;

insert into opening_draft (company_id, location_id, part, draft, saved_by, saved_at)
select company_id, location_id, 'STOCK', jsonb_build_object('cutover', draft->'cutover', 'stock', draft->'stock'), saved_by, saved_at
  from opening_draft
 where part = 'ALL' and pg_temp.named(draft->'stock', 'itemId')
on conflict do nothing;

insert into opening_draft (company_id, location_id, part, draft, saved_by, saved_at)
select company_id, location_id, 'BALANCES', draft - 'stock', saved_by, saved_at
  from opening_draft
 where part = 'ALL'
   and (pg_temp.named(draft->'receivables', 'partnerId') or pg_temp.named(draft->'payables', 'partnerId')
        or pg_temp.named(draft->'others', 'accountId') or pg_temp.named(draft->'hundi', 'partnerId')
        or coalesce(draft->'profit'->>'amount', '') <> '')
on conflict do nothing;

delete from opening_draft where part = 'ALL';
