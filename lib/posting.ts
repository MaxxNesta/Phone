import { noFiscalYear } from "./fiscal-year";
import { takePicks, type BatchPick } from "./batch-pick";
import { currentActor } from "./actor";
import { assetAtCutover, openingThrough } from "./opening-assets";
import { imeiProblem, lookupKeys } from "./imei";
import { todayLocal } from "@/lib/format";
import type { Sql, TransactionSql } from "postgres";
import { sql } from "./db";
import { stockMoved } from "./category-tracking";
import { landedOn } from "./landed-cost";
import { planVoidIn, type VoidBlocker } from "./void";
import { applyOffers, offersOn, tierOf } from "./offers";
import { priceLines, pricePurchaseLines, allocateFreeUnits, spreadByWeight, roundMoney, type VolumeBand, type LineDiscounts } from "./discount";

// The posting engine.
//
// A document describes what happened. This turns that into journal entries
// and stock movements, resolving every GL account from the item group, the
// partner, and the posting rules — never from anything the caller passed in.
//
// Everything for one document happens in a single transaction. If the ledger
// would not balance, or stock would go negative, or the period is closed, the
// whole thing rolls back and no document exists.

export type InvoiceLine = {
  itemId: string;
  /** As typed, in `uomId` — cartons on a line typed in cartons. */
  qty: number;
  /** The unit the quantity is in. Left unset it is the item's own unit. */
  uomId?: string | null;
  /**
   * The lot, for a purchase invoice that receives the goods as it posts.
   * Ignored on a sale, which names what it takes in `batches`.
   */
  batchNo?: string | null;
  expiryDate?: string | null;
  /**
   * A purchase bill that takes the goods in: how many arrived bad, in base
   * units (or which serials). All are billed and received; these go straight
   * on to quarantine as a fault report (0224), and back from there.
   */
  faulty?: { qty: number; serials?: string[]; reason: string; outcome: "REPLACE" | "CREDIT" } | null;
  /** A sale whose goods leave with it: the batches chosen, in base units. Unset, the earliest expiry goes first. */
  batches?: BatchPick[];
  /**
   * The list price. Discounts are NOT netted into it by the caller — the
   * engine applies them, so the invoice can record which part of a reduction
   * was typed and which was earned. A browser that nets them first leaves the
   * server unable to tell the two apart, and unable to check either.
   */
  unitPrice: number;
  /** The discount typed on this line, in percent. */
  discountPct?: number;
  /**
   * The same discount typed as money rather than as a rate. Where it is
   * given it decides the line's discount and the percentage is derived
   * from it; the ledger treats the two identically, because what reaches
   * Sales Discount is gross less net either way.
   */
  discountAmount?: number | null;
  /**
   * Which commercial tax applies to this line. Left unset, the line is
   * taxed at the company's NONE code — which is what every document posted
   * before tax existed carried, so nothing already in the ledger changes
   * meaning.
   */
  taxCodeId?: string | null;
  focReasonId?: string | null;
  /** A free line given under a buy-and-get offer (0271); checked against what the sale earned. */
  promotionId?: string | null;

  /** Purchase side: which goods-receipt line this bills. Optional — when it
   *  is absent the receipt's lines for that item are matched oldest first —
   *  but naming it is what keeps two receipt lines of the same item at
   *  different costs from being settled at the wrong one. */
  sourceLineId?: string | null;

  /** Sales side: which pool this line's stock comes from. Owned and
   *  consigned stock are separate FIFO pools that never blend into one
   *  another — defaults to OWNED, and CONSIGNMENT never falls back to
   *  owned stock if there is not enough consigned to cover it. */
  source?: "OWNED" | "CONSIGNMENT";
  /** Whose consigned goods. Only read when source is CONSIGNMENT. */
  consignorId?: string | null;
  /** Why this line took the other owner's units than the shop's rule (0262). */
  sourceReason?: string | null;

  /**
   * The units being sold, where the item keeps an identity per unit.
   *
   * Carried on the invoice because that is where a counter sale is written —
   * one act, and the delivery it composes is not somewhere anybody types. The
   * invoice hands them on; the delivery is where they are checked against the
   * shelf and recorded as gone.
   */
  serials?: string[];
  /** Secondhand buyback: these IMEIs may have been ours before (see FulfillmentLine). */
  reacquire?: boolean;

  /** Customer warranty on this line, in months. Defaults to the item's. */
  warrantyMonths?: number | null;

  /** Per-unit detail where a purchase invoice receives the goods itself. */
  unitDetails?: UnitDetail[];
};

export type InvoiceInput = {
  /**
   * The currency the prices are in, and kyat per unit of it. Purchases only:
   * a yuan bill is entered in yuan and posted in kyat at this rate (or the
   * rate on file for the day). Left unset, everything is in kyat.
   */
  currency?: string | null;
  exchangeRate?: number | null;
  companyId: string;
  partnerId: string;
  locationId: string;
  /**
   * Set only when this posting is a new version of an existing document: it
   * keeps that document's number and takes the next version under it. Left
   * unset — which is every ordinary posting — the number comes from the
   * series as it always has.
   */
  amendOf?: AmendIdentity | null;
  docDate: string;
  dueDate: string | null;
  memo?: string | null;
  reference?: string | null;
  /**
   * True when the unit prices already contain the tax, so it is extracted
   * from the price rather than added to it. The counter price in a Myanmar
   * shop is usually tax-inclusive; a wholesale quote usually is not.
   */
  priceIncludesTax?: boolean;
  /**
   * Purchases: the supplier's discount on the whole bill, as a rate or an
   * amount (in the bill's currency). Applied after each line's own discount
   * and spread over the lines (lib/discount.ts › pricePurchaseLines).
   */
  billDiscountPct?: number | null;
  billDiscountAmount?: number | null;
  lines: InvoiceLine[];
};

export type SalesInvoiceInput = InvoiceInput & {
  salesmanId?: string | null;
  /** Numbered on its own series, SV, instead of the shop's DS (a repair, 0305). */
  numbering?: "REPAIR_INVOICE";
  /**
   * The voucher discount on the whole sale (2026-12-02), as a rate or an
   * amount; the amount wins when both are given. Spread over the lines after
   * their own discounts (lib/discount.ts › priceLines) and kept on the
   * document as typed (voucher_discount_amount).
   */
  voucherDiscountPct?: number | null;
  voucherDiscountAmount?: number | null;
  /**
   * The till's sale (0271): apply the offers in force and the customer's
   * member tier discount, worked out here from company data. Left off, which
   * is every import, amendment and older screen, nothing is repriced.
   */
  retailPerks?: boolean;
  /** The prices were agreed with the customer before posting (a repair, 0304): no quantity discount on top. */
  agreedPrices?: boolean;
  /** With retailPerks: priced as for a customer with no tier, because the till
   *  sold offline and could not see one, and the receipt is what was paid. */
  memberTierUnknown?: boolean;
  /** COD: credit in the books, collected at the door by the shop's driver (0230). */
  paymentType?: "CASH" | "CREDIT" | "COD";
  /** COD carried by a courier company rather than the shop's driver (0232). */
  courierId?: string | null;
  /** Or by the shop's own driver (0233). */
  driverId?: string | null;
  /**
   * Cash on delivery, owed and earned only as parcels are handed over and paid
   * (0233). The invoice posts nothing: its lines wait as held, and each
   * handover bills what it hands over.
   */
  codOnHandover?: boolean;

  /** Someone confirmed the goods physically exist though the ERP records
   *  none. Reaches the delivery this voucher posts alongside the invoice. */
  allowNegativeStock?: boolean;
  /**
   * Why the confirmer believes the goods are there when the books say they
   * are not. Required by the engine wherever the posting would create or
   * deepen negative stock — a confirmation without one is a click, not a
   * statement, and the difference between a delivery that is fine and a loss
   * nobody has noticed lives in this sentence.
   */
  negativeStockReason?: string | null;

  /** Goods leave later. When true, this invoice posts revenue only — no
   *  delivery is created, and stock doesn't move until one is. */
  toDeliver?: boolean;

  /**
   * Counter retail: the customer takes the goods as the invoice posts, so the
   * invoice itself moves the stock and carries cost of sales in its own
   * entry — Dr COGS / Cr Inventory beside Dr Cash/AR / Cr Revenue. No
   * delivery and no goods-shipped-not-invoiced. Set by postRetailSale.
   */
  issueStock?: boolean;

  /**
   * Which column of the price list filled these prices. Recorded on the
   * document as what was applied, never enforced — the line's own price is
   * what was charged, whatever the list says afterwards.
   */
  priceLevelId?: string | null;

  /**
   * Sold at purchase price (0295): every stocked line is charged the cost of
   * the units leaving. The engine works the prices out itself and refuses the
   * sale when the ones sent differ.
   */
  atCost?: boolean;

  /** Somebody has decided to sell past this customer's credit limit. */
  allowOverCreditLimit?: boolean;
  /** Why. Required by the engine whenever the limit is actually breached. */
  creditOverrideReason?: string | null;

  /** Taken at the counter. Creates a receipt document allocated to this invoice. */
  cashIn?: number;
  cashAccountId?: string | null;
  /** Taken now as well, by other payment methods: the caller posts each as its own receipt in this transaction. */
  paidBesides?: number;

  /**
   * Delivery charged to the customer, posted as Dr AR / Cr delivery income
   * rather than as revenue on the goods. Left undefined on an invoice that
   * bills a delivery, the delivery's own fee is billed instead, so the charge
   * entered when the goods went out is not silently dropped.
   */
  deliveryFee?: number;
};

/** An order commits nothing — no stock movement, no ledger entry. */
export type OrderLine = {
  itemId: string; qty: number; unitPrice?: number;
  /**
   * The unit the quantity is in. Left unset it is the item's own unit,
   * which is every order written before packs reached this document.
   *
   * An order is a promise about goods, and "ten" means nothing without it:
   * ten cartons and ten pieces are different promises. The receipt that
   * answers this order reads the unit from here, so a line ordered in
   * cartons is received in cartons.
   */
  uomId?: string | null;
  /**
   * The line of the previous version this one replaces, where this posting is
   * a correction. Set only by the correction path, which is the only place
   * that knows it — everything downstream reads the recorded answer rather
   * than inferring one from item or position.
   */
  supersedesLineId?: string | null;
};
export type OrderInput = {
  companyId: string;
  partnerId: string;
  locationId: string;
  /**
   * Set only when this posting is a new version of an existing document: it
   * keeps that document's number and takes the next version under it. Left
   * unset — which is every ordinary posting — the number comes from the
   * series as it always has.
   */
  amendOf?: AmendIdentity | null;
  docDate: string;
  dueDate?: string | null;
  memo?: string | null;
  reference?: string | null;
  /** A purchase order may be placed in the supplier's currency. Blank is kyat;
   *  a blank rate takes the one on file for the order date. */
  currency?: string | null;
  exchangeRate?: number | null;
  lines: OrderLine[];
};

export type UnitDetail = {
  serial: string; imei2?: string | null; deviceSerial?: string | null;
  supplierWarrantyMonths?: number | null; notes?: string | null;
};

/** A delivery or goods receipt line — unpriced on the sales side (the
 *  invoice carries price), priced on the purchase side (there is no
 *  separate purchase invoice line price to fall back on for valuation). */
export type FulfillmentLine = {
  itemId: string;
  /** As typed, in `uomId` — cartons on a line typed in cartons. */
  qty: number;
  /** The unit the quantity is in. Left unset it is the item's own unit,
   *  which is what every line written before packs existed carries. */
  uomId?: string | null;
  focReasonId?: string | null;
  unitCost?: number;
  sourceLineId?: string | null;

  /**
   * The lot these goods arrived under, for an item that tracks batches, and
   * when that lot stops being sellable if it also tracks expiry. Required by
   * the engine for such an item: a layer with no batch cannot be named in a
   * recall, and the gap shows up at the worst possible moment.
   */
  batchNo?: string | null;
  expiryDate?: string | null;
  /** A delivery: the batches chosen, in base units. Unset, the earliest expiry goes first. */
  batches?: BatchPick[];

  /**
   * The units themselves, for an item whose every unit has an identity — a
   * handset's IMEI, a machine's serial. Required for such an item and
   * refused for any other: a line of twelve biscuits has nothing to name, and
   * accepting twelve strings for it would invite somebody to invent them.
   *
   * One per unit, so the count is the quantity. Not a convenience: a receipt
   * for twelve handsets with eleven IMEIs has lost a phone, and the moment to
   * discover that is while the box is open.
   */
  serials?: string[];
  /**
   * Secondhand buyback: a listed IMEI that has been ours before and has since
   * gone out (sold, returned to a supplier) comes back as the same unit, on a
   * new layer at this receipt's cost, its history kept. One still on a shelf
   * is refused — a phone cannot be in stock twice. Without this flag any
   * known IMEI is refused, as a new phone from a supplier never has history.
   */
  reacquire?: boolean;
  /**
   * Goods receipts only (docs/06 D-P7): these units arrived but were refused
   * — broken, wrong model, missing parts. They are received all the same, at
   * the same cost, because they are the supplier's goods in our hands and the
   * order counts them as arrived; but they land in the branch's quarantine
   * (0218), where nothing can sell them, until a return sends them back.
   * The receiver says what is wrong, and whether the supplier is to replace
   * them (the order expects them again once they go back) or credit them.
   * A line of ten with one broken is two lines: nine, and one rejected.
   */
  rejected?: { reason: string; outcome: "REPLACE" | "CREDIT" } | null;

  /** Optional per-unit detail for a received serial: IMEI 2, the maker's
   *  serial, supplier warranty. Keyed by the serial it describes. */
  unitDetails?: UnitDetail[];

  /**
   * The order line these goods also fulfil, when the document itself names
   * something else. A receipt matched to the invoice that billed for it can
   * only name one source, and it names the invoice — so without this the
   * purchase order behind them stays at nothing received and goes overdue
   * with the goods on the shelf. Validated on the way in like any other
   * allocation: same partner, same item, and only what is still outstanding.
   */
  orderLineId?: string | null;

  /** Which stock pool a delivery line draws from. See InvoiceLine.source —
   *  same rule, same reason: never blend owned and consigned FIFO. */
  source?: "OWNED" | "CONSIGNMENT";
  /** Whose consigned goods, when more than one consignor holds this item
   *  here. Ignored unless the source is CONSIGNMENT. */
  consignorId?: string | null;
};
export type FulfillmentInput = {
  /** Part of a cash-on-delivery sale (0230): the goods go out against payment at the door, not credit. */
  cod?: boolean;
  /**
   * The warehouse the ledger lines count in, when the stock leaves a bin
   * inside it (a COD handover leaves the Out for delivery bin, 0233). Branch
   * reports roll a line up one level, so a line at the bin would land on the
   * warehouse, not its branch.
   */
  journalLocationId?: string | null;
  /** Who carried it: the shop's driver or a courier company (0233). */
  driverId?: string | null;
  courierId?: string | null;
  /**
   * The currency the prices are in, and kyat per unit of it. Purchases only:
   * a yuan bill is entered in yuan and posted in kyat at this rate (or the
   * rate on file for the day). Left unset, everything is in kyat.
   */
  currency?: string | null;
  exchangeRate?: number | null;
  companyId: string;
  partnerId: string;
  locationId: string;
  docDate: string;
  /**
   * Someone confirmed the goods physically exist though the ERP records none.
   * Without it an issue exceeding recorded stock is refused, which is the
   * behaviour every caller gets by default.
   */
  allowNegativeStock?: boolean;
  /**
   * Why the confirmer believes the goods are there when the books say they
   * are not. Required by the engine wherever the posting would create or
   * deepen negative stock — a confirmation without one is a click, not a
   * statement, and the difference between a delivery that is fine and a loss
   * nobody has noticed lives in this sentence.
   */
  negativeStockReason?: string | null;
  /** Goods leaving on account can breach a limit as surely as an invoice. */
  allowOverCreditLimit?: boolean;
  creditOverrideReason?: string | null;
  memo?: string | null;
  reference?: string | null;
  sourceDocumentId?: string | null;
  /** When goods actually arrived, if more precise than docDate — receipts only, ignored for deliveries. */
  receivedAt?: string | null;
  /**
   * What the customer is charged for delivering the goods — deliveries only.
   * Recorded here because it is a fact about the delivery, but never posted
   * here: it becomes income on the sales invoice that bills this delivery.
   */
  deliveryFee?: number;
  lines: FulfillmentLine[];
};

export type JournalLine = {
  accountId: string;
  amount: number; // positive debit, negative credit — always in base (kyat)
  partnerId?: string | null;
  locationId?: string | null;
  /**
   * A line kept in a foreign currency — a payable in yuan. `fcAmount` is the
   * same signed figure in that currency; the rate stored is base over it.
   * Left unset, the line is in base and its amount is its own figure.
   */
  currency?: string | null;
  fcAmount?: number;
  /** What someone typed against this one line; lines that say different things stay apart. */
  memo?: string | null;
};

/** A document in a foreign currency: which, and kyat per unit of it. */
type Fx = { currency: string; rate: number };

/**
 * The currency and rate a purchase document is in. Null for the company's
 * own currency, which is every document that names none. A foreign one needs
 * a rate — the one given, or the latest MARKET rate on file for that date.
 */
async function resolveFx(
  tx: TransactionSql, companyId: string, currency: string | null | undefined,
  rate: number | null | undefined, docDate: string,
): Promise<Fx | null> {
  const [co] = await tx`select base_currency from company where id = ${companyId}`;
  const cur = (currency ?? "").trim().toUpperCase();
  if (!cur || cur === co.base_currency) return null;
  const [known] = await tx`select code from currency where code = ${cur}`;
  if (!known) throw new Error(`${cur} is not a currency this system knows`);
  let r = Number(rate ?? 0);
  if (!(r > 0)) {
    const [onFile] = await tx`
      select fn_exchange_rate(${companyId}, ${cur}, ${co.base_currency}, 'MARKET', ${docDate}::date) as r`;
    r = Number(onFile?.r ?? 0);
  }
  if (!(r > 0)) {
    throw new Error(`Enter the ${cur} rate for ${docDate} — how many ${co.base_currency} one ${cur} cost.`);
  }
  return { currency: cur, rate: r };
}

/** A base amount as the foreign figure it stands for. */
const toFc = (base: number, fx: Fx) => round4(base / fx.rate);

/** A foreign price in base, kept to four places like every other price here. */
const toBase = (fc: number, fx: Fx | null) => (fx ? round4(fc * fx.rate) : fc);

/** Whether an account is kept in this foreign currency — a yuan bank account. */
async function isFcAccount(tx: TransactionSql, accountId: string, fx: Fx) {
  const [a] = await tx`select currency from account where id = ${accountId}`;
  return a?.currency === fx.currency;
}

/**
 * What a foreign cash account holds (0249): the foreign money in it and the
 * kyat it cost. Spending from it takes that average, like stock, so the
 * account reaches nothing in both at once and the gain or loss is booked on
 * the day the money goes. The account row is locked first, so two payments
 * from the same drawer cannot both spend the same yuan.
 */
async function foreignHolding(tx: TransactionSql, accountId: string) {
  const [a] = await tx`select currency from account where id = ${accountId} for update`;
  const [h] = await tx`
    select coalesce(sum(amount) filter (where currency = ${a.currency}), 0)::float as fc,
           coalesce(sum(base_amount), 0)::float as cost
      from journal_line where account_id = ${accountId}`;
  return { currency: a.currency as string, fc: round4(Number(h.fc)), cost: round4(Number(h.cost)) };
}

/** Kyat for `units` of a holding at its average cost; all of it clears the cost exactly. */
function costOfUnits(h: { fc: number; cost: number }, units: number) {
  return units >= h.fc - 0.005 ? h.cost : round4((units * h.cost) / h.fc);
}

export function round4(n: number) {
  return Math.round(n * 10000) / 10000;
}

// -------------------------------------------------------- commercial tax --
//
// Tax charged on a sale is money held for the revenue department: it belongs
// in a liability, never in revenue, and the customer owes the gross. Tax paid
// on a purchase is creditable against it, so it is an asset until it is set
// off — book it to expense and the trader pays it twice.
//
// A line records both figures, and the document totals keep them apart:
// net_total is what was earned, tax_total what is held, gross_total what is
// owed. v_open_item ages the gross, which is what the customer actually has
// to pay.

type TaxRate = {
  id: string;
  code: string;
  rate: number;
  outputAccountId: string | null;
  inputAccountId: string | null;
};

/**
 * The codes, each carrying the rate it charged on `onDate`.
 *
 * A rate belongs to a date: the same code can be 5% in March and 6% in
 * September, and a document is taxed the way its own day was taxed. That is
 * what makes a backdated invoice, or a re-posted amendment of an old one,
 * come out at the rate it was originally raised at rather than today's.
 *
 * A code with no rate effective yet is left out entirely rather than treated
 * as zero — using it is refused below, because a tax nobody has set a rate
 * for is an unanswered question, not an exemption.
 */
async function loadTaxRates(
  tx: TransactionSql, companyId: string, onDate: string,
): Promise<{ byId: Map<string, TaxRate>; none: TaxRate | null }> {
  const rows = await tx`
    select t.id, t.code, t.output_account_id, t.input_account_id,
           fn_tax_rate_on(t.id, ${onDate}::date) as rate
      from tax_code t
     where t.company_id = ${companyId} and t.is_active
       and fn_tax_rate_on(t.id, ${onDate}::date) is not null`;
  const byId = new Map<string, TaxRate>();
  let none: TaxRate | null = null;
  for (const r of rows as unknown as {
    id: string; code: string; rate: string;
    output_account_id: string | null; input_account_id: string | null;
  }[]) {
    const t: TaxRate = {
      id: r.id, code: r.code, rate: Number(r.rate),
      outputAccountId: r.output_account_id, inputAccountId: r.input_account_id,
    };
    byId.set(t.id, t);
    if (t.rate === 0 && (!none || t.code === "NONE")) none = t;
  }
  return { byId, none };
}

/**
 * Split one line's money into what was earned and what is held as tax.
 *
 * `amount` is the line after every discount. Exclusive, the tax is added on
 * top; inclusive, it was already inside the price and comes back out — and
 * the two must never both happen to one figure, which is why the document
 * carries the flag rather than each line guessing.
 */
function splitTax(
  amount: number, rate: number, includesTax: boolean, scale: number,
): { net: number; tax: number } {
  if (rate === 0 || amount === 0) return { net: roundMoney(amount, scale), tax: 0 };
  if (includesTax) {
    const net = roundMoney(amount / (1 + rate / 100), scale);
    // The tax is the remainder, not a second rounding of the rate: that is
    // what keeps net + tax equal to the price on the shelf, to the kyat.
    return { net, tax: roundMoney(amount - net, scale) };
  }
  return { net: roundMoney(amount, scale), tax: roundMoney((amount * rate) / 100, scale) };
}

const taxNotEffective = (onDate: string) =>
  `That tax code is not active, or had no rate in force on ${onDate}. ` +
  `A rate applies from the date it starts, so a document dated before the ` +
  `first rate cannot use the code.`;

// -------------------------------------------------------- credit limits --
//
// What a customer may owe at once. NULL means nobody has set a limit; 0
// means no credit at all, which is a real answer and not the same thing.
//
// Exposure is money already outstanding plus goods that have gone out and
// not been billed — stock that has left is credit extended whether or not
// an invoice exists for it yet. Orders not yet delivered are excluded: a
// promise to deliver is not money at risk until the goods move.
//
// Going over stays possible, because it is a commercial decision made by
// somebody standing at the counter. What it cannot be is accidental.

type CreditStanding = {
  limit: number | null;
  exposure: number;
  outstanding: number;
  unbilled: number;
};

async function creditStanding(
  tx: TransactionSql, companyId: string, partnerId: string,
): Promise<CreditStanding> {
  const [row] = await tx`
    select credit_limit, outstanding, unbilled_deliveries, exposure
      from v_customer_credit
     where company_id = ${companyId} and partner_id = ${partnerId}`;
  return {
    limit: row?.credit_limit === null || row?.credit_limit === undefined
      ? null : Number(row.credit_limit),
    exposure: Number(row?.exposure ?? 0),
    outstanding: Number(row?.outstanding ?? 0),
    unbilled: Number(row?.unbilled_deliveries ?? 0),
  };
}

/**
 * Refuse a sale that takes a customer past what they may owe, unless
 * somebody has said to allow it and why.
 *
 * `adding` is what this document puts at risk — the gross of a credit
 * invoice, or the value of goods leaving on account. A cash sale adds
 * nothing: money changes hands as the goods do.
 *
 * Checked in the engine rather than in the form, so an import, a script or a
 * resent request meets the same rule. And the reason is required by the
 * breach, not by the flag: a document that is comfortably inside the limit
 * needs no confirmation even if one was offered.
 */
async function assertCreditLimit(
  tx: TransactionSql,
  companyId: string,
  partnerId: string,
  adding: number,
  input: { allowOverCreditLimit?: boolean; creditOverrideReason?: string | null },
): Promise<{ standing: CreditStanding; over: boolean }> {
  const standing = await creditStanding(tx, companyId, partnerId);

  /* A document that extends no credit is never blocked, however far over the
     line the customer already is. Cash at the counter is the case that
     matters: money and goods change hands together, so a customer who owes
     too much can still buy — and refusing that would stop the one kind of
     sale that reduces the problem. The gate is about what this document
     adds, not about what is already owed. */
  if (adding <= 0.0001) return { standing, over: false };

  const over = standing.limit !== null && standing.exposure + adding > standing.limit + 0.0001;
  if (!over) return { standing, over };

  const [p] = await tx`select code, name from business_partner where id = ${partnerId}`;
  const who = p ? `${p.code} (${p.name})` : "This customer";
  const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
  const detail =
    `${who} may owe ${fmt(standing.limit as number)} at once. ` +
    `Already outstanding ${fmt(standing.outstanding)}` +
    (standing.unbilled > 0 ? ` plus ${fmt(standing.unbilled)} delivered and not yet billed` : "") +
    `, and this one adds ${fmt(adding)} — ` +
    `${fmt(standing.exposure + adding - (standing.limit as number))} over.`;

  if (input.allowOverCreditLimit !== true) {
    throw new Error(
      `${detail} Take payment first, or approve going over the limit and say why.`
    );
  }
  if (!input.creditOverrideReason?.trim()) {
    throw new Error(
      `${detail} Approving it needs a reason: a confirmation without one records ` +
      `that somebody clicked, not what they knew.`
    );
  }
  return { standing, over };
}

/** The account a tax code posts to, and a readable refusal when it has none. */
function taxAccountFor(t: TaxRate, side: "output" | "input"): string {
  const id = side === "output" ? t.outputAccountId : t.inputAccountId;
  if (!id) {
    throw new Error(
      `Tax code ${t.code} charges ${t.rate}% but has no ${side} account set. ` +
      `Point it at one under Master data → Tax codes before using it.`
    );
  }
  return id;
}

// ------------------------------------------------------------- guards --
//
// Every number a caller hands this engine is checked here, not only in the
// server actions. Those parsers do filter qty > 0, but they are one entry
// point of several — an import, a CSV load, a background job, a test, a
// future API all call these functions directly, and none of them should have
// to remember the rule.
//
// What got through before this existed, both proven against a real database:
// a sales line of 100 units at -5,000 posted Dr AR -500,000 / Cr Revenue
// 500,000, which is a credit note wearing an invoice's clothes with no
// reversal behind it. A goods receipt at -5,000 was worse — 100 units on hand
// carrying -500,000 of value, and that negative unit cost then fed FIFO and
// every COGS posting drawn from the lot.
//
// Infinity was already refused, but by Postgres numeric overflow rather than
// by anything here, so the user saw a driver error instead of a reason.

/** "PURCHASE_INVOICE" -> "purchase invoice", for messages people read. */
function readable(docType: string): string {
  return docType.toLowerCase().replace(/_/g, " ");
}

function assertFinite(value: number, what: string): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${what} must be a number`);
  }
}

/**
 * Quantities and money on stock-moving lines.
 *
 * `signedQty` is for stock adjustments alone, where the sign carries meaning —
 * positive is stock found, negative is stock lost — so there the rule is only
 * that it cannot be zero.
 *
 * Zero prices stay legal everywhere: a free-of-charge line is a real quantity
 * at no charge, and the posting matrix sends its cost to promotion expense
 * rather than COGS.
 */
function assertLines(
  lines: ReadonlyArray<{ qty: number; unitPrice?: number | null; unitCost?: number | null }>,
  { signedQty = false }: { signedQty?: boolean } = {}
): void {
  lines.forEach((line, i) => {
    const at = `Line ${i + 1}`;

    assertFinite(line.qty, `${at}: quantity`);
    if (signedQty) {
      if (line.qty === 0) throw new Error(`${at}: quantity cannot be zero`);
    } else if (line.qty <= 0) {
      throw new Error(`${at}: quantity must be more than zero`);
    }

    for (const [value, name] of [[line.unitPrice, "price"], [line.unitCost, "cost"]] as const) {
      if (value === undefined || value === null) continue;
      assertFinite(value, `${at}: ${name}`);
      if (value < 0) {
        throw new Error(
          `${at}: ${name} cannot be negative. Reverse a charge with a return or a credit note, ` +
            `so the correction is a document of its own rather than a sign flip inside this one.`
        );
      }
    }
  });
}

/** A single money figure. `signed` is for voucher lines, where negative is a credit. */
function assertAmount(value: number, what: string, { signed = false }: { signed?: boolean } = {}): void {
  assertFinite(value, what);
  if (!signed && value <= 0) throw new Error(`${what} must be more than zero`);
}

// ------------------------------------------------- source documents --
//
// A document that continues another one names it, and until this existed
// nothing checked that the thing named was what the caller said it was. The
// id was taken on trust, its lines were read, and money was posted against
// them. All of these posted cleanly:
//
//   a purchase invoice whose "goods receipt" was a sales invoice, relieving
//   GR/IR against a customer document's lines at sales prices
//   a purchase invoice for supplier A settling supplier B's receipt, so B's
//   goods looked billed while B was still owed for them
//   a sales invoice billing another customer's delivery
//   a delivery to a customer continuing a purchase receipt
//
// None of them are reachable from the UI, which passes ids it just looked
// up. They are reachable from anything else that calls these functions - an
// import, a script, a future API - which is the same reason the numeric
// guards live here rather than in the parsers.

type SourceDoc = {
  id: string;
  doc_no: string;
  doc_type: string;
  partner_id: string | null;
};

/**
 * Resolves the document this one is being posted against, and locks it.
 *
 * The lock is not incidental to the validation — matching reads how much of
 * the source is still open and then settles part of it, so it has to hold
 * still for the duration. Both concerns want the same row at the same
 * moment, so they are one query.
 */
async function requireSource(
  tx: TransactionSql,
  opts: {
    id: string;
    companyId: string;
    /** When both documents must belong to the same party. */
    partnerId?: string | null;
    expect: readonly string[];
    /** What the caller calls it, so the message names the field. */
    role: string;
  }
): Promise<SourceDoc> {
  const [src] = await tx`
    select id, doc_no, doc_type, partner_id, status
      from document
     where id = ${opts.id} and company_id = ${opts.companyId}
     for update`;

  if (!src) throw new Error(`The ${opts.role} does not exist`);

  if (!opts.expect.includes(src.doc_type)) {
    const wanted = opts.expect.map(readable).join(" or ");
    throw new Error(
      `${src.doc_no} is a ${readable(src.doc_type)}, not a ${wanted}, ` +
        `so it cannot be the ${opts.role}`
    );
  }

  if (src.status !== "POSTED") {
    throw new Error(`${src.doc_no} is ${src.status} and cannot be continued`);
  }

  // Deliberately not `src.partner_id && ...`: every type that can be
  // continued is created by a posting function that requires a partner, so a
  // null here means something wrote that row outside the engine. Treating
  // null as "matches anything" would let exactly that row through the one
  // check meant to catch it.
  if (opts.partnerId && src.partner_id !== opts.partnerId) {
    throw new Error(
      src.partner_id
        ? `${src.doc_no} belongs to a different partner, so this document cannot continue it`
        : `${src.doc_no} has no partner recorded, so this document cannot continue it`
    );
  }

  return src as SourceDoc;
}

/**
 * Every line that names a line of the source must name one that is actually
 * on it, and for the same item. grirMatcher tolerates an unknown id by
 * falling back to document order, which is right for replaying history
 * posted before the reference existed, and wrong for accepting new input:
 * a caller pointing at another document's line has made a mistake, and
 * quietly matching something else hides it.
 */
/**
 * An order that was given up does not quietly start receiving goods again.
 *
 * Closing says the rest is not expected. Letting a receipt or a delivery land
 * against it anyway makes that statement meaningless the moment it is
 * inconvenient: the order reads closed, the goods arrive, and the outstanding
 * figure the closure set to nothing is contradicted by a document nobody was
 * asked about. Worse, it is silent — the person receiving never learns the
 * order was called off, and whoever called it off never learns it continued.
 *
 * So the way back in is Reopen, which is one click and, unlike a flag on this
 * posting, records who expected the goods again and why. Reopening is
 * refused in turn if the order has since been fulfilled in full, so this does
 * not become a door into a commitment that no longer exists.
 *
 * Read under the lock the caller already holds on the order row, so a closure
 * committing at the same moment is either wholly before this or wholly after
 * it, never half-seen.
 */
async function assertOrderNotClosed(
  tx: TransactionSql,
  orderId: string,
  docNo: string,
  what: "goods" | "delivery"
): Promise<void> {
  const [latest] = await tx`
    select oc.is_open, oc.reason from order_closure oc
     where fn_current_document(oc.document_id) = fn_current_document(${orderId})
     order by oc.closed_at desc limit 1`;
  if (!latest || latest.is_open) return;

  throw new Error(
    `${docNo} was closed — "${latest.reason}" — so it is not expecting ` +
    `${what === "goods" ? "any more goods" : "any more deliveries"}. ` +
    `Reopen it first if the rest is coming after all.`
  );
}

/** The same, for goods leaving on an invoice that billed an order: said before they go, not when the customer already has them. */
export async function assertInvoicedOrdersOpen(tx: TransactionSql, invoiceLineIds: string[]) {
  const orders = await tx`
    select o.id, o.doc_no from document o where o.doc_type = 'SALES_ORDER' and o.id in (
      select fn_current_document(ol.document_id) from document_line il join document_line ol on ol.id = il.source_line_id
       where il.id = any(${invoiceLineIds}::uuid[]))
     order by o.id for update`;
  for (const o of orders) await assertOrderNotClosed(tx, o.id as string, o.doc_no as string, "delivery");
}

async function assertSourceLines(
  tx: TransactionSql,
  /** The document the lines must come from, or several that may each be it. */
  sourceId: string | string[],
  lines: ReadonlyArray<{ itemId: string; sourceLineId?: string | null }>
): Promise<void> {
  const named = lines.filter((l) => l.sourceLineId);
  if (named.length === 0) return;

  const rows = await tx`
    select id, item_id from document_line
     where document_id = any(${Array.isArray(sourceId) ? sourceId : [sourceId]})
       and id = any(${named.map((l) => l.sourceLineId as string)})`;

  const byId = new Map(rows.map((r: any) => [r.id, r.item_id]));

  lines.forEach((line, i) => {
    if (!line.sourceLineId) return;
    const item = byId.get(line.sourceLineId);
    if (item === undefined) {
      throw new Error(`Line ${i + 1} refers to a line that is not on that document`);
    }
    if (item !== line.itemId) {
      throw new Error(`Line ${i + 1} refers to a line for a different item`);
    }
  });
}

/**
 * An invoice raised from an order bills that order's terms.
 *
 * The item, the quantity and the price come from the order and are not the
 * invoice's to change: that was the whole point of raising it there. Locking
 * the inputs on the form is not enough — a request that reaches this function
 * has not been past any form — so it is checked here, where every path has to
 * come through.
 *
 * Quantity is capped at what that order line still has to be billed, not at
 * what it ordered, so billing an order in two halves works and billing it
 * twice over does not.
 *
 * Skipped where the order line belongs to a superseded version of its order.
 * Correcting an order reposts the invoices raised through it at the order's
 * new figures, and those invoices still name the lines of the version they
 * were raised against — the cascade is the mechanism that keeps the two in
 * step, and checking its work against the version it has just replaced would
 * refuse the correction it is carrying out.
 */
async function assertOrderTerms(
  tx: TransactionSql,
  companyId: string,
  lines: ReadonlyArray<{
    itemId: string; qty: number; unitPrice: number; uomId?: string | null; sourceLineId?: string | null;
  }>,
): Promise<void> {
  const named = lines.filter((l) => l.sourceLineId);
  if (named.length === 0) return;

  // Which named lines belong to an order at all — the rest name a receipt or
  // a delivery and are nothing to do with this guard. Asked first, because a
  // line that names an order and resolves to nothing has to be refused, and
  // returning early on "nothing resolved" walked straight past that.
  const onAnOrder = new Set(
    (await tx`
      select ol.id from document_line ol
        join document o on o.id = ol.document_id
       where ol.id = any(${named.map((l) => l.sourceLineId as string)})
         and o.company_id = ${companyId}
         and o.doc_type in ('PURCHASE_ORDER', 'SALES_ORDER')` as unknown as { id: string }[])
      .map((r) => r.id));

  if (onAnOrder.size === 0) return;


  // Resolved to the version of the order standing now, and to the same line
  // of it. A voucher names the line of the version it was raised against, and
  // correcting an order posts a new version with new lines — checking against
  // the version that has been replaced would hold a bill to figures nobody is
  // asking for any more.
  //
  // The line, not merely the item. One item can sit on two lines of an order
  // at two prices — twenty at a thousand and thirty at twelve hundred is an
  // ordinary thing to agree — and resolving by item alone took the first of
  // them, so a bill for the second was refused for quoting a price the order
  // plainly agreed. Identity first, then position, and only then the item,
  // and that last only where the item is on one line and cannot be mistaken.
  const rows = await tx`
    select ol.id as named_line,
           cur.id as current_line, cur.item_id, cur.base_qty as ordered,
           cur.unit_price / coalesce(nullif(cur.conversion_factor, 0), 1) as per_base, i.base_uom_id,
           live.doc_no
      from document_line ol
      join document o on o.id = ol.document_id
      join document live on live.id = fn_current_document(o.id)
      join lateral (
            select dl.id, dl.item_id, dl.base_qty, dl.unit_price, dl.conversion_factor,
                   case when dl.id = fn_current_line(ol.id) then 0
                        when dl.id = ol.id then 1
                        when dl.line_no = ol.line_no and dl.item_id = ol.item_id then 2
                        else 3
                   end as rank
              from document_line dl
             where dl.document_id = live.id
               and (
                 -- What the correction recorded, where it recorded anything.
                 dl.id = fn_current_line(ol.id)
                 -- Then the line itself, where the order still stands.
                 or dl.id = ol.id
                 -- Then, for orders corrected before lineage was kept, the
                 -- line that stood in its position, and last the item where
                 -- it is on one line and cannot be mistaken.
                 or (dl.line_no = ol.line_no and dl.item_id = ol.item_id)
                 or (dl.item_id = ol.item_id
                     and 1 = (select count(*) from document_line x
                               where x.document_id = live.id and x.item_id = ol.item_id))
               )
             order by rank, dl.line_no
             limit 1
      ) cur on true
      join item i on i.id = cur.item_id
     where ol.id = any(${named.map((l) => l.sourceLineId as string)})
       and o.company_id = ${companyId}
       and o.doc_type in ('PURCHASE_ORDER', 'SALES_ORDER')`;

  const byNamed = new Map((rows as any[]).map((r) => [r.named_line as string, r]));

  // Item and price are a property of each line; quantity is not. Two lines
  // naming one order line are two halves of one claim on it, and checking
  // them separately let each pass while together they billed more than the
  // order asked for.
  const wanted = new Map<string, number>();

  for (const [i, l] of lines.entries()) {
    if (!l.sourceLineId || !onAnOrder.has(l.sourceLineId)) continue;

    const ol = byNamed.get(l.sourceLineId);
    if (!ol) {
      // It names a line of an order, and nothing on the version standing now
      // answers to it — a line removed by a correction, or one whose position
      // moved before corrections recorded what replaced what. Refused rather
      // than posted unchecked: the whole point of naming an order line is
      // that the order's terms apply, and they cannot be read.
      throw new Error(
        `Line ${i + 1} was raised from an order line that the order no longer has. `
        + `Correct the order, or bill this line on its own.`
      );
    }

    if (ol.item_id !== l.itemId) {
      throw new Error(
        `Line ${i + 1}: that line of ${ol.doc_no} is for a different item. `
        + `An invoice raised from an order bills what the order asked for — `
        + `change the order, or bill this item on its own.`
      );
    }

    // Ordered by the carton and billed by the piece, or the other way round:
    // the agreed price is put in this line's unit, and quantities in pieces.
    const { factor } = await packFactor(tx, l.itemId, l.uomId, ol.base_uom_id as string);
    const agreed = round4(Number(ol.per_base) * factor);
    if (Math.abs(agreed - l.unitPrice) > 0.0001) {
      throw new Error(
        `Line ${i + 1}: ${ol.doc_no} agreed ${agreed}, not ${l.unitPrice}. `
        + `Correct the order if the price has changed — it is where the price was agreed.`
      );
    }

    wanted.set(ol.current_line as string,
      round4((wanted.get(ol.current_line as string) ?? 0) + l.qty * factor));
  }

  for (const [currentLine, qty] of wanted) {
    const row = [...byNamed.values()].find((r) => r.current_line === currentLine);

    // What every version of this order has already been billed for. An
    // invoice raised before the order was corrected names the old version's
    // line, and it has still been billed.
    const [billed] = await tx`
      select coalesce(sum(il.base_qty), 0) as v
        from document_line il
        join document inv on inv.id = il.document_id
        join document_line ol on ol.id = il.source_line_id
        join document o on o.id = ol.document_id
        join document_line cur on cur.id = ${currentLine}
       where fn_current_document(o.id) = cur.document_id
         and ol.item_id = cur.item_id
         -- The same line, resolved the way the check above resolves it —
         -- and position only where there is no lineage to contradict it.
         -- Offered as an alternative, a line whose correction says it became
         -- one line still counted against whatever line now sits in its old
         -- position, which is the wrong remainder when two lines of an item
         -- swap places.
         and (case
                when exists (select 1 from document_line z
                              where z.supersedes_line_id = ol.id)
                  then fn_current_line(ol.id) = cur.id
                else ol.id = cur.id or ol.line_no = cur.line_no
              end)
         and inv.doc_type in ('PURCHASE_INVOICE', 'SALES_INVOICE')
         and inv.status = 'POSTED'
         and inv.superseded_by_document_id is null`;
    const left = round4(Number(row.ordered) - Number((billed as { v: string }).v));

    if (qty > left + 0.0001) {
      throw new Error(
        `${row.doc_no} has ${left} of that item left to bill, not ${qty}.`
      );
    }
  }
}

/**
 * Run a posting in a transaction the caller already owns, or in one of its
 * own where there is none.
 *
 * Idempotency needs the claim on a submission key and everything that
 * submission posts to commit together: recording the result separately leaves
 * a window where the documents exist and nothing remembers posting them, and
 * a retry then posts them again. So every posting takes an optional
 * transaction, and postOnce hands it the one holding its claim.
 */
export function inTransaction<T>(
  tx: TransactionSql | undefined,
  run: (tx: TransactionSql) => Promise<T>,
): Promise<T> {
  return tx ? run(tx) : (sql.begin(run) as Promise<T>);
}

/**
 * The number a posting should carry.
 *
 * Ordinarily the next one in the series. When a document is being edited it
 * is the number the previous version already has, at the next version — the
 * whole point of a versioned correction is that SI20260910001 stays
 * SI20260910001, because that is the number on the piece of paper the
 * customer is holding.
 */
/**
 * Lock, in one fixed order, every document-number series a posting will draw
 * on — before it writes any journal entry.
 *
 * A series row stays locked until the transaction ends, so the order in which
 * a posting takes its numbers is a lock order. A posting of one document takes
 * its number and then the journal's; a posting of two took the first number,
 * wrote a journal entry, and only then took the second. A cash sale held the
 * journal series and waited for the receipt series while a payment held the
 * receipt series and waited for the journal's: a deadlock, found by load
 * testing. Claiming every document series first, sorted by prefix, makes the
 * journal series always the last lock taken, the same as everywhere else.
 *
 * It changes no number: a series row missing for the day is created exactly
 * as fn_next_document_no would create it, and the numbers are still drawn in
 * the same places by the same function.
 */
export async function claimNumberSeries(tx: TransactionSql, companyId: string, date: string, docTypes: string[]) {
  if (docTypes.length < 2) return;
  await tx`
    insert into number_series (company_id, document_type, series_date, prefix, padding, next_value)
    select ${companyId}, p.pfx, ${date}::date, p.pfx, 3, 1
      from (select distinct fn_document_prefix(t, null) as pfx from unnest(${docTypes}::text[]) t) p
     order by p.pfx
    on conflict (company_id, document_type, series_date) where series_date is not null do nothing`;
  await tx`
    select id from number_series
     where company_id = ${companyId} and series_date = ${date}::date
       and document_type in (select fn_document_prefix(t, null) from unnest(${docTypes}::text[]) t)
     order by document_type
       for update`;
}

/**
 * The same rule for a void and for a correction: every document series it will
 * draw on, locked in one order before any journal number is taken.
 *
 * A void takes a reversal number and then a journal number per document, and
 * a counter sale's void reverses three; a correction then posts the new
 * version, drawing numbers again. Each held the journal series while waiting
 * for the next document series, the order postings no longer use.
 *
 * Locked: the series of the document and of everything it composed, at the
 * date each reversal lands on (its own period when open, else today, as
 * planVoidIn decides), and the same series at `alsoOn` — a correction's new
 * date. Locking a series nothing ends up drawing on costs only the wait.
 */
async function claimVoidSeries(tx: TransactionSql, documentId: string, alsoOn: string[] = []) {
  const today = todayLocal();
  const series = await tx`
    with recursive composed as (
      select id, company_id, case when repair_id is not null and doc_type = 'SALES_INVOICE' then 'REPAIR_INVOICE' else doc_type end as doc_type, voucher_direction, posting_date
        from document where id = ${documentId}
      union all
      select d.id, d.company_id, d.doc_type, d.voucher_direction, d.posting_date
        from document d join composed c on d.lifecycle_owner_id = c.id
       where d.status = 'POSTED'
    )
    select distinct c.company_id, fn_document_prefix(c.doc_type, c.voucher_direction) as pfx,
           to_char(case when exists (
             select 1 from fiscal_period fp
              where fp.company_id = c.company_id and fp.status = 'OPEN'
                and c.posting_date between fp.start_date and fp.end_date)
           then c.posting_date else ${today}::date end, 'YYYY-MM-DD') as on_date
      from composed c
    union
    select c.company_id, fn_document_prefix(c.doc_type, c.voucher_direction), a.d
      from composed c cross join unnest(${alsoOn}::text[]) a(d)` as unknown as
    { company_id: string; pfx: string; on_date: string }[];
  if (series.length === 0) return;
  const companyId = series[0].company_id;
  const pfx = series.map((r) => r.pfx), on = series.map((r) => r.on_date);
  await tx`
    insert into number_series (company_id, document_type, series_date, prefix, padding, next_value)
    select ${companyId}, k.pfx, k.on_date::date, k.pfx, 3, 1
      from unnest(${pfx}::text[], ${on}::text[]) k(pfx, on_date)
     order by k.on_date, k.pfx
    on conflict (company_id, document_type, series_date) where series_date is not null do nothing`;
  await tx`
    select ns.id from number_series ns
      join unnest(${pfx}::text[], ${on}::text[]) k(pfx, on_date)
        on ns.document_type = k.pfx and ns.series_date = k.on_date::date
     where ns.company_id = ${companyId}
     order by ns.series_date, ns.document_type
       for update of ns`;
}

/** The series a document is numbered on: a repair's invoice has its own (0305). */
const numberedAs = (d: { doc_type?: unknown; repair_id?: unknown }) => (d.doc_type === "SALES_INVOICE" && d.repair_id ? "REPAIR_INVOICE" : d.doc_type as string);

async function documentNumberFor(
  tx: TransactionSql,
  companyId: string,
  docType: string,
  docDate: string,
  amend?: AmendIdentity | null,
  direction?: string | null
): Promise<{ docNo: string; version: number }> {
  if (amend) return { docNo: amend.docNo, version: amend.version };
  const rows = direction === undefined
    ? await tx`select fn_next_document_no(${companyId}, ${docType}, ${docDate}::date) as no`
    : await tx`select fn_next_document_no(${companyId}, ${docType}, ${docDate}::date,
                                          ${direction}) as no`;
  return { docNo: rows[0].no as string, version: 1 };
}

/** Which number and version a replacement is posting under. */
export type AmendIdentity = { docNo: string; version: number };

/**
 * An invoice cannot bill more of a document than that document contains.
 *
 * A tester put it plainly: "if the delivery is 100, the invoice may be
 * incorrectly opened as 90, 80, or 110, so I don't want to allow you to make
 * changes." She is right, and 110 was possible. An invoice raised from a
 * receipt or a delivery prefilled its quantities and then let them be typed
 * over; the excess posted, landing in price variance on the purchase side and
 * in nothing at all on the sales side, where the delivery's lines were never
 * checked against the invoice's.
 *
 * Quantity is not an opinion. What arrived, arrived; what went out, went out.
 * A price may legitimately differ from what the goods were valued at — that is
 * what variance is for, and a supplier's bill is external truth — but nobody
 * can bill for a hundred and ten boxes that a hundred boxes were received in.
 *
 * Billing less is fine and stays fine: a receipt can be invoiced in parts, and
 * this counts what earlier invoices already took.
 */
async function assertNotOverBilled(
  tx: TransactionSql,
  sourceId: string,
  typed: ReadonlyArray<{ itemId: string; qty: number; uomId?: string | null; sourceLineId?: string | null }>,
  billType: "PURCHASE_INVOICE" | "SALES_INVOICE",
  /**
   * The invoice being posted, where its row already exists. The purchase side
   * runs this check after inserting its own document and lines — so without
   * excluding itself it reads its own quantity as already billed, and every
   * invoice refuses itself.
   */
  selfId?: string | null
): Promise<void> {
  const sourceLines = await tx`
    select dl.id, dl.item_id, dl.base_qty as qty, dl.net_amount as net,
           i.code as item_code, d.doc_no
      from document_line dl
      join item i on i.id = dl.item_id
      join document d on d.id = dl.document_id
     where dl.document_id = ${sourceId}
     order by dl.line_no`;
  if (sourceLines.length === 0) return;
  const lines = await inBaseQty(tx, typed);

  const prior = await tx`
    select dl.item_id, dl.base_qty as qty, dl.source_line_id
      from document_line dl
      join document d on d.id = dl.document_id
     where d.doc_type = ${billType} and d.status = 'POSTED'
       and d.source_document_id = ${sourceId}
       ${selfId ? tx`and d.id <> ${selfId}` : tx``}
     order by d.posting_date, d.doc_no, dl.line_no`;

  /**
   * And whatever went back to the supplier.
   *
   * Goods returned are not billable: the receipt brought them in, the return
   * sent them out, and nobody asked for money in between. The bill-matching
   * screen already leaves them out — but a screen is not enforcement, and the
   * engine would post an invoice for a hundred units that were returned in
   * full, because nothing here had ever heard of a return.
   *
   * Drawn down through the same matcher as a bill, so a part return leaves
   * exactly the remainder billable.
   */
  const returned = billType === "PURCHASE_INVOICE"
    ? await tx`
        select dl.item_id, dl.base_qty as qty, dl.source_line_id
          from document_line dl
          join document d on d.id = dl.document_id
         where d.doc_type = 'PURCHASE_RETURN' and d.status = 'POSTED'
           and d.source_document_id = ${sourceId}
         order by d.posting_date, d.doc_no, dl.line_no`
    : [];

  const draw = grirMatcher(sourceLines as unknown as MatchableLine[]);
  for (const p of prior) draw(p.item_id, Number(p.qty), p.source_line_id);
  for (const r of returned) draw(r.item_id, Number(r.qty), r.source_line_id);

  lines.forEach((line, i) => {
    const onSource = sourceLines.find((l: any) => l.item_id === line.itemId);
    // An item the source never carried is not over-billing it; it is a line
    // about something else, and the caller's own rules decide whether that is
    // allowed here.
    if (!onSource) return;
    const taken = draw(line.itemId, line.qty, line.sourceLineId)
      .taken.reduce((t: number, x: any) => t + x.qty, 0);
    if (taken + 0.0001 < line.qty) {
      throw new Error(
        `Line ${i + 1}: ${onSource.doc_no} has ${taken} of ${onSource.item_code} left to ` +
        `bill, not ${line.qty}. Quantity comes from the document being billed — ` +
        `change that document if it is wrong.`
      );
    }
  });
}

/**
 * A delivery against an invoice cannot ship more of it than is left.
 *
 * The invoice row is locked by requireSource before this runs, which is the
 * point: the remaining quantity is read here, inside the transaction, rather
 * than on the screen that offered it. Two people pressing "deliver now" at
 * the same moment both saw 900 outstanding; the second used to post its 900
 * on top of the first, and 1,800 units left the building against a bill for
 * 1,000. The lock made them take turns without making the second look again.
 *
 * Items the invoice never billed are not capped — a delivery may carry
 * something extra, the same way a receipt may — but they are not invisible
 * either: they show up as still needing an invoice.
 */
async function assertNotOverDelivered(
  tx: TransactionSql,
  invoiceId: string,
  typed: ReadonlyArray<{ itemId: string; qty: number; uomId?: string | null; sourceLineId?: string | null }>,
  /** Handing over what a driver already has: only what was handed over before counts against it. */
  fromBin = false,
): Promise<void> {
  const invLines = await tx`
    select dl.id, dl.item_id, dl.base_qty as qty, dl.net_amount as net,
           i.code as item_code, d.doc_no
      from document_line dl
      join item i on i.id = dl.item_id
      join document d on d.id = dl.document_id
     where dl.document_id = ${invoiceId}
     order by dl.line_no`;
  if (invLines.length === 0) return;
  const lines = await inBaseQty(tx, typed);

  const prior = fromBin ? await tx`
    select dl.item_id, dl.base_qty as qty, dl.source_line_id
      from document_line dl
      join document d on d.id = dl.document_id
     where d.doc_type = 'DELIVERY' and d.status = 'POSTED'
       and d.source_document_id = ${invoiceId}
     order by d.posting_date, d.doc_no, dl.line_no` : await tx`
    select item_id, sum(qty) as qty, source_line_id from v_goods_sent
     where invoice_id = ${invoiceId} group by item_id, source_line_id having sum(qty) > 0
     order by source_line_id nulls last`;

  const draw = grirMatcher(invLines as unknown as MatchableLine[]);
  for (const p of prior) draw(p.item_id, Number(p.qty), p.source_line_id);

  lines.forEach((line, i) => {
    const billed = invLines.find((l: any) => l.item_id === line.itemId);
    if (!billed) return;
    const taken = draw(line.itemId, line.qty, line.sourceLineId)
      .taken.reduce((t: number, x: any) => t + x.qty, 0);
    if (taken + 0.0001 < line.qty) {
      throw new Error(
        `Line ${i + 1}: ${billed.doc_no} has ${taken} of ${billed.item_code} left ` +
        `to deliver, not ${line.qty}. Someone may have delivered against it already.`
      );
    }
  });
}

/**
 * A return that names what it reverses cannot exceed it.
 *
 * The source relationship was validated but never the quantity, so fifty
 * units could be returned against a sale of ten — and since the returned
 * goods come back into stock at the original sale's cost, that invented
 * inventory value out of a document that never carried it.
 *
 * Counted per item and net of returns already posted against the same
 * source, so two partial returns are fine and the pair of them cannot
 * exceed the whole. A return naming no source stays unlimited: goods do
 * come back with no paperwork behind them, and that is a different
 * situation from claiming a specific sale said something it did not.
 */
async function assertWithinSource(
  tx: TransactionSql,
  opts: {
    companyId: string;
    sourceId: string;
    sourceDocNo: string;
    returnType: "SALES_RETURN" | "PURCHASE_RETURN";
    lines: ReadonlyArray<{ itemId: string; qty: number }>;
  }
): Promise<Map<string, number>> {
  const original = await tx`
    select item_id, sum(base_qty) as qty
      from document_line where document_id = ${opts.sourceId}
     group by item_id`;

  const returned = await tx`
    select dl.item_id, coalesce(sum(dl.base_qty), 0) as qty
      from document_line dl
      join document d on d.id = dl.document_id
     where d.company_id = ${opts.companyId}
       and d.doc_type = ${opts.returnType}
       and d.status = 'POSTED'
       and d.source_document_id = ${opts.sourceId}
     group by dl.item_id`;

  // Billed and not delivered yet: the customer has nothing to bring back, and
  // taking it back would put goods on the shelf that never left it.
  const waiting = opts.returnType === "SALES_RETURN" ? await tx`
    select dl.item_id, sum(case when dl.foc_reason_id is null
             then (select coalesce(sum(r.qty), 0) from sales_revenue_deferred r
                     join document b on b.id = r.document_id and b.status = 'POSTED' where r.invoice_line_id = dl.id)
             else greatest(dl.base_qty - (select coalesce(sum(s.base_qty), 0) from document_line s
                     join document b on b.id = s.document_id and b.doc_type = 'DELIVERY' and b.status = 'POSTED'
                    where b.source_document_id = dl.document_id and s.item_id = dl.item_id and s.foc_reason_id is not null), 0) end) as qty
      from document_line dl
     where dl.document_id = ${opts.sourceId}
       and exists (select 1 from sales_revenue_deferred h where h.document_id = dl.document_id)
     group by dl.item_id` : [];

  const left = new Map<string, number>();
  for (const o of original) left.set(o.item_id, Number(o.qty));
  for (const r of [...returned, ...waiting]) {
    left.set(r.item_id, round4((left.get(r.item_id) ?? 0) - Number(r.qty)));
  }

  // This return's own lines count together, so the same item split across
  // two lines cannot slip past by being under the limit twice.
  const wanted = new Map<string, number>();
  for (const line of opts.lines) {
    wanted.set(line.itemId, round4((wanted.get(line.itemId) ?? 0) + line.qty));
  }

  for (const [itemId, qty] of wanted) {
    const available = left.get(itemId) ?? 0;
    if (qty > available) {
      const [item] = await tx`select code, name from item where id = ${itemId}`;
      const unsent = Number(waiting.find((w) => w.item_id === itemId)?.qty ?? 0);
      if (unsent > 0) {
        throw new Error(
          `The customer has ${Math.max(available, 0)} of ${item?.code ?? "that item"}${item?.name ? ` (${item.name})` : ""} to bring back: ` +
            `${unsent} on ${opts.sourceDocNo} are not delivered yet. To take those off the bill, correct the invoice.`
        );
      }
      throw new Error(
        `${opts.sourceDocNo} has ${available} of ${item?.code ?? "that item"}` +
          `${item?.name ? ` (${item.name})` : ""} left to return; ${qty} was entered`
      );
    }
  }

  // How much of each item earlier returns already took, which is where this
  // one starts reading the cost layers.
  const done = new Map<string, number>();
  for (const r of returned) done.set(r.item_id, Number(r.qty));
  return done;
}

// ------------------------------------------------------- GR/IR matching --
//
// A goods receipt and a purchase invoice settle against each other through
// GR/IR clearing, and either can arrive first. Whichever posts second has to
// work out how much of the first one it actually covers — and at what rate.
//
// Two rules, both learned the hard way:
//
//   Per line, never per document. Clearing the whole counterpart meant half
//   a shipment released the entire invoice and dumped the rest into price
//   variance, leaving GR/IR holding a debit balance where a settled liability
//   should be zero.
//
//   Per line, never per item. Summing an item's lines averages their cost, so
//   a receipt of 50 at 1,000 and 50 at 2,000 holds every unit at 1,500 — a
//   rate nothing was received at. Billing either half then settles at the
//   wrong one and invents a variance on an invoice that matched exactly.

export type MatchableLine = { id: string; item_id: string; qty: unknown; net: unknown };

/** What a single draw took, and from which counterpart lines. */
export type Drawn = {
  value: number;
  taken: { lineId: string; qty: number; value: number }[];
};

/**
 * Opens a counterpart document for matching and returns a draw function.
 *
 * Each call takes a quantity of one item and returns what GR/IR was holding
 * it at. The named line goes first when the caller knows which one it is
 * settling; anything else is taken in document order, oldest layer first,
 * the same rule FIFO uses for the stock itself. A line id that does not
 * belong to this document is simply not found, and the draw falls back to
 * that order rather than failing.
 */
export function grirMatcher(lines: ReadonlyArray<MatchableLine>) {
  const remaining = new Map<string, number>();
  const rate = new Map<string, number>();

  for (const l of lines) {
    const qty = Number(l.qty);
    remaining.set(l.id, qty);
    rate.set(l.id, qty > 0 ? round4(Number(l.net) / qty) : 0);
  }

  // Returns the value drawn and the lines it came from. The posting code
  // needs only the value; the screens that show a receipt as partly invoiced
  // need the breakdown, and taking both from one function is what stops the
  // display and the ledger telling different stories.
  return function draw(itemId: string, qty: number, preferLineId?: string | null): Drawn {
    const forItem = lines.filter((l) => l.item_id === itemId);
    const order = preferLineId
      ? [
          ...forItem.filter((l) => l.id === preferLineId),
          ...forItem.filter((l) => l.id !== preferLineId),
        ]
      : forItem;

    let left = qty;
    let value = 0;
    const taken: Drawn["taken"] = [];

    for (const l of order) {
      if (left <= 0) break;
      const available = remaining.get(l.id) ?? 0;
      if (available <= 0) continue;
      const drawn = Math.min(available, left);
      const drawnValue = round4(drawn * (rate.get(l.id) ?? 0));
      remaining.set(l.id, round4(available - drawn));
      taken.push({ lineId: l.id, qty: drawn, value: drawnValue });
      value += drawnValue;
      left = round4(left - drawn);
    }

    return { value: round4(value), taken };
  };
}

// ------------------------------------------------------------------ FIFO --
//
// Costing is FIFO, per warehouse. Every receipt creates a lot; every issue
// draws down the oldest open lots at that item's own location until the
// quantity is covered. Nothing is ever updated — a lot's remaining quantity
// is always qty_received less the sum of what has been drawn from it.

type FifoDraw = { lotId: string; qty: number; unitCost: number };
type FifoPlan = {
  totalCost: number; unitCost: number; draws: FifoDraw[];
  /**
   * Quantity no layer covered. Zero unless the caller allowed a shortfall —
   * without permission this function still refuses, exactly as before, so no
   * existing path can drift negative by accident.
   */
  uncoveredQty: number;
  /** What the uncovered quantity was charged out at. */
  provisionalUnitCost: number;
  /** The document that price came from, so the screen can say where it got
   *  it rather than presenting a figure from nowhere. */
  priceSourceNo: string | null;
  /** PURCHASE_INVOICE, GOODS_RECEIPT, or NONE when never bought. */
  priceSource: string;
};

/**
 * The accounts an issue takes its cost out of: Inventory from a shelf, Goods on
 * the Way from a transit bin (0300). A layer sent before that migration left its
 * value in Inventory, so the bin is asked layer by layer.
 */
async function stockCredits(tx: TransactionSql, companyId: string, itemId: string, locationId: string, plan: FifoPlan) {
  const rows = await tx`
    select d.lot, fn_stock_account(${companyId}, ${itemId}, ${locationId}, d.lot) as a
      from unnest(${plan.draws.length ? plan.draws.map((d) => d.lotId) : [null]}::uuid[]) d(lot)`;
  const of = new Map(rows.map((r) => [r.lot as string | null, r.a as string]));
  const main = rows[0].a as string;
  const by = new Map<string, number>([[main, 0]]);
  for (const d of plan.draws) {
    const a = of.get(d.lotId)!;
    if (a !== main) by.set(a, round4((by.get(a) ?? 0) + d.qty * d.unitCost));
  }
  by.set(main, round4(plan.totalCost - [...by.values()].reduce((t, v) => t + v, 0)));
  return [...by].map(([accountId, amount]) => ({ accountId, amount }));
}

/**
 * Reads the open lots oldest-first and decides what this issue draws from
 * each, without writing anything yet — the stock_movement row this belongs
 * to doesn't exist until after this returns, and consumption rows need its
 * id. Locks the lots first, in a separate ungrouped statement, so two issues
 * can't both plan
 * against the same remaining quantity.
 */
async function planFifoConsumption(
  tx: TransactionSql, companyId: string, itemId: string, locationId: string, qty: number,
  /**
   * Allow issuing more than the layers cover.
   *
   * Off by default and passed only where someone has confirmed the goods
   * physically exist. The refusal is the safe behaviour and stays the
   * default: a caller that forgets this argument cannot create negative
   * stock, which is the property worth keeping when the guard is relaxed
   * anywhere at all.
   */
  allowNegative = false,
  /**
   * The layer of each unit leaving, one entry per unit, for an item whose
   * units are named. A phone leaves at what that phone cost, not at whatever
   * the oldest layer here happens to be — so these are drawn exactly, one
   * unit at a time, and never fall back to FIFO or to negative stock.
   */
  pinnedLots?: string[],
  /**
   * The batches somebody chose. Drawn exactly: a batch that no longer holds
   * enough is refused by name, never made up from another one, so what was
   * on the screen is what leaves.
   */
  picks?: BatchPick[],
  /** Only the layers this document brought here: a bin holds several transfers, and each arrives at its own cost and batch. */
  broughtBy?: string | null,
): Promise<FifoPlan> {
  // Take the lock first, on its own. Postgres refuses FOR UPDATE on a query
  // that groups, so the aggregate below cannot carry it — and without a lock
  // two concurrent issues would each read the same remaining quantity and
  // both draw against it, overdrawing the lot. The lock is held for the rest
  // of the transaction, so the aggregate that follows sees a stable picture.
  await tx`
    select sl.id from stock_lot sl
     where sl.company_id = ${companyId} and sl.item_id = ${itemId} and sl.location_id = ${locationId}
     order by sl.received_date, sl.created_at, (select dl.line_no from stock_movement m join document_line dl on dl.id = m.document_line_id where m.id = sl.stock_movement_id) nulls last, sl.id
       for update`;

  if (pinnedLots) {
    if (pinnedLots.length !== qty) {
      throw new Error(`${qty} units to issue but ${pinnedLots.length} named`);
    }
    const rows = await tx`
      select sl.id, sl.location_id, sl.unit_cost + coalesce(a.delta, 0) as unit_cost,
             sl.qty_received - coalesce((select sum(c.qty) from stock_lot_consumption c
                                          where c.lot_id = sl.id), 0) as remaining
        from stock_lot sl
        left join lateral (
              select sum(adj.delta_unit_cost) as delta
                from stock_lot_adjustment adj where adj.lot_id = sl.id
        ) a on true
       where sl.id = any(${pinnedLots}) and sl.item_id = ${itemId}`;
    const byId = new Map((rows as unknown as Array<{
      id: string; location_id: string; unit_cost: string; remaining: string;
    }>).map((r) => [r.id, r]));
    const left = new Map<string, number>();
    const draws: FifoDraw[] = [];
    let total = 0;
    for (const lotId of pinnedLots) {
      const lot = byId.get(lotId);
      if (!lot || lot.location_id !== locationId) {
        throw new Error("A named unit is not on a layer at this location");
      }
      const rem = left.get(lotId) ?? Number(lot.remaining);
      if (rem < 1 - 0.0001) {
        throw new Error("A named unit's layer has nothing left on it — the stock and its serials disagree");
      }
      left.set(lotId, round4(rem - 1));
      draws.push({ lotId, qty: 1, unitCost: Number(lot.unit_cost) });
      total += Number(lot.unit_cost);
    }
    total = round4(total);
    return {
      totalCost: total, unitCost: qty > 0 ? round4(total / qty) : 0, draws,
      uncoveredQty: 0, provisionalUnitCost: 0, priceSourceNo: null, priceSource: "NONE",
    };
  }

  // At what the lot costs now, not at what the receipt first guessed. A bill
  // that disagreed with its receipt put the difference back onto the goods
  // still held (0057), and an issue after that has to relieve inventory at the
  // corrected figure — otherwise the correction sits in the inventory account
  // forever with no stock left behind it.
  /*
   * Oldest first, except where the goods expire — then it is the earliest
   * expiry first, which is what anybody loading a van actually does. The two
   * orders agree most of the time and disagree exactly when it matters: a
   * batch received last week with three months left must go before one
   * received last month with a year.
   *
   * Layers with no expiry sort first within a tracked item, which is the
   * untracked stock received before tracking was switched on. It leaves the
   * shelf before the batched stock, and the exception empties itself.
   *
   * Costing is unchanged in shape: the cost still comes from whichever layer
   * is drawn. What changes is which layer that is — and it should be, since
   * the cost of a sale ought to follow the goods that physically left.
   */
  // An item tracked optionally keeps named and anonymous units on the same
  // layers; drawn without names, only the anonymous part of each is there.
  const optional = await isOptionalTracking(tx, itemId);
  const named = optional ? tx`fn_lot_named_on_hand(sl.id)` : tx`0`;
  const lots = await tx`
    select sl.id, sl.unit_cost + coalesce(a.delta, 0) as unit_cost,
           sl.batch_no, to_char(sl.expiry_date, 'YYYY-MM-DD') as expiry_date,
           sl.qty_received - coalesce(sum(c.qty), 0) - ${named} as remaining
      from stock_lot sl
      left join stock_lot_consumption c on c.lot_id = sl.id
      left join lateral (
            select sum(adj.delta_unit_cost) as delta
              from stock_lot_adjustment adj where adj.lot_id = sl.id
      ) a on true
     where sl.company_id = ${companyId} and sl.item_id = ${itemId} and sl.location_id = ${locationId}
       ${broughtBy ? tx`and sl.stock_movement_id in (select m.id from stock_movement m where m.document_id = ${broughtBy})` : tx``}
     group by sl.id, sl.unit_cost, a.delta, sl.qty_received, sl.received_date, sl.created_at,
              sl.expiry_date
    having sl.qty_received - coalesce(sum(c.qty), 0) - ${named} > 0.0001
     -- Two lines of one receipt arrive at the same moment, so the receipt's
     -- own line order decides between them, then the layer's id: a tie left
     -- to the database put line 2 ahead of line 1 on some runs and not others.
     order by sl.expiry_date asc nulls first, sl.received_date, sl.created_at,
              (select dl.line_no from stock_movement m join document_line dl on dl.id = m.document_line_id where m.id = sl.stock_movement_id) nulls last, sl.id`;

  let need = round4(qty);
  const draws: FifoDraw[] = [];
  let totalCost = 0;

  if (picks?.length) {
    for (const p of picks) {
      let want = round4(p.qty);
      if (!(want > 0)) throw new Error("A batch was chosen with no quantity. Choose the batches again.");
      for (const lot of lots) {
        if (want <= 0) break;
        if ((lot.batch_no ?? null) !== (p.batchNo ?? null) || (lot.expiry_date ?? null) !== (p.expiryDate ?? null)) continue;
        const take = round4(Math.min(Number(lot.remaining), want));
        if (take <= 0) continue;
        draws.push({ lotId: lot.id, qty: take, unitCost: Number(lot.unit_cost) });
        lot.remaining = round4(Number(lot.remaining) - take);
        totalCost += take * Number(lot.unit_cost);
        want = round4(want - take);
      }
      if (want > 0) {
        throw new Error(`Batch ${p.batchNo ?? "(no number)"} has only ${round4(p.qty - want)} left here, not ${round4(p.qty)}. `
          + "Open the line's batches and choose again.");
      }
    }
    // Held to what was drawn, not to what each choice claimed: small shortfalls could add up.
    need = round4(qty - draws.reduce((n, d) => n + d.qty, 0));
    if (need !== 0) throw new Error("The batches chosen do not add up to the quantity on the line. Choose them again.");
  }

  for (const lot of lots) {
    if (need <= 0) break;
    const remaining = round4(Number(lot.remaining));
    const take = Math.min(remaining, need);
    if (take <= 0) continue;
    draws.push({ lotId: lot.id, qty: take, unitCost: Number(lot.unit_cost) });
    totalCost += take * Number(lot.unit_cost);
    need = round4(need - take);
  }

  let uncoveredQty = 0;
  let provisionalUnitCost = 0;
  let priceSourceNo: string | null = null;
  let priceSource = "NONE";

  if (need > 0.0001) {
    if (optional && !allowNegative && await namedOnHand(tx, companyId, itemId, locationId) > 0) {
      throw new Error("Not enough of this item without a serial number here. The units recorded "
        + "with serial numbers leave by their serials — scan or pick them.");
    }
    if (!allowNegative) {
      throw new Error("Not enough stock in any lot at this location to cover the quantity requested");
    }
    // Charged out at what this item last cost, so the sale carries a
    // believable margin rather than a free one. The figure is provisional and
    // is trued up against the receipt that eventually covers it — the
    // difference goes to variance, the same treatment a purchase price
    // difference already gets.
    uncoveredQty = need;
    const priced = await lastKnownCost(tx, companyId, itemId, locationId);
    provisionalUnitCost = priced.unitCost;
    priceSourceNo = priced.sourceNo;
    priceSource = priced.source;
    totalCost += uncoveredQty * provisionalUnitCost;
    need = 0;
  }

  totalCost = round4(totalCost);
  return {
    totalCost,
    unitCost: qty > 0 ? round4(totalCost / qty) : 0,
    draws,
    uncoveredQty: round4(uncoveredQty),
    provisionalUnitCost: round4(provisionalUnitCost),
    priceSourceNo,
    priceSource,
  };
}

export type StockPrice = { unitCost: number; sourceNo: string | null; source: string };

/**
 * What a unit of this item is worth, for goods leaving before any receipt
 * recorded them arriving.
 *
 * The supplier's purchase invoice first. That is the price actually agreed
 * and billed — the stock price, in the sense the business uses the term —
 * where a goods receipt's figure is what someone entered when the goods
 * turned up, before the bill confirmed it. Freight, customs and other landed
 * costs are deliberately not in it: this system does not capitalise them into
 * inventory, so including them here would value these units differently from
 * every other unit on the shelf.
 *
 * Falling back to the last cost layer when the item has been received but
 * never invoiced, and to zero only when it has never been bought at all — at
 * which point there is genuinely nothing to go on, and a zero that is visibly
 * zero beats a number invented to look plausible.
 */
async function lastKnownCost(
  tx: TransactionSql, companyId: string, itemId: string, locationId: string
): Promise<StockPrice> {
  const [billed] = await tx`
    select dl.unit_price / coalesce(nullif(dl.conversion_factor, 0), 1) as unit_price, d.doc_no from document_line dl
      join document d on d.id = dl.document_id
     where d.company_id = ${companyId} and dl.item_id = ${itemId}
       and d.doc_type = 'PURCHASE_INVOICE' and d.status = 'POSTED'
       and dl.unit_price > 0
     order by d.doc_date desc, d.created_at desc limit 1`;
  if (billed) {
    return { unitCost: Number(billed.unit_price), sourceNo: billed.doc_no, source: "PURCHASE_INVOICE" };
  }

  const [here] = await tx`
    select sl.unit_cost, d.doc_no
      from stock_lot sl
      left join stock_movement sm on sm.id = sl.stock_movement_id
      left join document d on d.id = sm.document_id
     where sl.company_id = ${companyId} and sl.item_id = ${itemId}
       and sl.location_id = ${locationId}
     order by sl.received_date desc, sl.created_at desc limit 1`;
  if (here) {
    return { unitCost: Number(here.unit_cost), sourceNo: here.doc_no ?? null, source: "GOODS_RECEIPT" };
  }

  const [anywhere] = await tx`
    select sl.unit_cost, d.doc_no
      from stock_lot sl
      left join stock_movement sm on sm.id = sl.stock_movement_id
      left join document d on d.id = sm.document_id
     where sl.company_id = ${companyId} and sl.item_id = ${itemId}
     order by sl.received_date desc, sl.created_at desc limit 1`;
  if (anywhere) {
    return { unitCost: Number(anywhere.unit_cost), sourceNo: anywhere.doc_no ?? null, source: "GOODS_RECEIPT" };
  }

  return { unitCost: 0, sourceNo: null, source: "NONE" };
}

/**
 * Records what a plan could not cover, so it can be reconciled later.
 *
 * Written only when a shortfall actually happened, so the table is a worklist
 * of real cases rather than a log of every issue.
 */
async function recordNegativeStock(
  tx: TransactionSql, companyId: string, documentId: string,
  itemId: string, locationId: string, plan: FifoPlan,
  /**
   * Where the provisional cost was charged, so the real one can follow it
   * when a receipt settles this. Null where nothing was expensed — a
   * transfer, whose goods are at the destination rather than gone.
   */
  expenseAccountId?: string | null,
  /** For a transfer, the warehouse the goods went to. */
  toLocationId?: string | null,
) {
  if (plan.uncoveredQty <= 0.0001) return;
  await tx`
    insert into negative_stock
      (company_id, item_id, location_id, document_id, qty, provisional_unit_cost,
       price_source, price_source_no, expense_account_id, to_location_id)
    values (${companyId}, ${itemId}, ${locationId}, ${documentId},
            ${plan.uncoveredQty}, ${plan.provisionalUnitCost},
            ${plan.priceSource}, ${plan.priceSourceNo},
            ${expenseAccountId ?? null}, ${toLocationId ?? null})`;
}

/**
 * Covers outstanding shortfalls with goods that have just arrived, and
 * returns the variance between what they were charged out at and what they
 * actually cost.
 *
 * Called before the receipt's own lot is created, and it reduces the quantity
 * that becomes a lot: goods that were already sold never sat on the shelf, so
 * making a layer for them and immediately consuming it would be a fiction
 * with a date on it.
 *
 * Oldest shortfall first, for the same reason FIFO draws oldest-first — the
 * earliest sale is the one these goods were really for.
 */
async function settleNegativeStock(
  tx: TransactionSql, companyId: string, documentId: string,
  itemId: string, locationId: string, qty: number, actualUnitCost: number,
  stockMovementId: string
): Promise<{
  covered: number; variance: number;
  byAccount: { accountId: string | null; toLocationId: string | null; amount: number }[];
}> {
  // The lock goes first, on its own: Postgres refuses FOR UPDATE on a query
  // that groups, so the aggregate below cannot carry it. Same shape, and the
  // same reason, as planFifoConsumption above — without it two receipts could
  // each read the same outstanding quantity and both settle against it.
  await tx`
    select ns.id from negative_stock ns
     where ns.company_id = ${companyId} and ns.item_id = ${itemId}
       and ns.location_id = ${locationId}
     order by ns.created_at
       for update`;

  const open = await tx`
    select ns.id, ns.qty, ns.provisional_unit_cost,
           ns.expense_account_id, ns.to_location_id,
           ns.qty - coalesce(sum(s.qty), 0) as outstanding
      from negative_stock ns
      left join negative_stock_settlement s on s.negative_stock_id = ns.id
     where ns.company_id = ${companyId} and ns.item_id = ${itemId}
       and ns.location_id = ${locationId}
     group by ns.id, ns.qty, ns.provisional_unit_cost, ns.created_at,
              ns.expense_account_id, ns.to_location_id
    having ns.qty - coalesce(sum(s.qty), 0) > 0.0001
     order by ns.created_at`;

  let left = round4(qty);
  let covered = 0;
  let variance = 0;
  /**
   * The difference, split by where the provisional cost went.
   *
   * One receipt can settle several shortages, and they need not have been
   * charged to the same place: a giveaway went to its free-of-charge account,
   * an ordinary sale to cost of sales as it resolved then, and a transfer
   * expensed nothing at all because its goods are at the destination. Summing
   * them into one figure and posting it to today's cost of sales was wrong
   * three ways at once.
   */
  const byAccount: { accountId: string | null; toLocationId: string | null;
                     amount: number }[] = [];

  for (const ns of open as unknown as {
    id: string; provisional_unit_cost: string; outstanding: string;
    expense_account_id: string | null; to_location_id: string | null;
  }[]) {
    if (left <= 0.0001) break;
    const take = Math.min(round4(Number(ns.outstanding)), left);
    if (take <= 0.0001) continue;

    await tx`
      insert into negative_stock_settlement
        (company_id, negative_stock_id, document_id, stock_movement_id, qty, actual_unit_cost)
      values (${companyId}, ${ns.id}, ${documentId}, ${stockMovementId},
              ${take}, ${actualUnitCost})`;

    // Charged out at the provisional figure, actually cost this. The
    // difference is the same kind of thing as a purchase price variance —
    // but it goes to the account the issue charged, not to the variance
    // account, because these goods are gone. 0060: "the only right answer
    // is the account the original issue posted to." Variance is for goods
    // still on the shelf whose invoice disagrees with their receipt.
    const diff = round4(take * (actualUnitCost - Number(ns.provisional_unit_cost)));
    variance += diff;
    if (Math.abs(diff) > 0.0001) {
      const where = byAccount.find((b) =>
        b.accountId === ns.expense_account_id && b.toLocationId === ns.to_location_id);
      if (where) where.amount = round4(where.amount + diff);
      else byAccount.push({ accountId: ns.expense_account_id,
                            toLocationId: ns.to_location_id, amount: diff });
    }
    covered = round4(covered + take);
    left = round4(left - take);
  }

  return { covered, variance: round4(variance), byAccount };
}

/** Writes the consumption rows a plan decided on, against the movement it belongs to. */
async function recordFifoConsumption(
  tx: TransactionSql, companyId: string, stockMovementId: string, plan: FifoPlan,
  /**
   * The account this consumption charged the cost to — cost of sales, a
   * free-goods reason, stock adjustment. Recorded with the consumption (0060)
   * so a later correction to what these goods cost adjusts the account that
   * was actually used rather than whatever the item maps to by then. Null
   * where no expense was recognised: a transfer keeps the goods, and a
   * purchase return sends them back.
   */
  expenseAccountId?: string | null,
): Promise<string[]> {
  // One id per draw, in draw order, so a caller that named its units can tie
  // each unit to the slice it left on.
  const ids: string[] = [];
  for (const d of plan.draws) {
    const [c] = await tx`
      insert into stock_lot_consumption
        (company_id, lot_id, stock_movement_id, qty, unit_cost, expense_account_id)
      values (${companyId}, ${d.lotId}, ${stockMovementId}, ${d.qty}, ${d.unitCost},
              ${expenseAccountId ?? null})
      returning id`;
    ids.push(c.id as string);
  }
  return ids;
}

// ---------------------------------------------------- consignment FIFO --
//
// The consigned-stock mirror of planFifoConsumption above, over
// consignment_lot instead of stock_lot. Deliberately a separate function
// over a separate table rather than a flag added to the existing planner:
// owned and consigned stock are different pools by design (the user's
// explicit choice, after being shown what silently blending them under one
// FIFO draw would risk), and this never falls back to stock_lot if
// consigned stock runs short — it fails the same way planFifoConsumption
// fails when owned stock runs short, rather than reaching into the other
// pool to make up the difference.
//
// Carries no cost, because a consignment lot carries no cost yet — only the
// settlement rate (pricing_method/pricing_value) it will be valued at once
// it actually sells. That valuation happens later, in settleConsignmentSales,
// using the price the customer is actually being charged on the invoice
// that triggers it.

type ConsignmentDraw = {
  lotId: string; qty: number;
  pricingMethod: "PERCENTAGE" | "FIXED"; pricingValue: number;
  consignorId: string;
};
type ConsignmentPlan = { draws: ConsignmentDraw[] };

async function planConsignmentConsumption(
  tx: TransactionSql, companyId: string, itemId: string, locationId: string, qty: number,
  // Whose goods. Left out, the draw runs FIFO across every consignor at this
  // location, which is right when there is only one and a coin toss when
  // there are two — and the consignor whose shirt left is the one who gets
  // paid for it, so it is not a detail the system should decide by date.
  consignorId?: string | null,
): Promise<ConsignmentPlan> {
  // Same lock-then-aggregate shape as planFifoConsumption, for the same
  // reason: Postgres refuses FOR UPDATE on a query that groups, so the lock
  // is taken on its own first and held for the rest of the transaction.
  await tx`
    select cl.id from consignment_lot cl
      join document d on d.id = cl.receipt_document_id
     where cl.company_id = ${companyId} and cl.item_id = ${itemId} and cl.location_id = ${locationId}
       ${consignorId ? tx`and d.partner_id = ${consignorId}` : tx``}
     order by cl.received_date, cl.created_at
       for update of cl`;

  const lots = await tx`
    select cl.id, cl.pricing_method, cl.pricing_value, d.partner_id as consignor_id,
           cl.qty_received - coalesce(sum(c.qty), 0) as remaining
      from consignment_lot cl
      join document d on d.id = cl.receipt_document_id
      left join consignment_lot_consumption c on c.lot_id = cl.id
     where cl.company_id = ${companyId} and cl.item_id = ${itemId} and cl.location_id = ${locationId}
       ${consignorId ? tx`and d.partner_id = ${consignorId}` : tx``}
     group by cl.id, cl.pricing_method, cl.pricing_value, d.partner_id, cl.qty_received,
              cl.received_date, cl.created_at
    having cl.qty_received - coalesce(sum(c.qty), 0) > 0.0001
     order by cl.received_date, cl.created_at`;

  let need = round4(qty);
  const draws: ConsignmentDraw[] = [];

  for (const lot of lots) {
    if (need <= 0) break;
    const remaining = round4(Number(lot.remaining));
    const take = Math.min(remaining, need);
    if (take <= 0) continue;
    draws.push({
      lotId: lot.id, qty: take,
      pricingMethod: lot.pricing_method, pricingValue: Number(lot.pricing_value),
      consignorId: lot.consignor_id,
    });
    need = round4(need - take);
  }

  if (need > 0.0001) {
    throw new Error(
      consignorId
        ? "Not enough of this consignor's stock at this location to cover the quantity requested"
        : "Not enough consigned stock in any lot at this location to cover the quantity requested"
    );
  }

  return { draws };
}

/**
 * Every receipt is its own lot — a goods receipt, a sales return, a found
 * adjustment. `receivedAt` is a full timestamp when the caller has one (the
 * actual time stock arrived, not just the document's date) — falls back to
 * midnight on the document date otherwise, same as before this existed.
 */
/**
 * Which of these items keep an identity per unit, and the rule that follows.
 *
 * Asked once per posting rather than per line, because a receipt of twenty
 * lines would otherwise ask twenty times for an answer that does not change.
 */
async function serialTracking(tx: TransactionSql, lines: { itemId: string; serials?: string[] }[]) {
  const itemIds = [...new Set(lines.map((l) => l.itemId))];
  if (itemIds.length === 0) return new Set<string>();
  const rows = await tx`
    select id, code, identity from item
     where id = any(${itemIds}) and identity in ('IMEI', 'SERIAL', 'OPTIONAL')`;
  const named = new Set<string>();
  for (const r of rows as unknown as { id: string; code: string; identity: string }[]) {
    if (r.identity !== "OPTIONAL") { named.add(r.id); continue; }
    // Optional: this document names every unit of the item or none of them.
    // Half a carton named would leave nobody able to say which half.
    const mine = lines.filter((l) => l.itemId === r.id);
    const withSerials = mine.filter((l) => (l.serials ?? []).some((s) => s.trim())).length;
    if (withSerials === mine.length) named.add(r.id);
    else if (withSerials > 0) {
      throw new Error(`${r.code}: record serial numbers on every line of it on this document, or on none.`);
    }
  }
  return named;
}

/** Whether an item's units may be named or not, receipt by receipt. */
async function isOptionalTracking(tx: TransactionSql, itemId: string) {
  const [r] = await tx`select identity from item where id = ${itemId}`;
  return r?.identity === "OPTIONAL";
}

/**
 * Units of an optional item here that carry a serial. Stock without serials
 * is what is left beside them, and an issue without serials may take only
 * that — a named watch leaves by its name or not at all.
 */
async function namedOnHand(tx: TransactionSql, companyId: string, itemId: string, locationId: string) {
  const [r] = await tx`
    select coalesce(sum(fn_lot_named_on_hand(sl.id)), 0)::float as n from stock_lot sl
     where sl.company_id = ${companyId} and sl.item_id = ${itemId} and sl.location_id = ${locationId}`;
  return Number(r.n);
}

/**
 * A line's serials must match its quantity exactly, and only where the item
 * asks for them.
 *
 * Both directions are refusals, and both matter. Too few is a unit nobody can
 * account for — a receipt for twelve handsets carrying eleven IMEIs has lost
 * a phone, and the moment to find that out is while the carton is open rather
 * than at a stock count in March. Too many is a keying slip that would
 * otherwise put a phantom handset on the shelf.
 *
 * And serials on an untracked item are refused rather than ignored. Silently
 * dropping them would let somebody believe their biscuits are traceable.
 */
function assertSerials(
  lines: { itemId: string; qty: number; serials?: string[] }[],
  tracked: Set<string>,
  verb: string
) {
  const seen = new Map<string, number>();
  lines.forEach((l, i) => {
    const given = (l.serials ?? []).map((x) => x.trim()).filter(Boolean);
    if (!tracked.has(l.itemId)) {
      if (given.length > 0) {
        throw new Error(
          `Line ${i + 1}: this item does not keep a serial for each unit, so it `
          + `cannot ${verb} named ones.`
        );
      }
      return;
    }
    if (given.length !== l.qty) {
      throw new Error(
        `Line ${i + 1}: ${l.qty} unit${l.qty === 1 ? "" : "s"} to ${verb}, but `
        + `${given.length} serial${given.length === 1 ? "" : "s"} given. Every unit `
        + `of this item is identified by its own.`
      );
    }
    for (const sn of given) {
      const at = seen.get(sn);
      if (at !== undefined) {
        throw new Error(
          `${sn} appears twice on this document — on line ${at + 1} and line ${i + 1}. `
          + `A serial identifies one unit.`
        );
      }
      seen.set(sn, i);
    }
  });
  return seen;
}

// ------------------------------------------------------- serial units ----
//
// A unit points at the layer it is on now; an issue records the layer it was
// drawn from (migration 0117). Leaving draws exactly that layer. Coming back
// on to a shelf — a return, a transfer arriving, a void — puts the unit on a
// new layer, and stock_serial_event keeps where it has been.

type SerialUnit = { serialId: string; serialNo: string; lotId: string };

const SERIAL_STATUS: Record<string, string> = {
  SOLD: "already sold", RETURNED_TO_SUPPLIER: "returned to the supplier",
  WRITTEN_OFF: "written off", ISSUED: "already issued",
  RESERVED: "reserved — release it first", REPAIR: "in repair",
};

/**
 * Lock each named unit and check it can leave from this location.
 *
 * Locked before it is read, so two tills scanning one phone queue here and
 * the second finds it gone — the check runs after the wait, not before it.
 * Accepts IMEI 1 or IMEI 2.
 */
async function claimSerials(
  tx: TransactionSql, companyId: string, itemId: string, locationId: string,
  serials: string[],
): Promise<SerialUnit[]> {
  const units: SerialUnit[] = [];
  const wanted = serials.map((raw) => raw.trim());
  if (wanted.length === 0) return units;
  // Every unit on the line in one lock and one status read. Locked in id
  // order, so two tills claiming overlapping units cannot deadlock.
  // A scanned IMEISV (16 digits) also looks for the IMEI it stands for.
  const keys = [...new Set(wanted.flatMap(lookupKeys))];
  const found = await tx`
    select id, item_id, serial_no, imei2 from stock_serial
     where company_id = ${companyId} and (serial_no = any(${keys}) or imei2 = any(${keys}))
     order by id
       for update`;
  const status = found.length === 0 ? [] : await tx`
    select serial_id, status, location_id, location_name, stock_lot_id, item_code
      from v_stock_serial where serial_id = any(${found.map((f) => f.id)})`;
  const statusOf = new Map(status.map((s) => [s.serial_id, s]));
  for (const [i, scanned] of wanted.entries()) {
    // As scanned first; only then the IMEI behind an IMEISV. The line then
    // carries the real IMEI, so later steps (the invoice's claim on the
    // delivery, the serial events) see the number the phone is filed under.
    const sn = lookupKeys(scanned).find((k) => found.some((f) => f.serial_no === k || f.imei2 === k)) ?? scanned;
    if (sn !== scanned) serials[i] = sn;
    const s = found.find((f) => f.serial_no === sn) ?? found.find((f) => f.imei2 === sn);
    if (!s) throw new Error(`${scanned} was never received.`);
    const st = statusOf.get(s.id)!;
    if (st.status !== "IN_STOCK") {
      throw new Error(`${sn} is ${SERIAL_STATUS[st.status] ?? st.status.toLowerCase()}.`);
    }
    if (s.item_id !== itemId) throw new Error(`${sn} is a ${st.item_code}, not the item on this line.`);
    if (st.location_id !== locationId) {
      const [q] = await tx`select is_quarantine, is_transit from location where id = ${st.location_id}`;
      if (q?.is_transit) throw new Error(`${sn} is on the way (${st.location_name}). Mark it delivered on its invoice, or receive it back first.`);
      throw new Error(q?.is_quarantine
        ? `${sn} is in quarantine (${st.location_name}): it was rejected or returned faulty. ` +
          `Release it from quarantine first if it has been checked and found good.`
        : `${sn} is at ${st.location_name}. Transfer it here first.`);
    }
    units.push({ serialId: s.id, serialNo: s.serial_no, lotId: st.stock_lot_id });
  }
  return units;
}

/**
 * Rows inserted 5,000 at a time. Postgres takes at most 65,534 parameters in
 * one statement, and a goods receipt line's IMEIs go in together at nine
 * values each: one line of more than about 7,280 phones failed outright —
 * found by load testing. Chunks keep a bulk insert far under the limit.
 */
async function insertInChunks(
  tx: TransactionSql, table: string, rows: Record<string, unknown>[], returnIds = false,
): Promise<{ id: string }[]> {
  const out: { id: string }[] = [];
  for (let i = 0; i < rows.length; i += 5000) {
    const part = rows.slice(i, i + 5000);
    const r = returnIds
      ? await tx`insert into ${tx(table)} ${tx(part)} returning id`
      : await tx`insert into ${tx(table)} ${tx(part)}`;
    out.push(...(r as unknown as { id: string }[]));
  }
  return out;
}

/** The units left on this movement, each tied to the slice it left on. */
async function recordSerialIssues(
  tx: TransactionSql, companyId: string, movementId: string,
  units: SerialUnit[], consumptionIds: string[],
  event: { kind: string; documentId: string; locationId: string } | null,
) {
  if (units.length === 0) return;
  await insertInChunks(tx, "stock_serial_issue", units.map((u, i) => ({
    company_id: companyId, serial_id: u.serialId, stock_movement_id: movementId,
    lot_id: u.lotId, consumption_id: consumptionIds[i],
  })));
  if (event) {
    await insertInChunks(tx, "stock_serial_event", units.map((u) => ({
      company_id: companyId, serial_id: u.serialId, event: event.kind,
      document_id: event.documentId, from_location_id: event.locationId, lot_id: u.lotId,
    })));
  }
}

/** Units back on a shelf, on the layer that brought them there. */
export async function moveSerialsTo(
  tx: TransactionSql, companyId: string, serialIds: string[], lotId: string,
  event: { kind: string; documentId: string; from?: string | null; to: string },
) {
  if (serialIds.length === 0) return;
  await tx`update stock_serial set stock_lot_id = ${lotId} where id = any(${serialIds})`;
  await insertInChunks(tx, "stock_serial_event", serialIds.map((id) => ({
    company_id: companyId, serial_id: id, event: event.kind, document_id: event.documentId,
    from_location_id: event.from ?? null, to_location_id: event.to, lot_id: lotId,
  })));
}

export async function createFifoLot(
  tx: TransactionSql, companyId: string, itemId: string, locationId: string,
  receivedAt: string, unitCost: number, qty: number, stockMovementId: string,
  /** The lot these goods arrived under, for items that track batches. */
  batch?: { batchNo?: string | null; expiryDate?: string | null },
) {
  // Returns the layer it made, for the one caller that needs to hang unit
  // identities off it. Every other caller ignores it, as before.
  const [lot] = await tx`
    insert into stock_lot (company_id, item_id, location_id, received_date, unit_cost,
                           qty_received, stock_movement_id, batch_no, expiry_date)
    values (${companyId}, ${itemId}, ${locationId}, ${receivedAt}::timestamptz, ${unitCost},
            ${qty}, ${stockMovementId},
            ${batch?.batchNo?.trim() || null}, ${batch?.expiryDate || null})
    returning id`;
  return lot.id as string;
}

// ------------------------------------------------------------ pack sizes --
//
// A distributor buys in cartons and sells in pieces. The stock ledger only
// ever speaks in the item's own unit — one ledger, one unit, one cost per
// unit — so a line typed in cartons is converted once, here, and everything
// downstream sees pieces as it always has.
//
// The factor is resolved from item_uom and then written onto the line. That
// is the same rule as a dated tax rate, for the same reason: a supplier who
// changes from 24s to 20s next year must not restate what last year's
// receipts meant. The master says what may be used; the line records what
// was used.

type PackFactor = { factor: number; uomId: string };

/**
 * How many base units one entered unit is.
 *
 * A line with no unit named, or one naming the item's own unit, is 1 — which
 * is every line this app wrote before packs existed, so nothing already
 * posted changes meaning.
 */
async function packFactor(
  tx: TransactionSql, itemId: string, uomId: string | null | undefined,
  baseUomId: string,
): Promise<PackFactor> {
  if (!uomId || uomId === baseUomId) return { factor: 1, uomId: baseUomId };
  const [row] = await tx`
    select factor from v_item_pack where item_id = ${itemId} and uom_id = ${uomId}`;
  if (!row) {
    const [u] = await tx`select code from uom where id = ${uomId}`;
    const [i] = await tx`select code, name from item where id = ${itemId}`;
    throw new Error(
      `${i?.code ?? "This item"} has no pack size for ${u?.code ?? "that unit"}. ` +
      `Add one under the item before buying or selling in it, or enter the ` +
      `quantity in its own unit.`
    );
  }
  const factor = Number(row.factor);
  if (!(factor > 0)) {
    throw new Error("A pack size has to hold more than nothing");
  }
  return { factor, uomId };
}

/** Lines with their quantity in the item's own unit, so cartons can be held
 *  against a source document counted in pieces. */
async function inBaseQty<T extends { itemId: string; qty: number; uomId?: string | null }>(
  tx: TransactionSql, lines: ReadonlyArray<T>,
): Promise<T[]> {
  const out: T[] = [];
  for (const l of lines) {
    const [item] = l.uomId ? await tx`select base_uom_id from item where id = ${l.itemId}` : [];
    const factor = item ? (await packFactor(tx, l.itemId, l.uomId, item.base_uom_id as string)).factor : 1;
    out.push({ ...l, qty: round4(l.qty * factor) });
  }
  return out;
}

/**
 * A corrected sale, its lines naming the batches the goods really left from:
 * a correction changes the paper, never what went out. An item whose quantity
 * no longer matches what left is left to the engine.
 */
async function withBatchesSold(tx: TransactionSql, documentId: string, lines: InvoiceLine[]): Promise<InvoiceLine[]> {
  const sold = await tx`
    select m.item_id, l.batch_no, to_char(l.expiry_date, 'YYYY-MM-DD') as expiry_date, sum(c.qty)::float as qty
      from stock_movement m
      join item i on i.id = m.item_id and i.tracks_batch
      join stock_lot_consumption c on c.stock_movement_id = m.id
      join stock_lot l on l.id = c.lot_id
      left join document_line dl on dl.id = m.document_line_id
     where m.document_id = ${documentId} and m.qty < 0
     group by m.item_id, dl.line_no, m.id, l.batch_no, l.expiry_date
     order by dl.line_no, l.expiry_date nulls first, l.batch_no`;
  if (!sold.length) return lines;
  const base = await inBaseQty(tx, lines);
  const left = new Map<string, BatchPick[]>();
  for (const r of sold) {
    left.set(r.item_id, [...(left.get(r.item_id) ?? []), { batchNo: r.batch_no, expiryDate: r.expiry_date, qty: Number(r.qty) }]);
  }
  const total = (xs: { qty: number }[]) => xs.reduce((n, x) => n + x.qty, 0);
  for (const [item, picks] of left) {
    if (Math.abs(total(picks) - total(base.filter((l) => l.itemId === item))) > 0.0001) left.delete(item);
  }
  return lines.map((l, i) => (left.has(l.itemId) ? { ...l, batches: takePicks(left.get(l.itemId)!, base[i].qty) } : l));
}

/**
 * A return typed in packs, turned into the item's own unit. Stock, cost
 * layers and GR/IR all count base units, so everything after this sees base
 * quantities and per-base prices; the line keeps what was typed (`entered`)
 * so the document still reads "2 BOX".
 */
async function returnInBaseUnits(tx: TransactionSql, lines: ReturnLine[]): Promise<ReturnLine[]> {
  const out: ReturnLine[] = [];
  for (const l of lines) {
    const [item] = l.uomId ? await tx`select base_uom_id from item where id = ${l.itemId}` : [];
    if (!item) { out.push(l); continue; }
    const pack = await packFactor(tx, l.itemId, l.uomId, item.base_uom_id as string);
    out.push(pack.factor === 1 ? l : {
      ...l, qty: round4(l.qty * pack.factor), unitPrice: l.unitPrice / pack.factor,
      entered: { qty: l.qty, uomId: pack.uomId, factor: pack.factor },
    });
  }
  return out;
}

// ------------------------------------------------------- batch tracking --
//
// Per item, and two switches: a batch is traceability (which lot are these
// units from, so a recall can name them) and expiry is the extra that
// perishable goods need. An expiry with no batch to belong to is a date
// attached to nothing, so the second only applies where the first is on.
//
// Stock received before tracking was turned on has neither, and keeps
// issuing oldest-first exactly as it did. That untracked layer empties
// itself over time rather than needing a migration nobody can do honestly —
// the batch numbers for goods already on a shelf are not knowable from here.

type BatchTracking = { batch: boolean; expiry: boolean };

async function batchTracking(
  tx: TransactionSql, itemIds: string[],
): Promise<Map<string, BatchTracking>> {
  const out = new Map<string, BatchTracking>();
  if (itemIds.length === 0) return out;
  const rows = await tx`
    select id, tracks_batch, tracks_expiry from item where id = any(${[...new Set(itemIds)]})`;
  for (const r of rows as unknown as {
    id: string; tracks_batch: boolean; tracks_expiry: boolean;
  }[]) {
    out.set(r.id, { batch: r.tracks_batch, expiry: r.tracks_batch && r.tracks_expiry });
  }
  return out;
}

/**
 * Goods arriving for a tracked item have to say which lot they are. A goods
 * receipt left blank has already taken its own number by the time it asks.
 *
 * Checked in the engine rather than the form, like every other rule here: an
 * import or a script receiving stock without a batch would otherwise create a
 * layer nobody can trace, and the gap only becomes visible during a recall,
 * which is the worst possible moment to discover it.
 */
function assertBatchGiven(
  item: { id: string; code: string; name: string },
  track: BatchTracking | undefined,
  line: { batchNo?: string | null; expiryDate?: string | null },
) {
  if (!track?.batch) return;
  if (!line.batchNo?.trim()) {
    throw new Error(
      `${item.code} (${item.name}) is tracked by batch, so this receipt has to ` +
      `say which lot the goods are from.`
    );
  }
  if (track.expiry && !line.expiryDate) {
    throw new Error(
      `${item.code} (${item.name}) expires, so batch ${line.batchNo.trim()} needs ` +
      `the date it stops being sellable.`
    );
  }
}

/**
 * The bill disagreed with the receipt, so the goods were worth something
 * different from what was first recorded.
 *
 * Splits that difference by where the goods actually are. What is still on the
 * shelf gets revalued — the stock is worth what was paid for it, and the next
 * issue relieves it at the corrected figure. What has already been sold cannot
 * be revalued, because it is gone: its share goes to cost of sales, in the
 * period the correction belongs to.
 *
 *     20 still held        →  600 onto the stock, nothing expensed
 *     8 issued, 12 held    →  360 onto the stock, 240 to cost of sales
 *     20 issued            →  nothing to add to, 600 to cost of sales
 *
 * The quantity added is zero. The receipt keeps its history and nothing is
 * received twice; only the value moves, which is the whole distinction between
 * a revaluation and a second delivery.
 *
 * The difference is spread over the lot's whole received quantity rather than
 * over the units this particular bill covers, because a lot's units are
 * fungible — there is no telling a billed box from an unbilled one on the same
 * pallet. Billing 12 of 20 at thirty more each puts 360 across all twenty, and
 * a later bill for the other 8 puts the remaining 240 across them too. Both
 * bills together land the lot exactly where paying 130 for all of it would
 * have.
 */
async function adjustReceiptCost(
  tx: TransactionSql,
  input: {
    companyId: string;
    documentId: string;
    docDate: string;
    locationId: string;
    reason?: string | null;
    /**
     * What this bill settles: the receipt line, how many of its units, and
     * what the bill charges for them. `heldValue` is what GR/IR gave up for
     * those units — the difference between the two is what has to go
     * somewhere.
     */
    billed: {
      receiptLineId: string; qty: number; newUnitCost: number; heldValue: number;
    }[];
  }
): Promise<{ journal: JournalLine[]; toInventory: number; toCogs: number;
  parts: { treatment: "INVENTORY" | "COGS"; accountId: string; locationId: string; amount: number }[] }> {
  const journal: JournalLine[] = [];
  const parts: { treatment: "INVENTORY" | "COGS"; accountId: string; locationId: string; amount: number }[] = [];

  // Per item and location, because that is the grain a stock movement and an
  // inventory account both work at — several receipt lines of the same item
  // produce one revaluation between them, and goods that have moved warehouse
  // are revalued where they now sit.
  const inventoryAt = new Map<string, { itemId: string; locationId: string; amount: number }>();
  // Keyed by the account the original issue charged, so a correction lands
  // back where the cost went rather than wherever the item points today.
  // Null means the consumption predates that being recorded (0060), and falls
  // back to the item's current mapping — the best available answer, and the
  // only one for history.
  const expenseFor = new Map<string, { accountId: string | null; itemId: string; amount: number }>();

  const addInventory = (itemId: string, locationId: string, amount: number) => {
    if (amount === 0) return;
    const key = `${itemId}|${locationId}`;
    const at = inventoryAt.get(key) ?? { itemId, locationId, amount: 0 };
    at.amount = round4(at.amount + amount);
    inventoryAt.set(key, at);
  };
  const addExpense = (accountId: string | null, itemId: string, amount: number) => {
    if (amount === 0) return;
    const key = `${accountId ?? "-"}|${itemId}`;
    const at = expenseFor.get(key) ?? { accountId, itemId, amount: 0 };
    at.amount = round4(at.amount + amount);
    expenseFor.set(key, at);
  };

  /**
   * Put `value` onto this lot, and follow it wherever the goods went.
   *
   * The lot's units are fungible, so the value is spread across everything it
   * received and then split three ways by where those units are now:
   *
   *   still on this shelf   →  the inventory account for this location
   *   sold, or written off  →  cost of sales; they are gone and cannot be
   *                            revalued, only expensed
   *   moved to another      →  neither. They are still ours and still stock,
   *   warehouse                just somewhere else — so the value follows
   *                            them into the lot the transfer created, and
   *                            the same split happens again there.
   *
   * That third case is the one worth stating plainly: a transfer consumes the
   * source lot exactly as a sale does, so counting consumption alone expensed
   * goods that were sitting on a shelf two towns away, and left them costed at
   * the old figure for whoever sold them next.
   *
   * Conserves exactly at every level: remaining, sold and transferred add back
   * to what the lot received, so the three shares add back to `value`.
   */
  const placeOnLot = async (
    lotId: string, value: number, depth: number,
  ): Promise<void> => {
    if (value === 0) return;
    // Transfers only ever move value to a lot created later, so a cycle is not
    // reachable. The cap is here so that a future path which could cycle fails
    // loudly and finitely rather than hanging a posting transaction.
    if (depth > MAX_TRANSFER_DEPTH) {
      throw new Error(
        `Goods from this receipt have been moved between warehouses more than ` +
        `${MAX_TRANSFER_DEPTH} times, which is as far as a cost correction ` +
        `follows them. Correct the cost at the warehouse holding them now.`
      );
    }

    const [lot] = await tx`
      select sl.id, sl.item_id, sl.location_id, sl.qty_received
        from stock_lot sl where sl.id = ${lotId}
         for update`;
    if (!lot) return;

    const received = Number(lot.qty_received);
    if (received <= 0) return;

    // Everything that has come off this lot, and what took it.
    // A cost-layer split (landed cost) is not a sale either: the phone is on
    // the shelf, on a layer of its own, and the value follows it there.
    const draws = await tx`
      select c.qty, c.expense_account_id, d.doc_type, sm.document_id, r.to_lot_id
        from stock_lot_consumption c
        join stock_movement sm on sm.id = c.stock_movement_id
        left join document d on d.id = sm.document_id
        left join landed_cost_relayer r on r.consumption_id = c.id
       where c.lot_id = ${lotId}`;

    let sold = 0;
    const spent: { accountId: string | null; qty: number }[] = [];
    const moved: { documentId: string; qty: number }[] = [];
    const split: { lotId: string; qty: number }[] = [];
    for (const d of draws) {
      const q = Number(d.qty);
      if (d.to_lot_id) {
        split.push({ lotId: d.to_lot_id as string, qty: q });
      } else if (["STOCK_TRANSFER", "BASKET_MADE", "BASKET_OPENED"].includes(d.doc_type as string) && d.document_id) {
        moved.push({ documentId: d.document_id as string, qty: q });
      } else {
        sold = round4(sold + q);
        spent.push({ accountId: (d.expense_account_id as string) ?? null, qty: q });
      }
    }
    const transferred = round4(moved.reduce((t, m) => round4(t + m.qty), 0)
      + split.reduce((t, m) => round4(t + m.qty), 0));
    const remaining = Math.max(0, round4(received - sold - transferred));

    // Rounded before it is used, not after, because this is the figure the lot
    // actually stores — numeric(18,4) would round it on the way in anyway.
    // Adding 100 across three units and later relieving 3 × 33.3333 leaves a
    // tenth of a cent behind forever; rounding here and letting the last share
    // absorb the remainder leaves nothing.
    const perUnit = round4(value / received);

    await tx`
      insert into stock_lot_adjustment
        (company_id, lot_id, document_id, delta_unit_cost,
         qty_remaining, qty_issued, reason)
      values
        (${input.companyId}, ${lot.id}, ${input.documentId}, ${perUnit},
         ${remaining}, ${round4(sold + transferred)}, ${input.reason ?? null})`;

    addInventory(lot.item_id as string, lot.location_id as string,
      round4(remaining * perUnit));
    for (const sp of spent) {
      addExpense(sp.accountId, lot.item_id as string, round4(sp.qty * perUnit));
    }

    for (const m of split) {
      await placeOnLot(m.lotId, round4(m.qty * perUnit), depth + 1);
    }
    for (const m of moved) {
      // Goods put in a basket are part of what the basket cost (0303), and a
      // basket opened gives its cost back to them: shared by what each came
      // back at, and what was broken or thrown away takes its share to the
      // account that bore it.
      const parts = await tx`
        select sl.id as lot, null::uuid as account, sm.total_cost::float as v, sm.qty::float as q, sm.item_id
          from stock_movement sm join document d on d.id = sm.document_id and d.doc_type in ('BASKET_MADE', 'BASKET_OPENED')
          join stock_lot sl on sl.stock_movement_id = sm.id
         where sm.document_id = ${m.documentId} and sm.qty > 0
        union all
        select null, r.account_id, dl.net_amount::float, dl.base_qty::float, dl.item_id
          from document_line dl join foc_reason r on r.id = dl.foc_reason_id
          join document d on d.id = dl.document_id and d.doc_type = 'BASKET_OPENED'
         where dl.document_id = ${m.documentId}`;
      if (parts.length) {
        const by = parts.some((p) => p.v > 0) ? "v" : "q", whole = parts.reduce((t, p) => t + Number(p[by]), 0), share = round4(m.qty * perUnit);
        let left = share;
        for (const [i, p] of parts.entries()) {
          const part = i === parts.length - 1 ? left : round4(share * Number(p[by]) / whole);
          left = round4(left - part);
          if (p.lot) await placeOnLot(p.lot as string, part, depth + 1);
          else addExpense(p.account as string, p.item_id as string, part);
        }
        continue;
      }
      // The lot that transfer created at the other end. One inbound movement
      // per transfer line, so one lot — and this source lot may be only part
      // of what filled it, which is why the value carried is this lot's share
      // rather than the whole of it.
      const [dest] = await tx`
        select sl.id from stock_lot sl
          join stock_movement sm on sm.id = sl.stock_movement_id
         where sm.document_id = ${m.documentId}
           and sm.item_id = ${lot.item_id}
           and sm.qty > 0
         order by sl.created_at
         limit 1`;
      if (!dest) {
        // No lot at the far end — the transfer covered a negative balance
        // rather than landing on a shelf. Nothing to revalue, so it is spent,
        // and nothing recorded where, so the item's mapping decides.
        addExpense(null, lot.item_id as string, round4(m.qty * perUnit));
        continue;
      }
      await placeOnLot(dest.id as string, round4(m.qty * perUnit), depth + 1);
    }
  };

  for (const b of input.billed) {
    const difference = round4(b.qty * b.newUnitCost - b.heldValue);
    if (difference === 0) continue;

    // Which lots this receipt line put on the shelf: the line's own, through
    // the movement it wrote. Matching by receipt and item instead shared one
    // line's correction with every other line of that item — three phones
    // received on three lines, one billed 300,000 dearer, and all three went
    // up 100,000. A unit's cost is its own line's.
    //
    // A receipt movement that names no line predates lines being recorded on
    // movements; for those the receipt and the item is still the only match.
    const [receiptLine] = await tx`
      select document_id, item_id from document_line where id = ${b.receiptLineId}`;
    if (!receiptLine) continue;
    const [byLine] = await tx`
      select exists (select 1 from stock_movement
                      where document_id = ${receiptLine.document_id}
                        and document_line_id is not null and qty > 0) as yes`;
    const ofLine = byLine.yes
      ? tx`sm.document_line_id = ${b.receiptLineId}`
      : tx`sm.document_id = ${receiptLine.document_id} and sl.item_id = ${receiptLine.item_id}`;

    // Locked on its own first: Postgres refuses FOR UPDATE on a query that
    // groups, and everything below has to see a stable picture.
    await tx`
      select sl.id from stock_lot sl
        join stock_movement sm on sm.id = sl.stock_movement_id
       where ${ofLine}
       order by sl.created_at
         for update of sl`;

    const lots = await tx`
      select sl.id, sl.qty_received
        from stock_lot sl
        join stock_movement sm on sm.id = sl.stock_movement_id
       where ${ofLine}
       order by sl.created_at`;

    /*
     * Units of this line that never reached the shelf: they covered goods
     * already sold short, and settleNegativeStock charged them out on arrival
     * at the receipt's price. They are sold units like any other, so their
     * share of the correction goes where that shortage's cost went — not onto
     * the lot, which would value the units still on the shelf at the whole
     * line's difference. A shortage a transfer created is left out: its goods
     * are stock at the other warehouse with no layer to put the value on, and
     * the caller sends that share to variance, as before.
     */
    const covered = byLine.yes ? await tx`
      select ns.expense_account_id, ns.to_location_id, sum(s.qty)::float as qty
        from negative_stock_settlement s
        join negative_stock ns on ns.id = s.negative_stock_id
        join stock_movement sm on sm.id = s.stock_movement_id
       where sm.document_line_id = ${b.receiptLineId} and sm.qty > 0
       group by ns.expense_account_id, ns.to_location_id` : [];

    // Nothing to revalue: the goods never became a lot and covered nothing. A
    // receipt from before lot tracking. The caller sends what is left to
    // variance, which is where a difference with no goods behind it belongs.
    if (lots.length === 0 && covered.length === 0) continue;

    const received = lots.reduce((t: number, l: Record<string, unknown>) =>
      t + Number(l.qty_received), 0)
      + covered.reduce((t: number, c: Record<string, unknown>) => t + Number(c.qty), 0);
    if (received <= 0) continue;

    for (const c of covered as unknown as Array<{
      expense_account_id: string | null; to_location_id: string | null; qty: number;
    }>) {
      if (c.to_location_id) continue;
      addExpense(c.expense_account_id, receiptLine.item_id as string,
        round4(difference * (Number(c.qty) / received)));
    }

    // One lot per line, normally. Only the older match above can find several
    // (a receipt's lines of one item together), and then the difference is
    // shared in proportion to what each brought in.
    for (const lot of lots) {
      await placeOnLot(
        lot.id as string,
        round4(difference * (Number(lot.qty_received) / received)),
        0,
      );
    }
  }

  // The stock ledger has to move with the inventory account, or
  // v_check_inventory_reconciliation stops tying. Quantity zero: this is what
  // the goods are worth, not more of them.
  let toInventory = 0;
  for (const at of inventoryAt.values()) {
    if (at.amount === 0) continue;
    await tx`
      insert into stock_movement
        (company_id, item_id, location_id, movement_date, qty, unit_cost,
         total_cost, document_id)
      values
        (${input.companyId}, ${at.itemId}, ${at.locationId}, ${input.docDate}::date,
         0, 0, ${at.amount}, ${input.documentId})`;

    const inv = await tx`select fn_stock_account(${input.companyId}, ${at.itemId}, ${at.locationId}) as a`;
    journal.push({ accountId: inv[0].a, amount: at.amount, locationId: at.locationId });
    parts.push({ treatment: "INVENTORY", accountId: inv[0].a, locationId: at.locationId, amount: at.amount });
    toInventory = round4(toInventory + at.amount);
  }

  let toCogs = 0;
  for (const at of expenseFor.values()) {
    if (at.amount === 0) continue;
    const accountId = at.accountId ?? (await tx`
      select fn_resolve_account_for_item(
        ${input.companyId}, 'COGS', ${at.itemId}) as a`)[0].a as string;
    journal.push({ accountId, amount: at.amount, locationId: input.locationId });
    parts.push({ treatment: "COGS", accountId, locationId: input.locationId, amount: at.amount });
    toCogs = round4(toCogs + at.amount);
  }

  return { journal, toInventory, toCogs, parts };
}

/**
 * Put `amount` onto a receipt line's goods, wherever they are now — the same
 * walk a supplier bill's price correction takes (adjustReceiptCost): on the
 * shelf it is stock value, sold it is cost of sales, moved it follows them.
 * Landed cost uses it for goods without an IMEI, which are one cost layer per
 * receipt line rather than a phone each.
 */
export async function addValueToReceiptLine(tx: TransactionSql, input: {
  companyId: string; documentId: string; docDate: string; locationId: string; reason: string;
  receiptLineId: string; amount: number;
}) {
  // A difference of exactly `amount`: one unit billed at it, nothing held.
  return adjustReceiptCost(tx, { ...input, billed: [{ receiptLineId: input.receiptLineId, qty: 1, newUnitCost: input.amount, heldValue: 0 }] });
}

/**
 * A return or a found-stock adjustment has no purchase price of its own —
 * it needs some cost to come back in at. Uses the cost of the newest open
 * lot at this location as the best available "what stock is worth right
 * now" estimate, falling back to the most recent lot ever received (even if
 * fully drawn down) if nothing is currently open, and zero only if this
 * item has never been received here at all.
 */
async function estimateCurrentCost(
  tx: TransactionSql, companyId: string, itemId: string, locationId: string
): Promise<number> {
  const [open] = await tx`
    select unit_cost from v_stock_lot_open
     where company_id = ${companyId} and item_id = ${itemId} and location_id = ${locationId}
     order by received_date desc, unit_cost desc
     limit 1`;
  if (open) return Number(open.unit_cost);

  const [last] = await tx`
    select unit_cost from stock_lot
     where company_id = ${companyId} and item_id = ${itemId} and location_id = ${locationId}
     order by received_date desc, created_at desc
     limit 1`;
  return last ? Number(last.unit_cost) : 0;
}

/**
 * A return linked to the sale it came from should carry what those units
 * actually cost when they left, not today's cost. Sales invoices never move
 * stock themselves — postSaleWithDelivery always posts a separate DELIVERY
 * and points the invoice's source_document_id at it — so this walks that
 * one hop when given an invoice, then averages what the delivery's own FIFO
 * consumption paid for this item. Null if the link doesn't lead anywhere
 * costed (no delivery, or the item wasn't on it), so the caller can fall
 * back to estimateCurrentCost.
 */
/**
 * The cost layers a return brings back, in the order they were issued.
 *
 * A delivery can draw from several FIFO layers at once — five units at 100
 * and five at 900 — and averaging them values every returned unit at 500, a
 * price nothing was ever bought at. Instead the layers the original delivery
 * consumed are walked in the order they were consumed, the quantity earlier
 * returns already took is skipped, and this return takes the next slice.
 *
 * First issued is first returned. Which physical unit came back is
 * unknowable, so the rule is a convention rather than a discovery — but it
 * is the same convention FIFO already uses going out, it is deterministic,
 * and returning a whole delivery restores exactly what leaving it cost.
 */
type ReturnLayer = {
  qty: number; unitCost: number;
  /** The batch it left from: goods that come back are still that batch, with its own expiry. */
  batchNo?: string | null; expiryDate?: string | null;
  /** Still waiting in 1090 for an invoice: the slice it left on. */
  heldConsumptionId?: string;
};

async function resolveReturnLayers(
  tx: TransactionSql,
  companyId: string,
  sourceDocumentId: string,
  itemId: string,
  qty: number,
  alreadyReturned: number
): Promise<ReturnLayer[] | null> {
  const deliveryId = await resolveDeliveryBehind(tx, companyId, sourceDocumentId);
  if (!deliveryId) return null;

  const consumed = await tx`
    select c.qty, c.unit_cost, l.batch_no, to_char(l.expiry_date, 'YYYY-MM-DD') as expiry_date
      from stock_movement sm
      join stock_lot_consumption c on c.stock_movement_id = sm.id
      join stock_lot l on l.id = c.lot_id
     where sm.company_id = ${companyId} and sm.document_id = ${deliveryId}
       and sm.item_id = ${itemId}
     order by l.received_date, l.created_at, (select dl.line_no from stock_movement m join document_line dl on dl.id = m.document_line_id where m.id = l.stock_movement_id) nulls last, l.id, c.created_at`;

  if (consumed.length === 0) return null;

  let skip = alreadyReturned;
  let left = qty;
  const layers: ReturnLayer[] = [];

  for (const c of consumed) {
    if (left <= 0) break;
    let available = Number(c.qty);

    if (skip > 0) {
      const skipped = Math.min(skip, available);
      skip = round4(skip - skipped);
      available = round4(available - skipped);
      if (available <= 0) continue;
    }

    const take = Math.min(available, left);
    layers.push({ qty: take, unitCost: Number(c.unit_cost), batchNo: c.batch_no, expiryDate: c.expiry_date });
    left = round4(left - take);
  }

  // More is being returned than that delivery ever issued. The quantity cap
  // in assertWithinSource is what normally prevents this; if it is reached
  // anyway, the remainder has no layer to come back to and the caller falls
  // back to a current-cost estimate rather than inventing one here.
  return left > 0 ? null : layers;
}

/**
 * What goods returned against a source come back at, and from where.
 *
 * Returned against a delivery, the goods first come off what is still
 * waiting there for an invoice: their cost is in 1090, not in cost of sales,
 * because no invoice has recognised it (D8). Those slices are marked so the
 * return takes them out of 1090 and the delivery stops waiting for them.
 * Anything beyond that was already billed and comes back from cost of sales,
 * as before. Returned against an invoice, everything was billed.
 */
async function returnLayersFor(
  tx: TransactionSql, companyId: string, sourceDocumentId: string,
  itemId: string, qty: number, alreadyReturned: number,
): Promise<ReturnLayer[] | null> {
  const [src] = await tx`select doc_type from document where id = ${sourceDocumentId} and company_id = ${companyId}`;
  if (src?.doc_type !== "DELIVERY") {
    return resolveReturnLayers(tx, companyId, sourceDocumentId, itemId, qty, alreadyReturned);
  }
  const waiting = await tx`
    select v.consumption_id, v.qty_unclaimed::float as qty, v.unit_cost::float as unit_cost,
           l.batch_no, to_char(l.expiry_date, 'YYYY-MM-DD') as expiry_date
      from v_delivery_cost_unclaimed v
      join stock_lot_consumption c on c.id = v.consumption_id
      join stock_lot l on l.id = c.lot_id
     where v.company_id = ${companyId} and v.document_id = ${sourceDocumentId} and v.item_id = ${itemId}
     order by l.received_date, l.created_at, l.id, c.id`;
  const out: ReturnLayer[] = [];
  let left = round4(qty);
  for (const w of waiting as unknown as Array<{ consumption_id: string; qty: number; unit_cost: number; batch_no: string | null; expiry_date: string | null }>) {
    if (left <= 1e-9) break;
    const take = round4(Math.min(left, w.qty));
    if (take <= 0) continue;
    out.push({ qty: take, unitCost: w.unit_cost, batchNo: w.batch_no, expiryDate: w.expiry_date, heldConsumptionId: w.consumption_id });
    left = round4(left - take);
  }
  if (left <= 1e-9) return out;
  const billed = await resolveReturnLayers(tx, companyId, sourceDocumentId, itemId, left,
    round4(alreadyReturned + qty - left));
  return billed ? [...out, ...billed] : null;
}

/** The delivery that actually moved the goods, given a sale or the delivery itself. */
async function resolveDeliveryBehind(
  tx: TransactionSql, companyId: string, sourceDocumentId: string
): Promise<string | null> {
  const [src] = await tx`
    select doc_type, source_document_id from document
     where id = ${sourceDocumentId} and company_id = ${companyId}`;
  if (!src) return null;

  if (src.doc_type === "DELIVERY") return sourceDocumentId;

  // A counter sale moved the goods itself, so it is its own delivery.
  if (src.doc_type === "SALES_INVOICE") {
    const [own] = await tx`
      select 1 as yes from stock_movement
       where document_id = ${sourceDocumentId} and qty < 0 limit 1`;
    if (own) return sourceDocumentId;
  }

  if (src.doc_type === "SALES_INVOICE" && src.source_document_id) {
    const [linked] = await tx`
      select doc_type from document where id = ${src.source_document_id} and company_id = ${companyId}`;
    if (linked?.doc_type === "DELIVERY") return src.source_document_id;
  }

  return null;
}

/** Collapses journal lines that hit the same account, dropping any that net to zero. */
function consolidate(lines: JournalLine[]): JournalLine[] {
  const byKey = new Map<string, JournalLine>();

  for (const l of lines) {
    // A yuan line and a kyat line on one account are two different things
    // owed, and never collapse into one.
    const key = `${l.accountId}|${l.partnerId ?? ""}|${l.locationId ?? ""}|${l.currency ?? ""}|${l.memo ?? ""}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.amount = round4(existing.amount + l.amount);
      if (l.currency) existing.fcAmount = round4((existing.fcAmount ?? 0) + (l.fcAmount ?? 0));
    } else byKey.set(key, { ...l, amount: round4(l.amount) });
  }

  return [...byKey.values()].filter((l) => l.amount !== 0);
}

/**
 * Writes one balanced journal entry.
 *
 * `defaultLocationId` is the branch dimension: the location of the document
 * being posted, stamped onto every line that does not name one of its own.
 * It is applied here rather than at each journal.push because there are
 * twenty-six of those and nine had silently omitted it — including revenue,
 * which made a per-branch profit report read zero everywhere. Defaulting at
 * the one choke point means a line has to opt out deliberately, and any
 * posting written later inherits the dimension without having to remember.
 *
 * The default is applied before consolidation so that a line carrying an
 * explicit location and a defaulted line at that same location still
 * collapse together, rather than surviving as two rows on one account.
 */
/** Hundi Advance and Hundi Payable (0282), or null where the chart has none. */
export async function hundiAccounts(db: Sql | TransactionSql, companyId: string) {
  const rows = await db`select role, account_id from system_account
    where company_id = ${companyId} and role in ('HUNDI_ADVANCE', 'HUNDI_PAYABLE')`;
  const of = (role: string) => ((rows as any[]).find((r) => r.role === role)?.account_id as string | undefined) ?? null;
  return { advance: of("HUNDI_ADVANCE"), payable: of("HUNDI_PAYABLE") };
}

/** Other Receivables and Other Payables, kept per person (0290), or null where the chart has none. */
export async function nonTradeAccounts(db: Sql | TransactionSql, companyId: string) {
  const rows = await db`select role, account_id from system_account
    where company_id = ${companyId} and role in ('NON_TRADE_RECEIVABLE', 'NON_TRADE_PAYABLE')`;
  const of = (role: string) => ((rows as any[]).find((r) => r.role === role)?.account_id as string | undefined) ?? null;
  return { receivable: of("NON_TRADE_RECEIVABLE"), payable: of("NON_TRADE_PAYABLE") };
}

/**
 * What one hundi agent holds for the shop and what the shop owes it. With a
 * transaction, the agent's row is locked first, so two postings spending the
 * same money wait for each other instead of both seeing it.
 */
export async function hundiBalances(db: Sql | TransactionSql, companyId: string, agentId: string, lock = false) {
  const [agent] = lock
    ? await db`select name from business_partner where id = ${agentId} and company_id = ${companyId} and is_hundi for update`
    : await db`select name from business_partner where id = ${agentId} and company_id = ${companyId} and is_hundi`;
  if (!agent) throw new Error("That is not one of this shop's hundi agents");
  const acc = await hundiAccounts(db, companyId);
  if (!acc.advance || !acc.payable) throw new Error("No accounts are set for Hundi Advance and Hundi Payable.");
  const [b] = await db`
    select coalesce(sum(base_amount) filter (where account_id = ${acc.advance}), 0)::float as held,
           -coalesce(sum(base_amount) filter (where account_id = ${acc.payable}), 0)::float as owed
      from journal_line where company_id = ${companyId} and partner_id = ${agentId}
       and account_id in (${acc.advance}, ${acc.payable})`;
  return { name: agent.name as string, held: round4(b.held), owed: round4(b.owed), ...acc } as
    { name: string; held: number; owed: number; advance: string; payable: string };
}

/**
 * Where a movement with a hundi agent lands (0282), in kyat on each account.
 * Towards the agent (money handed over, debits): a negative advance is filled,
 * then what the shop owes is cleared, then the rest is held. From the agent's
 * side (it paid a bill or gave money back, credits): a payable a void left in
 * debit is used first, then what it holds, then the rest is owed to it. A
 * balance a void left on the wrong side is used up by the next movement, so
 * both accounts keep their natural sign.
 */
export function hundiSplit(agent: { held: number; owed: number }, amount: number, towardsAgent: boolean) {
  if (towardsAgent) {
    const fill = Math.min(Math.max(0, -agent.held), amount);
    const clear = Math.min(Math.max(0, agent.owed), amount - fill);
    return { advance: round4(amount - clear), payable: round4(clear) };
  }
  const spare = Math.min(Math.max(0, -agent.owed), amount);
  const fromHeld = Math.min(Math.max(0, agent.held), amount - spare);
  return { advance: round4(fromHeld), payable: round4(amount - fromHeld) };
}

export async function writeJournal(
  tx: TransactionSql,
  companyId: string,
  entryDate: string,
  sourceType: string,
  sourceId: string,
  memo: string,
  lines: JournalLine[],
  defaultLocationId?: string | null
): Promise<string> {
  const located = defaultLocationId
    ? lines.map((l) => (l.locationId ? l : { ...l, locationId: defaultLocationId }))
    : lines;
  const consolidated = consolidate(located);

  const total = round4(consolidated.reduce((s, l) => s + l.amount, 0));
  if (total !== 0) {
    // The database would reject this anyway; failing here gives a better message.
    throw new Error(`Posting does not balance — debits and credits differ by ${total}`);
  }

  // Hundi Advance and Payable keep a balance per agent (0282), Other
  // Receivables and Payables one per person (0290): a line on any of them
  // without its partner leaves the account and the partners disagreeing.
  const [hundi, nonTrade] = await Promise.all([hundiAccounts(tx, companyId), nonTradeAccounts(tx, companyId)]);
  // Other Receivables and Other Payables may also be a lump sum with no name
  // (owner, 2026-12-22: some shops do not keep them per person); a name, when
  // given, is a Non-trade partner. A hundi agent is always named.
  for (const [ids, flag, nameOptional, message] of [
    [[hundi.advance, hundi.payable], "is_hundi", false, "Every line on Hundi Advance or Hundi Payable must name the hundi agent. Use the Hundi agents page."],
    [[nonTrade.receivable, nonTrade.payable], "is_non_trade", true, "A person on Other Receivables or Other Payables must be a partner marked Non-trade, or leave it as a lump sum with no name."],
  ] as const) {
    const on = consolidated.filter((l) => (ids as readonly (string | null)[]).includes(l.accountId));
    if (!on.length) continue;
    const named = [...new Set(on.map((l) => l.partnerId).filter(Boolean))] as string[];
    const [{ n }] = named.length
      ? await tx`select count(*)::int as n from business_partner where id = any(${named}) and company_id = ${companyId} and ${tx(flag)}`
      : [{ n: 0 }];
    if ((!nameOptional && on.some((l) => !l.partnerId)) || n !== named.length) throw new Error(message);
  }
  // And the other way (2026-12-21, owner: trade and non-trade never mixed): a
  // Non-trade person is never on a customer or supplier account, their
  // advances, or Payable (Other), which couriers and landed costs keep.
  const pairs = consolidated.filter((l) => l.partnerId);
  if (pairs.length) {
    const [mixed] = await tx`
      select bp.name, ac.code, ac.name as account
        from unnest(${pairs.map((l) => l.partnerId as string)}::uuid[], ${pairs.map((l) => l.accountId)}::uuid[]) as l(p, a)
        join business_partner bp on bp.id = l.p and bp.is_non_trade
        join account ac on ac.id = l.a
       where ac.subledger in ('CUSTOMER', 'SUPPLIER')
          or exists (select 1 from system_account s where s.account_id = ac.id and s.company_id = ${companyId}
                       and s.role in ('AR_CONTROL', 'AP_CONTROL', 'CUSTOMER_ADVANCE', 'SUPPLIER_ADVANCE', 'OTHER_PAYABLE'))
       limit 1`;
    if (mixed) throw new Error(`${mixed.name} is a Non-trade partner and cannot go on ${mixed.code} ${mixed.account}: trade and non-trade balances stay apart. Use Other receivables or Other payables.`);
  }

  const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${entryDate}::date) as fy`;
  const fiscalYear = fyRows[0]?.fy ?? null;
  if (!fiscalYear) {
    throw noFiscalYear(entryDate);
  }

  const noRows = await tx`
    select fn_next_document_no(${companyId}, 'JOURNAL', ${entryDate}::date) as no`;

  const [entry] = await tx`
    insert into journal_entry
      (company_id, entry_no, entry_date, fiscal_period_id, source_type, source_id, memo)
    values
      (${companyId}, ${noRows[0].no}, ${entryDate}::date, null,
       ${sourceType}, ${sourceId}, ${memo})
    returning id`;

  const [{ base_currency: base }] = await tx`select base_currency from company where id = ${companyId}`;
  let lineNo = 0;
  for (const l of consolidated) {
    lineNo++;
    // A foreign line keeps its own figure; a rounding remainder that leaves
    // no foreign amount is posted in base.
    const fcLine = Boolean(l.currency && l.currency !== base && l.fcAmount && Math.abs(l.fcAmount) > 0.00005);
    await tx`
      insert into journal_line
        (company_id, journal_entry_id, line_no, account_id, currency,
         amount, exchange_rate, base_amount, partner_id, location_id, memo)
      values
        (${companyId}, ${entry.id}, ${lineNo}, ${l.accountId}, ${fcLine ? l.currency! : base},
         ${fcLine ? l.fcAmount! : l.amount},
         ${fcLine ? round4(Math.abs(l.amount / l.fcAmount!)) || 1 : 1},
         ${l.amount}, ${l.partnerId ?? null}, ${l.locationId ?? null}, ${l.memo?.trim() || null})`;
  }

  return entry.id;
}

/**
 * Sales order: a commitment, nothing more. No stock movement, no ledger
 * entry — it exists to be delivered against (and reported as "reserved"
 * demand on the stock position) until then.
 */
export async function postSalesOrder(input: OrderInput, tx?: TransactionSql) {
  return postOrder(input, "SALES_ORDER", tx);
}

/** Purchase order: the purchase-side mirror of postSalesOrder. */
export async function postPurchaseOrder(input: OrderInput, tx?: TransactionSql) {
  return postOrder(input, "PURCHASE_ORDER", tx);
}

async function postOrder(
  input: OrderInput,
  docType: "SALES_ORDER" | "PURCHASE_ORDER",
  outer?: TransactionSql,
) {
  return inTransaction(outer, async (tx) => postOrderIn(tx, input, docType));
}

async function postOrderIn(
  tx: TransactionSql,
  input: OrderInput,
  docType: "SALES_ORDER" | "PURCHASE_ORDER"
) {
  if (input.lines.length === 0) throw new Error("An order needs at least one line");
  assertLines(input.lines);

  {
    const { companyId, partnerId, locationId, docDate, dueDate } = input;

    const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
    const fiscalYear = fyRows[0]?.fy ?? null;
    if (!fiscalYear) throw noFiscalYear(docDate);

    const { docNo, version } = await documentNumberFor(
      tx, companyId, docType, docDate, input.amendOf);

    const netTotal = round4(input.lines.reduce((s, l) => s + l.qty * (l.unitPrice ?? 0), 0));
    // Prices stay in the order's currency: an order posts nothing, and the
    // receipt against it takes the same currency and rate.
    const fx = docType === "PURCHASE_ORDER"
      ? await resolveFx(tx, companyId, input.currency, input.exchangeRate, docDate) : null;
    const [{ base_currency: baseCur }] = await tx`select base_currency from company where id = ${companyId}`;

    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, version, fiscal_year_id, doc_date, posting_date, due_date,
         partner_id, location_id, currency, exchange_rate, status,
         net_total, tax_total, gross_total, memo, posted_at, reference)
      values
        (${companyId}, ${docType}, ${docNo}, ${version}, ${fiscalYear}, ${docDate}::date,
         ${docDate}::date, ${dueDate ?? null}, ${partnerId}, ${locationId},
         ${fx?.currency ?? baseCur}, ${fx?.rate ?? 1}, 'POSTED',
         ${netTotal}, 0, ${netTotal}, ${input.memo ?? null}, now(), ${input.reference ?? null})
      returning id`;

    let lineNo = 0;
    for (const line of input.lines) {
      lineNo++;
      const [item] = await tx`select base_uom_id from item where id = ${line.itemId}`;
      if (!item) throw new Error("Item not found");

      /* Same rule as a receipt: the price is per entered unit, the ledger
         counts base units, and the line records both along with the factor
         that joined them. An order posts nothing, but what is ordered is
         what will be received, so the conversion has to be settled here or
         the receipt has nothing to honour. */
      const pack = await packFactor(tx, line.itemId, line.uomId, item.base_uom_id as string);
      const baseQty = round4(line.qty * pack.factor);
      const net = round4(line.qty * (line.unitPrice ?? 0));
      await tx`
        insert into document_line
          (company_id, document_id, line_no, item_id, location_id,
           entered_qty, entered_uom_id, conversion_factor, base_qty,
           unit_price, net_amount, tax_amount, gross_amount,
           supersedes_line_id)
        values
          (${companyId}, ${doc.id}, ${lineNo}, ${line.itemId}, ${locationId},
           ${line.qty}, ${pack.uomId}, ${pack.factor}, ${baseQty},
           ${line.unitPrice ?? 0}, ${net}, 0, ${net},
           ${line.supersedesLineId ?? null})`;
    }

    // Orders post nothing to the ledger — see docs/01-document-flow.md.
    return { id: doc.id as string, docNo: docNo as string, version };
  }
}

/**
 * Delivery: stock leaves at its FIFO cost — drawn from the oldest open lots
 * at this location — and that cost becomes COGS. This is the only
 * sales-side document that moves inventory.
 *
 *   Dr Cost of Goods Sold / Cr Inventory
 *
 * Free-of-charge lines move stock but post the cost to an expense account
 * instead of COGS.
 */
async function _postDelivery(tx: TransactionSql, input: FulfillmentInput) {
  if (input.lines.length === 0) throw new Error("A delivery needs at least one line");
  assertLines(input.lines);

  /**
   * Which units are leaving, where the item is identified unit by unit.
   *
   * Checked against what is actually on the shelf, not merely against the
   * format: a serial nobody received, one that belongs to a different item,
   * one in another warehouse, or one that has already gone out — each is a
   * different mistake and each is refused here, before a movement is written.
   */
  const serialTracked = await serialTracking(tx, input.lines);
  assertSerials(input.lines, serialTracked, "issue");
  // Locked and checked here, before a document exists, so a bad scan is
  // refused whole. Each unit's layer is what the planner then draws.
  const issuing = new Map<FulfillmentLine, SerialUnit[]>();
  for (const line of input.lines) {
    if (!serialTracked.has(line.itemId)) continue;
    issuing.set(line, await claimSerials(
      tx, input.companyId, line.itemId, input.locationId, line.serials ?? []));
  }

  const { companyId, partnerId, locationId, docDate } = input;

  const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
  const fiscalYear = fyRows[0]?.fy ?? null;
  if (!fiscalYear) throw noFiscalYear(docDate);

  const noRows = await tx`select fn_next_document_no(${companyId}, 'DELIVERY', ${docDate}::date) as no`;
  const docNo = noRows[0].no;

  // A delivery continues either the order that asked for the goods or the
  // invoice that billed for them — never a purchase document, and never
  // another customer's.
  let src: SourceDoc | null = null;
  if (input.sourceDocumentId) {
    src = await requireSource(tx, {
      id: input.sourceDocumentId,
      companyId,
      partnerId,
      expect: ["SALES_ORDER", "SALES_INVOICE", "FREE_GOODS"],
      role: "document this delivery fulfils",
    });
    await assertSourceLines(tx, input.sourceDocumentId, input.lines);
    if (src?.doc_type === "SALES_ORDER") {
      await assertOrderNotClosed(tx, input.sourceDocumentId, src.doc_no as string, "delivery");
    }
    /**
     * A free-of-charge reason has to be the one the invoice line carries.
     *
     * The reason decides which expense account the goods are charged to, so a
     * caller free to name any of them could book a sale as breakage, or
     * breakage as a sale. The screen reads it off the invoice; the engine
     * checks it is the same one rather than trusting what came back.
     */
    const isFree = src?.doc_type === "FREE_GOODS";
    if (isFree && input.lines.some((l) => !l.focReasonId || !l.sourceLineId)) {
      throw new Error(`${src!.doc_no} is free goods: a delivery for it carries only what is on it.`);
    }
    if (src?.doc_type === "SALES_INVOICE" || isFree) {
      for (const [i, line] of input.lines.entries()) {
        if (!line.focReasonId || !line.sourceLineId) continue;
        const [ok] = await tx`
          select 1 as yes from document_line
           where id = ${line.sourceLineId}
             and document_id = ${input.sourceDocumentId}
             and foc_reason_id = ${line.focReasonId}`;
        if (!ok) {
          throw new Error(
            `Line ${i + 1}: that is not the free-of-charge reason `
            + `${src.doc_no} gives for these units, so the goods would be `
            + `charged to an account the invoice never named.`
          );
        }
      }
    }
    if (src?.doc_type === "SALES_INVOICE" || isFree) {
      const [at] = await tx`select is_transit from location where id = ${locationId}`;
      await assertNotOverDelivered(tx, input.sourceDocumentId, input.lines, !!at?.is_transit);
    }
  }

  /* Goods leaving on account are credit extended, whether or not an invoice
     exists yet — which is exactly the gap the "delivered, never invoiced"
     alert counts. So the limit is checked here too.

     A delivery against a to-deliver invoice adds nothing: that invoice is
     already in receivables, and counting the goods again would charge the
     customer's limit twice for one sale. Against an order, or against
     nothing at all, this is the moment the exposure starts, valued at the
     order's agreed price where there is one and at cost where there is not. */
  const free = src?.doc_type === "FREE_GOODS";
  const gift = !!src && await invoiceSellsNothing(tx, src.id as string);
  const billedAlready = src?.doc_type === "SALES_INVOICE" || free;

  let goingOut = 0;
  // Cash on delivery draws on no credit: the goods go out against payment.
  if (!billedAlready && !input.cod) {
    for (const line of input.lines) {
      // The order's price is per unit it was typed in; the delivery may be
      // typed in another. Both sides are weighed in the item's own unit.
      const [src] = line.sourceLineId
        ? await tx`select unit_price / coalesce(nullif(conversion_factor, 0), 1) as price
                     from document_line
                    where id = ${line.sourceLineId} and item_id = ${line.itemId}
                      and document_id = ${input.sourceDocumentId ?? null}`
        : [undefined];
      const price = Number(src?.price ?? 0);
      const [item] = await tx`select base_uom_id from item where id = ${line.itemId}`;
      if (!item) throw new Error("Item not found");
      const baseQty = line.qty * (await packFactor(tx, line.itemId, line.uomId, item.base_uom_id as string)).factor;
      // Goods with no agreed price behind them are weighed at what stock
      // costs today. That is an estimate made before the FIFO layers are
      // drawn, so it will not match to the kyat what v_customer_credit
      // reports afterwards — that reads the cost actually consumed. Both
      // answer "how much is at risk"; only one of them can be exact, and it
      // is not the one that has to run before the goods move.
      goingOut += baseQty * (price > 0
        ? price
        : await estimateCurrentCost(tx, companyId, line.itemId, locationId));
    }
  }
  // Free goods may go to an event or a monastery: nobody's account, no limit.
  const creditDel = free ? { over: false } : await assertCreditLimit(
    tx, companyId, partnerId, round4(goingOut), input);

  const [doc] = await tx`
    insert into document
      (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
       partner_id, location_id, currency, exchange_rate, status,
       net_total, tax_total, gross_total, memo, posted_at, reference, source_document_id,
       delivery_fee, negative_stock_confirmed, negative_stock_confirmed_at,
       negative_stock_reason, credit_override_reason, credit_override_at, driver_id, courier_id, recipient, ship_to)
    values
      (${companyId}, 'DELIVERY', ${docNo}, ${fiscalYear}, ${docDate}::date,
       ${docDate}::date, ${partnerId}, ${locationId}, 'MMK', 1, 'POSTED',
       0, 0, 0, ${input.memo ?? null}, now(), ${input.reference ?? null}, ${input.sourceDocumentId ?? null},
       ${round4(input.deliveryFee ?? 0)},
       -- Recorded on the document rather than inferred later from the fact
       -- that stock went negative: the question asked was whether the goods
       -- physically exist, and the answer belongs where it was given.
       ${input.allowNegativeStock === true},
       ${input.allowNegativeStock === true ? new Date().toISOString() : null},
       ${input.allowNegativeStock === true
         ? (input.negativeStockReason?.trim() || null) : null},
       ${creditDel.over ? (input.creditOverrideReason?.trim() ?? null) : null},
       ${creditDel.over ? new Date() : null}, ${input.driverId ?? null}, ${input.courierId ?? null},
       (select recipient from document where id = ${input.sourceDocumentId ?? null}),
       (select ship_to from document where id = ${input.sourceDocumentId ?? null}))
    returning id`;

  const journal: JournalLine[] = [];
  let lineNo = 0;
  let deliveredValue = 0;

  for (const line of input.lines) {
    lineNo++;

    const [item] = await tx`
      select id, code, name, is_stocked, base_uom_id from item where id = ${line.itemId}`;
    if (!item) throw new Error("Item not found");
    if (!item.is_stocked) throw new Error(`${item.code} (${item.name}) is not stocked and cannot be delivered`);

    /* Cartons in, pieces on the shelf. Everything below this line that
       touches stock — what is on hand, what is short, which layers are
       drawn, what the movement records — is in base units; only the
       document line remembers that somebody typed cartons. */
    const pack = await packFactor(tx, line.itemId, line.uomId, item.base_uom_id as string);
    const baseQty = round4(line.qty * pack.factor);

    if (line.source === "CONSIGNMENT") {
      // A separate pool, never a fallback for owned stock running short —
      // that would be exactly the silent blending this design exists to
      // prevent. Carries no value: nothing owned moved, so nothing posts to
      // the ledger for this line. The document line still records the
      // quantity, at zero, the same reasoning FOC lines already use for
      // "the schema requires a zero here, and the real figure lives
      // elsewhere" — here, the real figure does not exist yet at all. It is
      // computed at settlement, from the price this customer is actually
      // being charged, not from anything decided at delivery.
      const plan = await planConsignmentConsumption(
        tx, companyId, line.itemId, locationId, baseQty, line.consignorId ?? null);

      await tx`
        insert into document_line
          (company_id, document_id, line_no, item_id, location_id,
           entered_qty, entered_uom_id, conversion_factor, base_qty, unit_price,
           net_amount, gross_amount, source_line_id, is_consignment)
        values
          (${companyId}, ${doc.id}, ${lineNo}, ${line.itemId}, ${locationId},
           ${line.qty}, ${pack.uomId}, ${pack.factor}, ${baseQty}, 0, 0, 0,
           ${line.sourceLineId ?? null}, true)`;

      for (const d of plan.draws) {
        await tx`
          insert into consignment_lot_consumption (company_id, lot_id, delivery_document_id, qty)
          values (${companyId}, ${d.lotId}, ${doc.id}, ${d.qty})`;
      }

      continue;
    }

    const onHandRows = await tx`
      select fn_qty_on_hand(${companyId}, ${line.itemId}, ${locationId}) as on_hand`;
    const onHand = Number(onHandRows[0].on_hand);

    // Refused unless someone has confirmed the goods are physically there.
    // This check and the FIFO planner both have to agree about it: this one
    // reads the quantity, that one reads the cost layers, and relaxing only
    // one of them would either refuse a confirmed sale or let an unconfirmed
    // one through.
    /**
     * Going short needs a confirmation and a reason, together.
     *
     * Asked here, where the shortage is actually found, so it is asked of
     * every caller rather than of the screen. A caller that reaches the
     * engine directly — a script, an import, a resent request — meets the
     * same rule, and a line that turns out not to be short meets no rule at
     * all: the confirmation is required by the shortage, not by the flag.
     */
    if (onHand < baseQty
        && input.allowNegativeStock === true
        && !input.negativeStockReason?.trim()) {
      throw new Error(
        `${item.code} (${item.name}) is short at this location — ${onHand} on hand, ` +
        `${baseQty} going out. Say why the goods are there when the books say ` +
        `they are not: a confirmation without a reason records that somebody ` +
        `clicked, not what they knew.`
      );
    }

    if (onHand < baseQty && input.allowNegativeStock !== true) {
      throw new Error(
        `Not enough ${item.code} (${item.name}) at this location — ` +
          `${onHand} on hand, ${baseQty} requested. Receive the goods first, or lower the quantity.`
      );
    }

    // FIFO: drawn from the oldest open lots at this location, frozen onto
    // the movement. Recomputing it later would silently restate closed
    // periods.
    // allowNegativeStock is set only by a sale made offline at the POS, whose
    // goods have left already, and by correcting such a sale (owner, 2026-12-30).
    const units = issuing.get(line);
    const plan = await planFifoConsumption(
      tx, companyId, line.itemId, locationId, baseQty,
      !units && input.allowNegativeStock === true, units?.map((u) => u.lotId), line.batches
    );
    const unitCost = plan.unitCost;
    const totalCost = plan.totalCost;
    deliveredValue += totalCost;

    // A delivery carries no price, so unit_price holds the cost the goods
    // left at — except on a free-of-charge line, where the schema requires a
    // zero (`foc_reason_id is null or unit_price = 0`): the customer is
    // charged nothing, and a figure sitting under the Price column of a
    // giveaway is exactly the confusion that check exists to prevent. The
    // cost is not lost. It stays in net_amount, which is what the document
    // total and the journal are both built from, and the stock movement
    // carries its own unit_cost for FIFO regardless.
    const [docLine] = await tx`
      insert into document_line
        (company_id, document_id, line_no, item_id, location_id,
         entered_qty, entered_uom_id, conversion_factor, base_qty, unit_price,
         net_amount, gross_amount, foc_reason_id, source_line_id)
      values
        (${companyId}, ${doc.id}, ${lineNo}, ${line.itemId}, ${locationId},
         ${line.qty}, ${pack.uomId}, ${pack.factor}, ${baseQty},
         ${line.focReasonId ? 0 : unitCost}, ${totalCost},
         ${totalCost}, ${line.focReasonId ?? null}, ${line.sourceLineId ?? null})
      returning id`;

    /*
     * The movement names the line it came from.
     *
     * stock_movement.document_line_id has existed unused since the
     * beginning: every movement knew which document it belonged to and
     * none knew which line. For one line per item that is the same thing,
     * but it stops being so the moment a document lists an item twice —
     * and it makes the exact FIFO cost of a particular sale unrecoverable,
     * because the lot consumptions hang off the movement.
     *
     * Recorded here so profit can be matched to the units that earned it
     * rather than apportioned across a document.
     */
    const [movement] = await tx`
      insert into stock_movement
        (company_id, item_id, location_id, movement_date, qty,
         unit_cost, total_cost, document_id, document_line_id)
      values
        (${companyId}, ${line.itemId}, ${locationId}, ${docDate}::date,
         ${-baseQty}, ${unitCost}, ${-totalCost}, ${doc.id}, ${docLine.id})
      returning id`;
    // Resolved before the consumption is written, so the consumption can carry
    // it: the cost of these goods went here, and a correction to that cost has
    // to come back to the same place.
    let expenseAccountId: string;
    if (line.focReasonId) {
      // A free line is settled the moment it leaves: no invoice will bill it,
      // so its cost never passes through the holding account below. Given
      // with a sale it is cost of sales; a standalone giveaway (Give free, or a
      // delivery of nothing but free goods, for no order or invoice) goes to its reason.
      expenseAccountId = await focExpenseAccount(tx, companyId, line.itemId, line.focReasonId,
        !free && !gift && (!!input.sourceDocumentId || input.lines.some((l) => !l.focReasonId)));
    } else {
      const cogs = await tx`
        select fn_resolve_account_for_item(${companyId}, 'COGS', ${line.itemId}) as a`;
      expenseAccountId = cogs[0].a as string;
    }

    const consumptionIds = await recordFifoConsumption(
      tx, companyId, movement.id, plan, expenseAccountId);

    // And which units these were, each tied to the slice it left on — which
    // is what lets a void or a return put that exact unit back.
    if (units) {
      await recordSerialIssues(tx, companyId, movement.id, units, consumptionIds,
        { kind: "SOLD", documentId: doc.id, locationId });
    }
    // Whatever no layer covered goes on the reconciliation worklist, with the
    // cost it was charged out at, so the receipt that eventually arrives can
    // true it up rather than leaving an unexplained negative balance.
    await recordNegativeStock(tx, companyId, doc.id, line.itemId, locationId, plan,
      // The same account this line's cost was actually charged to, free-of-
      // charge reason and all, so a later receipt corrects the figure where
      // it was made rather than wherever cost of sales resolves by then.
      expenseAccountId);

    for (const c of await stockCredits(tx, companyId, line.itemId, locationId, plan)) {
      journal.push({ accountId: c.accountId, amount: -c.amount, locationId });
    }

    /* Where the cost sits, which is not the same question as where it is
       destined.
       The consumption above records cost of sales, because that is what
       these goods will cost the business and because a later correction has
       to find the account the sale actually used rather than whatever the
       item maps to by then (0060). But cost of sales is recognised by the
       invoice now — docs/03-decisions.md, D8 — so until one is raised the
       money waits in the holding account, which is an asset: goods have
       left and nobody has been asked to pay.
       A giveaway is settled on departure and keeps its own account, because
       no invoice is ever coming for it.
       Inventory is credited once, above, for the same amount either way.
       An invoice that credited inventory again rather than the holding
       account would relieve stock twice, balance perfectly and never be
       refused — which is why test-posting-switch.mjs sums every credit to
       inventory for one sale and compares it with the FIFO cost. */
    /* Only the part a layer actually covered can wait in the holding
       account.
       Goods issued before they were received have no lot and therefore no
       consumption row, so there is nothing for an invoice to claim against
       them — and `v_delivery_cost_unclaimed`, which reads consumption, can
       never see them either. Sending their provisional cost to 1090 would
       strand it there for ever and break the one invariant this whole
       change is checked by: that the holding account equals the delivered
       cost no invoice has claimed.
       So the shortfall goes straight to cost of sales, where it went before
       any of this, and the negative-stock reconciliation trues it up there
       when the receipt finally arrives. */
    const provisional = round4(plan.uncoveredQty * plan.provisionalUnitCost);
    const claimable = round4(totalCost - provisional);

    if (!line.focReasonId && claimable !== 0) {
      const held = await tx`
        select fn_system_account(${companyId}, 'SHIPPED_NOT_INVOICED') as a`;
      if (!held[0]?.a) {
        throw new Error(
          "No account is set for goods shipped and not invoiced. "
          + "Point it at 1420 Goods Shipped Not Invoiced in Settings → Accounts.");
      }
      journal.push({ accountId: held[0].a as string, amount: claimable, locationId });
      if (provisional !== 0) {
        journal.push({ accountId: expenseAccountId, amount: provisional, locationId });
      }
    } else {
      journal.push({ accountId: expenseAccountId, amount: totalCost, locationId });
    }
  }

  deliveredValue = round4(deliveredValue);

  // A delivery moving only consigned stock has nothing owned to relieve —
  // no Inventory, no COGS, nothing to post — so an empty journal here is
  // correct rather than a sign something was skipped. journal_entry_id
  // stays null; fn_document_posting_required (0029) knows to permit that
  // specifically when every line on the document is consignment-sourced.
  /* Lines are pushed even when the cost is nil, so "are there lines" is
     not the same question as "is there anything to post". Goods that have
     never been received have no cost anywhere to draw a provisional one
     from, and journal_line forbids a zero amount — so writing an entry
     here produced one with nothing in it, which the database refused at
     commit: "Journal entry JE… has no lines". 0112 lets a delivery worth
     nothing go without an entry, the way an all-consigned one already
     does; the cost reaches the ledger when a receipt arrives and the
     negative-stock reconciliation carries it back here. */
  /**
   * Goods sent against a bill that was already raised.
   *
   * The ordinary way round is delivery first, invoice second, and the
   * invoice claims the cost. This is the other way: somebody invoiced and
   * promised to send the goods later, so by the time they leave there is
   * nothing left to raise. Without this the cost would sit in 1090 for
   * ever — an invoice exists, so no future invoice will come to claim it,
   * and the holding account would carry a balance for goods that were
   * billed months ago.
   *
   * So the delivery claims on the invoice's behalf, against the invoice's
   * own lines, and posts the same two legs the invoice would have: cost of
   * sales debited, the holding account credited. The entry shows the goods
   * leaving and being costed in one breath, which is what happened.
   *
   * Only what the invoice has not already been costed for. An invoice part
   * delivered twice claims the first load on the first delivery and the
   * rest on the second, which is also why this reads what is already
   * claimed rather than assuming nothing is.
   */
  if (input.sourceDocumentId) {
    const [billedBy] = await tx`
      select id, ar_on_handover, location_id, partner_id, net_total::float as net_total,
             tax_total::float as tax_total, coalesce(delivery_fee, 0)::float as delivery_fee
        from document
       where id = ${input.sourceDocumentId} and company_id = ${companyId}
         and doc_type = 'SALES_INVOICE' and status = 'POSTED'`;
    if (billedBy) {
      const owing = await tx`
        select dl.id, dl.item_id, dl.base_qty,
               -- What a voided delivery claimed is owed again: the goods came back.
               coalesce((select sum(a.qty) from sales_cost_allocation a
                           join document by_doc on by_doc.id = a.posted_by_document_id and by_doc.status = 'POSTED'
                          where a.invoice_line_id = dl.id and a.reverses_id is null
                            and not exists (select 1 from sales_cost_allocation r where r.reverses_id = a.id)), 0) as claimed
          from document_line dl
          join item i on i.id = dl.item_id
         where dl.document_id = ${billedBy.id}
           and dl.foc_reason_id is null
           and i.is_stocked
         order by dl.line_no`;

      const costByAccount = new Map<string, number>();
      let claimed = 0;
      for (const l of owing as unknown as Array<{
        id: string; item_id: string; base_qty: string; claimed: string;
      }>) {
        const need = round4(Number(l.base_qty) - Number(l.claimed));
        if (need <= 0) continue;
        const { cost } = await claimDeliveredCost(
          tx, companyId, [doc.id], l.id, l.item_id, need, doc.id);
        /* The invoice may already have booked this cost ahead (0178). Release
           this delivery's share of what it still holds — all of it on the
           load that finishes the line — so only the difference between that
           estimate and what the goods actually cost reaches cost of sales. */
        /* By what this delivery sent for the line, not what it could claim:
           units sent with no stock behind them took their provisional cost
           straight to cost of sales above, and their estimate must go too. */
        const [took] = await tx`
          select coalesce(
                   nullif(sum(base_qty) filter (where source_line_id = ${l.id}), 0),
                   least(${need}::numeric, coalesce(sum(base_qty) filter (where item_id = ${l.item_id}), 0))
                 ) as q
            from document_line where document_id = ${doc.id}`;
        const [open] = await tx`
          select coalesce(sum(qty_ahead), 0) as q, coalesce(sum(value_ahead), 0) as v
            from v_invoice_cost_booked_ahead where invoice_line_id = ${l.id}`;
        const sent = Number(took.q), openQty = Number(open.q), openValue = Number(open.v);
        let release = 0;
        if (sent > 0 && openQty > 0) {
          const q = Math.min(sent, openQty);
          release = q >= openQty ? round4(openValue) : round4(openValue * q / openQty);
          await tx`
            insert into sales_cost_booked (company_id, invoice_line_id, document_id, qty, amount)
            values (${companyId}, ${l.id}, ${doc.id}, ${-q}, ${-release})`;
        }
        const toCogs = round4(cost - release);
        if (toCogs === 0) continue;
        const cogs = await tx`
          select fn_resolve_account_for_item(${companyId}, 'COGS', ${l.item_id}) as a`;
        const acct = cogs[0].a as string;
        costByAccount.set(acct, round4((costByAccount.get(acct) ?? 0) + toCogs));
        claimed = round4(claimed + toCogs);
      }
      // Per account, since an estimate above the actual makes a line a credit.
      for (const [accountId, amount] of costByAccount) {
        if (amount !== 0) journal.push({ accountId, amount, locationId });
      }
      if (claimed !== 0) {
        const heldAcct = await tx`
          select fn_system_account(${companyId}, 'SHIPPED_NOT_INVOICED') as a`;
        journal.push({ accountId: heldAcct[0].a as string, amount: -claimed, locationId });
      }

      /* The sale is earned now (0191). For each line of the invoice still
         holding a price in Billed Not Delivered, this delivery releases the
         share it sent — all of what is left on the load that completes the
         line — to Sales, with the discount behind it to Sales Discounts. */
      /* Cash on delivery (0233): nothing was owed or earned until now. What
         this handover releases is billed to the customer here, Dr Receivable
         in place of Dr Billed Not Delivered, with its share of the tax; and
         the first handover also earns the invoice's services, which nothing
         carries. sales_billed_on_handover records what was billed. */
      const cod = !!billedBy.ar_on_handover;
      if (cod) {
        const [bin] = await tx`select is_transit from location where id = ${locationId}`;
        if (!bin?.is_transit) {
          throw new Error("A cash-on-delivery invoice is sent from its invoice and delivered when paid, not from the warehouse.");
        }
      }
      const codAr = cod
        ? (await tx`select fn_resolve_control_account(${companyId}, 'AR_CONTROL', ${billedBy.partner_id}) as a`)[0].a as string
        : null;
      const codAt = (billedBy.location_id as string | null) ?? null;
      const codFirst = cod && !(await tx`
        select 1 from sales_billed_on_handover h join document hd on hd.id = h.document_id and hd.status = 'POSTED'
         where h.invoice_id = ${billedBy.id} limit 1`)[0];
      let codBilled = 0;
      const held = await tx`
        select r.invoice_line_id, dl.item_id, i.is_stocked,
               (array_agg(r.revenue_account_id))[1] as revenue_account_id,
               sum(r.qty) as qty, sum(r.net) as net, sum(r.discount) as discount
          from sales_revenue_deferred r
          join document rd on rd.id = r.document_id and rd.status = 'POSTED'
          join document_line dl on dl.id = r.invoice_line_id
          join item i on i.id = dl.item_id
         where dl.document_id = ${billedBy.id}
         group by r.invoice_line_id, dl.item_id, i.is_stocked
        having sum(r.qty) > 0`;
      if (held.length > 0) {
        const bnd = (await tx`select fn_system_account(${companyId}, 'BILLED_NOT_DELIVERED') as a`)[0].a as string;
        const allowed = (await tx`select fn_system_account(${companyId}, 'SALES_DISCOUNT_ALLOWED') as a`)[0].a as string;
        for (const h of held as unknown as Array<{ invoice_line_id: string; item_id: string; revenue_account_id: string;
                                                   qty: string; net: string; discount: string; is_stocked: boolean }>) {
          const [took] = await tx`
            select coalesce(
                     nullif(sum(base_qty) filter (where source_line_id = ${h.invoice_line_id}), 0),
                     coalesce(sum(base_qty) filter (where item_id = ${h.item_id}), 0)
                   ) as q
              from document_line where document_id = ${doc.id}`;
          const openQty = Number(h.qty);
          // A service on a COD invoice is earned with the first parcel handed over.
          const sent = cod && codFirst && !h.is_stocked ? openQty : Math.min(Number(took.q), openQty);
          if (!(sent > 0)) continue;
          const whole = sent >= openQty;
          const net = whole ? round4(Number(h.net)) : round4(Number(h.net) * sent / openQty);
          const disc = whole ? round4(Number(h.discount)) : round4(Number(h.discount) * sent / openQty);
          await tx`
            insert into sales_revenue_deferred
              (company_id, invoice_line_id, document_id, qty, net, discount, revenue_account_id)
            values (${companyId}, ${h.invoice_line_id}, ${doc.id}, ${-sent}, ${-net}, ${-disc}, ${h.revenue_account_id})`;
          if (cod) {
            codBilled = round4(codBilled + net);
          } else if (net !== 0) journal.push({ accountId: bnd, amount: net, locationId });
          if (net + disc !== 0) journal.push({ accountId: h.revenue_account_id, amount: -round4(net + disc), locationId: cod ? codAt : locationId });
          if (disc !== 0) journal.push({ accountId: allowed, amount: disc, locationId: cod ? codAt : locationId });
        }
      }
      /* Its delivery charge, held with the goods (0231), is earned on the
         first delivery: that is when the carrying is done. All of it, once. */
      const [fee] = await tx`
        select coalesce(sum(r.amount), 0)::float as v from sales_fee_deferred r
          join document rd on rd.id = r.document_id and rd.status = 'POSTED'
         where r.invoice_id = ${billedBy.id}`;
      if (round4(Number(fee.v)) > 0) {
        const amount = round4(Number(fee.v));
        const bnd = (await tx`select fn_system_account(${companyId}, 'BILLED_NOT_DELIVERED') as a`)[0].a as string;
        const income = (await tx`select account_id from system_account where company_id = ${companyId} and role = 'DELIVERY_INCOME'`)[0]?.account_id as string;
        await tx`
          insert into sales_fee_deferred (company_id, invoice_id, document_id, amount)
          values (${companyId}, ${billedBy.id}, ${doc.id}, ${-amount})`;
        if (cod) codBilled = round4(codBilled + amount);
        else journal.push({ accountId: bnd, amount, locationId });
        journal.push({ accountId: income, amount: -amount, locationId: cod ? codAt : locationId });
      }

      if (cod) {
        /* Its tax, in step with the goods: the share of the invoice's tax that
           the net released so far carries, less what earlier handovers took.
           The last handover therefore takes exactly what is left. */
        const tax = round4(Number(billedBy.tax_total));
        if (tax !== 0) {
          const goodsNet = round4(Number(billedBy.net_total) - Number(billedBy.delivery_fee));
          const [rel] = await tx`
            select coalesce(sum(-r.net) filter (where r.document_id <> ${doc.id}), 0)::float as before,
                   coalesce(sum(-r.net), 0)::float as now
              from sales_revenue_deferred r
              join document rd on rd.id = r.document_id and rd.status = 'POSTED'
              join document_line dl on dl.id = r.invoice_line_id
             where dl.document_id = ${billedBy.id} and r.net < 0`;
          const share = (n: number) => goodsNet === 0 ? 0 : round4(tax * Math.min(1, n / goodsNet));
          const taxNow = round4(share(Number(rel.now)) - share(Number(rel.before)));
          if (taxNow !== 0) {
            const [acct] = await tx`
              select coalesce(
                       (select tc.output_account_id from document_line dl join tax_code tc on tc.id = dl.tax_code_id
                         where dl.document_id = ${billedBy.id} and dl.tax_amount <> 0 limit 1),
                       fn_system_account(${companyId}, 'OUTPUT_TAX')) as a`;
            journal.push({ accountId: acct.a as string, amount: -taxNow, locationId: codAt });
            codBilled = round4(codBilled + taxNow);
          }
        }
        if (codBilled !== 0) {
          journal.push({ accountId: codAr!, amount: codBilled, partnerId: billedBy.partner_id as string, locationId: codAt });
          await tx`
            insert into sales_billed_on_handover (company_id, invoice_id, document_id, amount)
            values (${companyId}, ${billedBy.id}, ${doc.id}, ${codBilled})`;
        }
      }
    }
  }

  // Stock that left a bin is booked at its warehouse, for the branch reports.
  if (input.journalLocationId) {
    for (const j of journal) if (j.locationId === locationId) j.locationId = input.journalLocationId;
  }

  const hasValue = journal.some((j) => round4(j.amount) !== 0);
  const entryId = hasValue
    ? await writeJournal(tx, companyId, docDate, "DELIVERY", doc.id, `${docNo} delivery`, journal, input.journalLocationId ?? locationId)
    : null;

  await tx`
    update document set journal_entry_id = ${entryId}, net_total = ${deliveredValue},
           gross_total = ${deliveredValue}
     where id = ${doc.id}`;

  /**
   * The order behind the invoice these goods answer.
   *
   * The purchase side has done this since the complaint that started the
   * whole family of warnings: a receipt raised against a bill left the order
   * it came from sitting at nothing received, going overdue, with the goods
   * on the shelf. The sales side never had it. A delivery raised against an
   * invoice named the invoice and nothing else, so the order it was ordered
   * on stayed unfulfilled however much went out — and the closed-order guard,
   * which only fires when a delivery names the order directly, never saw
   * these at all.
   *
   * Same rule as the purchase side, in the sales vocabulary: the order line
   * the invoice line was raised from, resolved to the version standing now,
   * capped at what that order still expects. And the same refusal, whole and
   * atomic, where the order has been closed: goods do not answer a commitment
   * somebody has given up, whichever door they arrive at.
   */
  if (src?.doc_type === "SALES_INVOICE") {
    const carried = await tx`
      select dl.id as fulfilment_line_id, dl.base_qty::float as qty,
             cur.id as order_line_id, cur.item_id, live.id as order_id
        from document_line dl
        join document_line il on il.id = dl.source_line_id
        join document_line ol on ol.id = il.source_line_id
        join document o on o.id = ol.document_id
        join document live on live.id = fn_current_document(o.id)
        join lateral (
              select x.id, x.item_id
                from document_line x
               where x.document_id = live.id
                 and (
                   x.id = fn_current_line(ol.id)
                   or x.id = ol.id
                   or (x.line_no = ol.line_no and x.item_id = ol.item_id)
                   or (x.item_id = ol.item_id
                       and 1 = (select count(*) from document_line y
                                 where y.document_id = live.id and y.item_id = ol.item_id))
                 )
               order by case when x.id = fn_current_line(ol.id) then 0
                             when x.id = ol.id then 1
                             when x.line_no = ol.line_no and x.item_id = ol.item_id then 2
                             else 3 end, x.line_no
               limit 1
        ) cur on true
       where dl.document_id = ${doc.id}
         and o.doc_type = 'SALES_ORDER'
         and live.status = 'POSTED'
       order by dl.line_no`;

    const rows = carried as unknown as {
      fulfilment_line_id: string; qty: number;
      order_line_id: string; item_id: string; order_id: string;
    }[];

    const seenOrder = new Set<string>();
    for (const c of rows) {
      if (seenOrder.has(c.order_id)) continue;
      seenOrder.add(c.order_id);
      const [ord] = await tx`
        select id, doc_no from document where id = ${c.order_id} for update`;
      const [shut] = await tx`
        select oc.is_open, oc.reason from order_closure oc
         where fn_current_document(oc.document_id) = fn_current_document(${c.order_id})
         order by oc.closed_at desc limit 1`;
      if (shut && !shut.is_open) {
        throw new Error(
          `${ord?.doc_no ?? "That order"} was closed — "${shut.reason}" — and these `
          + `goods would answer it. Reopen ${ord?.doc_no ?? "it"} before delivering `
          + `against this invoice.`
        );
      }
    }

    const links: { fulfilmentLineId: string; orderLineId: string; qty: number }[] = [];
    for (const c of rows) {
      const [owed] = await tx`
        select coalesce(sum(outstanding), 0)::float as v from v_order_outstanding
         where order_id = ${c.order_id} and item_id = ${c.item_id}`;
      const qty = round4(Math.min(Number(c.qty), Number((owed as { v: number }).v)));
      if (qty > 0.0001) {
        links.push({ fulfilmentLineId: c.fulfilment_line_id,
                     orderLineId: c.order_line_id, qty });
      }
    }

    if (links.length > 0) {
      await linkFulfilmentIn(tx, {
        companyId, lines: links, source: "POSTING",
        reason: `Delivered against ${src.doc_no}, which was billed from the order`,
      });
    }
  }

  return { id: doc.id as string, docNo: docNo as string };
}

export async function postDelivery(input: FulfillmentInput, tx?: TransactionSql) {
  return inTransaction(tx, (t) => _postDelivery(t, input));
}

/**
 * The consignment settlement: recognizes the purchase and the payable for
 * whatever consigned stock this sale's delivery drew on, at the moment the
 * customer is actually billed for it — the user's explicit choice, and the
 * reason this runs from the invoice rather than the delivery.
 *
 *   Dr Cost of Goods Sold / Cr Accounts Payable (the consignor)
 *
 * No Inventory line: these goods were never the company's asset, so there
 * is nothing to relieve. Posted as a real PURCHASE_INVOICE document rather
 * than a bare journal entry — reusing that doc_type, not inventing a third
 * one, so the amount owed shows up in AP aging and payables through
 * infrastructure that already exists. Deliberately its own small function
 * rather than a call into _postPurchaseInvoice: that function carries this
 * session's GR/IR matching and source validation, built for a completely
 * different GL shape, and bolting a second shape onto it risks exactly what
 * that hardening protects.
 *
 * Idempotent by construction: it only ever looks at consumption rows with
 * settlement_document_id still null, so calling it twice for the same
 * delivery (which cannot happen through the normal posting paths, but this
 * is cheap insurance) settles nothing a second time.
 *
 * Percentage settles against the price THIS customer is actually being
 * charged, read from the invoice's own lines rather than any reference
 * price — the same qty of the same item can sell for different amounts to
 * different customers, and the consignor's share follows whatever the sale
 * actually realized.
 */
async function settleConsignmentSales(
  tx: TransactionSql,
  companyId: string,
  docDate: string,
  salesInvoiceId: string,
  salesInvoiceNo: string,
  deliveryId: string,
  saleLines: ReadonlyArray<{ itemId: string; unitPrice: number }>,
  locationId: string
): Promise<void> {
  // Consumed, with no settlement standing against them — never settled, or
  // settled by a document since voided. The view carries that rule so the
  // screens and this agree on what is still owed.
  const consumed = await tx`
    select u.consumption_id, u.lot_id, u.qty, u.item_id, u.consignor_id,
           l.pricing_method, l.pricing_value
      from v_consignment_unsettled u
      join consignment_lot l on l.id = u.lot_id
     where u.delivery_document_id = ${deliveryId}`;

  if (consumed.length === 0) return;

  const byConsignor = new Map<string, any[]>();
  for (const row of consumed) {
    const list = byConsignor.get(row.consignor_id) ?? [];
    list.push(row);
    byConsignor.set(row.consignor_id, list);
  }

  for (const [consignorId, rows] of byConsignor) {
    const priced = rows.map((row: any) => {
      const salePrice = saleLines.find((l) => l.itemId === row.item_id)?.unitPrice ?? 0;
      const amount = row.pricing_method === "PERCENTAGE"
        ? round4(salePrice * Number(row.qty) * (Number(row.pricing_value) / 100))
        : round4(Number(row.pricing_value) * Number(row.qty));
      return { ...row, amount };
    });

    const total = round4(priced.reduce((s: number, r: any) => s + r.amount, 0));
    if (total <= 0) continue;

    const [consignor] = await tx`
      select code, payment_terms_days from business_partner where id = ${consignorId}`;

    const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
    const fiscalYear = fyRows[0]?.fy ?? null;
    if (!fiscalYear) throw noFiscalYear(docDate);

    const noRows = await tx`
      select fn_next_document_no(${companyId}, 'PURCHASE_INVOICE', ${docDate}::date) as no`;
    const docNo = noRows[0].no;

    // Same convention the sales/purchase vouchers use to prefill a due date
    // from a partner's terms — computed here because there is no UI caller
    // to supply one for a document nobody typed in.
    const terms = Number(consignor.payment_terms_days ?? 0);
    let dueDate: string | null = null;
    if (terms > 0) {
      const d = new Date(`${docDate}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + terms);
      dueDate = d.toISOString().slice(0, 10);
    }

    const [settleDoc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date, due_date,
         partner_id, location_id, currency, exchange_rate, status,
         net_total, tax_total, gross_total, memo, posted_at, source_document_id)
      values
        (${companyId}, 'PURCHASE_INVOICE', ${docNo}, ${fiscalYear}, ${docDate}::date,
         ${docDate}::date, ${dueDate}, ${consignorId}, ${locationId}, 'MMK', 1, 'POSTED',
         ${total}, 0, ${total},
         ${"Consignment settlement for " + salesInvoiceNo}, now(), ${salesInvoiceId})
      returning id`;

    const journal: JournalLine[] = [];
    let lineNo = 0;

    // One line per item, its own amount aggregated across however many lots
    // of it were drawn — the account a given item's COGS resolves to can
    // differ by item group, so these are not collapsed into one figure.
    const byItem = new Map<string, { qty: number; amount: number }>();
    for (const r of priced) {
      const cur = byItem.get(r.item_id) ?? { qty: 0, amount: 0 };
      cur.qty = round4(cur.qty + Number(r.qty));
      cur.amount = round4(cur.amount + r.amount);
      byItem.set(r.item_id, cur);
    }

    for (const [itemId, agg] of byItem) {
      lineNo++;
      await tx`
        insert into document_line
          (company_id, document_id, line_no, item_id,
           entered_qty, base_qty, unit_price, net_amount, tax_amount, gross_amount)
        values
          (${companyId}, ${settleDoc.id}, ${lineNo}, ${itemId},
           ${agg.qty}, ${agg.qty}, ${round4(agg.amount / agg.qty)}, ${agg.amount}, 0, ${agg.amount})`;

      const cogs = await tx`
        select fn_resolve_account_for_item(${companyId}, 'COGS', ${itemId}) as a`;
      journal.push({ accountId: cogs[0].a, amount: agg.amount });
    }

    const ap = await tx`
      select fn_resolve_control_account(${companyId}, 'AP_CONTROL', ${consignorId}) as a`;
    journal.push({ accountId: ap[0].a, amount: -total, partnerId: consignorId });

    const entryId = await writeJournal(
      tx, companyId, docDate, "PURCHASE_INVOICE", settleDoc.id,
      `${docNo} consignment settlement`, journal, locationId
    );
    await tx`update document set journal_entry_id = ${entryId} where id = ${settleDoc.id}`;

    for (const r of priced) {
      await tx`
        insert into consignment_settlement_line
          (company_id, consumption_id, settlement_document_id, qty, amount)
        values (${companyId}, ${r.consumption_id}, ${settleDoc.id}, ${r.qty}, ${r.amount})`;

      // The original column, only while it is still empty. 0030 lets it go
      // from nothing to a first settlement and never change again, which is
      // exactly right for what it records; a replacement is a new attempt in
      // the table above, not an edit to this.
      await tx`
        update consignment_lot_consumption
           set settlement_document_id = ${settleDoc.id}
         where id = ${r.consumption_id} and settlement_document_id is null`;
    }
  }
}

/**
 * Which deliveries an invoice is billing.
 *
 * Usually the one it names. But an invoice raised from a sales order bills
 * whatever went out against that order, which may be several deliveries and
 * none of them named on the invoice — and a sale that shipped in two loads
 * and was billed once has to find both, or half its cost stays in the
 * holding account for ever.
 *
 * Only posted deliveries, and only ones that still have cost to claim; a
 * delivery already claimed in full is returned anyway and simply yields
 * nothing, which is cheaper than excluding it here.
 */
async function deliveriesBilledBy(
  tx: TransactionSql,
  companyId: string,
  invoiceId: string,
  namedDeliveryId: string | null,
): Promise<string[]> {
  const found = new Set<string>();
  if (namedDeliveryId) found.add(namedDeliveryId);

  /* Deliveries raised against the same sales order this invoice bills.
     Found through the invoice's lines, not its header: an invoice's
     source_document_id is the delivery it was raised from, and an invoice
     raised from an order has none — the link to the order is on each line,
     as source_line_id. Looking at the header found nothing, so an invoice
     billing an order that shipped in two loads claimed no cost at all and
     left the lot sitting in the holding account.
     Ordered oldest first, so a part-billed order claims the cost of the
     goods that went out first. */
  const shared = await tx`
    select distinct dv.id, dv.posting_date, dv.doc_no
      from document_line il
      join document_line ol on ol.id = il.source_line_id
      join document o on o.id = ol.document_id and o.doc_type = 'SALES_ORDER'
      join document dv on dv.source_document_id = o.id
                      and dv.doc_type = 'DELIVERY' and dv.status = 'POSTED'
     where il.document_id = ${invoiceId}
       and o.company_id = ${companyId}
     order by dv.posting_date, dv.doc_no`;
  for (const r of shared as unknown as Array<{ id: string }>) found.add(r.id);

  return [...found];
}

/**
 * Move the cost of the goods an invoice bills out of the holding account
 * and into cost of sales.
 *
 * The delivery already drew the FIFO layers and recorded what each one cost
 * — that happened when the goods left and cannot be improved on later. This
 * claims those exact layers for the quantity being billed, writes a row per
 * claim so the claim can be released again, and reports what to post.
 *
 * Nothing is averaged. Bill four units of a delivery that drew two layers
 * at 1,000 and 1,500 and the four come off the 1,000 layer first, because
 * that is the order the goods actually left in. Averaging would hand this
 * invoice 1,250 a unit and leave the next one holding the difference.
 *
 * Partial billing needs no special case: the claim takes what it needs and
 * stops, and `v_delivery_cost_unclaimed` shows the rest still sitting in
 * 1090 waiting for the invoice that bills it.
 *
 * Returns nothing to post when there is nothing to claim — goods delivered
 * on negative stock have no layers behind them, so there is no cost in the
 * holding account for this invoice to take.
 */
async function claimDeliveredCost(
  tx: TransactionSql,
  companyId: string,
  deliveryIds: readonly string[],
  invoiceLineId: string,
  itemId: string,
  qty: number,
  /** Whose journal entry carries the cost to 5000 — see migration 0116. */
  postedByDocumentId: string,
  /** The phones this line bills, by IMEI (or IMEI 2), where it names them. */
  serials?: string[],
  /**
   * Refuse to guess which phones an unnamed line bills. Set by an invoice
   * billing deliveries; a delivery claiming for the invoice it fulfils is
   * claiming its own units for that invoice, so there is nothing to guess.
   */
  mustName = false,
): Promise<{ cost: number }> {
  if (deliveryIds.length === 0 || qty <= 0) return { cost: 0 };
  const named = (serials ?? []).map((x) => x.trim()).filter(Boolean);

  /*
   * A phone is billed at what that phone cost.
   *
   * Each delivered handset left on its own slice (one consumption per unit),
   * so naming it finds exactly its cost. Unnamed, the claim used to take the
   * delivery's layers oldest first: bill one of three phones delivered and
   * the invoice was costed at whichever was received earliest, whichever
   * phone the customer was actually billed for. Billing all of them is exact
   * either way; billing part of them without saying which is refused, since
   * any answer would be a guess about which handset the margin belongs to.
   */
  let layers;
  if (named.length > 0) {
    if (named.length !== qty) {
      throw new Error(`${qty} billed but ${named.length} IMEI${named.length === 1 ? "" : "s"} named. Name one for each phone.`);
    }
    layers = await tx`
      select v.consumption_id, v.qty_unclaimed, v.unit_cost, v.landed_unclaimed, s.serial_no, s.imei2
        from v_delivery_cost_unclaimed v
        join stock_serial_issue si on si.consumption_id = v.consumption_id
        join stock_serial s on s.id = si.serial_id
       where v.company_id = ${companyId}
         and v.document_id = any(${deliveryIds as string[]})
         and v.item_id = ${itemId}
         and (s.serial_no = any(${named}) or s.imei2 = any(${named}))
       order by v.consumption_id`;
    for (const sn of named) {
      if (!layers.some((l) => l.serial_no === sn || l.imei2 === sn)) {
        throw new Error(`${sn} is not on the delivery being billed, or it has been billed already.`);
      }
    }
  } else {
    if (mustName) {
      const [unit] = await tx`
        select i.tracks_serial,
               (select coalesce(sum(v.qty_unclaimed), 0) from v_delivery_cost_unclaimed v
                 where v.company_id = ${companyId}
                   and v.document_id = any(${deliveryIds as string[]})
                   and v.item_id = ${itemId})::float as waiting
          from item i where i.id = ${itemId}`;
      if (unit?.tracks_serial && qty < Number(unit.waiting) - 1e-9) {
        throw new Error(
          `This bills ${qty} of the ${Number(unit.waiting)} phones delivered and not yet billed. ` +
          `Say which ones, by IMEI, so each is costed at what it cost.`);
      }
    }
    /* Unclaimed layers from the deliveries behind this invoice, oldest lot
       first so the claim follows the same order the goods did. Read through
       the view, so "unclaimed" means one thing in the engine and in the
       reconciliation that checks the engine. */
    layers = await tx`
      select v.consumption_id, v.qty_unclaimed, v.unit_cost, v.landed_unclaimed
        from v_delivery_cost_unclaimed v
        join stock_lot_consumption c on c.id = v.consumption_id
        join stock_lot l on l.id = c.lot_id
       where v.company_id = ${companyId}
         and v.document_id = any(${deliveryIds as string[]})
         and v.item_id = ${itemId}
       -- The lot's own order, which is the order the FIFO planner drew in:
       -- received_date then created_at. Ordering by the consumption instead
       -- left two receipts made on one day tied on both date and microsecond,
       -- so a random uuid decided which layer an invoice claimed. It took the
       -- dearer layer first often enough to pass for a while and then fail.
       -- And the same tiebreak the planner uses, so a claim follows the order
       -- the goods actually left in.
       order by l.received_date, l.created_at, (select dl.line_no from stock_movement m join document_line dl on dl.id = m.document_line_id where m.id = l.stock_movement_id) nulls last, l.id, c.id`;
  }

  let need = qty;
  let cost = 0;
  for (const layer of layers as unknown as Array<{
    consumption_id: string; qty_unclaimed: string; unit_cost: string; landed_unclaimed: string;
  }>) {
    if (need <= 1e-9) break;
    const available = Number(layer.qty_unclaimed);
    if (available <= 0) continue;
    const take = Math.min(need, available);
    const unit = Number(layer.unit_cost);
    // A landed cost put on these goods while they waited went to 1090 with
    // them; billing them moves it to cost of sales with the rest.
    const landed = round4(Number(layer.landed_unclaimed ?? 0) * take / available);
    await tx`
      insert into sales_cost_allocation
        (company_id, invoice_line_id, consumption_id, qty, unit_cost,
         posted_by_document_id, landed_amount)
      values (${companyId}, ${invoiceLineId}, ${layer.consumption_id}, ${take}, ${unit},
              ${postedByDocumentId}, ${landed})`;
    cost = round4(cost + take * unit + landed);
    need = round4(need - take);
  }

  return { cost };
}

/**
 * Take one invoice line's goods off the shelf, for a retail sale.
 *
 * What a delivery does for a line, minus the holding account: the movement,
 * the FIFO layers (or each named unit's own layer), the serial issues and the
 * negative-stock worklist. Returns the cost and where it goes, and the
 * caller posts it in its own entry.
 */
async function issueStockLine(tx: TransactionSql, a: {
  companyId: string; documentId: string; lineId: string; itemId: string;
  locationId: string; docDate: string; qty: number; serials?: string[];
  focReasonId?: string | null; withSale: boolean; allowNegative: boolean; negativeStockReason?: string | null;
  batches?: BatchPick[];
}) {
  const [item] = await tx`
    select code, name, tracks_serial, identity from item where id = ${a.itemId}`;
  // Optional tracking: named when the line names its units.
  const optional = item.identity === "OPTIONAL";
  const named = item.tracks_serial || (optional && (a.serials ?? []).some((s) => s.trim()));

  let units: SerialUnit[] | undefined;
  if (named) {
    units = await claimSerials(tx, a.companyId, a.itemId, a.locationId, a.serials ?? []);
  } else {
    // Same rule a delivery applies: short needs a confirmation and a reason.
    const [{ on_hand }] = await tx`
      select fn_qty_on_hand(${a.companyId}, ${a.itemId}, ${a.locationId}) as on_hand`;
    // What can leave without a name is what has none.
    const namedHere = optional ? await namedOnHand(tx, a.companyId, a.itemId, a.locationId) : 0;
    const onHand = Number(on_hand) - namedHere;
    if (namedHere > 0 && onHand < a.qty) {
      throw new Error(`Only ${onHand} ${item.code} here without a serial number; ${namedHere} more are recorded `
        + `with serial numbers and leave by their serials — scan or pick them.`);
    }
    if (onHand < a.qty && !a.allowNegative) {
      throw new Error(
        `Not enough ${item.code} (${item.name}) at this location — ${onHand} on hand, ${a.qty} requested. Receive the goods first, or lower the quantity.`);
    }
    if (onHand < a.qty && !a.negativeStockReason?.trim()) {
      throw new Error(
        `${item.code} (${item.name}) is short at this location — ${onHand} on hand, ` +
        `${a.qty} going out. Say why the goods are there when the books say they are not.`);
    }
  }

  const plan = await planFifoConsumption(
    tx, a.companyId, a.itemId, a.locationId, a.qty,
    !units && a.allowNegative, units?.map((u) => u.lotId), a.batches);

  const [movement] = await tx`
    insert into stock_movement
      (company_id, item_id, location_id, movement_date, qty,
       unit_cost, total_cost, document_id, document_line_id)
    values
      (${a.companyId}, ${a.itemId}, ${a.locationId}, ${a.docDate}::date,
       ${-a.qty}, ${plan.unitCost}, ${-plan.totalCost}, ${a.documentId}, ${a.lineId})
    returning id`;

  let expenseAccountId: string;
  if (a.focReasonId) {
    // Given with a sale it is part of what the sale cost; on an invoice that
    // bills only the transport it is a giveaway.
    expenseAccountId = await focExpenseAccount(tx, a.companyId, a.itemId, a.focReasonId, a.withSale);
  } else {
    const [cogs] = await tx`
      select fn_resolve_account_for_item(${a.companyId}, 'COGS', ${a.itemId}) as a`;
    expenseAccountId = cogs.a as string;
  }

  const consumptionIds = await recordFifoConsumption(
    tx, a.companyId, movement.id, plan, expenseAccountId);
  if (units) {
    await recordSerialIssues(tx, a.companyId, movement.id, units, consumptionIds,
      { kind: "SOLD", documentId: a.documentId, locationId: a.locationId });
  }
  await recordNegativeStock(tx, a.companyId, a.documentId, a.itemId, a.locationId,
    plan, expenseAccountId);

  const [inv] = await tx`
    select fn_resolve_account_for_item(${a.companyId}, 'INVENTORY', ${a.itemId}) as a`;

  return {
    totalCost: plan.totalCost,
    expenseAccountId,
    inventoryAccountId: inv.a as string,
    consumptions: plan.draws.map((d, i) => ({ id: consumptionIds[i], qty: d.qty, unitCost: d.unitCost })),
  };
}

/**
 * Sales invoice: revenue is recognised and the customer owes money. Stock
 * does not move here — that already happened on delivery (or happens in the
 * same breath via postSaleWithDelivery, for the common "sell it and it
 * leaves right now" case).
 *
 *   Dr Accounts Receivable / Cr Sales Revenue
 */
async function _postSalesInvoice(
  tx: TransactionSql,
  input: SalesInvoiceInput & { deliveryId?: string | null }
) {
  if (input.lines.length === 0) throw new Error("An invoice needs at least one line");
  assertLines(input.lines);

  // A retail sale is one document: it cannot also bill a delivery or promise
  // one. It may draw a consignor's units (0262): goods counted, not named; a
  // consigned phone needs its IMEI recorded at receipt, which is not built yet.
  // Whose goods go is settled by what leaves. Billed for later, a consigned line would be promised out of nobody's stock.
  if (input.toDeliver && input.lines.some((l) => l.source === "CONSIGNMENT")) {
    throw new Error("Consigned goods cannot be billed to go later. Hand them over with the invoice, or sell the shop's own.");
  }
  if (input.issueStock) {
    if (input.deliveryId || input.toDeliver) {
      throw new Error("A counter sale hands the goods over as it posts; it cannot bill or promise a delivery.");
    }
    const consigned = input.lines.filter((l) => l.source === "CONSIGNMENT");
    if (consigned.length) {
      const tracked = await tx`select code from item where id = any(${consigned.map((l) => l.itemId)}::uuid[]) and tracks_serial limit 1`;
      if (tracked.length) throw new Error(`${tracked[0].code} is tracked by IMEI or serial; consigned phones cannot be sold at the counter yet.`);
      if (consigned.some((l) => l.focReasonId)) throw new Error("A consignor's goods cannot be given away free; sell them or use your own.");
    }
    assertSerials(input.lines.filter((l) => l.source !== "CONSIGNMENT"), await serialTracking(tx, input.lines), "sell");
  }

  // An amendment is the sanctioned way to change an agreed price and carries
  // its own reason and version; every other posting bills what was agreed.
  if (!input.amendOf) {
    await assertAgreedPriceKept(tx, input.companyId, input.lines);
    // The one-hop case the above cannot see: an invoice filled from a sales
    // order names the order's own lines, with no delivery in between.
    await assertOrderTerms(tx, input.companyId, input.lines as never);
  }

  let cashIn = round4(input.cashIn ?? 0);
  if (cashIn > 0 && !input.cashAccountId) {
    throw new Error("Choose which cash or bank account the money went into");
  }

  const { companyId, partnerId, locationId, docDate, dueDate } = input;

  const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
  const fiscalYear = fyRows[0]?.fy ?? null;
  if (!fiscalYear) throw noFiscalYear(docDate);

  // A cash receipt and a consignor's bill are numbered after this invoice's
  // journal entry: their series are claimed first, so the journal's is last.
  await claimNumberSeries(tx, companyId, docDate, [
    input.numbering ?? "SALES_INVOICE",
    ...(cashIn > 0 ? ["CUSTOMER_RECEIPT"] : []),
    ...(input.deliveryId ? ["PURCHASE_INVOICE"] : []),
  ]);

  const { docNo, version } = await documentNumberFor(
    tx, companyId, input.numbering ?? "SALES_INVOICE", docDate, input.amendOf);

  // Priced here rather than trusting figures the browser worked out. The
  // bands are company data, the arithmetic is the same pure function the
  // voucher previews with, and doing it server-side is what lets the line
  // record which part of the reduction was typed and which was earned.
  //
  // Free-of-charge lines are left out of it entirely: they carry no revenue
  // to discount, and letting them count towards an invoice-total band would
  // have a giveaway earning the customer a discount on everything else.
  const bands = input.atCost || input.agreedPrices ? [] : await tx`
    select id, code, name, basis, item_id, item_group_id,
           min_value, max_value, discount_pct
      from volume_discount
     where company_id = ${companyId} and is_active
       and valid_from <= ${docDate}::date
       and (valid_to is null or valid_to >= ${docDate}::date)`;

  const charged = input.lines.filter((l) => !l.focReasonId);
  const itemGroups = new Map<string, string | null>();
  for (const l of input.lines) {
    if (itemGroups.has(l.itemId)) continue;
    const [g] = await tx`select item_group_id from item where id = ${l.itemId}`;
    itemGroups.set(l.itemId, g?.item_group_id ?? null);
  }

  const scale = await currencyScale(tx, companyId);
  /* Pack sizes resolved before pricing, because a quantity band is matched
     on units of stock: five cartons of twenty-four earns a hundred-unit band
     and five pieces does not. Resolved once here and reused when the lines
     are written, so one line cannot be priced at one factor and stored at
     another. */
  const packs = new Map<InvoiceLine, PackFactor>();
  for (const l of input.lines) {
    const [it] = await tx`select base_uom_id from item where id = ${l.itemId}`;
    if (!it) throw new Error("Item not found");
    packs.set(l, await packFactor(tx, l.itemId, l.uomId, it.base_uom_id as string));
  }

  /* The till's offers and the member's tier (0271), decided here from the
     company's own offers and the customer's card, never from the browser. A
     free line may name a buy-and-get offer only for what the sale earned. */
  const offerOf = new Map<InvoiceLine, { id: string | null; amount: number }>();
  let memberPct = 0;
  // A bill for a sales order or a delivery bills the order's terms as agreed
  // (2026-12-13): no offer or member discount on top, whoever asks.
  const billsOrder = !!(input as { deliveryId?: string | null }).deliveryId || input.lines.some((l) => l.sourceLineId);
  if (input.retailPerks && !billsOrder) {
    const tier = input.memberTierUnknown ? null : await tierOf(tx as never, companyId, partnerId);
    memberPct = tier?.discountPct ?? 0;
    const run = applyOffers(input.lines.map((l) => {
      const f = packs.get(l)?.factor ?? 1;
      return { itemId: l.itemId, itemGroupId: itemGroups.get(l.itemId) ?? null, qty: round4(l.qty * f),
               unitPrice: l.unitPrice / f, free: !!l.focReasonId, claim: l.promotionId ?? null };
    }), await offersOn(tx as never, companyId, docDate), tier ? { rank: tier.rank } : null);
    if (run.problem) throw new Error(run.problem);
    input.lines.forEach((l, i) => offerOf.set(l, { id: run.lines[i].offerId, amount: run.lines[i].amount }));
  } else if (input.lines.some((l) => l.promotionId)) {
    throw new Error("A free item under an offer is given at the till.");
  }

  const priced = priceLines(
    charged.map((l) => ({
      itemId: l.itemId,
      itemGroupId: itemGroups.get(l.itemId) ?? null,
      qty: l.qty,
      baseQty: round4(l.qty * (packs.get(l)?.factor ?? 1)),
      unitPrice: l.unitPrice,
      discountPct: l.discountPct ?? 0,
      discountAmount: l.discountAmount ?? null,
      offerAmount: offerOf.get(l)?.amount ?? 0,
      offerId: offerOf.get(l)?.id ?? null,
      memberPct,
    })),
    bands as unknown as VolumeBand[],
    scale,
    { pct: input.voucherDiscountPct ?? null, amount: input.voucherDiscountAmount ?? null },
  );

  const pricedFor = new Map<InvoiceLine, LineDiscounts>();
  charged.forEach((l, i) => pricedFor.set(l, priced.lines[i]));

  // The goods total is what the pricing arrived at, not the list prices it
  // started from. Computing it separately is how the receivable and the
  // revenue came to disagree by exactly one volume discount.
  //
  // Tax is split off it here, before the document is written, because the
  // header totals and the lines have to be the same arithmetic. Splitting it
  // again inside the line loop is how a tax_total and the sum of its lines
  // come to differ by a rounding step.
  const { byId: taxRates, none: noTax } = await loadTaxRates(tx, companyId, docDate);
  const includesTax = input.priceIncludesTax ?? false;
  const taxFor = new Map<InvoiceLine, { net: number; tax: number; rate: TaxRate }>();
  for (const l of charged) {
    const rate = l.taxCodeId ? taxRates.get(l.taxCodeId) : noTax;
    if (l.taxCodeId && !rate) throw new Error(taxNotEffective(docDate));
    const chosen = rate ?? noTax;
    const amount = round4(pricedFor.get(l)?.net ?? l.qty * l.unitPrice);
    const split = chosen
      ? splitTax(amount, chosen.rate, includesTax, scale)
      : { net: roundMoney(amount, scale), tax: 0 };
    taxFor.set(l, { net: split.net, tax: split.tax, rate: chosen ?? {
      id: "", code: "NONE", rate: 0, outputAccountId: null, inputAccountId: null,
    } });
  }

  const taxTotal = roundMoney(
    [...taxFor.values()].reduce((t, v) => t + v.tax, 0), scale);
  // Inclusive pricing means the earned figure is less than the price typed,
  // so the goods total is rebuilt from the splits rather than taken from the
  // pricing run.
  const goodsTotal = includesTax && taxTotal !== 0
    ? roundMoney([...taxFor.values()].reduce((t, v) => t + v.net, 0), scale)
    : priced.total;

  // The fee comes from the delivery unless this invoice states its own. A
  // charge entered when the goods went out must not be lost just because
  // whoever raised the invoice did not retype it.
  let deliveryFee = roundMoney(input.deliveryFee ?? 0, scale);
  if (input.deliveryFee === undefined && input.deliveryId) {
    const [d] = await tx`
      select delivery_fee from document where id = ${input.deliveryId} and company_id = ${companyId}`;
    deliveryFee = roundMoney(Number(d?.delivery_fee ?? 0), scale);
  }
  if (deliveryFee < 0) throw new Error("Delivery fee cannot be negative");

  // The receivable is the goods plus the carriage; the two reach different
  // accounts on the credit side but the customer owes one sum.
  //
  // Carriage is deliberately outside the tax for now: it is charged as
  // income earned for delivering rather than as part of what the goods sold
  // for, and taxing it needs its own code on the header. Documented here
  // rather than guessed at silently.
  const netTotal = round4(goodsTotal + deliveryFee);
  const grossTotal = round4(netTotal + taxTotal);

  // An invoice that bills nothing has no journal entry to write, and until
  // now it failed several steps later with "Journal entry JE-000005 has no
  // lines" — true, and useless to whoever is standing at the counter.
  //
  // Refusing is the right answer rather than posting a zero document: a
  // giveaway is already fully accounted for on the delivery, where the cost
  // leaves inventory for the promotion account. An invoice on top of that
  // adds no entry, and a posted document that touched no ledger is a thing
  // to explain later.
  if (netTotal === 0) {
    const allFree = input.lines.every((l) => l.focReasonId);
    throw new Error(
      allFree
        ? "Every line here is free, so this is not a sale. " +
          "Use Inventory > Give free instead, or add something that is sold."
        : "This invoice comes to zero, so there is nothing to bill. Enter a price, " +
          "or give the goods on Inventory > Give free."
    );
  }

  // An invoice that bills a delivery has to be billing this customer's
  // delivery, and a delivery at that.
  if (input.deliveryId) {
    await requireSource(tx, {
      id: input.deliveryId,
      companyId,
      partnerId,
      expect: ["DELIVERY"],
      role: "delivery this invoice bills",
    });
    // Until now this checked the partner and the status and nothing else: an
    // invoice could name a delivery and then bill a different item, or ten
    // times the quantity that went out, and post. The purchase side had at
    // least the line check; the sales side had neither.
    // A line may also name the sales order the delivery fulfils: a counter
    // sale filled from an order bills its goods off the delivery it makes,
    // and anything not delivered (a service) off the order itself.
    const [dvSrc] = await tx`
      select o.id from document dv join document o on o.id = dv.source_document_id
       where dv.id = ${input.deliveryId} and o.doc_type = 'SALES_ORDER'`;
    await assertSourceLines(tx, dvSrc ? [input.deliveryId, dvSrc.id as string] : input.deliveryId, input.lines);
    await assertNotOverBilled(tx, input.deliveryId, input.lines, "SALES_INVOICE");
  }

  /* What this sale puts at risk. Cash taken at the counter is not credit, so
     only the part left owing counts — a 100,000 invoice paid 100,000 in cash
     extends nothing, and a customer at their limit can still buy for cash.
     Goods billed against a delivery already counted as unbilled exposure add
     nothing new either: this invoice replaces that exposure rather than
     stacking on it. */
  const cashAtCounter = round4((input.cashIn ?? 0) + (input.paidBesides ?? 0));
  const alreadyExposed = input.deliveryId
    ? Number((await tx`select value from v_unbilled_delivery where document_id = ${input.deliveryId}`)[0]?.value ?? 0)
    : 0;
  // Cash on delivery is not trust in the customer: the goods are not handed
  // over without the money, so it does not draw on their credit limit.
  const onAccount = input.paymentType === "COD" ? 0 : Math.max(0, round4(grossTotal - cashAtCounter - alreadyExposed));
  const cod = !!input.codOnHandover;
  if (cod && (input.paymentType !== "COD" || input.deliveryId || input.issueStock || cashAtCounter > 0)) {
    throw new Error("A cash-on-delivery invoice takes no money at posting and moves no stock itself: it is sent, then delivered.");
  }
  const credit = await assertCreditLimit(tx, companyId, partnerId, onAccount, input);

  const [doc] = await tx`
    insert into document
      (company_id, doc_type, doc_no, version, fiscal_year_id, doc_date, posting_date, due_date,
       partner_id, location_id, currency, exchange_rate, status, price_includes_tax,
       net_total, tax_total, gross_total, memo, posted_at,
       payment_type, salesman_id, reference, to_deliver, source_document_id, delivery_fee,
       credit_override_reason, credit_override_at, price_level_id, courier_id, driver_id, ar_on_handover,
       voucher_discount_amount, at_cost)
    values
      (${companyId}, 'SALES_INVOICE', ${docNo}, ${version}, ${fiscalYear}, ${docDate}::date,
       ${docDate}::date, ${dueDate}, ${partnerId}, ${locationId}, 'MMK', 1, 'POSTED',
       ${includesTax},
       ${netTotal}, ${taxTotal}, ${grossTotal}, ${input.memo ?? null}, now(),
       ${input.paymentType ?? "CREDIT"}, ${input.salesmanId ?? null},
       ${input.reference ?? null}, ${input.toDeliver ?? false}, ${input.deliveryId ?? null},
       ${deliveryFee},
       ${credit.over ? (input.creditOverrideReason?.trim() ?? null) : null},
       ${credit.over ? new Date() : null},
       ${input.priceLevelId ?? null},
       ${input.courierId ?? null}, ${input.driverId ?? null}, ${cod},
       ${priced.voucher}, ${!!input.atCost})
    returning id`;

  // A counter sale that went short says so on itself, the way a delivery does.
  if (input.issueStock && input.allowNegativeStock === true) {
    await tx`
      update document set negative_stock_confirmed = true,
             negative_stock_confirmed_at = now(),
             negative_stock_reason = ${input.negativeStockReason?.trim() || null}
       where id = ${doc.id}`;
  }

  const journal: JournalLine[] = [];
  let consignedAtCounter = false;
  /** What this invoice bills, for the cost claim once every line exists. */
  const billedLines: Array<{ lineId: string; itemId: string; qty: number; serials?: string[] }> = [];
  /* A free item given with this sale earns its share of it (IFRS 15, 0205).
     What the customer paid for the charged lines is spread over every line,
     free ones included, by what each sells for on its own — its price-list
     price (the till's own rule), or for a charged line with none, the price
     it was sold at. A 1,000 phone and a 50 case for 1,000: 952.38 / 47.62.
     Revenue in total does not move. A deliver-later invoice keeps it on the
     paid lines: its free lines do not wait in 2230 for the goods to go. */
  const revenueOf = new Map<InvoiceLine, number>();
  const deferredInvoice = !!input.toDeliver && !input.issueStock && !input.deliveryId;
  if (!deferredInvoice && input.lines.some((l) => l.focReasonId) && input.lines.some((l) => !l.focReasonId)) {
    const listed = new Map((await tx`
      select i.id, (select ip.price from item_price ip join price_level pl on pl.id = ip.price_level_id
                     where ip.item_id = i.id and ip.uom_id = i.base_uom_id and ip.valid_from <= ${docDate}::date
                       and pl.id = (select l.id from price_level l where l.company_id = i.company_id
                                     order by (l.code = 'RETAIL') desc, l.sort_order, l.code limit 1)
                     order by ip.valid_from desc limit 1)::float as price
        from item i where i.id = any(${[...new Set(input.lines.map((l) => l.itemId))]})`)
      .map((r) => [r.id as string, Number(r.price ?? 0)]));
    const netOf = (l: InvoiceLine) => (l.focReasonId ? 0
      : round4(taxFor.get(l)?.net ?? pricedFor.get(l)?.net ?? l.qty * l.unitPrice));
    const ssp = input.lines.map((l) => {
      const qty = round4(l.qty * (packs.get(l)?.factor ?? 1));
      const list = listed.get(l.itemId) ?? 0;
      return list > 0 ? qty * list : l.focReasonId ? 0 : l.qty * l.unitPrice;
    });
    if (input.lines.some((l, i) => l.focReasonId && ssp[i] > 0)) {
      const pool = roundMoney(input.lines.reduce((t, l) => t + netOf(l), 0), scale);
      spreadByWeight(pool, ssp, scale).forEach((v, i) => revenueOf.set(input.lines[i], v));
    }
  }

  let lineNo = 0;

  // Whether any goods on this invoice wait for their delivery (deliver later, 0191); the charge then waits too (0231).
  let goodsDeferred = false;
  for (const line of input.lines) {
    lineNo++;

    const [item] = await tx`
      select id, code, name, is_stocked, base_uom_id, warranty_months
        from item where id = ${line.itemId}`;
    if (!item) throw new Error("Item not found");

    /* The invoice speaks in whatever was sold — five cartons, not a hundred
       and twenty pieces — while base_qty keeps the figure every stock and
       fulfilment check reads. Taken from the map built before pricing, so
       the factor that earned the discount is the factor that gets stored. */
    const pack = packs.get(line) ?? { factor: 1, uomId: item.base_uom_id as string };
    const baseQty = round4(line.qty * pack.factor);
    const d = pricedFor.get(line);
    const t = taxFor.get(line);
    // A free line is free of tax too: there is no consideration to tax.
    const net = line.focReasonId ? 0 : round4(t?.net ?? d?.net ?? line.qty * line.unitPrice);
    const lineTax = line.focReasonId ? 0 : round4(t?.tax ?? 0);

    const [invLine] = await tx`
      insert into document_line
        (company_id, document_id, line_no, item_id, location_id,
         entered_qty, entered_uom_id, conversion_factor, base_qty, unit_price,
         discount_pct, discount_amount,
         volume_discount_pct, volume_discount_amount, volume_discount_id,
         invoice_discount_pct, invoice_discount_amount, invoice_discount_id,
         net_amount, tax_code_id, tax_amount, gross_amount, foc_reason_id,
         warranty_months, source_line_id, revenue_amount, is_consignment, source_reason,
         promotion_id, offer_discount_amount, member_discount_pct, member_discount_amount)
      values
        (${companyId}, ${doc.id}, ${lineNo}, ${line.itemId}, ${locationId},
         ${line.qty}, ${pack.uomId}, ${pack.factor}, ${baseQty},
         ${line.focReasonId ? 0 : line.unitPrice},
         ${d?.itemDiscountPct ?? 0}, ${d?.itemDiscountAmount ?? 0},
         ${d?.volumeDiscountPct ?? 0}, ${d?.volumeDiscountAmount ?? 0}, ${d?.volumeDiscountId ?? null},
         ${d?.invoiceDiscountPct ?? 0}, ${d?.invoiceDiscountAmount ?? 0}, ${d?.invoiceDiscountId ?? null},
         ${net}, ${line.focReasonId ? null : (line.taxCodeId ?? t?.rate.id ?? null)},
         ${lineTax}, ${round4(net + lineTax)}, ${line.focReasonId ?? null},
         -- Copied, so a later change to the model's warranty does not
         -- rewrite what this customer was promised.
         ${line.warrantyMonths ?? item.warranty_months ?? null},
         -- Which order line this bills. The purchase side has always recorded
         -- it and the sales side never did, though the form sends it and the
         -- type carries it: it was read off the input and dropped. A sales
         -- invoice could not say which order it billed, so the order was
         -- missing from its Related documents and from the delivery screen
         -- raised against it, both of which read this to find it.
         --
         -- It records a relationship and nothing more. Fulfilment is counted
         -- from deliveries and receipts, never from invoices, so nothing that
         -- adds up quantities starts counting this.
         ${line.sourceLineId ?? null}, ${revenueOf.get(line) ?? null},
         ${!!input.issueStock && line.source === "CONSIGNMENT"}, ${line.sourceReason?.trim().slice(0, 300) || null},
         ${d?.offerId ?? (line.focReasonId ? offerOf.get(line)?.id ?? null : null)}, ${d?.offerDiscountAmount ?? 0},
         ${d?.memberDiscountPct ?? 0}, ${d?.memberDiscountAmount ?? 0})
      returning id`;

    /* Which units this line bills, for the cost claim after the loop. Free
       lines are left out: a giveaway's cost went to its reason's account
       when the goods left and is not waiting here to be recognised. */
    if (!line.focReasonId && item.is_stocked && !input.issueStock) {
      billedLines.push({ lineId: invLine.id as string, itemId: line.itemId, qty: baseQty, serials: line.serials });
    }

    /* Counter retail: the goods leave now, on this document, and their cost
       is recognised in this entry — Dr COGS / Cr Inventory, once.

       The claim rows are written too, against this invoice's own layers, so
       the sales report and the cost reconciliation read retail and trading
       sales the same way. They never touch 1090: v_delivery_cost_unclaimed
       reads deliveries only. */
    if (input.issueStock && item.is_stocked && line.source === "CONSIGNMENT") {
      // The consignor's units, never a fallback to the shop's own (0262). No
      // stock value moves: they were never the shop's. What is owed to the
      // consignor is settled below, at the price this customer paid.
      const plan = await planConsignmentConsumption(tx, companyId, line.itemId, locationId, baseQty, line.consignorId ?? null);
      for (const d of plan.draws) {
        await tx`insert into consignment_lot_consumption (company_id, lot_id, delivery_document_id, qty)
                 values (${companyId}, ${d.lotId}, ${doc.id}, ${d.qty})`;
      }
      consignedAtCounter = true;
    } else if (input.issueStock && item.is_stocked) {
      const issued = await issueStockLine(tx, {
        companyId, documentId: doc.id as string, lineId: invLine.id as string,
        itemId: line.itemId, locationId, docDate, qty: baseQty,
        serials: line.serials, focReasonId: line.focReasonId, withSale: !sellsNothing(input.lines), batches: line.batches,
        allowNegative: input.allowNegativeStock === true,
        negativeStockReason: input.negativeStockReason,
      });
      journal.push({ accountId: issued.inventoryAccountId, amount: -issued.totalCost, locationId });
      journal.push({ accountId: issued.expenseAccountId, amount: issued.totalCost, locationId });
      if (!line.focReasonId) {
        for (const c of issued.consumptions) {
          await tx`
            insert into sales_cost_allocation
              (company_id, invoice_line_id, consumption_id, qty, unit_cost, posted_by_document_id)
            values (${companyId}, ${invLine.id}, ${c.id}, ${c.qty}, ${c.unitCost}, ${doc.id})`;
        }
      }
    }

    /* Revenue, and the cost of the goods it bills.

       Revenue is recognised here as it always was. Cost of sales is now
       recognised here too — see docs/03-decisions.md, D8 — but not computed
       here: the delivery already drew the FIFO layers and put their cost in
       1090, and this invoice claims the exact layers for the quantity it
       bills. Nothing is averaged and no historical FIFO is recomputed.

       Gross to Sales and the discount to its own account, rather than one
       netted credit. The customer owes the same either way and profit is
       identical: 4020 is contra-revenue, not an expense, so it reduces
       revenue on the way to the same net. What changes is that the
       income statement can show what was given away. Before this, ten per
       cent off fifty million left a credit of forty-five and no record
       anywhere that five million had been discounted.

       The discount is taken in the same ex-tax terms as the revenue
       beside it. Where prices are tax-inclusive, `net` is the amount
       after the tax has been split out, so the discount is scaled by the
       same proportion rather than posted at its gross figure. */
    const priced = pricedFor.get(line);
    const discountGross = priced ? round4(priced.gross - priced.net) : 0;
    const chargedBeforeTaxSplit = priced ? round4(priced.net) : round4(line.qty * line.unitPrice);
    const discount = discountGross === 0 || chargedBeforeTaxSplit === 0
      ? 0
      : roundMoney(discountGross * (net / chargedBeforeTaxSplit), scale);

    /* Deliver later: goods billed before they leave are not yet a sale. The
       price after discount waits in Billed Not Delivered (2230) and each
       delivery moves its share to Sales and Sales Discounts (0191). A
       service on the same invoice is earned now — nothing is delivered for it. */
    // Cash on delivery holds every charged line, services too: nothing is
    // earned before the first parcel is handed over (0233).
    const deferRevenue = (!!input.toDeliver && !input.issueStock && !input.deliveryId
      && !!item.is_stocked && !line.focReasonId) || (cod && !line.focReasonId);
    if (deferRevenue) goodsDeferred = true;
    if (deferRevenue && (net !== 0 || discount !== 0)) {
      const revenue = await tx`
        select fn_resolve_account_for_item(${companyId}, 'REVENUE', ${line.itemId}) as a`;
      const held = await tx`select fn_system_account(${companyId}, 'BILLED_NOT_DELIVERED') as a`;
      if (!cod) journal.push({ accountId: held[0].a, amount: -round4(net) });
      await tx`
        insert into sales_revenue_deferred
          (company_id, invoice_line_id, document_id, qty, net, discount, revenue_account_id)
        values (${companyId}, ${invLine.id}, ${doc.id}, ${baseQty}, ${round4(net)}, ${discount}, ${revenue[0].a})`;
    } else if ((revenueOf.get(line) ?? net) !== 0 || discount !== 0) {
      // The line's allocated share where free items took part (above).
      const earned = revenueOf.get(line) ?? net;
      const revenue = await tx`
        select fn_resolve_account_for_item(${companyId}, 'REVENUE', ${line.itemId}) as a`;
      journal.push({ accountId: revenue[0].a, amount: -round4(earned + discount) });
      if (discount !== 0) {
        const allowed = await tx`
          select fn_system_account(${companyId}, 'SALES_DISCOUNT_ALLOWED') as a`;
        journal.push({ accountId: allowed[0].a, amount: discount });
      }
    }
  }

  // Carriage is income the company earns for delivering, not part of what the
  // goods sold for. Sending it to Sales would inflate revenue and quietly
  // flatter gross margin on the products themselves, which is the number the
  // business is actually judged on.
  if (deliveryFee !== 0) {
    const [income] = await tx`
      select account_id from system_account
       where company_id = ${companyId} and role = 'DELIVERY_INCOME'`;
    if (!income) {
      throw new Error(
        "No account is set for delivery income. Point the DELIVERY_INCOME role " +
        "at an income account before charging a delivery fee."
      );
    }
    if (goodsDeferred) {
      // Deliver later: the charge is earned when the goods are carried (0231).
      // It waits in Billed Not Delivered with them; the first delivery
      // against this invoice releases it to Delivery Income.
      const held = await tx`select fn_system_account(${companyId}, 'BILLED_NOT_DELIVERED') as a`;
      if (!cod) journal.push({ accountId: held[0].a, amount: -deliveryFee });
      await tx`
        insert into sales_fee_deferred (company_id, invoice_id, document_id, amount)
        values (${companyId}, ${doc.id}, ${doc.id}, ${deliveryFee})`;
    } else {
      journal.push({ accountId: income.account_id, amount: -deliveryFee });
    }
  }

  // Tax charged, grouped by the account each code points at — one leg per
  // account rather than one per line, so a ten-line invoice at one rate
  // writes one credit to Commercial Tax Payable.
  if (taxTotal !== 0 && !cod) {
    const byAccount = new Map<string, number>();
    for (const v of taxFor.values()) {
      if (v.tax === 0) continue;
      const acct = taxAccountFor(v.rate, "output");
      byAccount.set(acct, roundMoney((byAccount.get(acct) ?? 0) + v.tax, scale));
    }
    for (const [accountId, amount] of byAccount) {
      journal.push({ accountId, amount: -amount });
    }
  }

  // The customer owes the gross. net_total is what was earned and tax_total
  // what is held for the revenue department; the receivable is both, which is
  // also what v_open_item ages and what a receipt settles against.
  if (grossTotal !== 0 && !cod) {
    const ar = await tx`
      select fn_resolve_control_account(${companyId}, 'AR_CONTROL', ${partnerId}) as a`;
    journal.push({ accountId: ar[0].a, amount: grossTotal, partnerId });
  }

  /* The cost of what is being billed, claimed off the deliveries behind
     this invoice and moved from 1090 to cost of sales.

     Inventory is not touched. It was credited once, by the delivery, when
     the goods left; crediting it again here would relieve stock twice,
     balance perfectly and never be refused. The only accounts that move are
     the holding account and cost of sales. */
  const deliveriesBehind = await deliveriesBilledBy(tx, companyId, doc.id, input.deliveryId ?? null);
  if (deliveriesBehind.length > 0) {
    const costByAccount = new Map<string, number>();
    let held = 0;
    for (const b of billedLines) {
      const { cost } = await claimDeliveredCost(
        tx, companyId, deliveriesBehind, b.lineId, b.itemId, b.qty, doc.id, b.serials,
        // Every invoice claiming delivered phones, whether it names a delivery
        // or reaches them through a sales order. The voucher never leaves it
        // without names: goods leaving on the invoice are scanned, and goods
        // already delivered are ticked off that delivery's IMEIs. A caller that
        // skips the voucher meets the same rule rather than a guess.
        true);
      if (cost === 0) continue;
      const cogs = await tx`
        select fn_resolve_account_for_item(${companyId}, 'COGS', ${b.itemId}) as a`;
      const acct = cogs[0].a as string;
      costByAccount.set(acct, round4((costByAccount.get(acct) ?? 0) + cost));
      held = round4(held + cost);
    }
    if (held !== 0) {
      for (const [accountId, amount] of costByAccount) {
        if (amount !== 0) journal.push({ accountId, amount, locationId });
      }
      const heldAcct = await tx`
        select fn_system_account(${companyId}, 'SHIPPED_NOT_INVOICED') as a`;
      journal.push({ accountId: heldAcct[0].a as string, amount: -held, locationId });
    }
  }

  /* Deliver later books no cost here any more: the goods have not left, so
     neither the sale nor its cost has happened. The delivery books the actual
     cost and releases the price from Billed Not Delivered (0191). */

  // A COD invoice has nothing to post until a parcel is handed over (0233).
  if (cod && journal.length > 0) throw new Error("A cash-on-delivery invoice posts nothing until delivered.");
  const entryId = cod ? null : await writeJournal(
    tx, companyId, docDate, "SALES_INVOICE", doc.id, `${docNo} sales invoice`, journal, locationId
  );

  if (entryId) await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;

  // If the delivery behind this invoice drew any consigned stock, this is
  // the moment — recognized at the invoice, not the delivery, at the price
  // this customer is actually being charged. A sale with no consigned lines
  // finds nothing to settle and returns immediately.
  if (input.deliveryId) {
    await settleConsignmentSales(
      tx, companyId, docDate, doc.id, docNo, input.deliveryId,
      input.lines.map((l) => ({ itemId: l.itemId, unitPrice: l.unitPrice / (packs.get(l)?.factor ?? 1) })),
      locationId
    );
  }
  // A counter sale is its own delivery: the consigned units it drew are settled now (0262).
  if (consignedAtCounter) {
    await settleConsignmentSales(
      tx, companyId, docDate, doc.id, docNo, doc.id,
      input.lines.filter((l) => l.source === "CONSIGNMENT").map((l) => ({ itemId: l.itemId, unitPrice: l.unitPrice / (packs.get(l)?.factor ?? 1) })),
      locationId
    );
  }

  // Money taken at the counter becomes a real receipt document allocated to
  // this invoice, rather than a number on the invoice header. That is what
  // keeps the receivable an open item: a part payment leaves the balance
  // attached to this specific invoice instead of vanishing into a total.
  let receiptNo: string | null = null;

  // A correction to a lower total re-takes only the new total: the rest went back to the customer.
  if (input.amendOf && cashIn > grossTotal) cashIn = grossTotal;
  if (cashIn > 0) {
    const taken = round4(cashIn + (input.paidBesides ?? 0));
    if (taken > grossTotal) {
      throw new Error(
        `Cash in (${taken}) is more than the invoice total (${grossTotal})`
      );
    }

    const rcNoRows = await tx`
      select fn_next_document_no(${companyId}, 'CUSTOMER_RECEIPT', ${docDate}::date) as no`;
    receiptNo = rcNoRows[0].no;

    const [receipt] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
         partner_id, location_id, currency, exchange_rate, status,
         net_total, tax_total, gross_total, memo, posted_at,
         source_document_id, lifecycle_owner_id, payment_type, salesman_id)
      values
        (${companyId}, 'CUSTOMER_RECEIPT', ${receiptNo}, ${fiscalYear}, ${docDate}::date,
         ${docDate}::date, ${partnerId}, ${locationId}, 'MMK', 1, 'POSTED',
         ${cashIn}, 0, ${cashIn}, ${`Cash received against ${docNo}`}, now(),
         ${doc.id}, ${doc.id}, 'CASH', ${input.salesmanId ?? null})
      returning id`;

    await tx`
      insert into payment_allocation
        (company_id, payment_id, invoice_id, amount, base_amount)
      values (${companyId}, ${receipt.id}, ${doc.id}, ${cashIn}, ${cashIn})`;

    const ar = await tx`
      select fn_resolve_control_account(${companyId}, 'AR_CONTROL', ${partnerId}) as a`;

    const receiptEntry = await writeJournal(
      tx, companyId, docDate, "CUSTOMER_RECEIPT", receipt.id,
      `${receiptNo} against ${docNo}`,
      [
        { accountId: input.cashAccountId as string, amount: cashIn },
        { accountId: ar[0].a, amount: -cashIn, partnerId },
      ],
      locationId
    );

    await tx`update document set journal_entry_id = ${receiptEntry} where id = ${receipt.id}`;
  }

  return { id: doc.id as string, docNo: docNo as string, receiptNo };
}

export async function postSalesInvoice(input: SalesInvoiceInput & { deliveryId?: string | null }, tx?: TransactionSql) {
  return inTransaction(tx, (t) => _postSalesInvoice(t, input));
}

/**
 * What one entered unit of each line costs (0295), read from the very layers
 * the sale will draw, so charging it earns nothing. Null for a line it cannot
 * price: a service, or a phone whose IMEIs are not all there yet.
 *
 * A named unit costs what that unit cost. Everything else of one item is
 * planned together and shares one average, so two lines of the same item add
 * up to exactly what leaves.
 */
async function atCostPrices(
  tx: TransactionSql, companyId: string, locationId: string, lines: InvoiceLine[],
): Promise<(number | null)[]> {
  const items = new Map((await tx`
    select id, code, is_stocked, tracks_serial, base_uom_id from item
     where id = any(${lines.map((l) => l.itemId)}) and company_id = ${companyId}`).map((r) => [r.id as string, r]));
  const prices: (number | null)[] = lines.map(() => null);
  const loose = new Map<string, { at: number[]; qty: number; factors: number[]; picks: BatchPick[] }>();
  for (const [i, l] of lines.entries()) {
    const item = items.get(l.itemId);
    if (!item) throw new Error("Item not found");
    if (!item.is_stocked || !(l.qty > 0)) continue;
    const { factor } = await packFactor(tx, l.itemId, l.uomId, item.base_uom_id as string);
    const qty = round4(l.qty * factor);
    const serials = (l.serials ?? []).filter((s) => s.trim());
    if (item.tracks_serial || serials.length) {
      if (serials.length !== qty) continue;
      const units = await claimSerials(tx, companyId, l.itemId, locationId, serials);
      const plan = await planFifoConsumption(tx, companyId, l.itemId, locationId, qty, false, units.map((u) => u.lotId));
      prices[i] = round4(plan.totalCost / l.qty);
      continue;
    }
    const g = loose.get(l.itemId) ?? { at: [], qty: 0, factors: [], picks: [] };
    g.at.push(i); g.factors.push(factor); g.qty = round4(g.qty + qty); g.picks.push(...(l.batches ?? []));
    loose.set(l.itemId, g);
  }
  for (const [itemId, g] of loose) {
    const plan = await planFifoConsumption(tx, companyId, itemId, locationId, g.qty, false, undefined, g.picks);
    g.at.forEach((i, n) => { prices[i] = round4((plan.totalCost / g.qty) * g.factors[n]); });
  }
  return prices;
}

/** The same prices, for the sales form to show before anything posts. Writes nothing. */
export async function previewAtCost(companyId: string, locationId: string, lines: InvoiceLine[]) {
  return inTransaction(undefined, (tx) => atCostPrices(tx, companyId, locationId, lines));
}

/** The sale with its prices put to cost, or the reason it cannot be one (0295). Before any stock moves. */
async function applyAtCost<T extends SalesInvoiceInput>(tx: TransactionSql, input: T): Promise<T> {
  const no = (why: string) => new Error(`This customer buys at purchase price. ${why}`);
  if (input.lines.some((l) => l.focReasonId)) throw no("Nothing can be given free on the same invoice: remove the free quantity.");
  if (input.lines.some((l) => l.source === "CONSIGNMENT")) throw no("Consigned goods are not the shop's own, so they have no purchase price: take them off this invoice.");
  if (input.lines.some((l) => l.sourceLineId) || (input as { deliveryId?: string | null }).deliveryId) {
    throw no("The price comes from the stock leaving with the invoice, so it cannot bill an order or an earlier delivery: make a new sales invoice and choose Customer takes now.");
  }
  if (input.toDeliver || input.paymentType === "COD") throw no("The goods leave with the invoice: choose Customer takes now or Send now, paid now or on credit.");
  if ((input.voucherDiscountAmount ?? 0) > 0 || (input.voucherDiscountPct ?? 0) > 0
      || input.lines.some((l) => (l.discountPct ?? 0) > 0 || (l.discountAmount ?? 0) > 0)) {
    throw no("There is no discount on it: take the discount off.");
  }
  const prices = await atCostPrices(tx, input.companyId, input.locationId, input.lines);
  const lines = input.lines.map((l, i) => {
    const price = prices[i];
    if (price == null) return l;
    // A correction is repriced from the stock it puts back; a sale charges what was on the screen or nothing.
    if (!input.amendOf && Math.abs(price - l.unitPrice) * l.qty > 1) {
      throw no("The stock changed while this invoice was open, so the purchase price did too. The new price is on the invoice now: check the total and post again.");
    }
    return { ...l, unitPrice: price };
  });
  return { ...input, lines, retailPerks: false, priceIncludesTax: false };
}

/**
 * Counter retail sale: one document, one entry, one transaction.
 *
 *   Dr Cash / Bank / AR        Cr Sales Revenue (and tax)
 *   Dr Cost of Goods Sold      Cr Inventory
 *
 * Stock leaves on this invoice, each named unit at its own cost, and cash
 * taken at the counter becomes a receipt allocated to it — exactly as
 * postSalesInvoice already does. See docs/06-phone-retail.md, D-P1.
 */
export async function postRetailSale(input: SalesInvoiceInput, outer?: TransactionSql) {
  return inTransaction(outer, async (tx) =>
    _postSalesInvoice(tx, { ...(input.atCost ? await applyAtCost(tx, input) : input), issueStock: true }));
}

/**
 * The common case: sell it and it leaves right now. Posts a delivery for
 * every stocked line and the invoice in the same transaction, so the two
 * documents that theory says are separate never exist independently of one
 * another for a counter sale — either both post or neither does.
 */
export async function postSaleWithDelivery(input: SalesInvoiceInput, outer?: TransactionSql) {
  if (input.lines.length === 0) throw new Error("An invoice needs at least one line");
  assertLines(input.lines);

  return inTransaction(outer, async (tx) => {
    if (input.atCost) input = await applyAtCost(tx, input);
    const itemIds = input.lines.map((l) => l.itemId);
    const flags = await tx`select id, is_stocked from item where id = any(${itemIds})`;
    const stocked = new Set(flags.filter((r: any) => r.is_stocked).map((r: any) => r.id));
    const toDeliver = input.lines.filter((l) => stocked.has(l.itemId));

    /*
     * Filled from a sales order: the lines name the order's lines.
     *
     * The invoice checks its lines against the delivery it bills, and the
     * delivery made here named no order, so every such sale was refused —
     * "Line 1 refers to a line that is not on that document". The delivery
     * now fulfils the order, line by line, and the invoice bills the
     * delivery's lines: the same chain as goods delivered first and billed
     * after, so the order's outstanding quantity falls and the invoice is
     * costed from exactly this delivery.
     */
    const named = input.lines.map((l) => l.sourceLineId).filter((x): x is string => Boolean(x));
    const orderLines = named.length === 0 ? [] : await tx`
      select dl.id, dl.document_id from document_line dl
        join document o on o.id = dl.document_id and o.doc_type = 'SALES_ORDER'
       where dl.id = any(${named}) and o.company_id = ${input.companyId}`;
    const orders = [...new Set(orderLines.map((r) => r.document_id as string))];
    if (orders.length > 1) {
      throw new Error("These lines come from more than one sales order. Bill one order at a time.");
    }
    const orderId = orders[0] ?? null;
    const ofOrder = new Set(orderLines.map((r) => r.id as string));

    // The delivery's journal entry comes before the invoice's number.
    await claimNumberSeries(tx, input.companyId, input.docDate, [
      "DELIVERY", "SALES_INVOICE", "PURCHASE_INVOICE",
      ...((input.cashIn ?? 0) > 0 ? ["CUSTOMER_RECEIPT"] : []),
    ]);

    let deliveryId: string | undefined;
    if (toDeliver.length > 0) {
      const delivery = await _postDelivery(tx, {
        companyId: input.companyId,
        partnerId: input.partnerId,
        locationId: input.locationId,
        docDate: input.docDate,
        memo: input.memo,
        reference: input.reference,
        // Recorded on the delivery as a fact about it; the invoice below
        // posts it. Passing it to both cannot double count — the delivery
        // writes no journal, and the invoice uses its own value rather than
        // reading the delivery's back.
        deliveryFee: input.deliveryFee,
        ...(orderId ? { sourceDocumentId: orderId } : {}),
        // The sales voucher posts invoice and delivery together, so the
        // confirmation given on the voucher has to reach the half that
        // actually moves the stock.
        allowNegativeStock: input.allowNegativeStock,
        // The reason travels with the confirmation. Forwarding one without
        // the other left this route unable to post a shortage at all: the
        // delivery it creates asks for a reason the invoice never handed it.
        negativeStockReason: input.negativeStockReason,
        cod: input.paymentType === "COD",
        driverId: input.driverId ?? null,
        courierId: input.courierId ?? null,
        lines: toDeliver.map((l) => ({
          itemId: l.itemId, qty: l.qty, focReasonId: l.focReasonId,
          // And which unit that quantity is in. Without it a line for two
          // cartons moved two pieces: the invoice said forty-eight and the
          // shelf lost two, and nothing in the ledger disagreed because a
          // delivery's own journal is about cost, not count.
          uomId: l.uomId,
          // The invoice's choice of pool travels to the delivery it creates,
          // which is the document that actually moves the goods.
          source: l.source, consignorId: l.consignorId,
          // And which units. Forwarded for the same reason the negative-stock
          // reason is: the delivery is the half that moves the goods, so it
          // is the half that has to know which ones.
          serials: l.serials,
          batches: l.batches,
          ...(l.sourceLineId && ofOrder.has(l.sourceLineId) ? { sourceLineId: l.sourceLineId } : {}),
        })),
      });
      deliveryId = delivery.id;
    }

    // Each delivered line is billed off the delivery line it became, written
    // in the same order. Matched by item as well, so a delivery that ever
    // wrote its lines differently is refused rather than mis-linked.
    let lines = input.lines;
    if (deliveryId && orderId) {
      const made = await tx`
        select id, item_id from document_line where document_id = ${deliveryId} order by line_no`;
      if (made.length !== toDeliver.length
          || toDeliver.some((l, i) => made[i].item_id !== l.itemId)) {
        throw new Error("The delivery for this sale did not come out line for line. Nothing was posted.");
      }
      const madeFor = new Map(toDeliver.map((l, i) => [l, made[i].id as string]));
      lines = input.lines.map((l) => madeFor.has(l) ? { ...l, sourceLineId: madeFor.get(l) } : l);
    }

    const invoice = await _postSalesInvoice(tx, { ...input, lines, deliveryId });

    // Stamped after, because the delivery is written first — the stock has to
    // move before the bill that reports it can exist. The owner is what makes
    // this delivery part of the invoice rather than a document of its own,
    // and it is the difference between a counter sale and a delivery somebody
    // raised by hand against the same invoice.
    if (deliveryId) {
      await tx`
        update document set lifecycle_owner_id = ${invoice.id}
         where id = ${deliveryId}`;
    }
    return invoice;
  });
}

/**
 * Goods receipt: stock arrives at the price paid. This is the only
 * purchase-side document that moves inventory.
 *
 *   Dr Inventory / Cr GR/IR Clearing
 *
 * The bill hasn't necessarily arrived yet — that's exactly what GR/IR
 * clearing holds open until it does.
 */
/** What each item last cost: the weight of a free one beside paid goods of another kind (allocateFreeUnits). */
async function lastUnitCosts(tx: TransactionSql, companyId: string, itemIds: string[]): Promise<Map<string, number>> {
  const ids = [...new Set(itemIds)];
  const rows = ids.length ? await tx`
    select distinct on (item_id) item_id, unit_cost from stock_lot
     where company_id = ${companyId} and item_id = any(${ids}) and unit_cost > 0
     order by item_id, created_at desc` : [];
  return new Map(rows.map((r) => [r.item_id as string, Number(r.unit_cost)]));
}

async function _postGoodsReceipt(tx: TransactionSql, input: FulfillmentInput) {
  if (input.lines.length === 0) throw new Error("A goods receipt needs at least one line");
  assertLines(input.lines);

  // Refused before anything is written, so a carton with a missing IMEI is
  // rejected whole rather than half-received.
  const serialTracked = await serialTracking(tx, input.lines);
  assertSerials(input.lines, serialTracked, "receive");

    const { companyId, partnerId, locationId, docDate } = input;

  /* Units refused at the door (D-P7) land in the branch's quarantine (0218),
     received like the rest but where nothing can sell them. Each refusal
     says what is wrong and what the supplier is to do about it. */
  for (const [i, l] of input.lines.entries()) {
    if (!l.rejected) continue;
    if (!l.rejected.reason?.trim()) throw new Error(`Line ${i + 1}: say what is wrong with the rejected goods.`);
    if (l.rejected.outcome !== "REPLACE" && l.rejected.outcome !== "CREDIT") {
      throw new Error(`Line ${i + 1}: choose whether the supplier replaces the rejected goods or credits them.`);
    }
  }
  const quarantineId = input.lines.some((l) => l.rejected)
    ? (await tx`select fn_quarantine_location(${locationId}) as q`)[0].q as string
    : null;

  // Which of these items keep lot identity, read once for the document
  // rather than per line.
  const tracking = await batchTracking(tx, input.lines.map((l) => l.itemId)); const receivedAt = input.receivedAt || docDate;

  const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
  const fiscalYear = fyRows[0]?.fy ?? null;
  if (!fiscalYear) throw noFiscalYear(docDate);

  const noRows = await tx`
    select fn_next_document_no(${companyId}, 'GOODS_RECEIPT', ${docDate}::date) as no`;
  const docNo = noRows[0].no;

  /**
   * Matched to a bill that has already arrived: the bill is what these goods
   * cost, so the bill is what they are valued at.
   *
   * A receipt normally carries an estimate — the PO price, or whatever the
   * warehouse was told — and the invoice settles it later, which is the
   * difference Purchase Price Variance exists to hold. When the invoice came
   * first there is nothing to estimate. Valuing the goods at a figure typed
   * on the receipt instead put the gap in the P&L: received 200 at a typed
   * 120 against a bill of 80 credited 8,000 to variance, which reads as a
   * profit on buying something, and carried the stock 8,000 above what was
   * actually owed for it.
   *
   * The invoice price is the starting point, not the whole of the cost —
   * freight and duties belong in inventory too under IAS 2. Those are actual
   * costs with documents behind them and are not this: they are added by
   * landed-cost allocation, not by overtyping a receipt.
   *
   * Quantity stays the receiver's to state. Receiving more than was billed is
   * a real event; the excess is valued at the same price and stays in GR/IR
   * as goods not yet invoiced, which is what it is.
   */
  const billed = new Map<string, number>();
  /* The currency. Goods answering a bill that came first arrive at the
     bill's rate — the payable was already carried at it, and GR/IR has to
     clear to the kyat. Anything else is valued at its own rate on the day it
     arrived. Billed lines take the bill's kyat price below; the rest are
     entered in the receipt's currency and converted. */
  let fx: Fx | null = null;
  let billFx = false;
  if (input.sourceDocumentId) {
    const [maybe] = await tx`
      select doc_type, currency, exchange_rate from document
       where id = ${input.sourceDocumentId} and company_id = ${companyId}`;
    if (maybe?.doc_type === "PURCHASE_INVOICE" && maybe.currency !== "MMK") {
      fx = { currency: maybe.currency as string, rate: Number(maybe.exchange_rate) };
      billFx = true;
    }
    if (maybe?.doc_type === "PURCHASE_INVOICE") {
      // Quantity-weighted where an item is billed on more than one line, so
      // one receipt line takes one cost and it is the cost of those goods.
      const prices = await tx`
        -- What the bill put on stock (stock_cost: by discount policy, with
        -- free units' share). Bills from before 0204 were all GROSS: the goods
        -- at the price bought, the discount credited separately.
        select dl.item_id,
               sum(coalesce(dl.stock_cost, dl.net_amount
                     + coalesce(dl.discount_amount, 0) + coalesce(dl.invoice_discount_amount, 0))
                   -- less discounts agreed before the goods came (discountOffBill)
                   - coalesce((select sum(n.net_amount) from document_line n
                                 join document nd on nd.id = n.document_id
                                where n.source_line_id = dl.id and nd.doc_type = 'DEBIT_NOTE'
                                  and nd.status = 'POSTED'), 0)) as net,
               sum(dl.base_qty) as qty
          from document_line dl
         where dl.document_id = ${input.sourceDocumentId}
         group by dl.item_id
        having sum(dl.base_qty) > 0`;
      for (const r of prices) billed.set(r.item_id, Number(r.net) / Number(r.qty));
    }
  }

  if (!billFx) fx = await resolveFx(tx, companyId, input.currency, input.exchangeRate, docDate);

  // Dated goods with no number on the box take this receipt's own (owner, 2026-12-26).
  const lines = input.lines.map((l) =>
    tracking.get(l.itemId)?.batch && !l.batchNo?.trim() ? { ...l, batchNo: docNo as string } : l).map((l) =>
    billed.has(l.itemId) ? { ...l, unitCost: billed.get(l.itemId)! }
      // Matched to a bill, the form works in kyat (the bill's kyat prices),
      // so only a receipt in its own right converts what was typed.
      : fx && !billFx && l.unitCost != null ? { ...l, unitCost: toBase(l.unitCost, fx) } : l);

  // Goods with no cost would sell at a 100% margin until the bill came. The
  // screen asks for one; this holds for imports and scripts too. Free goods
  // say why (FOC reason); a line priced by its bill takes the bill's cost.
  const unpriced = lines.find((l) => !billed.has(l.itemId) && !(Number(l.unitCost) > 0) && !l.focReasonId);
  if (unpriced) {
    const [it] = await tx`select code from item where id = ${unpriced.itemId}`;
    throw new Error(`${it?.code ?? "A line"} needs a unit cost. If the bill has not come yet, receive at your best estimate `
      + `(the order or quoted price); the bill corrects it when it is posted. Goods that came free need a free-goods (FOC) reason.`);
  }

  const netTotal = round4(lines.reduce((s, l) => s + l.qty * (l.unitCost ?? 0), 0));

  // Units the supplier sent free share what the paid ones cost, exactly as on
  // a bill (allocateFreeUnits). The line keeps its price, so only the paid
  // ones are owed; its stock_cost says what reached the shelf.
  const isFree = (l: (typeof lines)[number]) => !!l.focReasonId && !(Number(l.unitCost) > 0) && !billed.has(l.itemId);
  let shelfCost: number[] | null = null;
  if (lines.some(isFree)) {
    await supplierFoc(tx, companyId, lines.filter(isFree) as never);
    const bases = new Map((await tx`select id, base_uom_id from item where id = any(${[...new Set(lines.map((l) => l.itemId))]})`).map((r) => [r.id as string, r.base_uom_id as string]));
    const costed: Parameters<typeof allocateFreeUnits>[0] = [];
    for (const l of lines) costed.push({ itemId: l.itemId, free: isFree(l), cost: round4(l.qty * (l.unitCost ?? 0)),
      qty: round4(l.qty * (await packFactor(tx, l.itemId, l.uomId, bases.get(l.itemId) ?? "")).factor) });
    const lastCost = await lastUnitCosts(tx, companyId, lines.filter(isFree).map((l) => l.itemId));
    shelfCost = allocateFreeUnits(costed, (itemId) => lastCost.get(itemId) ?? null);
  }

  const [doc] = await tx`
    insert into document
      (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
       partner_id, location_id, currency, exchange_rate, status,
       net_total, tax_total, gross_total, memo, posted_at, reference, source_document_id)
    values
      (${companyId}, 'GOODS_RECEIPT', ${docNo}, ${fiscalYear}, ${docDate}::date,
       ${docDate}::date, ${partnerId}, ${locationId}, ${fx?.currency ?? "MMK"}, ${fx?.rate ?? 1}, 'POSTED',
       ${netTotal}, 0, ${netTotal}, ${input.memo ?? null}, now(), ${input.reference ?? null},
       ${input.sourceDocumentId ?? null})
    returning id`;

  const journal: JournalLine[] = [];
  let lineNo = 0;

  for (const line of lines) {
    lineNo++;
    // Where this line's goods physically land: rejected units in quarantine.
    const at = line.rejected ? quarantineId! : locationId;

    const [item] = await tx`select id, code, name, is_stocked, base_uom_id from item where id = ${line.itemId}`;
    if (!item) throw new Error("Item not found");
    if (!item.is_stocked) throw new Error(`${item.code} (${item.name}) is not stocked and cannot be received`);

    /* A line may be typed in cartons. The price is per carton, the ledger is
       in pieces, and the cost per piece is what FIFO carries — so the money
       is worked out from what was entered and the stock from what that comes
       to. With no pack named the factor is 1 and both are the same number,
       which is every line written before this existed. */
    const pack = await packFactor(tx, line.itemId, line.uomId, item.base_uom_id as string);
    const enteredQty = line.qty;
    const baseQty = round4(enteredQty * pack.factor);
    const unitCost = line.unitCost ?? 0;
    const net = round4(enteredQty * unitCost);
    const value = shelfCost ? shelfCost[lineNo - 1] : net;
    const baseUnitCost = pack.factor === 1 && value === net ? unitCost : round4(value / baseQty);

    const [docLine] = await tx`
      insert into document_line
        (company_id, document_id, line_no, item_id, location_id,
         entered_qty, entered_uom_id, conversion_factor, base_qty, unit_price,
         net_amount, tax_amount, gross_amount, source_line_id, foc_reason_id, stock_cost,
         reject_reason, reject_outcome)
      values
        (${companyId}, ${doc.id}, ${lineNo}, ${line.itemId}, ${at},
         ${enteredQty}, ${pack.uomId}, ${pack.factor}, ${baseQty}, ${unitCost},
         ${net}, 0, ${net}, ${line.sourceLineId ?? null},
         ${unitCost === 0 ? line.focReasonId ?? null : null}, ${value === net ? null : value},
         ${line.rejected?.reason.trim() ?? null}, ${line.rejected?.outcome ?? null})
      returning id`;

    assertBatchGiven(item as never, tracking.get(line.itemId), line);

    const [movement] = await tx`
      insert into stock_movement
        (company_id, item_id, location_id, movement_date, qty,
         unit_cost, total_cost, document_id, document_line_id, batch_no, expiry_date)
      values
        (${companyId}, ${line.itemId}, ${at}, ${docDate}::date,
         ${baseQty}, ${baseUnitCost}, ${value}, ${doc.id}, ${docLine.id},
         ${line.batchNo?.trim() || null}, ${line.expiryDate || null})
      returning id`;

    // Goods already sold before anyone recorded them arriving are covered
    // first, at what this receipt says they really cost. They never sat on
    // the shelf, so no layer is made for them — a lot created and instantly
    // consumed would be a fiction with a date on it. Only the remainder
    // becomes stock.
    // Everything below the line is in base units: what was owed for goods
    // already gone, what reaches the shelf, and the layer it becomes.
    const { covered, variance, byAccount } = await settleNegativeStock(
      tx, companyId, doc.id, line.itemId, at, baseQty, baseUnitCost, movement.id
    );
    const toShelf = round4(baseQty - covered);
    let lotId: string | null = null;
    if (toShelf > 0.0001) {
      lotId = await createFifoLot(
        tx, companyId, line.itemId, at, receivedAt, baseUnitCost, toShelf, movement.id,
        { batchNo: line.batchNo, expiryDate: line.expiryDate });
    }

    /**
     * The units, where this item keeps one identity per unit.
     *
     * Hung off the lot, so a serial is an identity attached to a layer that
     * already knows what it cost — costing is untouched by any of this, which
     * is the point. A unit covering negative stock gets none: it never
     * reached the shelf, and there is no layer for it to belong to. That is
     * a corner worth refusing rather than guessing at.
     */
    if (serialTracked.has(line.itemId)) {
      const given = (line.serials ?? []).map((x) => x.trim()).filter(Boolean);
      if (covered > 0.0001) {
        throw new Error(
          "These goods were sold before they were recorded as arriving, and an "
          + "item identified unit by unit cannot be settled that way — the units "
          + "that left were never named. Record the receipt first."
        );
      }
      const details = new Map((line.unitDetails ?? []).map((d) => [d.serial.trim(), d]));
      // A phone is filed under its 15-digit IMEI, never the IMEISV (it changes with software updates).
      const [{ identity: unitIdentity }] = await tx`select identity from item where id = ${line.itemId}`;
      if (unitIdentity === "IMEI") {
        for (const v of [...given, ...[...details.values()].map((d) => d.imei2?.trim()).filter((x): x is string => Boolean(x))]) {
          const bad = imeiProblem(v);
          if (bad) throw new Error(`Line ${lineNo}: ${bad}`);
        }
      }
      const extra = [...details.values()].flatMap((d) => [d.imei2?.trim(), d.deviceSerial?.trim()])
        .filter((x): x is string => Boolean(x));
      const clash = await tx`
        select coalesce(
                 case when serial_no = any(${[...given, ...extra]}) then serial_no end,
                 case when imei2 = any(${[...given, ...extra]}) then imei2 end,
                 device_serial) as serial_no
          from stock_serial
         where company_id = ${companyId}
           and (serial_no = any(${[...given, ...extra]}) or imei2 = any(${[...given, ...extra]})
                or device_serial = any(${extra}))`;
      let fresh = given;
      if (clash.length > 0) {
        const known = line.reacquire ? await tx`
          select s.id, s.serial_no,
                 exists (select 1 from v_stock_serial_available a where a.serial_id = s.id) as on_shelf
            from stock_serial s
           where s.company_id = ${companyId} and s.serial_no = any(${given})` : [];
        const back = known.filter((k) => !k.on_shelf);
        const stillHere = known.find((k) => k.on_shelf);
        if (stillHere) {
          throw new Error(`${stillHere.serial_no} is in stock already. A phone cannot be on the shelf twice.`);
        }
        // Anything clashing that is not a whole known IMEI coming back (an
        // IMEI 2 or maker's serial of another unit) is still refused.
        if (!line.reacquire || clash.length !== back.length) {
          throw new Error(
            `${(clash as unknown as { serial_no: string }[])[0].serial_no} is already `
            + `recorded. A serial identifies one unit, and that one has arrived before.`
          );
        }
        // The same unit, a new acquisition: onto this receipt's layer, at
        // this receipt's cost, with everything before it kept in its events.
        await tx`update stock_serial set stock_lot_id = ${lotId}, stock_movement_id = ${movement.id},
                   item_id = ${line.itemId}
                  where id = any(${back.map((k) => k.id as string)})`;
        await insertInChunks(tx, "stock_serial_event", back.map((k) => ({
          company_id: companyId, serial_id: k.id, event: "REACQUIRED",
          document_id: doc.id, to_location_id: at, lot_id: lotId,
        })));
        const reused = new Set(back.map((k) => k.serial_no as string));
        fresh = given.filter((sn) => !reused.has(sn));
      }
      // Two statements for the whole line, not two per unit: a box of 200
      // phones was 400 round trips.
      if (fresh.length > 0) {
        const units = await insertInChunks(tx, "stock_serial", fresh.map((sn) => {
          const d = details.get(sn);
          return {
            company_id: companyId, item_id: line.itemId, serial_no: sn,
            stock_lot_id: lotId, stock_movement_id: movement.id,
            imei2: d?.imei2?.trim() || null, device_serial: d?.deviceSerial?.trim() || null,
            supplier_warranty_months: d?.supplierWarrantyMonths ?? null,
            notes: d?.notes?.trim() || null,
          };
        }), true);
        await insertInChunks(tx, "stock_serial_event", units.map((u) => ({
          company_id: companyId, serial_id: u.id, event: "RECEIVED",
          document_id: doc.id, to_location_id: at, lot_id: lotId,
        })));
      }
    }

    const inventory = await tx`
      select fn_resolve_account_for_item(${companyId}, 'INVENTORY', ${line.itemId}) as a`;
    journal.push({ accountId: inventory[0].a, amount: value, locationId: at });

    /**
     * The sale charged a provisional figure; this receipt says what the goods
     * actually cost.
     *
     * Those units are gone — they were delivered before anything was known
     * about their cost — so the difference is not a variance on goods sitting
     * in stock. It is the cost of that sale, arriving late. Booking it to
     * Purchase Price Variance left cost of sales understated by exactly this
     * amount against the revenue it belonged to: fifty units sold for 45,000
     * showed 20,000 of cost when 26,000 had been spent, with the other 6,000
     * in a variance line nothing connected to the sale.
     *
     * And it has to move the stock ledger as well as the account. The
     * inventory account was already adjusted here; sum(stock_movement
     * .total_cost) was not, so the two drifted apart by the variance and
     * v_check_inventory_reconciliation reported a break with zero units on
     * hand. A movement carrying value and no quantity is what 0057 relaxed
     * the quantity constraint for, and this is the same kind of event: goods
     * already here — or in this case already gone — turning out to be worth
     * something different from what was first thought.
     */
    for (const part of byAccount) {
      if (Math.abs(part.amount) > 0.0001) {
        if (part.toLocationId) {
          /**
           * A transfer's shortage, and this cannot be settled correctly yet.
           *
           * The goods are at the destination, and the transfer built a FIFO
           * lot there at the provisional cost. Correcting the inventory
           * account and the stock ledger without revaluing that lot leaves
           * the two disagreeing: the account says the goods cost 700 and the
           * lot still says 400, so selling them charges 400 and the
           * difference never reaches cost of sales at all.
           *
           * Doing it properly means revaluing the destination lot and
           * splitting the difference the way adjustReceiptCost already does —
           * what is still on the shelf, what has been sold, and what has been
           * transferred on again, recursively. Until that is built, this
           * refuses rather than posting something that looks settled and is
           * not. A comment does not protect the books.
           */
          const [ns] = await tx`
            select d.doc_no, l.code as dest
              from negative_stock n
              join document d on d.id = n.document_id
              left join location l on l.id = n.to_location_id
             where n.company_id = ${companyId} and n.item_id = ${line.itemId}
               and n.to_location_id = ${part.toLocationId}
             order by n.created_at limit 1`;
          /**
           * No workaround is offered, because there is not one.
           *
           * Reconciling from Inventory → Negative stock clears the shortage at
           * the source, at the provisional cost, and never touches the lot at
           * the destination — so it would make this refusal stop firing while
           * leaving those goods costed at the old figure for good. Sending
           * somebody down that path would undo the protection rather than
           * work around it.
           */
          throw new Error(
            `${item.code} (${item.name}) was moved short by ${ns?.doc_no ?? "a transfer"}`
            + `${ns?.dest ? ` to ${ns.dest}` : ""}, and these goods cost ${unitCost} rather `
            + `than the figure that transfer used. Correcting the cost of stock `
            + `moved short between warehouses is not supported yet, so this `
            + `receipt is refused rather than posted half-settled.`
          );
        }

        /**
         * An issue. The units are gone, so the difference is the cost of that
         * sale arriving late — and it goes to the account the sale actually
         * charged, not to whatever cost of sales resolves to now. A giveaway
         * charged to its free-of-charge reason is corrected there; an item
         * regrouped since the sale is corrected on the account that carried
         * the original figure, rather than split across two.
         *
         * Falling back to today's cost of sales only where nothing was
         * recorded — shortages written before that was kept.
         */
        /**
         * Where the original charge went. Recorded since 0069; recovered for
         * shortages written before that from the consumption rows of the
         * document that issued them, which have carried the expense account
         * all along.
         *
         * Not defaulted to today's cost of sales. That is the quiet version
         * of the bug this whole change is about: a giveaway or a regrouped
         * item would be corrected on an account it was never charged to, and
         * nothing would say so. Where it cannot be established, the receipt
         * is refused and the shortage is reconciled deliberately instead.
         */
        let account = part.accountId;
        if (!account) {
          /**
           * Recovered only where it can be tied to the line that made it.
           *
           * Asking the document was not enough. One delivery can sell an item
           * on one line and give the same item away on another, charged to
           * different accounts, and a shortage records only the item and the
           * document — not which line it came off. Worse, the evidence is
           * uneven: the sold line leaves a consumption row naming cost of
           * sales, and a giveaway that was entirely short leaves none at all.
           * A query that found exactly one account would find COGS and say it
           * had established the giveaway's, which is precisely the mistake
           * this is meant to prevent.
           *
           * So the document must carry exactly one line for this item. Then
           * the line itself says where its cost went: its free-of-charge
           * reason's account, or the consumption that line actually wrote.
           * Anything less certain is refused.
           */
          const lines = await tx`
            select dl.id, dl.foc_reason_id
              from negative_stock n
              join document_line dl on dl.document_id = n.document_id
                                   and dl.item_id = n.item_id
             where n.company_id = ${companyId} and n.item_id = ${line.itemId}
               and n.location_id = ${at}
               and n.expense_account_id is null
               and n.to_location_id is null`;
          if (lines.length === 1) {
            /**
             * From what the document posted, not from what the mapping says
             * today.
             *
             * A free-of-charge reason points at an account, and that pointer
             * can be changed. Reading it now would answer "where would this
             * go if it happened today", which is a different question from
             * "where did it go" — and on a correction to a two-year-old
             * giveaway those are exactly the two answers that differ.
             *
             * The delivery's own journal holds the fact: it debited the
             * expense account and credited inventory for the same value,
             * covered units and uncovered alike. So the entry is asked for
             * its debits, inventory set aside, and the answer has to be a
             * single account — a document that charged two different ones
             * cannot say which of them this item's shortage belonged to.
             */
            const debits = await tx`
              select distinct jl.account_id
                from negative_stock n
                join document d on d.id = n.document_id
                join journal_line jl on jl.journal_entry_id = d.journal_entry_id
                left join account_determination ad
                       on ad.account_id = jl.account_id
                      and ad.company_id = jl.company_id
                      and ad.role = 'INVENTORY'
               where n.company_id = ${companyId} and n.item_id = ${line.itemId}
                 and n.location_id = ${at}
                 and n.expense_account_id is null
                 and n.to_location_id is null
                 and jl.base_amount > 0
                 and ad.account_id is null
                 and not exists (select 1 from system_account sa where sa.company_id = jl.company_id and sa.account_id = jl.account_id
                                    and sa.role in ('GOODS_TO_CUSTOMERS', 'GOODS_BETWEEN_BRANCHES'))`;
            if (debits.length === 1) account = debits[0].account_id as string;
          }
        }
        if (!account) {
          const [ns] = await tx`
            select d.doc_no from negative_stock n
              join document d on d.id = n.document_id
             where n.company_id = ${companyId} and n.item_id = ${line.itemId}
               and n.location_id = ${at}
             order by n.created_at limit 1`;
          throw new Error(
            `${item.code} (${item.name}) went out short on `
            + `${ns?.doc_no ?? "an earlier document"}, and which account its cost `
            + `was charged to cannot be established — it predates that being `
            + `kept, and what remains does not say plainly enough. Guessing `
            + `would correct it on an account it may never have touched, so `
            + `this receipt is refused.`
          );
        }

        journal.push({ accountId: account, amount: part.amount, locationId: at });
        journal.push({ accountId: inventory[0].a, amount: -part.amount, locationId: at });

        /* Value only, no goods: this settles stock that was sold before
           anyone recorded it arriving, at what the receipt says it really
           cost. It still belongs to the receipt line that paid for it. */
        await tx`
          insert into stock_movement
            (company_id, item_id, location_id, movement_date, qty,
             unit_cost, total_cost, document_id, document_line_id)
          values
            (${companyId}, ${line.itemId}, ${at}, ${docDate}::date,
             0, 0, ${-part.amount}, ${doc.id}, ${docLine.id})`;
      }
    }
  }

  // GR/IR carries what arrived, priced as above. Matched or not, the credit
  // is the value of the goods themselves, so a receipt can never release more
  // of a bill than it actually brought in.
  const grirAmount = netTotal;
  // Held outside the block: what this receipt answers is read again at the
  // end, to carry an order allocation the bill was filled with.
  let src: { id: string; doc_no: string; doc_type: string } | null = null;

  if (input.sourceDocumentId) {
    // Locked, not merely read: the matching below decides how much of this
    // invoice is still unreceived, and two receipts arriving at once must
    // not both settle the same outstanding quantity. Same reasoning as the
    // invoice side, and the same reason the FIFO consumption planner locks
    // the lots it is about to draw from.
    //
    // A receipt continues either the order that asked for the goods or the
    // invoice that billed for them, and nothing else.
    src = await requireSource(tx, {
      id: input.sourceDocumentId,
      companyId,
      partnerId,
      expect: ["PURCHASE_ORDER", "PURCHASE_INVOICE"],
      role: "document this receipt fulfils",
    });
    await assertSourceLines(tx, input.sourceDocumentId, input.lines);
    if (src?.doc_type === "PURCHASE_ORDER") {
      await assertOrderNotClosed(tx, input.sourceDocumentId, src.doc_no as string, "goods");
    }
    if (src?.doc_type === "PURCHASE_INVOICE") {
      // Nothing to apportion any more. The lines were priced from this
      // invoice above, so what the goods are worth and what the invoice was
      // holding for them are the same number by construction, and GR/IR
      // clears by exactly what arrived.
      //
      // This used to draw line by line from the invoice and book the
      // remainder as variance, which was the only way to keep the two sides
      // honest while the receipt was free to name its own price. Half a
      // shipment releasing the whole invoice — the bug that matcher was
      // written for — cannot happen when the credit is the receipt's own
      // value: 50 of 100 units credit 50 units' worth, and the other 50
      // stay in GR/IR because they have not arrived.
      //
      // Received beyond what was billed lands here too, as a credit balance
      // on the invoice: goods held and not yet invoiced, awaiting a bill.
    }
  }

  /**
   * Goods that answer an order the document does not name — the invoice-first
   * case, where source_document_id is already spoken for. Recorded here, with
   * the same checks a link made afterwards goes through, plus one more.
   *
   * The caller says which order line each line answers, and a caller is not
   * to be believed about that. linkFulfilmentIn checks the order is posted,
   * open, for the same partner and the same item — all true of any number of
   * unrelated orders from that supplier for that product. What it cannot know
   * is whether this particular order line has anything to do with the bill
   * these goods are being received against.
   *
   * So it is checked here, where the bill is known: the named order line must
   * be one this bill was actually raised from. Anything else is a claim about
   * a relationship that does not exist, and it is refused rather than
   * recorded — a wrong fulfilment link closes the wrong order, and nothing
   * downstream would ever reveal which.
   */
  const billId = input.sourceDocumentId;
  const explicitLines = lines
    .map((l, i) => ({ orderLineId: l.orderLineId ?? null, i }))
    .filter((l): l is { orderLineId: string; i: number } => !!l.orderLineId);

  if (explicitLines.length > 0) {
    /**
     * An explicit claim is checked against the line it is made on, not
     * against the document it appears in.
     *
     * Asking whether any line of the bill was raised from that order line is
     * too weak by exactly the case that matters: one bill can carry the same
     * item from two different orders, and a caller could receive against the
     * line billed from A while allocating the goods to B. Both order lines
     * pass a bill-wide membership test, and the wrong order closes.
     *
     * So the chain is followed line by line — this receipt line, the bill
     * line it names, the order line that bill line was raised from — and the
     * claim has to match it. Resolved through fn_current_line, because a
     * corrected order supersedes its lines and the bill goes on naming the
     * ones it was raised against.
     */
    if (src?.doc_type === "PURCHASE_INVOICE" && billId) {
      for (const { orderLineId, i } of explicitLines) {
        const billLineId = lines[i].sourceLineId;

        /**
         * Checked where there is something to check it against.
         *
         * A line that names the bill line it answers is making a claim about
         * the bill's own structure, and that claim has to hold: one bill can
         * carry the same item from two orders, and receiving against the line
         * billed from A while allocating to B passes any test that only asks
         * whether B appears somewhere on the bill. The whole chain is
         * followed — receipt line, bill line, the order line that bill line
         * was raised from — through fn_current_line, since a corrected order
         * supersedes its lines while the bill goes on naming the originals.
         *
         * A line that names no bill line is making no such claim, and must
         * not be held to one. Goods can answer an order while clearing a bill
         * that has nothing to do with it — a direct bill, priced separately
         * from the order the goods were ordered on. Demanding the bill be
         * raised from that order refused a flow that has always been
         * supported, which is how this was first written and what the
         * fulfilment suite caught.
         */
        if (!billLineId) continue;

        const [ok] = await tx`
          select 1 as yes
            from document_line il
           where il.id = ${billLineId}
             and il.document_id = ${billId}
             and il.source_line_id is not null
             and fn_current_line(il.source_line_id)
                 = fn_current_line(${orderLineId as string})`;
        if (!ok) {
          throw new Error(
            `Line ${i + 1}: that line of ${src.doc_no} was not raised from the `
            + `order line these goods are being allocated to, so they cannot be `
            + `said to answer it.`
          );
        }
      }
    }

    /**
     * And the two ways of recording fulfilment must not both count the same
     * goods.
     *
     * v_order_outstanding adds them: a receipt line whose own source_line_id
     * names an order line is counted there, and a fulfilment_link row for
     * that line is counted again. One receipt for twenty then reads as forty
     * received — measured, not feared: 20 arrived and the order said 40.
     *
     * The named route needs nothing from the caller, so where it already
     * applies an explicit claim is not extra information, it is a second
     * copy of the same one. Refused rather than silently dropped: a caller
     * that thought it was allocating somewhere else should hear so.
     */
    if (src?.doc_type === "PURCHASE_ORDER") {
      throw new Error(
        `These goods already name ${src.doc_no} as the order they answer, so they `
        + `cannot also be allocated to an order line by hand — the same quantity `
        + `would be counted twice.`
      );
    }
    for (const { i } of explicitLines) {
      const namedLineId = lines[i].sourceLineId;
      if (!namedLineId) continue;
      const [alsoNamed] = await tx`
        select 1 as yes
          from document_line ol
          join document o on o.id = ol.document_id
         where ol.id = ${namedLineId} and o.doc_type = 'PURCHASE_ORDER'`;
      if (alsoNamed) {
        throw new Error(
          `Line ${i + 1}: these goods already name an order line as their source, `
          + `so allocating them to one by hand would count the same quantity twice.`
        );
      }
    }
  }

  await linkNamedOrderLines(tx, companyId, doc.id as string, lines);

  const grir = await tx`select fn_system_account(${companyId}, 'GRIR_CLEARING') as a`;
  journal.push({ accountId: grir[0].a, amount: -grirAmount, partnerId });

  // Goods that arrived free are worth nothing: no entry to write (0170 permits it).
  const entryId = worthSomething(journal) ? await writeJournal(
    tx, companyId, docDate, "GOODS_RECEIPT", doc.id, `${docNo} goods receipt`, journal, locationId
  ) : null;
  if (entryId) await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;

  /**
   * The order behind the bill this receipt answers.
   *
   * A bill filled from an open order names that order's lines. Receiving
   * against such a bill clears GR/IR correctly and left the order at nothing
   * received — so it sat there looking unfulfilled, going overdue, with the
   * goods already on the shelf. That is the complaint this whole family of
   * warnings started from, and nothing but a human remembering to press
   * "Link existing receipt" closed it.
   *
   * The goods have arrived and the order they were ordered on is answered,
   * so it is recorded, through the same link and the same checks somebody
   * would otherwise make by hand — partner, item, what the order still
   * expects, and what this receipt line has left to give. Capped at the
   * outstanding quantity, so receiving in halves fulfils in halves and a
   * receipt for more than was ordered links only what was.
   */
  if (src?.doc_type === "PURCHASE_INVOICE") {
    /**
     * Receipt lines the caller allocated by hand are left alone here.
     *
     * Keyed by receipt line, not by order line. Excluding every line that
     * mentions a given order line is too broad by one case that is perfectly
     * ordinary: two receipt lines answering the same order line, one claimed
     * explicitly and one left to the bill's own trail. Excluding by order
     * line silenced the second as well — stock went up by twenty while the
     * order was credited with ten, and nothing said so.
     *
     * Read back from what was actually written a moment ago rather than
     * recomputed from the input, so the two cannot disagree.
     */
    const alreadyAllocated = await tx`
      select distinct fl.fulfilment_line_id
        from fulfilment_link fl
        join document_line dl on dl.id = fl.fulfilment_line_id
       where dl.document_id = ${doc.id}`;
    const claimed = alreadyAllocated.map((r: any) => r.fulfilment_line_id as string);

    const carried = await tx`
      select rl.id as fulfilment_line_id, rl.base_qty::float as qty,
             cur.id as order_line_id, cur.item_id, live.id as order_id
        from document_line rl
        join document_line il on il.id = rl.source_line_id
        join document_line ol on ol.id = il.source_line_id
        join document o on o.id = ol.document_id
        -- The version standing now, not the one the bill was raised against.
        -- Correcting an order posts a new version and cancels the old, and a
        -- bill keeps naming the lines it was raised from — looking only for a
        -- POSTED order found nothing after any correction, and the goods
        -- quietly stopped fulfilling anything.
        join document live on live.id = fn_current_document(o.id)
        -- The same line, resolved the way assertOrderTerms resolves it:
        -- itself where the order still stands, else the line that took its
        -- position, else the item where it is on one line only. An item on
        -- two lines at two prices is ordinary, and allocating to the wrong
        -- one would fulfil the wrong half of the order.
        join lateral (
              select dl.id, dl.item_id,
                     case when dl.id = fn_current_line(ol.id) then 0
                          when dl.id = ol.id then 1
                          when dl.line_no = ol.line_no and dl.item_id = ol.item_id then 2
                          else 3
                     end as rank
                from document_line dl
               where dl.document_id = live.id
                 and (
                   dl.id = fn_current_line(ol.id)
                   or dl.id = ol.id
                   or (dl.line_no = ol.line_no and dl.item_id = ol.item_id)
                   or (dl.item_id = ol.item_id
                       and 1 = (select count(*) from document_line x
                                 where x.document_id = live.id and x.item_id = ol.item_id))
                 )
               order by rank, dl.line_no
               limit 1
        ) cur on true
       where rl.document_id = ${doc.id}
         and o.doc_type = 'PURCHASE_ORDER'
         and live.status = 'POSTED'
         ${claimed.length > 0
           ? tx`and rl.id <> all(${claimed}::uuid[])`
           : tx``}
       order by rl.line_no`;

    const rows = carried as unknown as {
      fulfilment_line_id: string; qty: number;
      order_line_id: string; item_id: string; order_id: string;
    }[];

    /**
     * A closed order is not receiving goods by this door either.
     *
     * The guard above catches a receipt that names the order. This one
     * arrives naming the bill, and the allocation below would have answered
     * a commitment somebody had already given up — silently, because nothing
     * on this screen mentions the order at all. The refusal is the whole
     * transaction: no receipt, no stock, no journal, no partial allocation to
     * whichever orders happened to be open. A bill can cover several orders,
     * and posting the open half while refusing the closed one would leave
     * goods on the shelf that no document fully accounts for.
     *
     * Locked before it is read, and the lock is held for the rest of this
     * transaction: a closure committing while this receipt is mid-flight
     * either lands wholly before it — and is seen here — or waits behind it.
     */
    const seen = new Set<string>();
    for (const c of rows) {
      if (seen.has(c.order_id)) continue;
      seen.add(c.order_id);
      const [ord] = await tx`
        select id, doc_no from document where id = ${c.order_id} for update`;
      const [shut] = await tx`
        select oc.is_open, oc.reason from order_closure oc
         where fn_current_document(oc.document_id) = fn_current_document(${c.order_id})
         order by oc.closed_at desc limit 1`;
      if (shut && !shut.is_open) {
        throw new Error(
          `${ord?.doc_no ?? "That order"} was closed — "${shut.reason}" — and these `
          + `goods would answer it. Reopen ${ord?.doc_no ?? "it"} before receiving `
          + `against this bill.`
        );
      }
    }

    const links: { fulfilmentLineId: string; orderLineId: string; qty: number }[] = [];
    for (const c of rows) {
      const [owed] = await tx`
        select coalesce(sum(outstanding), 0)::float as v from v_order_outstanding
         where order_id = ${c.order_id} and item_id = ${c.item_id}`;
      const qty = round4(Math.min(Number(c.qty), Number((owed as { v: number }).v)));
      if (qty > 0.0001) {
        links.push({ fulfilmentLineId: c.fulfilment_line_id,
                     orderLineId: c.order_line_id, qty });
      }
    }

    if (links.length > 0) {
      await linkFulfilmentIn(tx, {
        companyId, lines: links, source: "POSTING",
        reason: `Received against ${src.doc_no}, which was billed from the order`,
      });
    }
  }

  return { id: doc.id as string, docNo: docNo as string };
}

/**
 * Order lines a fulfilment names on the way in.
 *
 * The document's own lines have just been written, so each input line is
 * matched back to the row it created — by item and quantity, in order, which
 * is how they were inserted. Everything else is the same validation a manual
 * link goes through, because a link made at posting time is no more
 * trustworthy than one made afterwards.
 */
async function linkNamedOrderLines(
  tx: TransactionSql,
  companyId: string,
  documentId: string,
  lines: ReadonlyArray<{ itemId: string; qty: number; orderLineId?: string | null }>
): Promise<void> {
  const named = lines
    .map((l, i) => ({ ...l, i }))
    .filter((l) => l.orderLineId);
  if (named.length === 0) return;

  const rows = await tx`
    select id, line_no, item_id, base_qty from document_line
     where document_id = ${documentId} order by line_no`;

  const allocations = named.map((l) => {
    const row = rows[l.i];
    if (!row || row.item_id !== l.itemId) {
      throw new Error(`Line ${l.i + 1}: could not tell which line fulfils that order`);
    }
    return { fulfilmentLineId: row.id as string, orderLineId: l.orderLineId as string, qty: l.qty };
  });

  await linkFulfilmentIn(tx, { companyId, lines: allocations, source: "POSTING" });
}

/**
 * These goods answered that order.
 *
 * The relationship a receipt cannot always carry on its own. A receipt raised
 * with no order chosen, or matched to the invoice that billed for it, leaves
 * the order at nothing received — the goods are on the shelf and the order
 * turns overdue behind them. Nothing can be inferred afterwards from the item
 * alone: two orders for the same product, and a guess closes the wrong one.
 * So someone says which, and this records that they said it.
 *
 * Every allocation is checked, not trusted:
 *
 *   - both documents belong to this company and the same partner
 *   - the fulfilment is POSTED, and is a receipt against a purchase order or
 *     a delivery against a sales order — never the two crossed
 *   - the lines are for the same item
 *   - the order line has that much still outstanding
 *   - the receipt line has that much not already allocated elsewhere
 *
 * The last two are why this locks the order first: two people linking the
 * same receipt to the same order at once would otherwise both read "10 still
 * outstanding" and both allocate it.
 */
export async function linkFulfilmentToOrder(input: {
  companyId: string;
  /** Allocations: which receipt/delivery line answers which order line, and how much. */
  lines: { fulfilmentLineId: string; orderLineId: string; qty: number }[];
  reason?: string | null;
  linkedBy?: string | null;
  source?: "POSTING" | "MANUAL";
}) {
  if (input.lines.length === 0) throw new Error("Nothing to link");
  return sql.begin(async (tx) => linkFulfilmentIn(tx, input));
}

async function linkFulfilmentIn(
  tx: TransactionSql,
  input: {
    companyId: string;
    lines: { fulfilmentLineId: string; orderLineId: string; qty: number }[];
    reason?: string | null;
    linkedBy?: string | null;
    source?: "POSTING" | "MANUAL";
  }
) {
  const { companyId } = input;
  const written: { fulfilmentLineId: string; orderLineId: string; qty: number }[] = [];

  /* The receipt and delivery lines being given away, locked before anything
     is read and in one fixed order. The order is locked per line below, but
     two people linking the same receipt line to two different orders lock
     two different orders — each would read the line as still free and both
     would take it. Sorted, so two links over the same lines queue rather
     than deadlock. */
  await tx`
    select id from document_line
     where id = any(${[...new Set(input.lines.map((l) => l.fulfilmentLineId))].sort()}::uuid[])
     order by id
       for update`;

  for (const [i, l] of input.lines.entries()) {
    if (!(l.qty > 0)) throw new Error(`Line ${i + 1}: quantity must be more than nothing`);

    // Locked before it is read, so two people cannot allocate the same
    // outstanding quantity at the same moment.
    const [order] = await tx`
      select ol.id, ol.item_id, ol.base_qty as ordered,
             o.id as document_id, o.doc_no, o.doc_type, o.partner_id, o.status
        from document_line ol
        join document o on o.id = ol.document_id
       where ol.id = ${l.orderLineId} and o.company_id = ${companyId}
       for update of o`;
    if (!order) throw new Error(`Line ${i + 1}: that order line does not exist`);
    if (order.status !== "POSTED") {
      throw new Error(`Line ${i + 1}: ${order.doc_no} is ${order.status} and cannot be fulfilled`);
    }
    // Linking is the other way goods reach an order, and a closed order is
    // no more expecting them by this route than by the other.
    await assertOrderNotClosed(
      tx, order.document_id as string, order.doc_no as string,
      order.doc_type === "SALES_ORDER" ? "delivery" : "goods");

    const [got] = await tx`
      select dl.id, dl.item_id, dl.base_qty as qty,
             d.doc_no, d.doc_type, d.partner_id, d.status,
             (select x.document_id from document_line x where x.id = dl.source_line_id) as source_doc
        from document_line dl
        join document d on d.id = dl.document_id
       where dl.id = ${l.fulfilmentLineId} and d.company_id = ${companyId}`;
    if (!got) throw new Error(`Line ${i + 1}: that receipt line does not exist`);
    if (got.status !== "POSTED") {
      throw new Error(`Line ${i + 1}: ${got.doc_no} is ${got.status} and cannot fulfil anything`);
    }

    const pairs: Record<string, string> = {
      PURCHASE_ORDER: "GOODS_RECEIPT",
      SALES_ORDER: "DELIVERY",
    };
    if (pairs[order.doc_type as string] !== got.doc_type) {
      throw new Error(
        `Line ${i + 1}: ${got.doc_no} is a ${readable(got.doc_type)} and cannot fulfil ` +
        `${order.doc_no}, which is a ${readable(order.doc_type)}`
      );
    }
    if (order.partner_id !== got.partner_id) {
      throw new Error(`Line ${i + 1}: ${got.doc_no} and ${order.doc_no} are for different partners`);
    }
    if (order.item_id !== got.item_id) {
      throw new Error(`Line ${i + 1}: those two lines are for different items`);
    }
    // Made from this very order: it already counts toward it, and linking
    // it again would count the same goods twice.
    if (input.source !== "POSTING" && got.source_doc === order.document_id) {
      throw new Error(`Line ${i + 1}: ${got.doc_no} was received against ${order.doc_no} already`);
    }

    // What the order still expects, counting what already answers it either
    // way — the same reckoning every screen uses.
    const [outstanding] = await tx`
      select coalesce(sum(v.outstanding), 0) as v
        from v_order_outstanding v
       where v.order_id = ${order.document_id} and v.item_id = ${order.item_id}`;
    if (Number(outstanding.v) + 0.0001 < l.qty) {
      throw new Error(
        `Line ${i + 1}: ${order.doc_no} has ${Number(outstanding.v)} of that item still ` +
        `outstanding, not ${l.qty}`
      );
    }

    // And what this receipt line has left to give. Allocating the same units
    // to two orders is how one shipment closes two.
    //
    // Given away twice over, not once: by links already made, and — where the
    // line was raised from a different order and no link speaks for that —
    // the whole line, to that order. v_order_outstanding counts that line in
    // full against its own order; leaving it out here offered a delivery
    // raised from one order as entirely free to close another, and the same
    // six units closed ten. Its own order is left out: posting a receipt
    // from an order writes that very link.
    const [used] = await tx`
      select coalesce((select sum(fl.qty) from fulfilment_link fl
                        where fl.fulfilment_line_id = dl.id), 0)
           + case when src.doc_type in ('PURCHASE_ORDER', 'SALES_ORDER')
                   and fn_current_document(src.id) <> fn_current_document(${order.document_id})
                   and not exists (select 1 from fulfilment_link fl2
                                    where fl2.fulfilment_line_id = dl.id
                                      and fl2.order_line_id is not distinct from dl.source_line_id)
                  -- No more than that order line asked for: received 10 on
                  -- an order for 6, the order takes 6 and 4 are free.
                  then least(dl.base_qty, coalesce(ol.base_qty, dl.base_qty)) else 0 end as v
        from document_line dl
        join document d on d.id = dl.document_id
        left join document_line ol on ol.id = dl.source_line_id
        left join document src on src.id = coalesce(ol.document_id, d.source_document_id)
       where dl.id = ${l.fulfilmentLineId}`;
    const spare = round4(Number(got.qty) - Number(used.v));
    if (spare + 0.0001 < l.qty) {
      throw new Error(
        `Line ${i + 1}: ${got.doc_no} has ${spare} of that item not already allocated ` +
        `to an order, not ${l.qty}`
      );
    }

    await tx`
      insert into fulfilment_link
        (company_id, fulfilment_line_id, order_line_id, qty, reason, linked_by, source)
      values
        (${companyId}, ${l.fulfilmentLineId}, ${l.orderLineId}, ${l.qty},
         ${input.reason ?? null}, ${input.linkedBy ?? null}, ${input.source ?? "MANUAL"})`;

    written.push({ fulfilmentLineId: l.fulfilmentLineId, orderLineId: l.orderLineId, qty: l.qty });
  }

  return { linked: written };
}

/**
 * The rest is not coming.
 *
 * A different statement from linking, and kept separate on purpose. Linking
 * says the goods arrived and answer this order; closing says whatever is left
 * will never arrive. Closing an order whose goods did arrive would silence
 * the overdue warning and leave the received quantity wrong — a report that
 * looks tidy and is false.
 */
/**
 * What the screen was showing when somebody pressed the button.
 *
 * The panel reads the order when the page renders; the closure reads it again
 * inside its own transaction, and a receipt can land between the two. Without
 * comparing them the confirmation could promise "close 60 remaining" while
 * the record says 20 was given up and 80 had arrived — no ledger entry wrong,
 * and the audit trail describing something nobody agreed to.
 *
 * So the decision carries the figures it was made on, and they have to still
 * be true. Refused rather than reconciled: what changed might be exactly why
 * somebody would not close it at all.
 */
function assertStillTrue(
  saw: { fulfilled: number; outstanding: number } | null | undefined,
  now: { fulfilled: number; outstanding: number },
  docNo: string
): void {
  if (!saw) return;
  const same = Math.abs(saw.fulfilled - now.fulfilled) < 0.0001
    && Math.abs(saw.outstanding - now.outstanding) < 0.0001;
  if (same) return;
  throw new Error(
    `${docNo} has changed since that was shown to you: it now stands at ` +
    `${now.fulfilled} fulfilled and ${now.outstanding} remaining, not ` +
    `${saw.fulfilled} and ${saw.outstanding}. Look at it again before deciding.`
  );
}

export async function closeOrderRemaining(input: {
  companyId: string;
  documentId: string;
  reason: string;
  closedBy?: string | null;
  /** What the screen showed when this was decided, if it came from one. */
  saw?: { fulfilled: number; outstanding: number } | null;
}, outer?: TransactionSql) {
  if (!input.reason?.trim()) throw new Error("Say why the rest is not expected");
  // Takes a caller's transaction like every other posting function here.
  // Without it a caller that passed one had it silently ignored, and the work
  // committed on its own connection the moment it finished — which made a
  // concurrency test that held a transaction open around this call prove
  // nothing at all: there was no transaction around it to hold.
  return inTransaction(outer, async (tx) => {
    const [order] = await tx`
      select id, doc_no, doc_type, status from document
       where id = ${input.documentId} and company_id = ${input.companyId}
       for update`;
    if (!order) throw new Error("That order does not exist");
    if (!["PURCHASE_ORDER", "SALES_ORDER"].includes(order.doc_type as string)) {
      throw new Error(`${order.doc_no} is not an order`);
    }
    if (order.status !== "POSTED") {
      throw new Error(`${order.doc_no} is ${order.status}`);
    }

    /**
     * Already closed, and nothing to close.
     *
     * The screen hides the action in both cases, which is not the same as it
     * being impossible: a script, an import or a replayed submission reaches
     * this function directly, and without these a second closure appends a
     * row recording that nothing was given up — an audit trail saying an
     * order was called off twice, the second time for zero. The optional
     * preview snapshot catches it only when there is a screen behind the
     * call, which is exactly the case that did not need catching.
     */
    const [standing] = await tx`
      select oc.is_open from order_closure oc
       where fn_current_document(oc.document_id) = fn_current_document(${input.documentId})
       order by oc.closed_at desc limit 1`;
    if (standing && !standing.is_open) {
      throw new Error(`${order.doc_no} is already closed`);
    }

    /**
     * What had arrived, and what was being given up, at this moment.
     *
     * Recorded rather than derived later, because the difference between
     * cancelling an order and closing its remainder is a fact about now and
     * nothing else preserves it. Fulfilment keeps moving afterwards — a
     * receipt is returned, a delivery reversed, the order itself corrected —
     * so an order cancelled today with nothing received would read as a
     * remainder closure the moment anything was linked to it, rewriting its
     * own history. Read inside the same transaction that holds the order
     * row, so the figure written is the one the confirmation showed.
     */
    const [snap] = await tx`
      select coalesce(sum(fulfilled), 0)::float  as fulfilled,
             coalesce(sum(outstanding), 0)::float as outstanding
        from v_order_outstanding
       where company_id = ${input.companyId} and order_id = ${input.documentId}`;

    if (Number(snap?.outstanding ?? 0) <= 0.0001) {
      throw new Error(
        `${order.doc_no} has nothing outstanding, so there is nothing to close. ` +
        `Everything it asked for has already arrived.`
      );
    }

    assertStillTrue(input.saw, {
      fulfilled: Number(snap?.fulfilled ?? 0),
      outstanding: Number(snap?.outstanding ?? 0),
    }, order.doc_no as string);

    await tx`
      insert into order_closure
        (company_id, document_id, reason, closed_by, is_open,
         fulfilled_at_closure, outstanding_at_closure)
      values (${input.companyId}, ${input.documentId}, ${input.reason.trim()},
              ${input.closedBy ?? null}, false,
              ${Number(snap?.fulfilled ?? 0)}, ${Number(snap?.outstanding ?? 0)})`;
    return {
      docNo: order.doc_no as string,
      fulfilled: Number(snap?.fulfilled ?? 0),
      outstanding: Number(snap?.outstanding ?? 0),
    };
  });
}

/**
 * Undo a closure: the goods are expected after all.
 *
 * Checked against the order as it stands now, not as it stood when it was
 * closed. Things move while an order is shut: goods can be linked to it, it
 * can be corrected, its own version can be superseded. Reopening it blind
 * appends a row that says the rest is owed again without anyone having
 * established that any of it still is — and an order reopened for nothing
 * reads as outstanding on every report that counts open commitments.
 */
export async function reopenOrder(input: {
  companyId: string; documentId: string; reason: string; closedBy?: string | null;
  /** What the screen showed when this was decided, if it came from one. */
  saw?: { fulfilled: number; outstanding: number } | null;
}, outer?: TransactionSql) {
  if (!input.reason?.trim()) throw new Error("Say why it is expected again");
  return inTransaction(outer, async (tx) => {
    const [order] = await tx`
      select id, doc_no, doc_type, status from document
       where id = ${input.documentId} and company_id = ${input.companyId} for update`;
    if (!order) throw new Error("That order does not exist");
    if (!["PURCHASE_ORDER", "SALES_ORDER"].includes(order.doc_type as string)) {
      throw new Error(`${order.doc_no} is not an order`);
    }
    if (order.status !== "POSTED") {
      throw new Error(`${order.doc_no} is ${order.status}`);
    }

    // Only a closed order can be reopened. Without this, clicking twice
    // appends a second is_open row that changes nothing and leaves a history
    // implying the order was closed again in between.
    const [latest] = await tx`
      select oc.is_open from order_closure oc
       where fn_current_document(oc.document_id) = fn_current_document(${input.documentId})
       order by oc.closed_at desc limit 1`;
    if (!latest || latest.is_open) {
      throw new Error(`${order.doc_no} is not closed, so there is nothing to reopen`);
    }

    // What would actually be owed again. The view reports 0 for a closed
    // order by definition, so this asks the underlying question instead:
    // ordered less what has since been received or delivered.
    const [state] = await tx`
      select coalesce(sum(ordered), 0)::float    as ordered,
             coalesce(sum(fulfilled), 0)::float  as fulfilled
        from v_order_outstanding
       where company_id = ${input.companyId} and order_id = ${input.documentId}`;
    const wouldOwe = round4(Math.max(
      Number(state?.ordered ?? 0) - Number(state?.fulfilled ?? 0), 0));
    if (wouldOwe <= 0.0001) {
      throw new Error(
        `${order.doc_no} has been fulfilled in full since it was closed, so there `
        + `is nothing left to expect. Reopening it would show a commitment that `
        + `no longer exists.`
      );
    }

    // The reopen panel shows what would be owed again, so that is what it
    // is compared against — not the order's outstanding, which reads 0 for
    // as long as it stays closed.
    assertStillTrue(input.saw, {
      fulfilled: Number(state?.fulfilled ?? 0), outstanding: wouldOwe,
    }, order.doc_no as string);

    await tx`
      insert into order_closure (company_id, document_id, reason, closed_by, is_open)
      values (${input.companyId}, ${input.documentId}, ${input.reason.trim()},
              ${input.closedBy ?? null}, true)`;
    return { docNo: order.doc_no as string, outstanding: wouldOwe };
  });
}

export async function postGoodsReceipt(input: FulfillmentInput, tx?: TransactionSql) {
  return inTransaction(tx, (t) => _postGoodsReceipt(t, input));
}

/**
 * Purchase invoice: the supplier is owed. Stock does not move here.
 *
 * Matched to a receipt: Dr GR/IR Clearing for what the receipt valued the
 * goods at, plus/minus a price variance for whatever the bill disagrees
 * with that by, Cr Accounts Payable for the full bill.
 *
 * Not matched to any receipt (the bill arrived first): Dr GR/IR Clearing for
 * the full amount, which then sits there — same as an unmatched receipt —
 * until a receipt eventually clears it.
 */
/**
 * A supplier's free goods (FOC): the line names a PURCHASE reason, and it is
 * received and billed at zero — no price, no discount, so the stock arrives
 * at zero cost and the supplier is owed nothing for it. A giveaway reason
 * (one for sales) is refused: goods received free are not goods given away.
 */
/** Whether a posting moves any money at all — a receipt or bill of free goods moves none. */
const worthSomething = (journal: JournalLine[]) => journal.some((l) => Math.abs(l.amount) > 0.00005);

/** A giveaway names why goods left; a supplier FOC reason is for goods that arrived free. */
const SALE_FOC_ONLY = "A free line on a sale needs a giveaway reason; the supplier FOC reason is for goods received free.";

/**
 * Where the cost of goods given free goes (decision 2026-11-16).
 *
 * Given with a sale — the free case with the phone — it is part of what that
 * sale cost, so cost of sales: margin reads true and nothing sits in
 * promotion that was really the price of selling. A standalone giveaway,
 * goods that leave with no sale at all, goes to its reason's own account
 * (promotion, sample, office use, damage) so it shows as what it was. The
 * reason is still checked and stored either way, for the FOC reports.
 */
/** An invoice whose every line is free, with no order behind them, sells nothing: it only bills the transport, and the goods are a giveaway. */
const sellsNothing = (lines: { focReasonId?: string | null; sourceLineId?: string | null }[]) => lines.every((l) => l.focReasonId && !l.sourceLineId);
async function invoiceSellsNothing(tx: TransactionSql, id: string): Promise<boolean> {
  const [r] = await tx`
    select exists (select 1 from document where id = ${id} and doc_type = 'SALES_INVOICE')
       and not exists (select 1 from document_line where document_id = ${id} and (foc_reason_id is null or source_line_id is not null)) as gift`;
  return r.gift as boolean;
}

async function focExpenseAccount(
  tx: TransactionSql, companyId: string, itemId: string, focReasonId: string, withSale: boolean,
): Promise<string> {
  const [foc] = await tx`select account_id from foc_reason where id = ${focReasonId} and company_id = ${companyId} and applies_to <> 'PURCHASE'`;
  if (!foc) throw new Error(SALE_FOC_ONLY);
  if (!withSale) return foc.account_id as string;
  const [c] = await tx`select fn_resolve_account_for_item(${companyId}, 'COGS', ${itemId}) as a`;
  return c.a as string;
}

async function supplierFoc<L extends InvoiceLine>(tx: TransactionSql, companyId: string, lines: L[]): Promise<L[]> {
  const ids = [...new Set(lines.map((l) => l.focReasonId).filter((x): x is string => Boolean(x)))];
  if (ids.length === 0) return lines;
  const ok = await tx`select id from foc_reason where company_id = ${companyId} and id = any(${ids}) and applies_to = 'PURCHASE'`;
  if (ok.length !== ids.length) throw new Error("A free line on a bill needs a supplier FOC reason, not a giveaway reason.");
  return lines.map((l) => (l.focReasonId ? { ...l, unitPrice: 0, discountPct: 0, discountAmount: null } : l));
}

async function _postPurchaseInvoice(
  tx: TransactionSql,
  input: InvoiceInput & { goodsReceiptId?: string | null; cashOut?: number; cashAccountId?: string | null }
) {
  if (input.lines.length === 0) throw new Error("An invoice needs at least one line");
  assertLines(input.lines);
  input = { ...input, lines: await supplierFoc(tx, input.companyId, input.lines) };

  /* The currency. A bill for goods already received is in the receipt's
     currency at the receipt's rate: the stock was valued, and the payable
     accrued, on the day the goods arrived, and billing them later must not
     revalue either. A rate that moves after that is settled when the bill is
     paid, as FX gain or loss. A bill with no receipt behind it uses its own. */
  const receiptIds = new Set<string>(input.goodsReceiptId ? [input.goodsReceiptId] : []);
  const namedLines = input.lines.map((l) => l.sourceLineId).filter((x): x is string => Boolean(x));
  if (namedLines.length) {
    for (const r of await tx`
      select distinct document_id from document_line where id = any(${namedLines})`) receiptIds.add(r.document_id);
  }
  const behind = receiptIds.size ? await tx`
    select distinct currency, exchange_rate from document
     where id = any(${[...receiptIds]}) and doc_type = 'GOODS_RECEIPT'` : [];
  let fx: Fx | null;
  if (behind.some((r: any) => r.currency !== "MMK")) {
    if (behind.length > 1) {
      throw new Error("These receipts were valued at different exchange rates. Bill each one on its own.");
    }
    fx = { currency: behind[0].currency as string, rate: Number(behind[0].exchange_rate) };
    if (input.currency && input.currency.toUpperCase() !== fx.currency) {
      throw new Error(`The goods were received in ${fx.currency}, so they are billed in ${fx.currency}.`);
    }
  } else {
    fx = await resolveFx(tx, input.companyId, input.currency, input.exchangeRate, input.docDate);
    if (fx && behind.length) {
      throw new Error(`The goods were received in kyat, so the bill for them is in kyat too.`);
    }
  }
  if (fx) {
    // Prices and cash arrive in the bill's currency; everything below is kyat.
    input = {
      ...input,
      lines: input.lines.map((l) => ({
        ...l,
        unitPrice: toBase(l.unitPrice, fx),
        discountAmount: l.discountAmount == null ? l.discountAmount : toBase(l.discountAmount, fx),
      })),
      cashOut: input.cashOut ? toBase(input.cashOut, fx) : input.cashOut,
      billDiscountAmount: input.billDiscountAmount ? toBase(input.billDiscountAmount, fx) : input.billDiscountAmount,
    };
  }

  let cashOut = round4(input.cashOut ?? 0);
  if (cashOut > 0 && !input.cashAccountId) {
    throw new Error("Choose which cash or bank account the money came from");
  }

  const { companyId, partnerId, locationId, docDate, dueDate } = input;

  const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
  const fiscalYear = fyRows[0]?.fy ?? null;
  if (!fiscalYear) throw noFiscalYear(docDate);

  // Paid on the spot: the payment is numbered after this bill's journal entry.
  await claimNumberSeries(tx, companyId, docDate,
    ["PURCHASE_INVOICE", ...(cashOut > 0 ? ["SUPPLIER_PAYMENT"] : [])]);

  const { docNo, version } = await documentNumberFor(
    tx, companyId, "PURCHASE_INVOICE", docDate, input.amendOf);

  // Each line rounded to what the currency can express, and the total summed
  // from those — not the exact arithmetic rounded afterwards, which would
  // leave the document total and its own lines disagreeing by a fraction.
  const scale = await currencyScale(tx, companyId);

  // Where these lines were filled from an order, the order's terms hold. An
  // amendment is exempt for the same reason the sales side's price guard is:
  // it is the sanctioned way to change what was agreed, it carries its own
  // reason and version, and correcting an order reposts the invoices raised
  // through it — checking those against the order they are being brought into
  // line with would refuse the correction itself.
  if (!input.amendOf) {
    await assertOrderTerms(tx, companyId, input.lines);
  }

  // Input tax is split off the line the same way the sales side splits
  // output tax, and for the same reason: the header and the lines must be
  // one piece of arithmetic. The cost that reaches inventory is the net —
  // tax the company gets back is not part of what the goods cost, and
  // capitalising it would overstate stock and understate the tax asset.
  const { byId: taxRates, none: noTax } = await loadTaxRates(tx, companyId, docDate);
  const includesTax = input.priceIncludesTax ?? false;

  /* The supplier's discount, line first and bill after (pricePurchaseLines,
     the same arithmetic the bill form previews). Tax is on what is owed.

     NET (the default, IAS 2.11): the discount lowers what the goods cost, so
     GR/IR, stock and expense all move at the discounted net and the discount
     reaches profit as each phone is sold. GROSS: the goods keep the price
     before the discount, and the discount is credited to Purchase Discounts
     here, once. Bills posted under one method keep it; the policy decides
     only what is posted now (0204). */
  const priced = pricePurchaseLines(
    input.lines.map((l) => ({ qty: l.qty, unitPrice: l.unitPrice, discountPct: l.discountPct, discountAmount: l.discountAmount })),
    { pct: input.billDiscountPct ?? null, amount: input.billDiscountAmount ?? null }, scale);
  const [policyRow] = await tx`select purchase_discount_policy as p from company where id = ${companyId}`;
  const grossMethod = policyRow?.p === "GROSS";

  const splits = input.lines.map((l, i) => {
    const rate = l.taxCodeId ? taxRates.get(l.taxCodeId) : noTax;
    if (l.taxCodeId && !rate) throw new Error(taxNotEffective(docDate));
    const chosen = rate ?? noTax;
    const p = priced.lines[i];
    const split = chosen
      ? splitTax(p.net, chosen.rate, includesTax, scale)
      : { net: p.net, tax: 0 };
    // What the goods were bought at, before the discount and without tax.
    const grossEx = chosen && includesTax ? splitTax(p.gross, chosen.rate, true, scale).net : p.gross;
    const discount = roundMoney(grossEx - split.net, scale);
    // Stored without tax, so net_amount plus the two discounts is grossEx.
    const itemDiscount = p.gross === 0 ? 0 : (includesTax ? roundMoney(p.itemDiscountAmount * (grossEx / p.gross), scale) : p.itemDiscountAmount);
    return { ...split, rate: chosen, grossEx, discount, itemDiscount, billDiscount: roundMoney(discount - itemDiscount, scale), priced: p };
  });
  const discountTotal = roundMoney(splits.reduce((t, v) => t + v.discount, 0), scale);

  /* What each line puts on stock (or expense): the discounted net under NET,
     the price before the discount under GROSS. Then free units take their
     share of what the paid ones cost — eleven phones for the price of ten
     are eleven phones at a tenth less, not ten at full price and one at
     nothing (allocateFreeUnits). The bill's total cost does not move. */
  const itemRows = await tx`
    select id, is_stocked, base_uom_id from item where id = any(${[...new Set(input.lines.map((l) => l.itemId))]})`;
  const itemOf = new Map(itemRows.map((r) => [r.id as string, r]));
  const packs: Awaited<ReturnType<typeof packFactor>>[] = [];
  for (const l of input.lines) {
    const it = itemOf.get(l.itemId);
    if (!it) throw new Error("Item not found");
    packs.push(await packFactor(tx, l.itemId, l.uomId, it.base_uom_id as string));
  }
  const stockedIdx = input.lines.map((l, i) => (itemOf.get(l.itemId)!.is_stocked ? i : -1)).filter((i) => i >= 0);
  const costOf = splits.map((v) => (grossMethod ? v.grossEx : v.net));
  const freeItems = [...new Set(stockedIdx.filter((i) => input.lines[i].focReasonId).map((i) => input.lines[i].itemId))];
  const lastCost = await lastUnitCosts(tx, companyId, freeItems);
  const allocated = allocateFreeUnits(
    stockedIdx.map((i) => ({ itemId: input.lines[i].itemId, qty: round4(input.lines[i].qty * packs[i].factor),
                             cost: costOf[i], free: !!input.lines[i].focReasonId })),
    (itemId) => lastCost.get(itemId) ?? null, scale);
  stockedIdx.forEach((i, k) => { costOf[i] = allocated[k]; });

  const lineNets = splits.map((v) => v.net);
  const netTotal = roundMoney(lineNets.reduce((t, v) => t + v, 0), scale);
  const taxTotal = roundMoney(splits.reduce((t, v) => t + v.tax, 0), scale);
  const grossTotal = roundMoney(netTotal + taxTotal, scale);

  const [doc] = await tx`
    insert into document
      (company_id, doc_type, doc_no, version, fiscal_year_id, doc_date, posting_date, due_date,
       partner_id, location_id, currency, exchange_rate, status, price_includes_tax,
       net_total, tax_total, gross_total, memo, posted_at, reference, source_document_id)
    values
      (${companyId}, 'PURCHASE_INVOICE', ${docNo}, ${version}, ${fiscalYear}, ${docDate}::date,
       ${docDate}::date, ${dueDate}, ${partnerId}, ${locationId},
       ${fx?.currency ?? "MMK"}, ${fx?.rate ?? 1}, 'POSTED',
       ${includesTax},
       ${netTotal}, ${taxTotal}, ${grossTotal}, ${input.memo ?? null}, now(),
       ${input.reference ?? null}, ${input.goodsReceiptId ?? null})
    returning id`;

  const journal: JournalLine[] = [];
  let lineNo = 0;
  let stockedNet = 0;
  const isStocked = new Map<string, boolean>();

  for (const line of input.lines) {
    lineNo++;

    const item = itemOf.get(line.itemId)!;

    const net = lineNets[lineNo - 1];
    const pack = packs[lineNo - 1];
    const baseQty = round4(line.qty * pack.factor);

    await tx`
      insert into document_line
        (company_id, document_id, line_no, item_id, location_id,
         entered_qty, entered_uom_id, conversion_factor, base_qty, unit_price,
         discount_pct, discount_amount, invoice_discount_pct, invoice_discount_amount,
         net_amount, tax_code_id, tax_amount, gross_amount, source_line_id, foc_reason_id, stock_cost)
      values
        (${companyId}, ${doc.id}, ${lineNo}, ${line.itemId}, ${locationId},
         ${line.qty}, ${pack.uomId}, ${pack.factor}, ${baseQty}, ${line.unitPrice},
         ${splits[lineNo - 1].priced.itemDiscountPct}, ${splits[lineNo - 1].itemDiscount},
         ${splits[lineNo - 1].priced.invoiceDiscountPct}, ${splits[lineNo - 1].billDiscount},
         ${net}, ${line.taxCodeId ?? splits[lineNo - 1].rate?.id ?? null},
         ${splits[lineNo - 1].tax}, ${roundMoney(net + splits[lineNo - 1].tax, scale)},
         ${line.sourceLineId ?? null}, ${line.focReasonId ?? null}, ${costOf[lineNo - 1]})`;

    isStocked.set(line.itemId, !!item.is_stocked);

    // What the goods cost, by policy and with free units' share (above).
    const bought = costOf[lineNo - 1];
    if (item.is_stocked) {
      // Cleared against GR/IR below, once for the whole invoice — a single
      // matched or unmatched settlement reads far clearer than one per line.
      stockedNet += bought;
    } else {
      // A service or charge line goes straight to expense via its item group.
      const cogs = await tx`
        select fn_resolve_account_for_item(${companyId}, 'COGS', ${line.itemId}) as a`;
      journal.push({ accountId: cogs[0].a, amount: bought, locationId });
    }
  }
  stockedNet = round4(stockedNet);

  if (stockedNet !== 0) {
    let grirAmount = stockedNet;

    if (input.goodsReceiptId) {
      // GR/IR is relieved by what this invoice actually bills for, not by the
      // whole receipt. Taking the receipt's full value meant a supplier
      // billing 30 of 100 received units cleared all 100: the 70 still
      // genuinely unbilled were written off to price variance, the payable
      // that was still owed vanished, and the dashboard reported nothing
      // awaiting an invoice. A later invoice for the rest then had no receipt
      // left to match.
      //
      // Lock the receipt for the duration of the match. Everything below
      // reads how much of it is still unbilled and then bills some of it,
      // which is only correct if nothing else is doing the same thing at the
      // same moment: two invoices reading "100 unbilled" before either
      // commits would each relieve the full 100, taking twice out of GR/IR
      // what the goods were received at.
      //
      // That does not happen today, but only by accident. fn_next_document_no
      // takes a row lock on the number series before any of this runs, and
      // holds it to commit, so purchase invoices already queue behind one
      // another. That lock exists for gapless numbering and is keyed by
      // fiscal year — it protects this by coincidence, and stops protecting
      // it the moment numbering changes. An invariant about money should not
      // rest on a lock taken for document numbering.
      // Resolves the receipt, proves it is one, proves it is this supplier's,
      // and locks it — all of which this match depends on.
      await requireSource(tx, {
        id: input.goodsReceiptId,
        companyId,
        partnerId,
        expect: ["GOODS_RECEIPT"],
        role: "goods receipt this invoice bills",
      });
      await assertSourceLines(tx, input.goodsReceiptId, input.lines);
      await assertNotOverBilled(tx, input.goodsReceiptId, input.lines,
        "PURCHASE_INVOICE", doc.id as string);

      // Matched against the receipt's individual lines by grirMatcher above,
      // which is the same code the receipt side uses coming the other way.
      const receiptLines = await tx`
        select dl.id, dl.item_id, dl.base_qty as qty, dl.net_amount as net
          from document_line dl
         where dl.document_id = ${input.goodsReceiptId}
         order by dl.line_no`;

      // What earlier invoices already took off this receipt. One that names
      // the receipt line it bills comes off that line; one that does not —
      // anything posted before invoices carried the reference — names only
      // the item, and is drained oldest first.
      const priorLines = await tx`
        select dl.item_id, dl.base_qty as qty, dl.source_line_id
          from document_line dl
          join document d on d.id = dl.document_id
         where d.company_id = ${companyId}
           and d.doc_type = 'PURCHASE_INVOICE'
           and d.status = 'POSTED'
           and d.source_document_id = ${input.goodsReceiptId}
           and d.id <> ${doc.id}
         order by d.posting_date, d.doc_no, dl.line_no`;

      // And what went back to the supplier. A return takes specific receipt
      // lines off the accrual — the first ten at 100, not ten averaged units
      // — so a bill that replayed only earlier invoices drew those same lines
      // a second time. Ten in at 100 and ten at 200, return the first ten and
      // bill the rest at 200: the bill relieved 1,000 instead of 2,000 and
      // left 1,000 in the clearing account with no goods and no bill behind
      // it, for good. The quantity check has always replayed returns; the
      // value did not, and the two answered to different arithmetic.
      const returnedLines = await tx`
        select dl.item_id, dl.base_qty as qty, dl.source_line_id
          from document_line dl
          join document d on d.id = dl.document_id
         where d.company_id = ${companyId}
           and d.doc_type = 'PURCHASE_RETURN'
           and d.status = 'POSTED'
           and d.source_document_id = ${input.goodsReceiptId}
         order by d.posting_date, d.doc_no, dl.line_no`;

      const draw = grirMatcher(receiptLines as unknown as MatchableLine[]);

      // Replay what has already been billed, so this invoice sees only what
      // is genuinely left. Derived from the posted invoices rather than
      // stored, same as every other figure here. Bills first and then
      // returns, the same order assertNotOverBilled replays them in, so the
      // quantity it allows and the value relieved here come from one
      // drawdown rather than two that have to be kept in step by hand.
      for (const prior of priorLines) {
        draw(prior.item_id, Number(prior.qty), prior.source_line_id);
      }
      for (const gone of returnedLines) {
        draw(gone.item_id, Number(gone.qty), gone.source_line_id);
      }

      // Billing more than was received relieves only what is actually held
      // in GR/IR; the excess falls into variance below, where it shows up
      // rather than silently balancing.
      let relieved = 0;
      // Which receipt lines this bill settles and how many units of each, so
      // the difference between what they were received at and what the
      // supplier is charging can be put where those goods actually are.
      const billed: {
        receiptLineId: string; qty: number; newUnitCost: number; heldValue: number;
      }[] = [];
      // The receipt is matched in base units, so a bill in cartons is too: 40
      // cartons drew 40 pieces of 960, and the rest of the price went onto the
      // goods a second time (2026-12-25).
      (await inBaseQty(tx, input.lines)).forEach((line, i) => {
        if (!isStocked.get(line.itemId)) return;
        const got = draw(line.itemId, line.qty, line.sourceLineId);
        relieved += got.value;

        for (const t of got.taken) {
          billed.push({
            receiptLineId: t.lineId,
            qty: t.qty,
            // What the bill says a unit cost: after discount (NET), with the
            // free units' share — not the list price typed on the line.
            newUnitCost: line.qty === 0 ? 0 : costOf[i] / line.qty,
            heldValue: t.value,
          });
        }
      });
      grirAmount = round4(relieved);

      // A price that turned out to be wrong is a cost, not an expense. It goes
      // back onto the goods it was wrong about — split between the ones still
      // on the shelf and the ones already sold, which is the whole of decision
      // D1 and the reason PPV is no longer the catch-all it was.
      const revalued = await adjustReceiptCost(tx, {
        companyId,
        documentId: doc.id as string,
        docDate,
        locationId,
        reason: `${docNo} billed at a different price from the receipt`,
        billed,
      });
      for (const jl of revalued.journal) journal.push(jl);

      // What is left has no goods behind it: either the bill charges for more
      // than ever arrived, or the goods never became a lot. Variance is
      // exactly right for that, and now means only that.
      const variance = round4(stockedNet - grirAmount - revalued.toInventory - revalued.toCogs);
      if (variance !== 0) {
        const pv = await tx`select fn_system_account(${companyId}, 'PURCHASE_PRICE_VARIANCE') as a`;
        journal.push({ accountId: pv[0].a, amount: variance, locationId });
      }
    }

    const grir = await tx`select fn_system_account(${companyId}, 'GRIR_CLEARING') as a`;
    journal.push({ accountId: grir[0].a, amount: grirAmount, partnerId });
  }

  // GROSS only: under NET the discount is already out of the cost above.
  if (grossMethod && discountTotal !== 0) {
    const [pd] = await tx`select fn_system_account(${companyId}, 'PURCHASE_DISCOUNT_RECEIVED') as a`;
    if (!pd?.a) throw new Error("Point the Purchase discount received account (Settings → Accounts) at 5130 Purchase Discounts before posting a discounted bill.");
    journal.push({ accountId: pd.a, amount: -discountTotal, partnerId, locationId });
  }

  const ap = await tx`
    select fn_resolve_control_account(${companyId}, 'AP_CONTROL', ${partnerId}) as a`;
  // Input tax is recoverable, so it is an asset rather than part of the cost
  // of the goods: Dr Input Commercial Tax, and the supplier is owed the gross.
  if (taxTotal !== 0) {
    const byAccount = new Map<string, number>();
    for (const v of splits) {
      if (v.tax === 0 || !v.rate) continue;
      const acct = taxAccountFor(v.rate, "input");
      byAccount.set(acct, roundMoney((byAccount.get(acct) ?? 0) + v.tax, scale));
    }
    for (const [accountId, amount] of byAccount) {
      journal.push({ accountId, amount });
    }
  }
  // Owed in the bill's own currency: the supplier is owed yuan, and the kyat
  // beside it is what that debt is carried at until it is paid.
  journal.push({ accountId: ap[0].a, amount: -grossTotal, partnerId,
                 ...(fx ? { currency: fx.currency, fcAmount: -toFc(grossTotal, fx) } : {}) });

  // A bill of nothing but free goods owes nothing: no entry to write (0170 permits it).
  const entryId = worthSomething(journal) ? await writeJournal(
    tx, companyId, docDate, "PURCHASE_INVOICE", doc.id, `${docNo} purchase invoice`, journal, locationId
  ) : null;

  if (entryId) await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;

  // Cash paid at the counter becomes a real payment document allocated to
  // this invoice, rather than a number on the invoice header — the purchase
  // mirror of how a sales invoice handles cash taken in.
  let paymentNo: string | null = null;

  // A correction to a lower total re-pays only the new total: the supplier owes the rest back.
  if (input.amendOf && cashOut > grossTotal) cashOut = grossTotal;
  if (cashOut > 0) {
    if (cashOut > grossTotal) {
      throw new Error(`Cash paid (${cashOut}) is more than the invoice total (${grossTotal})`);
    }

    const pmtNoRows = await tx`
      select fn_next_document_no(${companyId}, 'SUPPLIER_PAYMENT', ${docDate}::date) as no`;
    paymentNo = pmtNoRows[0].no;

    const [payment] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
         partner_id, currency, exchange_rate, status,
         net_total, tax_total, gross_total, memo, posted_at,
         source_document_id, lifecycle_owner_id, payment_type)
      values
        (${companyId}, 'SUPPLIER_PAYMENT', ${paymentNo}, ${fiscalYear}, ${docDate}::date,
         ${docDate}::date, ${partnerId}, ${fx?.currency ?? "MMK"}, ${fx?.rate ?? 1}, 'POSTED',
         ${cashOut}, 0, ${cashOut}, ${`Cash paid against ${docNo}`}, now(),
         ${doc.id}, ${doc.id}, 'CASH')
      returning id`;

    await tx`
      insert into payment_allocation
        (company_id, payment_id, invoice_id, amount, base_amount)
      values (${companyId}, ${payment.id}, ${doc.id}, ${cashOut}, ${cashOut})`;

    const ap = await tx`
      select fn_resolve_control_account(${companyId}, 'AP_CONTROL', ${partnerId}) as a`;

    const paymentEntry = await writeJournal(
      tx, companyId, docDate, "SUPPLIER_PAYMENT", payment.id,
      `${paymentNo} against ${docNo}`,
      [
        { accountId: ap[0].a, amount: cashOut, partnerId,
          ...(fx ? { currency: fx.currency, fcAmount: toFc(cashOut, fx) } : {}) },
        { accountId: input.cashAccountId as string, amount: -cashOut,
          ...(fx && await isFcAccount(tx, input.cashAccountId as string, fx)
            ? { currency: fx.currency, fcAmount: -toFc(cashOut, fx) } : {}) },
      ],
      locationId
    );

    await tx`update document set journal_entry_id = ${paymentEntry} where id = ${payment.id}`;
  }

  return { id: doc.id as string, docNo: docNo as string, paymentNo };
}

export async function postPurchaseInvoice(
  input: InvoiceInput & { goodsReceiptId?: string | null; cashOut?: number; cashAccountId?: string | null },
  tx?: TransactionSql,
) {
  return inTransaction(tx, (t) => _postPurchaseInvoice(t, input));
}

/** The purchase-side mirror of postSaleWithDelivery: receive it and bill it in one step. */
export async function postPurchaseWithReceipt(
  input: InvoiceInput & {
    cashOut?: number; cashAccountId?: string | null;
    /**
     * When the goods arrived. Left out — every bill typed by hand — it is the
     * moment this posts. An import of past bills passes null: the arrival
     * time is not known, and the receipt then dates its lot at the start of
     * the document date, as a receipt posted on its own does.
     */
    receivedAt?: string | null;
    /** Who said some arrived bad. */
    userId?: string | null;
  },
  outer?: TransactionSql,
) {
  if (input.lines.length === 0) throw new Error("An invoice needs at least one line");
  assertLines(input.lines);

  return inTransaction(outer, async (tx) => {
    // Free goods are received and billed at zero, so their stock costs nothing.
    input = { ...input, lines: await supplierFoc(tx, input.companyId, input.lines) };
    const itemIds = input.lines.map((l) => l.itemId);
    const flags = await tx`select id, is_stocked from item where id = any(${itemIds})`;
    const stocked = new Set(flags.filter((r: any) => r.is_stocked).map((r: any) => r.id));
    const toReceive = input.lines.filter((l) => stocked.has(l.itemId));

    // The receipt's journal entry comes before the bill's number.
    await claimNumberSeries(tx, input.companyId, input.docDate, [
      "GOODS_RECEIPT", "PURCHASE_INVOICE",
      ...((input.cashOut ?? 0) > 0 ? ["SUPPLIER_PAYMENT"] : []),
    ]);

    /**
     * Where these lines came from an order.
     *
     * A bill filled from an open order names that order's own lines, because
     * there is no receipt yet for it to name. Receiving in the same breath
     * creates one — and the invoice's lines have to end up naming *that*,
     * since assertSourceLines and the GR/IR matcher both read an invoice's
     * line sources as lines of the receipt it bills. Left alone, this path
     * refused outright: "Line 1 refers to a line that is not on that
     * document".
     *
     * So the order allocation is moved to where it belongs. The receipt is
     * raised against the order, which is what fulfils it, and the bill then
     * names the receipt lines that just answered it. One posting closes the
     * order, clears GR/IR, and leaves the order still reachable from the
     * bill through the receipt.
     */
    // Checked here, against the order lines the caller actually sent, because
    // below they are rewritten to name the receipt this creates.
    if (!input.amendOf) {
      await assertOrderTerms(tx, input.companyId, input.lines);
    }

    const named = input.lines.filter((l) => l.sourceLineId);
    let orderId: string | null = null;
    if (named.length > 0) {
      const rows = await tx`
        select dl.id, d.id as document_id, d.doc_type
          from document_line dl
          join document d on d.id = dl.document_id
         where dl.id = any(${named.map((l) => l.sourceLineId as string)})`;
      const orders = [...new Set((rows as any[])
        .filter((r) => r.doc_type === "PURCHASE_ORDER")
        .map((r) => r.document_id as string))];
      if (orders.length > 1) {
        throw new Error(
          "These lines come from more than one order. Bill each order separately, "
          + "so the goods can be received against the order that asked for them."
        );
      }
      orderId = orders[0] ?? null;
    }

    let goodsReceiptId: string | undefined;
    let lines = input.lines;

    if (toReceive.length > 0) {
      const gr = await _postGoodsReceipt(tx, {
        companyId: input.companyId,
        partnerId: input.partnerId,
        locationId: input.locationId,
        docDate: input.docDate,
        // "Received now" means now — the actual moment this posts, not
        // midnight on the document date.
        receivedAt: input.receivedAt === undefined ? new Date().toISOString() : input.receivedAt,
        memo: input.memo,
        reference: input.reference,
        sourceDocumentId: orderId,
        // Received in the bill's currency, at the bill's rate: one purchase,
        // one rate, so GR/IR clears to the kyat.
        currency: input.currency, exchangeRate: input.exchangeRate,
        lines: toReceive.map((l) => ({
          itemId: l.itemId, qty: l.qty, unitCost: l.unitPrice,
          // Same on the buying side: a bill for five cartons has to put a
          // hundred and twenty pieces on the shelf, not five.
          uomId: l.uomId,
          batchNo: l.batchNo, expiryDate: l.expiryDate,
          // The handsets in the box. Without these a bill that receives
          // phones is refused: the receipt it composes has to name them.
          serials: l.serials, unitDetails: l.unitDetails, reacquire: l.reacquire,
          // Only where the order is what this receipt answers. Without an
          // order these carry nothing, exactly as before.
          sourceLineId: orderId ? l.sourceLineId : undefined,
          focReasonId: l.focReasonId,
        })),
      });
      goodsReceiptId = gr.id;

      if (orderId) {
        // Each billed line onto the receipt line that just answered it,
        // taken in order per item so two lines of one item stay distinct.
        const grLines = await tx`
          select id, item_id from document_line
           where document_id = ${gr.id} order by line_no`;
        const queue = new Map<string, string[]>();
        for (const r of grLines as any[]) {
          const list = queue.get(r.item_id as string) ?? [];
          list.push(r.id as string);
          queue.set(r.item_id as string, list);
        }
        lines = input.lines.map((l) => ({
          ...l,
          // A service line has no receipt line to name, and the order line
          // it named is not on the receipt either, so it names nothing. The
          // order is still reachable from the bill through the receipt.
          sourceLineId: stocked.has(l.itemId) ? queue.get(l.itemId)?.shift() : undefined,
        }));
      }
    }

    const bill = await _postPurchaseInvoice(tx, { ...input, lines, goodsReceiptId });

    // The same stamp as the counter sale's delivery, for the same reason: a
    // receipt somebody raised is theirs and blocks the bill, a receipt this
    // bill composed is part of it. Written after, because the goods have to
    // arrive before the bill that reports them can exist.
    if (goodsReceiptId) {
      await tx`
        update document set lifecycle_owner_id = ${bill.id}
         where id = ${goodsReceiptId}`;
    }

    // What arrived bad is billed and received with the rest, then set aside.
    if (goodsReceiptId && toReceive.some((l) => l.faulty)) {
      const grLines = await tx`select id from document_line where document_id = ${goodsReceiptId} order by line_no`;
      const reports = new Map<string, FaultReportInput>();
      toReceive.forEach((l, i) => {
        if (!l.faulty) return;
        const { reason, outcome, qty, serials } = l.faulty;
        const key = `${outcome}|${reason.trim()}`;
        const r = reports.get(key) ?? { companyId: input.companyId, receiptId: goodsReceiptId!, reason, outcome, onArrival: true, userId: input.userId, lines: [] };
        r.lines.push({ receiptLineId: grLines[i].id as string, qty, serials });
        reports.set(key, r);
      });
      for (const r of reports.values()) await reportFaulty(r, tx);
    }
    return bill;
  });
}

// =========================================================================
// Stock adjustments
// =========================================================================
//
// Neither a sale nor a purchase — a correction. Damage, shrinkage, or a
// physical count that disagrees with the ledger.

export type AdjustmentLine = {
  itemId: string;
  /** Signed: positive is stock found, negative is stock lost. */
  qty: number;
  /** Only meaningful for an increase — a decrease always leaves at its carried cost. */
  unitCost?: number;
  /**
   * Which lot found stock belongs to, for an item that tracks batches.
   *
   * Only an increase can carry these: a decrease consumes layers that already
   * exist, and FIFO picks which, so naming a batch on the way out would be a
   * claim the engine has no way to honour.
   */
  batchNo?: string | null;
  expiryDate?: string | null;
  /** The units lost, for a decrease of a serial-tracked item. */
  serials?: string[];
  /** A write-off of defective stock names the receipt line it arrived on,
   *  so that receipt can say what became of it. */
  sourceLineId?: string | null;
  /** The unit `qty` is in, for goods taken out by the carton. Unset, the item's own. */
  uomId?: string | null;
};
export type AdjustmentInput = {
  companyId: string;
  locationId: string;
  docDate: string;
  memo?: string | null;
  reference?: string | null;
  /** When a found-stock line actually arrived, if more precise than docDate. */
  receivedAt?: string | null;
  /**
   * Damaged or scrapped stock written off (Path B): charged to Inventory
   * Damage (0225) rather than the adjustment account a count difference
   * uses. Only takes stock away.
   */
  writeOff?: boolean;
  /**
   * The opening stock count was wrong: the difference corrects the opening,
   * so it goes against Opening Balance Equity, not the profit a count
   * difference reaches. Only where the branch has a posted stock opening.
   */
  openingCount?: boolean;
  /**
   * Lost in transit (0235): who bears it, in place of Inventory Damage: the
   * driver (Cash with Drivers under them) or the courier (COD Receivable
   * under it). With the invoice it belongs to and the warehouse the ledger
   * lines count in, since the stock leaves a bin inside it.
   */
  chargeAccountId?: string | null;
  chargePartnerId?: string | null;
  driverId?: string | null;
  partnerId?: string | null;
  sourceDocumentId?: string | null;
  journalLocationId?: string | null;
  /** The transfer whose goods are lost (0300): only what it put on the way is taken. */
  broughtBy?: string | null;
  /** Taken out for a reason (0299): office use, staff, a donation, damage. Its account is charged, and only stock going out can name one. */
  focReasonId?: string | null;
  /** Who took it, or what happened to it. */
  recipient?: string | null;
  lines: AdjustmentLine[];
};

/**
 *   Increase: Dr Inventory / Cr Stock Adjustment
 *   Decrease: Dr Stock Adjustment / Cr Inventory
 */
/**
 * Split from postStockAdjustment so a caller that is already inside a
 * transaction can post one without opening a second. The spreadsheet import
 * needs that: it writes stock into several warehouses in one act, and an
 * import that half-succeeded — some warehouses stocked, others not, the file
 * apparently accepted — is worse than one that failed outright.
 *
 * `importBatchId` marks the document as something an import produced, so
 * "what did that spreadsheet do?" stays answerable afterwards.
 */
async function _postStockAdjustment(
  tx: TransactionSql,
  input: AdjustmentInput & { importBatchId?: string | null }
) {
  const typed = input.lines.filter((l) => l.qty !== 0);
  if (typed.length === 0) throw new Error("An adjustment needs at least one line");
  // Signed: a stock loss is a negative quantity by design.
  assertLines(typed, { signedQty: true });
  // Everything below counts in base units; the document line keeps the unit it was typed in.
  const lines = [];
  for (const l of typed) {
    const [i] = l.uomId ? await tx`select base_uom_id from item where id = ${l.itemId}` : [];
    const pack = i ? await packFactor(tx, l.itemId, l.uomId, i.base_uom_id as string) : null;
    lines.push({ ...l, qty: round4(l.qty * (pack?.factor ?? 1)), typedQty: l.qty, pack });
  }
  const reasonAcct = input.focReasonId ? await focExpenseAccount(tx, input.companyId, "", input.focReasonId, false) : null;
  if (reasonAcct && (input.openingCount || input.chargeAccountId)) throw new Error("Goods taken out for a reason are charged to that reason's account only");
  if (reasonAcct && lines.some((l) => l.qty > 0)) throw new Error("A reason is for goods going out. Use a count correction for stock found.");
  if (input.writeOff && lines.some((l) => l.qty > 0)) {
    throw new Error("A write-off only takes stock away. Use a count adjustment for stock found.");
  }
  // Where the loss is charged: Inventory Damage for a write-off, the
  // adjustment account for a count difference.
  const offsetRole = input.writeOff ? "INVENTORY_DAMAGE" : "STOCK_ADJUSTMENT";

  {
    const { companyId, locationId, docDate } = input;
    const receivedAt = input.receivedAt || docDate;
    // Which of these items keep lots, so a found-stock line can be held to
    // naming one — read once for the whole adjustment, as the receipt does.
    const tracking = await batchTracking(tx, lines.map((l) => l.itemId));

    const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
    const fiscalYear = fyRows[0]?.fy ?? null;
    if (!fiscalYear) throw noFiscalYear(docDate);

    let openingAcct: string | null = null;
    if (input.openingCount) {
      if (input.writeOff || input.chargeAccountId) throw new Error("An opening count correction is charged to Opening Balance Equity only");
      const [ob] = await tx`
        select 1 from opening_batch
         where company_id = ${companyId} and status = 'POSTED' and part in ('STOCK', 'ALL')
           and (location_id is null or location_id = fn_location_branch(${locationId}::uuid))
         limit 1`;
      if (!ob) throw new Error("This branch has no posted stock opening to correct. Use Count difference instead.");
      const [{ a }] = await tx`select fn_system_account(${companyId}, 'OPENING_BALANCE_EQUITY') as a`;
      if (!a) throw new Error("No Opening Balance Equity account is set");
      openingAcct = a as string;
    }

    const noRows = await tx`
      select fn_next_document_no(${companyId}, 'STOCK_ADJUSTMENT', ${docDate}::date) as no`;
    const docNo = noRows[0].no;

    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
         location_id, currency, exchange_rate, status,
         net_total, tax_total, gross_total, memo, posted_at, reference,
         driver_id, partner_id, source_document_id, foc_reason_id, recipient)
      values
        (${companyId}, 'STOCK_ADJUSTMENT', ${docNo}, ${fiscalYear}, ${docDate}::date,
         ${docDate}::date, ${locationId}, 'MMK', 1, 'POSTED',
         0, 0, 0, ${input.memo ?? null}, now(), ${input.reference ?? null},
         ${input.driverId ?? null}, ${input.partnerId ?? null}, ${input.sourceDocumentId ?? null},
         ${input.focReasonId ?? null}, ${input.recipient?.trim() || null})
      returning id`;

    const journal: JournalLine[] = [];
    let lineNo = 0;
    let netValue = 0;

    for (const line of lines) {
      lineNo++;

      const [item] = await tx`
        select id, code, name, is_stocked, base_uom_id from item where id = ${line.itemId}`;
      if (!item) throw new Error("Item not found");
      if (!item.is_stocked) throw new Error(`${item.code} (${item.name}) is not stocked and cannot be adjusted`);

      let unitCost: number;
      let totalCost: number;
      let plan: FifoPlan | null = null;

      /* A phone found or lost has a name. Found stock with an IMEI is a
         receipt — it needs a supplier and a cost — so an increase is refused;
         a loss writes off the exact units. */
      const [{ tracks_serial: required, identity }] = await tx`
        select tracks_serial, identity from item where id = ${line.itemId}`;
      // Optional tracking: a loss names its units when they have names.
      const named = required || (identity === "OPTIONAL" && (line.serials ?? []).some((s) => s.trim()));
      let units: SerialUnit[] | undefined;
      if (named) {
        if (line.qty > 0) {
          throw new Error(`${item.code} is tracked by serial. Bring units in on a goods receipt so each one is named.`);
        }
        assertSerials([{ itemId: line.itemId, qty: -line.qty, serials: line.serials }],
          new Set([line.itemId]), "write off");
        units = await claimSerials(tx, companyId, line.itemId, locationId, line.serials ?? []);
      }

      if (line.qty < 0) {
        const onHandRows = await tx`
          select fn_qty_on_hand(${companyId}, ${line.itemId}, ${locationId}) as on_hand`;
        const onHand = Number(onHandRows[0].on_hand);
        if (onHand < -line.qty) {
          throw new Error(
            `Not enough ${item.code} (${item.name}) at this location — ` +
              `${onHand} on hand, ${-line.qty} requested`
          );
        }
        plan = await planFifoConsumption(tx, companyId, line.itemId, locationId, -line.qty,
          false, units?.map((u) => u.lotId), undefined, input.broughtBy);
        unitCost = plan.unitCost;
        totalCost = -plan.totalCost;
      } else {
        // Found stock is stock arriving, and arriving stock has to say which
        // lot it is — the same rule a goods receipt answers to. This was the
        // one door into inventory that never asked: an adjustment could put
        // a batch-tracked, expiry-tracked item on the shelf with neither,
        // creating exactly the layer nobody can trace that assertBatchGiven
        // exists to prevent.
        assertBatchGiven(item as never, tracking.get(line.itemId), line);
        unitCost = line.unitCost ?? await estimateCurrentCost(tx, companyId, line.itemId, locationId);
        totalCost = round4(unitCost * line.qty);
      }

      netValue += totalCost;

      const [docLine] = await tx`
        insert into document_line
          (company_id, document_id, line_no, item_id, location_id,
           entered_qty, entered_uom_id, conversion_factor, base_qty, unit_price, net_amount, gross_amount,
           batch_no, expiry_date, source_line_id)
        values
          (${companyId}, ${doc.id}, ${lineNo}, ${line.itemId}, ${locationId},
           ${line.typedQty}, ${line.pack?.uomId ?? item.base_uom_id}, ${line.pack?.factor ?? 1}, ${line.qty}, ${unitCost}, ${totalCost}, ${totalCost},
           ${line.qty > 0 ? (line.batchNo?.trim() || null) : null},
           ${line.qty > 0 ? (line.expiryDate || null) : null},
           ${line.sourceLineId ?? null})
        returning id`;

      const [movement] = await tx`
        insert into stock_movement
          (company_id, item_id, location_id, movement_date, qty, unit_cost, total_cost,
           document_id, document_line_id)
        values
          (${companyId}, ${line.itemId}, ${locationId}, ${docDate}::date,
           ${line.qty}, ${unitCost}, ${totalCost}, ${doc.id}, ${docLine.id})
        returning id`;

      if (plan) {
        {
          const adjAcct = await tx`
            select fn_system_account(${companyId}, ${offsetRole}) as a`;
          const ids = await recordFifoConsumption(
            tx, companyId, movement.id, plan, reasonAcct ?? openingAcct ?? adjAcct[0].a as string);
          if (units) {
            await recordSerialIssues(tx, companyId, movement.id, units, ids,
              { kind: "WRITTEN_OFF", documentId: doc.id, locationId });
          }
        }
      } else {
        await createFifoLot(tx, companyId, line.itemId, locationId, receivedAt, unitCost, line.qty, movement.id,
          { batchNo: line.batchNo, expiryDate: line.expiryDate });
      }

      const at = plan ? await stockCredits(tx, companyId, line.itemId, locationId, plan)
        : [{ accountId: (await tx`select fn_stock_account(${companyId}, ${line.itemId}, ${locationId}) as a`)[0].a as string, amount: -totalCost }];
      for (const c of at) journal.push({ accountId: c.accountId, amount: -c.amount, locationId });
    }

    netValue = round4(netValue);
    const adj = await tx`select fn_system_account(${companyId}, ${offsetRole}) as a`;
    journal.push({ accountId: input.chargeAccountId ?? reasonAcct ?? openingAcct ?? adj[0].a, amount: -netValue, locationId,
                   ...(input.chargePartnerId ? { partnerId: input.chargePartnerId } : {}) });
    // Stock that left a bin is booked at its warehouse, for the branch reports.
    if (input.journalLocationId) for (const j of journal) if (j.locationId === locationId) j.locationId = input.journalLocationId;

    const entryId = await writeJournal(
      tx, companyId, docDate, "STOCK_ADJUSTMENT", doc.id, `${docNo} stock adjustment`, journal, input.journalLocationId ?? locationId
    );

    const absValue = Math.abs(netValue);
    await tx`
      update document set journal_entry_id = ${entryId}, net_total = ${absValue}, gross_total = ${absValue},
             import_batch_id = ${input.importBatchId ?? null}
       where id = ${doc.id}`;

    return { id: doc.id as string, docNo: docNo as string };
  }
}

export type FreeGoodsInput = {
  companyId: string;
  /** The customer. Null for an event or a donation, which `recipient` names. */
  partnerId: string | null;
  recipient?: string | null;
  focReasonId: string;
  locationId: string;
  docDate: string;
  reference?: string | null;
  /** Where the driver takes them, when not the customer's own address. */
  shipTo?: string | null;
  /** Waits for a driver: held in stock, and charged on the day it leaves. Otherwise they take it now. */
  toDeliver: boolean;
  lines: { itemId: string; qty: number; uomId?: string | null; serials?: string[] }[];
};

/**
 * Goods given free with no sale behind them (0299). The document says who and
 * why and posts nothing: a promise is not a cost. The delivery raised from it
 * moves the stock and charges the reason's account at stock cost, now or on
 * the day a driver takes them. Nothing reaches sales, and nobody owes anything.
 */
export async function postFreeGoods(input: FreeGoodsInput, outer?: TransactionSql) {
  if (!input.lines.length) throw new Error("Add at least one item");
  assertLines(input.lines);
  const recipient = input.recipient?.trim() || null;
  if (!input.partnerId && !recipient) throw new Error("Say who gets it");
  return inTransaction(outer, async (tx) => {
    const { companyId, partnerId, locationId, docDate, focReasonId } = input;
    await focExpenseAccount(tx, companyId, "", focReasonId, false);
    if (partnerId && !(await tx`select 1 from business_partner where id = ${partnerId} and company_id = ${companyId}`).length) throw new Error("That customer no longer exists");
    const [{ fy }] = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
    if (!fy) throw noFiscalYear(docDate);
    const [{ no }] = await tx`select fn_next_document_no(${companyId}, 'FREE_GOODS', ${docDate}::date) as no`;
    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date, partner_id, location_id, currency, exchange_rate, status,
         net_total, tax_total, gross_total, posted_at, reference, to_deliver, foc_reason_id, recipient, ship_to)
      values
        (${companyId}, 'FREE_GOODS', ${no}, ${fy}, ${docDate}::date, ${docDate}::date, ${partnerId}, ${locationId}, 'MMK', 1, 'POSTED',
         0, 0, 0, now(), ${input.reference ?? null}, ${input.toDeliver}, ${focReasonId}, ${partnerId ? null : recipient}, ${input.shipTo?.trim() || null})
      returning id`;
    const out: FulfillmentLine[] = [];
    const need = new Map<string, number>();
    for (const [i, line] of input.lines.entries()) {
      const [item] = await tx`select code, name, is_stocked, base_uom_id from item where id = ${line.itemId} and company_id = ${companyId}`;
      if (!item) throw new Error("Item not found");
      if (!item.is_stocked) throw new Error(`${item.name} is a service, not goods, so it cannot be given from stock`);
      const pack = await packFactor(tx, line.itemId, line.uomId, item.base_uom_id as string);
      const baseQty = round4(line.qty * pack.factor);
      const wanted = round4((need.get(line.itemId) ?? 0) + baseQty);
      need.set(line.itemId, wanted);
      const [{ q }] = await tx`select fn_qty_on_hand(${companyId}, ${line.itemId}, ${locationId})::float as q`;
      if (wanted > q) throw new Error(`${item.name}: ${wanted} needed and only ${q} here`);
      const [dl] = await tx`
        insert into document_line
          (company_id, document_id, line_no, item_id, location_id, entered_qty, entered_uom_id, conversion_factor, base_qty,
           unit_price, net_amount, gross_amount, foc_reason_id)
        values
          (${companyId}, ${doc.id}, ${i + 1}, ${line.itemId}, ${locationId}, ${line.qty}, ${pack.uomId}, ${pack.factor}, ${baseQty}, 0, 0, 0, ${focReasonId})
        returning id`;
      out.push({ itemId: line.itemId, qty: line.qty, uomId: line.uomId, serials: line.serials, sourceLineId: dl.id as string, focReasonId });
    }
    if (!input.toDeliver) {
      const d = await _postDelivery(tx, { companyId, partnerId: partnerId as string, locationId, docDate, reference: no as string, sourceDocumentId: doc.id as string, lines: out });
      // Written by this document, so voiding it takes the delivery with it; and it is already with them.
      await tx`update document set lifecycle_owner_id = ${doc.id} where id = ${d.id}`;
      await tx`insert into dispatch_event (company_id, parcel_id, invoice_id, kind) values (${companyId}, ${d.id}, ${doc.id}, 'DELIVERED')`;
    }
    return { id: doc.id as string, docNo: no as string };
  });
}

/**
 * What these goods would cost to take out, and the accounts it would post to:
 * the same first-in-first-out cost and the same accounts the posting uses, so
 * the panel shows the entry it will make. Reads only.
 */
export async function costOfGoing(tx: TransactionSql, input: {
  companyId: string; locationId: string; focReasonId: string; lines: { itemId: string; qty: number; serials?: string[] }[];
}) {
  const lots = async (l: { itemId: string; serials?: string[] }) => (l.serials?.length
    ? (await tx`select stock_lot_id as lot from v_stock_serial_available
                 where item_id = ${l.itemId} and location_id = ${input.locationId} and serial_no = any(${l.serials})`).map((r) => r.lot as string) : []);
  const costs: { itemId: string; cost: number }[] = [];
  const credit = new Map<string, number>();
  for (const l of input.lines) {
    const named = await lots(l);
    const plan = await planFifoConsumption(tx, input.companyId, l.itemId, input.locationId, l.qty, true, named.length === l.qty ? named : undefined);
    const [{ a }] = await tx`select fn_resolve_account_for_item(${input.companyId}, 'INVENTORY', ${l.itemId}) as a`;
    costs.push({ itemId: l.itemId, cost: round4(plan.totalCost) });
    credit.set(a as string, round4((credit.get(a as string) ?? 0) + plan.totalCost));
  }
  const debit = await focExpenseAccount(tx, input.companyId, "", input.focReasonId, false);
  const named = new Map((await tx`select id, code, name from account where id = any(${[debit, ...credit.keys()]}::uuid[])`).map((r) => [r.id as string, { code: r.code as string, name: r.name as string }]));
  const total = round4(costs.reduce((t, c) => t + c.cost, 0));
  return { costs, total, debit: { ...named.get(debit)!, amount: total }, credit: [...credit].map(([id, amount]) => ({ ...named.get(id)!, amount })) };
}

/** Dr Inventory / Cr Stock Adjustment, in a transaction of its own. */
export async function postStockAdjustment(input: AdjustmentInput, outer?: TransactionSql) {
  return inTransaction(outer, (tx) => _postStockAdjustment(tx, input));
}

// =========================================================================
// Gift baskets (0303)
// =========================================================================
//
// Several goods made into one product, and taken apart again. Stock changes
// shape, not value: the baskets are worth what went into them. Both are their
// own document, so the stock ledger and the inventory account move together
// and either can be undone while nothing has been built on it.

type BasketDoc = { companyId: string; locationId: string; docDate: string; basketItemId: string; qty: number };

async function basketDocument(tx: TransactionSql, type: "BASKET_MADE" | "BASKET_OPENED", input: BasketDoc) {
  const { companyId, locationId, docDate } = input;
  if (!Number.isInteger(input.qty) || input.qty < 1) throw new Error("Enter how many baskets, as a whole number.");
  assertAmount(input.qty, "The number of baskets");
  const [place] = await tx`
    select 1 from location where id = ${locationId} and company_id = ${companyId} and is_stock_location and not is_quarantine and not is_transit`;
  if (!place) throw new Error("Baskets are bundled and unbundled at a shop or a warehouse. Choose one of those.");
  const [basket] = await tx`
    select i.id, i.code, i.name, i.base_uom_id from item i join gift_basket g on g.id = i.id
     where i.id = ${input.basketItemId} and i.company_id = ${companyId} and i.is_stocked for update of i`;
  if (!basket) throw new Error("That gift basket no longer exists. Reload the page.");
  const [{ fy, no }] = await tx`
    select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy, fn_next_document_no(${companyId}, ${type}, ${docDate}::date) as no`;
  if (!fy) throw noFiscalYear(docDate);
  const [doc] = await tx`
    insert into document (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date, location_id,
                          currency, exchange_rate, status, net_total, tax_total, gross_total, posted_at)
    values (${companyId}, ${type}, ${no}, ${fy}, ${docDate}::date, ${docDate}::date, ${locationId}, 'MMK', 1, 'POSTED', 0, 0, 0, now())
    returning id`;
  return { id: doc.id as string, docNo: no as string, basket: basket as unknown as { id: string; code: string; name: string; base_uom_id: string } };
}

/** The batches to take so that nothing in a basket goes off too soon. Undefined when everything here is fresh enough: then the usual order decides. */
async function freshBatches(tx: TransactionSql, companyId: string, item: { id: string; name: string }, locationId: string, qty: number, until: string): Promise<BatchPick[] | undefined> {
  const lots = await tx`
    select batch_no, to_char(expiry_date, 'YYYY-MM-DD') as expiry_date, sum(qty_remaining)::float as qty,
           coalesce(expiry_date >= ${until}::date, true) as fresh
      from v_stock_lot_open where company_id = ${companyId} and item_id = ${item.id} and location_id = ${locationId}
     group by batch_no, expiry_date order by expiry_date nulls first, batch_no`;
  if (lots.every((l) => l.fresh)) return undefined;
  const picks: BatchPick[] = [];
  let left = qty;
  for (const l of lots) {
    const take = l.fresh ? round4(Math.min(left, l.qty)) : 0;
    if (take > 0) picks.push({ batchNo: l.batch_no, expiryDate: l.expiry_date, qty: take });
    left = round4(left - take);
  }
  if (left > 0) throw new Error(`Only ${round4(qty - left)} of ${item.name} stay good long enough, and ${qty} are needed. Lower the number of baskets, or change the date they sell until.`);
  return picks;
}

/**
 *   Dr Inventory (baskets) / Cr Inventory (goods) / Cr Inventory (packing)
 *
 * One layer of baskets, at what the goods in them cost, with this making's
 * number as its batch and the first expiry inside it as its own.
 */
export async function postBasketsMade(input: BasketDoc & {
  /** Goods that expire before this day stay out. */
  freshUntil?: string | null;
  /** What goes in one basket, in the unit it was typed in. */
  lines: { itemId: string; qty: number; uomId?: string | null; isPacking?: boolean }[];
}, outer?: TransactionSql) {
  assertLines(input.lines);
  if (!input.lines.some((l) => !l.isPacking)) throw new Error("Add at least one thing to put in the basket.");
  if (new Set(input.lines.map((l) => l.itemId)).size !== input.lines.length) throw new Error("The same item is in the list twice. Put it on one line.");
  return inTransaction(outer, async (tx) => {
    const { companyId, locationId, docDate } = input;
    const doc = await basketDocument(tx, "BASKET_MADE", input);
    const journal: JournalLine[] = [];
    let total = 0, expiry: string | null = null;

    for (const [i, line] of input.lines.entries()) {
      const [item] = await tx`
        select id, code, name, is_stocked, identity, base_uom_id, fn_qty_on_hand(company_id, id, ${locationId})::float as on_hand
          from item where id = ${line.itemId} and company_id = ${companyId}`;
      if (!item) throw new Error("Something in this basket is no longer in Products. Take it out of the list.");
      if (item.id === doc.basket.id) throw new Error("A basket cannot be put inside itself.");
      if (!item.is_stocked) throw new Error(`${item.name} is a service, not goods on a shelf, so it cannot go in a basket.`);
      if (item.identity !== "NONE") throw new Error(`${item.name} is sold by its IMEI or serial number, so it cannot go in a basket. Sell it on its own line beside the basket.`);
      const pack = await packFactor(tx, item.id, line.uomId, item.base_uom_id);
      const qty = round4(line.qty * pack.factor * input.qty);
      if (item.on_hand < qty) throw new Error(`Not enough ${item.name}: ${qty} needed, ${item.on_hand} here. Lower the number of baskets, or receive the goods first.`);
      const picks = input.freshUntil ? await freshBatches(tx, companyId, item as never, locationId, qty, input.freshUntil) : undefined;
      const plan = await planFifoConsumption(tx, companyId, item.id, locationId, qty, false, undefined, picks);
      total = round4(total + plan.totalCost);
      const [docLine] = await tx`
        insert into document_line (company_id, document_id, line_no, item_id, location_id, entered_qty, entered_uom_id, conversion_factor,
                                   base_qty, unit_price, net_amount, gross_amount, is_packing)
        values (${companyId}, ${doc.id}, ${i + 2}, ${item.id}, ${locationId}, ${-round4(line.qty * input.qty)}, ${pack.uomId}, ${pack.factor},
                ${-qty}, ${plan.unitCost}, ${-plan.totalCost}, ${-plan.totalCost}, ${!!line.isPacking})
        returning id`;
      const [out] = await tx`
        insert into stock_movement (company_id, item_id, location_id, movement_date, qty, unit_cost, total_cost, document_id, document_line_id)
        values (${companyId}, ${item.id}, ${locationId}, ${docDate}::date, ${-qty}, ${plan.unitCost}, ${-plan.totalCost}, ${doc.id}, ${docLine.id})
        returning id`;
      // No expense: the goods are still ours, inside the basket.
      await recordFifoConsumption(tx, companyId, out.id, plan);
      for (const c of await stockCredits(tx, companyId, item.id, locationId, plan)) {
        journal.push({ accountId: c.accountId, amount: -c.amount, locationId, memo: line.isPacking ? "Packing" : "Goods" });
      }
      const [first] = await tx`select to_char(min(expiry_date), 'YYYY-MM-DD') as d from stock_lot where id = any(${plan.draws.map((d) => d.lotId)})`;
      if (first.d && (!expiry || first.d < expiry)) expiry = first.d as string;
    }

    const each = round4(total / input.qty), { basket } = doc;
    const [docLine] = await tx`
      insert into document_line (company_id, document_id, line_no, item_id, location_id, entered_qty, entered_uom_id, base_qty, unit_price, net_amount, gross_amount, batch_no, expiry_date)
      values (${companyId}, ${doc.id}, 1, ${basket.id}, ${locationId}, ${input.qty}, ${basket.base_uom_id}, ${input.qty}, ${each}, ${total}, ${total}, ${doc.docNo}, ${expiry})
      returning id`;
    const [made] = await tx`
      insert into stock_movement (company_id, item_id, location_id, movement_date, qty, unit_cost, total_cost, document_id, document_line_id, batch_no, expiry_date)
      values (${companyId}, ${basket.id}, ${locationId}, ${docDate}::date, ${input.qty}, ${each}, ${total}, ${doc.id}, ${docLine.id}, ${doc.docNo}, ${expiry})
      returning id`;
    await createFifoLot(tx, companyId, basket.id, locationId, docDate, each, input.qty, made.id, { batchNo: doc.docNo, expiryDate: expiry });
    // Something inside expires, so the basket does: the expiry pages read this.
    if (expiry) await tx`update item set tracks_expiry = true where id = ${basket.id} and not tracks_expiry`;
    const [acct] = await tx`select fn_stock_account(${companyId}, ${basket.id}, ${locationId}) as a`;
    journal.unshift({ accountId: acct.a, amount: total, locationId, memo: "Gift baskets" });
    const entryId = await writeJournal(tx, companyId, docDate, "BASKET_MADE", doc.id, `${doc.docNo} gift baskets bundled`, journal, locationId);
    // Its total stays 0, as for goods given free: it would be a cost, and lists show totals to people who may not see costs.
    await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;
    return { id: doc.id, docNo: doc.docNo, total, expiry };
  });
}

/**
 *   Dr Inventory (what comes back) / Dr damage, packing / Cr Inventory (baskets)
 *
 * What is inside is read from the making the baskets carry as their batch, never
 * from today's list, so a list changed since then changes nothing here. Each
 * thing comes back as the batch it was, with its own expiry and the day it was
 * first received. The baskets' cost is shared by what each thing left at, so a
 * bill that corrected it in between is carried back with the goods.
 */
export async function postBasketsOpened(input: BasketDoc & {
  /** Which making: the baskets' batch. */
  batchNo: string;
  /** Broken goods, and packing thrown away, in the item's own unit. */
  lost?: { itemId: string; qty: number }[];
}, outer?: TransactionSql) {
  return inTransaction(outer, async (tx) => {
    const { companyId, locationId, docDate, qty } = input;
    const doc = await basketDocument(tx, "BASKET_OPENED", input), { basket } = doc;
    const [making] = await tx`
      select d.id, b.base_qty::float as made from document d join document_line b on b.document_id = d.id and b.item_id = ${basket.id} and b.base_qty > 0
       where d.company_id = ${companyId} and d.doc_type = 'BASKET_MADE' and d.doc_no = ${input.batchNo} and d.reverses_document_id is null`;
    if (!making) throw new Error(`What is inside ${input.batchNo || "these baskets"} was not recorded, because they were not bundled here. Take them out with a stock adjustment, and put the goods back with another.`);
    const [here] = await tx`
      select to_char(expiry_date, 'YYYY-MM-DD') as expiry_date, sum(qty_remaining)::float as qty from v_stock_lot_open
       where company_id = ${companyId} and item_id = ${basket.id} and location_id = ${locationId} and batch_no = ${input.batchNo} group by expiry_date`;
    if (!here || here.qty < qty) throw new Error(`${here?.qty ?? 0} baskets of ${input.batchNo} are here, not ${qty}. Lower the number.`);
    const plan = await planFifoConsumption(tx, companyId, basket.id, locationId, qty, false, undefined, [{ batchNo: input.batchNo, expiryDate: here.expiry_date, qty }]);

    const inside = await tx`
      select l.id, l.item_id, l.is_packing, -l.base_qty::float as qty, -l.net_amount::float as value, i.name, i.base_uom_id,
             coalesce((select sum(o.base_qty) from document_line o join document od on od.id = o.document_id and od.status = 'POSTED' and od.doc_type = 'BASKET_OPENED'
                        where o.source_line_id = l.id), 0)::float as opened
        from document_line l join item i on i.id = l.item_id where l.document_id = ${making.id} and l.base_qty < 0 order by l.line_no`;
    const lost = new Map<string, number>();
    for (const l of input.lost ?? []) {
      if (!(l.qty >= 0)) throw new Error("Enter what is broken as a number.");
      if (!inside.some((c) => c.item_id === l.itemId)) throw new Error("Something marked broken is not in these baskets. Reload the page.");
      lost.set(l.itemId, round4(l.qty));
    }

    type Piece = { qty: number; cost: number; received: string; batchNo: string | null; expiryDate: string | null; lost: boolean; value: number };
    const back: { line: (typeof inside)[number]; pieces: Piece[] }[] = [];
    for (const line of inside) {
      let need = round4(line.qty / making.made * qty), skip = line.opened as number;
      const all = need, broken = lost.get(line.item_id) ?? 0;
      if (broken > all) throw new Error(`${all} ${line.name} are in these baskets, so ${broken} cannot be broken.`);
      const slices = await tx`
        select c.qty::float as qty, l.received_date, l.batch_no, to_char(l.expiry_date, 'YYYY-MM-DD') as expiry_date
          from stock_movement m join stock_lot_consumption c on c.stock_movement_id = m.id join stock_lot l on l.id = c.lot_id
         where m.document_line_id = ${line.id} order by l.expiry_date nulls first, l.received_date, l.created_at, l.id`;
      const pieces: Piece[] = [];
      // Baskets of one making are alike, so what each batch gave comes back in the order it went in.
      for (const s of slices) {
        const past = Math.min(skip, s.qty); skip = round4(skip - past);
        let take = round4(Math.min(need, s.qty - past)); need = round4(need - take);
        if (take <= 0) continue;
        // Each worth its product's average in that making: which basket got the dearer ones is not known.
        const at = { cost: line.value / line.qty, received: new Date(s.received_date).toISOString(), batchNo: s.batch_no, expiryDate: s.expiry_date, value: 0 };
        // The last ones are the broken ones.
        const good = round4(Math.min(take, Math.max(0, all - broken - pieces.reduce((t, p) => t + (p.lost ? 0 : p.qty), 0))));
        if (good > 0) pieces.push({ ...at, qty: good, lost: false });
        take = round4(take - good);
        if (take > 0) pieces.push({ ...at, qty: take, lost: true });
      }
      if (need > 0.0001) throw new Error(`More of ${input.batchNo} would be unbundled than was bundled. Reload the page.`);
      back.push({ line, pieces });
    }

    // Shared by what each went in at; by count when none of it cost anything.
    const every = back.flatMap((b) => b.pieces), worth = every.reduce((t, p) => t + p.qty * p.cost, 0);
    const whole = worth || every.reduce((t, p) => t + p.qty, 0);
    let left = plan.totalCost;
    every.forEach((p, i) => { p.value = i === every.length - 1 ? left : round4(plan.totalCost * p.qty * (worth ? p.cost : 1) / whole); left = round4(left - p.value); });

    const [docLine] = await tx`
      insert into document_line (company_id, document_id, line_no, item_id, location_id, entered_qty, entered_uom_id, base_qty, unit_price, net_amount, gross_amount, batch_no, expiry_date)
      values (${companyId}, ${doc.id}, 1, ${basket.id}, ${locationId}, ${-qty}, ${basket.base_uom_id}, ${-qty}, ${plan.unitCost}, ${-plan.totalCost}, ${-plan.totalCost}, ${input.batchNo}, ${here.expiry_date})
      returning id`;
    const [out] = await tx`
      insert into stock_movement (company_id, item_id, location_id, movement_date, qty, unit_cost, total_cost, document_id, document_line_id)
      values (${companyId}, ${basket.id}, ${locationId}, ${docDate}::date, ${-qty}, ${plan.unitCost}, ${-plan.totalCost}, ${doc.id}, ${docLine.id})
      returning id`;
    await recordFifoConsumption(tx, companyId, out.id, plan);
    const journal: JournalLine[] = [];
    const reasons = await tx`select id, code, account_id from foc_reason where company_id = ${companyId} and code in ('DAMAGED', 'PACKING')`;
    let lineNo = 1, loss = 0;
    for (const { line, pieces } of back) {
      const sum = (gone: boolean) => pieces.filter((p) => p.lost === gone).reduce((t, p) => ({ qty: round4(t.qty + p.qty), value: round4(t.value + p.value) }), { qty: 0, value: 0 });
      const write = async (s: { qty: number; value: number }, reason: string | null) => (await tx`
        insert into document_line (company_id, document_id, line_no, item_id, location_id, entered_qty, entered_uom_id, base_qty, unit_price, net_amount, gross_amount, source_line_id, foc_reason_id, is_packing)
        values (${companyId}, ${doc.id}, ${++lineNo}, ${line.item_id}, ${locationId}, ${s.qty}, ${line.base_uom_id}, ${s.qty}, ${reason ? 0 : round4(s.value / s.qty)}, ${s.value}, ${s.value}, ${line.id}, ${reason}, ${line.is_packing})
        returning id`)[0].id as string;
      const good = sum(false), gone = sum(true);
      if (good.qty > 0) {
        const id = await write(good, null);
        for (const p of pieces.filter((x) => !x.lost)) {
          const each = round4(p.value / p.qty);
          const [m] = await tx`
            insert into stock_movement (company_id, item_id, location_id, movement_date, qty, unit_cost, total_cost, document_id, document_line_id, batch_no, expiry_date)
            values (${companyId}, ${line.item_id}, ${locationId}, ${docDate}::date, ${p.qty}, ${each}, ${p.value}, ${doc.id}, ${id}, ${p.batchNo}, ${p.expiryDate})
            returning id`;
          await createFifoLot(tx, companyId, line.item_id, locationId, p.received, each, p.qty, m.id, p);
        }
        const [acct] = await tx`select fn_stock_account(${companyId}, ${line.item_id}, ${locationId}) as a`;
        journal.push({ accountId: acct.a, amount: good.value, locationId, memo: line.is_packing ? "Packing" : "Goods" });
      }
      if (gone.qty > 0) {
        const reason = reasons.find((r) => r.code === (line.is_packing ? "PACKING" : "DAMAGED"));
        if (!reason) throw new Error("No account is set for broken goods or packing. Set it on Stock adjustment, Setup.");
        await write(gone, reason.id as string);
        journal.push({ accountId: reason.account_id, amount: gone.value, locationId, memo: line.is_packing ? "Packing thrown away" : "Broken" });
        loss = round4(loss + gone.value);
      }
    }
    for (const c of await stockCredits(tx, companyId, basket.id, locationId, plan)) journal.push({ accountId: c.accountId, amount: -c.amount, locationId, memo: "Gift baskets" });
    const entryId = await writeJournal(tx, companyId, docDate, "BASKET_OPENED", doc.id, `${doc.docNo} gift baskets unbundled`, journal, locationId);
    await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;
    return { id: doc.id, docNo: doc.docNo, total: plan.totalCost, loss };
  });
}

// =========================================================================
// Stock transfers
// =========================================================================
//
// A move, not a transaction — no partner, no price. document.location_id is
// the source and to_location_id the destination (see migration 0005). Stock
// leaves at whatever it was already carried at, FIFO-consumed from the
// source same as any other issue, and reopens as a fresh lot at the
// destination at that same cost — a transfer moves stock, it doesn't
// reprice it. Normally posts nothing to the ledger: the default is one
// company-wide Inventory account regardless of location, so Dr and Cr would
// hit the same account and cancel out (same reasoning as Orders posting
// nothing — see the check constraint on document.status in migration
// 0005). Only when account_determination actually splits Inventory by
// location does moving value between warehouses need an entry to keep the
// balance sheet in step with where it physically sits.

export type TransferLine = {
  /** As typed, in `uomId`; unset, in the item's own unit. */
  itemId: string; qty: number; uomId?: string | null;
  /** A quantity already in the item's own unit, and the pack it was counted in. */
  entered?: { qty: number; uomId: string; factor: number };
  /** The invoice line a COD dispatch or return carries (0233). */
  sourceLineId?: string | null;
  /** The units moving, for a serial-tracked item. They arrive with their cost. */
  serials?: string[];
  /** The batches moving, chosen. Unset, the earliest expiry goes first. */
  batches?: BatchPick[];
  /** What one was sold to the other branch for (0309). It posts nothing: one company does not earn from itself. */
  branchPrice?: number | null;
};
export type TransferInput = {
  companyId: string;
  fromLocationId: string;
  toLocationId: string;
  /** The goods wait in this bin, on the way, until the receiver confirms them (0300, lib/transfers.ts). */
  transitLocationId?: string | null;
  /** Taken out of the bin again: only what this transfer put there. */
  broughtBy?: string | null;
  docDate: string;
  /**
   * Someone confirmed the goods physically exist at the source though the ERP
   * records fewer. Same rule as a delivery: without it a transfer of stock
   * that is not recorded is refused.
   */
  allowNegativeStock?: boolean;
  /**
   * Why the confirmer believes the goods are there when the books say they
   * are not. Required by the engine wherever the posting would create or
   * deepen negative stock — a confirmation without one is a click, not a
   * statement, and the difference between a delivery that is fine and a loss
   * nobody has noticed lives in this sentence.
   */
  negativeStockReason?: string | null;
  memo?: string | null;
  reference?: string | null;
  /** When stock actually arrived at the destination, if more precise than docDate. */
  receivedAt?: string | null;
  /** A COD dispatch or return (0233): the invoice, its customer, who carries it. */
  sourceDocumentId?: string | null;
  partnerId?: string | null;
  driverId?: string | null;
  courierId?: string | null;
  lines: TransferLine[];
};

export async function postStockTransfer(input: TransferInput, outer?: TransactionSql) {
  const typed = input.lines.filter((l) => l.qty > 0);
  if (typed.length === 0) throw new Error("A transfer needs at least one line");
  assertLines(typed);
  if (input.fromLocationId === input.toLocationId) throw new Error("Choose two different locations");

  return inTransaction(outer, async (tx) => {
    const { companyId, fromLocationId, docDate } = input;
    // Where the goods land now: the destination, or the bin they wait in until it confirms them.
    const toLocationId = input.transitLocationId ?? input.toLocationId;
    // Counted in the item's own unit from here; the document line keeps the pack it was typed in.
    const lines: TransferLine[] = [];
    for (const l of typed) {
      const [i] = l.uomId ? await tx`select base_uom_id from item where id = ${l.itemId}` : [];
      const pack = i ? await packFactor(tx, l.itemId, l.uomId, i.base_uom_id as string) : null;
      lines.push(!pack || pack.factor === 1 ? l
        : { ...l, qty: round4(l.qty * pack.factor), entered: { qty: l.qty, uomId: pack.uomId, factor: pack.factor } });
    }
    const receivedAt = input.receivedAt || docDate;
    const serialTrackedT = await serialTracking(tx, lines);
    assertSerials(lines, serialTrackedT, "transfer");

    /* Quarantine (0218) is entered and left on purpose. Releasing a unit to
       sale says it was checked and found good; moving one in says it was
       found faulty. Either is a statement somebody makes, so it carries
       their reason — the one record of why a phone that was refused at the
       door is now on the shelf. */
    const quarantineEnds = await tx`
      select id from location where id in (${fromLocationId}, ${toLocationId}) and is_quarantine`;
    if (quarantineEnds.length > 0 && !input.memo?.trim()) {
      throw new Error(
        quarantineEnds.some((q) => q.id === fromLocationId)
          ? "Say why this stock is being released from quarantine — what was checked, and by whom."
          : "Say why this stock is going into quarantine — what is wrong with it.");
    }

    const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
    const fiscalYear = fyRows[0]?.fy ?? null;
    if (!fiscalYear) throw noFiscalYear(docDate);

    const noRows = await tx`
      select fn_next_document_no(${companyId}, 'STOCK_TRANSFER', ${docDate}::date) as no`;
    const docNo = noRows[0].no;

    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
         location_id, to_location_id, currency, exchange_rate, status,
         net_total, tax_total, gross_total, memo, posted_at, reference,
         -- A transfer can go short like anything else that moves stock out,
         -- and it asked for a confirmation and a reason without keeping
         -- either. The shortage posted and the record of who agreed to it,
         -- and why, went nowhere.
         negative_stock_confirmed, negative_stock_confirmed_at,
         negative_stock_reason, source_document_id, partner_id, driver_id, courier_id, transit_location_id)
      values
        (${companyId}, 'STOCK_TRANSFER', ${docNo}, ${fiscalYear}, ${docDate}::date,
         ${docDate}::date, ${fromLocationId}, ${input.toLocationId}, 'MMK', 1, 'POSTED',
         0, 0, 0, ${input.memo ?? null}, now(), ${input.reference ?? null},
         ${input.allowNegativeStock === true},
         ${input.allowNegativeStock === true ? new Date().toISOString() : null},
         ${input.allowNegativeStock === true
           ? (input.negativeStockReason?.trim() || null) : null},
         ${input.sourceDocumentId ?? null}, ${input.partnerId ?? null},
         ${input.driverId ?? null}, ${input.courierId ?? null}, ${input.transitLocationId ?? null})
      returning id`;

    const journal: JournalLine[] = [];
    let lineNo = 0;
    let totalValue = 0;

    for (const line of lines) {
      lineNo++;

      const [item] = await tx`
        select id, code, name, is_stocked, base_uom_id from item where id = ${line.itemId}`;
      if (!item) throw new Error("Item not found");
      if (!item.is_stocked) throw new Error(`${item.code} (${item.name}) is not stocked and cannot be transferred`);

      const onHandRows = await tx`
        select fn_qty_on_hand(${companyId}, ${line.itemId}, ${fromLocationId}) as on_hand`;
      const onHand = Number(onHandRows[0].on_hand);
      // Both guards have to agree, as on a delivery: this one reads the
      // quantity, the planner reads the cost layers, and relaxing one without
      // the other either refuses a confirmed transfer or lets an unconfirmed
      // one through.
      /**
     * Going short needs a confirmation and a reason, together.
     *
     * Asked here, where the shortage is actually found, so it is asked of
     * every caller rather than of the screen. A caller that reaches the
     * engine directly — a script, an import, a resent request — meets the
     * same rule, and a line that turns out not to be short meets no rule at
     * all: the confirmation is required by the shortage, not by the flag.
     */
    if (onHand < line.qty
        && input.allowNegativeStock === true
        && !input.negativeStockReason?.trim()) {
      throw new Error(
        `${item.code} (${item.name}) is short at this location — ${onHand} on hand, ` +
        `${line.qty} going out. Say why the goods are there when the books say ` +
        `they are not: a confirmation without a reason records that somebody ` +
        `clicked, not what they knew.`
      );
    }

    if (onHand < line.qty && input.allowNegativeStock !== true) {
        throw new Error(
          `Not enough ${item.code} (${item.name}) at the source location — ` +
            `${onHand} on hand, ${line.qty} requested. Receive the goods first, or lower the quantity.`
        );
      }

      const units = serialTrackedT.has(line.itemId)
        ? await claimSerials(tx, companyId, line.itemId, fromLocationId, line.serials ?? [])
        : undefined;
      const plan = await planFifoConsumption(
        tx, companyId, line.itemId, fromLocationId, line.qty,
        !units && input.allowNegativeStock === true, units?.map((u) => u.lotId), line.batches, input.broughtBy
      );
      const unitCost = plan.unitCost;
      const totalCost = plan.totalCost;
      totalValue += totalCost;

      const [docLine] = await tx`
        insert into document_line
          (company_id, document_id, line_no, item_id, location_id,
           entered_qty, entered_uom_id, conversion_factor, base_qty, unit_price, net_amount, gross_amount, branch_price, source_line_id)
        values
          (${companyId}, ${doc.id}, ${lineNo}, ${line.itemId}, ${fromLocationId},
           ${line.entered?.qty ?? line.qty}, ${line.entered?.uomId ?? item.base_uom_id}, ${line.entered?.factor ?? 1}, ${line.qty}, ${unitCost}, ${totalCost}, ${totalCost},
           ${line.branchPrice ?? null}, ${line.sourceLineId ?? null})
        returning id`;

      // Both halves name the same line: one transfer line is one movement
      // out and one in, and reading either back should find the line that
      // asked for it.
      const [outMovement] = await tx`
        insert into stock_movement
          (company_id, item_id, location_id, movement_date, qty, unit_cost, total_cost,
           document_id, document_line_id)
        values
          (${companyId}, ${line.itemId}, ${fromLocationId}, ${docDate}::date,
           ${-line.qty}, ${unitCost}, ${-totalCost}, ${doc.id}, ${docLine.id})
        returning id`;
      const consumptionIds = await recordFifoConsumption(tx, companyId, outMovement.id, plan);
      if (units) {
        await recordSerialIssues(tx, companyId, outMovement.id, units, consumptionIds, null);
      }
      // The source warehouse goes negative exactly as it would on a delivery,
      // so the shortfall lands on the same worklist and is reconciled the
      // same way.
      // A transfer expenses nothing: the goods are at the destination. Null
      // account, and the warehouse they went to, so the real cost can be put
      // on that shelf rather than charged out.
      await recordNegativeStock(tx, companyId, doc.id, line.itemId, fromLocationId, plan,
        null, toLocationId);

      const [inMovement] = await tx`
        insert into stock_movement
          (company_id, item_id, location_id, movement_date, qty, unit_cost, total_cost,
           document_id, document_line_id)
        values
          (${companyId}, ${line.itemId}, ${toLocationId}, ${docDate}::date,
           ${line.qty}, ${unitCost}, ${totalCost}, ${doc.id}, ${docLine.id})
        returning id`;
      // Named units arrive one layer each, at the cost each left at — an
      // averaged layer would blur two phones that cost different amounts.
      if (units) {
        for (const [i, u] of units.entries()) {
          const lotId = await createFifoLot(tx, companyId, line.itemId, toLocationId, receivedAt,
            plan.draws[i].unitCost, 1, inMovement.id);
          await moveSerialsTo(tx, companyId, [u.serialId], lotId,
            { kind: "TRANSFER", documentId: doc.id, from: fromLocationId, to: toLocationId });
        }
      } else {
        // Dated goods keep their batch and expiry on the new shelf: one layer per batch that left.
        const lots = await tx`
          select id, batch_no, to_char(expiry_date, 'YYYY-MM-DD') as expiry_date from stock_lot
           where id = any(${plan.draws.map((d) => d.lotId)}) and (batch_no is not null or expiry_date is not null)`;
        const dated = new Map(lots.map((l) => [l.id as string, l]));
        const groups = new Map<string, { batchNo: string | null; expiryDate: string | null; qty: number; cost: number }>();
        for (const d of plan.draws) {
          const l = dated.get(d.lotId);
          if (!l) continue;
          const g = groups.get(`${l.batch_no}|${l.expiry_date}`) ?? { batchNo: l.batch_no, expiryDate: l.expiry_date, qty: 0, cost: 0 };
          g.qty = round4(g.qty + d.qty); g.cost += d.qty * d.unitCost;
          groups.set(`${l.batch_no}|${l.expiry_date}`, g);
        }
        const plain = round4(line.qty - [...groups.values()].reduce((n, g) => n + g.qty, 0));
        const plainCost = totalCost - [...groups.values()].reduce((n, g) => n + g.cost, 0);
        for (const g of groups.values()) {
          await createFifoLot(tx, companyId, line.itemId, toLocationId, receivedAt, round4(g.cost / g.qty), g.qty, inMovement.id, g);
        }
        if (plain > 0) {
          await createFifoLot(tx, companyId, line.itemId, toLocationId, receivedAt,
            groups.size ? round4(plainCost / plain) : unitCost, plain, inMovement.id);
        }
      }

      const [toAcct] = await tx`select fn_stock_account(${companyId}, ${line.itemId}, ${toLocationId}) as a`;
      // Both sides are always posted, even when the two warehouses share one
      // Inventory account. On a company-wide ledger that pair is a genuine
      // no-op — debit and credit the same account — and it used to be skipped
      // for exactly that reason. It stopped being a no-op when journal lines
      // started carrying the branch: the value really does leave one branch's
      // inventory and arrive in another's, and skipping the entry left the
      // sending branch's balance sheet holding stock it no longer has while
      // the receiving branch showed none of what it received.
      //
      // The two lines cannot collapse into nothing: consolidate() keys on
      // location as well as account, and postStockTransfer refuses a transfer
      // whose two locations are the same, so they always survive as a pair.
      journal.push({ accountId: toAcct.a, amount: totalCost, locationId: toLocationId });
      for (const c of await stockCredits(tx, companyId, line.itemId, fromLocationId, plan)) {
        journal.push({ accountId: c.accountId, amount: -c.amount, locationId: fromLocationId });
      }
    }

    const entryId = journal.length > 0
      ? await writeJournal(tx, companyId, docDate, "STOCK_TRANSFER", doc.id, `${docNo} stock transfer`, journal)
      : null;

    const absValue = round4(Math.abs(totalValue));
    await tx`
      update document set journal_entry_id = ${entryId}, net_total = ${absValue}, gross_total = ${absValue}
       where id = ${doc.id}`;

    return { id: doc.id as string, docNo: docNo as string };
  });
}

// =========================================================================
// Returns
// =========================================================================
//
// One document each, not a receipt plus a separate credit note — goods and
// money move back together, since that is how a small distributor's return
// actually happens. Cost and price are reversed independently, exactly
// mirroring how the original sale posted them independently: the stock side
// moves at the newest open lot's cost (estimateCurrentCost — a return has
// no purchase price of its own to draw on), the revenue/payable side moves
// at whatever this return says the price was. They are allowed to differ.

export type ReturnLine = {
  itemId: string;
  qty: number;
  unitPrice: number;
  /**
   * The tax the line being reversed was charged. A return has to give the tax
   * back with the money: credit the net only and the customer is out of
   * pocket by the tax on goods they no longer have, while the company keeps
   * tax it never earned. The caller passes the code off the invoice line.
   */
  taxCodeId?: string | null;
  focReasonId?: string | null;
  /** The exact units coming back (or going back), for a serial-tracked item. */
  serials?: string[];
  /** The unit `qty` and `unitPrice` are in. Left unset it is the item's own unit. */
  uomId?: string | null;
  /** Set by returnInBaseUnits: the line as typed, kept for the document line. */
  entered?: { qty: number; uomId: string; factor: number };
  /**
   * Purchase returns: the line of the source receipt these goods go back
   * against. Named for units refused on arrival (D-P7), so the return knows
   * whether the supplier is replacing them — then the order expects them
   * again (0220) and the return clears GR/IR even once the receipt is billed,
   * because the supplier owes goods, not money.
   */
  sourceLineId?: string | null;
};
export type ReturnInput = {
  /**
   * The currency the prices are in, and kyat per unit of it. Purchases only:
   * a yuan bill is entered in yuan and posted in kyat at this rate (or the
   * rate on file for the day). Left unset, everything is in kyat.
   */
  currency?: string | null;
  exchangeRate?: number | null;
  companyId: string;
  partnerId: string;
  locationId: string;
  docDate: string;
  memo?: string | null;
  reference?: string | null;
  /** The original sales/purchase invoice, if this return is against one. */
  sourceDocumentId?: string | null;
  /** When returned stock actually came back in, if more precise than docDate — purchase returns ignore this, they only remove stock. */
  receivedAt?: string | null;
  /** Prices already contain the tax, as on the invoice being reversed. */
  priceIncludesTax?: boolean;
  /**
   * Sales returns only (docs/06 D-P7): the goods came back faulty. They go to
   * the branch's quarantine (0218) instead of the shelf, where nothing can
   * sell them again, until a return sends them to the supplier under its
   * warranty or they are written off. The reason is kept on the return.
   */
  faulty?: { reason: string } | null;
  lines: ReturnLine[];
};

/**
 * Goods come back in, and the customer owes less.
 *
 *   Dr Inventory     / Cr Cost of Goods Sold  (stock returns, at today's cost)
 *   Dr Sales Returns / Cr Accounts Receivable (revenue reversed, at the line price)
 */
// ------------------------------------------------------- credit / debit --
//
// An invoice is wrong by 20,000 and nothing is coming back: the price was
// agreed differently, a short delivery was billed in full, a discount was
// settled after the fact. Amending the invoice is right for a recording
// error and wrong once the customer holds a printed one — their copy would
// disagree with the books, and the reduction is expected to be its own dated
// paper.
//
// Value only. Neither note touches stock, which is the whole point: goods
// coming back is a return, and returns already exist.
//
//   CREDIT_NOTE   Dr Sales Return     / Cr Accounts Receivable
//   DEBIT_NOTE    Dr Accounts Payable / Cr Purchase Return
//
// The invoice is never edited. What it still owes is derived, and these join
// the same subtraction a return already makes.

/**
 * RETURN is for goods the customer kept or destroyed. Goods physically
 * coming back is a sales or purchase return, which moves the stock and its
 * cost — a note standing in for one would leave the warehouse right and the
 * books wrong.
 */
export type NoteCategory =
  | "RETURN" | "BILLING_ERROR" | "CANCELLATION" | "DISCOUNT" | "OTHER";

export type NoteInput = {
  /**
   * The currency the prices are in, and kyat per unit of it. Purchases only:
   * a yuan bill is entered in yuan and posted in kyat at this rate (or the
   * rate on file for the day). Left unset, everything is in kyat.
   */
  currency?: string | null;
  exchangeRate?: number | null;
  companyId: string;
  partnerId: string;
  docDate: string;
  /** The invoice being reduced. Required: a note against nothing is a
   *  journal entry, and this app already has one of those. */
  sourceDocumentId: string;
  /** What to take off, before tax. */
  amount: number;
  /** The tax the original line carried, so the note gives that back too. */
  taxCodeId?: string | null;
  /**
   * Which kind of correction this is. Categorised as well as written,
   * because the sentence answers one note and a category answers a year:
   * how much went back as billing errors, how much was given away as
   * goodwill, whether one customer's account is mostly corrections.
   */
  category: NoteCategory;
  /** And why, in words. A category is not an explanation. Required — a tax
   *  office reads this, and so does whoever finds the note in a year. */
  reason: string;
  memo?: string | null;
  reference?: string | null;
};

async function _postNote(
  tx: TransactionSql,
  kind: "CREDIT_NOTE" | "DEBIT_NOTE",
  input: NoteInput,
) {
  const { companyId, partnerId, docDate } = input;
  const isCredit = kind === "CREDIT_NOTE";
  const against = isCredit ? "SALES_INVOICE" : "PURCHASE_INVOICE";

  const categories: NoteCategory[] =
    ["RETURN", "BILLING_ERROR", "CANCELLATION", "DISCOUNT", "OTHER"];
  if (!categories.includes(input.category)) {
    throw new Error("Say which kind of correction this is");
  }
  if (!input.reason?.trim()) {
    throw new Error(
      `A ${isCredit ? "credit" : "debit"} note has to say why the invoice is ` +
      `being reduced. It is the only part of this document that explains itself.`
    );
  }

  const scale = await currencyScale(tx, companyId);
  // A note on a yuan bill is written in yuan and taken off at the bill's rate.
  const [srcFx] = await tx`
    select currency, exchange_rate from document where id = ${input.sourceDocumentId}`;
  const fx: Fx | null = srcFx && srcFx.currency !== "MMK"
    ? { currency: srcFx.currency, rate: Number(srcFx.exchange_rate) } : null;
  const amount = roundMoney(toBase(input.amount, fx), scale);
  if (!(amount > 0)) throw new Error("A note has to reduce the invoice by something");

  const source = await requireSource(tx, {
    id: input.sourceDocumentId,
    companyId,
    partnerId,
    expect: [against],
    role: isCredit ? "invoice this credit note reduces" : "bill this debit note reduces",
  });
  /* A note on an opening balance (owner, 2026-12-20) corrects a figure brought
     in from the old books, not this period's trading: its other side is
     Opening Balance Equity, where that figure's other side went, never Sales
     or Purchase Returns. The opening carried no tax, so the note carries none. */
  const [fromOpening] = await tx`
    select fn_system_account(${companyId}, 'OPENING_BALANCE_EQUITY') as obe from document
     where id = ${input.sourceDocumentId} and opening_batch_id is not null`;
  if (fromOpening && input.taxCodeId) throw new Error("An opening balance carried no tax, so a note on it takes none off. Choose no tax.");

  const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
  const fiscalYear = fyRows[0]?.fy ?? null;
  if (!fiscalYear) throw noFiscalYear(docDate);

  /* Tax comes off with the money it was charged on. Resolved at the note's
     own date, like every other rate in this engine — a note written in
     October against a September invoice uses October's rate only if that is
     what the caller names, and names the invoice's code when it means to
     reverse what was charged. */
  const { byId: rates, none: noTax } = await loadTaxRates(tx, companyId, docDate);
  const rate = input.taxCodeId ? rates.get(input.taxCodeId) : noTax;
  if (input.taxCodeId && !rate) throw new Error(taxNotEffective(docDate));
  const tax = rate ? roundMoney((amount * rate.rate) / 100, scale) : 0;
  const gross = roundMoney(amount + tax, scale);

  /* How far the note may go: past what is still owed, up to what is left of
     the invoice after earlier returns and notes. Already paid, the other side
     is owed the difference, which leaves the invoice below zero exactly as a
     return does; Refund pays it out (refundableOnReturn for a customer,
     refundableOnDebitNote for a supplier). Beyond the invoice's own value it
     is not a reduction of this invoice at all. A foreign-currency bill stops
     at what is owed: its refund would need a rate of its own. */
  const [left] = await tx`
    select d.currency, d.gross_total - coalesce((
             select sum(rr.gross_total) from document rr
              where fn_current_document(rr.source_document_id) = fn_current_document(d.id)
                and rr.doc_type in ('SALES_RETURN', 'CREDIT_NOTE', 'PURCHASE_RETURN', 'DEBIT_NOTE') and rr.status = 'POSTED'
                and rr.reversed_by_document_id is null and rr.reverses_document_id is null), 0) as v
      from document d where d.id = ${input.sourceDocumentId}`;
  const [open] = await tx`
    select outstanding from v_open_item where document_id = ${input.sourceDocumentId}`;
  const owed = isCredit || left?.currency === "MMK"
    ? Number(left?.v ?? 0) : Number(open?.outstanding ?? 0);
  if (gross > owed + 0.0001) {
    throw new Error(
      isCredit || left?.currency === "MMK"
        ? `${source.doc_no} has ${Math.round(owed).toLocaleString("en-US")} left after earlier returns and notes, ` +
          `and this note is for ${Math.round(gross).toLocaleString("en-US")}. Reduce the note.`
        : `${source.doc_no} has ${Math.round(owed).toLocaleString("en-US")} still owing and ` +
          `this note is for ${Math.round(gross).toLocaleString("en-US")}. A note on a foreign-currency ` +
          `bill cannot take it below nothing — reduce the note.`
    );
  }

  const noRows = await tx`
    select fn_next_document_no(${companyId}, ${kind}, ${docDate}::date) as no`;
  const docNo = noRows[0].no;

  // The invoice's own warehouse, so the note lands on the same branch in
  // every location-filtered report as the invoice it reduces.
  const [src] = await tx`
    select location_id from document where id = ${input.sourceDocumentId}`;
  const noteLocation = (src?.location_id as string | null) ?? null;

  const [doc] = await tx`
    insert into document
      (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
       partner_id, location_id, currency, exchange_rate, status,
       net_total, tax_total, gross_total, memo, posted_at, reference,
       source_document_id, adjustment_reason)
    values
      (${companyId}, ${kind}, ${docNo}, ${fiscalYear}, ${docDate}::date, ${docDate}::date,
       ${partnerId}, ${noteLocation}, ${fx?.currency ?? "MMK"}, ${fx?.rate ?? 1}, 'POSTED',
       ${amount}, ${tax}, ${gross},
       -- The reason is the document. Kept in memo so every list, the history
       -- log and the printed note carry it without a column of its own.
       ${input.reason.trim()}, now(), ${input.reference ?? null},
       ${input.sourceDocumentId}, ${input.category})
    returning id`;

  const journal: JournalLine[] = [];

  if (isCredit) {
    /* An invoice whose goods have not all gone still holds part of its price
       in Billed Not Delivered (0191). That part was never a sale, so the note
       takes it off there first — spread over the lines by what each still
       holds, so later deliveries release correspondingly less — and only the
       rest is given back from revenue. */
    const held = await tx`
      select r.invoice_line_id, (array_agg(r.revenue_account_id))[1] as revenue_account_id, sum(r.net) as net
        from sales_revenue_deferred r
        join document rd on rd.id = r.document_id and rd.status = 'POSTED'
        join document_line dl on dl.id = r.invoice_line_id
       where dl.document_id = ${input.sourceDocumentId}
       group by r.invoice_line_id
      having sum(r.qty) > 0 and sum(r.net) > 0`;
    const heldNet = round4(held.reduce((t, h) => t + Number(h.net), 0));
    const fromHeld = Math.min(amount, heldNet);
    if (fromHeld > 0) {
      let left = fromHeld;
      held.forEach((h, i) => {
        const share = i === held.length - 1 ? round4(left) : round4(fromHeld * Number(h.net) / heldNet);
        left = round4(left - share);
        (h as Record<string, unknown>).share = share;
      });
      // A discount keeps the sale at its price and adds to what was allowed
      // off it, so the delivery releases the same Sales and more Sales
      // Discounts; any other note lowers what the delivery releases as sale.
      const asDiscount = input.category === "DISCOUNT";
      for (const h of held) {
        const share = Number((h as Record<string, unknown>).share);
        if (share === 0) continue;
        await tx`
          insert into sales_revenue_deferred
            (company_id, invoice_line_id, document_id, qty, net, discount, revenue_account_id)
          values (${companyId}, ${h.invoice_line_id}, ${doc.id}, 0, ${-share}, ${asDiscount ? share : 0}, ${h.revenue_account_id})`;
      }
      const bnd = await tx`select fn_system_account(${companyId}, 'BILLED_NOT_DELIVERED') as a`;
      journal.push({ accountId: bnd[0].a, amount: round4(fromHeld) });
    }
    // Revenue given back, tax given back, and the customer owes less. A
    // discount agreed after the sale is a discount, shown with the invoice's
    // own (Sales Discounts, Option B: sales stay gross); every other note is
    // a return of revenue.
    const ret = fromOpening ? [{ a: fromOpening.obe }]
      : input.category === "DISCOUNT"
      ? await tx`select fn_system_account(${companyId}, 'SALES_DISCOUNT_ALLOWED') as a`
      : await tx`select fn_resolve_account_for_item(${companyId}, 'SALES_RETURN', null) as a`;
    if (round4(amount - fromHeld) !== 0) journal.push({ accountId: ret[0].a, amount: round4(amount - fromHeld) });
    if (tax !== 0 && rate) {
      journal.push({ accountId: taxAccountFor(rate, "output"), amount: tax });
    }
    const ar = await tx`
      select fn_resolve_control_account(${companyId}, 'AR_CONTROL', ${partnerId}) as a`;
    journal.push({ accountId: ar[0].a, amount: -gross, partnerId });
  } else {
    // We owe the supplier less, and the cost — and the tax we claimed on it —
    // comes back off.
    const ap = await tx`
      select fn_resolve_control_account(${companyId}, 'AP_CONTROL', ${partnerId}) as a`;
    journal.push({ accountId: ap[0].a, amount: gross, partnerId,
                   ...(fx ? { currency: fx.currency, fcAmount: toFc(gross, fx) } : {}) });
    const [pol] = await tx`select purchase_discount_policy as p from company where id = ${companyId}`;
    if (fromOpening) {
      journal.push({ accountId: fromOpening.obe as string, amount: -amount });
    } else if (input.category === "DISCOUNT" && pol?.p !== "GROSS") {
      // NET: a discount after billing is still a lower cost for those goods.
      for (const jl of await discountOffBill(tx, {
        companyId, billId: input.sourceDocumentId, noteId: doc.id as string, docDate,
        locationId: noteLocation, amount, scale, reason: `${docNo}: ${input.reason.trim()}`,
      })) journal.push(jl);
    } else {
      // GROSS: a discount the supplier allows after billing lands where the
      // bill's own discounts do (Purchase Discounts); any other correction is
      // a return of cost.
      const ret = input.category === "DISCOUNT"
        ? await tx`select fn_system_account(${companyId}, 'PURCHASE_DISCOUNT_RECEIVED') as a`
        : await tx`select fn_resolve_account_for_item(${companyId}, 'PURCHASE_RETURN', null) as a`;
      journal.push({ accountId: ret[0].a, amount: -amount });
    }
    if (tax !== 0 && rate) {
      journal.push({ accountId: taxAccountFor(rate, "input"), amount: -tax });
    }
  }

  const entryId = await writeJournal(
    tx, companyId, docDate, kind, doc.id,
    `${docNo} ${isCredit ? "credit note" : "debit note"} against ${source.doc_no}`,
    journal, noteLocation,
  );
  await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;

  return { id: doc.id as string, docNo, against: source.doc_no as string, gross };
}

/**
 * A supplier's discount on a bill already posted, under the NET method: it
 * lowers what those goods cost, so it goes where the goods are now — exactly
 * the walk a bill's own price correction takes (adjustReceiptCost). On the
 * shelf it comes off stock; sold, off cost of sales, on the account the sale
 * charged (Goods Shipped Not Invoiced included); moved, it follows them.
 *
 * Spread over the bill's lines by what each put on stock, then over each
 * line's receipt lines by quantity, both to the exact amount. A service line's
 * share comes off its expense. Goods not yet received have no lot to lower,
 * so their share goes to Purchase Price Variance, where a difference with no
 * goods behind it belongs. Credits only: the posted bill is not touched.
 */
async function discountOffBill(tx: TransactionSql, input: {
  companyId: string; billId: string; noteId: string; docDate: string;
  locationId: string | null; amount: number; scale: number; reason: string;
}): Promise<JournalLine[]> {
  const { companyId, billId, amount, scale } = input;
  const lines = await tx`
    select dl.id, dl.item_id, dl.source_line_id, dl.entered_uom_id, dl.location_id, i.is_stocked,
           coalesce(dl.stock_cost, dl.net_amount
             + coalesce(dl.discount_amount, 0) + coalesce(dl.invoice_discount_amount, 0)) as cost
      from document_line dl join item i on i.id = dl.item_id
     where dl.document_id = ${billId}
     order by dl.line_no`;
  const shares = spreadByWeight(amount, lines.map((l) => Number(l.cost)), scale);
  // The receipt lines that brought the bill's goods in, in one read: the ones
  // its lines were billed from, any receipt raised from this bill, and the
  // receipt the bill as a whole was raised from.
  const sourced = lines.map((l) => l.source_line_id).filter(Boolean) as string[];
  const receiptLines = await tx`
    select rl.id, rl.item_id, rl.base_qty, r.id as receipt_id,
           (r.source_document_id = ${billId}
            or r.id = (select source_document_id from document where id = ${billId})) as whole
      from document r join document_line rl on rl.document_id = r.id
     where r.doc_type = 'GOODS_RECEIPT' and r.status = 'POSTED'
       and (r.source_document_id = ${billId}
            or r.id = (select source_document_id from document where id = ${billId})
            or r.id in (select document_id from document_line where id = any(${sourced})))
     order by r.posting_date, rl.line_no`;
  const journal: JournalLine[] = [];
  const billed: { receiptLineId: string; qty: number; newUnitCost: number; heldValue: number }[] = [];
  let expensed = 0;
  // Bill lines whose goods have not arrived: the discount waits in GR/IR with
  // the bill's own debit, and lowers what the goods are received at.
  const waiting: { line: { id: string; item_id: string; location_id: string | null; entered_uom_id: string }; share: number }[] = [];

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const share = shares[i];
    if (share === 0) continue;
    if (!l.is_stocked) {
      const [x] = await tx`select fn_resolve_account_for_item(${companyId}, 'COGS', ${l.item_id}) as a`;
      journal.push({ accountId: x.a, amount: -share, locationId: input.locationId });
      expensed = round4(expensed + share);
      continue;
    }
    const receipt = receiptLines.filter((r) =>
      r.item_id === l.item_id && (r.id === l.source_line_id || r.whole));
    // ponytail: a line part-received takes its whole share onto the units that
    // arrived (right in total, early per unit); split by qty if that matters.
    if (receipt.length === 0) { waiting.push({ line: l as never, share }); continue; }
    const parts = spreadByWeight(share, receipt.map((r) => Number(r.base_qty)), 4);
    receipt.forEach((r, k) => {
      if (parts[k] === 0) return;
      // A difference of exactly minus the part: one unit at it, nothing held.
      billed.push({ receiptLineId: r.id as string, qty: 1, newUnitCost: -parts[k], heldValue: 0 });
    });
  }

  const moved = billed.length ? await adjustReceiptCost(tx, {
    companyId, documentId: input.noteId, docDate: input.docDate,
    locationId: input.locationId as string, reason: input.reason, billed,
  }) : { journal: [], toInventory: 0, toCogs: 0 };
  for (const jl of moved.journal) journal.push(jl);

  /* Not yet received: the bill debited GR/IR at the full cost, so the
     discount comes off GR/IR, and is recorded against the bill line (a note
     line of zero quantity) so the receipt raised from the bill values the
     goods net of it and clears GR/IR exactly (_postGoodsReceipt). */
  let held = 0;
  if (waiting.length) {
    const [bill] = await tx`select partner_id from document where id = ${billId}`;
    let n = 0;
    for (const w of waiting) {
      await tx`
        insert into document_line
          (company_id, document_id, line_no, item_id, location_id, entered_qty, entered_uom_id,
           conversion_factor, base_qty, unit_price, net_amount, gross_amount, source_line_id)
        values (${companyId}, ${input.noteId}, ${++n}, ${w.line.item_id}, ${w.line.location_id},
                0, ${w.line.entered_uom_id}, 1, 0, 0, ${w.share}, ${w.share}, ${w.line.id})`;
      held = round4(held + w.share);
    }
    const [grir] = await tx`select fn_system_account(${companyId}, 'GRIR_CLEARING') as a`;
    journal.push({ accountId: grir.a, amount: -held, partnerId: bill.partner_id, locationId: input.locationId });
  }

  // Whatever is left found no lot to lower: received before lots were tracked.
  const rest = round4(amount - expensed - held + moved.toInventory + moved.toCogs);
  if (rest !== 0) {
    const [pv] = await tx`select fn_system_account(${companyId}, 'PURCHASE_PRICE_VARIANCE') as a`;
    journal.push({ accountId: pv.a, amount: -rest, locationId: input.locationId });
  }
  return journal;
}

/** Sales side: the customer owes less, and no goods came back. */
export async function postCreditNote(input: NoteInput, tx?: TransactionSql) {
  return inTransaction(tx, (t) => _postNote(t, "CREDIT_NOTE", input));
}

/** Purchase side: we owe the supplier less, and no goods went back. */
export async function postDebitNote(input: NoteInput, tx?: TransactionSql) {
  return inTransaction(tx, (t) => _postNote(t, "DEBIT_NOTE", input));
}

/**
 * The units a customer is bringing back: locked, sold, sold to them, and —
 * where a sale is named — sold on that sale. Each comes back at the cost it
 * left at, read off the slice it left on, so a returned phone is worth what
 * it was worth and no other phone's cost moves.
 */
async function unitsComingBack(
  tx: TransactionSql, companyId: string, partnerId: string,
  sourceDocumentId: string | null | undefined, itemId: string, serials: string[],
) {
  const out: { serialId: string; unitCost: number; consumptionId: string | null; held: boolean;
                baseCost: number; landed: number }[] = [];
  for (const raw of serials) {
    const sn = raw.trim();
    const [s] = await tx`
      select id from stock_serial
       where company_id = ${companyId} and (serial_no = ${sn} or imei2 = ${sn}) for update`;
    if (!s) throw new Error(`${sn} was never received here.`);
    const [st] = await tx`
      select status, item_id, customer_id, out_document_id, out_doc_no, stock_lot_id, unit_cost
        from v_stock_serial where serial_id = ${s.id}`;
    if (st.status !== "SOLD") {
      throw new Error(`${sn} is not out with a customer, so it cannot be returned by one.`);
    }
    if (st.item_id !== itemId) throw new Error(`${sn} is not the item on this line.`);
    if (st.customer_id !== partnerId) {
      throw new Error(`${sn} was sold to a different customer, on ${st.out_doc_no}.`);
    }
    if (sourceDocumentId) {
      const [same] = await tx`
        select 1 as yes from document d
         where d.id = ${st.out_document_id}
           and (d.id = ${sourceDocumentId} or d.lifecycle_owner_id = ${sourceDocumentId}
                or d.id = (select source_document_id from document where id = ${sourceDocumentId}))`;
      if (!same) throw new Error(`${sn} was sold on ${st.out_doc_no}, not on the sale named here.`);
    }
    const [cost] = await tx`
      select c.id, c.unit_cost from stock_serial_issue si
        join stock_lot_consumption c on c.id = si.consumption_id
       where si.serial_id = ${s.id} and si.lot_id = ${st.stock_lot_id}
         and fn_serial_issue_stands(si.stock_movement_id)
       order by si.created_at desc limit 1`;
    // Plus any landed cost put on this phone after it left: it sits where the
    // phone's own cost sits, so the return takes it back with the rest.
    const landed = cost ? await landedOn(tx, cost.id as string) : 0;
    // Delivered and never invoiced: its cost is still in 1090, not in cost of
    // sales, so that is where the return takes it from.
    const [held] = cost ? await tx`
      select 1 as yes from v_delivery_cost_unclaimed where consumption_id = ${cost.id}` : [];
    const baseCost = Number(cost?.unit_cost ?? st.unit_cost);
    out.push({ serialId: s.id as string, unitCost: round4(baseCost + landed),
               consumptionId: (cost?.id as string) ?? null, held: Boolean(held), baseCost, landed });
  }
  return out;
}

export async function postSalesReturn(input: ReturnInput, outer?: TransactionSql) {
  if (input.lines.length === 0) throw new Error("A return needs at least one line");
  assertLines(input.lines);

  return inTransaction(outer, async (tx) => {
    input = { ...input, lines: await returnInBaseUnits(tx, input.lines) };
    // Faulty goods come back into quarantine, not onto the shelf (D-P7).
    if (input.faulty) {
      const reason = input.faulty.reason?.trim();
      if (!reason) throw new Error("Say what is wrong with the faulty goods.");
      const [{ q }] = await tx`select fn_quarantine_location(${input.locationId}) as q`;
      input = { ...input, locationId: q as string,
                memo: input.memo?.trim() ? `${input.memo.trim()} — Faulty: ${reason}` : `Faulty: ${reason}` };
    }
    const { companyId, partnerId, locationId, docDate } = input;
    const receivedAt = input.receivedAt || docDate;
    const serialTrackedR = await serialTracking(tx, input.lines);
    assertSerials(input.lines, serialTrackedR, "take back");

    const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
    const fiscalYear = fyRows[0]?.fy ?? null;
    if (!fiscalYear) throw noFiscalYear(docDate);

    const noRows = await tx`
      select fn_next_document_no(${companyId}, 'SALES_RETURN', ${docDate}::date) as no`;
    const docNo = noRows[0].no;

    const scaleR = await currencyScale(tx, companyId);
    const { byId: taxRatesR, none: noTaxR } = await loadTaxRates(tx, companyId, docDate);
    const includesTaxR = input.priceIncludesTax ?? false;
    const taxForR = new Map<ReturnLine, { net: number; tax: number; rate: TaxRate | null }>();
    for (const l of input.lines) {
      if (l.focReasonId) { taxForR.set(l, { net: 0, tax: 0, rate: null }); continue; }
      const found = l.taxCodeId ? taxRatesR.get(l.taxCodeId) : noTaxR;
      if (l.taxCodeId && !found) throw new Error(taxNotEffective(docDate));
      const chosen = found ?? noTaxR;
      const amount = round4(l.qty * l.unitPrice);
      const split = chosen
        ? splitTax(amount, chosen.rate, includesTaxR, scaleR)
        : { net: amount, tax: 0 };
      taxForR.set(l, { net: split.net, tax: split.tax, rate: chosen ?? null });
    }

    const netTotal = round4([...taxForR.values()].reduce((s, v) => s + v.net, 0));
    const taxTotal = roundMoney([...taxForR.values()].reduce((s, v) => s + v.tax, 0), scaleR);
    const grossTotal = round4(netTotal + taxTotal);

    // How much of each item has already come back against this sale, so a
    // second return reads the cost layers after the ones the first took —
    // and so two lines for one item inside a single return do the same.
    let returnedSoFar = new Map<string, number>();

    // The sale being reversed decides what the returned goods cost, because
    // resolveSaleCost reads the FIFO layers the original delivery consumed.
    // So naming someone else's sale is not a tidiness problem: the same ten
    // units come back into stock at that sale's cost instead of this one's.
    // Proven — a customer whose goods cost 900 each returning against a
    // cheaper customer's delivery brought them back at 100, understating
    // inventory by 8,000 and over-reversing cost of sales by the same,
    // while the credit to the customer looked identical either way.
    if (input.sourceDocumentId) {
      const source = await requireSource(tx, {
        id: input.sourceDocumentId,
        companyId,
        partnerId,
        expect: ["SALES_INVOICE", "DELIVERY"],
        role: "sale this return reverses",
      });
      returnedSoFar = await assertWithinSource(tx, {
        companyId,
        sourceId: input.sourceDocumentId,
        sourceDocNo: source.doc_no,
        returnType: "SALES_RETURN",
        lines: input.lines,
      });
    }

    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
         partner_id, location_id, currency, exchange_rate, status,
         net_total, tax_total, gross_total, memo, posted_at, reference, source_document_id)
      values
        (${companyId}, 'SALES_RETURN', ${docNo}, ${fiscalYear}, ${docDate}::date,
         ${docDate}::date, ${partnerId}, ${locationId}, 'MMK', 1, 'POSTED',
         ${netTotal}, ${taxTotal}, ${grossTotal}, ${input.memo ?? null}, now(), ${input.reference ?? null},
         ${input.sourceDocumentId ?? null})
      returning id`;

    const journal: JournalLine[] = [];
    let lineNo = 0;

    for (const line of input.lines) {
      lineNo++;

      const [item] = await tx`
        select id, code, name, is_stocked, base_uom_id from item where id = ${line.itemId}`;
      if (!item) throw new Error("Item not found");

      const rt = taxForR.get(line);
      const net = line.focReasonId ? 0 : round4(rt?.net ?? line.qty * line.unitPrice);
      const lineTax = round4(rt?.tax ?? 0);

      const [docLine] = await tx`
        insert into document_line
          (company_id, document_id, line_no, item_id, location_id,
           entered_qty, entered_uom_id, conversion_factor, base_qty, unit_price,
           net_amount, tax_code_id, tax_amount, gross_amount, foc_reason_id)
        values
          (${companyId}, ${doc.id}, ${lineNo}, ${line.itemId}, ${locationId},
           ${line.entered?.qty ?? line.qty}, ${line.entered?.uomId ?? item.base_uom_id},
           ${line.entered?.factor ?? 1}, ${line.qty},
           ${line.focReasonId ? 0 : round4(line.unitPrice * (line.entered?.factor ?? 1))},
           ${net}, ${line.focReasonId ? null : (line.taxCodeId ?? rt?.rate?.id ?? null)},
           ${lineTax}, ${round4(net + lineTax)}, ${line.focReasonId ?? null})
        returning id`;

      if (item.is_stocked) {
        // Returned stock comes back as fresh lots at the cost the original
        // sale drew it out at — layer by layer, not averaged across the
        // delivery, so a unit that left at 900 comes back at 900. Each layer
        // becomes its own lot, which keeps the distinction alive for
        // whatever consumes this stock next instead of blending it away on
        // the way back in.
        //
        // With no source named there is nothing to read, so it falls back to
        // what stock here is worth right now.
        const taken = returnedSoFar.get(line.itemId) ?? 0;
        // Optional tracking: what left without names may come back without
        // them, and no more. A watch sold by its serial returns by it, or the
        // serial would stay "sold" while the watch sat on the shelf.
        if (!serialTrackedR.has(line.itemId) && input.sourceDocumentId
            && await isOptionalTracking(tx, line.itemId)) {
          const [left] = await tx`
            with docs as (
              select d.id from document d
               where d.id = ${input.sourceDocumentId} or d.lifecycle_owner_id = ${input.sourceDocumentId}
                  or d.id = (select source_document_id from document where id = ${input.sourceDocumentId}))
            select coalesce(sum(-m.qty), 0)::float as out_qty,
                   (select count(*) from stock_serial_issue si
                      join stock_movement m2 on m2.id = si.stock_movement_id
                     where m2.document_id in (select id from docs) and m2.item_id = ${line.itemId}
                       and fn_serial_issue_stands(si.stock_movement_id))::float as named
              from stock_movement m
             where m.document_id in (select id from docs) and m.item_id = ${line.itemId} and m.qty < 0`;
          const anonymous = Number(left.out_qty) - Number(left.named);
          if (Number(left.named) > 0 && taken + line.qty > anonymous + 0.0001) {
            throw new Error(`Line ${lineNo}: ${left.named} of these left with serial numbers on that sale. `
              + `Name the units coming back.`);
          }
        }
        // A named unit carries its own cost back; FIFO slices are for the
        // anonymous goods beside it.
        const units = serialTrackedR.has(line.itemId)
          ? await unitsComingBack(tx, companyId, partnerId, input.sourceDocumentId,
                                  line.itemId, line.serials ?? [])
          : null;
        const layers = units
          ? units.map((u) => ({ qty: 1, unitCost: u.unitCost }))
          : input.sourceDocumentId
            ? await returnLayersFor(
                tx, companyId, input.sourceDocumentId, line.itemId, line.qty, taken
              )
            : null;
        returnedSoFar.set(line.itemId, round4(taken + line.qty));

        const slices: ReturnLayer[] = layers ?? [
          {
            qty: line.qty,
            unitCost: await estimateCurrentCost(tx, companyId, line.itemId, locationId),
          },
        ];

        let totalCost = 0;
        let heldCost = 0;
        for (const [si, slice] of slices.entries()) {
          const sliceCost = round4(slice.unitCost * slice.qty);
          totalCost = round4(totalCost + sliceCost);

          /* One returned line can come back as several movements, one per
             layer it originally left on. They all name the same line —
             which is exactly the case document_id alone cannot express. */
          const [movement] = await tx`
            insert into stock_movement
              (company_id, item_id, location_id, movement_date, qty, unit_cost, total_cost,
               document_id, document_line_id, batch_no, expiry_date)
            values
              (${companyId}, ${line.itemId}, ${locationId}, ${docDate}::date,
               ${slice.qty}, ${slice.unitCost}, ${sliceCost}, ${doc.id}, ${docLine.id},
               ${slice.batchNo ?? null}, ${slice.expiryDate ?? null})
            returning id`;
          const lotId = await createFifoLot(
            tx, companyId, line.itemId, locationId, receivedAt,
            slice.unitCost, slice.qty, movement.id, slice
          );
          if (units) {
            await moveSerialsTo(tx, companyId, [units[si].serialId], lotId,
              { kind: "CUSTOMER_RETURN", documentId: doc.id, to: locationId });
            const u = units[si];
            if (u.held && u.consumptionId) {
              // Taken back before anyone was billed: the goods stop waiting in
              // 1090 for an invoice, and their cost leaves 1090 with them.
              await tx`
                insert into delivery_cost_return
                  (company_id, consumption_id, return_line_id, return_document_id, qty, unit_cost, landed_amount)
                values (${companyId}, ${u.consumptionId}, ${docLine.id}, ${doc.id}, 1, ${u.baseCost}, ${u.landed})`;
              heldCost = round4(heldCost + sliceCost);
            }
          } else if (slice.heldConsumptionId) {
            // Untracked goods taken back before anyone was billed: the same,
            // slice by slice.
            await tx`
              insert into delivery_cost_return
                (company_id, consumption_id, return_line_id, return_document_id, qty, unit_cost, landed_amount)
              values (${companyId}, ${slice.heldConsumptionId}, ${docLine.id}, ${doc.id}, ${slice.qty}, ${slice.unitCost}, 0)`;
            heldCost = round4(heldCost + sliceCost);
          }
        }

        const inventory = await tx`
          select fn_resolve_account_for_item(${companyId}, 'INVENTORY', ${line.itemId}) as a`;
        journal.push({ accountId: inventory[0].a, amount: totalCost, locationId });

        if (heldCost !== 0) {
          const [heldAcct] = await tx`select fn_system_account(${companyId}, 'SHIPPED_NOT_INVOICED') as a`;
          journal.push({ accountId: heldAcct.a as string, amount: -heldCost, locationId });
        }
        const billedCost = round4(totalCost - heldCost);
        if (billedCost === 0) {
          // Every unit came back before it was billed; nothing to take from cost of sales.
        } else if (line.focReasonId) {
          // Back where it was charged: the account it left on, else cost of sales if it came with a sale.
          const [left] = await tx`
            select c.expense_account_id as a
              from document_line dl join stock_movement sm on sm.document_line_id = dl.id
              join stock_lot_consumption c on c.stock_movement_id = sm.id
             where dl.document_id = ${input.sourceDocumentId ?? null} and dl.item_id = ${line.itemId}
               and dl.foc_reason_id = ${line.focReasonId} and c.expense_account_id is not null limit 1`;
          const acct = (left?.a as string) ?? await focExpenseAccount(tx, companyId, line.itemId, line.focReasonId,
            input.sourceDocumentId ? !(await invoiceSellsNothing(tx, input.sourceDocumentId)) : input.lines.some((l) => !l.focReasonId));
          journal.push({ accountId: acct, amount: -billedCost, locationId });
        } else {
          const cogs = await tx`
            select fn_resolve_account_for_item(${companyId}, 'COGS', ${line.itemId}) as a`;
          journal.push({ accountId: cogs[0].a, amount: -billedCost, locationId });
        }
      }

      if (net !== 0) {
        const returns = await tx`
          select fn_resolve_account_for_item(${companyId}, 'SALES_RETURN', ${line.itemId}) as a`;
        journal.push({ accountId: returns[0].a, amount: net, locationId });
      }
    }

    /**
     * Where the credit goes depends on whether it belongs to an invoice.
     *
     * Against one, it reduces that invoice: receivables control drops, and
     * v_open_item subtracts the return from what the invoice still owes. The
     * two agree because they are describing the same thing.
     *
     * With no invoice named — which the return screen offers deliberately,
     * for goods bought months ago across several bills nobody can now pick
     * apart — crediting receivables put the control account out of step with
     * the subledger: the ledger knew the customer owed less, and no open item
     * said so. The two reports disagreed and neither looked broken, which is
     * the failure 0023 exists to prevent.
     *
     * So an unattached credit goes where unattached money already goes: the
     * customer's advance account, as a credit on account. It is applied to an
     * invoice later through the machinery that already does that, and until
     * then it shows as what it is — the company owing the customer, not a
     * receivable that quietly shrank.
     */
    if (netTotal !== 0) {
      const role = input.sourceDocumentId ? "AR_CONTROL" : "CUSTOMER_ADVANCE";
      const credit = input.sourceDocumentId
        ? await tx`select fn_resolve_control_account(${companyId}, 'AR_CONTROL', ${partnerId}) as a`
        : await tx`select account_id as a from system_account
                    where company_id = ${companyId} and role = 'CUSTOMER_ADVANCE'`;
      if (!credit[0]?.a) {
        throw new Error(
          `This return names no invoice, so its credit belongs on the customer's `
          + `account — and no account is set up for ${role}. Set one under `
          + `Settings, or return against the invoice it came from.`
        );
      }
      journal.push({ accountId: credit[0].a as string, amount: -grossTotal, partnerId });
    }

    // Tax charged on the sale is handed back: the liability to the revenue
    // department shrinks by what the customer is no longer paying.
    if (taxTotal !== 0) {
      const byAccount = new Map<string, number>();
      for (const v of taxForR.values()) {
        if (v.tax === 0 || !v.rate) continue;
        const acct = taxAccountFor(v.rate, "output");
        byAccount.set(acct, roundMoney((byAccount.get(acct) ?? 0) + v.tax, scaleR));
      }
      for (const [accountId, amount] of byAccount) {
        journal.push({ accountId, amount });
      }
    }

    const entryId = await writeJournal(
      tx, companyId, docDate, "SALES_RETURN", doc.id, `${docNo} sales return`, journal, locationId
    );

    await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;

    return { id: doc.id as string, docNo: docNo as string };
  });
}

/**
 * Goods go back to the supplier, and what's owed drops.
 *
 *   Dr Accounts Payable / Cr Inventory (at today's carried cost)
 *
 * The credit the supplier agrees to and the cost the stock was carried at
 * are allowed to differ — the same price-variance account a purchase
 * invoice uses absorbs the difference.
 */
export async function postPurchaseReturn(input: ReturnInput, outer?: TransactionSql) {
  if (input.lines.length === 0) throw new Error("A return needs at least one line");
  assertLines(input.lines);

  return inTransaction(outer, async (tx) => {
    input = { ...input, lines: await returnInBaseUnits(tx, input.lines) };
    const { companyId, partnerId, locationId, docDate } = input;
    const serialTrackedP = await serialTracking(tx, input.lines);
    assertSerials(input.lines, serialTrackedP, "send back");

    const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
    const fiscalYear = fyRows[0]?.fy ?? null;
    if (!fiscalYear) throw noFiscalYear(docDate);

    const noRows = await tx`
      select fn_next_document_no(${companyId}, 'PURCHASE_RETURN', ${docDate}::date) as no`;
    const docNo = noRows[0].no;

    // Goods go back to the supplier they came from, against the receipt that
    // brought them in or the invoice that billed for them — the mirror of
    // the sales return above.
    let againstReceipt = false;
    /** Every line goes back for replacement (refused or found faulty, REPLACE). */
    let replacementReturn = false;

    /**
     * What each returned line is worth.
     *
     * Normally the price entered on the form. Not for a receipt-only return:
     * that one has to clear an accrual of a known size, and the entered price
     * is not it. A hundred units received at 500 accrued 50,000; returning
     * all hundred at a typed 600 debited GR/IR 60,000 and left a 10,000 debit
     * standing for goods that had gone back — an accrual balance that no
     * quantity remained to explain, and that no later invoice would ever
     * clear.
     *
     * So a receipt-only return is priced by the receipt. Any real difference
     * between that rate and what the goods actually cost when they leave is
     * still recognised, as Purchase Price Variance in the line loop below,
     * which is where a valuation difference belongs — not folded into the
     * clearing account where it reads as goods still awaiting a bill.
     */
    /* Goods going back against a yuan bill go back at that bill's rate, so
       the payable comes down at exactly what it was carried at; against a
       yuan receipt, at the receipt's. With no source, the return's own. */
    let fx: Fx | null = null;
    if (input.sourceDocumentId) {
      const [src] = await tx`
        select currency, exchange_rate from document where id = ${input.sourceDocumentId}`;
      if (src && src.currency !== "MMK") fx = { currency: src.currency, rate: Number(src.exchange_rate) };
      else if (input.currency && input.currency.toUpperCase() !== "MMK") {
        throw new Error("That purchase was in kyat, so its return is in kyat too.");
      }
    } else {
      fx = await resolveFx(tx, companyId, input.currency, input.exchangeRate, docDate);
    }

    let lines: Array<ReturnLine & { clearValue?: number }> = fx
      ? input.lines.map((l) => ({ ...l, unitPrice: toBase(l.unitPrice, fx) }))
      : input.lines;

    if (input.sourceDocumentId) {
      const source = await requireSource(tx, {
        id: input.sourceDocumentId,
        companyId,
        partnerId,
        expect: ["PURCHASE_INVOICE", "GOODS_RECEIPT"],
        role: "purchase this return sends back",
      });
      await assertWithinSource(tx, {
        companyId,
        sourceId: input.sourceDocumentId,
        sourceDocNo: source.doc_no,
        returnType: "PURCHASE_RETURN",
        lines: input.lines,
      });

      againstReceipt = source.doc_type === "GOODS_RECEIPT";

      /* Lines that name the receipt line they send back (D-P7). Each must be a
         line of this source, and no line may go back more often than it came. */
      const named = input.lines.filter((l) => l.sourceLineId);
      let replacement = false;
      if (named.length > 0) {
        const srcLines = await tx`
          select dl.id, dl.item_id, dl.base_qty::float as qty, dl.reject_outcome,
                 coalesce((select sum(r.base_qty) from document_line r
                             join document rd on rd.id = r.document_id
                            where r.source_line_id = dl.id and rd.doc_type = 'PURCHASE_RETURN'
                              and rd.status = 'POSTED' and rd.reverses_document_id is null), 0)::float as returned
            from document_line dl
           where dl.document_id = ${input.sourceDocumentId}
             and dl.id = any(${named.map((l) => l.sourceLineId as string)})`;
        const byLine = new Map(srcLines.map((r: any) => [r.id as string, r]));
        const asked = new Map<string, number>();
        for (const l of named) {
          const r = byLine.get(l.sourceLineId!);
          if (!r || r.item_id !== l.itemId) {
            throw new Error(`That line is not a line of ${source.doc_no} for this item.`);
          }
          asked.set(r.id, (asked.get(r.id) ?? 0) + l.qty);
        }
        for (const [id, qty] of asked) {
          const r = byLine.get(id);
          if (qty > Number(r.qty) - Number(r.returned) + 0.0001) {
            throw new Error(`Only ${Number(r.qty) - Number(r.returned)} of that line of ${source.doc_no} is left to send back.`);
          }
        }
        // Found faulty after the receipt was posted (0224): the same choice,
        // written beside the line rather than on it.
        const reports = await tx`
          select fr.receipt_line_id, s.serial_no, fr.outcome, fr.qty::float as qty
            from fault_report fr left join stock_serial s on s.id = fr.serial_id
           where fr.receipt_line_id = any(${named.map((l) => l.sourceLineId as string)})`;
        const replacedLater = (l: ReturnLine) => {
          const mine = reports.filter((r: any) => r.receipt_line_id === l.sourceLineId && r.outcome === "REPLACE");
          if (mine.length === 0) return false;
          const sn = l.serials ?? [];
          return sn.length > 0
            ? sn.every((x) => mine.some((r: any) => r.serial_no === x))
            : mine.reduce((t: number, r: any) => t + Number(r.qty), 0) >= l.qty - 0.0001;
        };
        const replacing = named.filter((l) => byLine.get(l.sourceLineId!)?.reject_outcome === "REPLACE" || replacedLater(l));
        if (replacing.length > 0 && (replacing.length !== input.lines.length || !againstReceipt)) {
          throw new Error(
            "Units going back for replacement are returned on their own, against the receipt they "
            + "arrived on: the supplier owes goods for them, not money.");
        }
        replacement = replacing.length > 0;
        replacementReturn = replacement;
      }

      if (againstReceipt) {
        // A receipt that has been billed is a different conversation. The
        // supplier has asked for money, so what comes back is a credit
        // against that bill — and taking it off the accrual instead would
        // leave the invoice standing in full for goods that went back.
        // Refused rather than guessed at: return against the bill.
        //
        // A receipt and its invoice are paired by source_document_id, but
        // which one points at the other depends on which arrived first, and
        // this used to look only one way. Receipt first, the invoice names
        // the receipt. Bill first, the receipt names the invoice — and that
        // receipt sailed through a guard that only ever asked the first
        // question, took its goods off the accrual, and left the payable
        // standing in full: precisely what the guard exists to prevent.
        //
        // Asked of current versions on both sides. A corrected invoice is a
        // new document superseding the old one, and a bill that has been
        // corrected has still been billed.
        const billed = await tx`
          select d.doc_no from document d
           where d.company_id = ${companyId}
             and d.doc_type = 'PURCHASE_INVOICE'
             and d.status = 'POSTED'
             and (
               -- Receipt first: the invoice was raised from these goods.
               fn_current_document(d.source_document_id)
                 = fn_current_document(${input.sourceDocumentId})
               -- Bill first: these goods were received against the invoice.
               or d.id = fn_current_document(
                    (select gr.source_document_id from document gr
                      where gr.id = ${input.sourceDocumentId}))
             )
           limit 1`;
        // A unit sent back for replacement is the exception: the bill stands,
        // because the supplier is sending another, so it is the accrual the
        // return clears — and the replacement's receipt puts it back.
        if (billed.length > 0 && !replacement) {
          throw new Error(
            `${source.doc_no} has already been billed by ${billed[0].doc_no}. `
            + `Return against that bill instead, so the credit lands where the `
            + `money was asked for.`
          );
        }

        /**
         * Priced by the receipt — through the same matcher that decides what
         * is left to bill, not a second opinion about it.
         *
         * One average rate per item would clear a whole receipt correctly and
         * still be wrong on a partial one. Ten units in at 100 and ten more
         * at 200 average 150, so returning the first ten would take 1,500 off
         * an accrual that only ever held 1,000 for them — while the matcher,
         * which draws in line order, went on believing the 100s had gone and
         * the 200s remained. Two rules for one drawdown, disagreeing.
         *
         * So there is one rule: grirMatcher, in line order, preferring a
         * named line, with earlier returns drawn down first exactly as
         * assertNotOverBilled replays them. Price and billable quantity come
         * out of the same function, so they cannot drift apart. A receipt
         * that has been billed never reaches here — the guard above refuses
         * it — so returns are the only prior claim to replay. (A replacement
         * return does, by design: it is priced from its own named line.)
         */
        const receiptLines = await tx`
          select dl.id, dl.item_id, dl.base_qty as qty, dl.net_amount as net
            from document_line dl
           where dl.document_id = ${input.sourceDocumentId}
           order by dl.line_no`;
        const priorReturns = await tx`
          select dl.item_id, dl.base_qty as qty, dl.source_line_id
            from document_line dl
            join document d on d.id = dl.document_id
           where d.doc_type = 'PURCHASE_RETURN' and d.status = 'POSTED'
             and d.source_document_id = ${input.sourceDocumentId}
           order by d.posting_date, d.doc_no, dl.line_no`;

        const draw = grirMatcher(receiptLines as unknown as MatchableLine[]);
        for (const r of priorReturns) draw(r.item_id, Number(r.qty), r.source_line_id);

        const carries = new Set(receiptLines.map((l: any) => l.item_id as string));
        lines = input.lines.map((l) => {
          if (!carries.has(l.itemId)) return l;
          const got = draw(l.itemId, l.qty, l.sourceLineId ?? null);
          return {
            ...l,
            unitPrice: l.qty > 0 ? got.value / l.qty : 0,
            clearValue: got.value,
          };
        });
      }
    }

    /* Tax only exists here when the return reduces a supplier invoice. A
       return against a goods receipt that was never billed reverses an
       accrual, and no input tax was ever claimed on it — so there is none to
       give back, and pretending otherwise would credit the company a tax
       asset it never had. */
    const scaleR = await currencyScale(tx, companyId);
    const { byId: taxRatesR, none: noTaxR } = await loadTaxRates(tx, companyId, docDate);
    const includesTaxR = input.priceIncludesTax ?? false;
    const splitsR = lines.map((l) => {
      const amount = l.clearValue ?? round4(l.qty * l.unitPrice);
      if (againstReceipt) return { net: amount, tax: 0, rate: null as TaxRate | null };
      const found = l.taxCodeId ? taxRatesR.get(l.taxCodeId) : noTaxR;
      if (l.taxCodeId && !found) throw new Error(taxNotEffective(docDate));
      const chosen = found ?? noTaxR;
      const split = chosen
        ? splitTax(amount, chosen.rate, includesTaxR, scaleR)
        : { net: amount, tax: 0 };
      return { net: split.net, tax: split.tax, rate: chosen ?? null };
    });

    const netTotal = round4(splitsR.reduce((s, v) => s + v.net, 0));
    const taxTotal = roundMoney(splitsR.reduce((s, v) => s + v.tax, 0), scaleR);
    const grossTotal = round4(netTotal + taxTotal);

    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
         partner_id, location_id, currency, exchange_rate, status,
         net_total, tax_total, gross_total, memo, posted_at, reference, source_document_id)
      values
        (${companyId}, 'PURCHASE_RETURN', ${docNo}, ${fiscalYear}, ${docDate}::date,
         ${docDate}::date, ${partnerId}, ${locationId}, ${fx?.currency ?? "MMK"}, ${fx?.rate ?? 1}, 'POSTED',
         ${netTotal}, ${taxTotal}, ${grossTotal}, ${input.memo ?? null}, now(), ${input.reference ?? null},
         ${input.sourceDocumentId ?? null})
      returning id`;

    const journal: JournalLine[] = [];
    let lineNo = 0;

    for (const line of lines) {
      lineNo++;

      const [item] = await tx`
        select id, code, name, is_stocked, base_uom_id from item where id = ${line.itemId}`;
      if (!item) throw new Error("Item not found");
      if (!item.is_stocked) throw new Error(`${item.code} (${item.name}) is not stocked and cannot be returned`);

      // The value the matcher actually drew, where it drew one — not the
      // rounded product of a rate it derived, which can differ by a fraction
      // and leave that fraction sitting in the clearing account for good.
      // The net is the split figure, so a tax-inclusive return credits the
      // supplier the same gross the invoice charged.
      const net = round4(splitsR[lineNo - 1].net);

      const onHandRows = await tx`
        select fn_qty_on_hand(${companyId}, ${line.itemId}, ${locationId}) as on_hand`;
      const onHand = Number(onHandRows[0].on_hand);
      if (onHand < line.qty) {
        throw new Error(
          `Not enough ${item.code} (${item.name}) at this location — ` +
            `${onHand} on hand, ${line.qty} requested`
        );
      }

      // A named unit goes back off its own layer, and only to the supplier
      // it came from.
      const units = serialTrackedP.has(line.itemId)
        ? await claimSerials(tx, companyId, line.itemId, locationId, line.serials ?? [])
        : undefined;
      if (units) {
        const wrong = await tx`
          select imei as serial_no, supplier_name from v_stock_serial
           where serial_id = any(${units.map((u) => u.serialId)})
             and supplier_id is distinct from ${partnerId}`;
        if (wrong.length > 0) {
          throw new Error(`${wrong[0].serial_no ?? "That unit"} came from ${wrong[0].supplier_name ?? "another supplier"}.`);
        }
      }

      const plan = await planFifoConsumption(
        tx, companyId, line.itemId, locationId, line.qty, false, units?.map((u) => u.lotId));
      const unitCost = plan.unitCost;
      const totalCost = plan.totalCost;

      const [docLine] = await tx`
        insert into document_line
          (company_id, document_id, line_no, item_id, location_id,
           entered_qty, entered_uom_id, conversion_factor, base_qty, unit_price,
           net_amount, tax_code_id, tax_amount, gross_amount, source_line_id, for_replacement)
        values
          (${companyId}, ${doc.id}, ${lineNo}, ${line.itemId}, ${locationId},
           ${line.entered?.qty ?? line.qty}, ${line.entered?.uomId ?? item.base_uom_id},
           ${line.entered?.factor ?? 1}, ${line.qty}, ${round4(line.unitPrice * (line.entered?.factor ?? 1))},
           ${net}, ${splitsR[lineNo - 1].rate?.id ?? null},
           ${splitsR[lineNo - 1].tax},
           ${round4(net + splitsR[lineNo - 1].tax)}, ${line.sourceLineId ?? null},
           ${replacementReturn && !!line.sourceLineId})
        returning id`;

      const [movement] = await tx`
        insert into stock_movement
          (company_id, item_id, location_id, movement_date, qty, unit_cost, total_cost,
           document_id, document_line_id)
        values
          (${companyId}, ${line.itemId}, ${locationId}, ${docDate}::date,
           ${-line.qty}, ${unitCost}, ${-totalCost}, ${doc.id}, ${docLine.id})
        returning id`;
      const consumptionIds = await recordFifoConsumption(tx, companyId, movement.id, plan);
      if (units) {
        await recordSerialIssues(tx, companyId, movement.id, units, consumptionIds,
          { kind: "SUPPLIER_RETURN", documentId: doc.id, locationId });
      }

      const inventory = await tx`
        select fn_resolve_account_for_item(${companyId}, 'INVENTORY', ${line.itemId}) as a`;
      journal.push({ accountId: inventory[0].a, amount: -totalCost, locationId });

      const variance = round4(net - totalCost);
      if (variance !== 0) {
        const pv = await tx`select fn_system_account(${companyId}, 'PURCHASE_PRICE_VARIANCE') as a`;
        journal.push({ accountId: pv[0].a, amount: -variance, locationId });
      }
    }

    /**
     * What the return gives back, and to whom.
     *
     * A return against a bill is a credit: the supplier was owed and is owed
     * less, so payables come down. A return against a goods receipt that has
     * never been billed is not — nobody has asked for money yet. What that
     * receipt created was an accrual in the clearing account, goods held and
     * not yet invoiced, and sending them back takes the accrual off again.
     *
     * Debiting payables for it was wrong in a way that reads as right: the
     * books said a supplier who had never invoiced us now owed us fifty
     * thousand, and the accrual for goods we no longer had stayed where it
     * was. Goods delivered to us by mistake, returned the same day, left both.
     */
    if (againstReceipt) {
      const grir = await tx`select fn_system_account(${companyId}, 'GRIR_CLEARING') as a`;
      journal.push({ accountId: grir[0].a, amount: netTotal, partnerId });
    } else {
      const ap = await tx`
        select fn_resolve_control_account(${companyId}, 'AP_CONTROL', ${partnerId}) as a`;
      journal.push({ accountId: ap[0].a, amount: grossTotal, partnerId,
                     ...(fx ? { currency: fx.currency, fcAmount: toFc(grossTotal, fx) } : {}) });

      // The tax asset goes back with the goods: we can no longer claim input
      // tax on a purchase we have returned.
      if (taxTotal !== 0) {
        const byAccount = new Map<string, number>();
        for (const v of splitsR) {
          if (v.tax === 0 || !v.rate) continue;
          const acct = taxAccountFor(v.rate, "input");
          byAccount.set(acct, roundMoney((byAccount.get(acct) ?? 0) + v.tax, scaleR));
        }
        for (const [accountId, amount] of byAccount) {
          journal.push({ accountId, amount: -amount });
        }
      }
    }

    const entryId = await writeJournal(
      tx, companyId, docDate, "PURCHASE_RETURN", doc.id, `${docNo} purchase return`, journal, locationId
    );

    await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;

    return { id: doc.id as string, docNo: docNo as string };
  });
}

// =========================================================================
// Settling invoices
// =========================================================================
//
// Paying does not touch the invoice. The invoice is a record of what was
// agreed and never changes; a payment is its own document, allocated against
// the invoices it settles. Outstanding is then derived, which is what makes
// "partially paid" answerable and aging trustworthy.

export type Allocation = { invoiceId: string; amount: number };

export type SettlementInput = {
  /**
   * The currency the prices are in, and kyat per unit of it. Purchases only:
   * a yuan bill is entered in yuan and posted in kyat at this rate (or the
   * rate on file for the day). Left unset, everything is in kyat.
   */
  currency?: string | null;
  exchangeRate?: number | null;
  companyId: string;
  partnerId: string;
  docDate: string;
  cashAccountId: string;
  allocations: Allocation[];
  memo?: string | null;
  reference?: string | null;
  /**
   * Which branch's cash or bank this settles through. Optional: left unset it
   * follows the invoices being settled, which is right whenever a payment
   * covers one branch's bills. The control side never uses this — see
   * postSettlement.
   */
  locationId?: string | null;
  /**
   * Whose balance the money side moves, when it is not a till but a debt:
   * a courier holding cash on delivery in COD Receivable (0232).
   */
  cashPartnerId?: string | null;
  /** The driver now holding the money, for COD cash in Cash with Drivers (0233). */
  driverId?: string | null;
  /** The invoice a deposit was taken for (0233), so its handover applies it. */
  sourceDocumentId?: string | null;
  /**
   * Money taken or paid with no invoice to put it against.
   *
   * Set instead of allocations, never alongside them: a receipt is either
   * settling bills or sitting on account, and one that tried to be both would
   * need a rule about which part of it the next invoice may claim. It goes to
   * the advances account rather than to receivables — an advance has no open
   * item, so parking it in the control account would put the ledger and the
   * subledger out of step the moment it posted, and it is not a receivable
   * anyway. It is owed back until the goods go.
   */
  advance?: number;
  /**
   * Withholding tax the customer kept back and paid the IRD for us (0292):
   * part of what settles the invoices, received as a tax credit instead of
   * money. Kyat customer receipts against invoices only. `withheldReference`
   * is the customer's certificate number, kept on that line.
   */
  withheld?: number;
  withheldReference?: string | null;
  /**
   * Set only when this posting replaces an existing settlement: it keeps that
   * document's number and takes the next version under it. Same field, same
   * reason, as the orders, invoices and vouchers carry.
   */
  amendOf?: AmendIdentity | null;
};

async function postSettlement(
  input: SettlementInput,
  kind: "SUPPLIER_PAYMENT" | "CUSTOMER_RECEIPT",
  outer?: TransactionSql,
) {
  // Checked before the filter, not by it. A negative allocation used to be
  // dropped silently here, so a payment carrying one posted for less than was
  // entered and said nothing about it. Zero still just means an untouched row.
  input.allocations.forEach((a, i) => {
    assertFinite(a.amount, `Allocation ${i + 1}: amount`);
    if (a.amount < 0) {
      throw new Error(`Allocation ${i + 1}: amount cannot be negative`);
    }
  });

  const lines = input.allocations.filter((a) => a.amount > 0);
  const advance = round4(input.advance ?? 0);
  if (advance < 0) throw new Error("An advance cannot be negative");
  if (advance > 0 && lines.length > 0) {
    throw new Error(
      "This is either settling invoices or money on account, not both. Post " +
      "the advance on its own and apply it to the invoice afterwards."
    );
  }
  if (advance === 0 && lines.length === 0) {
    throw new Error("Enter an amount against at least one invoice, or record it as an advance");
  }
  const withheld = round4(input.withheld ?? 0);
  assertFinite(withheld, "Tax withheld");
  if (withheld < 0) throw new Error("Tax withheld cannot be negative");
  if (withheld > 0) {
    if (kind !== "CUSTOMER_RECEIPT") throw new Error("Tax withheld is recorded on a customer receipt");
    if (advance > 0) throw new Error("Tax is withheld from a payment against invoices, not from an advance");
    if (input.cashPartnerId) throw new Error("Tax withheld is recorded on money received into a till or bank");
  }
  if (!input.cashAccountId) throw new Error("Choose which cash or bank account to use");
  // An advance settles nothing, so there are no invoice branches for the cash
  // side to follow. Left unattributed it would sit in no branch at all and
  // reappear as an unexplained difference the first time anyone reads the
  // branch reports, so it is asked for rather than guessed.
  if (advance > 0 && !input.locationId) {
    throw new Error("Choose which branch is taking this money — an advance has no invoice to follow");
  }

  const isPayment = kind === "SUPPLIER_PAYMENT";
  const controlRole = isPayment ? "AP_CONTROL" : "AR_CONTROL";

  return inTransaction(outer, async (tx) => {
    const { companyId, partnerId, docDate } = input;

    /* Foreign currency. Amounts arrive in the payment's currency. Each
       invoice is relieved at the rate it is carried at — what the books say
       is owed in kyat — and the cash leaves at the rate it actually cost
       today. What separates the two is exchange gain or loss, and it is
       recognised now, when the money moves. */
    const fx = await resolveFx(tx, companyId, input.currency, input.exchangeRate, docDate);
    /* Paid out of foreign cash (0249): the yuan leave at what they cost, not
       at today's rate, so the exchange line below is the gain or loss that
       really happened and the account reaches ¥0 and 0 K together. Money
       received into foreign cash still arrives at today's rate. */
    const holding = fx && isPayment && await isFcAccount(tx, input.cashAccountId, fx)
      ? await foreignHolding(tx, input.cashAccountId) : null;
    const units = advance > 0 ? advance : round4(lines.reduce((s, a) => s + a.amount, 0));
    if (holding && units > holding.fc + 0.005) {
      throw new Error(`The account holds only ${holding.fc} ${holding.currency}; ${units} cannot be paid from it. Change more kyat first.`);
    }
    const spent = holding ? costOfUnits(holding, units) : 0;
    /** Kyat leaving the till per allocation: at today's rate, or out of foreign cash at its cost. */
    const paid = new Map<string, number>();
    let shared = 0;
    for (const [i, a] of lines.entries()) {
      const k = !holding ? toBase(a.amount, fx)
        : i === lines.length - 1 ? round4(spent - shared) : round4((spent * a.amount) / units);
      shared = round4(shared + k);
      paid.set(a.invoiceId, k);
    }
    const total = advance > 0 ? (holding ? spent : toBase(advance, fx))
      : round4([...paid.values()].reduce((s, v) => s + v, 0));
    if (withheld > 0 && fx) throw new Error("Tax withheld is recorded on a kyat receipt");
    if (withheld > 0 && withheld >= total) throw new Error("The tax withheld must be less than the amount settled");
    /** Kyat taken off each invoice, at the invoice's own rate. */
    const relieved = new Map<string, number>();

    const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
    const fiscalYear = fyRows[0]?.fy ?? null;
    if (!fiscalYear) throw noFiscalYear(docDate);

    // A payment settles one kind of invoice and no other. Nothing checked
    // that, and the two subledgers are resolved from the payment's own kind
    // rather than from what it is paying — so a supplier payment could be
    // allocated to a sales invoice, and it posted: AR control kept the
    // 100,000 the customer still owed, AP control took a 100,000 debit for a
    // supplier who was never involved, v_open_item showed the invoice
    // settled, and the cash went out of the door to collect a debt owed to
    // us. Everything balanced. Every figure was wrong.
    const settles = isPayment ? "PURCHASE_INVOICE" : "SALES_INVOICE";

    // Amount being settled per invoice branch. "" stands for an invoice that
    // carries no branch — entries posted before the dimension existed — and
    // is deliberately kept null rather than defaulted, so relieving old AP
    // does not invent a branch balance that was never raised in one.
    const controlByLocation = new Map<string, number>();

    // Check each invoice still owes what is being applied. Two people paying
    // the same bill at once would otherwise both succeed.
    for (const a of lines) {
      const [inv] = await tx`
        select d.doc_no, d.doc_type, d.status, d.partner_id, d.gross_total, d.location_id,
               d.currency, d.exchange_rate,
               -- Only allocations whose payment still stands. A voided
               -- payment must stop reserving room against the invoice, or a
               -- bill whose payment was voided could never be settled again.
               coalesce((select sum(pa.amount) from payment_allocation pa
                           join document pay on pay.id = pa.payment_id
                          where pa.invoice_id = d.id
                            and pay.status = 'POSTED'), 0) as allocated
          from document d
         where d.id = ${a.invoiceId} and d.company_id = ${companyId}
         for update of d`;

      if (!inv) throw new Error("That invoice no longer exists");

      if (inv.doc_type !== settles) {
        throw new Error(
          `${inv.doc_no} is a ${readable(inv.doc_type)}. A ${readable(kind)} can only ` +
            `settle a ${readable(settles)}`
        );
      }
      if (inv.status !== "POSTED") {
        throw new Error(`${inv.doc_no} is ${inv.status} and cannot be settled`);
      }
      if (inv.partner_id !== partnerId) {
        throw new Error(`Invoice ${inv.doc_no} belongs to a different partner`);
      }

      const outstanding = round4(Number(inv.gross_total) - Number(inv.allocated));
      const invCurrency = inv.currency as string;
      if ((fx?.currency ?? "MMK") !== invCurrency) {
        throw new Error(
          `${inv.doc_no} is owed in ${invCurrency}, so it is settled in ${invCurrency}. `
          + `Enter what was paid in ${invCurrency} and what it cost.`
        );
      }
      let relief = a.amount;
      if (fx) {
        // In the invoice's own money. Paying the last of it clears the kyat
        // exactly, so rounding never leaves a fraction of a kyat owing.
        const invRate = Number(inv.exchange_rate);
        const fcOutstanding = round4(outstanding / invRate);
        if (a.amount > fcOutstanding + 0.005) {
          throw new Error(
            `${inv.doc_no} only has ${fcOutstanding} ${invCurrency} outstanding; ${a.amount} was applied`);
        }
        relief = a.amount >= fcOutstanding - 0.005 ? outstanding : round4(a.amount * invRate);
      } else if (a.amount > outstanding) {
        throw new Error(
          `${inv.doc_no} only has ${outstanding} outstanding; ${a.amount} was applied`
        );
      }
      relieved.set(a.invoiceId, relief);

      // The branch that raised the payable is the branch it has to be
      // relieved in. Clearing a Yangon bill against no branch, or against
      // Mandalay, leaves Yangon's payables showing money it no longer owes
      // for ever — the invoice credited AP there and nothing ever debits it
      // back. Grouped so one payment covering several bills from the same
      // branch still posts a single control line.
      const key = (inv.location_id as string | null) ?? "";
      controlByLocation.set(key, round4((controlByLocation.get(key) ?? 0) + relief));
    }

    // Which branch's cash moves. Explicit choice wins; otherwise it follows
    // the invoices, which is right whenever a payment covers one branch's
    // bills and is the overwhelmingly common case. Genuinely mixed payments
    // with no choice made stay unattributed on the cash side rather than
    // being assigned to whichever branch happened to sort first.
    const settledLocations = [...controlByLocation.keys()].filter((k) => k !== "");
    const cashLocationId =
      input.locationId ?? (settledLocations.length === 1 ? settledLocations[0] : null);

    const { docNo, version } = await documentNumberFor(
      tx, companyId, kind, docDate, input.amendOf);

    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, version, fiscal_year_id, doc_date, posting_date,
         partner_id, location_id, currency, exchange_rate, status,
         net_total, tax_total, gross_total, memo, reference, payment_type, posted_at,
         driver_id, source_document_id)
      values
        (${companyId}, ${kind}, ${docNo}, ${version}, ${fiscalYear}, ${docDate}::date, ${docDate}::date,
         ${partnerId}, ${cashLocationId}, ${fx?.currency ?? "MMK"}, ${fx?.rate ?? 1}, 'POSTED',
         ${total}, 0, ${total}, ${input.memo ?? null}, ${input.reference ?? null},
         'CASH', now(), ${input.driverId ?? null}, ${input.sourceDocumentId ?? null})
      returning id`;

    for (const a of lines) {
      await tx`
        insert into payment_allocation
          (company_id, payment_id, invoice_id, amount, base_amount)
        values (${companyId}, ${doc.id}, ${a.invoiceId},
                ${relieved.get(a.invoiceId)!}, ${paid.get(a.invoiceId)!})`;
    }

    const sign = isPayment ? 1 : -1;
    const journal: JournalLine[] = [];

    if (advance > 0) {
      // Nothing is being relieved, so nothing touches the control account.
      // The other side is the advances account: what the customer has paid us
      // and we still owe them in goods, or what we have paid a supplier and
      // they still owe us. It carries the partner so the balance can be read
      // per customer rather than as one company-wide figure.
      const holding = await tx`
        select fn_system_account(${companyId},
          ${isPayment ? "SUPPLIER_ADVANCE" : "CUSTOMER_ADVANCE"}) as a`;
      journal.push({
        accountId: holding[0].a, amount: round4(sign * total), partnerId,
        locationId: cashLocationId,
        ...(fx ? { currency: fx.currency, fcAmount: round4(sign * advance) } : {}),
      });
    } else {
      const control = await tx`
        select fn_resolve_control_account(${companyId}, ${controlRole}, ${partnerId}) as a`;
      for (const [key, amount] of controlByLocation) {
        journal.push({
          accountId: control[0].a, amount: round4(sign * amount), partnerId,
          locationId: key === "" ? null : key,
          ...(fx ? { currency: fx.currency, fcAmount: 0 } : {}),
        });
      }
      // The foreign figure on each control line is what it relieves, in the
      // invoices' currency — the amounts entered, grouped as the kyat were.
      if (fx) {
        const fcByLocation = new Map<string, number>();
        for (const a of lines) {
          const [l] = await tx`select location_id from document where id = ${a.invoiceId}`;
          const key = (l?.location_id as string | null) ?? "";
          fcByLocation.set(key, round4((fcByLocation.get(key) ?? 0) + a.amount));
        }
        for (const jl of journal) {
          if (jl.accountId !== control[0].a) continue;
          jl.fcAmount = round4(sign * (fcByLocation.get(jl.locationId ?? "") ?? 0));
        }
        // Relieved at the invoices' rates, paid at today's: the gap is FX.
        const gap = round4(sign * ([...relieved.values()].reduce((t, v) => t + v, 0) - total));
        if (gap !== 0) {
          const role = gap > 0 ? "FX_GAIN" : "FX_LOSS";
          const [acct] = await tx`select fn_system_account(${companyId}, ${role}) as a`;
          if (!acct?.a) throw new Error(`No account is set for ${role}. Set it under Settings.`);
          journal.push({ accountId: acct.a as string, amount: -gap, locationId: cashLocationId });
        }
      }
    }
    /* Paid by a hundi agent (0282): out of what the agent holds for us, and
       anything beyond it is owed to the agent, in this one document so that
       a void takes both back. */
    const hundi = input.cashPartnerId ? await hundiAccounts(tx, companyId) : null;
    if (hundi?.advance && input.cashAccountId === hundi.advance) {
      if (!isPayment) throw new Error("A hundi agent pays suppliers here; it does not receive from customers.");
      if (fx) throw new Error("A hundi agent pays kyat bills here.");
      const agent = await hundiBalances(tx, companyId, input.cashPartnerId!, true);
      const split = hundiSplit(agent, total, false);
      if (split.advance > 0) journal.push({ accountId: agent.advance, amount: -split.advance, locationId: cashLocationId, partnerId: input.cashPartnerId! });
      if (split.payable > 0) journal.push({ accountId: agent.payable, amount: -split.payable, locationId: cashLocationId, partnerId: input.cashPartnerId! });
    } else journal.push({
      accountId: input.cashAccountId, amount: round4(-sign * (total - withheld)), locationId: cashLocationId,
      ...(input.cashPartnerId ? { partnerId: input.cashPartnerId } : {}),
      ...(fx && await isFcAccount(tx, input.cashAccountId, fx)
        ? { currency: fx.currency, fcAmount: round4(-sign * (advance > 0 ? advance
              : lines.reduce((t, a) => t + a.amount, 0))) } : {}),
    });

    // The part the customer kept back as withholding tax: a tax credit under their name.
    if (withheld > 0) {
      const [w] = await tx`select fn_system_account(${companyId}, 'WHT_RECEIVABLE') as a`;
      if (!w?.a) throw new Error("No Withholding Tax Receivable account is set. Set it under Settings > Accounts.");
      journal.push({ accountId: w.a as string, amount: withheld, partnerId, locationId: cashLocationId,
        memo: input.withheldReference ? `WHT certificate ${input.withheldReference}` : "Tax withheld" });
    }

    // No default branch is passed. Every line here already states its own,
    // and a default would overwrite the deliberate null on control lines
    // relieving invoices that never had a branch.
    const entryId = await writeJournal(
      tx, companyId, docDate, kind, doc.id,
      advance > 0
        ? `${docNo} on account`
        : `${docNo} settling ${lines.length} invoice${lines.length === 1 ? "" : "s"}`,
      journal
    );

    await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;

    return { id: doc.id as string, docNo: docNo as string, total };
  });
}

/**
 * Put money already received against an invoice.
 *
 * No cash moves. The money came in when the advance was taken; all this does
 * is stop it being owed back and start it settling a bill:
 *
 *   customer   Dr Customer Advances   Cr Accounts Receivable
 *   supplier   Dr Accounts Payable    Cr Supplier Advances
 *
 * The invoice's outstanding falls through `payment_allocation`, the same rows
 * an ordinary settlement writes, so every screen that reads what an invoice
 * still owes keeps working without being told about advances at all. That is
 * the reason this is an allocation against the original receipt rather than a
 * new payment: recording the money twice is exactly what somebody reaching for
 * this feature is trying to avoid.
 */
export async function applyAdvance(input: {
  companyId: string;
  /** The bill being settled. */
  invoiceId: string;
  /** Which advances to draw on, and how much of each. */
  allocations: { paymentId: string; amount: number }[];
  docDate: string;
  memo?: string | null;
}, outer?: TransactionSql) {
  const lines = input.allocations.filter((a) => a.amount > 0);
  if (lines.length === 0) throw new Error("Choose an advance to apply");
  lines.forEach((a, i) => assertFinite(a.amount, `Advance ${i + 1}: amount`));

  // Inside a caller's transaction when given one: the pay screen applies
  // advances and posts the cash for the rest as one act, all or nothing.
  return inTransaction(outer, async (tx) => {
    const { companyId, docDate } = input;

    const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
    const fiscalYear = fyRows[0]?.fy ?? null;
    if (!fiscalYear) throw noFiscalYear(docDate);

    // Locked, because everything below reads what the invoice still owes and
    // what each advance still has, and then spends both.
    const [inv] = await tx`
      select id, doc_no, doc_type, partner_id, location_id, status, gross_total,
             currency, exchange_rate
        from document
       where id = ${input.invoiceId} and company_id = ${companyId}
         for update`;
    if (!inv) throw new Error("That invoice no longer exists");
    if (inv.status !== "POSTED") {
      throw new Error(`${inv.doc_no} is ${String(inv.status).toLowerCase()} and cannot be settled`);
    }
    const isPayment = inv.doc_type === "PURCHASE_INVOICE";
    if (!isPayment && inv.doc_type !== "SALES_INVOICE") {
      throw new Error(`${inv.doc_no} is not an invoice`);
    }

    const [owed] = await tx`
      select outstanding from v_open_item where document_id = ${inv.id}`;
    const outstanding = Number(owed?.outstanding ?? 0);
    // Amounts are in the invoice's own currency. In kyat that is the same
    // figure; in yuan, the invoice comes down at its rate and each advance at
    // the rate it was paid at, and the gap between them is exchange difference.
    const invFx: Fx | null = inv.currency !== "MMK"
      ? { currency: inv.currency as string, rate: Number(inv.exchange_rate) } : null;
    const fcTotal = round4(lines.reduce((t, a) => t + a.amount, 0));
    const fcOutstanding = invFx ? toFc(outstanding, invFx) : outstanding;
    if (fcTotal > fcOutstanding + (invFx ? 0.005 : 0.0001)) {
      throw new Error(
        `${inv.doc_no} has ${fcOutstanding} outstanding, so ${fcTotal} cannot be applied to it. ` +
        `Whatever is left over stays on account for the next invoice.`
      );
    }
    // Kyat off the invoice: all of it when the last of it is being settled.
    const total = invFx
      ? (fcTotal >= fcOutstanding - 0.005 ? outstanding : toBase(fcTotal, invFx))
      : fcTotal;
    /** Per advance: kyat off the advance, and kyat off the invoice. */
    const split = new Map<string, { adv: number; inv: number }>();
    let invLeft = total;

    // Where each advance was taken, so it can be cleared from there. Kept
    // per advance rather than as one figure: a customer can have paid two
    // branches and both have to come down.
    const takenIn = new Map<string, number>();

    for (const a of lines) {
      const [adv] = await tx`
        select d.doc_no, d.partner_id, d.doc_type, d.location_id,
               d.currency, d.exchange_rate, v.available
          from document d
          left join v_partner_advance v on v.payment_id = d.id
         where d.id = ${a.paymentId} and d.company_id = ${companyId}
           for update of d`;
      if (!adv) throw new Error("That advance no longer exists");
      if (adv.partner_id !== inv.partner_id) {
        throw new Error(
          `${adv.doc_no} belongs to a different partner. Money taken from one ` +
          `customer cannot settle another's bill.`
        );
      }
      // A receipt settles sales invoices, a payment settles purchase ones —
      // the same rule ordinary settlement follows, for the same reason.
      const settles = adv.doc_type === "CUSTOMER_RECEIPT" ? "SALES_INVOICE" : "PURCHASE_INVOICE";
      if (settles !== inv.doc_type) {
        throw new Error(
          `${adv.doc_no} cannot settle ${inv.doc_no} — one is money from a ` +
          `customer and the other is a bill from a supplier.`
        );
      }
      if ((adv.currency as string) !== (invFx?.currency ?? "MMK")) {
        throw new Error(`${adv.doc_no} was paid in ${adv.currency}; ${inv.doc_no} is owed in ${inv.currency}.`);
      }
      const available = Number(adv.available ?? 0);
      const advRate = Number(adv.exchange_rate);
      const fcAvailable = invFx ? round4(available / advRate) : available;
      if (a.amount > fcAvailable + (invFx ? 0.005 : 0.0001)) {
        throw new Error(
          `${adv.doc_no} has ${fcAvailable} left on account, so ${a.amount} cannot be applied.`
        );
      }
      const advSide = invFx
        ? (a.amount >= fcAvailable - 0.005 ? available : round4(a.amount * advRate))
        : a.amount;
      // The last advance takes whatever kyat of the invoice is left, so the
      // invoice side always sums to exactly what comes off it.
      const isLast = a === lines[lines.length - 1];
      const invSide = invFx ? (isLast ? invLeft : toBase(a.amount, invFx)) : a.amount;
      invLeft = round4(invLeft - invSide);
      split.set(a.paymentId, { adv: advSide, inv: invSide });
      const branch = (adv.location_id as string) ?? "";
      takenIn.set(branch, round4((takenIn.get(branch) ?? 0) + advSide));
    }

    const noRows = await tx`
      select fn_next_document_no(${companyId}, 'ADVANCE_APPLICATION', ${docDate}::date) as no`;
    const docNo = noRows[0].no;

    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
         partner_id, location_id, currency, exchange_rate, status,
         net_total, tax_total, gross_total, memo, source_document_id, posted_at)
      values
        (${companyId}, 'ADVANCE_APPLICATION', ${docNo}, ${fiscalYear},
         ${docDate}::date, ${docDate}::date, ${inv.partner_id}, ${inv.location_id},
         ${invFx?.currency ?? "MMK"}, ${invFx?.rate ?? 1}, 'POSTED', ${total}, 0, ${total},
         ${input.memo ?? `Applied to ${inv.doc_no}`}, ${inv.id}, now())
      returning id`;

    // Against the original receipt, not against this document: the money is
    // that receipt's, and this is only the act of pointing it at a bill.
    for (const a of lines) {
      await tx`
        insert into payment_allocation
          (company_id, payment_id, invoice_id, amount, base_amount,
           applied_by_document_id)
        values (${companyId}, ${a.paymentId}, ${inv.id},
                ${split.get(a.paymentId)!.inv}, ${split.get(a.paymentId)!.adv},
                ${doc.id})`;
    }

    const holding = await tx`
      select fn_system_account(${companyId},
        ${isPayment ? "SUPPLIER_ADVANCE" : "CUSTOMER_ADVANCE"}) as a`;
    const control = await tx`
      select fn_resolve_control_account(${companyId},
        ${isPayment ? "AP_CONTROL" : "AR_CONTROL"}, ${inv.partner_id}) as a`;

    // Customer: the advance stops being owed back (debit) and the receivable
    // is relieved (credit). Supplier: the reverse.
    //
    // Each side clears where it actually sits. The advance came into whichever
    // branch took the money and has to come down there; the receivable was
    // raised by the branch that issued the invoice and has to come down there.
    // Posting both against the invoice's branch — which is what this did at
    // first — left Yangon still carrying an advance it no longer held while
    // Mandalay's books showed one it never took.
    const sign = isPayment ? -1 : 1;
    const journal: JournalLine[] = [];
    for (const [branch, amount] of takenIn) {
      journal.push({
        accountId: holding[0].a, amount: round4(sign * amount),
        partnerId: inv.partner_id as string,
        locationId: branch === "" ? null : branch,
        ...(invFx ? { currency: invFx.currency, fcAmount: 0 } : {}),
      });
    }
    journal.push({
      accountId: control[0].a, amount: round4(-sign * total),
      partnerId: inv.partner_id as string,
      locationId: inv.location_id as string | null,
      ...(invFx ? { currency: invFx.currency, fcAmount: round4(-sign * fcTotal) } : {}),
    });
    if (invFx) {
      // The yuan on each advance line is the yuan applied from that branch.
      const fcByBranch = new Map<string, number>();
      for (const a of lines) {
        const [d] = await tx`select location_id from document where id = ${a.paymentId}`;
        const b = (d?.location_id as string) ?? "";
        fcByBranch.set(b, round4((fcByBranch.get(b) ?? 0) + a.amount));
      }
      for (const jl of journal) {
        if (jl.accountId === holding[0].a) jl.fcAmount = round4(sign * (fcByBranch.get(jl.locationId ?? "") ?? 0));
      }
      const advTotal = round4([...split.values()].reduce((t, v) => t + v.adv, 0));
      // Lines so far sum to sign*advTotal - sign*total; the gap closes it.
      // Supplier (sign -1): a debt carried higher than the advance paying it
      // is a gain (credit).
      let close = round4(sign * (total - advTotal));

      /**
       * Paid for before the goods came (IFRIC 22, docs/06 D-P6).
       *
       * Yuan paid in advance fixed what that part of the goods cost in kyat
       * on the day it was paid: nothing about the money moved after that, so
       * there is no exchange gain or loss on it. The goods were put on the
       * shelf at the receipt's rate, so the gap between that and the
       * advance's rate is a correction to what they cost — onto the stock
       * still held, to cost of sales for what has been sold — the same walk
       * a supplier's price correction takes. An advance paid after the goods
       * had arrived was settling a debt, and keeps its exchange difference.
       * A bill with no goods received against it yet has nothing to correct,
       * and keeps it too.
       */
      if (isPayment && close !== 0) {
        const receipts = await tx`
          select gr.id, gr.posting_date::text as d from document gr
           where gr.company_id = ${companyId} and gr.doc_type = 'GOODS_RECEIPT'
             and gr.status = 'POSTED' and gr.reverses_document_id is null
             and (fn_current_document(gr.source_document_id) = fn_current_document(${inv.id})
               or gr.id = (select b.source_document_id from document b where b.id = ${inv.id}))`;
        const arrived = receipts.map((r: any) => String(r.d)).sort()[0] ?? null;
        if (arrived) {
          let prepaid = 0;
          for (const a of lines) {
            const [p] = await tx`select posting_date::text as d from document where id = ${a.paymentId}`;
            if (String(p.d) <= arrived) {
              const s = split.get(a.paymentId)!;
              prepaid = round4(prepaid + sign * (s.inv - s.adv));
            }
          }
          const goodsLines = prepaid === 0 ? [] : await tx`
            select dl.id, dl.net_amount::float as weight from document_line dl
             where dl.document_id = any(${receipts.map((r: any) => r.id as string)})
               and dl.base_qty > 0 and dl.net_amount > 0
             order by dl.document_id, dl.line_no`;
          if (goodsLines.length > 0) {
            const shares = spreadByWeight(prepaid, goodsLines.map((g: any) => Number(g.weight)), 4);
            for (const [i, g] of goodsLines.entries()) {
              if (shares[i] === 0) continue;
              const r = await addValueToReceiptLine(tx, {
                companyId, documentId: doc.id as string, docDate, locationId: inv.location_id as string,
                reason: `${docNo}: paid in advance at the advance's rate (IFRIC 22)`,
                receiptLineId: g.id as string, amount: shares[i],
              });
              journal.push(...r.journal);
              // Units that only ever covered a shortage cannot be walked to;
              // their share is cost of sales, as for landed cost.
              const left = round4(shares[i] - r.toInventory - r.toCogs);
              if (left !== 0) {
                const [cogs] = await tx`
                  select fn_resolve_account_for_item(${companyId}, 'COGS',
                         (select item_id from document_line where id = ${g.id})) as a`;
                journal.push({ accountId: cogs.a as string, amount: left, locationId: inv.location_id as string | null });
              }
            }
            close = round4(close - prepaid);
          }
        }
      }

      if (close !== 0) {
        const role = close < 0 ? "FX_GAIN" : "FX_LOSS";
        const [acct] = await tx`select fn_system_account(${companyId}, ${role}) as a`;
        if (!acct?.a) throw new Error(`No account is set for ${role}. Set it under Settings.`);
        journal.push({ accountId: acct.a as string, amount: close, locationId: inv.location_id as string | null });
      }
    }

    const entryId = await writeJournal(
      tx, companyId, docDate, "ADVANCE_APPLICATION", doc.id,
      `${docNo} applying ${total.toLocaleString("en-US", { maximumFractionDigits: 2 })} to ${inv.doc_no}`,
      journal
    );
    await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;

    return { id: doc.id as string, docNo: docNo as string, total };
  });
}

/** Dr Accounts Payable / Cr Bank. */
export async function postSupplierPayment(input: SettlementInput, tx?: TransactionSql) {
  return postSettlement(input, "SUPPLIER_PAYMENT", tx);
}

/** Dr Bank / Cr Accounts Receivable. */
export async function postCustomerReceipt(input: SettlementInput, tx?: TransactionSql) {
  return postSettlement(input, "CUSTOMER_RECEIPT", tx);
}

type RefundSource = { id: string; company_id: string; partner_id: string; doc_no: string;
                      location_id: string | null; invoice_id: string | null; total: number };

/**
 * Deposits put against an invoice as it posts, up to what it still owes. They
 * belong to it: voiding the invoice puts them back on account by itself (a
 * repair, 0304).
 */
export async function applyWithInvoice(tx: TransactionSql, to: { companyId: string; invoiceId: string; docDate: string }, deposits: { id: string; amount: number }[]) {
  const [o] = await tx`select outstanding::float as left from v_open_item where document_id = ${to.invoiceId}`;
  let left = round4(Number(o?.left ?? 0));
  const allocations = deposits.flatMap((d) => {
    const amount = Math.min(d.amount, left);
    left = round4(left - amount);
    return amount > 0.0001 ? [{ paymentId: d.id, amount }] : [];
  });
  if (!allocations.length) return;
  const a = await applyAdvance({ ...to, allocations }, tx);
  await tx`update document set lifecycle_owner_id = ${to.invoiceId} where id = ${a.id}`;
}

/**
 * What a sales return still lets the customer be paid back: the credit it
 * left, less refunds already raised from it. Against an invoice the credit is
 * what the invoice now sits below zero — a return against an unpaid invoice
 * only reduced the debt and leaves nothing to pay out. With no invoice it is
 * the return itself, capped by what the customer holds on account.
 */
export async function refundableOnReturn(tx: TransactionSql, returnId: string) {
  const [r] = await tx`
    select d.id, d.company_id, d.partner_id, d.doc_no, d.status, d.doc_type, d.gross_total::float as total,
           d.location_id, fn_current_document(d.source_document_id) as invoice_id,
           coalesce((select sum(f.gross_total) from document f
                      where f.source_document_id = d.id and f.doc_type = 'CUSTOMER_REFUND'
                        and f.status = 'POSTED'), 0)::float as refunded
      from document d where d.id = ${returnId}`;
  // Money taken ahead and not used (a repair's deposit, 0304): what is still left of that receipt.
  if (r?.doc_type === "CUSTOMER_RECEIPT") {
    const [a] = await tx`select available::float as left from v_partner_advance where payment_id = ${returnId}`;
    return { returnDoc: { ...r, invoice_id: null } as unknown as RefundSource, refundable: round4(Number(a?.left ?? 0)) };
  }
  // A return, or a credit note that took a paid invoice below zero.
  if (!r || !["SALES_RETURN", "CREDIT_NOTE"].includes(r.doc_type)) throw new Error("A refund pays out a customer return or credit note");
  if (r.status !== "POSTED") throw new Error(`${r.doc_no} is ${String(r.status).toLowerCase()} and cannot be refunded`);
  let owed: number;
  if (r.invoice_id) {
    const [o] = await tx`select outstanding::float as o from v_open_item where document_id = ${r.invoice_id}`;
    owed = Math.max(0, -Number(o?.o ?? 0));
  } else {
    const [a] = await tx`
      select -coalesce(sum(jl.base_amount), 0)::float as held
        from journal_line jl
       where jl.company_id = ${r.company_id} and jl.partner_id = ${r.partner_id}
         and jl.account_id = fn_system_account(${r.company_id}, 'CUSTOMER_ADVANCE')`;
    owed = Math.max(0, Number(a?.held ?? 0));
  }
  return {
    returnDoc: r as unknown as RefundSource,
    refundable: round4(Math.max(0, Math.min(Number(r.total) - Number(r.refunded), owed))),
  };
}

/**
 * What a supplier still owes us back for a debit note: what the bill now
 * sits below zero, less refunds already recorded from the note, capped by
 * the note itself.
 */
export async function refundableOnDebitNote(tx: TransactionSql, noteId: string) {
  const [n] = await tx`
    select d.id, d.company_id, d.partner_id, d.doc_no, d.status, d.doc_type, d.gross_total::float as total,
           d.location_id, fn_current_document(d.source_document_id) as bill_id,
           coalesce((select sum(f.gross_total) from document f
                      where f.source_document_id = d.id and f.doc_type = 'SUPPLIER_REFUND'
                        and f.status = 'POSTED'), 0)::float as refunded
      from document d where d.id = ${noteId}`;
  if (!n || n.doc_type !== "DEBIT_NOTE") throw new Error("A supplier refund settles a debit note");
  if (n.status !== "POSTED") throw new Error(`${n.doc_no} is ${String(n.status).toLowerCase()} and cannot be refunded`);
  const [o] = await tx`select outstanding::float as o from v_open_item where document_id = ${n.bill_id}`;
  const owedBack = Math.max(0, -Number(o?.o ?? 0));
  return {
    note: n as { id: string; company_id: string; partner_id: string; doc_no: string;
                 location_id: string | null; bill_id: string; total: number },
    refundable: round4(Math.max(0, Math.min(Number(n.total) - Number(n.refunded), owedBack))),
  };
}

/**
 * Money a supplier pays back for a debit note on a bill already paid:
 * Dr the cash or bank account it came into / Cr Accounts Payable, allocated
 * as minus the amount against the bill so it climbs back to zero (0206).
 * Cost is not touched — the debit note already moved it.
 */
export async function postSupplierRefund(input: {
  companyId: string; noteId: string; docDate: string; cashAccountId: string; amount: number;
  memo?: string | null; reference?: string | null;
}, outer?: TransactionSql) {
  const amount = round4(Number(input.amount));
  if (!(amount > 0)) throw new Error("Enter the amount received");
  return inTransaction(outer, async (tx) => {
    await tx`select id from document where id = ${input.noteId} for update`;
    const { note: n, refundable } = await refundableOnDebitNote(tx, input.noteId);
    if (n.company_id !== input.companyId) throw new Error("That debit note belongs to another company");
    if (amount > refundable + 0.005) {
      throw new Error(refundable > 0
        ? `${n.doc_no} leaves ${refundable} to come back; ${amount} was entered`
        : `${n.doc_no} leaves nothing to come back: the bill is not below zero`);
    }
    const [cash] = await tx`
      select 1 from account where id = ${input.cashAccountId} and company_id = ${input.companyId}
         and is_cash_account and is_postable`;
    if (!cash) throw new Error("A refund comes into a cash or bank account");

    const fyRows = await tx`select fn_fiscal_year_for(${input.companyId}, ${input.docDate}::date) as fy`;
    const fiscalYear = fyRows[0]?.fy ?? null;
    if (!fiscalYear) throw noFiscalYear(input.docDate);
    const { docNo } = await documentNumberFor(tx, input.companyId, "SUPPLIER_REFUND", input.docDate, null);

    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date, partner_id, location_id,
         currency, exchange_rate, status, net_total, tax_total, gross_total, memo, reference,
         payment_type, posted_at, source_document_id)
      values
        (${input.companyId}, 'SUPPLIER_REFUND', ${docNo}, ${fiscalYear}, ${input.docDate}::date,
         ${input.docDate}::date, ${n.partner_id}, ${n.location_id}, 'MMK', 1, 'POSTED',
         ${amount}, 0, ${amount}, ${input.memo ?? `Refund on ${n.doc_no}`}, ${input.reference ?? null},
         'CASH', now(), ${n.id})
      returning id`;
    await tx`
      insert into payment_allocation (company_id, payment_id, invoice_id, amount, base_amount)
      values (${input.companyId}, ${doc.id}, ${n.bill_id}, ${-amount}, ${-amount})`;
    const [bill] = await tx`select location_id from document where id = ${n.bill_id}`;
    const ap = (await tx`select fn_resolve_control_account(${input.companyId}, 'AP_CONTROL', ${n.partner_id}) as a`)[0].a;
    const entryId = await writeJournal(tx, input.companyId, input.docDate, "SUPPLIER_REFUND", doc.id,
      `${docNo} refund from supplier on ${n.doc_no}`,
      [
        { accountId: input.cashAccountId, amount, locationId: n.location_id },
        { accountId: ap, amount: -amount, partnerId: n.partner_id, locationId: (bill?.location_id as string) ?? null },
      ]);
    await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;
    return { id: doc.id as string, docNo: docNo as string };
  });
}

/**
 * Money paid back to a customer for a return.
 *
 *   Against an invoice:  Dr Accounts Receivable / Cr cash or bank
 *                        (allocated as minus the amount: the invoice comes
 *                        back up from below zero)
 *   On account:          Dr Customer Advances  / Cr cash or bank
 *                        (a return with no invoice, or an unused deposit)
 *
 * The account is whatever the payment channel resolved to; nothing here names
 * a provider. Revenue is not touched — the return already reversed it.
 */
export async function postCustomerRefund(input: {
  companyId: string; returnId: string; docDate: string; cashAccountId: string; amount: number;
  memo?: string | null; reference?: string | null;
}, outer?: TransactionSql) {
  const amount = round4(Number(input.amount));
  if (!(amount > 0)) throw new Error("Enter the amount to refund");
  return inTransaction(outer, async (tx) => {
    // The return is locked so two refunds of it cannot both see room for themselves.
    await tx`select id from document where id = ${input.returnId} for update`;
    const { returnDoc: r, refundable } = await refundableOnReturn(tx, input.returnId);
    if (r.company_id !== input.companyId) throw new Error("That return belongs to another company");
    if (amount > refundable + 0.005) {
      throw new Error(refundable > 0
        ? `${r.doc_no} can be refunded up to ${refundable}; ${amount} was entered`
        : `${r.doc_no} leaves nothing to pay back`);
    }
    const [cash] = await tx`
      select 1 from account where id = ${input.cashAccountId} and company_id = ${input.companyId}
         and is_cash_account and is_postable`;
    if (!cash) throw new Error("A refund is paid out of a cash or bank account");

    const fyRows = await tx`select fn_fiscal_year_for(${input.companyId}, ${input.docDate}::date) as fy`;
    const fiscalYear = fyRows[0]?.fy ?? null;
    if (!fiscalYear) throw noFiscalYear(input.docDate);
    const { docNo } = await documentNumberFor(tx, input.companyId, "CUSTOMER_REFUND", input.docDate, null);

    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date, partner_id, location_id,
         currency, exchange_rate, status, net_total, tax_total, gross_total, memo, reference,
         payment_type, posted_at, source_document_id)
      values
        (${input.companyId}, 'CUSTOMER_REFUND', ${docNo}, ${fiscalYear}, ${input.docDate}::date,
         ${input.docDate}::date, ${r.partner_id}, ${r.location_id}, 'MMK', 1, 'POSTED',
         ${amount}, 0, ${amount}, ${input.memo ?? `Refund for ${r.doc_no}`}, ${input.reference ?? null},
         'CASH', now(), ${r.id})
      returning id`;

    let held: string;
    let heldLocation: string | null = r.location_id;
    if (r.invoice_id) {
      const [inv] = await tx`select location_id from document where id = ${r.invoice_id}`;
      heldLocation = (inv?.location_id as string) ?? null;
      await tx`
        insert into payment_allocation (company_id, payment_id, invoice_id, amount, base_amount)
        values (${input.companyId}, ${doc.id}, ${r.invoice_id}, ${-amount}, ${-amount})`;
      held = (await tx`select fn_resolve_control_account(${input.companyId}, 'AR_CONTROL', ${r.partner_id}) as a`)[0].a;
    } else {
      held = (await tx`select fn_system_account(${input.companyId}, 'CUSTOMER_ADVANCE') as a`)[0].a;
    }
    const entryId = await writeJournal(tx, input.companyId, input.docDate, "CUSTOMER_REFUND", doc.id,
      `${docNo} refund for ${r.doc_no}`,
      [
        { accountId: held, amount, partnerId: r.partner_id, locationId: heldLocation },
        { accountId: input.cashAccountId, amount: -amount, locationId: r.location_id },
      ]);
    await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;
    return { id: doc.id as string, docNo: docNo as string };
  });
}

// =========================================================================
// Finance vouchers
// =========================================================================
//
// Cash, bank, journal, interbranch transfer and opening balances. None of
// these move stock; they are the ledger being written directly, and they all
// go through the same balanced-entry path as everything else.

export type VoucherLine = {
  accountId: string;
  /** Positive debit, negative credit. */
  amount: number;
  locationId?: string | null;
  costCenterId?: string | null;
  memo?: string | null;
  /** Whose balance the line moves: a courier paid out of Payable (Other). */
  partnerId?: string | null;
  /** A line kept in a foreign currency: the foreign side of an exchange (0249). */
  currency?: string | null;
  fcAmount?: number;
};

export type VoucherInput = {
  companyId: string;
  docDate: string;
  lines: VoucherLine[];
  memo?: string | null;
  reference?: string | null;
  locationId?: string | null;
  /** The partner the voucher is with, shown on the document. */
  partnerId?: string | null;
  /** The driver whose COD cash it moves (0233). */
  driverId?: string | null;
  /**
   * Set only when this posting replaces an existing voucher: it keeps that
   * voucher's number and takes the next version under it. The same field the
   * orders and invoices carry, for the same reason — a correction that got a
   * new number would read as a second voucher rather than a second version of
   * one.
   */
  amendOf?: AmendIdentity | null;
};

type VoucherDocType =
  "CASH_VOUCHER" | "BANK_VOUCHER" | "JOURNAL_VOUCHER" | "CASH_TRANSFER" | "OPENING_BALANCE";

/**
 * Split from postVoucher so a caller already inside a transaction can post
 * one without opening a second. The receipt importer posts a whole file of
 * them and needs all or none, not one transaction per row.
 */
async function _postVoucher(
  tx: TransactionSql,
  input: VoucherInput,
  docType: VoucherDocType
) {
  // Voucher amounts are signed on purpose — positive debit, negative credit —
  // so only finiteness is checked here. The balance trigger catches the rest.
  input.lines.forEach((l, i) => assertAmount(l.amount, `Line ${i + 1}: amount`, { signed: true }));

  const lines = input.lines.filter((l) => l.accountId && l.amount !== 0);
  if (lines.length < 2) throw new Error("A voucher needs at least two lines");

  const net = round4(lines.reduce((s, l) => s + l.amount, 0));
  if (net !== 0) {
    throw new Error(`Debits and credits differ by ${net}`);
  }

  {
    const { companyId, docDate } = input;

    /**
     * Where the money moved. Required here rather than only in the action
     * that calls it: a required attribute is a courtesy to the person at the
     * form, and the rule has to hold for anything that reaches the ledger —
     * an importer, a script, a screen written next year.
     *
     * A company with exactly one branch is not asked a question with one
     * answer; there is only one place this can have happened, so it is filled
     * in. With several, a voucher that names none is refused, because the
     * alternative is a line in the company total and in no branch, which is
     * what stops the branches ever adding up.
     */
    const needsBranch = input.lines.some((l) => !(l.locationId ?? input.locationId));
    if (needsBranch) {
      const branches = await tx`
        select id from location
         where company_id = ${companyId} and parent_id is null and is_active
         order by code`;
      if (branches.length === 0) {
        throw new Error("Set up a branch before posting a voucher");
      }
      if (branches.length > 1) {
        throw new Error("A voucher must say which branch it happened at");
      }
      input = { ...input, locationId: input.locationId ?? (branches[0].id as string) };
    }

    const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
    const fiscalYear = fyRows[0]?.fy ?? null;
    if (!fiscalYear) throw noFiscalYear(docDate);

    // Which way the money went, decided once and recorded, rather than left
    // to be re-derived from the sign of a journal line every time something
    // asks. A cash voucher that debits cash is money in; one that credits it
    // is money out. Only cash and bank vouchers carry it — a journal voucher
    // or an opening balance is neither.
    const direction =
      docType === "CASH_VOUCHER" || docType === "BANK_VOUCHER"
        ? await (async () => {
            const cashRows = await tx`
              select id from account
               where company_id = ${companyId}
                 and id in ${tx(lines.map((l) => l.accountId))}
                 and ${docType === "CASH_VOUCHER"
                        ? tx`is_cash_account`
                        : tx`is_bank_account`}`;
            const ids = new Set((cashRows as unknown as { id: string }[]).map((r) => r.id));
            const moneySide = round4(
              lines.filter((l) => ids.has(l.accountId)).reduce((s, l) => s + l.amount, 0)
            );
            // Debit to the till is money arriving. A voucher touching no cash
            // account at all leaves it unset rather than guessing.
            return moneySide > 0 ? "IN" : moneySide < 0 ? "OUT" : null;
          })()
        : null;

    const { docNo, version } = await documentNumberFor(
      tx, companyId, docType, docDate, input.amendOf, direction);

    // The document total is the debit side, which is what people expect a
    // voucher to be "for" — a 50,000 payment reads as 50,000, not 100,000.
    const total = round4(lines.filter((l) => l.amount > 0).reduce((s, l) => s + l.amount, 0));

    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, version, fiscal_year_id, doc_date, posting_date,
         location_id, partner_id, currency, exchange_rate, status, voucher_direction,
         net_total, tax_total, gross_total, memo, reference, posted_at, driver_id)
      values
        (${companyId}, ${docType}, ${docNo}, ${version}, ${fiscalYear}, ${docDate}::date, ${docDate}::date,
         ${input.locationId ?? null}, ${input.partnerId ?? null}, 'MMK', 1, 'POSTED', ${direction},
         ${total}, 0, ${total}, ${input.memo ?? null}, ${input.reference ?? null}, now(), ${input.driverId ?? null})
      returning id`;

    const entryId = await writeJournal(
      tx, companyId, docDate, docType, doc.id, `${docNo} ${input.memo ?? ""}`.trim(),
      lines.map((l) => ({
        accountId: l.accountId,
        amount: l.amount,
        partnerId: l.partnerId ?? null,
        locationId: l.locationId ?? input.locationId ?? null,
        memo: l.memo ?? null,
        ...(l.currency ? { currency: l.currency, fcAmount: l.fcAmount } : {}),
      }))
    );

    await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;

    return { id: doc.id as string, docNo: docNo as string, total };
  }
}

/** A voucher in a transaction of its own. */
async function postVoucher(input: VoucherInput, docType: VoucherDocType, outer?: TransactionSql) {
  return inTransaction(outer, (tx) => _postVoucher(tx, input, docType));
}

/** Money in or out of a till. */
export async function postCashVoucher(input: VoucherInput, outer?: TransactionSql) {
  return postVoucher(input, "CASH_VOUCHER", outer);
}

/** Money in or out of a bank account. */
export async function postBankVoucher(input: VoucherInput, outer?: TransactionSql) {
  return postVoucher(input, "BANK_VOUCHER", outer);
}

/** Free-form, any accounts. Control accounts are still refused by the database. */
export async function postJournalVoucher(input: VoucherInput, outer?: TransactionSql) {
  return postVoucher(input, "JOURNAL_VOUCHER", outer);
}

/**
 * Money between two accounts, typically one branch's till to another's.
 * Written as its own type so branch cash movements are not mistaken for
 * income or expense.
 *
 * When one side is kept in a foreign currency it is an exchange (0249):
 * - kyat into yuan: the yuan arrive at exactly the kyat that left, so there is
 *   no gain or loss; a fee the bank kept is a bank charge, not part of their cost;
 * - yuan back into kyat: the yuan leave at their average cost and the kyat
 *   that came back against that cost is exchange gain or loss;
 * - between two accounts in the same currency: the yuan move at their cost.
 * Two different foreign currencies are changed through kyat, not directly.
 */
export async function postCashTransfer(input: {
  companyId: string;
  docDate: string;
  fromAccountId: string;
  toAccountId: string;
  fromLocationId?: string | null;
  toLocationId?: string | null;
  /** Kyat: what left, or for yuan sold back, what arrived. Unused between two foreign accounts. */
  amount: number;
  /** The foreign money: bought, sold, or moved. */
  fcAmount?: number | null;
  /** Kyat the bank or money changer kept, paid from a kyat account. */
  fee?: number | null;
  memo?: string | null;
  reference?: string | null;
}, outer?: TransactionSql) {
  // One account two branches share, such as the shop's bank: what moves is whose money it is.
  if (input.fromAccountId === input.toAccountId && (!input.fromLocationId || !input.toLocationId || input.fromLocationId === input.toLocationId)) {
    throw new Error("Choose two different accounts");
  }
  const fee = round4(input.fee ?? 0);
  if (fee < 0) throw new Error("A fee cannot be negative");

  return inTransaction(outer, async (tx) => {
    const [{ base_currency: base }] = await tx`select base_currency from company where id = ${input.companyId}`;
    const ends = await tx`select id, code, currency from account where id in ${tx([input.fromAccountId, input.toAccountId])}`;
    const curOf = (id: string) => {
      const c = (ends as any[]).find((a) => a.id === id)?.currency as string | null;
      return c && c !== base ? c : null;
    };
    const fromCur = curOf(input.fromAccountId), toCur = curOf(input.toAccountId);
    const to = { accountId: input.toAccountId, locationId: input.toLocationId };
    const from = { accountId: input.fromAccountId, locationId: input.fromLocationId };
    const fc = round4(input.fcAmount ?? 0);
    const lines: VoucherLine[] = [];
    const feeLines = async (): Promise<VoucherLine[]> => {
      if (fee === 0) return [];
      if (fromCur) throw new Error("A fee is paid in kyat: record it on the kyat side of the exchange");
      const [b] = await tx`select fn_system_account(${input.companyId}, 'BANK_CHARGES') as a`;
      if (!b?.a) throw new Error("No account is set for bank charges. Set it under Settings.");
      return [{ accountId: b.a as string, amount: fee, locationId: input.fromLocationId, memo: "Exchange fee" },
              { ...from, amount: -fee }];
    };

    if (!fromCur && !toCur) {
      if (!(input.amount > 0)) throw new Error("Enter an amount");
      lines.push({ ...to, amount: input.amount }, { ...from, amount: -input.amount }, ...(await feeLines()));
    } else if (fromCur && toCur && fromCur !== toCur) {
      throw new Error(`Change ${fromCur} into ${toCur} through kyat: sell the ${fromCur} into a kyat account first`);
    } else if (!fromCur && toCur) {
      if (!(input.amount > 0) || !(fc > 0)) throw new Error(`Enter the kyat sent and the ${toCur} received`);
      lines.push({ ...to, amount: input.amount, currency: toCur, fcAmount: fc },
                 { ...from, amount: -input.amount }, ...(await feeLines()));
    } else {
      // Foreign money leaving: at what it cost.
      if (!(fc > 0)) throw new Error(`Enter how much ${fromCur} is moving`);
      const h = await foreignHolding(tx, input.fromAccountId);
      if (fc > h.fc + 0.005) throw new Error(`The account holds only ${h.fc} ${fromCur}; ${fc} cannot leave it`);
      const cost = costOfUnits(h, fc);
      lines.push({ ...from, amount: -cost, currency: fromCur!, fcAmount: -fc });
      if (toCur) {
        lines.push({ ...to, amount: cost, currency: toCur, fcAmount: fc }, ...(await feeLines()));
      } else {
        if (!(input.amount > 0)) throw new Error("Enter the kyat received");
        lines.push({ ...to, amount: input.amount }, ...(await feeLines()));
        const gain = round4(input.amount - cost);
        if (gain !== 0) {
          const [g] = await tx`select fn_system_account(${input.companyId}, ${gain > 0 ? "FX_GAIN" : "FX_LOSS"}) as a`;
          if (!g?.a) throw new Error(`No account is set for ${gain > 0 ? "FX_GAIN" : "FX_LOSS"}. Set it under Settings.`);
          lines.push({ accountId: g.a as string, amount: -gain, locationId: input.toLocationId });
        }
      }
    }

    return _postVoucher(tx, {
      companyId: input.companyId,
      docDate: input.docDate,
      memo: input.memo,
      reference: input.reference,
      lines,
    }, "CASH_TRANSFER");
  });
}

/**
 * Opening balances. Each line is what an account starts at; the difference
 * goes to Opening Balance Equity so the entry balances without anyone having
 * to work the figure out by hand.
 */
export async function postAccountOpening(input: {
  companyId: string;
  docDate: string;
  lines: { accountId: string; amount: number }[];
  memo?: string | null;
  /**
   * Which branch these opening figures belong to. Without it every opening
   * balance is stamped with no branch at all, so a company that reports by
   * branch starts every account from a figure that belongs to none of them.
   */
  locationId?: string | null;
}) {
  const lines = input.lines.filter((l) => l.accountId && l.amount !== 0);
  if (lines.length === 0) throw new Error("Enter at least one opening balance");

  const [equity] = await sql`
    select fn_system_account(${input.companyId}, 'OPENING_BALANCE_EQUITY') as a`;

  const net = round4(lines.reduce((s, l) => s + l.amount, 0));

  return postVoucher(
    {
      companyId: input.companyId,
      docDate: input.docDate,
      memo: input.memo ?? "Opening balances",
      locationId: input.locationId ?? null,
      lines: net === 0 ? lines : [...lines, { accountId: equity.a, amount: -net }],
    },
    "OPENING_BALANCE"
  );
}

// ------------------------------------------------------- consignment --
//
// Goods that arrive but are not yet owned. See db/migrations/0028_consignment
// for the schema and the reasoning behind the two trigger amendments this
// document type needed.
//
// A consignment receipt records custody, not value: no journal entry, no
// GR/IR, no Accounts Payable. The purchase - and the payable - is recognized
// later, when a specific unit actually sells, at the rate the receiving lot
// was agreed to settle at. That later step is a separate piece of work; this
// function only gets the goods onto the shelf.

export type ConsignmentReceiptLine = {
  itemId: string;
  qty: number;
  /** Which agreement line this receipt draws its settlement rate from. */
  agreementLineId?: string | null;
  /**
   * The terms for an item this consignor has not sent before, agreed as the
   * shipment arrives. An agreement that has to be complete before the first
   * delivery can be booked describes a negotiation that finished, and these
   * do not: a consignor turns up with something new and the rate for it is
   * agreed then. Supplying these adds the item to the agreement as part of
   * receiving it, in the same transaction, so the rate is on file before any
   * of it can be sold.
   */
  pricingMethod?: "PERCENTAGE" | "FIXED" | null;
  pricingValue?: number | null;
};

export type ConsignmentReceiptInput = {
  companyId: string;
  /** The consignor. Must be a supplier with an agreement on file. */
  partnerId: string;
  locationId: string;
  docDate: string;
  memo?: string | null;
  reference?: string | null;
  lines: ConsignmentReceiptLine[];
};

async function _postConsignmentReceipt(tx: TransactionSql, input: ConsignmentReceiptInput) {
  if (input.lines.length === 0) throw new Error("A consignment receipt needs at least one line");
  assertLines(input.lines);

  const { companyId, partnerId, locationId, docDate } = input;

  const [partner] = await tx`
    select is_supplier, code from business_partner where id = ${partnerId} and company_id = ${companyId}`;
  if (!partner) throw new Error("Partner not found");
  if (!partner.is_supplier) throw new Error("Consigned goods can only be received from a supplier");

  const [agreement] = await tx`
    select id from consignment_agreement where company_id = ${companyId} and partner_id = ${partnerId}`;
  if (!agreement) throw new Error(`${partner.code} has no consignment agreement on file`);

  const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
  const fiscalYear = fyRows[0]?.fy ?? null;
  if (!fiscalYear) throw noFiscalYear(docDate);

  // No journal entry will exist for this document, so fn_journal_entry_period
  // never runs for it and the usual period lock never fires. Checked
  // directly instead: a closed period should refuse every document dated
  // into it, not only the ones that happen to touch the ledger.
  const [period] = await tx`
    select status from fiscal_period
     where company_id = ${companyId} and ${docDate}::date between start_date and end_date`;
  if (!period) throw new Error(`No fiscal period covers ${docDate}`);
  if (period.status !== "OPEN") {
    throw new Error(`Fiscal period is ${period.status}; cannot post on ${docDate}`);
  }

  const noRows = await tx`
    select fn_next_document_no(${companyId}, 'CONSIGNMENT_RECEIPT', ${docDate}::date) as no`;
  const docNo = noRows[0].no;

  // net_total/gross_total are 0 deliberately, not a $0 sale wearing a real
  // one's clothes (the free-of-charge bug fixed earlier). This document
  // genuinely has nothing to total: nothing here is owned yet.
  const [doc] = await tx`
    insert into document
      (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
       partner_id, location_id, currency, exchange_rate, status,
       net_total, tax_total, gross_total, memo, posted_at, reference)
    values
      (${companyId}, 'CONSIGNMENT_RECEIPT', ${docNo}, ${fiscalYear}, ${docDate}::date,
       ${docDate}::date, ${partnerId}, ${locationId}, 'MMK', 1, 'POSTED',
       0, 0, 0, ${input.memo ?? null}, now(), ${input.reference ?? null})
    returning id`;

  let lineNo = 0;
  for (const line of input.lines) {
    lineNo++;

    const [item] = await tx`
      select id, code, name, base_uom_id, is_stocked from item
       where id = ${line.itemId} and company_id = ${companyId}`;
    if (!item) throw new Error(`Line ${lineNo}: item not found`);
    if (!item.is_stocked) {
      throw new Error(`Line ${lineNo}: ${item.code} (${item.name}) is not stocked and cannot be received`);
    }

    type AgreementLine = {
      id: string; item_id: string; pricing_method: string; pricing_value: number;
    };
    const findLine = async (where: ReturnType<typeof tx>) =>
      (await where)[0] as AgreementLine | undefined;

    let al: AgreementLine | undefined;

    if (line.agreementLineId) {
      al = await findLine(tx`
        select id, item_id, pricing_method, pricing_value from consignment_agreement_line
         where id = ${line.agreementLineId} and agreement_id = ${agreement.id} and is_active`);
      if (!al) throw new Error(`Line ${lineNo}: that agreement line does not exist or is not active`);
    } else {
      // Not named on the receipt. Either the item is already on the agreement
      // — in which case use that, rather than making a second line for the
      // same item — or the terms arrived with the shipment and go on file now.
      al = await findLine(tx`
        select id, item_id, pricing_method, pricing_value from consignment_agreement_line
         where agreement_id = ${agreement.id} and item_id = ${line.itemId} and is_active`);

      if (!al) {
        const method = line.pricingMethod;
        const value = Number(line.pricingValue);
        if (method !== "PERCENTAGE" && method !== "FIXED") {
          throw new Error(
            `Line ${lineNo}: ${item.code} is not on this consignor's agreement. `
            + `Say how it settles — a percentage of the sale, or a fixed amount a unit.`
          );
        }
        if (!Number.isFinite(value) || value <= 0) {
          throw new Error(`Line ${lineNo}: enter what ${item.code} settles at`);
        }
        if (method === "PERCENTAGE" && value > 100) {
          throw new Error(`Line ${lineNo}: a percentage cannot exceed 100`);
        }
        al = await findLine(tx`
          insert into consignment_agreement_line
            (company_id, agreement_id, item_id, pricing_method, pricing_value)
          values (${companyId}, ${agreement.id}, ${line.itemId}, ${method}, ${value})
          returning id, item_id, pricing_method, pricing_value`);
      }
    }
    if (!al) throw new Error(`Line ${lineNo}: could not resolve the settlement terms`);
    if (al.item_id !== line.itemId) {
      throw new Error(`Line ${lineNo}: names an agreement line for a different item`);
    }

    await tx`
      insert into document_line
        (company_id, document_id, line_no, item_id, location_id,
         entered_qty, entered_uom_id, base_qty, unit_price, net_amount, tax_amount, gross_amount)
      values
        (${companyId}, ${doc.id}, ${lineNo}, ${line.itemId}, ${locationId},
         ${line.qty}, ${item.base_uom_id}, ${line.qty}, 0, 0, 0, 0)`;

    await tx`
      insert into consignment_lot
        (company_id, item_id, location_id, agreement_line_id, receipt_document_id,
         pricing_method, pricing_value, received_date, qty_received)
      values
        (${companyId}, ${line.itemId}, ${locationId}, ${al.id}, ${doc.id},
         ${al.pricing_method}, ${al.pricing_value}, ${docDate}::date, ${line.qty})`;
  }

  // No writeJournal call and journal_entry_id stays null. See the migration
  // for how fn_document_immutable and fn_document_line_immutable were
  // amended to still freeze this document once it is POSTED.
  return { id: doc.id as string, docNo: docNo as string };
}

export async function postConsignmentReceipt(input: ConsignmentReceiptInput, outer?: TransactionSql) {
  return inTransaction(outer, (tx) => _postConsignmentReceipt(tx, input));
}

// =========================================================================
// Item import
// =========================================================================

export type ImportRow = {
  row: number;
  barcode: string;
  name: string;
  shortName?: string | null;
  itemId: string | null;
  /** itemId is a hidden product: shown again. */
  hidden?: boolean;
  /** Further barcodes of the product. */
  otherCodes?: string[];
  categoryId: string;
  /** From the category; NONE where the company has serial tracking off. */
  identity?: string;
  brandId: string | null;
  uomId: string;
  /** The item's own piece of the code. `code` is composed from it by trigger
   *  and is never written here — see migration 0012. */
  serial: string;
  /** What it sells for, where the sheet said. Null is an unpriced item. */
  salePrice?: number | null;
  /** The serial is the whole code (typed, or numbered under a model code). */
  codeIsManual?: boolean;
  /** A variant: the model it belongs to (made here when parentId is null) and its options. */
  model?: { key: string; name: string; parentId: string | null; parentSerial: string; parentManual: boolean;
            optionIds: string[]; attributeIds: string[]; nameIsCustom: boolean };
};

/**
 * Creates the items a spreadsheet describes, as one act.
 *
 * The whole import is a single transaction. That is the point rather than a
 * detail: an import that created four hundred items and failed on the four
 * hundred and first would leave a half-populated catalogue that looks
 * imported, and the only way to find out which half arrived is to read it.
 * Either all of it lands or none of it does.
 *
 * It writes nothing to the ledger and moves no stock, because an item is not
 * a quantity. A new item exists with no stock and no cost until a goods
 * receipt or an opening stock adjustment gives it both — those are documents,
 * they post, and they are entered as themselves rather than as columns on a
 * setup sheet.
 *
 * Rows arrive already validated. This function deliberately re-checks nothing
 * except what only the database can know at the moment of writing, because a
 * second, differently-worded copy of the rules would eventually disagree with
 * the first.
 */
export async function importItems(input: {
  companyId: string;
  filename: string;
  rowCount: number;
  rows: ImportRow[];
}) {
  const { companyId, filename, rows } = input;
  if (rows.length === 0) throw new Error("There is nothing to import");

  return sql.begin(async (tx) => {
    // Two imports at once would read the same next number; the second waits.
    await tx`select pg_advisory_xact_lock(hashtext('import_batch:' || ${companyId}))`;
    const [{ next }] = await tx`
      select coalesce(max(substring(ref from '[0-9]+$')::int), 0) + 1 as next
        from import_batch where company_id = ${companyId}`;
    const ref = `IMP-${String(next).padStart(6, "0")}`;

    const [batch] = await tx`
      insert into import_batch (company_id, ref, filename, row_count)
      values (${companyId}, ${ref}, ${filename}, ${input.rowCount})
      returning id`;

    // A barcode already in the catalogue is left exactly as it is. An
    // import that quietly rewrote an item's category, brand or code would
    // edit master data as a side effect of a file someone uploaded to add
    // something else, which is not what "import items" says it does.
    // One that was hidden comes back, as the sheet has it.
    const matched = rows.filter((r) => r.itemId && !r.hidden).length;
    const fresh = rows.filter((r) => !r.itemId);
    const back = rows.filter((r) => r.itemId && r.hidden);

    // The serial the sheet asked for, and the trigger composes the code from
    // it and the category — what the preview showed. Inserted as a set,
    // chunked; matched back by category and serial, which the code makes
    // unique.
    const key = (groupId: string, serial: string) => `${groupId}|${serial}`;
    const idOf = new Map<string, string>();
    // Each unit is tracked the way its category says (an iPhone by IMEI), as
    // the product form does; nothing is tracked where the company switched
    // serial numbers off (0200).
    const [feat] = await tx`select coalesce((features->>'serial_tracking')::boolean, true) as on from company where id = ${companyId}`;
    // Models first: each new one once, as the product form makes it (not sold
    // itself; its variants are). An existing model is reused as it is.
    const parentOf = new Map<string, string>();
    for (const r of fresh) {
      if (!r.model) continue;
      if (r.model.parentId) { parentOf.set(r.model.key, r.model.parentId); continue; }
      if (parentOf.has(r.model.key)) continue;
      const [p] = await tx`
        insert into item (company_id, item_group_id, serial, code_is_manual, name, brand_id, base_uom_id,
                          is_stocked, import_batch_id, identity)
        values (${companyId}, ${r.categoryId}, ${r.model.parentSerial}, ${r.model.parentManual}, ${r.model.name},
                ${r.brandId}, ${r.uomId}, true, ${batch.id}, ${feat.on ? (r.identity ?? "NONE") : "NONE"})
        returning id`;
      parentOf.set(r.model.key, p.id as string);
    }
    // What each model varies by, in the attributes' own order; added to an
    // existing model only where it did not vary by that before.
    const varies = new Map<string, Set<string>>();
    for (const r of fresh) if (r.model) {
      const s = varies.get(parentOf.get(r.model.key)!) ?? new Set<string>();
      r.model.attributeIds.forEach((a) => s.add(a));
      varies.set(parentOf.get(r.model.key)!, s);
    }
    const attrRows = [...varies].flatMap(([itemId, ids]) => [...ids].map((attributeId, k) =>
      ({ item_id: itemId, attribute_id: attributeId, sort_order: k })));
    if (attrRows.length) {
      await tx`insert into item_variant_attribute ${tx(attrRows)} on conflict (item_id, attribute_id) do nothing`;
    }

    for (let i = 0; i < fresh.length; i += 1000) {
      const made = await tx`insert into item ${tx(fresh.slice(i, i + 1000).map((r) => ({
        company_id: companyId, item_group_id: r.categoryId, serial: r.serial, name: r.name,
        short_name: r.shortName || null, barcode: r.barcode || null, brand_id: r.brandId, base_uom_id: r.uomId,
        is_stocked: true, import_batch_id: batch.id,
        identity: feat.on ? (r.identity ?? "NONE") : "NONE",
        code_is_manual: Boolean(r.codeIsManual),
        parent_item_id: r.model ? parentOf.get(r.model.key)! : null,
        name_is_custom: Boolean(r.model?.nameIsCustom),
        valuation_method: r.model ? "FIFO" : "WEIGHTED_AVERAGE",
      })))} returning id, item_group_id, serial`;
      for (const m of made) idOf.set(key(m.item_group_id as string, m.serial as string), m.id as string);
    }
    const optionRows = fresh.flatMap((r) => (r.model?.optionIds ?? []).map((optionId) =>
      ({ item_id: idOf.get(key(r.categoryId, r.serial))!, option_id: optionId })));
    for (let i = 0; i < optionRows.length; i += 5000) {
      await tx`insert into item_variant_option ${tx(optionRows.slice(i, i + 5000))}`;
    }

    for (const r of back) {
      await tx`
        update item i set is_active = true, brand_id = coalesce(${r.brandId}, i.brand_id), short_name = coalesce(${r.shortName || null}, i.short_name),
               identity = case when ${stockMoved(sql`i.id`)} then i.identity else ${feat.on ? (r.identity ?? "NONE") : "NONE"} end
         where i.id = ${r.itemId} and i.company_id = ${companyId}`;
    }
    // A variant is shown under its model, so a hidden model comes back with it, tracked alike.
    await tx`
      update item p set is_active = true,
             identity = coalesce((select min(c.identity) from item c where c.parent_item_id = p.id and c.is_active having count(distinct c.identity) = 1), p.identity)
       where p.company_id = ${companyId} and not p.is_active
         and (p.id = any(${[...parentOf.values()]}::uuid[])
              or exists (select 1 from item c where c.parent_item_id = p.id and c.id = any(${back.map((r) => r.itemId as string)}::uuid[])))`;

    // The same write the new-item form makes: a sale price belongs to a
    // price level — Retail in a retail shop, else the first by sort order.
    const priced = [...fresh, ...back].filter((r) => r.salePrice && r.salePrice > 0);
    if (priced.length) {
      const [level] = await tx`
        select id from price_level where company_id = ${companyId}
         order by (code = 'RETAIL' and (select retail_mode from company where id = ${companyId})) desc,
                  sort_order, code limit 1`;
      if (level) {
        const prices = priced.map((r) => ({
          company_id: companyId, item_id: r.itemId ?? idOf.get(key(r.categoryId, r.serial))!,
          price_level_id: level.id, uom_id: r.uomId, currency: "MMK", price: r.salePrice,
        }));
        for (let i = 0; i < prices.length; i += 5000) {
          await tx`insert into item_price ${tx(prices.slice(i, i + 5000))}
            on conflict (company_id, item_id, price_level_id, uom_id, currency, valid_from) do update set price = excluded.price`;
        }
      }
    }
    // The numbers a list gives a phone's other pieces, or another branch gives it: more barcodes of the one product.
    const more = rows.flatMap((r) => (r.otherCodes ?? []).map((barcode) => ({ company_id: companyId, item_id: r.itemId ?? idOf.get(key(r.categoryId, r.serial))!, barcode, note: `From ${ref}` })));
    if (more.length) {
      // One that is some other product's or pack's barcode stays theirs.
      const used = new Set((await tx`select barcode from item where company_id = ${companyId} and barcode in ${tx(more.map((m) => m.barcode))}
        union select barcode from item_uom where company_id = ${companyId} and barcode in ${tx(more.map((m) => m.barcode))}`).map((r) => r.barcode as string));
      const free = more.filter((m) => !used.has(m.barcode));
      if (free.length) await tx`insert into item_barcode ${tx(free)} on conflict (company_id, barcode) do nothing`;
    }
    const created = fresh.length + back.length;

    return {
      ref,
      batchId: batch.id as string,
      itemsCreated: created,
      itemsMatched: matched,
    };
  });
}

// -------------------------------------------- negative stock reconcile --

/**
 * Brings recorded stock back up to what is physically there, at the price the
 * goods were charged out at.
 *
 * The user confirms; they do not type a figure. The price was decided when
 * the goods left — from the supplier's purchase invoice where there is one —
 * and is stored on the shortfall, so the adjustment values the returning
 * units at exactly what the sale charged for them. Letting someone key a
 * different number here would put the correction and the cost of sale out of
 * step, which is the whole thing this is fixing.
 *
 * It posts a real stock adjustment: a movement, a FIFO layer at that price,
 * and Dr Inventory / Cr Stock Adjustment. Then it settles the shortfall
 * against that document, so the same units cannot be reconciled twice.
 */
export async function reconcileNegativeStock(input: {
  companyId: string;
  /** Which shortfalls to clear. Each is settled in full. */
  negativeStockIds: string[];
  docDate: string;
  memo?: string | null;
}) {
  const { companyId, negativeStockIds } = input;
  if (negativeStockIds.length === 0) throw new Error("Nothing selected to reconcile");

  return sql.begin(async (tx) => {
    // Locked before reading, so two people reconciling the same shortfall
    // cannot both find it outstanding and both post an adjustment for it.
    await tx`
      select id from negative_stock
       where company_id = ${companyId} and id in ${tx(negativeStockIds)}
         for update`;

    const rows = await tx`
      select ns.id, ns.item_id, ns.location_id, ns.provisional_unit_cost,
             ns.qty - coalesce(sum(s.qty), 0) as outstanding
        from negative_stock ns
        left join negative_stock_settlement s on s.negative_stock_id = ns.id
       where ns.company_id = ${companyId} and ns.id in ${tx(negativeStockIds)}
       group by ns.id, ns.item_id, ns.location_id, ns.provisional_unit_cost
      having ns.qty - coalesce(sum(s.qty), 0) > 0.0001`;

    if (rows.length === 0) throw new Error("Those shortfalls have already been reconciled");

    /**
     * A transfer's shortage cannot be reconciled here either.
     *
     * This brings the source warehouse back up at the provisional cost, which
     * is right for goods that left the company and wrong for goods that only
     * moved: those are at the destination, in a lot built at that same
     * provisional figure. Clearing the shortage here would settle it without
     * anyone ever establishing what the goods really cost, and the receipt
     * that would have raised the question finds nothing left to refuse.
     *
     * The receipt path already refuses these. Guarding only there would leave
     * this as the way round it — the protection has to hold wherever the
     * shortage can be settled.
     *
     * The whole batch, not the supported part of it. A reconciliation that
     * quietly dropped one line would report success while leaving the thing
     * it was asked to clear outstanding, and somebody would have to notice.
     */
    const moved = await tx`
      select n.id, i.code as item_code, i.name as item_name,
             d.doc_no, l.code as dest
        from negative_stock n
        join item i on i.id = n.item_id
        join document d on d.id = n.document_id
        left join location l on l.id = n.to_location_id
       where n.company_id = ${companyId} and n.id in ${tx(negativeStockIds)}
         and n.to_location_id is not null`;
    if (moved.length > 0) {
      const one = moved[0] as unknown as {
        item_code: string; item_name: string; doc_no: string; dest: string | null;
      };
      throw new Error(
        `${one.item_code} (${one.item_name}) was moved short by ${one.doc_no}`
        + `${one.dest ? ` to ${one.dest}` : ""}, and those goods are at the `
        + `destination rather than gone. Reconciling here would clear the `
        + `shortage at the figure the transfer guessed, leaving that stock `
        + `costed at it for good. Correcting the cost of stock moved short `
        + `between warehouses is not supported yet`
        + `${moved.length > 1 ? `, and ${moved.length} of the selected lines are like this` : ""}`
        + `. Nothing has been reconciled.`
      );
    }

    // One adjustment per location: a stock adjustment belongs to a warehouse,
    // and lumping two warehouses into one document would post movements at a
    // location the document does not name.
    const byLocation = new Map<string, {
      id: string; itemId: string; qty: number; unitCost: number;
    }[]>();
    for (const r of rows as unknown as {
      id: string; item_id: string; location_id: string;
      provisional_unit_cost: string; outstanding: string;
    }[]) {
      const list = byLocation.get(r.location_id) ?? [];
      list.push({
        id: r.id, itemId: r.item_id,
        qty: round4(Number(r.outstanding)),
        unitCost: Number(r.provisional_unit_cost),
      });
      byLocation.set(r.location_id, list);
    }

    const documents: string[] = [];
    for (const [locationId, list] of byLocation) {
      const doc = await _postStockAdjustment(tx, {
        companyId,
        locationId,
        docDate: input.docDate,
        memo: input.memo ?? "Negative stock reconciliation",
        lines: list.map((l) => ({ itemId: l.itemId, qty: l.qty, unitCost: l.unitCost })),
      });
      documents.push(doc.docNo);

      // Settled at the same price it was charged out at, so there is no
      // variance here by construction — unlike a receipt arriving later,
      // where the supplier's real figure may differ from what was assumed.
      for (const l of list) {
        const [mv] = await tx`
          select id from stock_movement
           where document_id = ${doc.id} and item_id = ${l.itemId}
           limit 1`;
        await tx`
          insert into negative_stock_settlement
            (company_id, negative_stock_id, document_id, stock_movement_id, qty, actual_unit_cost)
          values (${companyId}, ${l.id}, ${doc.id}, ${mv?.id ?? null}, ${l.qty}, ${l.unitCost})`;
      }
    }

    return {
      documents,
      reconciled: rows.length,
      units: round4(rows.reduce((t: number, r: any) => t + Number(r.outstanding), 0)),
    };
  });
}

// ------------------------------------------------------------------ void --

/**
 * Voids a posted document by posting its mirror image.
 *
 * Every line of the original entry is negated into a new entry, so the two
 * together net to zero on every account, in every currency, at every branch.
 * Nothing is edited: the original keeps its number, its lines and its entry,
 * and gains a link to the reversal. The subledgers and the control accounts
 * therefore move together, which is the whole reason this is a reversal
 * rather than a flag.
 *
 * The reversal is its own document, numbered in its own right, so it appears
 * in the ledger and on reports as the event it is. It carries the same
 * partner and totals as the original — negated — because a reversal that
 * looked like nothing in particular would be impossible to read six months
 * later.
 */
// -------------------------------------------------------- year end close --

export type YearEndCloseInput = {
  companyId: string;
  fiscalYearId: string;
  /** Why, in words. Optional — the document explains itself well enough. */
  memo?: string | null;
};

/**
 * Empty the year's trading into equity, then shut the year.
 *
 * A revenue account records one year's selling. Carried into the next it
 * would make April's income statement open with March's sales, and the
 * balance sheet would never show what the company had actually earned. So at
 * the year end every profit and loss account is brought to nil against
 * retained earnings, where the result stops being this year's and becomes
 * the company's.
 *
 *   Dr each revenue account (they carry credit balances)
 *   Cr each cost account   (they carry debit balances)
 *   Cr Retained Earnings with the profit — or Dr it with the loss
 *
 * Balances come from journal lines *dated* inside the year rather than from
 * documents filed under it. A period lock is about dates, the income
 * statement reads dates, and an entry dated into March belongs to March
 * whatever its document says.
 *
 * Closing the periods is part of the same transaction, not a follow-up.
 * Emptying the accounts and leaving the year open is the trap this exists to
 * avoid: somebody books a March invoice in June, and retained earnings is
 * quietly wrong with nothing on the face of the books to say so. The journal
 * posts first — the period trigger would refuse it otherwise — and the doors
 * shut behind it.
 */
export async function postYearEndClose(input: YearEndCloseInput, outer?: TransactionSql) {
  return inTransaction(outer, async (tx) => {
    const { companyId, fiscalYearId } = input;

    // Dates formatted in SQL: the driver hands back a Date object, and
    // String()ing one gives "Wed Mar 31" rather than a date the rest of the
    // engine can use.
    const [fy] = await tx`
      select id, code, status,
             to_char(start_date, 'YYYY-MM-DD') as start_date,
             to_char(end_date,   'YYYY-MM-DD') as end_date
        from fiscal_year
       where id = ${fiscalYearId} and company_id = ${companyId}`;
    if (!fy) throw new Error("That fiscal year does not exist");
    if (fy.status !== "OPEN") {
      throw new Error(`Fiscal year ${fy.code} is already ${String(fy.status).toLowerCase()}`);
    }

    const [standing] = await tx`
      select doc_no from document
       where company_id = ${companyId} and fiscal_year_id = ${fiscalYearId}
         and doc_type = 'YEAR_END_CLOSE' and status <> 'REVERSED'
         -- Not the mirror a void writes: it is the same type against the
         -- same year, and counting it would make a reopened year
         -- permanently unclosable.
         and reverses_document_id is null`;
    if (standing) {
      throw new Error(`${standing.doc_no} already closes ${fy.code}. Void it to reopen the year.`);
    }

    // Dated the last day of the year, always. A close dated anywhere else
    // would sit in a period it does not belong to, and the entry that zeroes
    // March would land in April's income statement.
    const docDate = fy.end_date as string;

    const balances = await tx`
      select jl.account_id, sum(jl.base_amount) as amount
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
        join account a on a.id = jl.account_id
       where jl.company_id = ${companyId}
         and a.account_type in ('REVENUE','COGS','EXPENSE')
         and je.entry_date between ${fy.start_date} and ${fy.end_date}
       group by jl.account_id
      having sum(jl.base_amount) <> 0`;

    if (balances.length === 0) {
      throw new Error(
        `${fy.code} has no profit or loss to close. Nothing traded in it, so there `
        + `is nothing to move into retained earnings.`
      );
    }

    const scale = await currencyScale(tx, companyId);
    const journal: JournalLine[] = [];
    let result = 0;

    for (const b of balances) {
      const amount = roundMoney(Number(b.amount), scale);
      if (amount === 0) continue;
      // The mirror of what the account carries, so it ends the year at nil.
      journal.push({ accountId: b.account_id as string, amount: -amount });
      result += amount;
    }

    const retained = await tx`
      select fn_system_account(${companyId}, 'RETAINED_EARNINGS') as a`;
    if (!retained[0]?.a) {
      throw new Error(
        "No Retained Earnings account is set for this company. Set one under "
        + "Master data → Chart of Accounts before closing a year."
      );
    }
    journal.push({ accountId: retained[0].a as string, amount: roundMoney(result, scale) });

    const noRows = await tx`
      select fn_next_document_no(${companyId}, 'YEAR_END_CLOSE', ${docDate}::date) as no`;
    const docNo = noRows[0].no;

    // A profit is a credit to equity, so `result` is negative when the year
    // made money. Reported the other way round, which is how anybody asking
    // means the question.
    const profit = roundMoney(-result, scale);

    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
         currency, exchange_rate, status,
         net_total, tax_total, gross_total, memo, posted_at)
      values
        (${companyId}, 'YEAR_END_CLOSE', ${docNo}, ${fiscalYearId},
         ${docDate}::date, ${docDate}::date, 'MMK', 1, 'POSTED',
         ${profit}, 0, ${profit},
         ${input.memo?.trim() || `Closing ${fy.code}`}, now())
      returning id`;

    const entryId = await writeJournal(
      tx, companyId, docDate, "YEAR_END_CLOSE", doc.id as string,
      `Year end close ${fy.code}`, journal,
    );
    // Without this the document has a journal but does not know it, and
    // every screen — and voidDocument — reads it as having posted nothing.
    await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;

    // Now the doors. Periods first, then the year, both inside this
    // transaction — a close that half-shut the year would be worse than one
    // that never ran.
    await tx`
      update fiscal_period set status = 'CLOSED'
       where fiscal_year_id = ${fiscalYearId} and company_id = ${companyId}
         and status = 'OPEN'`;
    await tx`
      update fiscal_year set status = 'CLOSED'
       where id = ${fiscalYearId} and company_id = ${companyId}`;

    return {
      id: doc.id as string,
      docNo: docNo as string,
      profit,
      accounts: balances.length,
    };
  });
}

/**
 * Let a closed year be posted into again.
 *
 * Voiding the close is what reopens it — the reversal is a document of its
 * own and the original stays on file, so "this year was closed, then
 * reopened on the 14th" is readable afterwards. The periods have to be
 * opened first or the reversing entry cannot post into them.
 */
export async function reopenFiscalYear(
  input: { companyId: string; fiscalYearId: string; reason?: string | null },
  outer?: TransactionSql,
) {
  return inTransaction(outer, async (tx) => {
    const { companyId, fiscalYearId } = input;

    const [fy] = await tx`
      select id, code, status from fiscal_year
       where id = ${fiscalYearId} and company_id = ${companyId}`;
    if (!fy) throw new Error("That fiscal year does not exist");

    const [close] = await tx`
      select id, doc_no from document
       where company_id = ${companyId} and fiscal_year_id = ${fiscalYearId}
         and doc_type = 'YEAR_END_CLOSE' and status <> 'REVERSED'
         and reverses_document_id is null`;
    if (!close) throw new Error(`${fy.code} has no standing close to reverse`);

    await tx`
      update fiscal_period set status = 'OPEN'
       where fiscal_year_id = ${fiscalYearId} and company_id = ${companyId}
         and status = 'CLOSED'`;
    await tx`
      update fiscal_year set status = 'OPEN'
       where id = ${fiscalYearId} and company_id = ${companyId}`;

    await voidDocument({
      documentId: close.id as string,
      reason: input.reason?.trim() || `Reopening ${fy.code}`,
    }, tx);

    return { reopened: fy.code as string, voided: close.doc_no as string };
  });
}

/* ------------------------------------------------------------- drafts --
 *
 * A draft is not a document. It has no number, no journal entry, no stock
 * movement and no effect on any report — it is the form, kept, so that
 * leaving a half-written voucher does not throw the work away.
 *
 * It lives in lib/posting.ts anyway, because everything that writes a
 * document-shaped thing lives here and a second place to look would be one
 * too many.
 */

/** The document kinds a draft may hold — mirrors document_draft's check. */
export type DraftDocType =
  | "SALES_INVOICE" | "PURCHASE_INVOICE" | "SALES_ORDER" | "PURCHASE_ORDER" | "GOODS_RECEIPT";

export type DraftInput = {
  companyId: string;
  /** Set when replacing a draft already saved, so Save twice makes one row. */
  draftId?: string | null;
  docType: DraftDocType;
  partnerId?: string | null;
  docDate?: string | null;
  /** The form as submitted. Read back verbatim; never interpreted here. */
  payload: Record<string, unknown>;
  /** For the list only — what the draft is worth and how many lines it has. */
  total?: number;
  lineCount?: number;
};

export async function saveDocumentDraft(input: DraftInput): Promise<{ id: string }> {
  const {
    companyId, draftId, docType, partnerId, docDate,
    payload, total = 0, lineCount = 0,
  } = input;

  if (draftId) {
    const rows = await sql`
      update document_draft
         set partner_id = ${partnerId ?? null},
             doc_date   = ${docDate ?? null},
             total      = ${total},
             line_count = ${lineCount},
             payload    = ${sql.json(payload as never)},
             updated_at = now()
       where id = ${draftId} and company_id = ${companyId}
       returning id`;
    // Gone while the form was open — saving again should keep the work
    // rather than fail, so it falls through and writes a new one.
    if (rows.length > 0) return { id: rows[0].id as string };
  }

  const [row] = await sql`
    insert into document_draft
      (company_id, doc_type, partner_id, doc_date, total, line_count, payload)
    values
      (${companyId}, ${docType}, ${partnerId ?? null}, ${docDate ?? null},
       ${total}, ${lineCount}, ${sql.json(payload as never)})
    returning id`;
  return { id: row.id as string };
}

/**
 * Throw a draft away.
 *
 * Takes an optional transaction so posting can discard the draft it came
 * from in the same breath as writing the invoice — a draft that outlived
 * its own posting would invite the work being entered twice.
 */
export async function deleteDocumentDraft(
  companyId: string, draftId: string, tx?: TransactionSql,
): Promise<void> {
  const db = tx ?? sql;
  await db`delete from document_draft
            where id = ${draftId} and company_id = ${companyId}`;
}

export async function voidDocument(input: {
  documentId: string;
  reason?: string | null;
  /**
   * Somebody has looked at the shelf and the goods are on it.
   *
   * Required before a void puts stock back, and required for the same reason
   * allowNegativeStock is required before a posting takes stock it has no
   * record of: the system cannot see a warehouse. Voiding a counter sale
   * keyed in error, seconds later, with the goods still on the counter, is
   * one thing. Voiding it after the customer has carried them out is another,
   * and putting the stock back then makes the books say there is something
   * on the shelf that is not.
   *
   * Only asked where it is load-bearing — a void that moves no stock never
   * needs it.
   */
  goodsBack?: boolean;
}, tx?: TransactionSql) {
  return inTransaction(tx, async (t) => voidDocumentIn(t, input));
}

/**
 * The same void, inside a transaction the caller already owns.
 *
 * A correction is a void and a re-posting that must both happen or neither:
 * a void with no replacement is a deletion, and a replacement with no void is
 * a duplicate. Neither is what anybody asked for, and the only way to
 * guarantee it is one transaction — which means the void cannot open its own.
 */
async function voidDocumentIn(
  tx: TransactionSql,
  input: { documentId: string; reason?: string | null; goodsBack?: boolean; claimed?: boolean;
           /** Set only when the document's owner is being voided and takes this with it. */
           viaOwner?: boolean;
           /** Set only by undoOpeningBatch: opening stock comes off the shelf like a receipt's. */
           openingUndo?: boolean }
) {
  const { documentId } = input;
  {
    // Locked before anything is read, so two people voiding the same document
    // at once cannot both find it un-voided and both post a reversal.
    const [doc] = await tx`
      select id, company_id, doc_type, doc_no, partner_id, location_id, currency,
             exchange_rate, net_total, tax_total, gross_total, journal_entry_id,
             status, reversed_by_document_id, fiscal_year_id, voucher_direction,
             lifecycle_owner_id, ar_on_handover, driver_id, repair_id,
             to_char(doc_date, 'YYYY-MM-DD') as doc_date,
             to_char(posting_date, 'YYYY-MM-DD') as posting_date
        from document where id = ${documentId} for update`;
    if (!doc) throw new Error("That document no longer exists");
    if (doc.status === "DRAFT") {
      throw new Error(`${doc.doc_no} is a draft — delete it rather than voiding it`);
    }
    if (doc.status !== "POSTED" || doc.reversed_by_document_id) {
      throw new Error(`${doc.doc_no} is already ${String(doc.status).toLowerCase()}`);
    }

    // The same analysis the confirmation screen showed, re-run against the
    // database as it is now rather than as it was when the screen was drawn.
    // Something downstream can be posted between looking and confirming, and
    // that is exactly the case worth catching.
    const plan = await planVoidIn(tx, documentId, { viaOwner: input.viaOwner === true, openingUndo: input.openingUndo === true });
    if (!plan.canVoid) {
      throw new Error(plan.blockers.map((b: VoidBlocker) => b.reason).join(" "));
    }

    /**
     * What this document composed goes with it.
     *
     * A counter sale is one act that writes three documents: the invoice, the
     * delivery that takes the stock out, and — when the money is taken at the
     * counter — the receipt. Undoing the act has to undo all three, and the
     * user who never wrote two of them should not be asked to.
     *
     * Children first, so nothing is half-undone: each is planned and refused
     * on its own terms, and a refusal anywhere throws before the parent's
     * reversal is written. The whole thing is one transaction, so a refusal
     * leaves the books exactly as they were.
     *
     * Only what names this document as its owner. A delivery somebody raised
     * against this invoice is their document, blocks this void, and is never
     * reached here.
     */
    const owned = await tx`
      select id, doc_no from document
       where lifecycle_owner_id = ${documentId} and status = 'POSTED'
       order by doc_type`;

    /**
     * Stock does not come back because a document was undone. Somebody has to
     * have looked.
     *
     * Asked here rather than at the screen because a screen is one caller.
     * What makes this safe is the same thing that makes allowNegativeStock
     * safe: the engine refuses without it, so an importer or a script cannot
     * quietly put stock on a shelf it has never seen.
     */
    // What it composed, and what it moved itself — a counter sale's invoice.
    const restoring = await tx`
      select coalesce(sum(-sm.qty), 0) as qty
        from stock_movement sm
        join document d on d.id = sm.document_id
       where (d.lifecycle_owner_id = ${documentId}
              or (d.id = ${documentId} and d.doc_type = 'SALES_INVOICE'))
         and d.status = 'POSTED' and sm.qty < 0`;
    const comingBack = Number((restoring as unknown as { qty: string }[])[0]?.qty ?? 0);
    if (comingBack > 0 && input.goodsBack !== true) {
      throw new Error(
        `Voiding ${doc.doc_no} puts ${comingBack} unit${comingBack === 1 ? "" : "s"} back on `
        + `the shelf. Confirm the goods are physically there. If the customer still has `
        + `them, this is not a void — raise a sales return when they come back.`
      );
    }
    if (!input.claimed) await claimVoidSeries(tx, documentId);
    for (const child of owned as unknown as { id: string; doc_no: string }[]) {
      await voidDocumentIn(tx, {
        claimed: true,
        viaOwner: true,
        documentId: child.id,
        reason: input.reason
          ? `${input.reason} (with ${doc.doc_no})`
          : `Reversed with ${doc.doc_no}`,
      });
    }

    const lines = await tx`
      -- Cost centre and project are deliberately not read: writeJournal has
      -- nowhere to put them, and nothing in this system has ever set one, so
      -- reading them would imply a fidelity the reversal does not have.
      -- base_amount, not amount: on a line kept in yuan, amount is the yuan.
      select account_id, base_amount as amount, location_id, partner_id,
             currency, amount as fc_amount, memo
        from journal_line where journal_entry_id = ${doc.journal_entry_id}
       order by line_no`;
    // Baskets of goods that cost nothing post nothing either (0303).
    const mayPostNothing = !!doc.ar_on_handover || ["FREE_GOODS", "BASKET_MADE", "BASKET_OPENED"].includes(doc.doc_type as string);
    if (lines.length === 0 && !mayPostNothing) {
      // planVoidIn refuses this above, in words that say why. Kept as the
      // last line of defence for a caller that reaches this function some
      // other way, and deliberately the same sentence the plan uses, so the
      // two can never tell a reader different things.
      throw new Error(
        `${doc.doc_no} posted nothing to the ledger, so there is no entry to `
        + `reverse. Nothing about it can be undone by voiding.`
      );
    }

    // The original's own direction, so a voided cash receipt is numbered on
    // the receipt series rather than starting a second one. 0038 keys the
    // counter on the prefix, so this can no longer collide either way — but
    // passing it keeps the reversal filed where a reader would look for it.
    const docNoRows = await tx`
      select fn_next_document_no(${doc.company_id}, ${numberedAs(doc)},
                                 ${plan.reversalDate}::date,
                                 ${doc.voucher_direction ?? null}) as no`;
    const reversalNo = docNoRows[0].no;

    const [reversal] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
         partner_id, location_id, currency, exchange_rate, status,
         net_total, tax_total, gross_total, memo, reverses_document_id,
         voucher_direction, posted_at, ar_on_handover, driver_id)
      values
        (${doc.company_id}, ${doc.doc_type}, ${reversalNo},
         fn_fiscal_year_for(${doc.company_id}, ${plan.reversalDate}::date),
         ${plan.reversalDate}::date, ${plan.reversalDate}::date,
         ${doc.partner_id}, ${doc.location_id}, ${doc.currency}, ${doc.exchange_rate},
         'POSTED',
         ${-Number(doc.net_total)}, ${-Number(doc.tax_total)}, ${-Number(doc.gross_total)},
         ${`Void of ${doc.doc_no}${input.reason ? ` — ${input.reason}` : ""}`},
         ${doc.id}, ${doc.voucher_direction ?? null}, now(), ${!!doc.ar_on_handover}, ${doc.driver_id})
      returning id`;

    // Negated one for one rather than recomputed. A reversal derived by
    // re-running the posting rules would follow today's rules, and those may
    // have been edited since — the point is to undo what was actually posted.
    // A COD invoice nobody took posted nothing (0233): its void posts nothing either.
    const entryId = (lines as unknown[]).length === 0 && mayPostNothing ? null : await writeJournal(
      tx, doc.company_id, plan.reversalDate, doc.doc_type, reversal.id,
      `${reversalNo} void of ${doc.doc_no}`,
      (lines as unknown as {
        account_id: string; amount: string;
        location_id: string | null; partner_id: string | null;
        currency: string; fc_amount: string; memo: string | null;
      }[]).map((l) => ({
        accountId: l.account_id,
        amount: -Number(l.amount),
        locationId: l.location_id,
        partnerId: l.partner_id,
        memo: l.memo,
        // A yuan line reverses in yuan, at the rate it was posted at.
        currency: l.currency,
        fcAmount: -Number(l.fc_amount),
      }))
    );
    if (entryId) await tx`update document set journal_entry_id = ${entryId} where id = ${reversal.id}`;

    // The original may only move to REVERSED with the reversal attached —
    // 0037 refuses the status change on its own, so this single statement is
    // the only way a document can become voided.
    await tx`
      update document
         set status = 'REVERSED',
             reversed_by_document_id = ${reversal.id},
             void_reason = ${input.reason ?? null}
       where id = ${doc.id}`;


    // The journal reversal above put the inventory account back. The stock
    // side has to follow it, or the two stop tying — and the lot has to go
    // back to what it cost before this bill had an opinion about it, or the
    // next issue would relieve at a price no document supports any more.
    //
    // Negated one for one, like the entry: another adjustment row rather than
    // deleting the first, because a cost that was believed and then withdrawn
    // is part of the history of that lot. planVoidIn has already refused the
    // case where goods went out at the corrected figure in between, which is
    // the only case this could not honestly undo.
    const revaluations = await tx`
      select lot_id, delta_unit_cost, qty_remaining, qty_issued
        from stock_lot_adjustment where document_id = ${doc.id}`;
    for (const r of revaluations) {
      await tx`
        insert into stock_lot_adjustment
          (company_id, lot_id, document_id, delta_unit_cost,
           qty_remaining, qty_issued, reason)
        values
          (${doc.company_id}, ${r.lot_id}, ${reversal.id},
           ${-Number(r.delta_unit_cost)},
           ${Number(r.qty_remaining)}, ${Number(r.qty_issued)},
           ${`Void of ${doc.doc_no}`})`;
    }

    const valueOnly = await tx`
      select item_id, location_id, total_cost
        from stock_movement where document_id = ${doc.id} and qty = 0`;
    for (const m of valueOnly) {
      await tx`
        insert into stock_movement
          (company_id, item_id, location_id, movement_date, qty, unit_cost,
           total_cost, document_id)
        values
          (${doc.company_id}, ${m.item_id}, ${m.location_id},
           ${plan.reversalDate}::date, 0, 0, ${-Number(m.total_cost)}, ${reversal.id})`;
    }

    /**
     * Goods a reversed receipt brought in come back off the shelf.
     *
     * Reversing the journal alone would leave the ledger saying the goods are
     * gone and the warehouse saying they are there — and the layers still
     * open for the next sale to draw on. planVoidIn has already refused this
     * unless every layer is exactly as it was created, so what is taken out
     * here is what came in, at the cost it came in at.
     *
     * Done the way a delivery does it: a movement out, and a consumption row
     * against each lot, so the lot closes through the same mechanism FIFO
     * already reads. The lot itself is never edited — it is immutable by
     * trigger, and rightly: what arrived did arrive, and the record of it
     * stays.
     */
    /**
     * And goods a reversed issue took out come back on.
     *
     * The mirror of the receipt above, and it cannot be its exact mirror. A
     * receipt's lots are closed by consuming them, which FIFO already
     * understands. An issue's lots cannot be re-opened the same way:
     * stock_lot_consumption is CHECK (qty > 0) and immutable by trigger, so
     * there is no such thing as a negative consumption and no editing the row
     * that recorded the goods leaving. What left, left.
     *
     * So the goods come back the way a customer return brings them back — as
     * lots of their own, at the cost the originals went out at, drawn slice by
     * slice from what this document actually consumed. Valuation is exact;
     * only the FIFO position moves, and for a document being undone rather
     * than aged that is immaterial.
     *
     * Reached for any delivery the void rules allowed through: one the engine
     * composed for a counter sale, and one somebody raised that nothing has
     * been issued behind. planVoidIn decides which — goods that genuinely
     * went out, with trade done on top of them, still do not come back by
     * paperwork.
     */
    /**
     * And cost an invoice claimed goes back to the holding account.
     *
     * The ledger half of this needs nothing: the reversal negates every
     * line of the original entry, so `Dr 5000 / Cr 1090` becomes
     * `Cr 5000 / Dr 1090` on its own. What the ledger cannot do is give the
     * goods back to `v_delivery_cost_unclaimed` — the claim rows are still
     * there, still saying these units are spoken for, and 1090 would hold
     * cost the view insisted had been claimed.
     *
     * Released rather than deleted. A claim that was posted happened, and
     * the table is append-only for the same reason the ledger is: the
     * release names the claim it undoes and carries its quantity negated,
     * so what is currently claimed is the net and how it got there survives.
     *
     * Only this invoice's own claims, and only ones not already released —
     * an amendment that runs twice must not hand the same goods back twice,
     * which the table's own guard would refuse anyway.
     *
     * A delivery sent against an invoice claims for it, so it gives back what
     * it claimed itself. Until 2026-12-30 it did not: sent again, the goods
     * found their line already costed, and the cost stayed in the holding
     * account and never reached cost of sales.
     */
    if (doc.doc_type === "SALES_INVOICE" || doc.doc_type === "DELIVERY") {
      const claims = await tx`
        select a.id, a.invoice_line_id, a.consumption_id, a.qty, a.unit_cost, a.landed_amount,
               c.qty as consumed, c.expense_account_id, sm.item_id, sm.location_id,
               (select d2.doc_type from document d2 where d2.id = sm.document_id) as from_type
          from sales_cost_allocation a
          join stock_lot_consumption c on c.id = a.consumption_id
          join stock_movement sm on sm.id = c.stock_movement_id
          join document_line dl on dl.id = a.invoice_line_id
         where ${doc.doc_type === "DELIVERY" ? tx`a.posted_by_document_id = ${doc.id}` : tx`dl.document_id = ${doc.id}`}
           and a.reverses_id is null
           and not exists (
             select 1 from sales_cost_allocation r where r.reverses_id = a.id)
         order by a.created_at, a.id`;

      // The reversal negates the invoice's own entry, which moved the claimed
      // cost — landed cost included — from 1090 to cost of sales. A landed
      // cost posted after the invoice went straight to cost of sales and is
      // in no entry of the invoice's, so it is brought back to 1090 here.
      const landedLater: JournalLine[] = [];
      for (const c of claims as unknown as Array<{
        id: string; invoice_line_id: string; consumption_id: string;
        qty: string; unit_cost: string; landed_amount: string; consumed: string;
        expense_account_id: string | null; item_id: string; location_id: string; from_type: string;
      }>) {
        await tx`
          insert into sales_cost_allocation
            (company_id, invoice_line_id, consumption_id, qty, unit_cost, reverses_id,
             posted_by_document_id, landed_amount)
          values (${doc.company_id}, ${c.invoice_line_id}, ${c.consumption_id},
                  ${-Number(c.qty)}, ${Number(c.unit_cost)}, ${c.id},
                  ${reversal.id}, ${-Number(c.landed_amount)})`;
        if (c.from_type !== "DELIVERY") continue;
        const share = round4(await landedOn(tx, c.consumption_id) * Number(c.qty) / Number(c.consumed));
        const later = round4(share - Number(c.landed_amount));
        if (later === 0) continue;
        const [held] = await tx`select fn_system_account(${doc.company_id}, 'SHIPPED_NOT_INVOICED') as a`;
        const expense = c.expense_account_id
          ?? (await tx`select fn_resolve_account_for_item(${doc.company_id}, 'COGS', ${c.item_id}) as a`)[0].a;
        landedLater.push({ accountId: held.a as string, amount: later, locationId: c.location_id });
        landedLater.push({ accountId: expense as string, amount: -later, locationId: c.location_id });
      }
      if (landedLater.length > 0) {
        await writeJournal(tx, doc.company_id as string, plan.reversalDate, doc.doc_type as string,
          reversal.id as string, `${reversalNo} landed cost back to Goods Shipped Not Invoiced`, landedLater);
      }
    }

    // A counter sale's invoice issued its own stock (postRetailSale), so it is
    // undone the way a delivery is. An invoice with no movements finds no
    // slices and does nothing here.
    if (["DELIVERY", "SALES_INVOICE", "BASKET_MADE", "BASKET_OPENED"].includes(doc.doc_type as string)) {
      // received_date comes too: the layer goes back where it was in the
      // queue, not to the back of it. For a counter sale undone in the same
      // breath the difference was immaterial, which is why this used the
      // reversal date and said so. For a delivery undone an hour or a day
      // later it is not: a lot received in between would otherwise sit ahead
      // of the units being restored, and the next issue would draw the wrong
      // one. planVoidIn has already refused the case where something was
      // issued in between; this keeps the queue honest for everything after.
      const consumed = await tx`
        select c.id, c.qty, c.unit_cost, c.expense_account_id, l.item_id, l.location_id, l.received_date,
               l.batch_no, to_char(l.expiry_date, 'YYYY-MM-DD') as expiry_date,
               (select si.serial_id from stock_serial_issue si
                 where si.consumption_id = c.id limit 1) as serial_id
          from stock_lot_consumption c
          join stock_movement sm on sm.id = c.stock_movement_id
          join stock_lot l on l.id = c.lot_id
         where sm.document_id = ${doc.id}
         order by c.created_at`;

      // A landed cost posted after the sale charged its share of these
      // phones to cost of sales. The reversal above negates the sale's own
      // entry and nothing else, so that share is brought back here: onto the
      // restored phone's cost, and out of the account it was charged to.
      const landedBack: JournalLine[] = [];
      for (const slice of consumed as unknown as {
        id: string; qty: string; unit_cost: string; expense_account_id: string | null;
        item_id: string; location_id: string; received_date: string; serial_id: string | null;
        batch_no: string | null; expiry_date: string | null;
      }[]) {
        const qty = Number(slice.qty);
        const landedTotal = slice.serial_id ? await landedOn(tx, slice.id) : 0;
        const unitCost = round4(Number(slice.unit_cost) + (qty > 0 ? landedTotal / qty : 0));
        const cost = round4(qty * unitCost);
        if (landedTotal !== 0) {
          // A delivery's goods are unbilled by now (its invoice, if any, was
          // voided first), so their landed cost waits in 1090; a counter
          // sale's went to cost of sales with the sale.
          const [inv] = await tx`
            select fn_stock_account(${doc.company_id}, ${slice.item_id}, ${slice.location_id}) as a`;
          const [from] = doc.doc_type === "DELIVERY"
            ? await tx`select fn_system_account(${doc.company_id}, 'SHIPPED_NOT_INVOICED') as a`
            : slice.expense_account_id
              ? [{ a: slice.expense_account_id }]
              : await tx`select fn_resolve_account_for_item(${doc.company_id}, 'COGS', ${slice.item_id}) as a`;
          landedBack.push({ accountId: inv.a as string, amount: landedTotal, locationId: slice.location_id });
          landedBack.push({ accountId: from.a as string, amount: -landedTotal, locationId: slice.location_id });
        }

        const [back] = await tx`
          insert into stock_movement
            (company_id, item_id, location_id, movement_date, qty, unit_cost,
             total_cost, document_id, batch_no, expiry_date)
          values
            (${doc.company_id}, ${slice.item_id}, ${slice.location_id},
             ${plan.reversalDate}::date, ${qty}, ${unitCost}, ${cost}, ${reversal.id}, ${slice.batch_no}, ${slice.expiry_date})
          returning id`;

        const lotId = await createFifoLot(tx, doc.company_id as string, slice.item_id,
                            slice.location_id,
                            new Date(slice.received_date).toISOString(),
                            unitCost, qty, back.id as string, { batchNo: slice.batch_no, expiryDate: slice.expiry_date });
        // The handset that left on this slice is the one that comes back on it.
        if (slice.serial_id) {
          await moveSerialsTo(tx, doc.company_id as string, [slice.serial_id], lotId,
            { kind: "RESTORED", documentId: reversal.id as string, to: slice.location_id });
        }
      }
      if (landedBack.length > 0) {
        await writeJournal(tx, doc.company_id as string, plan.reversalDate, doc.doc_type as string,
          reversal.id as string, `${reversalNo} landed cost back to stock`, landedBack);
      }
    }

    if (["GOODS_RECEIPT", "BASKET_MADE", "BASKET_OPENED"].includes(doc.doc_type as string) || (input.openingUndo && doc.doc_type === "OPENING_BALANCE")) {
      const lots = await tx`
        select l.id, l.item_id, l.location_id, l.qty_received, l.unit_cost
          from stock_lot l
          join stock_movement sm on sm.id = l.stock_movement_id
         where sm.document_id = ${doc.id}
         order by l.created_at`;

      for (const lot of lots as unknown as {
        id: string; item_id: string; location_id: string;
        qty_received: string; unit_cost: string;
      }[]) {
        const qty = Number(lot.qty_received);
        const cost = round4(qty * Number(lot.unit_cost));

        const [out] = await tx`
          insert into stock_movement
            (company_id, item_id, location_id, movement_date, qty, unit_cost,
             total_cost, document_id)
          values
            (${doc.company_id}, ${lot.item_id}, ${lot.location_id},
             ${plan.reversalDate}::date, ${-qty}, ${Number(lot.unit_cost)},
             ${-cost}, ${reversal.id})
          returning id`;

        const [used] = await tx`
          insert into stock_lot_consumption
            (company_id, lot_id, stock_movement_id, qty, unit_cost)
          values
            (${doc.company_id}, ${lot.id}, ${out.id}, ${qty}, ${Number(lot.unit_cost)})
          returning id`;

        // The handsets on that layer leave with it. A serial is on the shelf
        // until something issues it from its layer, so closing the layer
        // alone left a voided receipt's IMEIs showing as in stock: phones
        // the books say were never received, still offered for sale.
        await tx`
          insert into stock_serial_issue (company_id, serial_id, stock_movement_id, lot_id, consumption_id)
          select ${doc.company_id}, s.id, ${out.id}, ${lot.id}, ${used.id}
            from stock_serial s where s.stock_lot_id = ${lot.id}`;
      }
    }

    await tx`
      insert into document_history (company_id, document_id, action, acted_by, reason, related_id, detail)
      values (${doc.company_id}, ${doc.id}, 'VOID', coalesce((select id from app_user where id = ${currentActor()}::uuid), fn_audit_actor()), ${input.reason ?? null}, ${reversal.id},
              ${tx.json({
                doc_no: doc.doc_no,
                doc_type: doc.doc_type,
                gross_total: Number(doc.gross_total),
                posting_date: doc.posting_date,
                reversal_no: reversalNo,
                reversal_date: plan.reversalDate,
                // Kept because it is a statement somebody made about a
                // warehouse, not a flag the software set. Six months later
                // the question "who said those goods were back" has an
                // answer, the way the negative-stock confirmation does.
                ...(comingBack > 0
                  ? { goods_back_confirmed: true, units_restored: comingBack }
                  : {}),
              })})`;

    return {
      id: doc.id as string,
      docNo: doc.doc_no as string,
      reversalId: reversal.id as string,
      reversalNo: reversalNo as string,
      reversalDate: plan.reversalDate,
    };
  }
}

/**
 * Edit a posted document: the next version, under the same number.
 *
 * One transaction does all of it — reverse what was posted, post the
 * correction, join the two as versions of one document, and write the
 * history. If any part fails, the original is still standing and still live;
 * there is no state in which a company has two invoices numbered
 * SI20260910001, or one that has been voided with nothing put in its place.
 *
 * What it will not do, deliberately:
 *
 * It will not edit a document whose goods have moved. A receipt or delivery
 * created cost layers that other documents have since consumed, and unpicking
 * that is a return, not an edit. Same rule as voiding, and for the same
 * reason.
 *
 * It will not edit anything downstream is built on: an invoice with a payment
 * against it must have the payment voided first, because the correction would
 * otherwise leave money allocated to a document that no longer exists. The
 * check is the same one the void screen shows, re-run here against the
 * database as it is at the moment of confirming rather than as it was when
 * the screen was drawn.
 *
 * And it will not quietly change quantities that other documents depend on.
 * The caller decides what the new version says; the posting functions apply
 * their own rules to it, so an invoice still cannot bill more than its
 * receipt holds, whichever version it is.
 */
export type AmendInput<T> = {
  companyId: string;
  documentId: string;
  reason: string;
  /**
   * Posts the corrected document inside the same transaction. It is handed
   * the identity to post under — the original's number, at the next version.
   */
  repost: (tx: TransactionSql, identity: AmendIdentity) => Promise<T & { id: string }>;
  /** The corrected version's date, so its numbers are locked with the void's. */
  docDate?: string;
};

export async function amendDocument<T>(input: AmendInput<T>, outer?: TransactionSql) {
  return inTransaction(outer, async (tx) => amendDocumentIn(tx, input));
}

/**
 * The same correction, inside a transaction the caller already owns — which
 * is how correcting an order carries its invoices with it. Every version in
 * that chain is replaced together or none of them is.
 */
export async function amendDocumentIn<T>(tx: TransactionSql, input: AmendInput<T>) {
  if (!input.reason?.trim()) {
    throw new Error("Say why this is being corrected — the reason is kept with the version");
  }

  {
    // Locked first. Two people editing the same invoice at once would
    // otherwise both read it as live, both void it, and both post a
    // replacement — two v2s of one number, which the unique index would then
    // refuse at commit with an error nobody could act on.
    const [orig] = await tx`
      select id, company_id, doc_no, doc_type, version, status, gross_total,
             superseded_by_document_id, journal_entry_id, reverses_document_id
        from document
       where id = ${input.documentId} and company_id = ${input.companyId}
       for update`;
    if (!orig) throw new Error("That document no longer exists");
    if (orig.status !== "POSTED") {
      throw new Error(
        `${orig.doc_no} is ${String(orig.status).toLowerCase()} and is not the live version. ` +
        `Edit the version that is.`
      );
    }
    if (orig.superseded_by_document_id) {
      throw new Error(`${orig.doc_no} has already been replaced`);
    }
    // A reversal is not somebody's document to correct. It was written by the
    // system to undo another one, its figures are that document negated, and
    // "correcting" it means posting a v2 that no longer carries
    // reverses_document_id — so it stops being recognised as a reversal, the
    // pair it belonged to comes apart, and the ledger shows a mirror entry
    // with nothing to mirror. Whatever is actually wrong is wrong with the
    // document underneath it.
    if (orig.reverses_document_id) {
      throw new Error(
        `${orig.doc_no} is the entry that voided another document, not a document of ` +
        `its own. Correct the one it reversed instead.`
      );
    }

    // Only where a reversal is possible at all. An order has no entry to
    // reverse and is superseded directly; everything else goes through the
    // void rules, which is what keeps stock and settled money out of reach.
    const isOrder = ["PURCHASE_ORDER", "SALES_ORDER"].includes(orig.doc_type as string);
    if (!isOrder) {
      const plan = await planVoidIn(tx, input.documentId);
      if (!plan.canVoid) {
        throw new Error(
          `${orig.doc_no} cannot be corrected yet. ` +
          plan.blockers.map((b: VoidBlocker) => b.reason).join(" ")
        );
      }
    }

    const identity: AmendIdentity = {
      docNo: orig.doc_no as string,
      version: Number(orig.version) + 1,
    };

    // The original stops standing before the replacement takes its number:
    // one live version at any instant, enforced by the unique index either
    // way, but this order means the index never has to be the thing that
    // catches it.
    if (isOrder) {
      await tx`update document set status = 'CANCELLED' where id = ${orig.id}`;
    } else {
      // Goods a counter sale took out come straight back and leave again on
      // the replacement, in this transaction — amendInvoice refuses any
      // change to which goods those are, so nothing reaches a shelf unseen.
      await claimVoidSeries(tx, input.documentId, input.docDate ? [input.docDate] : []);
      await voidDocumentIn(tx, { documentId: input.documentId, reason: input.reason, goodsBack: true, claimed: true });
    }

    const replacement = await input.repost(tx, identity);

    await tx`
      update document
         set supersedes_document_id = ${orig.id},
             print_contents = (select o.print_contents from document o where o.id = ${orig.id}),
             repair_id = (select o.repair_id from document o where o.id = ${orig.id})
       where id = ${replacement.id}`;
    await tx`
      update document
         set superseded_by_document_id = ${replacement.id}
       where id = ${orig.id}`;

    const [after] = await tx`
      select gross_total from document where id = ${replacement.id}`;

    await tx`
      insert into document_history (company_id, document_id, action, acted_by, reason, related_id, detail)
      values (${input.companyId}, ${orig.id}, 'AMEND', coalesce((select id from app_user where id = ${currentActor()}::uuid), fn_audit_actor()), ${input.reason.trim()},
              ${replacement.id},
              ${tx.json({
                doc_no: orig.doc_no,
                from_version: Number(orig.version),
                to_version: identity.version,
                total_before: Number(orig.gross_total),
                total_after: Number(after?.gross_total ?? 0),
              })})`;

    return {
      docNo: identity.docNo,
      version: identity.version,
      previousId: orig.id as string,
      replacementId: replacement.id,
      totalBefore: Number(orig.gross_total),
      totalAfter: Number(after?.gross_total ?? 0),
      result: replacement,
    };
  }
}

/**
 * The documents a correction to this order would carry with it.
 *
 * An order is a promise about price and quantity, and an invoice raised
 * through it inherited that promise. Correct the promise and the invoice is
 * wrong until it is corrected too — which is the whole of the tester's rule:
 * edit at the order, and the rest follows.
 *
 * Found by following the chain the documents themselves record: an invoice
 * raised straight from the order, or from the delivery or receipt that
 * answered it, or one whose lines name the order's lines. Only live, posted
 * invoices — an already-superseded version is history and stays as it was.
 */
async function invoicesBuiltOn(tx: TransactionSql, orderId: string) {
  return tx`
    select distinct inv.id, inv.doc_no, inv.doc_type, inv.version,
           inv.gross_total, inv.source_document_id
      from document inv
      left join document src on src.id = inv.source_document_id
     where inv.status = 'POSTED'
       and inv.doc_type in ('SALES_INVOICE', 'PURCHASE_INVOICE')
       -- Any version of this order, not the one id being corrected. A
       -- document keeps naming the version it was raised against, so on a
       -- second correction — v2 becoming v3 — an invoice still pointing at v1
       -- was not found at all, and carried the old price for ever while every
       -- screen said it had been corrected.
       and (
         fn_current_document(inv.source_document_id) = fn_current_document(${orderId})
         or fn_current_document(src.source_document_id) = fn_current_document(${orderId})
         or exists (
              select 1 from document_line il
                join document_line ol on ol.id = il.source_line_id
               where il.document_id = inv.id
                 and fn_current_document(ol.document_id) = fn_current_document(${orderId}))
         or exists (
              select 1 from document_line il
                join document_line fl on fl.id = il.source_line_id
                join fulfilment_link k on k.fulfilment_line_id = fl.id
                join document_line ol on ol.id = k.order_line_id
               where il.document_id = inv.id
                 and fn_current_document(ol.document_id) = fn_current_document(${orderId}))
       )
     order by inv.doc_no`;
}

/** One document a correction would touch, as the confirmation screen shows it. */
export type AffectedDocument = {
  id: string;
  docNo: string;
  docType: string;
  version: number;
  totalBefore: number;
  totalAfter: number;
  /** Why this one cannot be carried along, in words a user can act on. */
  blocked: string | null;
};

export type AmendmentPlan = {
  order: AffectedDocument;
  affected: AffectedDocument[];
  /** Money the invoice took when it was saved, before and after the correction. */
  paid?: { kind: "in" | "out"; before: number; after: number };
};

/**
 * How many warehouse moves a cost correction follows.
 *
 * A revaluation walks from the receipt's lot into whatever lot a transfer
 * created, and again from there, so goods that have been moved repeatedly
 * still end up revalued where they actually sit. This is the supported depth,
 * not a safety net against a loop: transfers only ever move value into a lot
 * created later, so a cycle is unreachable. Goods moved more often than this
 * are corrected at the warehouse now holding them, and the message says so.
 *
 * Twenty is far beyond anything a trading company does to one delivery; it is
 * stated as a number rather than left implicit so that the limit is a
 * documented property rather than a surprise.
 */
const MAX_TRANSFER_DEPTH = 20;

/** Thrown to unwind a dry run. Never escapes the function that throws it. */
const DRY_RUN = Symbol("dry run");

/**
 * What correcting this document would do — by doing it and rolling it back.
 *
 * The obvious implementation is to recompute the totals: quantity times the
 * corrected price, summed. That is a second implementation of the posting
 * rules, and it drifted from the first one immediately — it multiplied
 * quantity by price while the posting applied the line discount, so a
 * discounted invoice previewed one figure and posted another. Anything else
 * the engine does on the way through, now or later, would drift the same way.
 *
 * So the preview runs the real correction inside a transaction and throws at
 * the end, which unwinds every write. What it reports is therefore not an
 * estimate of the posting; it is the posting, read back before it is undone.
 * Refusals come out the same way: if the engine would refuse, the dry run
 * refuses, and its message is what the screen shows.
 *
 * Nothing survives it — not the documents, not the ledger, not the document
 * numbers, which come from a row that rolls back with everything else.
 */
async function dryRun<T>(
  body: (tx: TransactionSql) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  let captured: T | undefined;
  try {
    await sql.begin(async (tx) => {
      captured = await body(tx);
      throw DRY_RUN;
    });
  } catch (e) {
    if (e !== DRY_RUN) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }
  return { ok: true, value: captured as T };
}

/** The document as it stands, for the "now" column of a preview. */
async function currentFigures(
  tx: TransactionSql, companyId: string, documentId: string,
): Promise<AffectedDocument & { status: string }> {
  const [d] = await tx`
    select id, doc_no, doc_type, version, gross_total, status
      from document where id = ${documentId} and company_id = ${companyId}`;
  if (!d) throw new Error("That document no longer exists");
  return {
    id: d.id as string,
    docNo: d.doc_no as string,
    docType: d.doc_type as string,
    version: Number(d.version),
    totalBefore: Number(d.gross_total),
    totalAfter: Number(d.gross_total),
    blocked: null,
    status: d.status as string,
  };
}

/**
 * A short, stable description of what a plan says.
 *
 * The preview is a picture of a moment. Between looking at it and confirming
 * it, somebody else can pay one of those invoices, ship the rest of the order,
 * or correct it first — and the confirmation would then post something the
 * reader never saw. So the screen sends back the plan it was shown, the
 * confirmation re-runs the plan against the database as it is now, and the two
 * are compared. Different means show it again rather than post it.
 */
export function amendmentFingerprint(plan: AmendmentPlan): string {
  const one = (a: AffectedDocument) =>
    `${a.docNo}@${a.version}:${round4(a.totalBefore)}>${round4(a.totalAfter)}` +
    `${a.blocked ? "!" : ""}`;
  return [one(plan.order), ...plan.affected.map(one).sort()].join("|");
}

/**
 * What editing this order would change, without changing anything.
 *
 * Takes the whole corrected order rather than just its lines, because it posts
 * it — and the input it posts has to be the input the confirmation will post,
 * or the preview is answering a different question from the one being asked.
 */
export async function planOrderAmendment(input: {
  companyId: string;
  documentId: string;
  order: Omit<OrderInput, "amendOf">;
  reason?: string;
}): Promise<AmendmentPlan> {
  const run = await dryRun(async (tx) => {
    const before = await currentFigures(tx, input.companyId, input.documentId);
    if (before.status !== "POSTED") {
      throw new Error(
        `${before.docNo} is ${before.status.toLowerCase()} and cannot be corrected`);
    }
    const res = await amendOrderIn(tx, {
      companyId: input.companyId,
      documentId: input.documentId,
      reason: input.reason?.trim() || "preview",
      order: input.order,
      cascade: true,
    });
    return {
      order: { ...before, totalAfter: res.totalAfter, blocked: null },
      affected: res.affected,
    };
  });

  if (run.ok) return { order: stripStatus(run.value.order), affected: run.value.affected };

  // The engine refused. That refusal is the answer — shown before anyone
  // confirms, rather than as a failure afterwards.
  const [d] = await sql`
    select id, doc_no, doc_type, version, gross_total
      from document where id = ${input.documentId} and company_id = ${input.companyId}`;
  if (!d) throw new Error("That order no longer exists");
  return {
    order: {
      id: d.id as string,
      docNo: d.doc_no as string,
      docType: d.doc_type as string,
      version: Number(d.version),
      totalBefore: Number(d.gross_total),
      totalAfter: Number(d.gross_total),
      blocked: run.error,
    },
    affected: [],
  };
}

function stripStatus(a: AffectedDocument & { status?: string }): AffectedDocument {
  const { status, ...rest } = a;
  void status;
  return rest;
}

/**
 * What editing this invoice would change — the same dry run, for the document
 * type that has nothing downstream inheriting from it.
 */
export async function planInvoiceAmendment(input: {
  companyId: string;
  documentId: string;
  invoice: Parameters<typeof amendInvoice>[0]["invoice"];
  reason?: string;
}): Promise<AmendmentPlan> {
  const run = await dryRun(async (tx) => {
    const before = await currentFigures(tx, input.companyId, input.documentId);
    if (before.status !== "POSTED") {
      throw new Error(
        `${before.docNo} is ${before.status.toLowerCase()} and cannot be corrected`);
    }
    const carried = await carryPaidAtOnce(tx, input.documentId);
    // The correction itself, rolled back: what is shown is what confirming does.
    const res = await amendInvoice({
      companyId: input.companyId, documentId: input.documentId,
      reason: input.reason?.trim() || "preview", invoice: input.invoice,
    }, tx);
    let paid: AmendmentPlan["paid"];
    if (carried) {
      const [now] = await tx`
        select gross_total::float as amount from document
         where lifecycle_owner_id = ${res.replacementId} and doc_type = ${carried.docType}`;
      paid = { kind: carried.docType === "CUSTOMER_RECEIPT" ? "in" : "out", before: carried.base, after: Number(now?.amount ?? 0) };
    }
    return { ...before, totalAfter: res.totalAfter, paid };
  });

  if (run.ok) {
    const { paid, ...order } = run.value;
    return { order: stripStatus(order), affected: [], ...(paid ? { paid } : {}) };
  }

  const [d] = await sql`
    select id, doc_no, doc_type, version, gross_total
      from document where id = ${input.documentId} and company_id = ${input.companyId}`;
  if (!d) throw new Error("That invoice no longer exists");
  return {
    order: {
      id: d.id as string,
      docNo: d.doc_no as string,
      docType: d.doc_type as string,
      version: Number(d.version),
      totalBefore: Number(d.gross_total),
      totalAfter: Number(d.gross_total),
      blocked: run.error,
    },
    affected: [],
  };
}

/**
 * What this order has already been answered by, per item.
 *
 * Read from the documents rather than from `v_order_outstanding`, which only
 * counts POSTED orders — during an amendment the version being replaced has
 * already been cancelled, so the view would report nothing fulfilled and
 * every check against it would pass.
 */
async function fulfilledByItem(tx: TransactionSql, orderId: string) {
  return tx`
    select item_id, sum(qty) as fulfilled from (
      select dl.item_id, dl.base_qty as qty
        from document_line dl
        join document dd on dd.id = dl.document_id
        left join document_line ol on ol.id = dl.source_line_id
       where dd.doc_type in ('GOODS_RECEIPT', 'DELIVERY') and dd.status = 'POSTED'
         and coalesce(ol.document_id, dd.source_document_id) = ${orderId}
      union all
      select ol.item_id, fl.qty
        from fulfilment_link fl
        join document_line ol on ol.id = fl.order_line_id
       where ol.document_id = ${orderId}
    ) answered
     group by item_id`;
}

/**
 * Why these quantities cannot stand, or null if they can.
 *
 * An order for a hundred with sixty already received cannot be corrected down
 * to fifty: sixty of them are on the shelf, and the ten that vanished would
 * be pointing at a line that no longer holds them. Returned as a sentence
 * rather than thrown, so the preview can show it before anyone confirms and
 * the engine can refuse with the same words afterwards.
 */
/** Pieces in one of the unit a line is counted in. */
async function piecesPer(tx: TransactionSql, l: { itemId: string; uomId?: string | null }): Promise<number> {
  if (!l.uomId) return 1;
  const [i] = await tx`select base_uom_id from item where id = ${l.itemId}`;
  return (await packFactor(tx, l.itemId, l.uomId, i.base_uom_id as string)).factor;
}

async function cutBelowFulfilled(
  tx: TransactionSql, orderId: string, lines: { itemId: string; qty: number; uomId?: string | null }[],
): Promise<string | null> {
  for (const row of await fulfilledByItem(tx, orderId)) {
    const done = Number(row.fulfilled);
    if (done <= 0.0001) continue;
    let now = 0; // in pieces, as what was fulfilled is
    for (const l of lines) if (l.itemId === row.item_id) now += l.qty * await piecesPer(tx, l);
    if (now + 0.0001 < done) {
      const [item] = await tx`select code from item where id = ${row.item_id}`;
      return `${done} of ${item?.code ?? "that item"} has already been fulfilled against ` +
        `this order, so it cannot be corrected to ${now}. Return the goods first, ` +
        `or correct it to at least what has arrived.`;
    }
  }
  return null;
}

/**
 * Edit an order, keeping its number.
 *
 * An order posts nothing to the ledger and moves no stock, so correcting one
 * is the simplest case there is: the old version is cancelled, the new one
 * takes its number at the next version, and nothing needs reversing. What it
 * still has to respect is what has already happened against it — an order for
 * a hundred with sixty received cannot be corrected down to fifty, because
 * sixty of them are on the shelf.
 */
export async function amendOrder(input: {
  companyId: string;
  documentId: string;
  reason: string;
  order: Omit<OrderInput, "amendOf">;
  /**
   * Carry the correction into what was built on this order. An invoice raised
   * through it inherited its prices, so correcting the order and leaving the
   * invoice alone leaves the customer billed at the old figure — which is the
   * whole point of correcting at the order.
   *
   * Quantities are not carried. Goods that moved, moved: a delivery keeps its
   * quantity and its cost, and an invoice billing it keeps the quantity it
   * billed. What travels is price.
   */
  cascade?: boolean;
  /** What the reader was shown — see amendOrderIn. */
  expect?: string | null;
}, tx?: TransactionSql) {
  return inTransaction(tx, (t) => amendOrderIn(t, input));
}

/**
 * The same correction inside a transaction the caller already owns.
 *
 * Exposed so the preview can run the real thing and roll it back. A preview
 * that recomputes the totals a second way is a second implementation of the
 * posting rules, and the two drift — which is exactly what happened: the
 * preview multiplied quantity by price and the posting applied the discount,
 * so a discounted invoice previewed one figure and posted another.
 */
export async function amendOrderIn(tx: TransactionSql, input: {
  companyId: string;
  documentId: string;
  reason: string;
  order: Omit<OrderInput, "amendOf">;
  cascade?: boolean;
  /**
   * The plan the reader was shown, as a fingerprint. Checked against what this
   * amendment actually did, inside the same transaction — so a correction that
   * would do something other than what was on the screen rolls back instead of
   * committing.
   *
   * Checked here rather than before starting, because before starting means
   * running the whole correction twice: once to see, once to do. On a slow
   * link that made confirming take a minute, most of it spent proving that
   * nothing had changed since a moment ago. Inside the transaction there is
   * also no window between the checking and the acting for anything to change
   * in.
   */
  expect?: string | null;
}): Promise<{
  docNo: string; version: number; previousId: string; replacementId: string;
  totalBefore: number; totalAfter: number;
  /** Every document the cascade carried along, before and after. */
  affected: AffectedDocument[];
}> {
  const affected: AffectedDocument[] = [];

  // What the order says now, read before anything moves, so the comparison is
  // against the same "before" the preview reported.
  const before = input.expect
    ? await currentFigures(tx, input.companyId, input.documentId)
    : null;
  const result = await amendDocumentIn(tx, {
    companyId: input.companyId,
    documentId: input.documentId,
    reason: input.reason,
    repost: async (tx, identity) => {
      // What the order has already been answered by, per item. The corrected
      // order has to cover it: cancelling a line that goods arrived against
      // would leave those goods pointing at nothing.
      //
      // Read from the documents rather than from v_order_outstanding, which
      // only counts POSTED orders — by the time this runs the version being
      // replaced has been cancelled, so the view would report nothing
      // fulfilled and the check would pass on every order.
      const short = await cutBelowFulfilled(tx, input.documentId, input.order.lines);
      if (short) throw new Error(short);

      const docType = (await tx`
        select doc_type from document where id = ${input.documentId}`)[0].doc_type as
        "SALES_ORDER" | "PURCHASE_ORDER";

      const replacement = await postOrderIn(
        tx, { ...input.order, amendOf: identity }, docType);

      if (input.cascade) {
        /**
         * What each corrected line now costs, keyed by the line it replaces.
         *
         * Keyed by item, the last line of an item overwrote the earlier ones:
         * an order of twenty at eleven hundred and thirty at twelve hundred
         * re-priced both at twelve hundred and billed the supplier two
         * thousand more than the corrected order agreed. A line is not its
         * item.
         */
        // Per piece: the order and what was billed from it may be in different units.
        const perPiece = new Map<OrderLine, number>();
        for (const l of input.order.lines) perPiece.set(l, Number(l.unitPrice ?? 0) / await piecesPer(tx, l));
        const priceForLine = new Map(
          input.order.lines
            .filter((l) => l.supersedesLineId)
            .map((l) => [l.supersedesLineId as string, perPiece.get(l)!]));

        // Only where the item is on one line of the corrected order and
        // cannot be mistaken for another. Used for an invoice line that names
        // no order line at all — billed straight, with no receipt between —
        // and for orders corrected before lineage was recorded.
        const soleLineFor = new Map<string, number>();
        for (const l of input.order.lines) {
          soleLineFor.set(l.itemId,
            (soleLineFor.get(l.itemId) ?? 0) + 1);
        }
        const priceForSoleItem = new Map(
          input.order.lines
            .filter((l) => soleLineFor.get(l.itemId) === 1)
            .map((l) => [l.itemId, perPiece.get(l)!]));

        for (const inv of await invoicesBuiltOn(tx, input.documentId)) {
          // Everything the void rules refuse, this refuses — an invoice with
          // a payment against it is not quietly re-posted underneath the
          // money. The correction stops, whole, and says which document is in
          // the way.
          const plan = await planVoidIn(tx, inv.id as string);
          if (!plan.canVoid) {
            throw new Error(
              `${inv.doc_no} inherits from this order and cannot be corrected with it. ` +
              plan.blockers.map((b: VoidBlocker) => b.reason).join(" ")
            );
          }

          const stored = await tx`
            select dl.id, dl.item_id, dl.foc_reason_id,
                   -- In its own unit, unless that pack has since changed size: then in pieces.
                   case when pk.same then dl.entered_qty else dl.base_qty end as qty,
                   case when pk.same then dl.entered_uom_id end as entered_uom_id,
                   case when pk.same then coalesce(nullif(dl.conversion_factor, 0), 1) else 1 end as factor,
                   case when pk.same then dl.unit_price else dl.unit_price / nullif(dl.conversion_factor, 0) end as unit_price,
                   dl.source_line_id, dl.discount_pct, dl.is_consignment,
                   d.location_id, d.partner_id, d.source_document_id,
                   d.doc_type, d.to_deliver, d.salesman_id, d.payment_type,
                   d.delivery_fee, d.courier_id,
                   to_char(d.doc_date, 'YYYY-MM-DD') as doc_date,
                   to_char(d.due_date, 'YYYY-MM-DD') as due_date
              from document_line dl
              join document d on d.id = dl.document_id
              cross join lateral (select coalesce(dl.conversion_factor, 1) = 1 or exists (
                     select 1 from v_item_pack v where v.item_id = dl.item_id and v.uom_id = dl.entered_uom_id
                        and v.factor = dl.conversion_factor) as same) pk
             where dl.document_id = ${inv.id}
             order by dl.line_no`;
          if (stored.length === 0) continue;
          const head = stored[0];

          // Which order line each invoice line answers: the one it names, or
          // the one named by the receipt or delivery it bills. Resolved once,
          // in the database, rather than guessed per line.
          const answers = new Map<string, string>();
          for (const r of await tx`
            select il.id, coalesce(direct.id, viaGoods.id) as order_line
              from document_line il
              left join document_line ol on ol.id = il.source_line_id
              left join document_line up on up.id = ol.source_line_id
              -- The line of the version being corrected that this one grew
              -- into. Not fn_current_line, which walks to the newest version
              -- of all — by this point that is the replacement being written,
              -- one step too far, and its ids are not what the correction's
              -- prices are keyed by.
              left join lateral (
                    with recursive forward as (
                        select dl.id, dl.document_id from document_line dl
                         where dl.id = ol.id
                        union all
                        select nx.id, nx.document_id from document_line nx
                          join forward f on nx.supersedes_line_id = f.id
                    )
                    select id from forward
                     where document_id = ${input.documentId} limit 1
              ) direct on true
              -- And the same for an invoice that bills a receipt or delivery
              -- which itself named the order line.
              left join lateral (
                    with recursive forward as (
                        select dl.id, dl.document_id from document_line dl
                         where dl.id = up.id
                        union all
                        select nx.id, nx.document_id from document_line nx
                          join forward f on nx.supersedes_line_id = f.id
                    )
                    select id from forward
                     where document_id = ${input.documentId} limit 1
              ) viaGoods on true
             where il.document_id = ${inv.id}` as unknown as
               { id: string; order_line: string | null }[]) {
            if (r.order_line) answers.set(r.id, r.order_line);
          }

          const priceNow = (l: any): number => {
            const orderLine = answers.get(l.id as string);
            if (orderLine && priceForLine.has(orderLine)) return round4(priceForLine.get(orderLine)! * Number(l.factor));
            if (priceForSoleItem.has(l.item_id)) return round4(priceForSoleItem.get(l.item_id)! * Number(l.factor));
            // An invoice line the corrected order has nothing to say about —
            // an item it never mentioned, or one of several lines of an item
            // with no lineage to tell them apart. Left as it was rather than
            // repriced from a guess.
            return Number(l.unit_price);
          };

          const lines = stored.map((l: any) => ({
            itemId: l.item_id as string,
            qty: Number(l.qty),
            uomId: l.entered_uom_id as string | null,
            unitPrice: priceNow(l),
            focReasonId: l.foc_reason_id as string | null,
            sourceLineId: l.source_line_id as string | null,
            // The discount was agreed separately from the price and is not
            // what the order corrected. Dropping it here re-posted the invoice
            // at full price and billed the customer more than the original.
            discountPct: Number(l.discount_pct ?? 0),
          }));

          if (stored.some((l: Record<string, unknown>) => l.is_consignment)) {
            throw new Error(
              `${inv.doc_no} sells consigned goods and cannot be corrected with ` +
              `this order — correcting it would have to restate whose goods ` +
              `were sold. Void it and raise a replacement.`
            );
          }

          const isSales = head.doc_type === "SALES_INVOICE";
          const carried = await amendDocumentIn<{ id: string; docNo: string }>(tx, {
            companyId: input.companyId,
            documentId: inv.id as string,
            reason: `${input.reason} — carried from ${identity.docNo} v${identity.version}`,
            repost: (t: TransactionSql, ident: AmendIdentity) => {
              const next = {
                companyId: input.companyId,
                partnerId: head.partner_id as string,
                locationId: head.location_id as string,
                docDate: head.doc_date as string,
                dueDate: (head.due_date as string) ?? null,
                lines,
                amendOf: ident,
                ...(isSales
                  ? { toDeliver: head.to_deliver as boolean,
                      deliveryId: head.source_document_id as string | null,
                      salesmanId: (head.salesman_id as string) ?? null,
                      paymentType: (head.payment_type as "CASH" | "CREDIT" | "COD") ?? undefined,
                      courierId: (head.courier_id as string | null) ?? null,
                      // Carried, not recharged: a corrected price on the goods
                      // does not give the customer their delivery for nothing.
                      deliveryFee: head.delivery_fee === null
                        || head.delivery_fee === undefined
                        ? undefined : Number(head.delivery_fee) }
                  : { goodsReceiptId: head.source_document_id as string | null }),
              };
              // Both return an id and a number; the extra field each carries
              // differs, and nothing here reads it.
              return (isSales
                ? _postSalesInvoice(t, next as never)
                : _postPurchaseInvoice(t, next as never)) as Promise<{
                  id: string; docNo: string;
                }>;
            },
          });

          affected.push({
            id: inv.id as string,
            docNo: carried.docNo,
            docType: head.doc_type as string,
            version: Number(inv.version),
            totalBefore: carried.totalBefore,
            totalAfter: carried.totalAfter,
            blocked: null,
          });
        }
      }

      return replacement;
    },
  });

  if (before && input.expect) {
    const actual = amendmentFingerprint({
      order: { ...stripStatus(before), totalAfter: result.totalAfter },
      affected,
    });
    if (actual !== input.expect) {
      // Rolls the whole correction back. The caller turns this into the
      // revised plan on screen rather than an error — nothing was wrong, the
      // world simply moved.
      throw new StalePlan(actual);
    }
  }

  return { ...result, affected };
}

/**
 * The correction would not have done what the screen said it would.
 *
 * Thrown inside the transaction, so nothing is committed. Carries what the
 * amendment actually came to, which is what the reader is shown next.
 */
export class StalePlan extends Error {
  constructor(public readonly fingerprint: string) {
    super("This changed while you were looking at it");
    this.name = "StalePlan";
  }
}

/**
 * How many decimal places this company's money has.
 *
 * The kyat has none. Every amount that becomes a receivable or a payable is
 * rounded to this, so the figure on the invoice is a figure somebody can hand
 * over — a total of 1,601,071.471 left 0.471 outstanding that no payment could
 * ever clear, and that is not a rounding curiosity but a debt the books carry
 * for ever.
 *
 * Costs and unit prices are deliberately not rounded to it. A box that cost
 * 106,071.4314 really did, and inventory is a book value rather than something
 * anyone pays in coins.
 */
async function currencyScale(tx: TransactionSql, companyId: string): Promise<number> {
  const [row] = await tx`
    select c.decimal_places
      from company co join currency c on c.code = co.base_currency
     where co.id = ${companyId}`;
  return row ? Number(row.decimal_places) : 2;
}

/**
 * A price agreed on an order is the price billed.
 *
 * The tester's rule: creating an invoice from a source takes the source's
 * quantity and the order's price, and neither is typed over. The screen locks
 * the field; this is what makes the lock a rule rather than a suggestion,
 * because a request that reaches the posting engine has not been past any
 * screen.
 *
 * Deliberately not applied to a correction. An amendment *is* the sanctioned
 * way to change an agreed price — it runs from the order, carries the new
 * figure into the bill, and records why. Applying this there would make the
 * one authorised path the only forbidden one.
 */
async function assertAgreedPriceKept(
  tx: TransactionSql, companyId: string,
  lines: { itemId: string; unitPrice?: number; uomId?: string | null; sourceLineId?: string | null }[],
) {
  for (const line of lines) {
    if (!line.sourceLineId) continue;

    // The order line behind the delivery line this invoice bills, resolved to
    // whichever version of that order stands now — the delivery names the
    // version it answered, and the agreed price is whatever the order says
    // today.
    const [agreed] = await tx`
      select ol.unit_price / coalesce(nullif(ol.conversion_factor, 0), 1) as per_base, o.doc_no, i.base_uom_id
        from document_line dl
        join document_line ol on ol.id = dl.source_line_id
        join item i on i.id = ol.item_id
        join document o on o.id = fn_current_document(ol.document_id)
        join document_line cur on cur.document_id = o.id and cur.item_id = ol.item_id
       where dl.id = ${line.sourceLineId}
         and o.doc_type = 'SALES_ORDER'
         and o.company_id = ${companyId}
       limit 1`;
    if (!agreed) continue;

    // The order may be priced by the carton and the bill by the piece, so the
    // agreed price is put in the unit this line bills in.
    const { factor } = await packFactor(tx, line.itemId, line.uomId, agreed.base_uom_id as string);
    const was = round4(Number(agreed.per_base) * factor);
    const now = Number(line.unitPrice ?? 0);
    if (Math.abs(now - was) > 0.0001) {
      throw new Error(
        `${agreed.doc_no} agreed ${was} for these goods, so the invoice bills ` +
        `${was} and not ${now}. Correct the agreed price on ${agreed.doc_no} ` +
        `— it carries into this bill and both keep their number.`
      );
    }
  }
}

/**
 * The order an invoice traces back to, if any.
 *
 * The tester's rule needs this on the server, not only in the browser: an
 * order-based invoice is corrected at the order, and hiding the button is not
 * enforcement — a crafted request reaches the action directly. The rule is
 * about where a price may be changed, which makes it a rule about the ledger,
 * which puts it here.
 *
 * Three ways an invoice can belong to an order, matching the three ways one
 * gets raised: straight from the order, from the delivery or receipt that
 * answered it, or line by line against its lines. Version-resolved, so an
 * invoice raised against v1 still belongs to the order after it becomes v2.
 */
async function orderBehindInvoice(
  tx: TransactionSql, documentId: string,
): Promise<{ id: string; docNo: string } | null> {
  const [found] = await tx`
    with src as (
      select d.id, d.source_document_id
        from document d where d.id = ${documentId}
    ),
    candidates as (
      select s.source_document_id as id from src s
      union
      select p.source_document_id from src s
        join document p on p.id = s.source_document_id
      union
      select ol.document_id
        from document_line il
        join document_line ol on ol.id = il.source_line_id
       where il.document_id = ${documentId}
      union
      select ol.document_id
        from document_line il
        join document_line fl on fl.id = il.source_line_id
        join fulfilment_link k on k.fulfilment_line_id = fl.id
        join document_line ol on ol.id = k.order_line_id
       where il.document_id = ${documentId}
    )
    select o.id, o.doc_no
      from candidates c
      join document o on o.id = fn_current_document(c.id)
     where o.doc_type in ('SALES_ORDER', 'PURCHASE_ORDER')
     limit 1`;
  return found ? { id: found.id as string, docNo: found.doc_no as string } : null;
}

/**
 * Edit an invoice, keeping its number.
 *
 * The version that was posted is reversed and the corrected one posted in its
 * place, both inside one transaction, so the ledger is never holding half an
 * edit. Everything the void rules refuse, this refuses: an invoice with a
 * payment allocated against it has to have the payment voided first, because
 * a correction would otherwise leave money pointing at a document that no
 * longer stands.
 */
/**
 * Correct a voucher — cash, bank or journal.
 *
 * The simplest correction there is, because a voucher has nothing built on
 * top of it: no stock moved, no subledger allocated, nothing raised from it.
 * A wrong account or a wrong figure is a wrong account or a wrong figure, and
 * the fix is the same void-and-replace every other correction is, keeping the
 * number and taking the next version under it.
 *
 * Which means the document type is carried over rather than passed in. A cash
 * voucher corrected into a journal voucher would be a different document
 * wearing the first one's number, and the direction is re-derived from the
 * corrected lines — a payment edited into a receipt is a legitimate fix, and
 * the number has already been issued either way.
 */
export async function amendVoucher(input: {
  companyId: string;
  documentId: string;
  reason: string;
  voucher: Omit<VoucherInput, "amendOf" | "companyId">;
}, tx?: TransactionSql) {
  return amendDocument({
    companyId: input.companyId,
    documentId: input.documentId,
    reason: input.reason,
    docDate: input.voucher.docDate,
    repost: async (tx, identity) => {
      const [orig] = await tx`
        select doc_type from document where id = ${input.documentId}`;
      const docType = String(orig.doc_type) as VoucherDocType;
      if (!["CASH_VOUCHER", "BANK_VOUCHER", "JOURNAL_VOUCHER",
            "CASH_TRANSFER", "OPENING_BALANCE"].includes(docType)) {
        throw new Error(`${docType} is not a voucher and is not corrected this way`);
      }
      return _postVoucher(
        tx,
        { ...input.voucher, companyId: input.companyId, amendOf: identity },
        docType
      );
    },
  }, tx);
}

/**
 * Correct a customer receipt or a supplier payment.
 *
 * Almost always because the money went against the wrong invoice: a customer
 * with several bills open pays one of them, and the receipt is allocated to
 * another. Nothing about the money is wrong — it arrived, it is in the till —
 * so voiding and re-entering gives the payment a second number for a mistake
 * that was never about the payment.
 *
 * No invoice is rewritten, and none needs to be. What an invoice still owes
 * falls out of payment_allocation, and v_invoice_status counts an allocation
 * only while the paying document is POSTED and not reversed (0070). So the
 * void half un-settles every invoice this document touched, the repost half
 * settles whatever it now names, and both invoices correct themselves.
 *
 * Settlement and advance stay separate. The engine refuses a document that is
 * both, and turning one into the other is a different decision from fixing
 * which bill was paid — an advance that has since been applied is blocked by
 * the void rules anyway, naming the application to undo first.
 */
export async function amendSettlement(input: {
  companyId: string;
  documentId: string;
  reason: string;
  settlement: Omit<SettlementInput, "amendOf" | "companyId">;
}, tx?: TransactionSql) {
  return amendDocument({
    companyId: input.companyId,
    documentId: input.documentId,
    reason: input.reason,
    docDate: input.settlement.docDate,
    repost: async (tx, identity) => {
      const [orig] = await tx`
        select doc_type, source_document_id from document where id = ${input.documentId}`;
      const kind = String(orig.doc_type);
      if (kind !== "CUSTOMER_RECEIPT" && kind !== "SUPPLIER_PAYMENT") {
        throw new Error(`${kind} is not a receipt or a payment and is not corrected this way`);
      }
      // A receipt written by a sales invoice belongs to that invoice: it
      // records the cash taken at the counter, and the invoice's own figure
      // would disagree with it the moment this changed underneath. Corrected
      // where it was created, the way an order-linked invoice is.
      if (orig.source_document_id) {
        throw new Error(
          "This was taken with an invoice, so it is corrected there — " +
          "correcting it on its own would leave the invoice and the money disagreeing."
        );
      }
      return postSettlement(
        { ...input.settlement, companyId: input.companyId, amendOf: identity },
        kind,
        tx
      );
    },
  }, tx);
}

/**
 * The money an invoice took when it was saved: cash at the counter, or a bill
 * paid at once. It belongs to the invoice and is voided with it, so a
 * correction must take it again on the new version, or the cash would drop
 * and the corrected invoice sit unpaid. Several tenders are refused rather
 * than guessed at, and so is money held in someone's name (points, a gift
 * card, an agent): taken again without the name, they would keep it.
 */
async function carryPaidAtOnce(db: TransactionSql, documentId: string) {
  const pays = await db`
    select p.doc_no, p.doc_type, p.gross_total::float as amount, p.payment_channel_id,
           p.payment_reference, i.exchange_rate::float as rate, m.account_id,
           (p.gift_card_id is not null or m.partner_id is not null) as in_a_name
      from document i
      join document p on p.lifecycle_owner_id = i.id
      left join lateral (
        select jl.account_id, jl.partner_id from journal_line jl
         where jl.journal_entry_id = p.journal_entry_id
           and case when p.doc_type = 'CUSTOMER_RECEIPT' then jl.amount > 0 else jl.amount < 0 end
         order by jl.line_no limit 1) m on true
     where i.id = ${documentId} and p.status = 'POSTED'
       and p.doc_type in ('CUSTOMER_RECEIPT', 'SUPPLIER_PAYMENT')
     order by p.created_at, p.doc_no`;
  if (pays.length === 0) return null;
  if (pays.length > 1) {
    throw new Error(
      `This was paid in ${pays.length} parts when it was saved (${pays.map((p) => p.doc_no).join(", ")}), ` +
      `so a correction cannot tell which part changes. Void it instead (the money goes back) and enter it again at the right price.`);
  }
  const p = pays[0];
  if (p.in_a_name) {
    throw new Error(
      `${p.doc_no} paid this with points, a gift card or an agent's money, which a correction cannot take again. ` +
      `Void it instead (the points or card balance come back) and enter it again at the right price.`);
  }
  return {
    docType: p.doc_type as "CUSTOMER_RECEIPT" | "SUPPLIER_PAYMENT",
    // In the invoice's own currency, as the engine reads it.
    amount: round4(Number(p.amount) / (Number(p.rate) || 1)),
    base: Number(p.amount),
    accountId: p.account_id as string,
    stamp: { payment_channel_id: p.payment_channel_id ?? null, payment_reference: p.payment_reference ?? null },
  };
}

/** The carried payment on the corrected invoice's input. */
function withPaidAtOnce<T extends object>(invoice: T, paid: Awaited<ReturnType<typeof carryPaidAtOnce>>): T {
  if (!paid) return invoice;
  return { ...invoice, cashAccountId: paid.accountId,
           ...(paid.docType === "CUSTOMER_RECEIPT" ? { cashIn: paid.amount } : { cashOut: paid.amount }) };
}

/** The payment the corrected version took, with the original's payment method and reference. */
async function stampPaidAtOnce(tx: TransactionSql, invoiceId: string, paid: Awaited<ReturnType<typeof carryPaidAtOnce>>) {
  if (!paid) return;
  await tx`
    update document set payment_channel_id = ${paid.stamp.payment_channel_id},
                        payment_reference = ${paid.stamp.payment_reference}
     where source_document_id = ${invoiceId} and doc_type = ${paid.docType}`;
}

export async function amendInvoice(input: {
  companyId: string;
  documentId: string;
  reason: string;
  invoice: SalesInvoiceInput & InvoiceInput & {
    deliveryId?: string | null;
    goodsReceiptId?: string | null;
    cashOut?: number;
    cashIn?: number;
    cashAccountId?: string | null;
  };
}, outer?: TransactionSql) {
  return inTransaction(outer, (tx) => amendInvoiceIn(tx, input));
}

async function amendInvoiceIn(db: TransactionSql, input: Parameters<typeof amendInvoice>[0]) {
  /* A sale posted with its own delivery (postSaleWithDelivery) takes that
     delivery with it when voided, so the replacement posts both again — the
     same units, read here before the void (2026-12-02). Without this the
     correction re-billed a delivery that was no longer standing and failed. */
  const [owned] = await db`
    select id from document
     where lifecycle_owner_id = ${input.documentId} and doc_type = 'DELIVERY' and status = 'POSTED'`;
  const ownedSerials = owned ? (await db`
    select sm.item_id, s.serial_no from stock_serial_issue si
      join stock_serial s on s.id = si.serial_id
      join stock_movement sm on sm.id = si.stock_movement_id
     where sm.document_id = ${owned.id} order by s.serial_no`) as unknown as { item_id: string; serial_no: string }[] : [];
  // Read before the void takes it away.
  const paid = await carryPaidAtOnce(db, input.documentId);
  // A repair's deposits (0304) go back on account with the void, and against the new version after it.
  const deposits = await db`
    select pa.payment_id as id, sum(pa.amount)::float as amount from payment_allocation pa
      join document a on a.id = pa.applied_by_document_id and a.lifecycle_owner_id = ${input.documentId} and a.status = 'POSTED'
     where pa.invoice_id = ${input.documentId} group by pa.payment_id` as unknown as { id: string; amount: number }[];
  input = { ...input, invoice: withPaidAtOnce(input.invoice, paid) };
  input = { ...input, invoice: { ...input.invoice,
    lines: await withBatchesSold(db, (owned?.id as string) ?? input.documentId, input.invoice.lines ?? []) } };

  /* A bill that took its goods in with it (postPurchaseWithReceipt): the goods
     did arrive, so their receipt stands and the corrected bill claims it, as it
     would one raised on its own. Let go of here or the void takes it along, and
     v2 bills a receipt that is reversed. */
  const kept = await db`
    update document set lifecycle_owner_id = null
     where lifecycle_owner_id = ${input.documentId} and doc_type = 'GOODS_RECEIPT' and status = 'POSTED'
     returning id`;

  return amendDocument({
    companyId: input.companyId,
    documentId: input.documentId,
    reason: input.reason,
    docDate: input.invoice.docDate,
    repost: async (tx, identity) => {
      const r = await repostInvoice(tx, identity);
      await stampPaidAtOnce(tx, r.id, paid);
      if (deposits.length) await applyWithInvoice(tx, { companyId: input.companyId, invoiceId: r.id, docDate: input.invoice.docDate }, deposits);
      if (kept.length) await tx`update document set lifecycle_owner_id = ${r.id} where id = any(${kept.map((k) => k.id as string)})`;
      return r;
    },
  }, db);

  async function repostInvoice(tx: TransactionSql, identity: AmendIdentity) {
      const [orig] = await tx`
        select doc_type, source_document_id, at_cost from document where id = ${input.documentId}`;

      if (owned && orig.doc_type === "SALES_INVOICE") {
        if (await orderBehindInvoice(tx, input.documentId)) {
          throw new Error("This invoice was raised through an order, so it is corrected there.");
        }
        await assertQuantitiesUnchanged(tx, input.documentId, input.invoice.lines ?? []);
        const given = (input.invoice.lines ?? []).flatMap((l) => (l.serials ?? []).map((s) => s.trim())).sort();
        if (given.length && given.join(",") !== ownedSerials.map((r) => r.serial_no).sort().join(",")) {
          throw new Error(
            "A correction cannot change which handsets were sold. Return the unit and sell the other one.");
        }
        const left = new Map<string, string[]>();
        for (const r of ownedSerials) left.set(r.item_id, [...(left.get(r.item_id) ?? []), r.serial_no]);
        const lines = (input.invoice.lines ?? []).map((l) => {
          const take = (left.get(l.itemId) ?? []).splice(0, Math.round(Number(l.qty)));
          // The old delivery's lines are gone; the new delivery is billed whole.
          return { ...l, sourceLineId: undefined, ...(take.length ? { serials: take } : {}) };
        });
        return postSaleWithDelivery(
          { ...input.invoice, lines, deliveryId: undefined, amendOf: identity, atCost: orig.at_cost } as never, tx);
      }

      // Where an order is behind this invoice, the order is where the price
      // was agreed and the only place it may be changed. Enforced here rather
      // than by hiding a button, because a request that reaches this function
      // has not been past any button.
      const order = await orderBehindInvoice(tx, input.documentId);
      if (order) {
        throw new Error(
          `This invoice was raised through ${order.docNo}, so it is corrected ` +
          `there — correcting the bill on its own would leave the two ` +
          `disagreeing with nothing recording which is right.`
        );
      }

      // What moved, moved. An invoice that bills a receipt or a delivery takes
      // its quantities from that document; a correction may change what was
      // charged for the goods and never how many there were. The screen locks
      // the field, and this is what makes the lock mean something.
      const [ownStock] = await tx`
        select 1 as yes from stock_movement
         where document_id = ${input.documentId} and qty < 0 limit 1`;
      if (orig.source_document_id || ownStock) {
        await assertQuantitiesUnchanged(
          tx, input.documentId, input.invoice.lines ?? []);
      }

      /* A counter sale corrects price, discount, customer or payment — never
         which handsets left. Those are the same units or it is a return. */
      if (ownStock) {
        const before = (await tx`
          select s.serial_no from stock_serial_issue si
            join stock_serial s on s.id = si.serial_id
            join stock_movement sm on sm.id = si.stock_movement_id
           where sm.document_id = ${input.documentId}`)
          .map((r: any) => r.serial_no as string).sort();
        const after = (input.invoice.lines ?? [])
          .flatMap((l) => (l.serials ?? []).map((s) => s.trim())).sort();
        if (before.join(",") !== after.join(",")) {
          throw new Error(
            "A correction cannot change which handsets were sold. Return the unit and sell the other one.");
        }
      }

      const next = { ...input.invoice, amendOf: identity, issueStock: Boolean(ownStock) };
      return orig.doc_type === "SALES_INVOICE"
        ? _postSalesInvoice(tx, orig.at_cost ? { ...await applyAtCost(tx, { ...next, atCost: true }), issueStock: true } : next)
        : _postPurchaseInvoice(tx, next);
  }
}

/**
 * The corrected lines carry the same quantities as the document being
 * corrected, per item.
 *
 * Per item rather than per line, because a correction rebuilds the lines and
 * their ids are new by the time this runs. Two lines of one item are compared
 * as their total, which is the figure that matters: the goods that moved.
 */
async function assertQuantitiesUnchanged(
  tx: TransactionSql, documentId: string,
  lines: { itemId: string; qty: number; uomId?: string | null }[],
) {
  const stored = await tx`
    select item_id, sum(base_qty) as qty
      from document_line where document_id = ${documentId}
     group by item_id`;

  // In pieces on both sides: 2 cartons are the 24 pieces that went out.
  const now = new Map<string, number>();
  for (const l of await inBaseQty(tx, lines)) {
    now.set(l.itemId, round4((now.get(l.itemId) ?? 0) + Number(l.qty)));
  }

  for (const was of stored) {
    const before = Number(was.qty);
    const after = now.get(was.item_id as string) ?? 0;
    if (Math.abs(after - before) > 0.0001) {
      const [item] = await tx`select code from item where id = ${was.item_id}`;
      throw new Error(
        `This invoice bills goods that have already moved, so the quantity of ` +
        `${item?.code ?? "that item"} cannot be corrected from ${before} to ` +
        `${after}. Correct the price here, or raise a return for the goods.`
      );
    }
    now.delete(was.item_id as string);
  }
  for (const [itemId, qty] of now) {
    if (qty <= 0.0001) continue;
    const [item] = await tx`select code from item where id = ${itemId}`;
    throw new Error(
      `${item?.code ?? "An item"} is not on the invoice being corrected. A ` +
      `correction changes what was charged, not what was billed for — raise a ` +
      `separate invoice for goods this one never covered.`
    );
  }
}

/**
 * Links a freshly posted document to the one it replaces, and records the
 * edit.
 *
 * An edit is a void plus a re-entry, and the re-entry has to go through the
 * posting function for its own type — a sales invoice knows things about
 * itself that nothing generic does. So this is deliberately not a
 * `amendDocument(id, newValues)` that would have to re-implement every
 * document type: the caller voids, posts the corrected document however that
 * type is posted, and then says here that the two are versions of one thing.
 *
 * Both halves in one transaction is the caller's job, and matters: a void
 * with no replacement is a delete, and a replacement with no void is a
 * duplicate. Neither is what was asked for.
 */
export async function linkAmendment(input: {
  companyId: string;
  /** The document that was voided. */
  originalId: string;
  /** Its replacement, already posted. */
  replacementId: string;
  reason?: string | null;
}) {
  return sql.begin(async (tx) => {
    const [orig] = await tx`
      select id, doc_no, status, gross_total, reversed_by_document_id
        from document where id = ${input.originalId} and company_id = ${input.companyId}`;
    if (!orig) throw new Error("The document being replaced no longer exists");
    if (orig.status !== "REVERSED" || !orig.reversed_by_document_id) {
      throw new Error(
        `${orig.doc_no} has not been voided. An edit is a void followed by a ` +
        `replacement — posting the replacement without voiding the original ` +
        `would leave both standing`
      );
    }

    const [repl] = await tx`
      select id, doc_no, gross_total, supersedes_document_id
        from document where id = ${input.replacementId} and company_id = ${input.companyId}`;
    if (!repl) throw new Error("The replacement document no longer exists");
    if (repl.supersedes_document_id) {
      throw new Error(`${repl.doc_no} already replaces something else`);
    }

    await tx`
      update document set supersedes_document_id = ${orig.id}
       where id = ${repl.id}`;

    await tx`
      insert into document_history (company_id, document_id, action, acted_by, reason, related_id, detail)
      values (${input.companyId}, ${orig.id}, 'AMEND', coalesce((select id from app_user where id = ${currentActor()}::uuid), fn_audit_actor()), ${input.reason ?? null}, ${repl.id},
              ${tx.json({
                replaced_by: repl.doc_no,
                total_before: Number(orig.gross_total),
                total_after: Number(repl.gross_total),
              })})`;

    return { originalNo: orig.doc_no as string, replacementNo: repl.doc_no as string };
  });
}

export type ImportedVoucher = {
  docDate: string;
  moneyAccountId: string;
  otherAccountId: string;
  amount: number;
  locationId: string | null;
  reference: string | null;
  memo: string | null;
};

/**
 * Posts a spreadsheet of cash or bank receipts as one act.
 *
 * Each row becomes its own voucher — they are separate receipts from
 * different people on different days, and merging them would lose the
 * reference that identifies each one. What they share is the transaction:
 * a file of two hundred receipts either posts entirely or not at all, because
 * "which of these went in?" is not a question anyone should have to answer by
 * reading the ledger afterwards.
 *
 * Dr the cash or bank account, Cr where the money came from — the same two
 * lines the receipt screen writes, through the same postVoucher path, so an
 * imported receipt and a typed one are indistinguishable once posted.
 */
export async function importVouchers(input: {
  companyId: string;
  kind: "cash" | "bank";
  filename: string;
  rowCount: number;
  rows: ImportedVoucher[];
}) {
  const { companyId, kind, filename, rows } = input;
  if (rows.length === 0) throw new Error("There is nothing to import");

  const docType = kind === "cash" ? "CASH_VOUCHER" : "BANK_VOUCHER";

  return sql.begin(async (tx) => {
    // Two imports at once would read the same next number; the second waits.
    await tx`select pg_advisory_xact_lock(hashtext('import_batch:' || ${companyId}))`;
    const [{ next }] = await tx`
      select coalesce(max(substring(ref from '[0-9]+$')::int), 0) + 1 as next
        from import_batch where company_id = ${companyId}`;
    const ref = `IMP-${String(next).padStart(6, "0")}`;

    const [batch] = await tx`
      insert into import_batch (company_id, ref, filename, row_count)
      values (${companyId}, ${ref}, ${filename}, ${input.rowCount})
      returning id`;

    const posted: string[] = [];
    for (const v of rows) {
      const doc = await _postVoucher(
        tx,
        {
          companyId,
          docDate: v.docDate,
          memo: v.memo,
          reference: v.reference,
          locationId: v.locationId,
          lines: [
            { accountId: v.moneyAccountId, amount: v.amount },
            { accountId: v.otherAccountId, amount: -v.amount },
          ],
        },
        docType
      );
      await tx`update document set import_batch_id = ${batch.id} where id = ${doc.id}`;
      posted.push(doc.docNo);
    }

    return {
      ref,
      batchId: batch.id as string,
      posted: posted.length,
      total: round4(rows.reduce((s, r) => s + r.amount, 0)),
      documents: posted,
    };
  });
}

// ------------------------------------------------------------- cutover --

export type OpeningStockLine = {
  itemId: string;
  locationId: string;
  qty: number;
  unitCost: number;
  /**
   * The handsets, for an item tracked by IMEI — one per unit, each with its
   * own cost where they differ (left out, the line's unit cost). Phones
   * bought at different times cost different amounts, and each sells at its
   * own.
   */
  units?: { serial: string; imei2?: string | null; deviceSerial?: string | null; unitCost?: number | null }[];
};

export type OpeningPartnerLine = {
  partnerId: string;
  /** The customer's or supplier's own invoice number, not one of ours. */
  reference: string;
  amount: number;
  dueDate?: string | null;
  /**
   * The date on their invoice. The open item is still dated the day before
   * the cutover (that is when the ledger first holds it); this sets the due
   * date when none is given — invoice date plus the partner's credit days —
   * so an August debt ages as an August debt, not as a November one.
   */
  invoiceDate?: string | null;
  /**
   * Money the customer paid us ahead (or we paid the supplier ahead), not a
   * debt. Posted as an open receipt or payment on the advances account, so
   * the first invoice after the cutover uses it the way it uses any deposit.
   */
  advance?: boolean;
  /**
   * Which branch the debt belongs to — the one that made the sale, or bought
   * the goods. Required for the same reason every other posting needs it: a
   * receivable belonging to no branch sits in the company total and in none
   * of the branch views, and the two stop adding up.
   */
  locationId: string;
};

export type OpeningBatchInput = {
  companyId: string;
  /** The day the business starts using this system. */
  cutoverDate: string;
  memo?: string | null;
  /** The entries as the screen held them, kept so an undone opening comes back filled in. */
  draft?: unknown;
  stock?: OpeningStockLine[];
  receivables?: OpeningPartnerLine[];
  payables?: OpeningPartnerLine[];
  /** Everything a subledger does not own: cash, bank, loans, capital. */
  /**
   * A foreign cash account (0249) also says how much of that money there is:
   * `amount` is its kyat cost, `fcAmount` the yuan or dollars themselves, so
   * spending it later takes the right average.
   */
  accounts?: { accountId: string; amount: number; fcAmount?: number | null; locationId?: string | null }[];
  /**
   * Hundi agents (0282): what each held for the shop (positive, Hundi
   * Advance) or was owed (negative, Hundi Payable), under the agent's name.
   */
  hundi?: { agentId: string; amount: number; locationId: string }[];
  /**
   * Other receivables and payables (0290): what each Non-trade person owed
   * the shop (positive, Other Receivables) or was owed (negative, Other
   * Payables), under their name.
   */
  nonTrade?: { partnerId: string; amount: number; locationId: string }[];
  /**
   * This year's profit before the cutover, as one figure (owner, 2026-12-11):
   * a cutover mid-year brings the year's result in retained earnings rather
   * than account by account. Positive is a profit (credit), negative a loss.
   */
  profitToDate?: { amount: number; locationId: string } | null;
  /**
   * Bring the asset register in (owner, 2026-12-11): every registered asset
   * bought before the start date, at cost less its depreciation to the last
   * whole month before it, worked out here from the register rather than
   * typed. The lines are linked to their assets as they post, so the register
   * and the ledger agree with no reconciliation afterwards.
   */
  fixedAssets?: boolean;
  /**
   * The branch this opening is for (0285, owner 2026-12-19): one posted opening
   * per branch, every line inside it. Left out, the opening is the whole
   * company's, as before.
   */
  branchId?: string | null;
  /**
   * Which part of the branch's opening this is (0287, owner 2026-12-20):
   * STOCK alone, BALANCES (everything but stock) alone, or ALL at once.
   * Each part posts once; the second takes the first's start date.
   */
  part?: OpeningPart;
};

export type OpeningPart = "ALL" | "STOCK" | "BALANCES";

/**
 * What an opening posts into its batch: a document dated the day before the
 * start, and customers' and suppliers' open items. Shared by the opening and
 * by balances added to a posted one later (addToOpeningBatch), so both write
 * exactly the same documents and journals.
 */
function openingPoster(tx: TransactionSql, companyId: string, batchId: string, docDate: string, fiscalYear: string,
                       equity: string, documents: { id: string; docNo: string; kind: string }[]) {
  const newDoc = async (
    docType: string, partnerId: string | null, locationId: string | null,
    total: number, memo: string, reference: string | null, dueDate: string | null,
  ) => {
    const [{ no }] = await tx`
      select fn_next_document_no(${companyId}, ${docType}, ${docDate}::date, null) as no`;
    const [d] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date,
         due_date, partner_id, location_id, currency, exchange_rate, status,
         net_total, tax_total, gross_total, memo, reference, opening_batch_id, posted_at)
      values
        (${companyId}, ${docType}, ${no}, ${fiscalYear}, ${docDate}::date, ${docDate}::date,
         ${dueDate}, ${partnerId}, ${locationId}, 'MMK', 1, 'POSTED',
         ${total}, 0, ${total}, ${memo}, ${reference}, ${batchId}, now())
      returning id`;
    return { id: d.id as string, docNo: no as string };
  };

  // ---- what customers owe, and what is owed to suppliers ----------------
  // Posted as invoices because that is what an open item is here: it ages,
  // it settles against an ordinary receipt or payment, and every screen
  // that reads receivables already understands it. What makes it an
  // opening balance rather than a sale is the journal — equity, not
  // revenue — and the batch id it carries.
  const openItems = async (
    lines: OpeningPartnerLine[], docType: "SALES_INVOICE" | "PURCHASE_INVOICE",
    role: "AR_CONTROL" | "AP_CONTROL", sign: 1 | -1, label: string,
  ) => {
    // Ids come from the browser: each must be this company's own customer or supplier and branch.
    const partners = [...new Set(lines.map((l) => l.partnerId).filter(Boolean))] as string[];
    const places = [...new Set(lines.map((l) => l.locationId).filter(Boolean))] as string[];
    const [own] = await tx`
      select (select count(*) from unnest(${partners}::uuid[]) x(id)
               where not exists (select 1 from business_partner p where p.id = x.id and p.company_id = ${companyId}))::int as p,
             (select count(*) from unnest(${places}::uuid[]) x(id)
               where not exists (select 1 from location o where o.id = x.id and o.company_id = ${companyId}))::int as l`;
    if (own.p > 0) throw new Error(`${label}: ${own.p} ${docType === "SALES_INVOICE" ? "customer" : "supplier"}${own.p === 1 ? " is" : "s are"} not in this company`);
    if (own.l > 0) throw new Error(`${label}: ${own.l} branch${own.l === 1 ? " is" : "es are"} not in this company`);
    for (const l of lines) {
      if (!l.locationId) {
        throw new Error(`${label} must say which branch it belongs to`);
      }
      const amount = round4(Math.abs(l.amount));
      const reference = l.reference?.trim() || null;

      if (l.advance) {
        // A deposit, not a debt: an open receipt (customer) or payment
        // (supplier) on the advances account, carrying the partner, which
        // is exactly what a deposit taken on day one would be.
        const isCustomer = docType === "SALES_INVOICE";
        const what = isCustomer ? "Opening customer advance" : "Opening supplier advance";
        const doc = await newDoc(isCustomer ? "CUSTOMER_RECEIPT" : "SUPPLIER_PAYMENT",
          l.partnerId, l.locationId, amount,
          reference ? `${what} — ${reference}` : what, reference, null);
        const [hold] = await tx`
          select fn_system_account(${companyId},
            ${isCustomer ? "CUSTOMER_ADVANCE" : "SUPPLIER_ADVANCE"}) as a`;
        if (!hold?.a) throw new Error(`No ${isCustomer ? "customer" : "supplier"} advances account is set. Set it under Settings.`);
        const entryId = await writeJournal(tx, companyId, docDate, isCustomer ? "CUSTOMER_RECEIPT" : "SUPPLIER_PAYMENT",
          doc.id, `${doc.docNo} ${what}`, [
            { accountId: hold.a, amount: -sign * amount, partnerId: l.partnerId, locationId: l.locationId },
            { accountId: equity, amount: sign * amount, locationId: l.locationId },
          ], l.locationId);
        await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;
        documents.push({ ...doc, kind: what });
        continue;
      }

      if (l.invoiceDate && !(/^\d{4}-\d{2}-\d{2}$/.test(l.invoiceDate) && l.invoiceDate <= docDate)) {
        throw new Error(`${label} ${reference ?? ""}: invoice date ${l.invoiceDate} must be on or before ${docDate}.`);
      }
      // No due date given: their invoice date plus the partner's credit days.
      let due = l.dueDate || null;
      if (!due && l.invoiceDate) {
        const [t] = await tx`
          select (${l.invoiceDate}::date + coalesce(payment_terms_days, 0))::text as d
            from business_partner where id = ${l.partnerId} and company_id = ${companyId}`;
        due = (t?.d as string) ?? l.invoiceDate;
      }
      const memo = `${label} — ${reference ?? "no reference"}`
        + (l.invoiceDate ? ` (invoiced ${l.invoiceDate})` : "");
      const doc = await newDoc(docType, l.partnerId, l.locationId, amount,
        memo, reference, due);
      const [ctrl] = await tx`
        select fn_resolve_control_account(${companyId}, ${role}, ${l.partnerId}) as a`;
      // Both legs, not just the control one. The equity counter-leg is the
      // same line that went unstamped in the accounts section above, and it
      // is half of every opening debt.
      const entryId = await writeJournal(tx, companyId, docDate, docType, doc.id,
        `${doc.docNo} ${label}`, [
          { accountId: ctrl.a, amount: sign * amount, partnerId: l.partnerId,
            locationId: l.locationId },
          { accountId: equity, amount: -sign * amount, locationId: l.locationId },
        ], l.locationId);
      await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;
      documents.push({ ...doc, kind: label });
    }
  };

  return { newDoc, openItems };
}

/**
 * An opening posted while the shop had one branch stands for the whole company
 * (0285). Once a second branch is added it would count as that one's too, shown
 * with the first branch's stock and never able to open its own. So it goes to
 * the branch its documents all sit in; one spread over branches stays as it is.
 */
export async function giveOpeningToItsBranch(db: TransactionSql | typeof sql, companyId: string) {
  return db`
    update opening_batch b
       set location_id = x.branch
      from (select d.opening_batch_id as id, min(fn_location_branch(d.location_id)::text)::uuid as branch
              from document d
             where d.company_id = ${companyId} and d.opening_batch_id is not null and d.location_id is not null
             group by d.opening_batch_id
            having count(distinct fn_location_branch(d.location_id)) = 1) x
     where b.id = x.id and b.location_id is null
     returning b.id, b.part, b.location_id`;
}

/**
 * The cutover, posted once.
 *
 * Everything here balances against Opening Balance Equity, which nets to nil
 * when the whole position is in. Nothing touches revenue, cost of sales or
 * GR/IR: none of it was earned, spent or received in this system, and a
 * cutover that moves those accounts reports last year's trading as this
 * year's.
 *
 *   stock        Dr Inventory     / Cr Opening Balance Equity, with the
 *                quantity and a FIFO layer, so a later sale draws real cost
 *   receivables  Dr Receivables   / Cr Opening Balance Equity, as an open
 *                item carrying the customer's own reference and due date
 *   payables     Cr Payables      / Dr Opening Balance Equity, likewise
 *   accounts     whatever they are / balanced against the same equity account
 *
 * One transaction, one batch, and the database allows one posted batch per
 * company — a second cutover silently doubling stock and debts is the kind
 * of mistake found months later, so it is a constraint rather than a check
 * somewhere in a form.
 *
 * Documents are dated the day before the cutover: the opening position is
 * what was true when trading began, and day one's own transactions should
 * not compete with it for the same date.
 */
export async function postOpeningBatch(input: OpeningBatchInput, outer?: TransactionSql) {
  const stock = (input.stock ?? []).filter((l) => l.itemId && l.qty > 0);
  const receivables = (input.receivables ?? []).filter((l) => l.partnerId && l.amount !== 0);
  const payables = (input.payables ?? []).filter((l) => l.partnerId && l.amount !== 0);
  // Only hundi and other receivable/payable lines name a partner here; they are added below from input.hundi and input.nonTrade.
  const accounts: { accountId: string; amount: number; fcAmount?: number | null; locationId?: string | null; partnerId?: string }[] =
    (input.accounts ?? []).filter((l) => l.accountId && l.amount !== 0)
      .map((l) => ({ accountId: l.accountId, amount: l.amount, fcAmount: l.fcAmount, locationId: l.locationId ?? input.branchId ?? null }));
  const branch = input.branchId ?? null;
  const hundi = (input.hundi ?? []).filter((l) => l.agentId && l.amount !== 0);
  const nonTrade = (input.nonTrade ?? []).filter((l) => l.partnerId && l.amount !== 0);
  const profit = input.profitToDate && Number(input.profitToDate.amount) !== 0 ? input.profitToDate : null;
  const part: OpeningPart = input.part ?? "ALL";
  if (part === "STOCK" && receivables.length + payables.length + accounts.length + hundi.length + nonTrade.length + (profit ? 1 : 0) + (input.fixedAssets ? 1 : 0) > 0) {
    throw new Error("The stock opening holds stock only. Customers, suppliers, money and assets go in the balances opening.");
  }
  if (part === "BALANCES" && stock.length) throw new Error("Stock goes in the stock opening, not the balances opening.");

  if (stock.length + receivables.length + payables.length + accounts.length + hundi.length + nonTrade.length + (profit ? 1 : 0) + (input.fixedAssets ? 1 : 0) === 0) {
    throw new Error("An opening batch needs at least one balance");
  }
  // Quantity and cost together, through the same check every stock document
  // uses: a negative opening quantity is a correction, not an opening.
  assertLines(stock.map((l) => ({ qty: l.qty, unitCost: l.unitCost })));
  receivables.forEach((l, i) => assertAmount(l.amount, `Customer line ${i + 1}: amount`));
  payables.forEach((l, i) => assertAmount(l.amount, `Supplier line ${i + 1}: amount`));
  accounts.forEach((l, i) => assertAmount(l.amount, `Account line ${i + 1}: amount`, { signed: true }));
  hundi.forEach((l, i) => assertAmount(l.amount, `Hundi line ${i + 1}: amount`, { signed: true }));
  nonTrade.forEach((l, i) => assertAmount(l.amount, `Other receivables and payables line ${i + 1}: amount`, { signed: true }));

  // The day before trading starts in this system.
  const asAt = new Date(input.cutoverDate);
  if (Number.isNaN(asAt.getTime())) throw new Error("Cutover date is not a date");
  asAt.setDate(asAt.getDate() - 1);
  const docDate = asAt.toISOString().slice(0, 10);

  return inTransaction(outer, async (tx) => {
    const { companyId } = input;

    // A start on 1 January puts the opening figures in the year before (0308).
    await tx`select fn_open_fiscal_years(${companyId}, ${docDate}::date)`;
    const fyRows = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
    const fiscalYear = fyRows[0]?.fy ?? null;
    if (!fiscalYear) throw noFiscalYear(docDate);

    const [equityRow] = await tx`
      select fn_system_account(${companyId}, 'OPENING_BALANCE_EQUITY') as a`;
    const equity = equityRow.a as string;
    if (!equity) throw new Error("No Opening Balance Equity account is set");

    // The unique index is the real guard; this turns its message into one
    // that says what happened and what to do about it.
    // Per branch (0285): a company-wide opening, or this branch's own, already stands.
    // Two parts of one branch (0287): the same part twice, or anything beside an ALL, would double it.
    await tx`select pg_advisory_xact_lock(hashtext(${`opening:${companyId}`}))`;
    const standing = await tx`
      select to_char(cutover_date, 'YYYY-MM-DD') as cutover_date, location_id, part from opening_batch
       where company_id = ${companyId} and status = 'POSTED'
         and (location_id is null or ${branch}::uuid is null or location_id = ${branch}::uuid)`;
    const existing = standing.filter((b) => part === "ALL" || b.part === "ALL" || b.part === part
      || (b.location_id ?? null) !== branch);
    if (existing.length > 0) {
      const what = existing[0].part === "STOCK" ? "A stock opening was" : existing[0].part === "BALANCES" ? "A balances opening was" : "Opening balances were";
      throw new Error(
        `${what} already posted for ${existing[0].location_id ? "this branch" : "this company"}, as at `
        + `${existing[0].cutover_date}. A second set would `
        + `double the stock and the debts. Void the first batch to replace it.`
      );
    }
    // The other part already stands: both sit on the same day before trading.
    const sibling = standing.find((b) => (b.location_id ?? null) === branch);
    if (sibling && sibling.cutover_date !== input.cutoverDate) {
      throw new Error(`The ${sibling.part === "STOCK" ? "stock" : "balances"} opening starts ${sibling.cutover_date}. Both parts of an opening start on the same date.`);
    }
    // Every line inside the branch: another branch's stock or debt would open twice, or in the wrong books.
    if (branch) {
      const locs = [...new Set([...stock.map((l) => l.locationId), ...receivables.map((l) => l.locationId), ...payables.map((l) => l.locationId),
        ...accounts.map((l) => l.locationId), ...hundi.map((l) => l.locationId), ...nonTrade.map((l) => l.locationId), ...(profit ? [profit.locationId] : [])].filter(Boolean))] as string[];
      const [out] = await tx`
        select count(*)::int as n from unnest(${locs}::uuid[]) as x(id)
         where fn_location_branch(x.id) is distinct from ${branch}::uuid`;
      if (out.n > 0) throw new Error(`${out.n} line${out.n === 1 ? " belongs" : "s belong"} to another branch. A branch's opening holds only its own stock, debts and money.`);
    }

    // Opening figures sit the day before the start date, so trading already
    // entered before that date would be counted twice: once in the opening
    // balances and once as itself. An undone opening and its reversals are
    // not trading: they net to nothing.
    const [early] = await tx`
      select count(*)::int as n, min(doc_date)::text as first from document d
       where d.company_id = ${companyId} and d.status in ('POSTED', 'REVERSED')
         and d.doc_date < ${input.cutoverDate}::date
         and (${branch}::uuid is null or fn_location_branch(d.location_id) = ${branch}::uuid)
         and d.opening_batch_id is null
         and not exists (select 1 from document o where o.id = d.reverses_document_id and o.opening_batch_id is not null)`;
    if (early.n > 0) {
      throw new Error(
        `${early.n} document${early.n === 1 ? " is" : "s are"} already dated before ${input.cutoverDate} `
        + `(the first on ${early.first}). Choose a start date on or before ${early.first}.`
      );
    }

    // One invoice once: the same reference twice for one partner is a paste
    // that ran twice, and would open the debt double.
    for (const [list, who] of [[receivables, "Customer"], [payables, "Supplier"]] as const) {
      const seen = new Set<string>();
      for (const l of list) {
        if (l.advance || !l.reference?.trim()) continue;
        const k = `${l.partnerId}|${l.reference.trim().toLowerCase()}`;
        if (seen.has(k)) throw new Error(`${who} invoice ${l.reference} is entered twice for the same ${who.toLowerCase()}.`);
        seen.add(k);
      }
    }

    const [batch] = await tx`
      insert into opening_batch (company_id, cutover_date, status, memo, posted_at, draft, location_id, part)
      values (${companyId}, ${input.cutoverDate}::date, 'POSTED', ${input.memo ?? null}, now(),
              ${input.draft == null ? null : tx.json(input.draft as never)}, ${branch}, ${part})
      returning id`;
    if (branch) await tx`delete from opening_draft where company_id = ${companyId} and location_id = ${branch} and (${part} = 'ALL' or part = ${part})`;

    const documents: { id: string; docNo: string; kind: string }[] = [];

    const { newDoc, openItems } = openingPoster(tx, companyId, batch.id as string, docDate, fiscalYear as string, equity, documents);

    // ---- stock ------------------------------------------------------------
    // One document per warehouse: a stock document belongs to the place its
    // goods are, and the journal line carries that branch with it.
    const byLocation = new Map<string, OpeningStockLine[]>();
    for (const l of stock) {
      const list = byLocation.get(l.locationId) ?? [];
      list.push(l);
      byLocation.set(l.locationId, list);
    }

    // A named unit's own cost, where given, decides the line's value.
    const lineValue = (l: OpeningStockLine) => l.units?.length
      ? round4(l.units.reduce((s, u) => s + Number(u.unitCost ?? l.unitCost), 0))
      : round4(l.qty * l.unitCost);

    for (const [locationId, lines] of byLocation) {
      const total = round4(lines.reduce((s, l) => s + lineValue(l), 0));
      const doc = await newDoc("OPENING_BALANCE", null, locationId, total,
        "Opening stock", null, null);
      const journal: JournalLine[] = [];
      let lineNo = 0;

      for (const l of lines) {
        lineNo += 1;
        const value = lineValue(l);
        const [item] = await tx`
          select code, base_uom_id, is_stocked, tracks_serial, identity from item
           where id = ${l.itemId} and company_id = ${companyId}`;
        if (!item) throw new Error("Opening stock names an item that does not exist");
        if (!item.is_stocked) {
          throw new Error("Opening stock names an item that is not stocked");
        }
        const units = (l.units ?? []).map((u) => ({ ...u, serial: u.serial.trim() })).filter((u) => u.serial);
        // Optional tracking: named units when the line lists them, a counted layer when not.
        if (item.identity === "OPTIONAL" && units.length > 0) item.tracks_serial = true;
        if (item.tracks_serial) {
          assertSerials([{ itemId: l.itemId, qty: l.qty, serials: units.map((u) => u.serial) }],
            new Set([l.itemId]), "open with");
          for (const u of units) {
            if (u.unitCost != null && !(Number(u.unitCost) >= 0)) {
              throw new Error(`${u.serial}: cost cannot be negative`);
            }
          }
        } else if (units.length) {
          throw new Error(`${item.code} is not tracked by IMEI, so its opening stock names no units.`);
        }

        const [docLine] = await tx`
          insert into document_line
            (company_id, document_id, line_no, item_id, location_id,
             entered_qty, entered_uom_id, base_qty, unit_price,
             net_amount, tax_amount, gross_amount)
          values
            (${companyId}, ${doc.id}, ${lineNo}, ${l.itemId}, ${locationId},
             ${l.qty}, ${item.base_uom_id}, ${l.qty}, ${round4(value / l.qty)},
             ${value}, 0, ${value})
          returning id`;

        const [movement] = await tx`
          insert into stock_movement
            (company_id, item_id, location_id, movement_date, qty,
             unit_cost, total_cost, document_id, document_line_id)
          values
            (${companyId}, ${l.itemId}, ${locationId}, ${docDate}::date,
             ${l.qty}, ${round4(value / l.qty)}, ${value}, ${doc.id}, ${docLine.id})
          returning id`;

        // A real layer at a real cost, so the first sale out of opening stock
        // draws what the goods actually cost rather than a guess. A handset
        // gets a layer of its own, at its own cost.
        if (item.tracks_serial) {
          if (item.identity === "IMEI") {
            for (const u of units) for (const v of [u.serial, u.imei2?.trim()].filter((x): x is string => Boolean(x))) {
              const bad = imeiProblem(v);
              if (bad) throw new Error(bad);
            }
          }
          // A unit an undone opening brought in and took off again comes back
          // as itself, the way a receipt re-acquires a phone; anything else is
          // a second unit with the same number.
          const clash = await tx`
            select s.id, s.serial_no, s.serial_no = any(${units.map((u) => u.serial)}) as same,
                   exists (select 1 from v_stock_serial_available a where a.serial_id = s.id) as on_shelf,
                   exists (select 1 from stock_movement m join document o on o.id = m.document_id
                            where m.id = s.stock_movement_id and o.opening_batch_id is not null
                              and o.status = 'REVERSED') as undone
              from stock_serial s
             where s.company_id = ${companyId}
               and (s.serial_no = any(${units.map((u) => u.serial)}) or s.imei2 = any(${units.map((u) => u.serial)}))`;
          const bad = clash.find((c) => !c.same || c.on_shelf || !c.undone);
          if (bad) throw new Error(`${bad.serial_no} is already recorded.`);
          const back = new Map(clash.map((c) => [c.serial_no as string, c.id as string]));
          for (const u of units) {
            const cost = Number(u.unitCost ?? l.unitCost);
            const lotId = await createFifoLot(tx, companyId, l.itemId, locationId, docDate, cost, 1, movement.id);
            const again = back.get(u.serial);
            const [unit] = again
              ? await tx`
                  update stock_serial set item_id = ${l.itemId}, stock_lot_id = ${lotId}, stock_movement_id = ${movement.id},
                         imei2 = ${u.imei2?.trim() || null}, device_serial = ${u.deviceSerial?.trim() || null}
                   where id = ${again} returning id`
              : await tx`
                  insert into stock_serial
                    (company_id, item_id, serial_no, stock_lot_id, stock_movement_id, imei2, device_serial)
                  values (${companyId}, ${l.itemId}, ${u.serial}, ${lotId}, ${movement.id},
                          ${u.imei2?.trim() || null}, ${u.deviceSerial?.trim() || null})
                  returning id`;
            await tx`
              insert into stock_serial_event (company_id, serial_id, event, document_id, to_location_id, lot_id, note)
              values (${companyId}, ${unit.id}, ${again ? "REACQUIRED" : "RECEIVED"}, ${doc.id}, ${locationId}, ${lotId}, 'Opening stock')`;
          }
        } else {
          await createFifoLot(tx, companyId, l.itemId, locationId, docDate,
                              l.unitCost, l.qty, movement.id);
        }

        const [inv] = await tx`
          select fn_resolve_account_for_item(${companyId}, 'INVENTORY', ${l.itemId}) as a`;
        journal.push({ accountId: inv.a, amount: value, locationId });
      }

      journal.push({ accountId: equity, amount: -total, locationId });
      const entryId = await writeJournal(tx, companyId, docDate, "OPENING_BALANCE",
        doc.id, `${doc.docNo} opening stock`, journal, locationId);
      await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;
      documents.push({ ...doc, kind: "stock" });
    }

    // ---- what customers owe, and what is owed to suppliers (openingPoster) --

    await openItems(receivables, "SALES_INVOICE", "AR_CONTROL", 1, "Opening receivable");
    await openItems(payables, "PURCHASE_INVOICE", "AP_CONTROL", -1, "Opening payable");

    // ---- everything else --------------------------------------------------
    // One document per branch, the way opening stock above already does it.
    //
    // Two holes closed here, and the second is the one that bit. A row could
    // arrive with no branch at all, and the balancing equity leg was written
    // with none whatever the rows said — so an opening batch whose figures did
    // not happen to net to zero always left the remainder belonging to no
    // branch. That is the worst line to lose: opening balances are what every
    // later balance is built on, so a branch that opens short never catches
    // up, and the branch reports are wrong from the first day rather than
    // drifting later. Grouped by branch, each one opens with its own equity
    // and they add up to the company by construction.
    // The year's profit so far, one figure into retained earnings: a profit
    // is a credit there, a loss a debit. It then rides with the branch's
    // other balances below.
    if (profit) {
      assertAmount(Number(profit.amount), "Profit this year so far", { signed: true });
      if (!profit.locationId) throw new Error("This year's profit must say which branch it belongs to");
      const [re] = await tx`select fn_system_account(${companyId}, 'RETAINED_EARNINGS') as a`;
      if (!re?.a) throw new Error("No retained earnings account is set. Set it under Settings.");
      accounts.push({ accountId: re.a as string, amount: -round4(Number(profit.amount)), locationId: profit.locationId });
    }

    // The asset register: cost and depreciation per account and branch, and
    // which asset each part belongs to, for the links once the lines exist.
    const faLinks: { assetId: string; accountId: string; branchId: string; kind: "ACQUISITION" | "OPENING"; amount: number }[] = [];
    if (input.fixedAssets) {
      const { openingAssets } = await import("./fa-opening");
      const { assets, accounts: faAccounts } = await openingAssets(companyId);
      const typed = accounts.find((l) => faAccounts.includes(l.accountId));
      if (typed) throw new Error("Fixed asset accounts come from the asset register in the opening. Take them out of Cash, bank & others.");
      const sums = new Map<string, { accountId: string; amount: number; locationId: string }>();
      const add = (accountId: string, locationId: string, amount: number) => {
        const k = `${accountId}|${locationId}`;
        const s = sums.get(k) ?? { accountId, amount: 0, locationId };
        s.amount = round4(s.amount + amount);
        sums.set(k, s);
      };
      for (const a of assets) {
        if (branch && a.branchId !== branch) continue;   // another branch's assets open with that branch
        const at = assetAtCutover(a, input.cutoverDate);
        if (at.kind === "later") continue;
        if (at.kind === "problem") throw new Error(`${a.code}: ${at.problem}. Correct it in the asset register.`);
        if (a.cost > 0) {
          add(a.assetAccountId, a.branchId, a.cost);
          faLinks.push({ assetId: a.id, accountId: a.assetAccountId, branchId: a.branchId, kind: "ACQUISITION", amount: a.cost });
        }
        if (at.accumulated > 0) {
          add(a.accumAccountId, a.branchId, -at.accumulated);
          faLinks.push({ assetId: a.id, accountId: a.accumAccountId, branchId: a.branchId, kind: "OPENING", amount: at.accumulated });
        }
      }
      if (faLinks.length === 0) throw new Error(`No registered asset was bought before ${input.cutoverDate}.`);
      for (const s of sums.values()) if (s.amount !== 0) accounts.push(s);
    }

    // Hundi agents: held is Hundi Advance, owed Hundi Payable, each under the
    // agent, so the Hundi agents page and the supplier payment read it as theirs.
    const hAcc = await hundiAccounts(tx, companyId);
    if (accounts.some((l) => l.accountId === hAcc.advance || l.accountId === hAcc.payable)) {
      throw new Error("Hundi Advance and Hundi Payable open per agent, in the Hundi agents step. Take them out of Cash, bank & others.");
    }
    if (hundi.length) {
      if (!hAcc.advance || !hAcc.payable) throw new Error("No Hundi Advance or Hundi Payable account is set.");
      const ids = [...new Set(hundi.map((l) => l.agentId))];
      const ok = await tx`select id from business_partner where company_id = ${companyId} and is_hundi and id = any(${ids}::uuid[])`;
      if (ok.length !== ids.length) throw new Error("A hundi line names someone who is not a hundi agent.");
      for (const l of hundi) {
        if (!l.locationId) throw new Error("A hundi balance must say which branch it belongs to");
        accounts.push({ accountId: l.amount > 0 ? hAcc.advance : hAcc.payable, amount: round4(l.amount), locationId: l.locationId, partnerId: l.agentId });
      }
    }

    // Other receivables and payables (0290): what a person owed is Other
    // Receivables, what they were owed Other Payables, each under their name.
    const ntAcc = await nonTradeAccounts(tx, companyId);
    if (accounts.some((l) => !l.partnerId && (l.accountId === ntAcc.receivable || l.accountId === ntAcc.payable))) {
      throw new Error("Other Receivables and Other Payables open per person, in the Other receivables & payables step. Take them out of Cash, bank & others.");
    }
    if (nonTrade.length) {
      if (!ntAcc.receivable || !ntAcc.payable) throw new Error("No Other Receivables or Other Payables account is set.");
      const ids = [...new Set(nonTrade.map((l) => l.partnerId))];
      const ok = await tx`select id from business_partner where company_id = ${companyId} and is_non_trade and id = any(${ids}::uuid[])`;
      if (ok.length !== ids.length) throw new Error("An other receivables or payables line names someone not marked Non-trade.");
      for (const l of nonTrade) {
        if (!l.locationId) throw new Error("An other receivable or payable must say which branch it belongs to");
        accounts.push({ accountId: l.amount > 0 ? ntAcc.receivable : ntAcc.payable, amount: round4(l.amount), locationId: l.locationId, partnerId: l.partnerId });
      }
    }

    const entryByBranch = new Map<string, string>();
    if (accounts.length > 0) {
      const byBranch = new Map<string, typeof accounts>();
      for (const l of accounts) {
        if (!l.locationId) {
          throw new Error("An opening balance must say which branch it belongs to");
        }
        const list = byBranch.get(l.locationId) ?? [];
        list.push(l);
        byBranch.set(l.locationId, list);
      }

      for (const [locationId, rows] of byBranch) {
        const total = round4(rows.reduce((s, l) => s + l.amount, 0));
        const gross = round4(rows.filter((l) => l.amount > 0).reduce((s, l) => s + l.amount, 0));
        const doc = await newDoc("OPENING_BALANCE", null, locationId, gross,
          "Opening balances", null, null);
        const journal: JournalLine[] = [];
        for (const l of rows) {
          const [a] = await tx`select code, currency from account where id = ${l.accountId} and company_id = ${companyId}`;
          if (!a) throw new Error("An opening balance names an account that does not exist");
          const fc = Number(l.fcAmount ?? 0);
          if (a.currency) {
            // The money itself and what it cost, same sign; else the average breaks.
            if (!(fc > 0) || Math.sign(l.amount) < 0) {
              throw new Error(`${a.code} holds ${a.currency}: give the ${a.currency} on hand and its kyat cost.`);
            }
            journal.push({ accountId: l.accountId, amount: l.amount, locationId,
              currency: a.currency as string, fcAmount: round4(fc) });
          } else {
            if (fc) throw new Error(`${a.code} is a kyat account; it takes no foreign amount.`);
            journal.push({ accountId: l.accountId, amount: l.amount, locationId, partnerId: l.partnerId ?? null });
          }
        }
        // Whatever the listed balances do not account for is the remainder, and
        // it belongs in equity where it can be looked at rather than spread
        // silently across the accounts that were entered.
        if (total !== 0) journal.push({ accountId: equity, amount: -total, locationId });
        const entryId = await writeJournal(tx, companyId, docDate, "OPENING_BALANCE",
          doc.id, `${doc.docNo} opening balances`, journal, locationId);
        await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;
        documents.push({ ...doc, kind: "accounts" });
        entryByBranch.set(locationId, entryId);
      }
    }

    // Each register line tied to its assets, the way Reconcile would: the
    // cost as the acquisition, the depreciation as the opening figure to the
    // month before the start. The schedule then carries on from there.
    if (faLinks.length) {
      const through = `${openingThrough(input.cutoverDate)}-01`;
      const actor = currentActor();
      // One read for every line, then three bulk inserts: no query per asset.
      const lines = await tx`select id, journal_entry_id, account_id from journal_line
                              where journal_entry_id = any(${[...entryByBranch.values()]})`;
      const lineOf = new Map(lines.map((r) => [`${r.journal_entry_id}|${r.account_id}`, r.id as string]));
      const rows = faLinks.map((l) => {
        const id = lineOf.get(`${entryByBranch.get(l.branchId)}|${l.accountId}`);
        if (!id) throw new Error("An asset's opening line was not posted");
        return { ...l, lineId: id };
      });
      const acq = rows.filter((r) => r.kind === "ACQUISITION").map((r) => ({
        company_id: companyId, asset_id: r.assetId, journal_line_id: r.lineId, kind: "ACQUISITION", amount: r.amount, created_by: actor }));
      const dep = rows.filter((r) => r.kind === "OPENING").map((r) => ({
        company_id: companyId, asset_id: r.assetId, period_month: through, source: "OPENING", amount: r.amount,
        journal_line_id: r.lineId, is_link: true, created_by: actor, note: "Opening balances" }));
      if (acq.length) await tx`insert into fa_journal_link ${tx(acq)}`;
      if (dep.length) await tx`insert into fa_depreciation ${tx(dep)}`;
      await tx`insert into fa_event ${tx(rows.map((r) => ({
        company_id: companyId, asset_id: r.assetId, event_type: "HISTORY_LINKED", event_date: docDate, created_by: actor,
        detail: tx.json({ line: r.lineId, kind: r.kind, month: r.kind === "OPENING" ? through.slice(0, 7) : null, amount: String(r.amount), opening: true }) })))}`;
    }

    return { batchId: batch.id as string, docDate, documents };
  });
}

/**
 * Undo the opening (2026-12-14, owner; the way SAP, Business Central and
 * ERPNext treat a posted opening: reversed whole, never edited, and only
 * while nothing depends on it).
 *
 * Every document of the batch is voided in one transaction with the same
 * engine and the same refusals as a single void: a paid opening invoice, a
 * used deposit, opening stock that has been sold or moved, or depreciation
 * posted on an opening asset since, and nothing happens. The batch is marked
 * REVERSED, which frees the start date for a corrected opening, and keeps the
 * entries as typed so the screen comes back filled in.
 *
 * shortcut: plans and voids document by document (a few dozen queries each);
 * fine for hundreds of opening lines, batch it if an opening ever has thousands.
 */
/**
 * Customer and supplier balances added to a posted opening (owner, 2026-12-20:
 * a shop starts trading on its posted stock and brings its debts in later).
 *
 * The same open items the opening itself posts, dated its own day before the
 * start and carrying its batch id, so they age, settle, show on the opening's
 * page and go with Undo opening exactly as if they had been posted with it.
 * Only debts and deposits: stock, money and assets added later are ordinary
 * adjustments and journals, which the page already points to.
 */
export async function addToOpeningBatch(input: {
  companyId: string; branchId: string | null;
  receivables?: OpeningPartnerLine[]; payables?: OpeningPartnerLine[];
  /** The rows as the screen holds them, kept on the batch so an undone opening comes back with them. */
  draftRows?: { receivables?: unknown[]; payables?: unknown[] };
}, outer?: TransactionSql) {
  const receivables = (input.receivables ?? []).filter((l) => l.partnerId && l.amount !== 0);
  const payables = (input.payables ?? []).filter((l) => l.partnerId && l.amount !== 0);
  if (receivables.length + payables.length === 0) throw new Error("Nothing to add: enter a customer or supplier balance");
  receivables.forEach((l, i) => assertAmount(l.amount, `Customer line ${i + 1}: amount`));
  payables.forEach((l, i) => assertAmount(l.amount, `Supplier line ${i + 1}: amount`));
  const branch = input.branchId ?? null;

  return inTransaction(outer, async (tx) => {
    const { companyId } = input;
    const [batch] = await tx`
      select id, to_char(cutover_date, 'YYYY-MM-DD') as cutover, to_char(cutover_date - 1, 'YYYY-MM-DD') as as_at, draft
        from opening_batch
       where company_id = ${companyId} and status = 'POSTED' and location_id is not distinct from ${branch}::uuid
         and part in ('BALANCES', 'ALL')
       for update`;
    if (!batch) throw new Error(`There is no posted balances opening for ${branch ? "this branch" : "this company"} to add to`);
    const docDate = batch.as_at as string;

    const [{ fy }] = await tx`select fn_fiscal_year_for(${companyId}, ${docDate}::date) as fy`;
    if (!fy) throw noFiscalYear(docDate);
    const [{ a: equity }] = await tx`select fn_system_account(${companyId}, 'OPENING_BALANCE_EQUITY') as a`;
    if (!equity) throw new Error("No Opening Balance Equity account is set");

    if (branch) {
      const locs = [...new Set([...receivables, ...payables].map((l) => l.locationId).filter(Boolean))] as string[];
      const [out] = await tx`
        select count(*)::int as n from unnest(${locs}::uuid[]) as x(id)
         where fn_location_branch(x.id) is distinct from ${branch}::uuid`;
      if (out.n > 0) throw new Error(`${out.n} line${out.n === 1 ? " belongs" : "s belong"} to another branch. A branch's opening holds only its own debts.`);
    }

    // One invoice once, counting the ones the opening already holds: a sheet added twice would open the debt twice.
    const held = await tx`
      select partner_id, lower(trim(reference)) as ref, doc_no from document
       where opening_batch_id = ${batch.id} and status = 'POSTED' and reference is not null
         and doc_type in ('SALES_INVOICE', 'PURCHASE_INVOICE')`;
    const seen = new Map(held.map((h) => [`${h.partner_id}|${h.ref}`, h.doc_no as string]));
    for (const [list, who] of [[receivables, "Customer"], [payables, "Supplier"]] as const) {
      for (const l of list) {
        if (l.advance || !l.reference?.trim()) continue;
        const k = `${l.partnerId}|${l.reference.trim().toLowerCase()}`;
        if (seen.has(k)) {
          const was = seen.get(k);
          throw new Error(`${who} invoice ${l.reference} is ${was ? `already in the opening as ${was}` : `entered twice for the same ${who.toLowerCase()}`}.`);
        }
        seen.set(k, "");
      }
    }

    const documents: { id: string; docNo: string; kind: string }[] = [];
    const { openItems } = openingPoster(tx, companyId, batch.id as string, docDate, fy as string, equity as string, documents);
    await openItems(receivables, "SALES_INVOICE", "AR_CONTROL", 1, "Opening receivable");
    await openItems(payables, "PURCHASE_INVOICE", "AP_CONTROL", -1, "Opening payable");

    // The screen's rows join the batch's own, renumbered, so Undo opening brings them back too.
    const draft = batch.draft as { receivables?: { key: number }[]; payables?: { key: number }[] } | null;
    if (draft && input.draftRows) {
      for (const side of ["receivables", "payables"] as const) {
        const add = (input.draftRows[side] ?? []).filter((r) => r && typeof r === "object") as { key?: number }[];
        if (!add.length) continue;
        const had = (draft[side] ?? []).filter((r) => (r as { partnerId?: string }).partnerId);
        let k = Math.max(0, ...had.map((r) => Number(r.key) || 0));
        draft[side] = [...had, ...add.map((r) => ({ ...r, key: ++k }))];
      }
      await tx`update opening_batch set draft = ${tx.json(draft as never)} where id = ${batch.id}`;
    }

    return { batchId: batch.id as string, docDate, documents };
  });
}

export async function undoOpeningBatch(input: { companyId: string; reason: string; branchId?: string | null; part?: OpeningPart | null }, outer?: TransactionSql) {
  const reason = input.reason.trim();
  if (!reason) throw new Error("Say why the opening is being undone");
  return inTransaction(outer, async (tx) => {
    const { companyId } = input;
    const [batch] = await tx`
      select id, to_char(cutover_date - 1, 'YYYY-MM-DD') as as_at from opening_batch
       where company_id = ${companyId} and status = 'POSTED'
         and (${input.branchId ?? null}::uuid is null or location_id = ${input.branchId ?? null}::uuid)
         and (${input.part ?? null}::text is null or part = ${input.part ?? null})
       order by posted_at desc limit 1 for update`;
    if (!batch) throw new Error("There is no posted opening to undo");
    const docs = await tx`
      select id, doc_no, journal_entry_id from document
       where opening_batch_id = ${batch.id} and status = 'POSTED' order by doc_no`;
    const entries = docs.map((d) => d.journal_entry_id as string).filter(Boolean);
    const blockers: string[] = [];

    // Depreciation, a disposal or any other posting on an asset the opening
    // brought in was worked out from the opening's cost: it goes first.
    const assets = (await tx`
      select k.asset_id from fa_journal_link k join journal_line jl on jl.id = k.journal_line_id
       where jl.journal_entry_id = any(${entries})
      union
      select x.asset_id from fa_depreciation x join journal_line jl on jl.id = x.journal_line_id
       where jl.journal_entry_id = any(${entries})`).map((r) => r.asset_id as string);
    if (assets.length) {
      const built = await tx`
        select distinct d.doc_no, f.code
          from (select asset_id, journal_line_id from fa_depreciation where asset_id = any(${assets}) and journal_line_id is not null
                union all
                select asset_id, journal_line_id from fa_journal_link where asset_id = any(${assets})) t
          join journal_line jl on jl.id = t.journal_line_id
          join document d on d.journal_entry_id = jl.journal_entry_id and d.status = 'POSTED'
          join fixed_asset f on f.id = t.asset_id
         where not (jl.journal_entry_id = any(${entries}))
         order by d.doc_no, f.code`;
      for (const b of built) {
        blockers.push(`${b.doc_no} posted depreciation or another figure for ${b.code}, worked out from the opening, and posted depreciation is not undone. Correct a wrong opening figure with a journal voucher instead.`);
      }
      // The opening's own links go with it; the register keeps the assets.
      await tx`select set_config('opening.undo', 'on', true)`;
      await tx`delete from fa_depreciation where journal_line_id in
                 (select id from journal_line where journal_entry_id = any(${entries}))`;
      await tx`delete from fa_journal_link where journal_line_id in
                 (select id from journal_line where journal_entry_id = any(${entries}))`;
      await tx`insert into fa_event ${tx(assets.map((a) => ({
        company_id: companyId, asset_id: a, event_type: "HISTORY_UNLINKED", event_date: batch.as_at,
        created_by: currentActor(), detail: tx.json({ opening: true, undone: true, reason }) })))}`;
    }

    // Each document's own refusals, all of them at once, before anything is voided.
    for (const d of docs) {
      const plan = await planVoidIn(tx, d.id as string, { openingUndo: true });
      for (const b of plan.blockers) blockers.push(`${d.doc_no}: ${b.reason}`);
      if (plan.canVoid && plan.reversalDate !== batch.as_at) {
        blockers.push(`${d.doc_no}: the period of ${batch.as_at} is closed. Reopen it so the opening is undone on its own date.`);
      }
    }
    if (blockers.length) {
      const all = [...new Set(blockers)];
      const more = all.length > 6 ? `\n…and ${all.length - 6} more like these.` : "";
      throw new Error(`First clear what is built on it:\n${all.slice(0, 6).map((x) => `• ${x}`).join("\n")}${more}`);
    }

    for (const d of docs) {
      await voidDocumentIn(tx, { documentId: d.id as string, reason: `Opening undone — ${reason}`, openingUndo: true });
    }
    await tx`
      update opening_batch set status = 'REVERSED', reversed_at = now(), reverse_reason = ${reason}
       where id = ${batch.id}`;
    return { batchId: batch.id as string, documents: docs.length };
  });
}

/**
 * Customer follow-up sold on its own (2026-12-07, owner): a shop that keeps
 * its sales elsewhere pastes its invoices and the payments it received. Each
 * becomes a real open item here, so overdue days, ageing, promises and
 * statements work, and switching on the full ERP later converts nothing.
 *
 * Amount-only, like an opening receivable (postOpeningBatch): no products, no
 * stock, no revenue — the sale happened in the shop's own books. The journal
 * is Receivables against Opening Balance Equity, and a payment the reverse,
 * applied to the customer's oldest invoices first (or the one it names).
 * Both are ordinary documents: they age, settle and void like any other.
 */
export async function postOutsideInvoice(input: {
  companyId: string; partnerId: string; locationId: string; docDate: string; dueDate: string | null;
  amount: number; reference: string; memo?: string | null;
}, outer?: TransactionSql) {
  const amount = round4(Number(input.amount));
  assertAmount(amount, "Invoice amount");
  return inTransaction(outer, async (tx) => {
    const { companyId } = input;
    const [fy] = await tx`select fn_fiscal_year_for(${companyId}, ${input.docDate}::date) as fy`;
    if (!fy?.fy) throw noFiscalYear(input.docDate);
    const [eq] = await tx`select fn_system_account(${companyId}, 'OPENING_BALANCE_EQUITY') as a`;
    if (!eq?.a) throw new Error("No Opening Balance Equity account is set");
    const { docNo } = await documentNumberFor(tx, companyId, "SALES_INVOICE", input.docDate, null);
    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date, due_date, partner_id, location_id,
         currency, exchange_rate, status, net_total, tax_total, gross_total, memo, reference, posted_at)
      values
        (${companyId}, 'SALES_INVOICE', ${docNo}, ${fy.fy}, ${input.docDate}::date, ${input.docDate}::date,
         ${input.dueDate}, ${input.partnerId}, ${input.locationId}, 'MMK', 1, 'POSTED',
         ${amount}, 0, ${amount}, ${input.memo ?? `Outside invoice ${input.reference}`}, ${input.reference}, now())
      returning id`;
    const [ctrl] = await tx`select fn_resolve_control_account(${companyId}, 'AR_CONTROL', ${input.partnerId}) as a`;
    const entryId = await writeJournal(tx, companyId, input.docDate, "SALES_INVOICE", doc.id,
      `${docNo} outside invoice ${input.reference}`, [
        { accountId: ctrl.a, amount, partnerId: input.partnerId, locationId: input.locationId },
        { accountId: eq.a, amount: -amount, locationId: input.locationId },
      ], input.locationId);
    await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;
    return { id: doc.id as string, docNo: docNo as string };
  });
}

export async function postOutsideReceipt(input: {
  companyId: string; partnerId: string; locationId: string; docDate: string; amount: number;
  reference?: string | null; invoiceReference?: string | null; memo?: string | null;
}, outer?: TransactionSql) {
  const amount = round4(Number(input.amount));
  assertAmount(amount, "Payment amount");
  return inTransaction(outer, async (tx) => {
    const { companyId } = input;
    const [fy] = await tx`select fn_fiscal_year_for(${companyId}, ${input.docDate}::date) as fy`;
    if (!fy?.fy) throw noFiscalYear(input.docDate);
    const [eq] = await tx`select fn_system_account(${companyId}, 'OPENING_BALANCE_EQUITY') as a`;
    if (!eq?.a) throw new Error("No Opening Balance Equity account is set");
    // The invoices it pays: the one it names first, then the oldest. Locked so
    // two pastes at once cannot both spend the same balance.
    const open = await tx`
      select v.document_id, v.outstanding::float as left, d.location_id
        from v_open_item v join document d on d.id = v.document_id
       where v.company_id = ${companyId} and v.partner_id = ${input.partnerId} and v.doc_type = 'SALES_INVOICE' and v.outstanding > 0
       order by (d.reference is not distinct from ${input.invoiceReference ?? null} and ${input.invoiceReference ?? null}::text is not null) desc,
                coalesce(v.due_date, v.posting_date), v.posting_date, d.doc_no`;
    if (open.length) await tx`select id from document where id = any(${open.map((o) => o.document_id)}) for update`;
    const owed = round4(open.reduce((a, o) => a + Number(o.left), 0));
    if (amount > owed + 0.005) {
      throw new Error(owed > 0
        ? `This customer owes ${owed.toLocaleString("en-US")}; the payment is ${amount.toLocaleString("en-US")}. Paste the missing invoice first.`
        : "This customer owes nothing here. Paste the invoice it pays first.");
    }
    const { docNo } = await documentNumberFor(tx, companyId, "CUSTOMER_RECEIPT", input.docDate, null);
    const [doc] = await tx`
      insert into document
        (company_id, doc_type, doc_no, fiscal_year_id, doc_date, posting_date, partner_id, location_id,
         currency, exchange_rate, status, net_total, tax_total, gross_total, memo, reference, posted_at)
      values
        (${companyId}, 'CUSTOMER_RECEIPT', ${docNo}, ${fy.fy}, ${input.docDate}::date, ${input.docDate}::date,
         ${input.partnerId}, ${input.locationId}, 'MMK', 1, 'POSTED',
         ${amount}, 0, ${amount}, ${input.memo ?? "Payment received outside"}, ${input.reference ?? null}, now())
      returning id`;
    let left = amount;
    for (const o of open) {
      if (left <= 0) break;
      const take = round4(Math.min(left, Number(o.left)));
      await tx`insert into payment_allocation (company_id, payment_id, invoice_id, amount, base_amount)
               values (${companyId}, ${doc.id}, ${o.document_id}, ${take}, ${take})`;
      left = round4(left - take);
    }
    const [ctrl] = await tx`select fn_resolve_control_account(${companyId}, 'AR_CONTROL', ${input.partnerId}) as a`;
    const entryId = await writeJournal(tx, companyId, input.docDate, "CUSTOMER_RECEIPT", doc.id,
      `${docNo} payment received outside`, [
        { accountId: eq.a, amount, locationId: input.locationId },
        { accountId: ctrl.a, amount: -amount, partnerId: input.partnerId, locationId: input.locationId },
      ], input.locationId);
    await tx`update document set journal_entry_id = ${entryId} where id = ${doc.id}`;
    return { id: doc.id as string, docNo: docNo as string };
  });
}

/**
 * Raise a replacement settlement for a sale whose settlement was voided.
 *
 * Settlement normally happens once, when the sale is invoiced. Voiding it
 * left no way back: the goods were sold, the consignor's payable reversed,
 * and the only thing that could have settled them ran during a posting that
 * had already happened. So there has to be a way to raise it again, and it
 * has to be an action someone takes deliberately rather than something that
 * quietly re-runs.
 *
 * Idempotent by construction: it settles what has no settlement standing
 * against it, so a second call after a successful one finds nothing and
 * posts nothing. Prices from the invoice's own lines, which is what the
 * customer was actually charged — the same figure the first settlement used.
 */
export async function resettleConsignmentSale(input: {
  companyId: string;
  /** The sales invoice whose delivery drew consigned stock. */
  salesInvoiceId: string;
  docDate?: string;
}) {
  return sql.begin(async (tx) => {
    const [inv] = await tx`
      select id, doc_no, doc_type, status, source_document_id, location_id,
             to_char(doc_date, 'YYYY-MM-DD') as doc_date
        from document
       where id = ${input.salesInvoiceId} and company_id = ${input.companyId}`;
    if (!inv) throw new Error("That sales invoice does not exist");
    if (inv.doc_type !== "SALES_INVOICE") throw new Error("That document is not a sales invoice");
    if (inv.status !== "POSTED") {
      throw new Error("That invoice is not posted, so there is nothing to settle against it");
    }
    if (!inv.source_document_id) {
      throw new Error("That invoice has no delivery behind it, so it moved no consigned stock");
    }

    const outstanding = await tx`
      select 1 from v_consignment_unsettled
       where delivery_document_id = ${inv.source_document_id} limit 1`;
    if (outstanding.length === 0) {
      throw new Error(
        "Everything this sale took from consignment is already settled by a "
        + "settlement that still stands."
      );
    }

    const lines = await tx`
      select item_id, unit_price / coalesce(nullif(conversion_factor, 0), 1) as unit_price from document_line
       where document_id = ${inv.id} and item_id is not null`;

    const before = await tx`
      select id from document
       where company_id = ${input.companyId} and doc_type = 'PURCHASE_INVOICE'`;

    await settleConsignmentSales(
      tx, input.companyId, input.docDate ?? String(inv.doc_date), inv.id, inv.doc_no,
      inv.source_document_id,
      (lines as unknown as { item_id: string; unit_price: string }[])
        .map((l) => ({ itemId: l.item_id, unitPrice: Number(l.unit_price) })),
      inv.location_id
    );

    const seen = new Set((before as unknown as { id: string }[]).map((r) => r.id));
    const raised = await tx`
      select id, doc_no, gross_total from document
       where company_id = ${input.companyId} and doc_type = 'PURCHASE_INVOICE'
         and status = 'POSTED'`;
    return (raised as unknown as { id: string; doc_no: string; gross_total: string }[])
      .filter((r) => !seen.has(r.id))
      .map((r) => ({ id: r.id, docNo: r.doc_no, amount: Number(r.gross_total) }));
  });
}

// =========================================================================
// Month-end revaluation of foreign balances (0223, docs/06 D-P6)
// =========================================================================
//
// What suppliers are owed in yuan, and yuan held in cash or bank, restated
// at the month-end rate. The difference is unrealised exchange (6341): it is
// booked on the last day of the month, beside the balances (2160, 1150) so
// neither the supplier ledger nor a bank account stops agreeing with its own
// detail, and it is taken back the next morning. Settlement goes on at each
// bill's own rate, and realised exchange is still booked when money moves.
// Stock and advances paid for goods are not restated (IFRIC 22).

export type FxRevaluationLine = {
  kind: "PAYABLE" | "CASH";
  accountId: string;
  accountName: string;
  partnerId: string | null;
  partnerName: string | null;
  /** The branch whose balance this is; the restatement posts there. */
  locationId: string | null;
  locationCode: string | null;
  currency: string;
  /** Signed, as the ledger carries it: a payable is negative. */
  fcBalance: number;
  carried: number;
  rate: number;
  revalued: number;
  /** revalued − carried: negative is more owed (a loss), positive a gain. */
  difference: number;
};

/**
 * The foreign balances open at the end of `periodEnd`, and what each comes
 * to at the rates given (or the MARKET rate on file for that day). Reads
 * only. A currency with no rate either way is named in `missingRates` and
 * left out of `lines`, so a preview can ask for it.
 */
export async function planFxRevaluation(
  input: { companyId: string; periodEnd: string; rates?: Record<string, number> },
  outer?: TransactionSql,
): Promise<{ lines: FxRevaluationLine[]; rates: Record<string, number>; missingRates: string[]; base: string }> {
  return inTransaction(outer, async (tx) => {
    const { companyId, periodEnd } = input;
    const [co] = await tx`select base_currency from company where id = ${companyId}`;
    const base = co.base_currency as string;
    const scale = await currencyScale(tx, companyId);

    const payables = await tx`
      select jl.account_id, a.name as account_name, jl.partner_id, bp.name as partner_name,
             jl.location_id, l.code as location_code,
             jl.currency, sum(jl.amount)::float as fc, sum(jl.base_amount)::float as carried
        from journal_line jl
        join journal_entry je on je.id = jl.journal_entry_id
        join account a on a.id = jl.account_id and a.subledger = 'SUPPLIER'
        left join business_partner bp on bp.id = jl.partner_id
        left join location l on l.id = jl.location_id
       where jl.company_id = ${companyId} and jl.currency <> ${base}
         and je.entry_date <= ${periodEnd}::date
       group by jl.account_id, a.name, jl.partner_id, bp.name, jl.location_id, l.code, jl.currency
      having round(sum(jl.amount), 4) <> 0 or round(sum(jl.base_amount), 4) <> 0
       order by bp.name, jl.currency, l.code`;
    const cash = await tx`
      select a.id as account_id, a.name as account_name, a.currency,
             jl.location_id, l.code as location_code,
             coalesce(sum(jl.amount) filter (where jl.currency = a.currency), 0)::float as fc,
             coalesce(sum(jl.base_amount), 0)::float as carried
        from account a
        join journal_line jl on jl.account_id = a.id
        join journal_entry je on je.id = jl.journal_entry_id and je.entry_date <= ${periodEnd}::date
        left join location l on l.id = jl.location_id
       where a.company_id = ${companyId} and a.currency is not null and a.currency <> ${base}
         and a.subledger is null
       group by a.id, a.name, a.code, a.currency, jl.location_id, l.code
      having round(coalesce(sum(jl.amount) filter (where jl.currency = a.currency), 0), 4) <> 0
          or round(coalesce(sum(jl.base_amount), 0), 4) <> 0
       order by a.code, l.code`;

    const currencies = [...new Set([...payables, ...cash].map((r: any) => String(r.currency).trim()))];
    const rates: Record<string, number> = {};
    const missingRates: string[] = [];
    for (const cur of currencies) {
      const typed = Number(input.rates?.[cur] ?? 0);
      if (typed > 0) { rates[cur] = typed; continue; }
      const [r] = await tx`
        select fn_exchange_rate(${companyId}, ${cur}, ${base}, 'MARKET', ${periodEnd}::date)::float as r`;
      if (Number(r?.r) > 0) rates[cur] = Number(r.r); else missingRates.push(cur);
    }

    const lines: FxRevaluationLine[] = [];
    const add = (kind: FxRevaluationLine["kind"], r: any) => {
      const cur = String(r.currency).trim();
      const rate = rates[cur];
      if (!rate) return;
      const revalued = roundMoney(Number(r.fc) * rate, scale);
      const difference = roundMoney(revalued - Number(r.carried), scale);
      if (Math.abs(difference) < 0.005) return;
      lines.push({
        kind, accountId: r.account_id, accountName: r.account_name,
        partnerId: r.partner_id ?? null, partnerName: r.partner_name ?? null,
        locationId: r.location_id ?? null, locationCode: r.location_code ?? null,
        currency: cur, fcBalance: round4(Number(r.fc)), carried: round4(Number(r.carried)),
        rate, revalued, difference,
      });
    };
    for (const r of payables) add("PAYABLE", r);
    for (const r of cash) add("CASH", r);
    return { lines, rates, missingRates, base };
  });
}

/**
 * Posts the month-end revaluation: unrealised exchange on `periodEnd`, and
 * its reversal the next day. One standing run per month end; to redo one,
 * void it first. Both days must be in open periods.
 */
export async function postFxRevaluation(
  input: { companyId: string; periodEnd: string; rates?: Record<string, number>; userId?: string | null },
  outer?: TransactionSql,
): Promise<{ id: string; lines: number }> {
  return inTransaction(outer, async (tx) => {
    const { companyId, periodEnd } = input;
    await tx`select pg_advisory_xact_lock(hashtext('fx_revaluation:' || ${companyId}))`;
    const [standing] = await tx`
      select id from fx_revaluation where company_id = ${companyId} and period_end = ${periodEnd}::date and status = 'POSTED'`;
    if (standing) throw new Error(`${periodEnd} has been revalued already. Void that run to run it again.`);

    const plan = await planFxRevaluation(input, tx);
    if (plan.missingRates.length > 0) {
      throw new Error(`Enter the ${plan.missingRates.join(", ")} rate for ${periodEnd} — how many ${plan.base} one unit cost that day.`);
    }
    if (plan.lines.length === 0) throw new Error(`Nothing open in a foreign currency on ${periodEnd} needs restating.`);

    const acct = async (role: string) => {
      const [a] = await tx`select fn_system_account(${companyId}, ${role}) as a`;
      if (!a?.a) throw new Error(`No account is set for ${role}. Set it under Settings.`);
      return a.a as string;
    };
    const apAdj = await acct("FX_REVALUATION_AP");
    const cashAdj = await acct("FX_REVALUATION_CASH");
    const unrealised = await acct("FX_UNREALISED_LOSS");
    // Foreign cash restated has its own account (0276), apart from what is owed;
    // a chart without one keeps both in the unrealised account.
    const [uc] = await tx`select account_id as a from system_account where company_id = ${companyId} and role = 'FX_UNREALISED_CASH'`;
    const unrealisedCash = (uc?.a as string | null) ?? unrealised;

    const [{ next }] = await tx`select (${periodEnd}::date + 1)::text as next`;
    const [run] = await tx`
      insert into fx_revaluation (company_id, period_end, reversal_date, rates, created_by)
      values (${companyId}, ${periodEnd}::date, ${next}::date, ${tx.json(plan.rates)}, ${input.userId ?? null})
      returning id`;

    const journal: JournalLine[] = [];
    for (const l of plan.lines) {
      journal.push({ accountId: l.kind === "PAYABLE" ? apAdj : cashAdj, amount: l.difference,
                     partnerId: l.partnerId, locationId: l.locationId });
      journal.push({ accountId: l.kind === "PAYABLE" ? unrealised : unrealisedCash, amount: -l.difference,
                     locationId: l.locationId });
    }
    const label = `Exchange revaluation at ${periodEnd}`;
    const entryId = await writeJournal(tx, companyId, periodEnd, "FX_REVALUATION", run.id, label, journal);
    const reversalId = await writeJournal(tx, companyId, next, "FX_REVALUATION", run.id,
      `${label}, reversed`, journal.map((j) => ({ ...j, amount: -j.amount })));
    await tx`update fx_revaluation set entry_id = ${entryId}, reversal_entry_id = ${reversalId} where id = ${run.id}`;
    await insertInChunks(tx, "fx_revaluation_line", plan.lines.map((l) => ({
      revaluation_id: run.id, kind: l.kind, account_id: l.accountId, partner_id: l.partnerId,
      location_id: l.locationId, currency: l.currency, fc_balance: l.fcBalance, carried: l.carried, rate: l.rate,
      revalued: l.revalued, difference: l.difference,
    })));
    return { id: run.id as string, lines: plan.lines.length };
  });
}

/**
 * Undoes a revaluation run so the month can be run again — a wrong rate, a
 * bill posted late. Corrections are reversals: both its entries are undone
 * by entries the other way on the same days, so both days must still be in
 * open periods.
 */
export async function voidFxRevaluation(
  input: { companyId: string; revaluationId: string; reason: string; userId?: string | null },
  outer?: TransactionSql,
) {
  if (!input.reason?.trim()) throw new Error("Say why this revaluation is being voided.");
  return inTransaction(outer, async (tx) => {
    const [run] = await tx`
      select * from fx_revaluation where id = ${input.revaluationId} and company_id = ${input.companyId} for update`;
    if (!run) throw new Error("That revaluation does not exist.");
    if (run.status !== "POSTED") throw new Error("That revaluation has been voided already.");
    const undo = async (entryId: string, date: string, memo: string) => {
      const lines = await tx`
        select account_id, partner_id, location_id, base_amount::float as amount from journal_line
         where journal_entry_id = ${entryId}`;
      return writeJournal(tx, input.companyId, date, "FX_REVALUATION", run.id, memo,
        lines.map((l: any) => ({ accountId: l.account_id, partnerId: l.partner_id, locationId: l.location_id,
                                 amount: -Number(l.amount) })));
    };
    const pe = String((await tx`select ${run.period_end}::date::text as d`)[0].d);
    const rd = String((await tx`select ${run.reversal_date}::date::text as d`)[0].d);
    const v1 = await undo(run.entry_id, pe, `Exchange revaluation at ${pe} voided: ${input.reason.trim()}`);
    const v2 = await undo(run.reversal_entry_id, rd, `Exchange revaluation at ${pe} voided (its reversal): ${input.reason.trim()}`);
    await tx`update fx_revaluation set status = 'VOIDED', void_entry_id = ${v1}, void_reversal_entry_id = ${v2},
               void_reason = ${input.reason.trim()}, voided_by = ${input.userId ?? null}, voided_at = now()
             where id = ${run.id}`;
    return { id: run.id as string };
  });
}

// ---------------------------------------------------------------------------
// A fault found after the receipt was posted (0224, docs/06 D-P7)
// ---------------------------------------------------------------------------
//
// The phone passed the door and failed the next day's test. Its receipt is
// posted and does not change; the finding is written beside it — the receipt
// line it came in on, what is wrong, replace or credit — and the unit moves
// into its warehouse's quarantine bin by an ordinary transfer. From there it
// goes back to the supplier exactly as a unit refused at the door does.

export type FaultReportInput = {
  companyId: string;
  receiptId: string;
  reason: string;
  outcome: "REPLACE" | "CREDIT";
  /** Seen as the goods came in with their bill, not on a later day. */
  onArrival?: boolean;
  userId?: string | null;
  /** Per receipt line: the units (serial-tracked) or how many (otherwise). */
  lines: { receiptLineId: string; serials?: string[]; qty?: number }[];
};

export async function reportFaulty(input: FaultReportInput, outer?: TransactionSql) {
  const reason = input.reason?.trim();
  if (!reason) throw new Error("Say what is wrong with it.");
  if (input.outcome !== "REPLACE" && input.outcome !== "CREDIT") throw new Error("Choose replace or credit.");
  const wanted = input.lines
    .map((l) => ({ ...l, serials: (l.serials ?? []).map((s) => s.trim()).filter(Boolean) }))
    .filter((l) => l.serials.length > 0 || Number(l.qty) > 0);
  if (wanted.length === 0) throw new Error("Choose the units that are faulty.");

  return inTransaction(outer, async (tx) => {
    const { companyId } = input;
    const [gr] = await tx`
      select id, doc_no from document
       where id = ${input.receiptId} and company_id = ${companyId}
         and doc_type = 'GOODS_RECEIPT' and status = 'POSTED'`;
    if (!gr) throw new Error("Only a posted goods receipt can have units reported faulty.");
    const [today] = await tx`select fn_shop_today()::text as d`;

    // Units grouped by where they are now: one transfer per warehouse.
    type Move = { from: string; lines: TransferLine[]; reports: { lineId: string; serialNo?: string; qty: number }[] };
    const moves = new Map<string, Move>();
    const moveAt = (from: string) => {
      if (!moves.has(from)) moves.set(from, { from, lines: [], reports: [] });
      return moves.get(from)!;
    };

    for (const w of wanted) {
      const [rl] = await tx`
        select dl.id, dl.item_id, dl.location_id, dl.base_qty::float as qty, dl.reject_reason,
               i.code, i.name, i.tracks_serial
          from document_line dl join item i on i.id = dl.item_id
         where dl.id = ${w.receiptLineId} and dl.document_id = ${gr.id}`;
      if (!rl) throw new Error("That line is not on this receipt.");
      if (rl.reject_reason) throw new Error(`${rl.code} on this line was refused on arrival and is already in quarantine.`);

      if (rl.tracks_serial) {
        if (w.serials.length === 0) throw new Error(`Choose which ${rl.code} units are faulty.`);
        const units = await tx`
          select s.id, s.serial_no, v.status, v.location_id, v.location_name, l.is_quarantine,
                 exists (select 1 from stock_serial_event e
                           join stock_lot lot on lot.id = e.lot_id
                           join stock_movement sm on sm.id = lot.stock_movement_id
                          where e.serial_id = s.id and e.event = 'RECEIVED'
                            and sm.document_line_id = ${rl.id}) as on_line,
                 exists (select 1 from fault_report fr where fr.serial_id = s.id) as reported
            from stock_serial s
            join v_stock_serial v on v.serial_id = s.id
            left join location l on l.id = v.location_id
           where s.company_id = ${companyId} and s.serial_no = any(${w.serials})`;
        for (const sn of w.serials) {
          const u = units.find((x) => x.serial_no === sn);
          if (!u || !u.on_line) throw new Error(`${sn} did not arrive on this line of ${gr.doc_no}.`);
          if (u.reported) throw new Error(`${sn} has already been reported faulty.`);
          if (u.status !== "IN_STOCK") throw new Error(u.status === "SOLD"
            ? `${sn} is already sold — a sold phone comes back as a customer return, into quarantine.`
            : `${sn} is ${SERIAL_STATUS[u.status] ?? String(u.status).toLowerCase()}, so it is not on the shelf to report.`);
          if (u.is_quarantine) throw new Error(`${sn} is already in quarantine.`);
          const m = moveAt(u.location_id);
          const tl = m.lines.find((x) => x.itemId === rl.item_id);
          if (tl) { tl.qty++; tl.serials!.push(sn); } else m.lines.push({ itemId: rl.item_id, qty: 1, serials: [sn] });
          m.reports.push({ lineId: rl.id, serialNo: sn, qty: 1 });
        }
      } else {
        const qty = Number(w.qty);
        const [done] = await tx`
          select coalesce(sum(qty), 0)::float as q from fault_report where receipt_line_id = ${rl.id}`;
        if (qty > rl.qty - Number(done.q)) {
          throw new Error(`${rl.code}: ${rl.qty} arrived on this line and ${done.q} already reported — ${qty} is more than that.`);
        }
        // Dated goods: the batch that came in on this line, not the oldest one on the shelf.
        const [lot] = await tx`
          select sl.batch_no, to_char(sl.expiry_date, 'YYYY-MM-DD') as expiry_date
            from stock_lot sl join stock_movement sm on sm.id = sl.stock_movement_id
           where sm.document_line_id = ${rl.id} and (sl.batch_no is not null or sl.expiry_date is not null) limit 1`;
        const m = moveAt(rl.location_id);
        m.lines.push({ itemId: rl.item_id, qty,
          ...(lot ? { batches: [{ batchNo: lot.batch_no, expiryDate: lot.expiry_date, qty }] } : {}) });
        m.reports.push({ lineId: rl.id, qty });
      }
    }

    const transfers: string[] = [];
    for (const m of moves.values()) {
      const [bin] = await tx`select fn_quarantine_location(${m.from}) as id`;
      const t = await postStockTransfer({
        companyId, fromLocationId: m.from, toLocationId: bin.id, docDate: today.d,
        reference: gr.doc_no,
        memo: `${input.onArrival ? "Arrived bad on" : "Found faulty after"} receipt ${gr.doc_no}: ${reason}. Supplier to ${input.outcome === "REPLACE" ? "replace" : "credit"}.`,
        lines: m.lines,
      }, tx);
      transfers.push(t.id);
      for (const r of m.reports) {
        await tx`
          insert into fault_report
            (company_id, receipt_line_id, serial_id, qty, reason, outcome, bin_location_id,
             transfer_document_id, created_by)
          values
            (${companyId}, ${r.lineId},
             ${r.serialNo ? (await tx`select id from stock_serial where company_id = ${companyId} and serial_no = ${r.serialNo}`)[0].id : null},
             ${r.qty}, ${reason}, ${input.outcome}, ${bin.id}, ${t.id}, ${input.userId ?? null})`;
      }
    }
    return { transferIds: transfers };
  });
}

// ------------------------------------------------- serials added after posting --

export type ReceiptSerialsInput = {
  companyId: string;
  receiptId: string;
  userId?: string | null;
  lines: { receiptLineId: string; serials: string[] }[];
};

/**
 * Serials added to a posted receipt (2026-11-29). A product whose serial is
 * optional can be received without one — the Apple Pencil Pro came in as an
 * accessory — and only later need each unit known. Until now the only way
 * was to void the bill and import it again. This writes nothing to the ledger
 * and changes no quantity or price: each serial is attached to the lot its
 * line received, as a unit of it, and recorded as received on this receipt
 * with a note that it was added afterwards. The bill is not touched (a serial
 * belongs to the goods, not to the charge), whether the receipt came from the
 * form or was written by an imported bill.
 *
 * Only units still on the shelf without a serial can be given one, so every
 * serial names a unit that is there: per lot, what remains less the serials
 * already standing on it. Serials are unique across the company, as at receipt.
 */
export async function addReceiptSerials(input: ReceiptSerialsInput, outer?: TransactionSql) {
  const run = async (tx: TransactionSql) => {
    const [gr] = await tx`
      select id, doc_no, status, reverses_document_id from document
       where id = ${input.receiptId} and company_id = ${input.companyId} and doc_type = 'GOODS_RECEIPT'
       for update`;
    if (!gr) throw new Error("That goods receipt was not found.");
    if (gr.status !== "POSTED" || gr.reverses_document_id) throw new Error(`${gr.doc_no} is not a posted receipt, so nothing can be added to it.`);

    const lines = input.lines.map((l) => ({ ...l, serials: l.serials.map((s) => s.trim()).filter(Boolean) })).filter((l) => l.serials.length);
    const all = lines.flatMap((l) => l.serials);
    if (!all.length) throw new Error("Enter at least one serial.");
    const seen = new Set<string>();
    for (const s of all) {
      if (seen.has(s.toLowerCase())) throw new Error(`${s} is entered twice.`);
      seen.add(s.toLowerCase());
    }
    const clash = await tx`
      select serial_no from stock_serial
       where company_id = ${input.companyId}
         and (lower(serial_no) = any(${all.map((s) => s.toLowerCase())}) or lower(imei2) = any(${all.map((s) => s.toLowerCase())})
              or lower(device_serial) = any(${all.map((s) => s.toLowerCase())}))
       limit 1`;
    if (clash.length) throw new Error(`${clash[0].serial_no} is already recorded on another unit.`);

    let added = 0;
    for (const l of lines) {
      const [line] = await tx`
        select dl.id, i.id as item_id, i.code, i.identity
          from document_line dl join item i on i.id = dl.item_id
         where dl.id = ${l.receiptLineId} and dl.document_id = ${gr.id}`;
      if (!line) throw new Error("A line chosen is not on this receipt.");
      if (line.identity !== "OPTIONAL") {
        throw new Error(`${line.code} does not take serials added later — only a product whose serial is optional does.`);
      }
      // The line's lots, locked, so two people adding at once cannot both use the last unit.
      const lotIds = (await tx`
        select l.id from stock_lot l join stock_movement sm on sm.id = l.stock_movement_id
         where sm.document_line_id = ${line.id} and sm.qty > 0
         order by l.created_at
         for update of l`).map((r) => r.id as string);
      const lots = lotIds.length ? await tx`
        select l.id, l.location_id, l.stock_movement_id,
               coalesce((select o.qty_remaining from v_stock_lot_open o where o.lot_id = l.id), 0)::float as remaining,
               (select count(*) from v_stock_serial_available a where a.stock_lot_id = l.id)::int as serialised
          from stock_lot l where l.id = any(${lotIds}::uuid[]) order by l.created_at` : [];
      const room = lots.reduce((t, x) => t + Math.max(0, Math.floor(Number(x.remaining)) - Number(x.serialised)), 0);
      if (l.serials.length > room) {
        throw new Error(room === 0
          ? `${line.code}: every unit from this receipt still on the shelf already has a serial.`
          : `${line.code}: only ${room} unit${room === 1 ? "" : "s"} from this receipt ${room === 1 ? "is" : "are"} still on the shelf without a serial; ${l.serials.length} entered.`);
      }
      let i = 0;
      for (const lot of lots) {
        let free = Math.max(0, Math.floor(Number(lot.remaining)) - Number(lot.serialised));
        while (free > 0 && i < l.serials.length) {
          const [unit] = await tx`
            insert into stock_serial (company_id, item_id, serial_no, stock_lot_id, stock_movement_id)
            values (${input.companyId}, ${line.item_id}, ${l.serials[i]}, ${lot.id}, ${lot.stock_movement_id})
            returning id`;
          await tx`
            insert into stock_serial_event (company_id, serial_id, event, document_id, to_location_id, lot_id, note, acted_by)
            values (${input.companyId}, ${unit.id}, 'RECEIVED', ${gr.id}, ${lot.location_id}, ${lot.id},
                    'Serial added after the receipt was posted',
                    (select id from app_user where id = ${input.userId ?? null}::uuid))`;
          free--; i++; added++;
        }
      }
    }
    return { receiptId: gr.id as string, docNo: gr.doc_no as string, added };
  };
  return outer ? run(outer) : sql.begin(run);
}
