/**
 * Repairs (0304): take a phone in, finish it, hand it back.
 *
 * The ticket posts nothing itself. Money goes through the ordinary receipt,
 * sales invoice and refund, each naming the ticket, and what is paid is read
 * back from them. The invoice is made once the repair is finished and paid,
 * picked up or not (owner, 2026-12-31); handed over unpaid, it is money the
 * customer owes. Money taken before that is a deposit.
 */

import type { TransactionSql } from "postgres";
import { sql } from "./db";
import type { SessionUser } from "./auth";
import type { CompanyFeatures } from "./features";
import { repairsHere } from "./features";
import { outPlaces } from "./give-out";
import { newCustomer } from "./new-customer";
import { earnPoints } from "./members";
import { resolveTenders, stampReceipt, type Tender, type TenderIn } from "./payment-channels";
import { postMoreTenders } from "./pos-sale";
import { applyWithInvoice, claimNumberSeries, postCustomerReceipt, postRetailSale, round4 } from "./posting";
import { getReservedQty, owedOn } from "./queries";
import { refundReturn } from "./refund";
import { chargeTotal, money, repairMoney, repairState, type RepairCharge, type RepairState, type Warranty } from "./repair-rules";
import { priceFacts } from "./price-guard";
import { lockFree, reservedProblem } from "./reserved-guard";
import { lastBought, postBranchSale } from "./service-sales";

type Tr = (key: string, values?: Record<string, string | number>) => string;
type Who = Pick<SessionUser, "companyId" | "id">;
type Db = typeof sql | TransactionSql;

export const FEE_CODE = "REPAIR-FEE";

/** A refusal with the page that puts it right. */
export class RepairStop extends Error { constructor(message: string, readonly fix: { label: string; href: string }) { super(message); } }

const isLive = (db: Db) => db`d.doc_type = 'SALES_INVOICE' and d.status = 'POSTED' and d.reverses_document_id is null`;

/** The ticket's invoice as it stands now, or null: none yet, or voided. */
async function invoiceOf(db: Db, ticketId: string): Promise<{ id: string; no: string; total: number; owed: number } | null> {
  const [d] = await db`select d.id, d.doc_no as no, d.gross_total::float as total from document d where d.repair_id = ${ticketId} and ${isLive(db)} order by d.created_at desc limit 1`;
  if (!d) return null;
  const [o] = await db`select outstanding::float as owed from v_open_item where document_id = ${d.id}`;
  return { id: d.id, no: d.no, total: d.total, owed: Math.max(0, Number(o?.owed ?? 0)) };
}

/** Money taken for the repair and not yet on an invoice, oldest first. */
async function depositsOf(db: Db, ticketId: string): Promise<{ id: string; amount: number }[]> {
  const rows = await db`
    select d.id, v.available::float as amount from document d join v_partner_advance v on v.payment_id = d.id
     where d.repair_id = ${ticketId} and d.doc_type = 'CUSTOMER_RECEIPT' order by d.created_at`;
  return rows as unknown as { id: string; amount: number }[];
}

export async function chargeOf(db: Db, ticketId: string): Promise<RepairCharge> {
  const rows = await db`
    select l.item_id as "itemId", l.qty::float as qty, l.price::float as price, i.code = ${FEE_CODE} as fee
      from repair_line l join item i on i.id = l.item_id where l.ticket_id = ${ticketId} order by l.line_no`;
  return { fee: rows.find((r) => r.fee)?.price ?? 0, parts: rows.filter((r) => !r.fee).map((r) => ({ itemId: r.itemId, qty: r.qty, price: r.price })) };
}

async function lockTicket(tx: TransactionSql, companyId: string, ticketId: string) {
  const [t] = await tx`select * from repair_ticket where id = ${ticketId} and company_id = ${companyId} for update`;
  if (!t) throw new Error("That repair no longer exists. Reload the page.");
  return t;
}

/** A moment as the browser reads it anywhere. */
const iso = (col: ReturnType<typeof sql>) => sql`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const today = async (db: Db) => (await db`select to_char(fn_shop_today(), 'YYYY-MM-DD') as d`)[0].d as string;

async function tendersFor(tx: TransactionSql, companyId: string, locationId: string, given: TenderIn[], tr: Tr): Promise<Tender[]> {
  const r = await resolveTenders(companyId, locationId, given.filter((t) => Number(t.amount) > 0), null, tx as never);
  if (!r.ok) throw new Error(tr(`tender.${r.problem.key}`, r.problem.values));
  return r.tenders;
}

/** Money kept for the customer until the repair is finished and paid. */
async function takeDeposits(tx: TransactionSql, u: Who, t: { id: string; ticket_no: string; device: string; partner_id: string; location_id: string }, tenders: Tender[], docDate: string) {
  for (const p of tenders) {
    const r = await postCustomerReceipt({
      companyId: u.companyId, partnerId: t.partner_id, docDate, cashAccountId: p.channel.accountId as string, locationId: t.location_id,
      allocations: [], advance: p.amount, memo: `Deposit for repair ${t.ticket_no}, ${t.device}`,
    }, tx) as { id: string };
    await stampReceipt(tx as never, r.id, p.channel.id, p.reference, u.id);
    await tx`update document set repair_id = ${t.id} where id = ${r.id}`;
  }
}

// ------------------------------------------------------------- taking in --

export type RepairDetails = { device: string; colour: string; imei: string; damage: string[]; problem: string; leftWith: string[]; warranty: Warranty; note: string; /** Who repairs it. */ technician: string };
export type TakeIn = RepairDetails & {
  /** Made by the page, so pressing twice takes one phone in. */
  id: string; locationId: string; partnerId: string | null; customer: { name: string; phone: string } | null; tenders: TenderIn[];
};

const details = (d: RepairDetails) => ({
  device: d.device, colour: d.colour || null, imei: d.imei || null, damage: d.damage, problem: d.problem || null,
  left_with: d.leftWith, warranty: d.warranty, note: d.note || null, technician: d.technician || null,
});

export async function takeIn(tx: TransactionSql, u: Who, input: TakeIn, tr: Tr): Promise<{ id: string; no: string }> {
  await tx`select pg_advisory_xact_lock(hashtextextended('repair:' || ${u.companyId}, 0))`;
  const [was] = await tx`select id, ticket_no as no from repair_ticket where id = ${input.id} and company_id = ${u.companyId}`;
  if (was) return was as unknown as { id: string; no: string };
  if (!input.device) throw new Error("Type which phone it is, such as OPPO A78.");
  const partnerId = input.customer ? await newCustomer(tx, u.companyId, input.customer.name, input.customer.phone, null) : input.partnerId;
  const [p] = partnerId ? await tx`select id from business_partner where id = ${partnerId} and company_id = ${u.companyId} and code <> 'WALKIN'` : [];
  if (!p) throw new Error("Type the customer's phone number, so you can call them when it is ready.");
  await tx`update business_partner set is_customer = true, is_active = true where id = ${p.id} and not (is_customer and is_active)`;
  const [t] = await tx`
    insert into repair_ticket ${tx({ id: input.id, company_id: u.companyId, location_id: input.locationId, partner_id: p.id, taken_in_by: u.id, ...details(input),
      ticket_no: (await tx`select 'RJ-' || lpad((coalesce(max(substring(ticket_no from '^RJ-([0-9]{1,8})$')::int), 0) + 1)::text, 4, '0') as no from repair_ticket where company_id = ${u.companyId}`)[0].no as string } as never)}
    returning *`;
  await takeDeposits(tx, u, t as never, await tendersFor(tx, u.companyId, t.location_id, input.tenders, tr), await today(tx));
  return { id: t.id, no: t.ticket_no };
}

export async function editRepair(tx: TransactionSql, companyId: string, ticketId: string, d: RepairDetails) {
  await lockTicket(tx, companyId, ticketId);
  if (!d.device) throw new Error("Type which phone it is, such as OPPO A78.");
  await tx`update repair_ticket set ${tx(details(d) as never)} where id = ${ticketId}`;
}

// ---------------------------------------------------------- what we charge --

/**
 * The service the repair fee is sold as, made the first time a shop needs it.
 * In a category of its own, whose income is one line in Profit and Loss (owner
 * 2026-12-31), beside Sales so that report and the sales reports agree. The
 * chart's own Service Income (7110) is Other Income, below operating profit.
 * The parts are goods and stay in Sales.
 */
async function feeItem(tx: TransactionSql, companyId: string): Promise<string> {
  await tx`select pg_advisory_xact_lock(hashtextextended('repair-fee:' || ${companyId}, 0))`;
  const [i] = await tx`select id from item where company_id = ${companyId} and code = ${FEE_CODE}`;
  if (i) return i.id;
  let [g] = await tx`select id from item_group where company_id = ${companyId} and code = 'REPAIR'`;
  if (!g) {
    const [a] = await tx`
      insert into account (company_id, code, name, account_type, is_postable, parent_id, cash_flow_class)
      select s.company_id, (select min(n)::text from generate_series(4150, 4179) n where not exists (select 1 from account x where x.company_id = s.company_id and x.code = n::text)),
             'Service Income (Repairs)', 'REVENUE', true, s.parent_id, s.cash_flow_class
        from account_determination d join account s on s.id = d.account_id
       where d.company_id = ${companyId} and d.role = 'REVENUE' and d.item_group_id is null and d.partner_id is null and d.location_id is null limit 1
      returning id`;
    if (!a) throw new Error("Choose the account sales go to under Settings, Accounts first.");
    [g] = await tx`insert into item_group (company_id, segment, code, name, name_my) values (${companyId}, 'REPAIR', 'REPAIR', 'Repairs', 'ဖုန်းပြင်') returning id`;
    await tx`insert into account_determination (company_id, role, item_group_id, account_id) values (${companyId}, 'REVENUE', ${g.id}, ${a.id})`;
  }
  const [uom] = await tx`select id from uom where company_id = ${companyId} and is_active order by upper(code) in ('PCS', 'PC', 'EA', 'UNIT') desc, code limit 1`;
  if (!uom) throw new Error("Add a unit such as PCS under Settings, Units first.");
  const [made] = await tx`
    insert into item (company_id, item_group_id, serial, code, code_is_manual, name, name_my, base_uom_id, is_stocked, identity)
    values (${companyId}, ${g.id}, ${FEE_CODE}, ${FEE_CODE}, true, 'Repair fee', 'ပြင်ဆင်ခ', ${uom.id}, false, 'NONE') returning id`;
  return made.id;
}

export const sameCharge = (a: RepairCharge, b: RepairCharge) => a.fee === b.fee && a.parts.length === b.parts.length
  && a.parts.every((p, i) => p.itemId === b.parts[i].itemId && p.qty === b.parts[i].qty && p.price === b.parts[i].price);

/** What this repair costs the customer. Parts on it are kept for it until it is billed. */
export async function saveCharge(tx: TransactionSql, companyId: string, ticketId: string, c: RepairCharge): Promise<void> {
  const t = await lockTicket(tx, companyId, ticketId);
  if (sameCharge(await chargeOf(tx, ticketId), c)) return;
  const bill = await invoiceOf(tx, ticketId);
  if (bill) throw new RepairStop(`The price is on invoice ${bill.no} already. Correct it there.`, { label: `Open ${bill.no}`, href: `/documents/${bill.id}` });
  if (t.collected_at) throw new Error("The customer has the phone already. Undo that step first, then change the price.");
  if (!(c.fee >= 0) || c.parts.some((p) => !(p.qty > 0) || !(p.price >= 0))) throw new Error("Each part needs a quantity, and no price can be below zero.");
  if (new Set(c.parts.map((p) => p.itemId)).size !== c.parts.length) throw new Error("The same part is in the list twice. Put it on one line.");
  const items = c.parts.length ? await tx`
    select i.id, i.name, i.identity, g.purchase_only, exists (select 1 from item x where x.parent_item_id = i.id) as is_parent
      from item i left join item_group g on g.id = i.item_group_id where i.company_id = ${companyId} and i.is_active and i.id = any(${c.parts.map((p) => p.itemId)}::uuid[])` : [];
  for (const p of c.parts) {
    const i = items.find((x) => x.id === p.itemId);
    if (!i) throw new Error("A part in this list is no longer in Products. Take it out.");
    if (i.is_parent) throw new Error(`${i.name} comes in sizes or colours. Choose the one that was fitted.`);
    if (i.identity !== "NONE") throw new Error(`${i.name} is sold by its IMEI or serial number, so it cannot be a repair part. Sell it on a sales invoice.`);
    if (i.purchase_only) throw new Error(`${i.name} is something the shop buys, not something it sells.`);
  }
  // The counter's own shelf first, then the shop its parts come from. What that shop charges stays as it was the day the part was put on.
  const from = await partsFrom(tx, companyId, t.location_id), ids = c.parts.map((p) => p.itemId);
  if (ids.length) for (const place of [t.location_id, ...(from ? [from.id] : [])]) await lockFree(tx, companyId, place);
  const here = await freeParts(companyId, t.location_id, ids, ticketId, tx), there = from ? await freeParts(companyId, from.id, ids, ticketId, tx) : here;
  const at = (p: { itemId: string; qty: number }) => (from && p.qty > here.get(p.itemId)! && there.get(p.itemId)! > here.get(p.itemId)! ? from.id : null);
  for (const place of [null, ...(from ? [from.id] : [])]) {
    const held = await reservedProblem(tx, companyId, place ?? t.location_id, c.parts.filter((p) => at(p) === place), { repair: ticketId });
    if (held) throw new Error(place ? `At ${from!.name}: ${held}` : held);
  }
  const was = new Map((await tx`select item_id, phone_price::float as price from repair_line where ticket_id = ${ticketId} and from_location_id is not null`).map((r) => [r.item_id as string, r.price as number | null]));
  const [facts, bought] = from ? await Promise.all([priceFacts(companyId, ids, null, from.id), lastBought(companyId, t.location_id, ids, tx)]) : [null, null];
  await tx`delete from repair_line where ticket_id = ${ticketId}`;
  const lines = [...(c.fee > 0 ? [{ itemId: await feeItem(tx, companyId), qty: 1, price: c.fee, from_location_id: null, phone_price: null }] : []),
    ...c.parts.map((p) => ({ ...p, from_location_id: at(p), phone_price: (at(p) ? was.get(p.itemId) ?? facts?.get(p.itemId)?.price : bought?.get(p.itemId)) ?? null }))];
  if (lines.length) await tx`insert into repair_line ${tx(lines.map(({ itemId, ...l }, n) => ({ ...l, ticket_id: ticketId, line_no: n + 1, item_id: itemId, qty: round4(l.qty), price: round4(l.price) })))}`;
}

/** Parts kept at the other shop are sold to this one just before they are billed, at that shop's price (0309). One it has no price for comes over all the same: the customer is waiting. */
async function bringParts(tx: TransactionSql, u: Who, t: { id: string; ticket_no: string; device: string; location_id: string }, docDate: string) {
  const rows = await tx`select from_location_id as at, item_id as "itemId", qty::float as qty, phone_price::float as price from repair_line where ticket_id = ${t.id} and from_location_id is not null order by line_no`;
  for (const at of new Set(rows.map((r) => r.at as string))) {
    await postBranchSale(tx, u, { fromId: at, toId: t.location_id, docDate, memo: `Parts for repair ${t.ticket_no}, ${t.device}`, reference: t.ticket_no, lines: rows.filter((r) => r.at === at) as never });
  }
  await tx`update repair_line set from_location_id = null where ticket_id = ${t.id}`;
}

// ------------------------------------------ finishing, paying, handing over --

export type Settle = {
  ticketId: string;
  /** The repair is done: with `notRepaired`, nothing is charged. */
  finish?: boolean; notRepaired?: boolean;
  /** Who repaired it, said as it is finished. Left out: as it is on the ticket. */
  technician?: string;
  /** The customer takes the phone now. */
  take?: boolean;
  tenders: TenderIn[];
  /** Paid back out of what they left with us. */
  back?: TenderIn | null;
  /** When the rest is promised, if they take the phone without paying it all. */
  dueDate?: string | null;
};

/** Finish the repair, take or give back money and hand the phone over: any of them, in one go. */
export async function settleRepair(tx: TransactionSql, u: Who, s: Settle, tr: Tr): Promise<{ no: string; invoice: { id: string; no: string } | null; receipt: string | null }> {
  const t = await lockTicket(tx, u.companyId, s.ticketId);
  const co = u.companyId, day = await today(tx);
  if (s.finish && !t.finished_at) {
    await tx`update repair_ticket set finished_at = now(), finished_by = ${u.id}, not_repaired = ${!!s.notRepaired}, technician = ${s.technician === undefined ? t.technician : s.technician || null} where id = ${t.id}`;
    t.finished_at = new Date(); t.not_repaired = !!s.notRepaired;
  }
  if (s.take && !t.finished_at) throw new Error("Mark the repair finished first, then hand the phone over.");
  const tenders = await tendersFor(tx, co, t.location_id, s.tenders, tr);
  const paid = money(tenders.reduce((n, p) => n + p.amount, 0));
  let bill = await invoiceOf(tx, t.id);
  const charge = await chargeOf(tx, t.id), total = chargeTotal(charge);
  const deposits = await depositsOf(tx, t.id), held = money(deposits.reduce((n, d) => n + d.amount, 0));
  const { left } = repairMoney({ charge: total, held, owed: bill?.owed ?? null, finished: !!t.finished_at, notRepaired: t.not_repaired });
  let receipt: string | null = null;

  if (t.finished_at && paid > left + 0.005) {
    throw new Error(left > 0 ? `There is ${left.toLocaleString("en-US")} left to pay, and ${paid.toLocaleString("en-US")} was typed.` : "Nothing is left to pay on this repair.");
  }
  if (t.finished_at && !t.not_repaired && !bill && total <= 0 && charge.parts.length) {
    throw new RepairStop("Parts were fitted but nothing is charged. Put a price on them, or take them off here and give them out as free goods.", { label: "Give free goods", href: "/inventory/give-free" });
  }

  if (bill) {
    // Already billed: ordinary payments against the invoice, then what they left with us.
    for (const p of tenders) {
      const r = await postCustomerReceipt({ companyId: co, partnerId: t.partner_id, docDate: day, cashAccountId: p.channel.accountId as string, locationId: t.location_id,
        allocations: [{ invoiceId: bill.id, amount: p.amount }], memo: `Payment against ${bill.no}` }, tx) as { id: string };
      await stampReceipt(tx as never, r.id, p.channel.id, p.reference, u.id);
      receipt = r.id;
    }
    await applyWithInvoice(tx, { companyId: co, invoiceId: bill.id, docDate: day }, deposits);
  } else if (t.finished_at && !t.not_repaired && total > 0 && (s.take || paid >= left - 0.005)) {
    // Finished and paid, or finished and going home: this is the sale.
    const owing = money(left - paid), [first, ...rest] = tenders, onDeposit = Math.min(held, total);
    if (owing > 0.005 && !s.dueDate) throw new Error("Choose the day they will pay the rest.");
    // Every number this draws, locked before the first journal entry takes one.
    await claimNumberSeries(tx, co, day, ["STOCK_TRANSFER", "REPAIR_INVOICE", "CUSTOMER_RECEIPT", "ADVANCE_APPLICATION"]);
    await bringParts(tx, u, t as never, day);
    const sale = await postRetailSale({
      companyId: co, partnerId: t.partner_id, locationId: t.location_id, docDate: day, dueDate: owing > 0.005 ? s.dueDate! : day,
      paymentType: tenders.length === 1 && paid >= total - 0.005 ? "CASH" : "CREDIT",
      // The customer was told this price: tax is inside it, and no discount or offer changes it.
      priceIncludesTax: true, agreedPrices: true,
      numbering: "REPAIR_INVOICE", memo: `Repair ${t.ticket_no}, ${t.device}`, reference: t.ticket_no,
      lines: (await tx`select item_id as "itemId", qty::float as qty, price::float as "unitPrice" from repair_line where ticket_id = ${t.id} order by line_no`) as never,
      cashIn: first?.amount ?? 0, cashAccountId: first?.channel.accountId ?? null,
      paidBesides: money(rest.reduce((n, p) => n + p.amount, 0) + onDeposit),
    }, tx) as { id: string; docNo: string };
    if (first) {
      const [r] = await tx`select id from document where source_document_id = ${sale.id} and doc_type = 'CUSTOMER_RECEIPT'`;
      await stampReceipt(tx as never, r.id, first.channel.id, first.reference, u.id);
    }
    await postMoreTenders(tx as never, { companyId: co, partnerId: t.partner_id, locationId: t.location_id, docDate: day, id: sale.id, docNo: sale.docNo, userId: u.id }, rest);
    await applyWithInvoice(tx, { companyId: co, invoiceId: sale.id, docDate: day }, deposits);
    await tx`update document set repair_id = ${t.id}, created_by_id = ${u.id}, posted_by_id = ${u.id} where id = ${sale.id}`;
    await earnPoints(tx, { companyId: co, partnerId: t.partner_id, saleId: sale.id, docNo: sale.docNo, docDate: day, locationId: t.location_id, base: total });
    bill = await invoiceOf(tx, t.id);
  } else if (tenders.length) {
    await takeDeposits(tx, u, t as never, tenders, day);
  }

  if (s.back && Number(s.back.amount) > 0) await giveBack(tx, u, t as never, s.back, day, tr);
  if (s.take && !t.collected_at) await tx`update repair_ticket set collected_at = now(), collected_by = ${u.id} where id = ${t.id}`;
  return { no: t.ticket_no, invoice: bill && { id: bill.id, no: bill.no }, receipt };
}

/** Pays back what is left of the deposits, newest first, never more than is over. */
async function giveBack(tx: TransactionSql, u: Who, t: { id: string; finished_at: Date | null; not_repaired: boolean; ticket_no: string }, give: TenderIn, day: string, tr: Tr) {
  const bill = await invoiceOf(tx, t.id), deposits = await depositsOf(tx, t.id);
  const { back } = repairMoney({ charge: chargeTotal(await chargeOf(tx, t.id)), held: money(deposits.reduce((n, d) => n + d.amount, 0)), owed: bill?.owed ?? null, finished: !!t.finished_at, notRepaired: t.not_repaired });
  let left = money(Number(give.amount));
  if (left > back + 0.005) throw new Error(back > 0 ? `Only ${back.toLocaleString("en-US")} can be given back.` : t.finished_at ? "Nothing is left to give back." : "Mark the repair finished, or not repaired, before giving money back.");
  for (const d of deposits.reverse()) {
    const amount = money(Math.min(d.amount, left));
    if (!(amount > 0)) continue;
    const r = await refundReturn(tx, u.companyId, u.id, d.id, day, { channelId: give.channelId, amount, reference: give.reference ?? null, accountId: give.accountId }, tr);
    await tx`update document set repair_id = ${t.id}, memo = ${`Given back for repair ${t.ticket_no}`} where id = ${r.id}`;
    left = money(left - amount);
  }
}

/** Takes the last step back. Never undoes money: a posted invoice is voided on its own page, where everyone can see it. */
export async function undoStep(tx: TransactionSql, companyId: string, ticketId: string): Promise<void> {
  const t = await lockTicket(tx, companyId, ticketId), bill = await invoiceOf(tx, ticketId);
  if (!t.finished_at) throw new Error("This phone is still being repaired: there is no step to undo.");
  if (bill && (!t.collected_at || bill.owed > 0.005)) {
    throw new RepairStop(`Invoice ${bill.no} is already made. Void it first, then undo this step.`, { label: `Open ${bill.no}`, href: `/documents/${bill.id}?void=1` });
  }
  if (t.collected_at) await tx`update repair_ticket set collected_at = null, collected_by = null where id = ${ticketId}`;
  else await tx`update repair_ticket set finished_at = null, finished_by = null, not_repaired = false where id = ${ticketId}`;
}

// ------------------------------------------------------------- what pages read --

export type RepairRow = {
  id: string; no: string; state: RepairState; partnerId: string; customer: string; code: string; phone: string | null; device: string; damage: string[]; problem: string | null;
  takenIn: string; days: number; charge: number; left: number; back: number; notRepaired: boolean; place: string; owedAfter: boolean; technician: string | null;
};

/**
 * Every phone still here, and the last handed over.
 * shortcut: the newest 300 handed over in one read; page it when a shop looks further back than that.
 */
export async function repairList(companyId: string, locs: string[] | null): Promise<RepairRow[]> {
  const rows = await sql`
    with t as (
      (select * from repair_ticket where company_id = ${companyId} and collected_at is null ${locs ? sql`and location_id = any(${locs}::uuid[])` : sql``})
      union all
      (select * from repair_ticket where company_id = ${companyId} and collected_at is not null ${locs ? sql`and location_id = any(${locs}::uuid[])` : sql``} order by collected_at desc limit 300)
    ), held as (
      select d.repair_id, sum(v.available)::float as v from v_partner_advance v join document d on d.id = v.payment_id
       where v.company_id = ${companyId} and d.repair_id is not null group by 1
    )
    select t.id, t.ticket_no as no, t.partner_id, p.name as customer, p.code, p.phone, t.device, t.damage, t.problem, t.not_repaired, t.technician,
           t.finished_at is not null as finished, t.collected_at is not null as collected, ${iso(sql`t.taken_in_at`)} as taken_in,
           greatest(0, extract(day from now() - coalesce(t.finished_at, t.taken_in_at)))::int as days,
           coalesce(b.name, l.name) as place, coalesce(h.v, 0) as held, inv.id as invoice_id, inv.total as billed,
           coalesce((select sum(x.qty * x.price) from repair_line x where x.ticket_id = t.id), 0)::float as charge
      from t join business_partner p on p.id = t.partner_id join location l on l.id = t.location_id left join location b on b.id = l.parent_id
      left join held h on h.repair_id = t.id
      left join lateral (select d.id, d.gross_total::float as total from document d where d.repair_id = t.id and ${isLive(sql)} order by d.created_at desc limit 1) inv on true
     order by t.taken_in_at desc`;
  const owed = await owedOn(rows.flatMap((r) => (r.invoice_id ? [r.invoice_id as string] : [])));
  return rows.map((r) => {
    const m = repairMoney({ charge: r.charge, held: r.held, owed: r.invoice_id ? owed.get(r.invoice_id) ?? 0 : null, finished: r.finished, notRepaired: r.not_repaired });
    return { id: r.id, no: r.no, partnerId: r.partner_id, customer: r.customer, code: r.code, phone: r.phone, device: r.device, damage: r.damage, problem: r.problem, takenIn: r.taken_in, days: r.days,
      charge: r.not_repaired ? 0 : r.billed ?? r.charge, ...m, notRepaired: r.not_repaired, place: r.place, technician: r.technician, owedAfter: r.collected && m.left > 0.005,
      state: repairState({ finished: r.finished, collected: r.collected, left: m.left }) };
  });
}

export type RepairEvent = { at: string; by: string | null; kind: "TAKEN_IN" | "DEPOSIT" | "FINISHED" | "NOT_REPAIRED" | "INVOICE" | "PAYMENT" | "GIVEN_BACK" | "COLLECTED"; amount?: number; how?: string | null; doc?: { id: string; no: string } };
export type PartLine = { itemId: string; code: string; name: string; unit: string; qty: number; price: number; /** How many it can have here; null for a service. */ free: number | null;
  /** How many the shop its parts come from can give, and what one costs this counter: that shop's price, or what was last paid for one already here. */ there: number; phonePrice: number | null };
export type RepairTicket = RepairDetails & {
  id: string; no: string; state: RepairState; finished: boolean; notRepaired: boolean; takenIn: string; takenBy: string | null; locationId: string; place: string; branchId: string;
  /** The shop this counter's parts come from, or null: only its own shelf. */
  partsFrom: string | null;
  customer: { id: string; code: string; name: string; phone: string | null };
  fee: number; parts: PartLine[]; total: number; invoice: { id: string; no: string } | null; paid: number; held: number; left: number; back: number; events: RepairEvent[];
};

export async function getRepair(companyId: string, ticketId: string, locs: string[] | null): Promise<RepairTicket | null> {
  const [t] = await sql`
    select t.*, ${iso(sql`t.taken_in_at`)} as taken_at, ${iso(sql`t.finished_at`)} as done_at, ${iso(sql`t.collected_at`)} as out_at, p.code, p.name, p.phone, coalesce(b.id, l.id) as branch_id,
           case when b.id is null then l.name else b.name || ' · ' || l.name end as place, u1.name as in_by, u2.name as done_by, u3.name as out_by
      from repair_ticket t join business_partner p on p.id = t.partner_id join location l on l.id = t.location_id left join location b on b.id = l.parent_id
      left join app_user u1 on u1.id = t.taken_in_by left join app_user u2 on u2.id = t.finished_by left join app_user u3 on u3.id = t.collected_by
     where t.id = ${ticketId} and t.company_id = ${companyId} ${locs ? sql`and t.location_id = any(${locs}::uuid[])` : sql``}`;
  if (!t) return null;
  const [bill, from] = await Promise.all([invoiceOf(sql, ticketId), partsFrom(sql, companyId, t.location_id)]);
  const [lines, deposits, docs] = await Promise.all([
    // Once billed, the invoice is what counts: it may have been corrected since.
    bill ? sql`select i.id as "itemId", i.code, i.name, u.code as unit, i.is_stocked as stocked, sum(l.base_qty)::float as qty, (sum(l.gross_amount) / nullif(sum(l.base_qty), 0))::float as price,
                      (select min(x.phone_price) from repair_line x where x.ticket_id = ${ticketId} and x.item_id = i.id)::float as "phonePrice"
                 from document_line l join item i on i.id = l.item_id join uom u on u.id = i.base_uom_id where l.document_id = ${bill.id} group by i.id, i.code, i.name, u.code, i.is_stocked order by min(l.line_no)`
         : sql`select i.id as "itemId", i.code, i.name, u.code as unit, i.is_stocked as stocked, l.qty::float as qty, l.price::float as price, l.phone_price::float as "phonePrice"
                 from repair_line l join item i on i.id = l.item_id join uom u on u.id = i.base_uom_id where l.ticket_id = ${ticketId} order by l.line_no`,
    depositsOf(sql, ticketId),
    // A payment shows what it paid of this invoice, not all it was for.
    sql`select d.id, d.doc_no as no, d.doc_type as type, d.repair_id is not null as own, coalesce(case when d.repair_id is null then x.amount end, d.gross_total)::float as amount, ${iso(sql`d.posted_at`)} as at, u.name as by, c.name as how
          from document d left join app_user u on u.id = d.posted_by_id left join payment_channel c on c.id = d.payment_channel_id
          left join (select payment_id, sum(amount) as amount from payment_allocation where invoice_id = ${bill?.id ?? null} group by 1) x on x.payment_id = d.id
         where d.company_id = ${companyId} and d.status = 'POSTED' and d.reverses_document_id is null and (d.repair_id = ${ticketId} or x.payment_id is not null) and d.doc_type <> 'ADVANCE_APPLICATION'
         order by d.posted_at, d.doc_no`,
  ]);
  const parts = lines.filter((l) => l.code !== FEE_CODE), ids = parts.filter((p) => p.stocked).map((p) => p.itemId as string);
  const [free, there] = await Promise.all([t.location_id, from?.id].map((at) => (bill || !ids.length || !at ? new Map<string, number>() : freeParts(companyId, at, ids, ticketId))));
  const fee = lines.find((l) => l.code === FEE_CODE)?.price ?? 0;
  const total = bill ? bill.total : t.not_repaired ? 0 : chargeTotal({ fee, parts: parts as never });
  const held = money(deposits.reduce((n, d) => n + d.amount, 0));
  const m = repairMoney({ charge: total, held, owed: bill?.owed ?? null, finished: !!t.finished_at, notRepaired: t.not_repaired });
  const events: RepairEvent[] = [
    { at: t.taken_at, by: t.in_by, kind: "TAKEN_IN" },
    ...docs.map((d): RepairEvent => ({ at: d.at, by: d.by, amount: d.amount, how: d.how, doc: { id: d.id, no: d.no },
      kind: d.type === "SALES_INVOICE" ? "INVOICE" : d.type === "CUSTOMER_REFUND" ? "GIVEN_BACK" : d.own ? "DEPOSIT" : "PAYMENT" })),
    ...(t.done_at ? [{ at: t.done_at, by: t.done_by, kind: t.not_repaired ? "NOT_REPAIRED" : "FINISHED" } as RepairEvent] : []),
    ...(t.out_at ? [{ at: t.out_at, by: t.out_by, kind: "COLLECTED" } as RepairEvent] : []),
  ];
  // Same press, same second: in the order they happen at the counter.
  const order = ["TAKEN_IN", "DEPOSIT", "FINISHED", "NOT_REPAIRED", "INVOICE", "PAYMENT", "GIVEN_BACK", "COLLECTED"];
  events.sort((a, b) => a.at.localeCompare(b.at) || order.indexOf(a.kind) - order.indexOf(b.kind));
  return {
    id: t.id, no: t.ticket_no, state: repairState({ finished: !!t.finished_at, collected: !!t.collected_at, left: m.left }), finished: !!t.finished_at, notRepaired: t.not_repaired,
    device: t.device, colour: t.colour ?? "", imei: t.imei ?? "", damage: t.damage, problem: t.problem ?? "", leftWith: t.left_with, warranty: t.warranty, note: t.note ?? "", technician: t.technician ?? "",
    takenIn: t.taken_at, takenBy: t.in_by, locationId: t.location_id, place: t.place, branchId: t.branch_id, partsFrom: from?.name ?? null, customer: { id: t.partner_id, code: t.code, name: t.name, phone: t.phone },
    fee, parts: parts.map((p) => ({ itemId: p.itemId, code: p.code, name: p.name, unit: p.unit, qty: p.qty, price: money(p.price), free: p.stocked ? free.get(p.itemId) ?? 0 : null, there: there.get(p.itemId) ?? 0, phonePrice: p.phonePrice })),
    total, invoice: bill && { id: bill.id, no: bill.no }, held, ...m, paid: money(bill ? bill.total - bill.owed : held), events,
  };
}

/** The other branch's warehouse this counter's parts come from (Settings, Branches & warehouses), or null: only its own shelf. */
async function partsFrom(db: Db, companyId: string, locationId: string): Promise<{ id: string; name: string } | null> {
  const [f] = await db`
    select f.id, coalesce(b.name, f.name) as name from location l join company c on c.id = l.company_id
      join location f on f.id = (c.features #>> array['repairs_at', coalesce(l.parent_id, l.id)::text])::uuid and f.company_id = c.id and f.is_active
      left join location b on b.id = f.parent_id
     where l.id = ${locationId} and c.id = ${companyId}`;
  return (f as unknown as { id: string; name: string }) ?? null;
}

/** Where this person may take phones in: the warehouses of the branches that repair (0305). */
export async function repairPlaces(user: SessionUser) {
  const [places, [c]] = await Promise.all([outPlaces(user), sql`select features from company where id = ${user.companyId}`]);
  return places.filter((p) => repairsHere(c as { features: CompanyFeatures }, p.branchId));
}

/** Names of whoever repaired phones here lately, to pick from instead of typing. */
export async function technicians(companyId: string): Promise<string[]> {
  return (await sql`select technician as name from repair_ticket where company_id = ${companyId} and technician is not null group by 1 order by max(taken_in_at) desc limit 8`).map((r) => r.name as string);
}

/** How many of these this ticket can have at a warehouse: on hand less what others hold. */
async function freeParts(companyId: string, locationId: string, ids: string[], ticketId: string, db: Db = sql): Promise<Map<string, number>> {
  const [stock, held] = await Promise.all([
    db`select id, fn_qty_on_hand(${companyId}, id, ${locationId})::float as n from item where id = any(${ids}::uuid[])`,
    getReservedQty(companyId, ids, db as typeof sql, ticketId),
  ]);
  return new Map(stock.map((s) => [s.id as string, Math.max(0, s.n - held.filter((h) => h.location_id === locationId && h.item_id === s.id).reduce((n, h) => n + Number(h.reserved_qty), 0))]));
}

/** One press, one result: pressed twice, or sent again after a lost connection, it is done once. Null when it was done already. */
export async function once<T>(companyId: string, key: string, run: (tx: TransactionSql) => Promise<T>): Promise<T | null> {
  return sql.begin(async (tx) => {
    const [mine] = await tx`insert into posting_attempt (company_id, key) values (${companyId}, ${"REPAIR:" + key}) on conflict do nothing returning key`;
    return mine ? run(tx) : null;
  }) as Promise<T | null>;
}

/** Where this person last took a phone in: the screen opens there. */
export async function lastPlace(companyId: string, userId: string | null): Promise<string | null> {
  const [t] = userId ? await sql`select location_id from repair_ticket where company_id = ${companyId} and taken_in_by = ${userId} order by taken_in_at desc limit 1` : [];
  return t?.location_id ?? null;
}

/** What can be fitted: counted goods on this shelf, and on the shelf its parts come from (`at` says whose). Never a phone sold by its IMEI. */
export async function partsHere(companyId: string, locationId: string): Promise<{ id: string; code: string; name: string; at: string | null }[]> {
  const from = await partsFrom(sql, companyId, locationId);
  return (await sql`
    select i.id, i.code, i.name, case when not bool_or(s.location_id = ${locationId}) then ${from?.name ?? null}::text end as at from v_stock_on_hand s join item i on i.id = s.item_id
     where s.company_id = ${companyId} and s.location_id = any(${[locationId, ...(from ? [from.id] : [])]}::uuid[]) and s.qty_on_hand > 0 and i.is_active and i.identity = 'NONE'
     group by i.id, i.code, i.name order by i.name, i.code`) as unknown as { id: string; code: string; name: string; at: string | null }[];
}

/** One part for the list: what it sells for to this customer here, and how many this repair can have. */
export async function partFor(companyId: string, ticketId: string, itemId: string): Promise<PartLine | null> {
  const [t] = await sql`select location_id, partner_id from repair_ticket where id = ${ticketId} and company_id = ${companyId}`;
  const [i] = t ? await sql`select i.id, i.code, i.name, u.code as unit from item i join uom u on u.id = i.base_uom_id where i.id = ${itemId} and i.company_id = ${companyId} and i.is_stocked and i.identity = 'NONE'` : [];
  if (!i) return null;
  const from = await partsFrom(sql, companyId, t.location_id);
  const [free, facts, there, shop, bought] = await Promise.all([freeParts(companyId, t.location_id, [itemId], ticketId), priceFacts(companyId, [itemId], t.partner_id, t.location_id),
    from ? freeParts(companyId, from.id, [itemId], ticketId) : null, from ? priceFacts(companyId, [itemId], null, from.id) : null, from ? lastBought(companyId, t.location_id, [itemId]) : null]);
  return { itemId, code: i.code, name: i.name, unit: i.unit, qty: 1, price: facts.get(itemId)?.price ?? 0, free: free.get(itemId) ?? 0, there: there?.get(itemId) ?? 0, phonePrice: ((free.get(itemId) ?? 0) >= 1 ? bought?.get(itemId) : shop?.get(itemId)?.price) ?? null };
}
