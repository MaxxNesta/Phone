"use client";

import { useActionState, useState } from "react";
import { Building2, CalendarDays, Hash, StickyNote, UserRound, Wallet } from "lucide-react";
import { useNotice } from "@/components/toast";
import { hundiPosition } from "@/lib/hundi-position";

type Agent = { id: string; name: string; held: number; owed: number };
type Opt = { id: string; label: string };

/**
 * Kyat handed to a hundi agent, or given back by one (0282). One form for
 * both: the agent, the shop's kyat cash or bank account, the amount, and on a
 * hand-over the part that is the agent's fee.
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
  const agent = agents.find((a) => a.id === agentId);
  const give = mode === "give";
  const id = (f: string) => `${mode}-${f}`;

  return (
    <form action={formAction} className="form">
      {state?.error && <div className="alert">{state.error}</div>}
      <input type="hidden" name="idempotency_key" value={key} />
      <div className="row">
        <div className="field">
          <label htmlFor={id("agent")}><UserRound size={13} aria-hidden="true" />Hundi agent</label>
          <select id={id("agent")} name="agent_id" value={agentId} required onChange={(e) => setAgentId(e.target.value)}>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          {agent && <span className="hint">{hundiPosition(agent)}</span>}
        </div>
        <div className="field">
          <label htmlFor={id("account")}><Wallet size={13} aria-hidden="true" />{give ? "Paid from" : "Received into"}</label>
          <select id={id("account")} name="account_id" required defaultValue={accounts[0]?.id ?? ""}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
        </div>
      </div>
      <div className="row">
        <div className="field">
          <label htmlFor={id("amount")}>{give ? "Amount handed over" : "Amount that came back"}</label>
          <input id={id("amount")} name="amount" type="number" min="0" step="any" required inputMode="decimal" />
        </div>
        {give && (
          <div className="field">
            <label htmlFor={id("fee")}>Of which the agent&rsquo;s fee <span className="opt">optional</span></label>
            <input id={id("fee")} name="fee" type="number" min="0" step="any" inputMode="decimal" placeholder="0" />
            <span className="hint">Booked to Bank Charges; the rest is the agent&rsquo;s to pay suppliers with.</span>
          </div>
        )}
        <div className="field">
          <label htmlFor={id("date")}><CalendarDays size={13} aria-hidden="true" />Date</label>
          <input id={id("date")} name="doc_date" type="date" defaultValue={today} required />
        </div>
      </div>
      <div className="row">
        {branches.length > 1 && (
          <div className="field">
            <label htmlFor={id("branch")}><Building2 size={13} aria-hidden="true" />Branch</label>
            <select id={id("branch")} name="location_id" required defaultValue="">
              <option value="" disabled>Choose…</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            </select>
          </div>
        )}
        <div className="field">
          <label htmlFor={id("ref")}><Hash size={13} aria-hidden="true" />Reference <span className="opt">optional</span></label>
          <input id={id("ref")} name="reference" type="text" placeholder="Slip or transfer number" />
        </div>
        <div className="field">
          <label htmlFor={id("memo")}><StickyNote size={13} aria-hidden="true" />Note <span className="opt">optional</span></label>
          <input id={id("memo")} name="memo" type="text" />
        </div>
      </div>
      <div className="actions">
        <button type="submit" disabled={pending || !agentId}>{pending ? "Posting…" : give ? "Hand over" : "Record money back"}</button>
      </div>
    </form>
  );
}
