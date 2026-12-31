"use client";

import { useVariantPlan, VariantOptions, VariantPreview, type PickerAttribute } from "./variant-picker";
import { PackSizes } from "./pack-sizes";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import type { ActionResult } from "@/lib/actions";
import { createBrandInline, type PickerBrand } from "@/lib/actions";
import { ConfirmOtherBrand } from "./brand-form";
import { MODEL_CODE, modelItemCode } from "@/lib/item-code";
import { nextModelNumber } from "@/lib/actions";
import Link from "next/link";
import { Sparkles, PenLine, Smartphone, Barcode, Boxes, Plus, Check, ScanLine } from "lucide-react";
import { HelpHint } from "./help-hint";
import { itemCodeTakenBy } from "@/lib/item-code-actions";
import { useTranslations } from "next-intl";
import { useNotice, notify } from "@/components/toast";
import type { ItemDraftPayload } from "@/lib/item-drafts";
import { saveItemDraft } from "@/lib/item-draft-actions";

import { SearchSelect } from "@/components/search-select";
import { MoneyInput } from "./money-input";
type Node = {
  id: string; code: string; segment: string; name: string;
  parent_id: string | null;
  identity?: string;
  purchase_only?: boolean;
};

const TRACKING = [
  { v: "IMEI", label: "IMEI", note: "iPhone, cellular iPad and Watch. IMEI 2 and serial kept beside it." },
  { v: "SERIAL", label: "Serial number", note: "Mac, Wi-Fi iPad, AirPods. One serial per unit." },
  { v: "OPTIONAL", label: "Optional serial", note: "Record serials when available, e.g. Apple Watch." },
  { v: "NONE", label: "Quantity only", note: "Cases, cables, chargers. Counted, not named." },
] as const;
type Uom = { id: string; code: string; name: string };

/** What a product of each Apple type is called, as a hint in the name field. */
const NAME_EXAMPLE: Record<string, string> = {
  iphone: "iPhone 18",
  ipad: "iPad Air 11-inch (M3)",
  mac: "MacBook Air 13-inch (M4)",
  "apple watch": "iWatch Series 11",
  airpods: "AirPods Pro 3",
};
type Brand = { id: string; code: string; name: string };

// Category depth is capped at two: Category, then Sub category.
const LEVELS = ["levelCategory", "levelSub"] as const;

/**
 * One dropdown per level of the tree. Choosing a category reveals the next
 * dropdown of its children, and the item code assembles from the chain as you
 * go — 01 + 01 + 01 + 001 becomes 010101001.
 */
export function ItemForm({
  action,
  nodes,
  uoms,
  brands,
  returnTo,
  presetGroupId,
  variantAttributes,
  retail,
  canAddBrand,
  canKeepDuplicates,
  serial = true,
  packs = true,
  priceLevels,
  draft = null,
}: {
  /** An unfinished product to carry on with (item_draft, 0263): the form starts as it was left. */
  draft?: { id: string; payload: ItemDraftPayload } | null;
  /** IMEI and serial numbers switched on for the company (lib/features.ts). Off: every product is counted. */
  serial?: boolean;
  /** Packs and unit conversion in use (lib/features.ts unitPacksOn). */
  packs?: boolean;
  /** Two lists to price on, the one sold from first, then Retail. Absent: one default price. */
  priceLevels?: [string, string];
  /** May keep two variants of one configuration on purpose (items.duplicates). */
  canKeepDuplicates?: boolean;
  /** Owner only (brands.manage): the shop sells Apple. */
  canAddBrand?: boolean;
  /** Phone retail: nothing expires and nothing is recalled by lot, so the
   *  batch switches are not offered. */
  retail?: boolean;
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  nodes: Node[];
  uoms: Uom[];
  brands: Brand[];
  returnTo: string;
  presetGroupId?: string;
  /** The ways products may vary here. Empty where none are set up, which is
   *  the state every catalogue starts in. */
  variantAttributes?: PickerAttribute[];
}) {
  const f = useTranslations("itemForm");
  const c = useTranslations("common");
  const tx = useTranslations("itemFormUi");
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    action as never,
    null
  );
  useNotice(state);
  // The draft this form carries on, if any; its fields seed the state below, read once.
  const d = draft?.payload ?? null;
  const [draftId, setDraftId] = useState<string | null>(draft?.id ?? null);
  const [draftPending, startDraft] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);

  const [tracksBatch, setTracksBatch] = useState(d?.tracksBatch ?? false);
  const [tracksExpiry, setTracksExpiry] = useState(d?.tracksExpiry ?? false);
  const [brandList, setBrandList] = useState<Brand[]>(brands);
  // Apple unless chosen otherwise: it is what the shop sells.
  const [brandId, setBrandId] = useState(
    d && (d.brandId === "" || brands.some((b) => b.id === d.brandId)) ? d.brandId
      : brands.find((b) => b.code === "APPLE" || b.name.toLowerCase() === "apple")?.id ?? "");
  const [askBrand, setAskBrand] = useState(false);
  // Controlled, because the pack sizes below have to exclude whichever
  // unit is currently the base — a box cannot contain boxes.
  // Pieces first: a phone, iPad or MacBook is one PCS. Alphabetical would pick BOX.
  const [baseUomId, setBaseUomId] = useState(
    (d && uoms.some((u) => u.id === d.baseUomId) ? d.baseUomId : "") || (uoms.find((u) => u.code === "PCS")?.id ?? uoms[0]?.id ?? ""));
  const [addingBrand, setAddingBrand] = useState(false);
  const [newBrandName, setNewBrandName] = useState("");
  const [brandError, setBrandError] = useState<string | null>(null);
  const [brandPending, startBrand] = useTransition();

  function addBrand() {
    const name = newBrandName.trim();
    if (!name) return;
    setBrandError(null);
    startBrand(async () => {
      const res = await createBrandInline({ name, confirmed: true });
      setAskBrand(false);
      if (!res.ok) {
        setBrandError(res.error);
        return;
      }
      const created: PickerBrand = res.brand;
      setBrandList((list) => [...list, created].sort((a, b) => a.name.localeCompare(b.name)));
      setBrandId(created.id);
      setAddingBrand(false);
      setNewBrandName("");
    });
  }

  // Ancestry of the preset category, so opening this from inside a category
  // starts with the dropdowns already filled in.
  const initialChain = (): string[] => {
    if (!presetGroupId) return [];
    const out: string[] = [];
    let cur = nodes.find((n) => n.id === presetGroupId);
    while (cur) {
      out.unshift(cur.id);
      const pid: string | null = cur.parent_id;
      cur = pid ? nodes.find((n) => n.id === pid) : undefined;
    }
    return out;
  };

  // A draft's categories only while they still exist, in order from the top.
  const [chain, setChain] = useState<string[]>(() => {
    if (!d) return initialChain();
    const out: string[] = [];
    for (const id of d.chain ?? []) { if (nodes.some((n) => n.id === id && n.parent_id === (out[out.length - 1] ?? null))) out.push(id); else break; }
    return out;
  });
  // A product that comes in variants is not sold itself: its variants carry the codes.
  const [hasVariants, setHasVariants] = useState(d?.hasVariants ?? false);
  // Without serial numbers, warranty is all this section holds: open it.
  const [showWarranty, setShowWarranty] = useState(d?.showWarranty ?? !serial);
  // A wholesaler (no serial numbers, and not a phone retailer) gives no warranty: that card is only batches and expiry.
  const byBatch = !serial && !retail;
  // A service or charge (Error Fee, screen wipe): sold, never stocked, so no tracking or warranty.
  const [stocked, setStocked] = useState(d?.stocked ?? true);
  // Controlled only so the variant preview can name the product it is
  // about to make twelve of.
  const [itemName, setItemName] = useState(d?.itemName ?? "");

  const childrenOf = (parentId: string | null) =>
    nodes.filter((n) => n.parent_id === parentId);

  // One select per filled level, plus one more offering the next level down.
  const selects: Array<{ depth: number; options: Node[]; value: string }> = [];
  let parent: string | null = null;
  for (let d = 0; ; d++) {
    const options = childrenOf(parent);
    if (options.length === 0) break;
    const value = chain[d] ?? "";
    selects.push({ depth: d, options, value });
    if (!value) break;
    parent = value;
  }

  const selectedId = chain.length > 0 ? chain[chain.length - 1] : "";
  const selected = nodes.find((n) => n.id === selectedId);
  // A not-for-sale category (office, fixed assets): its products are never stocked (0267/0268).
  const notForSale = !!selected?.purchase_only;
  const stockedEff = stocked && !notForSale;
  // The type (top category) says how its products are tracked, until the
  // person filling this in says otherwise for this one product.
  const typeIdentity = nodes.find((n) => n.id === chain[0])?.identity ?? "NONE";
  const [trackOverride, setTrackOverride] = useState<{ root: string; v: string } | null>(d?.trackOverride ?? null);
  const tracking = !serial || !stockedEff ? "NONE" : trackOverride && trackOverride.root === chain[0] ? trackOverride.v : typeIdentity;
  const groupCode = selected?.code ?? "";

  /* Item codes. Auto numbers under a model code (the category's code unless
     another is typed) from the next free number; manual takes the code as
     typed — for the product itself, or for each variant in the preview. */
  const [codeMode, setCodeMode] = useState<"model" | "manual">(d?.codeMode === "manual" ? "manual" : "model");
  const [modelCode, setModelCode] = useState(d?.modelCode ?? "");
  const [manualCode, setManualCode] = useState(d?.manualCode ?? "");
  const prefix = (modelCode || groupCode).trim().toUpperCase();
  const prefixOk = MODEL_CODE.test(prefix);
  const [nextNo, setNextNo] = useState<number | null>(null);
  useEffect(() => {
    setNextNo(null);
    if (codeMode !== "model" || !prefixOk) return;
    let live = true;
    const t = window.setTimeout(() => {
      nextModelNumber(prefix).then((n) => { if (live) setNextNo(n); }).catch(() => {});
    }, 300);
    return () => { live = false; window.clearTimeout(t); };
  }, [codeMode, prefix, prefixOk]);
  const firstCode = prefixOk && nextNo !== null ? modelItemCode(prefix, nextNo) : "";
  // What the code under auto numbering is called: a phone or Mac is a model with many named units;
  // a case or cable counted by quantity is simply a product (owner, 2026-12-09).
  const codeWord = tracking === "NONE" ? tx("productCode") : tx("modelCode");
  const codeWordLow = tracking === "NONE" ? tx("productCodeLow") : tx("modelCodeLow");
  const manualSingle = codeMode === "manual" && !hasVariants;
  const preview = manualSingle ? manualCode.trim().toUpperCase() : "";

  // Offered for this kind of product and this brand: Memory is the Mac's,
  // RAM is everyone's but Apple's.
  const brand = brandList.find((b) => b.id === brandId);
  const brandCodes = brand ? [brand.code.toUpperCase(), brand.name.toUpperCase()] : [];
  const attributes = (variantAttributes ?? []).filter((a) =>
    (!a.identities || a.identities.includes(tracking)) &&
    !(a.not_for_brands ?? []).some((code) => brandCodes.includes(code.toUpperCase())));
  // Activation is a switch on each preview row, not a set of chips to pick from.
  const activation = attributes.find((a) => a.code === "ACT");
  const pickable = attributes.filter((a) => a.code !== "ACT");
  const plan = useVariantPlan(pickable, hasVariants, codeMode, prefixOk ? prefix : "", tracking, itemName,
    activation?.options[0] ? { attributeId: activation.id, optionId: activation.options[0].id } : null, d?.variants ?? null);

  // Is the typed code already somebody's? Asked a moment after typing stops,
  // so the answer is on screen before Save, not in an error after it.
  const [takenBy, setTakenBy] = useState<string | null>(null);
  useEffect(() => {
    setTakenBy(null);
    if (!preview) return;
    let stale = false;
    const t = window.setTimeout(() => {
      itemCodeTakenBy(preview).then((n) => { if (!stale) setTakenBy(n); }).catch(() => {});
    }, 300);
    return () => { stale = true; window.clearTimeout(t); };
  }, [preview]);

  const infoDone = !!selectedId && itemName.trim() !== "" && !!baseUomId;
  const codesDone = codeMode === "model" ? prefixOk : hasVariants ? plan.ready : !!preview && !takenBy;
  const variantsDone = !hasVariants || plan.kept.length > 0;
  const canSave = !pending && infoDone && codesDone && variantsDone && plan.ready;
  // Said beside the grey button, so nobody has to guess why it will not save.
  const missing = [
    !selectedId && f("needCategory"),
    !itemName.trim() && f("needName"),
    !baseUomId && f("needUnit"),
    !codesDone && f("needCode"),
    hasVariants && (!variantsDone || !plan.ready) && f("needVariants"),
  ].filter(Boolean) as string[];

  /** Keeps the form as it stands, to finish later from All products (item_draft, 0263). */
  function saveDraft() {
    const form = formRef.current;
    if (!form) return;
    const fd = new FormData(form);
    const text = (k: string) => String(fd.get(k) ?? "");
    let packsNow: ItemDraftPayload["packs"] = [];
    try { packsNow = (JSON.parse(text("packs") || "[]") as ItemDraftPayload["packs"]).map((p) => ({ uomId: p.uomId, factor: p.factor, price: p.price, retailPrice: p.retailPrice })); } catch {}
    const payload: ItemDraftPayload = {
      v: 1, chain, itemName, nameMy: text("name_my"), shortName: text("short_name"), brandId, baseUomId, salePrice: text("sale_price"), retailPrice: text("retail_price"), packs: packsNow,
      stocked: retail ? stocked : fd.has("is_stocked"), hasVariants, showWarranty, trackOverride,
      codeMode, modelCode, manualCode,
      warrantyMonths: text("warranty_months"), supplierWarrantyMonths: text("supplier_warranty_months"), weightKg: text("weight_kg"),
      tracksBatch, tracksExpiry,
      variants: hasVariants ? { chosen: plan.chosen, dropped: [...plan.dropped], codes: plan.codes, names: plan.names, tracks: plan.tracks,
        template: plan.template, separate: [...plan.separate], act: plan.act } : null,
    };
    startDraft(async () => {
      const r = await saveItemDraft({ id: draftId, payload });
      if ("error" in r) { notify("error", r.error); return; }
      if (r.draftId) {
        setDraftId(r.draftId);
        // The address carries the draft, so a reload comes back to it.
        window.history.replaceState(null, "", `/items/new?draft=${r.draftId}`);
      }
      notify("success", f("draftSaved"));
    });
  }

  // The name field speaks the type's language: an iPad is named as an iPad
  // model, an accessory just by what it is.
  const typeName = nodes.find((n) => n.id === chain[0])?.name ?? "";
  const accessory = /accessor/i.test(typeName);
  const baseCode = uoms.find((u) => u.id === baseUomId)?.code;
  const nameLabel = accessory ? tx("productName") : typeName ? tx("typeModel", { type: typeName }) : tx("productName");
  const namePlaceholder = serial && accessory ? "20W USB-C Power Adapter"
    : NAME_EXAMPLE[typeName.toLowerCase()] ?? (typeName ? `${typeName} …` : tx("productName"));

  function pick(depth: number, id: string) {
    // Choosing at one level invalidates everything below it.
    setChain(id ? [...chain.slice(0, depth), id] : chain.slice(0, depth));
  }

  /** Where the person is, at a glance; each step jumps to its section. */
  const steps = [
    { id: "pf-info", label: tx("productInfo"), done: infoDone },
    { id: "pf-codes", label: tx("itemCodes"), done: codesDone },
    ...(stockedEff ? [{ id: "pf-tracking", label: byBatch ? tx("batches") : serial ? tx("traceability") : tx("warranty"), done: true }] : []),
    ...(hasVariants ? [
      { id: "pf-variants", label: tx("variants"), done: plan.kept.length > 0 },
      { id: "pf-review", label: tx("review"), done: plan.ready && plan.kept.length > 0 },
    ] : []),
  ];

  const saveButton = (
    <button type="submit" className="pf2-save" disabled={!canSave}>
      {pending ? tx("saving") : hasVariants && plan.kept.length > 0
        ? tx("saveVariants", { n: plan.kept.length }) : tx("saveProduct")}
    </button>
  );

  return (
    <form ref={formRef} action={formAction} className="form pf2">
      <input type="hidden" name="draft_id" value={draftId ?? ""} />
      <input type="hidden" name="item_group_id" value={selectedId} />
      <input type="hidden" name="brand_id" value={notForSale ? "" : brandId} />
      <input type="hidden" name="return_to" value={returnTo} />
      <input type="hidden" name="code_mode" value={codeMode} />
      <input type="hidden" name="model_code" value={codeMode === "model" ? prefix : ""} />
      <input type="hidden" name="serial" value={manualSingle ? preview : ""} />
      <input type="hidden" name="identity" value={tracking} />

      {/* Progress first, actions beside it, both in reach while the form scrolls. */}
      <div className="pf2-bar">
        <ol className="pf2-steps">
          {steps.map((s, i) => (
            <li key={s.id} className={s.done ? "done" : undefined}>
              <a href={`#${s.id}`}>
                <span className="dot">{s.done ? <Check size={11} strokeWidth={3} aria-hidden="true" /> : i + 1}</span>
                {s.label}
              </a>
            </li>
          ))}
        </ol>
        <span className="pf2-bar-acts">
          {!canSave && !pending && missing.length > 0 && (
            <span className="pf2-missing">{f("stillNeeded", { list: missing.join(" · ") })}</span>
          )}
          <Link href={returnTo} className="btn ghost">{c("cancel")}</Link>
          <button type="button" className="btn ghost" onClick={saveDraft}
                  disabled={draftPending || pending || (!itemName.trim() && chain.length === 0)}>
            {draftPending ? f("savingDraft") : f("saveDraft")}
          </button>
          {saveButton}
        </span>
      </div>
      {state && "error" in state && <div className="alert">{state.error}</div>}

      {/* 5 — what will be created, across the top at full width, folding
          away while the cards below are filled in. */}
      {hasVariants && (
        <VariantPreview v={plan} mode={codeMode} prefix={prefixOk ? prefix : ""} nextNo={nextNo} name={itemName}
          canKeepDuplicates={canKeepDuplicates} serial={serial} />
      )}

      <div className={`pf2-grid${hasVariants ? " stacked" : ""}`}>
        <div className="pf2-col">
          {/* 1 — what the product is, and whether it comes in configurations. */}
          <section className="card pf2-card" id="pf-info">
            <div className="pf2-head">
              <span className="pf2-step">1</span>
              <div className="pf2-title">
                <h2>{tx("productInfo")}</h2>
                <HelpHint label={tx("aboutInfo")}>
                  {tx("aboutInfoText")}
                </HelpHint>
              </div>
              <label className="pf2-toggle" htmlFor="has_variants">
                <input id="has_variants" type="checkbox" role="switch" checked={hasVariants}
                  onChange={(e) => setHasVariants(e.target.checked)} />
                <span className="track" aria-hidden="true" />
                <span>{tx("hasVariants")}</span>
              </label>
            </div>
            <div className="pf2-body pf2-info">
              {/* Photos are not offered here yet. */}
              <div className="pf2-fields">
                {selects.map((sel) => (
                  <div className="field" key={sel.depth}>
                    <label htmlFor={`lvl-${sel.depth}`}>{sel.depth === 0 ? c("category") : c("subCategory")}<b>*</b></label>
                    <SearchSelect id={`lvl-${sel.depth}`} value={sel.value} onChange={(e) => pick(sel.depth, e.target.value)}>
                      <option value="" data-hint>{sel.depth === 0 ? tx("choose") : tx("fileHere")}</option>
                      {sel.options.map((o) => (
                        <option key={o.id} value={o.id}>{o.segment} · {o.name}</option>
                      ))}
                    </SearchSelect>
                  </div>
                ))}

                {!notForSale && <div className="field">
                  <label htmlFor="brand_select">Brand</label>
                  {addingBrand ? (
                    <>
                      <span className="pf2-inline">
                        <input
                          id="brand_select" type="text" autoFocus
                          value={newBrandName}
                          onChange={(e) => setNewBrandName(e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (newBrandName.trim()) setAskBrand(true); } }}
                          placeholder={tx("brandName")}
                        />
                        <button type="button" className="tiny" disabled={brandPending || !newBrandName.trim()} onClick={() => setAskBrand(true)}>
                          {brandPending ? tx("saving") : tx("add")}
                        </button>
                        <button type="button" className="ghost tiny" onClick={() => { setAddingBrand(false); setBrandError(null); }}>
                          {c("cancel")}
                        </button>
                      </span>
                      {brandError && <span className="hint" style={{ color: "var(--bad)" }}>{brandError}</span>}
                      <ConfirmOtherBrand open={askBrand} name={newBrandName.trim()} busy={brandPending}
                        onCancel={() => setAskBrand(false)} onConfirm={addBrand} />
                    </>
                  ) : (
                    <span className="pf2-inline">
                      <select id="brand_select" value={brandId} onChange={(e) => setBrandId(e.target.value)}>
                        <option value="">{tx("noneOption")}</option>
                        {brandList.map((b) => (
                          <option key={b.id} value={b.id}>{b.name}</option>
                        ))}
                      </select>
                      {canAddBrand && (
                        <button type="button" className="ghost tiny" onClick={() => setAddingBrand(true)}>
                          <Plus size={13} aria-hidden="true" /> {tx("newBrand")}
                        </button>
                      )}
                    </span>
                  )}
                </div>}

                <div className="field">
                  <label htmlFor="name">{nameLabel}</label>
                  <input id="name" name="name" type="text" required placeholder={namePlaceholder}
                         value={itemName} onChange={(e) => setItemName(e.target.value)} />
                </div>

                <div className="field">
                  <label htmlFor="name_my">{tx("nameMy")}</label>
                  <input id="name_my" name="name_my" type="text" placeholder={itemName || tx("optional")} defaultValue={d?.nameMy ?? ""} />
                </div>

                <div className="field">
                  <label htmlFor="short_name">{tx("shortName")}</label>
                  <input id="short_name" name="short_name" type="text" placeholder={tx("optional")} defaultValue={d?.shortName ?? ""} />
                </div>

                <div className="field">
                  <label htmlFor="base_uom_id">{tx("baseUnit")}
                    <HelpHint label={tx("aboutBaseUnit")}>{tx("baseUnitHint")}</HelpHint>
                  </label>
                  <select id="base_uom_id" name="base_uom_id" required value={baseUomId}
                          onChange={(e) => setBaseUomId(e.target.value)}>
                    {uoms.map((u) => (
                      <option key={u.id} value={u.id}>{u.code} · {u.name}</option>
                    ))}
                  </select>
                </div>

                {!notForSale && <div className="field">
                  <label htmlFor="sale_price">{priceLevels ? tx("levelPrice", { level: priceLevels[0] }) : tx("defaultPrice")}
                    <HelpHint label={tx("aboutDefaultPrice")}>{tx("defaultPriceHint")}</HelpHint>
                  </label>
                  <span className="pf2-money">
                    <span>{priceLevels && baseCode ? `MMK / ${baseCode}` : "MMK"}</span>
                    <MoneyInput id="sale_price" name="sale_price" min="0" placeholder="0" defaultValue={d?.salePrice ?? ""} />
                  </span>
                </div>}
                {!notForSale && priceLevels && <div className="field">
                  <label htmlFor="retail_price">{tx("levelPrice", { level: priceLevels[1] })}</label>
                  <span className="pf2-money">
                    <span>{baseCode ? `MMK / ${baseCode}` : "MMK"}</span>
                    <MoneyInput id="retail_price" name="retail_price" min="0" placeholder="0" defaultValue={d?.retailPrice ?? ""} />
                  </span>
                </div>}

                {packs && (
                  <div className="pf2-wide">
                    <PackSizes key={baseUomId} uoms={uoms} baseUomId={baseUomId} askPrice={!notForSale} levels={priceLevels}
                      initial={d && d.baseUomId === baseUomId ? d.packs ?? [] : []} />
                  </div>
                )}

                {notForSale ? (
                  <p className="pf2-wide page-sub">{tx("notForSaleNote")}</p>
                ) : retail ? (
                  <div className="pf2-wide">
                    <div className="pf2-seg" role="radiogroup" aria-label={tx("kind")}>
                      {([[true, tx("kindProduct"), tx("kindProductSub")], [false, tx("kindService"), tx("kindServiceSub")]] as const).map(([v, label, sub]) => (
                        <button key={String(v)} type="button" role="radio" aria-checked={stocked === v}
                          className={`pf2-option${stocked === v ? " on" : ""}`} onClick={() => setStocked(v)}>
                          <span className="pf2-radio" aria-hidden="true" />
                          <span className="txt"><strong>{label}</strong><span>{sub}</span></span>
                        </button>
                      ))}
                    </div>
                    {stocked && <input type="hidden" name="is_stocked" value="on" />}
                  </div>
                ) : (
                  <label className="check pf2-wide" htmlFor="is_stocked">
                    <input id="is_stocked" name="is_stocked" type="checkbox" defaultChecked={d?.stocked ?? true} />
                    {f("stocked")}
                  </label>
                )}
              </div>
            </div>
          </section>

          {/* 2 — how codes are made. */}
          <section className="card pf2-card" id="pf-codes">
            <div className="pf2-head">
              <span className="pf2-step">2</span>
              <div className="pf2-title">
                <h2>{tx("codeAssignment")}</h2>
                <HelpHint label={tx("aboutCodes")}>
                  {hasVariants
                    ? tx("aboutCodesVariants", { word: codeWordLow })
                    : tx("aboutCodesSingle", { word: codeWordLow })}
                </HelpHint>
              </div>
            </div>
            <div className="pf2-body">
              <div className="pf2-seg" role="radiogroup" aria-label={tx("codeAssignment")}>
                {([
                  ["model", Sparkles, tx("auto"), hasVariants ? tx("autoVariants", { word: codeWordLow }) : tx("autoSingle", { word: codeWordLow })],
                  ["manual", PenLine, tx("manual"), hasVariants ? tx("manualVariants") : tx("manualSingle")],
                ] as const).map(([mode, Icon, title, desc]) => (
                  <button key={mode} type="button" role="radio" aria-checked={codeMode === mode}
                    className={`pf2-option${codeMode === mode ? " on" : ""}`} onClick={() => setCodeMode(mode)}>
                    <span className="pf2-radio" aria-hidden="true" />
                    <Icon size={17} aria-hidden="true" />
                    <span className="txt"><strong>{title}</strong><span>{desc}</span></span>
                  </button>
                ))}
              </div>

              {codeMode === "model" ? (
                <div className="field pf2-codefield">
                  <label htmlFor="model_code_input">{codeWord}<b>*</b>
                    <HelpHint label={tx("howAuto")}>
                      {hasVariants ? tx("howAutoVariants", { word: codeWordLow }) : tx("howAutoSingle", { word: codeWordLow })}
                    </HelpHint>
                  </label>
                  <input id="model_code_input" type="text" value={modelCode} placeholder={groupCode || (serial ? "IPC" : "DRK")}
                    onChange={(e) => setModelCode(e.target.value)} style={{ textTransform: "uppercase" }}
                    aria-invalid={prefix && !prefixOk ? true : undefined} />
                  <span className="hint">
                    {!prefix ? tx("typeCode", { word: codeWordLow }) : !prefixOk ? tx("lettersDigits")
                      : firstCode ? tx.rich("firstCode", { code: firstCode, strong: (ch) => <strong>{ch}</strong> }) : tx("checking")}
                  </span>
                </div>
              ) : manualSingle ? (
                <div className="field pf2-codefield">
                  <label htmlFor="item_code_input">{tx("itemCode")}<b>*</b>
                    <HelpHint label={tx("aboutManual")}>{tx("aboutManualText")}</HelpHint>
                  </label>
                  <input id="item_code_input" type="text" value={manualCode} placeholder="ADP01"
                    onChange={(e) => setManualCode(e.target.value)} style={{
                      textTransform: "uppercase", ...(takenBy ? { borderColor: "var(--bad)" } : {}) }}
                    aria-invalid={takenBy ? true : undefined} />
                  {takenBy
                    ? <span className="hint" role="alert" style={{ color: "var(--bad)" }}>{tx("takenBy", { code: preview, by: takenBy })}</span>
                    : <span className="hint">{tx("keptAsTyped")}</span>}
                </div>
              ) : (
                <p className="hint pf2-note">{tx("typeEachCode")}</p>
              )}
            </div>
          </section>

          {/* 3 — how stock is tracked: a separate question from whether it has variants. */}
          {stockedEff && <section className="card pf2-card" id="pf-tracking">
            <div className="pf2-head">
              <span className="pf2-step">3</span>
              <div className="pf2-title">
                <h2>{byBatch ? tx("batches") : serial ? tx("traceability") : tx("warranty")}</h2>
                {serial && <HelpHint label={tx("aboutTrace")}>
                  {tx("aboutTraceText")}
                </HelpHint>}
              </div>
              {!showWarranty && !byBatch && (
                <button type="button" className="pf2-link" onClick={() => setShowWarranty(true)}>
                  <Plus size={13} aria-hidden="true" /> {tx("addWarranty")}
                </button>
              )}
            </div>
            <div className="pf2-body">
              {serial && <div className="pf2-seg four" role="radiogroup" aria-label={tx("trackedBy")}>
                {TRACKING.map((t) => {
                  const Icon = t.v === "IMEI" ? Smartphone : t.v === "SERIAL" ? Barcode : t.v === "OPTIONAL" ? ScanLine : Boxes;
                  return (
                    <button key={t.v} type="button" role="radio" aria-checked={tracking === t.v}
                      className={`pf2-option${tracking === t.v ? " on" : ""}`}
                      onClick={() => setTrackOverride({ root: chain[0] ?? "", v: t.v })}>
                      <span className="pf2-radio" aria-hidden="true" />
                      <Icon size={17} aria-hidden="true" />
                      <span className="txt"><strong>{t.v === "IMEI" ? "IMEI" : t.v === "SERIAL" ? tx("trackSerial") : t.v === "OPTIONAL" ? tx("trackOptional") : tx("trackQty")}</strong><span>{t.v === "IMEI" ? tx("trackImeiSub") : t.v === "SERIAL" ? tx("trackSerialSub")
                        : t.v === "OPTIONAL" ? tx("trackOptionalSub") : tx("trackQtySub")}</span></span>
                    </button>
                  );
                })}
              </div>}

              {showWarranty && !byBatch && (
                <div className="pf2-fields" style={{ marginTop: 10 }}>
                  <div className="field">
                    <label htmlFor="warranty_months">{tx("customerWarranty")}
                      <HelpHint label={tx("aboutCustomerWarranty")}>{tx("customerWarrantyHint")}</HelpHint>
                    </label>
                    <input id="warranty_months" name="warranty_months" type="number" min="0" max="120" defaultValue={d?.warrantyMonths ?? ""} />
                  </div>
                  <div className="field">
                    <label htmlFor="supplier_warranty_months">{tx("supplierWarranty")}</label>
                    <input id="supplier_warranty_months" name="supplier_warranty_months" type="number" min="0" max="120" defaultValue={d?.supplierWarrantyMonths ?? ""} />
                  </div>
                </div>
              )}

              {!byBatch && <div className="pf2-fields" style={{ marginTop: 10 }}>
                  <div className="field">
                    <label htmlFor="weight_kg">{tx("weight")}
                      <HelpHint label={tx("aboutWeight")}>{tx("weightHint")}</HelpHint>
                    </label>
                    <input id="weight_kg" name="weight_kg" type="number" inputMode="decimal" min="0" step="any" placeholder={tx("weightPh")} defaultValue={d?.weightKg ?? ""} />
                  </div>
              </div>}

              {!retail && (<>
                <label className="trackbox-opt" htmlFor="tracks_batch">
                  <input
                    id="tracks_batch" name="tracks_batch" type="checkbox"
                    checked={tracksBatch}
                    onChange={(e) => {
                      setTracksBatch(e.target.checked);
                      if (!e.target.checked) setTracksExpiry(false);
                    }}
                  />
                  <span><strong>{f("trackBatches")}</strong></span>
                </label>
                <label className={`trackbox-opt sub${tracksBatch ? "" : " off"}`} htmlFor="tracks_expiry">
                  <input
                    id="tracks_expiry" name="tracks_expiry" type="checkbox"
                    checked={tracksExpiry}
                    disabled={!tracksBatch}
                    onChange={(e) => setTracksExpiry(e.target.checked)}
                  />
                  <span><strong>{f("batchesExpire")}</strong></span>
                </label>
              </>)}
            </div>
          </section>}

          {/* 4 — the configurations, picked as values. */}
          {hasVariants && (
            <section className="card pf2-card" id="pf-variants">
              <div className="pf2-head">
                <span className="pf2-step">4</span>
                <div className="pf2-title">
                  <h2>{tx("variants")}</h2>
                  <HelpHint label={tx("aboutVariants")}>
                    {tx("aboutVariantsText")}
                  </HelpHint>
                </div>
              </div>
              <div className="pf2-body">
                <VariantOptions attributes={pickable} v={plan} />
              </div>
            </section>
          )}
        </div>
      </div>
    </form>
  );
}
