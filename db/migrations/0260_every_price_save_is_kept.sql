-- Every price save is kept (2026-12-08, owner: "it should show every action").
--
-- The price list holds one price per product, level, unit and day: a second
-- save for the same day replaces that day's row, so the price saved first
-- vanished from Price history. item_price stays as it is (it is what an
-- invoice prices from, and one price per day keeps that unambiguous); this
-- log, written by the database on every insert and update, keeps each save:
-- what it was, what it became, from which day, who, and when.

create table if not exists item_price_change (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references company(id) on delete cascade,
  item_id        uuid not null references item(id) on delete cascade,
  price_level_id uuid not null references price_level(id) on delete cascade,
  uom_id         uuid not null references uom(id) on delete cascade,
  currency       char(3) not null,
  valid_from     date not null,
  -- The price this day's row had before the save; null for a new dated price.
  old_price      numeric(18,4),
  -- Null: removed from valid_from (0237).
  price          numeric(18,4),
  note           text,
  actor_id       uuid references app_user(id) on delete set null,
  changed_at     timestamptz not null default now()
);
create index if not exists item_price_change_cell on item_price_change (item_id, price_level_id, uom_id, changed_at desc);
create index if not exists item_price_change_company on item_price_change (company_id, changed_at desc);

create or replace function fn_item_price_change() returns trigger
language plpgsql as $$
begin
    if TG_OP = 'UPDATE' and OLD.price is not distinct from NEW.price and OLD.note is not distinct from NEW.note then
        return null;
    end if;
    insert into item_price_change (company_id, item_id, price_level_id, uom_id, currency, valid_from, old_price, price, note, actor_id)
    values (NEW.company_id, NEW.item_id, NEW.price_level_id, NEW.uom_id, NEW.currency, NEW.valid_from,
            case when TG_OP = 'UPDATE' then OLD.price end, NEW.price, NEW.note, fn_audit_actor());
    return null;
end;
$$;

drop trigger if exists trg_item_price_change on item_price;
create trigger trg_item_price_change after insert or update on item_price
    for each row execute function fn_item_price_change();

-- The saves before today. Every dated price is one entry; where the audit
-- trail (0253) saw a same-day replacement, that replacement is an entry of
-- its own, so the first price comes back. The audit trail does not name the
-- unit, so only a product priced in one unit at that level is matched.
create temp table _price_upd on commit drop as
select ip.id as ip_id, rc.changed_at, rc.actor_id,
       (rc.changes -> (pl.name || ' price') ->> 0)::numeric as old_p,
       (rc.changes -> (pl.name || ' price') ->> 1)::numeric as new_p
  from record_change rc
  join item_price ip on ip.company_id = rc.company_id and ip.item_id::text = rc.record_id
  join price_level pl on pl.id = ip.price_level_id
 where rc.table_name = 'item_price' and rc.op = 'UPDATE'
   and rc.changes ? (pl.name || ' price')
   and (rc.changes -> (pl.name || ' price') ->> 0) is distinct from (rc.changes -> (pl.name || ' price') ->> 1)
   and (select count(distinct x.uom_id) from item_price x
         where x.item_id = ip.item_id and x.price_level_id = ip.price_level_id) = 1
   and ip.valid_from = (select max(x.valid_from) from item_price x
                         where x.item_id = ip.item_id and x.price_level_id = ip.price_level_id and x.uom_id = ip.uom_id
                           and x.valid_from <= (rc.changed_at at time zone coalesce((select c.timezone from company c where c.id = ip.company_id), 'Asia/Yangon'))::date);

insert into item_price_change (company_id, item_id, price_level_id, uom_id, currency, valid_from, old_price, price, note, actor_id, changed_at)
select ip.company_id, ip.item_id, ip.price_level_id, ip.uom_id, ip.currency, ip.valid_from, null,
       coalesce((select u.old_p from _price_upd u where u.ip_id = ip.id order by u.changed_at limit 1), ip.price),
       case when not exists (select 1 from _price_upd u where u.ip_id = ip.id) then ip.note end,
       (select rc.actor_id from record_change rc join price_level pl on pl.id = ip.price_level_id
         where rc.table_name = 'item_price' and rc.op = 'INSERT' and rc.record_id = ip.item_id::text
           and rc.company_id = ip.company_id and rc.changes ? (pl.name || ' price')
           and (rc.changes -> (pl.name || ' price') ->> 1)::numeric is not distinct from
               coalesce((select u.old_p from _price_upd u where u.ip_id = ip.id order by u.changed_at limit 1), ip.price)
         order by rc.changed_at limit 1),
       least(ip.valid_from::timestamp at time zone coalesce((select c.timezone from company c where c.id = ip.company_id), 'Asia/Yangon'),
             coalesce((select min(u.changed_at) from _price_upd u where u.ip_id = ip.id) - interval '1 second', 'infinity'))
  from item_price ip
 where not exists (select 1 from item_price_change x where x.item_id = ip.item_id);

insert into item_price_change (company_id, item_id, price_level_id, uom_id, currency, valid_from, old_price, price, note, actor_id, changed_at)
select ip.company_id, ip.item_id, ip.price_level_id, ip.uom_id, ip.currency, ip.valid_from, u.old_p, u.new_p,
       case when u.changed_at = (select max(v.changed_at) from _price_upd v where v.ip_id = ip.id) then ip.note end,
       u.actor_id, u.changed_at
  from _price_upd u join item_price ip on ip.id = u.ip_id;
