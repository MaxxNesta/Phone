-- Goods given free, and goods taken out for the shop itself (owner, 2026-12-28).
--
-- Free goods with no sale behind them are not a sale, so no sales invoice
-- records them. FREE_GOODS (prefix FR) says who gets them and why, and holds
-- them in stock while they wait for a driver; it posts nothing itself. The
-- delivery raised from it takes the stock and the cost on the day they leave:
--
--   Dr the reason's own account / Cr Inventory, at stock cost.
--
-- Goods the shop uses itself, gives its staff, hands over as a donation or
-- finds broken are a stock adjustment that now names its reason the same way.

alter table document drop constraint if exists document_doc_type_check;
alter table document add constraint document_doc_type_check CHECK ((doc_type = ANY (ARRAY['PURCHASE_ORDER'::text, 'GOODS_RECEIPT'::text, 'PURCHASE_INVOICE'::text, 'PURCHASE_RETURN'::text, 'SUPPLIER_PAYMENT'::text, 'SALES_ORDER'::text, 'DELIVERY'::text, 'SALES_INVOICE'::text, 'SALES_RETURN'::text, 'CUSTOMER_RECEIPT'::text, 'CUSTOMER_REFUND'::text, 'SUPPLIER_REFUND'::text, 'STOCK_ADJUSTMENT'::text, 'STOCK_TRANSFER'::text, 'CASH_VOUCHER'::text, 'BANK_VOUCHER'::text, 'JOURNAL_VOUCHER'::text, 'CASH_TRANSFER'::text, 'OPENING_BALANCE'::text, 'CONSIGNMENT_RECEIPT'::text, 'CONSIGNMENT_SETTLEMENT'::text, 'ADVANCE_APPLICATION'::text, 'CREDIT_NOTE'::text, 'DEBIT_NOTE'::text, 'YEAR_END_CLOSE'::text, 'LANDED_COST'::text, 'FREE_GOODS'::text])));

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

        -- Back, with the reason restated so the next rewrite of this
        -- function keeps it: a journal entry is not a journal voucher, and
        -- GEN is for a type nobody has named yet, not for the one thing
        -- every posting in the system creates.
        when p_type = 'JOURNAL'             then 'JE'
        else 'GEN'
    end;
$function$;

alter table document add column if not exists foc_reason_id uuid references foc_reason (id);
-- Who took them, where that is not a customer: an event, a monastery, a department.
alter table document add column if not exists recipient text;
-- Where the driver takes them, when it is not the customer's own address.
alter table document add column if not exists ship_to text;

-- STOCK: goods that leave with no sale. Never offered on a sale or a bill.
alter table foc_reason drop constraint if exists foc_reason_applies_to_check;
alter table foc_reason add constraint foc_reason_applies_to_check check (applies_to in ('SALE', 'PURCHASE', 'STOCK'));

-- An expense account by its name wherever the shop keeps it, else made at the
-- code asked for, or the next free one in its section.
create or replace function fn_expense_account_named(p_company uuid, p_name text, p_code int, p_section text) returns uuid
language plpgsql as $$
declare v_id uuid; v_parent record; v_code int := p_code;
begin
  select id into v_id from account
   where company_id = p_company and is_postable and account_type = 'EXPENSE' and lower(name) = lower(p_name) order by code limit 1;
  if v_id is not null then return v_id; end if;
  select id, cash_flow_class, indirect_role into v_parent from account where company_id = p_company and code = p_section and not is_postable;
  if v_parent.id is null then return null; end if;
  while exists (select 1 from account where company_id = p_company and code = v_code::text) loop
    v_code := v_code + 1;
    if left(v_code::text, 2) <> p_section then return null; end if;
  end loop;
  insert into account (company_id, code, name, account_type, is_postable, parent_id, cash_flow_class, indirect_role)
  values (p_company, v_code::text, p_name, 'EXPENSE', true, v_parent.id, v_parent.cash_flow_class, v_parent.indirect_role)
  returning id into v_id;
  return v_id;
end $$;

create or replace function fn_seed_free_goods(p_company uuid) returns void
language plpgsql as $$
declare v_other uuid := (select account_id from system_account where company_id = p_company and role = 'PROMOTION_EXPENSE');
begin
  -- No such section in this shop's chart, and nothing to fall back on: nothing to set up yet.
  if v_other is null then return; end if;
  insert into foc_reason (company_id, code, name, applies_to, account_id)
  select p_company, r.code, r.name, r.applies_to, coalesce(r.account_id, v_other)
    from (values
      ('SAMPLE',    'Customer sample',            'SALE',  fn_expense_account_named(p_company, 'Sample', 6210, '62')),
      ('PROMOTION', 'Promotional giveaway',       'SALE',  v_other),
      ('REWARD',    'Reward for earlier buying',  'SALE',  (select account_id from account_determination where company_id = p_company and role = 'COGS'
                                                              and item_group_id is null and partner_id is null and location_id is null limit 1)),
      -- Goods a supplier sends free, on a bill or a receipt (0169 gave it only to charts holding 51202).
      ('SUPPLIER',  'Free from supplier',         'PURCHASE', coalesce((select id from account where company_id = p_company and is_postable and lower(name) = 'foc received' order by code limit 1),
                                                              (select account_id from system_account where company_id = p_company and role = 'PURCHASE_DISCOUNT_RECEIVED'))),
      ('EVENT',     'Festival or public event',   'STOCK', fn_expense_account_named(p_company, 'Advertising and Events', 6250, '62')),
      ('DONATION',  'Donation',                   'STOCK', fn_expense_account_named(p_company, 'Donations', 6332, '63')),
      ('STAFF',     'Staff gift or benefit',      'STOCK', fn_expense_account_named(p_company, 'Staff Welfare', 6319, '63')),
      ('OFFICE',    'Office use',                 'STOCK', fn_expense_account_named(p_company, 'Office Use', 6331, '63')),
      ('DAMAGED',   'Damaged or expired',         'STOCK', (select account_id from system_account where company_id = p_company and role = 'INVENTORY_DAMAGE'))
    ) r (code, name, applies_to, account_id)
  on conflict (company_id, code) do nothing;
  -- Never a reason to give a customer something: no longer offered on an invoice, a delivery or at the counter.
  update foc_reason set applies_to = 'STOCK' where company_id = p_company and code in ('OFFICE', 'DAMAGED') and applies_to = 'SALE';
end $$;

select fn_seed_free_goods(id) from company;

-- Free goods are nobody's credit: their delivery is not waiting for an invoice.
create or replace view v_unbilled_delivery as
SELECT d.id AS document_id,
    d.company_id,
    d.partner_id,
    sum(
        CASE
            WHEN src.unit_price IS NOT NULL AND src.unit_price > 0::numeric THEN l.base_qty * src.unit_price / COALESCE(NULLIF(src.conversion_factor, 0::numeric), 1::numeric)
            ELSE l.net_amount
        END) AS value
   FROM document d
     JOIN document_line l ON l.document_id = d.id
     LEFT JOIN document_line src ON src.id = l.source_line_id
  WHERE d.doc_type = 'DELIVERY'::text AND d.status = 'POSTED'::text AND NOT (EXISTS ( SELECT 1
           FROM document si
          WHERE si.doc_type = 'SALES_INVOICE'::text AND si.status = 'POSTED'::text AND (si.source_document_id = d.id OR d.source_document_id = si.id)))
     AND NOT (EXISTS ( SELECT 1 FROM document fg WHERE fg.id = d.source_document_id AND fg.doc_type = 'FREE_GOODS'::text))
  GROUP BY d.id, d.company_id, d.partner_id;

-- The deliveries list asks, for each delivery, which parcel it handed over.
create index if not exists dispatch_event_document on dispatch_event (document_id) where document_id is not null;

-- The same view as 0224, reading only what answers an order.
create or replace view v_order_outstanding as
with ord as (
    select o.company_id,
           o.id        as order_id,
           o.doc_type,
           o.due_date,
           ol.id       as order_line_id,
           ol.item_id,
           ol.base_qty as ordered
      from document o
      join document_line ol on ol.document_id = o.id
     where o.doc_type in ('PURCHASE_ORDER', 'SALES_ORDER')
       and o.status = 'POSTED'
),
-- Every fulfilment of every order line, each line appearing once.
done as (
    -- Linked: authoritative, because it can be partial.
    select fn_current_document(ol.document_id) as order_id,
           ol.item_id,
           fl.fulfilment_line_id,
           fl.qty
      from fulfilment_link fl
      join document_line ol on ol.id = fl.order_line_id
      join document_line dl on dl.id = fl.fulfilment_line_id
      join document dd on dd.id = dl.document_id
     where dd.status = 'POSTED'

    union all

    -- Named on the line, and only where no link already speaks for it.
    select fn_current_document(coalesce(ol.document_id, dd.source_document_id)) as order_id,
           dl.item_id,
           dl.id,
           dl.base_qty
      from document_line dl
      join document dd on dd.id = dl.document_id
      left join document_line ol on ol.id = dl.source_line_id
      -- What it answers has to be an order. Most deliveries answer an invoice,
      -- and looking up the standing version of each of those is what made the
      -- order lists slower with every year of sales (0299).
      join document so on so.id = coalesce(ol.document_id, dd.source_document_id)
                      and so.doc_type in ('PURCHASE_ORDER', 'SALES_ORDER')
     where dd.doc_type in ('GOODS_RECEIPT', 'DELIVERY')
       and dd.status = 'POSTED'
       and not exists (
             select 1 from fulfilment_link fl2
              where fl2.fulfilment_line_id = dl.id
                and fl2.order_line_id is not distinct from dl.source_line_id)

    union all

    -- A unit sent back for replacement (0220, 0224): the order expects it
    -- again — refused at the door or found faulty later, the return line
    -- says so. It names the receipt line the unit came in on, which answered
    -- an order line by name or by link. A credit is not here.
    select fn_current_document(ol.document_id) as order_id,
           rl.item_id,
           retl.id,
           -retl.base_qty
      from document_line retl
      join document rd on rd.id = retl.document_id
      join document_line rl on rl.id = retl.source_line_id
      join document_line ol on ol.id = coalesce(
             (select fl3.order_line_id from fulfilment_link fl3
               where fl3.fulfilment_line_id = rl.id limit 1),
             rl.source_line_id)
      join document o on o.id = ol.document_id
     where rd.doc_type = 'PURCHASE_RETURN'
       and rd.status = 'POSTED'
       and rd.reverses_document_id is null
       and retl.for_replacement
       and o.doc_type = 'PURCHASE_ORDER'
),
fulfilled as (
    select order_id, item_id, sum(qty) as qty
      from done
     group by order_id, item_id
),
closed as (
    select distinct on (c.order_id) c.order_id, c.is_open
      from (
        select fn_current_document(oc.document_id) as order_id,
               oc.is_open, oc.closed_at
          from order_closure oc
      ) c
     order by c.order_id, c.closed_at desc
)
select ord.order_id,
       ord.company_id,
       ord.doc_type,
       ord.due_date,
       ord.item_id,
       sum(ord.ordered) as ordered,
       least(sum(ord.ordered), coalesce(max(fulfilled.qty), 0)) as fulfilled,
       case
         when coalesce(bool_and(coalesce(closed.is_open, true)), true)
           then greatest(sum(ord.ordered) - coalesce(max(fulfilled.qty), 0), 0)
         else 0
       end as outstanding,
       bool_or(coalesce(closed.order_id is not null and not closed.is_open, false)) as is_closed
  from ord
  left join fulfilled on fulfilled.order_id = ord.order_id
                     and fulfilled.item_id = ord.item_id
  left join closed on closed.order_id = ord.order_id
 group by ord.order_id, ord.company_id, ord.doc_type, ord.due_date, ord.item_id;
