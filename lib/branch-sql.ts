import { sql } from "./db";

type Sql = ReturnType<typeof sql>;

/**
 * True for a location that is the branch or anywhere under it. A warehouse's
 * bins (quarantine, out for delivery, on the way) sit two steps below their
 * branch, so looking at the parent alone leaves out whatever is booked there.
 * Works for a warehouse too: itself and its bins.
 */
export const underBranch = (col: Sql, branchId: string) => sql`${col} in (
  with recursive under as (select id from location where id = ${branchId}
    union all select l.id from location l join under u on l.parent_id = u.id)
  select id from under)`;

/** Every location of the company with the branch it belongs to, to join on: worked out once per location, not per row. */
export const branchOfLocations = (companyId: string) => sql`(
  select l.id, b.id as branch_id, b.name as branch_name from location l join location b on b.id = fn_location_branch(l.id) where l.company_id = ${companyId})`;
