"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { CalendarDays, Hash, Landmark, MapPin, StickyNote, User } from "lucide-react";
import { useNotice } from "@/components/toast";
import { positionText } from "@/lib/hundi-position";
import type { Channel } from "@/lib/payment-channels";
import { DocHeading } from "./doc-heading";
import { PartnerPicker } from "./partner-picker";
import { ChannelPicker } from "./channel-picker";
import { Amount } from "./settlement-form";

export type NonTradeKind = "pay" | "receive" | "they-owe" | "we-owe";
type Side = "receivables" | "payables";
type Person = { id: string; code: string; name: string; net: number };
type Opt = { id: string; label: string };

/**
 * The kinds each tab offers, first the one that makes its balance. Paying a
 * person on Receivables is lending; receiving on Payables is borrowing. Either
 * way one balance a person: paying someone the shop owes clears that first.
 */
const CHOICES: Record<Side, [NonTradeKind, string][]> = {
  receivables: [["pay", "Lend money"], ["receive", "Receive back"], ["they-owe", "Owed to you, no money"]],
  payables: [["receive", "Borrow money"], ["pay", "Pay back"], ["we-owe", "You owe, no money"]],
};
const COPY: Record<NonTradeKind, { title: Record<Side, string>; amount: string; button: string; hint: string }> = {
  pay: { title: { receivables: "Lend money", payables: "Pay back" }, amount: "Amount paid", button: "Post payment",
    hint: "Clears what you owe them first; anything more is money they owe you, such as a loan or a deposit." },
  receive: { title: { receivables: "Receive money back", payables: "Borrow money" }, amount: "Amount received", button: "Post receipt",
    hint: "Clears what they owe you first; anything more is money you owe them, such as a loan to the shop." },
  "they-owe": { title: { receivables: "Record an amount owed to you", payables: "Record an amount owed to you" }, amount: "Amount they owe", button: "Record",
    hint: "No money moves. The other side is an income or other account, for example a charge for damage, or an expense you paid for them." },
  "we-owe": { title: { receivables: "Record an amount you owe", payables: "Record an amount you owe" }, amount: "Amount you owe", button: "Record",
    hint: "No money moves. The other side is usually the expense they paid for the shop, for example a repair or a bill paid from their own pocket." },
};

/** Other receivables and payables (0290), in the Receive payment form's layout. */
export function NonTradeForm({ action, side, kind: start, people, channels, accounts, branches, initialPersonId, today }: {
  action: (prev: { error?: string } | null, fd: FormData) => Promise<{ error?: string } | null>;
  side: Side; kind: NonTradeKind;
  people: Person[]; channels: Channel[]; accounts: Opt[]; branches: Opt[]; initialPersonId?: string; today: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  useNotice(state);
  const [key] = useState(() => crypto.randomUUID());
  const [kind, setKind] = useState<NonTradeKind>(CHOICES[side].some(([k]) => k === start) ? start : CHOICES[side][0][0]);
  const [personId, setPersonId] = useState(people.some((p) => p.id === initialPersonId) ? initialPersonId! : "");
  const [amount, setAmount] = useState("");
  const person = people.find((p) => p.id === personId);
  const amt = Number(amount) || 0;
  const after = person ? person.net + (kind === "pay" || kind === "they-owe" ? amt : -amt) : 0;
  const c = COPY[kind];
  const moves = kind === "pay" || kind === "receive";
  const back = `/${side}/other`;

  return (
    <>
      <DocHeading back={{ href: back, label: side === "receivables" ? "Back to other receivables" : "Back to other payables" }}
        trail={[]} title={c.title[side]} />
      {/* What happened, chosen first, as on Receive payment; the form posts it as a hidden field. */}
      <fieldset className="purpose stl-purpose">
        <legend>What happened</legend>
        {CHOICES[side].map(([value, label]) => (
          <label key={value} className={kind === value ? "on" : ""}>
            <input type="radio" name="kind_choice" value={value} checked={kind === value} onChange={() => setKind(value)} />
            {label}
          </label>
        ))}
      </fieldset>
      {people.length === 0 ? (
        <div className="card"><div className="empty">
          No one yet. <Link href="/partners/new?role=non-trade" style={{ color: "var(--link)" }}>Add a person</Link> with Non-trade ticked first.
        </div></div>
      ) : (
      <form action={formAction} className="form wide docsheet stl-form">
        <input type="hidden" name="idempotency_key" value={key} />
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="back" value={side} />
        {state?.error && <div className="alert">{state.error}</div>}

        <div className="card doc-meta doc-info">
          <div className="card-head"><h2>Details</h2></div>
          <div className="card-body">
            <div className="doc-fields">
              <div className="field">
                <label htmlFor="person_id"><User size={13} aria-hidden="true" />Person</label>
                <PartnerPicker partners={people} value={personId} onPick={setPersonId} name="person_id" id="person_id" placeholder="Type a name…" />
              </div>
              {moves ? (
                <ChannelPicker key={kind} channels={channels} direction={kind === "pay" ? "out" : "in"} label={kind === "pay" ? "Paid by" : "Received by"} />
              ) : (
                <div className="field">
                  <label htmlFor="account_id"><Landmark size={13} aria-hidden="true" />Other side</label>
                  <select id="account_id" name="account_id" required defaultValue="">
                    <option value="" disabled>Choose the account…</option>
                    {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                  </select>
                </div>
              )}
              {branches.length > 1 ? (
                <div className="field">
                  <label htmlFor="location_id"><MapPin size={13} aria-hidden="true" />Branch</label>
                  <select id="location_id" name="location_id" required defaultValue="">
                    <option value="" disabled>Choose a branch…</option>
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                  </select>
                </div>
              ) : branches[0] && <input type="hidden" name="location_id" value={branches[0].id} />}
              <div className="field">
                <label htmlFor="doc_date"><CalendarDays size={13} aria-hidden="true" />Date</label>
                <input id="doc_date" name="doc_date" type="date" defaultValue={today} required />
              </div>
              <div className="field">
                <label htmlFor="reference"><Hash size={13} aria-hidden="true" />Reference</label>
                <input id="reference" name="reference" type="text" placeholder={moves ? "Slip or transfer no." : "Receipt or note no."} />
              </div>
              <div className="field span-rest">
                <label htmlFor="memo"><StickyNote size={13} aria-hidden="true" />Note</label>
                <input id="memo" name="memo" type="text" maxLength={300} placeholder="What it was for: a loan, a deposit, a bill they paid" />
              </div>
            </div>
          </div>
        </div>

        <section className="card stl-adv">
          <div className="card-head">
            <h2>{c.amount}{person && <span className="stl-tag">{positionText(person.net)}</span>}</h2>
          </div>
          <div className="card-body stl-adv-body">
            <label htmlFor="nt-amount" className="stl-adv-label">{c.amount}</label>
            <div className="amountbox stl-amountbox">
              <Amount id="nt-amount" value={amount} onChange={setAmount} label={c.amount} />
              <input type="hidden" name="amount" value={amount} />
              <span className="amountbox-unit">K</span>
            </div>
            <p className="hint">{c.hint}</p>
          </div>
        </section>

        <div className="actions form-commit stl-commit">
          <button type="submit" disabled={pending || !personId || amt <= 0}>{pending ? "Posting…" : c.button}</button>
          <Link href={back} className="btn ghost">Cancel</Link>
          <dl className="stl-sum" aria-live="polite">
            {person ? (
              <>
                <div><dt>Now</dt><dd>{positionText(person.net)}</dd></div>
                <div className="stl-sum-cash"><dt>After</dt><dd>{amt > 0 ? positionText(after) : "—"}</dd></div>
              </>
            ) : (
              <div className="stl-sum-empty"><dt>Choose the person</dt><dd /></div>
            )}
          </dl>
        </div>
      </form>
      )}
    </>
  );
}
