type Stock = { item_id: string; location_id: string; qty_on_hand: string | number };
export type ReservedRow = { item_id: string; location_id: string; reserved_qty: string | number };

/** What can still be promised at one warehouse: on hand less what open orders and invoices waiting to go out hold. Below 0 when more is promised than is there. */
export function availableAt(stock: Stock[], reserved: ReservedRow[], locationId: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of stock) if (r.location_id === locationId) m.set(r.item_id, Number(r.qty_on_hand));
  for (const r of reserved) if (r.location_id === locationId) m.set(r.item_id, (m.get(r.item_id) ?? 0) - Number(r.reserved_qty));
  return m;
}
