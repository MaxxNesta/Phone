import { sql } from "./db";
import { DISPLAY_TZ, todayLocal } from "./format";
import { leaveByDay } from "./leave";
import { addDays, computeDays, summarise, toMin, type Day, type Punch, type Shift } from "./attendance-calc";

/**
 * Attendance reads (2026-11-30): shifts, holidays, branch pins, punches and
 * corrections, and the days they come to. Punches are read in the shop's
 * zone (lib/format DISPLAY_TZ) so a day is the shop's day, not UTC's.
 */

const where = (seen: string[] | null, col: string) => (seen ? sql`and ${sql(col)} = any(${seen}::uuid[])` : sql``);

export type ShiftRow = Shift & { start_time: string; end_time: string; is_default: boolean; is_active: boolean; staff: number };

export async function shifts(co: string): Promise<ShiftRow[]> {
  const rows = await sql`
    select s.id, s.code, s.name, to_char(s.start_time, 'HH24:MI') as start_time, to_char(s.end_time, 'HH24:MI') as end_time,
           s.grace_minutes, s.break_minutes, s.work_days, s.is_default, s.is_active,
           (select count(*)::int from employee e where e.shift_id = s.id and e.status = 'ACTIVE') as staff
      from hr_shift s where s.company_id = ${co} order by s.is_default desc, s.code`;
  return rows.map((r) => ({
    id: r.id, code: r.code, name: r.name, start_time: r.start_time, end_time: r.end_time,
    start: toMin(r.start_time), end: toMin(r.end_time), grace: r.grace_minutes, brk: r.break_minutes,
    days: r.work_days as number[], is_default: r.is_default, is_active: r.is_active, staff: r.staff,
  }));
}

/** The first day anyone is counted (hr_setting.attendance_from), or null before the first shift. */
export async function attendanceFrom(co: string) {
  const [r] = await sql`select to_char(attendance_from, 'YYYY-MM-DD') as d from hr_setting where company_id = ${co}`;
  return (r?.d ?? null) as string | null;
}

export async function holidays(co: string, from?: string, to?: string) {
  return (await sql`
    select id, to_char(day, 'YYYY-MM-DD') as day, name from hr_holiday
     where company_id = ${co}
       ${from ? sql`and day >= ${from}::text::date` : sql``} ${to ? sql`and day <= ${to}::text::date` : sql``}
     order by day`) as unknown as { id: string; day: string; name: string }[];
}

export type SiteRow = { id: string; code: string; name: string; lat: string | null; lng: string | null; radius: number | null; staff: number };
/** Branches, with their pin for clock-in. */
export async function sites(co: string, seen: string[] | null) {
  return (await sql`
    select l.id, l.code, l.name, l.geo_lat::text as lat, l.geo_lng::text as lng, l.geo_radius_m as radius,
           (select count(*)::int from employee e where e.branch_id = l.id and e.status = 'ACTIVE') as staff
      from location l
     where l.company_id = ${co} and l.parent_id is null and l.is_active ${where(seen, "l.id")}
     order by l.code`) as unknown as SiteRow[];
}

export type StaffRow = {
  id: string; code: string; full_name: string; department: string | null; position: string | null;
  branch_id: string; branch: string; shift_id: string | null; clock_in: "SITE" | "ANYWHERE" | "NONE";
  manager_id: string | null; manager: string | null; user_id: string | null;
  /** The first day this person is counted: the later of the company's attendance start and their joining (or added) date. */
  since: string;
};
const since = () => sql`to_char(greatest(hs.attendance_from, coalesce(e.joined_on, (e.created_at at time zone ${DISPLAY_TZ})::date)), 'YYYY-MM-DD') as since`;
/** Active employees on attendance (not NONE). */
export async function staff(co: string, seen: string[] | null, employeeId?: string) {
  return (await sql`
    select e.id, e.code, e.full_name, e.department, e.position, e.branch_id, l.name as branch,
           e.shift_id, e.clock_in, e.manager_id, m.full_name as manager, e.user_id, ${since()}
      from employee e join location l on l.id = e.branch_id left join employee m on m.id = e.manager_id
      left join hr_setting hs on hs.company_id = e.company_id
     where e.company_id = ${co} and e.status = 'ACTIVE' and e.clock_in <> 'NONE' ${where(seen, "e.branch_id")}
       ${employeeId ? sql`and e.id = ${employeeId}` : sql``}
     order by e.code`) as unknown as StaffRow[];
}

/** The employee a login is linked to, if any. */
export async function myEmployee(co: string, userId: string) {
  const [e] = await sql`
    select e.id, e.code, e.full_name, e.department, e.position, e.branch_id, l.name as branch,
           e.shift_id, e.clock_in, e.manager_id, m.full_name as manager, e.user_id, e.status, ${since()}
      from employee e join location l on l.id = e.branch_id left join employee m on m.id = e.manager_id
      left join hr_setting hs on hs.company_id = e.company_id
     where e.company_id = ${co} and e.user_id = ${userId}`;
  return (e ?? null) as (StaffRow & { status: string }) | null;
}

/** Live punches of these employees whose local day falls from..to (OUTs up to a day later, for night shifts). */
export async function punches(co: string, employeeIds: string[], from: string, to: string) {
  if (!employeeIds.length) return new Map<string, Punch[]>();
  const rows = await sql`
    select p.id, p.employee_id, p.kind, p.source, p.inside, p.mocked, p.lat is not null as has_position,
           (extract(epoch from p.at) * 1000)::float8 as ms,
           to_char(p.at at time zone ${DISPLAY_TZ}, 'YYYY-MM-DD') as day,
           (extract(hour from p.at at time zone ${DISPLAY_TZ}) * 60 + extract(minute from p.at at time zone ${DISPLAY_TZ}))::int as min
      from hr_punch p
     where p.company_id = ${co} and p.employee_id = any(${employeeIds}::uuid[]) and p.voided_at is null
       and p.at >= (${from}::text::date)::timestamp at time zone ${DISPLAY_TZ}
       and p.at < (${addDays(to, 2)}::text::date)::timestamp at time zone ${DISPLAY_TZ}
     order by p.at`;
  const out = new Map<string, Punch[]>();
  for (const r of rows) {
    const p: Punch = { id: r.id, kind: r.kind, ms: Number(r.ms), day: r.day, min: r.min, source: r.source,
      inside: r.inside, mocked: r.mocked, hasPosition: r.has_position };
    out.set(r.employee_id, [...(out.get(r.employee_id) ?? []), p]);
  }
  return out;
}

/** Now, in the shop's zone: today's date and minutes after midnight. */
export function shopNow() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: DISPLAY_TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0), m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return { today: todayLocal(), nowMin: h * 60 + m, nowMs: now.getTime() };
}

/** Each employee's days from..to, with the shift each works (their own, else the default). */
export async function attendanceDays(co: string, people: StaffRow[], from: string, to: string) {
  const ids = people.map((p) => p.id);
  const [shiftList, hols, byEmp, leave] = await Promise.all([shifts(co), holidays(co, from, to), punches(co, ids, from, to), leaveByDay(co, ids, from, to)]);
  const fallback = shiftList.find((s) => s.is_default && s.is_active) ?? null;
  const shiftOf = (p: StaffRow) => shiftList.find((s) => s.id === p.shift_id) ?? fallback;
  const holidayMap = new Map(hols.map((h) => [h.day, h.name]));
  const now = shopNow();
  return {
    now, shifts: shiftList, holidays: hols,
    rows: people.map((p) => {
      const shift = shiftOf(p);
      const start = p.since > from ? p.since : from;
      const days: Day[] = start > to ? [] : computeDays({ from: start, to, ...now, shift, punches: byEmp.get(p.id) ?? [], holidays: holidayMap, leave: leave.get(p.id) });
      return { person: p, shift, days, summary: summarise(days, now.today) };
    }),
  };
}

export type CorrectionRow = {
  id: string; employee_id: string; employee_code: string; employee_name: string; branch: string;
  day: string; in_at: string | null; out_at: string | null; reason: string; status: string;
  requested_by: string | null; requested_at: string; decided_by: string | null; decided_at: string | null; decision_note: string | null;
};
export async function corrections(co: string, seen: string[] | null, opts: { employeeId?: string; status?: string } = {}) {
  return (await sql`
    select c.id, c.employee_id, e.code as employee_code, e.full_name as employee_name, l.name as branch,
           to_char(c.day, 'YYYY-MM-DD') as day,
           to_char(c.in_at at time zone ${DISPLAY_TZ}, 'HH24:MI') as in_at, to_char(c.out_at at time zone ${DISPLAY_TZ}, 'HH24:MI') as out_at,
           c.reason, c.status, ru.name as requested_by, c.requested_at, du.name as decided_by, c.decided_at, c.decision_note
      from hr_attendance_correction c
      join employee e on e.id = c.employee_id join location l on l.id = e.branch_id
      left join app_user ru on ru.id = c.requested_by left join app_user du on du.id = c.decided_by
     where c.company_id = ${co} ${where(seen, "e.branch_id")}
       ${opts.employeeId ? sql`and c.employee_id = ${opts.employeeId}` : sql``}
       ${opts.status ? sql`and c.status = ${opts.status}` : sql``}
     order by (c.status = 'PENDING') desc, c.requested_at desc
     limit 500`) as unknown as CorrectionRow[];
}

export async function pendingCorrections(co: string, seen: string[] | null) {
  // Corrections and overtime waiting for a decision.
  const [r] = await sql`
    select (select count(*) from hr_attendance_correction c join employee e on e.id = c.employee_id
             where c.company_id = ${co} and c.status = 'PENDING' ${where(seen, "e.branch_id")})
         + (select count(*) from hr_overtime o join employee e on e.id = o.employee_id
             where o.company_id = ${co} and o.status = 'PENDING' ${where(seen, "e.branch_id")}) as n`;
  return Number(r.n);
}

/** The last live punch of one employee: whether they are in now. */
export async function lastPunch(employeeId: string) {
  const [p] = await sql`
    select kind, at, (extract(epoch from now() - at) / 3600)::float8 as hours_ago
      from hr_punch where employee_id = ${employeeId} and voided_at is null order by at desc limit 1`;
  return (p ?? null) as { kind: "IN" | "OUT"; at: string; hours_ago: number } | null;
}

/** The employee form's shift and line-manager choices. */
export async function attendancePicks(co: string) {
  const [s, m] = await Promise.all([
    sql`select id, code, name from hr_shift where company_id = ${co} and is_active order by code`,
    sql`select id, code, full_name as name from employee where company_id = ${co} and status = 'ACTIVE' order by code`,
  ]);
  return { shifts: s as unknown as { id: string; code: string; name: string }[], managers: m as unknown as { id: string; code: string; name: string }[] };
}

export type OvertimeRow = {
  id: string; employee_id: string; employee_code: string; employee_name: string; day: string; minutes: number;
  reason: string | null; status: string; requested_by: string | null; decided_by: string | null; decision_note: string | null; employee_user_id: string | null;
};
export async function overtime(co: string, seen: string[] | null, opts: { employeeId?: string; status?: string; from?: string; to?: string } = {}) {
  return (await sql`
    select o.id, o.employee_id, e.code as employee_code, e.full_name as employee_name, to_char(o.day, 'YYYY-MM-DD') as day, o.minutes,
           o.reason, o.status, ru.name as requested_by, du.name as decided_by, o.decision_note, e.user_id as employee_user_id
      from hr_overtime o join employee e on e.id = o.employee_id
      left join app_user ru on ru.id = o.requested_by left join app_user du on du.id = o.decided_by
     where o.company_id = ${co} ${where(seen, "e.branch_id")}
       ${opts.employeeId ? sql`and o.employee_id = ${opts.employeeId}` : sql``}
       ${opts.status ? sql`and o.status = ${opts.status}` : sql``}
       ${opts.from ? sql`and o.day >= ${opts.from}::text::date` : sql``}
       ${opts.to ? sql`and o.day <= ${opts.to}::text::date` : sql``}
     order by (o.status = 'PENDING') desc, o.day desc limit 500`) as unknown as OvertimeRow[];
}
