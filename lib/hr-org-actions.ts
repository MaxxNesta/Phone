"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { sql } from "./db";
import { str } from "./input";
import { requirePermission } from "./auth";
import { assertMyBranch } from "./branch-scope";
import type { ActionResult } from "./actions";
import { DEPARTMENT_ICONS } from "./hr-org-icons";

/** Departments, positions, bonuses and fines (2026-12-01). Every action checks its permission first. */

const toast = (path: string, msg: string): never => redirect(`${path}${path.includes("?") ? "&" : "?"}toast=${encodeURIComponent(msg)}`);
const err = (e: unknown): ActionResult => {
  const m = e instanceof Error ? e.message : String(e);
  if (/hr_department_company_id_name_key/.test(m)) return { error: "There is already a department with that name." };
  if (/hr_position_company_id_name_key/.test(m)) return { error: "There is already a position with that name." };
  return { error: m };
};
const name = (fd: FormData) => str(fd, "name").replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------- departments --

export async function saveDepartment(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("hr.employees.edit");
  const co = user.companyId, id = str(fd, "id"), n = name(fd), icon = str(fd, "icon");
  if (!n) return { error: "Name the department." };
  if (n.length > 80) return { error: "Keep the name under 80 characters." };
  const ic = icon && icon in DEPARTMENT_ICONS ? icon : null;
  try {
    // A rename reaches every employee and position through the names' foreign keys.
    if (id) {
      const [r] = await sql`update hr_department set name = ${n}, icon = ${ic} where id = ${id} and company_id = ${co} returning id`;
      if (!r) return { error: "That department no longer exists." };
    } else await sql`insert into hr_department (company_id, name, icon) values (${co}, ${n}, ${ic})`;
  } catch (e) { return err(e); }
  revalidatePath("/hr", "layout");
  return toast("/hr/employees/departments", id ? "Department saved" : "Department added");
}

/** Only an empty department goes; its positions stay, without a department. */
export async function deleteDepartment(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("hr.employees.edit");
  const co = user.companyId, id = str(fd, "id");
  try {
    await sql.begin(async (tx) => {
      const [d] = await tx`select name from hr_department where id = ${id} and company_id = ${co} for update`;
      if (!d) return;
      const [used] = await tx`select count(*)::int as n from employee where company_id = ${co} and department = ${d.name}`;
      if (used.n > 0) throw new Error(`${d.name} still has ${used.n} employee${used.n === 1 ? "" : "s"}. Move them first.`);
      await tx`update hr_position set department = null where company_id = ${co} and department = ${d.name}`;
      await tx`delete from hr_department where id = ${id}`;
    });
  } catch (e) { return err(e); }
  revalidatePath("/hr", "layout");
  return { ok: true };
}

export async function savePosition(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("hr.employees.edit");
  const co = user.companyId, id = str(fd, "id"), n = name(fd), dep = str(fd, "department") || null;
  if (!n) return { error: "Name the position." };
  if (n.length > 80) return { error: "Keep the name under 80 characters." };
  try {
    if (dep) { const [d] = await sql`select 1 from hr_department where company_id = ${co} and name = ${dep}`; if (!d) return { error: "That department no longer exists." }; }
    if (id) {
      const [r] = await sql`update hr_position set name = ${n}, department = ${dep} where id = ${id} and company_id = ${co} returning id`;
      if (!r) return { error: "That position no longer exists." };
    } else await sql`insert into hr_position (company_id, name, department) values (${co}, ${n}, ${dep})`;
  } catch (e) { return err(e); }
  revalidatePath("/hr", "layout");
  return toast("/hr/employees/departments", id ? "Position saved" : "Position added");
}

export async function deletePosition(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("hr.employees.edit");
  const co = user.companyId, id = str(fd, "id");
  const [p] = await sql`select name from hr_position where id = ${id} and company_id = ${co}`;
  if (p) {
    const [used] = await sql`select count(*)::int as n from employee where company_id = ${co} and position = ${p.name}`;
    if (used.n > 0) return { error: `${used.n} employee${used.n === 1 ? " is" : "s are"} still ${p.name}. Change them first.` };
    try { await sql`delete from hr_position where id = ${id} and company_id = ${co}`; } catch (e) { return err(e); }
  }
  revalidatePath("/hr", "layout");
  return { ok: true };
}

// ------------------------------------------------------------ bonuses & fines --

/** The posted regular payroll that already paid this person for this day, if any. */
async function paidBy(co: string, employeeId: string, day: string) {
  const [r] = await sql`
    select o.run_no from hr_payslip s join hr_payroll_run o on o.id = s.run_id join document od on od.id = o.document_id and od.status = 'POSTED'
     where s.company_id = ${co} and s.employee_id = ${employeeId} and o.kind = 'REGULAR'
       and ${day}::text::date between o.period_start and o.period_end limit 1`;
  return (r?.run_no as string | undefined) ?? null;
}

/**
 * A bonus or fine for one person on a day. Payroll prepared for that day
 * picks it up; once a posted payroll covers it, it is history and stays.
 */
export async function saveBonusFine(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("hr.salary.edit");
  const co = user.companyId, id = str(fd, "id");
  const emp = str(fd, "employee_id"), kind = str(fd, "kind"), day = str(fd, "day");
  const amt = str(fd, "amount").replace(/,/g, "").trim(), reason = str(fd, "reason").replace(/\s+/g, " ").trim();
  if (!emp) return { error: "Choose the employee." };
  if (kind !== "BONUS" && kind !== "FINE") return { error: "Choose bonus or fine." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: "Enter the date." };
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(amt) || Number(amt) <= 0) return { error: "Enter an amount above zero, like 20000." };
  if (!reason) return { error: `Say what the ${kind === "BONUS" ? "bonus" : "fine"} is for; it shows on the payslip.` };
  if (reason.length > 120) return { error: "Keep the reason under 120 characters." };
  try {
    const [e] = await sql`select branch_id, full_name from employee where id = ${emp} and company_id = ${co}`;
    if (!e) return { error: "That employee is not in this company." };
    await assertMyBranch(e.branch_id);
    if (id) {
      const [old] = await sql`select employee_id, to_char(day, 'YYYY-MM-DD') as day from hr_bonus_fine where id = ${id} and company_id = ${co}`;
      if (!old) return { error: "That entry no longer exists." };
      const was = await paidBy(co, old.employee_id, old.day);
      if (was) return { error: `Payroll ${was} has already paid this. Correct it on a supplementary payroll instead.` };
    }
    const now = await paidBy(co, emp, day);
    if (now) return { error: `Payroll ${now} for that date is posted. Choose a later date, or use a supplementary payroll.` };
    const v = { employee_id: emp, kind, day, amount: amt, reason };
    if (id) await sql`update hr_bonus_fine set ${sql(v)}, updated_at = now() where id = ${id} and company_id = ${co}`;
    else await sql`insert into hr_bonus_fine ${sql({ ...v, company_id: co, created_by: user.id })}`;
  } catch (e) { return err(e); }
  revalidatePath("/hr", "layout");
  return toast("/hr/bonuses", `${kind === "BONUS" ? "Bonus" : "Fine"} saved`);
}

export async function deleteBonusFine(_prev: unknown, fd: FormData): Promise<ActionResult> {
  const user = await requirePermission("hr.salary.edit");
  const co = user.companyId, id = str(fd, "id");
  try {
    const [b] = await sql`select b.employee_id, to_char(b.day, 'YYYY-MM-DD') as day, e.branch_id from hr_bonus_fine b join employee e on e.id = b.employee_id
                           where b.id = ${id} and b.company_id = ${co}`;
    if (b) {
      await assertMyBranch(b.branch_id);
      const was = await paidBy(co, b.employee_id, b.day);
      if (was) return { error: `Payroll ${was} has already paid this; it stays.` };
      await sql`delete from hr_bonus_fine where id = ${id} and company_id = ${co}`;
    }
  } catch (e) { return err(e); }
  revalidatePath("/hr", "layout");
  return { ok: true };
}
