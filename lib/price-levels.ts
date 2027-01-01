/** A list price: per product, level and unit (0236). `uom_id` absent on old shapes means the stock unit. */
export type LevelPrice = { item_id: string; price_level_id: string; uom_id?: string | null; price: string | number };

/** A price level (0306): the company's (branch_id null), or one branch's own prices for the level of_level_id. */
export type PriceLevel = { id: string; code: string; name: string; branch_id?: string | null; of_level_id?: string | null; not_at?: string[] | null };

/** The sale price every branch has: Retail, else the first (fn_sale_price_level). */
export const saleLevel = (levels: PriceLevel[]) => levels.find((l) => !l.branch_id && l.code === "RETAIL") ?? levels.find((l) => !l.branch_id);

/** The levels a branch uses, the company's order kept: what an invoice there may be priced at. */
export function levelsAt(levels: PriceLevel[], branchId: string | null | undefined): PriceLevel[] {
  const sale = saleLevel(levels)?.id;
  return levels.filter((l) => !l.branch_id && (l.id === sale || !(branchId && l.not_at?.includes(branchId))));
}

/** The level someone pays at a branch: the one asked for where the branch uses it, else the sale price. */
export function levelAt(levels: PriceLevel[], branchId: string | null | undefined, levelId: string | null | undefined): string | null {
  const asked = levels.find((l) => l.id === levelId), want = asked?.of_level_id ?? asked?.id;
  return (levelsAt(levels, branchId).find((l) => l.id === want) ?? saleLevel(levels))?.id ?? null;
}

/**
 * Where a price is looked for at a branch for someone on a level, first match
 * wins: the branch's own price there, its own sale price, the company's price
 * at the level, the sale price. The same rule as fn_price_chain (0306), which
 * the POS and the price guard read.
 */
export function priceChain(levels: PriceLevel[], branchId: string | null | undefined, levelId: string | null | undefined): string[] {
  const sale = saleLevel(levels)?.id, level = levelAt(levels, branchId, levelId);
  const own = (of?: string | null) => levels.find((l) => branchId && l.branch_id === branchId && l.of_level_id === of)?.id;
  return [...new Set([own(level), own(sale), level, sale].filter((x): x is string => !!x))];
}

/**
 * What one unit sells for along that chain: at the first level that prices it,
 * the unit's own price, else its pieces at that level's piece price. Past the
 * chain, any other company level's; never another branch's.
 */
export function chainPrice(prices: LevelPrice[], item: { id: string; base_uom_id?: string | null } | null | undefined,
                           levels: PriceLevel[], chain: string[], uomId?: string | null, factor = 1): number {
  if (!item) return 0;
  const base = item.base_uom_id ?? null, mine = prices.filter((p) => p.item_id === item.id);
  const rest = levels.filter((l) => !l.branch_id && !chain.includes(l.id)).map((l) => l.id);
  for (const level of [...chain, ...rest]) {
    const at = (u: string | null) => mine.find((p) => p.price_level_id === level && (p.uom_id ?? base) === u);
    const own = at(uomId || base);
    if (own) return Number(own.price);
    const piece = uomId && uomId !== base ? at(base) : undefined;
    if (piece) return Number((Number(piece.price) * factor).toFixed(2));
  }
  return 0;
}
