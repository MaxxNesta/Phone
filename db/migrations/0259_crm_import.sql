-- Customer follow-up sold on its own (2026-12-07): what a pasted import
-- brought in, so it can be listed and undone (the documents are voided, as
-- any correction is). Customers it created are kept: they are master data.
create table if not exists crm_import_batch (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references company(id) on delete cascade,
  kind        text not null check (kind in ('CUSTOMERS', 'INVOICES', 'PAYMENTS')),
  rows        int not null default 0,
  created     int not null default 0,
  skipped     int not null default 0,
  doc_ids     uuid[] not null default '{}',
  partner_ids uuid[] not null default '{}',
  created_by  uuid references app_user(id) on delete set null,
  created_at  timestamptz not null default now(),
  undone_at   timestamptz,
  undone_by   uuid references app_user(id) on delete set null
);
create index if not exists crm_import_batch_company on crm_import_batch (company_id, created_at desc);
drop trigger if exists trg_record_change on crm_import_batch;
create trigger trg_record_change after insert or update or delete on crm_import_batch
  for each row execute function fn_record_change('doc_ids,partner_ids');
