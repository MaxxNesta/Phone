-- Customer follow-up, statement picture and holidays (2026-12-07).
-- The picture shows the shop's name and where to pay; the space keeps no
-- reminders or automatic follow-ups on holidays (crm_setting.holidays, 0254:
-- [{from, to, name}]) and, if the owner says so, on Sundays.
alter table crm_setting add column if not exists statement_name text check (statement_name is null or length(statement_name) <= 80);
alter table crm_setting add column if not exists pay_to         text check (pay_to is null or length(pay_to) <= 160);
alter table crm_setting add column if not exists sunday_off     boolean not null default false;
