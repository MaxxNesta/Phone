"use client";

import { useState } from "react";
import type { ActionResult } from "@/lib/actions";
import { Invoices, Sales, ActivityTab, Overview } from "./customer-panel";
import { PartnerEditForm, type Partner } from "./partner-edit-form";

/**
 * The customer page's lower half (2026-12-06): the panel's tabs at full
 * width — invoices with what settled each, sales and orders, the details
 * (edited in place), activity — plus the phones bought and the audit
 * history, drawn by the page and handed in.
 */
export function CustomerPageTabs({ partner, priceLevels, categories, updateAction, phones, history }: {
  partner: Partner;
  priceLevels: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  updateAction: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  /** The IMEIs this customer bought, or null where serial numbers are off. */
  phones: React.ReactNode | null;
  history: React.ReactNode;
}) {
  const tabs = [["invoices", "Invoices"], ["sales", "Sales"], ...(phones ? [["phones", "Phones bought"]] : []), ["details", "Details"], ["activity", "Activity"], ["history", "History"]] as const;
  const [tab, setTab] = useState<string>("invoices");
  const [editing, setEditing] = useState(false);
  return (
    <section className="cpage-tabs">
      <nav className="cpanel-tabs" role="tablist">
        {tabs.map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "on" : undefined}
            onClick={() => { setTab(k); setEditing(false); }}>{l}</button>
        ))}
      </nav>
      <div className="cpanel-body">
        {tab === "invoices" && <Invoices partner={partner} wide />}
        {tab === "sales" && <Sales partner={partner} />}
        {tab === "phones" && phones}
        {tab === "details" && (editing
          ? <PartnerEditForm partner={partner} priceLevels={priceLevels} categories={categories} updateAction={updateAction} onCancel={() => setEditing(false)} />
          : <Overview partner={partner} onActivity={() => setTab("activity")} onEdit={() => setEditing(true)} />)}
        {tab === "activity" && <ActivityTab partner={partner} />}
        {tab === "history" && history}
      </div>
    </section>
  );
}
