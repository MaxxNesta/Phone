"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Loader2, X } from "lucide-react";
import { editRepairAction, repairCustomer, takeInAction } from "@/lib/repair-actions";
import { DAMAGE, LEFT_WITH, otherLeft, WARRANTY, withOther, type Warranty } from "@/lib/repair-rules";
import type { Channel, TenderIn } from "@/lib/payment-channels";
import type { Place } from "@/lib/give-out-why";
import { Seg } from "./give-out";
import { MoneyInput } from "./money-input";
import { notify } from "./toast";

// ------------------------------------------------------------- payment rows --

type PayRow = { key: number; channelId: string; accountId: string; reference: string; /** Null fills itself with what is left. */ amount: string | null };
const cents = (n: number) => Math.round(n * 100) / 100;

/** Money by one or more payment methods. The untouched row fills itself with what is left of `whole`. */
export function usePay(channels: Channel[], whole: number) {
  const [rows, setRows] = useState<PayRow[]>([{ key: 1, channelId: "", accountId: "", reference: "", amount: null }]);
  const channelOf = (r: PayRow) => channels.find((c) => c.id === r.channelId) ?? channels.find((c) => c.kind === "CASH") ?? channels[0];
  const typed = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0), rest = Math.max(0, cents(whole - typed));
  const amountOf = (r: PayRow) => (r.amount === null ? rest : Number(r.amount) || 0);
  const total = cents(rows.reduce((s, r) => s + amountOf(r), 0));
  const tenders: TenderIn[] = rows.filter((r) => amountOf(r) > 0 && channelOf(r)).map((r) => ({ channelId: channelOf(r).id, amount: amountOf(r), reference: r.reference.trim() || null, accountId: r.accountId || null }));
  const missing = rows.some((r) => amountOf(r) > 0 && channelOf(r)?.requiresReference && !r.reference.trim());
  return {
    rows, channels, channelOf, amountOf, total, tenders, missing,
    set: (key: number, over: Partial<PayRow>) => setRows((x) => x.map((r) => (r.key === key ? { ...r, ...over } : r))),
    drop: (key: number) => setRows((x) => x.filter((r) => r.key !== key)),
    add: () => {
      const used = rows.map((r) => channelOf(r)?.id), next = channels.find((c) => !used.includes(c.id)) ?? channels[0];
      setRows([...rows.map((r) => ({ ...r, channelId: channelOf(r)?.id ?? "" })), { key: Math.max(...rows.map((r) => r.key)) + 1, channelId: next?.id ?? "", accountId: "", reference: "", amount: rows.some((r) => r.amount === null) ? "" : null }]);
    },
  };
}
export type Pay = ReturnType<typeof usePay>;

export function PayRows({ pay, label, single }: { pay: Pay; label: string; single?: boolean }) {
  const t = useTranslations("repairs");
  if (!pay.channels.length) return <p className="gv-hint">{t("noMethods")}</p>;
  return <div className="rp-pay">
    {pay.rows.map((r) => {
      const c = pay.channelOf(r);
      return <div key={r.key} className="rp-payrow">
        <label>{t(single ? "backBy" : "paidBy")}<select value={c.id} onChange={(e) => pay.set(r.key, { channelId: e.target.value, accountId: "", reference: "" })}>{pay.channels.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label>{label}<MoneyInput min="0" value={r.amount ?? String(pay.amountOf(r) || "")} placeholder="0" onFocus={(e) => e.currentTarget.select()} onChange={(e) => pay.set(r.key, { amount: e.target.value })} /></label>
        {pay.rows.length > 1 && <button type="button" className="gb-x" aria-label={t("removePayment")} onClick={() => pay.drop(r.key)}><X size={16} aria-hidden="true" /></button>}
        {c.kind === "BANK" && (c.accounts?.length ?? 0) > 1 && <label>{t("bankAccount")}<select value={r.accountId || c.accountId || ""} onChange={(e) => pay.set(r.key, { accountId: e.target.value })}>{c.accounts!.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</select></label>}
        {c.kind !== "CASH" && <label>{t(c.requiresReference ? "transactionId" : "transactionIdMaybe")}<input value={r.reference} maxLength={80} autoComplete="off" onChange={(e) => pay.set(r.key, { reference: e.target.value })} /></label>}
      </div>;
    })}
    {!single && pay.rows.length < 5 && pay.channels.length > 1 && <button type="button" className="gv-link" onClick={pay.add}>{t("anotherMethod")}</button>}
  </div>;
}

// ------------------------------------------------------------- the phone --

export type Details = { device: string; colour: string; imei: string; damage: string[]; problem: string; leftWith: string[]; warranty: Warranty; note: string; technician: string };
const BLANK: Details = { device: "", colour: "", imei: "", damage: [], problem: "", leftWith: [], warranty: "NO", note: "", technician: "" };

function Chips({ all, on, label, hint, name, onPick, children }: { all: readonly string[]; on: string[]; label: string; hint?: string; name: (x: string) => string; onPick: (v: string[]) => void; children?: ReactNode }) {
  return <div role="group" aria-label={label}><small className="gv-lab">{label}{hint && <em className="rp-hint">{hint}</em>}</small><div className="rp-chips">
    {all.map((x) => <button key={x} type="button" aria-pressed={on.includes(x)} className={on.includes(x) ? "on" : ""} onClick={() => onPick(on.includes(x) ? on.filter((y) => y !== x) : [...on, x])}>{name(x)}</button>)}{children}
  </div></div>;
}

/** Who repairs it: a name used before is one tap, a new one is typed once. */
export function Technician({ names, value, onPick }: { names: string[]; value: string; onPick: (v: string) => void }) {
  const t = useTranslations("repairs");
  const [typing, setTyping] = useState(!names.length || (value !== "" && !names.includes(value)));
  return <div role="group" aria-label={t("technician")}><small className="gv-lab">{t("technician")}</small><div className="rp-chips">
    {names.map((n) => <button key={n} type="button" aria-pressed={!typing && value === n} className={!typing && value === n ? "on" : ""} onClick={() => { onPick(!typing && value === n ? "" : n); setTyping(false); }}>{n}</button>)}
    {names.length > 0 && <button type="button" aria-pressed={typing} className={typing ? "on" : ""} onClick={() => { onPick(""); setTyping(!typing); }}>{t("newTechnician")}</button>}
    {typing && <input value={value} maxLength={60} autoComplete="off" autoFocus={names.length > 0} aria-label={t("technicianName")} placeholder={t("technicianName")} onChange={(e) => onPick(e.target.value)} />}
  </div></div>;
}

function PhoneFields({ d, names, set }: { d: Details; names: string[]; set: (over: Partial<Details>) => void }) {
  const t = useTranslations("repairs");
  return <>
    <div className="gv-cols rp-three">
      <label>{t("device")}<input value={d.device} maxLength={120} placeholder="OPPO A78" onChange={(e) => set({ device: e.target.value })} /></label>
      <label>{t("colour")}<input value={d.colour} maxLength={60} onChange={(e) => set({ colour: e.target.value })} /></label>
      <label>{t("imei")}<input value={d.imei} maxLength={40} inputMode="numeric" autoComplete="off" onChange={(e) => set({ imei: e.target.value })} /></label>
    </div>
    <Chips all={DAMAGE} on={d.damage} label={t("wrong")} hint={t("chooseAll")} name={(x) => t(`damage.${x}`)} onPick={(damage) => set({ damage })} />
    <label>{t("words")}<textarea rows={2} value={d.problem} maxLength={1000} onChange={(e) => set({ problem: e.target.value })} /></label>
    <Chips all={LEFT_WITH} on={d.leftWith} label={t("leftWith")} name={(x) => t(`left.${x}`)} onPick={(leftWith) => set({ leftWith })}>
      <input value={otherLeft(d.leftWith)} maxLength={120} autoComplete="off" aria-label={t("leftOther")} placeholder={t("leftOther")} onChange={(e) => set({ leftWith: withOther(d.leftWith, e.target.value) })} />
    </Chips>
    <div className="gv-cols">
      <div><small className="gv-lab">{t("warranty")}</small><Seg value={d.warranty} label={t("warranty")} onPick={(warranty) => set({ warranty })} options={WARRANTY.map((w) => ({ value: w, label: t(`warrantyIs.${w}`) }))} /></div>
      <label>{t("note")}<input value={d.note} maxLength={1000} onChange={(e) => set({ note: e.target.value })} /></label>
    </div>
    <Technician names={names} value={d.technician} onPick={(technician) => set({ technician })} />
  </>;
}

/** Putting right what was written down as the phone came in. */
export function EditPhone({ id, was, names, onClose }: { id: string; was: Details; names: string[]; onClose: () => void }) {
  const t = useTranslations("repairs");
  const router = useRouter(), ref = useRef<HTMLDialogElement>(null);
  const [d, setD] = useState(was), [busy, save] = useTransition();
  useEffect(() => { ref.current?.showModal(); }, []);
  const submit = () => save(async () => {
    const r = await editRepairAction(id, d).catch(() => ({ error: t("notSaved") }));
    if ("error" in r) return notify("error", r.error);
    router.refresh(); ref.current?.close();
  });
  return <dialog ref={ref} className="gb-inside gv" aria-labelledby="rp-edit" onClose={onClose}><div>
    <header><h2 id="rp-edit">{t("editPhone")}</h2><button type="button" className="gb-x" aria-label={t("close")} onClick={() => ref.current?.close()}><X size={18} aria-hidden="true" /></button></header>
    <div className="gv-body rp-flush"><PhoneFields d={d} names={names} set={(o) => setD({ ...d, ...o })} /></div>
    <footer><button type="button" className="gv-go" disabled={busy || !d.device.trim()} onClick={submit}>{busy && <Loader2 size={16} className="usp-spin" aria-hidden="true" />}{t("save")}</button></footer>
  </div></dialog>;
}

// ------------------------------------------------------------- taking in --

export function TakeInForm({ places, names, channels, canAdd }: { places: Place[]; names: string[]; channels: Record<string, Channel[]>; canAdd: boolean }) {
  const t = useTranslations("repairs");
  const router = useRouter();
  const [locationId, setPlace] = useState(places[0].id);
  const [phone, setPhone] = useState(""), [name, setName] = useState("");
  /** Undefined while it is being looked up. */
  const [known, setKnown] = useState<{ id: string; name: string; code: string } | null | undefined>(null);
  const [d, setD] = useState(BLANK), [busy, save] = useTransition();
  const pay = usePay((channels[locationId] ?? []).filter((c) => c.accountId), 0);
  // Pressing twice, or again after a lost connection, takes one phone in.
  const id = useRef("");
  const digits = phone.replace(/\D/g, "").length;
  useEffect(() => {
    if (digits < 7) { setKnown(null); return; }
    let live = true; setKnown(undefined);
    const wait = setTimeout(() => repairCustomer(phone).then((p) => { if (live) setKnown(p); }, () => { if (live) setKnown(null); }), 300);
    return () => { live = false; clearTimeout(wait); };
  }, [phone, digits]);
  const ready = digits >= 6 && known !== undefined && (known || (canAdd && name.trim())) && d.device.trim() && !pay.missing;
  const submit = (print: boolean) => save(async () => {
    id.current ||= crypto.randomUUID();
    const r = await takeInAction({ ...d, id: id.current, locationId, partnerId: known?.id ?? null, customer: known ? null : { name, phone }, tenders: pay.tenders }).catch(() => ({ error: t("notSaved") }));
    if ("error" in r) { if ("use" in r && r.use) setKnown({ ...r.use, code: "" }); notify("error", r.error); return; }
    notify("success", t("saved", { no: r.no }));
    router.push(print ? `/repairs/${r.id}/slip?print=1` : `/repairs/${r.id}`);
  });
  const many = new Set(places.map((p) => p.branchId)).size > 1;
  return <>
    <div className="gv-head"><h1>{t("takeIn")}</h1>
      {places.length > 1 && <label className="gv-from"><small>{t("place")}</small><select value={locationId} onChange={(e) => setPlace(e.target.value)}>{places.map((p) => <option key={p.id} value={p.id}>{many && p.branch !== p.name ? `${p.branch} · ${p.name}` : p.name}</option>)}</select></label>}
    </div>
    <div className="gv-two">
      <div className="gv-main">
        <section className="gv-card"><div className="gv-h"><h2>{t("customer")}</h2></div>
          <div className="gv-body"><div className="gv-cols">
            <label>{t("phoneNumber")}<input type="tel" value={phone} maxLength={40} autoFocus autoComplete="off" placeholder="09…" onChange={(e) => setPhone(e.target.value)} /></label>
            {known ? <div><small className="gv-lab">{t("name")}</small><p className="rp-known"><b>{known.name}</b><small>{known.code}</small></p></div>
              : <label>{t("name")}<input value={name} maxLength={120} autoComplete="off" disabled={!canAdd} onChange={(e) => setName(e.target.value)} /></label>}
          </div>
          <p className="gv-hint" aria-live="polite">{digits < 7 ? t("phoneFirst") : known === undefined ? t("looking") : known ? t("knownCustomer") : t(canAdd ? "newCustomer" : "askToAdd")}</p></div>
        </section>
        <section className="gv-card"><div className="gv-h"><h2>{t("thePhone")}</h2></div><div className="gv-body"><PhoneFields d={d} names={names} set={(o) => setD({ ...d, ...o })} /></div></section>
      </div>
      <aside className="gv-card gv-panel gv-body rp-side">
        <h2>{t("depositMaybe")}</h2>
        <PayRows pay={pay} label={t("amount")} />
        <p className="gv-hint">{t("depositNote")}</p>
        <button type="button" className="gv-go" disabled={!ready || busy} onClick={() => submit(true)}>{busy && <Loader2 size={16} className="usp-spin" aria-hidden="true" />}{t("saveAndPrint")}</button>
        <button type="button" className="gb-second" disabled={!ready || busy} onClick={() => submit(false)}>{t("saveOnly")}</button>
      </aside>
    </div>
  </>;
}
