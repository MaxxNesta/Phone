"use server";

import { revalidatePath } from "next/cache";
import { sql } from "./db";
import { todayLocal } from "./format";
import { requireUser, requirePermission, can } from "./auth";
import { assertMyBranch } from "./branch-scope";
import { str } from "./input";
import type { ActionResult } from "./actions";
import { leaveDays } from "./attendance-calc";
import { myEmployee } from "./attendance";
import { ensureLeaveTypes, workDaysOf, holidaySet, fmtDays } from "./leave";

/**
 * Leave writes (2026-11-30). Asking: the employee for themselves, or HR for
 * anyone (approved as recorded). Approving: the line manager first, then HR;
 * HR approving at either step completes it. Nobody decides their own.
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const err = (e: unknown): ActionResult => ({ error: e instanceof Error ? e.message : String(e) });
const refresh = () => { revalidatePath("/hr/me", "layout"); revalidatePath("/hr/leave", "layout"); revalidatePath("/hr/attendance", "layout"); };

type User = Awaited<ReturnType<typeof requireUser>>;

/** Is this user the employee's line manager (through the manager's linked login)? */
async function isLineManager(user: User, employeeId: string) {
  const [r] = await sql`select 1 from employee e join employee m on m.id = e.manager_id where e.id = ${employeeId} and m.user_id = ${user.id}`;
  return !!r;
}

export async function requestLeave(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const co = user.companyId;
  const me = await myEmployee(co, user.id);
  const employeeId = str(fd, "employee_id") || me?.id || "";
  if (!employeeId) return { error: "Your login is not linked to an employee." };
  const own = me?.id === employeeId;
  const hr = can(user, "hr.leave.manage");
  if (!own && !hr) return { error: "You may ask leave only for yourself." };

  const typeId = str(fd, "leave_type_id"), from = str(fd, "start_date"), to = str(fd, "end_date") || from;
  const part = (str(fd, "part") || "FULL") as "FULL" | "AM" | "PM";
  const reason = str(fd, "reason") || null;
  if (!typeId) return { error: "Choose the type of leave." };
  if (!DATE.test(from) || !DATE.test(to) || to < from) return { error: "Choose the first and last day of leave." };
  if (from.slice(0, 4) !== to.slice(0, 4)) return { error: "Leave cannot run across 31 December. Ask for the days in each year separately." };
  if (!["FULL", "AM", "PM"].includes(part) || (part !== "FULL" && from !== to)) return { error: "A half day is one day: the morning or the afternoon." };
  if (own && !hr && to < todayLocal()) return { error: "Leave already over is recorded by HR." };

  try {
    const [t] = await sql`select * from hr_leave_type where id = ${typeId} and company_id = ${co} and is_active`;
    if (!t) return { error: "That type of leave is not in use." };
    if (part !== "FULL" && !t.half_days) return { error: `${t.name} is taken in whole days.` };
    const [e] = await sql`select id, branch_id, status, joined_on, to_char(joined_on, 'YYYY-MM-DD') as joined from employee where id = ${employeeId} and company_id = ${co}`;
    if (!e || e.status !== "ACTIVE") return { error: "That employee is not active." };
    if (!own) await assertMyBranch(e.branch_id);
    if (t.min_service_months > 0 && e.joined) {
      const [ok] = await sql`select (${e.joined}::text::date + make_interval(months => ${t.min_service_months})) <= ${from}::text::date as ok`;
      if (!ok.ok) return { error: `${t.name} needs ${t.min_service_months} months of service; they joined on ${e.joined}.` };
    }
    const days = leaveDays({ from, to, part, counts: t.counts, workDays: await workDaysOf(co, employeeId), holidays: await holidaySet(co, from, to) });
    if (days <= 0) return { error: "Those dates have no working days to take as leave." };

    // Recorded by HR for someone else: approved as made.
    const approved = !own && hr;
    await sql.begin(async (tx) => {
      // One request at a time per person, so two at once cannot both pass the checks.
      await tx`select 1 from employee where id = ${employeeId} for update`;
      const clash = await tx`
        select to_char(start_date, 'YYYY-MM-DD') as s, part from hr_leave_request
         where employee_id = ${employeeId} and status in ('PENDING', 'MANAGER_APPROVED', 'APPROVED')
           and start_date <= ${to}::text::date and end_date >= ${from}::text::date`;
      // A morning and an afternoon of the same day may sit side by side.
      const real = clash.filter((c) => !(part !== "FULL" && c.part !== "FULL" && c.part !== part));
      if (real.length) throw new Error("There is already leave asked for or approved on some of those days.");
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
                ${approved ? "APPROVED" : "PENDING"}, ${user.id}, ${approved ? user.id : null}, ${approved ? tx`now()` : null})`;
    });
  } catch (e) { return err(e); }
  refresh();
  return { ok: true };
}

export async function decideLeave(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const id = str(fd, "id"), decision = str(fd, "decision"), note = str(fd, "note") || null;
  if (decision !== "APPROVE" && decision !== "REJECT") return { error: "Approve or reject." };
  try {
    const [r] = await sql`select r.employee_id, r.status, e.branch_id, e.user_id from hr_leave_request r join employee e on e.id = r.employee_id
                           where r.id = ${id} and r.company_id = ${user.companyId}`;
    if (!r) return { error: "That request no longer exists." };
    if (r.user_id === user.id) return { error: "You cannot decide your own leave." };
    const hr = can(user, "hr.leave.manage");
    const manager = await isLineManager(user, r.employee_id);
    if (!hr && !(manager && r.status === "PENDING")) {
      return { error: r.status === "MANAGER_APPROVED" ? "The line manager has approved; HR approves next." : "Only their line manager or HR can decide this." };
    }
    if (hr) await assertMyBranch(r.branch_id);
    const next = decision === "REJECT" ? "REJECTED" : hr ? "APPROVED" : "MANAGER_APPROVED";
    const done = next !== "MANAGER_APPROVED";
    const [u] = await sql`
      update hr_leave_request set status = ${next},
             manager_by = case when ${!hr} then ${user.id}::uuid else manager_by end,
             manager_at = case when ${!hr} then now() else manager_at end,
             decided_by = case when ${done} then ${user.id}::uuid else decided_by end,
             decided_at = case when ${done} then now() else decided_at end,
             decision_note = coalesce(${note}, decision_note)
       where id = ${id} and status = ${r.status} returning id`;
    if (!u) return { error: "Someone has just decided this request." };
  } catch (e) { return err(e); }
  refresh();
  return { ok: true };
}

/** The employee withdraws leave not yet started; HR may cancel any approved leave. */
export async function cancelLeave(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requireUser();
  const id = str(fd, "id");
  const me = await myEmployee(user.companyId, user.id);
  const hr = can(user, "hr.leave.manage");
  const [r] = await sql`select employee_id, status, to_char(start_date, 'YYYY-MM-DD') as s from hr_leave_request where id = ${id} and company_id = ${user.companyId}`;
  if (!r || !["PENDING", "MANAGER_APPROVED", "APPROVED"].includes(r.status)) return { error: "That request cannot be cancelled." };
  const own = me?.id === r.employee_id;
  if (!hr && !(own && (r.status !== "APPROVED" || r.s > todayLocal()))) {
    return { error: own ? "Leave that has started is cancelled by HR." : "Only the employee or HR can cancel this." };
  }
  await sql`update hr_leave_request set status = 'CANCELLED', decided_by = ${user.id}, decided_at = now() where id = ${id} and status = ${r.status}`;
  refresh();
  return { ok: true };
}

// ------------------------------------------------------------------ setup --

export async function saveLeaveType(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("hr.leave.manage");
  const co = user.companyId, id = str(fd, "id");
  await ensureLeaveTypes(co);
  const code = str(fd, "code").toUpperCase(), name = str(fd, "name");
  const daysText = str(fd, "days_per_year").trim();
  const days = daysText === "" ? null : Number(daysText);
  const counts = str(fd, "counts") === "CALENDAR" ? "CALENDAR" : "WORKDAYS";
  const service = Number(str(fd, "min_service_months") || 0);
  if (!code || !name) return { error: "Give the leave type a code and a name." };
  if (days != null && (!Number.isFinite(days) || days < 0 || days > 400 || (days * 2) % 1 !== 0)) return { error: "Days a year is a number in halves (6, 7.5), or blank for no limit." };
  if (!Number.isInteger(service) || service < 0 || service > 600) return { error: "Service needed is whole months." };
  const v = { code, name, days_per_year: days, paid: str(fd, "paid") === "on", counts,
    half_days: counts === "WORKDAYS" && str(fd, "half_days") === "on", min_service_months: service,
    seq: Number(str(fd, "seq") || 0) || 0, is_active: str(fd, "retired") !== "on" };
  try {
    if (id) await sql`update hr_leave_type set ${sql(v)} where id = ${id} and company_id = ${co}`;
    else await sql`insert into hr_leave_type ${sql({ ...v, company_id: co, seq: v.seq || 99 })}`;
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return { error: /hr_leave_type_company_id_code_key/.test(m) ? "Another leave type already has that code." : m };
  }
  refresh();
  return { ok: true };
}

/** One person's days of a type for a year; blank goes back to the type's days. */
export async function saveEntitlement(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("hr.leave.manage");
  const co = user.companyId;
  const emp = str(fd, "employee_id"), type = str(fd, "leave_type_id"), year = Number(str(fd, "year"));
  const text = str(fd, "days").trim();
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return { error: "Choose the year." };
  try {
    const [e] = await sql`select branch_id from employee where id = ${emp} and company_id = ${co}`;
    const [t] = await sql`select 1 from hr_leave_type where id = ${type} and company_id = ${co}`;
    if (!e || !t) return { error: "That employee or leave type is not in this company." };
    await assertMyBranch(e.branch_id);
    if (text === "") {
      await sql`delete from hr_leave_entitlement where employee_id = ${emp} and leave_type_id = ${type} and year = ${year}`;
    } else {
      const d = Number(text);
      if (!Number.isFinite(d) || d < 0 || d > 400 || (d * 2) % 1 !== 0) return { error: "Days is a number in halves." };
      await sql`insert into hr_leave_entitlement (company_id, employee_id, leave_type_id, year, days, note, updated_by)
                values (${co}, ${emp}, ${type}, ${year}, ${d}, ${str(fd, "note") || null}, ${user.id})
                on conflict (employee_id, leave_type_id, year) do update
                  set days = excluded.days, note = excluded.note, updated_by = excluded.updated_by, updated_at = now()`;
    }
  } catch (e) { return err(e); }
  refresh();
  return { ok: true };
}
