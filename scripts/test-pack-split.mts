/** Stock read in boxes, packs and pieces. No database: npx tsx scripts/test-pack-split.mts */
import assert from "node:assert/strict";
import { canPack, convertUnits, heldUnits, packSplit, pickPlan, packSteps, shelfUnits, type ShelfEvent } from "../lib/pack-split";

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
const move = (qty: number, factor: number | null): ShelfEvent => ({ kind: "MOVE", qty, factor });
const on = (events: ShelfEvent[], packs = box) => shelfUnits(events, packs, "PCS");
const bought = [move(48, 24), move(36, 12), move(10, 1)];
assert.deepEqual(on(bought, ctn), { CTN: 2, BOX: 3, PCS: 10 }, "as it was bought");
assert.deepEqual(on([move(94, null)], ctn), { CTN: 3, BOX: 1, PCS: 10 }, "nobody said which pack");
assert.deepEqual(on([move(-5, null)], ctn), { PCS: -5 }, "below zero stays in pieces");
assert.deepEqual(on([], ctn), {});
// A box is 5 packs of 6.
const five = [move(150, 30), move(12, 6)];
assert.deepEqual(on(five), { BOX: 5, PKT: 2 });
assert.deepEqual(on([...five, move(-3, 1)]), { BOX: 5, PKT: 1, PCS: 3 }, "3 pieces open a pack, not a box");
assert.deepEqual(on([move(150, 30), move(-3, 1)]), { BOX: 4, PKT: 4, PCS: 3 }, "3 pieces with only boxes open one box and one pack");
assert.deepEqual(on([move(150, 30), move(10, 1), move(-3, 1)]), { BOX: 5, PCS: 7 }, "loose pieces go before a box is opened");
assert.deepEqual(on([...five, move(-30, 30), move(-3, 1)]), { BOX: 4, PKT: 1, PCS: 3 }, "a box and 3 pieces");
assert.deepEqual(on([move(48, 6), move(-30, 30)]), { PKT: 3 }, "a box sold with no box here is made up of packs");
assert.deepEqual(on([move(-5, 1), move(30, 30)]), { PKT: 4, PCS: 1 }, "a receipt first covers what was sold ahead of it");
assert.deepEqual(on([...five, { kind: "OPEN", factor: 30, into: 6, qty: 1 }]), { BOX: 4, PKT: 7 }, "one step down");
assert.deepEqual(on([...five, { kind: "OPEN", factor: 30, into: 1, qty: 1 }]), { BOX: 4, PKT: 2, PCS: 30 }, "all the way to pieces");
assert.deepEqual(on([...five, { kind: "OPEN", factor: 30, into: 6, qty: 5 }]), { PKT: 27 }, "every box");
assert.deepEqual(on([...five, { kind: "OPEN", factor: 30, into: 6, qty: 1 }, move(-150, 30)]), { PKT: 2 }, "what was opened still sells as boxes");
assert.deepEqual(on([move(48, 6), { kind: "PACK", factor: 30, qty: 1 }]), { BOX: 1, PKT: 3 }, "packed back");
assert.deepEqual(on([move(12, 6), { kind: "PACK", factor: 30, qty: 1 }]), { PKT: 2 }, "not enough to pack");
assert.deepEqual(on([move(48, 24), { kind: "OPEN", factor: 24, into: 10, qty: 2 }], [{ code: "CTN", factor: 24 }, { code: "TRAY", factor: 10 }]), { TRAY: 4, PCS: 8 }, "each carton leaves its own odd pieces");
assert.deepEqual(convertUnits({ BOX: 5, PKT: 2 }, { kind: "OPEN", factor: 30, into: 6, qty: 1 }, box, "PCS"), { BOX: 4, PKT: 7 }, "the preview is what the replay gives");
assert.equal(canPack({ BOX: 1, PKT: 8, PCS: 14 }, 30, box, "PCS"), 2);
// Handing over pieces from the shelf: what to take, or the one pack to open first.
const shelf = { BOX: 12, PKT: 3, PCS: 4 };
assert.deepEqual(pickPlan(64, shelf, box, "PCS"), { short: 0, open: null, take: [{ code: "BOX", qty: 2 }, { code: "PCS", qty: 4 }] });
assert.deepEqual(pickPlan(65, shelf, box, "PCS"), { short: 0, open: { code: "PKT", into: "PCS" }, take: [{ code: "BOX", qty: 2 }, { code: "PCS", qty: 5 }] }, "the smallest pack is opened");
assert.deepEqual(pickPlan(8, { BOX: 1 }, box, "PCS"), { short: 0, open: { code: "BOX", into: "PKT" }, take: null }, "then a packet has to be opened too");
assert.deepEqual(pickPlan(5, { BOX: 1 }, box, "PCS"), { short: 0, open: { code: "BOX", into: "PCS" }, take: [{ code: "PCS", qty: 5 }] });
assert.deepEqual(pickPlan(100, { BOX: 1 }, box, "PCS"), { short: 70, open: null, take: null });
// Whatever happens, the figures add up to the pieces.
const size: Record<string, number> = { BOX: 30, PKT: 6, PCS: 1 };
let seed = 7; const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
for (let run = 0; run < 400; run++) {
  const events: ShelfEvent[] = []; let total = 0;
  for (let k = 0; k < 25; k++) {
    const factor = [30, 6, 1][rnd(3)], what = rnd(5);
    if (what === 3) events.push({ kind: "OPEN", factor: 30, into: [6, 1][rnd(2)], qty: 1 + rnd(4) });
    else if (what === 4) events.push({ kind: "PACK", factor: [30, 6][rnd(2)], qty: 1 + rnd(4) });
    else { const qty = (what === 0 ? -1 : 1) * (1 + rnd(6)) * factor; total += qty; events.push(move(qty, rnd(6) ? factor : null)); }
    const got = on(events);
    assert.equal(Object.entries(got).reduce((n, [u, q]) => n + q * size[u], 0), total, JSON.stringify(events));
    assert.ok((got.BOX ?? 0) >= 0 && (got.PKT ?? 0) >= 0, "no pack below zero");
  }
}
// Reserved pieces, as whole units on the shelf, and the pack a part comes out of.
const noodle = [{ code: "BOX", factor: 180 }, { code: "PKT", factor: 30 }], stand = { BOX: 3, PKT: 8, PCS: 22 };
assert.deepEqual(heldUnits(311, stand, noodle, "PCS"), { units: { BOX: 1, PKT: 4, PCS: 11 }, part: null });
assert.deepEqual(heldUnits(5, { BOX: 2 }, noodle, "PCS"), { units: {}, part: "BOX" }, "five out of a closed box");
assert.deepEqual(heldUnits(0, stand, noodle, "PCS"), { units: {}, part: null });
assert.deepEqual(heldUnits(9999, stand, noodle, "PCS").units, stand, "never more than is there");
console.log("ok");
