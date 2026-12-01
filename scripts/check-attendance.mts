// The day logic of lib/attendance-calc.ts, checked without a database.
//   node node_modules/tsx/dist/cli.mjs scripts/check-attendance.mts
import assert from "node:assert/strict";
import { attendancePay, ssbShares, runJournal, planSlip, latePay, slipTotals, type PaySetup } from "../lib/hr-calc";
import { readDate, readSheet, reviewEmployees } from "../lib/employee-import";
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

// Pay: 300,000 basic, a 30-day month, 8-hour days → 10,000 a day, 1,250 an hour.
let pay = attendancePay({ basic: 300000, basis: "MONTH_30", workDays: 26, hoursPerDay: 8, unpaidDays: 1.5, overtimeMinutes: 90, multiplier: 2 });
assert.equal(pay.deduction, 15000); assert.equal(pay.basicAfter, 285000); assert.equal(pay.overtime, 3750);
pay = attendancePay({ basic: 260000, basis: "WORKING_DAYS", workDays: 26, hoursPerDay: 8, unpaidDays: 40, overtimeMinutes: 0, multiplier: 2 });
assert.equal(pay.basicAfter, 0); // never below zero
// SSB: 2% and 3% of the wage up to a 300,000 cap.
assert.deepEqual(ssbShares(450000, 2, 3, 300000), { base: 300000, employee: 6000, employer: 9000 });
assert.deepEqual(ssbShares(200000, 2, 3, null), { base: 200000, employee: 4000, employer: 6000 });
// The employer's share: cost debited, statutory credited, net pay (salary payable) untouched.
const j = runJournal([{ kind: "BASIC", amount: 100n }, { kind: "STATUTORY", amount: 2n }, { kind: "EMPLOYER_SSB", amount: 3n }],
  { basic_account_id: "B", statutory_account_id: "S", employer_ssb_account_id: "E" }, "P");
assert.deepEqual(Object.fromEntries(j.lines.map((l) => [l.accountId, l.amount])), { B: 100n, S: -5n, E: 3n, P: -98n });

// The payslip plan: Su Su's November (1 absent, 1h 20m overtime, SSB on with a cap).
const plan = planSlip({ basic: 300000, allowances: [], ssbEnrolled: true,
  att: { workDays: 25, hoursPerDay: 8, absent: 1, unpaidLeave: 0, overtimeMinutes: 80 },
  set: { basis: "MONTH_30", multiplier: 2, deductAbsence: true, deductUnpaid: true, ssb: { employeePct: 2, employerPct: 3, cap: 300000 },
         late: { mode: "OFF", amount: 0, free: 0, every: 3, days: 0.5 }, perfect: null } });
assert.deepEqual(plan.lines.map((l) => [l.kind, l.amount]), [["BASIC", "290000"], ["OVERTIME", "3333"], ["STATUTORY", "5867"], ["EMPLOYER_SSB", "8800"]]);
assert.ok(plan.steps.some(([l, v]) => l === "Overtime" && v === "1h 20m × 1,250 × 2 = 3,333"));

// Late arrivals (2026-12-01): first lates free, then per time, per minute, or every N lates part of a day.
const R = (mode: "PER_TIME" | "PER_MINUTE" | "PER_LATES", amount: number, free = 0, every = 3, days = 0.5) => ({ mode, amount, free, every, days });
assert.equal(latePay([5, 20, 12], R("PER_TIME", 2000, 1), 10000).amount, 4000);
assert.equal(latePay([5, 20, 12], R("PER_MINUTE", 100, 1), 10000).amount, 3200); // 20 + 12 minutes, the first late free
assert.equal(latePay([5, 5, 5, 5, 5, 5, 5], R("PER_LATES", 0, 0, 3, 0.5), 10000).amount, 10000); // 7 lates = 2 × half a day
assert.equal(latePay([5, 5], R("PER_TIME", 2000, 2), 10000).amount, 0);
// Perfect attendance, a bonus and a fine given that month, and a late rule, on one payslip.
const set3: PaySetup = { basis: "MONTH_30", multiplier: 2, deductAbsence: true, deductUnpaid: true, ssb: null,
  late: R("PER_TIME", 1000, 1), perfect: { amount: 30000, maxLate: 2, leaveOk: true } };
const p3 = planSlip({ basic: 300000, allowances: [], ssbEnrolled: false, set: set3,
  att: { workDays: 26, hoursPerDay: 8, absent: 0, unpaidLeave: 0, overtimeMinutes: 0, lates: [10, 15], leaveDays: 1 },
  extras: [{ kind: "BONUS", reason: "Top seller", amount: 50000 }, { kind: "FINE", reason: "Broken screen", amount: 20000 }] });
assert.deepEqual(p3.lines.map((l) => [l.kind, l.label, l.amount]), [
  ["BASIC", "Basic salary", "300000"], ["BONUS", "Perfect attendance", "30000"], ["BONUS", "Top seller", "50000"],
  ["LATE", "Late 1 time", "1000"], ["FINE", "Fine · Broken screen", "20000"]]);
// Too many lates, or a day absent: no perfect attendance bonus, and the step says why.
const p4 = planSlip({ basic: 300000, allowances: [], ssbEnrolled: false, set: set3,
  att: { workDays: 26, hoursPerDay: 8, absent: 1, unpaidLeave: 0, overtimeMinutes: 0, lates: [5, 5, 5], leaveDays: 0 } });
assert.ok(!p4.lines.some((l) => l.label === "Perfect attendance"));
assert.ok(p4.steps.some(([l, v]) => l === "Perfect attendance" && v === "Not this time: 1 absent, late 3×"));
// A fine bigger than the pay never takes net pay below zero.
const p5 = planSlip({ basic: 30000, allowances: [], ssbEnrolled: false, set: set3, extras: [{ kind: "FINE", reason: "Lost phone", amount: 900000 }] });
const t5 = slipTotals(p5.lines.map((l) => ({ kind: l.kind, amount: BigInt(l.amount) })));
assert.equal(t5.net, 0n); assert.ok(p5.steps.some(([l, v]) => l === "Fines" && v.includes("only 30,000 taken")));
// Late deductions and fines post with other deductions.
const j3 = runJournal([{ kind: "BASIC", amount: 100n }, { kind: "LATE", amount: 3n }, { kind: "FINE", amount: 7n }],
  { basic_account_id: "B", other_deduction_account_id: "D" }, "P");
assert.deepEqual(Object.fromEntries(j3.lines.map((l) => [l.accountId, l.amount])), { B: 100n, D: -10n, P: -90n });

// Employee import: dates day first, headings in any order, problems named per row.
assert.equal(readDate("05/03/2024"), "2024-03-05"); assert.equal(readDate("2024-03-05"), "2024-03-05");
assert.equal(readDate("5-Mar-24"), "2024-03-05"); assert.equal(readDate("31/02/2024"), null);
const sheet = readSheet([
  "Staff list",
  ["Phone", "Full name", "Branch", "Joined", "Basic salary", "ID"].join("\t"),
  ["0911", "Mya Mya", "MAIN", "01/11/2026", "350,000", ""].join("\t"),
  ["", "Ko Ko", "NOPE", "soon", "abc", "EMP-0001"].join("\t"),
].join("\n"))!;
assert.equal(sheet.drafts.length, 2); assert.equal(sheet.drafts[0].full_name, "Mya Mya"); assert.equal(sheet.drafts[0].basic, "350,000");
const rev = reviewEmployees(sheet.drafts, { branches: [{ id: "b1", code: "MAIN", name: "Main Store" }], shifts: [], existing: [{ code: "EMP-0001", full_name: "Aung Aung" }] }, { defaultBranchId: null });
assert.deepEqual(rev[0].errors, []); assert.equal(rev[0].basic_amount, 350000); assert.equal(rev[0].joined_on, "2026-11-01");
assert.equal(rev[1].errors.length, 4); // taken ID, unknown branch, bad date, bad amount

console.log("attendance checks passed");
