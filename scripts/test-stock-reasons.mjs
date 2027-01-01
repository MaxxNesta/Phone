// Self-check for lib/stock-reasons.ts (no database): npx tsx scripts/test-stock-reasons.mjs
import assert from "node:assert/strict";
const { stockReasons, realGap } = await import("../lib/stock-reasons.ts");
const roles = { cogsId: "cogs", heldId: "held" };
const mv = (o) => ({ account_id: null, code: null, name: null, account_type: null, voided: false, into_stock: 0, out_of_stock: 0, entries: 1, ...o });
const { additions, releases } = stockReasons([
  mv({ source_type: "GOODS_RECEIPT", into_stock: 1000, entries: 5 }),
  mv({ source_type: "GOODS_RECEIPT", voided: true, out_of_stock: 300, entries: 7 }),
  mv({ source_type: "SALES_INVOICE", account_id: "cogs", out_of_stock: 500, entries: 40 }),
  mv({ source_type: "SALES_INVOICE", voided: true, into_stock: 20, entries: 2 }),
  mv({ source_type: "SALES_RETURN", into_stock: 10 }),
  mv({ source_type: "STOCK_ADJUSTMENT", out_of_stock: 15, entries: 3 }),
  mv({ source_type: "JOURNAL_VOUCHER", into_stock: 50 }),
], roles);
const byKey = (list) => Object.fromEntries(list.map((r) => [r.key, r]));
const out = byKey(releases), inn = byKey(additions);
assert.equal(out["void-GOODS_RECEIPT"].label, "7 voided goods receipts");
assert.equal(out["void-GOODS_RECEIPT"].isCogs, false);
assert.equal(out["void-GOODS_RECEIPT"].attention, true);
assert.equal(out.counter.label, "Sales invoices"); assert.equal(out.counter.isCogs, true);
assert.equal(out.writeoff.attention, true); assert.equal(out.writeoff.isCogs, false);
assert.equal(inn["void-SALES_INVOICE"].label, "2 voided sales");
assert.equal(inn["cust-return"].label, "Returned by customers");
assert.equal(inn["journal-in"].label, "1 manual journal entry");
assert.equal(releases[0].key, "counter", "largest first");
// A carton split in three, 3,080 pieces at 666.6667 (wholesale, 2027-01-01): rounding, not a fault.
assert.equal(realGap(0.14, 4928), 0); assert.equal(realGap(-0.99, 0), 0);
assert.equal(realGap(4.9, 100000), 0, "many pieces, more rounding");
assert.equal(realGap(1.5, 4928), 1.5); assert.equal(realGap(-2000, 100000), -2000, "a real difference always shows");
console.log("stock-reasons: all checks pass");
