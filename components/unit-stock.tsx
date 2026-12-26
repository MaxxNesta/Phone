"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { packSplit, type PackSize } from "@/lib/pack-split";
import { money } from "@/lib/format";

/** The same stock counted in each of the item's units: all boxes, or all packs, or all pieces. */
export function UnitStock({ qty, packs, base, labels }: {
  qty: number; packs: PackSize[]; base: string; labels: { unit: string; size: string; left: string };
}) {
  if (!packs.length || !(qty > 0)) return null;
  return (
    <table className="stk-table wide">
      <thead><tr><th>{labels.unit}</th><th className="r">{labels.size}</th><th className="r">{labels.left}</th></tr></thead>
      <tbody>
        {[...packs].sort((a, b) => b.factor - a.factor).map((p) => (
          <tr key={p.code}><td>{p.code}</td><td className="r">{p.factor.toLocaleString("en-US")} {base}</td>
            <td className="r">{packSplit(qty, [p], base) ?? `0 ${p.code} · ${qty.toLocaleString("en-US")} ${base}`}</td></tr>
        ))}
        <tr><td>{base}</td><td className="r">1</td><td className="r">{qty.toLocaleString("en-US", { maximumFractionDigits: 2 })} {base}</td></tr>
      </tbody>
    </table>
  );
}

/** The unit a page's stock is read in, chosen once above the table: "" is each product's own base unit. */
const UnitContext = createContext<{ unit: string; units: string[]; setUnit: (u: string) => void }>({ unit: "", units: [], setUnit: () => {} });

/** Gives everything inside it one choice of unit. `units` are the packs the page has, biggest first. */
export function UnitScope({ units, start = "", children }: { units: string[]; start?: string; children: ReactNode }) {
  const [unit, setUnit] = useState(start);
  const value = useMemo(() => ({ unit, units, setUnit }), [unit, units]);
  return <UnitContext.Provider value={value}>{children}</UnitContext.Provider>;
}

/** The choice itself, for the table's bar. Nothing to choose in a shop that sells only by the piece. */
export function UnitChoice() {
  const t = useTranslations("packSizesUi");
  const { unit, units, setUnit } = useContext(UnitContext);
  if (!units.length) return null;
  return (
    <select className={`dt-filter${unit ? " dt-filter-on" : ""}`} value={unit} onChange={(e) => setUnit(e.target.value)} aria-label={t("showIn")}>
      <option value="">{t("inBase")}</option>
      {units.map((u) => <option key={u} value={u}>{t("inUnit", { unit: u })}</option>)}
    </select>
  );
}

/** The same figure on one line, for a table that has its own layout: "9 CTN · 4 BTL". */
export function useUnitText() {
  const { unit } = useContext(UnitContext);
  return (qty: number, packs: PackSize[], base: string) => {
    const top = packs.find((p) => p.code === unit);
    return (top && qty > 0 && packSplit(qty, packs.filter((p) => p.factor <= top.factor), base))
      || `${qty.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${base}`;
  };
}

/**
 * A stock figure in the page's unit: "94 PCS" for noodles and "60 BTL" for
 * water in their base units; in boxes, "1 BOX" with "= 6 PCS" under it. A
 * product with no such pack stays in its base unit.
 */
export function UnitQty({ qty, packs, base }: { qty: number; packs: PackSize[]; base: string }) {
  const { unit, units } = useContext(UnitContext);
  const n = qty.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (!units.length) return <>{n}</>;
  const pieces = <>{n} <span className="uq">{base}</span></>;
  const top = packs.find((p) => p.code === unit);
  if (!top || !(qty > 0)) return pieces;
  return <>{packSplit(qty, packs.filter((p) => p.factor <= top.factor), base) ?? `0 ${top.code}`}<div className="subline">= {pieces}</div></>;
}

/** A cost per base unit, with each pack's cost under it: "1,500 / PCS", "45,000 / PKT", "270,000 / BOX"; or one pack's alone when stock is read in it. */
export function UnitCost({ cost, packs, base }: { cost: number; packs: PackSize[]; base: string }) {
  const { unit, units } = useContext(UnitContext);
  if (!units.length) return <>{money(cost)}</>;
  const pack = packs.find((p) => p.code === unit);
  return <>{money(cost * (pack?.factor ?? 1))} <span className="uq">/ {pack?.code ?? base}</span>
    {!pack && [...packs].sort((a, b) => a.factor - b.factor).map((p) => <div key={p.code} className="subline">{money(cost * p.factor)} / {p.code}</div>)}</>;
}
