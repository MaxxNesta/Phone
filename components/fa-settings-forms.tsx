"use client";

import { useActionState, useState } from "react";
import type { ActionResult } from "@/lib/actions";
import { useNotice } from "@/components/toast";

type Acct = { id: string; code: string; name: string };
const Result = ({ s, ok }: { s: ActionResult | null; ok: string }) =>
  s && "error" in s ? <div className="alert" role="alert">{s.error}</div> : null;

const MODES = [
  ["REVIEW", "Review & post", "Each month is prepared as a draft; someone allowed to post checks the journal and posts it. A popup says when a month is ready."],
  ["MANUAL", "Manual", "Calculate and show only. Post depreciation journals yourself and link them in Journal Reconciliation."],
  ["AUTO", "Automatic", "Each finished month posts by itself early the next morning (01:30 Myanmar time), with the same checks as the Post button. The first month after a branch's opening waits for you to post it, so the opening is checked first. A month it cannot post, such as one with a manual journal to link, waits in the popup too."],
] as const;

export function FaSettingsForm({ action, value, revenue, expense }: {
  action: (p: unknown, fd: FormData) => Promise<ActionResult>;
  value: { posting_mode: string; start_convention: string; gain_account_id: string | null; loss_account_id: string | null };
  revenue: Acct[]; expense: Acct[];
}) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action as never, null);
  useNotice(state);
  const [mode, setMode] = useState(value.posting_mode);
  return (
    <form action={formAction} className="fas-form">
      <Result s={state} ok="Saved." />
      <fieldset className="fas-modes">
        <legend>Posting</legend>
        {MODES.map(([k, l, d]) => (
          <label key={k} className={`fas-mode${mode === k ? " on" : ""}`}>
            <input type="radio" name="posting_mode" value={k} checked={mode === k} onChange={() => setMode(k)} />
            <strong>{l}</strong><span>{d}</span>
          </label>
        ))}
      </fieldset>
      <div className="ie-grid3">
        <label className="ie-field"><span>First month of depreciation</span>
          <select name="start_convention" defaultValue={value.start_convention}>
            <option value="SAME_MONTH">The month it goes into service, in full</option>
            <option value="NEXT_MONTH">The month after it goes into service</option>
            <option value="DAILY">That month, by the days left in it</option>
          </select></label>
        <label className="ie-field"><span>Gain on disposal</span>
          <select name="gain_account_id" defaultValue={value.gain_account_id ?? ""}>
            <option value="" data-hint>Choose…</option>{revenue.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
          </select></label>
        <label className="ie-field"><span>Loss on disposal</span>
          <select name="loss_account_id" defaultValue={value.loss_account_id ?? ""}>
            <option value="" data-hint>Choose…</option>{expense.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
          </select></label>
      </div>
      <p className="ie-note">The first-month rule applies to assets that do not set their own; it never changes months already posted.</p>
      <div><button className="ie-btn primary" disabled={pending}>{pending ? "Saving…" : "Save settings"}</button></div>
    </form>
  );
}

export function FaCategoryForm({ action, value, assets, expenses, used }: {
  action: (p: unknown, fd: FormData) => Promise<ActionResult>;
  value: { id?: string; code: string; name: string; asset_class: string; asset_account_id: string; accum_account_id: string;
           expense_account_id: string; default_life_months: number | null; is_active: boolean };
  assets: Acct[]; expenses: Acct[]; used: boolean;
}) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action as never, null);
  useNotice(state, { ok: "Category saved." });
  // A new subcategory can make any of its three accounts in the chart (owner, 2026-12-11).
  const [name, setName] = useState(value.name);
  const [cls, setCls] = useState(value.asset_class);
  const label = name.trim() || "this subcategory";
  const fresh: Record<string, string> = {
    asset_account_id: `New account: ${label}`,
    accum_account_id: `New account: ${cls === "INTANGIBLE" ? "Accumulated Amor" : "Accumulated Dep"}; ${label}`,
    expense_account_id: `New account: ${cls === "INTANGIBLE" ? "Amortisation" : "Depreciation"} For ${label}`,
  };
  const pick = (field: string, list: Acct[], v: string) => (
    <select name={field} defaultValue={v || (value.id ? "" : "__new")} required disabled={used} title={used ? "Journals already carry this category's assets" : undefined}>
      <option value="" data-hint>Choose…</option>
      {!value.id && <option value="__new">{fresh[field]}</option>}
      {list.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
    </select>
  );
  return (
    <form action={formAction} className="fas-cat">
      {value.id && <input type="hidden" name="id" value={value.id} />}
      {used && <>
        <input type="hidden" name="asset_account_id" value={value.asset_account_id} />
        <input type="hidden" name="accum_account_id" value={value.accum_account_id} />
        <input type="hidden" name="expense_account_id" value={value.expense_account_id} />
      </>}
      <Result s={state} ok="Category saved." />
      <div className="ie-grid4">
        <label className="ie-field"><span>Code</span><input name="code" defaultValue={value.code} className="mono" required={!!value.id} placeholder={value.id ? undefined : "Its asset account's code"} /></label>
        <label className="ie-field"><span>Name</span><input name="name" value={name} onChange={(e) => setName(e.target.value)} required /></label>
        <label className="ie-field"><span>Class</span>
          <select name="asset_class" value={cls} onChange={(e) => setCls(e.target.value)}><option value="TANGIBLE">Tangible: depreciated</option><option value="INTANGIBLE">Intangible: amortised</option></select></label>
        <label className="ie-field"><span>Default life (months)</span><input type="number" name="default_life_months" min={1} max={1200} defaultValue={value.default_life_months ?? ""} /></label>
      </div>
      <div className="ie-grid3" style={{ marginTop: "var(--s2)" }}>
        <label className="ie-field"><span>Asset account</span>{pick("asset_account_id", assets, value.asset_account_id)}</label>
        <label className="ie-field"><span>Accumulated depreciation (credit)</span>{pick("accum_account_id", assets, value.accum_account_id)}</label>
        <label className="ie-field"><span>Depreciation expense (debit)</span>{pick("expense_account_id", expenses, value.expense_account_id)}</label>
      </div>
      <div className="fas-cat-go">
        <label className="check"><input type="checkbox" name="is_active" defaultChecked={value.is_active} /> Active</label>
        {used && <span className="ie-note">Accounts are fixed: journals already carry this category&apos;s assets.</span>}
        <button className="ie-btn primary" disabled={pending}>{pending ? "Saving…" : value.id ? "Save category" : "Add category"}</button>
      </div>
    </form>
  );
}
