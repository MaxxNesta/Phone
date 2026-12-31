"use client";

import { useActionState, useState } from "react";
import { useTranslations } from "next-intl";
import type { ActionResult } from "@/lib/actions";
import type { Place } from "@/lib/give-out-why";
import { useNotice } from "./toast";

/** Which branches take phones in, and the shop each one's parts come from. */
export function RepairPlaces({ places, at, action }: { places: Place[]; at: Record<string, string | null>; action: (prev: ActionResult | null, fd: FormData) => Promise<ActionResult> }) {
  const t = useTranslations("repairs");
  const [state, save, busy] = useActionState(action, null);
  useNotice(state, { ok: t("placesSaved") });
  const [on, setOn] = useState<Record<string, string>>(Object.fromEntries(Object.entries(at).map(([b, from]) => [b, from ?? ""])));
  const branches = [...new Map(places.map((p) => [p.branchId, p.branch]))];
  const shops = new Map(branches);
  return (
    <form action={save} className="card rp-places">
      <div className="card-body">
        <strong>{t("placesTitle")}</strong>
        <div className="subline">{t("placesNote")}</div>
        <ul>
          {branches.map(([id, name]) => (
            <li key={id}>
              <label><input type="checkbox" name="at" value={id} checked={id in on} onChange={(e) => setOn(({ [id]: _, ...rest }) => (e.target.checked ? { ...rest, [id]: "" } : rest))} /> {name}</label>
              {id in on && <label className="rp-from">{t("partsFrom")}
                <select name={`from:${id}`} value={on[id]} onChange={(e) => setOn({ ...on, [id]: e.target.value })}>
                  <option value="">{t("ownShelf")}</option>
                  {places.filter((p) => p.branchId !== id).map((p) => <option key={p.id} value={p.id}>{shops.get(p.branchId) === p.name ? p.name : `${shops.get(p.branchId)} · ${p.name}`}</option>)}
                </select></label>}
            </li>
          ))}
        </ul>
        <button type="submit" disabled={busy}>{busy ? t("saving") : t("save")}</button>
      </div>
    </form>
  );
}
