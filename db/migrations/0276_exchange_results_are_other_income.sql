-- 0276: exchange gains and losses are other income, and the cash part has its own account (2026-12-14).
--
-- 6340 Exchange Rate Gain/Loss and 6341 Unrealised Exchange Gain/Loss sat
-- under 63 Administrative, so an exchange gain read as a negative operating
-- expense and moved operating profit. They are not the cost of running the
-- shop: they move under a new 72 Exchange Gains and Losses in 7 Other Income,
-- below operating profit, as 7210 and 7220. A gain shows as income, a loss as
-- negative income.
--
-- The month-end restatement of foreign cash gets its own account, 7230
-- Unrealised Exchange Gain/Loss - Cash (role FX_UNREALISED_CASH): the cash
-- part is the effect of exchange rates on cash held (IAS 7.28, its own line
-- at the foot of the cash flow), the payables part (7220) stays in operating
-- with working capital. Only the standard accounts move, and only where the
-- chart has the 7 Other Income class and no 72 yet.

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
  'LOYALTY_POINTS_DEFERRED', 'CASH_OVER_SHORT', 'FX_UNREALISED_CASH']));

-- Companies whose chart is the standard one: 7 Other Income, 6340 and 6341
-- still where the chart put them, and nothing numbered 72 yet.
create temporary table fx_move on commit drop as
select c.company_id, c.id as class7
  from account c
 where c.code = '7' and c.account_type = 'REVENUE'
   and exists (select 1 from account a where a.company_id = c.company_id and a.code = '6340' and a.account_type = 'EXPENSE')
   and exists (select 1 from account a where a.company_id = c.company_id and a.code = '6341' and a.account_type = 'EXPENSE')
   and not exists (select 1 from account a where a.company_id = c.company_id and a.code in ('72', '7210', '7220', '7230'));

insert into account (company_id, parent_id, code, name, account_type, is_postable)
select company_id, class7, '72', 'Exchange Gains and Losses', 'REVENUE', false from fx_move;

update account a
   set code = case a.code when '6340' then '7210' else '7220' end,
       name = case a.code when '6340' then a.name else 'Unrealised Exchange Gain/Loss - Payables' end,
       account_type = 'REVENUE',
       parent_id = h.id
  from fx_move m
  join account h on h.company_id = m.company_id and h.code = '72'
 where a.company_id = m.company_id and a.code in ('6340', '6341');

insert into account (company_id, parent_id, code, name, account_type, is_postable)
select m.company_id, h.id, '7230', 'Unrealised Exchange Gain/Loss - Cash', 'REVENUE', true
  from fx_move m join account h on h.company_id = m.company_id and h.code = '72';

insert into system_account (company_id, role, account_id)
select m.company_id, 'FX_UNREALISED_CASH', a.id
  from fx_move m join account a on a.company_id = m.company_id and a.code = '7230'
 where not exists (select 1 from system_account s where s.company_id = m.company_id and s.role = 'FX_UNREALISED_CASH');
