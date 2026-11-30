// The day logic of lib/attendance-calc.ts, checked without a database.
//   node node_modules/tsx/dist/cli.mjs scripts/check-attendance.mts
import assert from "node:assert/strict";
import { computeDays, summarise, distanceM, leaveDays, type Punch, type Shift } from "../lib/attendance-calc";

const DAY: Shift = { id: "s", code: "DAY", name: "Day", start: 9 * 60, end: 18 * 60, grace: 10, brk: 60, days: [1, 2, 3, 4, 5, 6] };
const NIGHT: Shift = { ...DAY, code: "NIGHT", start: 22 * 60, end: 6 * 60, brk: 0, days: [1, 2, 3, 4, 5, 6, 7] };
// Yangon is UTC+6:30 with no daylight saving: local minutes → epoch ms.
const at = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00+06:30`);
let n = 0;
const p = (kind: "IN" | "OUT", day: string, hhmm: string, extra: Partial<Punch> = {}): Punch => {
  const [h, m] = hhmm.split(":").map(Number);
  return { id: String(++n), kind, ms: at(day, hhmm), day, min: h * 60 + m, source: "WEB", inside: true, mocked: false, hasPosition: true, ...extra };
};
const run = (punches: Punch[], shift: Shift | null, from: string, to: string, now = "2026-12-05 20:00", holidays = new Map<string, string>()) => {
  const [today, t] = now.split(" ");
  const [h, m] = t.split(":").map(Number);
  return computeDays({ from, to, today, nowMin: h * 60 + m, nowMs: at(today, t), shift, punches, holidays });
};

// Mon 2026-11-30: on time, full day → present, 8h worked after the 1h break, nothing over.
let [d] = run([p("IN", "2026-11-30", "08:58"), p("OUT", "2026-11-30", "18:00")], DAY, "2026-11-30", "2026-11-30");
assert.equal(d.status, "PRESENT"); assert.equal(d.worked, 8 * 60 + 2); assert.equal(d.late, 0); assert.equal(d.over, 0);

// Within grace is not late; past it is, counted from the start.
[d] = run([p("IN", "2026-11-30", "09:10"), p("OUT", "2026-11-30", "18:00")], DAY, "2026-11-30", "2026-11-30");
assert.equal(d.status, "PRESENT");
[d] = run([p("IN", "2026-11-30", "09:22"), p("OUT", "2026-11-30", "19:30")], DAY, "2026-11-30", "2026-11-30");
assert.equal(d.status, "LATE"); assert.equal(d.late, 22); assert.equal(d.over, 90);

// No punches on a past working day → absent; Sunday → off; a holiday → holiday.
const week = run([], DAY, "2026-11-29", "2026-12-01", "2026-12-05 20:00", new Map([["2026-12-01", "Test holiday"]]));
assert.deepEqual(week.map((x) => x.status), ["OFF", "ABSENT", "HOLIDAY"]);

// Today: before start+grace → not due; after → not in yet; after the shift → absent.
assert.equal(run([], DAY, "2026-12-04", "2026-12-04", "2026-12-04 09:05")[0].status, "DUE");
assert.equal(run([], DAY, "2026-12-04", "2026-12-04", "2026-12-04 11:00")[0].status, "NOT_IN");
assert.equal(run([], DAY, "2026-12-04", "2026-12-04", "2026-12-04 19:00")[0].status, "ABSENT");

// Clocked in now → working; never clocked out on a past day → no clock-out.
assert.equal(run([p("IN", "2026-12-04", "09:00")], DAY, "2026-12-04", "2026-12-04", "2026-12-04 15:00")[0].status, "WORKING");
assert.equal(run([p("IN", "2026-12-02", "09:00")], DAY, "2026-12-02", "2026-12-02", "2026-12-04 15:00")[0].status, "INCOMPLETE");

// Night shift: in 22:00, out 06:05 next morning — one day, 8h05, out shown past midnight.
const nights = run([p("IN", "2026-12-01", "22:00"), p("OUT", "2026-12-02", "06:05")], NIGHT, "2026-12-01", "2026-12-02");
assert.equal(nights[0].status, "PRESENT"); assert.equal(nights[0].worked, 8 * 60 + 5); assert.equal(nights[0].out, 30 * 60 + 5); assert.equal(nights[0].over, 5);
assert.equal(nights[1].status, "ABSENT"); // the 2nd's own night has no punch

// Flags: outside the radius, a fake location, an OUT with no IN.
[d] = run([p("IN", "2026-11-30", "09:00", { inside: false }), p("OUT", "2026-11-30", "18:00", { mocked: true })], DAY, "2026-11-30", "2026-11-30");
assert.deepEqual(d.flags.sort(), ["MOCKED", "OUTSIDE"]);
[d] = run([p("OUT", "2026-11-30", "18:00")], DAY, "2026-11-30", "2026-11-30");
assert.ok(d.flags.includes("OUT_WITHOUT_IN")); assert.equal(d.status, "ABSENT");

// The month's figures.
const month = run([p("IN", "2026-11-30", "09:00"), p("OUT", "2026-11-30", "18:00"), p("IN", "2026-12-01", "09:30"), p("OUT", "2026-12-01", "18:00")],
  DAY, "2026-11-29", "2026-12-02", "2026-12-02 20:00");
const s = summarise(month, "2026-12-02");
assert.equal(s.workDays, 3); assert.equal(s.present, 2); assert.equal(s.absent, 1); assert.equal(s.late, 1); assert.equal(s.avgIn, 9 * 60 + 15);

// Distance: Sule Pagoda to Yangon City Hall is about 150 m.
const dist = distanceM(16.774722, 96.158889, 16.776111, 96.159722);
assert.ok(dist > 120 && dist < 200, `distance ${dist}`);

// Leave days: Mon 30 Nov to Sun 6 Dec with a Tuesday holiday → 5 working days (Mon–Sat less the holiday), 7 calendar days.
const hol = new Set(["2026-12-01"]);
assert.equal(leaveDays({ from: "2026-11-30", to: "2026-12-06", part: "FULL", counts: "WORKDAYS", workDays: DAY.days, holidays: hol }), 5);
assert.equal(leaveDays({ from: "2026-11-30", to: "2026-12-06", part: "FULL", counts: "CALENDAR", workDays: DAY.days, holidays: hol }), 7);
assert.equal(leaveDays({ from: "2026-12-02", to: "2026-12-02", part: "AM", counts: "WORKDAYS", workDays: DAY.days, holidays: hol }), 0.5);
assert.equal(leaveDays({ from: "2026-12-06", to: "2026-12-06", part: "FULL", counts: "WORKDAYS", workDays: DAY.days, holidays: hol }), 0);
// A leave day shows as On leave on a working day, and stays a day off on a Sunday.
const lv = computeDays({ from: "2026-11-28", to: "2026-11-30", today: "2026-12-05", nowMin: 0, nowMs: at("2026-12-05", "00:00"), shift: DAY, punches: [],
  holidays: new Map(), leave: new Map([["2026-11-28", "Casual"], ["2026-11-29", "Casual"], ["2026-11-30", "Casual"]]) });
assert.deepEqual(lv.map((x) => x.status), ["LEAVE", "OFF", "LEAVE"]);

console.log("attendance checks passed");
