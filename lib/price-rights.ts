import { sql } from "./db";
import type { SessionUser } from "./auth-core";

type Who = Pick<SessionUser, "role" | "branchId" | "companyId">;

/**
 * Who changes prices (owner, 2026-12-20): a company-wide administrator every
 * price list; a branch administrator only their branch's own prices, at every
 * level (0306), which for the branch the company's prices are kept at are the
 * company's; nobody else, whatever else they may do with products. Null means
 * every list.
 */
export async function priceListsFor(user: Who): Promise<string[] | null> {
  if (user.role !== "ADMIN") return [];
  if (!user.branchId) return null;
  return (await sql`
    select id from price_level where company_id = ${user.companyId}
       and case when fn_price_home(company_id) = ${user.branchId}::uuid then branch_id is null else branch_id = ${user.branchId}::uuid end`).map((r) => r.id as string);
}

/** Whether this person sets this branch's prices, before it has any. */
export const pricesBranch = (user: Who, branchId: string) => user.role === "ADMIN" && (!user.branchId || user.branchId === branchId);

/** Price lists themselves (add, rename, delete) are the company's: a company-wide administrator's. */
export const managesPriceLists = (user: Who) => user.role === "ADMIN" && !user.branchId;

/** True when any of these lists is not this person's to change. */
export async function notMyPriceLists(user: Who, levelIds: string[]): Promise<boolean> {
  const mine = await priceListsFor(user);
  return mine !== null && levelIds.some((id) => !mine.includes(id));
}
