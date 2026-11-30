-- Staff clock in and out
--
-- Attendance, first part (2026-11-30): where each branch is (a map pin and a
-- radius), shifts, public holidays, and the punches. A punch is a fact and is
-- never edited or deleted: a wrong or missing one is fixed by a correction
-- which, once approved, voids the punches it replaces and adds manual ones in
-- the same transaction. What a day comes to (present, late, absent, hours) is
-- worked out when it is read, never stored.

-- Where a branch is, for GPS clock-in. No pin: punches there are recorded
-- with their position but nobody is checked against it.
alter table location add column if not exists geo_lat numeric(9,6) check (geo_lat between -90 and 90);
alter table location add column if not exists geo_lng numeric(9,6) check (geo_lng between -180 and 180);
alter table location add column if not exists geo_radius_m int check (geo_radius_m between 20 and 5000);

-- A shift may run past midnight (end before start). work_days are ISO
-- weekdays, Monday 1 to Sunday 7. One shift may be the default, used for
-- anyone not given one.
create table if not exists hr_shift (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id) on delete cascade,
  code            text not null check (length(trim(code)) > 0),
  name            text not null check (length(trim(name)) > 0),
  start_time      time not null,
  end_time        time not null check (end_time <> start_time),
  grace_minutes   int not null default 10 check (grace_minutes between 0 and 240),
  break_minutes   int not null default 60 check (break_minutes between 0 and 480),
  work_days       int[] not null default '{1,2,3,4,5,6}'
                  check (work_days <@ '{1,2,3,4,5,6,7}'::int[] and cardinality(work_days) between 1 and 7),
  is_default      boolean not null default false,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  unique (company_id, code)
);
create unique index if not exists hr_shift_one_default on hr_shift (company_id) where is_default;

-- The first day anyone is counted present or absent. Set with the first
-- shift; an employee starts at the later of this and their joining date.
alter table hr_setting add column if not exists attendance_from date;

-- SITE: checked against the branch pin. ANYWHERE: drivers and reps, position
-- kept but never flagged. NONE: not on attendance at all (the owner, say).
alter table employee add column if not exists shift_id uuid references hr_shift(id);
alter table employee add column if not exists clock_in text not null default 'SITE'
  check (clock_in in ('SITE', 'ANYWHERE', 'NONE'));
-- The line manager, who approves first. Another employee, never oneself.
alter table employee add column if not exists manager_id uuid references employee(id);
alter table employee drop constraint if exists employee_manager_not_self;
alter table employee add constraint employee_manager_not_self check (manager_id <> id);
create index if not exists employee_manager on employee (manager_id) where manager_id is not null;

create table if not exists hr_holiday (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id) on delete cascade,
  day             date not null,
  name            text not null check (length(trim(name)) > 0),
  created_at      timestamptz not null default now(),
  unique (company_id, day)
);

-- A request to set a day's times: a missed punch, a wrong one. A manager's
-- own fix is a correction approved as it is made, so there is one path.
create table if not exists hr_attendance_correction (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id) on delete cascade,
  employee_id     uuid not null references employee(id),
  day             date not null,
  in_at           timestamptz,
  out_at          timestamptz,
  reason          text not null check (length(trim(reason)) > 0),
  status          text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  requested_by    uuid references app_user(id),
  requested_at    timestamptz not null default now(),
  decided_by      uuid references app_user(id),
  decided_at      timestamptz,
  decision_note   text,
  check (in_at is not null or out_at is not null),
  check (in_at is null or out_at is null or out_at > in_at),
  check ((status = 'PENDING') = (decided_at is null))
);
create index if not exists hr_correction_employee on hr_attendance_correction (employee_id, day);
create index if not exists hr_correction_pending on hr_attendance_correction (company_id) where status = 'PENDING';

create table if not exists hr_punch (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id) on delete cascade,
  employee_id     uuid not null references employee(id),
  kind            text not null check (kind in ('IN', 'OUT')),
  at              timestamptz not null,
  source          text not null check (source in ('APP', 'WEB', 'MANUAL')),
  location_id     uuid references location(id),
  lat             numeric(9,6),
  lng             numeric(9,6),
  accuracy_m      int check (accuracy_m >= 0),
  distance_m      int check (distance_m >= 0),
  -- Within the branch radius; null when there was no pin or no position.
  inside          boolean,
  mocked          boolean not null default false,
  correction_id   uuid references hr_attendance_correction(id),
  created_by      uuid references app_user(id),
  created_at      timestamptz not null default now(),
  voided_at       timestamptz,
  voided_by       uuid references app_user(id),
  void_reason     text,
  check ((source = 'MANUAL') = (correction_id is not null)),
  check ((lat is null) = (lng is null))
);
create index if not exists hr_punch_employee on hr_punch (employee_id, at) where voided_at is null;
create index if not exists hr_punch_company_at on hr_punch (company_id, at) where voided_at is null;

-- A punch is a fact: only its void can be written, once, and it is never deleted.
create or replace function fn_hr_punch_fixed() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A punch cannot be deleted; correct the day instead';
  end if;
  if old.voided_at is not null
     or (new.employee_id, new.kind, new.at, new.source, new.location_id, new.lat, new.lng, new.accuracy_m,
         new.distance_m, new.inside, new.mocked, new.correction_id, new.created_by, new.created_at)
        is distinct from
        (old.employee_id, old.kind, old.at, old.source, old.location_id, old.lat, old.lng, old.accuracy_m,
         old.distance_m, old.inside, old.mocked, old.correction_id, old.created_by, old.created_at) then
    raise exception 'A punch cannot be changed; correct the day instead';
  end if;
  return new;
end $$;
drop trigger if exists hr_punch_fixed on hr_punch;
create trigger hr_punch_fixed before update or delete on hr_punch
  for each row execute function fn_hr_punch_fixed();
