-- Every branch can have its own price at every price level (owner, 2027-01-01).
--
-- Until now a branch named one price list (0286), so it could differ from the
-- company in one price only. A branch with a Sale price and a Wholesale price
-- of its own had nowhere to put the second, and the invoice offered every
-- branch's list to every other branch.
--
-- From here a price level is a name the whole company shares (Sale price,
-- Wholesale) and a customer is on a name. What it costs is the branch's: a
-- price_level row with branch_id and of_level_id is that branch's own prices
-- for that name. Prices stay in item_price, dated, as before.
alter table price_level
  add column if not exists branch_id   uuid references location(id),
  add column if not exists of_level_id uuid references price_level(id),
  add column if not exists not_at      uuid[] not null default '{}';

alter table price_level drop constraint if exists price_level_branch_whole;
alter table price_level add constraint price_level_branch_whole check ((branch_id is null) = (of_level_id is null));
create unique index if not exists price_level_branch_once on price_level (branch_id, of_level_id) where branch_id is not null;

comment on column price_level.branch_id is 'This branch''s own prices for the level of_level_id names; null on the company''s level itself.';
comment on column price_level.of_level_id is 'The company level these branch prices are for; null on the company''s level itself.';
comment on column price_level.not_at is 'Branches that do not use this level: a customer on it pays the sale price there.';

-- The level a product's own price is written to (0236): never a branch's.
create or replace function fn_default_price_level(p_company uuid) returns uuid
language sql stable as $$
    select l.id from price_level l
     where l.company_id = p_company and l.branch_id is null
     order by (l.code = 'RETAIL' and (select c.retail_mode from company c where c.id = p_company)) desc,
              l.sort_order, l.code
     limit 1
$$;

-- The sale price the POS and the price guard end at: Retail, else the first
-- level (lib/phone.ts RETAIL_PRICE has always read it so). Every branch has it.
create or replace function fn_sale_price_level(p_company uuid) returns uuid
language sql stable as $$
    select l.id from price_level l
     where l.company_id = p_company and l.branch_id is null
     order by (l.code = 'RETAIL') desc, l.sort_order, l.code
     limit 1
$$;

-- The branch's own sale prices, for the branch a location sits in; null when it has none.
create or replace function fn_branch_price_level(p_location uuid) returns uuid
language sql stable as $$
    select v.id from price_level v
     where v.branch_id = fn_location_branch(p_location) and v.of_level_id = fn_sale_price_level(v.company_id)
$$;

-- The branch whose prices the company's levels are: the oldest one with none
-- of its own. Only what the screens call those prices, and where setting a
-- price there writes; every branch without its own prices sells at them.
create or replace function fn_price_home(p_company uuid) returns uuid
language sql stable as $$
    select l.id from location l
     where l.company_id = p_company and l.parent_id is null and l.is_active
       and not l.is_transit and not l.is_quarantine
       and not exists (select 1 from price_level v where v.branch_id = l.id)
     order by l.created_at, l.code
     limit 1
$$;

-- Where a price is looked for at a location, for someone on a level (null: the
-- sale price), first match wins: the branch's own price at the level, the
-- branch's own sale price, the company's price at the level, the sale price.
-- A level the branch does not use counts as the sale price.
-- lib/price-levels.ts priceChain is the same rule for the forms.
create or replace function fn_price_chain(p_company uuid, p_location uuid, p_level uuid) returns uuid[]
language sql stable as $$
    with at as (
        select fn_location_branch(p_location) as branch, fn_sale_price_level(p_company) as sale
    ), want as (
        select at.branch, at.sale,
               coalesce((select case when at.branch = any(b.not_at) then null else b.id end
                           from price_level p join price_level b on b.id = coalesce(p.of_level_id, p.id)
                          where p.id = p_level and p.company_id = p_company), at.sale) as level
          from at
    )
    select array_remove(array[
             (select v.id from price_level v where v.branch_id = w.branch and v.of_level_id = w.level),
             (select v.id from price_level v where v.branch_id = w.branch and v.of_level_id = w.sale),
             w.level, w.sale], null)
      from want w
$$;

-- What a unit of an item sells for today along such a chain. A pack priced at
-- an earlier level by the piece only is priced from the piece there: null,
-- and the caller multiplies (components/unit-toggle.tsx listPrice).
create or replace function fn_price_at(p_item uuid, p_uom uuid, p_chain uuid[]) returns numeric
language sql stable as $$
    select case when x.uom_id = p_uom then x.price end
      from (select distinct on (ip.price_level_id, ip.uom_id) ip.price_level_id, ip.uom_id, ip.price
              from item_price ip
             where ip.item_id = p_item and ip.price_level_id = any(p_chain) and ip.valid_from <= fn_shop_today()
               and ip.uom_id in (p_uom, (select i.base_uom_id from item i where i.id = p_item))
             order by ip.price_level_id, ip.uom_id, ip.valid_from desc) x
     where x.price is not null
     order by array_position(p_chain, x.price_level_id), (x.uom_id = p_uom) desc
     limit 1
$$;

-- A branch's prices are named after both: "Pyin Oo Lwin, Wholesale".
create or replace function fn_name_branch_price_levels(p_company uuid) returns void
language sql as $$
    update price_level v set name = l.name || ', ' || b.name
      from location l, price_level b
     where v.company_id = p_company and l.id = v.branch_id and b.id = v.of_level_id
       and v.name is distinct from l.name || ', ' || b.name
$$;

-- The lists branches have today become their own sale prices. One that
-- customers, tiers or a second branch also use stays as it is, and the branch
-- gets a copy with its whole history, so nobody's price moves.
do $$
declare r record; v_sale uuid; v_new uuid;
begin
  for r in select l.id as branch, l.company_id, l.code, l.price_level_id as level
             from location l
            where l.price_level_id is not null and l.parent_id is null
              and not exists (select 1 from price_level v where v.branch_id = l.id)
            order by l.created_at, l.code
  loop
    v_sale := fn_sale_price_level(r.company_id);
    continue when r.level = v_sale or r.level = fn_default_price_level(r.company_id);
    if exists (select 1 from price_level p where p.id = r.level and p.branch_id is not null)
       or exists (select 1 from business_partner where price_level_id = r.level)
       or exists (select 1 from member_tier where price_level_id = r.level)
       or exists (select 1 from location where price_level_id = r.level and id <> r.branch) then
      insert into price_level (company_id, code, name, sort_order, branch_id, of_level_id)
      values (r.company_id, r.code || '-OWN-' || left(r.branch::text, 4), r.code, 32000, r.branch, v_sale)
      returning id into v_new;
      insert into item_price (company_id, item_id, price_level_id, uom_id, currency, price, valid_from, note)
      select company_id, item_id, v_new, uom_id, currency, price, valid_from, note from item_price where price_level_id = r.level;
    else
      -- Last in every list, so it is never anybody's default.
      update price_level set branch_id = r.branch, of_level_id = v_sale, sort_order = 32000 where id = r.level;
    end if;
    perform fn_name_branch_price_levels(r.company_id);
  end loop;
end $$;

comment on column location.price_level_id is
  'Retired 0306: a branch''s own prices are the price_level rows that carry its branch_id. Kept so nothing is lost; not written or read.';
