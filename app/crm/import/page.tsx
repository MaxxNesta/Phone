import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { crmOnly } from "@/lib/features";
import { sql } from "@/lib/db";
import { CrmImport } from "@/components/crm-import";

/**
 * Bring in from Excel (2026-12-07): for shops that use the follow-up space on
 * its own and keep their sales elsewhere. A full-ERP shop's invoices come
 * from its own sales, so it has no import here.
 */
export default async function CrmImportPage() {
  const [company, user] = await Promise.all([getCompany(), currentUser()]);
  if (!company || !user) return null;
  if (!crmOnly(company)) redirect("/crm");
  const rows = await sql`
    select b.id, b.kind, b.rows, b.created, b.created_at, b.undone_at, u.name as by
      from crm_import_batch b left join app_user u on u.id = b.created_by
     where b.company_id = ${company.id} order by b.created_at desc limit 12`;
  const batches = (rows as any[]).map((b) => ({
    id: b.id, kind: b.kind, rows: b.rows, created: b.created, at: new Date(b.created_at).toISOString(), by: b.by,
    undone: !!b.undone_at, canUndo: !b.undone_at && b.kind !== "CUSTOMERS" && Date.now() - new Date(b.created_at).getTime() < 7 * 86_400_000,
  }));
  return (
    <div className="crx-page">
      <header className="crx-title"><h1>Bring in from Excel</h1><p>Copy the cells from Excel, paste, check, done — no file needed. Customers are matched by phone (09…, +959…) or name; nothing already here is brought in twice.</p></header>
      <CrmImport batches={batches} />
    </div>
  );
}
