import { sql } from "./db";
import { todayLocal } from "./format";
import { staff, attendanceDays } from "./attendance";
import { leaveDays, daysBetween } from "./attendance-calc";
import { holidaySet } from "./leave";

/**
 * What attendance says about a pay period, per employee (2026-11-30): the
 * working days, the hours of a day, absent days (working days with no
 * clock-in, not on leave, up to today), unpaid leave days, and approved
 * overtime. Staff not on attendance are left out, so their pay is untouched.
 */
export type PayAttendance = { workDays: number; hoursPerDay: number; absent: number; unpaidLeave: number; overtimeMinutes: number };

export async function attendanceForPay(co: string, employeeIds: string[], from: string, to: string) {
  const out = new Map<string, PayAttendance>();
  if (!employeeIds.length) return out;
  const people = (await staff(co, null)).filter((p) => employeeIds.includes(p.id));
  if (!people.length) return out;
  const ids = people.map((p) => p.id);
  const [{ rows }, unpaid, ot, hols] = await Promise.all([
    attendanceDays(co, people, from, to),
    sql`select r.employee_id, to_char(r.start_date, 'YYYY-MM-DD') as s, to_char(r.end_date, 'YYYY-MM-DD') as e, r.part, t.counts
          from hr_leave_request r join hr_leave_type t on t.id = r.leave_type_id
         where r.company_id = ${co} and r.status = 'APPROVED' and not t.paid and r.employee_id = any(${ids}::uuid[])
           and r.end_date >= ${from}::text::date and r.start_date <= ${to}::text::date`,
    sql`select employee_id, sum(minutes)::int as m from hr_overtime
         where company_id = ${co} and status = 'APPROVED' and employee_id = any(${ids}::uuid[])
           and day between ${from}::text::date and ${to}::text::date group by employee_id`,
    holidaySet(co, from, to),
  ]);
  const today = todayLocal();
  for (const r of rows) {
    const shift = r.shift;
    const hoursPerDay = shift ? Math.max(1, (((shift.end - shift.start + 1440) % 1440) - shift.brk) / 60) : 8;
    // Working days of the whole period (for a day rate by working days), from their own start.
    const workDays = r.days.filter((d) => d.scheduled).length || daysBetween(from, to).length;
    const unpaidLeave = unpaid.filter((u) => u.employee_id === r.person.id).reduce((t, u) => t + leaveDays({
      from: u.s < from ? from : u.s, to: u.e > to ? to : u.e, part: u.part, counts: u.counts,
      workDays: shift?.days ?? null, holidays: hols,
    }), 0);
    out.set(r.person.id, {
      workDays, hoursPerDay,
      absent: r.days.filter((d) => d.status === "ABSENT" && d.day <= today).length,
      unpaidLeave,
      overtimeMinutes: Number(ot.find((o) => o.employee_id === r.person.id)?.m ?? 0),
    });
  }
  return out;
}
