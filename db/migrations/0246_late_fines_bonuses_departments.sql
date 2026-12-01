-- Late deductions, bonuses and fines, departments
--
-- HR phase 3 (2026-12-01), measured against what Myanmar HR products offer:
--
-- 1. Late arrivals cost pay, by the company's rule: a fixed amount each time,
--    an amount per minute late, or every N lates a part of a day's pay; the
--    first few lates each month can be free. A perfect-attendance bonus is
--    paid to staff with no absence, no unpaid leave and few enough lates.
--    Both are read from attendance when payroll is prepared and land on the
--    draft payslip as ordinary lines, editable like every other.
-- 2. Bonuses and fines given to one person on a day (a sales prize, a broken
--    phone). Payroll picks up those dated in its period. They can be changed
--    until a posted payroll has paid them.
-- 3. Departments and positions become lists the company keeps (with an icon
--    for the cards). employee.department and .position stay as names, now
--    pointing at those lists: renaming a department renames it on everyone,
--    and a name typed on an employee or imported adds itself to the list.
-- Plus a birth date on employees, for the dashboard's birthdays.

alter table hr_setting add column if not exists late_mode text not null default 'OFF'
  check (late_mode in ('OFF', 'PER_TIME', 'PER_MINUTE', 'PER_LATES'));
alter table hr_setting add column if not exists late_amount numeric(14,2) check (late_amount >= 0);
alter table hr_setting add column if not exists late_free int not null default 0 check (late_free between 0 and 31);
alter table hr_setting add column if not exists late_every int check (late_every between 1 and 31);
alter table hr_setting add column if not exists late_days numeric(3,1) check (late_days in (0.5, 1));
alter table hr_setting add column if not exists perfect_bonus numeric(14,2) check (perfect_bonus >= 0);
alter table hr_setting add column if not exists perfect_max_late int not null default 0 check (perfect_max_late between 0 and 31);
alter table hr_setting add column if not exists perfect_leave_ok boolean not null default true;

-- Late deductions and fines are deductions of their own; they post with other deductions.
alter table hr_payslip_line drop constraint if exists hr_payslip_line_kind_check;
alter table hr_payslip_line add constraint hr_payslip_line_kind_check check (kind in (
  'BASIC', 'ALLOWANCE', 'OVERTIME', 'COMMISSION', 'BONUS', 'OTHER_EARNING',
  'ADVANCE', 'TAX', 'STATUTORY', 'OTHER_DEDUCTION', 'LATE', 'FINE', 'EMPLOYER_SSB'));

create or replace view v_hr_payslip as
select s.*, r.run_no, r.kind as run_kind, r.branch_id, r.period_start, r.period_end, r.posting_date,
       r.status as run_status, r.document_id as run_document_id, rd.status as journal_status,
       coalesce(t.gross, 0) as gross, coalesce(t.deductions, 0) as deductions,
       coalesce(t.gross, 0) - coalesce(t.deductions, 0) as net, coalesce(p.paid, 0) as paid
  from hr_payslip s
  join hr_payroll_run r on r.id = s.run_id
  left join document rd on rd.id = r.document_id
  left join lateral (
    select sum(amount) filter (where kind in ('BASIC', 'ALLOWANCE', 'OVERTIME', 'COMMISSION', 'BONUS', 'OTHER_EARNING')) as gross,
           sum(amount) filter (where kind in ('ADVANCE', 'TAX', 'STATUTORY', 'OTHER_DEDUCTION', 'LATE', 'FINE')) as deductions
      from hr_payslip_line where payslip_id = s.id) t on true
  left join lateral (
    select sum(x.amount) as paid from hr_salary_payment x
      join document xd on xd.id = x.document_id and xd.status = 'POSTED'
     where x.payslip_id = s.id) p on true;

create table if not exists hr_bonus_fine (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id) on delete cascade,
  employee_id     uuid not null references employee(id),
  kind            text not null check (kind in ('BONUS', 'FINE')),
  day             date not null,
  amount          numeric(14,2) not null check (amount > 0),
  reason          text not null check (length(trim(reason)) > 0),
  created_by      uuid references app_user(id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists hr_bonus_fine_by_day on hr_bonus_fine (company_id, day);
create index if not exists hr_bonus_fine_by_employee on hr_bonus_fine (employee_id, day);

create table if not exists hr_department (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id) on delete cascade,
  name            text not null check (length(trim(name)) > 0),
  icon            text,
  created_at      timestamptz not null default now(),
  unique (company_id, name)
);

create table if not exists hr_position (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id) on delete cascade,
  name            text not null check (length(trim(name)) > 0),
  department      text,
  created_at      timestamptz not null default now(),
  unique (company_id, name),
  foreign key (company_id, department) references hr_department (company_id, name) on update cascade
);

alter table employee add column if not exists birth_date date;

-- Today's names, tidied, become the lists.
update employee set department = nullif(trim(department), ''), position = nullif(trim(position), '')
 where department is distinct from nullif(trim(department), '') or position is distinct from nullif(trim(position), '');
insert into hr_department (company_id, name)
select distinct company_id, department from employee where department is not null
on conflict do nothing;
-- A position goes under the department most of its holders are in.
insert into hr_position (company_id, name, department)
select distinct on (company_id, position) company_id, position, department
  from employee where position is not null
 group by company_id, position, department
 order by company_id, position, count(*) desc, department nulls last
on conflict do nothing;

-- A name typed on an employee (form, import, anywhere) joins the list first.
create or replace function fn_employee_org_names() returns trigger language plpgsql as $$
begin
  new.department := nullif(trim(new.department), '');
  new.position := nullif(trim(new.position), '');
  if new.department is not null then
    insert into hr_department (company_id, name) values (new.company_id, new.department) on conflict do nothing;
  end if;
  if new.position is not null then
    insert into hr_position (company_id, name, department) values (new.company_id, new.position, new.department) on conflict do nothing;
  end if;
  return new;
end $$;
drop trigger if exists employee_org_names on employee;
create trigger employee_org_names before insert or update of department, position on employee
  for each row execute function fn_employee_org_names();

do $$ begin
  alter table employee add constraint employee_department_fk foreign key (company_id, department)
    references hr_department (company_id, name) on update cascade;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table employee add constraint employee_position_fk foreign key (company_id, position)
    references hr_position (company_id, name) on update cascade;
exception when duplicate_object then null; end $$;
