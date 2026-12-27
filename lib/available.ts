type Stock = { item_id: string; location_id: string; qty_on_hand: string | number };
export type ReservedRow = { item_id: string; location_id: string; reserved_qty: string | number };

/** What can still be promised at one warehouse: on hand less what open orders and invoices waiting to go out hold. Below 0 when more is promised than is there. */
export function availableAt(stock: Stock[], reserved: ReservedRow[], locationId: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of stock) if (r.location_id === locationId) m.set(r.item_id, Number(r.qty_on_hand));
  for (const r of reserved) if (r.location_id === locationId) m.set(r.item_id, (m.get(r.item_id) ?? 0) - Number(r.reserved_qty));
  return m;
}

/** One line of a sale: the pieces it takes, and the sales order line it answers, if any. */
export type Take = { itemId: string; need: number; orderLineId?: string | null };

/**
 * What a sale would take out of goods reserved for somebody else. An order's
 * own line may use the goods held for that order (`own`, by order line);
 * every other line, together, only what nobody holds. Goods the books do not
 * have at all are another question (the negative-stock one), not this.
 */
export function takesReserved(takes: Take[], own: Map<string, number>, stock: (itemId: string) => { onHand: number; reserved: number }) {
  const need = new Map<string, Map<string | null, number>>();
  for (const t of takes) {
    const by = need.get(t.itemId) ?? new Map<string | null, number>(), key = t.orderLineId || null;
    need.set(t.itemId, by.set(key, (by.get(key) ?? 0) + t.need));
  }
  return [...need].flatMap(([itemId, by]) => {
    const { onHand, reserved } = stock(itemId);
    const beyond = [...by].reduce((s, [order, n]) => s + Math.max(0, n - (order ? own.get(order) ?? 0 : 0)), 0);
    const free = Math.max(0, onHand - reserved);
    return onHand > 0 && reserved > 0 && beyond > free + 0.0001 ? [{ itemId, required: beyond, available: free }] : [];
  });
}
