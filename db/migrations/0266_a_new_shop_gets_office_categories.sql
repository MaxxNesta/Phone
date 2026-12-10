-- A new shop gets the office categories too (2026-12-10).
--
-- 0264 made "Office & expenses" (→ 6331) and "Printing & Stationery" (→ 6313)
-- for the companies that existed then. A shop set up later had none. The same
-- work as a function, called by lib/setup.ts beside fn_fa_seed_categories
-- (whose categories get their FXA purchase items from the 0265 trigger).
-- Idempotent; skipped where the chart lacks 6331 / 6313.

create or replace function fn_seed_office_expenses(p_company uuid)
returns void language plpgsql as $$
declare
    v_office uuid;
    v_stat   uuid;
    v_uom    uuid;
    v_acc    uuid;
begin
    select id into v_acc from account where company_id = p_company and code = '6331';
    if v_acc is null then return; end if;

    select id into v_office from item_group where company_id = p_company and code = 'OFC';
    if v_office is null then
        insert into item_group (company_id, segment, name, name_my)
        values (p_company, 'OFC', 'Office & expenses', 'ရုံးသုံး') returning id into v_office;
    end if;
    if not exists (select 1 from account_determination
                    where company_id = p_company and role = 'COGS' and item_group_id = v_office) then
        insert into account_determination (company_id, role, item_group_id, account_id)
        values (p_company, 'COGS', v_office, v_acc);
    end if;

    select id into v_acc from account where company_id = p_company and code = '6313';
    if v_acc is not null then
        select id into v_stat from item_group where company_id = p_company and code = 'OFC-ST';
        if v_stat is null then
            insert into item_group (company_id, parent_id, segment, name, name_my)
            values (p_company, v_office, '-ST', 'Printing & Stationery', 'စာရေးကိရိယာ') returning id into v_stat;
        end if;
        if not exists (select 1 from account_determination
                        where company_id = p_company and role = 'COGS' and item_group_id = v_stat) then
            insert into account_determination (company_id, role, item_group_id, account_id)
            values (p_company, 'COGS', v_stat, v_acc);
        end if;
    end if;

    select id into v_uom from uom where company_id = p_company and code = 'PCS';
    if v_uom is null then return; end if;
    if not exists (select 1 from item where item_group_id = v_office) then
        insert into item (company_id, item_group_id, serial, code, name, base_uom_id, is_stocked, identity)
        values (p_company, v_office, '001', '', 'Office use items', v_uom, false, 'NONE');
    end if;
    if v_stat is not null and not exists (select 1 from item where item_group_id = v_stat) then
        insert into item (company_id, item_group_id, serial, code, name, base_uom_id, is_stocked, identity)
        values (p_company, v_stat, '001', '', 'Stationery (stapler, paper, pens)', v_uom, false, 'NONE');
    end if;
end;
$$;

select fn_seed_office_expenses(id) from company;
