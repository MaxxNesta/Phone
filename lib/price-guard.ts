import { sql } from "./db";
import { can, DISCOUNT_CEILING_PCT, type SessionUser } from "./auth-core";

type Line = { itemId: string; unitPrice: number; discountPct?: number | null; focReasonId?: string | null; promotionId?: string | null; serials?: string[]; uomId?: string | null };
export type PriceProblem = {
  key: "discountNeedsManager" | "priceNeedsManager" | "freeNeedsManager" | "belowCostNeedsManager";
  values: Record<string, string | number>;
};
/**
 * Per item: its name, the price it should sell at (null if none is set), its
 * average stock cost (null if unknown), and its packs with their own price.
 */
export type PriceFacts = Map<string, { name: string; price: number | null; cost: number | null; packs?: { uomId: string; factor: number; price: number | null }[] }>;

/**
 * The price an item should sell at here: at the customer's own price level,
 * else their member tier's (0271), else the sale price, each the branch's own
 * where it has one (fn_price_chain, 0306); and what a unit of it costs on
 * average across the stock on hand. One query for every line.
 * A dealer sold at the dealer price is selling at their price, not at a
 * discount off retail.
 */
export async function priceFacts(co: string, itemIds: string[], partnerId: string | null, locationId: string | null = null): Promise<PriceFacts> {
  const rows = await sql`
    with c as (
      select fn_price_chain(${co}, ${locationId}::uuid, w.level) as chain,
             -- What a pack sells for on no level: the list the product itself is priced on (0236).
             fn_price_chain(${co}, ${locationId}::uuid, fn_default_price_level(${co})) as usual
        from (select (select coalesce(bp.price_level_id,
                                      (select t.price_level_id from member_tier t
                                        where t.id = bp.member_tier_id and nullif(trim(bp.member_card_id), '') is not null))
                        from business_partner bp where bp.id = ${partnerId}::uuid) as level) w
    )
    select i.id, i.name, fn_price_at(i.id, i.base_uom_id, c.chain)::float as price,
           (select sum(v.value_on_hand) / nullif(sum(v.qty_on_hand), 0) from v_stock_on_hand v
             where v.company_id = ${co} and v.item_id = i.id and v.qty_on_hand > 0)::float as cost,
           -- The lower of the two: a dealer's box may be sold at the usual box price, and never above it for having a level.
           coalesce((select json_agg(json_build_object('uomId', p.uom_id, 'factor', p.factor::float,
                       'price', least(fn_price_at(i.id, p.uom_id, c.chain), fn_price_at(i.id, p.uom_id, c.usual))::float))
                       from v_item_pack p where p.item_id = i.id), '[]'::json) as packs
      from item i cross join c where i.company_id = ${co} and i.id = any(${itemIds})`;
  return new Map(rows.map((r) => [r.id as string, { name: r.name as string, price: r.price as number | null, cost: r.cost as number | null, packs: r.packs }]));
}

/**
 * What a seller without discount.unlimited may charge, checked on the server
 * because the price and the free-of-charge reason both arrive from the
 * browser, and a typed price is a discount too:
 *
 *   discount   at most DISCOUNT_CEILING_PCT on the line
 *   free       a manager's call
 *   price      after the line's discount, at least the list (or the
 *              customer's level) price less that ceiling, when one is set
 *   cost       never below the item's average stock cost — the floor that
 *              holds even where no price list is kept
 *
 * The refusal never says what the cost is: a seller who may not see cost is
 * told only that a manager must approve. Managers and administrators are not
 * checked. Null means the sale may post.
 */
export async function priceProblem(
  user: SessionUser | { role: SessionUser["role"] }, co: string, lines: Line[], partnerId: string | null = null,
  facts: (ids: string[]) => Promise<PriceFacts> = (ids) => priceFacts(co, ids, partnerId),
  db: typeof sql = sql,
): Promise<PriceProblem | null> {
  if (can(user, "discount.unlimited")) return null;
  const pct = DISCOUNT_CEILING_PCT;
  if (lines.some((l) => (l.discountPct ?? 0) > pct)) return { key: "discountNeedsManager", values: { pct } };
  // A free item under an offer is checked by the posting engine against what the sale earned (0271).
  if (lines.some((l) => l.focReasonId && !l.promotionId)) return { key: "freeNeedsManager", values: {} };
  const ids = [...new Set(lines.map((l) => l.itemId))];
  if (ids.length === 0) return null;
  const known = await facts(ids);
  /* Secondhand units (0209) sell at a price typed for each phone: the list
     is the new phone's, and the item's average cost mixes new and used. A
     line of nothing but used IMEIs is held only to those phones' own cost. */
  const imeis = lines.flatMap((l) => l.serials ?? []).map((x) => x.trim()).filter(Boolean);
  const used = new Map<string, number>();
  if (imeis.length) {
    for (const r of await sql`
      select v.imei, v.unit_cost::float as cost from v_stock_serial v
       where v.company_id = ${co} and v.imei = any(${imeis})
         and exists (select 1 from secondhand_intake i where i.serial_id = v.serial_id
                                                         and i.receipt_id = v.received_document_id)`) used.set(r.imei, r.cost);
  }
  /* A line in a pack (a box, a foot of hose) is priced per pack; the list
     and cost are per stock unit. Both sides are compared per stock unit, and
     a pack with its own price (0213) is held to that price, not to the
     piece price times the size: a box sold at its box price is no discount. */
  const packOf = new Map<string, { factor: number; price: number | null }>();
  for (const [id, f] of known) for (const p of f.packs ?? []) packOf.set(`${id}|${p.uomId}`, p);
  const packed = lines.filter((l) => l.uomId && !packOf.has(`${l.itemId}|${l.uomId}`));
  if (packed.length) {
    for (const r of await db`
      select item_id, uom_id, factor::float as factor, sale_price::float as price from v_item_pack
       where company_id = ${co} and item_id = any(${packed.map((l) => l.itemId)})`) {
      packOf.set(`${r.item_id}|${r.uom_id}`, { factor: r.factor, price: r.price });
    }
  }
  for (const l of lines) {
    const known0 = known.get(l.itemId);
    if (!known0) continue;
    const pack = l.uomId ? packOf.get(`${l.itemId}|${l.uomId}`) : undefined;
    const f = pack?.factor ?? 1;
    const item = pack?.price != null ? { ...known0, price: pack.price / f } : known0;
    const charged = l.unitPrice * (1 - (l.discountPct ?? 0) / 100) / f;
    const mine = (l.serials ?? []).map((x) => x.trim()).filter(Boolean);
    if (mine.length && mine.every((x) => used.has(x))) {
      const own = mine.reduce((t, x) => t + used.get(x)!, 0) / mine.length;
      if (charged < own - 0.005) return { key: "belowCostNeedsManager", values: { name: item.name } };
      continue;
    }
    if (item.price) {
      const floor = item.price * (1 - pct / 100);
      if (charged < floor - 0.005) {
        return { key: "priceNeedsManager", values: { name: item.name, floor: Math.ceil(floor * f).toLocaleString("en-US"), pct } };
      }
    }
    if (item.cost && charged < item.cost - 0.005) return { key: "belowCostNeedsManager", values: { name: item.name } };
  }
  return null;
}

/**
 * The lines as the customer really pays for them once the voucher is spread
 * over them, for priceProblem. A voucher is a discount too. Checked on its
 * own it stacked on the line discounts (5% off the line and 5% off the sale
 * is 9.75% off) and slipped under the cost floor, which priceProblem only
 * saw before the voucher; the invoice form did not check it at all.
 */
export function withVoucher<T extends Line & { qty: number }>(
  lines: T[], voucher: { pct?: number | null; amount?: number | null } | null | undefined,
): T[] {
  const charged = lines.reduce((t, l) => t + (l.focReasonId ? 0 : l.qty * l.unitPrice * (1 - (l.discountPct ?? 0) / 100)), 0);
  const amount = Math.max(0, Number(voucher?.amount) || 0);
  const v = Math.min(100, amount > 0 ? (charged > 0 ? (amount / charged) * 100 : 100) : Math.max(0, Number(voucher?.pct) || 0));
  if (v <= 0) return lines;
  // d + v − d·v/100 is exact at d = 0, so a voucher at the ceiling on its own still passes.
  const round = (x: number) => Math.round(x * 1e6) / 1e6;
  return lines.map((l) => { const d = l.discountPct ?? 0; return { ...l, discountPct: round(d + v - (d * v) / 100) }; });
}
