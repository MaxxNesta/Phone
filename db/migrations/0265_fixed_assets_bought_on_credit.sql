-- Fixed assets bought on credit (2026-12-10).
--
-- The Fixed Assets register records the asset, not how it was paid: the
-- purchase is a posted journal line on the asset account, linked to the asset
-- in Journal Reconciliation. Paid on the spot that is a cash or bank voucher.
-- Bought from a supplier on credit it had no home: a journal cannot credit
-- Payables, and a purchase invoice line could not reach an asset account.
--
-- Same answer as office things (0264): a "Fixed asset purchases" item category
-- with one non-stock sub-category per asset account the Fixed Assets
-- categories use, its COGS rule pointing at that asset account. A purchase
-- invoice then posts Dr asset account, Cr the supplier; the line is linked in
-- Journal Reconciliation (it accepts any posted line on the asset account) and
-- paid later with Pay supplier.
--
-- Kept in step by a trigger: a Fixed Assets category added or moved to a new
-- asset account gets its sub-category too. Idempotent.

create or replace function fn_fa_purchase_group(p_company uuid, p_account uuid)
returns void language plpgsql as $$
declare
    v_parent uuid;
    v_child  uuid;
    v_acc    account;
    v_uom    uuid;
begin
    select * into v_acc from account where id = p_account and company_id = p_company;
    if v_acc.id is null then return; end if;

    select id into v_parent from item_group where company_id = p_company and code = 'FXA';
    if v_parent is null then
        insert into item_group (company_id, segment, name, name_my)
        values (p_company, 'FXA', 'Fixed asset purchases', 'ပုံသေပိုင်ပစ္စည်း ဝယ်ယူမှု')
        returning id into v_parent;
    end if;

    -- Sub-category code FXA-<account code>, e.g. FXA-1625.
    select id into v_child from item_group
     where company_id = p_company and code = 'FXA-' || v_acc.code;
    if v_child is null then
        insert into item_group (company_id, parent_id, segment, name)
        values (p_company, v_parent, '-' || v_acc.code, v_acc.name)
        returning id into v_child;
    end if;

    if not exists (select 1 from account_determination
                    where company_id = p_company and role = 'COGS' and item_group_id = v_child) then
        insert into account_determination (company_id, role, item_group_id, account_id)
        values (p_company, 'COGS', v_child, p_account);
    end if;

    select id into v_uom from uom where company_id = p_company and code = 'PCS';
    if v_uom is not null and not exists (select 1 from item where item_group_id = v_child) then
        insert into item (company_id, item_group_id, serial, code, name, base_uom_id, is_stocked, identity)
        values (p_company, v_child, '001', '', v_acc.name, v_uom, false, 'NONE');
    end if;
end;
$$;

create or replace function fn_fa_category_purchase_group() returns trigger
language plpgsql as $$
begin
    if new.asset_account_id is not null then
        perform fn_fa_purchase_group(new.company_id, new.asset_account_id);
    end if;
    return new;
end;
$$;

drop trigger if exists trg_fa_category_purchase_group on fa_category;
create trigger trg_fa_category_purchase_group
    after insert or update of asset_account_id on fa_category
    for each row execute function fn_fa_category_purchase_group();

select fn_fa_purchase_group(company_id, asset_account_id)
  from (select distinct company_id, asset_account_id from fa_category
         where asset_account_id is not null) c;
