/** Nobody sells more than is there, nor what is held for an order or an invoice waiting to go out (owner, 2026-12-27 and 2026-12-30). */

import type { TransactionSql } from "postgres";
import { takesReserved } from "./available";
import { isUuid } from "./input";
import { getOpenOrdersAwaitingGoods, getReservedQty } from "./queries";

/** One at a time for what is free at a warehouse, until the transaction ends. */
export const lockFree = (tx: TransactionSql, companyId: string, locationId: string) => tx`select pg_advisory_xact_lock(hashtextextended('reserved:' || ${companyId} || ':' || ${locationId}, 0))`;

type Line = { itemId: string; qty: number; uomId?: string | null; sourceLineId?: string | null; source?: string };

/**
 * Why these lines may not leave this warehouse, or be billed from it to go
 * later, or null: said with who holds the goods and what to do about it. Asked inside the posting's own
 * transaction, one posting at a time for the warehouse, so two people cannot
 * both be told that the last free piece is theirs. `from` is the order or
 * invoice a delivery is for: what that document holds is its own to take.
 * `repair` is the repair the parts are for, the same way.
 */
export async function reservedProblem(tx: TransactionSql, companyId: string, warehouse: string, given: Line[],
  { from: source = null, repair = null, pos = false, move = false }: { from?: string | null; repair?: string | null; pos?: boolean; move?: boolean } = {}): Promise<string | null> {
  // Ids as the database writes them: it reads capitals, braces and missing dashes as the same id, the lookups below would not find them and let the line through.
  if ([warehouse, source, ...given.flatMap((l) => [l.itemId, l.uomId, l.sourceLineId])].some((id) => id && !isUuid(id))) throw new Error("Could not read the lines. Reload the page and try again.");
  const locationId = warehouse.toLowerCase(), from = source?.toLowerCase() ?? null;
  // Consigned goods are somebody else's stock: orders hold the shop's own. `source` alone says so, as it does to the posting.
  const lines = given.filter((l) => l.source !== "CONSIGNMENT")
    .map((l) => ({ ...l, itemId: l.itemId.toLowerCase(), uomId: l.uomId?.toLowerCase(), sourceLineId: l.sourceLineId?.toLowerCase() }));
  const ids = [...new Set(lines.map((l) => l.itemId))];
  if (!ids.length) return null;
  await lockFree(tx, companyId, locationId);
  const reserved = new Map((await getReservedQty(companyId, ids, tx, repair)).filter((r) => r.location_id === locationId).map((r) => [r.item_id as string, Number(r.reserved_qty)]));
  const named = lines.flatMap((l) => (l.sourceLineId ? [l.sourceLineId] : []));
  const items = await tx`
    select i.id, i.name, u.code as uom, fn_qty_on_hand(${companyId}, i.id, ${locationId})::float as on_hand,
           coalesce((select json_object_agg(p.uom_id, p.factor) from v_item_pack p where p.item_id = i.id), '{}'::json) as packs
      from item i join uom u on u.id = i.base_uom_id where i.id = any(${ids}::uuid[]) and i.is_stocked`;
  const item = new Map(items.map((i) => [i.id as string, i]));
  const stocked = lines.filter((l) => item.has(l.itemId)), need = new Map<string, number>();
  const pieces = (l: Line) => l.qty * (Number(l.uomId && item.get(l.itemId)!.packs[l.uomId]) || 1);
  for (const l of stocked) need.set(l.itemId, (need.get(l.itemId) ?? 0) + pieces(l));
  const n = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const absent = [...need].filter(([id, q]) => q > item.get(id)!.on_hand + 0.0001);
  if (absent.length) return absent.map(([id, q]) => `Not enough ${item.get(id)!.name}: ${n(q)} ${item.get(id)!.uom} needed, ${n(Math.max(0, item.get(id)!.on_hand))} on hand here.`).join(" ")
    + (move ? " Lower the quantity, or receive the goods first." : " Lower the quantity, receive the goods first, or transfer them here from another warehouse.")
    + (pos || move || from || repair ? "" : " To promise goods that have not come yet, make a sales order.");
  // Enough here that nobody holds: whose order it is for makes no difference, and the open orders need not be read.
  if (![...need].some(([id, q]) => q > item.get(id)!.on_hand - (reserved.get(id) ?? 0) + 0.0001)) return null;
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

  // Billed and still on this shelf: whatever of it has gone, with a driver or to the customer, has moved out of here. Parts on a repair too: the phone has them.
  const waiting = await tx`
    select d.doc_no, l.item_id, (sum(l.base_qty) + coalesce((select sum(m.qty) from stock_movement m join document g on g.id = m.document_id
              where g.source_document_id = d.id and g.status = 'POSTED' and m.item_id = l.item_id and m.location_id = ${locationId}), 0))::float as qty from document d join document_line l on l.document_id = d.id
     where d.company_id = ${companyId} and d.doc_type in ('SALES_INVOICE', 'FREE_GOODS') and d.to_deliver and d.status = 'POSTED'
       and l.location_id = ${locationId} and l.item_id = any(${ids}::uuid[]) and not d.id = any(${sources}::uuid[])
     group by d.id, d.doc_no, l.item_id
    having sum(l.base_qty) > coalesce((select -sum(m.qty) from stock_movement m join document g on g.id = m.document_id
              where g.source_document_id = d.id and g.status = 'POSTED' and m.item_id = l.item_id and m.location_id = ${locationId}), 0)
     union all
    select h.ticket_no, h.item_id, h.qty::float from v_repair_part_held h
     where h.company_id = ${companyId} and h.location_id = ${locationId} and h.item_id = any(${ids}::uuid[]) and h.ticket_id is distinct from ${repair}::uuid
     order by 1`;
  const short = takesReserved(stocked.map((l) => { const doc = sourceOf(l); return { itemId: l.itemId, need: pieces(l), orderLineId: doc && `${doc}:${l.itemId}` }; }),
    own, (id) => ({ onHand: item.get(id)!.on_hand, reserved: reserved.get(id) ?? 0 }));
  // An order may have been promised more than there is. What another customer was already billed is not there for it either.
  for (const [itemId, required] of need) {
    const available = item.get(itemId)!.on_hand - waiting.reduce((s, w) => (w.item_id === itemId ? s + w.qty : s), 0);
    if (required > available + 0.0001 && !short.some((s) => s.itemId === itemId)) short.push({ itemId, required, available: Math.max(0, available) });
  }
  if (!short.length) return null;
  return short.map((s) => {
    const i = item.get(s.itemId)!;
    const by = [...here.filter((o) => !sources.includes(o.order_id)), ...waiting].filter((o) => o.item_id === s.itemId).map((o) => o.doc_no as string);
    return `${i.name}: ${n(s.required)} ${i.uom} needed, ${n(s.available)} free here. The rest is reserved${by.length ? ` for ${by.slice(0, 5).join(", ")}${by.length > 5 ? ` and ${by.length - 5} more` : ""}` : ""}.`;
  }).join(" ") + (pos ? " Lower the quantity. If it is for this customer's order, sell it on a sales invoice with that order chosen."
    : move ? " Lower the quantity, or close the order first."
    : from || repair ? " Lower the quantity, or close the one that holds the rest first."
    : " If this is for one of them, choose it on the form. If not, lower the quantity or close the order first.");
}
