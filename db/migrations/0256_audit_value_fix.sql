-- 0253's fn_audit_value named its own variable as fn_audit_value.id, which
-- plpgsql allows for parameters only: any audited change to a column ending
-- in _partner_id, _user_id, _by_id, location/branch, price level, unit or
-- account id failed (found 2026-12-07 when follow-ups, 0254, first wrote a
-- partner_id; a customer's price level change would have failed the same way).
-- Same function, the variable renamed. DEV had 0253 alone; pilot and
-- production get both together.
create or replace function fn_audit_value(k text, v jsonb) returns jsonb
language plpgsql stable as $$
declare
    ref uuid;
    named text;
begin
    if v is null or jsonb_typeof(v) <> 'string' or k !~ '_id$'
       or (v #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return v;
    end if;
    ref := (v #>> '{}')::uuid;
    if k ~ 'account_id$' then
        select concat_ws(' ', code, name) into named from account where account.id = ref;
    elsif k ~ '(location_id|branch_id)$' then
        select name into named from location where location.id = ref;
    elsif k = 'price_level_id' then
        select name into named from price_level where price_level.id = ref;
    elsif k ~ 'uom_id$' then
        select code into named from uom where uom.id = ref;
    elsif k ~ '(partner_id|customer_id|supplier_id)$' then
        select name into named from business_partner where business_partner.id = ref;
    elsif k ~ '(user_id|_by_id|_by)$' then
        select name into named from app_user where app_user.id = ref;
    end if;
    return coalesce(to_jsonb(named), v);
end;
$$;
