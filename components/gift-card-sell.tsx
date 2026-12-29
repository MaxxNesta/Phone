"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import { sellGiftCardAction } from "@/lib/retail-actions";
import { useNotice } from "@/components/toast";
import { MoneyInput } from "./money-input";

type Channel = { id: string; name: string; kind: string; requiresReference: boolean; accountId: string | null };

/** Selling a gift card (0271): its value, how it was paid, who bought it, how long it lasts. */
export function GiftCardSell({ locations, channels, customers }: {
  locations: { id: string; name: string }[];
  channels: Record<string, Channel[]>;
  customers: { id: string; name: string }[];
}) {
  const t = useTranslations("giftCards");
  const [state, action, pending] = useActionState(sellGiftCardAction, null);
  useNotice(state);
  const [loc, setLoc] = useState(locations[0]?.id ?? "");
  const usable = (channels[loc] ?? []).filter((c) => c.accountId);
  const [ch, setCh] = useState("");
  const chosen = usable.find((c) => c.id === ch) ?? usable[0];
  const [value, setValue] = useState("");
  return (
    <form action={action} className="rs-form">
      {locations.length > 1 ? (
        <label className="csg-f2">{t("soldAt")}
          <select name="location_id" value={loc} onChange={(e) => setLoc(e.target.value)}>{locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select>
        </label>
      ) : <input type="hidden" name="location_id" value={loc} />}
      <div className="csg-f2">{t("value")}
        <div className="rs-chips" role="group" aria-label={t("value")}>
          {[50000, 100000, 200000, 500000].map((v) => (
            <button key={v} type="button" aria-pressed={value === String(v)} className={value === String(v) ? "on" : ""} onClick={() => setValue(String(v))}>{v.toLocaleString("en-US")}</button>))}
        </div>
        <MoneyInput name="value" min={1} required value={value} onChange={(e) => setValue(e.target.value)} placeholder={t("anyAmount")} aria-label={t("value")} />
      </div>
      <div className="csg-f2">{t("paidBy")}
        <div className="rs-chips" role="group" aria-label={t("paidBy")}>
          {usable.map((c) => <button key={c.id} type="button" aria-pressed={chosen?.id === c.id} className={chosen?.id === c.id ? "on" : ""} onClick={() => setCh(c.id)}>{c.name}</button>)}
        </div>
        <input type="hidden" name="channel_id" value={chosen?.id ?? ""} />
      </div>
      {chosen && chosen.kind !== "CASH" && (
        <label className="csg-f2">{t("reference")}<input name="reference" required={chosen.requiresReference} maxLength={80} /></label>
      )}
      <div className="csg-row2">
        <label className="csg-f2">{t("buyer")}
          <select name="buyer_partner_id" defaultValue=""><option value="">{t("walkIn")}</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </label>
        <label className="csg-f2">{t("buyerName")}<input name="buyer_name" maxLength={80} /></label>
      </div>
      <label className="csg-f2">{t("lasts")}
        <select name="months" defaultValue="12">{[3, 6, 12, 24].map((m) => <option key={m} value={m}>{t("months", { n: m })}</option>)}</select>
      </label>
      <button type="submit" className="csg-pill wide" disabled={pending || !chosen || !(Number(value) > 0)}>
        {pending ? t("selling") : t("sellFor", { amount: (Number(value) || 0).toLocaleString("en-US") })}
      </button>
      <p className="csg-fine">{t("notASale")}</p>
    </form>
  );
}
