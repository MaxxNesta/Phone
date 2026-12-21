-- Other receivables and payables, kept per person (owner, 2026-12-21).
--
-- Money owed either way outside buying and selling: a loan to someone, a
-- deposit paid, money a person paid on the shop's behalf. Two accounts, not
-- one per person: every line on them names a partner marked Non-trade, and
-- what a person owes or is owed is the balance under their name (the hundi
-- pattern, 0282).
--
--   money paid to them      Dr Other Payables (clears what we owe first)
--                           Dr Other Receivables (the rest)   Cr Cash / Bank
--   money received          Dr Cash / Bank
--                           Cr Other Receivables (clears what they owe first)
--                           Cr Other Payables (the rest)
--   owed, no money moving   the same two accounts against an income or
--                           expense (or other) account
--
-- Payable (Other) (role OTHER_PAYABLE, 2130) is not touched: couriers and
-- landed costs keep it to themselves. These are new accounts and new roles.

alter table business_partner add column if not exists is_non_trade boolean not null default false;
alter table business_partner drop constraint if exists business_partner_check;
alter table business_partner add constraint business_partner_check
  check (is_customer or is_supplier or is_courier or is_hundi or is_non_trade);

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
  'HUNDI_ADVANCE', 'HUNDI_PAYABLE', 'NON_TRADE_RECEIVABLE', 'NON_TRADE_PAYABLE']));

-- For each company with the parent heading (12 Receivables, 21 Trade and
-- Other Payables): an account of that name nothing has posted to yet is taken
-- as it is (some charts already added "Other Receivables"); otherwise one is
-- made at the preferred code, or the next free code under the parent. An
-- account that already holds entries is never taken over, since they name no
-- person.
create or replace function fn_seed_non_trade_accounts(p_company uuid) returns void
language plpgsql as $$
declare
  r record; v_parent record; v_acc uuid; v_code text; n int;
begin
  for r in select * from (values ('NON_TRADE_RECEIVABLE', '12', '1240', 'Other Receivables', 'ASSET'),
                                 ('NON_TRADE_PAYABLE',   '21', '2180', 'Other Payables',    'LIABILITY')) x(role, parent, code, name, type)
  loop
    continue when exists (select 1 from system_account where company_id = p_company and role = r.role);
    select id, cash_flow_class, indirect_role into v_parent from account where company_id = p_company and code = r.parent;
    continue when v_parent.id is null;
    select a.id into v_acc from account a
     where a.company_id = p_company and a.is_postable and lower(a.name) = lower(r.name)
       and not exists (select 1 from journal_line jl where jl.account_id = a.id)
     order by a.code limit 1;
    if v_acc is null then
      v_code := r.code; n := 0;
      while exists (select 1 from account where company_id = p_company and code = v_code) and n < 59 loop
        n := n + 1; v_code := (r.code::int + n)::text;
      end loop;
      continue when exists (select 1 from account where company_id = p_company and code = v_code);
      insert into account (company_id, code, name, account_type, is_postable, parent_id, cash_flow_class, indirect_role)
      values (p_company, v_code, r.name, r.type::account_type, true, v_parent.id, v_parent.cash_flow_class, v_parent.indirect_role)
      returning id into v_acc;
    end if;
    insert into system_account (company_id, role, account_id) values (p_company, r.role, v_acc);
  end loop;
end $$;

select fn_seed_non_trade_accounts(id) from company;
