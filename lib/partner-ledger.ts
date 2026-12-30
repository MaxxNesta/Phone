import { sql } from "./db";
import { branchFilterOn } from "./queries";

/**
 * The supplier and customer ledgers: each partner's documents in date order,
 * with a running balance — the old system's Supplier Ledger and Customer
 * Ledger reports.
 *
 * Each reads the partner's control account together with its advances account
 * (Purchase Advance for a supplier, Sale Advance for a customer). Money paid or
 * taken before the bill sits in the advances account until it is applied, so
 * read alone the control account would show nothing on the day the money moved;
 * read together, it shows on its own date and the balance goes below zero until
 * the bill comes, as it always did. Applying an advance only moves the amount
 * between the two accounts for the same partner — it nets to nothing here and is
 * left out.
 *
 * By branch, each line counts where it sits: an advance taken in Yangon and
 * applied to a Mandalay invoice clears Yangon's advance and Mandalay's
 * receivable, so narrowed to one branch the application shows as "Advance
 * applied" — the half that branch carries.
 */
/**
 * OTHER_RECEIVABLE and OTHER_PAYABLE (0290): Non-trade people, read on Other
 * Receivables and Other Payables together, one netted balance a person; the
 * receivable side counts what they owe us, the payable side what we owe them.
 */
export type Side = "SUPPLIER" | "CUSTOMER" | "OTHER_RECEIVABLE" | "OTHER_PAYABLE";

export type LedgerRow = {
  partnerId: string;
  date: string; entryNo: string; docId: string | null; docNo: string | null; kind: string;
  /** The old system's reference (s126010015, c226010058), when it came from there. */
  oldRef: string | null;
  /** What it was: the bank or cash the money moved through, and the remark. */
  description: string;
  /** Raised the balance (a purchase, a sale) or brought it down (a payment, a receipt). */
  charge: number; settle: number; balance: number;
};
export type PartnerLedger = {
  partnerId: string; code: string; name: string; township: string | null;
  opening: number; rows: LedgerRow[]; charges: number; settles: number; closing: number;
}[];

const ROLE = {
  SUPPLIER: { control: "AP_CONTROL", advance: "SUPPLIER_ADVANCE", payment: "SUPPLIER_PAYMENT", advanceLabel: "Supplier advance", paid: "Payment" },
  CUSTOMER: { control: "AR_CONTROL", advance: "CUSTOMER_ADVANCE", payment: "CUSTOMER_RECEIPT", advanceLabel: "Customer advance", paid: "Payment" },
  OTHER_RECEIVABLE: { control: "NON_TRADE_RECEIVABLE", advance: "NON_TRADE_PAYABLE", payment: "", advanceLabel: "", paid: "" },
  OTHER_PAYABLE: { control: "NON_TRADE_RECEIVABLE", advance: "NON_TRADE_PAYABLE", payment: "", advanceLabel: "", paid: "" },
} as const;
const isOther = (side: Side) => side === "OTHER_RECEIVABLE" || side === "OTHER_PAYABLE";

const KIND: Record<string, string> = {
  PURCHASE_INVOICE: "Purchase", DEBIT_NOTE: "Debit note", PURCHASE_RETURN: "Return",
  SALES_INVOICE: "Sales", CREDIT_NOTE: "Credit note", SALES_RETURN: "Return",
  JOURNAL_VOUCHER: "Journal", OPENING_BALANCE: "Opening balance",
  ADVANCE_APPLICATION: "Advance applied",
};

/** The partner filter as the pages send it: ids joined by commas; anything not an id is dropped. */
export const partnerIdsOf = (v: string | null | undefined) =>
  (v ?? "").split(",").map((x) => x.trim()).filter((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x));

export async function getPartnerLedger(companyId: string, side: Side, f: {
  /** Several at once (2026-11-27); empty or left out is every partner. */
  partnerIds?: string[] | null; township?: string | null; from?: string | null; to?: string | null;
  /** One branch and its warehouses; null is every branch. Callers pass scopedBranch's answer. */
  branchId?: string | null;
  /**
   * Show a voided document and its void (2026-12-01). Off, the pair is left out
   * as the old reports did: together they net to nothing, so every balance stays
   * the same and only Inc/Dec lose the double count. A void dated after `to` is
   * not in the window, so its original stays.
   */
  showVoided?: boolean;
}): Promise<PartnerLedger> {
  const r0 = ROLE[side];
  const other = isOther(side);
  // Every partner line on its control account or the advances account, summed per entry.
  // Entries that sum to nothing for the partner (an advance applied) drop out.
  const rows = await sql`
    with adv as (select fn_system_account(${companyId}, ${r0.advance}) as id),
    -- Each partner's control account found once, not again for every line posted to them.
    who as materialized (
      select p.id, ${other ? sql`fn_system_account(${companyId}, ${r0.control})` : sql`fn_resolve_control_account(${companyId}, ${r0.control}, p.id)`} as ctrl
        from business_partner p
       where ${side === "SUPPLIER" ? sql`p.is_supplier` : side === "CUSTOMER" ? sql`p.is_customer` : sql`p.is_non_trade`}
         ${f.partnerIds?.length ? sql`and p.id = any(${f.partnerIds}::uuid[])` : sql``}
         ${f.township ? (f.township === "-" ? sql`and coalesce(p.city, p.township) is null` : sql`and coalesce(p.city, p.township) = ${f.township}`) : sql``}
         and exists (select 1 from journal_line x where x.company_id = ${companyId} and x.partner_id = p.id)
    ),
    lines as (
      select je.id as entry_id, je.entry_no, je.entry_date, je.source_type, je.source_id, jl.partner_id,
             jl.base_amount, (jl.account_id = (select id from adv)) as on_adv
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
        join who on who.id = jl.partner_id
       where jl.company_id = ${companyId}
         ${f.to ? sql`and je.entry_date <= ${f.to}::date` : sql``}
         ${branchFilterOn(sql`jl`, f.branchId)}
         ${f.showVoided ? sql`` : sql`and not exists (
           select 1 from document vd where vd.id = je.source_id and (
             vd.reverses_document_id is not null
             or exists (select 1 from document v join journal_entry ve on ve.id = v.journal_entry_id
                         where v.id = vd.reversed_by_document_id and v.reverses_document_id = vd.id
                           ${f.to ? sql`and ve.entry_date <= ${f.to}::date` : sql``})))`}
         and jl.account_id in ((select id from adv), who.ctrl)
    ),
    entries as (
      select entry_id, entry_no, entry_date, source_type, source_id, partner_id,
             sum(base_amount)::float as amt, bool_or(on_adv) as on_adv, bool_or(not on_adv) as on_ctrl
        from lines group by entry_id, entry_no, entry_date, source_type, source_id, partner_id
      having round(sum(base_amount), 2) <> 0
    ),
    -- The money's other side, for a payment or receipt: the bank or cash it moved through.
    paid as (
      select x.journal_entry_id as id, string_agg(distinct a.name, ', ') as paid_from
        from journal_line x join account a on a.id = x.account_id and (a.is_cash_account or a.is_bank_account)
       where x.journal_entry_id in (select entry_id from entries) group by 1
    )
    select e.entry_id, e.entry_no, e.entry_date::text as date, e.source_type, e.partner_id, e.amt, e.on_adv, e.on_ctrl,
           p.code, p.name,
           -- Grouped as the old report did: a city of several townships is one heading (0239).
           coalesce(p.city, p.township) as township, d.id as doc_id, d.doc_type, d.doc_no, d.memo, d.reference, d.source_ref,
           paid.paid_from
      from entries e
      left join paid on paid.id = e.entry_id
      join business_partner p on p.id = e.partner_id
      left join document d on d.id = e.source_id
     order by coalesce(p.city, p.township) nulls last, p.code, e.entry_date, e.entry_no`;

  const out = new Map<string, PartnerLedger[number]>();
  // Non-trade: which of the two accounts each person was ever on, to place a settled person.
  const usedReceivable = new Set<string>(), usedPayable = new Set<string>();
  for (const r of rows) {
    const id = r.partner_id as string;
    if (r.on_ctrl) usedReceivable.add(id);
    if (r.on_adv) usedPayable.add(id);
    if (!out.has(id)) out.set(id, { partnerId: id, code: r.code, name: r.name, township: r.township ?? null, opening: 0, rows: [], charges: 0, settles: 0, closing: 0 });
    const g = out.get(id)!;
    // What the partner balance moves by: owed to a supplier is a credit, owed by a customer a debit.
    const owed = side === "SUPPLIER" || side === "OTHER_PAYABLE" ? -Number(r.amt) : Number(r.amt);
    if (f.from && r.date < f.from) { g.opening += owed; continue; }
    // A Non-trade person: money out to them adds to what they owe us, money from them takes from it.
    const kind = other ? (r.paid_from ? (Number(r.amt) > 0 ? "Paid to them" : "Received from them") : KIND[r.doc_type as string] ?? "Journal")
      : r.doc_type === r0.payment
      ? (r.on_adv && owed < 0 ? r0.advanceLabel : r0.paid)
      : KIND[r.doc_type as string] ?? (r.doc_type ? String(r.doc_type).replace(/_/g, " ").toLowerCase() : String(r.source_type).toLowerCase());
    // A bill or invoice keeps its old id as source_ref; a payment keeps it as its reference.
    const oldRef = (r.source_ref || r.reference || null) as string | null;
    const description = [r.paid_from, r.memo]
      .filter((x, i, all) => x && String(x).trim() && x !== oldRef && all.indexOf(x) === i).join(" · ");
    g.rows.push({
      partnerId: id, date: r.date, entryNo: r.entry_no, docId: r.doc_id ?? null, docNo: r.doc_no ?? null,
      kind, oldRef, description, charge: owed > 0 ? owed : 0, settle: owed < 0 ? -owed : 0, balance: 0,
    });
  }
  // A discounted bill shows at its full amount with the discount on a line of its
  // own, as the old report printed them (2026-12-01): same balance, explicit Inc/Dec.
  const billKind = side === "CUSTOMER" ? "Sales" : "Purchase";
  const billIds = [...out.values()].flatMap((g) => g.rows.filter((r) => r.kind === billKind && r.docId && r.charge > 0).map((r) => r.docId as string));
  const disc = billIds.length ? new Map((await sql`
    select document_id, sum(coalesce(discount_amount, 0) + coalesce(volume_discount_amount, 0) + coalesce(invoice_discount_amount, 0))::float as d
      from document_line where document_id = any(${billIds}) group by document_id
    having sum(coalesce(discount_amount, 0) + coalesce(volume_discount_amount, 0) + coalesce(invoice_discount_amount, 0)) > 0`)
    .map((r) => [r.document_id as string, Number(r.d)])) : new Map<string, number>();
  for (const g of out.values()) {
    if (disc.size) g.rows = g.rows.flatMap((r) => {
      const d = r.kind === billKind && r.charge > 0 && r.docId ? disc.get(r.docId) ?? 0 : 0;
      return d ? [{ ...r, charge: r.charge + d }, { ...r, kind: "Discount", description: "", charge: 0, settle: d }] : [r];
    });
    let bal = g.opening;
    for (const r of g.rows) { bal += r.charge - r.settle; r.balance = Math.round(bal * 100) / 100; }
    // The opening counts in Increase, plus or minus, as the old report totalled
    // it: Increase (opening included) − Decrease = balance.
    g.charges = g.opening + g.rows.reduce((s, r) => s + r.charge, 0);
    g.settles = g.rows.reduce((s, r) => s + r.settle, 0);
    g.closing = Math.round(bal * 100) / 100;
  }
  const kept = [...out.values()].filter((g) => g.rows.length || Math.abs(g.opening) >= 0.005);
  if (!other) return kept;
  // Each tab holds its own side only (owner, 2026-12-21: never mixed): a person
  // is on Other receivables while they owe us, on Other payables while we owe
  // them; settled, on the tab of the account they used.
  const used = side === "OTHER_RECEIVABLE" ? usedReceivable : usedPayable;
  return kept.filter((g) => g.closing > 0.005 || (Math.abs(g.closing) < 0.005 && used.has(g.partnerId)));
}

/** Each partner's unapplied advance: paid or taken ahead, not yet set against a bill (positive either side). */
export async function getAdvanceBalances(companyId: string, side: Side, branchId: string | null = null,
                                         /** As it stood at the end of this day; left out, as it stands now. */
                                         to: string | null = null): Promise<Map<string, number>> {
  const rows = await sql`
    select jl.partner_id, sum(jl.base_amount)::float as bal
      from journal_line jl
     where jl.company_id = ${companyId} and jl.account_id = fn_system_account(${companyId}, ${ROLE[side].advance})
       and jl.partner_id is not null
       ${to ? sql`and jl.journal_entry_id in (select id from journal_entry where company_id = ${companyId} and entry_date <= ${to}::date)` : sql``}
       ${branchFilterOn(sql`jl`, branchId)}
     group by jl.partner_id
    having round(sum(jl.base_amount), 2) <> 0`;
  return new Map(rows.map((r) => [r.partner_id as string, side === "SUPPLIER" ? Number(r.bal) : -Number(r.bal)]));
}

export type SummaryRow = {
  partnerId: string; code: string; name: string; township: string | null;
  opening: number; sale: number; returned: number; discount: number; payment: number; other: number;
  /** Paid ahead and not yet set against a bill, at the period's end: part of the balance, shown apart. */
  prepaid: number;
  /** The net balance at the period's end, the ledger's closing (2026-12-01: was bills owed, i.e. closing + prepaid). */
  balance: number;
};

/**
 * The Outstanding Summary (2026-11-25): one line a partner, from the same
 * ledger as the detail report, so its closing figures are the ledger's.
 * Sale is before discount and the discount has its own column, as the old
 * report had them; an advance not yet used is Prepaid, apart from what bills
 * still owe. Two reads however many partners: the ledger (which carries the
 * discounts as their own lines) and the advances.
 */
export async function getOutstandingSummary(companyId: string, side: Side, f: {
  partnerIds?: string[] | null; township?: string | null; from?: string | null; to?: string | null; branchId?: string | null;
  showVoided?: boolean;
}): Promise<SummaryRow[]> {
  const [ledger, prepaid] = await Promise.all([
    getPartnerLedger(companyId, side, f),
    getAdvanceBalances(companyId, side, f.branchId ?? null, f.to ?? null),
  ]);
  const billKind = side === "CUSTOMER" ? "Sales" : "Purchase";
  const returns = new Set(["Return", "Credit note", "Debit note"]);
  const paid = new Set(["Payment", "Customer advance", "Supplier advance", "Advance applied"]);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return ledger.map((g) => {
    const row: SummaryRow = { partnerId: g.partnerId, code: g.code, name: g.name, township: g.township,
      opening: r2(g.opening), sale: 0, returned: 0, discount: 0, payment: 0, other: 0, prepaid: 0, balance: 0 };
    for (const r of g.rows) {
      // The ledger already shows a bill at its full amount and its discount apart.
      if (r.kind === billKind) row.sale += r.charge - r.settle;
      else if (r.kind === "Discount") row.discount += r.settle - r.charge;
      else if (returns.has(r.kind)) row.returned += r.settle - r.charge;
      else if (paid.has(r.kind)) row.payment += r.settle - r.charge;
      // Journals, opening balances brought in, refunds: kept apart so the line still adds up.
      else row.other += r.charge - r.settle;
    }
    row.prepaid = r2(Math.max(0, prepaid.get(g.partnerId) ?? 0));
    row.balance = r2(g.closing);
    for (const k of ["sale", "returned", "discount", "payment", "other"] as const) row[k] = r2(row[k]);
    return row;
  });
}
