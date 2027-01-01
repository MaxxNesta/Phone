import type { TransactionSql } from "postgres";
import { sql } from "@/lib/db";
import { seenRows } from "./branch-scope";
import { shelfUnits, type PackSize, type ShelfEvent } from "@/lib/pack-split";

/** Each item's base unit and the packs set on it (not the shop's standard units), in one read. */
export async function packsOfItems(ids: string[], db: typeof sql | TransactionSql = sql): Promise<Map<string, { base: string; packs: PackSize[] }>> {
  const rows = ids.length ? await db`
    select i.id as item_id, bu.code as base,
           coalesce(json_agg(json_build_object('code', u.code, 'factor', x.factor::float) order by x.factor desc) filter (where u.id is not null), '[]'::json) as packs
      from item i join uom bu on bu.id = i.base_uom_id
      left join v_item_pack x on x.item_id = i.id and not x.standard left join uom u on u.id = x.uom_id
     where i.id = any(${ids}) group by i.id, bu.code` : [];
  return new Map(rows.map((r) => [r.item_id as string, { base: r.base as string, packs: r.packs as PackSize[] }]));
}

/** The pack units these items use, biggest first. */
export function packUnits(packs: Map<string, { packs: PackSize[] }>): string[] {
  const size = new Map<string, number>();
  for (const { packs: ps } of packs.values()) for (const p of ps) size.set(p.code, Math.max(size.get(p.code) ?? 0, p.factor));
  return [...size].sort((a, b) => b[1] - a[1]).map(([code]) => code);
}

export type ShelfRow = ShelfEvent & { id: string; item_id: string; location_id: string };

/**
 * Everything that happened to these items' shelves, oldest first: each movement
 * with the pack it was counted in, and the packs opened and made by hand. A
 * receipt or a delivery counted in pieces against a line in cartons moved
 * cartons, and goods sent out for an invoice go in the unit they were sold in.
 * A transfer typed in cartons moves cartons. Stock an opening balance, another
 * transfer or a count brought in names no pack; what they take away by the piece does. An undone movement goes back
 * the way it came.
 * shortcut: replays an item's whole history, start from a year-end count when one item passes ~50,000 movements.
 */
export async function shelfEvents(ids: string[], db: typeof sql | TransactionSql = sql): Promise<ShelfRow[]> {
  if (!ids.length) return [];
  const packOf = (doc: string, line: string, src: string, qty: string) => db.unsafe(`
    case when ${doc}.doc_type in ('GOODS_RECEIPT', 'DELIVERY') then greatest(coalesce(${line}.conversion_factor, 1), coalesce(${src}.conversion_factor, 1))
         when ${doc}.doc_type = 'STOCK_ADJUSTMENT' and ${qty} < 0 then coalesce(${line}.conversion_factor, 1)
         when ${doc}.doc_type = 'STOCK_TRANSFER' then
              coalesce((select ${src}.conversion_factor from document sold where sold.id = ${src}.document_id and sold.doc_type = 'SALES_INVOICE'), nullif(${line}.conversion_factor, 1))
         when ${doc}.doc_type in ('STOCK_ADJUSTMENT', 'OPENING_BALANCE') then null
         else ${line}.conversion_factor end`);
  const rows = await db`
    with mine as (select id, company_id from item where id = any(${ids}))
    select * from (
      select m.id, m.item_id, m.location_id, 'MOVE' as kind, m.qty::float as qty,
             (case when m.document_line_id is null then undone.factor else ${packOf("d", "l", "s", "m.qty")} end)::float as factor,
             null::float as into, m.created_at, coalesce(l.line_no, 0) as line_no
        from mine join stock_movement m on m.company_id = mine.company_id and m.item_id = mine.id
        left join document d on d.id = m.document_id
        left join document_line l on l.id = m.document_line_id
        left join document_line s on s.id = l.source_line_id
        left join lateral (
          select ${packOf("od", "ol", "os", "o.qty")} as factor
            from stock_movement o join document od on od.id = o.document_id
            join document_line ol on ol.id = o.document_line_id
            left join document_line os on os.id = ol.source_line_id
           where o.document_id = d.reverses_document_id and o.item_id = m.item_id and o.location_id = m.location_id
           order by abs(o.qty + m.qty) limit 1
        ) undone on m.document_line_id is null
       where m.qty <> 0 and m.kind is null
      union all
      select u.id, u.item_id, u.location_id, u.kind, u.qty::float, u.factor::float, u.into_factor::float, u.created_at, 0
        from mine join unit_conversion u on u.item_id = mine.id
    ) e order by created_at, line_no, id`;
  return rows as unknown as ShelfRow[];
}

/** The events of each shelf: one item in one warehouse. */
export function byShelf(events: ShelfRow[]): Map<string, ShelfRow[]> {
  const shelves = new Map<string, ShelfRow[]>();
  for (const e of events) {
    const key = `${e.item_id} ${e.location_id}`;
    const at = shelves.get(key);
    if (at) at.push(e); else shelves.set(key, [e]);
  }
  return shelves;
}

/**
 * On hand per unit as it stands on the shelves at the places asked for. Stock
 * the movements do not account for in full is split from the total instead.
 * `place` is given each warehouse's own shelf.
 */
export async function onHandInUnits(rows: { id: string; qty: number }[], packs: Map<string, { base: string; packs: PackSize[] }>, at: (locationId: string) => boolean,
  place?: (itemId: string, locationId: string, units: Record<string, number>, qty: number) => void) {
  const events = await seenRows(await shelfEvents(rows.filter((r) => packs.get(r.id)?.packs.length).map((r) => r.id)));
  const found = new Map<string, { qty: number; units: Record<string, number> }>();
  for (const shelf of byShelf(events).values()) {
    const { item_id, location_id } = shelf[0];
    if (!at(location_id)) continue;
    const p = packs.get(item_id)!;
    const sum = found.get(item_id) ?? { qty: 0, units: {} };
    const units = shelfUnits(shelf, p.packs, p.base), qty = shelf.reduce((t, e) => t + (e.kind === "MOVE" ? e.qty : 0), 0);
    for (const [unit, n] of Object.entries(units)) sum.units[unit] = (sum.units[unit] ?? 0) + n;
    sum.qty += qty;
    place?.(item_id, location_id, units, qty);
    found.set(item_id, sum);
  }
  return new Map(rows.map((r) => {
    const own = found.get(r.id), p = packs.get(r.id);
    return [r.id, own && Math.abs(own.qty - r.qty) < 0.001 ? own.units
      : shelfUnits([{ kind: "MOVE", qty: r.qty, factor: null }], p?.packs ?? [], p?.base ?? "")];
  }));
}

export type PackProduct = { id: string; code: string; name: string; unit: string; qty: number; photo: string | null; barcodes: string[] };

/** Products in stock at these places (null: everywhere): the ones with packs, opened or packed lately first, or every one of them. */
export async function packProducts(companyId: string, locs: string[] | null, every = false): Promise<PackProduct[]> {
  const rows = await sql`
    select i.id, i.code, i.name, u.code as unit, s.qty::float as qty,
           case when i.photo_updated_at is not null then '/items/' || i.id || '/photo?v=' || to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS')
                when p.photo_updated_at is not null then '/items/' || p.id || '/photo?v=' || to_char(p.photo_updated_at, 'YYYYMMDDHH24MISSMS') end as photo,
           array(select b from (select i.barcode as b union select x.barcode from item_uom x where x.item_id = i.id
                                union select ib.barcode from item_barcode ib where ib.item_id = i.id) q where b is not null) as barcodes
      from (select item_id, sum(qty_on_hand) as qty from v_stock_on_hand
             where company_id = ${companyId} ${locs ? sql`and location_id = any(${locs})` : sql``} group by item_id) s
      join item i on i.id = s.item_id join uom u on u.id = i.base_uom_id left join item p on p.id = i.parent_item_id
      left join (select item_id, max(created_at) as at from unit_conversion where company_id = ${companyId} group by item_id) c on c.item_id = i.id
     where s.qty > 0 ${every ? sql`` : sql`and exists (select 1 from item_uom x where x.item_id = i.id)`}
     order by c.at desc nulls last, i.name, i.code`;
  return rows as unknown as PackProduct[];
}

export type LineUnits = { uomId: string | null; factor: number; base: { uomId: string; code: string }; packs: { uomId: string; code: string; factor: number }[] };

/** Each line of a document: the unit it is in, and the units its item can be counted in. */
export async function unitsOfLines(documentId: string): Promise<Map<string, LineUnits>> {
  const rows = await sql`
    select dl.id, nullif(dl.entered_uom_id, i.base_uom_id) as uom_id, coalesce(nullif(dl.conversion_factor, 0), 1)::float as factor,
           json_build_object('uomId', bu.id, 'code', bu.code) as base,
           coalesce((select json_agg(json_build_object('uomId', u.id, 'code', u.code, 'factor', v.factor::float) order by v.factor)
                       from v_item_pack v join uom u on u.id = v.uom_id
                      where v.item_id = i.id and v.uom_id <> i.base_uom_id and (not v.standard or v.uom_id = dl.entered_uom_id)), '[]'::json) as packs
      from document_line dl join item i on i.id = dl.item_id join uom bu on bu.id = i.base_uom_id
     where dl.document_id = ${documentId}`;
  return new Map(rows.map((r) => [r.id as string, { uomId: r.uom_id, factor: r.factor, base: r.base, packs: r.packs } as LineUnits]));
}

/** Whether an invoice's goods have moved, by itself or by what was made with it or from it: then its units are settled. */
export async function goodsMovedFor(invoiceId: string): Promise<boolean> {
  const [r] = await sql`
    select d.source_document_id is not null
           or exists (select 1 from stock_movement m where m.document_id = d.id and m.qty < 0)
           or exists (select 1 from document g where (g.lifecycle_owner_id = d.id or g.source_document_id = d.id) and g.status = 'POSTED'
                         and g.reversed_by_document_id is null and g.doc_type in ('DELIVERY', 'GOODS_RECEIPT', 'STOCK_TRANSFER')) as yes
      from document d where d.id = ${invoiceId}`;
  return !!r?.yes;
}
