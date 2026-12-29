"use client";

import { useActionState, useMemo, useRef, useState } from "react";
import { Download, Minus, Plus, ScanLine, Users, X } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ActionResult } from "@/lib/actions";
import { useNotice } from "@/components/toast";
import { WarehouseSelect } from "@/components/warehouse-select";
import { scans } from "@/lib/barcode";
import { MoneyInput } from "./money-input";

/**
 * Receive consigned goods (2026-12-08, from the owner-approved preview):
 * choose the consignor as a card, count what arrived with − and + (or scan a
 * barcode: each scan adds one), and a dark summary on the side. A product the
 * consignor has not sent before can be added with its terms, which go on the
 * agreement as it is received (as before). Posts what it always posted.
 */
type AgreementLine = {
  lineId: string; itemId: string; itemCode: string; itemName: string;
  pricingMethod: "PERCENTAGE" | "FIXED"; pricingValue: number; isActive: boolean;
};
type Agreement = { id: string; partnerId: string; partnerCode: string; partnerName: string; lines: AgreementLine[] };
type Item = { id: string; code: string; name: string; barcode?: string | null; is_stocked?: boolean };
type Extra = { itemId: string; code: string; name: string; method: "PERCENTAGE" | "FIXED"; value: string };

const TONES = ["#F2D98B", "#BFD2EE", "#E8A27F", "#B9DCC4", "#D9C3EC", "#F3C1C9"];
const money = (v: number) => Math.round(v).toLocaleString("en-US");


export function ConsignmentReceiveForm({ agreements, locations, today, action, items = [] }: {
  agreements: Agreement[];
  locations: { id: string; code: string; name: string }[];
  today: string;
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  items?: Item[];
}) {
  const t = useTranslations("consignmentReceiveForm");
  const rule = (m: string, v: number | string) => (m === "PERCENTAGE" ? t("rulePct", { v }) : t("ruleFixed", { v: money(Number(v)) }));
  const [attemptKey] = useState(() => crypto.randomUUID());
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action as never, null);
  useNotice(state);
  const [agreementId, setAgreementId] = useState(agreements.length === 1 ? agreements[0].id : "");
  const [locationId, setLocationId] = useState(locations[0]?.id ?? "");
  const [docDate, setDocDate] = useState(today);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [extras, setExtras] = useState<Extra[]>([]);
  const [q, setQ] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const scan = useRef<HTMLInputElement>(null);

  const agreement = agreements.find((a) => a.id === agreementId) ?? null;
  const agreed = (agreement?.lines ?? []).filter((l) => l.isActive);
  const pick = (id: string) => { setAgreementId(id); setQty({}); setExtras([]); setNote(null); setTimeout(() => scan.current?.focus(), 0); };
  const bump = (itemId: string, d: number) => setQty((m) => ({ ...m, [itemId]: Math.max(0, (m[itemId] ?? 0) + d) }));

  const matches = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t || !agreement) return [] as Item[];
    return items.filter((i) => i.is_stocked !== false && !agreed.some((l) => l.itemId === i.id) && !extras.some((x) => x.itemId === i.id)
      && (i.code.toLowerCase().includes(t) || i.name.toLowerCase().includes(t) || scans(i, q.trim()))).slice(0, 6);
  }, [q, items, agreed, extras, agreement]);

  const onScan = () => {
    const s = q.trim();
    if (!s || !agreement) return;
    const hit = items.find((i) => scans(i, s) || i.code.toLowerCase() === s.toLowerCase());
    if (hit && (agreed.some((l) => l.itemId === hit.id) || extras.some((x) => x.itemId === hit.id))) {
      bump(hit.id, 1); setNote(`+1 ${hit.name}`); setQ(""); return;
    }
    if (hit) { addExtra(hit); setQ(""); return; }
    if (matches.length === 1) { addExtra(matches[0]); setQ(""); return; }
    setNote(matches.length ? t("chooseBelow") : t("nothingCalled", { q: s }));
  };
  const addExtra = (i: Item) => {
    setExtras((xs) => [...xs, { itemId: i.id, code: i.code, name: i.name, method: "PERCENTAGE", value: "" }]);
    bump(i.id, 1); setNote(t("added", { name: i.name }));
  };

  const lines = [
    ...agreed.filter((l) => (qty[l.itemId] ?? 0) > 0).map((l) => ({ itemId: l.itemId, agreementLineId: l.lineId, qty: qty[l.itemId], pricingMethod: null, pricingValue: null, name: l.itemName })),
    ...extras.filter((x) => (qty[x.itemId] ?? 0) > 0).map((x) => ({ itemId: x.itemId, agreementLineId: null, qty: qty[x.itemId], pricingMethod: x.method, pricingValue: Number(x.value) || 0, name: x.name })),
  ];
  const units = lines.reduce((a, l) => a + l.qty, 0);
  const termsMissing = extras.some((x) => (qty[x.itemId] ?? 0) > 0 && !(Number(x.value) > 0));
  const payload = JSON.stringify(lines.map(({ name: _n, ...l }) => l));

  return (
    <form action={formAction} className="csg">
      <input type="hidden" name="idempotency_key" value={attemptKey} />
      <input type="hidden" name="lines" value={payload} />
      <input type="hidden" name="partner_id" value={agreement?.partnerId ?? ""} />
      <header className="csg-head"><div><h1>{t("title")}</h1><p>{t("sub")}</p></div></header>

      <div className="csg-pair wide">
        <section className="csg-card">
          <div className="csg-card-h"><span className="csg-card-t"><span className="csg-ic" aria-hidden="true"><Users size={17} /></span>{t("from")}</span></div>
          {agreements.length === 0 ? <p className="csg-fine">{t("noAgreements")}</p> : (
            <div className="csg-who" role="radiogroup" aria-label={t("consignor")}>
              {agreements.map((a, i) => (
                <button key={a.id} type="button" role="radio" aria-checked={agreementId === a.id} className={agreementId === a.id ? "on" : ""} onClick={() => pick(a.id)}>
                  <i style={{ background: TONES[i % TONES.length] }} /><b>{a.partnerName}</b><small>{t("productsAgreed", { n: a.lines.filter((l) => l.isActive).length })}</small>
                </button>))}
            </div>)}
          <div className="csg-row2">
            <label className="csg-f2"><span>{t("warehouse")}</span><WarehouseSelect locations={locations} name="location_id" value={locationId} onChange={(e) => setLocationId(e.target.value)} required /></label>
            <label className="csg-f2"><span>{t("date")}</span><input name="doc_date" type="date" value={docDate} onChange={(e) => setDocDate(e.target.value)} required /></label>
          </div>
          {agreement && <>
            <div className="csg-scan">
              <span className="csg-ic" aria-hidden="true"><ScanLine size={17} /></span>
              <input ref={scan} value={q} onChange={(e) => { setQ(e.target.value); setNote(null); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); onScan(); } }}
                placeholder={t("scanPh")} aria-label={t("scanAria")} autoComplete="off" />
            </div>
            {note && <p className="csg-fine">{note}</p>}
            {matches.length > 0 && (
              <div className="csg-matches">{matches.map((i) => <button key={i.id} type="button" onClick={() => { addExtra(i); setQ(""); }}><b>{i.name}</b><small>{i.code} · {t("notOnAgreement", { name: agreement.partnerName })}</small></button>)}</div>)}
            {agreed.map((l) => (
              <div key={l.lineId} className="csg-rline">
                <span><b>{l.itemName}</b><small>{l.itemCode} · {t("youPay", { rule: rule(l.pricingMethod, l.pricingValue) })}</small></span>
                <Stepper value={qty[l.itemId] ?? 0} label={l.itemName} onBump={(d) => bump(l.itemId, d)} onSet={(v) => setQty((m) => ({ ...m, [l.itemId]: v }))} />
              </div>))}
            {extras.map((x) => (
              <div key={x.itemId} className="csg-rline new">
                <span><b>{x.name}</b><small>{x.code} · {t("newFor", { name: agreement.partnerName })}</small>
                  <span className="csg-terms">
                    <select value={x.method} aria-label={t("howYouPay", { name: x.name })} onChange={(e) => setExtras((xs) => xs.map((y) => y.itemId === x.itemId ? { ...y, method: e.target.value as Extra["method"] } : y))}>
                      <option value="PERCENTAGE">{t("optPct")}</option><option value="FIXED">{t("optFixed")}</option></select>
                    <MoneyInput value={x.value} placeholder={x.method === "PERCENTAGE" ? "75" : "15000"} aria-label={t("whatYouPay", { name: x.name })}
                      onChange={(e) => setExtras((xs) => xs.map((y) => y.itemId === x.itemId ? { ...y, value: e.target.value.replace(/[^\d.]/g, "") } : y))} />
                    <button type="button" className="csg-x" aria-label={t("remove", { name: x.name })} onClick={() => { setExtras((xs) => xs.filter((y) => y.itemId !== x.itemId)); setQty((m) => ({ ...m, [x.itemId]: 0 })); }}><X size={14} /></button>
                  </span></span>
                <Stepper value={qty[x.itemId] ?? 0} label={x.name} onBump={(d) => bump(x.itemId, d)} onSet={(v) => setQty((m) => ({ ...m, [x.itemId]: v }))} />
              </div>))}
            {agreed.length === 0 && extras.length === 0 && <p className="csg-fine">{t("nothingAgreed", { name: agreement.partnerName })}</p>}
          </>}
        </section>

        <section className="csg-card dark">
          <div className="csg-card-h"><span className="csg-card-t"><span className="csg-ic" aria-hidden="true"><Download size={17} /></span>{t("thisDelivery")}</span></div>
          <div className="csg-sum"><b>{money(units)}</b><small>{agreement ? t("unitsFrom", { name: agreement.partnerName }) : t("chooseFrom")}</small></div>
          {lines.map((l) => <div key={l.itemId} className="csg-srow"><span>{l.name}</span><b>{money(l.qty)}</b></div>)}
          <label className="csg-f"><span>{t("deliveryNote")}</span><input name="reference" placeholder={t("deliveryNotePh")} /></label>
          <button type="submit" className="csg-pill light wide" disabled={pending || !agreement || units === 0 || termsMissing}>
            {pending ? t("receiving") : termsMissing ? t("agreeFirst") : t("receiveN", { n: money(units) })}</button>
          <p className="csg-fine light">{agreement ? t("footNamed", { name: agreement.partnerName }) : t("foot")}</p>
        </section>
      </div>
    </form>
  );
}

function Stepper({ value, label, onBump, onSet }: { value: number; label: string; onBump: (d: number) => void; onSet: (v: number) => void }) {
  const t = useTranslations("consignmentReceiveForm");
  return (
    <span className="csg-step">
      <button type="button" onClick={() => onBump(-1)} aria-label={t("oneLess", { name: label })}><Minus size={16} /></button>
      <input inputMode="numeric" value={value || ""} placeholder="0" aria-label={t("received", { name: label })} onChange={(e) => onSet(Number(e.target.value.replace(/\D/g, "")) || 0)} />
      <button type="button" onClick={() => onBump(1)} aria-label={t("oneMore", { name: label })}><Plus size={16} /></button>
    </span>
  );
}
