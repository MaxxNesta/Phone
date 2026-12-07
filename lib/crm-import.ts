"use server";

import { revalidatePath } from "next/cache";
import { sql } from "./db";
import { requirePermission } from "./auth";
import { getCompany } from "./queries";
import { crmOnly } from "./features";
import { asActor } from "./actor";
import { voidDocument } from "./posting";
import { checkRows, importRows, type Row, type Checked } from "./crm-import-core";
import type { ImportKind } from "./crm-paste";

/**
 * The CRM-only shop's import (2026-12-07): customers, invoices and payments
 * pasted from Excel. Checked first (nothing written), then brought in as one
 * batch in one transaction, then undoable for seven days. Invoices and
 * payments are posted through the posting engine (postOutsideInvoice,
 * postOutsideReceipt); this file only reads the rows and finds the customers.
 * Only for a CRM-only company: a full-ERP shop's invoices come from its sales.
 */

const fail = (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) });

async function guard() {
  const u = await requirePermission("crm.manage");
  const company = await getCompany();
  if (!company || !crmOnly(company)) throw new Error("Importing invoices and payments is for shops that use the follow-up space on its own.");
  return { u, co: company.id as string };
}

export async function checkImport(kind: ImportKind, rows: Row[]): Promise<{ ok: true; rows: Checked[] } | { error: string }> {
  try {
    const { co } = await guard();
    return { ok: true, rows: (await checkRows(co, kind, rows)).out };
  } catch (e) { return fail(e); }
}

/** Brings the rows in, as one batch, in one transaction: all or nothing. */
export async function runImport(kind: ImportKind, rows: Row[]): Promise<{ ok: true; batchId: string; created: number; skipped: number } | { error: string }> {
  try {
    const { u, co } = await guard();
    const batch = await asActor(u.id, () => sql.begin((tx) => importRows(tx, co, u, kind, rows)));
    revalidatePath("/crm", "layout");
    return { ok: true, batchId: batch.id, created: batch.created, skipped: batch.skipped };
  } catch (e) { return fail(e); }
}
/** Takes a batch back within seven days: its documents are voided (payments first). Customers it made stay. */
export async function undoImport(batchId: string): Promise<{ ok: true } | { error: string }> {
  try {
    const { u, co } = await guard();
    const [b] = await sql`select doc_ids, created_at, undone_at from crm_import_batch where id = ${batchId} and company_id = ${co}`;
    if (!b) return { error: "That import is not in this company." };
    if (b.undone_at) return { error: "That import was already undone." };
    if (Date.now() - new Date(b.created_at).getTime() > 7 * 86_400_000) return { error: "Imports can be undone for seven days. Correct this one by importing the change instead." };
    const docs = await sql`select id, doc_type from document where id = any(${b.doc_ids}) and status = 'POSTED' order by (doc_type = 'CUSTOMER_RECEIPT') desc, posting_date desc`;
    await asActor(u.id, async () => {
      for (const d of docs) await voidDocument({ documentId: d.id, reason: "Import undone" });
    });
    await sql`update crm_import_batch set undone_at = now(), undone_by = ${u.id} where id = ${batchId}`;
    revalidatePath("/crm", "layout");
    return { ok: true };
  } catch (e) { return fail(e); }
}
