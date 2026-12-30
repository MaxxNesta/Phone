-- Gift baskets: several goods made into one product, and taken apart again
-- (owner, 2026-12-31).
--
-- A basket is an ordinary counted item with its own item code and price, so it
-- is sold, sent, returned and counted like any other. What is new is how it
-- gets into stock:
--
--   BASKET_MADE   (GB) takes the goods and the packing off the shelf and puts
--                 the baskets on it, at what those goods cost.
--   BASKET_OPENED (GU) takes baskets off and puts their goods back, at the cost
--                 they left with. Broken goods and packing thrown away are
--                 charged to their reason's account.
--
--   Dr Inventory (baskets) / Cr Inventory (goods, packing), and the reverse.
--
-- Neither is a sale. The baskets of one making share its number as their batch,
-- so a basket sold, returned or moved still says which goods are inside it.

alter table document drop constraint if exists document_doc_type_check;
alter table document add constraint document_doc_type_check CHECK ((doc_type = ANY (ARRAY['PURCHASE_ORDER'::text, 'GOODS_RECEIPT'::text, 'PURCHASE_INVOICE'::text, 'PURCHASE_RETURN'::text, 'SUPPLIER_PAYMENT'::text, 'SALES_ORDER'::text, 'DELIVERY'::text, 'SALES_INVOICE'::text, 'SALES_RETURN'::text, 'CUSTOMER_RECEIPT'::text, 'CUSTOMER_REFUND'::text, 'SUPPLIER_REFUND'::text, 'STOCK_ADJUSTMENT'::text, 'STOCK_TRANSFER'::text, 'CASH_VOUCHER'::text, 'BANK_VOUCHER'::text, 'JOURNAL_VOUCHER'::text, 'CASH_TRANSFER'::text, 'OPENING_BALANCE'::text, 'CONSIGNMENT_RECEIPT'::text, 'CONSIGNMENT_SETTLEMENT'::text, 'ADVANCE_APPLICATION'::text, 'CREDIT_NOTE'::text, 'DEBIT_NOTE'::text, 'YEAR_END_CLOSE'::text, 'LANDED_COST'::text, 'FREE_GOODS'::text, 'BASKET_MADE'::text, 'BASKET_OPENED'::text])));

CREATE OR REPLACE FUNCTION public.fn_document_prefix(p_type text, p_direction text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
    select case
        when p_type = 'CASH_VOUCHER' and p_direction = 'OUT' then 'P'
        when p_type = 'CASH_VOUCHER'                         then 'R'
        when p_type = 'BANK_VOUCHER' and p_direction = 'OUT' then 'BP'
        when p_type = 'BANK_VOUCHER'                         then 'BR'

        when p_type = 'CUSTOMER_RECEIPT'    then 'CR'
        when p_type = 'CUSTOMER_REFUND'     then 'RF'
        when p_type = 'SUPPLIER_PAYMENT'    then 'CP'
        when p_type = 'SUPPLIER_REFUND'     then 'SRF'
        when p_type = 'JOURNAL_VOUCHER'     then 'J'
        when p_type = 'SALES_INVOICE'       then 'DS'
        when p_type = 'SALES_RETURN'        then 'SR'
        when p_type = 'PURCHASE_INVOICE'    then 'DP'
        when p_type = 'PURCHASE_RETURN'     then 'PR'
        when p_type = 'STOCK_TRANSFER'      then 'ST'
        when p_type = 'GOODS_RECEIPT'       then 'STR'
        when p_type = 'DELIVERY'            then 'SI'
        when p_type = 'STOCK_ADJUSTMENT'    then 'SAJ'
        when p_type = 'CREDIT_NOTE'         then 'CN'
        when p_type = 'DEBIT_NOTE'          then 'DN'

        when p_type = 'PURCHASE_ORDER'      then 'PO'
        when p_type = 'SALES_ORDER'         then 'SO'
        when p_type = 'CASH_TRANSFER'       then 'CT'
        when p_type = 'OPENING_BALANCE'     then 'OB'
        when p_type = 'CONSIGNMENT_RECEIPT' then 'CNR'
        when p_type = 'DELIVERY_TRIP'       then 'TRP'
        when p_type = 'BANK_STATEMENT'      then 'BST'
        when p_type = 'YEAR_END_CLOSE'      then 'YEC'
        when p_type = 'LANDED_COST'         then 'LC'
        when p_type = 'FREE_GOODS'          then 'FR'
        when p_type = 'BASKET_MADE'         then 'GB'
        when p_type = 'BASKET_OPENED'       then 'GU'

        -- Back, with the reason restated so the next rewrite of this
        -- function keeps it: a journal entry is not a journal voucher, and
        -- GEN is for a type nobody has named yet, not for the one thing
        -- every posting in the system creates.
        when p_type = 'JOURNAL'             then 'JE'
        else 'GEN'
    end;
$function$;

-- What goes in one basket. The basket is the item itself, so its id is the item's.
create table if not exists gift_basket (
  id          uuid primary key references item(id) on delete cascade,
  company_id  uuid not null references company(id),
  -- The last day it is meant to sell. Goods that expire too soon after it stay out.
  sell_until  date,
  updated_at  timestamptz not null default now()
);
create table if not exists gift_basket_line (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references company(id),
  basket_id   uuid not null references gift_basket(id) on delete cascade,
  item_id     uuid not null references item(id),
  -- In one basket, in uom_id.
  qty         numeric(18,4) not null check (qty > 0),
  uom_id      uuid not null references uom(id),
  -- The empty basket, wrap and ribbon: not named to the customer, and may be thrown away when it is opened.
  is_packing  boolean not null default false,
  line_no     smallint not null,
  unique (basket_id, item_id),
  check (item_id <> basket_id)
);
create index if not exists gift_basket_line_item on gift_basket_line (item_id);

drop trigger if exists trg_record_change on gift_basket;
create trigger trg_record_change after insert or update or delete on gift_basket
  for each row execute function fn_record_change('');

-- On a making, the recipe can change later: which of its own lines were packing.
alter table document_line add column if not exists is_packing boolean not null default false;
-- The list of what is inside, printed on this invoice.
alter table document add column if not exists print_contents boolean not null default false;

-- Packing thrown away when a basket is opened. Its account is changed on Stock adjustments, Setup, like the others.
create or replace function fn_seed_gift_baskets(p_company uuid) returns void
language plpgsql as $$
declare v_acc uuid := coalesce(fn_expense_account_named(p_company, 'Packing Materials', 6240, '62'),
                               (select account_id from system_account where company_id = p_company and role = 'INVENTORY_DAMAGE'));
begin
  if v_acc is null then return; end if;
  insert into foc_reason (company_id, code, name, applies_to, account_id)
  values (p_company, 'PACKING', 'Packing used up', 'STOCK', v_acc)
  on conflict (company_id, code) do nothing;
end $$;

select fn_seed_gift_baskets(id) from company;
