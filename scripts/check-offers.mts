// npx tsx scripts/check-offers.mts — the offer rules (lib/offers.ts) and the
// offer and member stages of priceLines, without a database.
import assert from "node:assert/strict";
import { applyOffers, type Offer } from "../lib/offers.ts";
import { priceLines } from "../lib/discount.ts";

const base = { item_id: null, item_group_id: null, discount_pct: null, amount_off: null, bundle_price: null,
  buy_qty: null, free_qty: null, get_item_id: null, members_only: false, min_rank: null, bundle: [] } as const;
const o = (x: Partial<Offer> & Pick<Offer, "id" | "kind">): Offer => ({ ...base, code: x.id, name: x.id, ...x }) as Offer;

const phone = { itemId: "PHONE", itemGroupId: "PHONES", qty: 1, unitPrice: 2_000_000, free: false };
const charger = { itemId: "CHG", itemGroupId: "ACC", qty: 1, unitPrice: 300_000, free: false };
const kase = { itemId: "CASE", itemGroupId: "ACC", qty: 1, unitPrice: 200_000, free: false };

// Money off each unit, and the better of two offers wins.
{
  const r = applyOffers([{ ...phone, qty: 2 }], [
    o({ id: "AMT", kind: "AMOUNT_OFF", item_id: "PHONE", amount_off: 20_000 }),
    o({ id: "PCT", kind: "PCT_OFF", item_group_id: "PHONES", discount_pct: 1 }),
  ], null);
  assert.equal(r.lines[0].offerId, "AMT");
  assert.equal(r.lines[0].amount, 40_000);
}

// A bundle beats the singles on its units, spread by price, adding up exactly.
{
  const r = applyOffers([phone, charger, kase], [
    o({ id: "KIT", kind: "BUNDLE", bundle_price: 2_300_000, bundle: [{ item_id: "PHONE", qty: 1 }, { item_id: "CHG", qty: 1 }, { item_id: "CASE", qty: 1 }] }),
    o({ id: "ACC5", kind: "PCT_OFF", item_group_id: "ACC", discount_pct: 5 }),
  ], null);
  assert.deepEqual(r.lines.map((l) => l.offerId), ["KIT", "KIT", "KIT"]);
  assert.equal(r.lines.reduce((t, l) => t + l.amount, 0), 200_000);
}

// Members only, from Gold up.
{
  const gold = o({ id: "G5", kind: "PCT_OFF", item_group_id: "ACC", discount_pct: 5, members_only: true, min_rank: 3 });
  assert.equal(applyOffers([charger], [gold], null).lines[0].offerId, null);
  assert.equal(applyOffers([charger], [gold], { rank: 2 }).lines[0].offerId, null);
  assert.equal(applyOffers([charger], [gold], { rank: 3 }).lines[0].amount, 15_000);
}

// Buy a phone, get a case free: suggested, claimed, and not claimed twice.
{
  const bg = o({ id: "BG", kind: "BUY_GET", item_id: "PHONE", buy_qty: 1, free_qty: 1, get_item_id: "CASE" });
  const pct = o({ id: "P1", kind: "PCT_OFF", item_id: "PHONE", discount_pct: 1 });
  const none = applyOffers([phone], [bg, pct], null);
  assert.deepEqual(none.suggestions, [{ offerId: "BG", offerName: "BG", itemId: "CASE", qty: 1 }]);
  assert.equal(none.lines[0].offerId, "P1"); // nothing claimed yet: the phone keeps its own offer
  const claimed = applyOffers([phone, { ...kase, free: true, claim: "BG" }], [bg, pct], null);
  assert.equal(claimed.problem, null);
  assert.equal(claimed.suggestions.length, 0);
  assert.equal(claimed.lines[0].offerId, null); // the unit that earned the case takes no other offer
  assert.equal(claimed.lines[1].offerId, "BG");
  const twice = applyOffers([phone, { ...kase, qty: 2, free: true, claim: "BG" }], [bg], null);
  assert.match(twice.problem ?? "", /earns 1/);
  const wrong = applyOffers([phone, { ...charger, free: true, claim: "BG" }], [bg], null);
  assert.match(wrong.problem ?? "", /not the one/);
}

// priceLines: typed discount, then the offer, then the member's tier, then the bands.
{
  const p = priceLines([{ itemId: "PHONE", qty: 1, unitPrice: 1_000_000, discountPct: 10, offerAmount: 50_000, offerId: "X", memberPct: 2 }], [], 0);
  const l = p.lines[0];
  assert.equal(l.itemDiscountAmount, 100_000);
  assert.equal(l.offerDiscountAmount, 50_000);
  assert.equal(l.memberDiscountAmount, 17_000);
  assert.equal(l.net, 833_000);
  // An offer never takes a line below zero.
  const capped = priceLines([{ itemId: "A", qty: 1, unitPrice: 10_000, discountPct: 0, offerAmount: 50_000 }], [], 0);
  assert.equal(capped.lines[0].net, 0);
}

console.log("offers: ok");
