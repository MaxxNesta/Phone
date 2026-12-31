"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import type { ActionResult } from "@/lib/actions";
import { ConfirmDelete } from "./confirm-delete";
import { RowMenu } from "./row-menu";
import { Settings } from "lucide-react";
import { ACCOUNT_TYPE_LABEL } from "./account-form";
import { accountTypeLabel } from "@/lib/format";
import { useNotice } from "@/components/toast";
import { useTranslations } from "next-intl";
import { CASH_FLOW_CHOICES } from "@/lib/cash-flow-choices";

export type CoaAccount = {
  id: string; code: string; name: string; name_my: string | null;
  account_type: string; parent_id: string | null;
  is_postable: boolean; is_control: boolean; is_active: boolean;
  currency: string | null; is_cash_account: boolean; is_bank_account: boolean;
  cash_flow_class: string | null; indirect_role: string | null; cash_flow_confirmed: boolean;
  /** Set when a fixed asset subcategory uses the account; its cash flow then follows the subcategory. */
  fa_category?: string | null;
  system_roles: string[]; rule_roles: string[];
  posting_count: number; child_count: number;
};

const TYPES = ["ASSET", "LIABILITY", "EQUITY", "REVENUE", "COGS", "EXPENSE"];

const choicesFor = (type: string) => CASH_FLOW_CHOICES[["REVENUE", "COGS", "EXPENSE"].includes(type) ? "PL" : type] ?? [];
const labelOf = (cls: string | null, role: string | null) =>
  Object.values(CASH_FLOW_CHOICES).flat().find(([v]) => v === `${cls ?? ""}|${role ?? ""}`)?.[1] ?? `${cls ?? "?"} · ${role ?? "none"}`;

const moneyKind = (a: CoaAccount) =>
  a.is_bank_account ? "bank" : a.is_cash_account ? "cash" : "";

export function AccountRow({
  account,
  accounts,
  depth,
  currencies,
  updateAction,
  deactivateAction,
  activateAction,
  deleteAction,
  folded,
  onToggle,
  guides = [],
}: {
  /** Tree lines left of the row, one per level: a pipe where that level's
   *  branch carries on below, nothing where it ended; the last is this row's
   *  own elbow (tee, or last for the final child). */
  guides?: ("pipe" | "none" | "tee" | "last")[];
  /** Set on a heading row: whether its accounts are hidden, and how to flip it. */
  folded?: boolean;
  onToggle?: () => void;
  account: CoaAccount;
  accounts: CoaAccount[];
  depth: number;
  currencies: string[];
  updateAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  deactivateAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  activateAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  deleteAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
}) {
  const [editing, setEditing] = useState(false);
  const [type, setType] = useState(account.account_type);

  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    updateAction as never,
    null
  );
  useNotice(state);
  const [deactState, deactFormAction] = useActionState<ActionResult | null, FormData>(
    deactivateAction as never,
    null
  );
  useNotice(deactState);
  const [actState, actFormAction] = useActionState<ActionResult | null, FormData>(
    activateAction as never,
    null
  );
  useNotice(actState);
  const [delState, delFormAction, delPending] = useActionState<ActionResult | null, FormData>(
    deleteAction as never,
    null
  );
  const c = useTranslations("common");
  useNotice(delState, { ok: c("noticeDeleted"), errors: false });

  // The posting engine resolves these by role; retiring one breaks posting.
  const locked = account.system_roles.length > 0 || account.rule_roles.length > 0;
  const lockedBy = [...account.system_roles, ...account.rule_roles]
    .map((r) => r.replace(/_/g, " ").toLowerCase())
    .join(", ");

  const parents = accounts.filter(
    (a) => a.id !== account.id && a.account_type === type && a.posting_count === 0
  );


  if (editing) {
    return (
      <tr>
        <td colSpan={5}>
          <form action={formAction} className="form" style={{ padding: "0.5rem 0" }}>
            {state && "error" in state && <div className="alert">{state.error}</div>}
            <input type="hidden" name="id" value={account.id} />

            <div className="row">
              <div className="field">
                <label>Code</label>
                <input name="code" type="text" defaultValue={account.code} required />
              </div>
              <div className="field">
                <label>Name</label>
                <input name="name" type="text" defaultValue={account.name} required />
              </div>
              <div className="field">
                <label>Name (Burmese)</label>
                <input name="name_my" type="text" defaultValue={account.name_my ?? ""} />
              </div>
              <div className="field">
                <label>Type</label>
                <select name="account_type" value={type} onChange={(e) => setType(e.target.value)}
                  disabled={account.posting_count > 0}>
                  {TYPES.map((t) => (
                    <option key={t} value={t}>{ACCOUNT_TYPE_LABEL[t]}</option>
                  ))}
                </select>
                {account.posting_count > 0 && (
                  <>
                    <input type="hidden" name="account_type" value={account.account_type} />
                    <span className="hint">Fixed once posted to</span>
                  </>
                )}
              </div>
              <div className="field">
                <label>Sits under</label>
                <select name="parent_id" defaultValue={account.parent_id ?? ""}>
                  <option value="">— nothing, top level —</option>
                  {parents.map((a) => (
                    <option key={a.id} value={a.id}>{a.code} · {a.name}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Money account</label>
                <select name="money_kind" defaultValue={moneyKind(account)}>
                  <option value="">Not a money account</option>
                  <option value="cash">Cash / till</option>
                  <option value="bank">Bank</option>
                </select>
              </div>
              <div className="field">
                <label>Currency</label>
                <select name="currency" defaultValue={account.currency ?? ""}>
                  <option value="">Any</option>
                  {currencies.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
            </div>

            {account.is_postable && (account.fa_category ? (
              <div className="row">
                <div className="field">
                  <label>Cash flow</label>
                  <output className="ie-ro">{labelOf(account.cash_flow_class, account.indirect_role)}</output>
                  <span className="hint">Set by the fixed asset subcategory {account.fa_category}. <Link href="/fixed-assets/guide#accounts">Why</Link></span>
                </div>
              </div>
            ) : (() => {
              const current = `${account.cash_flow_class ?? ""}|${account.indirect_role ?? ""}`;
              const options = choicesFor(type);
              const fits = options.some(([v]) => v === current);
              return (
                <div className="row">
                  <div className="field">
                    <label>Cash flow</label>
                    <select name="cash_flow" defaultValue={fits ? current : ""} key={type} required>
                      {!fits && <option value="" data-hint>Choose… (now: {labelOf(account.cash_flow_class, account.indirect_role)})</option>}
                      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                    <span className="hint">
                      {!account.cash_flow_confirmed ? "Suggested from the chart; saving confirms it. " : ""}
                      Where this account&apos;s movements show in the cash flow statement. <Link href="/fixed-assets/guide#cash">How fixed assets show</Link>
                    </span>
                  </div>
                </div>
              );
            })())}

            <label className="check" style={{ marginTop: "0.4rem" }}>
              <input name="is_active" type="checkbox" defaultChecked={account.is_active} />
              Active
            </label>

            <div className="actions" style={{ marginTop: "0.5rem" }}>
              <button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</button>
              <button type="button" className="ghost tiny" onClick={() => setEditing(false)}>Cancel</button>
            </div>
          </form>
        </td>
      </tr>
    );
  }

  const isHeading = !account.is_postable;

  return (
    <tr className={isHeading ? "coa-section" : undefined}>
      {/* A heading is a section of the chart, not an account anyone posts to,
          so it reads as one: the name carries the row and the code and type
          columns stay empty rather than repeating a number nobody quotes and
          a type that belongs to the accounts underneath. The code is still
          there to edit — it is on the Edit form, where changing it belongs. */}
      {/* The tree lives in the first cell: lines, then a heading's chevron
          and name across both columns, or an account's code with its name in
          a column of its own. */}
      <td className="coa-tree-cell" colSpan={isHeading ? 2 : 1} data-depth={depth}>
        <span className="coa-guides" aria-hidden>
          {guides.map((g, i) => <span key={i} className={`coa-g coa-g-${g}`} />)}
        </span>
        {isHeading ? (
          <span className="coa-head">
            {onToggle ? (
              <button type="button" onClick={onToggle} aria-expanded={!folded} className="coa-toggle">
                <span aria-hidden className="coa-chev" data-folded={folded || undefined}>▾</span>
                {account.name}
              </button>
            ) : <strong>{account.name}</strong>}
            {account.name_my && <span className="subline">{account.name_my}</span>}
          </span>
        ) : (
          <span className="coa-code">{account.code}</span>
        )}
      </td>
      {!isHeading && (
        <td className="wrap">
          {account.name}
          {account.name_my && <div className="subline">{account.name_my}</div>}
        </td>
      )}
      <td style={{ color: "var(--muted)" }}>
        {isHeading ? "" : accountTypeLabel(account, accounts, ACCOUNT_TYPE_LABEL)}
      </td>
      <td>
        {isHeading && <span className="pill">heading</span>}
        {account.is_control && <> <span className="pill warn">control</span></>}
        {account.is_bank_account && <> <span className="pill ok">bank</span></>}
        {!account.is_bank_account && account.is_cash_account && <> <span className="pill ok">cash</span></>}
        {account.currency && <> <span className="pill">{account.currency}</span></>}
        {!account.is_active && <> <span className="pill overdue">inactive</span></>}
        {account.is_postable && !account.cash_flow_confirmed && (
          <> <span className="pill warn" title={`Suggested: ${account.cash_flow_class ?? "?"}${account.indirect_role ? " · " + account.indirect_role.toLowerCase().replace(/_/g, " ") : ""}. Edit and save to confirm.`}>cash flow: review</span></>
        )}
        {locked && <> <span className="pill" title={`Used by the posting engine for ${lockedBy}`}>in use by posting</span></>}
      </td>
      <td className="coa-actions">
        {account.posting_count > 0 && (
          <span className="hint" style={{ color: "var(--muted)" }}>
            {account.posting_count} posting{account.posting_count === 1 ? "" : "s"}
          </span>
        )}
        <RowMenu label={`Actions for ${account.code} ${account.name}`} icon={<Settings size={15} aria-hidden />}>
          <button type="button" onClick={() => setEditing(true)}>Edit</button>

          {account.is_active && !locked && (
            <form action={deactFormAction}>
              <input type="hidden" name="id" value={account.id} />
              <button type="submit" className="warn">Deactivate</button>
            </form>
          )}

          {/* No `locked` guard here: the lock exists to stop an account the
              posting engine needs being retired, so a locked account that is
              somehow inactive is exactly the one most worth putting back. */}
          {!account.is_active && (
            <form action={actFormAction}>
              <input type="hidden" name="id" value={account.id} />
              <button type="submit">Reactivate</button>
            </form>
          )}

          {!locked && account.posting_count === 0 && account.child_count === 0 && (<>
            <div className="rowmenu-sep" />
            <ConfirmDelete
            action={delFormAction}
            pending={delPending}
            error={delState && "error" in delState ? delState.error : null}
            title={`Delete ${account.code} ${account.name}?`}
            detail="This cannot be undone."
            className="danger"
          >
            <input type="hidden" name="id" value={account.id} />
          </ConfirmDelete>
          </>)}
        </RowMenu>

      </td>
    </tr>
  );
}
