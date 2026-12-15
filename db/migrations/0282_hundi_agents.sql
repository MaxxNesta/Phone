-- Hundi agents hold kyat for the shop until they pay its suppliers.
--
-- Hundi is the informal money transfer most Myanmar importers pay suppliers
-- through: kyat handed to an agent, who pays the supplier. Until the agent
-- confirms, the money is the shop's, held by the agent (an asset); when an
-- agent pays before being given the money, the shop owes the agent.
--
--   handed over       Dr Hundi Advance (agent)      Cr Cash / Bank
--                     (what the shop already owed that agent is cleared first:
--                      Dr Hundi Payable (agent) up to it)
--   agent paid a bill Dr Accounts Payable (supplier) Cr Hundi Advance (agent)
--                     (more than the agent holds: the rest Cr Hundi Payable)
--   money came back   Dr Cash / Bank                Cr Hundi Advance (agent)
--
-- Two accounts, not one per agent: every line on them names its agent, and
-- what an agent holds or is owed is the balance under its name — the COD
-- courier pattern (0232). Kept apart so the balance sheet never nets what one
-- agent holds against what another is owed.

alter table business_partner add column if not exists is_hundi boolean not null default false;
alter table business_partner drop constraint if exists business_partner_check;
alter table business_partner add constraint business_partner_check
  check (is_customer or is_supplier or is_courier or is_hundi);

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
  'HUNDI_ADVANCE', 'HUNDI_PAYABLE']));

-- 1570 under 15 Advances and Prepayments, 2170 under 21 Trade and Other
-- Payables, on every chart that has the parent and the code free. They move
-- cash the way their parent does (trade, so operating).
insert into account (company_id, code, name, account_type, is_postable, parent_id, cash_flow_class, indirect_role)
select p.company_id, x.code, x.name, x.type::account_type, true, p.id, p.cash_flow_class, p.indirect_role
  from (values ('15', '1570', 'Hundi Advance', 'ASSET'),
               ('21', '2170', 'Hundi Payable', 'LIABILITY')) x(parent, code, name, type)
  join account p on p.code = x.parent
 where not exists (select 1 from account a where a.company_id = p.company_id and a.code = x.code);

-- Mapped by name as well as code: a chart that already used 1570 or 2170 for
-- something else is left alone, and the hundi screens say no account is set.
insert into system_account (company_id, role, account_id)
select a.company_id, r.role, a.id
  from (values ('HUNDI_ADVANCE', '1570', 'Hundi Advance'),
               ('HUNDI_PAYABLE', '2170', 'Hundi Payable')) r(role, code, name)
  join account a on a.code = r.code and a.name = r.name and a.is_postable
 where not exists (select 1 from system_account s where s.company_id = a.company_id and s.role = r.role);
