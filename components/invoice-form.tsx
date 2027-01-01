"use client";
import { DraftDelete } from "@/components/draft-delete";
import { WarehouseSelect } from "@/components/warehouse-select";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AdvanceDialog } from "./advance-dialog";
import { CurrencyRate, useFxSwitch, convertPrice, type FxOption } from "./currency-rate";
import { serialsOnFile, type ActionResult, type PickerItem } from "@/lib/actions";
import { pricePurchaseLines } from "@/lib/discount";
import { UnitsRow, rowsProblem, type UnitRow, type UnitMode, type OnFile } from "./imei-panel";
import { TrackMode } from "./track-mode";
import { CarriageSection } from "./carriage-section";
import type { AwaitingLine } from "@/lib/queries";
import { BothNote } from "./both-note";
import { linesOfItem, together, unitQty, withUnitQty } from "@/lib/unit-lines";
import { UnitSteppers, UnitToggle, LineUnit, PerUnit, NextCost, priceInUnit, startLine, packsOf, type Pack } from "./unit-toggle";
import { BadGoods, BadGoodsTag, factorOf, partsText, type Bad } from "./bad-goods";
import { unitParts } from "@/lib/pack-split";
import { PackLadder } from "./pack-sizes";
import { ItemPicker } from "./item-picker";
import { PartnerPicker } from "./partner-picker";
import Link from "next/link";
import { asVariant } from "@/components/variant-tags";
import { AwaitingOrders, AlreadyAwaited, countOf } from "./awaiting-orders";
import { useBackHere } from "./back-here";
import { HelpHint } from "./help-hint";
import { PackageCheck, Truck, Clock, Package, Plus, Building2, CalendarClock, CalendarDays, Hash, StickyNote, User, Warehouse, Pencil, X, ExternalLink, Wallet } from "lucide-react";
import { AddItemsBar, type Pick } from "./add-items-bar";
import { ChannelPicker } from "./channel-picker";
import type { Channel } from "@/lib/payment-channels";
import { LineRemove } from "./line-remove";
import { Flagged, DocNote } from "./cell-flag";
import { useNotice } from "@/components/toast";
import { useTranslations } from "next-intl";
import { MoneyInput } from "./money-input";

type Item = PickerItem;
type Node = { id: string; code: string; segment: string; name: string; parent_id: string | null };

type Partner = { id: string; code: string; name: string; payment_terms_days: number; currency?: string | null };
type Location = { id: string; code: string; name: string };
type CashAccount = { id: string; code: string; name: string };
type MatchLine = {
  lineId: string; itemId: string; itemCode: string; itemName: string;
  qty: number; unitPrice: number;
  /** The unit those goods were received in, and the same remainder counted
   *  in it — the unit the price belongs to. */
  uomId?: string | null;
  factor?: number;
  enteredQty?: number;
  /** What the purchase order agreed, where the receipt came in against one. */
  orderPrice?: number | null;
  orderId?: string | null;
  orderNo?: string | null;
};
type OpenDoc = {
  id: string; doc_no: string; doc_date: string; partner_id: string;
  /** Where the goods went, so a bill for them opens on that warehouse. */
  location_id?: string | null;
  /** The purchase order this receipt came in against, when it came from one. */
  source_no?: string | null;
  /** A receipt valued in a foreign currency, and its rate. */
  currency?: string;
  exchange_rate?: number;
  lines: MatchLine[];
};

// sourceLineId is set only when the line was prefilled from a goods receipt.
// It is what lets GR/IR be settled at the rate that particular line came in
// at, rather than at an average across every line of the same item.
type Line = {
  key: number; itemId: string; qty: string; unitPrice: string;
  /** The lot these goods arrive under, when the bill receives them itself
   *  and the item keeps lots. Ignored on the Receive-later and Match paths,
   *  where the goods arrive on a receipt that asks for its own. */
  batchNo?: string; expiryDate?: string;
  /** Arriving with this bill, some of them bad: billed and received, then set aside in quarantine (0224). In pieces. */
  bad?: Bad;
  /** The supplier's discount on this line: a rate or an amount, as typed. */
  discount?: string; discountKind?: "pct" | "amount";
  /** Purchase: units the supplier sends free (FOC) on top of those billed, as the sales voucher gives them. */
  hasFree?: boolean; focQty?: string;
  /** The line editor's "has a discount" tick, kept while the amount is still blank. */
  hasDiscount?: boolean;
  /** The handsets, when the bill receives phones itself — the same rows a
   *  goods receipt asks for, because this bill posts one. */
  serials?: UnitRow[];
  /** An optional-serial item (Apple Watch) whose units are being named. */
  withSerials?: boolean;
  /** The unit the quantity and price are in. Empty means the item's own
   *  unit, which is every line not filled from a packed receipt. */
  uomId?: string;
  sourceLineId?: string;
  /**
   * The order line this one bills, when the voucher was filled from an open
   * order. Kept apart from sourceLineId, which means "prefilled from a goods
   * receipt" and locks the quantity to what arrived: an order is a promise,
   * and the supplier may well bill a different amount of it.
   */
  orderLineId?: string;
  /** What the source still has unbilled — the ceiling on this line. */
  sourceQty?: string;
};

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

function addDays(iso: string, days: number) {
  const d = new Date(iso);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export function InvoiceForm({
  kind, carriage = true,
  action, saveDraft, draft,
  partners,
  items: initialItems,
  locations,
  today,
  categories,
  uoms,
  cashAccounts,
  paidFrom = [],
  channels,
  goodsReceipts,
  initialGoodsReceiptId,
  awaiting = [],
  taxCodes = [],
  fx,
  supplierFocId = null,
  advances = {},
}: {
  /** Kyat paid to each supplier in advance and not yet used (2026-11-25): offered on posting. */
  advances?: Record<string, number>;
  /** The landed cost module: without it, no carriage section. */
  carriage?: boolean;
  /** Purchase: the supplier FOC reason a free line posts under; none hides the choice. */
  supplierFocId?: string | null;
  /** Currencies and latest rates — a purchase from abroad is billed in its own. */
  fx?: { base: string; options: FxOption[] };
  kind: "sales" | "purchase";
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  /** Keeps the voucher without posting it. Absent where drafts do not apply. */
  saveDraft?: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  /** A draft being resumed: its row id, and the editor state it was saved with. */
  draft?: { id: string; state: string } | null;
  partners: Partner[];
  items: Item[];
  locations: Location[];
  today: string;
  categories: Node[];
  uoms: { id: string; code: string; name: string }[];
  cashAccounts?: CashAccount[];
  /** Cash and bank accounts, for a courier charge paid on the spot. */
  paidFrom?: { id: string; label: string }[];
  /** Purchases paid now: payment methods by location (kyat only). */
  channels?: Record<string, Channel[]>;
  /** Orders to this partner with goods still owed. See getOpenOrdersAwaitingGoods. */
  awaiting?: AwaitingLine[];
  /** Open (unmatched) goods receipts this invoice can match against — purchase only. */
  goodsReceipts?: OpenDoc[];
  /** Arrived via "Create purchase invoice" on a specific receipt's own page — match it immediately. */
  initialGoodsReceiptId?: string;
  /** Commercial tax codes this company can be charged, zero rate first. */
  taxCodes?: {
    id: string; code: string; name: string;
    /** Every rate this code has carried, oldest first. */
    rates: { rate: string | number; validFrom: string }[];
  }[];
}) {
  const backHere = useBackHere();
  const tx = useTranslations("invoiceForm");
  const tb = useTranslations("badGoods");
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    action as never,
    null
  );
  useNotice(state);

  /** See the hidden field below. */
  const [attemptKey] = useState(() => crypto.randomUUID());

  // A resumed draft, as the editor last held it. The `lines` field this form
  // posts is a derived payload, so the draft keeps the editor's own state and
  // this reads it back. Unparseable means a blank form, never a crash.
  const restored = useMemo(() => {
    if (!draft?.state) return null;
    try {
      const v = JSON.parse(draft.state);
      return v && typeof v === "object" ? v as Record<string, any> : null;
    } catch { return null; }
  }, [draft]);

  const [items, setItems] = useState<Item[]>(initialItems);
  const addItem = (i: Item) => setItems((xs) => [...xs, i]);

  const [lines, setLines] = useState<Line[]>(
    Array.isArray(restored?.lines) && restored!.lines.length > 0
      ? restored!.lines as Line[]
      // Empty: the search bar above the table adds lines, as on orders and receipts.
      : [],
  );
  const [partnerId, setPartnerId] = useState(restored?.partnerId ?? "");
  const base = fx?.base ?? "MMK";
  const [currency, setCurrency] = useState(base);
  const [rate, setRate] = useState("");
  const fxSwitch = useFxSwitch(base, currency, rate, (c, r) => { setCurrency(c); setRate(r); },
    (f) => setLines((ls) => ls.map((l) => ({ ...l, unitPrice: convertPrice(l.unitPrice, f) }))));
  /** Set when the bill follows a receipt valued abroad: its rate, not ours. */
  const [lockedFx, setLockedFx] = useState<string | null>(null);
  const foreign = kind === "purchase" && currency !== base;
  /** A receipt's kyat price shown in the currency the bill is written in. */
  const priceFor = (d: OpenDoc, kyat: number) =>
    d.currency && d.currency !== base && d.exchange_rate
      ? String(Math.round((kyat / d.exchange_rate) * 10000) / 10000) : String(kyat);
  /** Bill a receipt in its own currency, at its own rate. */
  const followReceipt = (d: OpenDoc) => {
    if (d.currency && d.currency !== base) {
      fxSwitch.reset(d.currency, String(d.exchange_rate ?? ""));
      setLockedFx(tx("lockedFx", { doc: d.doc_no }));
    } else { setLockedFx(null); }
  };
  const [docDate, setDocDate] = useState(restored?.docDate ?? today);
  const [dueDate, setDueDate] = useState(restored?.dueDate ?? "");
  const [cashOut, setCashOut] = useState(restored?.cashOut ?? "");
  // How this bill is settled: on credit (nothing paid now), paid in full
  // (the amount follows the total, nothing left owing) or part paid.
  const [payMode, setPayMode] = useState<"credit" | "full" | "part">(Number(restored?.cashOut) > 0 ? "part" : "credit");
  const [cashAccountId, setCashAccountId] = useState("");
  const [matchedGrId, setMatchedGrId] = useState("");
  /**
   * Which of the three ways this bill can post. The engine has always had
   * three — matched to a receipt that already exists, composing a fresh one,
   * or deferred so only the payable side lands — and the form expressed them
   * as a select in the header plus a checkbox two screens down, default on.
   * Whether stock moves was decided by a tick that was easy to miss and
   * easier to leave alone by accident. It is one question now, asked once,
   * with all three answers visible and none of them pre-chosen silently.
   */
  const [receiveMode, setReceiveMode] = useState<"match" | "now" | "later">("now");
  /**
   * Which warehouse this bill is for. Follows the receipt being matched: an
   * invoice billing goods that went into Magway is an invoice for Magway, and
   * asking again is asking a question whose answer is already on the screen.
   */
  const [locationId, setLocationId] = useState(restored?.locationId ?? locations[0]?.id ?? "");
  /**
   * Bill less than arrived — asked for, not typed into.
   *
   * A line filled from a receipt carries that receipt's quantity and is not
   * editable, which is right: an invoice for 110 against 100 received is a
   * mistake, and one for 60 typed over 100 is indistinguishable from a
   * typo. But billing part of a delivery is ordinary — half the load now,
   * half when the rest clears customs — so it needs a way to be said, and
   * saying it deliberately is the difference. Ticking this opens the
   * quantities and caps each at what that line still has unbilled; the rest
   * stays on the receipt, waiting for the next bill.
   */
  const [billPart, setBillPart] = useState(false);
  const [reference, setReference] = useState(restored?.reference ?? "");
  /** Which open order this bill was filled from, if any. */
  const [fromOrderId, setFromOrderId] = useState<string | null>(null);

  const isSales = kind === "sales";
  const byId = (id: string) => items.find((i) => i.id === id);

  /**
   * A line that came from somewhere else, and so is not this voucher's to
   * change: a receipt line (what arrived, arrived) or an order line (the
   * item, quantity and price were agreed there). Either way the way to
   * change it is at the document it came from — enforced on the server too,
   * in assertOrderTerms and assertSourceLines.
   */
  const inherited = (l: Line) => !!(l.sourceLineId || l.orderLineId);
  const openReceipts = (goodsReceipts ?? []).filter((d) => d.partner_id === partnerId);
  const matchedGr = openReceipts.find((d) => d.id === matchedGrId) ?? null;

  /**
   * Opened from one goods receipt's own page rather than from a blank form.
   *
   * Everything the receipt already decides is then settled rather than
   * asked: which supplier, which warehouse, which receipt, and that the
   * goods are already in. Offering those as questions invites an answer that
   * contradicts the document the reader is standing on — and a supplier with
   * three open receipts makes the contradiction easy.
   */
  const fromReceipt = Boolean(initialGoodsReceiptId);
  const sourceGr = (goodsReceipts ?? []).find((d) => d.id === initialGoodsReceiptId) ?? null;
  const sourcePartner = partners.find((p) => p.id === sourceGr?.partner_id) ?? null;
  const sourceLocation = locations.find((l) => l.id === sourceGr?.location_id) ?? null;

  /**
   * Orders from this supplier still owed goods. Suppressed once a receipt is
   * matched: that bill is answering goods already in the warehouse, which is
   * the correct path and not the mistake this warns about.
   */
  const theirOrders = awaiting.filter((a) => partnerId && a.partner_id === partnerId);
  const awaited = matchedGrId ? [] : theirOrders;

  /**
   * Our own number for the job this bill belongs to — the purchase order it
   * traces back to, or the receipt itself when it came in without one.
   *
   * Filled in rather than left blank because stepping order → receipt →
   * invoice already knows the answer, and making someone copy it across from
   * another screen is how a bill ends up with no order on it at all. It stays
   * an ordinary input: the supplier's own invoice number can be typed over it.
   */
  const referenceFor = (d: OpenDoc) => d.source_no || d.doc_no;

  function matchGoodsReceipt(id: string) {
    setMatchedGrId(id);
    if (id) setReceiveMode("match");
    setBillPart(false);
    const gr = openReceipts.find((d) => d.id === id);
    if (!gr) { setLockedFx(null); return; }
    followReceipt(gr);
    if (gr.location_id) setLocationId(gr.location_id);
    setLines(
      gr.lines.map((l, idx) => ({
        key: idx + 1,
        itemId: l.itemId,
        // Billed in the unit the goods came in, because that is the unit the
        // price is per: five cartons at 12,000, not a hundred and twenty
        // pieces at 12,000 apiece.
        qty: String(l.enteredQty ?? l.qty),
        uomId: l.uomId ?? undefined,
        unitPrice: priceFor(gr, l.unitPrice),
        sourceLineId: l.lineId,
        sourceQty: String(l.enteredQty ?? l.qty),
      }))
    );
    setFromOrderId(null);
  }

  /**
   * Fill this bill from an open order: the items still owed on it, the
   * quantities still owed, and the price agreed on it.
   *
   * Copying the numbers, not claiming a link. The order number goes in the
   * reference field, which is what that field is for — a bill can only name
   * a goods receipt as its source, so the chain is closed later, when the
   * goods arrive and the receipt is linked to the order it answered.
   *
   * Quantities are the outstanding ones rather than the ordered ones: a bill
   * for what has already arrived on an earlier receipt would be billing it
   * twice, which is the thing this whole notice exists to prevent.
   *
   * Lines typed by hand stay. Another order replaces the one ticked before,
   * and null takes its lines off again.
   */
  function fillFromOrder(orderId: string | null) {
    const rows = theirOrders.filter((a) => a.order_id === orderId);
    if (orderId && rows.length === 0) return;
    // Billing a receipt and filling from an order are two different bills.
    if (matchedGrId) unmatchReceipt();
    if (!orderId && theirOrders.some((a) => a.order_id === fromOrderId && a.doc_no === reference)) setReference("");
    setFromOrderId(orderId);
    setBillPart(false);
    const typed = lines.filter((l) => l.itemId && !inherited(l));
    const next = Math.max(0, ...lines.map((l) => l.key)) + 1;
    setLines([...rows.map((r, idx) => ({
      key: next + idx,
      itemId: r.item_id,
      qty: String(r.bill_qty),
      uomId: r.bill_uom_id ?? undefined,
      unitPrice: String(r.unit_price),
      orderLineId: r.order_line_id,
      // What the order still has to be billed — the ceiling on this line,
      // and the figure "Bill part" counts down from.
      sourceQty: String(r.bill_qty),
    })), ...typed]);
    if (rows.length) setReference(rows[0].doc_no);
  }

  /** The receipt ticked above, taken off again: its lines go with it. */
  function unmatchReceipt() {
    setMatchedGrId("");
    setReceiveMode("now");
    setLockedFx(null);
    setLines((ls) => ls.filter((l) => !l.sourceLineId));
  }

  // Arrived from a specific receipt's own page — its supplier isn't chosen
  // yet at this point, so this searches the full list rather than
  // openReceipts (which only exists once a supplier is picked).
  useEffect(() => {
    if (!initialGoodsReceiptId) return;
    const gr = (goodsReceipts ?? []).find((d) => d.id === initialGoodsReceiptId);
    if (!gr) return;
    setPartnerId(gr.partner_id);
    setMatchedGrId(gr.id);
    followReceipt(gr);
    /* And says so. Without this the screen offered "Arriving with this bill"
       with the receipt's own lines already filled in, so posting would have
       received the same goods a second time — the mode has to follow the
       document the reader came from. */
    setReceiveMode("match");
    if (gr.location_id) setLocationId(gr.location_id);
    // Only when the invoice was opened from a receipt — walking the chain is
    // what makes the order relevant. Someone who opened a blank invoice and
    // chose a receipt from the list is composing it themselves.
    setReference(referenceFor(gr));
    setLines(
      gr.lines.map((l, idx) => ({
        key: idx + 1,
        itemId: l.itemId,
        // Billed in the unit the goods came in, because that is the unit the
        // price is per: five cartons at 12,000, not a hundred and twenty
        // pieces at 12,000 apiece.
        qty: String(l.enteredQty ?? l.qty),
        uomId: l.uomId ?? undefined,
        unitPrice: priceFor(gr, l.unitPrice),
        sourceLineId: l.lineId,
        sourceQty: String(l.enteredQty ?? l.qty),
      }))
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialGoodsReceiptId]);

  function billWholeReceipt(part: boolean) {
    setBillPart(part);
    if (!part) {
      setLines((ls) => ls.map((l) => (l.sourceQty ? { ...l, qty: l.sourceQty } : l)));
    }
  }

  function setLine(key: number, patch: Partial<Line>) {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function pickItem(key: number, itemId: string) {
    const item = byId(itemId);
    const st = startLine(item, Number(!item ? 0 : isSales ? item.sale_price : item.next_cost) || 0, { buying: !isSales });
    // Changing the item detaches the line from the receipt line it was
    // prefilled from — that reference belonged to the old item.
    setLine(key, {
      itemId,
      unitPrice: st.price > 0 ? String(st.price) : "",
      uomId: st.uomId ?? undefined,
      sourceLineId: undefined,
    });
  }

  function pickPartner(id: string) {
    setPartnerId(id);
    setMatchedGrId("");
    setLockedFx(null);
    if (kind === "purchase") {
      // The supplier's own currency, at the latest rate on file.
      const cur = partners.find((x) => x.id === id)?.currency || base;
      fxSwitch.change(cur, cur === base ? "" : String(fx?.options.find((o) => o.code === cur)?.rate ?? ""));
    }
    setFromOrderId(null);
    const p = partners.find((x) => x.id === id);
    if (p && p.payment_terms_days > 0) setDueDate(addDays(docDate, p.payment_terms_days));
    // A supplier who gives no credit is paid on the spot.
    if (p && kind === "purchase") setPayMode(p.payment_terms_days > 0 ? "credit" : "full");
  }

  /**
   * Leaving "matched" drops the receipt it was matched to. Keeping it would
   * send goods_receipt_id alongside a choice that says no receipt exists,
   * and the engine reads the id first — so the screen would say one thing
   * and the posting do another.
   */
  function chooseReceiveMode(m: "match" | "now" | "later") {
    setReceiveMode(m);
    if (m !== "match" && matchedGrId) setMatchedGrId("");
  }

  /** From the search or the catalogue: one more of a line already there, else
   *  the first empty line, else a new one — priced as picking it would. */
  function addPicks(picks: Pick[]) {
    setLines((ls) => {
      let next = [...ls];
      for (const p of picks) {
        const item = byId(p.itemId);
        const st = startLine(item, !item ? 0 : Number(isSales ? item.sale_price : item.next_cost) || 0, { uomId: p.uomId, buying: !isSales });
        // A box and a loose piece of the same product are two lines.
        const at = next.find((l) => l.itemId === p.itemId && (l.uomId || null) === st.uomId);
        if (at) { next = next.map((l) => l === at ? { ...l, qty: String((Number(l.qty) || 0) + p.qty) } : l); continue; }
        const fill = { itemId: p.itemId, qty: String(p.qty), unitPrice: st.price > 0 ? String(st.price) : "", uomId: st.uomId ?? undefined };
        const blank = next.find((l) => !l.itemId);
        next = blank ? next.map((l) => l === blank ? { ...l, ...fill } : l)
          : [...next, { key: Math.max(0, ...next.map((l) => l.key)) + 1, ...fill }];
      }
      return next;
    });
  }

  const removeLine = (key: number) =>
    setLines((ls) => ls.filter((l) => l.key !== key));

  const [billDiscount, setBillDiscount] = useState<string>(restored?.billDiscount ?? "");
  const [billKind, setBillKind] = useState<"pct" | "amount">(restored?.billKind === "amount" ? "amount" : "pct");
  const priced = useMemo(() => pricePurchaseLines(
    lines.map((l) => ({
      qty: Number(l.qty) || 0, unitPrice: Number(l.unitPrice) || 0,
      discountPct: l.discountKind !== "amount" ? Number(l.discount) || 0 : 0,
      discountAmount: l.discountKind === "amount" && l.discount !== "" && l.discount != null ? Number(l.discount) : null,
    })),
    isSales ? null : { pct: billKind === "pct" ? Number(billDiscount) || 0 : null, amount: billKind === "amount" ? Number(billDiscount) || 0 : null },
    0), [lines, billDiscount, billKind, isSales]);
  const pricedOf = (l: Line) => priced.lines[lines.indexOf(l)];
  /** The line open in the Edit line popup, as on the sales voucher. */
  const [editKey, setEditKey] = useState<number | null>(null);
  /** The line whose "some arrived bad" popup is open. */
  const [badKey, setBadKey] = useState<number | null>(null);
  const discOf = (l: Line) => pricedOf(l)?.itemDiscountAmount ?? 0;
  const anyDisc = !isSales && lines.some((l) => (Number(l.discount) || 0) > 0);
  const discCols = anyDisc ? 1 : 0;
  // A purchase line's amount is what the supplier is owed for it, after its discounts.
  const amount = (l: Line) => (isSales ? (Number(l.qty) || 0) * (Number(l.unitPrice) || 0) : pricedOf(l)?.net ?? 0);
  const goodsTotal = lines.reduce((s, l) => s + amount(l), 0);
  const lineDiscounts = isSales ? 0 : priced.lines.reduce((s, p) => s + p.itemDiscountAmount, 0);
  const billDiscounts = isSales ? 0 : priced.lines.reduce((s, p) => s + p.invoiceDiscountAmount, 0);

  /* Input tax on a supplier bill. Same split the engine does — a wholesaler
     here usually quotes with the tax inside the price, so inclusive is worth
     one click rather than a calculator. */
  /* What each code charges on the date this document is dated — not on the
     date the page was opened. A rate that started in September does not
     apply to an invoice being written up for August. */
  const rateOn = (t: { rates: { rate: string | number; validFrom: string }[] }) => {
    const inForce = (t.rates ?? []).filter((r) => r.validFrom <= docDate);
    return inForce.length ? Number(inForce[inForce.length - 1].rate) : null;
  };
  const effective = taxCodes
    .map((t) => ({ ...t, rate: rateOn(t) }))
    .filter((t) => t.rate !== null) as (typeof taxCodes[number] & { rate: number })[];
  const taxable = effective.filter((t) => t.rate > 0);
  const zeroRated = effective.find((t) => t.rate === 0) ?? null;
  const [taxCodeId, setTaxCodeId] = useState<string>(zeroRated?.id ?? "");
  const [inclusive, setInclusive] = useState(false);
  const taxRate = effective.find((t) => t.id === taxCodeId)?.rate ?? 0;
  const rTax = (n: number) => Math.round(n);
  const taxOnGoods = taxRate === 0 ? 0
    : inclusive ? rTax(goodsTotal - rTax(goodsTotal / (1 + taxRate / 100)))
    : rTax((goodsTotal * taxRate) / 100);
  const goodsNet = inclusive ? goodsTotal - taxOnGoods : goodsTotal;
  const total = goodsNet + taxOnGoods;

  /* Arriving with this bill posts a goods receipt, so it asks for what a
     receipt asks for: an IMEI (or serial) per phone, checked against the
     books as it is typed. The same panel the goods receipt uses. */
  const named = (l: Line) => !isSales && receiveMode === "now"
    && (!!byId(l.itemId)?.tracks_serial || (byId(l.itemId)?.identity === "OPTIONAL" && !!l.withSerials));
  const modeOf = (l: Line): UnitMode => (byId(l.itemId)?.identity === "IMEI" ? "IMEI" : "SERIAL");
  const entered = (l: Line) => (l.serials ?? []).filter((x) => x.serial.trim()).length;
  /** Units the supplier sends free on this line; they arrive with the billed ones. */
  const freeOf = (l: Line) => (!isSales && l.hasFree ? Math.max(0, Number(l.focQty) || 0) : 0);
  const arriving = (l: Line) => (Number(l.qty) || 0) + freeOf(l);
  const [onFile, setOnFile] = useState<OnFile>({});
  const serialKey = [...new Set(lines.flatMap((l) => (named(l) ? l.serials ?? [] : [])
    .flatMap((u) => [u.serial, u.imei2 ?? "", u.deviceSerial ?? ""]))
    .map((x) => x.trim()).filter((x) => x.length >= 5))].sort().join(",");
  useEffect(() => {
    if (!serialKey) { setOnFile({}); return; }
    const t = setTimeout(() => { serialsOnFile(serialKey.split(",")).then(setOnFile).catch(() => {}); }, 300);
    return () => clearTimeout(t);
  }, [serialKey]);
  // Why the courier charge, when switched on, is not ready to post.
  const [carriageBlock, setCarriageBlock] = useState<string | null>(null);
  const unitLines = !isSales && receiveMode === "now"
    ? lines.filter((l) => l.itemId && arriving(l) > 0
        && (!!byId(l.itemId)?.tracks_serial || byId(l.itemId)?.identity === "OPTIONAL"))
    : [];
  const serialShort = lines.filter((l) => named(l) && arriving(l) > 0
    && (entered(l) !== arriving(l) || rowsProblem(l.serials ?? [], modeOf(l), onFile)));

  /* Goods arriving on this bill that arrived bad: accepted with the rest and
     set aside, or taken back at once and never billed. */
  const receives = !isSales && receiveMode === "now";
  const pieces = (l: Line) => (Number(l.qty) || 0) * factorOf(packsOf(byId(l.itemId)), l.uomId);
  /** The serials of the units billed on a line; the free ones after them are not in it. */
  const billedSerials = (l: Line) => (l.serials ?? []).map((u) => u.serial.trim()).filter(Boolean).slice(0, Number(l.qty) || 0);
  const badQty = (l: Line) => !receives || !l.bad ? 0
    : named(l) ? l.bad.serials.filter((s) => billedSerials(l).includes(s)).length : Number(l.bad.qty) || 0;
  const badStale = lines.filter((l) => receives && l.bad && l.itemId && (badQty(l) <= 0 || badQty(l) > pieces(l)
    || (named(l) && badQty(l) !== l.bad.serials.length)));
  function takenBack(l: Line, bad: Bad) {
    const item = byId(l.itemId), packs = packsOf(item), f = factorOf(packs, l.uomId);
    const gone = new Set(bad.serials), all = pieces(l), left = unitParts(all - bad.qty, packs, f);
    // A discount typed as an amount is shared by quantity; what was taken back takes its share with it.
    const share = l.discountKind === "amount" && Number(l.discount) > 0 ? Number(l.discount) / all : null;
    setLines((ls) => ls.flatMap((x) => x.key !== l.key ? [x] : left.map((u, i) => {
      const uf = u.pack?.factor ?? 1;
      return {
        ...x, key: i === 0 ? x.key : Math.max(0, ...ls.map((y) => y.key)) + i, bad: undefined,
        qty: String(u.qty), uomId: u.pack?.uomId, unitPrice: l.unitPrice ? String(Math.round(((Number(l.unitPrice) || 0) / f) * uf * 10000) / 10000) : "",
        serials: x.serials?.filter((r) => !gone.has(r.serial.trim())),
        ...(share !== null ? { discount: String(Math.round(share * u.qty * uf)) } : {}),
        ...(x.sourceQty ? { sourceQty: String(u.qty) } : {}),
        ...(i > 0 ? { hasFree: false, focQty: "" } : {}),
      };
    })));
    if (l.orderLineId) setBillPart(true);
    const note = document.getElementById("memo") as HTMLInputElement | null;
    if (note) note.value = [note.value.trim(), tb("memo", { qty: partsText(bad.qty, packs, item?.uom_code ?? "", f), code: item?.code ?? "", reason: bad.reason })].filter(Boolean).join(" ");
  }

  const payload = JSON.stringify(
    lines
      .filter((l) => l.itemId && arriving(l) > 0)
      .flatMap((l) => {
        const units = (named(l) ? l.serials ?? [] : []).filter((x) => x.serial.trim());
        const paid = Number(l.qty) || 0;
        const out = (part: typeof units) => ({
          serials: part.map((x) => x.serial.trim()),
          unitDetails: part.filter((x) => x.imei2?.trim() || x.deviceSerial?.trim())
            .map((x) => ({ serial: x.serial.trim(), imei2: x.imei2?.trim() || null, deviceSerial: x.deviceSerial?.trim() || null })),
        });
        const billed = paid > 0 ? [{ ...lineOut(l, paid), ...out(units.slice(0, paid)),
          ...(badQty(l) > 0 ? { faulty: { ...l.bad!, qty: badQty(l) } } : {}) }] : [];
        // The supplier's free units: their own line, at nothing, under the supplier FOC reason.
        const free = freeOf(l) > 0 && supplierFocId ? [{
          ...lineOut(l, freeOf(l)), unitPrice: 0, focReasonId: supplierFocId, sourceLineId: null,
          discountPct: 0, discountAmount: null, ...out(units.slice(paid)),
        }] : [];
        return [...billed, ...free];
      })
  );

  function lineOut(l: Line, qty: number) {
    return ({
        itemId: l.itemId,
        qty,
        // Which unit that quantity is in. Without it a bill for five cartons
        // would reach the engine as five pieces — and on the buying side it
        // would put five on the shelf instead of a hundred and twenty.
        uomId: l.uomId || null,
        unitPrice: Number(l.unitPrice) || 0,
        focReasonId: null as string | null,
        taxCodeId: taxCodeId || null,
        // Whichever this line came from. A receipt line and an order line
        // never both apply — matching a receipt replaces the lines.
        sourceLineId: l.sourceLineId ?? l.orderLineId,
        // Only this mode puts goods on the shelf, so only this mode names
        // the lot. Receive-later and Match both arrive on a receipt of their
        // own, which asks there.
        batchNo: receiveMode === "now" ? (l.batchNo ?? "") : "",
        expiryDate: receiveMode === "now" ? (l.expiryDate ?? "") : "",
        discountPct: !isSales && l.discountKind !== "amount" ? Number(l.discount) || 0 : 0,
        discountAmount: (!isSales && l.discountKind === "amount" && l.discount ? Number(l.discount) : null) as number | null,
        // Only a bill that receives the goods names them (set by the caller,
        // split between the billed units and any free ones).
        serials: [] as string[], unitDetails: [] as { serial: string; imei2: string | null; deviceSerial: string | null }[],
    });
  }

  // Warn before submitting rather than after the server rejects it.
  const shortages = lines.filter((l) => {
    if (!isSales || !l.itemId) return false;
    const item = byId(l.itemId);
    return item?.is_stocked && Number(l.qty) > Number(item.on_hand);
  });

  /**
   * Three prices, kept apart: what the order agreed, what the goods came in
   * at, and what the supplier is billing. Only shown when there is an order
   * behind the receipt — without one there is no agreement to be at odds
   * with, and an empty column would only suggest something is missing.
   */
  const anyOrdered = !!matchedGr
    && matchedGr.lines.some((gl) => gl.orderPrice !== null && gl.orderPrice !== undefined);

  const priceGaps = anyOrdered
    ? lines.filter((l) => {
        const gl = matchedGr!.lines.find((x) => x.itemId === l.itemId);
        const ordered = gl?.orderPrice ?? null;
        return ordered !== null && Math.abs(Number(l.unitPrice) - ordered) > 0.0001;
      })
    : [];

  const orderBehind = matchedGr?.lines.find((gl) => gl.orderId) ?? null;

  // Paid in full follows the total; on credit pays nothing now.
  useEffect(() => {
    if (isSales) return;
    if (payMode === "full") setCashOut(String(total));
    else if (payMode === "credit") setCashOut("");
  }, [payMode, total, isSales]);

  const cashOverpaid = !isSales && Number(cashOut) > total;
  // Paid by a payment method (cash, bank, a wallet): the server takes the account from the method, so none is chosen here.
  const paysByChannel = !isSales && !foreign && (channels?.[locationId] ?? []).some((c) => c.accountId);
  // Why Post is greyed out, said beside it (2026-12-11): a disabled button alone left the owner guessing.
  const blockedWhy: string | null =
      total === 0 ? tx("whyNoTotal")
    : shortages.length > 0 ? tx("whyShort")
    : serialShort.length > 0 ? tx("whySerials", { codes: serialShort.map((l) => byId(l.itemId)?.code ?? "?").join(", ") })
    : badStale.length > 0 ? tb("checkAgain")
    : !isSales && receiveMode === "now" && carriageBlock ? carriageBlock
    : cashOverpaid ? tx("whyOverpaid")
    : Number(cashOut) > 0 && !paysByChannel && !cashAccountId ? tx("whyNoCashAccount")
    : null;
  /* An advance paid this supplier earlier (2026-11-25): offered in a popup on
     posting, to pay what the bill leaves owing. Kyat bills only. */
  const owedLeft = Math.max(0, total - (Number(cashOut) || 0));
  const supplierName = partners.find((p) => p.id === partnerId)?.name ?? tx("theSupplier");
  const advAvail = !isSales && !foreign ? Number(advances[partnerId] ?? 0) : 0;
  const advUse = Math.round(Math.min(advAvail, owedLeft) * 100) / 100;
  const [advAnswer, setAdvAnswer] = useState<"" | "1" | "0">("");
  const [askAdvance, setAskAdvance] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => { setAdvAnswer(""); }, [partnerId]);
  const postWith = (answer: "1" | "0") => {
    flushSync(() => { setAdvAnswer(answer); setAskAdvance(false); });
    formRef.current?.requestSubmit();
  };
  const leavesBalance = !isSales && Number(cashOut) < total;

  /**
   * Saving a draft, and remembering which row it became, so pressing Save
   * twice updates one draft rather than leaving a trail of copies.
   */
  const [draftId, setDraftId] = useState(draft?.id ?? "");
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [draftResult, draftFormAction, savingDraft] =
    useActionState<ActionResult | null, FormData>(
      (saveDraft ?? (async () => ({ ok: true } as ActionResult))) as never, null);
  useNotice(draftResult);

  useEffect(() => {
    if (!draftResult || !("ok" in draftResult)) return;
    if (draftResult.draftId) setDraftId(draftResult.draftId);
    setSavedAt(new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }));
  }, [draftResult]);

  const draftState = JSON.stringify({
    lines, partnerId, docDate, dueDate, cashOut, reference, locationId, billDiscount, billKind,
  });

  return (
    <form ref={formRef} action={formAction} className="form wide docsheet waved">
      <input type="hidden" name="use_advance" value={advAnswer === "1" ? "1" : ""} />
      {/* One submission, one posting. Generated when this form mounts, so a
          double-click or a resent request carries the same key and is handed
          the document the first one posted; a new form is a new key. */}
      <input type="hidden" name="idempotency_key" value={attemptKey} />

      {/* What the editor holds, for a draft to put back — distinct from the
          posting payload, which has already dropped everything only the
          editor cares about. */}
      {saveDraft && (
        <>
          <input type="hidden" name="draft_id" value={draftId} />
          <input type="hidden" name="draft_doc_type"
                 value={isSales ? "SALES_INVOICE" : "PURCHASE_INVOICE"} />
          <input type="hidden" name="draft_state" value={draftState} />
        </>
      )}

      {state && "error" in state && <div className="alert">{state.error}</div>}
      {draftResult && "error" in draftResult && (
        <div className="alert">{draftResult.error}</div>
      )}

      <input type="hidden" name="lines" value={payload} />

      <div className="card doc-meta doc-info">
        <div className="card-head"><h2>{isSales ? tx("invoiceDetails") : tx("billDetails")}</h2></div>
        <div className="card-body">
          <div className="doc-fields">
            <div className="field">
              <label htmlFor="partner_id">{isSales ? <User size={13} aria-hidden="true" /> : <Building2 size={13} aria-hidden="true" />}{isSales ? tx("customer") : tx("supplier")}</label>
              {fromReceipt ? (
                <>
                  <span className="fixedfield">
                    {sourcePartner ? `${sourcePartner.code} · ${sourcePartner.name}` : "—"}
                  </span>
                  <input type="hidden" name="partner_id" value={partnerId} />
                  <span className="hint">{tx("fromDoc", { doc: sourceGr?.doc_no ?? "" })}</span>
                </>
              ) : (
                <PartnerPicker
                  partners={partners as never}
                  value={partnerId}
                  placeholder={isSales ? tx("typeCustomer") : tx("typeSupplier")}
                  onPick={pickPartner}
                />
              )}
            </div>

            <div className="field">
              <label htmlFor="location_id"><Warehouse size={13} aria-hidden="true" />{tx("warehouse")}</label>
              {fromReceipt ? (
                <>
                  <span className="fixedfield">
                    {sourceLocation ? `${sourceLocation.code} · ${sourceLocation.name}` : "—"}
                  </span>
                  <input type="hidden" name="location_id" value={locationId} />
                  <span className="hint">{tx("whereReceived")}</span>
                </>
              ) : (
                <WarehouseSelect locations={locations} id="location_id" name="location_id" value={locationId}
                        onChange={(e) => setLocationId(e.target.value)} required />
              )}
            </div>

            <div className="field">
              <label htmlFor="doc_date"><CalendarDays size={13} aria-hidden="true" />{tx("invoiceDate")}</label>
              <input
                id="doc_date"
                name="doc_date"
                type="date"
                value={docDate}
                onChange={(e) => setDocDate(e.target.value)}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="due_date"><CalendarClock size={13} aria-hidden="true" />
                {tx("dueDate")}{" "}
                <HelpHint label={tx("aboutDue")}>
                  {tx("dueHint")}
                  {leavesBalance && tx("dueRequired")}
                </HelpHint>
              </label>
              <input
                id="due_date"
                name="due_date"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                required={leavesBalance}
              />
            </div>

            {kind === "purchase" && fx && (
              <CurrencyRate options={fx.options} base={base} currency={currency} rate={rate}
                locked={lockedFx}
                date={docDate} pricesIn={fxSwitch.pricesIn}
                onChange={fxSwitch.change} />
            )}
          </div>
          <div className="doc-info-foot">
          <details className="moredetails" open={!!reference || undefined}>
            <summary>{tx("additional")} <span className="page-sub">{tx("additionalSub")}</span></summary>
            <div className="row">
              <div className="field">
                <label htmlFor="reference"><Hash size={13} aria-hidden="true" />{tx("refOrderId")}</label>
                <input id="reference" name="reference" type="text"
                       value={reference} onChange={(e) => setReference(e.target.value)}
                       placeholder={isSales ? tx("refPhSales") : tx("refPhPurchase")} />
                {initialGoodsReceiptId && reference && (
                  <span className="hint">
                    {isSales ? tx("refHintSales") : tx("refHintPurchase")}
                  </span>
                )}
              </div>
              <div className="field span-2">
                <label htmlFor="memo"><StickyNote size={13} aria-hidden="true" />{tx("note")}</label>
                <input id="memo" name="memo" type="text" placeholder={tx("notePh")} />
              </div>
            </div>
          </details>
          </div>
        </div>
      </div>

      {/* The one question that decides whether stock moves. Three options
          because the engine has three paths, worded as the situation rather
          than as the mechanism — somebody entering a bill knows whether the
          goods are in the warehouse; they do not know what GR/IR clearing is.
          A segmented control, with only the chosen option explained under it. */}
      {!isSales && (
        <div className="card receive-mode doc-info">
          <div className="card-body">
            {(() => {
              const modes = ([
                {
                  key: "match" as const,
                  icon: <PackageCheck size={18} aria-hidden="true" />,
                  title: tx("modeMatch"),
                  lead: tx("modeMatchLead"),
                  note: fromReceipt
                    ? tx("chosenFor", { doc: sourceGr?.doc_no ?? "" })
                    : partnerId
                      ? openReceipts.length > 0
                        ? tx("receiptsWaiting", { n: openReceipts.length })
                        : tx("nothingWaiting")
                      : tx("chooseSupplierFirst"),
                  disabled: !fromReceipt && (!partnerId || openReceipts.length === 0),
                  why: null,
                },
                {
                  key: "now" as const,
                  icon: <Truck size={18} aria-hidden="true" />,
                  title: tx("modeNow"),
                  lead: tx("modeNowLead"),
                  note: tx("modeNowNote"),
                  disabled: fromReceipt,
                  why: fromReceipt ? tx("alreadyRecorded") : null,
                },
                {
                  key: "later" as const,
                  icon: <Clock size={18} aria-hidden="true" />,
                  title: tx("modeLater"),
                  lead: tx("modeLaterLead"),
                  note: tx("modeLaterNote"),
                  disabled: fromReceipt,
                  why: fromReceipt ? tx("alreadyRecorded") : null,
                },
              ]);
              const cur = modes.find((m) => m.key === receiveMode);
              return (<>
                <div className="receive-row">
                <span className="receive-q" id="receive-q">{tx("haveArrived")}</span>
                <div className="segmented" role="radiogroup" aria-labelledby="receive-q">
                  {modes.map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      role="radio"
                      aria-checked={receiveMode === m.key}
                      className={`seg${receiveMode === m.key ? " on" : ""}`}
                      disabled={m.disabled}
                      title={m.disabled ? (m.why ?? m.note) : undefined}
                      onClick={() => chooseReceiveMode(m.key)}
                    >
                      {m.icon} {m.title}
                    </button>
                  ))}
                </div>
                </div>
                {cur && (
                  <p className="receive-explain">
                    {cur.lead} <span className="subline">{cur.why ?? cur.note}</span>
                  </p>
                )}
              </>);
            })()}

            {/* Only under the choice it belongs to. In the header it was a
                field somebody scrolled past on the way to the lines. */}
            {receiveMode === "match" && fromReceipt && (
              <div className="field" style={{ marginTop: "1rem", maxWidth: "32rem" }}>
                <label>{tx("whichReceipt")}</label>
                <span className="fixedfield">
                  {sourceGr?.doc_no}
                  {sourceGr?.doc_date ? ` · ${String(sourceGr.doc_date).slice(0, 10)}` : ""}
                </span>
                <input type="hidden" name="goods_receipt_id" value={matchedGrId} />
                <span className="hint">{tx("cameFromHint")}</span>
              </div>
            )}

            {receiveMode === "match" && !fromReceipt && (
              <div className="field" style={{ marginTop: "1rem", maxWidth: "32rem" }}>
                <label htmlFor="goods_receipt_id">{tx("whichReceipt")}</label>
                <select id="goods_receipt_id" name="goods_receipt_id" value={matchedGrId}
                  onChange={(e) => matchGoodsReceipt(e.target.value)}
                  disabled={!partnerId} required>
                  <option value="" data-hint>{tx("chooseReceipt")}</option>
                  {openReceipts.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.doc_no} · {String(d.doc_date).slice(0, 10)} · {tx("lines", { n: d.lines.length })}
                    </option>
                  ))}
                </select>
                <span className="hint">
                  {matchedGr
                    ? tx("filledFrom")
                    : tx("fillsIn")}
                </span>
              </div>
            )}

            {/* Sent only when it is the answer. The engine reads
                goods_receipt_id first and received_now second, so a stale
                value from an abandoned choice would decide the posting. */}
            {receiveMode === "now" && (
              <input type="hidden" name="received_now" value="1" />
            )}
          </div>
        </div>
      )}


      <div className="card">
        <div className="card-head">
          <h2><Package size={18} aria-hidden="true" /> {tx("items")}</h2>
          {lines.some(inherited) && (
            <label className="billpart">
              <input
                type="checkbox"
                checked={billPart}
                onChange={(e) => billWholeReceipt(e.target.checked)}
              />
              {lines.some((l) => l.orderLineId)
                ? tx("billPartOrder")
                : tx("billPartArrived")}
            </label>
          )}
          <button type="button" className="ghost tiny" onClick={() => document.getElementById("add-items-search")?.focus()}>
            <Plus size={15} aria-hidden="true" /> {tx("addItem")}
          </button>
        </div>
        {billPart && (
          <p className="hint" style={{ padding: "0 1rem 0.5rem" }}>
            {lines.some((l) => l.orderLineId)
              ? tx("billPartHintOrder", { where: reference || tx("theOrder") })
              : tx("billPartHintArrived", { where: matchedGr?.doc_no ?? tx("theReceipt") })}
          </p>
        )}
        {/* The dangerous path is the quiet one: "received now" left ticked, and
            the bill raises a receipt of its own while the order, or the receipt
            already posted, goes on waiting. */}
        {!fromReceipt && (
          <AwaitingOrders lines={theirOrders} sales={isSales} backTo={isSales ? "/sales/new" : "/purchases/new"}
            onUse={fillFromOrder} usedOrderId={fromOrderId}
            moved={openReceipts.map((d) => ({
              id: d.id, docNo: d.doc_no,
              what: d.lines.map((l) => { const it = byId(l.itemId); return countOf(l.enteredQty ?? l.qty, it?.packs?.find((p) => p.uomId === l.uomId)?.code ?? it?.uom_code, it?.name ?? ""); }),
            }))}
            onUseMoved={(id) => (id ? matchGoodsReceipt(id) : unmatchReceipt())} usedMovedId={matchedGrId} />
        )}

        <AddItemsBar items={items} categories={categories} onAdd={addPicks}
          create={isSales ? undefined : { categories, uoms, onCreated: addItem }}
          stockToggle={isSales} units={isSales ? "line" : "buying"}
          title={isSales ? tx("addBarSales") : tx("addBarPurchase")}
          sub={tx("addBarSub")} />

        <div className="tablewrap">
          <table className="linetable vgrid">
            <thead>
              <tr>
                <th className="vc-no">{tx("colNo")}</th>
                <th>{tx("colItem")}</th>
                <th className="r">{isSales ? tx("colOnHand") : tx("colNextCost")}</th>
                {matchedGr && <th className="r">{tx("colReceived")}</th>}
                {anyOrdered && <th className="r">{tx("colOrderPrice")}</th>}
                <th className="r vc-qty">{tx("colQty")}</th>
                <th className="r vc-price">{matchedGr ? tx("colBilledPrice") : tx("colUnitPrice")}</th>
                {anyDisc && <th className="r vc-disc">{tx("colDiscount")}</th>}
                <th className="r">{tx("colAmount")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && (
                <tr><td colSpan={7 + (matchedGr ? 1 : 0) + (anyOrdered ? 1 : 0) + discCols} className="page-sub" style={{ padding: "18px 12px", textAlign: "center" }}>
                  {tx("noItems")}
                </td></tr>
              )}
              {lines.map((l, i) => {
                const item = byId(l.itemId);
                const short = isSales && item?.is_stocked && Number(l.qty) > Number(item.on_hand);
                const receivedLine = matchedGr?.lines.find((gl) => gl.itemId === l.itemId);
                // Compared in the unit the line is written in: five cartons
                // billed against five cartons received is not a mismatch,
                // and comparing five to a hundred and twenty would say so.
                const qtyMismatch = matchedGr && receivedLine
                  && Number(l.qty) !== (receivedLine.enteredQty ?? receivedLine.qty);
                // Three figures, not one: what was agreed, what arrived at,
                // and what the supplier is now asking. They usually match, and
                // the times they do not are the times somebody has to decide
                // something.
                const ordered = receivedLine?.orderPrice ?? null;
                const priceGap = ordered !== null
                  && Math.abs(Number(l.unitPrice) - ordered) > 0.0001;

                return [
                  <tr key={l.key}>
                    <td className="vc-no">{i + 1}</td>
                    <td className="vc-item">
                      {/* Chosen products are not swapped in place: a wrong one is
                          removed and added again, so units typed for it never
                          end up under another product. */}
                      {l.orderLineId || item ? (
                        <span className="vprod">
                          <span>
                            {(() => {
                              const v = asVariant(item?.variant) ?? [];
                              const name = item?.model && v.length ? item.model : item?.name ?? "—";
                              return (
                                <span className="vname-row">
                                  <span className="vname" title={item?.model && v.length ? [item.model, ...v.map((x) => x.o)].join(" · ") : name}>{name}
                                    {item?.model && v.length > 0 && <span className="vopts-in"> {v.map((x) => x.o).join(" · ")}</span>}</span>
                                  {item && (
                                    <Link href={`/items/${item.id}`} target="_blank" rel="noopener noreferrer" className="vopen"
                                      title={tx("openInTab", { code: item.code })} aria-label={tx("openItemInTab", { code: item.code })}>
                                      <ExternalLink size={13} aria-hidden="true" />
                                    </Link>
                                  )}
                                </span>
                              );
                            })()}
                            {item && <span className="vcode">{item.code}</span>}
                            {receives && item?.is_stocked && pieces(l) > 0 && (
                              <BadGoodsTag onClick={() => setBadKey(l.key)} stale={badStale.includes(l)}
                                text={l.bad ? partsText(badQty(l), packsOf(item), item.uom_code, factorOf(packsOf(item), l.uomId)) : null} />
                            )}
                          </span>
                        </span>
                      ) : (
                        <ItemPicker
                          mode={kind}
                          items={items}
                          categories={categories}
                          uoms={uoms}
                          value={l.itemId}
                          onPick={(id) => pickItem(l.key, id)}
                          onCreated={addItem}
                        />
                      )}
                      {/* This line is the goods an open order is waiting for.
                          The banner says the order exists; this says the bill
                          being typed is for the same thing. */}
                      <AlreadyAwaited
                        lines={l.orderLineId ? [] : awaited.filter((a) => a.item_id === l.itemId)}
                        sales={isSales}
                        backTo={isSales ? "/sales/new" : "/purchases/new"}
                      />
                    </td>
                    <td className="r">
                      {!item ? (
                        "—"
                      ) : isSales ? (
                        <span style={{ color: short ? "var(--bad)" : undefined }}>
                          {item.is_stocked ? fmt(Number(item.on_hand)) : tx("service")}
                        </span>
                      ) : <NextCost item={item} uomId={l.uomId} />}
                    </td>
                    {matchedGr && (
                      <td className="r" style={{ color: qtyMismatch ? "var(--warn)" : undefined }}>
                        {receivedLine ? fmt(receivedLine.enteredQty ?? receivedLine.qty) : "—"}
                      </td>
                    )}
                    {anyOrdered && (
                      <td className="r" style={{ color: priceGap ? "var(--warn)" : undefined }}>
                        {ordered === null ? "—" : fmt(ordered)}
                      </td>
                    )}
                    <td className="narrow qtycell">
                      {/* What arrived, arrived, and what was agreed was
                          agreed. A line billing a receipt takes its quantity
                          from that receipt; a line filled from an order takes
                          item, quantity and price from the order. Neither is
                          typed over here — billing less is said deliberately,
                          with "Bill part", and capped at what is left. */}
                      <Flagged note={qtyMismatch && tx("qtyMismatch", { qty: fmt(receivedLine!.enteredQty ?? receivedLine!.qty), doc: matchedGr!.doc_no })}>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        max={inherited(l) && billPart ? l.sourceQty : undefined}
                        value={l.qty}
                        onChange={(e) => setLine(l.key, { qty: e.target.value })}
                        aria-label={tx("quantity")}
                        readOnly={inherited(l) && !billPart}
                        title={l.sourceLineId && receivedLine
                          ? tx("receivedOn", { qty: fmt(receivedLine.qty), doc: matchedGr?.doc_no ?? "" })
                          : l.orderLineId
                            ? tx("stillToBill", { qty: fmt(Number(l.sourceQty ?? 0)) })
                            : undefined}
                        style={inherited(l) && !billPart
                          ? { background: "var(--line-soft)", cursor: "not-allowed" }
                          : undefined}
                      />
                      </Flagged>
                      <LineUnit item={item} uomId={l.uomId} />
                      {inherited(l) && billPart
                       && Number(l.qty) < Number(l.sourceQty) - 0.0001 && (
                        <span className="qtyleft">
                          {tx("leftToBill", { qty: fmt(Number(l.sourceQty) - Number(l.qty)) })}
                        </span>
                      )}
                    </td>
                    <td className="narrow pricecell">
                      {/* The price on an order line is the agreed one and is
                          changed at the order. On a receipt line it stays
                          open: the supplier's bill is external truth, and a
                          difference there is what variance exists for. */}
                      <Flagged note={priceGap ? tx("priceGap", { price: fmt(ordered!) })
                        : l.itemId && Number(l.qty) > 0 && !(Number(l.unitPrice) > 0) && tx("needsPrice")}>
                      <MoneyInput
                        min="0"
                        value={l.unitPrice}
                        onChange={(e) => setLine(l.key, { unitPrice: e.target.value })}
                        aria-label={tx("colUnitPrice")}
                        readOnly={!!l.orderLineId}
                        title={l.orderLineId ? tx("agreedOnOrder") : undefined}
                        style={l.orderLineId
                          ? { background: "var(--line-soft)", cursor: "not-allowed" }
                          : undefined}
                      />
                      </Flagged>
                      <PerUnit item={item} uomId={l.uomId} />
                    </td>
                    {anyDisc && (
                      <td className="r vc-disc" data-label={tx("colDiscount")}>
                        {discOf(l) > 0 ? (
                          <button type="button" className="vdisc" onClick={() => setEditKey(l.key)} title={tx("changeDiscount")}>
                            <span>{l.discountKind === "amount"
                              ? `${Math.round((discOf(l) / ((Number(l.qty) || 0) * (Number(l.unitPrice) || 0) || 1)) * 1000) / 10}%`
                              : `${Number(l.discount) || 0}%`}</span>
                            <small>&minus;{fmt(discOf(l))}</small>
                          </button>
                        ) : <span className="subline">&ndash;</span>}
                      </td>
                    )}
                    <td className="r">
                      {fmt(amount(l))}
                      {!isSales && (pricedOf(l)?.gross ?? 0) !== amount(l) && (
                        <span className="subline" style={{ display: "block" }}>{tx("ofGross", { gross: fmt(pricedOf(l)!.gross) })}</span>
                      )}
                    </td>
                    <td className="tight vc-act">
                      <div className="line-acts">
                        {!isSales && (
                          <button type="button" className="vicon line-edit" aria-label={tx("editLineN", { n: i + 1 })} title={tx("editLine")}
                            onClick={() => setEditKey(l.key)}><Pencil size={15} /></button>
                        )}
                        <LineRemove onClick={() => removeLine(l.key)} />
                      </div>
                    </td>
                  </tr>,
                  // Free units from the supplier, as the sales voucher gives them: on top of those billed.
                  freeOf(l) > 0 && item ? (
                    <tr key={`free-${l.key}`} className="vline-free">
                      <td className="vc-no" />
                      <td colSpan={2 + (matchedGr ? 1 : 0) + (anyOrdered ? 1 : 0)}>
                        <span className="vfree">
                          <span className="vfree-elbow" aria-hidden="true" />
                          <span className="vfree-chip">{tx("freeItem")}</span>
                          <span>
                            <span className="vname">{item.name}</span>
                            <span className="vcode">{tx("freeFromSupplier", { code: item.code })}</span>
                          </span>
                        </span>
                      </td>
                      <td className="r">{fmt(freeOf(l))}</td>
                      <td className="r">0</td>
                      {anyDisc && <td className="r"><span className="subline">&ndash;</span></td>}
                      <td className="r">0</td>
                      <td />
                    </tr>
                  ) : null,
                  // Phones arriving on the bill are named under their line, the
                  // way the sales invoice names the ones it sells.
                  unitLines.includes(l) && byId(l.itemId)?.identity === "OPTIONAL" ? (
                    <tr key={`opt-${l.key}`} className="vline-sub">
                      <td className="vc-no" />
                      <td colSpan={6 + (matchedGr ? 1 : 0) + (anyOrdered ? 1 : 0) + discCols}>
                        <TrackMode code={byId(l.itemId)!.code} on={!!l.withSerials} note={false}
                          onChange={(v) => setLine(l.key, { withSerials: v })} />
                      </td>
                    </tr>
                  ) : null,
                  named(l) ? (
                    <UnitsRow key={`units-${l.key}`} colSpan={7 + (matchedGr ? 1 : 0) + (anyOrdered ? 1 : 0) + discCols}
                      title={byId(l.itemId)?.name ?? ""} qty={arriving(l)} rows={l.serials ?? []}
                      onChange={(rows) => setLine(l.key, { serials: rows })} mode={modeOf(l)} onFile={onFile} />
                  ) : null,
                ];
              })}
              {/* Goods arriving on the bill itself still have to say which
                  lot they are — the engine refuses a tracked item without
                  one, and before this the Receive-now path had nowhere to
                  say it, so those items could not be bought this way at all. */}
              {receiveMode === "now"
                && lines.filter((l) => byId(l.itemId)?.tracks_batch).map((l) => {
                const item = byId(l.itemId)!;
                return (
                  <tr key={`batch-${l.key}`} className="batchrow">
                    <td colSpan={10}>
                      <span className="batchrow-label">{tx("whichLot", { code: item.code })}</span>
                      <input
                        type="text"
                        value={l.batchNo ?? ""}
                        onChange={(e) => setLine(l.key, { batchNo: e.target.value })}
                        placeholder={tx("batchNo")}
                        aria-label={tx("batchFor", { code: item.code })}
                      />
                      {item.tracks_expiry && (
                        <input
                          type="date"
                          value={l.expiryDate ?? ""}
                          onChange={(e) => setLine(l.key, { expiryDate: e.target.value })}
                          aria-label={tx("expiryFor", { code: item.code })}
                        />
                      )}
                      {/* Said, not refused. Goods do arrive already
                          expired — a supplier ships short-dated stock and it
                          has to be recorded before it can be returned — so
                          the form notices out loud and lets the posting
                          through. Compared against the document date rather
                          than today, or every back-dated receipt would trip
                          it. */}
                      {l.expiryDate && docDate && l.expiryDate <= docDate ? (
                        <span className="hint" style={{ color: "var(--warn)" }}>
                          {tx("expiredOnBill")}
                        </span>
                      ) : (
                        <span className="hint">
                          {item.tracks_expiry
                            ? tx("expiryRequired")
                            : tx("recall")}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {(() => {
          const l = lines.find((x) => x.key === badKey), item = l && byId(l.itemId);
          return l && item && receives ? (
            <BadGoods billed name={item.name} arrived={pieces(l)} unit={factorOf(packsOf(item), l.uomId)} packs={packsOf(item)} base={item.uom_code}
              serials={named(l) ? billedSerials(l) : null} value={l.bad}
              onSave={(bad) => setLine(l.key, { bad: bad ?? undefined })} onTakenBack={(bad) => takenBack(l, bad)} onClose={() => setBadKey(null)} />
          ) : null;
        })()}
        {(() => {
          const l = lines.find((x) => x.key === editKey);
          if (!l || isSales) return null;
          const n = lines.indexOf(l) + 1;
          const item = byId(l.itemId);
          const disc = l.hasDiscount ?? (Number(l.discount) || 0) > 0;
          const freeOn = !!l.hasFree;
          const pct = (l.discountKind ?? "pct") === "pct";
          const packs = packsOf(item);
          // Every unit of the product at once, each its own line. Another document's line, or a phone, keeps its one unit.
          const unitCode = packs.find((p) => p.uomId === l.uomId)?.code ?? item?.uom_code ?? "";
          const plain = (x: Line) => !x.sourceLineId && !x.orderLineId;
          const own = packs.length > 0 && !item?.tracks_serial && !named(l) && plain(l) ? linesOfItem(lines, l.itemId, plain) : [];
          const inUse = own.filter((x) => Number(x.qty) > 0);
          const setUnits = (uomId: string, qty: string, done: boolean) => {
            const next = withUnitQty(lines, own, uomId, qty, done);
            if (!next) { addPicks([{ itemId: l.itemId, qty: Number(qty), uomId: uomId || (item?.base_uom_id ?? null) }]); setLines((ls) => together(ls, l.itemId, plain)); return; }
            setLines(next);
            if (!next.some((x) => x.key === l.key)) setEditKey(own.find((x) => x !== l && Number(x.qty) > 0)?.key ?? null);
          };
          const close = () => {
            setEditKey(null);
            if (inUse.length > 0 && inUse.length < own.length) setLines(lines.filter((x) => !own.includes(x) || Number(x.qty) > 0));
          };
          return (
            <div className="le-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
              <div className="le" role="dialog" aria-modal="true" aria-labelledby="le-title"
                onKeyDown={(e) => {
                  if (e.key === "Escape") close();
                  // Inside the bill's form: Enter here must not post it.
                  if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") { e.preventDefault(); close(); }
                }}>
                <header className="le-head">
                  <div>
                    <span className="le-eyebrow">{tx("lineN", { n })}</span>
                    <h2 id="le-title">{item?.name ?? tx("colItem")}</h2>
                    {item?.code && <span className="vcode">{item.code}</span>}
                  </div>
                  <button type="button" className="le-x" aria-label={tx("close")} onClick={close}><X size={18} /></button>
                </header>

                <div className="le-body">
                  <div className="le-grid">
                    {own.length > 0 ? <div className="le-field le-units">{tx("qtyAndPrice")}{foreign ? ` (${currency})` : ""}
                      <UnitSteppers base={{ code: item!.uom_code }} packs={packs} label={item!.name} qty={(u) => unitQty(own, u)} onSet={setUnits}
                        beside={(u, code) => {
                          const x = own.find((y) => (y.uomId || "") === u);
                          return x ? <><MoneyInput min="0" value={x.unitPrice} aria-label={`${tx("colUnitPrice")}, ${code}`}
                              onChange={(e) => setLine(x.key, { unitPrice: e.target.value })} /><span className="ust-amt">{fmt((Number(x.qty) || 0) * (Number(x.unitPrice) || 0))}</span></>
                            : <><span className="ust-off">{fmt(priceInUnit(packs, l.uomId, u || null, Number(l.unitPrice) || 0))}</span><span className="ust-amt" /></>;
                        }} />
                    </div> : <>
                    <label className="le-field">{tx("quantity")}
                      <input type="number" min="0" step="any" value={l.qty} readOnly={!!l.sourceLineId && !billPart}
                        onChange={(e) => setLine(l.key, { qty: e.target.value })} />
                    </label>
                    <label className="le-field">{tx("colUnitPrice")}{foreign ? ` (${currency})` : ""}
                      <MoneyInput min="0" value={l.unitPrice} readOnly={!!l.orderLineId}
                        onChange={(e) => setLine(l.key, { unitPrice: e.target.value })} />
                    </label>
                    {item && (item.packs ?? []).length > 0 && (() => {
                      const packs: Pack[] = (item.packs ?? []).map((p) => ({ uomId: p.uomId, code: p.code, factor: Number(p.factor),
                        price: p.price == null ? null : Number(p.price) }));
                      return (
                        <div className="le-field">{tx("unit")}
                          <UnitToggle
                            base={{ uomId: item.base_uom_id ?? "", code: item.uom_code }}
                            packs={packs}
                            value={l.uomId ?? ""}
                            onChange={(id) => setLine(l.key, {
                              uomId: id ?? undefined,
                              unitPrice: String(priceInUnit(packs, l.uomId, id, Number(l.unitPrice) || 0,
                                                            isSales ? Number(item.sale_price) || null : null)),
                            })}
                            disabled={!!(l.sourceLineId || l.orderLineId)}
                            label={tx("unitFor", { code: item.code })}
                            qty={Number(l.qty) || 0}
                          />
                        </div>
                      );
                    })()}
                    </>}
                    {(item?.packs ?? []).length > 0 && (
                      <div className="le-field le-units">{tx("unitsOfItem")}
                        <PackLadder base={item!.uom_code} packs={packsOf(item).map((p) => ({ code: p.code, factor: p.factor }))} />
                      </div>
                    )}
                  </div>

                  {inUse.length > 1 && (
                    <div className="ust-for">{tx("discountFor")}
                      <div className="segmented" role="radiogroup" aria-label={tx("discountFor")}>
                        {inUse.map((x) => <button key={x.key} type="button" role="radio" aria-checked={x === l} className={`seg${x === l ? " on" : ""}`} onClick={() => setEditKey(x.key)}>
                          {packs.find((p) => p.uomId === x.uomId)?.code ?? item!.uom_code}</button>)}
                      </div>
                    </div>
                  )}
                  <section className="le-sec">
                    <label className="le-check">
                      <input type="checkbox" checked={disc}
                        onChange={(e) => setLine(l.key, e.target.checked
                          ? { hasDiscount: true, discountKind: l.discountKind ?? "pct" }
                          : { hasDiscount: false, discount: "" })} />
                      <span><strong>{tx("hasDiscount")}</strong><small>{tx("hasDiscountHint")}</small></span>
                    </label>
                    {disc && (
                      <div className="le-sub">
                        <div className="segmented" role="radiogroup" aria-label={tx("discountBy")}>
                          <button type="button" role="radio" aria-checked={pct} className={`seg${pct ? " on" : ""}`}
                            onClick={() => setLine(l.key, { discountKind: "pct" })}>{tx("percentage")}</button>
                          <button type="button" role="radio" aria-checked={!pct} className={`seg${!pct ? " on" : ""}`}
                            onClick={() => setLine(l.key, { discountKind: "amount" })}>{tx("amountCur", { cur: foreign ? currency : base })}</button>
                        </div>
                        <label className="le-field le-affix">{pct ? tx("percentOff") : tx("amountOff")}
                          <span className="le-input">
                            <MoneyInput min="0" max={pct ? 100 : undefined} value={l.discount ?? ""} placeholder="0" autoFocus
                              onChange={(e) => setLine(l.key, { discount: e.target.value })} />
                            <span className="le-unit">{pct ? "%" : foreign ? currency : base}</span>
                          </span>
                        </label>
                        {discOf(l) > 0 && <p className="le-note">&minus;{fmt(discOf(l))} · {tx("lineComesTo", { amount: fmt(amount(l)) })}</p>}
                      </div>
                    )}
                  </section>

                  {supplierFocId && !l.sourceLineId && (
                    <section className="le-sec">
                      <label className="le-check">
                        <input type="checkbox" checked={freeOn}
                          onChange={(e) => setLine(l.key, e.target.checked ? { hasFree: true } : { hasFree: false, focQty: "" })} />
                        <span><strong>{tx("freeUnits")}</strong><small>{tx("freeUnitsHint")}</small></span>
                      </label>
                      {freeOn && (
                        <div className="le-sub">
                          <label className="le-field le-narrow">{tx("freeQty")}
                            <input type="number" min="0" step="any" value={l.focQty ?? ""} placeholder="0" autoFocus
                              onChange={(e) => setLine(l.key, { focQty: e.target.value })} />
                          </label>
                          {freeOf(l) > 0 && amount(l) > 0 && (
                            <p className="le-note">{tx("freeEach", { units: fmt(arriving(l)), amount: fmt(amount(l)), each: fmt(Math.round((amount(l) / arriving(l)) * 100) / 100) })}</p>
                          )}
                          {freeOf(l) > 0 && (Number(l.discount) || 0) > 0 && (
                            <BothNote paid={`${fmt(Number(l.qty) || 0)} ${unitCode}`} off={pct ? `${l.discount}%` : fmt(Number(l.discount) || 0)} free={`${fmt(freeOf(l))} ${unitCode}`}
                              onNoDiscount={() => setLine(l.key, { hasDiscount: false, discount: "" })} onNoFree={() => setLine(l.key, { hasFree: false, focQty: "" })} />
                          )}
                          {freeOf(l) > 0 && named(l) && (
                            <p className="le-note">{modeOf(l) === "IMEI"
                              ? tx("freeImeis", { n: fmt(arriving(l)), billed: fmt(Number(l.qty) || 0), free: fmt(freeOf(l)) })
                              : tx("freeSerials", { n: fmt(arriving(l)), billed: fmt(Number(l.qty) || 0), free: fmt(freeOf(l)) })}</p>
                          )}
                        </div>
                      )}
                    </section>
                  )}
                </div>

                <footer className="le-foot">
                  <button type="button" className="btn ghost danger" onClick={() => { removeLine(l.key); close(); }}>{tx("removeLine")}</button>
                  <button type="button" className="btn" onClick={close}>{tx("done")}</button>
                </footer>
              </div>
            </div>
          );
        })()}

      </div>

      {/* Arriving with this bill posts a goods receipt, so the courier who
          brought the goods is asked about here, as the receipt would ask. */}
      {carriage && !isSales && receiveMode === "now" && (
        <CarriageSection couriers={partners as never} base={base} paidFrom={paidFrom}
          goods={lines.filter((l) => l.itemId && arriving(l) > 0).map((l) => ({ itemId: l.itemId, qty: arriving(l) * factorOf(packsOf(byId(l.itemId)), l.uomId),
            base: byId(l.itemId)?.uom_code, packs: packsOf(byId(l.itemId)) }))}
          onBlocked={setCarriageBlock} />
      )}

      {shortages.length > 0 && (
        <div className="alert">
          {tx("shortStock", { codes: shortages.map((l) => byId(l.itemId)?.code).join(", ") })}
        </div>
      )}


      {/* The bill disagrees with the order. Not blocked: the supplier's
          invoice is what will be paid, and a price that moved between
          ordering and delivery is an ordinary fact. What matters is that
          somebody decides which of the two is now true, rather than posting
          past it — so both are named, and the way to make the order agree is
          offered rather than described. */}
      {priceGaps.length > 0 && (
        <DocNote>
          {tx.rich("priceGapNote", {
            order: orderBehind?.orderNo ?? tx("theOrder"),
            codes: priceGaps.map((l) => byId(l.itemId)?.code
              ?? matchedGr?.lines.find((gl) => gl.itemId === l.itemId)?.itemCode).join(", "),
            fix: (c) => orderBehind?.orderId
              ? <Link href={backHere(orderBehind.orderId)}>{c}</Link>
              : <>{c}</>,
          })}
        </DocNote>
      )}

      {/* Paid now and the rest of the paperwork, side by side. Stacked they
          were three blocks down the page — a card, a lone reference field,
          then a note — and the submit button fell below the fold on a laptop
          for a form whose last two fields are optional. The sales voucher
          already pairs its footer cards this way; this is the same grid,
          which collapses to one column under 320px per card. */}
      <div className="grid2">
      {!isSales && (
        <div className="card paycard" style={{ marginTop: "0.5rem" }}>
          <div className="card-head">
            <h2>{tx("payment")}</h2>
          </div>
          <div className="card-body">
            <div className="segmented paycard-mode" role="radiogroup" aria-label={tx("howPaid")}>
              {([["credit", tx("onCredit")], ["full", tx("paidFull")], ["part", tx("partPaid")]] as const).map(([k, label]) => (
                <button key={k} type="button" role="radio" aria-checked={payMode === k}
                  className={`seg${payMode === k ? " on" : ""}`} onClick={() => setPayMode(k)}>{label}</button>
              ))}
            </div>
            {payMode === "credit" ? (
              /* On credit: nothing to fill in; the bill is owed to the supplier. */
              <div className="paycard-note">
                <p>{dueDate ? tx.rich("owedDue", { date: dueDate, b: (c) => <strong>{c}</strong> }) : tx("owed")}</p>
              </div>
            ) : (
            <div className="row">
              <div className="field">
                <label htmlFor="cash_out">{payMode === "full" ? tx("paidFull") : tx("amountPaidNow")}</label>
                <MoneyInput id="cash_out" name="cash_out" min="0"
                  value={cashOut} onChange={(e) => setCashOut(e.target.value)}
                  readOnly={payMode === "full"} className={payMode === "full" ? "readonly" : undefined}
                  placeholder="0" />
                <span className="hint">{payMode === "full" ? tx("fullHint") : tx("restOwed")}</span>
              </div>

              {paysByChannel ? (
                <ChannelPicker key={locationId} channels={channels?.[locationId] ?? []} direction="out"
                  label={tx("paidBy")} disabled={!Number(cashOut)} />
              ) : (
              <div className="field">
                <label htmlFor="cash_account_id">{tx("paidFrom")}</label>
                <select id="cash_account_id" name="cash_account_id" value={cashAccountId}
                  onChange={(e) => setCashAccountId(e.target.value)}
                  disabled={!Number(cashOut)}>
                  <option value="" data-hint>{tx("choose")}</option>
                  {(cashAccounts ?? []).map((a) => (
                    <option key={a.id} value={a.id}>{a.code} · {a.name}</option>
                  ))}
                </select>
              </div>
              )}
            </div>
            )}
            <div className="paycard-balance">
              <span>{total - (Number(cashOut) || 0) > 0.005 ? tx("owedSupplier") : tx("nothingOwed")}</span>
              <strong className={total - (Number(cashOut) || 0) > 0.005 ? "owed" : "clear"}>{fmt(Math.max(0, total - (Number(cashOut) || 0)))}</strong>
            </div>
            {advAvail > 0 && <p className="adv-onaccount"><Wallet size={14} aria-hidden="true" /> {tx.rich("advHolds", { name: supplierName, amount: fmt(advAvail), b: (c) => <strong>{c}</strong> })}</p>}
            {cashOverpaid && (
              <div className="alert" style={{ marginTop: "0.5rem" }}>
                {tx("overpaid", { total: fmt(total), cur: foreign ? currency : base })}
              </div>
            )}
          </div>
        </div>
      )}

        {/* The figures, as the sales invoice shows them: labels in a column
            of their own, the total last and largest. */}
        <div className="card" style={{ marginTop: "0.5rem" }}>
          <div className="card-head"><h2>{tx("invoiceSummary")}</h2>
            <span className="page-sub">{foreign ? currency : base}</span>
          </div>
          <div className="card-body">
            <dl className="summary">
              {!isSales && (
                <>
                  {/* Gross, what comes off, what is owed. Under NET (0204) the
                      stock takes what is owed; under GROSS it keeps the gross
                      and the discount is credited to Purchase Discounts. */}
                  <dt>{tx("gross")}</dt><dd>{fmt(priced.gross)}</dd>
                  {lineDiscounts > 0 && <><dt>{tx("lineDiscounts")}</dt><dd>−{fmt(lineDiscounts)}</dd></>}
                  <dt>
                    <label htmlFor="bill_discount">{tx("billDiscount")}</label>
                    <span className="disc-entry">
                      <MoneyInput id="bill_discount" min="0" value={billDiscount} placeholder="0"
                        onChange={(e) => setBillDiscount(e.target.value)} />
                      <select value={billKind} aria-label={tx("billDiscountAs")} onChange={(e) => setBillKind(e.target.value as "pct" | "amount")}>
                        <option value="pct">%</option>
                        <option value="amount">{foreign ? currency : base}</option>
                      </select>
                    </span>
                    <input type="hidden" name="bill_discount" value={billDiscount} />
                    <input type="hidden" name="bill_discount_kind" value={billKind} />
                  </dt>
                  <dd>{billDiscounts > 0 ? `−${fmt(billDiscounts)}` : "0"}</dd>
                </>
              )}
              <dt>{tx("subtotal", { n: lines.filter((l) => l.itemId).length })}</dt>
              <dd>{fmt(goodsNet)}</dd>
              {taxable.length > 0 && (
                <>
                  <dt>
                    <label htmlFor="ct">{tx("commercialTax")}</label>
                    <select id="ct" value={taxCodeId} aria-label={tx("commercialTax")}
                            onChange={(e) => setTaxCodeId(e.target.value)}>
                      {zeroRated && <option value={zeroRated.id}>{tx("none")}</option>}
                      {taxable.map((t) => (
                        <option key={t.id} value={t.id}>{t.code} · {t.rate}%</option>
                      ))}
                    </select>
                  </dt>
                  <dd>{fmt(taxOnGoods)}</dd>
                </>
              )}
              {taxRate > 0 && (
                <>
                  <dt>
                    <label className="check" title={tx("pricesIncludeTaxTitle")}>
                      <input type="checkbox" name="price_includes_tax" checked={inclusive}
                             onChange={(e) => setInclusive(e.target.checked)} />
                      {tx("pricesIncludeTax")}
                    </label>
                  </dt>
                  <dd />
                </>
              )}
              <dt className="grand">{tx("invoiceTotal")}</dt>
              <dd className="grand">
                {fmt(total)}
                {foreign && Number(rate) > 0 && (
                  <span className="subline" style={{ display: "block", fontWeight: 400 }}>
                    ≈ {fmt(total * Number(rate))} {base}
                  </span>
                )}
              </dd>
            </dl>
          </div>
        </div>
      </div>

      <AdvanceDialog
        open={askAdvance}
        title={<>{tx("advTitle", { name: supplierName, amount: fmt(advAvail) })}</>}
        rows={[
          { label: tx("advLeaves"), amount: owedLeft },
          { label: tx("advWith", { name: supplierName }), amount: advAvail },
          { label: tx("advUseNow"), amount: advUse, strong: true },
          { label: tx("advStillOwed"), amount: Math.max(0, owedLeft - advUse) },
        ]}
        note={<>{advAvail - advUse > 0.005
          ? tx("advNoteRest", { used: fmt(advUse), rest: fmt(advAvail - advUse), name: supplierName })
          : tx("advNote", { used: fmt(advUse) })}</>}
        primary={tx("useAdvPost")}
        onPrimary={() => postWith("1")}
        secondary={tx("postWithout")}
        onSecondary={() => postWith("0")}
        onCancel={() => setAskAdvance(false)}
      />

      <div className="actions form-commit">
        {blockedWhy && <span className="page-sub" role="status" style={{ color: total === 0 ? undefined : "var(--bad)", flexBasis: "100%" }}>{blockedWhy}</span>}
        <button type={advUse > 0 && !advAnswer ? "button" : "submit"} onClick={advUse > 0 && !advAnswer ? () => setAskAdvance(true) : undefined}
          disabled={pending || !!blockedWhy}>
          {pending ? tx("posting") : isSales ? tx("postSales") : tx("postPurchase")}
        </button>
        {saveDraft && (
          <button type="submit" formAction={draftFormAction} className="btn ghost"
                  formNoValidate disabled={savingDraft || pending}>
            {savingDraft ? tx("saving") : draftId ? tx("updateDraft") : tx("saveAsDraft")}
          </button>
        )}
        {saveDraft && draftId && <DraftDelete draftId={draftId} />}
        {savedAt && (
          <span className="page-sub" style={{ color: "var(--ok)" }}>
            {tx("draftSavedAt", { time: savedAt })}
          </span>
        )}
        <span className="page-sub">
          {tx("postingNote")}
        </span>
      </div>
    </form>
  );
}
