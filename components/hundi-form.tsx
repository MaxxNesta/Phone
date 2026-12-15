"use client";

import { useActionState, useState } from "react";
import { ArrowRight, Building2, CalendarDays, Hash, StickyNote, UserRound, Wallet } from "lucide-react";
import { useNotice } from "@/components/toast";
import { hundiPosition } from "@/lib/hundi-position";

type Agent = { id: string; name: string; held: number; owed: number };
type Opt = { id: string; label: string };

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
/** A net position (held less owed) as the two sides hundiPosition reads. */
const sides = (net: number) => ({ held: Math.max(0, net), owed: Math.max(0, -net) });

/**
 * Kyat handed to a hundi agent, or given back by one (0282), as a docsheet:
 * who and from where on top, the amount below with what the agent will hold
 * afterwards.
 */
export function HundiForm({ mode, action, agents, accounts, branches, initialAgentId, today }: {
  mode: "give" | "back";
  action: (prev: { error?: string } | null, fd: FormData) => Promise<{ error?: string } | null>;
  agents: Agent[]; accounts: Opt[]; branches: Opt[]; initialAgentId?: string; today: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  useNotice(state);
  const [key] = useState(() => crypto.randomUUID());
  const [agentId, setAgentId] = useState(agents.some((a) => a.id === initialAgentId) ? initialAgentId! : agents[0]?.id ?? "");
  const [amount, setAmount] = useState("");
  const [fee, setFee] = useState("");
  const agent = agents.find((a) => a.id === agentId);
  const give = mode === "give";

  const amt = Number(amount) || 0;
  const feeAmt = give ? Number(fee) || 0 : 0;
  const now = agent ? agent.held - agent.owed : 0;
  const most = agent ? Math.max(0, agent.held) + Math.max(0, -agent.owed) : 0;
  const after = give ? now + amt - feeAmt : now - amt;
  const problem = give ? (feeAmt > amt ? "The fee is more than the amount." : null)
    : amt > most + 0.005 ? `The agent holds only ${fmt(most)} K.` : null;

  return (
    <form action={formAction} className="form wide docsheet">
      {state?.error && <div className="alert">{state.error}</div>}
      <input type="hidden" name="idempotency_key" value={key} />
      <div className="card doc-info">
        <div className="card-body">
          <div className="doc-fields">
            <div className="field">
              <label htmlFor="agent_id"><UserRound size={13} aria-hidden="true" />Hundi agent</label>
              <select id="agent_id" name="agent_id" value={agentId} required onChange={(e) => setAgentId(e.target.value)}>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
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
              <label htmlFor="account_id"><Wallet size={13} aria-hidden="true" />{give ? "Paid from" : "Received into"}</label>
              <select id="account_id" name="account_id" required defaultValue={accounts[0]?.id ?? ""}>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="reference"><Hash size={13} aria-hidden="true" />Reference</label>
              <input id="reference" name="reference" type="text" placeholder="Slip or transfer number" />
            </div>
          </div>
          <div className="doc-info-foot">
            <details className="moredetails">
              <summary>Additional details <span className="page-sub">note</span></summary>
              <div className="row">
                <div className="field span-2">
                  <label htmlFor="memo"><StickyNote size={13} aria-hidden="true" />Note</label>
                  <input id="memo" name="memo" type="text" placeholder="Anything to remember about this" />
                </div>
              </div>
            </details>
          </div>
        </div>
      </div>

      <section className="card">
        <div className="card-head"><h2>{give ? "Money handed over" : "Money that came back"}</h2>{agent && <span className="page-sub">{hundiPosition(agent)}</span>}</div>
        <div className="card-body">
          <div className="row">
            <div className="field">
              <label htmlFor="amount">Amount (K)</label>
              <input id="amount" name="amount" type="number" min="0" step="any" required inputMode="decimal"
                value={amount} onChange={(e) => setAmount(e.target.value)} />
              {!give && agent && <span className="hint">Up to {fmt(most)} K</span>}
            </div>
            {give && (
              <div className="field">
                <label htmlFor="fee">Of which the agent&rsquo;s fee <span className="opt">optional</span></label>
                <input id="fee" name="fee" type="number" min="0" step="any" inputMode="decimal" placeholder="0"
                  value={fee} onChange={(e) => setFee(e.target.value)} />
                <span className="hint">Booked to Bank Charges</span>
              </div>
            )}
          </div>
          {agent && amt > 0 && !problem && (
            <p className="page-sub" role="status" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
              <span>Now: {hundiPosition(agent)}</span>
              <ArrowRight size={14} aria-hidden="true" />
              <strong>After: {hundiPosition(sides(after))}</strong>
            </p>
          )}
        </div>
      </section>

      <div className="actions form-commit">
        {problem && <span className="commit-hint" role="status">{problem}</span>}
        <button type="submit" disabled={pending || !agentId || amt <= 0 || !!problem}>
          {pending ? "Posting…" : give ? `Hand over ${amt > 0 ? fmt(amt) + " K" : ""}`.trim() : "Record money back"}
        </button>
      </div>
    </form>
  );
}
