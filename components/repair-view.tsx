"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Check, ChevronDown, Loader2, Minus, Plus, X } from "lucide-react";
import { repairPart, settleRepairAction, undoStepAction, type Refused, type SettleForm } from "@/lib/repair-actions";
import { chargeTotal, LEFT_WITH, otherLeft, repairMoney } from "@/lib/repair-rules";
import type { PartLine, RepairTicket } from "@/lib/repairs";
import type { Channel } from "@/lib/payment-channels";
import { dateTime } from "@/lib/format";
import { MoneyInput } from "./money-input";
import { EditPhone, PayRows, Technician, usePay } from "./repair-form";
import { SearchSelect } from "./search-select";
import { notify } from "./toast";

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
type Mode = "FINISH" | "NOT_REPAIRED" | "PAY" | "DEPOSIT";

/** One repair: what it costs, what is paid, and the next step. */
export function RepairView({ ticket: r, names, channels, parts: shelf, work, canVoid, mayRefund, today }: {
  ticket: RepairTicket; names: string[]; channels: Channel[]; parts: { id: string; code: string; name: string; at: string | null }[]; work: boolean; canVoid: boolean; mayRefund: boolean; today: string;
}) {
  const t = useTranslations("repairs");
  const router = useRouter();
  const [fee, setFee] = useState(String(r.fee || "")), [parts, setParts] = useState<PartLine[]>(r.parts);
  const [mode, setMode] = useState<Mode | null>(null), [editing, setEditing] = useState(false), [stop, setStop] = useState<Refused | null>(null);
  const [busy, run] = useTransition();
  const stored = JSON.stringify([r.fee, r.parts.map((p) => [p.itemId, p.qty, p.price])]);
  // Saved here or changed by somebody else: the page shows what is stored now.
  useEffect(() => { setFee(String(r.fee || "")); setParts(r.parts); }, [stored]); // eslint-disable-line react-hooks/exhaustive-deps
  const open = work && !r.invoice && r.state !== "DONE" && !r.notRepaired;
  const charge = { fee: Number(fee) || 0, parts: parts.map(({ itemId, qty, price }) => ({ itemId, qty, price })) };
  const changed = open && JSON.stringify([charge.fee, charge.parts.map((p) => [p.itemId, p.qty, p.price])]) !== stored;
  const total = open ? chargeTotal(charge) : r.total;
  const left = open ? repairMoney({ charge: total, held: r.held, owed: null, finished: r.finished, notRepaired: false }).left : r.left;
  /** The most of a part this repair can have: all from this shelf, or all from the shop its parts come from. */
  const most = (p: PartLine) => Math.max(p.free ?? 0, p.there);
  const patch = (id: string, over: Partial<PartLine>) => setParts((x) => x.map((p) => (p.itemId === id ? { ...p, ...over } : p)));
  const add = (id: string) => { if (!id) return; run(async () => {
    const p = await repairPart(r.id, id).catch(() => null);
    if (!p) return notify("error", t("notSaved"));
    if (!most(p)) return notify("warning", t("noneFree", { name: p.name }));
    setParts((x) => (x.some((y) => y.itemId === id) ? x : [...x, p]));
  }); };
  /** Sends one press, and says what came of it. Answered, the next press is a new one; not answered, the same one again. */
  const key = useRef("");
  const send = (form: Omit<SettleForm, "key" | "ticketId" | "charge">, ok: (no: string | null) => string, after?: () => void) => run(async () => {
    key.current ||= crypto.randomUUID();
    const res = await settleRepairAction({ ...form, key: key.current, ticketId: r.id, charge: changed ? charge : null }).catch(() => null);
    if (!res) return notify("error", t("notSaved"));
    key.current = "";
    if ("error" in res) { setStop(res); if (!res.fix) notify("error", res.error); return; }
    setStop(null); after?.();
    notify("success", ok("invoice" in res ? res.invoice?.no ?? null : null));
    router.refresh();
  });
  const undo = () => run(async () => {
    const res = await undoStepAction(r.id).catch(() => ({ error: t("notSaved") }) as Refused);
    if ("error" in res) { setStop(res); return; }
    setStop(null); router.refresh();
  });

  const at = (kind: string) => r.events.find((e) => e.kind === kind);
  const done = at("FINISHED") ?? at("NOT_REPAIRED"), out = at("COLLECTED");
  const steps = [{ label: t("step.in"), e: at("TAKEN_IN") }, { label: r.notRepaired ? t("notRepaired") : t("step.finished"), e: done }, { label: t("step.out"), e: out }];
  const step = out ? 3 : done ? 2 : 1;
  const wrong = r.damage.map((d) => t(`damage.${d}`)).join(", ");
  const big = r.finished || r.held ? left : total;

  return <div className="gv rp">
    <div className="gv-head">
      <h1>{r.device}</h1><span className="rp-sub">{r.no} · <Link href={`/partners/${r.customer.id}`}>{r.customer.name}</Link>{r.customer.phone && <> · <a href={`tel:${r.customer.phone.replace(/[^\d+]/g, "")}`}>{r.customer.phone}</a></>}</span>
      <Link className="gb-sell rp-slip" href={`/repairs/${r.id}/slip?print=1`}>{t("printSlip")}</Link>
    </div>

    <ol className="gv-card rp-steps" style={{ ["--done" as string]: step - 1 }}>
      {steps.map((s, i) => <li key={i} className={i < step ? "on" : ""} aria-current={i === step - 1 ? "step" : undefined}>
        <span className="rp-dot">{i < step ? <Check size={14} strokeWidth={3} aria-hidden="true" /> : i + 1}</span>
        <b>{s.label}</b><small>{s.e ? [dateTime(s.e.at), s.e.by].filter(Boolean).join(" · ") : ""}</small></li>)}
    </ol>

    {stop && <p className="rp-stop" role="alert">{stop.error} {stop.fix && (canVoid || !stop.fix.href.includes("void=1") ? <Link href={stop.fix.href}>{stop.fix.label}</Link> : t("askVoid"))}</p>}

    <div className="gv-two">
      <div className="gv-main">
        <section className="gv-card">
          <div className="gv-h"><h2>{t("price")}</h2>{changed && <button type="button" className="gb-sell" disabled={busy} onClick={() => send({ tenders: [] }, () => t("priceSaved"))}>{t("savePrice")}</button>}</div>
          {r.notRepaired ? <p className="gv-hint rp-pad">{t("nothingCharged")}</p> : <>
            <div className="rp-line"><span className="gv-name"><b>{t("fee")}</b></span>
              {open ? <MoneyInput aria-label={t("fee")} min="0" value={fee} placeholder="0" onChange={(e) => setFee(e.target.value)} /> : <strong>{fmt(r.fee)}</strong>}</div>
            {parts.map((p) => <div key={p.itemId} className="rp-line part">
              <span className="gv-name"><b>{p.name}</b><small className={open && p.free !== null && p.qty > most(p) ? "bad" : ""}>{!open || p.free === null ? p.code : p.qty > p.free && p.there > p.free ? t("canHaveAt", { shop: r.partsFrom ?? "", n: fmt(p.there), unit: p.unit }) : t("canHave", { n: fmt(p.free), unit: p.unit })}</small>
                {r.partsFrom && p.free !== null && (p.phonePrice !== null || (open && p.qty > p.free)) && <small>{p.phonePrice === null ? t("noPhonePrice", { shop: r.partsFrom }) : t("phonePrice", { shop: r.partsFrom, n: fmt(p.phonePrice) })}{p.phonePrice !== null && p.price > p.phonePrice && <> · {t("extra", { n: fmt(p.price - p.phonePrice) })}</>}</small>}</span>
              {open ? <><span className="gv-step">
                <button type="button" aria-label={t("less", { name: p.name })} disabled={p.qty <= 1} onClick={() => patch(p.itemId, { qty: p.qty - 1 })}><Minus size={13} aria-hidden="true" /></button>
                <label><input inputMode="numeric" value={p.qty} aria-label={`${p.name}, ${p.unit}`} onFocus={(e) => e.target.select()} onChange={(e) => patch(p.itemId, { qty: Math.max(1, Number(e.target.value.replace(/\D/g, "")) || 1) })} /><small>{p.unit}</small></label>
                <button type="button" aria-label={t("more", { name: p.name })} disabled={p.free !== null && p.qty >= most(p)} onClick={() => patch(p.itemId, { qty: p.qty + 1 })}><Plus size={13} aria-hidden="true" /></button></span>
                <MoneyInput aria-label={t("priceOf", { name: p.name })} min="0" value={p.price || ""} placeholder="0" onChange={(e) => patch(p.itemId, { price: Number(e.target.value) || 0 })} />
                <button type="button" className="gb-x" aria-label={t("remove", { name: p.name })} onClick={() => setParts((x) => x.filter((y) => y.itemId !== p.itemId))}><X size={16} aria-hidden="true" /></button></>
                : <><span>{fmt(p.qty)} {p.unit}</span><strong>{fmt(p.qty * p.price)}</strong></>}
            </div>)}
            {open && <div className="gv-foot"><span className="gv-add"><SearchSelect key={parts.length} value="" aria-label={t("addPart")} placeholder={t("searchPart")} onChange={(e) => add(e.target.value)}>
              <option value="">{t("addPart")}</option>{shelf.filter((s) => !parts.some((p) => p.itemId === s.id)).map((s) => <option key={s.id} value={s.id}>{s.code} · {s.name}{s.at && ` · ${s.at}`}</option>)}</SearchSelect><ChevronDown size={16} aria-hidden="true" /></span>
              <span className="gv-hint">{t("partsKept")}</span></div>}
            {r.invoice && <div className="gv-foot"><span className="gv-hint">{t("onInvoice")} <Link href={`/documents/${r.invoice.id}`}>{r.invoice.no}</Link></span></div>}
          </>}
        </section>

        <section className="gv-card">
          <div className="gv-h"><h2>{t("thePhone")}</h2>{work && <button type="button" className="gv-link" onClick={() => setEditing(true)}>{t("change")}</button>}</div>
          <dl className="rp-facts">
            {([[t("wrong"), [wrong, r.problem].filter(Boolean).join(". ")], [t("colour"), r.colour], [t("imei"), r.imei], [t("leftWith"), [...LEFT_WITH.filter((x) => r.leftWith.includes(x)).map((x) => t(`left.${x}`)), otherLeft(r.leftWith)].filter(Boolean).join(", ")], [t("warranty"), t(`warrantyIs.${r.warranty}`)], [t("note"), r.note], [t("technician"), r.technician], [t("place"), r.place]] as [string, string][])
              .filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
        </section>

        <section className="gv-card">
          <div className="gv-h"><h2>{t("history")}</h2></div>
          <ol className="rp-time">{r.events.map((e, i) => <li key={i}><time dateTime={e.at}>{dateTime(e.at)}</time>
            <span><b>{t(`event.${e.kind}`)}{e.amount !== undefined && ` ${fmt(e.amount)}`}</b><small>{[e.how, e.by].filter(Boolean).join(" · ")}{e.doc && <> · <Link href={`/documents/${e.doc.id}`}>{e.doc.no}</Link></>}</small></span></li>)}</ol>
        </section>
      </div>

      <aside className="gv-card gv-panel rp-side">
        <small>{t(r.finished || r.held ? "leftToPay" : "price")}</small>
        <p className="gv-big" aria-live="polite" key={big}>{fmt(big)}<span>MMK</span></p>
        <dl className="rp-sum">
          {(r.finished || r.held > 0) && <div><dt>{t("price")}</dt><dd>{fmt(total)}</dd></div>}
          {r.paid > 0 && <div><dt>{t(r.invoice ? "paid" : "deposit")}</dt><dd>{fmt(r.paid)}</dd></div>}
          {r.back > 0 && <div><dt>{t("toGiveBack")}</dt><dd>{fmt(r.back)}</dd></div>}
        </dl>
        <p className="gv-hint">{t(`now.${r.state === "REPAIRING" && total > 0 && left <= 0.005 ? "PAID_AHEAD" : r.state === "DONE" && r.left > 0.005 ? "OWES" : r.notRepaired && r.state !== "DONE" ? "NOT_REPAIRED" : r.state}`)}</p>
        {work && <div className="rp-do">
          {r.state === "REPAIRING" && <><button type="button" className="gv-go" disabled={busy} onClick={() => setMode("FINISH")}>{t("finish")}</button>
            {(total <= 0 || left > 0.005) && <button type="button" className="gb-second" disabled={busy} onClick={() => setMode("DEPOSIT")}>{t(total > 0 ? "paysNow" : "takeDeposit")}</button>}
            <button type="button" className="gv-link" disabled={busy} onClick={() => setMode("NOT_REPAIRED")}>{t("couldNot")}</button></>}
          {r.finished && (r.left > 0.005 || (r.state !== "DONE" && left > 0.005)) && <button type="button" className="gv-go" disabled={busy} onClick={() => setMode("PAY")}>{t(r.state === "DONE" ? "takeMoney" : "takeMoneyHand")}</button>}
          {r.state === "READY_PAID" && left <= 0.005 && (r.back > 0.005 && mayRefund ? <button type="button" className="gv-go" disabled={busy} onClick={() => setMode("PAY")}>{t("giveBackHand")}</button>
            : <button type="button" className="gv-go" disabled={busy} onClick={() => send({ take: true, tenders: [] }, () => t("handed"))}>{busy && <Loader2 size={16} className="usp-spin" aria-hidden="true" />}{t("customerTook")}</button>)}
          {r.back > 0.005 && !mayRefund && <p className="gv-hint">{t("askRefund")}</p>}
          {r.state === "DONE" && r.back > 0.005 && mayRefund && <button type="button" className="gv-go" disabled={busy} onClick={() => setMode("PAY")}>{t("giveBack")}</button>}
          {r.invoice && <Link className="gb-sell rp-wide" href={`/pos/receipt/${r.invoice.id}?print=1`}>{t("printReceipt")}</Link>}
          {r.finished && <button type="button" className="gv-link" disabled={busy} onClick={undo}>{t(r.state === "DONE" ? "undoOut" : "undoFinished")}</button>}
        </div>}
      </aside>
    </div>

    {editing && <EditPhone id={r.id} names={names} was={{ device: r.device, colour: r.colour, imei: r.imei, damage: r.damage, problem: r.problem, leftWith: r.leftWith, warranty: r.warranty, note: r.note, technician: r.technician }} onClose={() => setEditing(false)} />}
    {mode && <SettleBox mode={mode} ticket={r} names={names} total={mode === "NOT_REPAIRED" ? 0 : total} channels={channels} mayRefund={mayRefund} today={today} busy={busy} error={stop} onClose={() => { setMode(null); setStop(null); }} onSend={send} onPrint={() => router.push(`/repairs/${r.id}/slip?print=1`)} />}
  </div>;
}

/** Finishing, paying and handing over, in one window: most customers are waiting for the phone. */
function SettleBox({ mode, ticket: r, names, total, channels, mayRefund, today, busy, error, onClose, onSend, onPrint }: {
  mode: Mode; ticket: RepairTicket; names: string[]; total: number; channels: Channel[]; mayRefund: boolean; today: string; busy: boolean; error: Refused | null; onClose: () => void; onPrint: () => void;
  onSend: (form: Omit<SettleForm, "key" | "ticketId" | "charge">, ok: (no: string | null) => string, after?: () => void) => void;
}) {
  const t = useTranslations("repairs");
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const gone = r.state === "DONE", deposit = mode === "DEPOSIT";
  const [takes, setTakes] = useState(true), [due, setDue] = useState(""), [technician, setTechnician] = useState(r.technician);
  const finishing = !deposit && !r.finished;
  const m = repairMoney({ charge: total, held: r.held, owed: r.invoice ? r.left + r.held - r.back : null, finished: true, notRepaired: mode === "NOT_REPAIRED" || r.notRepaired });
  const take = !deposit && !gone && takes;
  // Checked and priced, many pay all of it before the work: the price fills in.
  const ahead = deposit ? Math.max(0, Math.round((total - r.held) * 100) / 100) : 0;
  // Waiting for the phone, they pay what is left. Leaving it here, they pay when they come back unless something is typed.
  const pay = usePay(channels, deposit ? ahead : take || gone ? m.left : 0), back = usePay(channels, mayRefund && (take || gone) ? m.back : 0);
  const owing = deposit ? 0 : Math.max(0, Math.round((m.left - pay.total) * 100) / 100), over = !deposit && pay.total > m.left + 0.005;
  const sold = !deposit && !r.invoice && mode !== "NOT_REPAIRED" && !r.notRepaired && total > 0 && (take || owing < 0.005);
  const needsDay = take && owing > 0.005 && !r.invoice;
  const off = busy || over || pay.missing || back.missing || back.total > m.back + 0.005 || (needsDay && !due) || (deposit && !pay.total) || (gone && !pay.total && !back.total);
  const submit = (print = false) => onSend({
    finish: finishing, notRepaired: mode === "NOT_REPAIRED", ...(finishing ? { technician } : {}), take, tenders: m.left > 0 || deposit ? pay.tenders : [],
    back: m.back > 0 && mayRefund ? back.tenders[0] ?? null : null, dueDate: needsDay ? due : null,
  }, (no) => (no && sold ? t("savedInvoice", { no }) : deposit ? t("savedDeposit") : take ? t("handed") : t("savedFinished")), () => { ref.current?.close(); if (print) onPrint(); });
  const title = t(`box.${mode === "PAY" && m.left <= 0.005 ? "BACK" : deposit && total > 0 ? "PAY" : mode}`);
  const says = deposit ? t("says.deposit") : sold ? t(owing > 0.005 ? "says.owes" : "says.invoice", { n: fmt(owing) }) : r.invoice || total <= 0 ? "" : t("says.later");
  const go = deposit ? t("go.depositPrint", { n: fmt(pay.total) }) : pay.total > 0 && m.left > 0 ? t(take ? "go.payTake" : "go.pay", { n: fmt(pay.total) }) : back.total > 0 ? t(take ? "go.backTake" : "go.back", { n: fmt(back.total) }) : t(take ? "go.take" : "go.stay");
  return <dialog ref={ref} className="gb-inside gv rp-box" aria-labelledby="rp-box" onClose={onClose}><div>
    <header><h2 id="rp-box">{title}</h2><button type="button" className="gb-x" aria-label={t("close")} onClick={() => ref.current?.close()}><X size={18} aria-hidden="true" /></button></header>
    <div className="rp-boxbody gv-body rp-flush">
      <div className="rp-boxleft">
        <dl className="rp-sum">
          <div><dt>{t("price")}</dt><dd>{fmt(total)}</dd></div>
          {(r.invoice ? r.paid : r.held) > 0 && <div><dt>{t(r.invoice ? "paid" : "deposit")}</dt><dd>{fmt(r.invoice ? r.paid : r.held)}</dd></div>}
          {(!deposit || ahead > 0) && <div className="sum"><dt>{t(m.back > 0 ? "toGiveBack" : "leftToPay")}</dt><dd>{fmt(m.back > 0 ? m.back : m.left)}</dd></div>}
        </dl>
        {finishing && <Technician names={names} value={technician} onPick={setTechnician} />}
        {!deposit && !gone && <div className="gv-cards rp-two" role="group" aria-label={t("whereNow")}>
          <button type="button" aria-pressed={takes} className={takes ? "on" : ""} onClick={() => setTakes(true)}><b>{t("takesNow")}</b><small>{t("takesNote")}</small></button>
          <button type="button" aria-pressed={!takes} className={takes ? "" : "on"} onClick={() => setTakes(false)}><b>{t("staysHere")}</b><small>{t("staysNote")}</small></button>
        </div>}
      </div>
      <div className="rp-boxright">
        {(deposit || m.left > 0) && <PayRows pay={pay} label={t("amountNow")} />}
        {m.back > 0 && !deposit && (mayRefund ? <PayRows pay={back} label={t("giveBackNow")} single /> : <p className="gv-use">{t("askRefund")}</p>)}
        {!deposit && m.left <= 0 && m.back <= 0 && <p className={mode === "FINISH" && total <= 0 ? "gv-use" : "gv-hint"}>{t(mode === "FINISH" && total <= 0 ? "noPriceYet" : "nothingToPay")}</p>}
        {over && <p className="gv-use" role="alert">{t("tooMuch", { n: fmt(m.left) })}</p>}
        {needsDay && <label>{t("payBy", { n: fmt(owing) })}<input type="date" min={today} value={due} onChange={(e) => setDue(e.target.value)} /></label>}
        {says && <p className="gv-hint">{says}</p>}
      </div>
    </div>
    {error && <p className="rp-stop" role="alert">{error.error} {error.fix && <Link href={error.fix.href}>{error.fix.label}</Link>}</p>}
    <footer>{deposit && <button type="button" className="gb-second" disabled={off} onClick={() => submit()}>{t("go.deposit", { n: fmt(pay.total) })}</button>}<button type="button" className="gv-go" disabled={off} onClick={() => submit(deposit)}>{busy && <Loader2 size={16} className="usp-spin" aria-hidden="true" />}{go}</button></footer>
  </div></dialog>;
}
