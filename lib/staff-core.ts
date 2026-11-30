import type { TransactionSql } from "postgres";
import { sql } from "./db";
import { DISPLAY_TZ, todayLocal } from "./format";
import { distanceM, leaveDays, MAX_SESSION_MIN } from "./attendance-calc";
import { workDaysOf, holidaySet, fmtDays } from "./leave";

/**
 * What staff do for themselves (2026-11-30): clock in and out, ask to fix a
 * day, ask for overtime or leave. Shared by the website's server actions and
 * the phone app's API (app/api/staff), so both run one path. No session here:
 * the caller says who the employee is and who is acting (a login, or null
 * for a phone whose employee has none). Refusals throw an Error whose
 * message is for people.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export type StaffMe = { id: string; branch_id: string; clock_in: string; status?: string };
export type Position = { lat: number | null; lng: number | null; accuracy: number | null; mocked?: boolean };

/**
 * One punch. The time is the server's now — or, from the phone app's offline
 * queue, when it happened, if that is within the last 24 hours and not ahead
 * of the server. A punch out of order (an IN while in, an OUT while out) is refused.
 */
export async function recordPunch(co: string, me: StaffMe, kind: "IN" | "OUT", pos: Position, by: string | null,
  source: "WEB" | "APP", at?: string | null) {
  if (me.status && me.status !== "ACTIVE") throw new Error("Your employee record is inactive.");
  if (me.clock_in === "NONE") throw new Error("You are not on attendance.");
  const hasPos = pos.lat != null && pos.lng != null && Math.abs(pos.lat) <= 90 && Math.abs(pos.lng) <= 180;
  let when: Date | null = null;
  if (at) {
    when = new Date(at);
    const age = Date.now() - when.getTime();
    if (Number.isNaN(age) || age < -2 * 60_000 || age > 24 * 3600_000) throw new Error("That punch is too old or has a wrong time; ask your manager to fix the day.");
  }
  return sql.begin(async (tx) => {
    // One punch at a time per person: a double tap waits, then sees the first.
    await tx`select 1 from employee where id = ${me.id} for update`;
    const at0 = when ? tx`${when.toISOString()}::text::timestamptz` : tx`now()`;
    const [last] = await tx`
      select kind, to_char(at at time zone ${DISPLAY_TZ}, 'HH24:MI') as t, extract(epoch from ${at0} - at) / 60 as mins
        from hr_punch where employee_id = ${me.id} and voided_at is null and at <= ${at0} order by at desc limit 1`;
    const openIn = last && last.kind === "IN" && Number(last.mins) <= MAX_SESSION_MIN;
    if (kind === "IN" && openIn) throw new Error(`You are already clocked in since ${last.t}.`);
    if (kind === "OUT" && !openIn) throw new Error("You are not clocked in.");
    const [site] = await tx`select geo_lat::float8 as lat, geo_lng::float8 as lng, geo_radius_m as r from location where id = ${me.branch_id}`;
    let distance: number | null = null, inside: boolean | null = null;
    if (hasPos && site?.lat != null && site?.r != null) {
      distance = distanceM(pos.lat!, pos.lng!, site.lat, site.lng);
      inside = me.clock_in === "SITE" ? distance <= site.r : null;
    }
    const [p] = await tx`
      insert into hr_punch (company_id, employee_id, kind, at, source, location_id, lat, lng, accuracy_m, distance_m, inside, mocked, created_by)
      values (${co}, ${me.id}, ${kind}, ${at0}, ${source}, ${me.branch_id}, ${hasPos ? pos.lat : null}, ${hasPos ? pos.lng : null},
              ${hasPos && pos.accuracy != null ? Math.round(pos.accuracy) : null}, ${distance}, ${inside}, ${Boolean(pos.mocked)}, ${by})
      returning id, to_char(at at time zone ${DISPLAY_TZ}, 'HH24:MI') as t`;
    return { id: p.id as string, time: p.t as string, inside, distance };
  });
}

/** The times on a correction, as instants in the shop's zone. An OUT before the IN is the next morning. */
function instants(day: string, inT: string, outT: string) {
  const inAt = inT ? `${day} ${inT}` : null;
  let outDay = day;
  if (inT && outT && outT <= inT) {
    const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); outDay = d.toISOString().slice(0, 10);
  }
  return { inAt, outAt: outT ? `${outDay} ${outT}` : null };
}

/**
 * Applies an approved correction: the day's IN (and/or OUT) punches are voided
 * and manual ones written at the corrected times, in the caller's transaction.
 * ponytail: an OUT is looked for from the day's midnight to noon the next day,
 * which covers day and night shifts; a split shift needing two sessions a day
 * would need per-session corrections.
 */
export async function applyCorrection(tx: TransactionSql, id: string, userId: string | null) {
  // The day as text: a bound date or timestamp is read in the server's own zone (lib/db.ts), the shop's day is not.
  const [c] = await tx`select *, to_char(day, 'YYYY-MM-DD') as day_text from hr_attendance_correction where id = ${id}`;
  const dayStart = tx`(${c.day_text}::text::date)::timestamp at time zone ${DISPLAY_TZ}`;
  const [{ branch_id }] = await tx`select branch_id from employee where id = ${c.employee_id}`;
  if (c.in_at) {
    await tx`update hr_punch set voided_at = now(), voided_by = ${userId}, void_reason = 'Replaced by a correction'
              where employee_id = ${c.employee_id} and kind = 'IN' and voided_at is null
                and at >= ${dayStart} and at < ${dayStart} + interval '1 day'`;
    await tx`insert into hr_punch (company_id, employee_id, kind, at, source, location_id, correction_id, created_by)
             values (${c.company_id}, ${c.employee_id}, 'IN', ${c.in_at}, 'MANUAL', ${branch_id}, ${c.id}, ${userId})`;
  }
  if (c.out_at) {
    await tx`update hr_punch set voided_at = now(), voided_by = ${userId}, void_reason = 'Replaced by a correction'
              where employee_id = ${c.employee_id} and kind = 'OUT' and voided_at is null
                and at >= ${dayStart} and at < ${dayStart} + interval '36 hours'`;
    await tx`insert into hr_punch (company_id, employee_id, kind, at, source, location_id, correction_id, created_by)
             values (${c.company_id}, ${c.employee_id}, 'OUT', ${c.out_at}, 'MANUAL', ${branch_id}, ${c.id}, ${userId})`;
  }
}

/** Asks to set a day's times; with approvedBy (a manager's own fix) it is approved and applied at once. */
export async function askCorrection(co: string, employeeId: string, input: { day: string; inT: string; outT: string; reason: string },
  by: string | null, approvedBy: string | null = null) {
  const { day, inT, outT, reason } = input;
  if (!DATE.test(day)) throw new Error("Choose the day to correct.");
  if (!inT && !outT) throw new Error("Enter the clock-in time, the clock-out time, or both.");
  if ((inT && !TIME.test(inT)) || (outT && !TIME.test(outT))) throw new Error("Enter times as HH:MM.");
  if (!reason) throw new Error("Say why the day needs correcting.");
  const { inAt, outAt } = instants(day, inT, outT);
  const approve = approvedBy !== null;
  await sql.begin(async (tx) => {
    const [c] = await tx`
      insert into hr_attendance_correction (company_id, employee_id, day, in_at, out_at, reason, status, requested_by, decided_by, decided_at)
      values (${co}, ${employeeId}, ${day}::text::date,
              ${inAt ? tx`(${inAt}::text::timestamp at time zone ${DISPLAY_TZ})` : null},
              ${outAt ? tx`(${outAt}::text::timestamp at time zone ${DISPLAY_TZ})` : null},
              ${reason}, ${approve ? "APPROVED" : "PENDING"}, ${by}, ${approvedBy}, ${approve ? tx`now()` : null})
      returning id, (in_at > now() or out_at > now()) as future`;
    if (c.future) throw new Error("A correction cannot set a time that has not come yet.");
    if (approve) await applyCorrection(tx, c.id, approvedBy);
  });
}

/** Asks for overtime on a day; with approvedBy it is approved as recorded. */
export async function askOvertime(co: string, employeeId: string, input: { day: string; minutes: number; reason: string | null },
  by: string | null, approvedBy: string | null = null) {
  const { day, minutes, reason } = input;
  if (!DATE.test(day) || day > todayLocal()) throw new Error("Choose the day the overtime was worked.");
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) throw new Error("Enter the overtime in hours and minutes.");
  const [dup] = await sql`select 1 from hr_overtime where employee_id = ${employeeId} and day = ${day}::text::date and status in ('PENDING', 'APPROVED')`;
  if (dup) throw new Error("Overtime is already asked for or approved on that day.");
  const approve = approvedBy !== null;
  await sql`insert into hr_overtime (company_id, employee_id, day, minutes, reason, status, requested_by, decided_by, decided_at)
            values (${co}, ${employeeId}, ${day}::text::date, ${Math.round(minutes)}, ${reason}, ${approve ? "APPROVED" : "PENDING"},
                    ${by}, ${approvedBy}, ${approve ? sql`now()` : null})`;
}

/**
 * Asks for leave; with approvedBy (HR recording it for someone) it is approved
 * as made. Checks the type, half days, service, working days, clashes and
 * what is left of the year, under a lock so two asks at once cannot both pass.
 */
export async function askLeave(co: string, employeeId: string,
  input: { typeId: string; from: string; to: string; part: "FULL" | "AM" | "PM"; reason: string | null },
  by: string | null, approvedBy: string | null = null) {
  const { typeId, from, part, reason } = input;
  const to = input.to || from;
  if (!typeId) throw new Error("Choose the type of leave.");
  if (!DATE.test(from) || !DATE.test(to) || to < from) throw new Error("Choose the first and last day of leave.");
  if (from.slice(0, 4) !== to.slice(0, 4)) throw new Error("Leave cannot run across 31 December. Ask for the days in each year separately.");
  if (!["FULL", "AM", "PM"].includes(part) || (part !== "FULL" && from !== to)) throw new Error("A half day is one day: the morning or the afternoon.");
  if (approvedBy === null && to < todayLocal()) throw new Error("Leave already over is recorded by HR.");
  const [t] = await sql`select * from hr_leave_type where id = ${typeId} and company_id = ${co} and is_active`;
  if (!t) throw new Error("That type of leave is not in use.");
  if (part !== "FULL" && !t.half_days) throw new Error(`${t.name} is taken in whole days.`);
  const [e] = await sql`select id, status, to_char(joined_on, 'YYYY-MM-DD') as joined from employee where id = ${employeeId} and company_id = ${co}`;
  if (!e || e.status !== "ACTIVE") throw new Error("That employee is not active.");
  if (t.min_service_months > 0 && e.joined) {
    const [ok] = await sql`select (${e.joined}::text::date + make_interval(months => ${t.min_service_months})) <= ${from}::text::date as ok`;
    if (!ok.ok) throw new Error(`${t.name} needs ${t.min_service_months} months of service; they joined on ${e.joined}.`);
  }
  const days = leaveDays({ from, to, part, counts: t.counts, workDays: await workDaysOf(co, employeeId), holidays: await holidaySet(co, from, to) });
  if (days <= 0) throw new Error("Those dates have no working days to take as leave.");
  const approve = approvedBy !== null;
  await sql.begin(async (tx) => {
    await tx`select 1 from employee where id = ${employeeId} for update`;
    const clash = await tx`
      select part from hr_leave_request
       where employee_id = ${employeeId} and status in ('PENDING', 'MANAGER_APPROVED', 'APPROVED')
         and start_date <= ${to}::text::date and end_date >= ${from}::text::date`;
    // A morning and an afternoon of the same day may sit side by side.
    if (clash.some((c) => !(part !== "FULL" && c.part !== "FULL" && c.part !== part))) {
      throw new Error("There is already leave asked for or approved on some of those days.");
    }
    if (t.days_per_year != null) {
      const year = Number(from.slice(0, 4));
      const [b] = await tx`
        select coalesce((select days from hr_leave_entitlement where employee_id = ${employeeId} and leave_type_id = ${typeId} and year = ${year}), ${t.days_per_year})::float8 as entitled,
               coalesce((select sum(days) from hr_leave_request where employee_id = ${employeeId} and leave_type_id = ${typeId}
                          and extract(year from start_date) = ${year} and status in ('PENDING', 'MANAGER_APPROVED', 'APPROVED')), 0)::float8 as used`;
      const left = Number(b.entitled) - Number(b.used);
      if (days > left) throw new Error(`Only ${fmtDays(Math.max(0, left))} of ${t.name.toLowerCase()} left for ${year}; this asks for ${fmtDays(days)}.`);
    }
    await tx`
      insert into hr_leave_request (company_id, employee_id, leave_type_id, start_date, end_date, part, days, reason, status,
                                    requested_by, decided_by, decided_at)
      values (${co}, ${employeeId}, ${typeId}, ${from}::text::date, ${to}::text::date, ${part}, ${days}, ${reason},
              ${approve ? "APPROVED" : "PENDING"}, ${by}, ${approvedBy}, ${approve ? tx`now()` : null})`;
  });
  return days;
}

/** The employee withdraws their own request: fixes and overtime while waiting, leave until it starts. */
export async function cancelOwn(co: string, employeeId: string, what: "FIX" | "OVERTIME" | "LEAVE", id: string, by: string | null) {
  if (what === "FIX") {
    const [u] = await sql`update hr_attendance_correction set status = 'CANCELLED', decided_by = ${by}, decided_at = now()
                           where id = ${id} and company_id = ${co} and employee_id = ${employeeId} and status = 'PENDING' returning id`;
    if (!u) throw new Error("Only your own waiting requests can be cancelled.");
  } else if (what === "OVERTIME") {
    const [u] = await sql`update hr_overtime set status = 'CANCELLED', decided_by = ${by}, decided_at = now()
                           where id = ${id} and company_id = ${co} and employee_id = ${employeeId} and status = 'PENDING' returning id`;
    if (!u) throw new Error("Only your own waiting requests can be cancelled.");
  } else {
    const [u] = await sql`update hr_leave_request set status = 'CANCELLED', decided_by = ${by}, decided_at = now()
                           where id = ${id} and company_id = ${co} and employee_id = ${employeeId}
                             and (status in ('PENDING', 'MANAGER_APPROVED') or (status = 'APPROVED' and start_date > ${todayLocal()}::text::date))
                           returning id`;
    if (!u) throw new Error("Leave that has started is cancelled by HR.");
  }
}
