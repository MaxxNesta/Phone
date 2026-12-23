"use client";

import { useActionState, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ActionResult } from "@/lib/actions";
import { PackSizes } from "./pack-sizes";
import { PartNumbers, type PartNo } from "./part-numbers";
import { ItemPhotoRow, type PhotoInfo } from "./item-photo-row";
import { HelpHint } from "./help-hint";
import { VariantTable } from "./variant-table";
import { useNotice } from "@/components/toast";
import { useTranslations } from "next-intl";
import { BarcodeList, type ExtraBarcode } from "./barcode-list";

export type EditorVariant = {
  id: string; code: string; name: string; nameCustom: boolean; barcode: string; isActive: boolean; weightKg: string;
  parts: { a: string; o: string }[];
  /** The picture it shows (its colour's, else the model's). */
  photo: string | null;
  photoInfo: PhotoInfo;
  /** The option photos belong to (usually the colour). */
  colour: { id: string; name: string } | null;
  /** Today's price at each level, in the levels' order; "" when not set. */
  prices: string[];
  partNumbers: PartNo[] | null;
};

export type EditorItem = {
  id: string; code: string; name: string; barcode: string;
  /** The other barcodes it answers to (0272). */
  extraBarcodes: ExtraBarcode[];
  /** The name was typed rather than made from the options: kept as it is. */
  nameCustom: boolean;
  /** kg per unit, for freight split by weight; "" when not set. */
  weightKg: string;
  isActive: boolean; isStocked: boolean; identity: string;
  uom: string; brand: string | null; category: string;
  /** A product that varies: what all variants share, the variants in a table below. */
  isModel: boolean;
  nameMy: string; shortName: string; brandId: string; uomId: string; ownPhoto: string | null;
  /** Whose photo shows and why: the model's default, a colour's own (2026-11-25). */
  photoInfo: PhotoInfo;
  packs: { uomId: string; factor: number; price?: number | null; barcode?: string | null }[];
  /** The unit purchases start in (0214). */
  buyUomId: string | null;
  partNumbers: PartNo[] | null;
  /** Packs and unit conversion in use (lib/features.ts unitPacksOn), or packs already on this product. */
  unitPacks: boolean;
  /** Stock or a document already counts in the unit (this product or a variant): it cannot change. */
  unitLocked: boolean;
  brands: { id: string; code: string; name: string }[];
  uoms: { id: string; code: string; name: string }[];
  /** Today's price per level: the stock unit's, and each pack's by unit id (0236). Read only here. */
  levels: { id: string; name: string; price: string; packs?: Record<string, string> }[];
  variants: EditorVariant[];
  /** The variant to open on arrival (a variant's own address lands here). */
  openVariant: string | null;
};

/** One section: a heading over its fields (2026-12-06 layout). */
function Sec({ title, sub, children, onChange }: { title: string; sub?: string; children: ReactNode; onChange?: () => void }) {
  return (
    <section className="ie4-sec" onChange={onChange}>
      <h2>{title}{sub && <small>{sub}</small>}</h2>
      <div className="ie3-body">{children}</div>
    </section>
  );
}

/** A value that is shown, not typed: on the line of the fields beside it, dashed. */
function ReadOnly({ label, value, note, mono }: { label: string; value: string; note?: string; mono?: boolean }) {
  return (
    <div className="ie3-field ie3-ro">
      <span>{label}</span>
      <output className={mono ? "mono" : undefined}>{value}</output>
      {note && <small>{note}</small>}
    </div>
  );
}

const fmtPrice = (v: string) => (v !== "" ? Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }) : null);

/**
 * A product's editor, a model or a plain one (2026-12-06, owner-approved
 * preview): what it is and how it is sold on the left, the photo, today's
 * prices and what is still missing on the right. Master data only: stock,
 * IMEIs, cost and purchases are Inventory's, one link away; prices are read
 * here and set only in Price levels. A model's variants follow, one table,
 * each row opening into its own small form.
 */
export function ItemEditor({ item, action, tracking, photosOn }: {
  item: EditorItem; action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  /** The product's tracking and warranty fields, saved with the rest. */
  tracking?: ReactNode;
  /** The Product photos add-on: without it there is no picker. */
  photosOn: boolean;
}) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action as never, null);
  const t = useTranslations("itemEditor");
  useNotice(state);
  const isModel = item.isModel;
  const variantCount = item.variants.length;
  // Pack sizes, part numbers, tracking and the photo keep their own state; any change to them counts.
  const [touched, setTouched] = useState(false);
  const [resetKey, setResetKey] = useState(0);

  const start = () => ({
    name: item.name, code: item.code, barcode: item.barcode, active: item.isActive, weightKg: item.weightKg,
    nameMy: item.nameMy, shortName: item.shortName, brandId: item.brandId, uomId: item.uomId,
  });
  const [f, setF] = useState(start);
  useEffect(() => { setF(start()); setTouched(false); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [item]);
  useEffect(() => { if (state && "ok" in state) router.refresh(); }, [state, router]);

  const dirty = touched || JSON.stringify(f) !== JSON.stringify(start());
  const valid = f.name.trim() !== "" && f.code.trim() !== "";
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const touch = () => setTouched(true);
  const priceHref = `/items/prices?q=${encodeURIComponent(item.code)}`;

  // What is still missing before it sells cleanly (the same rules as the Products list).
  const live = item.variants.filter((v) => v.isActive);
  const checks: [string, boolean, ReactNode?][] = [
    [t("category"), true],
    [isModel ? t("priceEveryVariant") : t("sellingPrice"),
      isModel ? live.every((v) => v.prices[0] !== "") : (item.levels[0]?.price ?? "") !== "",
      <Link key="p" href={priceHref}>{t("setInLevels")} →</Link>],
    ...(photosOn ? [[t("photo"), isModel ? Boolean(item.ownPhoto) || live.every((v) => v.photo) : Boolean(item.ownPhoto)] as [string, boolean]] : []),
    [isModel ? t("barcodeEveryVariant") : t("barcode"), isModel ? live.every((v) => v.barcode) : f.barcode.trim() !== ""],
  ];
  const units = [{ id: "", code: item.uom, factor: 1 },
    ...[...item.packs].sort((a, b) => a.factor - b.factor)
      .map((p) => ({ id: p.uomId, code: item.uoms.find((u) => u.id === p.uomId)?.code ?? "?", factor: p.factor }))];
  const stockHref = `/items/stock?q=${encodeURIComponent(item.code)}`;

  return (
    <div className="ie3 ie4">
      <form action={formAction}>
        <input type="hidden" name="id" value={item.id} />
        <input type="hidden" name="name" value={f.name} />
        <input type="hidden" name="name_custom" value={item.nameCustom ? "1" : "0"} />
        <input type="hidden" name="code" value={f.code} />
        <input type="hidden" name="barcode" value={f.barcode} />
        {!isModel && <input type="hidden" name="weight_kg" value={f.weightKg} />}
        <input type="hidden" name="is_active" value={f.active ? "1" : "0"} />
        <input type="hidden" name="name_my" value={f.nameMy} />
        <input type="hidden" name="short_name" value={f.shortName} />
        <input type="hidden" name="brand_id" value={f.brandId} />
        <input type="hidden" name="base_uom_id" value={f.uomId} />
        {item.isStocked && <input type="hidden" name="is_stocked" value="on" />}
        <input type="hidden" name="return_to" value={`/items/${item.id}/edit`} />

        <header className="ie3-head">
          <div>
            <span className="ie4-kind">{isModel ? t("modelKind", { n: variantCount }) : t("product")}</span>
            <h1>{f.name || t("untitled")} <span className={`ie3-badge${f.active ? "" : " off"}`}>{f.active ? t("active") : t("inactive")}</span></h1>
            <p><span className="mono">{item.code}</span> · {item.category}{item.brand ? ` · ${item.brand}` : ""}</p>
          </div>
          <div className="ie3-acts">
            <span className="ie3-dirty" aria-live="polite">{dirty ? t("unsaved") : ""}</span>
            <Link className="ie3-btn ghost" href="/products">{t("back")}</Link>
            <button type="button" className="ie3-btn" disabled={!dirty}
              onClick={() => { setF(start()); setTouched(false); setResetKey((k) => k + 1); }}>{t("cancel")}</button>
            <button type="submit" className="ie3-btn primary" disabled={pending || !dirty || !valid}>
              {pending ? t("saving") : isModel ? t("saveModel") : t("saveProduct")}
            </button>
          </div>
        </header>

        <div className="ie4-grid">
          <div className="ie4-main">
            <Sec title={isModel ? t("sharedBy", { n: variantCount }) : t("whatItIs")}>
              <div className="ie3-grid">
                <label className="ie3-field wide">
                  <span>{isModel ? t("modelName") : t("name")}</span>
                  <input value={f.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} />
                </label>
                {isModel ? <ReadOnly label={t("modelCode")} value={item.code} mono /> : (
                  <label className="ie3-field">
                    <span>Item code</span>
                    <input value={f.code} className="mono" style={{ textTransform: "uppercase" }} onChange={(e) => set({ code: e.target.value })} />
                  </label>
                )}
                <label className="ie3-field"><span>{t("nameMy")}</span>
                  <input value={f.nameMy} placeholder={t("optional")} onChange={(e) => set({ nameMy: e.target.value })} /></label>
                <label className="ie3-field"><span>{t("shortName")}</span>
                  <input value={f.shortName} placeholder={t("optional")} onChange={(e) => set({ shortName: e.target.value })} /></label>
                <ReadOnly label={t("category")} value={item.category} />
                <label className="ie3-field"><span>Brand</span>
                  <select value={f.brandId} onChange={(e) => set({ brandId: e.target.value })}>
                    <option value="">{t("none")}</option>
                    {item.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select></label>
                <label className="ie3-field"><span>{t("status")}</span>
                  <select value={f.active ? "1" : "0"} onChange={(e) => set({ active: e.target.value === "1" })}>
                    <option value="1">{t("active")}</option><option value="0">{t("inactive")}</option>
                  </select></label>
              </div>
            </Sec>

            {!isModel && (
              <Sec key={`b${resetKey}`} title="Barcodes" sub="Scan any of them and this product is found" onChange={touch}>
                <BarcodeList first={f.barcode} extras={item.extraBarcodes} code={item.code} itemId={item.id}
                  onFirst={(v) => set({ barcode: v })} />
              </Sec>
            )}

            <Sec key={`t${resetKey}`} title={t("howSold")} sub={isModel ? t("forAll", { n: variantCount }) : undefined} onChange={touch}>
              <div className="ie3-grid">
                {item.unitLocked
                  ? <ReadOnly label="Unit" value={item.uoms.find((u) => u.id === f.uomId)?.code ?? item.uom} note={t("unitFixed")} />
                  : (
                    <label className="ie3-field"><span>Unit</span>
                      <select value={f.uomId} onChange={(e) => set({ uomId: e.target.value })}>
                        {item.uoms.map((u) => <option key={u.id} value={u.id}>{u.code} · {u.name}</option>)}
                      </select></label>
                  )}
                {!isModel && (
                  <label className="ie3-field">
                    <span>{t("weight")} <HelpHint label={t("aboutWeight")}>{t("weightHint")}</HelpHint></span>
                    <input value={f.weightKg} type="number" inputMode="decimal" min="0" step="any" placeholder={t("weightPh")}
                      onChange={(e) => set({ weightKg: e.target.value })} />
                  </label>
                )}
              </div>
              {tracking}
            </Sec>

            {item.unitPacks && (
              <Sec key={`u${resetKey}`} title={t("unitsPacks")} sub={t("keptIn", { uom: item.uom })} onChange={touch}>
                <PackSizes uoms={item.uoms} baseUomId={f.uomId} initial={item.packs} spareParts buyUomId={item.buyUomId} priced={false} layout="rows" />
              </Sec>
            )}

            {item.partNumbers && !isModel && (
              <Sec key={`n${resetKey}`} title={t("partNumbers")} sub={t("partNumbersSub")} onChange={touch}>
                <PartNumbers initial={item.partNumbers} />
              </Sec>
            )}
          </div>

          <aside className="ie4-side">
            <section className="ie4-card" key={`p${resetKey}`}>
              <b>{isModel ? t("defaultPhoto") : t("photo")}</b>
              {photosOn ? (
                <div className="ie3-body">
                  <ItemPhotoRow mode={isModel ? "model" : "plain"} shown={item.ownPhoto} own={item.ownPhoto} info={item.photoInfo} variants={variantCount} onChange={touch} />
                </div>
              ) : <p className="ie3-hint">{t.rich("photosAddon", { a: (ch) => <a href="/settings/plan">{ch}</a> })}</p>}
            </section>

            {!isModel && (
              <section className="ie4-card">
                <div className="ie4-cardhead"><b>{t("pricesToday")}</b><Link href={priceHref}>{t("setInLevels")} →</Link></div>
                <table className="ie3-table">
                  <thead><tr><th>{t("unit")}</th>{item.levels.map((l) => <th key={l.id} className="r">{l.name}</th>)}</tr></thead>
                  <tbody>
                    {units.map((u) => (
                      <tr key={u.id || "base"}>
                        <td>{u.code}{u.id && <small> · {u.factor.toLocaleString("en-US", { maximumFractionDigits: 4 })} {item.uom}</small>}</td>
                        {item.levels.map((l) => {
                          const v = fmtPrice((u.id ? l.packs?.[u.id] : l.price) ?? "");
                          return <td key={l.id} className="r">{v ?? <span className="ie3-none">—</span>}</td>;
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="ie3-hint">{t("pricesReadOnly")}</p>
              </section>
            )}

            <section className="ie4-card">
              <b>{t("setUp")}</b>
              <div className="ie4-check">
                {checks.map(([label, ok, fix]) => (
                  <span key={label} className={ok ? "ok" : "no"}><i aria-hidden="true">{ok ? "✓" : "!"}</i>{label}{!ok && fix}</span>
                ))}
              </div>
            </section>

            {item.isStocked && (
              <Link href={stockHref} className="ie4-stock">{isModel ? t("stockOfModel") : t("stockOfProduct")} →<small>{t("stockCrumb")}</small></Link>
            )}
          </aside>
        </div>
      </form>

      {isModel && (
        <VariantTable variants={item.variants} levels={item.levels.map((l) => l.name)} open={item.openVariant}
          action={action} photosOn={photosOn} modelName={item.name} />
      )}
    </div>
  );
}
