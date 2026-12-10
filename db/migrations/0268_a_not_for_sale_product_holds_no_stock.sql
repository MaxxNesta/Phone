-- A not-for-sale product holds no stock (2026-12-10).
--
-- A category marked Not for sale (item_group.purchase_only, 0267; now a switch
-- on the category) holds things bought for the business: office supplies,
-- fixed-asset purchases. Its products are never stocked, whatever the form
-- or an import sent, so nobody has to remember to untick Stocked.
--
-- A stocked product that already moved stock cannot be filed there: turning
-- it non-stock would strand what it has on hand. Move or count it out first.

create or replace function fn_item_not_for_sale_not_stocked() returns trigger
language plpgsql as $$
begin
    if new.is_stocked and exists (select 1 from item_group g
                                   where g.id = new.item_group_id and g.purchase_only) then
        if tg_op = 'UPDATE' and old.is_stocked
           and exists (select 1 from stock_movement s where s.item_id = new.id) then
            raise exception '% has stock history and cannot go into a not-for-sale category', new.code;
        end if;
        new.is_stocked := false;
    end if;
    return new;
end;
$$;

drop trigger if exists trg_item_not_for_sale_not_stocked on item;
create trigger trg_item_not_for_sale_not_stocked
    before insert or update of item_group_id, is_stocked on item
    for each row execute function fn_item_not_for_sale_not_stocked();
