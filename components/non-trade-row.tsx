"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import type { ActionResult } from "@/lib/actions";
import { ConfirmDelete } from "./confirm-delete";
import { RowMenu } from "./row-menu";
import type { Partner } from "./partner-edit-form";
import { useNotice } from "@/components/toast";

type Act = (prev: unknown, fd: FormData) => Promise<ActionResult>;
const money = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 0 });
const COLUMNS = 7;

/**
 * One person or company outside buying and selling (0290): who they are and
 * what stands between us. Nothing of sales, purchases or credit here; their
 * documents are in Accounting > Other receivables or Other payables.
 */
export function NonTradeRow({ partner, balance, canManage, updateAction, deactivateAction, activateAction, deleteAction }: {
  partner: Partner; /** Above zero they owe the shop; below, the shop owes them. */ balance: number; canManage: boolean;
  updateAction: Act; deactivateAction: Act; activateAction: Act; deleteAction: Act;
}) {
  const t = useTranslations("partners");
  const c = useTranslations("common");
  const f = useTranslations("itemForm");
  const [editing, setEditing] = useState(false);
  const [state, save, saving] = useActionState<ActionResult | null, FormData>(updateAction as never, null);
  const [, deactivate] = useActionState<ActionResult | null, FormData>(deactivateAction as never, null);
  const [, activate] = useActionState<ActionResult | null, FormData>(activateAction as never, null);
  const [delState, del, deleting] = useActionState<ActionResult | null, FormData>(deleteAction as never, null);
  useNotice(state);
  useNotice(delState, { ok: c("noticeDeleted"), errors: false });

  const ids = <><input type="hidden" name="id" value={partner.id} /><input type="hidden" name="role" value="non-trade" /></>;
  if (editing) {
    return (
      <tr>
        <td colSpan={COLUMNS}>
          <form action={save} className="form" style={{ padding: "0.5rem 0" }}>
            {state && "error" in state && <div className="alert">{state.error}</div>}
            {ids}
            <input type="hidden" name="is_non_trade" value="on" />
            {/* Not asked here, kept as they are. */}
            <input type="hidden" name="company_name" value={partner.company_name ?? ""} />
            <input type="hidden" name="contact_person" value={partner.contact_person ?? ""} />
            <input type="hidden" name="email" value={partner.email ?? ""} />
            <div className="row">
              <div className="field"><label htmlFor={`c-${partner.id}`}>{c("code")}</label>
                <input id={`c-${partner.id}`} name="code" defaultValue={partner.code} required /></div>
              <div className="field"><label htmlFor={`n-${partner.id}`}>{c("name")}</label>
                <input id={`n-${partner.id}`} name="name" defaultValue={partner.name} required /></div>
              <div className="field"><label htmlFor={`m-${partner.id}`}>{f("nameBurmese")}</label>
                <input id={`m-${partner.id}`} name="name_my" defaultValue={partner.name_my ?? ""} /></div>
              <div className="field"><label htmlFor={`p-${partner.id}`}>{t("phone")}</label>
                <input id={`p-${partner.id}`} name="phone" defaultValue={partner.phone ?? ""} /></div>
              <div className="field"><label htmlFor={`a-${partner.id}`}>{t("address")}</label>
                <input id={`a-${partner.id}`} name="address" defaultValue={partner.address ?? ""} /></div>
              <div className="field"><label htmlFor={`o-${partner.id}`}>{t("notes")}</label>
                <input id={`o-${partner.id}`} name="notes" defaultValue={partner.notes ?? ""} /></div>
            </div>
            <label className="check"><input name="is_active" type="checkbox" defaultChecked={partner.is_active} /> {c("active")}</label>
            <div className="actions" style={{ marginTop: "0.5rem" }}>
              <button type="submit" disabled={saving}>{saving ? c("saving") : c("save")}</button>
              <button type="button" className="ghost tiny" onClick={() => setEditing(false)}>{c("cancel")}</button>
            </div>
          </form>
        </td>
      </tr>
    );
  }

  const ledger = `/${balance < 0 ? "payables" : "receivables"}/other?partner=${partner.id}`;
  const none = <span className="muted">—</span>;
  return (
    <tr>
      <td className="code">{partner.code}</td>
      <td className="wrap">
        <Link href={ledger}>{partner.name}</Link>
        {partner.name_my && <div className="subline">{partner.name_my}</div>}
      </td>
      <td>{partner.phone ?? none}</td>
      <td className="r">{balance > 0.005 ? money(balance) : none}</td>
      <td className="r">{balance < -0.005 ? money(-balance) : none}</td>
      <td>{partner.is_active ? <span className="pill ok">{t("activeLower")}</span> : <span className="pill warn">{t("inactiveLower")}</span>}</td>
      <td className="r">
        {canManage && (
          <RowMenu label={c("actionsFor", { name: partner.name })}>
            <button type="button" onClick={() => setEditing(true)}>{c("edit")}</button>
            <form action={partner.is_active ? deactivate : activate}>
              {ids}
              <button type="submit" className={partner.is_active ? "warn" : undefined}>{partner.is_active ? c("deactivate") : c("reactivate")}</button>
            </form>
            <div className="rowmenu-sep" />
            <ConfirmDelete action={del} pending={deleting} error={delState && "error" in delState ? delState.error : null}
              title={c("deleteName", { name: partner.name })} detail={c("cannotUndo")} className="danger">
              {ids}
            </ConfirmDelete>
          </RowMenu>
        )}
      </td>
    </tr>
  );
}
