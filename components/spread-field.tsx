"use client";

import { Layers, Package } from "lucide-react";
import { carriageUnits, perUnitShares, type Carried } from "@/lib/pack-split";
import { HelpHint } from "./help-hint";

/**
 * How a courier's charge is spread over the goods it brought: one field for
 * the receipt, the bill and Record carriage inward alike, so all three ask
 * the same question in the same words.
 *
 *   PER    one figure for each item, multiplied by the items received
 *   EQUAL  one total, the same share on every item
 *   VALUE  one total, shared in proportion to what each item cost
 *   WEIGHT one total, shared in proportion to what each item weighs
 *
 * A fixed amount per item posts as its total shared equally — the same
 * thing, entered the other way round.
 */
export type Spread = "PER" | "EQUAL" | "VALUE" | "WEIGHT";

export const SPREAD: Record<Spread, { label: string; says: string }> = {
  PER: { label: "Fixed amount per item", says: "Type the charge for one item, or one carton where the goods come in cartons; it is multiplied by what was received." },
  EQUAL: { label: "One total, split equally", says: "Type the courier's total; every item gets the same share." },
  VALUE: { label: "One total, split by item cost", says: "Type the courier's total; dearer items carry more of it, in proportion to what they cost." },
  WEIGHT: { label: "One total, split by weight", says: "Type the courier's total; heavier items carry more of it, by the weight set on each product." },
};

/** What the engine is told: a fixed amount per item is its total, shared equally. */
export const postedSpread = (s: Spread) => (s === "PER" ? "EQUAL" : s);

/** "Per CTN or per PCS?": asked only where the goods can be counted more than one way. */
export function PerUnitField({ id, goods, value, onChange }: { id: string; goods: Carried[]; value: string; onChange: (uomId: string) => void }) {
  const units = carriageUnits(goods);
  if (units.length < 2) {
    // Packs, but none in common: a charge per carton would mean a different thing on each.
    return new Set(goods.map((g) => g.itemId)).size > 1 && goods.some((g) => g.packs.length > 0)
      ? <div className="field"><p className="hint" style={{ margin: 0 }}>These products have no full carton or box in common, so the charge is per piece. For one charge over mixed goods, &ldquo;One total, split by item cost&rdquo; is fairer.</p></div>
      : null;
  }
  return (
    <div className="field">
      <label htmlFor={id}><Package size={13} aria-hidden="true" />Charged per</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {units.map((u) => <option key={u.uomId || "base"} value={u.uomId}>{u.code ?? "piece"} · {count(u.count)} received</option>)}
      </select>
    </div>
  );
}

const count = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** The unit a fixed charge is per: the one picked while the goods still have it, else the biggest that all came whole in. */
export function perUnit(goods: Carried[], picked: string | null) {
  const units = carriageUnits(goods);
  return units.find((u) => u.uomId === picked) ?? units.find((u) => u.whole)!;
}

/** What a fixed charge comes to: the same sum the posting makes, product by product. */
export const perUnitTotal = (goods: Carried[], uomId: string, amount: number) =>
  uomId ? perUnitShares(goods, uomId, amount, 0).reduce((t, s) => t + s.amount, 0) : amount * goods.reduce((n, g) => n + g.qty, 0);

export function SpreadField({ id, value, onChange }: { id: string; value: Spread; onChange: (s: Spread) => void }) {
  return (
    <div className="field">
      <label htmlFor={id}>
        <Layers size={13} aria-hidden="true" />Spread
        <HelpHint label="How the charge is spread">
          {(Object.keys(SPREAD) as Spread[]).map((k) => <span key={k} style={{ display: "block", marginBottom: 6 }}><strong>{SPREAD[k].label}.</strong> {SPREAD[k].says}</span>)}
        </HelpHint>
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as Spread)}>
        {(Object.keys(SPREAD) as Spread[]).map((k) => <option key={k} value={k}>{SPREAD[k].label}</option>)}
      </select>
    </div>
  );
}
