"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import type { ActionResult } from "@/lib/actions";
import type { MoneyAccount, OpenForeignBill } from "@/lib/foreign-cash";
import { useNotice } from "@/components/toast";

type Branch = { id: string; code: string; name: string };

const k = (n: number) => Math.round(n).toLocaleString("en-US");
const two = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const SYM: Record<string, string> = { CNY: "¥", THB: "฿", USD: "$", SGD: "S$" };
const WORD: Record<string, string> = { CNY: "yuan", THB: "baht", USD: "dollars", SGD: "Singapore dollars" };
const sym = (c: string) => SYM[c] ?? `${c} `;
const word = (c: string) => WORD[c] ?? c;
const title = (c: string) => word(c)[0].toUpperCase() + word(c).slice(1);
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Finance → Transfer (2026-12-02). Money between two of the company's own
 * accounts, and when one of them is kept in a foreign currency, an exchange:
 * kyat into yuan, yuan back into kyat, or yuan between two yuan accounts
 * (lib/posting.ts, postCashTransfer). The form asks only for what the person
 * changing money knows: the amount, in yuan or in kyat, and the rate. What it
 * posts, what the foreign cash then holds, and what the open foreign bills
 * would gain or lose if paid from it sit in three tabs beside the form, below
 * it on a phone.
 */
export function TransferForm({ action, accounts, branches, toBranches, today, rates, openBills }: {
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  accounts: MoneyAccount[];
  branches: Branch[];
  /** Where money may go: any branch. `branches` is where it may come from. */
  toBranches?: Branch[];
  today: string;
  /** Today's rate, kyat per unit, for each foreign currency held. */
  rates: Record<string, number>;
  openBills: OpenForeignBill[];
}) {
  const destinations = toBranches ?? branches;
  // One key per form: a double click or a retried request posts once.
  const [attemptKey] = useState(() => crypto.randomUUID());
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action as never, null);
  useNotice(state);

  const kyatAccounts = accounts.filter((a) => !a.currency);
  const [fromId, setFromId] = useState(kyatAccounts[0]?.id ?? accounts[0]?.id ?? "");
  const [toId, setToId] = useState(accounts.find((a) => a.id !== (kyatAccounts[0]?.id ?? accounts[0]?.id))?.id ?? "");
  const [know, setKnow] = useState<"fc" | "kyat">("fc");
  const [amount, setAmount] = useState("");
  const from = accounts.find((a) => a.id === fromId);
  const to = accounts.find((a) => a.id === toId);
  const cur = to?.currency ?? from?.currency ?? null;
  const [rate, setRate] = useState(() => (cur && rates[cur] ? String(rates[cur]) : ""));
  const [showFee, setShowFee] = useState(false);
  const [fee, setFee] = useState("");
  const [tab, setTab] = useState<"posting" | "held" | "later">("posting");

  // What kind of move this is.
  const kind = !from || !to || fromId === toId ? "none"
    : !from.currency && !to.currency ? "plain"
    : !from.currency && to.currency ? "buy"
    : from.currency && !to.currency ? "sell"
    : from.currency === to.currency ? "move" : "mixed";
  const a = Number(amount) || 0, r = Number(rate) || 0, f = showFee ? Number(fee) || 0 : 0;
  const fcSide = kind === "move" ? a : know === "fc" ? a : r ? r2(a / r) : 0;
  const kyatSide = kind === "plain" ? a : kind === "move" ? 0
    : know === "kyat" ? a : kind === "buy" ? Math.ceil(fcSide * r) : Math.round(fcSide * r);
  // The foreign account involved, and its average cost.
  const held = kind === "buy" ? to : kind === "sell" || kind === "move" ? from : null;
  const avgNow = held && held.fc > 0.005 ? held.kyat / held.fc : null;
  const leaves = held && kind !== "buy" ? (fcSide >= held.fc - 0.005 ? held.kyat : fcSide * (avgNow ?? 0)) : 0;
  const after = !held ? null : kind === "buy"
    ? { fc: held.fc + fcSide, kyat: held.kyat + kyatSide }
    : { fc: held.fc - fcSide, kyat: held.kyat - leaves };
  const avgAfter = after && after.fc > 0.005 ? after.kyat / after.fc : null;
  const gain = kind === "sell" ? kyatSide - leaves : 0;
  const tooMuch = held && kind !== "buy" ? fcSide > held.fc + 0.005 : false;

  // Open bills in this currency, and how much more of it they need.
  const bills = cur ? openBills.filter((b) => b.currency === cur) : [];
  const owedFc = r2(bills.reduce((t, b) => t + b.fc, 0));
  const short = kind === "buy" && to ? Math.max(0, r2(owedFc - to.fc)) : 0;
  const payAvg = kind === "buy" ? avgAfter : avgNow;

  const ok = kind === "plain" ? a > 0
    : kind === "buy" || kind === "sell" ? fcSide > 0 && kyatSide > 0 && !tooMuch
    : kind === "move" ? a > 0 && !tooMuch : false;
  const pickTo = (id: string) => {
    setToId(id); setTab("posting");
    const c = accounts.find((x) => x.id === id)?.currency ?? accounts.find((x) => x.id === fromId)?.currency;
    if (c && rates[c]) setRate(String(rates[c]));
  };
  const pickFrom = (id: string) => {
    setFromId(id); setTab("posting");
    const c = accounts.find((x) => x.id === toId)?.currency ?? accounts.find((x) => x.id === id)?.currency;
    if (c && rates[c]) setRate(String(rates[c]));
  };
  const flip = (k2: "fc" | "kyat") => { if (k2 === know) return; setAmount(a ? String(k2 === "fc" ? fcSide : kyatSide) : ""); setKnow(k2); };
  const label = (x: MoneyAccount) => `${x.code} · ${x.name}${x.currency ? ` (${x.currency})` : ""}`;
  const holds = (x: MoneyAccount) => x.currency ? `${sym(x.currency)}${two(x.fc)}` : `${k(x.kyat)} K`;
  const isFx = kind === "buy" || kind === "sell" || kind === "move";

  return (
    <form action={formAction} className="form fxt">
      <input type="hidden" name="idempotency_key" value={attemptKey} />
      <input type="hidden" name="amount" value={kyatSide > 0 ? kyatSide : ""} />
      <input type="hidden" name="fc_amount" value={isFx && fcSide > 0 ? fcSide : ""} />
      <input type="hidden" name="fee" value={f > 0 ? f : ""} />
      {state && "error" in state && <div className="alert">{state.error}</div>}

      <div className="fxt-grid">
        <div className="card">
          <div className="card-head"><h2>{kind === "buy" ? `Change kyat into ${word(cur!)}` : kind === "sell" ? `Change ${word(cur!)} into kyat` : "Move money"}</h2></div>
          <div className="card-body fxt-form">
            <div className="row">
              <div className="field">
                <label htmlFor="from_account_id">From</label>
                <select id="from_account_id" name="from_account_id" value={fromId} onChange={(e) => pickFrom(e.target.value)} required>
                  {accounts.map((x) => <option key={x.id} value={x.id}>{label(x)}</option>)}
                </select>
                {from && <span className="hint">Holds {holds(from)}</span>}
              </div>
              <div className="field">
                <label htmlFor="to_account_id">To</label>
                <select id="to_account_id" name="to_account_id" value={toId} onChange={(e) => pickTo(e.target.value)} required
                  aria-invalid={fromId === toId || undefined}>
                  {accounts.map((x) => <option key={x.id} value={x.id}>{label(x)}</option>)}
                </select>
                {to && <span className="hint">Holds {holds(to)}</span>}
              </div>
            </div>

            {branches.length > 1 || destinations.length > 1 ? (
              <div className="row">
                {branches.length > 1 && (
                  <div className="field">
                    <label htmlFor="from_location_id">From branch</label>
                    {/* Both ends: a move between branches is told from one within a branch only if both say where they are. */}
                    <select id="from_location_id" name="from_location_id" defaultValue="" required>
                      <option value="" disabled>Choose a branch</option>
                      {branches.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
                    </select>
                  </div>
                )}
                {destinations.length > 1 && (
                  <div className="field">
                    <label htmlFor="to_location_id">To branch</label>
                    <select id="to_location_id" name="to_location_id" defaultValue="" required>
                      <option value="" disabled>Choose a branch</option>
                      {destinations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
                    </select>
                  </div>
                )}
              </div>
            ) : null}
            {branches.length === 1 && <input type="hidden" name="from_location_id" value={branches[0].id} />}
            {destinations.length === 1 && <input type="hidden" name="to_location_id" value={destinations[0].id} />}

            {fromId === toId && <div className="alert">Choose two different accounts.</div>}
            {kind === "mixed" && <div className="alert">Change {from?.currency} into {to?.currency} through kyat: move the {from?.currency} into a kyat account first.</div>}

            {short > 0 && (
              <div className="fxt-hint">
                <span>Open {word(cur!)} bills need {sym(cur!)}{two(short)} more</span>
                <button type="button" className="ghost tiny" onClick={() => { setKnow("fc"); setAmount(String(short)); }}>Use {sym(cur!)}{two(short)}</button>
              </div>
            )}

            {(kind === "buy" || kind === "sell") && (
              <div className="segmented" role="radiogroup" aria-label="Amount in">
                <button type="button" role="radio" aria-checked={know === "fc"} className={know === "fc" ? "seg on" : "seg"} onClick={() => flip("fc")}>{title(cur!)}</button>
                <button type="button" role="radio" aria-checked={know === "kyat"} className={know === "kyat" ? "seg on" : "seg"} onClick={() => flip("kyat")}>Kyat</button>
              </div>
            )}

            {kind !== "none" && kind !== "mixed" && (
              <div className="row">
                <div className="field">
                  <label htmlFor="fxt-amount">{kind === "plain" ? "Amount" : kind === "move" ? `${title(cur!)} to move`
                    : know === "fc" ? (kind === "buy" ? `${title(cur!)} to get` : `${title(cur!)} to sell`) : (kind === "buy" ? "Kyat to send" : "Kyat to receive")}</label>
                  <input id="fxt-amount" type="number" min="0" step="any" inputMode="decimal" value={amount}
                    onChange={(e) => setAmount(e.target.value)} required aria-invalid={tooMuch || undefined} />
                  {tooMuch && <span className="hint bad">{held!.name} holds only {sym(cur!)}{two(held!.fc)}</span>}
                </div>
                {(kind === "buy" || kind === "sell") && (
                  <div className="field">
                    <label htmlFor="fxt-rate">Rate (kyat per 1 {cur})</label>
                    <input id="fxt-rate" type="number" min="0" step="any" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} required />
                    {rates[cur!] ? <span className="hint">Settings rate today: {two(rates[cur!])}</span> : null}
                  </div>
                )}
              </div>
            )}

            {(kind === "buy" || kind === "sell") && fcSide > 0 && kyatSide > 0 && (
              <p className="fxt-answer" aria-live="polite">
                {kind === "buy" ? <><b>{k(kyatSide)} K</b><span aria-hidden="true">→</span><b>{sym(cur!)}{two(fcSide)}</b></>
                  : <><b>{sym(cur!)}{two(fcSide)}</b><span aria-hidden="true">→</span><b>{k(kyatSide)} K</b></>}
              </p>
            )}

            {(kind === "buy" || kind === "plain") && (showFee
              ? <div className="field"><label htmlFor="fxt-fee">Fee the bank kept <span className="opt">optional</span></label>
                  <input id="fxt-fee" type="number" min="0" step="any" value={fee} onChange={(e) => setFee(e.target.value)} />
                  <span className="hint">A bank charge, not part of what the {cur ? word(cur) : "money"} cost.</span></div>
              : <button type="button" className="ghost tiny fxt-addfee" onClick={() => setShowFee(true)}>+ Add a fee</button>)}

            <div className="row">
              <div className="field">
                <label htmlFor="doc_date">Date</label>
                <input id="doc_date" name="doc_date" type="date" defaultValue={today} required />
              </div>
              <div className="field">
                <label htmlFor="reference">Reference <span className="opt">optional</span></label>
                <input id="reference" name="reference" type="text" placeholder="Slip or cheque no." />
              </div>
            </div>
            <div className="field">
              <label htmlFor="memo">Description <span className="opt">optional</span></label>
              <textarea id="memo" name="memo" rows={2} placeholder="What this transfer is for — English or Myanmar" />
            </div>
            <div className="actions">
              <button type="submit" disabled={pending || !ok}>
                {pending ? "Posting…" : kind === "buy" ? "Post exchange" : kind === "sell" ? "Post exchange" : ok ? `Transfer ${k(kyatSide || a)}` : "Transfer"}
              </button>
            </div>
          </div>
        </div>

        {/* What it means: beside the form, below it on a phone. */}
        {kind !== "none" && kind !== "mixed" && a > 0 && (
          <div className="card fxt-explain">
            <nav className="dl-tabs fxt-tabs" role="tablist" aria-label="Explain this transfer">
              {([["posting", "Posting"], ...(held ? [["held", held.name]] : []), ...(held && bills.length && kind !== "sell" ? [["later", "Paying later"]] : [])] as [typeof tab, string][]).map(([id, l]) => (
                <button key={id} type="button" role="tab" id={`fxt-tab-${id}`} aria-controls={`fxt-pane-${id}`} aria-selected={tab === id}
                  className={tab === id ? "dl-tab on" : "dl-tab"} onClick={() => setTab(id)}>{l}</button>
              ))}
            </nav>

            {(tab === "posting" || !held) && <section id="fxt-pane-posting" role="tabpanel" aria-labelledby="fxt-tab-posting">
              <table className="fxt-je">
                <thead><tr><th>Account</th><th className="r">Debit</th><th className="r">Credit</th></tr></thead>
                <tbody>
                  {kind === "move" ? <>
                    <tr><td>{to!.code} {to!.name}<small>{sym(cur!)}{two(fcSide)} at its cost</small></td><td className="r">{k(leaves)}</td><td /></tr>
                    <tr><td>{from!.code} {from!.name}</td><td /><td className="r">{k(leaves)}</td></tr>
                  </> : kind === "sell" ? <>
                    <tr><td>{to!.code} {to!.name}</td><td className="r">{k(kyatSide)}</td><td /></tr>
                    <tr><td>{from!.code} {from!.name}<small>{sym(cur!)}{two(fcSide)} at its cost {avgNow ? two(avgNow) : "—"}</small></td><td /><td className="r">{k(leaves)}</td></tr>
                    {Math.abs(gain) >= 0.5 && <tr><td>{gain > 0 ? "Exchange gain" : "Exchange loss"}</td>
                      {gain > 0 ? <><td /><td className="r">{k(gain)}</td></> : <><td className="r neg">{k(-gain)}</td><td /></>}</tr>}
                  </> : <>
                    <tr><td>{to!.code} {to!.name}{kind === "buy" && <small>{sym(cur!)}{two(fcSide)} at {two(r)}</small>}</td><td className="r">{k(kyatSide)}</td><td /></tr>
                    {f > 0 && <tr><td>6309 Bank Charges<small>exchange fee</small></td><td className="r">{k(f)}</td><td /></tr>}
                    <tr><td>{from!.code} {from!.name}</td><td /><td className="r">{k(kyatSide + f)}</td></tr>
                  </>}
                </tbody>
              </table>
              <p className="page-sub fxt-note">{kind === "buy" ? `No gain or loss: the ${word(cur!)} cost exactly the kyat that left.`
                : kind === "sell" ? `The ${word(cur!)} leave at what they cost; what came back against that is the gain or loss.`
                : kind === "move" ? `The ${word(cur!)} move at what they cost: no gain or loss.`
                : "Money between your own accounts: never income or expense."}</p>
            </section>}

            {held && tab === "held" && (
              <section id="fxt-pane-held" role="tabpanel" aria-labelledby="fxt-tab-held">
                <table className="fxt-hold">
                  <tbody>
                    <tr><th scope="row">Before</th><td>{sym(cur!)}{two(held.fc)}</td><td>{k(held.kyat)} K</td><td>{avgNow ? `avg ${two(avgNow)}` : "—"}</td></tr>
                    <tr><th scope="row">This {kind === "buy" ? "exchange" : "move"}</th><td>{kind === "buy" ? "+" : "−"} {sym(cur!)}{two(fcSide)}</td><td>{kind === "buy" ? "+" : "−"} {k(kind === "buy" ? kyatSide : leaves)} K</td><td>{kind === "buy" ? `at ${two(r)}` : "at cost"}</td></tr>
                    <tr className="strong"><th scope="row">After</th><td>{sym(cur!)}{two(after!.fc)}</td><td>{k(after!.kyat)} K</td><td>{avgAfter ? `avg ${two(avgAfter)}` : "—"}</td></tr>
                  </tbody>
                </table>
                <p className="page-sub fxt-note">Payments from {held.name} take {word(cur!)} at this average cost, like stock, so it reaches {sym(cur!)}0 and 0 K together and the gain or loss is real on the day you pay.</p>
              </section>
            )}

            {held && bills.length > 0 && kind !== "sell" && tab === "later" && (
              <section id="fxt-pane-later" role="tabpanel" aria-labelledby="fxt-tab-later">
                <ul className="fxt-bills">
                  {bills.map((b) => {
                    const g = payAvg ? b.kyat - b.fc * payAvg : null;
                    return (
                      <li key={b.id}>
                        <span><Link href={`/documents/${b.id}`}>{b.docNo}</Link> · {b.supplier}<small>{sym(cur!)}{two(b.fc)} booked at {two(b.rate)} · owes {k(b.kyat)} K</small></span>
                        <b className={g != null && g < 0 ? "neg" : undefined}>{g == null ? "—" : `${g >= 0 ? "gain" : "loss"} ${k(Math.abs(g))}`}</b>
                      </li>
                    );
                  })}
                </ul>
                <p className="page-sub fxt-note">{payAvg ? `If paid from ${held.name} at ${kind === "buy" ? "its average after this exchange" : "its average"}, ${two(payAvg)}: the bill's kyat against what the ${word(cur!)} cost. The payment day's rate does not change it.` : `${held.name} holds no ${word(cur!)} yet.`}</p>
              </section>
            )}
          </div>
        )}
      </div>
    </form>
  );
}
