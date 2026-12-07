// Checks the follow-up space's working-day rules (lib/crm-days.ts, 0257).
// Run: npx tsx scripts/check-crm-days.mts
import assert from "node:assert/strict";
import { holidayOn, nextWorkingDay, cleanHolidays } from "../lib/crm-days";

const hols = cleanHolidays([
  { from: "2027-04-11", to: "2027-04-19", name: "Thingyan" },
  { from: "2027-01-04", name: "Independence Day" },          // no "to": one day
  { from: "2027-05-02", to: "2027-05-01", name: "Backwards" }, // dropped
  { from: "bad", to: "2027-01-01", name: "Bad date" },         // dropped
  { from: "2027-03-27", to: "2027-03-27", name: "" },          // no name: dropped
]);
assert.deepEqual(hols.map((h) => h.name), ["Independence Day", "Thingyan"]);
assert.equal(holidayOn("2027-04-13", hols, false), "Thingyan");
assert.equal(holidayOn("2027-04-20", hols, false), null);
assert.equal(nextWorkingDay("2027-04-13", hols, false), "2027-04-20");
assert.equal(nextWorkingDay("2027-04-10", hols, false), "2027-04-10");
// 2027-04-18 is a Sunday inside Thingyan; with Sundays off, 25 Apr is skipped too.
assert.equal(holidayOn("2027-04-25", hols, true), "Sunday");
assert.equal(nextWorkingDay("2027-04-24", hols, true), "2027-04-24");
assert.equal(nextWorkingDay("2027-04-25", hols, true), "2027-04-26");
assert.equal(nextWorkingDay("2027-01-04", hols, false), "2027-01-05");
console.log("crm-days: ok");
