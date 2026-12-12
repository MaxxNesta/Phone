import type { Sql } from "postgres";

/**
 * Offers the till applies by itself (0271), and the member tier behind
 * members-only offers and the tier discount.
 *
 * Pure where it decides, so the till previews with the same function the
 * posting engine posts with (the rule priceLines already follows):
 *
 *   PCT_OFF     a percentage off matching lines
 *   AMOUNT_OFF  money off each matching unit
 *   BUNDLE      every listed item together for one price, the saving spread
 *               over the units that made the bundle by what each sells for
 *   BUY_GET     buy N of something, get M of an item free: the free units are
 *               free-of-charge lines naming the offer, checked against what
 *               the bought units earned
 *
 * One offer per item: where two fit, the customer gets the better one. Units
 * that earned a free item take no other offer.
 */

export type OfferKind = "BUY_GET" | "BUNDLE" | "AMOUNT_OFF" | "PCT_OFF";

export type Offer = {
  id: string; code: string; name: string; kind: OfferKind;
  item_id: string | null; item_group_id: string | null;
  discount_pct: number | string | null; amount_off: number | string | null; bundle_price: number | string | null;
  buy_qty: number | string | null; free_qty: number | string | null; get_item_id: string | null;
  members_only: boolean;
  /** The lowest tier's rank that gets it (member_tier.sort_order); null = any member, or everyone. */
  min_rank: number | null;
  bundle: { item_id: string; qty: number | string }[];
};

/** What the offer engine needs of a line: quantities in stock units, the price per stock unit. */
export type OfferLine = {
  itemId: string; itemGroupId: string | null;
  qty: number; unitPrice: number;
  /** A free-of-charge line. */
  free: boolean;
  /** The offer a free line is claimed under. */
  claim?: string | null;
};

export type Member = { rank: number } | null;

export type OfferResult = {
  /** Per input line, in order. Free lines carry their claim and no amount. */
  lines: { offerId: string | null; offerName: string | null; amount: number }[];
  /** Free units still to be had, for the till to offer. */
  suggestions: { offerId: string; offerName: string; itemId: string; qty: number }[];
  /** A free line claiming more than was earned, in words; null when all is well. */
  problem: string | null;
};

const n = (v: number | string | null | undefined) => Number(v ?? 0) || 0;
const round = (v: number) => Math.round(v * 10000) / 10000;

export function offerOpenTo(o: Offer, member: Member): boolean {
  if (!o.members_only && o.min_rank == null) return true;
  if (!member) return false;
  return o.min_rank == null || member.rank >= o.min_rank;
}

const matches = (o: { item_id: string | null; item_group_id: string | null }, l: OfferLine) =>
  o.item_id ? o.item_id === l.itemId : o.item_group_id ? o.item_group_id === l.itemGroupId : true;

export function applyOffers(lines: OfferLine[], offers: Offer[], member: Member): OfferResult {
  const open = offers.filter((o) => offerOpenTo(o, member));
  const out: OfferResult["lines"] = lines.map(() => ({ offerId: null, offerName: null, amount: 0 }));
  const gross = lines.map((l) => (l.free ? 0 : round(l.qty * l.unitPrice)));

  // 1. Buy-and-get: what the bought units earn, against what is claimed.
  const suggestions: OfferResult["suggestions"] = [];
  const triggered = new Set<number>();
  let problem: string | null = null;
  for (const o of open.filter((x) => x.kind === "BUY_GET")) {
    const buy = n(o.buy_qty), free = n(o.free_qty);
    const getItem = o.get_item_id ?? o.item_id;
    if (!(buy > 0 && free > 0) || !getItem) continue;
    const triggers = lines.map((l, i) => (!l.free && matches(o, l) ? i : -1)).filter((i) => i >= 0);
    const bought = triggers.reduce((t, i) => t + lines[i].qty, 0);
    const earned = Math.floor(bought / buy) * free;
    const claimed = lines.reduce((t, l) => t + (l.free && l.claim === o.id ? l.qty : 0), 0);
    if (claimed > 0) triggers.forEach((i) => triggered.add(i));
    if (earned > claimed) suggestions.push({ offerId: o.id, offerName: o.name, itemId: getItem, qty: earned - claimed });
  }
  lines.forEach((l, i) => {
    if (!l.free || !l.claim) return;
    const o = open.find((x) => x.id === l.claim && x.kind === "BUY_GET");
    if (!o) { problem ??= "A free item names an offer that does not apply to this sale."; return; }
    if ((o.get_item_id ?? o.item_id) !== l.itemId) { problem ??= `${o.name}: that item is not the one it gives free.`; return; }
    out[i] = { offerId: o.id, offerName: o.name, amount: 0 };
  });
  for (const o of open.filter((x) => x.kind === "BUY_GET")) {
    const buy = n(o.buy_qty), free = n(o.free_qty);
    const bought = lines.reduce((t, l) => t + (!l.free && matches(o, l) ? l.qty : 0), 0);
    const earned = buy > 0 ? Math.floor(bought / buy) * free : 0;
    const claimed = lines.reduce((t, l) => t + (l.free && l.claim === o.id ? l.qty : 0), 0);
    if (claimed > earned + 1e-9) problem ??= `${o.name}: ${claimed} free, but the sale earns ${earned}.`;
  }

  // 2. The best single offer on each charged line.
  const single = lines.map((l, i) => {
    if (l.free || triggered.has(i) || gross[i] <= 0) return { id: null as string | null, name: null as string | null, amount: 0 };
    let best = { id: null as string | null, name: null as string | null, amount: 0 };
    for (const o of open) {
      if ((o.kind !== "PCT_OFF" && o.kind !== "AMOUNT_OFF") || !matches(o, l)) continue;
      const amount = Math.min(gross[i], round(o.kind === "PCT_OFF"
        ? gross[i] * (Math.min(100, n(o.discount_pct)) / 100)
        : l.qty * n(o.amount_off)));
      if (amount > best.amount) best = { id: o.id, name: o.name, amount };
    }
    return best;
  });

  // 3. Bundles, the biggest saving first, each over units no other bundle took,
  //    kept only where it beats the single offers on those units.
  const taken = lines.map(() => 0);
  const inBundle = lines.map(() => null as { id: string; name: string; amount: number } | null);
  const bundles = open.filter((o) => o.kind === "BUNDLE" && o.bundle.length > 0 && o.bundle_price != null);
  const plan = (o: Offer) => {
    const free = (i: number) => (lines[i].free || triggered.has(i) ? 0 : lines[i].qty - taken[i]);
    const sets = Math.min(...o.bundle.map((b) => {
      const have = lines.reduce((t, l, i) => t + (l.itemId === b.item_id ? free(i) : 0), 0);
      return Math.floor(have / Math.max(n(b.qty), 1e-9));
    }));
    if (!(sets >= 1)) return null;
    const use: { i: number; qty: number }[] = [];
    for (const b of o.bundle) {
      let need = sets * n(b.qty);
      lines.forEach((l, i) => {
        if (need <= 0 || l.itemId !== b.item_id) return;
        const q = Math.min(free(i), need);
        if (q > 0) { use.push({ i, qty: q }); need -= q; }
      });
    }
    const value = use.reduce((t, u) => t + u.qty * lines[u.i].unitPrice, 0);
    const saving = round(value - sets * n(o.bundle_price));
    return saving > 0 ? { use, value, saving } : null;
  };
  for (const o of [...bundles].sort((a, b) => (plan(b)?.saving ?? 0) - (plan(a)?.saving ?? 0))) {
    const p = plan(o);
    if (!p) continue;
    const singles = p.use.reduce((t, u) => t + single[u.i].amount * (u.qty / lines[u.i].qty), 0);
    if (p.saving <= singles) continue;
    let left = p.saving;
    p.use.forEach((u, k) => {
      const share = k === p.use.length - 1 ? left : round(p.saving * ((u.qty * lines[u.i].unitPrice) / p.value));
      left = round(left - share);
      taken[u.i] += u.qty;
      const prev = inBundle[u.i];
      inBundle[u.i] = { id: o.id, name: o.name, amount: round((prev?.id === o.id ? prev.amount : 0) + share) };
    });
  }

  lines.forEach((l, i) => {
    if (l.free) return;
    const b = inBundle[i];
    const s = single[i];
    if (b) out[i] = { offerId: b.id, offerName: b.name, amount: Math.min(gross[i], b.amount) };
    else if (s.id) out[i] = { offerId: s.id, offerName: s.name, amount: s.amount };
  });

  return { lines: out, suggestions, problem };
}

/** What a customer's membership gives at the till: their tier, if they hold a card. */
export type Tier = {
  id: string; code: string; name: string; rank: number;
  discountPct: number; pointsPer1000: number; priceLevelId: string | null;
};

/**
 * A customer's tier: the one set on them, else the lowest active tier for a
 * card holder with none yet. No card, no tier.
 */
export async function tierOf(db: Sql, companyId: string, partnerId: string | null): Promise<Tier | null> {
  if (!partnerId) return null;
  const [r] = await db`
    select t.id, t.code, t.name, t.sort_order as rank, t.discount_pct::float as pct,
           t.points_per_1000::float as pts, t.price_level_id
      from business_partner bp
      join member_tier t on t.company_id = bp.company_id and t.is_active
       and t.id = coalesce(bp.member_tier_id,
             (select x.id from member_tier x where x.company_id = bp.company_id and x.is_active
               order by x.sort_order, x.min_spend limit 1))
     where bp.id = ${partnerId} and bp.company_id = ${companyId}
       and nullif(trim(bp.member_card_id), '') is not null and bp.code <> 'WALKIN'`;
  return r ? { id: r.id, code: r.code, name: r.name, rank: r.rank, discountPct: r.pct, pointsPer1000: r.pts, priceLevelId: r.price_level_id } : null;
}

/** Offers in force on a day, with their bundles and the rank of their lowest tier. */
export async function offersOn(db: Sql, companyId: string, day: string): Promise<Offer[]> {
  const rows = await db`
    select p.id, p.code, p.name, p.kind, p.item_id, p.item_group_id, p.discount_pct, p.amount_off,
           p.bundle_price, p.buy_qty, p.free_qty, p.get_item_id, p.members_only,
           (select t.sort_order from member_tier t where t.id = p.min_tier_id) as min_rank,
           coalesce((select json_agg(json_build_object('item_id', pi.item_id, 'qty', pi.qty))
                       from promotion_item pi where pi.promotion_id = p.id), '[]'::json) as bundle
      from promotion p
     where p.company_id = ${companyId} and p.is_active
       and p.valid_from <= ${day}::date and (p.valid_to is null or p.valid_to >= ${day}::date)
     order by p.code`;
  return rows as unknown as Offer[];
}
