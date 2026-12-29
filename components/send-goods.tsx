"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { DateField, Step } from "./cod-step";
import { receivedAction, sendGoodsAction } from "@/lib/cod-actions";
import type { Parcel, ToSend } from "@/lib/cod";
import { soldAs } from "@/lib/pack-split";

export type Carrier = { id: string; name: string };
const whole = (n: number) => Math.abs(n - Math.round(n)) < 1e-6;

/**
 * How many of each line, starting at all of it in the unit it was sold in;
 * part of a pack is typed by choosing the piece. Posted as `lines`, in pieces.
 */
export function GoodsLines({ lines, note, scan, scanAll, tick, onPart }: {
  lines: ToSend[]; note: (left: string) => string; scan: string;
  /** IMEIs are asked for even when all of the line goes. */
  scanAll?: boolean;
  /** Each line is ticked once counted, and nothing posts before all are. */
  tick?: boolean; onPart: (part: boolean) => void;
}) {
  const t = useTranslations("deliveryBoard");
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
  useEffect(() => onPart(part), [part, onPart]);
  const [counted, setCounted] = useState<Record<string, boolean>>({});
  const done = (l: ToSend) => !!counted[`${left}/${l.lineId}`];
  const mark = (ls: ToSend[], on: boolean) => setCounted((c) => ({ ...c, ...Object.fromEntries(ls.map((l) => [`${left}/${l.lineId}`, on])) }));
  const toCount = lines.filter((l) => !done(l)).length;
  const press = (l: ToSend, by: number) => set(l, { n: String(Math.max(0, Math.min(of(l).pack ? l.qty / l.factor : l.qty, (Number(of(l).n) || 0) + by))) });
  return (
    <>
      <input type="hidden" name="lines" value={json} />
      <ul className="sg-lines cod-wide">
        {lines.map((l) => (
          <li key={l.lineId}>
            <span className="sg-item">{l.item}<small>{note(soldAs(l.qty, l))}
              {tick && done(l) && (pieces(l) < l.qty - 0.0001 ? <b className="sg-miss"> · {t("missing", { n: soldAs(Math.round((l.qty - pieces(l)) * 10000) / 10000, l) })}</b> : <b className="sg-all"> · {t("allHere")}</b>)}</small></span>
            <span className="sg-qty">
              {tick && <button type="button" className="sg-step" aria-label={t("oneLess", { item: l.item })} onClick={() => press(l, -1)}>−</button>}
              <input type="number" min="0" max={of(l).pack ? l.qty / l.factor : l.qty} step={l.serial || of(l).pack ? 1 : "any"} value={of(l).n}
                aria-label={t("howMany", { item: l.item })} onChange={(e) => set(l, { n: e.target.value })} />
              {tick && <button type="button" className="sg-step" aria-label={t("oneMore", { item: l.item })} onClick={() => press(l, 1)}>+</button>}
              {l.factor > 1 && l.pack ? (
                <select aria-label={t("unitOf", { item: l.item })} value={of(l).pack ? "pack" : "base"}
                  onChange={(e) => { const pack = e.target.value === "pack"; set(l, { pack, n: String(pack ? Math.floor(l.qty / l.factor) : l.qty) }); }}>
                  <option value="pack">{l.pack}</option>
                  <option value="base">{l.base}</option>
                </select>
              ) : <b>{l.base}</b>}
              {tick && <input type="checkbox" className="sg-tick" required checked={done(l)} aria-label={t("counted", { item: l.item })} onChange={(e) => mark([l], e.target.checked)} />}
            </span>
            {l.serial && (scanAll || (pieces(l) > 0 && pieces(l) < l.qty)) && (
              <textarea rows={2} placeholder={scan} aria-label={scan} value={of(l).serials}
                onChange={(e) => set(l, { serials: e.target.value })} />
            )}
          </li>
        ))}
      </ul>
      {tick && toCount > 0 && (
        <p className="sg-left cod-wide">{t("leftToCount", { n: toCount })}
          {lines.length > 1 && <button type="button" className="ghost tiny" onClick={() => mark(lines, true)}>{t("tickRest")}</button>}</p>
      )}
    </>
  );
}

/**
 * An invoice's goods going out: how they travel, who takes them, and how many
 * of each line. On our truck they stay ours until received; on the customer's
 * own transport they are theirs as they leave (0300).
 */
export function SendDialog({ cod, invoiceId, invoiceNo, lines, drivers, couriers, defaultBy, today, className, label }: {
  cod: boolean; invoiceId: string; invoiceNo: string; lines: ToSend[]; drivers: Carrier[]; couriers: Carrier[];
  /** "D:<driver>" or "C:<courier>" chosen on the invoice, if any. */
  defaultBy: string; today: string; className?: string; label?: string;
}) {
  const t = useTranslations("deliveryBoard");
  const p = useTranslations("codPanel");
  const [part, setPart] = useState(false);
  const [theirs, setTheirs] = useState(false);
  return (
    <Step action={sendGoodsAction} className={className} label={label ?? t("send")} pendingLabel={p("posting")}
      title={t("sendTitle", { no: invoiceNo })} detail={cod ? p("dispatchDetail") : theirs ? t("theirsDetail") : t("sendDetail")} confirmLabel={part ? t("sendPart") : t("sendAll")}>
      <input type="hidden" name="invoice_id" value={invoiceId} />
      {!cod && (
        <div className="cod-wide pay-pick" role="group" aria-label={t("howTravels")}>
          <button type="button" aria-pressed={!theirs} className={theirs ? "" : "on"} onClick={() => setTheirs(false)}>{t("ourTruck")}</button>
          <button type="button" aria-pressed={theirs} className={theirs ? "on" : ""} onClick={() => setTheirs(true)}>{t("theirTransport")}</button>
        </div>
      )}
      {theirs ? <input type="hidden" name="collector" value="PICKUP" /> : (
        <div className="field">
          <label>{t("whoTakes")}</label>
          <select name="collector" defaultValue={defaultBy} required aria-label={t("whoTakes")}>
            <option value="" disabled>{p("choose")}</option>
            {drivers.length > 0 && <optgroup label={p("ourDrivers")}>{drivers.map((d) => <option key={d.id} value={`D:${d.id}`}>{d.name}</option>)}</optgroup>}
            {couriers.length > 0 && <optgroup label={p("courierCompanies")}>{couriers.map((c) => <option key={c.id} value={`C:${c.id}`}>{c.name}</option>)}</optgroup>}
          </select>
        </div>
      )}
      <DateField today={today} />
      <GoodsLines lines={lines} note={(n) => t("leftToSend", { n })} scan={p("scanGoingOut")} scanAll onPart={setPart} />
      {part && <p className="hint cod-wide">{t("restWaits")}</p>}
    </Step>
  );
}

/** The customer has it: all, or fewer with the rest still on the way. The sale posts on the day it was received. */
export function Received({ p, today, className, label }: { p: Parcel; today: string; className?: string; label?: string }) {
  const t = useTranslations("deliveryBoard");
  const c = useTranslations("codPanel");
  const [part, setPart] = useState(false);
  const lines = useMemo(() => p.lines.map((l) => ({ ...l, serial: l.serials.length > 0 })), [p.lines]);
  return (
    <Step action={receivedAction} className={className} label={label ?? t("received")} pendingLabel={c("posting")}
      title={t("receivedTitle", { no: p.no })} detail={p.free ? t("receivedFree") : t("receivedDetail")} confirmLabel={part ? t("receivedPart") : t("receivedAll")}>
      <input type="hidden" name="parcel_id" value={p.id} />
      <DateField today={today} min={p.date} label={t("receivedOn")} />
      <GoodsLines lines={lines} note={(n) => t("onTheWay", { n })} scan={t("scanTaken")} onPart={setPart} />
      {part && <p className="hint cod-wide">{t("restOnWay")}</p>}
    </Step>
  );
}
