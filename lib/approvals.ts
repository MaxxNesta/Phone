import { sql } from "./db";
import { can, type SessionUser } from "./auth-core";
import { corrections, overtime } from "./attendance";
import { leaveRequests, leaveSpan, fmtDays } from "./leave";
import { hours } from "./attendance-calc";

/**
 * Everything waiting for this person to decide (2026-11-30): day fixes,
 * overtime and leave, in one list — the manager's screen on the phone app
 * too. Fixes and overtime: attendance managers, or the line manager. Leave:
 * the line manager first, HR (hr.leave.manage) at either step. Never one's own.
 */
export type Approval = {
  id: string; kind: "FIX" | "OVERTIME" | "LEAVE"; employeeId: string; name: string; code: string;
  title: string; detail: string; reason: string | null; step: string; hrStep: boolean;
};

export async function approvalsFor(user: SessionUser, seen: string[] | null) {
  const co = user.companyId;
  const [mine, fixes, ot, leave] = await Promise.all([
    sql`select e.id, e.user_id from employee e join employee m on m.id = e.manager_id where m.user_id = ${user.id}`,
    corrections(co, seen, { status: "PENDING" }),
    overtime(co, seen, { status: "PENDING" }),
    leaveRequests(co, seen, { open: true }),
  ]);
  const team = new Set(mine.map((r) => r.id as string));
  const manageAtt = can(user, "hr.attendance.manage"), hr = can(user, "hr.leave.manage");
  const own = (empUser: string | null) => empUser === user.id;
  const out: Approval[] = [];
  const userOf = new Map<string, string | null>();
  if (fixes.length) {
    for (const r of await sql`select id, user_id from employee where id = any(${fixes.map((f) => f.employee_id)}::uuid[])`) userOf.set(r.id, r.user_id);
  }
  for (const c of fixes) {
    if (own(userOf.get(c.employee_id) ?? null) || !(manageAtt || team.has(c.employee_id))) continue;
    out.push({ id: c.id, kind: "FIX", employeeId: c.employee_id, name: c.employee_name, code: c.employee_code,
      title: `${c.day} · ${[c.in_at ? `in ${c.in_at}` : "", c.out_at ? `out ${c.out_at}` : ""].filter(Boolean).join(", ")}`,
      detail: "Fix a day", reason: c.reason, step: "", hrStep: false });
  }
  for (const o of ot) {
    if (own(o.employee_user_id) || !(manageAtt || team.has(o.employee_id))) continue;
    out.push({ id: o.id, kind: "OVERTIME", employeeId: o.employee_id, name: o.employee_name, code: o.employee_code,
      title: `${o.day} · ${hours(o.minutes)}`, detail: "Overtime", reason: o.reason, step: "", hrStep: false });
  }
  for (const r of leave) {
    if (own(r.employee_user_id)) continue;
    const asManager = r.status === "PENDING" && r.manager_user_id === user.id;
    if (!hr && !asManager) continue;
    out.push({ id: r.id, kind: "LEAVE", employeeId: r.employee_id, name: r.employee_name, code: r.employee_code,
      title: `${r.type_name.replace(/ leave$/i, "")} · ${leaveSpan(r)} · ${fmtDays(r.days)}`, detail: "Leave", reason: r.reason,
      step: r.status === "MANAGER_APPROVED" ? `Approved by ${r.manager_by ?? "manager"}` : r.manager_user_id ? "Manager step" : "No line manager",
      hrStep: hr });
  }
  return out;
}
