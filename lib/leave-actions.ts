"use server";

import { revalidatePath } from "next/cache";
import { sql } from "./db";
import { todayLocal } from "./format";
import { requireUser, requirePermission, requireAddon, can } from "./auth";
import { assertMyBranch } from "./branch-scope";
import { str } from "./input";
import type { ActionResult } from "./actions";
import { myEmployee } from "./attendance";
import { ensureLeaveTypes } from "./leave";
import { askLeave } from "./staff-core";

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
  await requireAddon("hr");
  const co = user.companyId;
  const me = await myEmployee(co, user.id);
  const employeeId = str(fd, "employee_id") || me?.id || "";
  if (!employeeId) return { error: "Your login is not linked to an employee." };
  const own = me?.id === employeeId;
  const hr = can(user, "hr.leave.manage");
  if (!own && !hr) return { error: "You may ask leave only for yourself." };

  const typeId = str(fd, "leave_type_id"), from = str(fd, "start_date"), to = str(fd, "end_date") || from;
  const part = (str(fd, "part") || "FULL") as "FULL" | "AM" | "PM";
  try {
    if (!own) {
      const [e] = await sql`select branch_id from employee where id = ${employeeId} and company_id = ${co}`;
      if (!e) return { error: "That employee no longer exists." };
      await assertMyBranch(e.branch_id);
    }
    // Recorded by HR for someone else: approved as made.
    await askLeave(co, employeeId, { typeId, from, to, part, reason: str(fd, "reason") || null }, user.id, !own && hr ? user.id : null);
  } catch (e) { return err(e); }
  refresh();
  return { ok: true };
}

export async function decideLeave(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requireUser();
  await requireAddon("hr");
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
  await requireAddon("hr");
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
