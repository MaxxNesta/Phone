/**
 * Working out which discounts a sale has earned.
 *
 * Three things get called "discount" and only one of them is typed by a
 * person. Keeping them apart is the whole point — an invoice showing 8% off
 * with nothing to say why is the thing this replaces:
 *
 *   Item discount    typed on the line, for this sale
 *   Volume discount  earned by the quantity bought (a QUANTITY band)
 *                    or by the invoice total (an INVOICE_TOTAL band)
 *   FOC              not a discount: extra goods at zero revenue, which
 *                    still leave the warehouse and still cost something
 *
 * Pure, and shared by the screen and the posting engine on purpose. A voucher
 * that previews one figure and posts another is worse than one that does not
 * preview at all, and two implementations of "which band applies" is exactly
 * how that happens.
 */

export type VolumeBand = {
  id: string;
  code: string;
  name: string;
  basis: "QUANTITY" | "INVOICE_TOTAL";
  item_id: string | null;
  item_group_id: string | null;
  min_value: string | number;
  max_value: string | number | null;
  discount_pct: string | number;
};

export type DiscountedLine = {
  itemId: string;
  itemGroupId?: string | null;
  /** As entered — cartons on a line typed in cartons. The money is this
   *  multiplied by unitPrice, because the price is per entered unit. */
  qty: number;
  /**
   * The same quantity in the item's own unit, for matching quantity bands.
   *
   * A band written as "100 or more" is about how much stock moves, not about
   * how it was packed: five cartons of twenty-four earns it and five pieces
   * does not, and comparing the entered figure would let the packaging
   * decide the discount. Left unset it is the entered quantity, which is
   * what every line without a pack size is.
   */
  baseQty?: number;
  unitPrice: number;
  /** Typed on the line by whoever raised it. */
  discountPct: number;
  /**
   * A discount typed as money instead of a rate — "take 20,000 off" rather
   * than "take 10% off". Where it is set it decides the line discount and
   * the percentage is derived from it for the record; the two are the same
   * decision expressed differently, and everything after this point treats
   * them identically. Which matters most at the ledger: the figure that
   * reaches Sales Discount is gross less net, so it does not care which way
   * the discount was entered.
   */
  discountAmount?: number | null;
  /**
   * Taken off by an offer (lib/offers.ts, 0271), as money for the whole line.
   * The offer engine decides it; it comes off after the typed discount and is
   * capped at what the line still charges.
   */
  offerAmount?: number | null;
  offerId?: string | null;
  /** The member's tier discount, in percent, off what the offer left. */
  memberPct?: number | null;
};

export type LineDiscounts = {
  gross: number;
  /** Typed on the line. */
  itemDiscountPct: number;
  itemDiscountAmount: number;
  /** Taken off by an offer (0271). */
  offerDiscountAmount: number;
  offerId: string | null;
  /** The member's tier discount (0271). */
  memberDiscountPct: number;
  memberDiscountAmount: number;
  /** Earned by this line's quantity. */
  volumeDiscountPct: number;
  volumeDiscountAmount: number;
  volumeDiscountId: string | null;
  volumeDiscountName: string | null;
  /** Earned by the invoice's total, spread onto this line. */
  invoiceDiscountPct: number;
  invoiceDiscountAmount: number;
  invoiceDiscountId: string | null;
  invoiceDiscountName: string | null;
  /** What the customer is actually charged for this line. */
  net: number;
};

const num = (v: string | number | null | undefined) => Number(v ?? 0);
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Money, rounded to what the currency can actually express.
 *
 * The kyat has no subunit, so an amount of 1,591,071.471 is not a smaller
 * amount than 1,591,071 — it is the same amount written in a way nobody can
 * pay. Left at four decimal places it became a receivable of 0.471 that no
 * payment could ever clear and that sat on the dashboard asking for action.
 *
 * Applied to amounts, never to rates. A unit price of 106,071.4314 per box is
 * legitimate and stays exact; what has to land on a whole kyat is the figure
 * somebody is asked to hand over.
 */
export const roundMoney = (n: number, scale: number) => {
  const f = Math.pow(10, scale);
  return Math.round(n * f) / f;
};

/**
 * The band a value falls in, narrowest scope first.
 *
 * A rule naming this item beats one naming its category, which beats one
 * naming neither — so a general "100+ gets 5%" can be overridden for one
 * product without deleting it. Among equally specific bands the highest
 * discount wins, because a customer who qualifies for two should get the
 * better of them rather than whichever happened to be created first.
 */
export function bandFor(
  bands: VolumeBand[],
  basis: "QUANTITY" | "INVOICE_TOTAL",
  value: number,
  itemId?: string,
  itemGroupId?: string | null
): VolumeBand | null {
  const matches = bands.filter((b) => {
    if (b.basis !== basis) return false;
    if (value < num(b.min_value)) return false;
    if (b.max_value !== null && value > num(b.max_value)) return false;
    if (basis === "INVOICE_TOTAL") return true;
    if (b.item_id) return b.item_id === itemId;
    if (b.item_group_id) return b.item_group_id === itemGroupId;
    return true;
  });
  if (matches.length === 0) return null;

  const rank = (b: VolumeBand) => (b.item_id ? 0 : b.item_group_id ? 1 : 2);
  return matches.sort(
    (a, b) => rank(a) - rank(b) || num(b.discount_pct) - num(a.discount_pct)
  )[0];
}

/**
 * Every discount on every line, in the order they apply.
 *
 * Sequential rather than added together: the volume discount comes off what
 * the item discount left, and the invoice discount off what both left. So
 * 10% and 5% is 14.5% off, not 15% — each is a discount on the price being
 * charged at that point, which is what "another 3% because the bill passed
 * ten million" means.
 *
 * The invoice band is chosen from the subtotal *after* line discounts, since
 * that is the figure the customer is being asked for.
 */
export function priceLines(
  lines: DiscountedLine[],
  bands: VolumeBand[],
  /**
   * Decimal places the currency can express — 0 for the kyat, 2 for the
   * dollar. Every amount below lands on one of those, so the figures that
   * reach the ledger are figures somebody can pay. Defaults to four for
   * callers reasoning about the discount arithmetic itself rather than about
   * money; every posting passes the real one.
   */
  scale = 4,
  /**
   * The voucher discount (2026-12-02): typed on the whole sales invoice or at
   * the till, as a rate or an amount. Taken after every other discount, from
   * what the lines still charge, and spread over them in proportion (the
   * remainder on the largest) into invoiceDiscountAmount beside any band.
   * Capped at the goods.
   */
  voucher: { pct?: number | null; amount?: number | null } | null = null,
): {
  lines: LineDiscounts[];
  subtotal: number;
  total: number;
  invoiceBand: VolumeBand | null;
  /** The voucher actually taken off, after the cap. */
  voucher: number;
} {
  const r = (n: number) => roundMoney(n, scale);

  const stage1 = lines.map((l) => {
    const gross = r(l.qty * l.unitPrice);

    /* A money discount wins where it is given, and the rate is worked back
       from it so the line still records both. Capped at the line: taking
       more off than the goods cost is not a discount, it is a negative
       price, and the rest of the cascade would compound it. */
    const typedAmount = l.discountAmount == null ? null : Math.max(0, r(l.discountAmount));
    const itemAmount = typedAmount == null
      ? r(gross * ((l.discountPct || 0) / 100))
      : Math.min(typedAmount, gross);
    const itemPct = gross === 0 ? 0 : roundMoney((itemAmount / gross) * 100, 6);
    const afterTyped = r(gross - itemAmount);
    const memberPct = Math.min(100, Math.max(0, l.memberPct ?? 0));
    // Matched on the base quantity: a quantity band is about units of stock,
    // and a carton is a number of them rather than one of them.
    const quantityBand = bandFor(bands, "QUANTITY", l.baseQty ?? l.qty, l.itemId, l.itemGroupId ?? null);
    /* An offer, then the member's tier, each off what the step before left
       (0271). An offer and a quantity band never stack (2026-12-13): the line
       takes whichever leaves the customer paying less, the offer on a tie. */
    const priceWith = (offer: number, volPct: number) => {
      const offerAmount = Math.min(afterTyped, Math.max(0, r(offer)));
      const afterOffer = r(afterTyped - offerAmount);
      const memberAmount = r(afterOffer * (memberPct / 100));
      const afterItem = r(afterOffer - memberAmount);
      const volAmount = r(afterItem * (volPct / 100));
      return { offerAmount, memberAmount, volAmount, after: r(afterItem - volAmount) };
    };
    const bandPct = quantityBand ? num(quantityBand.discount_pct) : 0;
    const withOffer = priceWith(l.offerAmount ?? 0, 0);
    const withBand = priceWith(0, bandPct);
    const bandWins = bandPct > 0 && (withOffer.offerAmount <= 0 || withBand.after < withOffer.after);
    const { offerAmount, memberAmount, volAmount } = bandWins ? withBand : withOffer;
    const band = bandWins ? quantityBand : null;
    const volPct = bandWins ? bandPct : 0;

    return {
      line: l, gross, itemPct, itemAmount, band, volPct, volAmount,
      offerAmount, offerId: offerAmount > 0 ? l.offerId ?? null : null, memberPct: memberAmount > 0 ? memberPct : 0, memberAmount,
      afterVolume: (bandWins ? withBand : withOffer).after,
    };
  });

  const subtotal = r(stage1.reduce((s, x) => s + x.afterVolume, 0));
  const invoiceBand = bandFor(bands, "INVOICE_TOTAL", subtotal);
  const invPct = invoiceBand ? num(invoiceBand.discount_pct) : 0;

  const bandOf = stage1.map((row) => r(row.afterVolume * (invPct / 100)));
  const left = stage1.map((row, i) => r(row.afterVolume - bandOf[i]));
  const leftTotal = r(left.reduce((s, v) => s + v, 0));
  const vAmount = voucher?.amount != null && Number(voucher.amount) > 0
    ? Math.min(r(Number(voucher.amount)), leftTotal)
    : voucher?.pct != null && Number(voucher.pct) > 0 ? r(leftTotal * (Math.min(100, Number(voucher.pct)) / 100)) : 0;
  const vOf = vAmount > 0 ? spreadByWeight(vAmount, left, scale) : left.map(() => 0);

  const priced: LineDiscounts[] = stage1.map((row, i) => {
    // Spread across the lines rather than held as one figure on the invoice,
    // so revenue per item stays right — an invoice-wide discount that only
    // existed on the header would leave every line overstating what it
    // actually earned.
    const invAmount = r(bandOf[i] + vOf[i]);
    return {
      gross: row.gross,
      itemDiscountPct: row.itemPct,
      itemDiscountAmount: row.itemAmount,
      offerDiscountAmount: row.offerAmount,
      offerId: row.offerId,
      memberDiscountPct: row.memberPct,
      memberDiscountAmount: row.memberAmount,
      volumeDiscountPct: row.volPct,
      volumeDiscountAmount: row.volAmount,
      volumeDiscountId: row.band?.id ?? null,
      volumeDiscountName: row.band?.name ?? null,
      invoiceDiscountPct: vOf[i] === 0 || row.afterVolume === 0 ? invPct : roundMoney((invAmount / row.afterVolume) * 100, 6),
      invoiceDiscountAmount: invAmount,
      invoiceDiscountId: invoiceBand?.id ?? null,
      invoiceDiscountName: invoiceBand?.name ?? null,
      net: r(row.afterVolume - invAmount),
    };
  });

  return {
    lines: priced,
    subtotal,
    // Summed from the rounded lines, so the total is exactly what the lines
    // say — not the exact arithmetic rounded afterwards, which would leave the
    // two disagreeing by a fraction.
    total: r(priced.reduce((s, l) => s + l.net, 0)),
    invoiceBand,
    voucher: vAmount,
  };
}

/**
 * A supplier's discount on a purchase bill: typed on a line (a rate or an
 * amount), and/or on the whole bill (a rate or an amount). Pure, shared by the
 * bill form and the posting engine for the same reason as priceLines.
 *
 * The line discount applies first, the bill discount to what it left, so the
 * two never land on the same kyat twice. A bill rate comes off every line at
 * that rate; a bill amount is spread over the lines in proportion to what each
 * still costs after its own discount, with the rounding remainder on the
 * largest line so the spread adds back to exactly what was typed. Capped at
 * the goods: taking more off than the bill is worth is not a discount.
 *
 * Amounts are in the entered basis (tax-inclusive where the prices are); the
 * engine splits tax off the net afterwards.
 */
export type PurchaseDiscountLine = { qty: number; unitPrice: number; discountPct?: number; discountAmount?: number | null };
export type PurchaseBillDiscount = { pct?: number | null; amount?: number | null } | null;
export type PurchasePricedLine = {
  gross: number;
  itemDiscountPct: number; itemDiscountAmount: number;
  invoiceDiscountPct: number; invoiceDiscountAmount: number;
  /** What the supplier is owed for the line, before tax is split off. */
  net: number;
};

export function pricePurchaseLines(lines: PurchaseDiscountLine[], bill: PurchaseBillDiscount, scale = 4) {
  const r = (n: number) => roundMoney(n, scale);
  const stage = lines.map((l) => {
    const gross = r(l.qty * l.unitPrice);
    const typed = l.discountAmount == null || Number.isNaN(Number(l.discountAmount)) ? null : Math.max(0, r(Number(l.discountAmount)));
    const itemAmount = typed == null ? Math.min(gross, r(gross * (Math.max(0, l.discountPct || 0) / 100))) : Math.min(typed, gross);
    return { gross, itemAmount, itemPct: gross === 0 ? 0 : roundMoney((itemAmount / gross) * 100, 6), after: r(gross - itemAmount) };
  });
  const subtotal = r(stage.reduce((s, x) => s + x.after, 0));

  const billAmount = bill?.amount != null && Number(bill.amount) > 0 ? Math.min(r(Number(bill.amount)), subtotal) : null;
  const billPct = billAmount == null && bill?.pct != null && Number(bill.pct) > 0 ? Math.min(100, Number(bill.pct)) : 0;
  const spread = stage.map((x) => (billAmount != null
    ? (subtotal === 0 ? 0 : r(billAmount * (x.after / subtotal)))
    : r(x.after * (billPct / 100))));
  if (billAmount != null && stage.length > 0) {
    const off = r(billAmount - spread.reduce((s, v) => s + v, 0));
    if (off !== 0) {
      const big = stage.reduce((bi, x, i) => (x.after > stage[bi].after ? i : bi), 0);
      spread[big] = r(spread[big] + off);
    }
  }

  const priced: PurchasePricedLine[] = stage.map((x, i) => ({
    gross: x.gross,
    itemDiscountPct: x.itemPct, itemDiscountAmount: x.itemAmount,
    invoiceDiscountPct: x.after === 0 ? 0 : roundMoney((spread[i] / x.after) * 100, 6),
    invoiceDiscountAmount: spread[i],
    net: r(x.after - spread[i]),
  }));
  const gross = r(priced.reduce((s, l) => s + l.gross, 0));
  const total = r(priced.reduce((s, l) => s + l.net, 0));
  return { lines: priced, gross, subtotal, discount: r(gross - total), total };
}

/**
 * Splits `total` in proportion to `weights`, rounded to the currency, with the
 * remainder on the largest weight so the parts add back to exactly `total`.
 * All-zero weights give all zeros: nothing to split by.
 */
export function spreadByWeight(total: number, weights: number[], scale = 4): number[] {
  const r = (n: number) => roundMoney(n, scale);
  const sum = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (sum <= 0 || weights.length === 0) return weights.map(() => 0);
  const parts = weights.map((w) => r(total * (Math.max(0, w) / sum)));
  const off = r(total - parts.reduce((s, v) => s + v, 0));
  if (off !== 0) {
    const big = weights.reduce((bi, w, i) => (w > weights[bi] ? i : bi), 0);
    parts[big] = r(parts[big] + off);
  }
  return parts;
}

/**
 * What each stocked purchase line costs once free units share the price
 * (IAS 2: the cost of the goods is what was paid for all of them).
 *
 * The bill's total stays exactly where it was; only its split moves. A free
 * line is weighted at what a paid unit of the same item costs on this bill,
 * or else `refUnit` for that item (its last purchase cost) — the relative
 * value of goods that are not the same. A free line with no value to weigh it
 * by keeps zero, and the paid lines keep their own cost.
 *
 *   10 paid for 10,000,000 + 1 free  →  9,090,909.09 and 909,090.91
 */
export function allocateFreeUnits(
  lines: { itemId: string; qty: number; cost: number; free: boolean }[],
  refUnit: (itemId: string) => number | null,
  scale = 4,
): number[] {
  if (!lines.some((l) => l.free)) return lines.map((l) => l.cost);
  const paid = new Map<string, { cost: number; qty: number }>();
  for (const l of lines) {
    if (l.free) continue;
    const p = paid.get(l.itemId) ?? { cost: 0, qty: 0 };
    p.cost += l.cost; p.qty += l.qty;
    paid.set(l.itemId, p);
  }
  const weights = lines.map((l) => {
    if (!l.free) return l.cost;
    const p = paid.get(l.itemId);
    const unit = p && p.qty > 0 ? p.cost / p.qty : refUnit(l.itemId);
    return unit && unit > 0 ? l.qty * unit : 0;
  });
  if (!lines.some((l, i) => l.free && weights[i] > 0)) return lines.map((l) => l.cost);
  return spreadByWeight(roundMoney(lines.reduce((s, l) => s + l.cost, 0), scale), weights, scale);
}
