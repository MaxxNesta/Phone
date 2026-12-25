/** Stock read in boxes, packs and pieces. No database: npx tsx scripts/test-pack-split.mts */
import assert from "node:assert/strict";
import { packSplit, packSteps, unitCounts } from "../lib/pack-split";

const box = [{ code: "PKT", factor: 6 }, { code: "BOX", factor: 30 }];
assert.equal(packSplit(100, box, "PCS"), "3 BOX · 1 PKT · 4 PCS");
assert.equal(packSplit(30, box, "PCS"), "1 BOX");
assert.equal(packSplit(5, box, "PCS"), null);
assert.equal(packSplit(-30, box, "PCS"), null);
assert.equal(packSplit(100, box.slice(0, 1), "PCS"), "16 PKT · 4 PCS");
assert.equal(packSteps(box, "PCS"), "1 BOX = 5 PKT = 30 PCS");
assert.equal(packSteps([{ code: "CTN", factor: 24 }, { code: "TRAY", factor: 10 }], "PCS"), "1 CTN = 24 PCS");
assert.equal(packSteps([], "PCS"), null);
const ctn = [{ code: "CTN", factor: 24 }, { code: "BOX", factor: 12 }];
const bought = [{ qty: 48, factor: 24 }, { qty: 36, factor: 12 }, { qty: 10, factor: 1 }];
assert.deepEqual(unitCounts(bought, ctn, "PCS"), { CTN: 2, BOX: 3, PCS: 10 }, "as it was bought");
assert.deepEqual(unitCounts([{ qty: 38, factor: 24 }, ...bought.slice(1)], ctn, "PCS"), { CTN: 1, BOX: 4, PCS: 12 }, "an opened carton");
assert.deepEqual(unitCounts([{ qty: 94, factor: null }], ctn, "PCS"), { CTN: 3, BOX: 1, PCS: 10 }, "nobody said which pack");
assert.deepEqual(unitCounts([{ qty: -5, factor: null }], ctn, "PCS"), { PCS: -5 }, "below zero stays in pieces");
assert.deepEqual(unitCounts([], ctn, "PCS"), {});
console.log("ok");
