"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { savePromotion, setPromotionActive } from "@/lib/retail-actions";
import { useNotice } from "@/components/toast";
import type { OfferRow } from "@/lib/retail-data";

import { SearchSelect } from "@/components/search-select";
import { MoneyInput } from "./money-input";
type Opt = { id: string; name: string; code?: string };
const KINDS = ["BUY_GET", "BUNDLE", "AMOUNT_OFF", "PCT_OFF"] as const;

/** A new offer, or the one being changed: its kind, what it covers, who gets it, when. */
export function PromotionForm({ offer, items, groups, tiers, today }: {
  offer: OfferRow | null; items: Opt[]; groups: Opt[]; tiers: Opt[]; today: string;
}) {
  const t = useTranslations("promotions");
  const [state, action, pending] = useActionState(savePromotion, null);
  useNotice(state);
  const [kind, setKind] = useState<(typeof KINDS)[number]>(offer?.kind ?? "AMOUNT_OFF");
  const [scope, setScope] = useState<"item" | "group" | "all">(offer?.item_id ? "item" : offer?.item_group_id ? "group" : offer ? "all" : "item");
  const [bundle, setBundle] = useState<{ item_id: string; qty: number }[]>(
    offer?.bundle_items.length ? offer.bundle_items : [{ item_id: "", qty: 1 }, { item_id: "", qty: 1 }]);
  const itemSelect = (name: string, value: string | null | undefined, label: string, required = true) => (
    <select name={name} defaultValue={value ?? ""} required={required} aria-label={label}>
      <option value="" data-hint>{t("choose")}</option>
      {items.map((i) => <option key={i.id} value={i.id}>{i.code ? `${i.code} · ` : ""}{i.name}</option>)}
    </select>);

  return (
    <form action={action} className="rs-form">
      {offer && <input type="hidden" name="id" value={offer.id} />}
      <input type="hidden" name="kind" value={kind} />
      <div className="csg-f2">{t("kind")}
        <div className="rs-chips" role="group" aria-label={t("kind")}>
          {KINDS.map((k) => <button key={k} type="button" aria-pressed={kind === k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>{t(`kinds.${k}`)}</button>)}
        </div>
        <small className="rs-help">{t(`help.${kind}`)}</small>
      </div>
      <label className="csg-f2">{t("name")}<input name="name" required maxLength={120} defaultValue={offer?.name ?? ""} placeholder={t(`example.${kind}`)} /></label>

      {kind !== "BUNDLE" && (
        <div className="csg-f2">{kind === "BUY_GET" ? t("whenBuying") : t("appliesTo")}
          <div className="rs-chips" role="group">
            {(kind === "BUY_GET" ? (["item", "group"] as const) : (["item", "group", "all"] as const)).map((s) =>
              <button key={s} type="button" aria-pressed={scope === s} className={scope === s ? "on" : ""} onClick={() => setScope(s)}>{t(`scope.${s}`)}</button>)}
          </div>
          {scope === "item" && itemSelect("item_id", offer?.item_id, t("scope.item"))}
          {scope === "group" && (
            <SearchSelect name="item_group_id" defaultValue={offer?.item_group_id ?? ""} required aria-label={t("scope.group")}>
              <option value="" data-hint>{t("choose")}</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </SearchSelect>)}
        </div>)}

      {kind === "PCT_OFF" && <label className="csg-f2">{t("pctOff")}<input name="discount_pct" type="number" min={0.01} max={100} step="any" required defaultValue={offer?.discount_pct ?? ""} /></label>}
      {kind === "AMOUNT_OFF" && <label className="csg-f2">{t("amountOff")}<MoneyInput name="amount_off" min={1} required defaultValue={offer?.amount_off ?? ""} /></label>}
      {kind === "BUY_GET" && (<>
        <div className="csg-row2">
          <label className="csg-f2">{t("buyQty")}<input name="buy_qty" type="number" min={1} required defaultValue={offer?.buy_qty ?? 1} /></label>
          <label className="csg-f2">{t("freeQty")}<input name="free_qty" type="number" min={1} required defaultValue={offer?.free_qty ?? 1} /></label>
        </div>
        <label className="csg-f2">{t("freeItem")}{itemSelect("get_item_id", offer?.get_item_id, t("freeItem"), scope === "group")}<small className="rs-help">{t("freeItemHelp")}</small></label>
      </>)}
      {kind === "BUNDLE" && (<>
        <div className="csg-f2">{t("bundleItems")}
          {bundle.map((b, i) => (
            <div key={i} className="rs-brow">
              <select name="bundle_item_id" value={b.item_id} required aria-label={t("bundleItem", { n: i + 1 })}
                onChange={(e) => setBundle((bs) => bs.map((x, j) => (j === i ? { ...x, item_id: e.target.value } : x)))}>
                <option value="" data-hint>{t("choose")}</option>{items.map((it) => <option key={it.id} value={it.id}>{it.code ? `${it.code} · ` : ""}{it.name}</option>)}
              </select>
              <input name="bundle_qty" type="number" min={1} value={b.qty} aria-label={t("qty")}
                onChange={(e) => setBundle((bs) => bs.map((x, j) => (j === i ? { ...x, qty: Number(e.target.value) || 1 } : x)))} />
              {bundle.length > 2 && <button type="button" className="csg-x" aria-label={t("removeItem")} onClick={() => setBundle((bs) => bs.filter((_, j) => j !== i))}>×</button>}
            </div>))}
          <button type="button" className="csg-link" onClick={() => setBundle((bs) => [...bs, { item_id: "", qty: 1 }])}>+ {t("addItem")}</button>
        </div>
        <label className="csg-f2">{t("bundlePrice")}<MoneyInput name="bundle_price" min={0} required defaultValue={offer?.bundle_price ?? ""} /></label>
      </>)}

      <div className="csg-row2">
        <label className="csg-f2">{t("who")}
          <select name="min_tier_id" defaultValue={offer?.min_tier_id ?? (offer?.members_only ? "any" : "")}>
            <option value="">{t("everyone")}</option>
            <option value="any">{t("anyMember")}</option>
            {tiers.map((x) => <option key={x.id} value={x.id}>{t("tierUp", { name: x.name })}</option>)}
          </select>
        </label>
        <span />
      </div>
      <div className="csg-row2">
        <label className="csg-f2">{t("from")}<input name="valid_from" type="date" required defaultValue={offer?.valid_from ?? today} /></label>
        <label className="csg-f2">{t("to")}<input name="valid_to" type="date" defaultValue={offer?.valid_to ?? ""} /></label>
      </div>
      <label className="csg-f2">{t("note")}<input name="note" maxLength={300} defaultValue={offer?.note ?? ""} /></label>
      <button type="submit" className="csg-pill wide" disabled={pending}>{pending ? t("saving") : offer ? t("saveChanges") : t("create")}</button>
    </form>
  );
}

export function OfferSwitch({ id, active }: { id: string; active: boolean }) {
  const t = useTranslations("promotions");
  const [state, action, pending] = useActionState(setPromotionActive, null);
  useNotice(state);
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="active" value={active ? "0" : "1"} />
      <button type="submit" className="csg-link" disabled={pending}>{active ? t("switchOff") : t("switchOn")}</button>
    </form>
  );
}
