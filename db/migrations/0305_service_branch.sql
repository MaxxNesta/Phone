-- Repairs at a Service branch of its own (owner, 2026-12-31).
--
-- Service buys its parts from the Phone shop only, at the price an outside
-- customer pays there, and adds its own extra and its fee. It is one company,
-- so a part going from Phone to Service is no sale: it moves at cost, and the
-- sale counts once, when the customer pays. Phone's price is kept beside each
-- part, so what Phone earned and what Service earned can both be said.
--
-- Which branches take phones in, and where their parts come from, is the
-- shop's choice in company.features (lib/features.ts repairsHere).

-- Who repaired the phone. A name, not a user: a technician need not sign in.
alter table repair_ticket add column if not exists technician text;

-- Kept for this phone at another warehouse until it is billed. Null: on the counter's own shelf.
alter table repair_line add column if not exists from_location_id uuid references location(id);
-- What an outside customer paid for one there, the day the part was put on the repair.
alter table repair_line add column if not exists phone_price numeric(18,4) check (phone_price >= 0);

-- As 0304, at the warehouse where the part really is.
create or replace view v_repair_part_held as
select t.company_id, t.id as ticket_id, t.ticket_no, coalesce(l.from_location_id, t.location_id) as location_id, l.item_id, sum(l.qty) as qty
  from repair_ticket t
  join repair_line l on l.ticket_id = t.id
  join item i on i.id = l.item_id and i.is_stocked
 where t.collected_at is null and not t.not_repaired
   and not exists (select 1 from document d where d.repair_id = t.id and d.doc_type = 'SALES_INVOICE'
                      and d.status = 'POSTED' and d.reverses_document_id is null)
 group by t.company_id, t.id, t.ticket_no, coalesce(l.from_location_id, t.location_id), l.item_id;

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
        -- A repair's sales invoice, on the service counter's own numbers (0305).
        when p_type = 'REPAIR_INVOICE'      then 'SV'

        -- Back, with the reason restated so the next rewrite of this
        -- function keeps it: a journal entry is not a journal voucher, and
        -- GEN is for a type nobody has named yet, not for the one thing
        -- every posting in the system creates.
        when p_type = 'JOURNAL'             then 'JE'
        else 'GEN'
    end;
$function$;
