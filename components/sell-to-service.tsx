"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronDown, Loader2, Minus, Plus, X } from "lucide-react";
import { payForPartsAction, saleLeftAction, sellToServiceAction, takePartsBackAction, type Refused } from "@/lib/service-sale-actions";
import type { Channel } from "@/lib/payment-channels";
import type { BackLine, SalePart } from "@/lib/service-sales";
import { PayRows, usePay } from "./repair-form";
import { SearchSelect } from "./search-select";
import { notify } from "./toast";

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
type Names = { service: string; phone: string };
const Stop = ({ stop }: { stop: Refused }) => <p className="rp-stop" role="alert">{stop.error} {stop.fix && <Link href={stop.fix.href}>{stop.fix.label}</Link>}</p>;

/** Parts and how many. The price is the shop's own and cannot be typed: Service pays what any customer pays. */
export function SellToService({ serviceId, names, parts, today }: { serviceId: string; names: Names; parts: SalePart[]; today: string }) {
  const t = useTranslations("partsForService");
  const router = useRouter();
  const [rows, setRows] = useState<{ id: string; qty: number }[]>([]), [day, setDay] = useState(today), [stop, setStop] = useState<Refused | null>(null);
  const [busy, run] = useTransition();
  const of = (id: string) => parts.find((p) => p.id === id)!;
  const total = rows.reduce((n, r) => n + r.qty * (of(r.id).price ?? 0), 0);
  const unpriced = rows.map((r) => of(r.id)).find((p) => !p.price);
  const set = (id: string, qty: number) => setRows((x) => x.map((r) => (r.id === id ? { ...r, qty: Math.max(1, Math.min(Math.max(1, Math.floor(of(id).free)), qty || 1)) } : r)));
  const lines = rows.map((r) => ({ itemId: r.id, qty: r.qty })), said = JSON.stringify([lines, day]);
  // One number for one list: pressing twice, or again after a lost connection, sells once.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new key for every change of what is sold
  const key = useMemo(() => crypto.randomUUID(), [said]);
  const sell = () => run(async () => {
    const r = await sellToServiceAction({ key, serviceId, day, lines }).catch(() => ({ error: t("notSaved") }) as Refused);
    if ("error" in r) { setStop(r); return; }
    notify("success", t("sold", { ...names, no: r.no }));
    router.push(`/documents/${r.id}`);
  });

  return <div className="gv-two">
    <div className="gv-main">
      {stop && <Stop stop={stop} />}
      <section className="gv-card">
        <div className="gv-h"><h2>{t("parts")}</h2></div>
        {rows.map((r) => { const p = of(r.id); return <div key={r.id} className="rp-line part">
          <span className="gv-name"><b>{p.name}</b><small className={p.price ? "" : "bad"}>{p.price ? t("each", { n: fmt(p.price), have: fmt(p.free), unit: p.unit }) : t("noPrice", names)}</small></span>
          <span className="gv-step">
            <button type="button" aria-label={t("less", { name: p.name })} disabled={r.qty <= 1} onClick={() => set(r.id, r.qty - 1)}><Minus size={13} aria-hidden="true" /></button>
            <label><input inputMode="numeric" value={r.qty} aria-label={`${p.name}, ${p.unit}`} onFocus={(e) => e.target.select()} onChange={(e) => set(r.id, Number(e.target.value.replace(/\D/g, "")))} /><small>{p.unit}</small></label>
            <button type="button" aria-label={t("more", { name: p.name })} disabled={r.qty >= Math.floor(p.free)} onClick={() => set(r.id, r.qty + 1)}><Plus size={13} aria-hidden="true" /></button></span>
          <strong>{p.price ? fmt(r.qty * p.price) : "—"}</strong>
          <button type="button" className="gb-x" aria-label={t("remove", { name: p.name })} onClick={() => setRows((x) => x.filter((y) => y.id !== r.id))}><X size={16} aria-hidden="true" /></button>
        </div>; })}
        <div className="gv-foot"><span className="gv-add"><SearchSelect key={rows.length} value="" aria-label={t("add")} placeholder={t("searchPart")} onChange={(e) => e.target.value && setRows((x) => [...x, { id: e.target.value, qty: 1 }])}>
          <option value="">{t("add")}</option>
          {parts.filter((p) => p.free >= 1 && !rows.some((r) => r.id === p.id)).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
        </SearchSelect><ChevronDown size={16} aria-hidden="true" /></span>
          {!parts.some((p) => p.free >= 1) && <span className="gv-hint">{t("noStock", names)}</span>}</div>
      </section>
    </div>
    <aside className="gv-card gv-panel rp-side gv-body">
      <div><small>{t("total")}</small><p className="gv-big" aria-live="polite" key={total}>{fmt(total)}<span>MMK</span></p></div>
      <label>{t("date")}<input type="date" value={day} max={today} onChange={(e) => setDay(e.target.value)} /></label>
      {unpriced && <p className="gv-use">{t("setPrice", { ...names, name: unpriced.name })} <Link href="/items/prices">{t("priceLevels")}</Link></p>}
      <button type="button" className="gv-go" disabled={busy || !rows.length || !!unpriced || !day} onClick={sell}>{busy && <Loader2 size={16} className="usp-spin" aria-hidden="true" />}{t("sell", names)}</button>
      <p className="gv-hint">{t("after", names)}</p>
    </aside>
  </div>;
}

/** A wrong part, or one too many, comes back: how many of each, at the price it was sold for. */
export function TakeBack(props: { serviceId: string; names: Names; sale: { id: string; no: string }; today: string }) {
  const t = useTranslations("partsForService");
  const [open, setOpen] = useState(false);
  return <><button type="button" className="ghost tiny" onClick={() => setOpen(true)}>{t("takeBack")}</button>{open && <BackBox {...props} onClose={() => setOpen(false)} />}</>;
}

function BackBox({ serviceId, names, sale, today, onClose }: { serviceId: string; names: Names; sale: { id: string; no: string }; today: string; onClose: () => void }) {
  const t = useTranslations("partsForService");
  const router = useRouter(), ref = useRef<HTMLDialogElement>(null);
  const [left, setLeft] = useState<BackLine[] | null>(null), [qty, setQty] = useState<Record<string, number>>({}), [day, setDay] = useState(today), [stop, setStop] = useState<Refused | null>(null);
  const [busy, run] = useTransition();
  useEffect(() => { ref.current?.showModal(); saleLeftAction(serviceId, sale.id).then(setLeft, () => { setLeft([]); setStop({ error: t("notRead") }); }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (l: BackLine, n: number) => setQty((x) => ({ ...x, [l.lineId]: Math.max(0, Math.min(l.left, n || 0)) }));
  const lines = (left ?? []).filter((l) => qty[l.lineId] > 0).map((l) => ({ lineId: l.lineId, qty: qty[l.lineId] })), off = (left ?? []).reduce((n, l) => n + (qty[l.lineId] ?? 0) * l.price, 0);
  const said = JSON.stringify([lines, day]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new key for every change of what comes back
  const key = useMemo(() => crypto.randomUUID(), [said]);
  const send = () => run(async () => {
    const r = await takePartsBackAction({ key, serviceId, saleId: sale.id, day, lines }).catch(() => ({ error: t("notSaved") }) as Refused);
    if ("error" in r) { setStop(r); return; }
    notify("success", t("backDone", { ...names, no: r.no }));
    ref.current?.close(); router.refresh();
  });
  return <dialog ref={ref} className="gb-inside gv rp-box rp" aria-labelledby="back-parts" onClose={onClose}><div>
    <header><h2 id="back-parts">{t("takeBackOf", { no: sale.no })}</h2><button type="button" className="gb-x" aria-label={t("close")} onClick={() => ref.current?.close()}><X size={18} aria-hidden="true" /></button></header>
    <div>{left === null ? <p className="gv-hint">{t("loading")}</p> : left.map((l) => <div key={l.lineId} className="rp-line part">
      <span className="gv-name"><b>{l.name}</b><small>{t("backEach", { n: fmt(l.price), left: fmt(l.left), unit: l.unit })}</small></span>
      <span className="gv-step">
        <button type="button" aria-label={t("less", { name: l.name })} disabled={!qty[l.lineId]} onClick={() => set(l, (qty[l.lineId] ?? 0) - 1)}><Minus size={13} aria-hidden="true" /></button>
        <label><input inputMode="numeric" value={qty[l.lineId] ?? 0} aria-label={`${l.name}, ${l.unit}`} onFocus={(e) => e.target.select()} onChange={(e) => set(l, Number(e.target.value.replace(/\D/g, "")))} /><small>{l.unit}</small></label>
        <button type="button" aria-label={t("more", { name: l.name })} disabled={(qty[l.lineId] ?? 0) >= l.left} onClick={() => set(l, (qty[l.lineId] ?? 0) + 1)}><Plus size={13} aria-hidden="true" /></button></span>
      <strong>{fmt((qty[l.lineId] ?? 0) * l.price)}</strong></div>)}</div>
    <div className="gv-body rp-flush"><label>{t("date")}<input type="date" value={day} max={today} onChange={(e) => setDay(e.target.value)} /></label>
      <p className="gv-hint">{t("backNote", names)}</p></div>
    {stop && <Stop stop={stop} />}
    <footer><button type="button" className="gv-go" disabled={busy || !lines.length || !day} onClick={send}>{busy && <Loader2 size={16} className="usp-spin" aria-hidden="true" />}{t("takeBackN", { n: fmt(off) })}</button></footer>
  </div></dialog>;
}

export function PayForParts({ serviceId, names, owes, channels, today }: { serviceId: string; names: Names; owes: number; channels: Channel[]; today: string }) {
  const t = useTranslations("partsForService");
  const [open, setOpen] = useState(false);
  return <><button type="button" className="pl-export" onClick={() => setOpen(true)}>{t("pay", names)}</button>
    {open && <PayBox {...{ serviceId, names, owes, channels, today }} onClose={() => setOpen(false)} />}</>;
}

function PayBox({ serviceId, names, owes, channels, today, onClose }: { serviceId: string; names: Names; owes: number; channels: Channel[]; today: string; onClose: () => void }) {
  const t = useTranslations("partsForService");
  const router = useRouter(), ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const pay = usePay(channels, owes), [day, setDay] = useState(today), [stop, setStop] = useState<Refused | null>(null);
  const [busy, run] = useTransition();
  const said = JSON.stringify([pay.tenders, day]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new key for every change of what is paid
  const key = useMemo(() => crypto.randomUUID(), [said]);
  const left = Math.round((owes - pay.total) * 100) / 100;
  const send = () => run(async () => {
    const r = await payForPartsAction({ key, serviceId, day, tenders: pay.tenders }).catch(() => ({ error: t("notSaved") }) as Refused);
    if ("error" in r) { setStop(r); return; }
    notify("success", t("paidDone", { ...names, no: r.no }));
    ref.current?.close(); router.refresh();
  });
  return <dialog ref={ref} className="gb-inside gv rp-box" aria-labelledby="pay-parts" onClose={onClose}><div>
    <header><h2 id="pay-parts">{t("pay", names)}</h2><button type="button" className="gb-x" aria-label={t("close")} onClick={() => ref.current?.close()}><X size={18} aria-hidden="true" /></button></header>
    <div className="rp-boxbody gv-body rp-flush">
      <div className="rp-boxleft"><dl className="rp-sum">
        <div><dt>{t("owesNow", names)}</dt><dd>{fmt(owes)}</dd></div>
        <div className="sum"><dt>{t("leftAfter")}</dt><dd>{fmt(Math.max(0, left))}</dd></div></dl>
        <label>{t("date")}<input type="date" value={day} max={today} onChange={(e) => setDay(e.target.value)} /></label></div>
      <div className="rp-boxright"><PayRows pay={pay} label={t("amount")} />
        {left < -0.005 && <p className="gv-use" role="alert">{t("tooMuch", { ...names, n: fmt(owes) })}</p>}
        <p className="gv-hint">{t("payNote", names)}</p></div>
    </div>
    {stop && <Stop stop={stop} />}
    <footer><button type="button" className="gv-go" disabled={busy || !(pay.total > 0) || left < -0.005 || pay.missing || !day} onClick={send}>{busy && <Loader2 size={16} className="usp-spin" aria-hidden="true" />}{t("payN", { n: fmt(pay.total) })}</button></footer>
  </div></dialog>;
}
