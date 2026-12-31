"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { cashLostAction } from "@/lib/cod-actions";
import { shortDate } from "@/lib/format";
import { DateField, Step } from "./cod-step";
import { plainName } from "./delivery-ui";
import { MoneyInput } from "./money-input";

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

/**
 * Cash stolen or lost while a driver or courier held it (0301). The company
 * bears it (Cash Loss), or the driver does and goes on owing it. A courier
 * that pays needs no entry: it still owes the money.
 */
export function CashLost({ kind, id, name, held, collections = [], branches, today }: {
  kind: "DRIVER" | "COURIER"; id: string; name: string; held: number;
  collections?: { id: string; customer: string | null; date: string; amount: number; branchId: string | null }[];
  branches: { id: string; label: string }[]; today: string;
}) {
  const t = useTranslations("cashLost");
  const [off, setOff] = useState<string[]>([]);
  const [typed, setTyped] = useState<string | null>(null);
  const [bearer, setBearer] = useState(kind === "COURIER" ? "SHOP" : "");
  const who = plainName(name);
  const ticked = collections.filter((c) => !off.includes(c.id));
  const most = collections.length ? ticked.reduce((s, c) => s + c.amount, 0) : held;
  const gone = typed === null ? most : Number(typed) || 0;
  const branch = branches.length === 1 ? branches[0].id : branches.find((b) => b.id === collections[0]?.branchId)?.id ?? "";
  return (
    <Step action={cashLostAction} className="dv-soft" label={t("button")} title={t("title", { name: who })} confirmLabel={t("save")} pendingLabel={t("saving")}
      detail={t(kind === "COURIER" ? "courierDetail" : "detail", { name: who, held: fmt(held) })}>
      <input type="hidden" name={kind === "COURIER" ? "courier_id" : "driver_id"} value={id} />
      {collections.length > 0 && (
        <fieldset className="cod-wide cl-ticks">
          <legend>{t("which")}</legend>
          {collections.map((c) => (
            <label key={c.id}>
              <input type="checkbox" checked={!off.includes(c.id)}
                onChange={(e) => { setOff((x) => (e.target.checked ? x.filter((y) => y !== c.id) : [...x, c.id])); setTyped(null); }} />
              <span>{c.customer} <small>{shortDate(c.date)}</small></span><b>{fmt(c.amount)}</b>
            </label>
          ))}
          {ticked.map((c) => <input key={c.id} type="hidden" name="receipt_id" value={c.id} />)}
        </fieldset>
      )}
      <div className="field"><label htmlFor={`cl-${id}`}>{t("amount")}</label>
        <MoneyInput id={`cl-${id}`} name="amount" min="1" max={String(Math.max(most, 0))} required value={typed ?? String(most)} onChange={(e) => setTyped(e.target.value)} /></div>
      <DateField today={today} />
      {branches.length > 1 && (
        <div className="field cod-wide"><label htmlFor={`cl-b-${id}`}>{t("branch")}</label>
          <select id={`cl-b-${id}`} name="location_id" required defaultValue={branch}><option value="" data-hint>{t("chooseBranch")}</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}</select></div>
      )}
      {branches.length === 1 && <input type="hidden" name="location_id" value={branch} />}
      {kind === "DRIVER" && (
        <div className="field cod-wide"><label htmlFor={`cl-w-${id}`}>{t("whoPays")}</label>
          <select id={`cl-w-${id}`} name="bearer" required value={bearer} onChange={(e) => setBearer(e.target.value)}>
            <option value="" data-hint>{t("chooseWho")}</option><option value="SHOP">{t("company")}</option><option value="CARRIER">{t("holder", { name: who })}</option></select></div>
      )}
      <div className="field cod-wide"><label htmlFor={`cl-r-${id}`}>{t("what")}</label><input id={`cl-r-${id}`} name="reason" required placeholder={t("whatHint")} /></div>
      <p className="cod-wide cl-then" role="status">{!bearer ? t("thenPick") : t(bearer === "SHOP" ? "thenCompany" : "thenHolder", { name: who, amount: fmt(gone), left: fmt(Math.max(0, held - gone)) })}
        {bearer && gone < most - 0.005 && collections.length > 0 && ` ${t("rest", { name: who, amount: fmt(most - gone) })}`}</p>
    </Step>
  );
}
