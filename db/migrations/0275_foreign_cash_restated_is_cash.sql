-- 0275: foreign cash restated at month end is cash (2026-12-14).
--
-- The month-end revaluation restates Yuan, THB and USD cash through 1150
-- Foreign Cash Revaluation (role FX_REVALUATION_CASH). It was filed as
-- working capital, so the cash flow statement's cash left the restatement
-- out and did not agree with the balance sheet. It is part of the carrying
-- amount of cash: the cash flow now counts it as cash, and shows what a
-- change of rate did to the cash held as its own line, "Effect of exchange
-- rate changes on cash" (IAS 7.28), not as a cash flow.

create or replace function fn_suggest_cash_flow(p_account uuid, out cls text, out role text)
language plpgsql stable as $$
declare
  a record;
  folder text;
  sys text;
begin
  select * into a from account where id = p_account;
  if not found then return; end if;
  select lower(p.name) into folder from account p where p.id = a.parent_id;
  select string_agg(s.role, ',') into sys from system_account s where s.account_id = a.id;
  folder := coalesce(folder, '');

  if a.is_cash_account or a.is_bank_account or sys like '%FX_REVALUATION_CASH%' then
    cls := 'CASH'; role := null;
  elsif a.account_type in ('REVENUE', 'COGS', 'EXPENSE') then
    cls := 'OPERATING';
    role := case when lower(a.name) ~ 'depreciat|amorti[sz]|impairment' then 'NON_CASH' end;
  elsif a.account_type = 'EQUITY' then
    cls := 'FINANCING';
    role := case
      when sys like '%RETAINED_EARNINGS%' then 'RETAINED_EARNINGS'
      when sys like '%OPENING_BALANCE_EQUITY%' then 'OPENING_BALANCE'
      when lower(a.name) ~ 'retained|profit and loss' then 'RETAINED_EARNINGS'
      when lower(a.name) ~ 'drawing|dividend|distribution' then 'DISTRIBUTION'
      else 'CAPITAL' end;
  elsif a.account_type = 'ASSET' then
    if a.subledger is not null or sys is not null then
      cls := 'OPERATING'; role := 'WORKING_CAPITAL';
    elsif lower(a.name) ~ 'investment|fixed deposit|term deposit' and lower(a.name) !~ 'accumulated|\mland\M|building|equipment|furniture|vehicle|machinery|software' then
      cls := 'INVESTING'; role := 'OTHER';
    elsif folder ~ 'non-current|fixed|intangible|property' or lower(a.name) ~ 'accumulated|\mland\M|building|equipment|furniture|vehicle|machinery|software' then
      if lower(a.name) ~ 'accumulated|\mland\M|building|equipment|furniture|vehicle|machinery|software' then
        cls := 'INVESTING'; role := 'FIXED_ASSET';
      elsif lower(a.name) ~ 'staff|employee|salary|advance' then
        cls := 'OPERATING'; role := 'WORKING_CAPITAL';
      elsif lower(a.name) ~ 'loan|deposit|receivable|investment|other non-current' or folder ~ 'other non-current' then
        cls := 'INVESTING'; role := 'OTHER';
      else
        cls := 'INVESTING'; role := 'FIXED_ASSET';
      end if;
    else
      cls := 'OPERATING'; role := 'WORKING_CAPITAL';
    end if;
  elsif a.account_type = 'LIABILITY' then
    if lower(a.name) ~ 'income tax' then
      cls := 'OPERATING'; role := 'INCOME_TAX';
    elsif a.subledger is not null or sys is not null then
      cls := 'OPERATING'; role := 'WORKING_CAPITAL';
    elsif lower(a.name) ~ 'dividend' then
      cls := 'FINANCING'; role := 'DISTRIBUTION';
    elsif lower(a.name) ~ 'loan|borrow|debenture|mortgage|\mlease|hire purchase' or folder ~ 'long-term|non-current' then
      cls := 'FINANCING'; role := 'BORROWING';
    else
      cls := 'OPERATING'; role := 'WORKING_CAPITAL';
    end if;
  end if;
end $$;

update account a
   set cash_flow_class = 'CASH', indirect_role = null
  from system_account s
 where s.account_id = a.id and s.role = 'FX_REVALUATION_CASH'
   and a.cash_flow_class is distinct from 'CASH';
