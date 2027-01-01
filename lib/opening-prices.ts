import type { TransactionSql } from "postgres";
import { sql } from "./db";
import { makeBranchLevel, priceHome } from "./branch-prices";

/**
 * Selling prices on the stock opening's sheet (owner, 2026-12-25). Two branches
 * sell the same item codes at their own prices, and each branch's sheet says
 * its own: as the opening posts they become that branch's prices, never
 * another branch's. Since 0306 at every price level the sheet has a column
 * for, and the whole sheet, so another branch's opening or a later change of
 * the company's price moves none of them (owner, 2027-01-01).
 */
export type PriceTo = "OWN" | "SALE" | "NONE";
/** levelId: the company's price level; left out, the sale price. */
export type SheetPrice = { itemId: string; price: number; levelId?: string };
export type PriceChange = { itemId: string; code: string; name: string; level: string; now: number | null; price: number };
type Db = typeof sql | TransactionSql;

/** The branch and where its sheet's prices may go; the first is offered. The branch the company's prices are kept at has only those (0306). */
export async function openingPriceTargets(db: Db, companyId: string, branchId: string | null) {
  const branches = await db`
    select l.id, l.code, l.name, exists (select 1 from price_level v where v.branch_id = l.id) as own
      from location l where l.company_id = ${companyId} and l.parent_id is null and l.is_active order by l.code`;
  const b = branchId ? branches.find((x) => x.id === branchId) : branches.length === 1 ? branches[0] : undefined;
  if (!b) return null;
  const to: PriceTo[] = b.own ? ["OWN", "NONE"] : branches.length > 1 && b.id !== await priceHome(db, companyId) ? ["OWN", "SALE", "NONE"] : ["SALE", "NONE"];
  return { id: b.id as string, code: b.code as string, name: b.name as string, to };
}

type Sheet = { itemId: string; levelId: string; uomId: string; code: string; name: string; level: string; price: number; now: number | null; own: number | null; company: number | null };
/**
 * The sheet's prices for the stock unit, one per product and level the branch
 * uses, beside what the branch charges today (now), its own price and the
 * company's; the biggest jumps first, where a typing slip shows.
 */
async function sheetAgainst(db: Db, companyId: string, branchId: string, list: SheetPrice[]): Promise<Sheet[]> {
  const first = new Map<string, SheetPrice>();
  for (const x of list) { const k = `${x.itemId}|${x.levelId ?? ""}`; if (x.itemId && Number.isFinite(x.price) && x.price > 0 && !first.has(k)) first.set(k, x); }
  if (!first.size) return [];
  const w = [...first.values()];
  const rows = await db`
    with lv as (
      select p.id, p.name, v.id as own, fn_price_chain(${companyId}, ${branchId}::uuid, p.id) as chain
        from price_level p left join price_level v on v.of_level_id = p.id and v.branch_id = ${branchId}::uuid
       where p.company_id = ${companyId} and p.branch_id is null
         and (not ${branchId}::uuid = any(p.not_at) or p.id = fn_sale_price_level(p.company_id) or p.id = fn_default_price_level(p.company_id))
    ), cur as (
      select distinct on (ip.item_id, ip.price_level_id) ip.item_id, ip.price_level_id, ip.price
        from item_price ip join item i on i.id = ip.item_id and i.base_uom_id = ip.uom_id
       where ip.company_id = ${companyId} and ip.valid_from <= fn_shop_today() and ip.item_id = any(${w.map((x) => x.itemId)}::uuid[])
       order by ip.item_id, ip.price_level_id, ip.valid_from desc
    ), x as (
      select i.id, i.code, i.name, i.base_uom_id, lv.id as level_id, lv.name as level, s.price,
             (select c.price from cur c where c.item_id = i.id and c.price_level_id = lv.own) as own,
             (select c.price from cur c where c.item_id = i.id and c.price_level_id = lv.id) as company,
             (select c.price from cur c where c.item_id = i.id and c.price_level_id = any(lv.chain) and c.price is not null
               order by array_position(lv.chain, c.price_level_id) limit 1) as now
        from unnest(${w.map((x) => x.itemId)}::uuid[], ${w.map((x) => x.levelId ?? null)}::uuid[], ${w.map((x) => x.price)}::numeric[]) as s(item_id, level_id, price)
        join item i on i.id = s.item_id and i.company_id = ${companyId}
        join lv on lv.id = coalesce(s.level_id, fn_default_price_level(${companyId}))
    )
    select * from x order by abs(ln(price / nullif(now, 0))) desc nulls first, code, level`;
  const num = (v: unknown) => (v == null ? null : Number(v));
  return rows.map((r) => ({ itemId: r.id, levelId: r.level_id, uomId: r.base_uom_id, code: r.code, name: r.name, level: r.level,
    price: Number(r.price), now: num(r.now), own: num(r.own), company: num(r.company) }));
}

const toSave = (sheet: Sheet[], to: PriceTo) => (to === "NONE" ? [] : sheet.filter((x) => x.price !== (to === "OWN" ? x.own : x.company)));

/** For the review: what differs from what the branch charges now, and how many prices each choice would save. */
export async function openingPriceChanges(db: Db, companyId: string, branchId: string, list: SheetPrice[]): Promise<{ changes: PriceChange[]; saves: Record<PriceTo, number> }> {
  const sheet = await sheetAgainst(db, companyId, branchId, list);
  return {
    changes: sheet.filter((x) => x.price !== x.now).map(({ itemId, code, name, level, now, price }) => ({ itemId, code, name, level, now, price })),
    saves: { OWN: toSave(sheet, "OWN").length, SALE: toSave(sheet, "SALE").length, NONE: 0 },
  };
}

/**
 * Saves them, in the opening's own transaction. A first price starts on the
 * opening's start date, so sales entered from that day charge it; one that
 * replaces another starts today, its history kept.
 */
export async function saveOpeningPrices(tx: TransactionSql, companyId: string, branchId: string | null, to: PriceTo, list: SheetPrice[], cutover: string): Promise<number> {
  if (to === "NONE" || !list.length) return 0;
  const branch = await openingPriceTargets(tx, companyId, branchId);
  if (!branch?.to.includes(to)) throw new Error("Choose where the sheet's selling prices are saved");
  const save = toSave(await sheetAgainst(tx, companyId, branch.id, list), to);
  for (const levelId of new Set(save.map((x) => x.levelId))) {
    const rows = save.filter((x) => x.levelId === levelId);
    const level = to === "SALE" ? levelId : await makeBranchLevel(tx, companyId, branch.id, levelId);
    await tx`
      insert into item_price (company_id, item_id, price_level_id, uom_id, currency, price, valid_from, note)
      select ${companyId}, w.item_id, ${level}, w.uom_id, 'MMK', w.price,
             case when exists (select 1 from item_price ip where ip.item_id = w.item_id and ip.price_level_id = ${level} and ip.uom_id = w.uom_id)
                  then fn_shop_today() else least(${cutover}::date, fn_shop_today()) end, 'Stock opening sheet'
        from unnest(${rows.map((c) => c.itemId)}::uuid[], ${rows.map((c) => c.uomId)}::uuid[], ${rows.map((c) => c.price)}::numeric[]) as w(item_id, uom_id, price)
      on conflict (company_id, item_id, price_level_id, uom_id, currency, valid_from)
      do update set price = excluded.price, note = excluded.note`;
  }
  return save.length;
}
