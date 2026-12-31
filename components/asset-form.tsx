"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Lock, Link2 } from "lucide-react";
import type { ActionResult } from "@/lib/actions";
import { useNotice } from "@/components/toast";
import { MoneyInput } from "./money-input";

export type AssetFormValue = {
  id?: string; code: string; name: string; category_id: string; branch_id: string;
  site: string; serial_no: string; notes: string;
  acquisition_date: string; in_service_date: string;
  acquisition_cost: string; residual_value: string; useful_life_months: string; start_convention: string;
  /** How many the record stands for; the cost is the group's. */
  quantity: string;
  /** "YYYY-MM": an explicit first month, or "" for the first-month rule. */
  depreciation_start: string;
  /** Depreciation before MTK and the month it runs to ("YYYY-MM"); both or neither. */
  opening_accumulated: string; opening_through: string;
  /** "" = posts at the assigned branch. */
  posting_branch_id: string;
  status: string;
};

const CONVENTION: Record<string, string> = {
  "": "Company default", NEXT_MONTH: "Month after in service", SAME_MONTH: "Month it goes into service", DAILY: "By days in the first month",
};

/**
 * One asset's master record. A draft is free to change; once depreciation is
 * on the ledger the figures it was worked out from are shown locked, with the
 * way each one is changed instead.
 */
/** The purchase an asset is being registered from (Bought, not registered yet). */
export type FromPurchase = { lineId: string; docNo: string | null; docId: string | null; date: string; partner: string | null;
  what: string | null; qty: number | null; account: string; remaining: string };

export function AssetForm({ action, value, categories, branches, pinned, companyConvention, companyName, heading = true, fromPurchase }: {
  /** The legal entity that owns it. */
  companyName: string;
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  value: AssetFormValue;
  /** Subcategories, each under its chart heading (the category): Machinery › Generator & Solar. */
  categories: { id: string; name: string; heading: string; asset_class: string; default_life_months: number | null; accounts: string }[];
  branches: { id: string; name: string }[];
  /** Posted depreciation exists: cost, dates, life, residual, category and branch are locked. */
  pinned: boolean;
  companyConvention: string;
  /** Off where the page above already has its own title (the empty Asset Register). */
  heading?: boolean;
  fromPurchase?: FromPurchase | null;
}) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action as never, null);
  useNotice(state);
  // Most assets go into use the day they are bought (owner, 2026-12-11): a new
  // one starts in service on its acquired date, and the two move together until
  // the in-service date is set apart on purpose.
  const [v, setV] = useState(!value.id && !value.in_service_date ? { ...value, in_service_date: value.acquisition_date } : value);
  const set = (k: keyof AssetFormValue) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const val = e.target.value;
    setV((p) => k === "acquisition_date" && (!p.in_service_date || p.in_service_date === p.acquisition_date)
      ? { ...p, acquisition_date: val, in_service_date: val }
      : { ...p, [k]: val });
  };
  // Cost is the group's total; "each" is only a typing aid (owner, 2026-12-11):
  // type quantity, each or total and the other follows.
  const num = (x: string) => Number(x.replace(/,/g, ""));
  const fmt = (n: number) => (Number.isFinite(n) ? String(Math.round(n * 10000) / 10000) : "");
  const [each, setEach] = useState(() => num(value.quantity) > 0 && value.acquisition_cost
    ? fmt(num(value.acquisition_cost) / num(value.quantity)) : "");
  // Whichever of each or total was typed last holds when the quantity changes.
  const [lead, setLead] = useState<"each" | "total">("total");
  const onQty = (e: React.ChangeEvent<HTMLInputElement>) => {
    const q = e.target.value;
    const n = num(q);
    if (!pinned && lead === "each" && each && n > 0) setV((p) => ({ ...p, quantity: q, acquisition_cost: fmt(n * num(each)) }));
    else {
      setV((p) => ({ ...p, quantity: q }));
      if (n > 0 && v.acquisition_cost) setEach(fmt(num(v.acquisition_cost) / n));
    }
  };
  const onEach = (e: React.ChangeEvent<HTMLInputElement>) => {
    const x = e.target.value;
    setEach(x); setLead("each");
    setV((p) => ({ ...p, acquisition_cost: x && num(p.quantity) > 0 ? fmt(num(p.quantity) * num(x)) : p.acquisition_cost }));
  };
  const onTotal = (e: React.ChangeEvent<HTMLInputElement>) => {
    const t = e.target.value;
    setV((p) => ({ ...p, acquisition_cost: t })); setLead("total");
    setEach(t && num(v.quantity) > 0 ? fmt(num(t) / num(v.quantity)) : "");
  };
  const cat = categories.find((c) => c.id === v.category_id);
  const headings = [...new Set(categories.map((c) => c.heading))];
  const [group, setGroup] = useState(cat?.heading ?? (headings.length === 1 ? headings[0] : ""));
  const months = Number(v.useful_life_months);
  // The hand-set figures stay out of the way unless the old books need them (owner 2026-12-19).
  const [custom, setCustom] = useState(Boolean(value.depreciation_start || value.opening_accumulated || value.opening_through));
  const monthly = months > 0 ? (num(v.acquisition_cost || "0") - num(v.residual_value || "0")) / months : 0;
  const rule = v.start_convention || companyConvention;
  const firstMonth = (() => {
    const d = v.in_service_date ? new Date(`${v.in_service_date}T00:00:00`) : null;
    if (!d || Number.isNaN(d.getTime())) return null;
    if (rule === "NEXT_MONTH") d.setMonth(d.getMonth() + 1);
    return d.toLocaleString("en-GB", { month: "long", year: "numeric" });
  })();
  const isDraft = !value.id || value.status === "DRAFT";
  const lock = pinned ? { disabled: true, title: "Locked: depreciation for this asset is on the ledger" } : {};

  return (
    <form action={formAction} className="ie-form">
      {value.id && <input type="hidden" name="id" value={value.id} />}
      {fromPurchase && <input type="hidden" name="from_line" value={fromPurchase.lineId} />}
      {/* A disabled field is not sent; the pinned values go as they are. */}
      {pinned && (["category_id", "branch_id", "acquisition_date", "in_service_date", "acquisition_cost",
                   "residual_value", "useful_life_months", "start_convention", "posting_branch_id",
                   "depreciation_start", "opening_accumulated", "opening_through"] as const)
        .map((k) => <input key={k} type="hidden" name={k} value={v[k]} />)}

      {heading && <header className="ie-title">
        <h1>{value.id ? "Edit asset" : "Add asset"}</h1>
        <p>{value.id ? `${value.code} · ${value.name}` : "A fixed asset of the shop: equipment, furniture, a vehicle, software."}</p>
      </header>}
      {state && "error" in state && <div className="alert" role="alert">{state.error}</div>}
      {fromPurchase && (
        <div className="fa-from" role="note">
          <Link2 size={18} aria-hidden="true" />
          <div>
            <strong>From purchase {fromPurchase.docId
              ? <Link href={`/documents/${fromPurchase.docId}`}>{fromPurchase.docNo}</Link> : fromPurchase.docNo ?? "journal"}</strong>
            {[fromPurchase.partner, fromPurchase.date, fromPurchase.what && `${fromPurchase.what}${fromPurchase.qty && fromPurchase.qty > 1 ? ` × ${fromPurchase.qty}` : ""}`]
              .filter(Boolean).map((x) => ` · ${x}`).join("")}
            {" · "}<strong>{Number(fromPurchase.remaining).toLocaleString("en-US")} MMK</strong> on {fromPurchase.account}
            <span>Saving links this asset to that purchase: nothing to reconcile afterwards.</span>
          </div>
          <Link href="/fixed-assets#bought">Choose another</Link>
        </div>
      )}
      {pinned && (
        <p className="fa-pinned"><Lock size={14} aria-hidden="true" /> Depreciation for this asset is on the ledger. Cost, dates, useful life,
          residual value, category and branch are locked; change them by a change of estimate, a transfer or a correction.</p>
      )}

      <div className="ie-main fa-form">
        <section className="ie-card">
          <h3>Asset</h3>
          <div className="ie-grid3">
            <label className="ie-field"><span>Name</span>
              <input name="name" value={v.name} onChange={set("name")} maxLength={200} required autoFocus={!value.id} /></label>
            <label className="ie-field"><span>Asset code</span>
              <input name="code" value={v.code} onChange={set("code")} className="mono" style={{ textTransform: "uppercase" }} required /></label>
            <label className="ie-field"><span>Serial number</span>
              <input name="serial_no" value={v.serial_no} onChange={set("serial_no")} /></label>
          </div>
          <div className="ie-grid3" style={{ marginTop: "var(--s2)" }}>
            <label className="ie-field"><span>Category</span>
              <select value={group} onChange={(e) => {
                setGroup(e.target.value);
                // A subcategory belongs to one category: changing the category clears it unless it still fits.
                if (cat && cat.heading !== e.target.value) setV({ ...v, category_id: "" });
              }} required {...lock}>
                <option value="" data-hint>Choose…</option>
                {headings.map((h) => <option key={h} value={h}>{h}</option>)}
              </select></label>
            <label className="ie-field"><span>Subcategory</span>
              <select name="category_id" value={v.category_id} onChange={(e) => {
                const c = categories.find((x) => x.id === e.target.value);
                setV({ ...v, category_id: e.target.value,
                       useful_life_months: v.useful_life_months || (c?.default_life_months ? String(c.default_life_months) : "") });
              }} required disabled={!group || pinned} title={lock.title}>
                <option value="" data-hint>{group ? "Choose…" : "Choose a category first"}</option>
                {categories.filter((c) => c.heading === group).map((c) => <option key={c.id} value={c.id}>{c.name}{c.asset_class === "INTANGIBLE" ? " (amortised)" : ""}</option>)}
              </select></label>
            <label className="ie-field"><span>Used at (assigned branch)</span>
              <select name="branch_id" value={v.branch_id} onChange={set("branch_id")} required {...lock}>
                <option value="" data-hint>Choose…</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select></label>
          </div>
          <div className="ie-grid3" style={{ marginTop: "var(--s2)" }}>
            <label className="ie-field"><span>Location in branch</span>
              <input name="site" value={v.site} onChange={set("site")} placeholder="e.g. Back office" /></label>
            <div className="ie-field"><span>Owned by</span><output className="ie-ro">{companyName}</output></div>
            <label className="ie-field"><span>Depreciation posts to</span>
              <select name="posting_branch_id" value={v.posting_branch_id} onChange={set("posting_branch_id")} {...lock}>
                <option value="">The branch it is used at{v.branch_id ? ` (${branches.find((b) => b.id === v.branch_id)?.name ?? ""})` : ""}</option>
                {branches.filter((b) => b.id !== v.branch_id).map((b) => <option key={b.id} value={b.id}>{b.name} (by policy)</option>)}
              </select></label>
            <p className="ie-note fa-own-note">Who paid for it does not decide where it depreciates: a Head Office purchase used in Mandalay depreciates in Mandalay.</p>
          </div>
          {cat && <p className="ie-note">Posts to {cat.accounts}.</p>}
        </section>

        <section className="ie-card">
          <h3>Cost &amp; depreciation</h3>
          <div className="ie-grid4">
            <label className="ie-field"><span>Quantity</span>
              <input name="quantity" value={v.quantity} onChange={onQty} inputMode="decimal" required /></label>
            <label className="ie-field"><span>Cost each</span>
              <span className="ie-money"><i>MMK</i>
                <MoneyInput value={each} onChange={onEach} aria-label="Cost each (MMK)" {...lock} /></span></label>
            <label className="ie-field"><span>Total cost</span>
              <span className="ie-money"><i>MMK</i>
                <MoneyInput name="acquisition_cost" value={v.acquisition_cost} onChange={onTotal} required {...lock} /></span>
              {fromPurchase && <small className="fa-muted">Up to {Number(fromPurchase.remaining).toLocaleString("en-US")} from the purchase</small>}</label>
            <label className="ie-field"><span>Residual value <small className="fa-muted">(total)</small></span>
              <span className="ie-money"><i>MMK</i>
                <MoneyInput name="residual_value" value={v.residual_value} onChange={set("residual_value")} {...lock} /></span></label>
          </div>
          <div className="ie-grid4" style={{ marginTop: "var(--s2)" }}>
            <label className="ie-field"><span>Acquired on</span>
              <input type="date" name="acquisition_date" value={v.acquisition_date} onChange={set("acquisition_date")} required {...lock} /></label>
            <label className="ie-field"><span>In service from</span>
              <input type="date" name="in_service_date" value={v.in_service_date} onChange={set("in_service_date")} {...lock} /></label>
            <label className="ie-field"><span>Useful life (months)</span>
              <input type="number" min={1} max={1200} step={1} name="useful_life_months" value={v.useful_life_months}
                onChange={set("useful_life_months")} required {...lock} /></label>
            <div className="ie-field"><span>That is</span>
              <output className="ie-ro">{months > 0 ? `${Math.floor(months / 12)} yr ${months % 12 ? `${months % 12} mo` : ""}` : "—"} · straight line</output></div>
          </div>
          {/* Quarter-width tracks that still fold on a phone: First month alone keeps its size. */}
          <div className="ie-grid4" style={{ marginTop: "var(--s2)", gridTemplateColumns: "repeat(auto-fill, minmax(max(130px, calc((100% - 3 * var(--s2)) / 4)), 1fr))" }}>
            <label className="ie-field"><span>First month</span>
              <select name="start_convention" value={v.start_convention} onChange={set("start_convention")} {...lock}>
                {Object.entries(CONVENTION).map(([k, l]) => (
                  <option key={k} value={k} title={k === "" ? CONVENTION[companyConvention] : undefined}>{l}</option>))}
              </select></label>
            {custom && <>
            <label className="ie-field"><span>Depreciation start <small className="fa-muted">(optional)</small></span>
              <input type="month" name="depreciation_start" value={v.depreciation_start} onChange={set("depreciation_start")} {...lock} /></label>
            <label className="ie-field"><span>Opening accumulated <small className="fa-muted">(old books)</small></span>
              <span className="ie-money"><i>MMK</i>
                <MoneyInput name="opening_accumulated" value={v.opening_accumulated} onChange={set("opening_accumulated")} {...lock} /></span></label>
            <label className="ie-field"><span>Opening accumulated through</span>
              <input type="month" name="opening_through" value={v.opening_through} onChange={set("opening_through")} {...lock} /></label>
            </>}
          </div>
          {custom ? (
            <p className="ie-note">
              The old books&rsquo; accumulated depreciation and the last month it ran to. A depreciation start replaces the first-month rule.{" "}
              {!pinned && <button type="button" className="linkish" onClick={() => { setCustom(false); setV((p) => ({ ...p, depreciation_start: "", opening_accumulated: "", opening_through: "" })); }}>Use the automatic figures</button>}
            </p>
          ) : (
            <div className="ie-note" style={{ padding: "0.75rem 1rem", border: "1px solid var(--line)", borderRadius: 12, background: "var(--surface)" }}>
              <strong>Worked out automatically.</strong>{" "}
              {monthly > 0 && firstMonth
                ? <>{Math.round(monthly).toLocaleString("en-US")} a month for {months} months, from {firstMonth}.</>
                : <>From the cost, life and in-service date.</>}{" "}
              Depreciation before your start date is counted in the opening.{" "}
              {!pinned && <button type="button" className="linkish" onClick={() => setCustom(true)}>Old books show a different figure?</button>}
            </div>
          )}
        </section>

        <section className="ie-card">
          <h3>Notes</h3>
          <label className="ie-field"><span>Anything worth keeping with the record</span>
            <textarea name="notes" rows={3} value={v.notes} onChange={set("notes")} /></label>
        </section>
      </div>

      <footer className="ie-bar">
        {heading && <Link className="ie-btn" href="/fixed-assets/register"><ArrowLeft size={15} aria-hidden="true" /> Back to register</Link>}
        <span className="ie-bar-note" />
        <button type="submit" name="intent" value="save" className={`ie-btn${isDraft ? "" : " primary"}`} disabled={pending}>
          {isDraft ? "Save as draft" : pending ? "Saving…" : "Save changes"}</button>
        {isDraft && (
          <button type="submit" name="intent" value="activate" className="ie-btn primary" disabled={pending || !v.in_service_date}
            title={v.in_service_date ? "Depreciation starts from its in-service date" : "Enter the in-service date first"}>
            {pending ? "Saving…" : "Save & activate"}</button>
        )}
      </footer>
    </form>
  );
}
