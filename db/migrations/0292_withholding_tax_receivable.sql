-- Withholding tax kept back by a customer (owner, 2026-12-22).
--
-- A government office, state enterprise or large company may pay 98,000 on
-- a 100,000 invoice and keep 2,000 to pay the IRD on the shop's behalf. The
-- invoice is settled in full; the 2,000 is tax already paid in advance, set
-- against income tax later with the customer's certificate:
--
--   Dr Cash / Bank                     98,000
--   Dr Withholding Tax Receivable       2,000   (names the customer)
--   Cr Accounts Receivable            100,000
--
-- A new account and role beside Input Commercial Tax, not Prepaid Tax (1540),
-- which holds advance income tax paid at customs.

alter table system_account drop constraint if exists system_account_role_check;
alter table system_account add constraint system_account_role_check check (role = any (array[
  'GRIR_CLEARING', 'PURCHASE_PRICE_VARIANCE', 'PURCHASE_DISCOUNT_RECEIVED', 'SALES_DISCOUNT_ALLOWED',
  'STOCK_ADJUSTMENT', 'PROMOTION_EXPENSE', 'FX_GAIN', 'FX_LOSS', 'ROUNDING_DIFFERENCE',
  'OPENING_BALANCE_EQUITY', 'RETAINED_EARNINGS', 'DELIVERY_INCOME', 'CUSTOMER_ADVANCE',
  'SUPPLIER_ADVANCE', 'OUTPUT_TAX', 'INPUT_TAX', 'SHIPPED_NOT_INVOICED', 'LANDED_COST_CLEARING',
  'OTHER_PAYABLE', 'CARRIAGE_INWARD', 'BILLED_NOT_DELIVERED', 'TRADE_IN_CLEARING',
  'FX_UNREALISED_GAIN', 'FX_UNREALISED_LOSS', 'FX_REVALUATION_CASH', 'FX_REVALUATION_AP',
  'INVENTORY_DAMAGE', 'LANDED_COST_VARIANCE', 'COD_RECEIVABLE', 'CARRIAGE_OUTWARD',
  'CASH_WITH_DRIVERS', 'BANK_CHARGES',
  'GIFT_CARDS_OUTSTANDING', 'GIFT_CARD_BREAKAGE', 'LOYALTY_POINTS_OUTSTANDING',
  'LOYALTY_POINTS_DEFERRED', 'CASH_OVER_SHORT', 'FX_UNREALISED_CASH',
  'HUNDI_ADVANCE', 'HUNDI_PAYABLE', 'NON_TRADE_RECEIVABLE', 'NON_TRADE_PAYABLE',
  'WHT_RECEIVABLE']));

-- Under 14 Clearing and Tax: an unused account of that name is taken as it
-- is; otherwise one is made at 1460, or the next free code under the parent.
create or replace function fn_seed_wht_account(p_company uuid) returns void
language plpgsql as $$
declare
  v_parent record; v_acc uuid; v_code text := '1460'; n int := 0;
begin
  if exists (select 1 from system_account where company_id = p_company and role = 'WHT_RECEIVABLE') then return; end if;
  select id, cash_flow_class, indirect_role into v_parent from account where company_id = p_company and code = '14';
  if v_parent.id is null then return; end if;
  select a.id into v_acc from account a
   where a.company_id = p_company and a.is_postable and lower(a.name) = 'withholding tax receivable'
     and not exists (select 1 from journal_line jl where jl.account_id = a.id)
   order by a.code limit 1;
  if v_acc is null then
    while exists (select 1 from account where company_id = p_company and code = v_code) and n < 39 loop
      n := n + 1; v_code := (1460 + n)::text;
    end loop;
    if exists (select 1 from account where company_id = p_company and code = v_code) then return; end if;
    insert into account (company_id, code, name, account_type, is_postable, parent_id, cash_flow_class, indirect_role)
    values (p_company, v_code, 'Withholding Tax Receivable', 'ASSET', true, v_parent.id, v_parent.cash_flow_class, v_parent.indirect_role)
    returning id into v_acc;
  end if;
  insert into system_account (company_id, role, account_id) values (p_company, 'WHT_RECEIVABLE', v_acc);
end $$;

select fn_seed_wht_account(id) from company;
