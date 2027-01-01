// Units of one product typed side by side: each is its own line (lib/unit-lines.ts).  npx tsx scripts/test-unit-lines.mts
import assert from "node:assert/strict";
import { linesOfItem, together, unitQty, withUnitQty } from "../lib/unit-lines";

type L = { key: number; itemId: string; qty: string; uomId?: string; sourceLineId?: string };
const mine = (l: L) => !l.sourceLineId;
const lines: L[] = [
  { key: 1, itemId: "a", qty: "3" }, { key: 2, itemId: "b", qty: "1" }, { key: 3, itemId: "a", qty: "2", uomId: "box" },
  { key: 4, itemId: "a", qty: "5", uomId: "pkt", sourceLineId: "order" },
];
const own = linesOfItem(lines, "a", mine);
assert.deepEqual(own.map((l) => l.key), [1, 3], "an order's line is left alone");
assert.equal(unitQty(own, "box"), "2"); assert.equal(unitQty(own, ""), "3"); assert.equal(unitQty(own, "pkt"), "");
assert.equal(withUnitQty(lines, own, "box", "7", false)![2].qty, "7");
assert.equal(withUnitQty(lines, own, "pkt", "1", true), null, "a unit with no line yet: the form adds one");
assert.equal(withUnitQty(lines, own, "pkt", "", true), lines, "nothing typed, nothing added");
assert.equal(withUnitQty(lines, own, "box", "", false)!.length, 4, "still typing: the line stays");
assert.deepEqual(withUnitQty(lines, own, "box", "0", true)!.map((l) => l.key), [1, 2, 4], "emptied, it goes");
const last = lines.slice(0, 2);
assert.equal(withUnitQty(last, linesOfItem(last, "a", mine), "", "0", true)!.length, 2, "the product's last line stays");
assert.deepEqual(together(lines, "a", mine).map((l) => l.key), [1, 3, 2, 4]);
console.log("unit lines: all passed");
