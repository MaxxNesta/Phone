"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { Building2, Warehouse, ShieldAlert, Plus, MapPin, Phone, Tag } from "lucide-react";
import type { ActionResult } from "@/lib/actions";
import { useTranslations } from "next-intl";
import { useNotice } from "@/components/toast";
import { ConfirmDelete } from "./confirm-delete";
import { RowMenu } from "./row-menu";
import { AddLocationForm } from "./location-form";

export type TreeLocation = {
  id: string; code: string; name: string; name_my: string | null;
  parent_id: string | null; is_stock_location: boolean; is_active: boolean; is_quarantine?: boolean;
  /** A branch's, printed on its receipts. */
  address?: string | null; phone?: string | null;
  /** A branch with selling prices of its own (0306); they are set in Price levels. */
  own_prices?: boolean;
};
type Act = (prev: unknown, fd: FormData) => Promise<ActionResult>;
type Actions = { create: Act; update: Act; remove: Act; deactivate: Act; activate: Act };
type Kind = "branch" | "warehouse" | "quarantine";

const byCode = (a: TreeLocation, b: TreeLocation) => a.code.localeCompare(b.code);

/**
 * Branches and their warehouses as a connected tree (2026-12-10, owner's
 * reference): one panel per branch with a raised tab, the branch card on top
 * and its warehouses hanging from it by drawn links, each warehouse's
 * quarantine bin one level further. Actions sit behind each card's dot menu.
 */
export function LocationTree({ locations, actions }: { locations: TreeLocation[]; actions: Actions }) {
  const l = useTranslations("locations");
  const kids = new Map<string, TreeLocation[]>();
  for (const x of locations) if (x.parent_id) kids.set(x.parent_id, [...(kids.get(x.parent_id) ?? []), x]);
  for (const list of kids.values()) list.sort(byCode);
  const ids = new Set(locations.map((x) => x.id));
  const branches = locations.filter((x) => !x.parent_id && !x.is_stock_location).sort(byCode);
  // A warehouse not under any branch (or whose branch is gone) still shows, in its own panel.
  const loose = locations.filter((x) => x.is_stock_location && (!x.parent_id || !ids.has(x.parent_id))).sort(byCode);
  const offices = locations.filter((x) => !x.is_stock_location).map((x) => ({ ...x, depth: 0 }));

  if (locations.length === 0) return <div className="empty">{l("none")}</div>;

  return (
    <div className="lt-lanes">
      {branches.map((b) => (
        <Lane key={b.id} root={b} kids={kids} offices={offices} actions={actions}
          tab={<><code>{b.code}</code><b>{l("branch")}</b><small>{l("warehousesN", { n: (kids.get(b.id) ?? []).filter((w) => !w.is_quarantine).length })}</small></>} />
      ))}
      {loose.length > 0 && (
        <section className="lt-lane">
          <div className="lt-tab"><b>{l("noBranch")}</b></div>
          <div className="lt-kids lt-top">
            {loose.map((w) => <Branchlet key={w.id} loc={w} kids={kids} offices={offices} actions={actions} />)}
          </div>
        </section>
      )}
    </div>
  );
}

function Lane({ root, kids, offices, actions, tab }: {
  root: TreeLocation; kids: Map<string, TreeLocation[]>; offices: (TreeLocation & { depth: number })[]; actions: Actions; tab: React.ReactNode;
}) {
  const l = useTranslations("locations");
  const [adding, setAdding] = useState(false);
  const whs = (kids.get(root.id) ?? []).filter((w) => !w.is_quarantine);
  return (
    <section className={`lt-lane${root.is_active ? "" : " off"}`}>
      <div className="lt-tab">{tab}</div>
      <NodeCard loc={root} kind="branch" offices={offices} actions={actions} />
      <div className="lt-kids">
        {whs.map((w) => <Branchlet key={w.id} loc={w} kids={kids} offices={offices} actions={actions} />)}
        <div className="lt-kid lt-add">
          {adding ? (
            <div className="lt-addform">
              <AddLocationForm action={actions.create} locations={offices} initialKind="warehouse" initialParent={root.id} defaultOpen
                onCancel={() => setAdding(false)} />
            </div>
          ) : (
            <button type="button" className="lt-ghost" onClick={() => setAdding(true)}>
              <Plus size={15} aria-hidden="true" /> {l("addWarehouse")}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

/** A warehouse and, hanging from it, its quarantine bin (and any other place inside it). */
function Branchlet({ loc, kids, offices, actions }: {
  loc: TreeLocation; kids: Map<string, TreeLocation[]>; offices: (TreeLocation & { depth: number })[]; actions: Actions;
}) {
  const inner = kids.get(loc.id) ?? [];
  return (
    <div className="lt-kid">
      <NodeCard loc={loc} kind={loc.is_quarantine ? "quarantine" : "warehouse"} offices={offices} actions={actions} />
      {inner.length > 0 && (
        <div className="lt-kids">
          {inner.map((q) => <Branchlet key={q.id} loc={q} kids={kids} offices={offices} actions={actions} />)}
        </div>
      )}
    </div>
  );
}

function NodeCard({ loc, kind, offices, actions }: {
  loc: TreeLocation; kind: Kind; offices: (TreeLocation & { depth: number })[]; actions: Actions;
}) {
  const c = useTranslations("common");
  const l = useTranslations("locations");
  const pt = useTranslations("partners");
  const [editing, setEditing] = useState(false);
  const [, deact] = useActionState<ActionResult | null, FormData>(actions.deactivate as never, null);
  const [, act] = useActionState<ActionResult | null, FormData>(actions.activate as never, null);
  const [delState, del, delPending] = useActionState<ActionResult | null, FormData>(actions.remove as never, null);
  useNotice(delState, { ok: c("noticeDeleted"), errors: false });
  const Icon = kind === "branch" ? Building2 : kind === "warehouse" ? Warehouse : ShieldAlert;

  return (
    <>
      <div className={`lt-node ${kind}${loc.is_active ? "" : " off"}`} title={kind === "quarantine" ? l("quarantineHint") : undefined}>
        <span className="lt-ico"><Icon size={kind === "branch" ? 18 : 16} aria-hidden="true" /></span>
        <span className="lt-txt">
          <b>{loc.name}</b>
          <small><code>{loc.code}</code>{loc.name_my ? ` · ${loc.name_my}` : ""}</small>
          {kind === "branch" && (loc.address || loc.phone || loc.own_prices) && (
            <small className="lt-meta">
              {loc.address && <span><MapPin size={12} aria-hidden="true" /> {loc.address}</span>}
              {loc.phone && <span><Phone size={12} aria-hidden="true" /> {loc.phone}</span>}
              {loc.own_prices && <Link href={`/items/prices?branch=${loc.id}`}><Tag size={12} aria-hidden="true" /> {l("ownPrices")}</Link>}
            </small>
          )}
        </span>
        <span className="lt-end">
          {kind === "warehouse" && <span className="lt-tag">{l("warehouseLower")}</span>}
          {kind === "quarantine" && <span className="lt-tag warn">{l("quarantineLower")}</span>}
          {!loc.is_active && <span className="lt-tag off">{pt("inactiveLower")}</span>}
          <RowMenu label={c("actionsFor", { name: loc.name })}>
            <button type="button" onClick={() => setEditing(true)}>{c("edit")}</button>
            <form action={loc.is_active ? deact : act}>
              <input type="hidden" name="id" value={loc.id} />
              <button type="submit">{loc.is_active ? c("deactivate") : c("reactivate")}</button>
            </form>
            <ConfirmDelete action={del} pending={delPending} error={delState && "error" in delState ? delState.error : null}
              className="danger" title={c("deleteName", { name: loc.name })} detail={c("cannotUndo")}>
              <input type="hidden" name="id" value={loc.id} />
            </ConfirmDelete>
          </RowMenu>
        </span>
      </div>
      {editing && <EditPanel loc={loc} offices={offices} update={actions.update} onClose={() => setEditing(false)} />}
    </>
  );
}

function EditPanel({ loc, offices, update, onClose }: {
  loc: TreeLocation; offices: (TreeLocation & { depth: number })[]; update: Act; onClose: () => void;
}) {
  const c = useTranslations("common");
  const f = useTranslations("itemForm");
  const pt = useTranslations("partners");
  const l = useTranslations("locations");
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(update as never, null);
  useNotice(state);
  const [kind, setKind] = useState<"office" | "warehouse">(loc.is_stock_location ? "warehouse" : "office");
  const [parentId, setParentId] = useState(loc.parent_id ?? "");
  const others = offices.filter((o) => o.id !== loc.id);
  return (
    <form action={formAction} className="form lt-edit">
      {state && "error" in state && <div className="alert">{state.error}</div>}
      <input type="hidden" name="id" value={loc.id} />
      <input type="hidden" name="is_stock_location" value={kind === "warehouse" ? "on" : ""} />
      <input type="hidden" name="parent_id" value={kind === "warehouse" ? parentId : ""} />
      <div className="field">
        <label>{l("whatIs")}</label>
        <div className="row" style={{ gap: "1.5rem" }}>
          <label className="check"><input type="radio" checked={kind === "warehouse"} onChange={() => setKind("warehouse")} />{l("warehouse")}</label>
          <label className="check"><input type="radio" checked={kind === "office"} onChange={() => setKind("office")} />{l("branch")}</label>
        </div>
      </div>
      <div className="row">
        <div className="field"><label>{c("code")}</label><input name="code" type="text" defaultValue={loc.code} required /></div>
        <div className="field"><label>{c("name")}</label><input name="name" type="text" defaultValue={loc.name} required /></div>
        <div className="field"><label>{f("nameBurmese")}</label><input name="name_my" type="text" defaultValue={loc.name_my ?? ""} /></div>
        {kind === "office" ? (
          <>
            <div className="field"><label>{l("address")} <span className="opt">{l("printedOnReceipts")}</span></label>
              <input name="address" type="text" maxLength={300} defaultValue={loc.address ?? ""} /></div>
            <div className="field"><label>{pt("phone")}</label><input name="phone" type="tel" maxLength={60} defaultValue={loc.phone ?? ""} /></div>
            <p className="hint">{l("pricesAt")} <Link href={`/items/prices?branch=${loc.id}`}>{l("pricesLink")}</Link></p>
          </>
        ) : (
          <div className="field"><label>{l("branch")}</label>
            <select value={parentId} onChange={(e) => setParentId(e.target.value)}>
              <option value="">{l("standsAlone")}</option>
              {others.map((o) => <option key={o.id} value={o.id}>{o.code} · {o.name}</option>)}
            </select>
          </div>
        )}
      </div>
      <label className="check"><input name="is_active" type="checkbox" defaultChecked={loc.is_active} />{c("active")}</label>
      <div className="actions">
        <button type="submit" disabled={pending}>{pending ? c("saving") : c("save")}</button>
        <button type="button" className="ghost tiny" onClick={onClose}>{c("cancel")}</button>
      </div>
    </form>
  );
}
