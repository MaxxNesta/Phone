import { cache } from "react";
import { underBranch } from "./branch-sql";
import { requireUser, currentUser } from "./auth";
import { locationsForUser, visibleLocationsForUser, visibleBranchForUser } from "./branch-rule";
import { sql } from "./db";
import { isUuid } from "./input";

/** The rule (lib/branch-rule.ts), once per request. */
export const allowedLocations = cache(locationsForUser);

/** The signed-in person's allowed locations (null = all). */
export async function myLocations(): Promise<Set<string> | null> {
  const user = await currentUser();
  return user ? allowedLocations(user) : new Set();
}

/** Keeps only the rows at a location the signed-in person may use. */
export async function onlyMyLocations<T extends { id: string }>(rows: T[]): Promise<T[]> {
  const mine = await myLocations();
  return mine ? rows.filter((r) => mine.has(r.id)) : rows;
}

/**
 * Refuses a posting at a location outside the person's branch. Called by every
 * action that takes a location from the request, because a form showing only
 * one branch is no protection against a request that names another.
 */
export async function assertMyBranch(...locationIds: (string | null | undefined)[]) {
  const user = await requireUser();
  const mine = await allowedLocations(user);
  if (!mine) return;
  if (mine.size === 0) {
    throw new Error("You have not been given a branch yet. Ask an administrator to set the branch you work at.");
  }
  for (const id of locationIds) {
    if (id && !mine.has(id)) {
      throw new Error("That location belongs to another branch. You can only work at your own branch.");
    }
  }
}

const visibleFor = cache(visibleLocationsForUser);

/**
 * Refuses a posting built on another branch's order, invoice or delivery, by
 * document or by line: the same rule the form's list follows, because the list
 * is no protection against a request that names one it did not offer.
 */
export async function assertSourcesSeen(companyId: string, documentIds: (string | null | undefined)[], lineIds: (string | null | undefined)[]) {
  const seen = await seenLocations();
  const docs = documentIds.filter((id): id is string => !!id), lines = [...new Set(lineIds.filter((id): id is string => !!id))];
  if (!seen || !(docs.length + lines.length)) return;
  const [other] = await sql`
    select d.doc_no from document d
     where d.company_id = ${companyId} and d.location_id is not null and not d.location_id = any(${seen}::uuid[])
       and (d.id = any(${docs}::uuid[]) or d.id in (select document_id from document_line where id = any(${lines}::uuid[]))) limit 1`;
  if (other) throw new Error(`${other.doc_no} belongs to another branch. You can only work at your own branch.`);
}

/**
 * The locations the signed-in person may see, as a list for a query
 * (`and d.location_id = any(...)`), or null for everywhere. A person limited to
 * a branch with no branch set yet gets an empty list and so sees nothing.
 */
export async function seenLocations(): Promise<string[] | null> {
  const user = await currentUser();
  if (!user) return [];
  const seen = await visibleFor(user);
  return seen ? [...seen] : null;
}

/**
 * SQL for "a price level this person may see" (0306), on price_level as `pl`:
 * the company's own, and the prices of the branches they may see. Takes `await seenLocations()`: an async function cannot return a fragment, awaiting it would run it.
 */
export function levelSeen(seen: string[] | null) {
  return sql`(${seen}::uuid[] is null or pl.branch_id is null or pl.branch_id = any(${seen}::uuid[]))`;
}

/**
 * For a report that filters by branch: what the person asked for if they may
 * see every branch, otherwise their own branch whatever they asked for.
 */
export async function scopedBranch(requested: string | null | undefined): Promise<string | null> {
  const user = await currentUser();
  if (!user) return isUuid(requested) ? requested! : null;
  if (!(await visibleFor(user))) return isUuid(requested) ? requested! : null;
  // Limited to a branch but not given one yet: every caller reads null as
  // "all branches", so they get an id no row has, and see nothing.
  return (await visibleBranchForUser(user)) ?? NO_BRANCH;
}
/** Matches no location: what a branch-limited person with no branch set sees. */
export const NO_BRANCH = "00000000-0000-0000-0000-000000000000";

/** Branch options for a report's picker: only the person's own when limited to it. */
export async function seenBranches<T extends { id: string }>(branches: T[]): Promise<T[]> {
  const seen = await seenLocations();
  return seen ? branches.filter((b) => seen.includes(b.id)) : branches;
}

/**
 * Keeps the rows at a location the signed-in person may see, for queries that
 * return one row per location (stock by location, batches, low stock). `key`
 * names the column holding the location; a row with none is kept only for
 * someone who sees everything.
 */
export async function seenRows<T extends Record<string, unknown>>(rows: T[], key = "location_id"): Promise<T[]> {
  const seen = await seenLocations();
  if (!seen) return rows;
  const set = new Set(seen);
  return rows.filter((r) => set.has(r[key] as string));
}

/**
 * The branches a report's picker offers: the person's own when limited to one,
 * every active branch otherwise. The picker shows only when there are two or more.
 */
export async function reportBranches(): Promise<{ id: string; name: string }[]> {
  const user = await currentUser();
  if (!user) return [];
  const rows = await sql`select id, name from location
     where company_id = ${user.companyId} and parent_id is null and is_active order by name`;
  return seenBranches(rows as unknown as { id: string; name: string }[]);
}

/**
 * seenLocations narrowed to the branch a report's ?branch= names (that branch
 * and the places under it). No branch, or one the person may not see, leaves
 * their usual scope: a limited person can never widen it from the address.
 */
export async function branchLocations(branch: string | null | undefined): Promise<string[] | null> {
  const seen = await seenLocations();
  if (!branch || !isUuid(branch)) return seen;
  const user = await currentUser();
  if (!user) return seen;
  const rows = await sql`select id from location
     where company_id = ${user.companyId} and ${underBranch(sql`id`, branch)}`;
  const ids = rows.map((r) => r.id as string);
  if (!seen) return ids;
  const mine = ids.filter((id) => seen.includes(id));
  return mine.length ? mine : seen;
}

/**
 * The top bar's branch label (owner, 2026-12-19): the person's own branch, or
 * "all branches" for someone who sees every one. `limited` says the person is
 * kept to that branch, so the welcome can say "Pyin Oo Lwin only".
 */
export const myBranch = cache(async (): Promise<{ name: string; nameMy: string | null; all: boolean; limited: boolean } | null> => {
  const user = await currentUser();
  if (!user) return null;
  const branches = (await sql`select id, name, name_my from location
     where company_id = ${user.companyId} and parent_id is null and is_active order by code`) as unknown as { id: string; name: string; name_my: string | null }[];
  if (branches.length === 0) return null;
  const seen = await seenLocations();
  if (!seen && branches.length > 1) return { name: "", nameMy: null, all: true, limited: false };
  const id = seen ? await visibleBranchForUser(user) : branches[0].id;
  const b = branches.find((x) => x.id === id);
  return b ? { name: b.name, nameMy: b.name_my, all: false, limited: Boolean(seen) } : null;
});
