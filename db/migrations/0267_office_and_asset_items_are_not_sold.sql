-- Office and fixed-asset items are bought, never sold (2026-12-10).
--
-- 0264-0266 made non-stock items for office things (OFC) and asset purchases
-- (FXA). Non-stock is what a service is too, so the till and the sales forms
-- offered them beside the Error Fee. A category can now be purchase only:
-- its items are left out of selling, and a sales document refuses them here,
-- whatever path the line came by. A sub-category inherits it when made.

alter table item_group add column if not exists purchase_only boolean not null default false;
comment on column item_group.purchase_only is
    'Its items are bought, never sold: hidden from the till and sales forms, refused on sales documents (0267).';

update item_group set purchase_only = true
 where code in ('OFC', 'OFC-ST', 'FXA') or code like 'FXA-%';

-- Runs before trg_set_group_code (triggers fire by name), so a root is known
-- by its segment: the seed functions make OFC and FXA.
create or replace function fn_item_group_inherit_purchase_only() returns trigger
language plpgsql as $$
begin
    if new.parent_id is null then
        if new.segment in ('OFC', 'FXA') then new.purchase_only := true; end if;
    elsif not new.purchase_only then
        new.purchase_only := coalesce((select purchase_only from item_group where id = new.parent_id), false);
    end if;
    return new;
end;
$$;

drop trigger if exists trg_item_group_inherit_purchase_only on item_group;
create trigger trg_item_group_inherit_purchase_only
    before insert on item_group
    for each row execute function fn_item_group_inherit_purchase_only();

create or replace function fn_sale_line_not_purchase_only() returns trigger
language plpgsql as $$
declare
    v_type text;
    v_item text;
begin
    select doc_type into v_type from document where id = new.document_id;
    if v_type in ('SALES_ORDER', 'DELIVERY', 'SALES_INVOICE', 'SALES_RETURN') then
        select i.code || ' (' || i.name || ')' into v_item
          from item i join item_group g on g.id = i.item_group_id
         where i.id = new.item_id and g.purchase_only;
        if v_item is not null then
            raise exception '% is bought for the business, not sold; it cannot go on a sale', v_item;
        end if;
    end if;
    return new;
end;
$$;

drop trigger if exists trg_sale_line_not_purchase_only on document_line;
create trigger trg_sale_line_not_purchase_only
    before insert on document_line
    for each row when (new.item_id is not null)
    execute function fn_sale_line_not_purchase_only();
