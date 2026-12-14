-- 0274: every account of the chart gets a sound cash-flow default (2026-12-14).
--
-- Gone through account by account after 0273. Wrong or missing guesses:
--  * the retained-earnings account (3210 "Profit and Loss") was filed as
--    owner capital: the guess ran when the account was made, before its
--    system role was set, and the name did not say "retained";
--  * gift cards and loyalty points outstanding (0271) had a class but no
--    role;
--  * no rule for a lease or hire purchase (financing, IFRS 16), a dividend
--    payable (financing, paid to owners) or an investment or fixed/term
--    deposit outside the non-current folder (investing, IAS 7.16(c)).
-- Only guesses move: an account somebody confirmed keeps its setting.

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
                 when lower(a.name) ~ 'retained|profit and loss' then 'RETAINED_EARNINGS'
                 when lower(a.name) ~ 'opening balance' then 'OPENING_BALANCE'
                 else 'CAPITAL' end;
  elsif a.account_type = 'ASSET' then
    if a.subledger is null and lower(a.name) ~ 'investment|fixed deposit|term deposit' and lower(a.name) !~ 'accumulated|\mland\M|building|equipment|furniture|vehicle|machinery|software' then
      cls := 'INVESTING'; role := 'OTHER';
    elsif a.subledger is null and (folder ~ 'non-current|fixed|intangible|property'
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
    elsif a.subledger is null and lower(a.name) ~ 'dividend' then cls := 'FINANCING'; role := 'DISTRIBUTION';
    elsif a.subledger is null and (lower(a.name) ~ 'loan|borrow|debenture|mortgage|\mlease|hire purchase' or folder ~ 'long-term|non-current') then
      cls := 'FINANCING'; role := 'BORROWING';
    else cls := 'OPERATING'; role := 'WORKING_CAPITAL';
    end if;
  end if;
end $$;


-- The system role says what the equity account is.
update account a
   set indirect_role = case s.role when 'RETAINED_EARNINGS' then 'RETAINED_EARNINGS' else 'OPENING_BALANCE' end
  from system_account s
 where s.account_id = a.id and a.account_type = 'EQUITY'
   and s.role in ('RETAINED_EARNINGS', 'OPENING_BALANCE_EQUITY')
   and not coalesce(a.cash_flow_confirmed, false)
   and a.indirect_role is distinct from case s.role when 'RETAINED_EARNINGS' then 'RETAINED_EARNINGS' else 'OPENING_BALANCE' end;

-- A balance-sheet account in operating with no role is working capital.
update account
   set indirect_role = 'WORKING_CAPITAL'
 where cash_flow_class = 'OPERATING' and indirect_role is null
   and account_type in ('ASSET', 'LIABILITY')
   and not coalesce(cash_flow_confirmed, false);

-- Accounts the new name rules are about take the new guess.
update account a
   set cash_flow_class = s.cls, indirect_role = s.role
  from (select x.id, (fn_suggest_cash_flow(x.id)).* from account x
         where not coalesce(x.cash_flow_confirmed, false)
           and ((x.account_type = 'ASSET' and lower(x.name) ~ 'investment|fixed deposit|term deposit')
             or (x.account_type = 'LIABILITY' and lower(x.name) ~ 'dividend|\mlease|hire purchase')
             or (x.account_type = 'EQUITY' and lower(x.name) ~ 'retained|profit and loss'))) s
 where s.id = a.id
   and (s.cls, s.role) is distinct from (a.cash_flow_class, a.indirect_role);
