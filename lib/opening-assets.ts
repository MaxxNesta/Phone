/**
 * Fixed assets in the opening, worked out from the register (owner,
 * 2026-12-11): register the assets, post the opening, nothing typed twice.
 *
 * Pure, so the screen shows the figure the posting writes. The register
 * loader is lib/fa-opening.ts; postOpeningBatch calls both.
 *
 * What an asset brings in is its cost and the depreciation up to the end of
 * the last whole month before the start date. That depreciation is its own
 * opening figure, where one was entered, plus the schedule for the months
 * after it: an opening figure "to August" still opens correctly on
 * 1 December, without anyone retyping it to November.
 */

export type Month = string;

export type OpeningAsset = {
  id: string; code: string; name: string;
  category: string; categoryId: string;
  /** The branch its postings go to. */
  branchId: string; branch: string;
  acquired: string; inService: string | null;
  cost: number;
  /** Depreciation carried in on the asset as one figure, through the end of a month. */
  carried: { through: Month; amount: number } | null;
  /** The schedule after that, month by month, in kyat. */
  months: [Month, number][];
  assetAccountId: string; accumAccountId: string;
};

export type AssetAtCutover =
  | { kind: "in"; accumulated: number }
  | { kind: "later" }
  | { kind: "problem"; problem: string };

const addMonths = (m: Month, n: number) => {
  const d = new Date(`${m}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};

/** The last whole month before the start date: its depreciation is in the opening. */
export const openingThrough = (cutover: string): Month => addMonths(cutover.slice(0, 7), -1);

export const monthLabel = (m: Month) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export function assetAtCutover(a: OpeningAsset, cutover: string): AssetAtCutover {
  // Bought on or after the start: its purchase is posted as itself.
  if (a.acquired >= cutover) return { kind: "later" };
  const through = openingThrough(cutover);
  if (a.carried && a.carried.through > through) {
    return { kind: "problem", problem: `its opening depreciation runs to ${monthLabel(a.carried.through)}, after ${monthLabel(through)}` };
  }
  const scheduled = a.months.reduce((s, [m, v]) => (m <= through ? s + v : s), 0);
  return { kind: "in", accumulated: round4((a.carried?.amount ?? 0) + scheduled) };
}
