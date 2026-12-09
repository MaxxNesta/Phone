"use client";

import Link from "next/link";
import { useActionState } from "react";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { ConfirmDelete } from "./confirm-delete";
import { deleteItemDraft } from "@/lib/item-draft-actions";
import { dateTime } from "@/lib/format";
import type { ActionResult } from "@/lib/actions";
import type { ItemDraftRow } from "@/lib/item-drafts";

/** How many unfinished products show before the rest fold away. */
const SHOWN = 3;

/**
 * Products someone started and did not finish (item_draft, 0263), above the
 * catalogue: carry on, or throw away. None of them is a product yet, so
 * nothing in stock, prices or sales sees them.
 */
export function ItemDrafts({ rows }: { rows: ItemDraftRow[] }) {
  const t = useTranslations("products");
  if (rows.length === 0) return null;
  const first = rows.slice(0, SHOWN), rest = rows.slice(SHOWN);
  return (
    <section className="pc pc-drafts" aria-labelledby="pc-drafts-h">
      <div className="pc-drafts-h">
        <h2 id="pc-drafts-h"><span className="pc-drafts-dot" aria-hidden="true" />{t("draftsTitle", { n: rows.length })}</h2>
        <span className="pc-drafts-sub">{t("draftsSub")}</span>
      </div>
      <ul className="pc-drafts-list">
        {first.map((r) => <DraftRow key={r.id} row={r} />)}
      </ul>
      {rest.length > 0 && (
        <details className="pc-drafts-more">
          <summary>{t("draftsMore", { n: rest.length })}</summary>
          <ul className="pc-drafts-list">
            {rest.map((r) => <DraftRow key={r.id} row={r} />)}
          </ul>
        </details>
      )}
    </section>
  );
}

function DraftRow({ row }: { row: ItemDraftRow }) {
  const t = useTranslations("products");
  const [state, action, pending] = useActionState<ActionResult | null, FormData>(deleteItemDraft as never, null);
  const name = row.name.trim() || t("draftsUntitled");
  return (
    <li className="pc-draft">
      <span className="pc-draft-main">
        <b>{name}</b>
        <small>{[row.category, row.by, dateTime(row.updated_at)].filter(Boolean).join(" · ")}</small>
      </span>
      <span className="pc-draft-acts">
        <Link className="pl-ghost ci-btn" href={`/items/new?draft=${row.id}`}>{t("draftsContinue")}</Link>
        <ConfirmDelete action={action} pending={pending} error={state && "error" in state ? state.error : null}
          title={t("draftsDeleteTitle", { name })} detail={t("draftsDeleteDetail")}
          label={<Trash2 size={15} aria-hidden="true" />} ariaLabel={t("draftsDeleteAria", { name })}
          confirmLabel={t("draftsDelete")} className="pc-draft-del">
          <input type="hidden" name="id" value={row.id} />
        </ConfirmDelete>
      </span>
    </li>
  );
}
