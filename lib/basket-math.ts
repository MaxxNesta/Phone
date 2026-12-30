/** Gift baskets, worked out the same way on the page and on the server: which goods stay good long enough, what a count costs, and which packs it opens. */

import { shelfUnits, type PackSize } from "./pack-split";

/**
 * Goods have to stay good this long after the last day the baskets sell, so nobody is given food about to go off.
 * shortcut: one figure for every basket, make it a field when a shop asks for another.
 */
export const KEEP_DAYS = 60;

/** Goods that expire before this day stay out. With no date to sell until, or one gone by, only what has expired already. */
export function freshUntil(sellUntil: string | null, today: string): string {
  const d = new Date(`${sellUntil && sellUntil >= today ? sellUntil : today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (sellUntil && sellUntil >= today ? KEEP_DAYS : 1));
  return d.toISOString().slice(0, 10);
}

export type Layer = { qty: number; /** Per piece; null for someone who may not see costs. */ cost: number | null; expiry: string | null };

/** Goods at one place, as far as a basket is concerned. */
export type Goods = { onHand: number; reserved: number; layers: Layer[] };

/** What may go in: pieces nobody holds that stay good long enough, the layers they come from, and how many expire too soon and when the first of them does. */
export function mayGoIn(g: Goods, until: string): { free: number; layers: Layer[]; soon: { qty: number; expiry: string } | null } {
  const late = g.layers.filter((l) => l.expiry && l.expiry < until), layers = g.layers.filter((l) => !late.includes(l));
  const sum = (x: Layer[]) => Math.round(x.reduce((t, l) => t + l.qty, 0) * 10000) / 10000;
  return {
    free: Math.max(0, Math.round(Math.min(sum(layers), g.onHand - g.reserved) * 10000) / 10000), layers,
    soon: late.length ? { qty: sum(late), expiry: late.reduce((m, l) => (l.expiry! < m ? l.expiry! : m), late[0].expiry!) } : null,
  };
}

/** How many baskets the goods here are enough for, and what runs out first. `each` is what one basket takes, in pieces. */
export function enoughFor(lines: { name: string; each: number; free: number }[]): { n: number; first: string | null } {
  let n = lines.length ? Infinity : 0, first: string | null = null;
  for (const l of lines) {
    const can = l.each > 0 ? Math.floor(l.free / l.each + 1e-6) : 0;
    if (can < n) { n = can; first = l.name; }
  }
  return { n, first };
}

/** What the next `pieces` off this shelf cost, oldest first as the ledger takes them, and the first of them to expire. Null cost when it is not known or not theirs to see. */
export function takeLayers(layers: Layer[], pieces: number): { cost: number | null; expiry: string | null } {
  let left = pieces, cost: number | null = 0, expiry: string | null = null;
  for (const l of layers) {
    if (left <= 1e-6) break;
    const n = Math.min(left, l.qty);
    left -= n;
    cost = cost === null || l.cost === null ? null : cost + n * l.cost;
    if (l.expiry && (!expiry || l.expiry < expiry)) expiry = l.expiry;
  }
  // More than is here: the rest at what the last of them cost, so the figure still says what a basket comes to.
  const last = layers[layers.length - 1];
  if (left > 1e-6 && cost !== null) cost = last?.cost != null ? cost + left * last.cost : null;
  return { cost, expiry };
}

/** Packs that have to be opened to take these pieces: "2 CTN". Null when what is loose is enough. */
export function opensPacks(shelf: Record<string, number>, packs: PackSize[], base: string, pieces: number): { code: string; n: number }[] {
  const at = [...packs, { code: base, factor: 1 }].filter((p) => (shelf[p.code] ?? 0) > 0)
    .map((p) => ({ kind: "MOVE" as const, qty: shelf[p.code] * p.factor, factor: p.factor }));
  const after = shelfUnits([...at, { kind: "MOVE", qty: -pieces, factor: 1 }], packs, base);
  return packs.filter((p) => p.factor > 1).sort((a, b) => b.factor - a.factor)
    .map((p) => ({ code: p.code, n: (shelf[p.code] ?? 0) - (after[p.code] ?? 0) })).filter((p) => p.n > 0);
}
