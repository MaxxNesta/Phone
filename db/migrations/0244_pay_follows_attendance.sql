-- Pay follows attendance
--
-- Phase 1 of HR, last part (2026-11-30): overtime asked for and approved,
-- and payroll reading attendance — absent days and unpaid leave off basic at
-- a day rate, approved overtime paid at a multiple of the hour rate — plus
-- Social Security (SSB): off until switched on, each employee in or out, the
-- employee's share a deduction and the employer's share a cost. Every figure
-- the payroll suggests stays editable on the draft payslip.

alter table hr_setting add column if not exists day_rate_basis text not null default 'MONTH_30'
  check (day_rate_basis in ('MONTH_30', 'WORKING_DAYS'));
alter table hr_setting add column if not exists overtime_multiplier numeric(5,2) not null default 2 check (overtime_multiplier between 0 and 10);
alter table hr_setting add column if not exists deduct_absence boolean not null default true;
alter table hr_setting add column if not exists deduct_unpaid_leave boolean not null default true;
alter table hr_setting add column if not exists ssb_enabled boolean not null default false;
alter table hr_setting add column if not exists ssb_employee_pct numeric(5,2) not null default 2 check (ssb_employee_pct between 0 and 100);
alter table hr_setting add column if not exists ssb_employer_pct numeric(5,2) not null default 3 check (ssb_employer_pct between 0 and 100);
-- Wages above this are not counted for SSB; null for no cap.
alter table hr_setting add column if not exists ssb_wage_cap numeric(18,4) check (ssb_wage_cap > 0);
-- The employer's share is a cost (debit here), owed with the employee's share (statutory account).
alter table hr_setting add column if not exists employer_ssb_account_id uuid references account(id);

alter table employee add column if not exists ssb_enrolled boolean not null default true;
alter table employee add column if not exists ssb_no text;

create table if not exists hr_overtime (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references company(id) on delete cascade,
  employee_id     uuid not null references employee(id),
  day             date not null,
  minutes         int not null check (minutes between 1 and 1440),
  reason          text,
  status          text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  requested_by    uuid references app_user(id),
  requested_at    timestamptz not null default now(),
  decided_by      uuid references app_user(id),
  decided_at      timestamptz,
  decision_note   text,
  check ((status = 'PENDING') = (decided_at is null))
);
create index if not exists hr_overtime_employee on hr_overtime (employee_id, day);
create index if not exists hr_overtime_pending on hr_overtime (company_id) where status = 'PENDING';

-- The employer's SSB share rides on the payslip for the record, but is
-- neither the employee's earning nor their deduction: gross and net (v_hr_payslip)
-- count only the kinds they name, so it is left out of both.
alter table hr_payslip_line drop constraint if exists hr_payslip_line_kind_check;
alter table hr_payslip_line add constraint hr_payslip_line_kind_check check (kind in (
  'BASIC', 'ALLOWANCE', 'OVERTIME', 'COMMISSION', 'BONUS', 'OTHER_EARNING',
  'ADVANCE', 'TAX', 'STATUTORY', 'OTHER_DEDUCTION', 'EMPLOYER_SSB'));
