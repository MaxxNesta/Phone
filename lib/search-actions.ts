"use server";

import { requireUser } from "./auth";
import { searchRecords } from "./search";

export type QuickHit = { kind: "unit" | "doc" | "partner" | "imported"; label: string; sub: string; href: string };

/** The Ctrl K box's records: a few of each kind, through the same rules as /search. */
export async function quickFind(raw: string): Promise<QuickHit[]> {
  const q = String(raw ?? "").trim().slice(0, 60);
  if (q.length < 2) return [];
  const user = await requireUser();
  const r = await searchRecords(user, q, 5);
  const type = (t: string) => t.charAt(0) + t.slice(1).toLowerCase().replace(/_/g, " ");
  return [
    ...r.docs.map((d) => ({ kind: "doc" as const, label: String(d.doc_no), sub: type(String(d.doc_type)), href: `/documents/${d.id}` })),
    ...r.units.map((u) => ({ kind: "unit" as const, label: String(u.imei), sub: String(u.item_name), href: `/imei/${u.serial_id}` })),
    ...r.partners.map((p) => ({ kind: "partner" as const, label: String(p.name), sub: p.is_customer ? "Customer" : "Supplier", href: `/partners/${p.id}` })),
    ...r.imported.map((h) => ({ kind: "imported" as const, label: String(h.invoice_no), sub: `Imported purchase · ${h.supplier}`, href: `/purchases/invoices/imported?q=${encodeURIComponent(String(h.invoice_no))}` })),
  ].slice(0, 12);
}
