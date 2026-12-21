/**
 * Hundi agents (0282): kyat handed to an agent who pays the shop's suppliers.
 *
 * Nothing is kept about an agent beyond the documents. What it holds is the
 * balance of Hundi Advance under its name; what the shop owes it, Hundi
 * Payable. Handing money over clears what is owed first. An agent paying a
 * supplier is an ordinary supplier payment "paid by" the agent (postSettlement
 * takes it out of what the agent holds, the rest owed to it).
 */

import type { TransactionSql } from "postgres";
import { sql } from "./db";
import { hundiAccounts, hundiBalances, hundiSplit, inTransaction, postBankVoucher, postCashVoucher, round4, type VoucherLine } from "./posting";

export type HundiAgent = {
  id: string; code: string; name: string; phone: string | null;
  /** Kyat it holds for the shop (Hundi Advance). */
  held: number;
  /** Kyat the shop owes it (Hundi Payable). */
  owed: number;
  lastMoved: string | null;
};

/** Lines on branches the viewer may see: `seen` from seenLocations(), null for every branch. */
const onBranches = (seen: string[] | null) => (seen ? sql`and jl.location_id = any(${seen}::uuid[])` : sql``);

/** Every active agent, and any inactive one still holding or owed money, on the branches in `seen`. */
export async function hundiAgents(companyId: string, seen: string[] | null): Promise<HundiAgent[]> {
  const acc = await hundiAccounts(sql, companyId);
  const ids = [acc.advance, acc.payable].filter(Boolean) as string[];
  const rows = await sql`
    with b as (
      select jl.partner_id,
             coalesce(sum(jl.base_amount) filter (where jl.account_id = ${acc.advance}), 0) as held,
             -coalesce(sum(jl.base_amount) filter (where jl.account_id = ${acc.payable}), 0) as owed,
             max(je.entry_date) as last_moved
        from journal_line jl join journal_entry je on je.id = jl.journal_entry_id
       where jl.company_id = ${companyId} and jl.account_id = any(${ids}::uuid[]) ${onBranches(seen)}
       group by jl.partner_id)
    select bp.id, bp.code, bp.name, bp.phone, coalesce(b.held, 0)::float as held, coalesce(b.owed, 0)::float as owed,
           b.last_moved::text as "lastMoved"
      from business_partner bp left join b on b.partner_id = bp.id
     where bp.company_id = ${companyId} and bp.is_hundi
       and (bp.is_active or abs(coalesce(b.held, 0)) > 0.005 or abs(coalesce(b.owed, 0)) > 0.005)
     order by coalesce(b.held, 0) + coalesce(b.owed, 0) desc, bp.name`;
  return rows as unknown as HundiAgent[];
}

/** A kyat cash or bank account, and which voucher moves it. */
export async function kyatTill(tx: TransactionSql, companyId: string, accountId: string) {
  const [a] = await tx`select is_bank_account from account
    where id = ${accountId} and company_id = ${companyId} and is_cash_account and is_postable and currency is null`;
  if (!a) throw new Error("Choose a kyat cash or bank account");
  return a.is_bank_account ? postBankVoucher : postCashVoucher;
}

/**
 * Kyat handed to an agent. `fee` is the part of it that is the agent's
 * commission (Bank Charges); the rest clears what the shop owed the agent,
 * then is held by it.
 */
export async function giveToHundi(input: {
  companyId: string; agentId: string; fromAccountId: string; amount: number; fee?: number;
  docDate: string; locationId?: string | null; memo?: string | null; reference?: string | null;
}, outer?: TransactionSql) {
  const amount = round4(input.amount), fee = round4(input.fee ?? 0);
  if (!(amount > 0)) throw new Error("Enter the amount handed over");
  if (fee < 0 || fee >= amount) throw new Error("The fee must be less than the amount handed over");
  return inTransaction(outer, async (tx) => {
    const post = await kyatTill(tx, input.companyId, input.fromAccountId);
    const agent = await hundiBalances(tx, input.companyId, input.agentId, true);
    const split = hundiSplit(agent, round4(amount - fee), true);
    const lines: VoucherLine[] = [
      { accountId: input.fromAccountId, amount: -amount },
      ...(split.payable > 0 ? [{ accountId: agent.payable, amount: split.payable, partnerId: input.agentId }] : []),
      ...(split.advance > 0 ? [{ accountId: agent.advance, amount: split.advance, partnerId: input.agentId }] : []),
    ];
    if (fee > 0) {
      const [b] = await tx`select fn_system_account(${input.companyId}, 'BANK_CHARGES') as a`;
      if (!b?.a) throw new Error("No account is set for bank charges. Set it under Settings.");
      lines.push({ accountId: b.a as string, amount: fee, memo: "Hundi fee" });
    }
    return post({
      companyId: input.companyId, docDate: input.docDate, locationId: input.locationId ?? null,
      partnerId: input.agentId, reference: input.reference ?? null,
      memo: input.memo || `Handed to hundi agent ${agent.name}`, lines,
    }, tx);
  });
}

/** Kyat an agent gave back: no more than it holds. */
export async function hundiReturned(input: {
  companyId: string; agentId: string; toAccountId: string; amount: number;
  docDate: string; locationId?: string | null; memo?: string | null; reference?: string | null;
}, outer?: TransactionSql) {
  const amount = round4(input.amount);
  if (!(amount > 0)) throw new Error("Enter the amount that came back");
  return inTransaction(outer, async (tx) => {
    const post = await kyatTill(tx, input.companyId, input.toAccountId);
    const agent = await hundiBalances(tx, input.companyId, input.agentId, true);
    const holds = round4(Math.max(0, agent.held) + Math.max(0, -agent.owed));
    if (amount > holds + 0.005) {
      throw new Error(`${agent.name} holds only ${holds.toLocaleString("en-US")} K for the shop`);
    }
    const split = hundiSplit(agent, amount, false);
    return post({
      companyId: input.companyId, docDate: input.docDate, locationId: input.locationId ?? null,
      partnerId: input.agentId, reference: input.reference ?? null,
      memo: input.memo || `Returned by hundi agent ${agent.name}`,
      lines: [{ accountId: input.toAccountId, amount },
              ...(split.advance > 0 ? [{ accountId: agent.advance, amount: -split.advance, partnerId: input.agentId }] : []),
              ...(split.payable > 0 ? [{ accountId: agent.payable, amount: -split.payable, partnerId: input.agentId }] : [])],
    }, tx);
  });
}

export type HundiMovement = {
  id: string; docId: string | null; docNo: string | null; docType: string | null; status: string | null;
  reversal: boolean; date: string; supplier: string | null; reference: string | null; memo: string | null;
  /** + towards the agent (handed over), − away from it (paid a supplier, money back). */
  amount: number;
};

/** One agent's movements on Hundi Advance and Hundi Payable, oldest first, one row per entry. */
export async function hundiMovements(companyId: string, agentId: string, seen: string[] | null): Promise<HundiMovement[]> {
  const acc = await hundiAccounts(sql, companyId);
  const ids = [acc.advance, acc.payable].filter(Boolean) as string[];
  const rows = await sql`
    select je.id, d.id as "docId", d.doc_no as "docNo", d.doc_type as "docType", d.status,
           d.reverses_document_id is not null as reversal, je.entry_date::text as date,
           sp.name as supplier, d.reference, coalesce(d.memo, je.memo) as memo,
           sum(jl.base_amount)::float as amount
      from journal_line jl
      join journal_entry je on je.id = jl.journal_entry_id
      left join document d on d.journal_entry_id = je.id
      left join business_partner sp on sp.id = d.partner_id and sp.id <> ${agentId}
     where jl.company_id = ${companyId} and jl.partner_id = ${agentId} and jl.account_id = any(${ids}::uuid[]) ${onBranches(seen)}
     group by je.id, d.id, sp.name
     order by je.entry_date, je.created_at, je.id`;
  return rows as unknown as HundiMovement[];
}
