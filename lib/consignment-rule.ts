import { sql } from "./db";

/**
 * Whose units a sale takes (0262). When a product is both the shop's and a
 * consignor's at a place, the shop's rule (company.consignment_sell_first,
 * consignor's first by default) decides, a consignor's agreement may say
 * otherwise (consignment_agreement.sell_first), and a line that goes the
 * other way needs a reason. Untracked goods only: a phone is chosen by its
 * IMEI, so its owner is never a choice.
 */
export type ConsignedHere = { consignorId: string; name: string; qty: number; first: "CONSIGNOR" | "OWN" };

/** Consigned units on hand at a place, per item, with whose goes first. */
export async function consignedAt(co: string, locationId: string, itemIds?: string[]): Promise<Record<string, ConsignedHere[]>> {
  const rows = await sql`
    select cl.item_id, rd.partner_id as consignor_id, p.name,
           coalesce(ag.sell_first, c.consignment_sell_first) as first,
           (sum(cl.qty_received) - coalesce(sum(u.qty), 0))::float as qty
      from consignment_lot cl
      join document rd on rd.id = cl.receipt_document_id
      join business_partner p on p.id = rd.partner_id
      join company c on c.id = cl.company_id
      left join consignment_agreement ag on ag.company_id = cl.company_id and ag.partner_id = rd.partner_id
      left join lateral (select sum(x.qty) as qty from consignment_lot_consumption x where x.lot_id = cl.id) u on true
     where cl.company_id = ${co} and cl.location_id = ${locationId}
       and (${itemIds ?? null}::uuid[] is null or cl.item_id = any(${itemIds ?? null}::uuid[]))
     group by cl.item_id, rd.partner_id, p.name, ag.sell_first, c.consignment_sell_first
    having sum(cl.qty_received) - coalesce(sum(u.qty), 0) > 0.0001
     order by p.name`;
  const out: Record<string, ConsignedHere[]> = {};
  for (const r of rows) (out[r.item_id as string] ??= []).push({ consignorId: r.consignor_id, name: r.name, qty: Number(r.qty), first: r.first });
  return out;
}

type SaleLine = { itemId: string; qty: number; consignorId?: string | null; sourceReason?: string | null };

/**
 * A line that takes the other owner's units than the rule, while the rule's
 * owner still had some here, must say why. Returns the problem, or null.
 */
export async function ownerRuleProblem(co: string, locationId: string, lines: SaleLine[]): Promise<string | null> {
  const ids = [...new Set(lines.map((l) => l.itemId))];
  if (!ids.length) return null;
  const consigned = await consignedAt(co, locationId, ids);
  const own = Object.fromEntries((await sql`
    select item_id, coalesce(sum(qty_on_hand), 0)::float as qty from v_stock_on_hand
     where company_id = ${co} and location_id = ${locationId} and item_id = any(${ids}::uuid[]) group by item_id`).map((r) => [r.item_id as string, Number(r.qty)]));
  for (const id of ids) {
    const theirs = consigned[id];
    if (!theirs?.length) continue;
    const mine = lines.filter((l) => l.itemId === id);
    const takenTheirs = mine.filter((l) => l.consignorId).reduce((a, l) => a + l.qty, 0);
    const takenOwn = mine.filter((l) => !l.consignorId).reduce((a, l) => a + l.qty, 0);
    const first = theirs[0].first;
    const theirsLeft = theirs.reduce((a, t) => a + t.qty, 0) - takenTheirs;
    const ownLeft = (own[id] ?? 0) - takenOwn;
    const off = first === "CONSIGNOR"
      ? mine.filter((l) => !l.consignorId && theirsLeft > 0.0001)
      : mine.filter((l) => l.consignorId && ownLeft > 0.0001);
    if (off.some((l) => !l.sourceReason?.trim())) {
      return first === "CONSIGNOR"
        ? `The consignor's units go first here and ${theirs[0].name} still has some: say why this line takes your own.`
        : "Your own units go first here and you still have some: say why this line takes the consignor's.";
    }
  }
  return null;
}
