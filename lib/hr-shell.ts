import { cache } from "react";
import { sql } from "@/lib/db";

/**
 * The login's own employee, if any: whether they clock in, and whether
 * anyone reports to them. One indexed lookup per request, shared by the
 * ERP sidebar and the HR area's menu (React cache).
 */
export const linkedEmployee = cache(async (userId: string) => {
  const [r] = await sql`
    select clock_in, exists (select 1 from employee r where r.manager_id = employee.id and r.status = 'ACTIVE') as manages
      from employee where user_id = ${userId} and status = 'ACTIVE'`.catch(() => []);
  return (r as { clock_in: string; manages: boolean } | undefined) ?? null;
});

/** The branch name shown while previewing a role; only asked for then. */
export const branchName = cache(async (branchId: string) =>
  ((await sql`select name from location where id = ${branchId}`)[0]?.name as string | undefined));
