"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { sql } from "./db";
import { requirePermission, can } from "./auth";
import { str, isUuid } from "./input";
import { asActor } from "./actor";
import { assertMyBranch } from "./branch-scope";
import { reviewTiers } from "./members";
import { sellGiftCard } from "./gift-cards";
import { closeShift, NOTES } from "./till-shift";

/**
 * Promotions, members, gift cards and the shift close (0271). Every action
 * checks its permission first: offers and tiers change prices, so they are a
 * manager's (discount.unlimited); selling a card and closing a shift are the
 * till's (pos.sell).
 */

type Result = { error: string } | { ok: true };
const fail = (e: unknown): Result => ({ error: e instanceof Error ? e.message : String(e) });
const toast = (path: string, message: string): never => redirect(`${path}${path.includes("?") ? "&" : "?"}toast=${encodeURIComponent(message)}`);
const amount = (fd: FormData, key: string): number | null => {
  const v = str(fd, key).replace(/,/g, "");
  if (v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error("Amounts cannot be negative.");
  return n;
};
const uuidOrNull = (fd: FormData, key: string) => { const v = str(fd, key); return isUuid(v) ? v : null; };

// ----------------------------------------------------------------- offers --

export async function savePromotion(_prev: unknown, fd: FormData): Promise<Result> {
  const user = await requirePermission("discount.unlimited");
  const co = user.companyId;
  try {
    const id = uuidOrNull(fd, "id");
    const kind = str(fd, "kind");
    if (!["BUY_GET", "BUNDLE", "AMOUNT_OFF", "PCT_OFF"].includes(kind)) return { error: "Choose what kind of offer it is." };
    const name = str(fd, "name").slice(0, 120);
    if (!name) return { error: "Give the offer a name the cashier will recognise." };
    const code = (str(fd, "code") || name).toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "OFFER";
    const itemId = uuidOrNull(fd, "item_id"), groupId = itemId ? null : uuidOrNull(fd, "item_group_id");
    const from = str(fd, "valid_from"), to = str(fd, "valid_to") || null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return { error: "Say when the offer starts." };
    if (to && to < from) return { error: "The offer cannot end before it starts." };
    // Who gets it: everyone, any member ("any"), or a tier and up.
    const minTier = uuidOrNull(fd, "min_tier_id");
    const membersOnly = str(fd, "min_tier_id") === "any" || !!minTier;
    const row: Record<string, unknown> = {
      company_id: co, code, name, kind, item_id: itemId, item_group_id: groupId, valid_from: from, valid_to: to,
      members_only: membersOnly, min_tier_id: minTier, note: str(fd, "note").slice(0, 300) || null,
      discount_pct: null, amount_off: null, bundle_price: null, buy_qty: null, free_qty: null, get_item_id: null,
    };
    const bundle: { item_id: string; qty: number }[] = [];
    if (kind === "PCT_OFF") {
      const pct = amount(fd, "discount_pct");
      if (!pct || pct > 100) return { error: "Enter a percentage between 0 and 100." };
      row.discount_pct = pct;
    } else if (kind === "AMOUNT_OFF") {
      const a = amount(fd, "amount_off");
      if (!a) return { error: "Enter how much comes off each unit." };
      row.amount_off = a;
    } else if (kind === "BUY_GET") {
      const buy = amount(fd, "buy_qty"), free = amount(fd, "free_qty");
      if (!buy || !free) return { error: "Say how many to buy and how many come free." };
      if (!itemId && !groupId) return { error: "Choose what has to be bought." };
      const get = uuidOrNull(fd, "get_item_id") ?? itemId;
      if (!get) return { error: "Choose the item that comes free." };
      Object.assign(row, { buy_qty: buy, free_qty: free, get_item_id: get });
    } else {
      const price = amount(fd, "bundle_price");
      if (price == null) return { error: "Enter the bundle price." };
      row.bundle_price = price; row.item_id = null; row.item_group_id = null;
      const ids = fd.getAll("bundle_item_id").map(String), qtys = fd.getAll("bundle_qty").map(String);
      ids.forEach((b, i) => { if (isUuid(b) && !bundle.some((x) => x.item_id === b)) bundle.push({ item_id: b, qty: Math.max(1, Number(qtys[i]) || 1) }); });
      if (bundle.length < 2) return { error: "A bundle needs at least two items." };
    }
    await sql.begin(async (tx) => {
      let pid = id;
      if (pid) {
        const { company_id: _c, ...upd } = row;
        const [r] = await tx`update promotion set ${tx(upd)} where id = ${pid} and company_id = ${co} returning id`;
        if (!r) throw new Error("That offer is not here any more.");
      } else {
        let c = code;
        for (let i = 2; (await tx`select 1 from promotion where company_id = ${co} and code = ${c}`).length; i++) c = `${code}-${i}`;
        [{ id: pid }] = await tx`insert into promotion ${tx({ ...row, code: c, is_active: true })} returning id`;
      }
      await tx`delete from promotion_item where promotion_id = ${pid}`;
      for (const b of bundle) await tx`insert into promotion_item (company_id, promotion_id, item_id, qty) values (${co}, ${pid}, ${b.item_id}, ${b.qty})`;
    });
  } catch (e) { return fail(e); }
  revalidatePath("/sales/promotions");
  revalidatePath("/pos");
  return toast("/sales/promotions", "Offer saved");
}

export async function setPromotionActive(_prev: unknown, fd: FormData): Promise<Result> {
  const user = await requirePermission("discount.unlimited");
  const id = uuidOrNull(fd, "id");
  if (!id) return { error: "Choose an offer." };
  // Switched off, never deleted: sales point at the offer that priced them.
  await sql`update promotion set is_active = ${str(fd, "active") === "1"} where id = ${id} and company_id = ${user.companyId}`;
  revalidatePath("/sales/promotions");
  revalidatePath("/pos");
  return { ok: true };
}

// ---------------------------------------------------------------- members --

export async function saveTier(_prev: unknown, fd: FormData): Promise<Result> {
  const user = await requirePermission("discount.unlimited");
  const co = user.companyId;
  try {
    const id = uuidOrNull(fd, "id");
    const name = str(fd, "name").slice(0, 40);
    if (!name) return { error: "Give the tier a name." };
    const pct = amount(fd, "discount_pct") ?? 0;
    if (pct > 100) return { error: "A discount is at most 100%." };
    const row = {
      name, min_spend: amount(fd, "min_spend") ?? 0, discount_pct: pct, points_per_1000: amount(fd, "points_per_1000") ?? 0,
      price_level_id: uuidOrNull(fd, "price_level_id"), sort_order: Math.round(amount(fd, "sort_order") ?? 0),
      is_active: str(fd, "is_active") !== "off",
    };
    if (id) await sql`update member_tier set ${sql(row)} where id = ${id} and company_id = ${co}`;
    else {
      const code = name.toUpperCase().replace(/[^A-Z0-9]+/g, "-").slice(0, 20) || "TIER";
      await sql`insert into member_tier ${sql({ ...row, company_id: co, code })}`;
    }
  } catch (e) { return fail(e); }
  revalidatePath("/sales/members");
  return toast("/sales/members", "Tier saved");
}

export async function saveLoyaltySetting(_prev: unknown, fd: FormData): Promise<Result> {
  const user = await requirePermission("discount.unlimited");
  try {
    const v = amount(fd, "point_value"), m = Math.round(amount(fd, "lapse_months") ?? 12);
    if (!v || v <= 0) return { error: "A point must be worth something." };
    if (m < 1 || m > 120) return { error: "Points lapse after 1 to 120 months without a purchase." };
    await sql`insert into loyalty_setting (company_id, point_value, lapse_months) values (${user.companyId}, ${v}, ${m})
              on conflict (company_id) do update set point_value = excluded.point_value, lapse_months = excluded.lapse_months`;
  } catch (e) { return fail(e); }
  revalidatePath("/sales/members");
  return toast("/sales/members", "Points saved");
}

/** A tier set by hand stays until it is put back to automatic. */
export async function setMemberTier(_prev: unknown, fd: FormData): Promise<Result> {
  const user = await requirePermission("discount.unlimited");
  const id = uuidOrNull(fd, "partner_id");
  if (!id) return { error: "Choose a member." };
  const tier = uuidOrNull(fd, "tier_id");
  await sql`update business_partner set member_tier_id = coalesce(${tier}::uuid, member_tier_id), member_tier_locked = ${!!tier}
             where id = ${id} and company_id = ${user.companyId}`;
  if (!tier) await reviewTiers(user.companyId, true);
  revalidatePath("/sales/members");
  return { ok: true };
}

export async function reviewTiersNow(): Promise<Result> {
  const user = await requirePermission("discount.unlimited");
  const r = await asActor(user.id, () => reviewTiers(user.companyId, true));
  revalidatePath("/sales/members");
  return toast("/sales/members", r ? `Tiers checked: ${r.moved} moved, ${r.lapsed} lapsed` : "Tiers checked");
}

// ------------------------------------------------------------- gift cards --

export async function sellGiftCardAction(_prev: unknown, fd: FormData): Promise<Result> {
  const user = await requirePermission("pos.sell");
  let code = "";
  try {
    const locationId = uuidOrNull(fd, "location_id");
    if (!locationId) return { error: "Choose where the card is sold." };
    await assertMyBranch(locationId);
    const value = amount(fd, "value");
    if (!value) return { error: "Enter the card's value." };
    const r = await asActor(user.id, () => sellGiftCard({
      companyId: user.companyId, userId: user.id, locationId, value,
      channelId: str(fd, "channel_id"), reference: str(fd, "reference").slice(0, 80) || null,
      months: Math.round(amount(fd, "months") ?? 12),
      buyerPartnerId: uuidOrNull(fd, "buyer_partner_id"), buyerName: str(fd, "buyer_name").slice(0, 80) || null,
    }));
    code = r.code;
  } catch (e) { return fail(e); }
  revalidatePath("/sales/gift-cards");
  return toast(`/sales/gift-cards?code=${code}`, `Gift card ${code} sold`);
}

// ------------------------------------------------------------ shift close --

export async function closeShiftAction(_prev: unknown, fd: FormData): Promise<Result> {
  const user = await requirePermission("pos.sell");
  try {
    const locationId = uuidOrNull(fd, "location_id");
    if (!locationId) return { error: "Choose the till." };
    await assertMyBranch(locationId);
    const counts = Object.fromEntries(NOTES.map((n) => [String(n), Math.max(0, Math.floor(Number(str(fd, `n${n}`)) || 0))]));
    const out = amount(fd, "take_out");
    const to = uuidOrNull(fd, "take_out_account");
    if (out && !to) return { error: "Say where the cash taken out goes." };
    await asActor(user.id, () => closeShift({
      companyId: user.companyId, userId: user.id, isManager: can(user, "discount.unlimited"), locationId, counts,
      note: str(fd, "note").slice(0, 300) || null, takeOut: out && to ? { amount: out, accountId: to } : null,
    }));
  } catch (e) { return fail(e); }
  revalidatePath("/pos/shift");
  return toast("/pos/shift", "Shift closed");
}
