import { sql } from "@/lib/db";
import { seenRows } from "./branch-scope";
import { unitCounts, type LotLeft, type PackSize } from "@/lib/pack-split";

/** Each item's base unit and the packs set on it (not the shop's standard units), in one read. */
export async function packsOfItems(ids: string[]): Promise<Map<string, { base: string; packs: PackSize[] }>> {
  const rows = ids.length ? await sql`
    select i.id as item_id, bu.code as base,
           coalesce(json_agg(json_build_object('code', u.code, 'factor', x.factor::float) order by x.factor desc) filter (where u.id is not null), '[]'::json) as packs
      from item i join uom bu on bu.id = i.base_uom_id
      left join item_uom x on x.item_id = i.id left join uom u on u.id = x.uom_id
     where i.id = any(${ids}) group by i.id, bu.code` : [];
  return new Map(rows.map((r) => [r.item_id as string, { base: r.base as string, packs: r.packs as PackSize[] }]));
}

/** The pack units these items use, biggest first. */
export function packUnits(packs: Map<string, { packs: PackSize[] }>): string[] {
  const size = new Map<string, number>();
  for (const { packs: ps } of packs.values()) for (const p of ps) size.set(p.code, Math.max(size.get(p.code) ?? 0, p.factor));
  return [...size].sort((a, b) => b[1] - a[1]).map(([code]) => code);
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

/**
 * On hand per unit, as it was bought, at the places asked for: read from the
 * purchases while they account for all of it. Stock sold ahead of its receipt
 * is split from the total instead.
 */
export async function onHandInUnits(rows: { id: string; qty: number }[], packs: Map<string, { base: string; packs: PackSize[] }>, at: (locationId: string) => boolean) {
  const lots = new Map<string, LotLeft[]>();
  for (const l of await seenRows(await lotsOfItems(rows.filter((r) => packs.get(r.id)?.packs.length).map((r) => r.id)))) {
    if (at(l.location_id)) lots.set(l.item_id, [...(lots.get(l.item_id) ?? []), l]);
  }
  return new Map(rows.map((r) => {
    const own = lots.get(r.id) ?? [], p = packs.get(r.id);
    const all = Math.abs(own.reduce((s, l) => s + l.qty, 0) - r.qty) < 0.001;
    return [r.id, unitCounts(all ? own : [{ qty: r.qty, factor: null }], p?.packs ?? [], p?.base ?? "")];
  }));
}
