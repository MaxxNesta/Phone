// The voucher discount's arithmetic and the import's per-unit rule (2026-12-02). No database.
//   npx tsx scripts/check-voucher-discount.mts
import assert from "node:assert/strict";
import { priceLines } from "../lib/discount";
import { itemDiscounts, discountIssues } from "../lib/import-sales-invoices";

const lines = [
  { itemId: "a", qty: 1, unitPrice: 5_870_000, discountPct: 0, discountAmount: null },
  { itemId: "b", qty: 2, unitPrice: 650_000, discountPct: 0, discountAmount: 40_000 },
];

// No voucher: nothing changes.
const none = priceLines(lines, [], 0);
assert.equal(none.voucher, 0);
assert.equal(none.total, 7_130_000);

// An amount: taken after the line discount, spread by what each line still charges, exact to the kyat.
const amt = priceLines(lines, [], 0, { amount: 100_000 });
assert.equal(amt.voucher, 100_000);
assert.equal(amt.lines.reduce((s, l) => s + l.invoiceDiscountAmount, 0), 100_000);
assert.equal(amt.total, 7_030_000);
assert.equal(amt.lines[1].itemDiscountAmount, 40_000, "the line's own discount stays its own");
assert.ok(amt.lines[0].invoiceDiscountAmount > amt.lines[1].invoiceDiscountAmount, "the bigger line carries more");

// A rate: of what is left after the lines' own discounts.
const pct = priceLines(lines, [], 0, { pct: 5 });
assert.equal(pct.voucher, 356_500);
assert.equal(pct.total, 7_130_000 - 356_500);

// Capped at the goods.
const cap = priceLines(lines, [], 0, { amount: 99_000_000 });
assert.equal(cap.voucher, 7_130_000);
assert.equal(cap.total, 0);

// Import: the Type column (per unit) when it adds up; else spread by amount.
assert.deepEqual(itemDiscounts([
  { qty: 3, amount: 7_200_000, discountEach: 30_000 }, { qty: 7, amount: 16_800_000, discountEach: 30_000 },
  { qty: 7, amount: 24_920_000, discountEach: 50_000 }, { qty: 3, amount: 10_680_000, discountEach: 50_000 },
], 800_000), [90_000, 210_000, 350_000, 150_000]);
// A Type column that does not add up is refused (2026-12-13), never spread over every line.
const zero = { offers: 0, memberDiscount: 0 };
const bad = discountIssues([{ qty: 1, discountEach: 3_545_000 }, { qty: 1, discountEach: null }], { itemDiscount: 40_000, ...zero });
assert.equal(bad.length, 1);
assert.match(bad[0].message, /adds up to 3,545,000, but the Item Discount is 40,000/);
assert.deepEqual(discountIssues([{ qty: 3, discountEach: 30_000 }, { qty: 1, free: true, discountEach: 9 }], { itemDiscount: 90_000, ...zero }), []);
assert.deepEqual(discountIssues([{ qty: 1, discountEach: null }], { itemDiscount: 0, ...zero }), []);
// Offers or a member discount (only in this app's own export) cannot be put back on their lines.
assert.deepEqual(discountIssues([], { itemDiscount: 0, offers: 2_500, memberDiscount: 950 }).map((i) => i.field), ["Offers", "Member discount"]);
assert.deepEqual(itemDiscounts([{ qty: 2, amount: 100, discountEach: 5 }], 0), [0]);

// An offer and a quantity band never stack: the line takes whichever costs the customer less.
const band = (pct: number) => [{ id: "q", code: "Q2", name: "Buy 2+", basis: "QUANTITY" as const, min_value: 2, max_value: null, discount_pct: pct, item_id: null, item_group_id: null }];
const kb = [{ itemId: "k", qty: 2, unitPrice: 50_000, discountPct: 0, discountAmount: null, offerAmount: 10_000, offerId: "o" }];
const offerWins = priceLines(kb, band(5), 0);      // offer 10,000 beats 5% (5,000)
assert.equal(offerWins.lines[0].offerDiscountAmount, 10_000);
assert.equal(offerWins.lines[0].volumeDiscountAmount, 0);
assert.equal(offerWins.total, 90_000);
const bandWins = priceLines(kb, band(20), 0);      // 20% (20,000) beats the offer
assert.equal(bandWins.lines[0].offerDiscountAmount, 0);
assert.equal(bandWins.lines[0].offerId, null);
assert.equal(bandWins.lines[0].volumeDiscountAmount, 20_000);
assert.equal(bandWins.total, 80_000);
// No offer: the band applies after the member's tier, as before.
const member = priceLines([{ ...kb[0], offerAmount: 0, offerId: null, memberPct: 10 }], band(5), 0);
assert.equal(member.lines[0].memberDiscountAmount, 10_000);
assert.equal(member.lines[0].volumeDiscountAmount, 4_500);

console.log("voucher discount: all checks pass");
