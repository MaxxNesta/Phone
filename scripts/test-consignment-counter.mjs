// Consigned goods sold at the counter (0262).
//
//   npx tsx scripts/test-consignment-counter.mjs
//
// Posts real documents. Run against a scratch database.
//
// A phone and accessories shop sells everything at the till, so the retail
// sale (the invoice that hands the goods over) now draws a consignor's units
// itself. What must hold: the consignor's units leave and the shop's own do
// not; no stock value moves for them; the consignor is billed in the same
// posting at the agreed price (75% of what this customer paid, or a fixed
// amount); the sale is revenue as before and their share is cost (gross);
// a line mixing nothing is affected; phones, giveaways and more than the
// consignor holds are refused; the cashier's reason is kept; void is refused.

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

if (!process.env.DATABASE_URL && existsSync(join(root, ".env"))) {
  for (const line of readFileSync(join(root, ".env"), "utf8").split("\n")) {
    const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
    if (m) process.env.DATABASE_URL = m[1].replace(/^["']|["']$/g, "");
  }
}

const { postConsignmentReceipt, postRetailSale, postGoodsReceipt, voidDocument } = await import("../lib/posting.ts");

const url = process.env.DATABASE_URL;
const local = url.includes("localhost") || url.includes("127.0.0.1");
const pooled = url.includes("-pooler.") || url.includes("pgbouncer=true");
const sql = postgres(url, { ssl: local ? false : "require", prepare: !pooled, onnotice: () => {}, max: 1 });

await takeTestLock(sql, "test-consignment-counter.mjs");
let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
};
const n = (v) => Number(v ?? 0);
const refused = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };

try {
  const [co] = await sql`select id, name from company order by created_at limit 1`;
  const [loc] = await sql`
    select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit order by code limit 1`;

  await resetTransactions(sql);
  await sql`delete from consignment_agreement_line`;
  await sql`delete from consignment_agreement`;

  let [grp] = await sql`select id from item_group where company_id = ${co.id} and identity = 'NONE' limit 1`;
  if (!grp) [grp] = await sql`insert into item_group (company_id, segment, code, name, identity)
    values (${co.id}, 'CC', 'cc', 'Counter Consignment Test', 'NONE') returning id`;
  const [uom] = await sql`select id from uom where company_id = ${co.id} limit 1`;
  const stamp = Date.now().toString().slice(-6);
  const mkItem = async (serial, name) => (await sql`
    insert into item (company_id, item_group_id, serial, name, base_uom_id, code, tracks_serial)
    values (${co.id}, ${grp.id}, ${serial}, ${name}, ${uom.id}, ${serial}, false) returning id, code`)[0];
  const charger = await mkItem("cc1" + stamp, "Test 20W Charger");
  const cable = await mkItem("cc2" + stamp, "Test USB-C Cable");
  const [phone] = await sql`select id, code from item where company_id = ${co.id} and tracks_serial and is_active
                              and not exists (select 1 from item c where c.parent_item_id = item.id) limit 1`;

  const mkPartner = async (code, name, kind) => (await sql`
    insert into business_partner (company_id, code, name, ${sql(kind)})
    values (${co.id}, ${code + "-" + stamp}, ${name}, true) returning id`)[0];
  const china = await mkPartner("CNT", "Counter Consignor", "is_supplier");
  const supplier = await mkPartner("OWN", "Own Supplier", "is_supplier");
  const customer = await mkPartner("WLK", "Counter Customer", "is_customer");

  const today = new Date().toISOString().slice(0, 10);
  const base = { companyId: co.id, locationId: loc.id, docDate: today };
  const [ag] = await sql`insert into consignment_agreement (company_id, partner_id) values (${co.id}, ${china.id}) returning id`;
  const [pct] = await sql`insert into consignment_agreement_line (company_id, agreement_id, item_id, pricing_method, pricing_value)
    values (${co.id}, ${ag.id}, ${charger.id}, 'PERCENTAGE', 75) returning id`;
  const [fixed] = await sql`insert into consignment_agreement_line (company_id, agreement_id, item_id, pricing_method, pricing_value)
    values (${co.id}, ${ag.id}, ${cable.id}, 'FIXED', 600) returning id`;

  console.log(`\n  ${co.name}\n`);

  // The shop's own chargers and the consignor's, side by side.
  await postGoodsReceipt({ ...base, partnerId: supplier.id, lines: [{ itemId: charger.id, qty: 5, unitPrice: 700 }] });
  await postConsignmentReceipt({ ...base, partnerId: china.id,
    lines: [{ itemId: charger.id, qty: 10, agreementLineId: pct.id }, { itemId: cable.id, qty: 20, agreementLineId: fixed.id }] });
  const ownBefore = n((await sql`select fn_qty_on_hand(${co.id}, ${charger.id}, ${loc.id}) as q`)[0].q);

  // ---- One sale: 3 of the consignor's chargers, 4 of their cables, 1 own charger
  const sale = await postRetailSale({ ...base, partnerId: customer.id, dueDate: today, paymentType: "CREDIT", lines: [
    { itemId: charger.id, qty: 3, unitPrice: 1000, source: "CONSIGNMENT", consignorId: china.id },
    { itemId: cable.id, qty: 4, unitPrice: 900, source: "CONSIGNMENT", consignorId: china.id, sourceReason: "Customer took the boxes with the consignor sticker" },
    { itemId: charger.id, qty: 1, unitPrice: 1000 },
  ] });

  const ownAfter = n((await sql`select fn_qty_on_hand(${co.id}, ${charger.id}, ${loc.id}) as q`)[0].q);
  check("the shop's own chargers went down by the one own line only", ownBefore - ownAfter === 1, `${ownBefore} → ${ownAfter}`);

  const [drawn] = await sql`select coalesce(sum(qty), 0) as q from consignment_lot_consumption where delivery_document_id = ${sale.id}`;
  check("7 of the consignor's units drawn by the sale itself", n(drawn.q) === 7, `${drawn.q}`);

  const mv = await sql`select count(*)::int as c from stock_movement where document_id = ${sale.id}`;
  check("one stock movement: the own charger; consigned units move no value", mv[0].c === 1, `${mv[0].c}`);

  const bills = await sql`select id, partner_id, gross_total, journal_entry_id, source_document_id from document
                           where doc_type = 'PURCHASE_INVOICE' and source_document_id = ${sale.id}`;
  check("one bill to the consignor, raised by the sale", bills.length === 1 && bills[0].partner_id === china.id);
  const owe = 3 * 1000 * 0.75 + 4 * 600;
  check(`it is for 75% of 3 × 1,000 plus 4 × 600 = ${owe}`, n(bills[0]?.gross_total) === owe, `${bills[0]?.gross_total}`);

  const [sj] = await sql`select coalesce(sum(jl.base_amount) filter (where a.code like '4%'), 0) as rev
                           from document d join journal_line jl on jl.journal_entry_id = d.journal_entry_id join account a on a.id = jl.account_id
                          where d.id = ${sale.id}`;
  check("revenue is the whole sale, 3,000 + 3,600 + 1,000 (gross)", -n(sj.rev) === 7600, `${-n(sj.rev)}`);

  const [ap] = await sql`select coalesce(sum(jl.base_amount), 0) as ap from journal_line jl
                          where jl.journal_entry_id = ${bills[0]?.journal_entry_id} and jl.partner_id = ${china.id}`;
  check("the consignor is owed it in payables", -n(ap.ap) === owe, `${-n(ap.ap)}`);

  const lines = await sql`select item_id, is_consignment, source_reason from document_line where document_id = ${sale.id} order by line_no`;
  check("the sale's consigned lines say so", lines[0].is_consignment && lines[1].is_consignment && !lines[2].is_consignment);
  check("the cashier's reason is kept on its line", lines[1].source_reason === "Customer took the boxes with the consignor sticker");

  // ---- What the counter may not do
  check("more than the consignor holds is refused, never taken from the shop's own",
    !!(await refused(() => postRetailSale({ ...base, partnerId: customer.id, dueDate: today, paymentType: "CREDIT",
      lines: [{ itemId: charger.id, qty: 8, unitPrice: 1000, source: "CONSIGNMENT", consignorId: china.id }] }))));
  if (phone) {
    const msg = await refused(() => postRetailSale({ ...base, partnerId: customer.id, dueDate: today, paymentType: "CREDIT",
      lines: [{ itemId: phone.id, qty: 1, unitPrice: 1000, source: "CONSIGNMENT", consignorId: china.id, serials: ["356938035643809"] }] }));
    check("a consigned phone is refused at the counter, for now", !!msg && /IMEI or serial/.test(msg), msg ?? "");
  }
  const [foc] = await sql`select id from foc_reason where company_id = ${co.id} limit 1`;
  if (foc) check("a consignor's goods cannot be given away free",
    !!(await refused(() => postRetailSale({ ...base, partnerId: customer.id, dueDate: today, paymentType: "CREDIT",
      lines: [{ itemId: cable.id, qty: 1, unitPrice: 0, source: "CONSIGNMENT", consignorId: china.id, focReasonId: foc.id }] }))));

  const voidMsg = await refused(() => voidDocument({ documentId: sale.id, reason: "test" }));
  check("voiding the sale is refused honestly", !!voidMsg && /consign/i.test(voidMsg), voidMsg ?? "");

  check("no unbalanced entries", (await sql`select 1 from v_check_unbalanced_entries`).length === 0);
  check("inventory still reconciles", (await sql`select 1 from v_check_inventory_reconciliation`).length === 0);

  console.log(failures === 0 ? "\n  all consignment-counter tests pass\n" : `\n  ${failures} failed\n`);
} catch (err) {
  console.error(`\n  error: ${err.message}\n`);
  failures++;
} finally {
  await releaseTestLock(sql);
  await sql.end({ timeout: 5 });
}

process.exit(failures === 0 ? 0 : 1);
