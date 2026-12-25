import { sql } from "@/lib/db";
import type { PackSize } from "@/lib/pack-split";

/** The packs set on each of these items (not the shop's standard units), in one read. */
export async function packsOfItems(ids: string[]): Promise<Map<string, { base: string; packs: PackSize[] }>> {
  const rows = ids.length ? await sql`
    select x.item_id, bu.code as base, json_agg(json_build_object('code', u.code, 'factor', x.factor::float) order by x.factor desc) as packs
      from item_uom x join uom u on u.id = x.uom_id
      join item i on i.id = x.item_id join uom bu on bu.id = i.base_uom_id
     where x.item_id = any(${ids}) group by x.item_id, bu.code` : [];
  return new Map(rows.map((r) => [r.item_id as string, { base: r.base as string, packs: r.packs as PackSize[] }]));
}

/**
 * What is left of each purchase of these items, with the pack it was bought
 * in, per warehouse. A receipt counted in pieces against a bill or an order in
 * cartons is a purchase in cartons. Stock that came any other way (an opening
 * balance, a transfer, a count) names no pack.
 */
export async function lotsOfItems(ids: string[]) {
  return (ids.length ? await sql`
    select o.item_id, o.location_id, o.qty_remaining::float as qty,
           case when d.doc_type = 'GOODS_RECEIPT'
                then greatest(coalesce(r.conversion_factor, 1), coalesce(b.conversion_factor, 1))::float end as factor
      from v_stock_lot_open o
      join stock_lot l on l.id = o.lot_id
      left join stock_movement m on m.id = l.stock_movement_id
      left join document d on d.id = m.document_id
      left join document_line r on r.id = m.document_line_id
      left join document_line b on b.id = r.source_line_id
     where o.item_id = any(${ids}) and o.qty_remaining > 0` : []) as unknown as
    { item_id: string; location_id: string; qty: number; factor: number | null }[];
}
