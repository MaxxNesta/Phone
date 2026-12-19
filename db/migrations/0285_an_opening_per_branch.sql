-- An opening per branch (owner, 2026-12-19).
--
-- A shop opens one branch first and adds the next when its figures are ready:
-- Artharwaddy starts at the main store while Pyin Oo Lwin, already trading,
-- sends its sheet later. One posted opening per company could not hold the
-- second branch, so the batch now names its branch and the guard is one
-- posted opening per branch. A batch with no branch (posted before this, or
-- for a shop with one branch) still stands for the whole company and keeps
-- every branch from opening again on top of it (lib/posting.ts).
alter table opening_batch add column if not exists location_id uuid references location(id);

comment on column opening_batch.location_id is
  'The branch (top-level location) this opening is for; null for one posted for the whole company.';

drop index if exists opening_batch_one_posted_per_company;
create unique index if not exists opening_batch_one_posted_per_branch
    on opening_batch (company_id, coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid))
 where status = 'POSTED';

-- An opening already posted whose documents all sit in one branch belongs to
-- that branch: the main store's, posted before this, leaves the next branch
-- free to open. Documents spread over branches leave it company-wide.
update opening_batch b
   set location_id = x.branch
  from (select d.opening_batch_id as id, min(fn_location_branch(d.location_id)::text)::uuid as branch
          from document d
         where d.opening_batch_id is not null and d.location_id is not null
         group by d.opening_batch_id
        having count(distinct fn_location_branch(d.location_id)) = 1) x
 where b.id = x.id and b.location_id is null;

-- A branch's opening is prepared by its own admin and posted by the owner, on
-- another computer: the draft is kept here, one per branch, not only in the
-- browser that typed it.
create table if not exists opening_draft (
  company_id  uuid not null references company(id) on delete cascade,
  location_id uuid not null references location(id) on delete cascade,
  draft       jsonb not null,
  saved_by    uuid references app_user(id) on delete set null,
  saved_at    timestamptz not null default now(),
  primary key (company_id, location_id)
);

comment on table opening_draft is
  'The opening being prepared for one branch, shared so the owner can review and post what the branch admin entered.';
