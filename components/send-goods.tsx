"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { DateField, Step } from "./cod-step";
import { sendGoodsAction } from "@/lib/cod-actions";
import type { ToSend } from "@/lib/cod";
import { soldAs } from "@/lib/pack-split";

export type Carrier = { id: string; name: string };
const whole = (n: number) => Math.abs(n - Math.round(n)) < 1e-6;

/**
 * An invoice's goods going out: who takes them, and how many of each line.
 * Every line starts at all that is left, in the unit it was sold in; part of
 * a pack is sent by choosing the piece.
 */
export function SendDialog({ cod, invoiceId, invoiceNo, lines, drivers, couriers, defaultBy, today, className, label }: {
  cod: boolean; invoiceId: string; invoiceNo: string; lines: ToSend[]; drivers: Carrier[]; couriers: Carrier[];
  /** "D:<driver>" or "C:<courier>" chosen on the invoice, if any. */
  defaultBy: string; today: string; className?: string; label?: string;
}) {
  const t = useTranslations("deliveryBoard");
  const p = useTranslations("codPanel");
  // A line is counted in its pack while what is left makes whole packs.
  const inPacks = (l: ToSend) => l.factor > 1 && !!l.pack && whole(l.qty / l.factor);
  const start = (l: ToSend) => ({ n: String(inPacks(l) ? Math.round(l.qty / l.factor) : l.qty), pack: inPacks(l), serials: "" });
  const [form, setForm] = useState<Record<string, ReturnType<typeof start>>>({});
  // What was typed belongs to what was left then: after a part goes out, the rest starts again at all of it.
  const left = lines.map((l) => `${l.lineId}:${l.qty}`).join();
  const of = (l: ToSend) => form[`${left}/${l.lineId}`] ?? start(l);
  const set = (l: ToSend, patch: Partial<ReturnType<typeof start>>) => setForm((f) => ({ ...f, [`${left}/${l.lineId}`]: { ...of(l), ...patch } }));
  const pieces = (l: ToSend) => Math.round((Number(of(l).n) || 0) * (of(l).pack ? l.factor : 1) * 10000) / 10000;
  const json = useMemo(() => JSON.stringify(lines.map((l) => ({ lineId: l.lineId, qty: pieces(l), serials: of(l).serials.split(/[\s,]+/).filter(Boolean) }))
    .filter((l) => l.qty > 0)), [lines, form]); // eslint-disable-line react-hooks/exhaustive-deps
  const part = lines.some((l) => pieces(l) < l.qty - 0.0001);
  return (
    <Step action={sendGoodsAction} className={className} label={label ?? t("send")} pendingLabel={p("posting")}
      title={t("sendTitle", { no: invoiceNo })} detail={cod ? p("dispatchDetail") : t("sendDetail")} confirmLabel={part ? t("sendPart") : t("sendAll")}>
      <input type="hidden" name="invoice_id" value={invoiceId} />
      <input type="hidden" name="lines" value={json} />
      <div className="field">
        <label>{t("whoTakes")}</label>
        <select name="collector" defaultValue={defaultBy} required aria-label={t("whoTakes")}>
          <option value="" disabled>{p("choose")}</option>
          {drivers.length > 0 && <optgroup label={p("ourDrivers")}>{drivers.map((d) => <option key={d.id} value={`D:${d.id}`}>{d.name}</option>)}</optgroup>}
          {couriers.length > 0 && <optgroup label={p("courierCompanies")}>{couriers.map((c) => <option key={c.id} value={`C:${c.id}`}>{c.name}</option>)}</optgroup>}
          {!cod && <option value="PICKUP">{t("pickup")}</option>}
        </select>
      </div>
      <DateField today={today} />
      <ul className="sg-lines cod-wide">
        {lines.map((l) => (
          <li key={l.lineId}>
            <span className="sg-item">{l.item}<small>{t("leftToSend", { n: soldAs(l.qty, l) })}</small></span>
            <span className="sg-qty">
              <input type="number" min="0" max={of(l).pack ? l.qty / l.factor : l.qty} step={l.serial || of(l).pack ? 1 : "any"} value={of(l).n}
                aria-label={t("howMany", { item: l.item })} onChange={(e) => set(l, { n: e.target.value })} />
              {l.factor > 1 && l.pack ? (
                <select aria-label={t("unitOf", { item: l.item })} value={of(l).pack ? "pack" : "base"}
                  onChange={(e) => { const pack = e.target.value === "pack"; set(l, { pack, n: String(pack ? Math.floor(l.qty / l.factor) : l.qty) }); }}>
                  <option value="pack">{l.pack}</option>
                  <option value="base">{l.base}</option>
                </select>
              ) : <b>{l.base}</b>}
            </span>
            {l.serial && (
              <textarea rows={2} placeholder={p("scanGoingOut")} aria-label={p("scanGoingOut")} value={of(l).serials}
                onChange={(e) => set(l, { serials: e.target.value })} />
            )}
          </li>
        ))}
      </ul>
      {part && <p className="hint cod-wide">{t("restWaits")}</p>}
    </Step>
  );
}
