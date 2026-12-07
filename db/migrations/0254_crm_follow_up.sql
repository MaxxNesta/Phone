-- Customer follow-up (CRM), 2026-12-07. An add-on module like HR: its own
-- space at /crm, on the ERP's own customers, invoices and payments. Sold on
-- its own too (standalone): the same tables, so switching to the full ERP
-- copies nothing. Off until a company buys it.
alter table company drop constraint if exists company_modules_known;
alter table company add constraint company_modules_known check (
  modules <@ array['sales', 'purchases', 'inventory', 'landed_cost', 'accounting', 'fixed_assets', 'hr', 'equity', 'logistics', 'management', 'product_photos', 'ai_assistant', 'crm']
);

-- Who looks after a customer, a note everyone sees before calling, and a
-- pause for customers that cannot be reached (lines down, moved away): no
-- reminders, left out of overdue totals and visit routes, nothing written off.
alter table business_partner add column if not exists owner_user_id  uuid references app_user(id) on delete set null;
alter table business_partner add column if not exists crm_pin        text;
alter table business_partner add column if not exists crm_paused_at  timestamptz;
alter table business_partner add column if not exists crm_pause_note text;
create index if not exists business_partner_owner on business_partner (company_id, owner_user_id) where owner_user_id is not null;

-- One row per company: collection steps (days overdue that make a follow-up),
-- the default credit term, the owner's dollar reference rate and holidays
-- (no reminders; follow-ups move to the next working day).
create table if not exists crm_setting (
  company_id    uuid primary key references company(id) on delete cascade,
  steps         int[] not null default '{1,15,30}',
  default_terms int not null default 30 check (default_terms between 0 and 365),
  usd_rate      numeric(14, 2) check (usd_rate is null or usd_rate > 0),
  holidays      jsonb not null default '[]'::jsonb,
  updated_at    timestamptz not null default now()
);

-- A call, chat, visit or note. Append-only: a mistake is corrected by a new note.
create table if not exists crm_contact (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references company(id) on delete cascade,
  partner_id  uuid not null references business_partner(id) on delete cascade,
  channel     text not null check (channel in ('CALL', 'VIBER', 'MESSENGER', 'VISIT', 'NOTE')),
  outcome     text check (outcome in ('ANSWERED', 'NO_ANSWER', 'BUSY', 'PROMISED', 'WILL_ORDER', 'NOT_INTERESTED', 'WRONG_NUMBER')),
  note        text check (note is null or length(note) <= 2000),
  user_id     uuid references app_user(id) on delete set null,
  happened_at timestamptz not null default now()
);
create index if not exists crm_contact_partner on crm_contact (partner_id, happened_at desc);
create index if not exists crm_contact_company on crm_contact (company_id, happened_at desc);

create or replace function fn_crm_contact_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'A logged contact cannot be changed. Add a note instead.';
end;
$$;
drop trigger if exists trg_crm_contact_immutable on crm_contact;
create trigger trg_crm_contact_immutable before update on crm_contact
  for each row execute function fn_crm_contact_immutable();

-- "I will pay 5,000,000 by Friday." Checked against real receipts once the
-- day has passed: KEPT when enough came in after it was made, else BROKEN.
create table if not exists crm_promise (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references company(id) on delete cascade,
  partner_id  uuid not null references business_partner(id) on delete cascade,
  amount      numeric(18, 2) not null check (amount > 0),
  due_date    date not null,
  status      text not null default 'OPEN' check (status in ('OPEN', 'KEPT', 'BROKEN', 'CANCELLED')),
  paid        numeric(18, 2),
  contact_id  uuid references crm_contact(id) on delete set null,
  created_by  uuid references app_user(id) on delete set null,
  created_at  timestamptz not null default now(),
  settled_at  timestamptz
);
create index if not exists crm_promise_open on crm_promise (company_id, due_date) where status = 'OPEN';
create index if not exists crm_promise_partner on crm_promise (partner_id, created_at desc);

-- Something to do about a customer on a day. Made by hand, or by the space
-- itself (collection steps, broken promises, customers slipping).
create table if not exists crm_followup (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references company(id) on delete cascade,
  partner_id    uuid not null references business_partner(id) on delete cascade,
  kind          text not null check (kind in ('OVERDUE', 'PROMISE', 'BROKEN', 'SLIPPING', 'CALLBACK', 'OTHER')),
  step          int,
  due_date      date not null,
  reason        text check (reason is null or length(reason) <= 500),
  owner_user_id uuid references app_user(id) on delete set null,
  promise_id    uuid references crm_promise(id) on delete set null,
  created_by    uuid references app_user(id) on delete set null,
  created_at    timestamptz not null default now(),
  done_at       timestamptz,
  done_by       uuid references app_user(id) on delete set null,
  contact_id    uuid references crm_contact(id) on delete set null
);
create index if not exists crm_followup_open on crm_followup (company_id, due_date) where done_at is null;
create index if not exists crm_followup_partner on crm_followup (partner_id, created_at desc);
-- The space makes at most one open follow-up of each automatic kind (and step) per customer.
create unique index if not exists crm_followup_auto on crm_followup (partner_id, kind, coalesce(step, 0))
  where done_at is null and kind in ('OVERDUE', 'BROKEN', 'PROMISE', 'SLIPPING');

-- Money a collector says came in. A slip alone can be faked (KBZPay and Wave
-- both warn of forged receipts), so it counts only once someone who keeps the
-- books ticks it as seen in the account; the receipt is then posted as usual.
create table if not exists crm_payment (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null references company(id) on delete cascade,
  partner_id          uuid not null references business_partner(id) on delete cascade,
  amount              numeric(18, 2) not null check (amount > 0),
  method              text not null check (method in ('CASH', 'KBZPAY', 'WAVEPAY', 'AYAPAY', 'CBPAY', 'BANK', 'OTHER')),
  reference           text check (reference is null or length(reference) <= 80),
  note                text check (note is null or length(note) <= 500),
  status              text not null default 'WAITING' check (status in ('WAITING', 'SEEN', 'REJECTED')),
  received_by         uuid references app_user(id) on delete set null,
  received_at         timestamptz not null default now(),
  checked_by          uuid references app_user(id) on delete set null,
  checked_at          timestamptz,
  receipt_document_id uuid references document(id) on delete set null
);
create index if not exists crm_payment_waiting on crm_payment (company_id, received_at) where status = 'WAITING';
create index if not exists crm_payment_partner on crm_payment (partner_id, received_at desc);

-- Phones signed in by QR, as the HR staff app pairs (0245): a manager shows a
-- one-time code for a login; the phone trades it for a device key, kept only
-- as a hash, and uses it to sign in again without a password. Revocable.
create table if not exists crm_device (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references company(id) on delete cascade,
  user_id      uuid not null references app_user(id) on delete cascade,
  name         text not null,
  key_hash     text not null unique,
  platform     text,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at   timestamptz
);
create index if not exists crm_device_user on crm_device (user_id) where revoked_at is null;

create table if not exists crm_pair_code (
  code_hash  text primary key,
  company_id uuid not null references company(id) on delete cascade,
  user_id    uuid not null references app_user(id) on delete cascade,
  created_by uuid references app_user(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at    timestamptz,
  device_id  uuid references crm_device(id) on delete set null
);
create index if not exists crm_pair_code_user on crm_pair_code (user_id);

-- The audit trail (0253) on the space's own records. crm_setting has no id
-- (one row per company), so its changes are not trailed.
do $$
declare
  t record;
begin
  for t in select * from (values
    ('crm_promise',  ''),
    ('crm_followup', ''),
    ('crm_payment',  ''),
    ('crm_device',   'last_seen_at,key_hash')
  ) as x(tbl, skip)
  loop
    execute format('drop trigger if exists trg_record_change on %I', t.tbl);
    execute format(
      'create trigger trg_record_change after insert or update or delete on %I '
      'for each row execute function fn_record_change(%L)', t.tbl, t.skip);
  end loop;
end $$;
