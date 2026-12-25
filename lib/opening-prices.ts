import type { TransactionSql } from "postgres";
import { sql } from "./db";

/**
 * Selling prices on the stock opening's sheet (owner, 2026-12-25). Two branches
 * sell the same item codes at their own prices, and each branch's sheet says
 * its own: what differs from what the branch charges now is saved as the
 * branch's price as the opening posts, never as another branch's.
 */
export type PriceTo = "OWN" | "SALE" | "NONE";
export type SheetPrice = { itemId: string; price: number };
export type PriceChange = { itemId: string; code: string; name: string; now: number | null; price: number };
type Db = typeof sql | TransactionSql;

/** The branch, its own price list if it has one, and where its prices may go; the first is offered. */
export async function openingPriceTargets(db: Db, companyId: string, branchId: string | null) {
  const branches = await db`
    select l.id, l.code, l.name, l.price_level_id as level_id, p.name as level_name
      from location l left join price_level p on p.id = l.price_level_id
     where l.company_id = ${companyId} and l.parent_id is null and l.is_active order by l.code`;
  const b = branchId ? branches.find((x) => x.id === branchId) : branches.length === 1 ? branches[0] : undefined;
  if (!b) return null;
  const to: PriceTo[] = b.level_id ? ["OWN", "NONE"] : branches.length > 1 ? ["OWN", "SALE", "NONE"] : ["SALE", "NONE"];
  return { id: b.id as string, code: b.code as string, name: b.name as string, levelId: b.level_id as string | null, levelName: b.level_name as string | null, to };
}

/** The sheet's prices that differ from what the branch charges today, for the stock unit; the biggest jumps first, where a typing slip shows. */
export async function openingPriceChanges(db: Db, companyId: string, levelId: string | null, list: SheetPrice[]): Promise<(PriceChange & { uomId: string })[]> {
  const first = new Map<string, number>();
  for (const x of list) if (x.itemId && Number.isFinite(x.price) && x.price > 0 && !first.has(x.itemId)) first.set(x.itemId, x.price);
  if (!first.size) return [];
  const rows = await db`
    select i.id, i.code, i.name, i.base_uom_id, w.price, coalesce(own.price, sale.price) as now
      from unnest(${[...first.keys()]}::uuid[], ${[...first.values()]}::numeric[]) as w(item_id, price)
      join item i on i.id = w.item_id and i.company_id = ${companyId}
      left join lateral (select ip.price from item_price ip where ip.item_id = i.id and ip.uom_id = i.base_uom_id
         and ip.price_level_id = ${levelId}::uuid and ip.valid_from <= fn_shop_today() order by ip.valid_from desc limit 1) own on true
      left join lateral (select ip.price from item_price ip where ip.item_id = i.id and ip.uom_id = i.base_uom_id
         and ip.price_level_id = fn_default_price_level(${companyId}) and ip.valid_from <= fn_shop_today() order by ip.valid_from desc limit 1) sale on true
     where w.price is distinct from coalesce(own.price, sale.price)
     order by abs(ln(w.price / nullif(coalesce(own.price, sale.price), 0))) desc nulls first, i.code`;
  return rows.map((r) => ({ itemId: r.id, uomId: r.base_uom_id, code: r.code, name: r.name, now: r.now == null ? null : Number(r.now), price: Number(r.price) }));
}

/**
 * Saves them, in the opening's own transaction. A branch with no price list
 * gets one, holding only what differs (0286). A first price starts on the
 * opening's start date, so sales entered from that day charge it; one that
 * replaces another starts today, its history kept.
 */
export async function saveOpeningPrices(tx: TransactionSql, companyId: string, branchId: string | null, to: PriceTo, list: SheetPrice[], cutover: string): Promise<number> {
  if (to === "NONE" || !list.length) return 0;
  const branch = await openingPriceTargets(tx, companyId, branchId);
  if (!branch?.to.includes(to)) throw new Error("Choose where the sheet's selling prices are saved");
  const changes = await openingPriceChanges(tx, companyId, branch.levelId, list);
  if (!changes.length) return 0;
  let level = branch.levelId;
  if (to === "SALE") level = (await tx`select fn_default_price_level(${companyId}) as id`)[0].id as string | null;
  else if (!level) {
    const used = new Set((await tx`select code from price_level where company_id = ${companyId}`).map((r) => r.code as string));
    let code = branch.code.toUpperCase();
    for (let i = 2; used.has(code); i++) code = `${branch.code.toUpperCase()}${i}`;
    // Last, so it never becomes the price of a customer on no level.
    [{ id: level }] = await tx`
      insert into price_level (company_id, code, name, sort_order)
      select ${companyId}, ${code}, ${branch.name}, coalesce(max(sort_order), 0) + 1 from price_level where company_id = ${companyId}
      returning id` as unknown as { id: string }[];
    await tx`update location set price_level_id = ${level} where id = ${branch.id} and company_id = ${companyId}`;
  }
  if (!level) throw new Error("Set up a price level first, under Price levels");
  await tx`
    insert into item_price (company_id, item_id, price_level_id, uom_id, currency, price, valid_from, note)
    select ${companyId}, w.item_id, ${level}, w.uom_id, 'MMK', w.price,
           case when exists (select 1 from item_price ip where ip.item_id = w.item_id and ip.price_level_id = ${level} and ip.uom_id = w.uom_id)
                then fn_shop_today() else least(${cutover}::date, fn_shop_today()) end, 'Stock opening sheet'
      from unnest(${changes.map((c) => c.itemId)}::uuid[], ${changes.map((c) => c.uomId)}::uuid[], ${changes.map((c) => c.price)}::numeric[]) as w(item_id, uom_id, price)
    on conflict (company_id, item_id, price_level_id, uom_id, currency, valid_from)
    do update set price = excluded.price, note = excluded.note`;
  return changes.length;
}
