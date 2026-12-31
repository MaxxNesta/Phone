"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { UOM, unitLabel } from "@/lib/uom-labels";
import { MoneyInput } from "./money-input";

type Uom = { id: string; code: string; name: string; name_my?: string | null };
/** `factor` is how many of `of` one pack holds; `of` is another pack's unit, or "" for the stock unit. */
type Pack = { key: number; uomId: string; factor: string; of: string; price: string; retail: string; barcode: string };

/**
 * A pack as typed in the chain: a carton of 30 PCS shows as 3 BOX when the
 * product also has a box of 10. The largest smaller pack that divides it
 * evenly; otherwise the stock unit.
 */
function asChain(initial: { uomId: string; factor: number }[]): { of: string; per: number }[] {
  return initial.map((p) => {
    const inner = initial
      .filter((q) => q.uomId !== p.uomId && q.factor > 1 && q.factor < p.factor)
      .sort((a, b) => b.factor - a.factor)
      .find((q) => Math.abs(p.factor / q.factor - Math.round(p.factor / q.factor)) < 1e-9);
    return inner ? { of: inner.uomId, per: Math.round(p.factor / inner.factor) } : { of: "", per: p.factor };
  });
}

/**
 * The packs an item is bought and sold in, each holding so many base units.
 *
 * The item's own unit is never one of them — it is what they convert to, its
 * factor is 1 by definition, and offering it would be a second answer to a
 * question already settled. It is excluded from the picker rather than
 * merely rejected on save, so the rule is visible before the mistake.
 *
 * Editing this list cannot disturb a posted document: every line stores the
 * factor it used, so a carton that becomes 20s next year leaves last year's
 * receipts saying 24.
 */
export function PackSizes({
  uoms, baseUomId, initial, spareParts = false, buyUomId = null, priced = true, askPrice = false, levels, layout = "grid",
}: {
  /** "rows": the product edit page (2026-11-25 preview): Unit · Holds · Of · In PCS · Barcode, one line each,
   *  the chain in one sentence, and Bought in. Other forms keep the grid. */
  layout?: "grid" | "rows";
  /** False where the product's prices are set elsewhere on the page (the edit page's price grid). */
  priced?: boolean;
  /** The new-product form: each pack also takes its default retail price; blank sells at piece price × size. */
  askPrice?: boolean;
  /** With askPrice: the names of two price lists, a box for each (the second is Retail). */
  levels?: [string, string];
  /** The unit purchase lines start in (0214); null is the stock unit. */
  buyUomId?: string | null;
  /** A spare-parts shop: a selling price per pack, and the ladder underneath. */
  spareParts?: boolean;
  uoms: Uom[];
  baseUomId: string;
  initial: { uomId: string; factor: number; price?: number | null; retailPrice?: number | null; barcode?: string | null }[];
}) {
  const pk = useTranslations("packSizes");
  const px = useTranslations("packSizesUi");
  const [packs, setPacks] = useState<Pack[]>(() => {
    const chain = asChain(initial);
    return initial.map((p, i) => ({ key: i, uomId: p.uomId, factor: String(chain[i].per), of: chain[i].of,
      price: p.price == null ? "" : String(p.price), retail: p.retailPrice == null ? "" : String(p.retailPrice), barcode: p.barcode ?? "" }));
  });
  const base = uoms.find((u) => u.id === baseUomId);
  const available = uoms.filter((u) => u.id !== baseUomId);

  const set = (key: number, patch: Partial<Pack>) =>
    setPacks((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  /** Stock units in one pack, following the chain: 3 BOX of 10 PCS is 30. NaN while incomplete. */
  const factorOf = (p: Pack, seen: number[] = []): number => {
    const n = Number(p.factor);
    if (!(n > 0) || seen.includes(p.key)) return NaN;
    if (!p.of) return n;
    const inner = packs.find((x) => x.uomId === p.of && x.key !== p.key);
    return inner ? n * factorOf(inner, [...seen, p.key]) : NaN;
  };
  /** Does `p` lead, through its chain, to the pack `key`? Offered units must not loop back. */
  const reaches = (p: Pack, key: number, seen: number[] = []): boolean => {
    if (p.key === key) return true;
    if (!p.of || seen.includes(p.key)) return false;
    const inner = packs.find((x) => x.uomId === p.of);
    return !!inner && reaches(inner, key, [...seen, p.key]);
  };
  const innerOptions = (p: Pack) => packs.filter((x) => x.uomId && x.key !== p.key && !reaches(x, p.key));
  /** Removing a pack others are counted in: they keep their size, now in stock units. */
  const remove = (key: number) => setPacks((ps) => {
    const gone = ps.find((x) => x.key === key);
    return ps.filter((x) => x.key !== key).map((x) => gone && x.of && x.of === gone.uomId
      ? { ...x, of: "", factor: String(Number(factorOf(x).toFixed(6)) || "") } : x);
  });
  const total = (p: Pack) => factorOf(p);
  const r6 = (n: number) => Number(n.toFixed(6));

  const payload = JSON.stringify(
    packs
      .filter((p) => p.uomId && total(p) > 0)
      .map((p) => ({ uomId: p.uomId, factor: r6(total(p)), price: !(askPrice || (spareParts && priced)) || p.price === "" ? null : Number(p.price),
                     ...(askPrice && levels ? { retailPrice: p.retail === "" ? null : Number(p.retail) } : {}),
                     barcode: spareParts ? p.barcode.trim() || null : null })),
  );
  const [buy, setBuy] = useState(buyUomId ?? "");
  const codeOf = (id: string) => uoms.find((u) => u.id === id)?.code ?? "?";
  const holds = (p: Pack) => (
    <span className="packgrid-qty">
      <input type="number" min="0" step="any" value={p.factor} onChange={(e) => set(p.key, { factor: e.target.value })}
             aria-label={pk("perPack")} />
      <select value={p.of} onChange={(e) => set(p.key, { of: e.target.value })} aria-label={px("countedIn")}>
        <option value="">{base?.code ?? pk("units")}</option>
        {innerOptions(p).map((x) => <option key={x.key} value={x.uomId}>{codeOf(x.uomId)}</option>)}
      </select>
      {p.of && total(p) > 0 && <span className="hint" style={{ whiteSpace: "nowrap" }}>= {n4(total(p))} {base?.code}</span>}
    </span>
  );

  if (layout === "rows") {
    // The chain in one sentence, biggest pack first: 1 BOX = 6 PACK = 36 PCS.
    const ladder = [...packs.filter((p) => p.uomId && total(p) > 0).map((p) => ({ code: codeOf(p.uomId), n: total(p) })),
                    { code: base?.code ?? "", n: 1 }].sort((a, b) => b.n - a.n);
    const chain = ladder.length > 1 ? `1 ${ladder[0].code} = ${ladder.slice(1).map((u) => `${n4(ladder[0].n / u.n)} ${u.code}`).join(" = ")}` : "";
    return (
      <div className="pk3">
        <input type="hidden" name="packs" value={payload} />
        {packs.length > 0 ? (
          <div className="pk3-grid" role="table" aria-label={px("packSizesLabel")}>
            <div className="pk3-head" role="row">
              <span>{px("colUnit")}</span><span>{px("holds")}</span><span>{px("colOf")}</span><span>{px("colIn", { code: base?.code ?? "" })}</span><span>{px("barcode")}</span><span />
            </div>
            {packs.map((p) => (
              <div key={p.key} className="pk3-row" role="row">
                <select value={p.uomId} onChange={(e) => set(p.key, { uomId: e.target.value })} aria-label={px("packUnit")}>
                  <option value="" data-hint>{px("choose")}</option>
                  {available.map((u) => <option key={u.id} value={u.id}>{u.code}</option>)}
                </select>
                <input type="number" min="0" step="any" value={p.factor} onChange={(e) => set(p.key, { factor: e.target.value })} aria-label={px("holds")} />
                <select value={p.of} onChange={(e) => set(p.key, { of: e.target.value })} aria-label={px("countedIn")}>
                  <option value="">{base?.code ?? "PCS"}</option>
                  {innerOptions(p).map((x) => <option key={x.key} value={x.uomId}>{codeOf(x.uomId)}</option>)}
                </select>
                <span className="pk3-total">{total(p) > 0 ? `${n4(total(p))} ${base?.code ?? ""}` : "—"}</span>
                <input value={p.barcode} placeholder={px("scanBox")} onChange={(e) => set(p.key, { barcode: e.target.value })} aria-label={px("packBarcode")} />
                <button type="button" className="pk3-remove" onClick={() => remove(p.key)}>{px("remove")}</button>
              </div>
            ))}
          </div>
        ) : <span className="pk3-none">Only {base?.code ?? "the stock unit"} so far.</span>}
        <div className="pk3-foot">
          <button type="button" className="pk3-add"
            onClick={() => setPacks((ps) => [...ps, { key: Date.now(), uomId: "", factor: "", of: "", price: "", retail: "", barcode: "" }])}>{px("addPack")}</button>
          {chain && <span>{chain}</span>}
        </div>
        {base && packs.some((p) => p.uomId) && (
          <label className="ie3-field pk3-buy"><span>{px("boughtIn")}</span>
            <select name="purchase_uom_id" value={buy} onChange={(e) => setBuy(e.target.value)}>
              <option value="">{base.code} (stock unit)</option>
              {packs.filter((p) => p.uomId).map((p) => <option key={p.key} value={p.uomId}>{codeOf(p.uomId)} of {total(p) > 0 ? n4(total(p)) : "?"} {base.code}</option>)}
            </select>
          </label>
        )}
      </div>
    );
  }

  return (
    <div className="field" style={{ marginTop: "0.6rem" }}>
      <label>{spareParts ? UOM.alt : pk("label")}</label>
      <input type="hidden" name="packs" value={payload} />

      {spareParts && packs.length > 0 ? (
        /* A spare-parts shop: one row a pack, the columns named once. */
        <div className={`packgrid${priced ? "" : " unpriced"}`} role="table" aria-label={pk("label")}>
          <div className="packgrid-head" role="row">
            <span>{UOM.pack}</span><span>{UOM.factor}</span>{priced && <span>{UOM.sellsAt}</span>}<span>{UOM.barcode}</span><span />
          </div>
          {packs.map((p) => (
            <div key={p.key} className="packgrid-row" role="row">
              <select value={p.uomId} onChange={(e) => set(p.key, { uomId: e.target.value })} aria-label={px("packUnit")}>
                <option value="" data-hint>{pk("chooseUnit")}</option>
                {available.map((u) => <option key={u.id} value={u.id}>{unitLabel(u)}</option>)}
              </select>
              {holds(p)}
              {priced && <MoneyInput min="0" value={p.price} placeholder={pk("pricePlaceholder")}
                     onChange={(e) => set(p.key, { price: e.target.value })} aria-label={pk("packPrice")} />}
              <input value={p.barcode} placeholder={px("scanBox")} onChange={(e) => set(p.key, { barcode: e.target.value })}
                     aria-label={px("packBarcode")} />
              <button type="button" className="ghost tiny" onClick={() => remove(p.key)}>
                {pk("remove")}
              </button>
            </div>
          ))}
        </div>
      ) : askPrice && levels && packs.length > 0 ? (
        <div className="packgrid twoprices" role="table" aria-label={pk("label")}>
          <div className="packgrid-head" role="row">
            <span>{px("colUnit")}</span><span>{px("holds")}</span><span>{levels[0]}</span><span>{levels[1]}</span><span />
          </div>
          {packs.map((p) => (
            <div key={p.key} className="packgrid-row" role="row">
              <select value={p.uomId} onChange={(e) => set(p.key, { uomId: e.target.value })} aria-label={px("packUnit")}>
                <option value="" data-hint>{pk("chooseUnit")}</option>
                {available.map((u) => <option key={u.id} value={u.id}>{u.code} · {u.name}</option>)}
              </select>
              {holds(p)}
              {(["price", "retail"] as const).map((k, i) => (
                <label key={k}><small>{levels[i]}</small>
                  <MoneyInput min="0" value={p[k]} placeholder={pk("pricePlaceholder")}
                         onChange={(e) => set(p.key, { [k]: e.target.value })} aria-label={`${pk("packPrice")}: ${levels[i]}`} /></label>
              ))}
              <button type="button" className="ghost tiny" onClick={() => remove(p.key)}>{pk("remove")}</button>
            </div>
          ))}
        </div>
      ) : packs.length === 0 ? (
        <span className="hint">
          {pk("onlyBase", { unit: base?.code ?? pk("ownUnit") })}
        </span>
      ) : (
        packs.map((p) => (
          <div key={p.key} className="packrow">
            <select value={p.uomId} onChange={(e) => set(p.key, { uomId: e.target.value })}>
              <option value="" data-hint>{pk("chooseUnit")}</option>
              {available.map((u) => (
                <option key={u.id} value={u.id}>{u.code} · {u.name}</option>
              ))}
            </select>
            <span className="packrow-eq">{pk("holds")}</span>
            {holds(p)}
            {(spareParts || askPrice) && <>
              <span className="packrow-eq">{pk("sellsAt")}</span>
              <MoneyInput min="0" value={p.price} placeholder={pk("pricePlaceholder")}
                onChange={(e) => set(p.key, { price: e.target.value })}
                aria-label={pk("packPrice")}
              />
            </>}
            <button type="button" className="ghost tiny"
                    onClick={() => remove(p.key)}>
              {pk("remove")}
            </button>
          </div>
        ))
      )}

      <button
        type="button" className="ghost tiny" style={{ marginTop: "0.4rem" }}
        onClick={() => setPacks((ps) => [...ps, { key: Date.now(), uomId: "", factor: "", of: "", price: "", retail: "", barcode: "" }])}
      >
        {pk("add")}
      </button>
      <span className="hint">
        {pk("hint", { unit: base?.code ?? pk("units") })}
      </span>
      {spareParts && base && (
        <label className="packbuy">
          <span>{UOM.buy}</span>
          <select name="purchase_uom_id" value={buy} onChange={(e) => setBuy(e.target.value)}>
            <option value="">{unitLabel(base)} · {UOM.stockUnit}</option>
            {packs.filter((p) => p.uomId).map((p) => <option key={p.key} value={p.uomId}>{codeOf(p.uomId)} of {total(p) > 0 ? n4(total(p)) : "?"} {base.code}</option>)}
          </select>
          <span className="hint">{px("purchasesStart")}</span>
        </label>
      )}
      {spareParts && base && (
        <PackLadder base={base.code} baseMy={base.name_my} packs={packs
          .filter((p) => p.uomId && total(p) > 0)
          .map((p) => ({ code: uoms.find((u) => u.id === p.uomId)?.code ?? "?", my: uoms.find((u) => u.id === p.uomId)?.name_my, factor: total(p),
                         price: p.price === "" ? null : Number(p.price) }))} />
      )}
    </div>
  );
}

const n4 = (n: number) => Number(n.toFixed(4)).toLocaleString("en-US", { maximumFractionDigits: 4 });

/**
 * The packs as boxes inside boxes, biggest outside: what one carton holds,
 * down to the unit stock is counted in. Each box says how many of the next
 * box it holds and how many stock units that is; a unit smaller than the
 * stock unit (feet on an item counted in metres) sits inside it the same way.
 */
export function PackLadder({ base, baseMy, packs }: {
  base: string;
  /** The stock unit's Myanmar name, shown first. */
  baseMy?: string | null;
  packs: { code: string; my?: string | null; factor: number; price?: number | null }[];
}) {
  const px = useTranslations("packSizesUi");
  if (packs.length === 0) return null;
  const all = [...packs, { code: base, my: baseMy, factor: 1, price: null, isBase: true }]
    .sort((a, b) => b.factor - a.factor) as { code: string; my?: string | null; factor: number; price?: number | null; isBase?: boolean }[];
  const say = (u: { code: string; my?: string | null }) => (u.my ? `${u.my} ${u.code}` : u.code);
  const level = (i: number): ReactNode => {
    const u = all[i], next = all[i + 1];
    return (
      <div className={`ladder-box${u.isBase ? " base" : ""}`}>
        <div className="ladder-head">
          <strong>1 {say(u)}</strong>
          {next && <span>= {n4(u.factor / next.factor)} {say(next)}</span>}
          {!u.isBase && next && !next.isBase && <span className="ladder-base">= {n4(u.factor)} {base}</span>}
          {!u.isBase && !next && <span className="ladder-base">= {n4(u.factor)} {base}</span>}
          {u.isBase && <span className="ladder-tag">{UOM.base}</span>}
          {u.price != null && <span className="ladder-price">{UOM.sellsAt} {n4(u.price)}</span>}
        </div>
        {next && level(i + 1)}
      </div>
    );
  };
  return <div className="ladder" aria-label={px("ladderLabel")}>{level(0)}</div>;
}
