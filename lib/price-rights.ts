import { sql } from "./db";
import type { SessionUser } from "./auth-core";

type Who = Pick<SessionUser, "role" | "branchId" | "companyId">;

/**
 * Who changes prices (owner, 2026-12-20): a company-wide administrator every
 * price list; a branch administrator only the list their branch sells at
 * (its own, 0286, else the sale price); nobody else, whatever else they may
 * do with products. Null means every list.
 */
export async function priceListsFor(user: Who): Promise<string[] | null> {
  if (user.role !== "ADMIN") return [];
  if (!user.branchId) return null;
  const [r] = await sql`
    select coalesce(fn_branch_price_level(${user.branchId}::uuid), fn_default_price_level(${user.companyId})) as id`;
  return r?.id ? [r.id as string] : [];
}

/** Price lists themselves (add, rename, delete) are the company's: a company-wide administrator's. */
export const managesPriceLists = (user: Who) => user.role === "ADMIN" && !user.branchId;

/** True when any of these lists is not this person's to change. */
export async function notMyPriceLists(user: Who, levelIds: string[]): Promise<boolean> {
  const mine = await priceListsFor(user);
  return mine !== null && levelIds.some((id) => !mine.includes(id));
}
