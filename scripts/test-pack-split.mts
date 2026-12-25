/** Stock read in boxes, packs and pieces. No database: npx tsx scripts/test-pack-split.mts */
import assert from "node:assert/strict";
import { packSplit, packSteps } from "../lib/pack-split";

const box = [{ code: "PKT", factor: 6 }, { code: "BOX", factor: 30 }];
assert.equal(packSplit(100, box, "PCS"), "3 BOX · 1 PKT · 4 PCS");
assert.equal(packSplit(30, box, "PCS"), "1 BOX");
assert.equal(packSplit(5, box, "PCS"), null);
assert.equal(packSplit(-30, box, "PCS"), null);
assert.equal(packSplit(100, box.slice(0, 1), "PCS"), "16 PKT · 4 PCS");
assert.equal(packSteps(box, "PCS"), "1 BOX = 5 PKT = 30 PCS");
assert.equal(packSteps([{ code: "CTN", factor: 24 }, { code: "TRAY", factor: 10 }], "PCS"), "1 CTN = 24 PCS");
assert.equal(packSteps([], "PCS"), null);
console.log("ok");
