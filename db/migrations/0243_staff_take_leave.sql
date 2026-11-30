-- Staff take leave
--
-- Leave (2026-11-30): the company's leave types and their yearly days (its
-- own to change or add to), a person's days for a year where they differ,
-- and leave requests that the line manager and then HR approve. A balance is
-- never stored: it is the year's days less the approved and waiting
-- requests, read when shown. Carry-over of unused days is not decided yet.

create table if not exists hr_leave_type (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null references company(id) on delete cascade,
  code                text not null check (length(trim(code)) > 0),
  name                text not null check (length(trim(name)) > 0),
  -- Null: no yearly limit (unpaid leave, say).
  days_per_year       numeric(6,1) check (days_per_year >= 0),
  paid                boolean not null default true,
  -- WORKDAYS: only the person's working days count (not days off, not
  -- holidays). CALENDAR: every day counts (maternity).
  counts              text not null default 'WORKDAYS' check (counts in ('WORKDAYS', 'CALENDAR')),
  half_days           boolean not null default true,
  min_service_months  int not null default 0 check (min_service_months between 0 and 600),
  seq                 int not null default 0,
  is_active           boolean not null default true,
  created_at          timestamptz not null default now(),
  unique (company_id, code),
  check (counts = 'WORKDAYS' or not half_days)
);

-- One person's days of one type for one year, where they differ from the type's.
create table if not exists hr_leave_entitlement (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id) on delete cascade,
  employee_id     uuid not null references employee(id),
  leave_type_id   uuid not null references hr_leave_type(id),
  year            int not null check (year between 2000 and 2100),
  days            numeric(6,1) not null check (days >= 0),
  note            text,
  updated_by      uuid references app_user(id),
  updated_at      timestamptz not null default now(),
  unique (employee_id, leave_type_id, year)
);

-- PENDING waits for the line manager; MANAGER_APPROVED waits for HR. HR
-- approving at either step completes it; leave recorded by HR is approved as
-- it is made. days is the count at the time of asking, kept as the record of
-- what was approved even if shifts or holidays change later.
create table if not exists hr_leave_request (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id) on delete cascade,
  employee_id     uuid not null references employee(id),
  leave_type_id   uuid not null references hr_leave_type(id),
  start_date      date not null,
  end_date        date not null,
  part            text not null default 'FULL' check (part in ('FULL', 'AM', 'PM')),
  days            numeric(6,1) not null check (days > 0),
  reason          text,
  status          text not null default 'PENDING'
                  check (status in ('PENDING', 'MANAGER_APPROVED', 'APPROVED', 'REJECTED', 'CANCELLED')),
  requested_by    uuid references app_user(id),
  requested_at    timestamptz not null default now(),
  manager_by      uuid references app_user(id),
  manager_at      timestamptz,
  decided_by      uuid references app_user(id),
  decided_at      timestamptz,
  decision_note   text,
  check (end_date >= start_date),
  -- A request stays inside one leave year.
  check (extract(year from start_date) = extract(year from end_date)),
  check (part = 'FULL' or start_date = end_date)
);
create index if not exists hr_leave_employee on hr_leave_request (employee_id, start_date);
create index if not exists hr_leave_open on hr_leave_request (company_id, status) where status in ('PENDING', 'MANAGER_APPROVED');
create index if not exists hr_leave_dates on hr_leave_request (company_id, start_date, end_date) where status = 'APPROVED';
