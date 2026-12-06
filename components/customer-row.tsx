"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import type { ActionResult } from "@/lib/actions";
import { ConfirmDelete } from "./confirm-delete";
import { RowMenu } from "./row-menu";
import type { Partner } from "./partner-edit-form";
import { creditState, useCustomerPanel } from "./customer-panel";
import { useNotice } from "@/components/toast";
import { PaySticks, payLine } from "./pay-rhythm";
import { hueFor, initials } from "@/lib/initials";
import type { PayHabit } from "@/lib/pay-rhythm";

const money = (v: string | number | null | undefined) =>
  Number(v ?? 0).toLocaleString("en-US", { maximumFractionDigits: 0 });

/**
 * One customer on the Customers list, compact: who they are in one cell,
 * where in another, and money in two. Clicking anywhere that is not a control
 * opens the customer panel.
 */
export function CustomerRow({ partner, habit, last, deactivateAction, activateAction, deleteAction }: {
  partner: Partner;
  /** How they pay (lib/pay-rhythm.ts); undefined when no credit invoice is settled yet. */
  habit?: PayHabit;
  /** When they last bought, or null. */
  last: string | null;
  deactivateAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  activateAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  deleteAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
}) {
  const t = useTranslations("partners");
  const cp = useTranslations("customerPanel");
  const c = useTranslations("common");
  const { selected, open } = useCustomerPanel();
  const [, deactFormAction] = useActionState<ActionResult | null, FormData>(deactivateAction as never, null);
  const [, actFormAction] = useActionState<ActionResult | null, FormData>(activateAction as never, null);
  const [delState, delFormAction, delPending] = useActionState<ActionResult | null, FormData>(deleteAction as never, null);
  useNotice(delState, { ok: c("noticeDeleted"), errors: false });
  const cs = creditState(partner);
  const dash = <span className="muted">—</span>;
  const terms = Number(partner.payment_terms_days) === 0 ? t("noCreditAllowed") : t("days", { n: partner.payment_terms_days });
  const allowed = cs.kind !== "NONE";

  return (
    <tr
      className={`crow${selected === partner.id ? " is-selected" : ""}`}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("a, button, input, select, form, .rowmenu, [role=menu]")) return;
        open(partner.id);
      }}
    >
      <td className="crow-who" title={[partner.code, partner.name, partner.name_my].filter(Boolean).join(" · ")}>
        <div className="crow-tile">
          <span className="pl-av" style={{ background: hueFor(partner.id) }} aria-hidden="true">{initials(partner.name)}</span>
          <div>
            <button type="button" className="crow-code" onClick={() => open(partner.id)}>{partner.code}</button>
            <div className="crow-name">{partner.name}</div>
            <div className="subline">
              {partner.category_name ?? cp("uncategorised")} · {partner.price_level_name ?? t("default")}
            </div>
          </div>
        </div>
      </td>
      <td className="crow-txt" title={[partner.township, partner.region].filter(Boolean).join(", ") || undefined}>
        <div className="clamp1">{partner.township ?? "—"}</div>
        <div className="subline clamp1">{partner.region ?? "—"}</div>
      </td>
      <td className="crow-pay">
        <PaySticks habit={habit} terms={Number(partner.payment_terms_days)} />
        {payLine(habit) && <div className="subline">{payLine(habit)}</div>}
      </td>
      <td className="r">
        {Number(partner.outstanding) > 0.005
          ? <div className={cs.kind === "OVER" || (cs.kind === "LIMIT" && cs.pct >= 80) ? "crow-hot" : "crow-owes"}>{money(partner.outstanding)}</div>
          : dash}
        <div className="subline">
          {cs.kind === "UNLIMITED" ? (allowed ? terms : "")
            : cs.kind === "NONE" ? cp("noCredit")
            : cs.kind === "OVER" ? <span className="pill overdue">{cp("overBy", { amount: money(-cs.left) })}</span>
            : `of ${money(cs.limit)}`}
        </div>
      </td>
      <td className="crow-txt">{last ? <span>{last}</span> : dash}</td>
      <td>{partner.is_active ? <span className="pill ok">{t("activeLower")}</span> : <span className="pill warn">{t("inactiveLower")}</span>}</td>
      <td className="r">
        <RowMenu label={c("actionsFor", { name: partner.name })}>
          <button type="button" onClick={() => open(partner.id)}>{cp("open")}</button>
          {partner.is_active ? (
            <form action={deactFormAction}>
              <input type="hidden" name="id" value={partner.id} />
              <button type="submit" className="warn">{c("deactivate")}</button>
            </form>
          ) : (
            <form action={actFormAction}>
              <input type="hidden" name="id" value={partner.id} />
              <button type="submit">{c("reactivate")}</button>
            </form>
          )}
          <div className="rowmenu-sep" />
          <ConfirmDelete
            action={delFormAction}
            pending={delPending}
            error={delState && "error" in delState ? delState.error : null}
            title={c("deleteName", { name: partner.name })}
            detail={c("cannotUndo")}
            className="danger"
          >
            <input type="hidden" name="id" value={partner.id} />
          </ConfirmDelete>
        </RowMenu>
      </td>
    </tr>
  );
}
