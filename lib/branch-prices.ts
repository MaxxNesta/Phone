import type { TransactionSql } from "postgres";
import { sql } from "./db";

type Db = typeof sql | TransactionSql;

/** The branch whose prices the company's levels are (fn_price_home, 0306); null when every branch has its own. */
export async function priceHome(db: Db, companyId: string): Promise<string | null> {
  return (await db`select fn_price_home(${companyId}) as id`)[0].id as string | null;
}

/** The price_level row a branch's prices at a level are kept in, or null when it has none yet. The home branch's are the company's own. */
export async function branchLevel(db: Db, companyId: string, branchId: string, levelId: string): Promise<string | null> {
  if (branchId === await priceHome(db, companyId)) return levelId;
  const [v] = await db`select id from price_level where company_id = ${companyId} and branch_id = ${branchId} and of_level_id = ${levelId}`;
  return (v?.id as string) ?? null;
}

/** The same, made when the branch gets its first price at that level (0306). */
export async function makeBranchLevel(db: Db, companyId: string, branchId: string, levelId: string): Promise<string> {
  const has = await branchLevel(db, companyId, branchId, levelId);
  if (has) return has;
  // Last in every list, so it is never anybody's default. The codes together are unique unless a shop made one like it.
  const [made] = await db`
    insert into price_level (company_id, code, name, sort_order, branch_id, of_level_id)
    select l.company_id,
           case when exists (select 1 from price_level x where x.company_id = l.company_id and x.code = l.code || '-' || p.code)
                then l.code || '-' || p.code || '-' || left(l.id::text, 8) else l.code || '-' || p.code end,
           l.name || ', ' || p.name, 32000, l.id, p.id
      from location l join price_level p on p.id = ${levelId} and p.company_id = l.company_id and p.branch_id is null
     where l.id = ${branchId} and l.company_id = ${companyId} and l.parent_id is null
    on conflict (branch_id, of_level_id) where branch_id is not null do update set name = excluded.name
    returning id`;
  if (!made) throw new Error("Choose a branch and one of its price levels");
  return made.id as string;
}
