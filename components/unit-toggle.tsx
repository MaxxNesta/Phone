"use client";

import { Fragment, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { packSteps } from "@/lib/pack-split";

export type Pack = { uomId: string; code: string; factor: number; price?: number | null; barcode?: string | null; whole?: boolean };

type HasPacks = {
  packs?: { uomId: string; code: string; factor: string | number; price?: string | number | null; barcode?: string | null; whole?: boolean }[] | null;
  purchase_uom_id?: string | null;
};

/** An item's packs as numbers, as every form needs them. */
export function packsOf(item: HasPacks | null | undefined): Pack[] {
  return (item?.packs ?? []).map((p) => ({ uomId: p.uomId, code: p.code, factor: Number(p.factor),
    price: p.price == null ? null : Number(p.price), barcode: p.barcode ?? null, whole: !!p.whole }));
}

/**
 * The unit a line is counted in, next to its quantity, for an item that has
 * packs: "1" alone could be a piece or a box.
 */
export function LineUnit({ item, uomId }: { item: (HasPacks & { uom_code?: string }) | null | undefined; uomId?: string | null }) {
  if (!item?.packs?.length) return null;
  const code = uomId ? item.packs.find((p) => p.uomId === uomId)?.code : item.uom_code;
  return code ? <span className="line-unit">{code}</span> : null;
}

/** What one of the price beside it buys, for an item that has packs: "per PKT". */
export function PerUnit({ item, uomId }: { item: (HasPacks & { uom_code?: string }) | null | undefined; uomId?: string | null }) {
  const t = useTranslations("packSizesUi");
  if (!item?.packs?.length) return null;
  const unit = (uomId && item.packs.find((p) => p.uomId === uomId)?.code) || item.uom_code;
  return unit ? <span className="subline per-unit">{t("per", { unit })}</span> : null;
}

/** What the goods last cost, in the line's own unit: a box of 36 at 1,667 a piece is 60,000 a box. */
export function NextCost({ item, uomId }: { item: HasPacks & { uom_code?: string; next_cost?: string | number | null }; uomId?: string | null }) {
  const t = useTranslations("packSizesUi");
  const cost = Number(item.next_cost) || 0;
  if (!(cost > 0)) return <>&mdash;<span className="subline per-unit">{t("noCost")}</span></>;
  return <>{priceInUnit(packsOf(item), null, uomId, cost).toLocaleString("en-US", { maximumFractionDigits: 2 })}<PerUnit item={item} uomId={uomId} /></>;
}

/** An item's units in one line under the unit picker: "1 BOX = 5 PKT = 30 PCS". One pack says it already. */
export function UnitSteps({ packs, base }: { packs: { code: string; factor: string | number }[] | null | undefined; base?: string }) {
  if (!base || (packs ?? []).length < 2) return null;
  return <span className="subline per-unit">{packSteps(packs!.map((p) => ({ code: p.code, factor: Number(p.factor) })), base)}</span>;
}

/** The pack a scanned code names, if it is one of this item's pack barcodes. */
export function packByBarcode(item: HasPacks | null | undefined, code: string): string | null {
  const t = code.trim();
  return t ? packsOf(item).find((p) => p.barcode === t)?.uomId ?? null : null;
}

/**
 * The unit a new line starts in, and its price: a scanned pack; else, buying,
 * the product's buying unit (oil by the DRUM); else the stock unit.
 * `price` is the stock-unit price the form would have used.
 */
export function startLine(item: HasPacks | null | undefined, price: number,
                          o: { uomId?: string | null; buying?: boolean }): { uomId: string | null; price: number } {
  const packs = packsOf(item);
  const want = o.uomId ?? (o.buying ? item?.purchase_uom_id ?? null : null);
  if (!want || !packs.some((p) => p.uomId === want)) return { uomId: null, price };
  return { uomId: want, price: priceInUnit(packs, null, want, price, o.buying ? null : price) };
}

/**
 * A line's price after its unit changes. Selling, a pack with its own price
 * (0213) takes it, and otherwise the list price per piece times the pack.
 * Buying, or with no list price, the price per piece is kept and scaled.
 */
export function priceInUnit(packs: Pack[], from: string | null | undefined, to: string | null | undefined,
                            price: number, listPrice?: number | null): number {
  const f = (id: string | null | undefined) => (id ? packs.find((p) => p.uomId === id)?.factor ?? 1 : 1);
  if (listPrice != null) {
    const own = to ? packs.find((p) => p.uomId === to)?.price : null;
    if (own != null) return Number(own);
    if (listPrice > 0) return round(listPrice * f(to));
  }
  return round((price / f(from)) * f(to));
}

/**
 * Which unit a line is counted in.
 *
 * A dropdown hid the decision: a tester buying by the carton could not see
 * that cartons were available, and "10" on a line is meaningless until the
 * unit beside it is visible. Buttons put every option on the screen at
 * once, so the choice is made rather than discovered.
 *
 * Past three or four packs the buttons stop fitting and stop helping, so
 * the control falls back to the select it replaced. The decision is the
 * same either way; only the affordance changes.
 *
 * The buttons carry the unit and nothing else. An earlier version put the
 * factor on the button — "CTN 10" — which reads as ten cartons, the one
 * thing it does not mean. The relationship is a sentence, so it is written
 * as one underneath, and once a quantity is typed it stops being a rule
 * about cartons and becomes this line's own arithmetic: 10 CTN = 100 PCS.
 */
export function UnitToggle({
  base, packs, value, onChange, onAddPack, disabled, label, qty, dropdown,
}: {
  /** A select however few the units, where room is short: the item popup. */
  dropdown?: boolean;
  /** The item's own unit — always an option, always first. */
  base: { uomId: string; code: string };
  packs: Pack[];
  /** null or "" means the base unit. */
  value: string | null | undefined;
  onChange: (uomId: string | null) => void;
  /** Opens the inline pack builder. Omitted where a pack cannot be added. */
  onAddPack?: () => void;
  disabled?: boolean;
  label?: string;
  /** What is typed on this line, so the echo can show where it lands. */
  qty?: number;
}) {
  const options = [{ uomId: "", code: base.code, factor: 1 }, ...packs];
  const current = value || "";

  if (disabled) {
    const picked = options.find((o) => o.uomId === current) ?? options[0];
    return <span className="code" style={{ color: "var(--muted)" }}>{picked.code}</span>;
  }

  if (dropdown || options.length > 4) {
    return (
      <select value={current} onChange={(e) => onChange(e.target.value || null)}
              aria-label={label ?? "Unit"}>
        {options.map((o) => (
          <option key={o.uomId || "base"} value={o.uomId}>
            {o.code}{o.factor > 1 ? ` (${o.factor})` : ""}
          </option>
        ))}
        {onAddPack && <option value="__add">+ pack size…</option>}
      </select>
    );
  }

  const picked = options.find((o) => o.uomId === current) ?? options[0];

  return (
    <span className="unitpick">
      <span className="unittoggle" role="group" aria-label={label ?? "Unit"}>
        {options.map((o) => (
          <button
            key={o.uomId || "base"}
            type="button"
            className={o.uomId === current ? "on" : ""}
            aria-pressed={o.uomId === current}
            title={o.factor > 1
              ? `1 ${o.code} = ${o.factor} ${base.code}`
              : `Counted in ${o.code}`}
            onClick={() => onChange(o.uomId || null)}
          >
            {o.code}
          </button>
        ))}
        {onAddPack && (
          <button type="button" className="add" onClick={onAddPack}
                  title="Define a pack for this item">+</button>
        )}
      </span>
      {picked.factor !== 1 && (
        <span className="unitecho">
          {qty && qty > 0
            ? `${qty} ${picked.code} = ${round(qty * picked.factor)} ${base.code}`
            : `1 ${picked.code} = ${picked.factor} ${base.code}`}
        </span>
      )}
    </span>
  );
}

/**
 * Every unit of a product side by side, as Give free has them: a carton and
 * three pieces go in without opening anything twice. Each unit is its own line.
 */
export function UnitSteppers({ base, packs, qty, onSet, label, beside, max }: {
  base: { code: string }; packs: Pack[];
  /** What a unit stands at, as typed; "" is the product's own unit. */
  qty: (uomId: string) => string;
  /** done: finished with this unit (a button, or the box left), so an empty one may go. */
  onSet: (uomId: string, qty: string, done: boolean) => void;
  /** The product, for a screen reader. */
  label: string;
  /** What stands at the end of each unit's own row, such as its price. Given, the units go one under another. */
  beside?: (uomId: string, code: string) => React.ReactNode;
  max?: (uomId: string) => number;
}) {
  const tg = useTranslations("giveOut");
  // What is being typed, kept as typed: "0." is on its way to 0.5.
  const [typing, setTyping] = useState<{ uomId: string; text: string } | null>(null);
  const units = [...[...packs].sort((a, b) => b.factor - a.factor), { uomId: "", code: base.code }];
  return (
    <span className={beside ? "ust ust-rows" : "ust"}>
      {units.map((u) => {
        const shown = typing?.uomId === u.uomId ? typing.text : qty(u.uomId), n = Number(shown) || 0;
        const step = (by: number) => { setTyping(null); onSet(u.uomId, String(round(Math.max(0, n + by))), true); };
        const one = (
          <span className={`ust-one${n > 0 ? " on" : ""}`}>
            <button type="button" className="ust-b" aria-label={tg("less", { unit: u.code, item: label })} disabled={n <= 0} onClick={() => step(-1)}><Minus size={13} aria-hidden="true" /></button>
            <label><input className="ust-i" inputMode="decimal" value={shown} placeholder="0" aria-label={`${label}, ${u.code}`} onFocus={(e) => e.target.select()}
              onChange={(e) => { const v = e.target.value.replace(/[^\d.]/g, ""); setTyping({ uomId: u.uomId, text: v }); onSet(u.uomId, v, false); }}
              onBlur={() => { if (typing) { setTyping(null); onSet(u.uomId, typing.text, true); } }} /><small>{u.code}</small></label>
            <button type="button" className="ust-b" aria-label={tg("more", { unit: u.code, item: label })} disabled={max ? n + 1 > max(u.uomId) : false} onClick={() => step(1)}><Plus size={13} aria-hidden="true" /></button>
          </span>
        );
        return beside ? <span key={u.uomId || "base"} className="ust-row">{one}{beside(u.uomId, u.code)}</span> : <Fragment key={u.uomId || "base"}>{one}</Fragment>;
      })}
    </span>
  );
}

/** Trailing zeros help nobody read a quantity. */
const round = (n: number) => Number(n.toFixed(2));

/**
 * Define a pack without leaving the voucher. Hitting a missing pack size
 * mid-document otherwise means abandoning it, editing the item, and
 * starting again — which is where the entry gets abandoned instead.
 */
export function AddPackInline({
  base, uoms, taken, onCancel, onSave, pending,
}: {
  base: { uomId: string; code: string };
  uoms: { id: string; code: string; name: string }[];
  /** Units already used by this item, including its base. */
  taken: string[];
  onCancel: () => void;
  onSave: (uomId: string, factor: number) => void;
  pending?: boolean;
}) {
  const free = uoms.filter((u) => !taken.includes(u.id) && u.id !== base.uomId);
  const [uomId, setUomId] = useState(free[0]?.id ?? "");
  const [factor, setFactor] = useState("");

  if (free.length === 0) {
    return (
      <span className="hint">
        Every unit is already a pack for this item. Add another under Units.
      </span>
    );
  }

  const n = Number(factor);
  const ok = uomId && Number.isFinite(n) && n > 0;

  return (
    <span className="addpack">
      1
      <select value={uomId} onChange={(e) => setUomId(e.target.value)} aria-label="Pack unit">
        {free.map((u) => <option key={u.id} value={u.id}>{u.code}</option>)}
      </select>
      =
      <input type="number" min="0" step="any" value={factor} inputMode="decimal"
             onChange={(e) => setFactor(e.target.value)}
             aria-label={`How many ${base.code}`} placeholder="10" />
      {base.code}
      <button type="button" disabled={!ok || pending}
              onClick={() => ok && onSave(uomId, n)}>
        {pending ? "Saving…" : "Add"}
      </button>
      <button type="button" className="ghost tiny" onClick={onCancel}>Cancel</button>
    </span>
  );
}
