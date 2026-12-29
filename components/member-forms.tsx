"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { saveTier, saveLoyaltySetting, setMemberTier, reviewTiersNow } from "@/lib/retail-actions";
import { useNotice } from "@/components/toast";
import { MoneyInput } from "./money-input";

type Tier = { id: string; name: string; min_spend: number; discount_pct: number; points_per_1000: number; price_level_id: string | null; sort_order: number; is_active: boolean };

/** One tier's rule: who reaches it and what it gives. A blank one adds a tier. */
export function TierEditor({ tier, levels }: { tier: Tier | null; levels: { id: string; name: string }[] }) {
  const t = useTranslations("members");
  const [state, action, pending] = useActionState(saveTier, null);
  useNotice(state);
  return (
    <form action={action} className="rs-tier">
      {tier && <input type="hidden" name="id" value={tier.id} />}
      <label className="csg-f2">{t("tierName")}<input name="name" required maxLength={40} defaultValue={tier?.name ?? ""} /></label>
      <label className="csg-f2">{t("minSpend")}<MoneyInput name="min_spend" min={0} defaultValue={tier?.min_spend ?? 0} /></label>
      <label className="csg-f2">{t("discountPct")}<input name="discount_pct" type="number" min={0} max={100} step="any" defaultValue={tier?.discount_pct ?? 0} /></label>
      <label className="csg-f2">{t("pointsPer")}<input name="points_per_1000" type="number" min={0} step="any" defaultValue={tier?.points_per_1000 ?? 0} /></label>
      <label className="csg-f2">{t("priceLevel")}
        <select name="price_level_id" defaultValue={tier?.price_level_id ?? ""}><option value="">{t("retailPrice")}</option>{levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
      </label>
      <label className="csg-f2">{t("order")}<input name="sort_order" type="number" defaultValue={tier?.sort_order ?? 9} /></label>
      {tier && (
        <label className="csg-f2">{t("state")}
          <select name="is_active" defaultValue={tier.is_active ? "on" : "off"}><option value="on">{t("inUse")}</option><option value="off">{t("retired")}</option></select>
        </label>)}
      <button type="submit" className="csg-pill sm" disabled={pending}>{tier ? t("save") : t("addTier")}</button>
    </form>
  );
}

export function LoyaltyForm({ pointValue, lapseMonths }: { pointValue: number; lapseMonths: number }) {
  const t = useTranslations("members");
  const [state, action, pending] = useActionState(saveLoyaltySetting, null);
  useNotice(state);
  return (
    <form action={action} className="rs-tier">
      <label className="csg-f2">{t("pointValue")}<MoneyInput name="point_value" min={0.01} defaultValue={pointValue} /></label>
      <label className="csg-f2">{t("lapseMonths")}<input name="lapse_months" type="number" min={1} max={120} defaultValue={lapseMonths} /></label>
      <button type="submit" className="csg-pill sm" disabled={pending}>{t("save")}</button>
    </form>
  );
}

/** Set a member's tier by hand (it then stays), or put it back to automatic. */
export function TierPick({ partnerId, tierId, locked, tiers }: { partnerId: string; tierId: string | null; locked: boolean; tiers: { id: string; name: string }[] }) {
  const t = useTranslations("members");
  const [state, action, pending] = useActionState(setMemberTier, null);
  useNotice(state);
  return (
    <form action={action} className="rs-pick">
      <input type="hidden" name="partner_id" value={partnerId} />
      <select name="tier_id" defaultValue={locked ? tierId ?? "" : ""} aria-label={t("setTier")} disabled={pending}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}>
        <option value="">{t("automatic")}</option>
        {tiers.map((x) => <option key={x.id} value={x.id}>{t("keep", { name: x.name })}</option>)}
      </select>
    </form>
  );
}

export function ReviewNow() {
  const t = useTranslations("members");
  const [state, action, pending] = useActionState(async () => reviewTiersNow(), null);
  useNotice(state);
  return <form action={action}><button type="submit" className="csg-pill ghost" disabled={pending}>{pending ? t("checking") : t("checkNow")}</button></form>;
}
