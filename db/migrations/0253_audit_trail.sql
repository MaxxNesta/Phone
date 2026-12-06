-- The audit trail (2026-12-06, owner: "audit trail first", after "SAP has
-- good audit trail functions").
--
-- One page that answers who did what and when, read from three records that
-- only ever grow:
--
--   1. document_history (0037) — every document's posted, voided and
--      corrected, with the person. Voids and corrections were written already;
--      posting was not, and posted_by_id was filled on a few paths only. A
--      trigger now does both for every document.
--   2. record_change (new) — every change to the things that are not
--      documents: customers and suppliers, products and prices, accounts and
--      posting accounts, users and roles, payment channels, branches, the
--      company's settings. Field, before, after. Written by triggers, so no
--      screen, import or future action can change one of these quietly.
--   3. user_sign_in (0202) gains the address and device; login_event (new)
--      keeps failed sign-ins and lockouts, which login_failure throws away
--      after a day.
--
-- Who: the app opens every transaction with set_config('app.actor', <user>,
-- true) (lib/db.ts). Scripts and imports set nobody and are recorded as
-- unattributed — never guessed. Nothing here can be edited or deleted.

-- ------------------------------------------------------- who, in the database --

create or replace function fn_audit_actor() returns uuid
language sql stable as $$
    select nullif(current_setting('app.actor', true), '')::uuid
$$;

-- ---------------------------------------------------------- 1. documents --

-- Who raised it and who posted it, wherever the code did not say.
create or replace function fn_document_people() returns trigger
language plpgsql as $$
declare
    who uuid := fn_audit_actor();
begin
    if who is null then
        return NEW;
    end if;
    if TG_OP = 'INSERT' then
        NEW.created_by_id := coalesce(NEW.created_by_id, who);
        if NEW.status = 'POSTED' then
            NEW.posted_by_id := coalesce(NEW.posted_by_id, who);
        end if;
    elsif NEW.status = 'POSTED' and OLD.status is distinct from 'POSTED' then
        NEW.posted_by_id := coalesce(NEW.posted_by_id, who);
    end if;
    return NEW;
end;
$$;

drop trigger if exists trg_document_people on document;
create trigger trg_document_people
    before insert or update of status on document
    for each row execute function fn_document_people();

-- The posted line of the trail. Voids and corrections are written by the
-- posting engine, with their reason and the reversal. A draft is not logged:
-- a draft may be thrown away (deleted), and a history row would hold it.
create or replace function fn_document_trail() returns trigger
language plpgsql as $$
begin
    if TG_OP = 'INSERT' and NEW.status = 'POSTED' then
        insert into document_history (company_id, document_id, action, acted_by)
        values (NEW.company_id, NEW.id, 'POST', coalesce(NEW.posted_by_id, fn_audit_actor()));
    elsif TG_OP = 'UPDATE' and NEW.status = 'POSTED' and OLD.status is distinct from 'POSTED' then
        insert into document_history (company_id, document_id, action, acted_by)
        values (NEW.company_id, NEW.id, 'POST', coalesce(NEW.posted_by_id, fn_audit_actor()));
    end if;
    return null;
end;
$$;

drop trigger if exists trg_document_trail on document;
create trigger trg_document_trail
    after insert or update of status on document
    for each row execute function fn_document_trail();

-- ------------------------------------------------------ 2. record changes --

create table if not exists record_change (
    id          uuid primary key default gen_random_uuid(),
    company_id  uuid references company(id),
    table_name  text not null,
    -- The record the change belongs to. For a price, the product: a price is
    -- part of the product's story.
    record_id   text not null,
    -- What the record was called at the time, so the trail still reads after
    -- a rename or a delete.
    label       text,
    op          text not null check (op in ('INSERT', 'UPDATE', 'DELETE')),
    -- {"field": [before, after]}; a password or key shows only that it changed.
    changes     jsonb not null,
    -- No foreign key: the trail outlives the user it names.
    actor_id    uuid,
    changed_at  timestamptz not null default now()
);

create index if not exists record_change_company_at_idx on record_change (company_id, changed_at desc);
create index if not exists record_change_record_idx on record_change (table_name, record_id, changed_at desc);

comment on table record_change is
    'Every change to master data and settings: field, before, after, who, when. '
    'Written by triggers (fn_record_change). Append-only.';

-- An id is no use to a reader: the trail keeps the name the id meant then.
create or replace function fn_audit_value(k text, v jsonb) returns jsonb
language plpgsql stable as $$
declare
    id uuid;
    named text;
begin
    if v is null or jsonb_typeof(v) <> 'string' or k !~ '_id$'
       or (v #>> '{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return v;
    end if;
    id := (v #>> '{}')::uuid;
    if k ~ 'account_id$' then
        select concat_ws(' ', code, name) into named from account where account.id = fn_audit_value.id;
    elsif k ~ '(location_id|branch_id)$' then
        select name into named from location where location.id = fn_audit_value.id;
    elsif k = 'price_level_id' then
        select name into named from price_level where price_level.id = fn_audit_value.id;
    elsif k ~ 'uom_id$' then
        select code into named from uom where uom.id = fn_audit_value.id;
    elsif k ~ '(partner_id|customer_id|supplier_id)$' then
        select name into named from business_partner where business_partner.id = fn_audit_value.id;
    elsif k ~ '(user_id|_by_id)$' then
        select name into named from app_user where app_user.id = fn_audit_value.id;
    end if;
    return coalesce(to_jsonb(named), v);
end;
$$;

-- TG_ARGV[0]: comma-separated columns that are housekeeping, not decisions.
create or replace function fn_record_change() returns trigger
language plpgsql as $$
declare
    o      jsonb := case when TG_OP <> 'INSERT' then to_jsonb(OLD) end;
    n      jsonb := case when TG_OP <> 'DELETE' then to_jsonb(NEW) end;
    r      jsonb;
    skip   text[] := string_to_array(coalesce(TG_ARGV[0], ''), ',')
                     || array['updated_at', 'created_at', 'company_id'];
    diff   jsonb := '{}';
    k      text;
    ov     jsonb;
    nv     jsonb;
    rec    text;
    lbl    text;
    tbl    text := TG_TABLE_NAME;
begin
    r := coalesce(n, o);
    for k in select distinct key from (
                 select jsonb_object_keys(coalesce(o, '{}')) as key
                 union all select jsonb_object_keys(coalesce(n, '{}'))) keys
    loop
        continue when k = any(skip);
        ov := nullif(o -> k, 'null'::jsonb);
        nv := nullif(n -> k, 'null'::jsonb);
        continue when ov is not distinct from nv;
        if k ~ '(password|hash|secret|token|api_key)' then
            diff := diff || jsonb_build_object(k, jsonb_build_array(null, 'changed'));
        else
            diff := diff || jsonb_build_object(k, jsonb_build_array(fn_audit_value(k, ov), fn_audit_value(k, nv)));
        end if;
    end loop;

    if diff = '{}' then
        return null;
    end if;

    rec := coalesce(r ->> 'id', r ->> 'role');
    lbl := case tbl
        when 'account' then concat_ws(' ', r ->> 'code', r ->> 'name')
        when 'system_account' then r ->> 'role'
        when 'account_determination' then r ->> 'role'
        else coalesce(r ->> 'name', r ->> 'email', r ->> 'code')
    end;

    -- A price belongs to its product: kept under the product, named by its level.
    if tbl = 'item_price' then
        rec := r ->> 'item_id';
        select name into lbl from item where id = rec::uuid;
        diff := jsonb_build_object(
            coalesce((select name from price_level where id = (r ->> 'price_level_id')::uuid), 'Selling') || ' price',
            coalesce(diff -> 'price', jsonb_build_array(null, null)));
    end if;

    insert into record_change (company_id, table_name, record_id, label, op, changes, actor_id)
    values (coalesce((r ->> 'company_id')::uuid, case when tbl = 'company' then (r ->> 'id')::uuid end),
            tbl, rec, lbl, TG_OP, diff, fn_audit_actor());
    return null;
end;
$$;

do $$
declare
    t record;
begin
    for t in select * from (values
        ('business_partner', 'geo_lat,geo_lng'),
        ('item',             'photo_mime'),
        ('item_price',       ''),
        ('price_level',      ''),
        ('account',          ''),
        ('system_account',   ''),
        ('account_determination', ''),
        ('app_user',         'last_login_at,initials'),
        ('company',          'logo,logo_mime'),
        ('payment_channel',  ''),
        ('location',         'geo_lat,geo_lng'),
        ('tax_code',         '')
    ) as x(tbl, skip)
    loop
        execute format('drop trigger if exists trg_record_change on %I', t.tbl);
        execute format(
            'create trigger trg_record_change after insert or update or delete on %I '
            'for each row execute function fn_record_change(%L)', t.tbl, t.skip);
    end loop;
end $$;

-- -------------------------------------------------------------- 3. sign-in --

alter table user_sign_in add column if not exists ip text;
alter table user_sign_in add column if not exists device text;

create table if not exists login_event (
    id          uuid primary key default gen_random_uuid(),
    company_id  uuid references company(id),
    -- Whose account was tried, when the email belongs to someone. No foreign
    -- key: the trail outlives the user.
    user_id     uuid,
    email       text not null,
    kind        text not null check (kind in ('FAILED', 'LOCKED')),
    ip          text,
    device      text,
    at          timestamptz not null default now()
);

create index if not exists login_event_company_at_idx on login_event (company_id, at desc);

comment on table login_event is
    'Failed sign-ins, and sign-ins refused while locked out. Kept for good, '
    'unlike login_failure, which only counts the last fifteen minutes.';

-- ----------------------------------------------------------- append-only --

create or replace function fn_audit_append_only() returns trigger
language plpgsql as $$
begin
    raise exception '% records what happened and cannot be %', TG_TABLE_NAME, lower(TG_OP);
end;
$$;

drop trigger if exists trg_record_change_append_only on record_change;
create trigger trg_record_change_append_only
    before update or delete on record_change
    for each row execute function fn_audit_append_only();

drop trigger if exists trg_login_event_append_only on login_event;
create trigger trg_login_event_append_only
    before update or delete on login_event
    for each row execute function fn_audit_append_only();
