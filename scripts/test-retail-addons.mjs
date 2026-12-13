// Retail add-ons (0271): member tiers and points, offers at the till, gift
// cards and the shift close.
//
//   ALLOW_DESTRUCTIVE_TESTS=1 npx tsx --env-file=.env.test scripts/test-retail-addons.mjs
//
// Empties the transaction tables: a local database or one named DEV only.
// Makes its own items and customer (codes 97…, RA-…) and removes them.

import postgres from "postgres";
import { takeTestLock, releaseTestLock } from "./test-lock.mjs";
import { resetTransactions } from "./test-reset.mjs";

const url = process.env.DATABASE_URL;
const sql = postgres(url, { ssl: url.includes("localhost") ? false : "require", prepare: !url.includes("-pooler."), onnotice: () => {}, max: 1 });
await takeTestLock(sql, "test-retail-addons.mjs");
const P = await import("../lib/posting.ts");
const { postTillSale } = await import("../lib/pos-sale.ts");
const M = await import("../lib/members.ts");
const G = await import("../lib/gift-cards.ts");
const S = await import("../lib/till-shift.ts");

let bad = 0;
const check = (label, ok, detail = "") => { if (!ok) bad++; console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? "  " + detail : ""}`); };
const section = (s) => console.log(`\n  ${s}\n`);
const n = (v) => Number(v ?? 0);
const near = (a, b) => Math.abs(n(a) - n(b)) < 0.01;
const tr = (k, v) => `${k}${v ? " " + JSON.stringify(v) : ""}`;
const refused = async (f) => { try { await f(); return null; } catch (e) { return String(e.message ?? e); } };

let co;
const cleanMasters = async () => {
  if (!co) return;
  await sql`delete from promotion_item where company_id = ${co.id} and promotion_id in (select id from promotion where code like 'RA-%')`;
  await sql`delete from promotion where company_id = ${co.id} and code like 'RA-%'`;
  await sql`delete from item where company_id = ${co.id} and code like '97%'`;
  await sql`delete from item_group where company_id = ${co.id} and segment = '97'`;
  await sql`delete from business_partner where company_id = ${co.id} and code in ('RA-SUP', 'RA-CUST')`;
};
try {
  [co] = await sql`select id, name from company order by created_at limit 1`;
  const disposable = url.includes("localhost") || /\bDEV\b/i.test(String(co.name));
  if (!disposable || process.env.ALLOW_DESTRUCTIVE_TESTS !== "1") {
    throw new Error(`This suite empties the transaction tables: a local or DEV database only, with ALLOW_DESTRUCTIVE_TESTS=1.`);
  }
  console.log(`\n  ${co.name}`);
  await resetTransactions(sql);
  await sql`delete from gift_card where company_id = ${co.id}`;
  await sql`delete from till_shift where company_id = ${co.id}`;
  await sql`update number_series set next_value = 1`;
  await cleanMasters();

  const [loc] = await sql`select id from location where company_id = ${co.id} and is_stock_location and not is_quarantine and not is_transit and is_active order by code limit 1`;
  const [grp] = await sql`insert into item_group (company_id, segment, code, name) values (${co.id}, '97', 'x', 'Retail add-on test') returning id`;
  const [uom] = await sql`select id from uom where company_id = ${co.id} limit 1`;
  const mk = async (serial, name) => (await sql`insert into item (company_id, item_group_id, serial, code, name, base_uom_id)
     values (${co.id}, ${grp.id}, ${serial}, 'x', ${name}, ${uom.id}) returning id`)[0].id;
  const PHONE = await mk("001", "RA phone"), CASE = await mk("002", "RA case"), CHG = await mk("003", "RA charger");
  const [supp] = await sql`insert into business_partner (company_id, code, name, is_supplier) values (${co.id}, 'RA-SUP', 'RA supplier', true) returning id`;
  const [silver] = await sql`select id from member_tier where company_id = ${co.id} and code = 'SILVER'`;
  const [cust] = await sql`insert into business_partner (company_id, code, name, is_customer, payment_terms_days, member_card_id, member_tier_id)
     values (${co.id}, 'RA-CUST', 'RA member', true, 0, 'M-RA1', ${silver.id}) returning id`;
  const today = (await sql`select to_char(fn_shop_today(), 'YYYY-MM-DD') as d`)[0].d;
  await P.postGoodsReceipt({ companyId: co.id, partnerId: supp.id, locationId: loc.id, docDate: today,
    lines: [{ itemId: PHONE, qty: 10, unitCost: 700_000 }, { itemId: CASE, qty: 10, unitCost: 10_000 }, { itemId: CHG, qty: 10, unitCost: 50_000 }] });
  const [promo] = await sql`select id from foc_reason where company_id = ${co.id} and applies_to = 'SALE' order by (code = 'PROMOTION') desc limit 1`;
  const offer = async (code, x) => (await sql`insert into promotion ${sql({ company_id: co.id, code, name: code, valid_from: today, is_active: true, ...x })} returning id`)[0].id;
  const AMT = await offer("RA-AMT", { kind: "AMOUNT_OFF", item_id: PHONE, amount_off: 20_000 });
  const BG = await offer("RA-BG", { kind: "BUY_GET", item_id: PHONE, buy_qty: 1, free_qty: 1, get_item_id: CASE });
  const CASH = (await sql`select id from payment_channel where company_id = ${co.id} and code = 'CASH'`)[0].id;
  const pts = (await sql`select fn_system_account(${co.id}, 'LOYALTY_POINTS_OUTSTANDING') as a`)[0].a;
  const cards = (await sql`select fn_system_account(${co.id}, 'GIFT_CARDS_OUTSTANDING') as a`)[0].a;
  const bal = async (a) => n((await sql`select coalesce(sum(base_amount), 0) as v from journal_line where account_id = ${a}`)[0].v);

  const sale = (lines, extra = {}) => postTillSale({
    companyId: co.id, userId: null, locationId: loc.id, partnerId: cust.id, salesmanId: null,
    priceIncludesTax: true, memo: null, attempt: Math.random().toString(36).slice(2),
    lines: lines.map((l) => ({ qty: 1, discountPct: 0, taxCodeId: null, ...l })), payments: [], ...extra }, tr);

  section("offers and the member's tier");
  const a = await sale([{ itemId: PHONE, unitPrice: 1_000_000 }, { itemId: CASE, unitPrice: 50_000, focReasonId: promo.id, promotionId: BG }],
    { payments: [{ channelId: CASH, amount: 980_000 }] });
  const la = await sql`select item_id, net_amount::float as net, offer_discount_amount::float as offer, member_discount_amount::float as member, promotion_id
                         from document_line where document_id = ${a.id} order by line_no`;
  check("the phone that earned a free case takes no other offer; Silver 2% off: 980,000", near(la[0].net, 980_000) && near(la[0].offer, 0) && near(la[0].member, 20_000), JSON.stringify(la[0]));
  check("the free case is recorded under its offer", la[1].promotion_id === BG);
  check("points earned: 2 per 1,000 of 980,000 = 1,960", near(await M.pointsHeld(sql, co.id, cust.id), 1960));
  check("a second free case for one phone is refused",
    /earns 1/.test((await refused(() => sale([{ itemId: PHONE, unitPrice: 1_000_000 }, { itemId: CASE, qty: 2, unitPrice: 50_000, focReasonId: promo.id, promotionId: BG }],
      { payments: [{ channelId: CASH, amount: 980_000 }] }))) ?? ""));

  const b = await sale([{ itemId: PHONE, unitPrice: 1_000_000 }], { points: 1960, payments: [{ channelId: CASH, amount: 958_440 }] });
  const [lb] = await sql`select net_amount::float as net, offer_discount_amount::float as offer, member_discount_amount::float as member, promotion_id from document_line where document_id = ${b.id}`;
  check("20,000 off the phone, then Silver 2%: 960,400", near(lb.net, 960_400) && near(lb.offer, 20_000) && near(lb.member, 19_600) && lb.promotion_id === AMT, JSON.stringify(lb));
  const [ob] = await sql`select outstanding::float as o from v_open_item where document_id = ${b.id}`;
  check("paid in full by 1,960 points and 958,440 cash", near(ob?.o ?? 0, 0));
  check("points: 1,960 spent, 1,916 earned on what was paid in money", near(await M.pointsHeld(sql, co.id, cust.id), 1916));
  check("more points than held are refused",
    /pointsShort/.test((await refused(() => sale([{ itemId: CHG, unitPrice: 100_000 }], { points: 5000, payments: [{ channelId: CASH, amount: 93_000 }] }))) ?? ""));

  // A bill for a sales order charges the order's terms: no offer, no member discount on top.
  const so = await P.postSalesOrder({ companyId: co.id, partnerId: cust.id, locationId: loc.id, docDate: today,
    lines: [{ itemId: PHONE, qty: 1, unitPrice: 1_000_000 }] });
  const [sol] = await sql`select id from document_line where document_id = ${so.id}`;
  const billed = await P.postSalesInvoice({ companyId: co.id, partnerId: cust.id, locationId: loc.id, docDate: today, retailPerks: true,
    lines: [{ itemId: PHONE, qty: 1, unitPrice: 1_000_000, sourceLineId: sol.id }] });
  const [lo] = await sql`select net_amount::float as net, offer_discount_amount::float as offer, member_discount_amount::float as member from document_line where document_id = ${billed.id}`;
  check("an order's bill keeps the order's price: no offer, no member discount", near(lo.net, 1_000_000) && near(lo.offer, 0) && near(lo.member, 0), JSON.stringify(lo));
  await P.voidDocument({ documentId: billed.id, reason: "test", goodsBack: true });
  check("a free item under an offer is refused on an order's bill",
    /given at the till/.test((await refused(() => P.postSalesInvoice({ companyId: co.id, partnerId: cust.id, locationId: loc.id, docDate: today, retailPerks: true,
      lines: [{ itemId: PHONE, qty: 1, unitPrice: 1_000_000, sourceLineId: sol.id },
              { itemId: CASE, qty: 1, unitPrice: 0, focReasonId: promo.id, promotionId: BG }] }))) ?? ""));

  await P.voidDocument({ documentId: b.id, reason: "test", goodsBack: true });
  check("voiding the sale gives back the points it used and takes back the points it earned", near(await M.pointsHeld(sql, co.id, cust.id), 1960));

  section("gift cards");
  const before = await bal(cards);
  const g = await G.sellGiftCard({ companyId: co.id, userId: null, locationId: loc.id, value: 100_000, channelId: CASH, reference: null, months: 12, buyerPartnerId: null, buyerName: "Ma Test" });
  check("selling a card owes 100,000 on Gift Cards Outstanding, no sale", near(await bal(cards) - before, -100_000) && /^GC-\d{8}$/.test(g.code), g.code);
  const walk = (lines, extra) => sale(lines, { partnerId: null, ...extra });
  await walk([{ itemId: CHG, unitPrice: 60_000 }], { giftCards: [{ code: g.code, amount: 60_000 }] });
  const [card] = await G.giftCards(sql, co.id, g.code);
  check("spending 60,000 leaves 40,000 on the card", near(card.balance, 40_000) && card.status === "ACTIVE");
  check("spending more than is left is refused",
    /has 40,000 left/.test((await refused(() => walk([{ itemId: CHG, unitPrice: 60_000 }], { giftCards: [{ code: g.code, amount: 60_000 }] }))) ?? ""));
  await sql`update gift_card set expires_on = fn_shop_today() - 1 where id = ${g.id}`;
  await G.expireGiftCards(co.id);
  const [gone] = await G.giftCards(sql, co.id, g.code);
  check("an expired card's 40,000 moves to income once", gone.status === "EXPIRED" && near(gone.expired_amount, 40_000) && near(await bal(cards) - before, 0));
  await G.expireGiftCards(co.id);
  check("expiring again moves nothing more", near(await bal(cards) - before, 0));

  section("tiers");
  await sql`update loyalty_setting set reviewed_for = null where company_id = ${co.id}`;
  await M.reviewTiers(co.id);
  const [t1] = await sql`select t.code from business_partner bp join member_tier t on t.id = bp.member_tier_id where bp.id = ${cust.id}`;
  check("spent under 5,000,000 in 12 months: back to Member", t1?.code === "MEMBER", t1?.code);
  await sql`update business_partner set member_tier_id = ${silver.id}, member_tier_locked = true where id = ${cust.id}`;
  await M.reviewTiers(co.id, true);
  const [t2] = await sql`select t.code from business_partner bp join member_tier t on t.id = bp.member_tier_id where bp.id = ${cust.id}`;
  check("a tier set by hand stays", t2?.code === "SILVER");

  section("shift close");
  const z = await S.shiftReport(sql, co.id, loc.id);
  check("the drawer should hold what the cash account holds", near(z.expected, await bal(z.accountId)), `${z.expected}`);
  check("the Z report counts the sales", z.bills >= 2 && z.takings.length > 0, JSON.stringify(z.takings));
  const target = Math.floor((z.expected - 500) / 50) * 50;
  const counts = {}; let left = target;
  for (const note of S.NOTES) { counts[note] = Math.floor(left / note); left -= counts[note] * note; }
  check("a gap with no reason is refused",
    /Say why/.test((await refused(() => S.closeShift({ companyId: co.id, userId: null, isManager: false, locationId: loc.id, counts, note: null, takeOut: null }))) ?? ""));
  const closed = await S.closeShift({ companyId: co.id, userId: null, isManager: false, locationId: loc.id, counts, note: "test short", takeOut: null });
  check("short by the gap, booked to Cash Excess/ Deficit; the cash account now holds what was counted",
    near(closed.counted, target) && near(await bal(z.accountId), target), `gap ${closed.gap}`);
  const z2 = await S.shiftReport(sql, co.id, loc.id);
  check("the next shift starts from what was counted", near(z2.floatIn, target) && z2.bills === 0, JSON.stringify({ f: z2.floatIn, target, b: z2.bills, from: z2.from, cin: z2.cashIn, cout: z2.cashOut }));
  check("a gap over 10,000 needs a manager",
    /needs a manager/.test((await refused(() => S.closeShift({ companyId: co.id, userId: null, isManager: false, locationId: loc.id, counts: {}, note: "x", takeOut: null }))) ?? ""));
} catch (e) {
  bad++;
  console.error(e);
} finally {
  await resetTransactions(sql).catch(() => {});
  await sql`delete from gift_card where company_id = ${co?.id}`.catch(() => {});
  await sql`delete from till_shift where company_id = ${co?.id}`.catch(() => {});
  await cleanMasters().catch((e) => console.error(e));
  await releaseTestLock(sql);
  await sql.end();
  console.log(bad ? `\n  ${bad} failed\n` : "\n  all passed\n");
  process.exit(bad ? 1 : 0);
}
