import { randomInt } from "node:crypto";
import type { Sql, TransactionSql } from "postgres";
import { sql } from "./db";
import { postCashVoucher, postBankVoucher, postJournalVoucher } from "./posting";
import { channelsAt } from "./payment-channels";

/**
 * Gift cards (0271). Selling one is not a sale: the money is owed to whoever
 * holds the card (2260) until it is spent, which is a payment at the till
 * like KBZPay. A balance left when the card expires is income (4210). The
 * balance is always worked out from the documents, never stored.
 *
 * Codes are random, not counted: a card is spent by its number alone, so the
 * next number must not be guessable from the last.
 */

export type GiftCardRow = {
  id: string; code: string; value: number; spent: number; balance: number;
  sold_on: string; expires_on: string; buyer: string | null; location: string | null;
  status: "ACTIVE" | "USED" | "EXPIRED" | "VOID"; expired_amount: number;
};

/** Every card, or one by its code, with what has been spent from it. */
export async function giftCards(db: Sql | TransactionSql, co: string, code?: string): Promise<GiftCardRow[]> {
  const rows = await db`
    select g.id, g.code, g.value::float as value,
           to_char(g.sold_on, 'YYYY-MM-DD') as sold_on, to_char(g.expires_on, 'YYYY-MM-DD') as expires_on,
           coalesce(bp.name, g.buyer_name) as buyer, l.name as location,
           coalesce((select sum(r.gross_total) from document r
                      where r.gift_card_id = g.id and r.doc_type = 'CUSTOMER_RECEIPT' and r.status = 'POSTED' and r.reverses_document_id is null), 0)::float as spent,
           coalesce((select x.gross_total from document x where x.id = g.expiry_doc_id and x.status = 'POSTED'), 0)::float as expired_amount,
           (select s.status from document s where s.id = g.sale_doc_id) as sale_status,
           g.expires_on < fn_shop_today() as past
      from gift_card g
      left join business_partner bp on bp.id = g.buyer_partner_id
      left join location l on l.id = g.location_id
     where g.company_id = ${co} ${code ? db`and upper(g.code) = upper(${code.trim()})` : db``}
     order by g.sold_on desc, g.code desc`;
  return rows.map((r) => {
    const balance = Math.max(0, Math.round((r.value - r.spent - r.expired_amount) * 100) / 100);
    const status = r.sale_status !== "POSTED" ? "VOID" : r.expired_amount > 0 || (r.past && balance > 0) ? "EXPIRED" : balance <= 0 ? "USED" : "ACTIVE";
    return { id: r.id, code: r.code, value: r.value, spent: r.spent, balance: status === "ACTIVE" ? balance : status === "EXPIRED" ? 0 : balance,
             sold_on: r.sold_on, expires_on: r.expires_on, buyer: r.buyer, location: r.location, status, expired_amount: r.expired_amount };
  });
}

const newCode = () => `GC-${randomInt(0, 1e8).toString().padStart(8, "0")}`;

/** Sell a card: the money into the channel's account, owed on 2260. */
export async function sellGiftCard(p: {
  companyId: string; userId: string | null; locationId: string; value: number;
  channelId: string; reference: string | null; months: number;
  buyerPartnerId: string | null; buyerName: string | null;
}): Promise<{ code: string; id: string }> {
  if (!(p.value > 0) || p.value > 100_000_000) throw new Error("Enter the card's value.");
  if (!(p.months >= 1 && p.months <= 60)) throw new Error("A card lasts between 1 and 60 months.");
  const ch = (await channelsAt(p.companyId, p.locationId)).find((c) => c.id === p.channelId);
  if (!ch?.accountId) throw new Error("Choose how the card was paid for.");
  if (ch.requiresReference && !p.reference) throw new Error(`${ch.name} needs its transaction number.`);
  return sql.begin(async (tx) => {
    const [a] = await tx`select is_bank_account, to_char(fn_shop_today(), 'YYYY-MM-DD') as today,
                                to_char(fn_shop_today() + make_interval(months => ${p.months}::int), 'YYYY-MM-DD') as until
                           from account where id = ${ch.accountId}`;
    let code = newCode();
    for (let i = 0; i < 5 && (await tx`select 1 from gift_card where company_id = ${p.companyId} and code = ${code}`).length; i++) code = newCode();
    const owed = (await tx`select fn_system_account(${p.companyId}, 'GIFT_CARDS_OUTSTANDING') as a`)[0].a as string;
    const post = a.is_bank_account ? postBankVoucher : postCashVoucher;
    const v = await post({
      companyId: p.companyId, docDate: a.today, locationId: p.locationId, partnerId: p.buyerPartnerId,
      memo: `Gift card ${code} sold`, reference: p.reference ?? code,
      lines: [{ accountId: ch.accountId!, amount: p.value }, { accountId: owed, amount: -p.value, partnerId: p.buyerPartnerId }],
    }, tx);
    const [g] = await tx`
      insert into gift_card (company_id, code, value, sold_on, expires_on, location_id, buyer_partner_id, buyer_name, sale_doc_id, sold_by_id)
      values (${p.companyId}, ${code}, ${p.value}, ${a.today}::date, ${a.until}::date, ${p.locationId},
              ${p.buyerPartnerId}, ${p.buyerName?.trim() || null}, ${v.id}, ${p.userId})
      returning id`;
    await tx`update document set gift_card_id = ${g.id} where id = ${v.id}`;
    return { code, id: g.id as string };
  });
}

/**
 * A card being spent at the till, locked for the rest of the sale's
 * transaction so two tills cannot spend the same balance. Throws in words.
 */
export async function lockCardFor(tx: TransactionSql, co: string, code: string, amount: number) {
  const [g] = await tx`select id from gift_card where company_id = ${co} and upper(code) = upper(${code.trim()}) for update`;
  if (!g) throw new Error(`No gift card ${code}.`);
  const [card] = await giftCards(tx, co, code);
  if (card.status === "VOID") throw new Error(`Gift card ${card.code} was cancelled.`);
  if (card.status === "EXPIRED") throw new Error(`Gift card ${card.code} expired on ${card.expires_on}.`);
  if (amount > card.balance + 0.005) throw new Error(`Gift card ${card.code} has ${card.balance.toLocaleString("en-US")} left.`);
  return card;
}

/** Balances on cards past their date move to income, once each (Dr 2260, Cr 4210). Never throws into a page. */
export async function expireGiftCards(co: string): Promise<number> {
  try {
    const due = (await giftCards(sql, co)).filter((c) => c.status === "EXPIRED" && c.expired_amount === 0 && c.value - c.spent > 0.005);
    for (const c of due) {
      await sql.begin(async (tx) => {
        const [g] = await tx`select expiry_doc_id, location_id from gift_card where id = ${c.id} for update`;
        if (g.expiry_doc_id) return;
        const left = Math.round((c.value - c.spent) * 100) / 100;
        const [d] = await tx`select to_char(fn_shop_today(), 'YYYY-MM-DD') as today`;
        const v = await postJournalVoucher({
          companyId: co, docDate: d.today, locationId: g.location_id,
          memo: `Gift card ${c.code} expired unspent`, reference: c.code,
          lines: [
            { accountId: (await tx`select fn_system_account(${co}, 'GIFT_CARDS_OUTSTANDING') as a`)[0].a, amount: left },
            { accountId: (await tx`select fn_system_account(${co}, 'GIFT_CARD_BREAKAGE') as a`)[0].a, amount: -left },
          ],
        }, tx);
        await tx`update gift_card set expiry_doc_id = ${v.id} where id = ${c.id}`;
      });
    }
    return due.length;
  } catch (e) {
    console.error("gift card expiry failed", e);
    return 0;
  }
}
