"use client";

import { Fragment, useActionState, useState } from "react";
import type { ActionResult } from "@/lib/actions";
import type { Partner } from "./partner-edit-form";
import { PlacePicker } from "./place-picker";
import { CreditFields } from "./credit-fields";
import { ConfirmDelete } from "./confirm-delete";
import { RowMenu } from "./row-menu";
import { useNotice } from "@/components/toast";
import { money } from "@/lib/format";

/**
 * A customer's details as master data (2026-12-06, owner-approved preview):
 * one card per kind of fact, each with its own Edit. Saving goes through
 * updatePartner, which replaces the whole record, so every card's form carries
 * the other fields unchanged as hidden inputs — editing the phone can never
 * blank the credit limit.
 */

type Opt = { id: string; name: string };
type Key = "who" | "contact" | "where" | "selling" | "credit" | "notes" | "roles";

/** What each card edits; the rest rides along hidden. */
const OWN: Record<Key, string[]> = {
  who: ["name", "name_my", "code", "member_card_id", "company_name"],
  contact: ["phone", "contact_person", "email"],
  where: ["address"],
  selling: ["price_level_id", "category_id", "currency"],
  credit: ["payment_terms_days", "credit_limit"],
  notes: ["notes"],
  roles: ["is_customer", "is_supplier", "is_courier", "is_hundi", "cod_fee_mode", "is_active"],
};

function Carry({ p, skip }: { p: Partner; skip: string[] }) {
  const v: Record<string, string | null | undefined> = {
    code: p.code, name: p.name, name_my: p.name_my, company_name: p.company_name, member_card_id: p.member_card_id,
    contact_person: p.contact_person, email: p.email, notes: p.notes, address: p.address, phone: p.phone,
    payment_terms_days: String(Number(p.payment_terms_days)), credit_limit: p.credit_limit === null ? "" : String(Number(p.credit_limit)),
    lead_time_days: p.lead_time_days === null ? "" : String(p.lead_time_days),
    price_level_id: p.price_level_id, category_id: p.category_id, supplier_category_id: p.supplier_category_id,
    currency: p.currency, cod_fee_mode: p.cod_fee_mode ?? "DEDUCTED",
  };
  const flags: [string, boolean][] = [["is_customer", p.is_customer], ["is_supplier", p.is_supplier], ["is_courier", !!p.is_courier], ["is_hundi", !!p.is_hundi], ["is_active", p.is_active]];
  return (
    <>
      {Object.entries(v).filter(([k]) => !skip.includes(k)).map(([k, x]) => <input key={k} type="hidden" name={k} value={x ?? ""} />)}
      {flags.filter(([k, on]) => on && !skip.includes(k)).map(([k]) => <input key={k} type="hidden" name={k} value="on" />)}
    </>
  );
}

export function CustomerDetails({ partner: p, levels, groups, canEdit, updateAction, hundi = false, mayAtCost = false }: {
  partner: Partner;
  /** Only a manager may put a customer on purchase price (0295). */
  mayAtCost?: boolean;
  /** The shop's Hundi switch; a partner already marked an agent still shows it. */
  hundi?: boolean;
  levels: Opt[];
  groups: Opt[];
  canEdit: boolean;
  updateAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
}) {
  const [editing, setEditing] = useState<Key | null>(null);
  const showHundi = hundi || !!p.is_hundi;
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(updateAction as never, null);
  useNotice(state);
  const terms = Number(p.payment_terms_days);
  const limit = p.credit_limit === null ? null : Number(p.credit_limit);
  const place = [p.township, p.city && p.city !== p.township ? `${p.city} city` : null, p.region].filter(Boolean).join(" · ");

  const Card = (key: Key, title: string, view: React.ReactNode, edit: React.ReactNode, wide?: boolean) => (
    <section className={`cd-sec${editing === key ? " editing" : ""}${wide ? " wide" : ""}`}>
      <div className="cd-sech">
        <h3>{title}</h3>
        {canEdit && editing !== key && <button type="button" className="cd-link" onClick={() => setEditing(key)}>Edit</button>}
      </div>
      {editing !== key ? view : (
        <form action={formAction} className="cd-form">
          <input type="hidden" name="id" value={p.id} />
          <input type="hidden" name="back" value={`/partners/${p.id}`} />
          <Carry p={p} skip={OWN[key]} />
          {edit}
          <div className="cd-fbtn">
            <button type="button" className="pl-ghost ci-btn" onClick={() => setEditing(null)} disabled={pending}>Cancel</button>
            <button type="submit" className="btn" disabled={pending}>{pending ? "Saving…" : "Save"}</button>
          </div>
        </form>
      )}
    </section>
  );
  const dl = (rows: [string, React.ReactNode][]) => (
    <dl className="cd-dlx">{rows.map(([l, v]) => <Fragment key={l}><dt>{l}</dt><dd className={v ? undefined : "nil"}>{v || "—"}</dd></Fragment>)}</dl>
  );
  const input = (label: string, name: string, value: string | null | undefined, extra?: React.InputHTMLAttributes<HTMLInputElement>) => (
    <label className="cd-f"><span>{label}</span><input name={name} defaultValue={value ?? ""} {...extra} /></label>
  );
  const flag = (label: string, name: string, on: boolean, note: string, disabled?: boolean) => (
    <label className="cd-sw"><span><b>{label}</b><small>{note}</small></span>
      <input type="checkbox" role="switch" name={name} defaultChecked={on} disabled={disabled} /><i aria-hidden="true" /></label>
  );

  return (
    <div className="cd-details">
      {Card("who", "Who", dl([["Name", p.name], ["Name in Burmese", p.name_my], ["Code", p.code], ["Member card", p.member_card_id], ["Company", p.company_name]]), <>
        {input("Name", "name", p.name, { required: true })}
        {input("Name in Burmese", "name_my", p.name_my)}
        <div className="cd-two">{input("Code", "code", p.code, { required: true, style: { textTransform: "uppercase" } })}{input("Member card", "member_card_id", p.member_card_id)}</div>
        {input("Company name", "company_name", p.company_name, { placeholder: "If they buy as a company" })}
      </>)}

      {Card("contact", "Contact", dl([["Phone", p.phone], ["Contact person", p.contact_person], ["Email", p.email]]), <>
        <div className="cd-two">{input("Phone", "phone", p.phone, { type: "tel" })}{input("Contact person", "contact_person", p.contact_person)}</div>
        {input("Email", "email", p.email, { type: "email" })}
      </>)}

      {Card("where", "Location", dl([["Township", place], ["Address", p.address]]), <>
        <div className="cd-f"><span>Township</span>
          <PlacePicker label="Township" value={{ code: p.place_code ?? null, label: p.place_code ? place || null : null }} /></div>
        {input("Address", "address", p.address, { placeholder: "Street, building, landmark" })}
      </>)}

      {Card("selling", "Selling", dl([["Price level", p.at_cost ? "Purchase price, no profit" : p.price_level_name ?? "Default price"], ["Group", p.category_name], ["Currency", p.currency || "MMK"]]), <>
        {levels.length > 1 && (
          <label className="cd-f"><span>Price level</span>
            <select name="price_level_id" defaultValue={p.price_level_id ?? levels[0]?.id ?? ""}>
              {levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select></label>
        )}
        {levels.length <= 1 && <input type="hidden" name="price_level_id" value={p.price_level_id ?? ""} />}
        {mayAtCost && p.is_customer && <>
          <input type="hidden" name="at_cost_asked" value="1" />
          {flag("Sell at purchase price", "at_cost", !!p.at_cost, "Every invoice charges what the goods cost you, so profit is 0. For a branch outside this system. Whoever makes the invoice sees the cost.")}
        </>}
        <label className="cd-f"><span>Customer group</span>
          <select name="category_id" defaultValue={p.category_id ?? ""}>
            <option value="">No group</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select></label>
        {input("Currency", "currency", p.currency, { list: "currency-codes", maxLength: 3, placeholder: "MMK", style: { textTransform: "uppercase" } })}
      </>)}

      {Card("credit", "Credit", dl([["Terms", limit === 0 ? "Cash only" : `${terms} days`],
        ["Credit limit", limit === 0 ? "No credit" : limit === null ? "No limit" : money(limit)]]), <>
        <div className="form cd-credit"><CreditFields defaultLimit={p.credit_limit} defaultTerms={terms} limitHint="Leave empty for no limit." /></div>
      </>)}

      {Card("notes", "Notes", <p className="cd-note">{p.notes || <span className="cd-zero">No notes yet.</span>}</p>, <>
        <label className="cd-f"><textarea name="notes" rows={4} defaultValue={p.notes ?? ""} placeholder="How they like to pay, who to ask for…" /></label>
      </>)}

      {Card("roles", "Roles & status", dl([["Customer", p.is_customer ? "Yes" : "No"], ["Supplier", p.is_supplier ? "Yes" : "No"],
        ["Courier", p.is_courier ? "Yes" : "No"], ...(showHundi ? [["Hundi agent", p.is_hundi ? "Yes" : "No"] as [string, string]] : []), ["Active", p.is_active ? "Yes" : "No"]]), <>
        {flag("Customer", "is_customer", p.is_customer, "Buys from you")}
        {flag("Supplier", "is_supplier", p.is_supplier, "You buy from them")}
        {flag("Courier", "is_courier", !!p.is_courier, "Delivers and collects cash on delivery")}
        {p.is_courier && (
          <label className="cd-f"><span>Delivery fee</span>
            <select name="cod_fee_mode" defaultValue={p.cod_fee_mode ?? "DEDUCTED"}>
              <option value="DEDUCTED">Taken from the cash they collect</option>
              <option value="BILLED">Billed separately</option>
            </select></label>
        )}
        {!p.is_courier && <input type="hidden" name="cod_fee_mode" value={p.cod_fee_mode ?? "DEDUCTED"} />}
        {showHundi && flag("Hundi agent", "is_hundi", !!p.is_hundi, "Holds kyat for you and pays your suppliers")}
        {flag("Active", "is_active", p.is_active, "Off hides them from search and the till; history is kept")}
      </>)}
    </div>
  );
}

/** The ⋯ on a customer's page: what is rarely done and cannot be undone. */
export function CustomerMenu({ partner, deleteAction }: { partner: Partner; deleteAction: (prev: unknown, fd: FormData) => Promise<ActionResult> }) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(deleteAction as never, null);
  return (
    <RowMenu label={`More for ${partner.name}`}>
      <ConfirmDelete action={formAction} pending={pending} error={state && "error" in state ? state.error : null}
        title={`Delete ${partner.name}?`} detail="This cannot be undone. A customer with documents cannot be deleted; switch Active off instead." className="danger">
        <input type="hidden" name="id" value={partner.id} />
        <input type="hidden" name="role" value="customer" />
      </ConfirmDelete>
    </RowMenu>
  );
}
