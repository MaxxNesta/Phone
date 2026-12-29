/** Goods held for an order or an invoice waiting to go out are not sold to anyone else (owner, 2026-12-27). */

import type { TransactionSql } from "postgres";
import { takesReserved } from "./available";
import { getOpenOrdersAwaitingGoods, getReservedQty } from "./queries";

type Line = { itemId: string; qty: number; uomId?: string | null; sourceLineId?: string | null; source?: string; consignorId?: string | null };

/**
 * Why these lines may not leave this warehouse, or null: said with who holds
 * the goods and what to do about it. Asked inside the posting's own
 * transaction, one posting at a time for the warehouse, so two people cannot
 * both be told that the last free piece is theirs. `from` is the order or
 * invoice a delivery is for: what that document holds is its own to take.
 */
export async function reservedProblem(tx: TransactionSql, companyId: string, locationId: string, given: Line[],
  { from = null, pos = false }: { from?: string | null; pos?: boolean } = {}): Promise<string | null> {
  // Consigned goods are somebody else's stock: orders hold the shop's own.
  const lines = given.filter((l) => l.source !== "CONSIGNMENT" && !l.consignorId);
  const ids = [...new Set(lines.map((l) => l.itemId))];
  if (!ids.length) return null;
  await tx`select pg_advisory_xact_lock(hashtextextended('reserved:' || ${companyId} || ':' || ${locationId}, 0))`;
  const reserved = new Map((await getReservedQty(companyId, ids, tx)).filter((r) => r.location_id === locationId).map((r) => [r.item_id as string, Number(r.reserved_qty)]));
  if (reserved.size === 0) return null;
  const named = lines.flatMap((l) => (l.sourceLineId ? [l.sourceLineId] : []));
  const items = await tx`
    select i.id, i.name, u.code as uom, fn_qty_on_hand(${companyId}, i.id, ${locationId})::float as on_hand,
           coalesce((select json_object_agg(p.uom_id, p.factor) from v_item_pack p where p.item_id = i.id), '{}'::json) as packs
      from item i join uom u on u.id = i.base_uom_id where i.id = any(${ids}::uuid[]) and i.is_stocked`;
  const item = new Map(items.map((i) => [i.id as string, i]));
  const takes = (own: Map<string, number>, orderLine: (l: Line) => string | null) => takesReserved(
    lines.filter((l) => item.has(l.itemId)).map((l) => ({
      itemId: l.itemId, need: l.qty * (Number(l.uomId && item.get(l.itemId)!.packs[l.uomId]) || 1), orderLineId: orderLine(l) })),
    own, (id) => ({ onHand: item.get(id)!.on_hand, reserved: reserved.get(id) ?? 0 }));
  // Enough here that nobody holds: whose order it is for makes no difference, and the open orders need not be read.
  if (!takes(new Map(), () => null).length) return null;
  const orders = await getOpenOrdersAwaitingGoods(companyId, "SALES_ORDER", tx) as unknown as { order_id: string; item_id: string; doc_no: string; location_id: string | null; outstanding: number }[];
  const of = new Map((named.length ? await tx`select id, document_id from document_line where id = any(${named}::uuid[])` : []).map((r) => [r.id as string, r.document_id as string]));
  const sources = [...new Set([...of.values(), ...(from ? [from] : [])])];
  // An invoice waiting to go out holds what it billed less what has left.
  const billed = sources.length ? await tx`
    select l.document_id, l.item_id, (sum(l.base_qty) - coalesce((
             select sum(gl.base_qty) from document g join document_line gl on gl.document_id = g.id
              where g.source_document_id = l.document_id and g.doc_type = 'DELIVERY' and g.status = 'POSTED' and gl.item_id = l.item_id), 0))::float as qty
      from document_line l join document d on d.id = l.document_id
     where d.id = any(${sources}::uuid[]) and d.company_id = ${companyId} and d.doc_type in ('SALES_INVOICE', 'FREE_GOODS') and d.to_deliver and d.status = 'POSTED'
       and l.location_id = ${locationId}
     group by l.document_id, l.item_id` : [];
  // Held per document and product, as the reservation itself is.
  const here = orders.filter((o) => !o.location_id || o.location_id === locationId);
  const own = new Map<string, number>([
    ...here.map((o) => [`${o.order_id}:${o.item_id}`, Number(o.outstanding)] as const),
    ...billed.map((b) => [`${b.document_id}:${b.item_id}`, Number(b.qty)] as const)]);
  const sourceOf = (l: Line) => (l.sourceLineId && of.get(l.sourceLineId)) || from;

  const short = takes(own, (l) => { const doc = sourceOf(l); return doc && `${doc}:${l.itemId}`; });
  if (!short.length) return null;
  const n = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });
  // Billed and still on this shelf: whatever of it has gone, with a driver or to the customer, has moved out of here.
  const waiting = await tx`
    select d.doc_no, l.item_id from document d join document_line l on l.document_id = d.id
     where d.company_id = ${companyId} and d.doc_type in ('SALES_INVOICE', 'FREE_GOODS') and d.to_deliver and d.status = 'POSTED'
       and l.location_id = ${locationId} and l.item_id = any(${short.map((s) => s.itemId)}::uuid[]) and not d.id = any(${sources}::uuid[])
     group by d.id, d.doc_no, l.item_id
    having sum(l.base_qty) > coalesce((select -sum(m.qty) from stock_movement m join document g on g.id = m.document_id
              where g.source_document_id = d.id and g.status = 'POSTED' and m.item_id = l.item_id and m.location_id = ${locationId}), 0)
     order by d.doc_no`;
  return short.map((s) => {
    const i = item.get(s.itemId)!;
    const by = [...here.filter((o) => !sources.includes(o.order_id)), ...waiting].filter((o) => o.item_id === s.itemId).map((o) => o.doc_no as string);
    return `${i.name}: ${n(s.required)} ${i.uom} needed, ${n(s.available)} free here. The rest is reserved${by.length ? ` for ${by.slice(0, 5).join(", ")}${by.length > 5 ? ` and ${by.length - 5} more` : ""}` : ""}.`;
  }).join(" ") + (pos ? " Lower the quantity. If it is for this customer's order, sell it on a sales invoice with that order chosen."
    : from ? " Lower the quantity, or close the order that holds the rest first."
    : " If this is for one of them, choose it on the form. If not, lower the quantity or close the order first.");
}
