import { getSalesBreakdown } from "./queries";

/**
 * Where the money came from, for the Executive dashboard's Markets tab
 * (2026-11-28): net sales, gross profit, units and invoices by the
 * customer's region and township. One breakdown by township — the sales
 * report's own, so the figures agree with it — and the regions summed from
 * it, rather than a second pass for the regions.
 */
export type MarketFig = { sales: number; gp: number; units: number; invoices: number };
export type Markets = {
  regions: Record<string, MarketFig>;
  /** Per region: township (or "city:<name>" for a city of several townships) → its figures. */
  towns: Record<string, Record<string, MarketFig>>;
  /** Per region: the figures of customers with no township. */
  noTownship: Record<string, MarketFig>;
};

const CITIES = new Set(["Mandalay", "Yangon", "Nay Pyi Taw"]);

export async function getMarkets(companyId: string, from: string, to: string): Promise<Markets> {
  const rows = await getSalesBreakdown(companyId, from, to, "township");
  const regions: Markets["regions"] = {}, towns: Markets["towns"] = {}, noTownship: Markets["noTownship"] = {};
  const zero = (): MarketFig => ({ sales: 0, gp: 0, units: 0, invoices: 0 });
  const add = (f: MarketFig, r: (typeof rows)[number]) => {
    f.sales += r.revenue - r.returned; f.gp += r.margin; f.units += r.qty; f.invoices += r.invoices;
  };
  for (const r of rows) {
    const region = r.code || "No region";
    add((regions[region] ??= zero()), r);
    const t = (r.name ?? "").trim();
    if (!t) { add((noTownship[region] ??= zero()), r); continue; }
    // A city alone (no township chosen) is drawn as its dot; no township shares a city's name.
    const key = CITIES.has(t) ? `city:${t}` : t;
    add(((towns[region] ??= {})[key] ??= zero()), r);
  }
  return { regions, towns, noTownship };
}
