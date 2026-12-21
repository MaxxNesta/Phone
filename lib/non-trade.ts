/**
 * Other receivables and payables, per person (0290, owner 2026-12-21).
 *
 * Money owed either way outside buying and selling: a loan to someone, a
 * deposit, a bill a person paid for the shop. Nothing is kept about a person
 * beyond the documents: what they owe is the balance of Other Receivables
 * under their name, what the shop owes them, Other Payables. Money paid to
 * them clears what the shop owes first; money from them clears what they owe
 * first; the rest lands on the other side (hundiSplit, the hundi rule).
 *
 * Payable (Other) (OTHER_PAYABLE, couriers and landed costs) is not read or
 * written here, and cannot be chosen as the other side of a recorded amount.
 */

import type { TransactionSql } from "postgres";
import { sql } from "./db";
import { hundiSplit, inTransaction, nonTradeAccounts, postJournalVoucher, round4, type VoucherLine } from "./posting";
import { kyatTill } from "./hundi";

type Db = typeof sql | TransactionSql;

export type NonTradePerson = {
  id: string; code: string; name: string; phone: string | null;
  /** What they owe the shop (Other Receivables). */
  receivable: number;
  /** What the shop owes them (Other Payables). */
  payable: number;
  lastMoved: string | null;
};

const onBranches = (seen: string[] | null) => (seen ? sql`and jl.location_id = any(${seen}::uuid[])` : sql``);

async function accountsOrThrow(db: Db, companyId: string) {
  const acc = await nonTradeAccounts(db as never, companyId);
  if (!acc.receivable || !acc.payable) throw new Error("No accounts are set for Other Receivables and Other Payables. Set them under Settings > Accounts.");
  return acc as { receivable: string; payable: string };
}

/** Every active Non-trade person, and any inactive one still owing or owed, on the branches in `seen`. */
export async function nonTradePeople(companyId: string, seen: string[] | null): Promise<NonTradePerson[]> {
  const acc = await nonTradeAccounts(sql, companyId);
  const ids = [acc.receivable, acc.payable].filter(Boolean) as string[];
  const rows = await sql`
    with b as (
      select jl.partner_id,
             coalesce(sum(jl.base_amount) filter (where jl.account_id = ${acc.receivable}), 0) as receivable,
             -coalesce(sum(jl.base_amount) filter (where jl.account_id = ${acc.payable}), 0) as payable,
             max(je.entry_date) as last_moved
        from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
       where jl.company_id = ${companyId} and jl.account_id = any(${ids}::uuid[]) ${onBranches(seen)}
       group by jl.partner_id)
    select bp.id, bp.code, bp.name, bp.phone, coalesce(b.receivable, 0)::float as receivable, coalesce(b.payable, 0)::float as payable,
           b.last_moved::text as "lastMoved"
      from business_partner bp left join b on b.partner_id = bp.id
     where bp.company_id = ${companyId} and bp.is_non_trade
       and (bp.is_active or abs(coalesce(b.receivable, 0)) > 0.005 or abs(coalesce(b.payable, 0)) > 0.005)
     order by bp.name`;
  return rows as unknown as NonTradePerson[];
}

/** One person's two balances; in a transaction their row is locked first, so two postings wait for each other. */
async function balances(tx: TransactionSql, companyId: string, personId: string) {
  const [p] = await tx`select name from business_partner where id = ${personId} and company_id = ${companyId} and is_non_trade for update`;
  if (!p) throw new Error("That is not one of this shop's Non-trade partners");
  const acc = await accountsOrThrow(tx, companyId);
  const [b] = await tx`
    select coalesce(sum(base_amount) filter (where account_id = ${acc.receivable}), 0)::float as receivable,
           -coalesce(sum(base_amount) filter (where account_id = ${acc.payable}), 0)::float as payable
      from journal_line where company_id = ${companyId} and partner_id = ${personId} and account_id in (${acc.receivable}, ${acc.payable})`;
  return { name: p.name as string, owes: round4(b.receivable), owed: round4(b.payable), acc };
}

/**
 * The person's lines for an amount moving towards them (paid to them, or
 * now owed by them: debits) or from them (paid by them, or now owed to them:
 * credits), split the hundi way so both accounts keep their natural sign.
 */
function personLines(p: Awaited<ReturnType<typeof balances>>, amount: number, towards: boolean, personId: string): VoucherLine[] {
  const s = hundiSplit({ held: p.owes, owed: p.owed }, amount, towards);
  const sign = towards ? 1 : -1;
  return [
    ...(s.payable > 0 ? [{ accountId: p.acc.payable, amount: sign * s.payable, partnerId: personId }] : []),
    ...(s.advance > 0 ? [{ accountId: p.acc.receivable, amount: sign * s.advance, partnerId: personId }] : []),
  ];
}

type Common = { companyId: string; personId: string; amount: number; docDate: string; locationId?: string | null; memo?: string | null; reference?: string | null };

/** Money paid to the person: what the shop owed them first, then a new amount they owe (a loan, a deposit). */
export async function payNonTrade(input: Common & { fromAccountId: string }, outer?: TransactionSql) {
  const amount = round4(input.amount);
  if (!(amount > 0)) throw new Error("Enter the amount paid");
  return inTransaction(outer, async (tx) => {
    const post = await kyatTill(tx, input.companyId, input.fromAccountId);
    const p = await balances(tx, input.companyId, input.personId);
    return post({
      companyId: input.companyId, docDate: input.docDate, locationId: input.locationId ?? null,
      partnerId: input.personId, reference: input.reference ?? null, memo: input.memo || `Paid to ${p.name}`,
      lines: [{ accountId: input.fromAccountId, amount: -amount },
              ...personLines(p, amount, true, input.personId)],
    }, tx);
  });
}

/** Money received from the person: what they owed first, then a new amount the shop owes them (borrowed). */
export async function receiveNonTrade(input: Common & { toAccountId: string }, outer?: TransactionSql) {
  const amount = round4(input.amount);
  if (!(amount > 0)) throw new Error("Enter the amount received");
  return inTransaction(outer, async (tx) => {
    const post = await kyatTill(tx, input.companyId, input.toAccountId);
    const p = await balances(tx, input.companyId, input.personId);
    return post({
      companyId: input.companyId, docDate: input.docDate, locationId: input.locationId ?? null,
      partnerId: input.personId, reference: input.reference ?? null, memo: input.memo || `Received from ${p.name}`,
      lines: [{ accountId: input.toAccountId, amount },
              ...personLines(p, amount, false, input.personId)],
    }, tx);
  });
}

/**
 * Accounts that can be the other side of an amount recorded without money:
 * income, expense and ordinary balance-sheet accounts. Not cash or bank (use
 * pay or receive), not a customer or supplier control, not an account the
 * system keeps for its own flows (Payable (Other) for couriers, hundi, these
 * two, clearings).
 */
export async function recordableAccounts(companyId: string) {
  return sql`
    select a.id, a.code, a.name, a.account_type::text as type from account a
     where a.company_id = ${companyId} and a.is_active and a.is_postable and not a.is_cash_account
       and not coalesce(a.is_control, false) and a.subledger is null
       and not (a.account_type in ('ASSET', 'LIABILITY', 'EQUITY')
                and exists (select 1 from system_account s where s.company_id = a.company_id and s.account_id = a.id))
     order by a.code` as unknown as Promise<{ id: string; code: string; name: string; type: string }[]>;
}

/**
 * An amount owed with no money moving, as a journal voucher:
 * THEY_OWE  Dr the person (what the shop owed them first)   Cr `accountId` (an income, a recovery…)
 * WE_OWE    Dr `accountId` (an expense they paid for us…)   Cr the person (what they owed first)
 */
export async function recordNonTrade(input: Common & { direction: "THEY_OWE" | "WE_OWE"; accountId: string }, outer?: TransactionSql) {
  const amount = round4(input.amount);
  if (!(amount > 0)) throw new Error("Enter the amount");
  return inTransaction(outer, async (tx) => {
    const ok = (await recordableAccounts(input.companyId)).some((a) => a.id === input.accountId);
    if (!ok) throw new Error("Choose the account on the other side: an income, expense or ordinary account. Cash and bank go through Pay or Receive.");
    const p = await balances(tx, input.companyId, input.personId);
    const theyOwe = input.direction === "THEY_OWE";
    return postJournalVoucher({
      companyId: input.companyId, docDate: input.docDate, locationId: input.locationId ?? null,
      partnerId: input.personId, reference: input.reference ?? null,
      memo: input.memo || (theyOwe ? `Owed by ${p.name}` : `Owed to ${p.name}`),
      lines: [{ accountId: input.accountId, amount: theyOwe ? -amount : amount },
              ...personLines(p, amount, theyOwe, input.personId)],
    }, tx);
  });
}

export type NonTradeMovement = {
  id: string; docId: string | null; docNo: string | null; docType: string | null; status: string | null;
  reversal: boolean; date: string; reference: string | null; memo: string | null;
  /** + they owe more (or the shop owes less), − the other way. */
  amount: number;
};

/** One person's movements on the two accounts, oldest first, one row per entry. */
export async function nonTradeMovements(companyId: string, personId: string, seen: string[] | null): Promise<NonTradeMovement[]> {
  const acc = await nonTradeAccounts(sql, companyId);
  const ids = [acc.receivable, acc.payable].filter(Boolean) as string[];
  const rows = await sql`
    select je.id, d.id as "docId", d.doc_no as "docNo", d.doc_type as "docType", d.status,
           d.reverses_document_id is not null as reversal, je.entry_date::text as date,
           d.reference, coalesce(d.memo, je.memo) as memo, sum(jl.base_amount)::float as amount
      from journal_line jl
      join journal_entry je on je.id = jl.journal_entry_id
      left join document d on d.journal_entry_id = je.id
     where jl.company_id = ${companyId} and jl.partner_id = ${personId} and jl.account_id = any(${ids}::uuid[]) ${onBranches(seen)}
     group by je.id, d.id
     order by je.entry_date, je.created_at, je.id`;
  return rows as unknown as NonTradeMovement[];
}
