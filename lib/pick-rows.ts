/**
 * The picking paper's arithmetic: the chosen invoices' goods, each product
 * once, added up in the units they were sold in. The warehouse takes out 5
 * cartons and never sees that it was 2 and 3.
 */

import { soldUnits, unitParts, type SoldLine } from "./pack-split";

export type PaperLang = "en" | "my";
export type PickUnit = { code: string; en: string; my: string };
export type PickItem = {
  id: string; code: string; en: string; my: string; group: string;
  base: PickUnit;
  /** Every unit it may be sold in. `standard`: the shop's own dozen, not a pack this product comes in. */
  packs: (PickUnit & { factor: number; standard: boolean })[];
};
export type PickLine = SoldLine & { lineId: string; itemId: string };
export type PickRow = {
  item: PickItem;
  /** Biggest unit first. `whole`: loose pieces that make full packs, said in packs. */
  units: { n: number; unit: PickUnit; whole: { n: number; unit: PickUnit }[] }[];
  /** The first of its category: the paper draws a heavier line above it. */
  first: boolean;
};

export function pickRows(lines: PickLine[], items: Record<string, PickItem>): PickRow[] {
  const by = new Map<string, PickLine[]>();
  for (const l of lines) by.set(l.itemId, [...(by.get(l.itemId) ?? []), l]);
  const rows = [...by].flatMap(([id, own]) => {
    const item = items[id];
    if (!item) return [];
    const comesIn = item.packs.filter((p) => !p.standard);
    const units = soldUnits(own).map((u) => {
      const parts = unitParts(u.n * u.factor, comesIn);
      const packed = parts.some((p) => (p.pack?.factor ?? 1) > u.factor + 1e-6);
      return {
        n: u.n, unit: item.packs.find((p) => p.code === u.unit) ?? (item.base.code === u.unit ? item.base : { code: u.unit, en: u.unit, my: u.unit }),
        whole: packed ? parts.map((p) => ({ n: p.qty, unit: p.pack ?? item.base })) : [],
      };
    });
    return [{ item, units, first: false }];
  }).sort((a, b) => a.item.group.localeCompare(b.item.group) || a.item.code.localeCompare(b.item.code));
  rows.forEach((r, i) => { r.first = i > 0 && rows[i - 1].item.group !== r.item.group; });
  return rows;
}

/** What a full pack holds, step by step: "1x6x30" for a box of 6 packets of 30. Empty with no packs. */
export function packSize(packs: { factor: number; standard?: boolean }[]): string {
  const sizes = packs.filter((p) => !p.standard).map((p) => p.factor).filter((f) => f > 1).sort((a, b) => b - a);
  const steps: number[] = [];
  let at = sizes[0];
  for (const f of sizes.slice(1)) {
    const per = at / f;
    if (per > 1 && Math.abs(per - Math.round(per)) < 1e-9) { steps.push(Math.round(per)); at = f; }
  }
  return sizes.length ? ["1", ...steps, at.toLocaleString("en-US", { maximumFractionDigits: 2, useGrouping: false })].join("x") : "";
}
