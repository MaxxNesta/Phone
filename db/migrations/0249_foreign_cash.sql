-- Foreign cash held in its own currency (2026-12-02)
--
-- Yuan Cash was a kyat account with a Chinese name: nothing on it said how
-- many yuan were in the drawer, and the month-end revaluation, which restates
-- foreign cash, passed it by. It now holds yuan (CNY), and baht and dollar
-- cash sit beside it, for suppliers who are paid in their own money.
--
-- An account kept in a currency refuses lines in any other (0045), so Yuan
-- Cash is only switched where nothing has been posted to it yet; where kyat
-- lines already sit on it the switch is left for someone to look at.
--
-- Kyat goes in through Finance → Transfer (an exchange: the yuan in at what
-- they cost) and out through a supplier payment at the holding's average cost
-- (lib/posting.ts, postSettlement), so the account reaches ¥0 and 0 K together.

do $$
declare
    a record;
begin
    for a in
        select id, company_id from account where code = '1112' and currency is null
    loop
        if exists (select 1 from journal_line jl where jl.account_id = a.id) then
            raise notice 'Account 1112 of company % already has postings in kyat; left as it is', a.company_id;
        else
            update account set currency = 'CNY' where id = a.id;
        end if;
    end loop;
end $$;

insert into account (company_id, parent_id, code, name, account_type, is_postable,
                     is_cash_account, is_bank_account, currency)
select g.company_id, g.id, v.code, v.name, 'ASSET', true, true, false, v.cur
  from account g
  cross join (values ('1114', 'THB Cash', 'THB'), ('1115', 'USD Cash', 'USD')) as v(code, name, cur)
 where g.code = '11' and not g.is_postable
   and exists (select 1 from currency c where c.code = v.cur)
   and not exists (select 1 from account x where x.company_id = g.company_id and x.code = v.code);

-- What a bank or money changer keeps on an exchange is a bank charge, not part
-- of what the foreign money cost: a system role so the transfer can find it.
alter table system_account drop constraint if exists system_account_role_check;
alter table system_account add constraint system_account_role_check check (role = any (array[
  'GRIR_CLEARING', 'PURCHASE_PRICE_VARIANCE', 'PURCHASE_DISCOUNT_RECEIVED', 'SALES_DISCOUNT_ALLOWED',
  'STOCK_ADJUSTMENT', 'PROMOTION_EXPENSE', 'FX_GAIN', 'FX_LOSS', 'ROUNDING_DIFFERENCE',
  'OPENING_BALANCE_EQUITY', 'RETAINED_EARNINGS', 'DELIVERY_INCOME', 'CUSTOMER_ADVANCE',
  'SUPPLIER_ADVANCE', 'OUTPUT_TAX', 'INPUT_TAX', 'SHIPPED_NOT_INVOICED', 'LANDED_COST_CLEARING',
  'OTHER_PAYABLE', 'CARRIAGE_INWARD', 'BILLED_NOT_DELIVERED', 'TRADE_IN_CLEARING',
  'FX_UNREALISED_GAIN', 'FX_UNREALISED_LOSS', 'FX_REVALUATION_CASH', 'FX_REVALUATION_AP',
  'INVENTORY_DAMAGE', 'LANDED_COST_VARIANCE', 'COD_RECEIVABLE', 'CARRIAGE_OUTWARD',
  'CASH_WITH_DRIVERS', 'BANK_CHARGES']));

insert into system_account (company_id, role, account_id)
select a.company_id, 'BANK_CHARGES', a.id from account a
 where a.code = '6309' and a.is_postable
   and not exists (select 1 from system_account s where s.company_id = a.company_id and s.role = 'BANK_CHARGES');
