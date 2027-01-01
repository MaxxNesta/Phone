-- Units switched off means one unit per product, everywhere (owner, 2027-01-01).
--
-- A product that had packs, or whose unit has a standard relation (1 DOZ = 12
-- PCS), went on offering them after the shop's units switch was off. Every
-- screen and every posting asks this view which units a product has, so the
-- switch belongs here. The packs stay in item_uom: switched on again, they
-- are all back. Lines already posted keep the unit and factor written on them.
--
-- The rule is lib/features.ts unitPacksOn: the switch, else on for wholesale.
create or replace view v_item_pack as
with r as (
    select id, company_id, coalesce(ref_uom_id, id) as root, coalesce(ref_qty, 1) as q
      from uom where is_active
), on_at as (
    select id as company_id from company
     where coalesce((features->>'unit_packs')::boolean, not coalesce(retail_mode, false))
)
select iu.company_id, iu.item_id, iu.uom_id, iu.factor::numeric as factor,
       (select ip.price from item_price ip
         where ip.item_id = iu.item_id and ip.uom_id = iu.uom_id
           and ip.price_level_id = fn_default_price_level(iu.company_id)
           and ip.valid_from <= fn_shop_today()
         order by ip.valid_from desc limit 1)::numeric as sale_price,
       iu.barcode, false as standard
  from item_uom iu
  join on_at c on c.company_id = iu.company_id
union all
select i.company_id, i.id, u.id, round(u.q / b.q, 6), null::numeric, null::text, true
  from item i
  join on_at c on c.company_id = i.company_id
  join r b on b.id = i.base_uom_id
  join r u on u.root = b.root and u.id <> b.id and u.company_id = i.company_id
 where not exists (select 1 from item_uom x where x.item_id = i.id and x.uom_id = u.id);
