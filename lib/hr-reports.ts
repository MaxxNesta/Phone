import { sql } from "./db";
import { addDays } from "./attendance-calc";
import { staff, attendanceDays, shopNow } from "./attendance";
import { balances } from "./leave";

/**
 * HR reports (2026-12-01): attendance, lates, leave left, pay and wage
 * history. Each is a fixed handful of set-based queries however many people
 * there are; attendance reuses the same day logic as the boards and payroll.
 */

const branchWhere = (seen: string[] | null, col: string) => (seen ? sql`and ${sql(col)} = any(${seen}::uuid[])` : sql``);

/** A YYYY-MM month as its first and last day. */
export function monthSpan(month: string) {
  const [y, m] = month.split("-").map(Number);
  const from = `${month}-01`;
  const to = addDays(new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10), -1);
  return { from, to };
}

export type AttendanceLine = {
  id: string; code: string; name: string; branch_id: string; branch: string; department: string | null;
  due: number; present: number; late: number; lateMinutes: number; lates: number[]; early: number; earlyMinutes: number;
  absent: number; leave: number; incomplete: number; worked: number;
};

/** Each person on attendance over a month, counted up to today. */
export async function attendanceReport(co: string, seen: string[] | null, month: string) {
  const { from, to } = monthSpan(month);
  const people = await staff(co, seen);
  if (!people.length) return [] as AttendanceLine[];
  const { rows } = await attendanceDays(co, people, from, to);
  const today = shopNow().today;
  return rows.map(({ person: p, days }) => {
    const past = days.filter((d) => d.day <= today);
    const lateDays = past.filter((d) => d.late > 0), earlyDays = past.filter((d) => d.early > 0);
    return {
      id: p.id, code: p.code, name: p.full_name, branch_id: p.branch_id, branch: p.branch, department: p.department,
      due: past.filter((d) => d.scheduled && !d.holiday).length,
      present: past.filter((d) => d.in != null).length,
      late: lateDays.length, lateMinutes: lateDays.reduce((t, d) => t + d.late, 0), lates: lateDays.map((d) => d.late),
      early: earlyDays.length, earlyMinutes: earlyDays.reduce((t, d) => t + d.early, 0),
      absent: past.filter((d) => d.status === "ABSENT").length,
      leave: past.filter((d) => d.status === "LEAVE").length,
      incomplete: past.filter((d) => d.status === "INCOMPLETE").length,
      worked: past.reduce((t, d) => t + d.worked, 0),
    };
  });
}

/** Every active employee's leave for a year, by type. */
export async function leaveReport(co: string, seen: string[] | null, year: number) {
  const people = await sql`select e.id, e.code, e.full_name as name, e.branch_id, l.name as branch, e.department
                             from employee e join location l on l.id = e.branch_id
                            where e.company_id = ${co} and e.status = 'ACTIVE' ${branchWhere(seen, "e.branch_id")} order by e.code`;
  const { types, byEmployee } = await balances(co, people.map((p) => p.id as string), year);
  return { types, people: people as unknown as { id: string; code: string; name: string; branch_id: string; branch: string; department: string | null }[], byEmployee };
}

export type PayLine = {
  payslip_id: string; employee_id: string; code: string; name: string; branch_id: string; branch: string;
  run_id: string; run_no: string; run_kind: string; posted: boolean; amounts: Record<string, number>; gross: number; deductions: number; net: number;
};

/** Every payslip of payrolls for a month (drafts and posted), its lines added up by kind. */
export async function payReport(co: string, seen: string[] | null, month: string) {
  const { from } = monthSpan(month);
  const rows = await sql`
    select s.id as payslip_id, s.employee_id, s.employee_code as code, s.employee_name as name, r.branch_id, l.name as branch,
           r.id as run_id, r.run_no, r.kind as run_kind, coalesce(d.status = 'POSTED', false) as posted, x.kind, sum(x.amount)::float8 as amount
      from hr_payroll_run r
      join location l on l.id = r.branch_id
      left join document d on d.id = r.document_id
      join hr_payslip s on s.run_id = r.id
      join hr_payslip_line x on x.payslip_id = s.id
     where r.company_id = ${co} and r.period_start = ${from}::text::date and (r.status = 'DRAFT' or d.status = 'POSTED')
       ${branchWhere(seen, "r.branch_id")}
     group by s.id, r.id, l.name, d.status, x.kind
     order by s.employee_code, r.run_no`;
  const by = new Map<string, PayLine>();
  const EARN = new Set(["BASIC", "ALLOWANCE", "OVERTIME", "COMMISSION", "BONUS", "OTHER_EARNING"]);
  for (const r of rows) {
    const p: PayLine = by.get(r.payslip_id) ?? { payslip_id: r.payslip_id, employee_id: r.employee_id, code: r.code, name: r.name, branch_id: r.branch_id,
      branch: r.branch, run_id: r.run_id, run_no: r.run_no, run_kind: r.run_kind, posted: r.posted, amounts: {}, gross: 0, deductions: 0, net: 0 };
    p.amounts[r.kind] = (p.amounts[r.kind] ?? 0) + Number(r.amount);
    if (EARN.has(r.kind)) p.gross += Number(r.amount); else if (r.kind !== "EMPLOYER_SSB") p.deductions += Number(r.amount);
    p.net = p.gross - p.deductions;
    by.set(r.payslip_id, p);
  }
  return [...by.values()];
}

export type WageLine = {
  id: string; employee_id: string; code: string; name: string; branch_id: string; branch: string;
  effective_from: string; basic: number; before: number | null; notes: string | null; allowances: number;
};

/** Every salary setting ever made, with the basic it replaced. */
export async function wageReport(co: string, seen: string[] | null) {
  return (await sql`
    select h.id, h.employee_id, e.code, e.full_name as name, e.branch_id, l.name as branch,
           to_char(h.effective_from, 'YYYY-MM-DD') as effective_from, h.basic::float8 as basic,
           (lag(h.basic) over (partition by h.employee_id order by h.effective_from, h.created_at))::float8 as before, h.notes,
           coalesce((select sum(a.amount) from hr_salary_allowance a where a.salary_id = h.id), 0)::float8 as allowances
      from hr_salary h join employee e on e.id = h.employee_id join location l on l.id = e.branch_id
     where h.company_id = ${co} ${branchWhere(seen, "e.branch_id")}
     order by h.effective_from desc, e.code`) as unknown as WageLine[];
}
