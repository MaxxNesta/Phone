import { sql } from "./db";
import { todayLocal } from "./format";

/**
 * What Finance → Transfer needs to change money (0249): every cash and bank
 * account with what it holds — kyat, or for foreign cash the foreign money
 * and the kyat it cost — today's rate for each foreign currency held, and the
 * supplier bills still open in a foreign currency, so the screen can say how
 * much to change and what paying them from the drawer will gain or lose.
 * Three queries, each one round trip.
 */
export type MoneyAccount = {
  id: string; code: string; name: string;
  /** null: kept in the company's own currency. */
  currency: string | null;
  isBank: boolean;
  /** Kyat on the account; for foreign cash, what its money cost. */
  kyat: number;
  /** Foreign money held, for an account kept in a currency. */
  fc: number;
};
export type OpenForeignBill = {
  id: string; docNo: string; supplier: string; date: string;
  currency: string; rate: number; fc: number; kyat: number;
};

export async function getExchangeData(companyId: string) {
  const [[co], accounts, bills] = await Promise.all([
    sql`select base_currency from company where id = ${companyId}`,
    // Balances in one grouped pass over the money accounts' lines.
    sql`
      select a.id, a.code, a.name, a.currency, a.is_bank_account as is_bank,
             coalesce(sum(jl.base_amount), 0)::float as kyat,
             coalesce(sum(jl.amount) filter (where jl.currency = a.currency), 0)::float as fc
        from account a
        left join journal_line jl on jl.account_id = a.id
       where a.company_id = ${companyId} and a.is_active and a.is_postable
         and (a.is_cash_account or a.is_bank_account)
       group by a.id
       order by a.code`,
    sql`
      select v.document_id as id, v.doc_no, v.partner_name as supplier, v.posting_date::text as date,
             v.currency, v.exchange_rate::float as rate, v.fc_outstanding::float as fc, v.outstanding::float as kyat
        from v_open_item v
       where v.company_id = ${companyId} and v.doc_type = 'PURCHASE_INVOICE'
         and v.currency <> (select base_currency from company where id = ${companyId})
         and v.outstanding > 0.005
       order by v.posting_date, v.doc_no`,
  ]);
  const base = co.base_currency as string;
  const money: MoneyAccount[] = (accounts as any[]).map((a) => ({
    id: a.id, code: a.code, name: a.name, currency: a.currency && a.currency !== base ? a.currency : null,
    isBank: Boolean(a.is_bank), kyat: Number(a.kyat), fc: Number(a.fc),
  }));
  const held = [...new Set(money.map((a) => a.currency).filter(Boolean))] as string[];
  const today = todayLocal();
  const rates: Record<string, number> = {};
  if (held.length) {
    const rows = await sql`
      select c as currency, fn_exchange_rate(${companyId}, c, ${base}, 'MARKET', ${today}::date)::float as rate
        from unnest(${held}::text[]) as c`;
    for (const r of rows as any[]) if (Number(r.rate) > 0) rates[r.currency] = Number(r.rate);
  }
  const openBills: OpenForeignBill[] = (bills as any[]).map((b) => ({
    id: b.id, docNo: b.doc_no, supplier: b.supplier, date: b.date, currency: String(b.currency).trim(),
    rate: Number(b.rate), fc: Number(b.fc), kyat: Number(b.kyat),
  }));
  return { base, money, rates, openBills };
}
