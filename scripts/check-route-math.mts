// Checks lib/route-math.ts: distances, the optimizer and the arrival test.
// Run: npx tsx scripts/check-route-math.mts
import assert from "node:assert/strict";
import { km, loopKm, optimize, near, tripMinutes } from "../lib/route-math";

// Yangon City Hall to Shwedagon is about 2.6 km in a straight line.
const cityHall = { lat: 16.7765, lng: 96.1590 }, shwedagon = { lat: 16.7983, lng: 96.1497 };
const d = km(cityHall, shwedagon);
assert.ok(d > 2.4 && d < 2.8, `city hall → shwedagon ${d}`);
assert.equal(km(cityHall, cityHall), 0);

// Four corners of a square visited crosswise: the optimizer walks the edge instead.
const start = { lat: 13.70, lng: 100.60 };
const sq = [
  { id: "a", lat: 13.71, lng: 100.60 }, { id: "c", lat: 13.71, lng: 100.62 },
  { id: "b", lat: 13.70, lng: 100.62 }, { id: "d", lat: 13.72, lng: 100.61 },
];
const crossed = loopKm(start, sq);
const best = optimize(start, sq);
assert.equal(best.length, 4);
assert.ok(loopKm(start, best) < crossed, "optimizer shortens a crossed loop");
assert.deepEqual(new Set(best.map((s) => s.id)), new Set(["a", "b", "c", "d"]));

// Stops without a pin stay, at the end, in their order.
const mixed = optimize(start, [{ id: "x" }, ...sq, { id: "y" }] as { id: string; lat?: number; lng?: number }[]);
assert.deepEqual(mixed.slice(-2).map((s) => s.id), ["x", "y"]);
assert.equal(optimize(start, []).length, 0);

// Arrival: 80 m away is there, 400 m is not, a vague 90 m fix widens the reach.
const door = { lat: 16.8000, lng: 96.1500 };
assert.ok(near({ lat: 16.8007, lng: 96.1500 }, door));      // ~78 m
assert.ok(!near({ lat: 16.8036, lng: 96.1500 }, door));     // ~400 m
assert.ok(near({ lat: 16.8015, lng: 96.1500 }, door, 90));  // ~167 m with 90 m accuracy
assert.equal(tripMinutes(18, 0), 60);
assert.equal(tripMinutes(0, 3), 24);
console.log("route math ok");
