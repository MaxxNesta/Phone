// The voucher discount's arithmetic and the import's per-unit rule (2026-12-02). No database.
//   npx tsx scripts/check-voucher-discount.mts
import assert from "node:assert/strict";
import { priceLines } from "../lib/discount";
import { itemDiscounts } from "../lib/import-sales-invoices";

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
// A numeric remark that is not a discount does not add up, so the total is spread instead.
const spread = itemDiscounts([{ qty: 1, amount: 3_000_000, discountEach: 3_545_000 }, { qty: 1, amount: 1_000_000, discountEach: null }], 40_000);
assert.equal(spread.reduce((a, b) => a + b, 0), 40_000);
assert.deepEqual(spread, [30_000, 10_000]);
assert.deepEqual(itemDiscounts([{ qty: 2, amount: 100, discountEach: 5 }], 0), [0]);

console.log("voucher discount: all checks pass");
