import { sql } from "./db";
import { can, canSeeDocument, type SessionUser } from "./auth";
import { seenLocations } from "./branch-scope";
import { lookupKeys } from "./imei";

/**
 * Records matching a search, for the /search page and the Ctrl K box alike:
 * handsets, documents, customers and suppliers, imported purchases. Kept to
 * what this person may see — their branches, the document types they may
 * open, customers with sales.view and suppliers with purchase.view.
 */
export async function searchRecords(user: SessionUser, q: string, limit = 20) {
  const co = user.companyId;
  const like = `%${q}%`;
  const locs = await seenLocations();
  const [units, allDocs, allPartners, oldPurchases] = await Promise.all([
    sql`select serial_id, imei, item_name, status, customer_name from v_stock_serial
         where company_id = ${co} and (imei = any(${lookupKeys(q)}) or imei2 = any(${lookupKeys(q)}) or device_serial = ${q}
               or imei ilike ${like}) ${locs ? sql`and location_id = any(${locs})` : sql``} limit ${limit}`,
    sql`select id, doc_no, doc_type, posting_date, gross_total::float as total from document
         where company_id = ${co} and (doc_no ilike ${like} or source_ref ilike ${like}) and status <> 'DRAFT' ${locs ? sql`and location_id = any(${locs})` : sql``}
         order by posting_date desc limit ${limit}`,
    sql`select id, name, code, is_customer, is_supplier from business_partner
         where company_id = ${co} and (name ilike ${like} or code ilike ${like}) limit ${limit}`,
    // Purchases from the old system: by old ID, new number or an IMEI on them.
    can(user, "purchase.view") ? sql`select h.invoice_no, h.old_ref, h.doc_date, h.net_total::float as total, p.name as supplier
          from historical_purchase_invoice h join business_partner p on p.id = h.partner_id
         where h.company_id = ${co} and (h.old_ref ilike ${like} or h.invoice_no ilike ${like}
               or exists (select 1 from historical_purchase_invoice_line l where l.invoice_id = h.id and ${q} = any(l.serials)))
         order by h.doc_date desc limit ${limit}` : Promise.resolve([]),
  ]);
  return {
    units,
    docs: allDocs.filter((d) => canSeeDocument(user, d.doc_type as string)),
    partners: allPartners.filter((p) => (p.is_customer && can(user, "sales.view")) || (p.is_supplier && can(user, "purchase.view"))),
    imported: oldPurchases as Record<string, any>[],
  };
}
