import { sql } from "@/lib/db";
import { todayLocal } from "@/lib/format";
import { seenLocations } from "@/lib/branch-scope";
import { courierCharges } from "@/lib/courier-payables";
import { CarriageView, type CarriageBill } from "@/components/carriage-view";

/**
 * The carriage inward tab: each bill owed for bringing goods in, numbered,
 * with what is paid and what is open, on a month calendar (2026-12-05). Bills
 * are kept without a courier's name; one that does carry a name shows it.
 */
export async function CouriersView({ companyId, section }: { companyId: string; section: "Carriage inward" | "Landed costs" }) {
  const bills = await courierCharges(companyId, null, await seenLocations());
  const names = new Map((await sql`
    select id, name, code from business_partner where id = any(${[...new Set(bills.map((b) => b.partner_id))]}::uuid[])`)
    .map((p) => [p.id as string, p.code === "COURIER" ? null : (p.name as string)]));
  // Numbered oldest first, so a bill keeps its number as new ones arrive.
  const rows: CarriageBill[] = bills.map((b, i) => ({
    id: b.id, partner_id: b.partner_id, lc_id: b.lc_id, lc_no: b.lc_no, doc_date: b.doc_date, reference: b.reference,
    receipts: b.receipts, phones: Number(b.phones), owed: Number(b.owed), paid: Number(b.paid), open: Number(b.open),
    courier: names.get(b.partner_id) ?? null, n: bills.length - i,
  }));
  return <CarriageView bills={rows} many={section === "Landed costs"} named={[...names.values()].some(Boolean)} today={todayLocal()} />;
}
