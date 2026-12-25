/** One of an item's packs: how many pieces it holds. */
export type PackSize = { code: string; factor: number };

/**
 * A count of pieces as the shelf reads: 1 box = 5 packs = 30 pieces makes 100
 * pieces "3 BOX · 1 PKT · 4 PCS". Biggest pack first. Null when it makes no
 * whole pack, or the stock is below zero: the piece count already says it.
 */
export function packSplit(qty: number, packs: PackSize[], base: string): string | null {
  let left = qty;
  const parts: string[] = [];
  for (const p of [...packs].sort((a, b) => b.factor - a.factor)) {
    if (!(p.factor > 1)) continue;
    const n = Math.floor(left / p.factor + 1e-9);
    if (n <= 0) continue;
    parts.push(`${n.toLocaleString("en-US")} ${p.code}`);
    left = Math.round((left - n * p.factor) * 10000) / 10000;
  }
  if (!parts.length) return null;
  if (left > 0) parts.push(`${left.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${base}`);
  return parts.join(" · ");
}

/**
 * What the biggest pack holds, step by step: "1 BOX = 5 PKT = 30 PCS". A pack
 * that does not divide the biggest one evenly is left out of the line. Null
 * for an item with no packs.
 */
export function packSteps(packs: PackSize[], base: string): string | null {
  const [top, ...rest] = [...packs].filter((p) => p.factor > 1).sort((a, b) => b.factor - a.factor);
  if (!top) return null;
  const n = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: 2 });
  const steps = rest.map((p) => ({ code: p.code, per: top.factor / p.factor }))
    .filter((p) => p.per > 1 && Math.abs(p.per - Math.round(p.per)) < 1e-9);
  return [`1 ${top.code}`, ...steps.map((p) => `${n(p.per)} ${p.code}`), `${n(top.factor)} ${base}`].join(" = ");
}

/** What is left of one purchase, in pieces, and the pack it was bought in: 1 by the piece, null when nobody said. */
export type LotLeft = { qty: number; factor: number | null };

/**
 * Stock in one figure per unit, as it was bought: 2 cartons, 3 boxes and 10
 * pieces stay that, not regrouped into 3 cartons. An opened carton shows as
 * the boxes and pieces left in it. The figures always add up to the pieces.
 */
export function unitCounts(lots: LotLeft[], packs: PackSize[], base: string): Record<string, number> {
  const bySize = packs.filter((p) => p.factor > 1).sort((a, b) => b.factor - a.factor);
  const out: Record<string, number> = {};
  const add = (code: string, n: number) => { if (n) out[code] = Math.round(((out[code] ?? 0) + n) * 10000) / 10000; };
  for (const lot of lots) {
    let left = lot.qty;
    for (const p of bySize) {
      if (lot.factor !== null && p.factor > lot.factor) continue;
      const n = Math.max(0, Math.floor(left / p.factor + 1e-9));
      add(p.code, n);
      left -= n * p.factor;
    }
    add(base, left);
  }
  return out;
}
