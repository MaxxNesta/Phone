/**
 * Gift baskets (0303): what goes in one, bundling them, and taking them apart.
 *
 * A basket is an ordinary counted product, so selling, sending, returning and
 * counting it is what those screens already do. The postings are in
 * lib/posting.ts; here is the list of what goes in, the goods held for others
 * that stay where they are, and what the Gift baskets page reads.
 */

import type { TransactionSql } from "postgres";
import { sql } from "./db";
import { can, type SessionUser } from "./auth";
import { enoughFor, freshUntil, mayGoIn, type Goods } from "./basket-math";
import { earnedSales } from "./earned-sales";
import { composeItemCode } from "./item-code";
import { priceFromToday } from "./item-price";
import { onHandInUnits, packsOfItems } from "./item-packs";
import type { PackSize } from "./pack-split";
import { postBasketsMade, postBasketsOpened, round4 } from "./posting";
import { getReservedQty } from "./queries";
import { reservedProblem } from "./reserved-guard";

type Db = typeof sql | TransactionSql;

export type RecipeLine = { itemId: string; qty: number; uomId: string; isPacking: boolean };
export type Recipe = { lines: RecipeLine[]; sellUntil: string | null };

const photoOf = sql`case when i.photo_updated_at is not null then '/items/' || i.id || '/photo?v=' || to_char(i.photo_updated_at, 'YYYYMMDDHH24MISSMS')
  when p.photo_updated_at is not null then '/items/' || p.id || '/photo?v=' || to_char(p.photo_updated_at, 'YYYYMMDDHH24MISSMS') end`;

/** What goes in one basket now. `seen` is when it was last changed, so a page open since before says so. */
export async function recipeOf(companyId: string, basketId: string, db: Db = sql): Promise<(Recipe & { seen: string }) | null> {
  const [b] = await db`select to_char(sell_until, 'YYYY-MM-DD') as sell_until, updated_at::text as seen from gift_basket where id = ${basketId} and company_id = ${companyId}`;
  if (!b) return null;
  const lines = await db`select item_id as "itemId", qty::float as qty, uom_id as "uomId", is_packing as "isPacking" from gift_basket_line where basket_id = ${basketId} order by line_no`;
  return { lines: lines as unknown as RecipeLine[], sellUntil: b.sell_until, seen: b.seen };
}

// ------------------------------------------------------------- changing it --

const CODE = "GB";

/** The next item code a new basket is given: GB-001, GB-002… */
export async function nextBasketCode(companyId: string, db: Db = sql): Promise<{ groupId: string | null; serial: string; code: string }> {
  const [g] = await db`
    select id, code from item_group where company_id = ${companyId} and (upper(code) = ${CODE} or lower(name) = 'gift baskets') order by upper(code) = ${CODE} desc limit 1`;
  const [n] = await db`select coalesce(max(serial::int), 0) + 1 as n from item where company_id = ${companyId} and item_group_id = ${g?.id ?? null} and serial ~ '^[0-9]{1,8}$'`;
  const serial = String(n.n).padStart(3, "0");
  return { groupId: g?.id ?? null, serial, code: composeItemCode(g?.code ?? CODE, serial) };
}

/** A new basket product: counted in pieces, with a batch for each bundling. Its category is made with the first one. */
async function newBasket(tx: TransactionSql, companyId: string, id: string, name: string, code: string) {
  if (!name) throw new Error("Give the basket a name.");
  await tx`select pg_advisory_xact_lock(hashtextextended('basket:' || ${companyId}, 0))`;
  const next = await nextBasketCode(companyId, tx);
  const typed = code.toUpperCase() || next.code, own = typed !== next.code;
  if (own && !/^[A-Z0-9][A-Z0-9._/-]{0,39}$/.test(typed)) throw new Error("An item code is letters, numbers, dots and dashes, such as GB-001.");
  const [dup] = await tx`select name from item where company_id = ${companyId} and code = ${typed}`;
  if (dup) throw new Error(`Item code ${typed} already belongs to ${dup.name}. Type another one.`);
  const groupId = next.groupId ?? (await tx`
    insert into item_group (company_id, segment, code, name) values (${companyId}, ${CODE}, ${CODE}, 'Gift baskets') returning id`)[0].id as string;
  const [uom] = await tx`
    select id from uom where company_id = ${companyId} and is_active order by upper(code) in ('PCS', 'PC') desc, upper(code) in ('EA', 'UNIT', 'SET') desc, whole_numbers desc, code limit 1`;
  if (!uom) throw new Error("Add a unit such as PCS under Settings, Units first.");
  await tx`
    insert into item (id, company_id, item_group_id, serial, code, code_is_manual, name, base_uom_id, is_stocked, tracks_batch, identity)
    values (${id}, ${companyId}, ${groupId}, ${own ? typed : next.serial}, ${typed}, ${own}, ${name}, ${uom.id}, true, true, 'NONE')`;
  await tx`insert into gift_basket (id, company_id) values (${id}, ${companyId})`;
}

export type BasketChange = Recipe & {
  /** A basket that does not exist yet: its name, and its item code when not the next one. */
  fresh?: { name: string; code: string } | null;
  /** Null leaves the price alone. */
  price?: number | null;
  /** When the list on the screen was read. */
  seen?: string | null;
};

/** Saves what goes in one basket, and the basket itself when it is new. Baskets bundled before keep what they were made of. */
export async function saveBasket(tx: TransactionSql, companyId: string, id: string, change: BasketChange): Promise<void> {
  // The page makes up a new basket's id, so pressing Save twice makes one basket.
  if (change.fresh && !(await tx`select 1 from gift_basket where id = ${id}`).length) await newBasket(tx, companyId, id, change.fresh.name.trim(), change.fresh.code.trim());
  const [was] = await tx`select updated_at::text as seen from gift_basket where id = ${id} and company_id = ${companyId} for update`;
  if (!was) throw new Error("That gift basket no longer exists. Reload the page.");
  if (!change.fresh && change.price == null && sameRecipe((await recipeOf(companyId, id, tx))!, change)) return;
  if (change.seen && change.seen !== was.seen) throw new Error("Somebody changed what goes in this basket while you had it open. Reload the page to see it.");
  const { lines } = change;
  if (!lines.some((l) => !l.isPacking)) throw new Error("Add at least one thing to put in the basket.");
  if (lines.length > 100 || new Set(lines.map((l) => l.itemId)).size !== lines.length) throw new Error("The same item is in the list twice. Put it on one line.");
  if (lines.some((l) => !(l.qty > 0) || !Number.isFinite(l.qty))) throw new Error("Each thing in the basket needs a quantity.");
  if (lines.some((l) => l.itemId === id)) throw new Error("A basket cannot be put inside itself.");
  const ok = await tx`
    select i.id, i.name, i.is_stocked, i.identity, exists (select 1 from item c where c.parent_item_id = i.id) as is_parent, array(select v.uom_id from v_item_pack v where v.item_id = i.id) || i.base_uom_id as units
      from item i where i.company_id = ${companyId} and i.id = any(${lines.map((l) => l.itemId)}::uuid[])`;
  for (const l of lines) {
    const i = ok.find((x) => x.id === l.itemId);
    if (!i) throw new Error("Something in this basket is no longer in Products. Take it out of the list.");
    if (i.is_parent) throw new Error(`${i.name} comes in sizes or colours. Choose the one that goes in the basket.`);
    if (!i.is_stocked) throw new Error(`${i.name} is a service, not goods on a shelf, so it cannot go in a basket.`);
    if (i.identity !== "NONE") throw new Error(`${i.name} is sold by its IMEI or serial number, so it cannot go in a basket. Sell it on its own line beside the basket.`);
    if (!(i.units as string[]).includes(l.uomId)) throw new Error(`${i.name} no longer comes in that unit. Take it out and add it again.`);
  }
  await tx`delete from gift_basket_line where basket_id = ${id}`;
  await tx`insert into gift_basket_line ${tx(lines.map((l, n) => ({ company_id: companyId, basket_id: id, item_id: l.itemId, qty: round4(l.qty), uom_id: l.uomId, is_packing: l.isPacking, line_no: n + 1 })))}`;
  await tx`update gift_basket set sell_until = ${change.sellUntil}::date, updated_at = clock_timestamp() where id = ${id}`;
  if (change.price != null) await priceFromToday(tx, companyId, id, null, null, change.price);
}

export const sameRecipe = (a: Recipe, b: Recipe) => a.sellUntil === b.sellUntil && a.lines.length === b.lines.length
  && a.lines.every((l, i) => { const m = b.lines[i]; return l.itemId === m.itemId && Math.abs(l.qty - m.qty) < 0.00005 && l.uomId === m.uomId && l.isPacking === m.isPacking; });

// ----------------------------------------------------- bundle and unbundle --

type At = { companyId: string; basketId: string; locationId: string; qty: number; docDate: string };

/** Bundles baskets from the saved list. Goods held for an order stay on the shelf, and nothing goes in that expires too soon. */
export async function bundleBaskets(tx: TransactionSql, input: At) {
  const recipe = await recipeOf(input.companyId, input.basketId, tx);
  if (!recipe?.lines.length) throw new Error("Nothing is in this basket yet. Add what goes in it first.");
  const held = await reservedProblem(tx, input.companyId, input.locationId, recipe.lines.map((l) => ({ itemId: l.itemId, uomId: l.uomId, qty: l.qty * input.qty })), { move: true });
  if (held) throw new Error(held);
  return postBasketsMade({ ...input, basketItemId: input.basketId, freshUntil: freshUntil(recipe.sellUntil, input.docDate), lines: recipe.lines }, tx);
}

/** Takes baskets of one bundling apart. Baskets held for an order stay closed. */
export async function unbundleBaskets(tx: TransactionSql, input: At & { batchNo: string; lost: { itemId: string; qty: number }[] }) {
  const held = await reservedProblem(tx, input.companyId, input.locationId, [{ itemId: input.basketId, qty: input.qty }], { move: true });
  if (held) throw new Error(held);
  return postBasketsOpened({ ...input, basketItemId: input.basketId }, tx);
}

// ------------------------------------------------------- what the page reads --

export type Part = Goods & {
  itemId: string; code: string; name: string; photo: string | null; base: string; baseUomId: string;
  /** Every unit it can go in by, the piece first. */
  units: { uomId: string; code: string; factor: number; whole: boolean }[];
  packs: PackSize[]; shelf: Record<string, number>;
  /** What one piece sells for. */
  price: number;
};

/** Everything the page needs to know about goods at one place. */
export async function basketParts(user: SessionUser, locationId: string, ids: string[]): Promise<Part[]> {
  if (!ids.length) return [];
  const [items, lots, reserved, packs] = await Promise.all([
    sql`select i.id, i.code, i.name, i.base_uom_id, u.code as base, u.whole_numbers as whole, ${photoOf} as photo, fn_qty_on_hand(i.company_id, i.id, ${locationId})::float as on_hand,
               coalesce((select json_agg(json_build_object('uomId', x.uom_id, 'code', xu.code, 'factor', x.factor::float, 'whole', xu.whole_numbers) order by x.factor) from v_item_pack x join uom xu on xu.id = x.uom_id where x.item_id = i.id and not x.standard), '[]'::json) as packs,
               coalesce((select ip.price::float from item_price ip where ip.item_id = i.id and ip.uom_id = i.base_uom_id and ip.price_level_id = fn_default_price_level(i.company_id)
                          and ip.valid_from <= fn_shop_today() order by ip.valid_from desc limit 1), 0) as price
          from item i join uom u on u.id = i.base_uom_id left join item p on p.id = i.parent_item_id
         where i.company_id = ${user.companyId} and i.id = any(${ids}::uuid[])`,
    sql`select item_id, qty_remaining::float as qty, unit_cost::float as cost, to_char(expiry_date, 'YYYY-MM-DD') as expiry
          from v_stock_lot_open where company_id = ${user.companyId} and location_id = ${locationId} and item_id = any(${ids}::uuid[])
         order by expiry_date nulls first, received_date, created_at, lot_id`,
    getReservedQty(user.companyId, ids), packsOfItems(ids),
  ]);
  const shelves = new Map<string, Record<string, number>>();
  await onHandInUnits(items.map((i) => ({ id: i.id as string, qty: i.on_hand as number })), packs, (l) => l === locationId, (item, _place, units) => { shelves.set(item, units); });
  const see = can(user, "cost.view");
  return ids.flatMap((id) => items.filter((i) => i.id === id)).map((i) => {
    return {
      itemId: i.id, code: i.code, name: i.name, photo: i.photo, base: i.base, baseUomId: i.base_uom_id,
      units: [{ uomId: i.base_uom_id, code: i.base, factor: 1, whole: i.whole }, ...i.packs], packs: packs.get(i.id)?.packs ?? [], shelf: shelves.get(i.id) ?? { [i.base]: i.on_hand },
      onHand: i.on_hand, reserved: Number(reserved.find((r) => r.item_id === i.id && r.location_id === locationId)?.reserved_qty ?? 0),
      layers: lots.filter((l) => l.item_id === i.id).map((l) => ({ qty: l.qty, cost: see ? l.cost : null, expiry: l.expiry })), price: i.price,
    } as Part;
  });
}

export type Inside = {
  itemId: string; name: string; photo: string | null; unit: string;
  /** In one basket, in the unit it was put in by, and in pieces. */
  qty: number; pieces: number; base: string; isPacking: boolean; expiry: string | null;
  /** What this much of it is worth in one basket. */
  value: number | null;
};
export type Bundle = {
  batchNo: string; docId: string; day: string; expiry: string | null;
  /** Here now, and what one stands at. */
  qty: number; cost: number | null; inside: Inside[];
};

/** The baskets at these places by bundling, the first to expire first, and what is inside each. */
export async function bundlesHere(user: SessionUser, basketIds: string[], locationId: string): Promise<Map<string, Bundle[]>> {
  if (!basketIds.length) return new Map();
  const rows = await sql`
    select o.item_id, o.batch_no, d.id as doc_id, d.doc_date::text as day, to_char(o.expiry_date, 'YYYY-MM-DD') as expiry,
           sum(o.qty_remaining)::float as qty, (sum(o.qty_remaining * o.unit_cost) / sum(o.qty_remaining))::float as cost, max(b.base_qty)::float as made
      from v_stock_lot_open o join document d on d.company_id = o.company_id and d.doc_no = o.batch_no and d.doc_type = 'BASKET_MADE' and d.reverses_document_id is null
      join document_line b on b.document_id = d.id and b.item_id = o.item_id and b.base_qty > 0
     where o.company_id = ${user.companyId} and o.item_id = any(${basketIds}::uuid[]) and o.location_id = ${locationId}
     group by o.item_id, o.batch_no, d.id, d.doc_date, o.expiry_date order by o.expiry_date nulls last, d.doc_date, o.batch_no`;
  const inside = await insideOf(rows.map((r) => ({ docId: r.doc_id as string, made: r.made as number })), can(user, "cost.view"));
  const by = new Map<string, Bundle[]>();
  for (const r of rows) by.set(r.item_id, [...(by.get(r.item_id) ?? []), {
    batchNo: r.batch_no, docId: r.doc_id, day: r.day, expiry: r.expiry, qty: r.qty, cost: can(user, "cost.view") ? r.cost : null, inside: inside.get(r.doc_id) ?? [] }]);
  return by;
}

/** What one basket of each bundling holds, from the bundling itself. */
async function insideOf(bundles: { docId: string; made: number }[], see: boolean): Promise<Map<string, Inside[]>> {
  if (!bundles.length) return new Map();
  const lines = await sql`
    select l.document_id, l.item_id, i.name, ${photoOf} as photo, u.code as unit, bu.code as base, -l.entered_qty::float as qty, -l.base_qty::float as pieces, -l.net_amount::float as value, l.is_packing,
           (select to_char(min(k.expiry_date), 'YYYY-MM-DD') from stock_movement m join stock_lot_consumption c on c.stock_movement_id = m.id join stock_lot k on k.id = c.lot_id where m.document_line_id = l.id) as expiry
      from document_line l join item i on i.id = l.item_id left join item p on p.id = i.parent_item_id join uom u on u.id = l.entered_uom_id join uom bu on bu.id = i.base_uom_id
     where l.document_id = any(${bundles.map((b) => b.docId)}::uuid[]) and l.base_qty < 0 order by l.line_no`;
  return new Map(bundles.map((b) => [b.docId, lines.filter((l) => l.document_id === b.docId).map((l) => ({
    itemId: l.item_id, name: l.name, photo: l.photo, unit: l.unit, base: l.base, qty: round4(l.qty / b.made), pieces: round4(l.pieces / b.made),
    isPacking: l.is_packing, expiry: l.expiry, value: see ? l.value / b.made : null }))]));
}

/** Goods inside the baskets on hand, in pieces, by product and warehouse: beside their own on hand, never part of it. */
export async function inBaskets(companyId: string): Promise<{ item_id: string; location_id: string; qty: number }[]> {
  return await sql`
    select l.item_id, s.location_id, sum(-l.base_qty * s.qty / s.made)::float as qty
      from (select d.id, o.location_id, b.base_qty as made, sum(o.qty_remaining) as qty
              from v_stock_lot_open o join document d on d.company_id = o.company_id and d.doc_no = o.batch_no and d.doc_type = 'BASKET_MADE' and d.reverses_document_id is null
              join document_line b on b.document_id = d.id and b.item_id = o.item_id and b.base_qty > 0
             where o.company_id = ${companyId} and o.item_id = any(array(select id from gift_basket where company_id = ${companyId}))
             group by d.id, o.location_id, b.base_qty) s
      join document_line l on l.document_id = s.id and l.base_qty < 0 group by l.item_id, s.location_id` as unknown as { item_id: string; location_id: string; qty: number }[];
}

/** Today's list as one basket holds it, for a basket with none bundled here. */
async function insideNow(basketId: string): Promise<Inside[]> {
  return await sql`
    select l.item_id as "itemId", i.name, ${photoOf} as photo, u.code as unit, bu.code as base, l.qty::float as qty, l.qty::float as pieces, l.is_packing as "isPacking", null as expiry, null::float as value
      from gift_basket_line l join item i on i.id = l.item_id left join item p on p.id = i.parent_item_id join uom u on u.id = l.uom_id join uom bu on bu.id = i.base_uom_id
     where l.basket_id = ${basketId} order by l.line_no` as unknown as Inside[];
}

/** For a sale: what a basket here holds, how many more could be bundled here, and whether this person may. */
export async function basketForSale(user: SessionUser, basketId: string, locationId: string, today: string): Promise<{ inside: Inside[]; more: number | null; first: string | null } | null> {
  const recipe = await recipeOf(user.companyId, basketId);
  if (!recipe) return null;
  const [bundles, parts] = await Promise.all([bundlesHere(user, [basketId], locationId), basketParts(user, locationId, recipe.lines.map((l) => l.itemId))]);
  const until = freshUntil(recipe.sellUntil, today);
  const most = enoughFor(recipe.lines.map((l) => {
    const p = parts.find((x) => x.itemId === l.itemId);
    return { name: p?.name ?? "", each: l.qty * (p?.units.find((u) => u.uomId === l.uomId)?.factor ?? 1), free: p ? mayGoIn(p, until).free : 0 };
  }));
  return { inside: (bundles.get(basketId)?.[0]?.inside ?? await insideNow(basketId)).map((x) => ({ ...x, value: null })), more: can(user, "inventory.manage") ? most.n : null, first: most.first };
}

export type BasketCard = { id: string; code: string; name: string; photo: string | null; price: number; qty: number };

/** Every gift basket, with what is on hand where this person works. Hidden products are left out unless some are still here. */
export async function basketList(companyId: string, locs: string[] | null): Promise<BasketCard[]> {
  return await sql`
    select i.id, i.code, i.name, ${photoOf} as photo, coalesce(s.q, 0)::float as qty,
           coalesce((select ip.price::float from item_price ip where ip.item_id = i.id and ip.uom_id = i.base_uom_id and ip.price_level_id = fn_default_price_level(i.company_id)
                      and ip.valid_from <= fn_shop_today() order by ip.valid_from desc limit 1), 0) as price
      from gift_basket g join item i on i.id = g.id left join item p on p.id = i.parent_item_id
      left join (select item_id, sum(qty_on_hand) as q from v_stock_on_hand where company_id = ${companyId} ${locs ? sql`and location_id = any(${locs})` : sql``} group by item_id) s on s.item_id = i.id
     where g.company_id = ${companyId} and (i.is_active or s.q > 0) order by g.updated_at desc, i.code` as unknown as BasketCard[];
}

export type BasketEvent = { id: string; no: string; day: string; type: string; qty: number; cost: number; void: boolean; who: string | null; goods: number; packing: number; back: number; lost: number };

/** What happened to one basket, newest first, a line per document. */
export async function basketHistory(companyId: string, basketId: string, locs: string[] | null, limit = 200): Promise<BasketEvent[]> {
  return await sql`
    select d.id, d.doc_no as no, d.posting_date::text as day, d.doc_type as type, x.qty::float as qty, x.cost::float as cost, d.status = 'REVERSED' as void, bp.name as who,
           n.goods, n.packing, n.back::float as back, n.lost::float as lost
      from (select m.document_id, sum(m.qty) as qty, sum(m.total_cost) as cost, max(m.created_at) as at from stock_movement m
             where m.company_id = ${companyId} and m.item_id = ${basketId} and m.kind is null ${locs ? sql`and m.location_id = any(${locs})` : sql``} group by m.document_id having sum(m.qty) <> 0) x
      join document d on d.id = x.document_id left join business_partner bp on bp.id = d.partner_id
      left join lateral (select count(*) filter (where not l.is_packing)::int as goods, count(*) filter (where l.is_packing)::int as packing,
                                coalesce(sum(l.net_amount) filter (where l.foc_reason_id is null), 0) as back, coalesce(sum(l.net_amount) filter (where l.foc_reason_id is not null), 0) as lost
                           from document_line l where l.document_id = d.id and l.item_id <> ${basketId} and d.doc_type in ('BASKET_MADE', 'BASKET_OPENED')) n on true
     where d.reverses_document_id is null
     order by d.posting_date desc, x.at desc limit ${limit}` as unknown as BasketEvent[];
}

/** Goods that can go in a basket: counted on a shelf, not sold by IMEI or serial number, and no basket. */
export async function basketGoods(companyId: string): Promise<{ id: string; code: string; name: string }[]> {
  return await sql`
    select i.id, i.code, i.name from item i
     where i.company_id = ${companyId} and i.is_active and i.is_stocked and i.identity = 'NONE' and not i.tracks_serial
       and not exists (select 1 from gift_basket g where g.id = i.id) and not exists (select 1 from item c where c.parent_item_id = i.id) order by i.name, i.code` as unknown as { id: string; code: string; name: string }[];
}

/** What selling this basket has brought in, as every sales report counts it. */
export async function basketSales(companyId: string, basketId: string, locs: string[] | null): Promise<{ sold: number; revenue: number; cost: number }> {
  const [r] = await sql`
    select coalesce(sum(e.qty), 0)::float as sold, coalesce(sum(e.revenue), 0)::float as revenue, coalesce(sum(e.cost), 0)::float as cost
      from ${earnedSales(companyId, sql`'2000-01-01'::date`, sql`'2100-01-01'::date`)} e join document_line l on l.id = e.line_id join document d on d.id = e.invoice_id
     where l.item_id = ${basketId} ${locs ? sql`and d.location_id = any(${locs})` : sql``}`;
  return r as unknown as { sold: number; revenue: number; cost: number };
}

export type BasketTotals = { made: number; opened: number; onHand: number; lost: number };

export async function basketTotals(companyId: string, basketId: string, locs: string[] | null): Promise<BasketTotals> {
  const at = locs ? sql`and m.location_id = any(${locs})` : sql``;
  const [r] = await sql`
    select coalesce(sum(m.qty) filter (where d.doc_type = 'BASKET_MADE'), 0)::float as made, coalesce(-sum(m.qty) filter (where d.doc_type = 'BASKET_OPENED'), 0)::float as opened, coalesce(sum(m.qty), 0)::float as "onHand"
      from stock_movement m join document d on d.id = m.document_id where m.company_id = ${companyId} and m.item_id = ${basketId} and m.kind is null ${at}`;
  const [l] = await sql`
    select coalesce(sum(l.net_amount), 0)::float as lost from document d join document_line b on b.document_id = d.id and b.item_id = ${basketId} join document_line l on l.document_id = d.id and l.foc_reason_id is not null
     where d.company_id = ${companyId} and d.doc_type = 'BASKET_OPENED' and d.status = 'POSTED' ${locs ? sql`and d.location_id = any(${locs})` : sql``}`;
  return { ...(r as unknown as Omit<BasketTotals, "lost">), lost: l.lost as number };
}

/** The list as one line of print: what the customer finds inside, not what it is packed in. */
export const insideText = (inside: Inside[]) => inside.filter((l) => !l.isPacking).map((l) => `${+l.qty.toFixed(4)}\u00a0${l.unit} ${l.name}`).join(", ");

/** What is inside the baskets an invoice sold, for printing: from the bundlings its goods left from, else what is here, else today's list. */
export async function insideSold(documentId: string): Promise<Map<string, Inside[]>> {
  const sold = await sql`
    select dl.item_id, dl.location_id, d.company_id, (
             select mk.id from document g join stock_movement m on m.document_id = g.id and m.item_id = dl.item_id and m.qty < 0
               join stock_lot_consumption c on c.stock_movement_id = m.id join stock_lot k on k.id = c.lot_id
               join document mk on mk.company_id = d.company_id and mk.doc_no = k.batch_no and mk.doc_type = 'BASKET_MADE' and mk.reverses_document_id is null
              where g.status = 'POSTED' and (g.id = d.id or g.source_document_id = d.id or g.id = d.source_document_id) order by m.created_at, k.expiry_date limit 1) as made_in
      from document d join document_line dl on dl.document_id = d.id join gift_basket b on b.id = dl.item_id where d.id = ${documentId}
     group by dl.item_id, dl.location_id, d.id`;
  const out = new Map<string, Inside[]>();
  for (const s of sold) {
    if (out.has(s.item_id)) continue;
    const from = (s.made_in as string | null) ?? (await sql`
      select mk.id from v_stock_lot_open o join document mk on mk.company_id = o.company_id and mk.doc_no = o.batch_no and mk.doc_type = 'BASKET_MADE' and mk.reverses_document_id is null
       where o.item_id = ${s.item_id} and o.location_id = ${s.location_id} order by o.expiry_date nulls last, mk.doc_date limit 1`)[0]?.id;
    const [made] = from ? await sql`select base_qty::float as q from document_line where document_id = ${from} and base_qty > 0` : [];
    out.set(s.item_id, made ? (await insideOf([{ docId: from as string, made: made.q }], false)).get(from as string)! : await insideNow(s.item_id));
  }
  return out;
}
