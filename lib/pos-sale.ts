import { sql } from "./db";
import { postOnce } from "./idempotency";
import { postRetailSale, postCustomerReceipt, type InvoiceLine } from "./posting";
import { resolveTenders, stampReceipt, type Tender, type TenderIn } from "./payment-channels";
import { tierOf } from "./offers";
import { earnPoints, pointsHeld } from "./members";
import { lockCardFor } from "./gift-cards";
import { reservedProblem } from "./reserved-guard";

/**
 * Posting a counter sale, once the till's action has checked who is asking
 * (lib/pos-actions.ts). Kept out of the "use server" module so it is not an
 * endpoint of its own, and so the test suites run the same code the till does.
 */

type Tr = (key: string, values?: Record<string, string | number>) => string;

export type TillSale = {
  companyId: string; userId: string | null;
  locationId: string; partnerId: string | null; salesmanId: string | null;
  priceIncludesTax: boolean; memo: string | null;
  lines: InvoiceLine[];
  /** The voucher discount on the whole sale, as a rate or an amount. */
  voucherDiscountPct?: number | null;
  voucherDiscountAmount?: number | null;
  payments: TenderIn[];
  /** Paid with the member's points, in money (0271). */
  points?: number | null;
  /** Paid with gift cards, by card number (0271). */
  giftCards?: { code: string; amount: number }[];
  attempt: string;
  /** Rung up without internet and sent later: posted on the day it was sold,
   *  at the price on the receipt, numbered on the receipt by the till. */
  offline?: { soldOn: string; no: string; tierKnown: boolean } | null;
  /** Runs in the posting's own transaction: what must stand or fall with the sale. */
  afterPost?: (tx: typeof sql, posted: { id: string; flags: string[] }) => Promise<void>;
};

/** The shop's walk-in customer, made the first time it is needed. */
export async function walkIn(companyId: string): Promise<string> {
  const [found] = await sql`
    select id from business_partner where company_id = ${companyId} and code = 'WALKIN'`;
  if (found) return found.id as string;
  const [made] = await sql`
    insert into business_partner (company_id, code, name, is_customer, payment_terms_days)
    values (${companyId}, 'WALKIN', 'Walk-in customer', true, 0)
    on conflict do nothing returning id`;
  return (made?.id as string) ?? walkIn(companyId);
}

/** The posting key a till attempt is held under. */
export const tillAttemptKey = (attempt: string | null | undefined) =>
  attempt ? `POS:${String(attempt).slice(0, 96)}` : null;

/**
 * The payments after a sale's first — card after cash — each its own receipt,
 * owned by the sale so voiding it undoes them. POS and sales invoice alike.
 */
export async function postMoreTenders(tx: typeof sql, sale: {
  companyId: string; partnerId: string; locationId: string; docDate: string; id: string; docNo: string; userId: string | null;
}, tenders: Tender[]) {
  for (const p of tenders) {
    const r = await postCustomerReceipt({
      companyId: sale.companyId, partnerId: sale.partnerId, docDate: sale.docDate, cashAccountId: p.channel.accountId as string,
      locationId: sale.locationId,
      allocations: [{ invoiceId: sale.id, amount: p.amount }],
      memo: `Payment against ${sale.docNo}`,
    }, tx as never);
    await tx`update document set lifecycle_owner_id = ${sale.id} where id = ${(r as { id: string }).id}`;
    await stampReceipt(tx as never, (r as { id: string }).id, p.channel.id, p.reference, sale.userId);
  }
}

export async function postTillSale(sale: TillSale, tr: Tr): Promise<{ id: string; docNo: string; flags?: string[] }> {
  const co = sale.companyId;
  // Each tender's channel, resolved to the account it pays into at this
  // branch, with its reference checked. The ceiling (nothing tendered past
  // the total) is checked again once the sale has posted and its total is known.
  const resolved = await resolveTenders(co, sale.locationId, sale.payments.filter((p) => Number(p.amount) > 0), null);
  if (!resolved.ok) throw new Error(tr(`tender.${resolved.problem.key}`, resolved.problem.values));
  const payments = resolved.tenders;

  const walkInId = await walkIn(co);
  const partnerId = sale.partnerId || walkInId;
  if (sale.partnerId && !sale.offline) {
    const [p] = await sql`select name from business_partner where id = ${sale.partnerId} and company_id = ${co} and at_cost`;
    if (p) throw new Error(`${p.name} buys at purchase price, which the POS cannot do. Make a sales invoice for them instead.`);
  }
  // The day the sale was made: today, or the day an offline sale was rung up.
  const today = sale.offline?.soldOn ?? (await sql`select to_char(fn_shop_today(), 'YYYY-MM-DD') as d`)[0].d as string;
  const off = sale.offline ?? null;

  // The same attempt twice is the same sale. Looking for it first was not
  // enough: requests sent together all looked before any had posted, and
  // six copies of one sale sent at once posted six sales (found by testing
  // retries over HTTP). postOnce claims the attempt in the transaction that
  // posts it, so a second request waits for the first and is handed its sale.
  const attemptKey = tillAttemptKey(sale.attempt);
  const pointsPaid = Math.max(0, Math.round((sale.points ?? 0) * 100) / 100);
  const cards = (sale.giftCards ?? []).filter((g) => g.code?.trim() && g.amount > 0);
  // Points and gift cards are paid as their own receipts against the sale,
  // so the sale itself then takes no money and every tender follows it.
  const special = pointsPaid > 0 || cards.length > 0;
  return postOnce(co, attemptKey, async (tx) => {
    // Held for an order or an invoice waiting to go out: not the POS's to sell.
    // Sold offline they have left already, so the sale stands and is flagged.
    const held = await reservedProblem(tx as never, co, sale.locationId, sale.lines, { pos: true });
    if (held && !off) throw new Error(held);
    // Sold offline, the goods are already gone: a line the books are short of
    // posts anyway and says so on the sale, for a manager to look at. Only when
    // one is short, so a sale that was in stock is not marked.
    const short = off ? (await tx`
      select 1 from jsonb_to_recordset(${tx.json(sale.lines.filter((l) => !l.consignorId).map((l) => ({ item_id: l.itemId, qty: l.qty, uom_id: l.uomId ?? null })) as never)})
             as l(item_id uuid, qty numeric, uom_id uuid)
        join item i on i.id = l.item_id and i.is_stocked
        left join v_item_pack p on p.item_id = l.item_id and p.uom_id = l.uom_id
       group by l.item_id
      having sum(l.qty * coalesce(p.factor, 1)) > fn_qty_on_hand(${co}, l.item_id, ${sale.locationId})`).length > 0 : false;
    const first = special ? undefined : payments[0];
    const rest = special ? payments : payments.slice(1);
    const posted = await postRetailSale({
      companyId: co, partnerId, locationId: sale.locationId,
      docDate: today, dueDate: today,
      paymentType: rest.length === 0 && first ? "CASH" : "CREDIT",
      // The offers in force and the member's tier discount, worked out by the engine (0271).
      retailPerks: true,
      memberTierUnknown: off ? !off.tierKnown : undefined,
      ...(short ? { allowNegativeStock: true, negativeStockReason: `Sold offline at the POS, receipt ${off!.no}` } : {}),
      salesmanId: sale.salesmanId || null,
      priceIncludesTax: sale.priceIncludesTax,
      memo: off ? [sale.memo, `POS receipt ${off.no}, sold offline`].filter(Boolean).join(" · ") : sale.memo,
      reference: "POS:" + sale.attempt,
      lines: sale.lines,
      voucherDiscountPct: sale.voucherDiscountPct ?? null,
      voucherDiscountAmount: sale.voucherDiscountAmount ?? null,
      cashIn: first ? first.amount : 0,
      cashAccountId: first?.channel.accountId ?? null,
    }, tx as never);

    const paidCents = payments.reduce((s, p) => s + Math.round(p.amount * 100), 0)
      + Math.round(pointsPaid * 100) + cards.reduce((s, g) => s + Math.round(g.amount * 100), 0);
    const [doc] = await tx`select gross_total::float as total from document where id = ${posted.id}`;
    if (paidCents > Math.round(doc.total * 100)) throw new Error(tr("tender.overpaid"));

    if (first) {
      // The receipt the engine wrote for the first tender.
      const [r] = await tx`
        select id from document
         where source_document_id = ${posted.id} and doc_type = 'CUSTOMER_RECEIPT'`;
      await stampReceipt(tx as never, r.id, first.channel.id, first.reference, sale.userId);
    }

    await postMoreTenders(tx as never, {
      companyId: co, partnerId, locationId: sale.locationId, docDate: today,
      id: posted.id as string, docNo: posted.docNo as string, userId: sale.userId,
    }, rest);

    if (pointsPaid > 0) {
      if (partnerId === walkInId || !(await tierOf(tx as never, co, partnerId))) throw new Error(tr("pointsNeedMember"));
      await tx`select id from business_partner where id = ${partnerId} for update`;
      const held = await pointsHeld(tx as never, co, partnerId);
      if (pointsPaid > held + 0.005) throw new Error(tr("pointsShort", { held: held.toLocaleString("en-US") }));
      const r = await postCustomerReceipt({
        companyId: co, partnerId, docDate: today, locationId: sale.locationId,
        cashAccountId: (await tx`select fn_system_account(${co}, 'LOYALTY_POINTS_OUTSTANDING') as a`)[0].a as string,
        cashPartnerId: partnerId,
        allocations: [{ invoiceId: posted.id, amount: pointsPaid }],
        memo: `Paid with points on ${posted.docNo}`,
      }, tx as never);
      await tx`update document set lifecycle_owner_id = ${posted.id}, created_by_id = ${sale.userId}, posted_by_id = ${sale.userId}
                where id = ${(r as { id: string }).id}`;
    }
    for (const g of cards) {
      const card = await lockCardFor(tx as never, co, g.code, g.amount);
      const r = await postCustomerReceipt({
        companyId: co, partnerId, docDate: today, locationId: sale.locationId,
        cashAccountId: (await tx`select fn_system_account(${co}, 'GIFT_CARDS_OUTSTANDING') as a`)[0].a as string,
        allocations: [{ invoiceId: posted.id, amount: g.amount }],
        memo: `Paid with gift card ${card.code} on ${posted.docNo}`,
      }, tx as never);
      await tx`update document set lifecycle_owner_id = ${posted.id}, gift_card_id = ${card.id}, payment_reference = ${card.code},
                                   created_by_id = ${sale.userId}, posted_by_id = ${sale.userId}
                where id = ${(r as { id: string }).id}`;
    }

    const [open] = await tx`select outstanding from v_open_item where document_id = ${posted.id}`;
    if (partnerId === walkInId && Number(open?.outstanding ?? 0) > 0.0001) {
      throw new Error(tr("walkInFull"));
    }

    await tx`
      update document set created_by_id = ${sale.userId}, posted_by_id = ${sale.userId}
       where id = ${posted.id}`;
    // A member earns points on what they paid, less what they paid in points (0271).
    if (partnerId !== walkInId) {
      await earnPoints(tx as never, {
        companyId: co, partnerId, saleId: posted.id as string, docNo: posted.docNo as string, docDate: today,
        locationId: sale.locationId, base: doc.total - pointsPaid,
      });
    }
    const flags = [...(short ? ["short"] : []), ...(held ? ["reserved"] : [])];
    await sale.afterPost?.(tx as never, { id: posted.id as string, flags });
    return { id: posted.id as string, docNo: posted.docNo as string, flags };
  });
}

/**
 * An offline sale for a manager to look at (0279): posted with a flag
 * (short stock) or refused and kept whole, so the POS can forget it. A later
 * clean post of the same attempt clears it. Only the same cashier at the same
 * place can change a row: an attempt key sent by someone else touches nothing.
 */
export async function noteOfflineSale(co: string, p: {
  attempt: string; no: string; locationId: string; cashierId: string | null; soldAt: string;
  sale: { payments?: { amount: number }[] }; documentId?: string | null; problem?: string | null;
  flags?: string[];
}, db: typeof sql = sql) {
  const key = tillAttemptKey(p.attempt)!;
  if (p.documentId && !p.flags?.length) {
    await db`delete from till_offline_sale where company_id = ${co} and attempt = ${key} and handled_at is null
               and location_id = ${p.locationId} and cashier_id is not distinct from ${p.cashierId}`;
    return;
  }
  // Offline sales are paid in full, so what was paid is the sale's total.
  const total = (p.sale.payments ?? []).reduce((s, x) => s + (Number(x.amount) || 0), 0);
  await db`
    insert into till_offline_sale (company_id, attempt, till_no, location_id, cashier_id, sold_at, total, sale,
                                   document_id, problem, flags)
    values (${co}, ${key}, ${p.no}, ${p.locationId}, ${p.cashierId}, ${p.soldAt}, ${total}, ${db.json(p.sale as never)},
            ${p.documentId ?? null}, ${p.problem ?? null}, ${p.flags ?? []})
    on conflict (company_id, attempt) do update
       set document_id = excluded.document_id, problem = excluded.problem, flags = excluded.flags
     where till_offline_sale.handled_at is null and till_offline_sale.location_id = excluded.location_id
       and till_offline_sale.cashier_id is not distinct from excluded.cashier_id`;
}
