import type { Fragment, Sql, TransactionSql } from "postgres";
import { sql } from "./db";
import { serialTrackingOn } from "./features";
import { ACCESSORY } from "./import-items";

export type Tracking = "IMEI" | "SERIAL" | "OPTIONAL" | "NONE";
export const isTracking = (v: unknown): v is Tracking => v === "IMEI" || v === "SERIAL" || v === "OPTIONAL" || v === "NONE";

/**
 * Stock of this product has moved, so how its units are told apart is settled.
 * A posting since undone (a voided bill, an opening undone) left nothing on
 * any shelf, so it does not count.
 */
export const stockMoved = (item: Fragment) => sql`exists (
  select 1 from stock_movement sm left join document sd on sd.id = sm.document_id
   where sm.item_id = ${item} and not coalesce(sd.status = 'REVERSED' or sd.reverses_document_id is not null, false))`;

/**
 * How a category's products are told apart (IMEI, serial, or just counted),
 * for its new products and for those already in it that followed the old
 * setting and have no stock history. One with stock keeps what it had: its
 * units were never named. A cover or a charger among the phones stays counted.
 */
export async function setCategoryTracking(db: Sql | TransactionSql, companyId: string, categoryId: string, to: Tracking) {
  const [was] = await db`
    select g.identity, g.purchase_only, c.features from item_group g join company c on c.id = g.company_id
     where g.id = ${categoryId} and g.company_id = ${companyId} and g.parent_id is null`;
  if (!was || was.identity === to) return;
  // Nothing is tracked where the shop has serial numbers off (0200), nor what is bought for the business.
  if (to !== "NONE" && (!serialTrackingOn(was as never) || was.purchase_only)) return;
  await db`update item_group set identity = ${to} where id = ${categoryId}`;
  await db`
    update item i
       set identity = case when ${to} = 'SERIAL' and exists (
             select 1 from item_variant_option ivo join variant_option o on o.id = ivo.option_id
              where ivo.item_id = i.id and o.name ilike '%cellular%') then 'IMEI' else ${to} end
     where i.company_id = ${companyId} and i.is_stocked and i.identity = ${was.identity}
       and i.item_group_id in (select id from item_group where id = ${categoryId} or parent_id = ${categoryId})
       and (${to} = 'NONE' or i.name !~* ${ACCESSORY.source})
       and not ${stockMoved(sql`i.id`)}`;
}
