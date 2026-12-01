import { sql } from "./db";

/**
 * Departments and positions (2026-12-01): the company's lists, with who is
 * in them. employee.department / .position are names pointing at these
 * (migration 0246): renaming cascades, a typed name adds itself.
 */
export type DepartmentRow = {
  id: string; name: string; icon: string | null; staff: number; active: number;
  positions: { id: string; name: string; staff: number }[];
};

/** Every department with its active and total headcount and its positions, in two queries. */
export async function departments(co: string, seen: string[] | null) {
  const branch = seen ? sql`and e.branch_id = any(${seen}::uuid[])` : sql``;
  const [deps, poss, [loose]] = await Promise.all([
    sql`select d.id, d.name, d.icon, count(e.id)::int as staff, count(e.id) filter (where e.status = 'ACTIVE')::int as active
          from hr_department d left join employee e on e.company_id = d.company_id and e.department = d.name ${branch}
         where d.company_id = ${co} group by d.id order by d.name`,
    sql`select p.id, p.name, p.department, count(e.id) filter (where e.status = 'ACTIVE')::int as staff
          from hr_position p left join employee e on e.company_id = p.company_id and e.position = p.name ${branch}
         where p.company_id = ${co} group by p.id order by p.name`,
    sql`select count(*) filter (where e.department is null and e.status = 'ACTIVE')::int as n from employee e where e.company_id = ${co} ${branch}`,
  ]);
  const list: DepartmentRow[] = deps.map((d) => ({
    id: d.id, name: d.name, icon: d.icon, staff: d.staff, active: d.active,
    positions: poss.filter((p) => p.department === d.name).map((p) => ({ id: p.id, name: p.name, staff: p.staff })),
  }));
  const unplaced = poss.filter((p) => !p.department).map((p) => ({ id: p.id, name: p.name, staff: p.staff }));
  return { list, unplaced, noDepartment: Number(loose?.n ?? 0) };
}

/** Names for the employee form's suggestions. */
export async function orgNames(co: string) {
  const [d, p] = await Promise.all([
    sql`select name from hr_department where company_id = ${co} order by name`,
    sql`select name, department from hr_position where company_id = ${co} order by name`,
  ]);
  return { departments: d.map((x) => x.name as string), positions: p.map((x) => ({ name: x.name as string, department: x.department as string | null })) };
}

// ---------------------------------------------------------- bonuses & fines --

export type BonusFineRow = {
  id: string; employee_id: string; employee_code: string; employee_name: string; branch_id: string; branch: string;
  kind: "BONUS" | "FINE"; day: string; amount: string; reason: string; created_by_name: string | null;
  run_id: string | null; run_no: string | null; run_posted: boolean;
};

/**
 * Bonuses and fines, newest first, with the regular payroll that covers each
 * one's day for that person (a posted one first): that payroll has paid it,
 * or a draft will once prepared again.
 */
export async function bonusFines(co: string, seen: string[] | null, opts: { id?: string } = {}) {
  return (await sql`
    select b.id, b.employee_id, e.code as employee_code, e.full_name as employee_name, e.branch_id, l.name as branch,
           b.kind, to_char(b.day, 'YYYY-MM-DD') as day, b.amount::text, b.reason, u.name as created_by_name,
           pr.id as run_id, pr.run_no, coalesce(pr.posted, false) as run_posted
      from hr_bonus_fine b
      join employee e on e.id = b.employee_id
      join location l on l.id = e.branch_id
      left join app_user u on u.id = b.created_by
      left join lateral (
        select o.id, o.run_no, (od.status = 'POSTED') as posted
          from hr_payslip s join hr_payroll_run o on o.id = s.run_id left join document od on od.id = o.document_id
         where s.employee_id = b.employee_id and o.kind = 'REGULAR' and b.day between o.period_start and o.period_end
           and (o.status = 'DRAFT' or od.status = 'POSTED')
         order by (od.status = 'POSTED') desc nulls last limit 1) pr on true
     where b.company_id = ${co} ${seen ? sql`and e.branch_id = any(${seen}::uuid[])` : sql``}
       ${opts.id ? sql`and b.id = ${opts.id}` : sql``}
     order by b.day desc, b.created_at desc`) as unknown as BonusFineRow[];
}
