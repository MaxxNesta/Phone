/**
 * What couriers are owed: landed-cost charges posted with a payee and no bill
 * behind them, each a debt in Payable (Other) under that payee until a
 * courier payment settles it.
 *
 * The open amount is always worked out from the charge and the payments that
 * name it, never kept on the charge, so it cannot drift from either. A
 * payment whose voucher was voided keeps its settlement rows for the record
 * and stops counting.
 */

import { sql } from "./db";
import type { TransactionSql } from "postgres";
import { inTransaction, postCashVoucher, postBankVoucher, round4 } from "./posting";
import * as L from "./landed-cost";
import { perUnitShares } from "./pack-split";

/**
 * What the section is called: "Carriage inward" while that is the only cost
 * type in use, "Landed costs" once customs duty, insurance or another is on.
 */
export async function costSection(companyId: string): Promise<"Carriage inward" | "Landed costs"> {
  const [{ n }] = await sql`select count(*)::int as n from landed_cost_type where company_id = ${companyId} and is_active`;
  return n > 1 ? "Landed costs" : "Carriage inward";
}

export type CourierBalance = {
  partner_id: string; partner_code: string; partner_name: string; phone: string | null;
  charges: number; owed: number; paid: number; outstanding: number;
  open_charges: number; last_charge: string | null; last_paid: string | null;
};

/** The charges that are debts: posted, active, owed to a payee. */
const owed = () => sql`
  c.is_active and c.owed_account_id is not null and c.partner_id is not null
  and lc.status = 'POSTED'`;

/** What has been paid on charge `c`, by payments still standing. */
const paidOn = () => sql`
  (select coalesce(sum(s.amount), 0) from courier_settlement s
     join document p on p.id = s.payment_id and p.status = 'POSTED'
    where s.charge_id = c.id)`;

/** One row per courier with anything owed, ever. */
export async function courierBalances(companyId: string, locs: string[] | null): Promise<CourierBalance[]> {
  const rows = await sql`
    with ch as (
      select c.id, c.partner_id, c.base_amount as owed, lc.doc_date, ${paidOn()} as paid
        from landed_cost_charge c join document lc on lc.id = c.landed_cost_id
       where lc.company_id = ${companyId} and ${owed()}
         ${locs ? sql`and lc.location_id = any(${locs})` : sql``})
    select bp.id as partner_id, bp.code as partner_code, bp.name as partner_name, bp.phone,
           count(*)::int as charges, sum(ch.owed)::float as owed, sum(ch.paid)::float as paid,
           sum(ch.owed - ch.paid)::float as outstanding,
           count(*) filter (where ch.owed - ch.paid > 0.0001)::int as open_charges,
           max(ch.doc_date)::text as last_charge,
           (select max(p.doc_date)::text from courier_settlement s join document p on p.id = s.payment_id
             where p.status = 'POSTED' and s.charge_id in (select id from ch c2 where c2.partner_id = bp.id)) as last_paid
      from ch join business_partner bp on bp.id = ch.partner_id
     group by bp.id
     order by sum(ch.owed - ch.paid) desc, bp.name`;
  return rows as unknown as CourierBalance[];
}

/** A document to link to: its id and number. */
export type DocRef = { id: string; no: string };

export type CourierCharge = {
  id: string; partner_id: string; lc_id: string; lc_no: string; doc_date: string; cost_type: string; reference: string | null;
  receipts: DocRef[]; phones: number; owed: number; paid: number; open: number;
};

/** Every charge owed to one courier, newest first, with what is still open. */
/** `partnerId` null: every courier's charges, which is how the bill list reads them. */
export async function courierCharges(companyId: string, partnerId: string | null, locs: string[] | null): Promise<CourierCharge[]> {
  const rows = await sql`
    select c.id, c.partner_id, lc.id as lc_id, lc.doc_no as lc_no, lc.doc_date::text as doc_date, t.name as cost_type, c.reference,
           coalesce((select json_agg(json_build_object('id', r.id, 'no', r.doc_no) order by r.doc_no)
               from landed_cost_receipt x join document r on r.id = x.receipt_id where x.landed_cost_id = lc.id), '[]'::json) as receipts,
           (select coalesce(sum(a.qty), 0)::float from landed_cost_allocation a where a.charge_id = c.id) as phones,
           c.base_amount::float as owed, ${paidOn()}::float as paid
      from landed_cost_charge c
      join document lc on lc.id = c.landed_cost_id
      join landed_cost_type t on t.id = c.cost_type_id
     where lc.company_id = ${companyId} ${partnerId ? sql`and c.partner_id = ${partnerId}` : sql``} and ${owed()}
       ${locs ? sql`and lc.location_id = any(${locs})` : sql``}
     order by lc.doc_date desc, lc.doc_no desc, c.line_no`;
  return (rows as unknown as Omit<CourierCharge, "open">[]).map((r) => ({ ...r, open: round4(r.owed - r.paid) }));
}

export type CourierPayment = {
  id: string; doc_no: string; doc_date: string; status: string; account: string; total: number;
  reference: string | null; memo: string | null; lines: { lc_id: string; lc_no: string; cost_type: string; amount: number }[];
};

/** The payments made to one courier, voided ones included and marked. */
export async function courierPayments(companyId: string, partnerId: string): Promise<CourierPayment[]> {
  const rows = await sql`
    select p.id, p.doc_no, p.doc_date::text as doc_date, p.status, p.reference, p.memo,
           sum(s.amount)::float as total,
           (select a.code || ' ' || a.name from journal_line jl join account a on a.id = jl.account_id
             where jl.journal_entry_id = p.journal_entry_id and jl.base_amount < 0 limit 1) as account,
           json_agg(json_build_object('lc_id', lc.id, 'lc_no', lc.doc_no, 'cost_type', t.name, 'amount', s.amount::float)
                    order by lc.doc_no) as lines
      from courier_settlement s
      join document p on p.id = s.payment_id
      join landed_cost_charge c on c.id = s.charge_id
      join document lc on lc.id = c.landed_cost_id
      join landed_cost_type t on t.id = c.cost_type_id
     where s.company_id = ${companyId} and c.partner_id = ${partnerId}
     group by p.id
     order by p.doc_date desc, p.doc_no desc`;
  return rows as unknown as CourierPayment[];
}

/** Cash and bank accounts a courier can be paid from. */
export async function moneyAccounts(companyId: string) {
  return sql`
    select id, code, name, is_bank_account from account
     where company_id = ${companyId} and is_active and is_postable and (is_cash_account or is_bank_account)
       -- Kyat only: courier money is kyat, and a Yuan/Baht/USD till was offered and then refused at posting.
       and coalesce(currency, (select base_currency from company where id = ${companyId})) = (select base_currency from company where id = ${companyId})
     order by is_bank_account, code` as unknown as Promise<{ id: string; code: string; name: string; is_bank_account: boolean }[]>;
}

export type PayCourierInput = {
  companyId: string; partnerId: string; docDate: string; locationId: string | null;
  moneyAccountId: string; reference?: string | null; memo?: string | null;
  allocations: { chargeId: string; amount: number }[];
};

/**
 * Pay a courier against the charges named: one cash or bank voucher, debiting
 * each charge's payable under the courier and crediting the till, and a
 * settlement row per charge. All or nothing; the charges are locked first so
 * two people paying the same driver at once queue rather than both pay.
 */
export async function payCourier(input: PayCourierInput) {
  const allocations = input.allocations.filter((a) => a.amount > 0);
  if (allocations.length === 0) throw new Error("Enter an amount against at least one charge.");
  return inTransaction(undefined, async (tx) => {
    const ids = allocations.map((a) => a.chargeId);
    const charges = await tx`
      select c.id, c.partner_id, c.owed_account_id, c.base_amount::float as owed, lc.doc_no, lc.status, c.is_active
        from landed_cost_charge c join document lc on lc.id = c.landed_cost_id
       where c.id = any(${ids}::uuid[]) and lc.company_id = ${input.companyId}
       order by c.id for update of c`;
    if (charges.length !== ids.length) throw new Error("A charge on this payment no longer exists.");
    const [money] = await tx`
      select id, is_cash_account, is_bank_account from account
       where id = ${input.moneyAccountId} and company_id = ${input.companyId} and (is_cash_account or is_bank_account)`;
    if (!money) throw new Error("Choose the cash or bank account the money is paid from.");

    const debits = new Map<string, number>();
    for (const a of allocations) {
      const c = charges.find((x) => x.id === a.chargeId)!;
      if (c.partner_id !== input.partnerId) throw new Error(`${c.doc_no} is owed to someone else.`);
      if (!c.is_active || c.status !== "POSTED" || !c.owed_account_id) throw new Error(`${c.doc_no} is not owed to anyone now.`);
      const [paid] = await tx`
        select coalesce(sum(s.amount), 0)::float as v from courier_settlement s
          join document p on p.id = s.payment_id and p.status = 'POSTED' where s.charge_id = ${c.id}`;
      const open = round4(c.owed - Number(paid.v));
      if (a.amount > open + 0.0001) throw new Error(`${c.doc_no} has ${open.toLocaleString("en-US")} open; ${a.amount.toLocaleString("en-US")} is more than that.`);
      debits.set(c.owed_account_id, round4((debits.get(c.owed_account_id) ?? 0) + a.amount));
    }
    const total = round4(allocations.reduce((s, a) => s + a.amount, 0));
    const voucher = {
      companyId: input.companyId, docDate: input.docDate, locationId: input.locationId,
      partnerId: input.partnerId, reference: input.reference ?? null, memo: input.memo ?? null,
      lines: [
        ...[...debits].map(([accountId, amount]) => ({ accountId, amount, partnerId: input.partnerId })),
        { accountId: money.id as string, amount: -total },
      ],
    };
    const posted = money.is_cash_account ? await postCashVoucher(voucher, tx) : await postBankVoucher(voucher, tx);
    for (const a of allocations) {
      await tx`
        insert into courier_settlement (company_id, payment_id, charge_id, amount)
        values (${input.companyId}, ${posted.id}, ${a.chargeId}, ${a.amount})`;
    }
    return posted;
  });
}

export type CourierBillInput = {
  companyId: string; userId: string | null; partnerId: string | null; docDate: string; receiptIds: string[];
  amount: number; method?: "EQUAL" | "VALUE" | "WEIGHT"; costTypeId?: string | null; reference?: string | null; notes?: string | null;
  /** Several costs on one bill (carriage and insurance, 2026-12-14): each its own charge on the one
   *  landed cost, spread together. Without it the bill is the one charge `amount` of `costTypeId`. */
  charges?: { costTypeId: string | null; amount: number }[];
  /** The amounts are for one of this unit (a carton), not the bill's total: each product
   *  carries its own cartons' worth. Every product on the receipts must have the unit. */
  perUomId?: string | null;
  /** Paid on the spot from this cash or bank account: nothing is owed, so no courier is needed. */
  paidFromAccountId?: string | null;
  /** Stop once every phone's share is worked out; the caller rolls back. */
  preview?: boolean;
};

/** One phone's share of a previewed charge, or a receipt line's for goods without an IMEI (qty its units). */
export type PreviewShare = { receiptNo: string; serial: string; item: string; before: number; amount: number; qty: number;
  /** The item's own packs and piece, to say 72 as 3 BOX. */
  packs?: { code: string; factor: number }[] | null; base?: string | null };

/** So much a carton: what each product owes for its own cartons, and what that comes to. */
async function perUnitCharges(tx: TransactionSql, companyId: string, receiptIds: string[], uomId: string,
                              asked: { costTypeId: string | null; amount: number }[]) {
  const by = new Map<string, number>();
  for (const u of await L.eligibleUnits(tx, companyId, receiptIds)) by.set(u.item_id, (by.get(u.item_id) ?? 0) + Number(u.qty ?? 1));
  const packs = await tx`
    select i.id, i.name, p.factor::float as factor from item i
      left join v_item_pack p on p.item_id = i.id and p.uom_id = ${uomId} where i.id = any(${[...by.keys()]})`;
  const [unit] = await tx`select code from uom where id = ${uomId} and company_id = ${companyId}`;
  if (!unit) throw new Error("That unit was not found.");
  const without = packs.filter((p) => !(p.factor > 0)).map((p) => p.name as string);
  if (without.length) {
    throw new Error(`${without.join(", ")} is not counted in ${unit.code as string}, so a charge per ${unit.code as string} cannot reach it. `
      + "Choose another unit, or type the courier's total and choose “One total, split by item cost”.");
  }
  const goods = packs.map((p) => ({ itemId: p.id as string, qty: by.get(p.id as string)!, packs: [{ uomId, code: unit.code as string, factor: p.factor as number }] }));
  const { dp } = await L.baseCurrency(tx, companyId);
  return asked.map((c) => {
    const manual = perUnitShares(goods, uomId, c.amount, dp);
    return { costTypeId: c.costTypeId, manual, amount: Number(manual.reduce((s, m) => s + m.amount, 0).toFixed(dp)),
             says: `${c.amount.toLocaleString("en-US")} per ${unit.code as string}` };
  });
}

/**
 * A courier's charge for goods already received, booked and spread in one
 * go: a landed cost with that one charge, calculated and posted inside the
 * caller's transaction. Posting writes Dr Carriage Inward / Cr Payable
 * (Other) under the courier, and the spread Dr Inventory / Cr Carriage
 * Inward. Used by Record carriage inward, and by a goods receipt that carries
 * its courier's charge, so the receipt and the charge post or fail together.
 */
export async function courierBill(tx: TransactionSql, input: CourierBillInput) {
  const asked = input.charges?.length ? input.charges : [{ costTypeId: input.costTypeId ?? null, amount: input.amount }];
  if (!asked.every((c) => c.amount > 0)) throw new Error("Enter the courier's charge.");
  const wanted: { costTypeId: string | null; amount: number; manual?: { itemId: string; amount: number }[]; says?: string }[] =
    input.perUomId ? await perUnitCharges(tx, input.companyId, input.receiptIds, input.perUomId, asked) : asked;
  const paid = input.paidFromAccountId || null;
  // Owed with no name given: kept under one Unnamed courier, made the first
  // time it is needed, so the shop never has to set drivers up to pay later.
  let partnerId = input.partnerId || null;
  if (!paid && !partnerId) {
    const [u] = await tx`
      insert into business_partner (company_id, code, name, is_supplier, is_customer)
      values (${input.companyId}, 'COURIER', 'Unnamed courier', true, false)
      on conflict (company_id, code) do update set is_active = true
      returning id`;
    partnerId = u.id as string;
  }
  input = { ...input, partnerId };
  const [courier] = input.partnerId
    ? await tx`select name from business_partner where id = ${input.partnerId} and company_id = ${input.companyId}` : [{ name: null }];
  if (!courier) throw new Error("That courier was not found.");
  const actor = { companyId: input.companyId, userId: input.userId };
  const head = { docDate: input.docDate, receiptIds: input.receiptIds, shipmentRef: input.reference ?? null,
                 carrierRef: (courier.name as string | null) ?? null, notes: input.notes ?? null };
  const charges = [];
  for (const want of wanted) {
    let costTypeId = want.costTypeId || null;
    if (!costTypeId) {
      const [t] = await tx`
        select id from landed_cost_type where company_id = ${input.companyId} and is_active
         order by (code = 'CARRIAGE') desc, (code = 'LOCAL') desc, name limit 1`;
      if (!t) throw new Error("Set up a landed cost type first (Settings → Purchasing → Landed cost types).");
      costTypeId = t.id as string;
    }
    const [kind] = await tx`select code, name from landed_cost_type where id = ${costTypeId} and company_id = ${input.companyId}`;
    if (!kind) throw new Error("That landed cost type was not found.");

    // Paid on the spot: the money leaves the till now, Dr Carriage Inward /
    // Cr the till, and the landed cost spreads that line onto the phones, so
    // nothing is owed and the courier's name is optional. One voucher per
    // cost, so each charge spreads the line it was paid by.
    let sourceJournalLineId: string | null = null;
    if (paid && !input.preview) {
      const [money] = await tx`
        select id, is_cash_account from account
         where id = ${paid} and company_id = ${input.companyId} and (is_cash_account or is_bank_account)`;
      if (!money) throw new Error("Choose the cash or bank account the courier was paid from.");
      // Carriage is paid through Carriage Inward, any other cost through Landed Cost Clearing.
      const [via] = await tx`
        select account_id from system_account where company_id = ${input.companyId}
           and role in ('CARRIAGE_INWARD', 'LANDED_COST_CLEARING')
         order by (role = 'CARRIAGE_INWARD') = (${kind.code as string} = 'CARRIAGE') desc limit 1`;
      if (!via) throw new Error("Set the Carriage Inward account first (Settings → Accounts).");
      const [branch] = await tx`
        select coalesce(l.parent_id, l.id) as id from document d join location l on l.id = d.location_id
         where d.id = ${input.receiptIds[0]}`;
      const voucher = {
        companyId: input.companyId, docDate: input.docDate, locationId: branch?.id ?? null,
        partnerId: input.partnerId || null, reference: input.reference ?? null,
        memo: input.notes ?? (wanted.length > 1 ? `${kind.name as string}, paid on delivery` : "Courier charge, paid on delivery"),
        lines: [{ accountId: via.account_id as string, amount: want.amount, partnerId: input.partnerId || null },
                { accountId: money.id as string, amount: -want.amount }],
      };
      const v = money.is_cash_account ? await postCashVoucher(voucher, tx) : await postBankVoucher(voucher, tx);
      const [line] = await tx`
        select jl.id from journal_line jl join document d on d.journal_entry_id = jl.journal_entry_id
         where d.id = ${v.id} and jl.base_amount > 0`;
      sourceJournalLineId = line.id as string;
    }
    charges.push({ costTypeId, partnerId: input.partnerId || null, amount: want.amount,
                   method: want.manual ? "MANUAL" as const : input.method ?? "EQUAL" as const, manual: want.manual,
                   sourceJournalLineId, reference: input.reference ?? null,
                   description: [input.notes, want.says].filter(Boolean).join(" · ") || null });
  }

  const lc = await L.createLandedCost({ ...actor, ...head }, tx);
  await L.saveLandedCost({
    ...actor, ...head, id: lc.id,
    charges,
  }, tx);
  await L.acknowledgeExcluded({ ...actor, id: lc.id }, tx);
  await L.calculateLandedCost({ ...actor, id: lc.id }, tx);
  if (input.preview) {
    const shares = await tx`
      select r.doc_no as "receiptNo",
             coalesce(s.serial_no, 'Line ' || dl.line_no) as serial, i.name as item,
             (select json_agg(json_build_object('code', u.code, 'factor', iu.factor::float) order by iu.factor desc)
                from item_uom iu join uom u on u.id = iu.uom_id where iu.item_id = i.id
                 and exists (select 1 from company c where c.id = i.company_id and coalesce((c.features->>'unit_packs')::boolean, not coalesce(c.retail_mode, false)))) as packs,
             (select code from uom where id = i.base_uom_id) as base,
             (a.original_cost * a.qty)::float as before, sum(a.amount)::float as amount, a.qty::float as qty
        from landed_cost_allocation a
        left join stock_serial s on s.id = a.serial_id
        left join document_line dl on dl.id = a.receipt_line_id
        join document r on r.id = a.receipt_id
        join item i on i.id = a.item_id
       where a.landed_cost_id = ${lc.id}
       group by r.doc_no, s.serial_no, dl.line_no, i.id, i.name, a.original_cost, a.qty
       order by r.doc_no, i.name, s.serial_no nulls last, dl.line_no`;
    return { ...lc, shares: shares as unknown as PreviewShare[] };
  }
  await L.postLandedCost({ ...actor, id: lc.id }, tx);
  return lc;
}

/** A posted courier charge on goods already in: what it was, how it was paid, and every item's share. */
export type AppliedCarriage = {
  id: string; docNo: string; date: string; total: number; costType: string; method: string;
  courier: string | null; paidFrom: string | null; reference: string | null; note: string | null;
  shares: PreviewShare[];
};

/**
 * What carriage and other landed costs were applied to these receipts — the
 * same view Record carriage inward previews, read back once posted. A charge
 * entered on the receipt or bill itself and one recorded later read alike:
 * both are a landed cost on the receipt. For a bill, pass the receipts it bills.
 */
export async function appliedCarriage(companyId: string, receiptIds: string[], db: typeof sql | TransactionSql = sql): Promise<AppliedCarriage[]> {
  if (receiptIds.length === 0) return [];
  const heads = await db`
    select lc.id, lc.doc_no as "docNo", to_char(lc.doc_date, 'YYYY-MM-DD') as date,
           sum(c.base_amount)::float as total, min(t.name) as "costType", min(c.method) as method,
           min(bp.name) as courier, min(c.reference) as reference, min(c.description) as note,
           -- Paid on the spot: the cash or bank account the voucher took it from; owed otherwise.
           (select min(a.name) from journal_line src
              join journal_line jl on jl.journal_entry_id = src.journal_entry_id and jl.base_amount < 0
              join account a on a.id = jl.account_id and (a.is_cash_account or a.is_bank_account)
             where src.id = any(array_agg(c.source_journal_line_id))) as "paidFrom"
      from document lc
      join landed_cost_charge c on c.landed_cost_id = lc.id and c.is_active
      join landed_cost_type t on t.id = c.cost_type_id
      left join business_partner bp on bp.id = c.partner_id
     where lc.company_id = ${companyId} and lc.status = 'POSTED' and lc.reverses_document_id is null
       and lc.id in (select landed_cost_id from landed_cost_receipt where receipt_id = any(${receiptIds}))
     group by lc.id, lc.doc_no, lc.doc_date
     order by lc.doc_date, lc.doc_no`;
  if (heads.length === 0) return [];
  const shares = await db`
    select a.landed_cost_id as lc, r.doc_no as "receiptNo",
           coalesce(s.serial_no, 'Line ' || dl.line_no) as serial, i.name as item,
             (select json_agg(json_build_object('code', u.code, 'factor', iu.factor::float) order by iu.factor desc)
                from item_uom iu join uom u on u.id = iu.uom_id where iu.item_id = i.id
                 and exists (select 1 from company c where c.id = i.company_id and coalesce((c.features->>'unit_packs')::boolean, not coalesce(c.retail_mode, false)))) as packs,
             (select code from uom where id = i.base_uom_id) as base,
           (a.original_cost * a.qty)::float as before, sum(a.amount)::float as amount, a.qty::float as qty
      from landed_cost_allocation a
      left join stock_serial s on s.id = a.serial_id
      left join document_line dl on dl.id = a.receipt_line_id
      join document r on r.id = a.receipt_id
      join item i on i.id = a.item_id
     where a.landed_cost_id = any(${heads.map((h) => h.id)})
     group by a.landed_cost_id, r.doc_no, s.serial_no, dl.line_no, i.id, i.name, a.original_cost, a.qty
     order by r.doc_no, i.name, s.serial_no nulls last, dl.line_no`;
  return heads.map((h) => ({
    ...(h as unknown as Omit<AppliedCarriage, "shares">),
    shares: shares.filter((x) => x.lc === h.id).map(({ lc: _lc, ...x }) => x) as unknown as PreviewShare[],
  }));
}

/** The receipts a purchase bill covers: the one it brought in with it, and those its lines were billed from. */
export async function receiptsOfBill(billId: string, db: typeof sql | TransactionSql = sql): Promise<string[]> {
  return (await db`
    select id from document
     where doc_type = 'GOODS_RECEIPT' and status = 'POSTED' and lifecycle_owner_id = ${billId}
    union
    select src.document_id as id
      from document_line bl join document_line src on src.id = bl.source_line_id
      join document r on r.id = src.document_id and r.doc_type = 'GOODS_RECEIPT' and r.status = 'POSTED'
     where bl.document_id = ${billId}`).map((r) => r.id as string);
}
