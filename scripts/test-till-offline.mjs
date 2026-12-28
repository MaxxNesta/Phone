// A till sale kept offline and sent later (postTillSale with offline): posted
// on the day it was sold, a shortfall marked only when the books are short,
// one sale for two sends, a phone sold twice refused, and the member's tier
// left out when the till could not see it; and the list of offline sales to
// check (0279): refusals kept whole, flags kept, a clean post clears them.
//
//   ALLOW_DESTRUCTIVE_TESTS=1 npx tsx --env-file=.env.test scripts/test-till-offline.mjs
//
// Empties the transaction tables: a local database or one named DEV only.
// Makes its own items and customer (codes 96…, TO-…) and removes them.

import postgres from "postgres";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";

const url = process.env.DATABASE_URL;
const sql = postgres(url, { ssl: url.includes("localhost") ? false : "require", prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });
await takeTestLock(sql, "test-till-offline.mjs");
const P = await import("../lib/posting.ts");
const { postTillSale, noteOfflineSale } = await import("../lib/pos-sale.ts");

let bad = 0;
const check = (label, ok, detail = "") => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`); };
const tr = (k, v) => `${k}${v ? " " + JSON.stringify(v) : ""}`;
const refused = async (f) => { try { await f(); return null; } catch (e) { return String(e.message ?? e); } };

let co;
const cleanMasters = async () => {
  if (!co) return;
  await sql`delete from item where company_id = ${co.id} and code like '96%'`;
  await sql`delete from item_group where company_id = ${co.id} and segment = '96'`;
  await sql`delete from business_partner where company_id = ${co.id} and code in ('TO-SUP', 'TO-CUST')`;
};
try {
  [co] = await sql`select id, name from company order by created_at limit 1`;
  const disposable = url.includes("localhost") || /\bDEV\b/i.test(String(co.name));
  if (!disposable || process.env.ALLOW_DESTRUCTIVE_TESTS !== "1") {
    throw new Error(`This suite empties the transaction tables: a local or DEV database only, with ALLOW_DESTRUCTIVE_TESTS=1.`);
  }
  console.log(`\n  ${co.name}\n`);
  await resetTransactions(sql);
  await cleanMasters();

  const [loc] = await sql`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active order by code limit 1`;
  const [grp] = await sql`insert into item_group (company_id, segment, code, name) values (${co.id}, '96', 'x', 'Offline till test') returning id`;
  const [uom] = await sql`select id from uom where company_id = ${co.id} limit 1`;
  const mk = async (serial, name, serials) => (await sql`insert into item (company_id, item_group_id, serial, code, name, base_uom_id, tracks_serial)
     values (${co.id}, ${grp.id}, ${serial}, 'x', ${name}, ${uom.id}, ${serials}) returning id`)[0].id;
  const PHONE = await mk("001", "TO phone", true), CASE = await mk("002", "TO case", false);
  const [supp] = await sql`insert into business_partner (company_id, code, name, is_supplier) values (${co.id}, 'TO-SUP', 'TO supplier', true) returning id`;
  const [tier] = await sql`select id, discount_pct::float as pct from member_tier where company_id = ${co.id} and is_active order by discount_pct desc limit 1`;
  const [cust] = await sql`insert into business_partner (company_id, code, name, is_customer, payment_terms_days, member_card_id, member_tier_id)
     values (${co.id}, 'TO-CUST', 'TO member', true, 0, 'M-TO1', ${tier?.id ?? null}) returning id`;
  const [{ today, yesterday }] = await sql`select to_char(fn_shop_today(), 'YYYY-MM-DD') as today, to_char(fn_shop_today() - 1, 'YYYY-MM-DD') as yesterday`;
  const IMEI = ["490154203237518", "490154203237526"];
  await P.postGoodsReceipt({ companyId: co.id, partnerId: supp.id, locationId: loc.id, docDate: yesterday,
    lines: [{ itemId: PHONE, qty: 2, unitCost: 700_000, serials: IMEI }, { itemId: CASE, qty: 1, unitCost: 10_000 }] });
  const CASH = (await sql`select id from payment_channel where company_id = ${co.id} and code = 'CASH'`)[0].id;

  let n = 0;
  const sale = (lines, pay, extra = {}) => postTillSale({
    companyId: co.id, userId: null, locationId: loc.id, partnerId: null, salesmanId: null,
    priceIncludesTax: true, memo: null, attempt: `to-${++n}-${Date.now()}`,
    lines: lines.map((l) => ({ qty: 1, discountPct: 0, taxCodeId: null, ...l })),
    payments: [{ channelId: CASH, amount: pay }], ...extra }, tr);
  const doc = async (id) => (await sql`select doc_no, to_char(doc_date, 'YYYY-MM-DD') as day, memo, negative_stock_confirmed as short, negative_stock_reason as why
                                         from document where id = ${id}`)[0];
  const off = (no, day = today, tierKnown = true) => ({ offline: { soldOn: day, no, tierKnown } });

  console.log("  sold offline yesterday, sent today\n");
  const a = await sale([{ itemId: CASE, unitPrice: 30_000 }], 30_000, off("TABCD-00001", yesterday));
  const da = await doc(a.id);
  check("posts on the day it was sold", da.day === yesterday, `${da.day}`);
  check("  carries the POS receipt number", /POS receipt TABCD-00001, sold offline/.test(da.memo ?? ""), da.memo);
  check("  in stock, so not marked short", da.short === false);

  console.log("\n  the books are short: it posts and says so\n");
  // As the POS action does: the flag is written in the posting's own transaction.
  const b = await sale([{ itemId: CASE, qty: 3, unitPrice: 30_000 }], 90_000, { ...off("TABCD-00002"),
    afterPost: (tx, r) => noteOfflineSale(co.id, { attempt: "to-short", no: "TABCD-00002", locationId: loc.id, cashierId: null,
      soldAt: new Date().toISOString(), sale: { payments: [{ amount: 90_000 }] }, documentId: r.id, flags: r.flags }, tx) });
  const db = await doc(b.id);
  check("a shortfall from an offline sale posts", !!b.id);
  check("  marked short, naming the receipt", db.short === true && /TABCD-00002/.test(db.why ?? ""), db.why);
  const [{ q }] = await sql`select fn_qty_on_hand(${co.id}, ${CASE}, ${loc.id})::float as q`;
  check("  the shelf shows what is missing", q === -3, `${q}`);
  const [flag] = await sql`select document_id, flags from till_offline_sale where company_id = ${co.id} and attempt = 'POS:to-short'`;
  check("  on the list to check, with the sale and the flag", flag?.document_id === b.id && flag.flags.join() === "short");
  const online = await refused(() => sale([{ itemId: CASE, unitPrice: 30_000 }], 30_000));
  check("  an online sale is still refused when short", online != null, online ?? "posted");

  console.log("\n  goods an order holds\n");
  const CABLE = await mk("003", "TO cable", false);
  await P.postGoodsReceipt({ companyId: co.id, partnerId: supp.id, locationId: loc.id, docDate: yesterday, lines: [{ itemId: CABLE, qty: 5, unitCost: 1_000 }] });
  const so = await P.postSalesOrder({ companyId: co.id, partnerId: cust.id, locationId: loc.id, docDate: today, lines: [{ itemId: CABLE, qty: 4, unitPrice: 5_000 }] });
  check("the free one sells", !!(await sale([{ itemId: CABLE, unitPrice: 5_000 }], 5_000)).id);
  const taken = await refused(() => sale([{ itemId: CABLE, unitPrice: 5_000 }], 5_000));
  check("the order's is refused at the POS, naming the order", taken?.includes(so.docNo), taken ?? "posted");
  const gone = await sale([{ itemId: CABLE, unitPrice: 5_000 }], 5_000, { ...off("TABCD-00009") });
  check("sold offline it stands, and is flagged", gone.flags?.join() === "reserved" && (await doc(gone.id)).short === false, gone.flags);

  console.log("\n  sent twice\n");
  const attempt = `to-twice-${Date.now()}`;
  const once = await sale([{ itemId: PHONE, unitPrice: 1_000_000, serials: [IMEI[0]] }], 1_000_000, { ...off("TABCD-00003"), attempt });
  const again = await sale([{ itemId: PHONE, unitPrice: 1_000_000, serials: [IMEI[0]] }], 1_000_000, { ...off("TABCD-00003"), attempt });
  const [{ c }] = await sql`select count(*)::int as c from document where reference = ${"POS:" + attempt}`;
  check("the second send is answered with the first sale", again.id === once.id && c === 1, `${c} sales`);

  console.log("\n  the same phone sold on two tills\n");
  const twice = await refused(() => sale([{ itemId: PHONE, unitPrice: 1_000_000, serials: [IMEI[0]] }], 1_000_000, off("TWXYZ-00001")));
  check("a phone already sold is refused, for a person to sort out", twice != null, twice ?? "posted");

  console.log("\n  the list of offline sales to check (0279)\n");
  const base = { no: "TWXYZ-00001", locationId: loc.id, cashierId: null, soldAt: new Date().toISOString(),
                 sale: { payments: [{ amount: 600_000 }, { amount: 400_000 }], lines: [] } };
  const row = async (k) => (await sql`select total::float as total, problem, document_id, flags from till_offline_sale
                                       where company_id = ${co.id} and attempt = ${"POS:" + k}`)[0];
  await noteOfflineSale(co.id, { ...base, attempt: "to-kept", problem: twice });
  const kept = await row("to-kept");
  check("a refused sale is kept whole, with why", kept?.problem === twice && kept.total === 1_000_000 && kept.document_id === null, JSON.stringify(kept));
  await noteOfflineSale(co.id, { ...base, attempt: "to-kept", documentId: b.id, flags: ["short"] });
  const later = await row("to-kept");
  check("  posted later with a flag: the same row, now with the sale", later?.document_id === b.id && later.problem === null && later.flags.join() === "short");
  await noteOfflineSale(co.id, { ...base, attempt: "to-clean", problem: "x" });
  await noteOfflineSale(co.id, { ...base, attempt: "to-clean", documentId: a.id, flags: [] });
  check("a clean post takes it off the list", !(await row("to-clean")));

  if (tier?.pct > 0) {
    console.log(`\n  a member whose tier the till could not see (${tier.pct}%)\n`);
    const unseen = await sale([{ itemId: PHONE, unitPrice: 1_000_000, serials: [IMEI[1]] }], 1_000_000, { partnerId: cust.id, ...off("TABCD-00004", today, false) });
    const [{ total }] = await sql`select gross_total::float as total from document where id = ${unseen.id}`;
    check("priced as on the receipt, without the tier discount", total === 1_000_000, `${total}`);
  } else console.log("\n  (no tier with a discount on this database: tier check skipped)");
} catch (e) {
  bad++;
  console.error(e);
} finally {
  await resetTransactions(sql).catch(() => {});
  await cleanMasters().catch((e) => console.error(e));
  await releaseTestLock(sql);
  await sql.end();
  console.log(bad ? `\n  ${bad} failed\n` : "\n  all passed\n");
  process.exit(bad ? 1 : 0);
}
