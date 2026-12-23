"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import type { ActionResult } from "@/lib/actions";
import { ConfirmDelete } from "./confirm-delete";
import { useTranslations } from "next-intl";
import { useNotice } from "@/components/toast";
import { TrackingSelect } from "@/components/tracking-select";

type Category = {
  id: string; code: string; name: string; name_my: string | null;
  is_active: boolean; inside: number; total: number; purchase_only?: boolean; cost_account_id?: string | null; identity?: string;
};

/** Reused on the root categories page, each category's own child listing,
 *  and the flat sub-categories list — all show the same shape (a category
 *  with what's inside it); the sub-categories list additionally passes
 *  parentName, since that flat list mixes children of many categories. */
export function CategoryRow({
  category,
  returnTo,
  parentName,
  showInside = true,
  updateAction,
  deleteAction,
  deactivateAction,
  activateAction,
  accounts,
  tracking = false,
}: {
  category: Category;
  /** Show and edit how its products are told apart: top categories, where the shop tracks serial numbers. */
  tracking?: boolean;
  /** Accounts a not-for-sale category may post its purchases to. */
  accounts?: { id: string; code: string; name: string }[];
  returnTo: string;
  /** Shown as its own column when set — the parent category, for a flat list spanning many parents. */
  parentName?: string | null;
  /** Categories two levels deep can never have children — leave this off wherever every row shown is at that depth, since it would only ever read as 0. */
  showInside?: boolean;
  updateAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  deleteAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  deactivateAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  activateAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
}) {
  const t = useTranslations("categories");
  const c = useTranslations("common");
  const f = useTranslations("itemForm");
  const [editing, setEditing] = useState(false);
  const [notForSale, setNotForSale] = useState(!!category.purchase_only);
  const [track, setTrack] = useState(category.identity ?? "NONE");
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    updateAction as never,
    null
  );
  useNotice(state);
  const [, deactFormAction] = useActionState<ActionResult | null, FormData>(
    deactivateAction as never,
    null
  );
  const [, actFormAction] = useActionState<ActionResult | null, FormData>(
    activateAction as never,
    null
  );
  const [delState, delFormAction, delPending] = useActionState<ActionResult | null, FormData>(
    deleteAction as never,
    null
  );
  useNotice(delState, { ok: c("noticeDeleted"), errors: false });


  if (editing) {
    return (
      <tr>
        <td colSpan={(parentName !== undefined ? 5 : 4) + (showInside ? 1 : 0) + (tracking ? 1 : 0)}>
          <form action={formAction} className="form" style={{ padding: "0.5rem 0" }}>
            {state && "error" in state && <div className="alert">{state.error}</div>}
            <input type="hidden" name="id" value={category.id} />
            <input type="hidden" name="return_to" value={returnTo} />
            <span className="page-sub">
              {category.code} — code is fixed here; use Restructure on the category&rsquo;s own page to move or resegment it.
            </span>
            <div className="row" style={{ marginTop: "0.4rem" }}>
              <div className="field">
                <label>{c("name")}</label>
                <input name="name" type="text" defaultValue={category.name} required />
              </div>
              <div className="field">
                <label>{f("nameBurmese")}</label>
                <input name="name_my" type="text" defaultValue={category.name_my ?? ""} />
              </div>
              {tracking && !notForSale && (
                <div className="field">
                  <label htmlFor={`track-${category.id}`}>{t("trackedBy")}</label>
                  <TrackingSelect id={`track-${category.id}`} value={track} onChange={setTrack} />
                  <span className="hint">{t("trackHint")}</span>
                </div>
              )}
            </div>
            <label className="check" style={{ marginTop: "0.4rem" }}>
              <input name="is_active" type="checkbox" defaultChecked={category.is_active} />
              {c("active")}
            </label>
            <label className="check" style={{ marginTop: "0.4rem" }}>
              <input name="purchase_only" type="checkbox" checked={notForSale} onChange={(e) => setNotForSale(e.target.checked)} />
              {t("notForSale")}
            </label>
            <span className="page-sub">{t("notForSaleHint")}</span>
            {notForSale && accounts && (
              <div className="field" style={{ marginTop: "0.4rem", maxWidth: "28rem" }}>
                <label htmlFor={`acct-${category.id}`}>{t("costAccount")}</label>
                <select id={`acct-${category.id}`} name="cost_account_id" defaultValue={category.cost_account_id ?? ""}>
                  <option value="">{t("costAccountInherit")}</option>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
                </select>
                <span className="page-sub">{t("costAccountHint")}</span>
              </div>
            )}
            <div className="actions" style={{ marginTop: "0.5rem" }}>
              <button type="submit" disabled={pending}>{pending ? c("saving") : c("save")}</button>
              <button type="button" className="ghost tiny" onClick={() => setEditing(false)}>{c("cancel")}</button>
            </div>
          </form>
        </td>
      </tr>
    );
  }

  return (
    <tr className="link">
      <td className="code">
        <Link href={`/items/categories/${category.id}`} style={{ color: "var(--link)" }}>
          {category.code}
        </Link>
      </td>
      <td className="wrap">
        <Link href={`/items/categories/${category.id}`}>{category.name}</Link>
        {category.name_my && (
          <div className="subline">{category.name_my}</div>
        )}
        {!category.is_active && <> <span className="pill warn">{t("inactive")}</span></>}
        {category.purchase_only && <> <span className="pill">{t("notForSale")}{(() => { const a = accounts?.find((x) => x.id === category.cost_account_id); return a ? ` · ${a.code} ${a.name}` : ""; })()}</span></>}
      </td>
      {tracking && <td>{category.purchase_only ? <span className="muted">—</span>
        : <span className={`pill${(category.identity ?? "NONE") === "NONE" ? "" : " ok"}`}>{t(`track${category.identity ?? "NONE"}`)}</span>}</td>}
      {parentName !== undefined && (
        <td className="wrap" style={{ color: "var(--muted)" }}>{parentName ?? "—"}</td>
      )}
      {showInside && <td className="r">{category.inside || ""}</td>}
      <td className="r">{category.total || ""}</td>
      <td>
        <span className="actions">
          <Link href={`/items/categories/${category.id}`} className="btn ghost tiny">{c("open")}</Link>
          <button type="button" className="ghost tiny" onClick={() => setEditing(true)}>{c("edit")}</button>
          {category.is_active ? (
            <form action={deactFormAction} style={{ display: "inline" }}>
              <input type="hidden" name="id" value={category.id} />
              <input type="hidden" name="return_to" value={returnTo} />
              <button type="submit" className="warn tiny">{c("deactivate")}</button>
            </form>
          ) : (
            <form action={actFormAction} style={{ display: "inline" }}>
              <input type="hidden" name="id" value={category.id} />
              <input type="hidden" name="return_to" value={returnTo} />
              <button type="submit" className="ghost tiny">{c("reactivate")}</button>
            </form>
          )}
          <ConfirmDelete
            action={delFormAction}
            pending={delPending}
            error={delState && "error" in delState ? delState.error : null}
            title={c("deleteName", { name: category.name })}
            detail={c("cannotUndo")}
          >
            <input type="hidden" name="id" value={category.id} />
            <input type="hidden" name="return_to" value={returnTo} />
          </ConfirmDelete>
        </span>
      </td>
    </tr>
  );
}
