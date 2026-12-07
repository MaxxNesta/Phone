import { sql } from "./db";
import { postOutsideInvoice, postOutsideReceipt } from "./posting";
import { crmSettings } from "./crm";
import { normPhone, parseAmount, parseDate, nameKey, type ImportKind, type Field } from "./crm-paste";
import type { TransactionSql } from "postgres";

/**
 * The follow-up import's work (2026-12-07), apart from the server actions in
 * lib/crm-import.ts so it can be checked inside a rolled-back transaction
 * (scripts/check-crm-import.mts). Reads rows, finds customers, posts through
 * the posting engine.
 */

export type Row = Partial<Record<Field, string>>;
export type Checked = {
  i: number; status: "ok" | "new" | "skip" | "error"; note: string;
  customer: string; matchedBy: "phone" | "name" | "new" | null; code: string | null;
  amount: number | null; date: string | null; due: string | null; invoice: string | null;
};
const MAX_ROWS = 2000;

type Cust = { id: string; code: string; name: string; phone: string | null; terms: number | null };

/** Reads every row and says what would happen. Writes nothing. */
export async function checkRows(co: string, kind: ImportKind, rows: Row[], db: TransactionSql | typeof sql = sql) {
  if (rows.length > MAX_ROWS) throw new Error(`Up to ${MAX_ROWS} rows at a time; split the paste.`);
  const s = await crmSettings(co);
  const custs = (await db`select id, code, name, phone, payment_terms_days as terms from business_partner where company_id = ${co} and is_customer`) as unknown as Cust[];
  const byPhone = new Map<string, Cust>(); const byName = new Map<string, Cust>();
  for (const c of custs) { const p = normPhone(c.phone); if (p && !byPhone.has(p)) byPhone.set(p, c); const k = nameKey(c.name); if (!byName.has(k)) byName.set(k, c); }
  const newKeys = new Map<string, string>(); // a new customer pasted on several rows is made once
  const seenInv = new Set<string>(); const seenPay = new Set<string>();
  const existingInv = new Set<string>(); const existingPay = new Set<string>();
  if (kind === "INVOICES") {
    for (const r of await db`select partner_id, reference from document where company_id = ${co} and doc_type = 'SALES_INVOICE' and status = 'POSTED' and reference is not null`) existingInv.add(`${r.partner_id}|${String(r.reference).toLowerCase()}`);
  }
  if (kind === "PAYMENTS") {
    for (const r of await db`select partner_id, posting_date::text as d, gross_total::float as a, coalesce(reference, '') as ref from document where company_id = ${co} and doc_type = 'CUSTOMER_RECEIPT' and status = 'POSTED'`) existingPay.add(`${r.partner_id}|${r.d}|${r.a}|${String(r.ref).toLowerCase()}`);
  }
  const out: Checked[] = rows.map((r, i) => {
    const name = (r.customer ?? "").trim();
    const phone = normPhone(r.phone);
    const hit = (phone && byPhone.get(phone)) || (name ? byName.get(nameKey(name)) : undefined);
    const base: Checked = { i, status: "ok", note: "", customer: hit?.name ?? name, matchedBy: hit ? (phone && byPhone.get(phone) ? "phone" : "name") : null, code: hit?.code ?? null,
      amount: null, date: null, due: null, invoice: null };
    if (!name && !hit) return { ...base, status: "skip", note: "No customer name" };
    let newKey = "";
    if (!hit) {
      if (kind === "PAYMENTS") return { ...base, status: "error", note: "No such customer. Import their invoices first." };
      // One new customer, whether a row gives the phone, the name or both.
      const first = (phone && newKeys.get("p:" + phone)) || (name && newKeys.get("n:" + nameKey(name)));
      newKey = first ?? String(i);
      if (phone) newKeys.set("p:" + phone, newKey);
      if (name) newKeys.set("n:" + nameKey(name), newKey);
      base.matchedBy = "new"; base.status = "new";
      base.note = first ? `Same new customer as row ${Number(first) + 2}` : "New customer";
    }
    if (kind === "CUSTOMERS") return hit ? { ...base, status: "skip", note: `Already here as ${hit.code}` } : base;
    const amount = parseAmount(r.amount); const date = parseDate(r.date);
    if (!amount) return { ...base, status: "error", note: `Amount “${r.amount ?? ""}” is not a number` };
    if (!date) return { ...base, status: "error", note: `Date “${r.date ?? ""}” is not a date (day/month/year)` };
    base.amount = amount; base.date = date;
    if (kind === "INVOICES") {
      const inv = (r.invoice ?? "").trim().slice(0, 60);
      if (!inv) return { ...base, status: "error", note: "No invoice number" };
      base.invoice = inv;
      const terms = hit?.terms ?? s.default_terms;
      base.due = r.due?.trim() ? parseDate(r.due) : new Date(Date.parse(`${date}T00:00:00Z`) + terms * 86_400_000).toISOString().slice(0, 10);
      if (!base.due) return { ...base, status: "error", note: `Due date “${r.due}” is not a date` };
      const k = `${hit?.id ?? "new:" + newKey}|${inv.toLowerCase()}`;
      if ((hit && existingInv.has(`${hit.id}|${inv.toLowerCase()}`)) || seenInv.has(k)) return { ...base, status: "skip", note: `Invoice ${inv} is already in` };
      seenInv.add(k);
    } else {
      base.invoice = (r.invoice ?? "").trim() || null;
      const k = `${hit!.id}|${date}|${amount}|${(r.reference ?? "").trim().toLowerCase()}`;
      if (existingPay.has(k) || seenPay.has(k)) return { ...base, status: "skip", note: "This payment is already in" };
      seenPay.add(k);
    }
    return base;
  });
  return { out, custs, byPhone, byName };
}


/** Brings checked rows in, as one batch. Runs inside the caller's transaction. */
export async function importRows(tx: TransactionSql, co: string, user: { id: string; branchId: string | null }, kind: ImportKind, rows: Row[]) {
  const { out, byPhone, byName } = await checkRows(co, kind, rows, tx);
  const bad = out.filter((r) => r.status === "error");
  if (bad.length) throw new Error(`Row ${bad[0].i + 2}: ${bad[0].note}. Fix it or leave the row out, then check again.`);
  const [loc] = await tx`select id from location where company_id = ${co} and (${user.branchId}::uuid is null or id = ${user.branchId}) order by created_at limit 1`;
  if (!loc) throw new Error("This company has no branch yet.");
  const s = await crmSettings(co);
  const docIds: string[] = [];
  const partnerIds: string[] = [];
  const made = new Map<string, string>(); // a new customer pasted on several rows is made once
  const [{ n }] = await tx`select coalesce(max(substring(code from '^C([0-9]+)$')::int), 0) as n from business_partner where company_id = ${co}`;
  let next = Number(n);
  const partnerFor = async (r: Row) => {
    const phone = normPhone(r.phone);
    const name = (r.customer ?? "").trim();
    const hit = (phone && byPhone.get(phone)) || (name ? byName.get(nameKey(name)) : undefined);
    if (hit) return hit.id;
    const known = (phone && made.get("p:" + phone)) || (name && made.get("n:" + nameKey(name)));
    if (known) return known;
    next += 1;
    const terms = Number.parseInt(String(r.terms ?? ""), 10);
    const [p] = await tx`insert into business_partner (company_id, code, name, is_customer, phone, township, payment_terms_days)
                         values (${co}, ${"C" + String(next).padStart(4, "0")}, ${name.slice(0, 120)}, true, ${r.phone?.trim() || null},
                                 ${r.township?.trim() || null}, ${Number.isFinite(terms) && terms >= 0 && terms <= 365 ? terms : s.default_terms})
                         returning id`;
    if (phone) made.set("p:" + phone, p.id);
    if (name) made.set("n:" + nameKey(name), p.id);
    partnerIds.push(p.id);
    return p.id as string;
  };
  const order = out.map((c, i) => ({ c, r: rows[i] })).filter((x) => x.c.status === "ok" || x.c.status === "new");
  if (kind !== "CUSTOMERS") order.sort((a, b) => (a.c.date! < b.c.date! ? -1 : a.c.date! > b.c.date! ? 1 : 0));
  for (const { c, r } of order) {
    const pid = await partnerFor(r);
    if (kind === "INVOICES") {
      const d = await postOutsideInvoice({ companyId: co, partnerId: pid, locationId: loc.id, docDate: c.date!, dueDate: c.due, amount: c.amount!, reference: c.invoice! }, tx);
      docIds.push(d.id);
    } else if (kind === "PAYMENTS") {
      const how = (r.method ?? "").trim();
      const d = await postOutsideReceipt({ companyId: co, partnerId: pid, locationId: loc.id, docDate: c.date!, amount: c.amount!,
        reference: (r.reference ?? "").trim().slice(0, 80) || null, invoiceReference: c.invoice,
        memo: how ? `Payment received outside · ${how.slice(0, 40)}` : null }, tx);
      docIds.push(d.id);
    }
  }
  const created = kind === "CUSTOMERS" ? partnerIds.length : docIds.length;
  const skipped = rows.length - order.length;
  const [b] = await tx`insert into crm_import_batch (company_id, kind, rows, created, skipped, doc_ids, partner_ids, created_by)
                       values (${co}, ${kind}, ${rows.length}, ${created}, ${skipped}, ${docIds}, ${partnerIds}, ${user.id}) returning id`;
  return { id: b.id as string, created, skipped, docIds, partnerIds };
}
