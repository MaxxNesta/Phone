-- Goods on the way (owner, 2026-12-29).
--
-- The shop's own truck carries the loss until the customer takes the goods, so
-- a sale is earned when they are received, not when the truck leaves:
--
--   truck leaves        Dr Goods on the Way to Customers   Cr Inventory
--   customer receives   Dr Billed Not Delivered            Cr Sales
--                       Dr Cost of Goods Sold              Cr Goods on the Way
--
-- Cash on delivery already waited for the handover (0233), but its goods sat
-- in Inventory while they were on the road. A transfer to another branch waits
-- the same way until the receiver counts it in.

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
  'WHT_RECEIVABLE', 'GOODS_TO_CUSTOMERS', 'GOODS_BETWEEN_BRANCHES']));

-- 1. Two kinds of bin: goods with a driver for a customer, and goods going to another branch.
alter table location add column if not exists transit_for text;
update location set transit_for = 'CUSTOMER' where is_transit and transit_for is null;
alter table location drop constraint if exists location_transit_for;
alter table location add constraint location_transit_for
    check (is_transit = (transit_for is not null) and (transit_for is null or transit_for in ('CUSTOMER', 'BRANCH')));
comment on column location.transit_for is
    'What a transit bin holds: goods out to a customer, or goods sent to another branch and not yet counted in (0300).';
drop index if exists location_one_transit_per_warehouse;
create unique index if not exists location_one_transit_each_way
    on location (company_id, parent_id, transit_for) where is_transit;

create or replace function fn_transit_bin(p_location uuid, p_for text)
returns uuid language plpgsql as $$
declare
    w record; t uuid; tail text := case p_for when 'BRANCH' then '-WAY' else '-OUT' end; code_ text; n int := 1;
begin
    select l.id, l.company_id, l.code, l.name, l.name_my, l.is_stock_location, l.is_transit, l.is_quarantine
      into w from location l where l.id = p_location;
    if w.id is null then raise exception 'No location %', p_location; end if;
    if w.is_transit then return w.id; end if;
    if not w.is_stock_location or w.is_quarantine then
        raise exception 'Goods on the way leave from a warehouse; % is not one.', w.name;
    end if;
    select id into t from location where company_id = w.company_id and parent_id = w.id and is_transit and transit_for = p_for;
    if t is not null then return t; end if;
    code_ := w.code || tail;
    while exists (select 1 from location where company_id = w.company_id and code = code_) loop
        n := n + 1;
        code_ := w.code || tail || n;
    end loop;
    insert into location (company_id, parent_id, code, name, name_my, is_stock_location, is_transit, transit_for)
    values (w.company_id, w.id, code_,
            w.name || case p_for when 'BRANCH' then ' / On the way to a branch' else ' / Out for delivery' end,
            case when w.name_my is not null then w.name_my || case p_for when 'BRANCH' then ' / ဆိုင်ခွဲသို့ လမ်းခရီးတွင်' else ' / ပို့ဆောင်ဆဲ' end end,
            true, true, p_for)
    on conflict (company_id, parent_id, transit_for) where is_transit do nothing
    returning id into t;
    if t is null then
        select id into t from location where company_id = w.company_id and parent_id = w.id and is_transit and transit_for = p_for;
    end if;
    return t;
end $$;

create or replace function fn_transit_location(p_location uuid)
returns uuid language sql as $$ select fn_transit_bin(p_location, 'CUSTOMER') $$;

-- 2. Only a delivery that hands over what an invoice (or a gift) sent may leave the customers' bin.
create or replace function fn_document_not_from_transit() returns trigger
language plpgsql as $$
begin
    if new.doc_type in ('SALES_ORDER', 'SALES_INVOICE', 'DELIVERY')
       and new.reverses_document_id is null
       and exists (select 1 from location where id = new.location_id and is_transit)
       and not (new.doc_type = 'DELIVERY'
                and exists (select 1 from location where id = new.location_id and transit_for = 'CUSTOMER')
                and exists (select 1 from document i where i.id = new.source_document_id and i.doc_type in ('SALES_INVOICE', 'FREE_GOODS'))) then
        raise exception 'Stock on the way is not for sale. Confirm it was received, or bring it back first.';
    end if;
    return new;
end $$;

create or replace function fn_stock_not_sold_from_transit() returns trigger
language plpgsql as $$
begin
    if new.qty < 0
       and exists (select 1 from location where id = new.location_id and is_transit)
       and exists (select 1 from document d
                    where d.id = new.document_id
                      and d.doc_type in ('SALES_INVOICE', 'DELIVERY')
                      and d.reverses_document_id is null
                      and not (d.doc_type = 'DELIVERY'
                               and exists (select 1 from location where id = new.location_id and transit_for = 'CUSTOMER')
                               and exists (select 1 from document i where i.id = d.source_document_id and i.doc_type in ('SALES_INVOICE', 'FREE_GOODS')))) then
        raise exception 'This stock is on the way and cannot be sold. Confirm it was received, or bring it back first.';
    end if;
    return new;
end $$;

-- 3. The accounts. 1320 Branch Stock Transfer has been in the chart unused; goods to customers is new.
create or replace function fn_seed_goods_on_the_way(p_company uuid) returns void
language plpgsql as $$
declare
    r record; v_like record; v_acc uuid; n int; code_ text;
begin
    select a.id, a.parent_id, a.cash_flow_class, a.indirect_role into v_like
      from account_determination d join account a on a.id = d.account_id
     where d.company_id = p_company and d.role = 'INVENTORY' order by (d.item_group_id is null) desc, a.code limit 1;
    if v_like.id is null then return; end if;
    for r in select * from (values
        ('GOODS_BETWEEN_BRANCHES', 1320, 'Branch Stock Transfer'),
        ('GOODS_TO_CUSTOMERS', 1330, 'Goods on the Way to Customers')) x(role, code, name)
    loop
        if exists (select 1 from system_account where company_id = p_company and role = r.role) then continue; end if;
        select a.id into v_acc from account a
         where a.company_id = p_company and a.is_postable and lower(a.name) = lower(r.name)
           and not exists (select 1 from journal_line jl where jl.account_id = a.id)
         order by a.code limit 1;
        if v_acc is null then
            n := r.code; code_ := n::text;
            while exists (select 1 from account where company_id = p_company and code = code_) loop
                n := n + 1; code_ := n::text;
            end loop;
            insert into account (company_id, code, name, account_type, is_postable, parent_id, cash_flow_class, indirect_role)
            values (p_company, code_, case r.role when 'GOODS_TO_CUSTOMERS' then r.name else 'Goods on the Way between Branches' end,
                    'ASSET', true, v_like.parent_id, v_like.cash_flow_class, v_like.indirect_role)
            returning id into v_acc;
        end if;
        update account set subledger = 'INVENTORY', cash_flow_class = v_like.cash_flow_class, indirect_role = v_like.indirect_role where id = v_acc;
        insert into system_account (company_id, role, account_id) values (p_company, r.role, v_acc);
    end loop;
end $$;
select fn_seed_goods_on_the_way(id) from company;

/* Where stock's value sits: Inventory on a shelf, Goods on the Way in a transit
   bin. A parcel sent before this migration was left in Inventory; its layer
   comes back out of Inventory, so nothing has to be moved by hand. */
create or replace function fn_stock_account(p_company uuid, p_item uuid, p_location uuid, p_lot uuid default null)
returns uuid language plpgsql stable as $$
declare v_for text; v_acc uuid;
begin
    select transit_for into v_for from location where id = p_location;
    if v_for is not null then
        select account_id into v_acc from system_account
         where company_id = p_company and role = case v_for when 'BRANCH' then 'GOODS_BETWEEN_BRANCHES' else 'GOODS_TO_CUSTOMERS' end;
        if v_acc is not null and (p_lot is null or not exists (
            select 1 from stock_lot l join stock_movement m on m.id = l.stock_movement_id
              join document d on d.id = m.document_id and d.doc_type in ('STOCK_TRANSFER', 'DELIVERY')
             where l.id = p_lot
               and not exists (select 1 from journal_line jl where jl.journal_entry_id = d.journal_entry_id and jl.account_id = v_acc))) then
            return v_acc;
        end if;
    end if;
    return fn_resolve_account_for_item(p_company, 'INVENTORY', p_item, null, p_location);
end $$;

-- 4. What happened on the road: part of a parcel was received and the rest is still out.
alter table dispatch_event drop constraint if exists dispatch_event_kind_check;
alter table dispatch_event add constraint dispatch_event_kind_check check (kind in
  ('NOT_HOME', 'REFUSED', 'RETURNED', 'HANDED_OVER', 'DELIVERED', 'LOST', 'SENT', 'PART_RECEIVED'));

-- 5. A transfer that waits for its receiver: the goods are in this bin until they are counted in at to_location_id.
alter table document add column if not exists transit_location_id uuid references location(id);
comment on column document.transit_location_id is
    'A stock transfer sent to another warehouse: its goods wait in this bin until the receiver confirms them (0300).';
create index if not exists document_transfer_on_the_way on document (company_id, doc_date desc, doc_no desc)
    where transit_location_id is not null;

-- 6. What has left the warehouse for an invoice or a gift, line by line: a
-- parcel out counts, one brought back or lost counts back, and handing it over
-- from the bin is not a second departure.
create or replace view v_goods_sent as
select d.company_id, d.source_document_id as invoice_id, d.id as document_id, d.created_at, gl.item_id, gl.source_line_id,
       case when fb.is_transit and d.doc_type = 'STOCK_TRANSFER' then -gl.base_qty else gl.base_qty end as qty
  from document d
  join document_line gl on gl.document_id = d.id
  left join location fb on fb.id = d.location_id
  left join location tb on tb.id = d.to_location_id
 where d.status = 'POSTED' and d.reverses_document_id is null and d.source_document_id is not null
   and ((d.doc_type = 'DELIVERY' and fb.is_transit is not true)
        or (d.doc_type = 'STOCK_TRANSFER' and 'CUSTOMER' in (fb.transit_for, tb.transit_for))
        -- Lost on the road: the adjustment's quantity is already a minus.
        or (d.doc_type = 'STOCK_ADJUSTMENT' and fb.transit_for = 'CUSTOMER'));

-- 7. Stock on the way is still stock: the ledger side of the check counts all three accounts.
create or replace view v_check_inventory_reconciliation as
with inventory_accounts as (
    select distinct company_id, account_id
      from account_determination
     where role = 'INVENTORY'
    union
    select company_id, account_id
      from system_account
     where role in ('GOODS_TO_CUSTOMERS', 'GOODS_BETWEEN_BRANCHES')
),
gl as (
    select jl.company_id, sum(jl.base_amount) as gl_balance
      from journal_line jl
      join inventory_accounts ia
        on ia.account_id = jl.account_id
       and ia.company_id = jl.company_id
     group by jl.company_id
),
stock as (
    select company_id, sum(total_cost) as stock_value
      from stock_movement
     group by company_id
)
select
    coalesce(gl.company_id, stock.company_id) as company_id,
    coalesce(gl.gl_balance, 0)    as gl_balance,
    coalesce(stock.stock_value, 0) as stock_value,
    coalesce(gl.gl_balance, 0) - coalesce(stock.stock_value, 0) as difference
  from gl
  full outer join stock on stock.company_id = gl.company_id
 where coalesce(gl.gl_balance, 0) <> coalesce(stock.stock_value, 0);

-- 8. A lost transfer is written off to Inventory Damage. 0225 and 0227 gave these two roles to the shops of their day;
-- the chart a new shop starts from never had them, so a shop opened since could not write anything off.
insert into system_account (company_id, role, account_id)
select s.company_id, r.role, coalesce((select a.id from account a where a.company_id = s.company_id and a.code = r.code and a.is_postable), s.account_id)
  from (values ('INVENTORY_DAMAGE', '5920', 'STOCK_ADJUSTMENT'), ('LANDED_COST_VARIANCE', '5940', 'PURCHASE_PRICE_VARIANCE')) r (role, code, fallback)
  join system_account s on s.role = r.fallback
 where not exists (select 1 from system_account x where x.company_id = s.company_id and x.role = r.role);
