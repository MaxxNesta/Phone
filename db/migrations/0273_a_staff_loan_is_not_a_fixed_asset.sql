-- 0273: a staff loan is not a fixed asset (2026-12-14).
--
-- The cash-flow guess filed every asset under a "non-current" heading as a
-- fixed asset, so a salary advance paid into 1910 Staff Loan (under 19 Other
-- Non-current Assets) read as "Purchase of fixed assets". Under that heading
-- now: money lent or advanced to staff is working capital (cash paid to
-- employees is operating, IAS 7.14(d)); other loans, deposits, receivables
-- and investments, and anything filed under "other non-current", are other
-- investing. Real fixed assets keep their setting, and so does any account
-- somebody confirmed by hand.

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

  if a.is_cash_account or a.is_bank_account then
    cls := 'CASH'; role := null;
  elsif a.account_type in ('REVENUE', 'COGS', 'EXPENSE') then
    cls := 'OPERATING';
    role := case when lower(a.name) ~ 'depreciat|amorti[sz]|impairment' then 'NON_CASH' end;
  elsif a.account_type = 'EQUITY' then
    cls := 'FINANCING';
    role := case
      when sys like '%RETAINED_EARNINGS%' then 'RETAINED_EARNINGS'
      when sys like '%OPENING_BALANCE_EQUITY%' then 'OPENING_BALANCE'
      when lower(a.name) ~ 'drawing|dividend|distribution' then 'DISTRIBUTION'
      else 'CAPITAL' end;
  elsif a.account_type = 'ASSET' then
    if a.subledger is not null or sys is not null then
      cls := 'OPERATING'; role := 'WORKING_CAPITAL';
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
    elsif lower(a.name) ~ 'loan|borrow|debenture|mortgage' or folder ~ 'long-term|non-current' then
      cls := 'FINANCING'; role := 'BORROWING';
    else
      cls := 'OPERATING'; role := 'WORKING_CAPITAL';
    end if;
  end if;
end $$;

create or replace function fn_suggest_cash_flow_row(a account, out cls text, out role text)
language plpgsql stable as $$
declare folder text;
begin
  select lower(p.name) into folder from account p where p.id = a.parent_id;
  folder := coalesce(folder, '');
  if a.is_cash_account or a.is_bank_account then
    cls := 'CASH';
  elsif a.account_type in ('REVENUE', 'COGS', 'EXPENSE') then
    cls := 'OPERATING';
    role := case when lower(a.name) ~ 'depreciat|amorti[sz]|impairment' then 'NON_CASH' end;
  elsif a.account_type = 'EQUITY' then
    cls := 'FINANCING';
    role := case when lower(a.name) ~ 'drawing|dividend|distribution' then 'DISTRIBUTION'
                 when lower(a.name) ~ 'retained' then 'RETAINED_EARNINGS'
                 when lower(a.name) ~ 'opening balance' then 'OPENING_BALANCE'
                 else 'CAPITAL' end;
  elsif a.account_type = 'ASSET' then
    if a.subledger is null and (folder ~ 'non-current|fixed|intangible|property'
        or lower(a.name) ~ 'accumulated|\mland\M|building|equipment|furniture|vehicle|machinery|software') then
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
    if lower(a.name) ~ 'income tax' then cls := 'OPERATING'; role := 'INCOME_TAX';
    elsif a.subledger is null and (lower(a.name) ~ 'loan|borrow|debenture|mortgage' or folder ~ 'long-term|non-current') then
      cls := 'FINANCING'; role := 'BORROWING';
    else cls := 'OPERATING'; role := 'WORKING_CAPITAL';
    end if;
  end if;
end $$;

-- Guesses already made: only accounts the new rule is about (staff, loans,
-- deposits, under "other non-current"), and only off "fixed asset".
update account a
   set cash_flow_class = s.cls, indirect_role = s.role
  from (select x.id, (fn_suggest_cash_flow(x.id)).* from account x left join account p on p.id = x.parent_id
         where x.account_type = 'ASSET' and x.indirect_role = 'FIXED_ASSET' and not coalesce(x.cash_flow_confirmed, false)
           and (lower(x.name) ~ 'staff|employee|salary|advance|loan|deposit|receivable|investment|other non-current'
                or lower(coalesce(p.name, '')) ~ 'other non-current')) s
 where s.id = a.id
   and s.role is distinct from 'FIXED_ASSET';
