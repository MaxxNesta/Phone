/**
 * The margin chart's figures (owner 2026-12-30): a phone shop earns 1–5%, a
 * wholesaler 30% and more, so the scale follows the shop.
 */

const STEPS = [8, 12, 20, 30, 40, 60, 80, 100];

/**
 * The top of the scale: high enough for every margin, but never past three
 * times the middle one, or a few covers at 40% squash all the phones flat.
 */
export function marginTop(margins: number[]): number {
  if (!margins.length) return STEPS[0];
  const sorted = [...margins].sort((a, b) => a - b);
  const want = Math.min(sorted[sorted.length - 1], 3 * sorted[Math.floor(sorted.length / 2)]);
  return STEPS.find((s) => s >= want) ?? 100;
}

/** Margin on what was delivered. Goods invoiced but not delivered have no cost yet and would read as 100%. */
export function deliveredMargin(r: { revenue: number; cost: number; marginPct: number | null; unmatched?: number }): number | null {
  if (!r.unmatched) return r.marginPct;
  const delivered = r.revenue - r.unmatched;
  return delivered > 0.5 ? ((delivered - r.cost) / delivered) * 100 : null;
}
