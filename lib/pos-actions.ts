"use server";
import { isUuid, cleanStr } from "./input";

import { revalidatePath } from "next/cache";
import { requirePermission, can } from "./auth";
import { assertMyBranch, seenLocations } from "./branch-scope";
import { receiptView, resolveTemplate, currentIdentity, type ReceiptView } from "./receipt";
import { sanitizeConfig, defaultConfig } from "./receipt-config";
import type { InvoiceLine } from "./posting";
import { posSearch, unitsOnShelf, unitsHere, stripCost } from "./phone";
import { serverT } from "./i18n-server";
import { priceFacts, priceProblem, withVoucher } from "./price-guard";
import { postTillSale, tillAttemptKey, noteOfflineSale } from "./pos-sale";
import { asActor } from "./actor";
import { redirect } from "next/navigation";
import { consignedAt, ownerRuleProblem, type ConsignedHere } from "./consignment-rule";
import { sql } from "./db";
import { tierOf } from "./offers";
import { pointsHeld, loyaltySetting, SPEND_12M } from "./members";
import { giftCards } from "./gift-cards";

// The till. Every action checks pos.sell on the server; cost leaves the
// server only for a role that may see it; discounts above the ceiling need
// discount.unlimited; a walk-in customer must pay in full.

export async function posSearchAction(locationId: string, q: string) {
  const user = await requirePermission("pos.sell");
  await assertMyBranch(locationId);
  const r = await posSearch(user.companyId, locationId, q);
  return { units: stripCost(r.units, can(user, "cost.view")), items: r.items };
}

export async function posUnitsAction(itemId: string, locationId: string) {
  const user = await requirePermission("pos.sell");
  await assertMyBranch(locationId);
  return stripCost(await unitsOnShelf(user.companyId, itemId, locationId), can(user, "cost.view"));
}

export async function posUnitsHereAction(locationId: string) {
  const user = await requirePermission("pos.sell");
  await assertMyBranch(locationId);
  return stripCost(await unitsHere(user.companyId, locationId), can(user, "cost.view"));
}

/**
 * The receipt of a sale the till has just posted, drawn with the template its
 * branch publishes, for the Sale complete sheet. This first view pins the sale
 * to that template version, so every reprint matches it. Read the way the
 * receipt page reads it: another branch's receipt, or another company's,
 * comes back as nothing. It reads the sale; it never posts anything.
 */
export async function posReceiptAction(id: string): Promise<{ view: ReceiptView; logoUrl: string | null } | null> {
  const user = await requirePermission("pos.sell");
  const view = await receiptView(user.companyId, id, await seenLocations(), { bind: true });
  return view ? { view, logoUrl: view.identity.hasLogo ? "/api/company-logo" : null } : null;
}

/**
 * What a receipt at this till looks like, without a sale in it: the template
 * its branch prints with and the shop's details. Kept on the computer, so a
 * sale made without internet still prints the shop's own receipt.
 */
export async function posReceiptKitAction(locationId: string) {
  const user = await requirePermission("pos.sell");
  await assertMyBranch(locationId);
  const co = user.companyId;
  const [l] = await sql`select coalesce(parent_id, id) as branch_id from location where id = ${locationId} and company_id = ${co}`;
  const branchId = (l?.branch_id as string) ?? null;
  const [t, identity] = await Promise.all([resolveTemplate(co, branchId), currentIdentity(co, branchId)]);
  const paper = t?.paper ?? "80";
  return {
    paper, config: sanitizeConfig(t?.config ?? defaultConfig(paper), paper), identity,
    template: t ? { id: t.id, name: t.name, version: t.version } : null,
    logoUrl: identity.hasLogo ? "/api/company-logo" : null,
  };
}
export type ReceiptKit = Awaited<ReturnType<typeof posReceiptKitAction>>;

export type PosSale = {
  locationId: string;
  partnerId: string | null;           // null = walk-in
  salesmanId: string | null;
  priceIncludesTax: boolean;
  memo: string | null;
  lines: Array<{
    itemId: string; qty: number; unitPrice: number; discountPct: number; uomId?: string | null;
    taxCodeId: string | null; serials: string[]; warrantyMonths: number | null;
    /** Given free: not charged, still leaves stock; the reason names the expense. */
    focReasonId?: string | null;
    /** A consignor's units (0262); left out, the shop's own. */
    consignorId?: string | null;
    /** Why this line goes against the shop's who-first rule. */
    sourceReason?: string | null;
    /** A free item claimed under a buy-and-get offer (0271). */
    promotionId?: string | null;
  }>;
  /** Paid with the member's points, in money (0271). */
  points?: number | null;
  /** Paid with gift cards (0271). */
  giftCards?: Array<{ code: string; amount: number }>;
  /** The voucher discount on the whole sale: a rate or an amount, never both. */
  voucher?: { pct?: number | null; amount?: number | null } | null;
  /** One per payment: how it was paid, how much, and the wallet's transaction id. */
  payments: Array<{ channelId: string; amount: number; reference?: string | null; accountId?: string | null }>;
  /** A key the till generated for this attempt, so a double click posts once. */
  attempt: string;
  /** Rung up without internet and kept on the till until now. */
  offline?: { soldAt: string; no: string; tierKnown: boolean; cashierId: string } | null;
};

export type PosResult = { ok: true; id: string; docNo: string }
  | { ok: false; error: string; newAttempt?: true; /** Not refused: it waits for the right person. */ wait?: true;
      /** Refused, and kept on the list of offline sales to check (0279): the till may forget it. */ kept?: true };

/** A manager posting a kept offline sale from the list, in the name of the cashier who rang it up. */
type Review = { cashierId: string | null };
type Posted = { ok: true; id: string; docNo: string; flags: string[] };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function posPostSale(sale: PosSale): Promise<PosResult> {
  let user: Awaited<ReturnType<typeof requirePermission>>;
  try {
    user = await requirePermission("pos.sell");
    // The till sells at the cashier's own branch, whatever the request names.
    await assertMyBranch(sale.locationId);
  } catch (e) { return { ok: false, error: errText(e) }; }
  const r = await postSale(user, await serverT("pos"), sale, null);
  if (r.ok) return { ok: true, id: r.id, docNo: r.docNo };
  // An offline sale the server will not post: the customer has paid and gone,
  // so it is kept on the server for a manager rather than on one computer.
  const off = sale.offline;
  if (off && !r.wait && !r.newAttempt && sale.attempt && /^T[A-Z0-9]{4}-\d{5,7}$/.test(String(off.no))
      && !Number.isNaN(new Date(String(off.soldAt)).getTime())) {
    try {
      await noteOfflineSale(user.companyId, { attempt: sale.attempt, no: off.no, locationId: sale.locationId, cashierId: user.id,
        soldAt: new Date(String(off.soldAt)).toISOString(), sale, problem: r.error });
      return { ...r, kept: true };
    } catch { /* not kept: the till keeps it and shows it as not sent */ }
  }
  return r;
}

async function postSale(user: Awaited<ReturnType<typeof requirePermission>>, tr: Awaited<ReturnType<typeof serverT>>,
                        sale: PosSale, review: Review | null): Promise<PosResult | Posted> {
  try {
    const co = user.companyId;
    // A retry of a sale that already posted is answered with that sale before
    // anything is checked again: the first attempt moved the stock and costs
    // those checks read, so they could refuse a sale that stands.
    const key = tillAttemptKey(sale.attempt);
    const [prior] = key ? await sql`
      select d.id, d.doc_no, d.status, d.superseded_by_document_id as amended
        from posting_attempt pa join document d on d.id = pa.document_id
       where pa.company_id = ${co} and pa.key = ${key}` : [];
    if (prior) {
      // Voided since: never posted again by a retry; the till starts a new attempt.
      if (prior.status === "REVERSED" && !prior.amended) return { ok: false, error: tr("saleVoided", { no: prior.doc_no }), newAttempt: true };
      return { ok: true, id: prior.id, docNo: prior.doc_no };
    }
    // The sale arrives as an object, not a form: its shape is checked here,
    // because TypeScript's types do not exist by the time it reaches the server.
    if (!Array.isArray(sale.lines) || sale.lines.length > 300) return { ok: false, error: "Too many lines on one sale." };
    if (!Array.isArray(sale.payments) || sale.payments.length > 10) return { ok: false, error: "Too many payments on one sale." };
    for (const l of sale.lines) {
      if (!isUuid(l.itemId) || !Number.isFinite(Number(l.qty)) || !Number.isFinite(Number(l.unitPrice))
          || Number(l.unitPrice) < 0 || Math.abs(Number(l.qty)) > 100_000
          || (l.discountPct && (Number(l.discountPct) < 0 || Number(l.discountPct) > 100))
          || (l.serials && (!Array.isArray(l.serials) || l.serials.length > 1000))) {
        return { ok: false, error: "A line on this sale is not valid." };
      }
    }
    for (const p of sale.payments) {
      if (!Number.isFinite(Number(p.amount)) || Number(p.amount) < 0) return { ok: false, error: "A payment on this sale is not valid." };
    }
    sale.memo = cleanStr(sale.memo, "memo") || null;

    const lines: InvoiceLine[] = sale.lines
      .filter((l) => l.itemId && l.qty > 0)
      .map((l) => ({
        itemId: l.itemId, qty: Number(l.qty), unitPrice: Number(l.unitPrice),
        // A can of oil, a foot of hose: the engine converts to the stock unit.
        uomId: l.uomId && isUuid(l.uomId) ? l.uomId : null,
        discountPct: Number(l.discountPct) || 0, taxCodeId: l.taxCodeId || null,
        serials: l.serials.length ? l.serials : undefined,
        warrantyMonths: l.warrantyMonths,
        focReasonId: l.focReasonId || null,
        ...(l.consignorId && isUuid(l.consignorId)
          ? { source: "CONSIGNMENT" as const, consignorId: l.consignorId } : {}),
        sourceReason: cleanStr(l.sourceReason ?? "", "reason") || null,
        promotionId: l.promotionId && isUuid(l.promotionId) && l.focReasonId ? l.promotionId : null,
      }));
    if (lines.length === 0) return { ok: false, error: tr("noLines") };
    // Whose units: against the shop's rule only with a reason (0262).
    const ownerProblem = await ownerRuleProblem(co, sale.locationId, lines.map((l) => ({ itemId: l.itemId, qty: l.qty, consignorId: l.consignorId ?? null, sourceReason: l.sourceReason })));
    if (ownerProblem) return { ok: false, error: ownerProblem };

    // The voucher: a rate up to 100 or an amount, never negative.
    const vPct = Number(sale.voucher?.pct ?? 0), vAmt = Number(sale.voucher?.amount ?? 0);
    if (!Number.isFinite(vPct) || !Number.isFinite(vAmt) || vPct < 0 || vPct > 100 || vAmt < 0) {
      return { ok: false, error: "The voucher discount is not valid." };
    }
    // Discount, typed price, free goods and the voucher, checked together
    // against the price list on the server: what the customer finally pays.
    const problem = await priceProblem(user, co, withVoucher(lines, { pct: vPct, amount: vAmt }), sale.partnerId,
      (ids) => priceFacts(co, ids, sale.partnerId, sale.locationId));
    // Refused offline too: "sold offline" is the POS's own word, so a low price
    // is kept on the manager's list rather than posted, and a manager (whose
    // discount has no ceiling) posts it from there.
    if (problem) return { ok: false, error: tr(problem.key, problem.values) };

    const points = Number(sale.points ?? 0);
    if (!Number.isFinite(points) || points < 0) return { ok: false, error: "The points paid are not valid." };
    const cards = Array.isArray(sale.giftCards) ? sale.giftCards.slice(0, 5) : [];
    for (const g of cards) {
      if (typeof g?.code !== "string" || !/^[A-Za-z0-9-]{4,24}$/.test(g.code.trim()) || !Number.isFinite(Number(g.amount)) || Number(g.amount) <= 0) {
        return { ok: false, error: "A gift card on this sale is not valid." };
      }
    }

    // Sold offline: sent by the cashier who rang it up, so it is posted under
    // their name; dated at most a week back and never before the branch's
    // last shift close, so no closed cash-up takes a sale it did not count.
    let offline: { soldOn: string; no: string; tierKnown: boolean } | null = null;
    if (sale.offline) {
      const at = new Date(String(sale.offline.soldAt));
      const no = String(sale.offline.no ?? "");
      if (Number.isNaN(at.getTime()) || !/^T[A-Z0-9]{4}-\d{5,7}$/.test(no)) return { ok: false, error: "The offline sale is not valid." };
      if (!review && sale.offline.cashierId !== user.id) return { ok: false, error: tr("offline.otherCashier", { no }), wait: true };
      const iso = at.toISOString();
      const [d] = await sql`
        select to_char(${iso}::timestamptz::date, 'YYYY-MM-DD') as day, to_char(fn_shop_today(), 'YYYY-MM-DD') as today,
               ${iso}::timestamptz::date between fn_shop_today() - 7 and fn_shop_today() and ${iso}::timestamptz <= now() + interval '5 minutes' as recent,
               ${iso}::timestamptz > coalesce((select max(closed_at) from till_shift
                                                where company_id = ${co} and fn_location_branch(location_id) = fn_location_branch(${sale.locationId}::uuid)),
                                               '-infinity') as shift_open,
               coalesce((select status = 'OPEN' from fiscal_period
                          where company_id = ${co} and ${iso}::timestamptz::date between start_date and end_date), false) as period_open`;
      if (!review) {
        if (!d.recent) return { ok: false, error: tr("offline.tooOld", { no }) };
        if (!d.shift_open) return { ok: false, error: tr("offline.shiftClosed", { no }) };
        if (!d.period_open) return { ok: false, error: tr("offline.periodClosed", { no }) };
      }
      if (points > 0 || cards.length > 0) return { ok: false, error: tr("offline.noPerks") };
      // From the list: on the day it was sold, or today when that day can no longer take it.
      const fits = d.recent && d.shift_open && d.period_open;
      offline = { soldOn: (fits ? d.day : d.today) as string, no, tierKnown: sale.offline.tierKnown === true };
    }

    const result = await postTillSale({
      companyId: co, userId: review ? (review.cashierId ?? user.id) : user.id, locationId: sale.locationId,
      partnerId: sale.partnerId, salesmanId: sale.salesmanId,
      priceIncludesTax: sale.priceIncludesTax, memo: sale.memo,
      lines, payments: sale.payments, attempt: sale.attempt,
      points, giftCards: cards.map((g) => ({ code: g.code.trim(), amount: Number(g.amount) })),
      voucherDiscountAmount: vAmt > 0 ? vAmt : null, voucherDiscountPct: vAmt > 0 ? null : (vPct || null),
      offline,
      // Posted offline: on the list when short or sold out of reserved goods, in
      // the same transaction, so such a sale never posts without its flag.
      afterPost: sale.offline && offline && !review ? (tx, r) => noteOfflineSale(co, {
        attempt: sale.attempt, no: offline!.no, locationId: sale.locationId, cashierId: user.id,
        soldAt: new Date(String(sale.offline!.soldAt)).toISOString(), sale, documentId: r.id, flags: r.flags }, tx) : undefined,
    }, tr);

    revalidatePath("/pos");
    revalidatePath("/");
    return { ok: true, id: result.id, docNo: result.docNo, flags: result.flags ?? [] };
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

// The list of offline sales to check (0279): managers and owners, the people
// who may correct a posted sale. Each acts only on their own branches.
function backToList(message: string): never {
  redirect(`/sales/offline-sales?toast=${encodeURIComponent(message)}`);
}

async function openKept(fd: FormData) {
  const user = await requirePermission("documents.void");
  const id = String(fd.get("id") ?? "");
  const [row] = isUuid(id) ? await sql`
    select id, location_id, cashier_id, sale, document_id from till_offline_sale
     where id = ${id} and company_id = ${user.companyId} and handled_at is null` : [];
  if (!row) backToList("Already handled.");
  await assertMyBranch(row.location_id as string);
  return { user, row };
}

/** Posts a refused offline sale from the list, in the cashier's name. */
export async function offlineSalePostAction(fd: FormData) {
  const { user, row } = await openKept(fd);
  if (row.document_id) backToList("Already posted.");
  const tr = await serverT("pos");
  const r = await asActor(user.id, () => postSale(user, tr, row.sale as PosSale, { cashierId: row.cashier_id as string | null }));
  if (!r.ok) {
    await sql`update till_offline_sale set problem = ${r.error} where id = ${row.id}`;
    backToList(r.error);
  }
  const done = r as Posted;
  await sql`
    update till_offline_sale
       set document_id = ${done.id}, problem = null, flags = ${done.flags},
           handled_at = now(), handled_by_id = ${user.id}, handled_note = ${`Posted from the list as ${done.docNo}`}
     where id = ${row.id}`;
  revalidatePath("/sales/offline-sales");
  backToList(`Posted as ${done.docNo}`);
}

/** Marks an offline sale as looked at, with what was done about it. */
export async function offlineSaleDoneAction(fd: FormData) {
  const { user, row } = await openKept(fd);
  const note = cleanStr(String(fd.get("note") ?? ""), "note").slice(0, 300) || null;
  // A refused sale is money taken and not in the books: say what became of it.
  if (!row.document_id && !note) backToList("Say what was done with this sale.");
  await sql`update till_offline_sale set handled_at = now(), handled_by_id = ${user.id}, handled_note = ${note} where id = ${row.id}`;
  revalidatePath("/sales/offline-sales");
  backToList("Marked as checked");
}

/** Consigned units on the till's shelf, per item, and whose go first (0262). */
export async function tillConsigned(locationId: string): Promise<Record<string, ConsignedHere[]>> {
  const user = await requirePermission("pos.sell");
  if (!isUuid(locationId)) return {};
  await assertMyBranch(locationId);
  return consignedAt(user.companyId, locationId);
}

/**
 * A customer picked at the till (0271): their tier and what it gives, their
 * points, how far they are from the next tier, and the prices of their price
 * level at this branch (their own level, else their tier's) so the lines can be repriced.
 */
export async function posCustomerAction(partnerId: string, locationId: string) {
  const user = await requirePermission("pos.sell");
  if (!isUuid(partnerId) || !isUuid(locationId)) return null;
  await assertMyBranch(locationId);
  const co = user.companyId;
  const tier = await tierOf(sql, co, partnerId);
  const [bp] = await sql`
    select bp.member_card_id, coalesce(bp.price_level_id, t.price_level_id) as level
      from business_partner bp left join member_tier t on t.id = ${tier?.id ?? null}::uuid
     where bp.id = ${partnerId} and bp.company_id = ${co}`;
  if (!bp) return null;
  const prices = bp.level ? Object.fromEntries((await sql`
    with c as (select fn_price_chain(${co}, ${locationId}::uuid, ${bp.level}::uuid) as chain),
    cur as (
      select distinct on (ip.item_id, ip.price_level_id) ip.item_id, ip.price_level_id, ip.price
        from item_price ip join item i on i.id = ip.item_id and i.base_uom_id = ip.uom_id cross join c
       where ip.company_id = ${co} and ip.price_level_id = any(c.chain) and ip.valid_from <= fn_shop_today()
       order by ip.item_id, ip.price_level_id, ip.valid_from desc)
    select distinct on (cur.item_id) cur.item_id, cur.price::float as price
      from cur cross join c where cur.price is not null
     order by cur.item_id, array_position(c.chain, cur.price_level_id)`).map((r) => [r.item_id as string, r.price as number])) : {};
  if (!tier) return { tier: null, card: bp.member_card_id as string | null, prices, points: 0, pointValue: 1, spent: 0, next: null };
  const [{ spent = 0 } = {}] = (await sql`select spent from (${SPEND_12M(co)}) s where s.partner_id = ${partnerId}`) as unknown as { spent: number }[];
  const [next] = await sql`
    select name, min_spend::float as at from member_tier
     where company_id = ${co} and is_active
       and min_spend > greatest(${spent}::numeric, (select min_spend from member_tier where id = ${tier.id})) order by min_spend limit 1`;
  const setting = await loyaltySetting(co);
  return {
    tier: { id: tier.id, name: tier.name, rank: tier.rank, discountPct: tier.discountPct, pointsPer1000: tier.pointsPer1000 },
    card: bp.member_card_id as string, prices, points: await pointsHeld(sql, co, partnerId), pointValue: setting.pointValue,
    spent, next: next ? { name: next.name as string, at: next.at as number } : null,
  };
}

/** A gift card's balance, for the till before it is used (0271). */
export async function posGiftCardAction(code: string) {
  const user = await requirePermission("pos.sell");
  if (typeof code !== "string" || !/^[A-Za-z0-9-]{4,24}$/.test(code.trim())) return null;
  const [c] = await giftCards(sql, user.companyId, code);
  return c ? { code: c.code, balance: c.balance, status: c.status, expires: c.expires_on } : null;
}
