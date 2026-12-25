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
