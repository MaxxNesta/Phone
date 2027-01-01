/**
 * One product in several units on a document: a box and three pieces are two
 * lines, typed side by side on the first of them (UnitSteppers, 2027-01-01).
 */
type UnitLine = { key: number | string; itemId: string; qty: string | number; uomId?: string | null };

/** The lines one set of steppers stands for. `mine` leaves out what it may not touch: another document's lines, serial numbers. */
export const linesOfItem = <L extends UnitLine>(lines: L[], itemId: string, mine: (l: L) => boolean) =>
  lines.filter((l) => l.itemId === itemId && mine(l));

/** What a unit stands at. "" is the product's own unit. */
export const unitQty = <L extends UnitLine>(own: L[], uomId: string) => {
  const l = own.find((x) => (x.uomId || "") === uomId);
  return l ? String(l.qty) : "";
};

/**
 * The lines after one unit's quantity changes, or null when the unit has no
 * line yet and the form must add one. Emptied and `done`, a line goes, unless
 * it is the product's last.
 */
export function withUnitQty<L extends UnitLine>(lines: L[], own: L[], uomId: string, qty: string, done: boolean): L[] | null {
  const at = own.find((l) => (l.uomId || "") === uomId);
  if (!at) return Number(qty) > 0 ? null : lines;
  if (done && !(Number(qty) > 0) && own.some((l) => l !== at && Number(l.qty) > 0)) return lines.filter((l) => l.key !== at.key);
  return lines.map((l) => (l.key === at.key ? { ...l, qty: (typeof l.qty === "number" ? Number(qty) || 0 : qty) as L["qty"] } : l));
}

/** A product's lines kept together, where its first one stands. */
export function together<L extends UnitLine>(lines: L[], itemId: string, mine: (l: L) => boolean): L[] {
  const own = linesOfItem(lines, itemId, mine);
  if (own.length < 2) return lines;
  return lines.flatMap((l) => (l === own[0] ? own : own.includes(l) ? [] : [l]));
}
