"use client";

import { useActionState, useState } from "react";
import { ArrowRight, Building2, CalendarDays, Hash, Landmark, StickyNote, UserRound, Wallet } from "lucide-react";
import { useNotice } from "@/components/toast";
import { positionText } from "@/lib/hundi-position";

export type NonTradeKind = "pay" | "receive" | "they-owe" | "we-owe";
type Person = { id: string; name: string; net: number };
type Opt = { id: string; label: string };

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
/** Where a person stands: + they owe the shop, − the shop owes them. */

const COPY: Record<NonTradeKind, { account: string; head: string; hint: string; button: string }> = {
  pay: { account: "Paid from", head: "Money paid to them", button: "Pay",
    hint: "Clears what you owe them first; anything more is money they now owe you, such as a loan or a deposit." },
  receive: { account: "Received into", head: "Money received from them", button: "Record money received",
    hint: "Clears what they owe you first; anything more is money you now owe them, such as a loan to the shop." },
  "they-owe": { account: "Against account", head: "Amount they now owe you", button: "Record owed to you",
    hint: "No money moves. The other side is an income or other account, for example a charge for damage, or an expense you paid for them." },
  "we-owe": { account: "Against account", head: "Amount you now owe them", button: "Record you owe",
    hint: "No money moves. The other side is usually the expense they paid for the shop, for example rent or a repair paid from their own pocket." },
};

/** Other receivables and payables (0290): pay, receive, or record without money, with the position before and after. */
export function NonTradeForm({ action, kind, back, people, accounts, branches, initialPersonId, today }: {
  action: (prev: { error?: string } | null, fd: FormData) => Promise<{ error?: string } | null>;
  kind: NonTradeKind; back: "receivables" | "payables";
  people: Person[]; accounts: Opt[]; branches: Opt[]; initialPersonId?: string; today: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  useNotice(state);
  const [key] = useState(() => crypto.randomUUID());
  const [personId, setPersonId] = useState(people.some((p) => p.id === initialPersonId) ? initialPersonId! : "");
  const [amount, setAmount] = useState("");
  const person = people.find((p) => p.id === personId);
  const amt = Number(amount) || 0;
  const towards = kind === "pay" || kind === "they-owe";
  const after = person ? person.net + (towards ? amt : -amt) : 0;
  const c = COPY[kind];
  const money = kind === "pay" || kind === "receive";

  return (
    <form action={formAction} className="form wide docsheet">
      {state?.error && <div className="alert">{state.error}</div>}
      <input type="hidden" name="idempotency_key" value={key} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="back" value={back} />
      <div className="card doc-info">
        <div className="card-body">
          <div className="doc-fields">
            <div className="field">
              <label htmlFor="person_id"><UserRound size={13} aria-hidden="true" />Person</label>
              <select id="person_id" name="person_id" value={personId} required onChange={(e) => setPersonId(e.target.value)}>
                <option value="" disabled>Choose…</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="doc_date"><CalendarDays size={13} aria-hidden="true" />Date</label>
              <input id="doc_date" name="doc_date" type="date" defaultValue={today} required />
            </div>
            {branches.length > 1 && (
              <div className="field">
                <label htmlFor="location_id"><Building2 size={13} aria-hidden="true" />Branch</label>
                <select id="location_id" name="location_id" required defaultValue="">
                  <option value="" disabled>Choose…</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
                </select>
              </div>
            )}
            <div className="field">
              <label htmlFor="account_id">{money ? <Wallet size={13} aria-hidden="true" /> : <Landmark size={13} aria-hidden="true" />}{c.account}</label>
              <select id="account_id" name="account_id" required defaultValue={money ? accounts[0]?.id ?? "" : ""}>
                {!money && <option value="" disabled>Choose…</option>}
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="reference"><Hash size={13} aria-hidden="true" />Reference</label>
              <input id="reference" name="reference" type="text" placeholder={money ? "Slip or transfer number" : "Receipt or note number"} />
            </div>
          </div>
          <div className="doc-info-foot">
            <details className="moredetails" open={!money}>
              <summary>Additional details <span className="page-sub">what it was for</span></summary>
              <div className="row">
                <div className="field span-2">
                  <label htmlFor="memo"><StickyNote size={13} aria-hidden="true" />Note</label>
                  <input id="memo" name="memo" type="text" placeholder="For example: loan, deposit for the shop, paid the electricity bill" />
                </div>
              </div>
            </details>
          </div>
        </div>
      </div>

      <section className="card">
        <div className="card-head"><h2>{c.head}</h2>{person && <span className="page-sub">{positionText(person.net)}</span>}</div>
        <div className="card-body">
          <div className="row">
            <div className="field">
              <label htmlFor="amount">Amount (K)</label>
              <input id="amount" name="amount" type="number" min="0" step="any" required inputMode="decimal"
                value={amount} onChange={(e) => setAmount(e.target.value)} />
              <span className="hint">{c.hint}</span>
            </div>
          </div>
          {person && amt > 0 && (
            <p className="page-sub" role="status" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
              <span>Now: {positionText(person.net)}</span>
              <ArrowRight size={14} aria-hidden="true" />
              <strong>After: {positionText(after)}</strong>
            </p>
          )}
        </div>
      </section>

      <div className="actions form-commit">
        <button type="submit" disabled={pending || !personId || amt <= 0}>
          {pending ? "Posting…" : `${c.button}${amt > 0 ? ` ${fmt(amt)} K` : ""}`}
        </button>
      </div>
    </form>
  );
}
