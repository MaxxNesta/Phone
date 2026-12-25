"use client";

import { useState } from "react";
import { packSplit, type PackSize } from "@/lib/pack-split";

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

/** The unit a row starts in: the biggest pack, else pieces. */
export const biggestUnit = (packs: PackSize[], base: string) =>
  packs.reduce((top, p) => (p.factor > top.factor ? p : top), { code: base, factor: 1 }).code;

/** A stock figure in the chosen unit, with the same figure in pieces under it: "1 BOX", "= 6 PCS". */
export function UnitQty({ qty, packs, base, unit }: { qty: number; packs: PackSize[]; base: string; unit: string }) {
  const pieces = `${qty.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${base}`;
  const top = packs.find((p) => p.code === unit);
  if (!packs.length) return <>{qty.toLocaleString("en-US", { maximumFractionDigits: 2 })}</>;
  if (!top || !(qty > 0)) return <>{pieces}</>;
  return <>{packSplit(qty, packs.filter((p) => p.factor <= top.factor), base) ?? `0 ${top.code}`}<div className="subline">= {pieces}</div></>;
}

/** Which unit to read a row's stock in. Nothing to choose for an item sold only by the piece. */
export function UnitSelect({ packs, base, value, onChange, label }: {
  packs: PackSize[]; base: string; value: string; onChange: (code: string) => void; label: string;
}) {
  if (!packs.length) return null;
  return (
    <select className="stk-unit" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      {[...packs].sort((a, b) => b.factor - a.factor).map((p) => <option key={p.code} value={p.code}>{p.code}</option>)}
      <option value={base}>{base}</option>
    </select>
  );
}

/** One stock figure with its own unit select, for a page rendered on the server. */
export function StockIn({ qty, packs, base, label }: { qty: number; packs: PackSize[]; base: string; label: string }) {
  const [unit, setUnit] = useState(() => biggestUnit(packs, base));
  return <><UnitSelect packs={packs} base={base} value={unit} onChange={setUnit} label={label} />
    <UnitQty qty={qty} packs={packs} base={base} unit={unit} /></>;
}
