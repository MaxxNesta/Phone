/** Shelf life left, as bands, worst first: the same cuts as expiryBand() in lib/queries.ts. Words: inventory.life.<band>. */
export const EXPIRY_BANDS = [
  { band: "EXPIRED", upTo: -1, colour: "#D9566B", ink: "#B4283C" },
  { band: "D0_30",   upTo: 30, colour: "#E8879B", ink: "#A33049" },
  { band: "D31_60",  upTo: 60, colour: "#F0A868", ink: "#9A5316" },
  { band: "D61_90",  upTo: 90, colour: "#F2D06B", ink: "#8A6A00" },
  { band: "OVER_90", upTo: Infinity, colour: "#7FBF9B", ink: "#2F6B4F" },
] as const;

/** What share of `total` sits in each band, worst first, empty bands left out. Stock with no date is in none of them. */
export function bandShares(batches: { days: number | null; qty: number }[], total: number) {
  const dated = batches.filter((b): b is { days: number; qty: number } => b.days !== null && b.qty > 0);
  const whole = Math.max(total, dated.reduce((s, b) => s + b.qty, 0));
  return EXPIRY_BANDS.map((e, i) => ({
    band: e.band,
    share: dated.filter((b) => b.days <= e.upTo && (i === 0 || b.days > EXPIRY_BANDS[i - 1].upTo)).reduce((s, b) => s + b.qty, 0) / whole,
  })).filter((b) => b.share > 0);
}
