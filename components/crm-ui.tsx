"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Phone, MessageCircle, MessageSquare, MapPin, NotebookPen, Banknote, X, Check, CalendarDays, Plus } from "lucide-react";
import { notify, useNotice } from "@/components/toast";
import {
  logContact, recordPayment, snoozeFollowUp, giveFollowUp, setPaused, setPin, setOwner, followUpMany, checkPayment,
  issueCrmPhoneCode, revokeCrmPhone, saveCrmSettings, addFollowUp, type CrmCode,
} from "@/lib/crm-actions";

/**
 * The follow-up space's interactive parts (0254), drawn from the approved
 * preview: one sheet to log a contact that always asks for the next step,
 * money received with its transaction ID, Myanmar message templates opened in
 * the person's own Viber, and the small tools on follow-ups and customers.
 */

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dayLabel = (today: string, d: string) => {
  const n = Math.round((Date.parse(d) - Date.parse(today)) / 86_400_000);
  if (n === 0) return "Today";
  if (n === 1) return "Tomorrow";
  return new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
};

export type CrmCustomer = { id: string; name: string; phone: string | null; owes: number; overdue: number; oldest: number | null; sub?: string };

function Sheet({ onClose, children, label }: { onClose: () => void; children: React.ReactNode; label: string }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    addEventListener("keydown", k); return () => removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="crx-scrim" onClick={onClose}>
      <div className="crx-sheet" role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()}>
        <span className="crx-grab" aria-hidden="true" />
        {children}
      </div>
    </div>
  );
}
function SheetHead({ c, sub, onClose }: { c: { name: string }; sub?: string; onClose: () => void }) {
  return (
    <header className="crx-sh-h">
      <Av name={c.name} />
      <span><b>{c.name}</b>{sub && <small>{sub}</small>}</span>
      <button type="button" className="crx-x" onClick={onClose} aria-label="Close"><X size={16} /></button>
    </header>
  );
}

const HUE = ["#DCE4F6", "#F8DCCB", "#D3EADB", "#F6DCE4", "#E3E1F3"];
export function Av({ name, big }: { name: string; big?: boolean }) {
  let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) | 0;
  const ini = name.split(/\s+/).filter((w) => /\p{L}|\d/u.test(w[0] ?? "")).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  return <span className={`crx-av${big ? " big" : ""}`} style={{ background: HUE[Math.abs(h) % HUE.length] }} aria-hidden="true">{ini}</span>;
}

// ------------------------------------------------------------ log contact --

const CHANNELS = [["CALL", "Call", Phone], ["VIBER", "Viber", MessageCircle], ["MESSENGER", "Messenger", MessageSquare], ["VISIT", "Visit", MapPin], ["NOTE", "Note", NotebookPen]] as const;
const OUTCOMES = [["ANSWERED", "Answered", 7], ["NO_ANSWER", "No answer", 1], ["BUSY", "Busy", 1], ["PROMISED", "Promised to pay", 3],
  ["WILL_ORDER", "Will order", 2], ["NOT_INTERESTED", "Not interested", 30], ["WRONG_NUMBER", "Wrong number", null]] as const;

export function LogSheet({ c, today, followUpId, reason, channel: ch0 = "CALL", onClose }: {
  c: CrmCustomer; today: string; followUpId?: string; reason?: string; channel?: string; onClose: () => void;
}) {
  const router = useRouter();
  const [state, act, busy] = useActionState(logContact, null);
  const [channel, setChannel] = useState<string>(ch0);
  const [outcome, setOutcome] = useState<string>("");
  const [next, setNext] = useState<string>("");
  const [amount, setAmount] = useState(c.overdue > 0 ? String(Math.round(c.overdue)) : "");
  const [pDay, setPDay] = useState(addDays(today, 3));
  useNotice(state, { ok: "Saved" });
  useEffect(() => { if (state && "ok" in state) { onClose(); router.refresh(); } }, [state, onClose, router]);
  const pick = (o: string) => {
    setOutcome(o);
    const d = OUTCOMES.find((x) => x[0] === o)?.[2];
    setNext(o === "PROMISED" ? pDay : d === null || d === undefined ? "none" : addDays(today, d));
  };
  const note = channel === "NOTE";
  const ready = (note || outcome) && next;
  const chips = [1, 3, 7].map((d) => addDays(today, d));
  return (
    <Sheet onClose={onClose} label="Log a contact">
      <form action={act} className="crx-form">
        <SheetHead c={c} sub={reason ?? c.sub} onClose={onClose} />
        <input type="hidden" name="partner_id" value={c.id} />
        {followUpId && <input type="hidden" name="followup_id" value={followUpId} />}
        <input type="hidden" name="channel" value={channel} />
        <input type="hidden" name="outcome" value={note ? "" : outcome} />
        <input type="hidden" name="next" value={next} />
        <span className="crx-lab">How</span>
        <div className="crx-chips">{CHANNELS.map(([k, l, I]) => <button key={k} type="button" className={channel === k ? "on" : ""} onClick={() => { setChannel(k); if (k === "NOTE") setNext(next || "none"); }}><I size={15} />{l}</button>)}</div>
        {!note && (<>
          <span className="crx-lab">What happened</span>
          <div className="crx-chips wrap">{OUTCOMES.map(([k, l]) => <button key={k} type="button" className={outcome === k ? "on" : ""} onClick={() => pick(k)}>{l}</button>)}</div>
        </>)}
        {outcome === "PROMISED" && !note && (
          <div className="crx-promise">
            <label><span>Amount</span><input name="promise_amount" inputMode="numeric" value={amount ? fmt(Number(amount)) : ""} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} /></label>
            <label><span>By</span><input name="promise_date" type="date" min={today} value={pDay} onChange={(e) => { setPDay(e.target.value); setNext(e.target.value); }} /></label>
            <p>Checked against receipts after that day. Not paid in full → a “Broken promise” follow-up the next morning.</p>
          </div>
        )}
        <textarea name="note" rows={2} placeholder={note ? "The note" : "Note (optional)"} maxLength={2000} required={note} />
        <span className="crx-lab">Next follow-up {outcome && next && next !== "none" && !note && <em>suggested</em>}</span>
        <div className="crx-chips wrap">
          {chips.map((d, i) => <button key={d} type="button" className={next === d ? "on" : ""} onClick={() => setNext(d)}>{["Tomorrow", "In 3 days", "Next week"][i]}</button>)}
          {next && next !== "none" && !chips.includes(next) && <button type="button" className="on">{dayLabel(today, next)}</button>}
          <label className="crx-pickday"><CalendarDays size={14} /><input type="date" min={today} aria-label="Pick a day" onChange={(e) => e.target.value && setNext(e.target.value)} /></label>
          <button type="button" className={`ghost${next === "none" ? " on" : ""}`} onClick={() => setNext("none")}>No follow-up needed</button>
        </div>
        <footer className="crx-sh-f">
          <span>{ready ? (next === "none" ? "No next follow-up" : `Next: ${dayLabel(today, next)}`) : "Pick what happened and when to follow up"}</span>
          <button type="submit" className="crx-btn" disabled={!ready || busy}>{busy ? "Saving…" : "Save"}</button>
        </footer>
      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------- money received --

const METHODS = [["CASH", "Cash"], ["KBZPAY", "KBZPay"], ["WAVEPAY", "WavePay"], ["AYAPAY", "AYA Pay"], ["CBPAY", "CB Pay"], ["BANK", "Bank"]] as const;

export function PaySheet({ c, onClose }: { c: CrmCustomer; onClose: () => void }) {
  const router = useRouter();
  const [state, act, busy] = useActionState(recordPayment, null);
  const [method, setMethod] = useState("KBZPAY");
  const [amount, setAmount] = useState(c.overdue > 0 ? String(Math.round(c.overdue)) : "");
  useNotice(state, { ok: "Saved · waiting for a check" });
  useEffect(() => { if (state && "ok" in state) { onClose(); router.refresh(); } }, [state, onClose, router]);
  return (
    <Sheet onClose={onClose} label="Money received">
      <form action={act} className="crx-form">
        <SheetHead c={{ name: "Money received" }} sub={`${c.name} · owes ${fmt(c.owes)}`} onClose={onClose} />
        <input type="hidden" name="partner_id" value={c.id} />
        <input type="hidden" name="method" value={method} />
        <div className="crx-promise">
          <label><span>Amount</span><input name="amount" inputMode="numeric" required value={amount ? fmt(Number(amount)) : ""} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} /></label>
          <label><span>{method === "CASH" ? "Receipt book no." : "Transaction ID"}</span><input name="reference" maxLength={80} required={method !== "CASH"} placeholder={method === "CASH" ? "Optional" : "From the slip"} /></label>
        </div>
        <span className="crx-lab">How</span>
        <div className="crx-chips wrap">{METHODS.map(([k, l]) => <button key={k} type="button" className={method === k ? "on" : ""} onClick={() => setMethod(k)}>{l}</button>)}</div>
        <textarea name="note" rows={1} placeholder="Note (optional)" maxLength={500} />
        <p className="crx-fine">{method === "CASH" ? "Counts once the office has counted the cash." : "A slip alone can be faked. This counts once someone who keeps the books has seen it in the account; the receipt is made then."}</p>
        <footer className="crx-sh-f"><span>Goes to the oldest money owed first.</span><button type="submit" className="crx-btn" disabled={!amount || busy}>{busy ? "Saving…" : "Save"}</button></footer>
      </form>
    </Sheet>
  );
}

// ------------------------------------------------------- message templates --

const TEMPLATES = [
  { k: "bal", name: "Balance reminder",
    soft: (c: CrmCustomer) => `မင်္ဂလာပါ ${c.name}။ ယနေ့အထိ ကျန်ငွေ ${fmt(c.owes)} ကျပ် ရှိပါတယ်။${c.overdue > 0 ? ` ရက်ကျော်ငွေ ${fmt(c.overdue)} ကျပ် ပါဝင်ပါတယ်။` : ""} ဘယ်နေ့ လွှဲပေးနိုင်မလဲ ခင်ဗျာ။`,
    firm: (c: CrmCustomer) => `${c.name} ခင်ဗျာ။ ရက်ကျော်ငွေ ${fmt(c.overdue)} ကျပ်${c.oldest ? ` (${c.oldest} ရက်ကျော်)` : ""} ကို ဒီအပတ်အတွင်း ပေးချေပေးပါရန် မေတ္တာရပ်ခံအပ်ပါတယ်။ မပေးနိုင်သေးရင် ပေးနိုင်မယ့်ရက်ကို ပြန်ပြောပေးပါ။` },
  { k: "prom", name: "Promise reminder", soft: (c: CrmCustomer) => `မင်္ဂလာပါ။ ${fmt(c.overdue || c.owes)} ကျပ် လွှဲပေးမယ်လို့ ပြောထားတာ သတိပေးချင်လို့ပါ။ ကျေးဇူးတင်ပါတယ်။` },
  { k: "thanks", name: "Thank you", soft: () => "ငွေလွှဲပေးတာ ရရှိပါတယ်။ ကျေးဇူးအများကြီးတင်ပါတယ်။" },
] as const;

/** Burmese-first: 09… for Viber's own link, which wants +959…. */
const viberNumber = (p: string | null) => { const d = (p ?? "").replace(/\D/g, ""); return d.startsWith("09") ? `959${d.slice(2)}` : d.startsWith("959") ? d : d; };

export function ChatSheet({ c, via, onClose, onSent }: { c: CrmCustomer; via: "VIBER" | "MESSENGER"; onClose: () => void; onSent: () => void }) {
  const [t, setT] = useState<string>("bal");
  const [firm, setFirm] = useState(false);
  const tp = TEMPLATES.find((x) => x.k === t)!;
  const text = firm && "firm" in tp ? tp.firm(c) : tp.soft(c);
  const send = async () => {
    try { await navigator.clipboard.writeText(text); } catch { /* the text is on screen to copy by hand */ }
    if (via === "VIBER" && c.phone) window.open(`viber://chat?number=%2B${viberNumber(c.phone)}`, "_self");
    notify("info", "Text copied. Paste it in the chat.");
    onSent();
  };
  return (
    <Sheet onClose={onClose} label={`Message on ${via === "VIBER" ? "Viber" : "Messenger"}`}>
      <div className="crx-form">
        <SheetHead c={{ name: via === "VIBER" ? "Viber" : "Messenger" }} sub={`${c.name}${c.phone ? ` · ${c.phone}` : ""}`} onClose={onClose} />
        <div className="crx-chips">{TEMPLATES.map((x) => <button key={x.k} type="button" className={t === x.k ? "on" : ""} onClick={() => setT(x.k)}>{x.name}</button>)}</div>
        {"firm" in tp && <div className="crx-seg"><button type="button" className={!firm ? "on" : ""} onClick={() => setFirm(false)}>Soft</button><button type="button" className={firm ? "on" : ""} onClick={() => setFirm(true)}>Firm</button></div>}
        <div className="crx-msg" lang="my">{text}</div>
        <footer className="crx-sh-f"><span>Copies the text{via === "VIBER" ? ", opens Viber" : ""}, then asks what happened.</span><button type="button" className="crx-btn" onClick={send}>Copy{via === "VIBER" ? " & open Viber" : ""}</button></footer>
      </div>
    </Sheet>
  );
}

// ------------------------------------------------ customer action buttons --

export function CustomerActions({ c, today, followUp, compact }: { c: CrmCustomer; today: string; followUp?: { id: string; reason: string | null }; compact?: boolean }) {
  const [open, setOpen] = useState<null | "log" | "pay" | "VIBER" | "MESSENGER">(null);
  const [ch, setCh] = useState("CALL");
  const close = () => setOpen(null);
  const tel = c.phone ? `tel:${c.phone.replace(/[^\d+]/g, "")}` : undefined;
  return (
    <>
      <div className={`crx-acts${compact ? " compact" : ""}`}>
        <a className="crx-act call" href={tel} onClick={() => { setCh("CALL"); setTimeout(() => setOpen("log"), tel ? 600 : 0); }} aria-disabled={!tel}><Phone size={17} /><span>Call</span></a>
        <button type="button" className="crx-act" onClick={() => setOpen("VIBER")}><MessageCircle size={17} /><span>Viber</span></button>
        <button type="button" className="crx-act" onClick={() => setOpen("MESSENGER")}><MessageSquare size={17} /><span>Messenger</span></button>
        <button type="button" className="crx-act" onClick={() => { setCh("CALL"); setOpen("log"); }}><NotebookPen size={17} /><span>Log</span></button>
        <button type="button" className="crx-act" onClick={() => setOpen("pay")}><Banknote size={17} /><span>Money</span></button>
      </div>
      {open === "log" && <LogSheet c={c} today={today} followUpId={followUp?.id} reason={followUp?.reason ?? undefined} channel={ch} onClose={close} />}
      {open === "pay" && <PaySheet c={c} onClose={close} />}
      {(open === "VIBER" || open === "MESSENGER") && <ChatSheet c={c} via={open} onClose={close} onSent={() => { setCh(open); setOpen("log"); }} />}
    </>
  );
}

/** A round button that opens the log sheet for one customer (the journey board's calendar button). */
export function LogButton({ c, today, followUp, label }: { c: CrmCustomer; today: string; followUp?: { id: string; reason: string | null }; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="crx-rb sm" aria-label={label ?? `Follow up ${c.name}`} title={label ?? "Log a contact"} onClick={() => setOpen(true)}><CalendarDays size={15} /></button>
      {open && <LogSheet c={c} today={today} followUpId={followUp?.id} reason={followUp?.reason ?? undefined} onClose={() => setOpen(false)} />}
    </>
  );
}

// -------------------------------------------------------- follow-up tools --

export function FollowUpTools({ id, people, canGive }: { id: string; people: { id: string; name: string }[]; canGive: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ error?: string } | { ok: true }>, ok: string) => start(async () => {
    const r = await fn();
    if ("error" in r && r.error) notify("error", r.error); else { notify("success", ok); router.refresh(); }
  });
  return (
    <div className="crx-snooze" aria-busy={pending}>
      <span>Not now:</span>
      {[[1, "Tomorrow"], [3, "+3 days"], [7, "Next week"]].map(([d, l]) => <button key={d} type="button" disabled={pending} onClick={() => run(() => snoozeFollowUp(id, d as number), `Moved to ${l === "Tomorrow" ? "tomorrow" : l}`)}>{l}</button>)}
      {canGive && (
        <select aria-label="Give to" defaultValue="" disabled={pending} onChange={(e) => e.target.value && run(() => giveFollowUp(id, e.target.value), "Given")}>
          <option value="" disabled>Give to…</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      )}
    </div>
  );
}

export function NewFollowUp({ partnerId, today }: { partnerId: string; today: string }) {
  const router = useRouter();
  const [state, act, busy] = useActionState(addFollowUp, null);
  useNotice(state, { ok: "Follow-up added" });
  useEffect(() => { if (state && "ok" in state) router.refresh(); }, [state, router]);
  return (
    <form action={act} className="crx-newfu">
      <input type="hidden" name="partner_id" value={partnerId} />
      <input type="date" name="due" min={today} defaultValue={addDays(today, 1)} aria-label="Day" required />
      <input name="reason" placeholder="What about? (optional)" maxLength={500} />
      <button type="submit" className="crx-btn ghost sm" disabled={busy}><Plus size={14} />Add</button>
    </form>
  );
}

export function PauseToggle({ partnerId, paused }: { partnerId: string; paused: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const toggle = () => {
    const note = paused ? "" : (prompt("Why can’t you reach them? (lines down, moved, not answering)") ?? null);
    if (note === null) return;
    start(async () => {
      const r = await setPaused(partnerId, !paused, note);
      if ("error" in r) notify("error", r.error); else { notify("success", paused ? "Reminders back on" : "Paused · no reminders, left out of overdue totals"); router.refresh(); }
    });
  };
  return <button type="button" className={`crx-pause${paused ? " on" : ""}`} onClick={toggle} disabled={pending}>{paused ? "Paused · resume" : "Can’t reach — pause"}</button>;
}

export function PinEdit({ partnerId, pin }: { partnerId: string; pin: string | null }) {
  const router = useRouter();
  const [edit, setEdit] = useState(false);
  const [state, act, busy] = useActionState(setPin, null);
  useNotice(state, { ok: "Note saved" });
  useEffect(() => { if (state && "ok" in state) { setEdit(false); router.refresh(); } }, [state, router]);
  if (!edit) return (
    <div className={`crx-pin${pin ? "" : " empty"}`}>
      <span>{pin ?? "No note yet — e.g. “Call after 2 pm. Pays on Fridays by KBZPay.”"}</span>
      <button type="button" className="crx-link" onClick={() => setEdit(true)}>{pin ? "Edit" : "Add a note"}</button>
    </div>
  );
  return (
    <form action={act} className="crx-pin edit">
      <input type="hidden" name="partner_id" value={partnerId} />
      <input name="pin" defaultValue={pin ?? ""} maxLength={300} autoFocus placeholder="What everyone should know before calling" />
      <button type="submit" className="crx-btn sm" disabled={busy}>Save</button>
      <button type="button" className="crx-link" onClick={() => setEdit(false)}>Cancel</button>
    </form>
  );
}

// ----------------------------------------------------- payments to check --

export function CheckButtons({ id, partnerId }: { id: string; partnerId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (seen: boolean) => start(async () => {
    const r = await checkPayment(id, seen);
    if ("error" in r) { notify("error", r.error); return; }
    if (seen) router.push(`/receivables/receive?partner=${partnerId}`);
    else { notify("info", "Marked not found"); router.refresh(); }
  });
  return (
    <span className="crx-chk-b">
      <button type="button" className="crx-btn sm" disabled={pending} onClick={() => run(true)}><Check size={14} />Seen · make receipt</button>
      <button type="button" className="crx-link" disabled={pending} onClick={() => run(false)}>Not found</button>
    </span>
  );
}

// -------------------------------------------------------- list bulk tools --

export function ListPicker({ ids, people, canManage, children }: { ids: string[]; people: { id: string; name: string }[]; canManage: boolean; children: React.ReactNode }) {
  const router = useRouter();
  const [picked, setPicked] = useState<string[]>([]);
  const [pending, start] = useTransition();
  useEffect(() => {
    const f = (e: Event) => { const t = e.target as HTMLInputElement; if (t?.name === "pick") setPicked((p) => (t.checked ? [...new Set([...p, t.value])] : p.filter((x) => x !== t.value))); };
    document.addEventListener("change", f); return () => document.removeEventListener("change", f);
  }, []);
  const all = () => { const on = picked.length !== ids.length; document.querySelectorAll<HTMLInputElement>("input[name=pick]").forEach((i) => (i.checked = on)); setPicked(on ? ids : []); };
  const run = (fn: () => Promise<{ error: string } | { ok: true }>, ok: string) => start(async () => {
    const r = await fn(); if ("error" in r) notify("error", r.error); else { notify("success", ok); router.refresh(); }
  });
  const target = picked.length ? picked : ids;
  return (
    <>
      {children}
      {canManage && ids.length > 0 && (
        <div className="crx-bulk" aria-busy={pending}>
          <button type="button" onClick={all}>{picked.length === ids.length ? "Clear" : "Pick all"}</button>
          <b>{picked.length ? `${picked.length} picked` : `All ${ids.length}`}</b>
          <button type="button" disabled={pending} onClick={() => run(() => followUpMany(target, "From a list"), `${target.length} follow-ups made, spread over this week`)}>Make follow-ups</button>
          <select aria-label="Change owner" defaultValue="" disabled={pending} onChange={(e) => { const v = e.target.value; e.target.value = ""; if (v) run(() => setOwner(target, v === "none" ? null : v), "Owner changed · open follow-ups moved too"); }}>
            <option value="">Change owner…</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            <option value="none">Nobody</option>
          </select>
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------ phones --

export function PhoneConnect({ userId, name }: { userId: string; name: string }) {
  const [code, setCode] = useState<CrmCode | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <button type="button" className="crx-btn ghost sm" disabled={pending} onClick={() => start(async () => setCode(await issueCrmPhoneCode(userId)))}>Connect a phone</button>
      {code && (
        <Sheet onClose={() => setCode(null)} label="Connect a phone">
          <div className="crx-form crx-qr">
            <SheetHead c={{ name }} sub="Scan with the phone’s camera" onClose={() => setCode(null)} />
            {"error" in code ? <p className="crx-fine bad">{code.error}</p> : (<>
              <div className="crx-qr-img" dangerouslySetInnerHTML={{ __html: code.qr }} />
              <p className="crx-fine">Or type <b>{code.code}</b> at <b>/crm/pair</b>. The code works once, for ten minutes. The phone stays signed in as {code.name} until you disconnect it.</p>
            </>)}
          </div>
        </Sheet>
      )}
    </>
  );
}

export function RevokePhone({ id }: { id: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return <button type="button" className="crx-link" disabled={pending} onClick={() => confirm("Disconnect this phone? It signs out at once.") && start(async () => {
    const r = await revokeCrmPhone(id); if ("error" in r) notify("error", r.error); else { notify("success", "Phone disconnected"); router.refresh(); }
  })}>Disconnect</button>;
}

export function SettingsForm({ steps, terms, rate }: { steps: number[]; terms: number; rate: number | null }) {
  const router = useRouter();
  const [state, act, busy] = useActionState(saveCrmSettings, null);
  useNotice(state, { ok: "Settings saved" });
  useEffect(() => { if (state && "ok" in state) router.refresh(); }, [state, router]);
  return (
    <form action={act} className="crx-settings">
      <label><span>Collection steps <small>days overdue that make a follow-up for the owner</small></span><input name="steps" defaultValue={steps.join(", ")} placeholder="1, 15, 30" /></label>
      <label><span>Default credit term <small>days, when a customer has none of their own</small></span><input name="default_terms" type="number" min={0} max={365} defaultValue={terms} /></label>
      <label><span>Dollar reference <small>kyat per dollar today, typed by the owner; balances show “≈ $”</small></span><input name="usd_rate" inputMode="decimal" defaultValue={rate ?? ""} placeholder="e.g. 4245" /></label>
      <button type="submit" className="crx-btn" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
    </form>
  );
}
