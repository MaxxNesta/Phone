"use client";

import { startTransition, useActionState, useOptimistic, useState } from "react";
import type { ActionResult } from "@/lib/actions";
import { ConfirmDelete } from "./confirm-delete";
import { useTranslations } from "next-intl";
import { useNotice } from "@/components/toast";

export type PriceLevel = {
  id: string; code: string; name: string; sort_order: number;
  /** How much is riding on this level, so the row can say so before it is changed. */
  prices?: number; partners?: number;
};

/**
 * Setup creates Wholesale and Retail and there was no way to add a third,
 * so a business with a staff price or an export price had nowhere to put
 * it. Collapsed until asked for, like the unit form, because the common
 * visit to this page is to change a price rather than to add a level.
 */
export function AddPriceLevelForm({
  action, branches = [],
}: {
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  /** The shop's branches, when it has several: the level is used only at the ticked ones. */
  branches?: { id: string; name: string }[];
}) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    action as never,
    null
  );
  useNotice(state);
  const c = useTranslations("common");
  const f = useTranslations("itemForm");
  const pt = useTranslations("partners");
  const pr = useTranslations("prices");
  const tx = useTranslations("priceLevelForm");
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <div className="actions">
        <button type="button" onClick={() => setOpen(true)}>{pr("plusLevel")}</button>
      </div>
    );
  }

  return (
    <div className="card">
      <div className="card-head">
        <h2>{pr("newLevel")}</h2>
        <span className="actions">
          <button type="button" className="ghost tiny" onClick={() => setOpen(false)}>{c("cancel")}</button>
        </span>
      </div>
      <div className="card-body">
        <form action={formAction} className="form">
          {state && "error" in state && <div className="alert">{state.error}</div>}

          <div className="row">
            {branches.length === 0 && <div className="field">
              <label htmlFor="pl-code">{c("code")}</label>
              <input id="pl-code" name="code" type="text" required autoFocus placeholder="STAFF" />
              <span className="hint">{pr("codeHint")}</span>
            </div>}
            <div className="field">
              <label htmlFor="pl-name">{c("name")}</label>
              <input id="pl-name" name="name" type="text" required autoFocus={branches.length > 0} placeholder={tx("namePh")} />
              <span className="hint">{pr("nameHint")}</span>
            </div>
          </div>
          {branches.length > 0 && (
            <fieldset className="pl3-usedat">
              <legend>{pr("usedAt")}</legend>
              {branches.map((b) => (
                <label key={b.id} className="pl3-check">
                  <input type="hidden" name="branch" value={b.id} />
                  <input type="checkbox" name="used_at" value={b.id} defaultChecked /><span>{b.name}</span>
                </label>
              ))}
              <p className="hint">{pr("usedAtHint")}</p>
            </fieldset>
          )}

          <div className="actions">
            <button type="submit" disabled={pending}>
              {pending ? c("saving") : pr("saveLevel")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** One tick: this branch uses this level. */
function BranchTick({ level, branch, action }: {
  level: PriceLevel; branch: { id: string; name: string; on: boolean };
  action: (levelId: string, branchId: string, on: boolean) => Promise<ActionResult>;
}) {
  const pr = useTranslations("prices");
  const [state, run, busy] = useActionState<ActionResult | null, boolean>((_, on) => action(level.id, branch.id, on), null);
  useNotice(state, { ok: pr("tickSaved") });
  const [on, setOn] = useOptimistic(branch.on);
  return (
    <label className="pl3-tick">
      <input type="checkbox" checked={on} disabled={busy} aria-label={pr("levelAt", { level: level.name, branch: branch.name })}
        onChange={(e) => { const v = e.target.checked; startTransition(() => { setOn(v); run(v); }); }} />
    </label>
  );
}

export function PriceLevelRow({
  level, first, always = false, branches, tickAction, updateAction, deleteAction,
}: {
  level: PriceLevel;
  /** The level customers on no level are quoted — worth saying out loud. */
  first: boolean;
  /** The sale price: every branch has it. */
  always?: boolean;
  /** With several branches: which of them use this level. */
  branches?: { id: string; name: string; on: boolean }[];
  tickAction?: (levelId: string, branchId: string, on: boolean) => Promise<ActionResult>;
  updateAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  deleteAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
}) {
  const c = useTranslations("common");
  const f = useTranslations("itemForm");
  const pr = useTranslations("prices");
  const [editing, setEditing] = useState(false);
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    updateAction as never,
    null
  );
  useNotice(state);
  const [delState, delFormAction, delPending] = useActionState<ActionResult | null, FormData>(
    deleteAction as never,
    null
  );
  useNotice(delState, { ok: c("noticeDeleted"), errors: false });

  const inUse = (level.prices ?? 0) > 0 || (level.partners ?? 0) > 0;

  if (editing) {
    return (
      <tr>
        <td colSpan={branches ? branches.length + 3 : 5}>
          <form action={formAction} className="form" style={{ padding: "0.5rem 0" }}>
            {state && "error" in state && <div className="alert">{state.error}</div>}
            <input type="hidden" name="id" value={level.id} />
            <div className="row">
              <div className="field">
                <label>{c("code")}</label>
                <input name="code" type="text" defaultValue={level.code} required />
              </div>
              <div className="field">
                <label>{c("name")}</label>
                <input name="name" type="text" defaultValue={level.name} required />
              </div>
              <div className="field">
                <label>{c("order")}</label>
                <input name="sort_order" type="number" min={1} step={1}
                       defaultValue={level.sort_order} required />
                <span className="hint">{pr("orderHint")}</span>
              </div>
            </div>
            {inUse && (
              <div className="hint" style={{ marginTop: "0.4rem" }}>
                {pr("inUse", { prices: level.prices ?? 0, partners: level.partners ?? 0 })}
              </div>
            )}
            <div className="actions" style={{ marginTop: "0.5rem" }}>
              <button type="submit" disabled={pending}>{pending ? c("saving") : c("save")}</button>
              <button type="button" className="ghost tiny"
                      onClick={() => setEditing(false)}>{c("cancel")}</button>
            </div>
          </form>
        </td>
      </tr>
    );
  }

  return (
    <tr>
      {branches && tickAction ? (
        <>
          <td className="wrap">
            <strong>{level.name}</strong>
            {(always || first) && <div className="subline">{[always && pr("alwaysNote"), first && pr("firstNote")].filter(Boolean).join(", ")}</div>}
          </td>
          {branches.map((b) => (
            <td key={b.id} className="pl3-tickcol">
              {always ? <span className="subline">{pr("always")}</span> : <BranchTick level={level} branch={b} action={tickAction} />}
            </td>
          ))}
          <td className="r">{level.partners ?? 0}</td>
        </>
      ) : (
        <>
          <td className="code">{level.code}</td>
          <td className="wrap">
            {level.name}
            {first && <div className="subline">{pr("firstNote")}</div>}
          </td>
          <td className="r">{level.sort_order}</td>
          <td className="r">
            {level.prices ?? 0}
            {(level.partners ?? 0) > 0 && (
              <div className="subline">{pr("customers", { n: level.partners ?? 0 })}</div>
            )}
          </td>
        </>
      )}
      <td>
        <span className="actions">
          <button type="button" className="ghost tiny" onClick={() => setEditing(true)}>{c("edit")}</button>
          <ConfirmDelete
            action={delFormAction}
            pending={delPending}
            className="ghost tiny"
            error={delState && "error" in delState ? delState.error : null}
            title={c("deleteName", { name: level.name })}
            detail={
              inUse
                ? pr("refused", { prices: level.prices ?? 0, partners: level.partners ?? 0 })
                : c("cannotUndo")
            }
          >
            <input type="hidden" name="id" value={level.id} />
          </ConfirmDelete>
        </span>
      </td>
    </tr>
  );
}
