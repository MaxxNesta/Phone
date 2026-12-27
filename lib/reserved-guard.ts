/** Goods held for an order or an invoice waiting to go out are not sold to anyone else (owner, 2026-12-27). */

import { sql } from "./db";
import { takesReserved } from "./available";
import { getOpenOrdersAwaitingGoods, getReservedQty } from "./queries";

/** Why these lines may not leave this warehouse, or null. Said with who holds the goods and what to do about it. */
export async function reservedProblem(companyId: string, locationId: string,
  lines: { itemId: string; qty: number; uomId?: string | null; sourceLineId?: string | null }[]): Promise<string | null> {
  const ids = [...new Set(lines.map((l) => l.itemId))];
  const reserved = new Map((await getReservedQty(companyId, ids)).filter((r) => r.location_id === locationId).map((r) => [r.item_id as string, Number(r.reserved_qty)]));
  if (reserved.size === 0) return null;
  const [items, orders] = await Promise.all([
    sql`select i.id, i.code, i.name, u.code as uom, fn_qty_on_hand(${companyId}, i.id, ${locationId})::float as on_hand,
               coalesce((select json_object_agg(p.uom_id, p.factor) from v_item_pack p where p.item_id = i.id), '{}'::json) as packs
          from item i join uom u on u.id = i.base_uom_id where i.id = any(${ids}::uuid[]) and i.is_stocked`,
    getOpenOrdersAwaitingGoods(companyId, "SALES_ORDER") as unknown as Promise<{ order_line_id: string; item_id: string; doc_no: string; location_id: string | null; outstanding: number }[]>,
  ]);
  const item = new Map(items.map((i) => [i.id as string, i]));
  const here = orders.filter((o) => !o.location_id || o.location_id === locationId);
  const short = takesReserved(
    lines.filter((l) => item.has(l.itemId)).map((l) => ({
      itemId: l.itemId, need: l.qty * (Number(l.uomId && item.get(l.itemId)!.packs[l.uomId]) || 1), orderLineId: l.sourceLineId })),
    new Map(here.map((o) => [o.order_line_id, Number(o.outstanding)])),
    (id) => ({ onHand: item.get(id)!.on_hand, reserved: reserved.get(id) ?? 0 }));
  if (!short.length) return null;
  const n = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return short.map((s) => {
    const i = item.get(s.itemId)!, used = new Set(lines.map((l) => l.sourceLineId));
    const by = here.filter((o) => o.item_id === s.itemId && !used.has(o.order_line_id)).map((o) => o.doc_no);
    return `${i.name}: ${n(s.required)} ${i.uom} needed, ${n(s.available)} free here. The rest is reserved${by.length ? ` for ${by.slice(0, 5).join(", ")}` : ""}.`;
  }).join(" ") + " Choose that order on the invoice, lower the quantity, or close the order first.";
}
