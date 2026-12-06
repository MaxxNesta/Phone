import { sql } from "./db";
import { todayLocal } from "./format";
import { getPriceHistory, type PriceRow } from "./queries";

/**
 * One product's prices, for the Price history product view (2026-12-06,
 * owner-approved preview v2): what it sold at and was bought at in the
 * period, every price level's dated prices (with who changed them, from the
 * audit trail where it has them), and today's prices. Purchases and cost come
 * back only when the reader may see cost.
 */

export type Slim = {
  doc_id: string; doc_no: string; date: string; qty: number; unit_base: number; unit_tax: number;
  partner: string; pgroup: string | null; level: string | null; branch: string | null; disc_kind: string | null;
};
export type LevelSteps = { name: string; steps: { date: string; price: number | null }[] };
export type ListChange = { date: string; level: string; before: number | null; after: number | null; who: string | null; note: string | null };

const slim = (r: PriceRow): Slim => ({
  doc_id: r.doc_id, doc_no: r.doc_no, date: r.date, qty: r.qty, unit_base: r.unit_base, unit_tax: r.unit_tax,
  partner: r.partner, pgroup: r.pgroup, level: r.level, branch: r.branch, disc_kind: r.disc_kind,
});

export async function productPrices(co: string, itemId: string, uom: string, range: { from: string; to: string },
  filters: { partnerId?: string; currency?: string; locationId?: string; branchId?: string }, seeCost: boolean) {
  const f = { ...filters, itemId, from: range.from, to: range.to };
  const [sales, bills, levels, prices, lastSale, lastBill] = await Promise.all([
    getPriceHistory(co, "sale", f),
    seeCost ? getPriceHistory(co, "purchase", { ...f, partnerId: undefined }) : Promise.resolve([] as PriceRow[]),
    sql`select id, name from price_level where company_id = ${co} order by sort_order, name` as unknown as Promise<{ id: string; name: string }[]>,
    // Every dated price of this product in this unit, oldest first, and who set it where the audit trail knows.
    sql`
      select pl.name as level, ip.valid_from::text as date, ip.price::float as price, ip.note,
             (select coalesce(u.name, u.email) from record_change rc left join app_user u on u.id = rc.actor_id
               where rc.company_id = ip.company_id and rc.table_name = 'item_price' and rc.record_id = ip.item_id::text
                 and rc.changes ? (pl.name || ' price') and rc.changed_at::date between ip.valid_from - 1 and ip.valid_from + 7
               order by rc.changed_at limit 1) as who
        from item_price ip
        join price_level pl on pl.id = ip.price_level_id
        join uom u on u.id = ip.uom_id
       where ip.company_id = ${co} and ip.item_id = ${itemId} and u.code = ${uom}
       order by pl.sort_order, ip.valid_from` as unknown as Promise<{ level: string; date: string; price: number | null; note: string | null; who: string | null }[]>,
    getPriceHistory(co, "sale", { itemId, from: "1900-01-01", to: "2999-12-31" }).then((r) => r.find((x) => x.uom === uom) ?? null),
    seeCost ? getPriceHistory(co, "purchase", { itemId, from: "1900-01-01", to: "2999-12-31" }).then((r) => r.find((x) => x.uom === uom) ?? null) : Promise.resolve(null),
  ]);

  const steps: LevelSteps[] = levels.map((l) => ({ name: l.name, steps: prices.filter((p) => p.level === l.name).map((p) => ({ date: p.date, price: p.price })) }));
  const changes: ListChange[] = [];
  for (const l of levels) {
    const mine = prices.filter((p) => p.level === l.name);
    mine.forEach((p, i) => {
      if (p.date < range.from || p.date > range.to) return;
      changes.push({ date: p.date, level: l.name, before: i > 0 ? mine[i - 1].price : null, after: p.price, who: p.who, note: p.note });
    });
  }
  const today = todayLocal();
  const current = steps.map((l) => ({ name: l.name, price: [...l.steps].reverse().find((s) => s.date <= today)?.price ?? null }));
  return {
    sales: sales.filter((r) => r.uom === uom).map(slim),
    bills: bills.filter((r) => r.uom === uom).map(slim),
    levels: steps, changes, current,
    lastSale: lastSale ? { price: lastSale.unit_base, date: lastSale.date } : null,
    lastCost: lastBill ? { price: lastBill.unit_base, date: lastBill.date } : null,
  };
}
