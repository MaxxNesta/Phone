-- Staff phones
--
-- HR phase 2 (2026-11-30): the staff app is paired to one employee by a
-- one-time code that HR shows as a QR on the employee's page. The phone
-- trades the code for a long random key and keeps it; only the key's hash is
-- stored here. A phone acts as its employee only — their own clock-ins and
-- requests — and, when the employee has a login, as that login for the
-- decisions it may already make on the website. HR can revoke a phone.

create table if not exists hr_device (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id) on delete cascade,
  employee_id     uuid not null references employee(id),
  name            text not null check (length(trim(name)) > 0),
  key_hash        text not null unique,
  platform        text,
  created_by      uuid references app_user(id),
  created_at      timestamptz not null default now(),
  last_seen_at    timestamptz,
  revoked_at      timestamptz,
  revoked_by      uuid references app_user(id)
);
create index if not exists hr_device_employee on hr_device (employee_id) where revoked_at is null;

-- A code lives ten minutes and works once. Its hash, not the code, is kept.
create table if not exists hr_pair_code (
  code_hash       text primary key,
  company_id      uuid not null references company(id) on delete cascade,
  employee_id     uuid not null references employee(id),
  created_by      uuid references app_user(id),
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null,
  used_at         timestamptz,
  device_id       uuid references hr_device(id)
);
create index if not exists hr_pair_code_employee on hr_pair_code (employee_id);

-- Punches from the phone carry whether the phone reported a faked location.
alter table hr_punch alter column mocked set default false;
