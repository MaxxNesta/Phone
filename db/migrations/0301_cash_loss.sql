-- Cash stolen or lost (owner, 2026-12-30).
--
-- Cash taken from a driver, a courier or the shop, that the company bears, is
-- an expense of its own: Cash Excess/ Deficit stays for small counting gaps.
--
--   Dr Cash Loss   Cr Cash with Drivers / COD Receivable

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
  'WHT_RECEIVABLE', 'GOODS_TO_CUSTOMERS', 'GOODS_BETWEEN_BRANCHES', 'CASH_LOSS']));

insert into account (company_id, code, name, account_type, is_postable, parent_id, cash_flow_class)
select a.company_id, '6324', 'Cash Loss', 'EXPENSE', true, a.parent_id, a.cash_flow_class
  from system_account s join account a on a.id = s.account_id
 where s.role = 'CASH_OVER_SHORT'
   and not exists (select 1 from account x where x.company_id = a.company_id and (x.code = '6324' or lower(x.name) = 'cash loss'));

-- A shop that already has an expense account by that name uses it.
insert into system_account (company_id, role, account_id)
select distinct on (a.company_id) a.company_id, 'CASH_LOSS', a.id
  from account a
 where lower(a.name) = 'cash loss' and a.is_postable and a.is_active and a.account_type = 'EXPENSE'
   and not exists (select 1 from system_account s where s.company_id = a.company_id and s.role = 'CASH_LOSS')
 order by a.company_id, a.code;

-- A voided collection or hand-in left its driver off the reversal, so the
-- money never came back under the driver's name.
update document r set driver_id = o.driver_id
  from document o
 where o.id = r.reverses_document_id and o.driver_id is not null and r.driver_id is null;
