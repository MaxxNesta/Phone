import { sql } from "./db";
import { addMonths, fromUnits } from "./fa-engine";
import { loadSchedules, thisMonth } from "./fa-schedule";
import type { OpeningAsset } from "./opening-assets";

const kyat = (u: bigint) => Number(fromUnits(u));

/**
 * The register as the opening sees it: every asset in use that nothing on the
 * ledger carries yet, with its cost and depreciation schedule. Draft assets
 * are listed apart, since they need a date in service before they can open.
 * An asset already linked to a journal (a purchase, a posted run, linked
 * history) is on the ledger by that route and is left out.
 */
export async function openingAssets(co: string): Promise<{
  assets: OpeningAsset[];
  drafts: { id: string; code: string; name: string }[];
  /** Every account a category moves: the opening takes them from the register only. */
  accounts: string[];
}> {
  const [loaded, cats, onLedger, drafts] = await Promise.all([
    loadSchedules(co),
    sql`select id, asset_account_id, accum_account_id from fa_category where company_id = ${co}`,
    // From the company's assets (indexed by company), each checked on its asset-id indexes.
    sql`select f.id as asset_id from fixed_asset f
         where f.company_id = ${co}
           and (exists (select 1 from fa_journal_link l where l.asset_id = f.id)
                or exists (select 1 from fa_depreciation d where d.asset_id = f.id and d.journal_line_id is not null))`,
    sql`select id, code, name from fixed_asset where company_id = ${co} and status = 'DRAFT' order by code`,
  ]);
  const cat = new Map((cats as any[]).map((c) => [c.id as string, c]));
  const held = new Set((onLedger as any[]).map((r) => r.asset_id as string));
  // A start date is this month or near it; the schedule past a year ahead is never needed.
  const horizon = addMonths(thisMonth(), 12);
  const assets = loaded
    .filter((a) => a.status !== "DISPOSED" && !held.has(a.id))
    .map((a): OpeningAsset => ({
      id: a.id, code: a.code, name: a.name, category: a.category, categoryId: a.categoryId,
      branchId: a.postBranchId, branch: a.postBranch, acquired: a.acquired, inService: a.inService,
      cost: kyat(a.engine.cost),
      carried: a.engine.opening && a.carried > 0n ? { through: a.engine.opening.through, amount: kyat(a.carried) } : null,
      months: a.rows.filter((r) => r.state === "PLANNED" && r.month <= horizon).map((r) => [r.month, kyat(r.amount)]),
      assetAccountId: cat.get(a.categoryId)?.asset_account_id, accumAccountId: a.accumAccountId,
    }));
  return {
    assets,
    drafts: drafts as any,
    accounts: [...new Set((cats as any[]).flatMap((c) => [c.asset_account_id, c.accum_account_id]))],
  };
}
