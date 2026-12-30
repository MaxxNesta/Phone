"use server";

import { revalidatePath } from "next/cache";
import { sql } from "./db";
import { can, requirePermission, type SessionUser } from "./auth";
import { basketForSale, basketParts, bundleBaskets, recipeOf, sameRecipe, saveBasket, unbundleBaskets, type BasketChange, type Inside, type Part } from "./gift-baskets";
import { assertMyBranch } from "./branch-scope";
import { todayLocal } from "./format";
import { postOnce } from "./idempotency";
import { cleanNum, isUuid } from "./input";
import { notMyPriceLists } from "./price-rights";

const RELOAD = "Could not read this. Reload the page and try again.";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const says = (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) });

function refresh() {
  for (const p of ["/inventory/baskets", "/inventory", "/items/stock", "/products"]) revalidatePath(p);
}

function readChange(raw: BasketChange): BasketChange {
  if (!Array.isArray(raw.lines) || raw.lines.length > 100 || (raw.sellUntil && !DAY.test(raw.sellUntil))) throw new Error(RELOAD);
  return {
    lines: raw.lines.map((l) => {
      if (!isUuid(l.itemId) || !isUuid(l.uomId)) throw new Error(RELOAD);
      return { itemId: l.itemId, uomId: l.uomId, qty: cleanNum(l.qty, "The quantity"), isPacking: !!l.isPacking };
    }),
    sellUntil: raw.sellUntil || null, seen: raw.seen ?? null,
    price: raw.price == null ? null : cleanNum(raw.price, "The price"),
    fresh: raw.fresh ? { name: String(raw.fresh.name ?? "").trim().slice(0, 200), code: String(raw.fresh.code ?? "").trim() } : null,
  };
}

/** What this person may not change in this basket. Null when they may do all of it. */
async function notAllowed(u: SessionUser, basketId: string, change: BasketChange): Promise<string | null> {
  if ((change.price ?? 0) < 0) return "The price cannot be below zero.";
  if (change.price != null) {
    const [lv] = await sql`select fn_default_price_level(${u.companyId}) as id`;
    if (!lv?.id) return "Add a price list under Products, Price levels first.";
    if (await notMyPriceLists(u, [lv.id as string])) return "Only an administrator changes prices. Leave the price as it is, or ask one to set it.";
  }
  if (can(u, "items.manage")) return null;
  const now = await recipeOf(u.companyId, basketId);
  return now && !change.fresh && sameRecipe(now, change) ? null : "You may bundle baskets, but not change what goes in them. Ask someone who manages products.";
}

export type BundleInput = BasketChange & {
  /** One per press, so pressing twice bundles once. */
  key: string;
  /** Made by the page for a new basket. */
  basketId: string; locationId: string;
  /** 0 only saves what goes in one basket. */
  qty: number;
};
type Done = { ok: { id: string; no: string } | null } | { error: string };

/** Saves what goes in one basket and bundles that many, all of it or none of it. */
export async function bundleAction(input: BundleInput): Promise<Done> {
  const u = await requirePermission(input.qty === 0 ? "items.manage" : "inventory.manage");
  try {
    const { basketId, locationId, qty } = input;
    if (!isUuid(basketId) || !isUuid(input.key) || !Number.isInteger(qty) || qty < 0 || (qty > 0 && !isUuid(locationId))) return { error: qty > 0 && !Number.isInteger(qty) ? "Enter how many baskets, as a whole number." : RELOAD };
    const change = readChange(input);
    const no = await notAllowed(u, basketId, change);
    if (no) return { error: no };
    if (qty === 0) {
      await sql.begin((tx) => saveBasket(tx, u.companyId, basketId, change));
      refresh();
      return { ok: null };
    }
    await assertMyBranch(locationId);
    const made = await postOnce(u.companyId, input.key, async (tx) => {
      await saveBasket(tx, u.companyId, basketId, change);
      return bundleBaskets(tx, { companyId: u.companyId, basketId, locationId, qty, docDate: todayLocal() });
    });
    refresh();
    return { ok: { id: made.id, no: made.docNo } };
  } catch (e) {
    return says(e);
  }
}

/** Bundles more of a basket as it is, from the invoice being written. */
export async function bundleMoreAction(input: { key: string; basketId: string; locationId: string; qty: number }): Promise<Done> {
  const u = await requirePermission("inventory.manage");
  try {
    const { basketId, locationId, qty } = input;
    if (![input.key, basketId, locationId].every(isUuid)) return { error: RELOAD };
    await assertMyBranch(locationId);
    const made = await postOnce(u.companyId, input.key, (tx) => bundleBaskets(tx, { companyId: u.companyId, basketId, locationId, qty, docDate: todayLocal() }));
    refresh();
    return { ok: { id: made.id, no: made.docNo } };
  } catch (e) {
    return says(e);
  }
}

export async function unbundleAction(input: { key: string; basketId: string; locationId: string; qty: number; batchNo: string; lost: { itemId: string; qty: number }[] }): Promise<Done> {
  const u = await requirePermission("inventory.manage");
  try {
    const { basketId, locationId, qty } = input;
    if (![input.key, basketId, locationId].every(isUuid) || !Array.isArray(input.lost) || input.lost.length > 100 || input.lost.some((l) => !isUuid(l.itemId))) return { error: RELOAD };
    await assertMyBranch(locationId);
    const lost = input.lost.map((l) => ({ itemId: l.itemId, qty: cleanNum(l.qty, "What is broken") }));
    const opened = await postOnce(u.companyId, input.key, (tx) =>
      unbundleBaskets(tx, { companyId: u.companyId, basketId, locationId, qty, docDate: todayLocal(), batchNo: String(input.batchNo).slice(0, 80), lost }));
    refresh();
    return { ok: { id: opened.id, no: opened.docNo } };
  } catch (e) {
    return says(e);
  }
}

/** One more thing for the list, as it stands at this place. */
export async function basketPart(itemId: string, locationId: string): Promise<Part | null> {
  const u = await requirePermission("inventory.manage");
  if (!isUuid(itemId) || !isUuid(locationId)) return null;
  await assertMyBranch(locationId);
  return (await basketParts(u, locationId, [itemId]))[0] ?? null;
}

/** For a line on an invoice: what is in this basket, and how many more could be bundled where it leaves from (null: not this person's to do). */
export async function basketOnInvoice(basketId: string, locationId: string): Promise<{ inside: Inside[]; more: number | null; first: string | null } | null> {
  const u = await requirePermission("inventory.view");
  if (!isUuid(basketId) || !isUuid(locationId)) return null;
  await assertMyBranch(locationId);
  return basketForSale(u, basketId, locationId, todayLocal());
}
