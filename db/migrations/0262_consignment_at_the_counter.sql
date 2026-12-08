-- Consigned goods sold at the counter (2026-12-08, owner).
--
-- Until now consigned stock left only through a delivery and its invoice (the
-- trading flow); the till and the retail invoice refused it. A phone and
-- accessories shop sells everything at the counter, so the retail sale now
-- draws a consignor's units itself and settles with them in the same
-- posting, through the same settlement as before (a bill to the consignor at
-- the agreed price, booked gross: the sale is revenue, their share is cost).
--
-- Which units a sale takes when the shop holds its own and a consignor's of
-- the same product: the shop's rule, a consignor's agreement may say
-- otherwise, and the cashier may switch a line with a reason.

alter table company add column if not exists consignment_sell_first text not null default 'CONSIGNOR'
  check (consignment_sell_first in ('CONSIGNOR', 'OWN'));
comment on column company.consignment_sell_first is
  'When a product is both the shop''s and a consignor''s: whose units a sale takes first (0262).';

alter table consignment_agreement add column if not exists sell_first text
  check (sell_first is null or sell_first in ('CONSIGNOR', 'OWN'));
comment on column consignment_agreement.sell_first is
  'This consignor''s exception to company.consignment_sell_first; null follows the shop (0262).';

-- Why a cashier took the other owner's units than the rule said.
alter table document_line add column if not exists source_reason text;
