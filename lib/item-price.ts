import type { TransactionSql } from "postgres";
import type { sql } from "./db";

/**
 * A selling price from today (0236): a new dated row, so the price before it
 * stays what it was on the days it applied. The same price again adds nothing;
 * set twice in one day, the later one wins. No level means the default level
 * (fn_default_price_level); no unit, the stock unit. A null price removes it
 * from today (0237): one more dated row, the history before it untouched.
 */
export async function priceFromToday(db: typeof sql | TransactionSql, co: string, itemId: string,
                                     levelId: string | null, uomId: string | null, price: number | null): Promise<number> {
  const r = await db`
    insert into item_price (company_id, item_id, price_level_id, uom_id, currency, price, valid_from)
    select ${co}, i.id, lv.id, coalesce(${uomId}::uuid, i.base_uom_id), 'MMK', ${price}, fn_shop_today()
      from item i
      cross join lateral (select coalesce(${levelId}::uuid, fn_default_price_level(${co})) as id) lv
     where i.id = ${itemId} and i.company_id = ${co} and lv.id is not null
       and ${price}::numeric is distinct from (
             select ip.price from item_price ip
              where ip.item_id = i.id and ip.price_level_id = lv.id
                and ip.uom_id = coalesce(${uomId}::uuid, i.base_uom_id)
                and ip.valid_from <= fn_shop_today()
              order by ip.valid_from desc limit 1)
    on conflict (company_id, item_id, price_level_id, uom_id, currency, valid_from)
    do update set price = excluded.price`;
  return r.count;
}
