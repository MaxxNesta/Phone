/**
 * Checking the old system's sales invoice report before it posts.
 *
 * The report reads like the purchase one (parsePurchaseReport reads both), and
 * is checked by the same checker (planInvoices): the old id, the date, each
 * line's item, amount and serials, the totals, discounts, free lines and the
 * payment. What a sale adds is its stock: every phone sold must be in stock,
 * at the warehouse it is sold from, received before the day it is sold. A sale
 * cannot take a phone the books never received, nor one that arrives after it
 * — so a January sale finds its stock only once the January purchases are in.
 *
 * Pure, like the purchase checker: text and master data in, a verdict out.
 */
import {
  netOf, planInvoices,
  type Mapping, type PlannedInvoice, type SourceInvoice,
} from "./import-purchase-invoices";

export type SalesImportMaster = {
  customers: { id: string; code: string; name: string }[];
  locations: { id: string; code: string; name: string }[];
  items: { id: string; code: string; name: string; is_active: boolean; tracks_serial: boolean; identity: "IMEI" | "SERIAL" | "OPTIONAL" | "NONE" }[];
  /** Cash and bank accounts money taken with the sale may go into. */
  payAccounts: { id: string; code: string; name: string }[];
  /** The giveaway reason a free line on a sale posts under, when one is set up. */
  focId: string | null;
  focName: string | null;
  /** Old ids this file names that are already posted here as sales. */
  known: { ref: string; doc_no: string; kind: "POSTED" | "HISTORY" }[];
  /** The units this file names that the system knows: what each is, where, whether it is on the shelf, since when. */
  units: { serial: string; item_code: string; status: string; location_id: string | null; location: string | null; received_on: string | null; out_doc_no: string | null }[];
};

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

export function planSalesImport(source: SourceInvoice[], master: SalesImportMaster, mapping: Mapping): PlannedInvoice[] {
  const units = new Map(master.units.map((u) => [u.serial, u]));
  const planned = planInvoices(source, {
    parties: master.customers, items: master.items, known: master.known,
    focId: master.focId,
    noFoc: "A line at nothing is a giveaway, but no giveaway reason is set up to post it under.",
    foreign: (c) => ({ level: "error", field: "Currency", message: `In ${c}: imported sales post in kyat only.` }),
    discount: (t) => [
      t.itemDiscount > 0 ? `Item discount ${fmt(t.itemDiscount)}: on each line from its Type column (discount per unit).` : null,
      t.voucherDiscount > 0 ? `Voucher discount ${fmt(t.voucherDiscount)}: posts as the invoice's voucher discount.` : null,
    ].filter(Boolean).join(" ") || null,
    // A phone is sold from stock: received, here, before this day, and not already gone.
    serial: (x, it, at, err) => {
      const u = units.get(x);
      if (!u) return err(`${x} has never been received — import the purchase that brought it in first.`);
      if (it && u.item_code !== it.code) err(`${x} is a ${u.item_code}, not ${it.code}.`);
      if (u.status !== "IN_STOCK") err(`${x} is not on the shelf (${u.status.replace(/_/g, " ").toLowerCase()}${u.out_doc_no ? ` on ${u.out_doc_no}` : ""}).`);
      else if (at.locationId && u.location_id && u.location_id !== at.locationId) err(`${x} is at ${u.location ?? "another warehouse"}, not the one this sale is from.`);
      if (at.postDate && u.received_on && u.received_on > at.postDate) err(`${x} was received on ${u.received_on}, after this sale (${at.postDate}).`);
    },
    remark: (s) => [s.remark, s.salesman ? `Salesman: ${s.salesman}` : null].filter(Boolean).join(" · ") || null,
  }, mapping, master.locations);
  // Discounts the file cannot place on the right lines are refused, never spread (2026-12-13).
  for (const p of planned) {
    if (p.already) continue;
    p.issues.push(...discountIssues(p.lines, p.totals));
  }
  return planned;
}

/**
 * Why an invoice's discounts cannot be imported as they stand: the Type
 * column (discount per unit) must add up to the Item Discount, and offers or
 * a member discount (only ever in this app's own export) cannot be put back
 * on the lines they came off. Each is an error: fix the file, or enter that
 * invoice by hand.
 */
export function discountIssues(
  lines: { qty: number; free?: boolean; discountEach?: number | null }[],
  t: { itemDiscount: number; offers: number; memberDiscount: number },
): { level: "error"; field: string; message: string }[] {
  const out: { level: "error"; field: string; message: string }[] = [];
  if (t.offers > 0.5) out.push({ level: "error", field: "Offers", message: `${fmt(t.offers)} of offers: the import cannot tell which lines they came off. Enter this invoice by hand.` });
  if (t.memberDiscount > 0.5) out.push({ level: "error", field: "Member discount", message: `${fmt(t.memberDiscount)} member discount: the import cannot tell which lines it came off. Enter this invoice by hand.` });
  if (t.itemDiscount > 0.5) {
    const typed = lines.reduce((a, l) => a + (l.free ? 0 : l.qty * (l.discountEach ?? 0)), 0);
    if (Math.abs(typed - t.itemDiscount) >= 1)
      out.push({ level: "error", field: "Item discount", message: `The Type column (discount per unit) adds up to ${fmt(typed)}, but the Item Discount is ${fmt(t.itemDiscount)}. Put each line's discount per unit in Type so they agree.` });
  }
  return out;
}

/**
 * The report's discounts as each line's own: the old system gives them only
 * as totals, a sale takes them per line. Shared by amount, whole kyat, the
 * odd kyat to the largest line, so the lines net to the report's figure.
 */
export function lineDiscounts(amounts: number[], discount: number): number[] {
  const total = amounts.reduce((a, b) => a + b, 0);
  if (!(discount > 0) || !(total > 0)) return amounts.map(() => 0);
  const parts = amounts.map((a) => Math.floor((discount * a) / total));
  let big = 0;
  for (let i = 1; i < amounts.length; i++) if (amounts[i] > amounts[big]) big = i;
  parts[big] += Math.round(discount - parts.reduce((a, b) => a + b, 0));
  return parts;
}

/**
 * Each line's item discount (2026-12-02): qty × the report's Type column (the
 * discount per unit) when those add up to the invoice's Item Discount, as the
 * old invoice had it; otherwise the total spread by amount. Free lines take none.
 */
export function itemDiscounts(
  lines: { qty: number; amount: number; free?: boolean; discountEach?: number | null }[], itemDiscount: number,
): number[] {
  if (!(itemDiscount > 0)) return lines.map(() => 0);
  // discountIssues refuses an invoice whose Type column does not add up, so this is the split.
  return lines.map((l) => (l.free ? 0 : l.qty * (l.discountEach ?? 0)));
}

export { netOf };
