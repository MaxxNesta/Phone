"use server";

import type { TransactionSql } from "postgres";
import { revalidatePath } from "next/cache";
import { sql } from "./db";
import { DISPLAY_TZ, todayLocal } from "./format";
import { requireUser, requirePermission, can } from "./auth";
import { assertMyBranch } from "./branch-scope";
import { str } from "./input";
import type { ActionResult } from "./actions";
import { distanceM, MAX_SESSION_MIN } from "./attendance-calc";
import { myEmployee } from "./attendance";

/**
 * Attendance writes (2026-11-30). Clocking in and out is the employee's own
 * act, from the login linked to them; the time is the server's, never the
 * browser's. Corrections are the only way a day's punches change.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const err = (e: unknown): ActionResult => ({ error: e instanceof Error ? e.message : String(e) });
const num = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));

// ------------------------------------------------------------ clock in/out --

export async function punchNow(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const co = user.companyId;
  const kind = str(fd, "kind");
  if (kind !== "IN" && kind !== "OUT") return { error: "Choose clock in or clock out." };
  const me = await myEmployee(co, user.id);
  if (!me) return { error: "Your login is not linked to an employee. Ask HR to link it on your employee page." };
  if (me.status !== "ACTIVE") return { error: "Your employee record is inactive." };
  if (me.clock_in === "NONE") return { error: "You are not on attendance." };

  const lat = num(str(fd, "lat")), lng = num(str(fd, "lng")), acc = num(str(fd, "accuracy"));
  const hasPos = lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  try {
    await sql.begin(async (tx) => {
      // One punch at a time per person: a double click waits, then sees the first.
      await tx`select 1 from employee where id = ${me.id} for update`;
      const [last] = await tx`
        select kind, to_char(at at time zone ${DISPLAY_TZ}, 'HH24:MI') as t, extract(epoch from now() - at) / 60 as mins
          from hr_punch where employee_id = ${me.id} and voided_at is null order by at desc limit 1`;
      const openIn = last && last.kind === "IN" && Number(last.mins) <= MAX_SESSION_MIN;
      if (kind === "IN" && openIn) throw new Error(`You are already clocked in since ${last.t}.`);
      if (kind === "OUT" && !openIn) throw new Error("You are not clocked in.");

      const [site] = await tx`select geo_lat::float8 as lat, geo_lng::float8 as lng, geo_radius_m as r from location where id = ${me.branch_id}`;
      let distance: number | null = null, inside: boolean | null = null;
      if (hasPos && site?.lat != null && site?.r != null) {
        distance = distanceM(lat!, lng!, site.lat, site.lng);
        inside = me.clock_in === "SITE" ? distance <= site.r : null;
      }
      await tx`
        insert into hr_punch (company_id, employee_id, kind, at, source, location_id, lat, lng, accuracy_m, distance_m, inside, created_by)
        values (${co}, ${me.id}, ${kind}, now(), 'WEB', ${me.branch_id}, ${hasPos ? lat : null}, ${hasPos ? lng : null},
                ${hasPos && acc != null ? Math.round(acc) : null}, ${distance}, ${inside}, ${user.id})`;
    });
  } catch (e) { return err(e); }
  revalidatePath("/hr/me");
  revalidatePath("/hr/attendance", "layout");
  return { ok: true };
}

// ------------------------------------------------------------- corrections --

/** May this person decide a correction for this employee: attendance managers, and the employee's line manager. */
async function mayDecide(user: Awaited<ReturnType<typeof requireUser>>, employeeId: string) {
  if (can(user, "hr.attendance.manage")) return true;
  const [r] = await sql`
    select 1 from employee e join employee m on m.id = e.manager_id
     where e.id = ${employeeId} and m.user_id = ${user.id}`;
  return !!r;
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
async function applyCorrection(tx: TransactionSql, id: string, userId: string) {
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

/**
 * Asks to set a day's times. From the employee: waits for approval. From
 * someone who may decide it (an attendance manager or the line manager, not
 * for themselves): approved and applied at once.
 */
export async function requestCorrection(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const co = user.companyId;
  const me = await myEmployee(co, user.id);
  const employeeId = str(fd, "employee_id") || me?.id || "";
  if (!employeeId) return { error: "Your login is not linked to an employee." };
  const day = str(fd, "day"), inT = str(fd, "in_time"), outT = str(fd, "out_time"), reason = str(fd, "reason");
  if (!DATE.test(day)) return { error: "Choose the day to correct." };
  if (!inT && !outT) return { error: "Enter the clock-in time, the clock-out time, or both." };
  if ((inT && !TIME.test(inT)) || (outT && !TIME.test(outT))) return { error: "Enter times as HH:MM." };
  if (!reason) return { error: "Say why the day needs correcting." };
  const own = me?.id === employeeId;
  const decides = !own && (await mayDecide(user, employeeId));
  if (!own && !decides) return { error: "You may correct only your own days, or your team's." };
  try {
    const [e] = await sql`select branch_id from employee where id = ${employeeId} and company_id = ${co}`;
    if (!e) return { error: "That employee no longer exists." };
    if (!own) await assertMyBranch(e.branch_id);
    const { inAt, outAt } = instants(day, inT, outT);
    await sql.begin(async (tx) => {
      const [c] = await tx`
        insert into hr_attendance_correction (company_id, employee_id, day, in_at, out_at, reason, status,
                                              requested_by, decided_by, decided_at)
        values (${co}, ${employeeId}, ${day},
                ${inAt ? tx`(${inAt}::text::timestamp at time zone ${DISPLAY_TZ})` : null},
                ${outAt ? tx`(${outAt}::text::timestamp at time zone ${DISPLAY_TZ})` : null},
                ${reason}, ${decides ? "APPROVED" : "PENDING"}, ${user.id},
                ${decides ? user.id : null}, ${decides ? tx`now()` : null})
        returning id, in_at, out_at, (in_at > now() or out_at > now()) as future`;
      if (c.future) throw new Error("A correction cannot set a time that has not come yet.");
      if (decides) await applyCorrection(tx, c.id, user.id);
    });
  } catch (e) { return err(e); }
  revalidatePath("/hr/me");
  revalidatePath("/hr/attendance", "layout");
  return { ok: true };
}

export async function decideCorrection(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const id = str(fd, "id"), decision = str(fd, "decision"), note = str(fd, "note") || null;
  if (decision !== "APPROVED" && decision !== "REJECTED") return { error: "Approve or reject." };
  try {
    const [c] = await sql`select c.employee_id, c.status, e.branch_id, e.user_id from hr_attendance_correction c
                            join employee e on e.id = c.employee_id where c.id = ${id} and c.company_id = ${user.companyId}`;
    if (!c) return { error: "That correction no longer exists." };
    if (c.user_id === user.id) return { error: "You cannot decide your own correction." };
    if (!(await mayDecide(user, c.employee_id))) return { error: "Only an attendance manager or their line manager can decide this." };
    await assertMyBranch(c.branch_id);
    await sql.begin(async (tx) => {
      const [u] = await tx`update hr_attendance_correction set status = ${decision}, decided_by = ${user.id}, decided_at = now(),
                             decision_note = ${note} where id = ${id} and status = 'PENDING' returning id`;
      if (!u) throw new Error("Someone has already decided this correction.");
      if (decision === "APPROVED") await applyCorrection(tx, id, user.id);
    });
  } catch (e) { return err(e); }
  revalidatePath("/hr/me");
  revalidatePath("/hr/attendance", "layout");
  return { ok: true };
}

export async function cancelCorrection(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const me = await myEmployee(user.companyId, user.id);
  if (!me) return { error: "Your login is not linked to an employee." };
  const [u] = await sql`update hr_attendance_correction set status = 'CANCELLED', decided_by = ${user.id}, decided_at = now()
                         where id = ${str(fd, "id")} and employee_id = ${me.id} and status = 'PENDING' returning id`;
  if (!u) return { error: "Only your own waiting requests can be cancelled." };
  revalidatePath("/hr/me");
  revalidatePath("/hr/attendance", "layout");
  return { ok: true };
}

// ------------------------------------------------------------------ setup --

export async function saveShift(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("hr.attendance.manage");
  const co = user.companyId, id = str(fd, "id");
  const code = str(fd, "code").toUpperCase(), name = str(fd, "name");
  const start = str(fd, "start_time"), end = str(fd, "end_time");
  const grace = Number(str(fd, "grace_minutes") || 0), brk = Number(str(fd, "break_minutes") || 0);
  const days = fd.getAll("work_days").map(Number).filter((d) => d >= 1 && d <= 7);
  const isDefault = str(fd, "is_default") === "on", active = str(fd, "is_active") !== "off";
  if (!code || !name) return { error: "Give the shift a code and a name." };
  if (!TIME.test(start) || !TIME.test(end) || start === end) return { error: "Enter a start and an end time (HH:MM), not the same." };
  if (!Number.isInteger(grace) || grace < 0 || grace > 240) return { error: "Grace is 0 to 240 minutes." };
  if (!Number.isInteger(brk) || brk < 0 || brk > 480) return { error: "Break is 0 to 480 minutes." };
  if (!days.length) return { error: "Tick at least one working day." };
  try {
    await sql.begin(async (tx) => {
      if (isDefault) await tx`update hr_shift set is_default = false where company_id = ${co} and is_default and id is distinct from ${id || null}`;
      const v = { code, name, start_time: start, end_time: end, grace_minutes: grace, break_minutes: brk,
        work_days: days, is_default: isDefault, is_active: active };
      if (id) await tx`update hr_shift set ${tx(v)} where id = ${id} and company_id = ${co}`;
      else await tx`insert into hr_shift ${tx({ ...v, company_id: co })}`;
      // The first shift starts attendance today, so nobody is absent for the months before it.
      await tx`insert into hr_setting (company_id, attendance_from) values (${co}, ${todayLocal()}::text::date)
               on conflict (company_id) do update set attendance_from = coalesce(hr_setting.attendance_from, excluded.attendance_from)`;
    });
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return { error: /hr_shift_company_id_code_key/.test(m) ? "Another shift already has that code." : m };
  }
  revalidatePath("/hr/attendance", "layout");
  return { ok: true };
}

export async function saveHoliday(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("hr.attendance.manage");
  const day = str(fd, "day"), name = str(fd, "name");
  if (!DATE.test(day) || !name) return { error: "Enter the date and the holiday's name." };
  await sql`insert into hr_holiday (company_id, day, name) values (${user.companyId}, ${day}, ${name})
            on conflict (company_id, day) do update set name = excluded.name`;
  revalidatePath("/hr/attendance", "layout");
  return { ok: true };
}

export async function deleteHoliday(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("hr.attendance.manage");
  await sql`delete from hr_holiday where id = ${str(fd, "id")} and company_id = ${user.companyId}`;
  revalidatePath("/hr/attendance", "layout");
  return { ok: true };
}

/** A branch's pin and radius for clock-in; all blank clears it. */
export async function saveSite(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("hr.attendance.manage");
  const id = str(fd, "id");
  const lat = num(str(fd, "lat")), lng = num(str(fd, "lng")), r = num(str(fd, "radius"));
  const clear = lat == null && lng == null;
  if (!clear) {
    if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return { error: "Enter both latitude and longitude." };
    if (r == null || !Number.isInteger(r) || r < 20 || r > 5000) return { error: "Radius is 20 to 5,000 metres." };
  }
  try {
    await assertMyBranch(id);
    await sql`update location set geo_lat = ${clear ? null : lat}, geo_lng = ${clear ? null : lng}, geo_radius_m = ${clear ? null : r}
               where id = ${id} and company_id = ${user.companyId}`;
  } catch (e) { return err(e); }
  revalidatePath("/hr/attendance", "layout");
  return { ok: true };
}

/** The first day anyone is counted present or absent. */
export async function saveAttendanceFrom(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("hr.attendance.manage");
  const day = str(fd, "attendance_from");
  if (!DATE.test(day)) return { error: "Enter the date attendance starts." };
  await sql`insert into hr_setting (company_id, attendance_from) values (${user.companyId}, ${day}::text::date)
            on conflict (company_id) do update set attendance_from = excluded.attendance_from`;
  revalidatePath("/hr/attendance", "layout");
  revalidatePath("/hr/me");
  return { ok: true };
}

// --------------------------------------------------------------- overtime --

/**
 * Overtime (2026-11-30): hours past the shift, paid at the overtime multiple
 * once approved. The employee asks for their own; a manager (line manager or
 * attendance manager) records it approved, e.g. from the month sheet's
 * "worked past the shift" figure.
 */
export async function requestOvertime(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const co = user.companyId;
  const me = await myEmployee(co, user.id);
  const employeeId = str(fd, "employee_id") || me?.id || "";
  if (!employeeId) return { error: "Your login is not linked to an employee." };
  const day = str(fd, "day"), reason = str(fd, "reason") || null;
  const minutes = Math.round(Number(str(fd, "hours") || 0) * 60) + Math.round(Number(str(fd, "minutes") || 0));
  if (!DATE.test(day) || day > todayLocal()) return { error: "Choose the day the overtime was worked." };
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) return { error: "Enter the overtime in hours and minutes." };
  const own = me?.id === employeeId;
  const decides = !own && (await mayDecide(user, employeeId));
  if (!own && !decides) return { error: "You may record overtime only for yourself, or your team." };
  try {
    const [e] = await sql`select branch_id from employee where id = ${employeeId} and company_id = ${co}`;
    if (!e) return { error: "That employee no longer exists." };
    if (!own) await assertMyBranch(e.branch_id);
    const [dup] = await sql`select 1 from hr_overtime where employee_id = ${employeeId} and day = ${day}::text::date and status in ('PENDING', 'APPROVED')`;
    if (dup) return { error: "Overtime is already asked for or approved on that day." };
    await sql`insert into hr_overtime (company_id, employee_id, day, minutes, reason, status, requested_by, decided_by, decided_at)
              values (${co}, ${employeeId}, ${day}::text::date, ${minutes}, ${reason}, ${decides ? "APPROVED" : "PENDING"},
                      ${user.id}, ${decides ? user.id : null}, ${decides ? sql`now()` : null})`;
  } catch (e) { return err(e); }
  revalidatePath("/hr/me");
  revalidatePath("/hr/attendance", "layout");
  return { ok: true };
}

export async function decideOvertime(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const id = str(fd, "id"), decision = str(fd, "decision"), note = str(fd, "note") || null;
  if (decision !== "APPROVED" && decision !== "REJECTED") return { error: "Approve or reject." };
  try {
    const [o] = await sql`select o.employee_id, e.branch_id, e.user_id from hr_overtime o join employee e on e.id = o.employee_id
                           where o.id = ${id} and o.company_id = ${user.companyId}`;
    if (!o) return { error: "That request no longer exists." };
    if (o.user_id === user.id) return { error: "You cannot decide your own overtime." };
    if (!(await mayDecide(user, o.employee_id))) return { error: "Only an attendance manager or their line manager can decide this." };
    await assertMyBranch(o.branch_id);
    const [u] = await sql`update hr_overtime set status = ${decision}, decided_by = ${user.id}, decided_at = now(), decision_note = ${note}
                           where id = ${id} and status = 'PENDING' returning id`;
    if (!u) return { error: "Someone has already decided this request." };
  } catch (e) { return err(e); }
  revalidatePath("/hr/me");
  revalidatePath("/hr/attendance", "layout");
  return { ok: true };
}

export async function cancelOvertime(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const me = await myEmployee(user.companyId, user.id);
  const manage = can(user, "hr.attendance.manage");
  const [u] = await sql`update hr_overtime set status = 'CANCELLED', decided_by = ${user.id}, decided_at = now()
                         where id = ${str(fd, "id")} and company_id = ${user.companyId}
                           and ((employee_id = ${me?.id ?? null} and status = 'PENDING') or (${manage} and status in ('PENDING', 'APPROVED')))
                         returning id`;
  if (!u) return { error: "That overtime cannot be cancelled." };
  revalidatePath("/hr/me");
  revalidatePath("/hr/attendance", "layout");
  return { ok: true };
}
