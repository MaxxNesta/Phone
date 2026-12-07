// Checks the CRM-only import end to end (lib/crm-import-core.ts) inside one
// transaction that is rolled back: nothing stays on the database.
// Run: npx tsx --env-file=.env scripts/check-crm-import.mts
import assert from "node:assert/strict";
import { sql } from "../lib/db";
import { importRows, checkRows } from "../lib/crm-import-core";

const [co] = await sql`select id from company order by created_at limit 1`;
const [me] = await sql`select id from app_user where company_id = ${co.id} and role = 'ADMIN' order by created_at limit 1`;
const user = { id: me.id as string, branchId: null };
const SHOP = "Zz Import Check Shop";
try {
  await sql.begin(async (tx) => {
    const inv = await importRows(tx, co.id, user, "INVOICES", [
      { customer: SHOP, phone: "+959 11 222 333", invoice: "IC-1", date: "1/11/2026", due: "1/12/2026", amount: "5,000,000" },
      { customer: SHOP, phone: "09 11222333", invoice: "IC-2", date: "၂၀/၁၁/၂၀၂၆", amount: "3,000,000" }, // same shop by phone, Myanmar digits, due from terms
      { customer: SHOP, invoice: "IC-2", date: "20/11/2026", amount: "3,000,000" },                     // same invoice again: left out
    ]);
    assert.equal(inv.created, 2); assert.equal(inv.skipped, 1); assert.equal(inv.partnerIds.length, 1);
    const pid = inv.partnerIds[0];
    const pay = await importRows(tx, co.id, user, "PAYMENTS", [
      { customer: SHOP, date: "5/12/2026", amount: "6000000", reference: "KBZ 1", invoice: "IC-2", method: "KBZPay" },
    ]);
    assert.equal(pay.created, 1);
    const open = await tx`select d.reference, v.outstanding::float from v_open_item v join document d on d.id = v.document_id where v.partner_id = ${pid} order by d.reference`;
    assert.deepEqual(open.map((o) => [o.reference, o.outstanding]), [["IC-1", 2_000_000]]);
    // Pasting the same again brings nothing in twice.
    const again = await checkRows(co.id, "INVOICES", [{ customer: SHOP, invoice: "IC-1", date: "1/11/2026", amount: "5000000" }], tx);
    assert.equal(again.out[0].status, "skip");
    const payAgain = await checkRows(co.id, "PAYMENTS", [{ customer: SHOP, date: "5/12/2026", amount: "6000000", reference: "KBZ 1" }], tx);
    assert.equal(payAgain.out[0].status, "skip");
    // A payment for nobody, and a bad date, are refused before anything is written.
    const bad = await checkRows(co.id, "PAYMENTS", [{ customer: "Nobody Here 123", date: "5/12/2026", amount: "1" }, { customer: SHOP, date: "31/2/2026", amount: "1" }], tx);
    assert.deepEqual(bad.out.map((r) => r.status), ["error", "error"]);
    const [je] = await tx`select coalesce(sum(jl.base_amount), 0)::float t from journal_line jl join journal_entry e on e.id = jl.journal_entry_id
                          where e.source_id = any(${[...inv.docIds, ...pay.docIds]})`;
    assert.equal(je.t, 0);
    console.log("crm-import: ok");
    throw new Error("rollback");
  });
} catch (e) { if ((e as Error).message !== "rollback") throw e; }
await sql.end();
