"use client";
import { DraftDelete } from "@/components/draft-delete";
import { WarehouseSelect } from "@/components/warehouse-select";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AdvanceDialog } from "./advance-dialog";
import { atCostPricesAction, type ActionResult, type PickerItem } from "@/lib/actions";
import type { Channel } from "@/lib/payment-channels";
import { ReservedDialog, type Shortfall } from "./reserved-dialog";
import { GiftDialog } from "./gift-dialog";
import { BothNote } from "./both-note";
import { GIVE_START, type GiveStart } from "@/lib/give-out-why";
import { useRouter } from "next/navigation";
import { availableAt, takesReserved, type ReservedRow } from "@/lib/available";
import { StockSourceDialog, poolsFor, type OwnershipSplit } from "./stock-source";
import { priceLines, type VolumeBand } from "@/lib/discount";
import { applyOffers, type Offer } from "@/lib/offers";
import { ItemPicker } from "./item-picker";
import { AddItemsBar, type Pick } from "./add-items-bar";
import { linesOfItem, together, unitQty, withUnitQty } from "@/lib/unit-lines";
import { UnitSteppers, UnitToggle, LineUnit, PerUnit, priceInUnit, startLine, type Pack } from "./unit-toggle";
import { chainPrice, levelAt, levelsAt, priceChain, type PriceLevel } from "@/lib/price-levels";
import { PackLadder } from "./pack-sizes";
import { PartnerPicker } from "./partner-picker";
import Link from "next/link";
import { AwaitingOrders, AlreadyAwaited, countOf } from "./awaiting-orders";
import { useBackHere } from "./back-here";
import { PackageCheck, Truck, Clock, ShoppingBag, Check, Copy, ChevronRight, Package, Plus, CalendarClock, CalendarDays, Hash, StickyNote, User, UserCheck, Wallet, Warehouse, Pencil, X, ExternalLink } from "lucide-react";
import { asVariant } from "./variant-tags";
import type { AwaitingLine } from "@/lib/queries";
import { SerialEntry, type ScannedSerial } from "./serial-entry";
import { BatchLine, batchPlan } from "./batch-picker";
import { BasketLine } from "./basket-inside";
import { batchesHere, takePicks, type PickLayer } from "@/lib/batch-pick";
import { useTranslations } from "next-intl";
import { posSearchAction, posUnitsAction } from "@/lib/pos-actions";
import { DocHeading } from "./doc-heading";
import { LineRemove } from "./line-remove";
import { useNotice } from "@/components/toast";
import { MoneyInput } from "./money-input";

type Item = PickerItem;
type Node = { id: string; code: string; segment: string; name: string; parent_id: string | null };
type Uom = { id: string; code: string; name: string };
type Customer = {
  id: string; code: string; name: string;
  payment_terms_days: number; price_level_id: string | null;
  /** A member's tier (0271): offers for members and the tier discount. */
  tier_name?: string | null; tier_rank?: number | null; tier_pct?: number | null;
  member_card_id?: string | null;
  /** Charged what the goods cost (0295): the prices come from the server and cannot be typed. */
  at_cost?: boolean;
};
type ItemPrice = { item_id: string; price_level_id: string; uom_id?: string | null; price: string };
/** branch_id: the branch the warehouse is in, whose prices the invoice charges (0306). */
type Location = { id: string; code: string; name: string; branch_id?: string | null; branch_name?: string | null };
type StockRow = { item_id: string; location_id: string; qty_on_hand: string };
type Salesman = { id: string; code: string; name: string; name_my: string | null; commission_pct: string };
type CashAccount = { id: string; code: string; name: string };
/** An offer in force (0271), as lib/offers.ts reads it, with names to show. */
type Promotion = Offer & { item_code: string | null; group_name: string | null };
type FocReason = { id: string; code: string; name: string };
type OpenInvoice = {
  document_id: string; doc_no: string; partner_id: string;
  posting_date: string; due_date: string | null;
  gross_total: string; outstanding: string; aging_bucket: string;
};
type MatchLine = {
  /** The delivery line itself, so an invoice can say which line it bills. */
  lineId: string;
  itemId: string; itemCode: string; itemName: string; qty: number;
  /** The unit qty and orderPrice are in; null is the item's own. */
  uomId?: string | null;
  /** What the sales order agreed, where the delivery came out of one. */
  orderPrice?: number | null;
  /** Set where the delivery gave these goods away. Billed at nothing, and
   *  the reason travels to the invoice so the giveaway is still accounted
   *  to the expense it belongs to rather than to cost of sales. */
  focReasonId?: string | null;
  orderId?: string | null;
  orderNo?: string | null;
  /** The phones on this delivery line not yet billed, by IMEI. */
  serials?: string[];
};
type OpenDelivery = {
  id: string; doc_no: string; doc_date: string; partner_id: string; location_id: string;
  /** The sales order this delivery was raised from, when it came from one. */
  source_no?: string | null;
  /** What it already counts for against the customer's credit limit. */
  exposed?: number;
  lines: MatchLine[];
};

type Line = {
  key: number; itemId: string; qty: string; unitPrice: string; discountPct: string;
  /** Whether the figure beside it is a rate or money. The two are the same
   *  decision — a tenth off, or twenty thousand off — and the ledger cannot
   *  tell them apart, but the person typing can only have one in mind. */
  discountMode?: "PCT" | "AMT";
  /** The money discount, when that is the mode. */
  discountAmt?: string;
  /** The line dialog's ticks, once touched; untouched, they follow the figures. */
  hasDiscount?: boolean;
  hasFree?: boolean;
  /** The whole line is given away: its quantity goes out at price 0, for the reason in focReasonId. */
  allFree?: boolean;
  /** Which unit the quantity and the price are in. Empty means the item's
   *  own unit, which is every line for an item with no packs. */
  uomId?: string;
  /**
   * The delivery line this one bills, when the invoice was raised from a
   * delivery. Recorded so the quantity can be held to what actually went out
   * — and so the engine can refuse an invoice for more than that.
   */
  sourceLineId?: string;
  /** What that delivery line still has unbilled — the ceiling on this line. */
  sourceQty?: string;
  /**
   * The order line this one bills, when the voucher was filled from an open
   * sales order. Separate from sourceLineId, which means "prefilled from a
   * delivery" and holds the quantity to what went out.
   */
  orderLineId?: string;
  /** The order's agreed price, when there is an order behind this line. */
  agreedPrice?: number | null;
  orderId?: string | null;
  orderNo?: string | null;
  /** Given away on this line, on top of anything a promotion earns. */
  focQty: string;
  /** The exact phones on this line, for an item tracked by IMEI or serial. */
  serials?: ScannedSerial[];
  /** Billing a delivery: the phones it delivered and nobody has billed, to
   *  choose from. The invoice names the ones it bills, so each is costed at
   *  what that phone cost. */
  deliveredSerials?: string[];
  /** Why they are free — promotion, sample, office use, damaged. Blank
   *  defaults to the promotional reason. */
  focReasonId: string;
  /** "OWNED" or a consignor's id. Only reaches the ledger when the goods
   *  actually leave — on a Take Now invoice, which creates the delivery. */
  source: string;
  /** The batches somebody chose, in the order chosen (lib/batch-pick.ts keys). Unset, the earliest expiry goes first. */
  batches?: string[];
};

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const day = (d: string | null) =>
  d ? new Date(d).toLocaleDateString("en-GB", { timeZone: "UTC", day: "2-digit", month: "short" }) : "—";

function addDays(iso: string, days: number) {
  const d = new Date(iso);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

/** One payment taken with the invoice. `amount` null follows what the other rows leave to pay. */
type TenderRow = { key: number; channelId: string; accountId: string; reference: string; amount: string | null };
const FIRST_TENDER: TenderRow = { key: 1, channelId: "", accountId: "", reference: "", amount: null };

export function SalesVoucher({
  action, saveDraft, draft, customers, items: initialItems, locations, salesmen, couriers = [], drivers = [], cashAccounts, channels, promotions,
  volumeDiscounts,
  currencyScale = 4,
  currency = "",
  focReasons, openInvoices, nextInvoiceNo, today, categories, uoms,
  itemPrices, priceLevels, stockByLocation, reserved = [], deliveries, initialDeliveryId,
  taxCodes = [],
  customerCredit = [],
  advances = {},
  ownership = [],
  pickLayers = [],
  consignmentFirst = "CONSIGNOR",
  awaiting = [],
  heading,
  retail = false,
  fulfilment = true,
  canGiveFree = false,
  initialOrderId = null,
  initialCustomerId = null,
  initialItemId = null,
  baskets = [],
}: {
  /** Opened from a product ("Sell on an invoice"): it is on the first line. */
  initialItemId?: string | null;
  /** Which items are gift baskets: their line can show what is inside and bundle more. */
  baskets?: string[];
  /** Opened from a customer's page ("New sale"): that customer is chosen. */
  initialCustomerId?: string | null;
  /** Opened from a sales order ("Create invoice"): its customer and lines fill in. */
  initialOrderId?: string | null;
  /** Counter retail: the invoice hands the goods over, so there is no
   *  delivery choice to make (docs/06-phone-retail.md, D-P1). */
  retail?: boolean;
  /** Offer the fulfilment choices: off is counter only (lib/features.ts). */
  fulfilment?: boolean;
  /** May open Inventory > Give free, where an invoice with nothing sold is sent. */
  canGiveFree?: boolean;
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  /** Keeps the voucher without posting it. Absent where drafts do not apply. */
  saveDraft?: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  /** A draft being resumed: its row id, and the editor state it was saved with. */
  draft?: { id: string; state: string } | null;
  customers: Customer[];
  items: Item[];
  categories: Node[];
  uoms: Uom[];
  locations: Location[];
  stockByLocation: StockRow[];
  /** Held for open orders and invoices waiting to go out: not for sale to anyone else. */
  reserved?: ReservedRow[];
  salesmen: Salesman[];
  /** Courier companies and the shop's own drivers who can carry a dispatch (0232, 0233). */
  couriers?: { id: string; name: string }[];
  drivers?: { id: string; name: string }[];
  cashAccounts: CashAccount[];
  /** Payment channels by location (0141); replaces the account picker when set up. */
  channels?: Record<string, Channel[]>;
  promotions: Promotion[];
  /** Decimal places this company's money has — 0 for the kyat. */
  currencyScale?: number;
  /** The company's own currency, so a money discount can say which. */
  currency?: string;
  /** Quantity and invoice-total discount bands, for previewing what the
   *  engine will apply. */
  volumeDiscounts?: VolumeBand[];
  focReasons: FocReason[];
  /** What each customer with a limit may owe, and what they already do. */
  /** Kyat each customer has paid in advance and not yet used (2026-11-25): offered on posting. */
  advances?: Record<string, number>;
  customerCredit?: {
    partner_id: string; credit_limit: string | number;
    outstanding: string | number; unbilled_deliveries: string | number;
    exposure: string | number; available: string | number;
  }[];
  /** Commercial tax codes this company can charge, zero-rate first. */
  taxCodes?: {
    id: string; code: string; name: string;
    /** Every rate this code has carried, oldest first. */
    rates: { rate: string | number; validFrom: string }[];
  }[];
  itemPrices: ItemPrice[];
  priceLevels: PriceLevel[];
  openInvoices: OpenInvoice[];
  nextInvoiceNo: string | null;
  today: string;
  /** Deliveries with no invoice against them yet, so a standalone delivery can be billed after the fact. */
  deliveries?: OpenDelivery[];
  /** Arrived via "Create sales invoice" on a specific delivery's own page — match it immediately. */
  initialDeliveryId?: string;
  /** Orders to this customer with goods still owed. See getOpenOrdersAwaitingGoods. */
  awaiting?: AwaitingLine[];
  /** The page heading, drawn by the form so the price level can sit in it. */
  heading?: { back: { href: string; label: string }; trail: { label: string; href: string }[];
    title: string; status?: string; help?: React.ReactNode };
  /** Consigned stock on hand, per item, warehouse and consignor. Owned and
   *  consigned goods share a shelf and nothing about the shelf says which
   *  is which, so the line has to be told. */
  /** Open layers of items that keep batches, in the order the engine draws them. */
  pickLayers?: PickLayer[];
  ownership?: {
    item_id: string; location_id: string; consignor_id: string;
    consignor_code: string; consignor_name: string; qty: string;
  }[];
  /** Whose units a new line takes first when both are here (0262). */
  consignmentFirst?: "CONSIGNOR" | "OWN";
}) {
  const backHere = useBackHere();
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    action as never, null
  );
  useNotice(state);

  /** See the hidden field below. */
  const [attemptKey] = useState(() => crypto.randomUUID());

  /**
   * A resumed draft, as the editor last held it.
   *
   * The `lines` field this form posts is a derived payload — free goods are
   * split onto their own rows, editor-only fields are dropped — so restoring
   * from it would hand back something subtly different from what was typed.
   * The draft keeps the editor's own state instead, and this reads it back.
   * A payload that will not parse is ignored rather than fatal: a blank form
   * is a poor outcome, a crashing one is worse.
   */
  const restored = useMemo(() => {
    if (!draft?.state) return null;
    try {
      const v = JSON.parse(draft.state);
      return v && typeof v === "object" ? v as Record<string, any> : null;
    } catch { return null; }
  }, [draft]);

  // Items created mid-voucher join the list without a page reload.
  const [items, setItems] = useState<Item[]>(initialItems);
  const addItem = (i: Item) => setItems((xs) => [...xs, i]);

  const [lines, setLines] = useState<Line[]>(
    Array.isArray(restored?.lines) && restored!.lines.length > 0
      ? restored!.lines as Line[]
      : [],
  );
  const [customerId, setCustomerId] = useState(restored?.customerId ?? "");
  // Opens on the warehouse holding the most stock, not the first by name: a
  // second branch with nothing in it sorted first and the picker found nothing.
  const [locationId, setLocationId] = useState(() => {
    if (restored?.locationId) return restored.locationId;
    const qty = new Map<string, number>();
    for (const r of stockByLocation) qty.set(r.location_id, (qty.get(r.location_id) ?? 0) + Number(r.qty_on_hand));
    return [...locations].sort((a, b) => (qty.get(b.id) ?? 0) - (qty.get(a.id) ?? 0))[0]?.id ?? "";
  });
  const [matchedDeliveryId, setMatchedDeliveryId] = useState("");
  /**
   * Bill less than went out — asked for, not typed into. The purchase side's
   * rule, on this side for the same reason: an invoice for 90 typed over a
   * delivery of 100 is indistinguishable from a slip, while billing half a
   * shipment now and half next month is an ordinary thing to want. Ticking
   * this opens the quantities and caps each at what that delivery line still
   * has unbilled.
   */
  const [billPart, setBillPart] = useState(false);
  const [reference, setReference] = useState(restored?.reference ?? "");
  /** Which open order this invoice was filled from, if any. */
  const [fromOrderId, setFromOrderId] = useState<string | null>(null);
  // Set only by answering the dialog. It rides along as a hidden field, so
  // the posting engine is told a person confirmed rather than inferring it
  // from the fact that stock happened to be short.
  /** Said when goods held for somebody else are on the invoice. */
  const [askPromised, setAskPromised] = useState(false);
  const [docDate, setDocDate] = useState(restored?.docDate ?? today);
  const [dueDate, setDueDate] = useState(restored?.dueDate ?? "");
  const [paymentType, setPaymentType] = useState<"CASH" | "CREDIT" | "COD">(
    restored?.paymentType === "CASH" || restored?.paymentType === "COD" ? restored.paymentType : "CREDIT");
  // Who carries a dispatch: "D:<driver>" or "C:<courier>" (0233). Kept in the draft.
  const [collector, setCollector] = useState<string>(typeof restored?.collector === "string" ? restored.collector : "");
  const courier = collector.startsWith("C:") ? couriers.find((c) => `C:${c.id}` === collector) : undefined;
  const driver = collector.startsWith("D:") ? drivers.find((d) => `D:${d.id}` === collector) : undefined;
  const carrierName = courier?.name ?? driver?.name ?? null;
  const payChannels = (channels?.[locationId] ?? []).filter((c) => c.accountId);
  /** Money taken now, one row per payment method. A row with no amount typed takes whatever the others leave. */
  const [tenders, setTenders] = useState<TenderRow[]>(() =>
    Array.isArray(restored?.tenders) && restored!.tenders.length > 0 ? restored!.tenders as TenderRow[] : [FIRST_TENDER]);
  const payChannelOf = (t: TenderRow) => payChannels.find((c) => c.id === t.channelId) ?? payChannels.find((c) => c.kind === "CASH") ?? payChannels[0];
  const setTender = (key: number, change: Partial<TenderRow>) =>
    setTenders((ts) => ts.map((t) => (t.key === key ? { ...t, ...change } : t)));
  const addTender = () => {
    const used = new Set(tenders.map((t) => payChannelOf(t)?.id));
    setTenders([...tenders.map((t) => ({ ...t, channelId: payChannelOf(t)?.id ?? "" })), {
      ...FIRST_TENDER, key: Math.max(...tenders.map((t) => t.key)) + 1,
      channelId: (payChannels.find((c) => !used.has(c.id)) ?? payChannels[0]).id,
      // One row follows the rest: the new one, unless an earlier one still does.
      amount: tenders.some((t) => t.amount === null) ? "" : null,
    }]);
  };
  const [toDeliver, setToDeliver] = useState(!!restored?.toDeliver);
  /**
   * Whether the goods have gone, are going, or go later.
   *
   * The same question the purchase invoice asks about a goods receipt, and it
   * was asked the same way it used to be there: a "Match delivery" select in
   * the header row and two radios at the foot of the payment card, a card
   * apart from each other, both below the lines. It decides whether posting
   * moves stock — the most consequential thing on the screen — and it read
   * like a preference.
   *
   * matchedDeliveryId and toDeliver still carry it to the server; this only
   * decides which of them the screen is setting, so the three states cannot
   * contradict each other the way two independent controls could.
   */
  // Reopened from a draft as it was saved: a dispatch-later draft must not come back as a counter sale.
  const [fulfilMode, setFulfilMode] = useState<"counter" | "send" | "later" | "match">(
    restored?.fulfilMode === "send" || restored?.fulfilMode === "later" || restored?.fulfilMode === "counter"
      ? restored.fulfilMode : restored?.toDeliver ? "later" : "counter");
  /** On the customer's own transport: theirs as it leaves, so the sale posts at once (0300). */
  const theirs = collector === "PICKUP" && fulfilMode === "send" && paymentType !== "COD";
  const [sourceFor, setSourceFor] = useState<number | null>(null);
  const [fee, setFee] = useState(restored?.fee ?? "");
  /** The voucher discount on the whole invoice (2026-12-02), typed in the summary. */
  const [voucherValue, setVoucherValue] = useState<string>(typeof restored?.voucherValue === "string" ? restored.voucherValue : "");
  /** What is inside the gift baskets, printed under them. */
  const [printContents, setPrintContents] = useState(restored?.printContents === true);
  const [voucherKind, setVoucherKind] = useState<"amt" | "pct">(restored?.voucherKind === "pct" ? "pct" : "amt");
  const [tab, setTab] = useState<"invoices" | "promotions">("invoices");

  const byId = (id: string) => items.find((i) => i.id === id);

  // What's actually sitting at the selected location — the company-wide
  // on_hand on Item can show stock as available when the branch making this
  // sale has none of it, since the server checks availability per location
  // at posting time regardless of what this form suggests.
  const onHandByItem = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of stockByLocation) if (r.location_id === locationId) m.set(r.item_id, Number(r.qty_on_hand));
    return m;
  }, [stockByLocation, locationId]);
  const onHandHere = (itemId: string) => onHandByItem.get(itemId) ?? 0;
  const freeByStock = useMemo(() => availableAt(stockByLocation, reserved, locationId), [stockByLocation, reserved, locationId]);
  /** On hand less reserved: what a new line may take. */
  const availHere = (itemId: string) => Math.max(0, freeByStock.get(itemId) ?? 0);
  /** What each open order holds at this warehouse, by order line: its own line on this invoice may use it, no other line may. */
  const heldByOrder = useMemo(() => new Map(((awaiting ?? []) as (AwaitingLine & { location_id?: string | null })[])
    .filter((a) => !a.location_id || a.location_id === locationId).map((a) => [a.order_line_id, Number(a.outstanding)])), [awaiting, locationId]);

  const customer = customers.find((c) => c.id === customerId);
  const atCost = !!customer?.at_cost;
  // A walk-in at a retail counter pays the retail price, which is the one the
  // POS charges too; otherwise the first level, as before.
  // The level is a name; what it costs is the warehouse's branch's (0306), as at its POS.
  const branchOf = (loc: string) => locations.find((l) => l.id === loc)?.branch_id ?? null;
  const defaultLevelId = retail ? null : priceLevels[0]?.id ?? null;
  // The customer's level unless this one invoice says otherwise. The override
  // is for the occasion — a retail customer buying at wholesale today — and
  // goes back to the customer's own level when the customer changes.
  const [levelOverride, setLevelOverride] = useState<string | null>(null);
  const customerLevelId = levelAt(priceLevels, branchOf(locationId), customer?.price_level_id ?? defaultLevelId);
  const activeLevelId = levelAt(priceLevels, branchOf(locationId), levelOverride ?? customerLevelId);
  // Only this branch's: another branch's prices are never offered here.
  const levelsHere = levelsAt(priceLevels, branchOf(locationId));
  const activeLevel = levelsHere.find((l) => l.id === activeLevelId);
  const levelName = (l: PriceLevel) => {
    const branch = priceLevels.some((x) => x.branch_id) && locations.find((x) => x.id === locationId)?.branch_name;
    return branch ? `${branch}, ${l.name}` : l.name;
  };

  /**
   * Master data supplies the suggestion; the line stores what was actually
   * charged. Changing the master price later must not restate old invoices,
   * which is why the price is copied onto the line rather than looked up.
   */
  /** The list price of one unit (a piece, or a box) at a level: the customer's, unless another is given (0236). */
  function priceFor(itemId: string, uomId?: string | null, levelId: string | null = activeLevelId, loc: string = locationId): number {
    const item = items.find((i) => i.id === itemId);
    return chainPrice(itemPrices, item, priceLevels, priceChain(priceLevels, branchOf(loc), levelId), uomId,
      item && packsOf(item).find((p) => p.uomId === uomId)?.factor);
  }

  /** The order these prices were agreed on, when one is behind them. */
  const agreedFrom = lines.find((l) => l.agreedPrice != null && l.orderId)
    ?? null;

  const packsOf = (item: PickerItem): Pack[] => (item.packs ?? []).map((p) =>
    ({ uomId: p.uomId, code: p.code, factor: Number(p.factor), price: p.price == null ? null : Number(p.price) }));

  const setLine = (key: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  function pickItem(key: number, itemId: string) {
    const p = priceFor(itemId);
    setLine(key, { itemId, unitPrice: p > 0 ? String(p) : "" });
  }

  function pickCustomer(id: string) {
    setCustomerId(id);
    setFromOrderId(null);
    const c = customers.find((x) => x.id === id);
    if (!c) return;

    setLevelOverride(null);
    if (c.at_cost) {
      // Purchase price (0295): nothing off, nothing free, and the goods leave with the invoice.
      setVoucherValue("");
      if (fulfilMode === "later" || fulfilMode === "match") chooseFulfilMode("counter");
      setLines((ls) => ls.map((l) => ({ ...l, source: "OWNED", discountPct: "", discountAmt: "", hasDiscount: false, focQty: "", hasFree: false, allFree: false })));
    }
    setDueDate(c.payment_terms_days > 0 ? addDays(docDate, c.payment_terms_days) : "");
    setPaymentType(c.payment_terms_days > 0 ? "CREDIT" : "CASH");

    // Re-quote lines already entered, since the level may differ. A price the
    // user typed over is left alone.
    const level = c.price_level_id ?? defaultLevelId;
    setLines((ls) =>
      ls.map((l) => {
        if (!l.itemId || l.allFree) return l;
        // A cost price belongs to the customer who had it, never to the next one.
        const wasSuggested = atCost || Number(l.unitPrice) === priceFor(l.itemId, l.uomId) || !l.unitPrice;
        if (!wasSuggested) return l;
        const p = priceFor(l.itemId, l.uomId, level);
        return { ...l, unitPrice: p > 0 ? String(p) : l.unitPrice };
      })
    );
  }

  /** Another warehouse: when its branch prices differently, suggested prices follow, typed ones stay. */
  function changeLocation(id: string) {
    setLocationId(id);
    if (atCost || branchOf(id) === branchOf(locationId)) return;
    const level = levelOverride ?? customer?.price_level_id ?? defaultLevelId;
    setLines((ls) =>
      ls.map((l) => {
        if (!l.itemId || l.allFree) return l;
        const wasSuggested = Number(l.unitPrice) === priceFor(l.itemId, l.uomId) || !l.unitPrice;
        if (!wasSuggested) return l;
        const p = priceFor(l.itemId, l.uomId, level, id);
        return { ...l, unitPrice: p > 0 ? String(p) : l.unitPrice };
      })
    );
  }

  /** This invoice at another level: suggested prices follow it, typed ones stay. */
  function chooseLevel(id: string) {
    setLevelOverride(id === customerLevelId ? null : id);
    setLines((ls) =>
      ls.map((l) => {
        if (!l.itemId || l.allFree) return l;
        const wasSuggested = Number(l.unitPrice) === priceFor(l.itemId, l.uomId) || !l.unitPrice;
        if (!wasSuggested) return l;
        const p = priceFor(l.itemId, l.uomId, id);
        return { ...l, unitPrice: p > 0 ? String(p) : l.unitPrice };
      })
    );
  }

  const openDeliveries = (deliveries ?? []).filter((d) => d.partner_id === customerId);

  /**
   * Sales orders from this customer still owed goods. Suppressed once a
   * delivery is matched: that invoice bills goods that have already gone
   * out, which is the correct path and not the mistake this warns about.
   */
  const theirOrders = (awaiting ?? []).filter((a) => customerId && a.partner_id === customerId);
  const awaited = matchedDeliveryId ? [] : theirOrders;

  /**
   * Our own number for the job this invoice belongs to — the sales order it
   * traces back to, or the delivery itself when it was raised without one.
   *
   * Filled in rather than left blank because stepping order → delivery →
   * invoice already knows the answer, and making someone copy it across from
   * another screen is how an invoice ends up with no order on it at all. It
   * stays an ordinary input: a customer's own PO can be typed over it.
   */
  const referenceFor = (d: OpenDelivery) => d.source_no || d.doc_no;

  function chooseFulfilMode(mode: "counter" | "send" | "later" | "match") {
    setFulfilMode(mode);
    // A transport charge only means something where somebody carried the
    // goods. Cleared rather than hidden-and-kept, so what is on screen is
    // what posts.
    if (mode === "counter" || mode === "match") setFee("");
    if (mode === "match") { setToDeliver(false); return; }
    // Leaving "already gone" drops the delivery it was matched to, and the
    // lines that came from it — they were that delivery's, not this sale's.
    if (matchedDeliveryId) {
      setMatchedDeliveryId("");
      setLines([{ key: 1, itemId: "", qty: "", unitPrice: "", discountPct: "",
                  focQty: "", focReasonId: "", source: "OWNED" }]);
    }
    setToDeliver(mode === "later");
  }

  function matchDelivery(id: string) {
    setFromOrderId(null);
    setMatchedDeliveryId(id);
    setBillPart(false);
    const d = (deliveries ?? []).find((x) => x.id === id);
    if (!d) return;
    // Choosing the customer also sets their terms: credit or cash, and the due date.
    if (d.partner_id !== customerId) pickCustomer(d.partner_id);
    setLocationId(d.location_id);
    setToDeliver(false); // stock already left — "deliver later" no longer applies
    setFulfilMode("match");
    // A delivery moves stock at cost and carries no selling price of its own,
    // so the price comes from somewhere else. Where the delivery came out of
    // an order, that somewhere is the order: what was agreed is what is
    // billed, and it is held rather than offered — changing it is correcting
    // the agreement, which is done at the order and carries into the bill.
    // With no order behind it, nothing was agreed and the price list is the
    // right answer.
    setLines(
      d.lines.map((l, idx) => {
        // A line the delivery gave away is billed at nothing, whatever the
        // price list says, and carries its reason so the invoice books it
        // where the delivery already booked its cost.
        const free = !!l.focReasonId;
        const agreed = free ? 0 : (l.orderPrice ?? null);
        const p = free ? 0 : (agreed ?? priceFor(l.itemId));
        return { key: idx + 1, itemId: l.itemId, qty: String(l.qty), uomId: l.uomId ?? undefined,
                 unitPrice: free ? "0" : (p > 0 ? String(p) : ""),
                 discountPct: "", focQty: "",
                 focReasonId: free ? (l.focReasonId as string) : "", source: "OWNED",
                 sourceLineId: l.lineId, sourceQty: String(l.qty),
                 agreedPrice: agreed, orderId: l.orderId ?? null, orderNo: l.orderNo ?? null,
                 ...(l.serials?.length
                   ? { serials: l.serials.map((serial) => ({ serial })), deliveredSerials: l.serials }
                   : {}) };
      })
    );
  }

  // Arrived from a specific delivery's own page — its customer isn't chosen
  // yet at this point, so this searches the full list rather than
  // openDeliveries (which only exists once a customer is picked).
  useEffect(() => {
    if (!initialDeliveryId) return;
    matchDelivery(initialDeliveryId);
    // Only when the invoice was opened from a document — walking the chain is
    // what makes the order relevant. Someone who opened a blank invoice and
    // chose a delivery from the list is composing it themselves, and having a
    // number appear under their hands is noise rather than help.
    const d = (deliveries ?? []).find((x) => x.id === initialDeliveryId);
    if (d) setReference(referenceFor(d));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDeliveryId]);

  /**
   * Fill this invoice from an open sales order: what is still owed on it, at
   * the price agreed there. The order number goes in the reference field, the
   * same place a delivery's does — an invoice names a delivery as its source
   * and never an order, so the chain closes when the goods go out.
   *
   * Lines typed by hand stay. Another order replaces the one ticked before
   * (an invoice bills one), and null takes its lines off again.
   */
  function fillFromOrder(orderId: string | null) {
    const rows = theirOrders.filter((a) => a.order_id === orderId);
    if (orderId && rows.length === 0) return;
    // Billing a delivery and filling from an order are two different invoices.
    if (fulfilMode === "match") chooseFulfilMode("counter");
    if (!orderId && theirOrders.some((a) => a.order_id === fromOrderId && a.doc_no === reference)) setReference("");
    setFromOrderId(orderId);
    setBillPart(false);
    const typed = matchedDeliveryId ? [] : lines.filter((l) => l.itemId && !l.orderLineId && !l.sourceLineId);
    const next = Math.max(0, ...lines.map((l) => l.key)) + 1;
    setLines([...rows.map((r, idx) => ({
      key: next + idx,
      itemId: r.item_id,
      qty: String(r.bill_qty),
      uomId: r.bill_uom_id ?? undefined,
      unitPrice: String(r.unit_price),
      discountPct: "",
      focQty: "",
      focReasonId: "",
      source: "OWNED" as const,
      agreedPrice: r.unit_price,
      orderLineId: r.order_line_id,
      orderId: r.order_id,
      orderNo: r.doc_no,
      // What the order still has to be invoiced — the ceiling on this line.
      sourceQty: String(r.bill_qty),
    })), ...typed]);
    if (!rows.length) return;
    setReference(rows[0].doc_no);
    // The goods leave from where the order said they would.
    const at = (rows[0] as { location_id?: string | null }).location_id;
    if (at && locations.some((l) => l.id === at)) setLocationId(at);
  }

  // Opened on an order: choose its customer, then, once the open orders for
  // that customer are in view, fill the lines from it — once.
  const [orderOpened, setOrderOpened] = useState(false);
  const itemOpened = useRef(false);
  useEffect(() => {
    if (initialCustomerId && !initialOrderId && !restored?.customerId && customers.some((c) => c.id === initialCustomerId)) pickCustomer(initialCustomerId);
    if (initialItemId && !itemOpened.current && !restored && !initialOrderId && !initialDeliveryId && byId(initialItemId)) { itemOpened.current = true; addProduct(initialItemId); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!initialOrderId || orderOpened) return;
    const row = (awaiting ?? []).find((a) => a.order_id === initialOrderId);
    if (!row) { setOrderOpened(true); return; }
    if (customerId !== row.partner_id) { pickCustomer(row.partner_id); return; }
    fillFromOrder(initialOrderId);
    setOrderOpened(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialOrderId, customerId, orderOpened]);

  function billWholeDelivery(part: boolean) {
    setBillPart(part);
    if (!part) {
      setLines((ls) => ls.map((l) => (l.sourceQty ? { ...l, qty: l.sourceQty } : l)));
    }
  }

  // The phones on the shelf here for each IMEI-tracked item on the voucher,
  // offered as one-tap suggestions under its line.
  const [shelf, setShelf] = useState<Record<string, string[]>>({});
  useEffect(() => {
    const want = [...new Set(lines.map((l) => l.itemId)
      .filter((id) => id && items.find((i) => i.id === id)?.tracks_serial && !shelf[`${id}@${locationId}`]))];
    for (const id of want) {
      posUnitsAction(id, locationId)
        .then((units) => setShelf((m) => ({ ...m, [`${id}@${locationId}`]: units
          .filter((u) => u.status === "IN_STOCK" && u.location_id === locationId).map((u) => u.imei) })))
        .catch(() => setShelf((m) => ({ ...m, [`${id}@${locationId}`]: [] })));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, locationId]);

  // Why a scanned IMEI could not go on: sold, elsewhere, already here.
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  // A line whose product is being changed, and the lines whose IMEI list is open.
  // The line open in the Edit line dialog, by key.
  const [editKey, setEditKey] = useState<number | null>(null);
  const [imeiOpen, setImeiOpen] = useState<number[]>([]);
  const toggleImei = (key: number) =>
    setImeiOpen((k) => (k.includes(key) ? k.filter((x) => x !== key) : [...k, key]));

  // A product chosen from the search: its own row if it is already on the
  // voucher (one more of it), otherwise a new row at the customer's price.
  function addProduct(itemId: string, qty = 1, uomId: string | null = null) {
    setLines((ls) => {
      const it = items.find((i) => i.id === itemId);
      // Dispatched later, the units are chosen at dispatch: here it is a plain quantity.
      const byUnit = !!it?.tracks_serial && !toDeliver;
      // A box and a loose piece of the same product are two lines.
      const at = ls.find((l) => l.itemId === itemId && !l.allFree && !l.orderLineId && !l.sourceLineId && (l.uomId || null) === uomId);
      if (at && !byUnit) return ls.map((l) => (l === at ? { ...l, qty: String((Number(l.qty) || 0) + qty) } : l));
      if (at) return ls;
      const st = startLine(it, priceFor(itemId), { uomId });
      const p = st.uomId ? priceFor(itemId, st.uomId) : st.price;
      const blank = ls.find((l) => !l.itemId);
      const line: Line = {
        key: blank?.key ?? Math.max(0, ...ls.map((l) => l.key)) + 1, itemId,
        qty: byUnit ? "0" : String(qty),
        unitPrice: p > 0 ? String(p) : "", discountPct: "", focQty: "", focReasonId: "", source: defaultSource(itemId),
        ...(st.uomId ? { uomId: st.uomId } : {}),
      };
      if (byUnit) setImeiOpen((k) => [...k, line.key]);
      return blank ? ls.map((l) => (l === blank ? line : l)) : [...ls, line];
    });
  }
  /** An IMEI scanned into the search: that phone goes on its line. False when
   *  the term is not an IMEI, so the search treats it as a name or code. */
  async function scanUnit(t: string): Promise<boolean> {
    setScanMsg(null);
    const r = await posSearchAction(locationId, t);
    const u = r.units[0];
    if (!u) return false;
    const refuse = (m: string) => { setScanMsg(m); return true; };
    if (u.status !== "IN_STOCK") return refuse(`${u.imei} is ${u.status.toLowerCase().replace(/_/g, " ")}.`);
    if (u.location_id !== locationId) return refuse(`${u.imei} is at ${u.location_name}, not this location.`);
    if (lines.some((l) => l.serials?.some((x) => x.serial === u.imei))) return refuse(`${u.imei} is already on this voucher.`);
    setLines((ls) => {
      const at = ls.find((l) => l.itemId === u.item_id && !l.allFree && !l.orderLineId && !l.sourceLineId);
      if (at) {
        const serials = [...(at.serials ?? []), { serial: u.imei }];
        return ls.map((l) => (l === at ? { ...l, serials, qty: String(serials.length) } : l));
      }
      const p = priceFor(u.item_id);
      const blank = ls.find((l) => !l.itemId);
      const line: Line = {
        key: blank?.key ?? Math.max(0, ...ls.map((l) => l.key)) + 1, itemId: u.item_id, qty: "1",
        unitPrice: p > 0 ? String(p) : "", discountPct: "", focQty: "", focReasonId: "", source: "OWNED",
        serials: [{ serial: u.imei }],
      };
      return blank ? ls.map((l) => (l === blank ? line : l)) : [...ls, line];
    });
    return true;
  }


  const removeLine = (key: number) =>
    setLines((ls) => ls.filter((l) => l.key !== key));

  const amount = (l: Line) => {
    const gross = (Number(l.qty) || 0) * (Number(l.unitPrice) || 0);
    return gross - discountOn(l);
  };

  /** What comes off this line, however the discount was expressed. */
  const discountOn = (l: Line) => {
    const gross = (Number(l.qty) || 0) * (Number(l.unitPrice) || 0);
    if (l.discountMode === "AMT") {
      return Math.max(0, Math.min(Number(l.discountAmt) || 0, gross));
    }
    return gross * ((Number(l.discountPct) || 0) / 100);
  };

  /** The rate a money discount works out to, for the line to show back. */
  const pctOf = (l: Line) => {
    const gross = (Number(l.qty) || 0) * (Number(l.unitPrice) || 0);
    return gross === 0 ? 0 : Math.round((discountOn(l) / gross) * 1000) / 10;
  };

  /* What the discount actually took off. A percentage is a rate, not a
     figure: ten per cent of fifty million is five million, and only the
     net was ever shown, so nobody could see what had been given away
     without working it out. */
  const beforeDiscount = (l: Line) => (Number(l.qty) || 0) * (Number(l.unitPrice) || 0);

  const promoReason = focReasons.find((r) => r.code === "PROMOTION");

  /** The buy-and-get offer whose free units go on this line (0271), if any. */
  function promoFor(itemId: string): { name: string; offerId: string; qty: number } | null {
    return freeByItem.get(itemId) ?? null;
  }

  /** Free units an offer earned, shown on the first line of that item, in its unit. */
  function earnedFree(l: Line): number {
    const f = freeByItem.get(l.itemId);
    if (!f || chargedLines.find((x) => x.itemId === l.itemId)?.key !== l.key) return 0;
    return f.qty / factorOf(l);
  }

  /** Typed on the line: a giveaway the seller decided on, for whatever
   *  reason they pick. Independent of any promotion. */
  const givenFree = (l: Line) => Math.max(0, Number(l.focQty) || 0);

  // A free quantity with no reason has nowhere to put its cost, so the first
  // reason stands in until one is chosen rather than leaving the select blank.
  useEffect(() => {
    const fallback = promoReason?.id ?? focReasons[0]?.id;
    // Only when a line needs it: an update queued on every change of lines
    // re-runs this effect forever (the "Saving…/Posting…" freeze).
    if (!fallback || !lines.some((l) => Number(l.focQty) > 0 && !l.focReasonId)) return;
    setLines((ls) =>
      ls.some((l) => Number(l.focQty) > 0 && !l.focReasonId)
        ? ls.map((l) => (Number(l.focQty) > 0 && !l.focReasonId ? { ...l, focReasonId: fallback } : l))
        : ls
    );
  }, [lines, promoReason, focReasons]);

  /** Everything leaving the warehouse free on this line. Both kinds count
   *  against stock — a free unit is still a unit off the shelf. */
  const freeQty = (l: Line) => earnedFree(l) + givenFree(l);

  // The same function the posting engine runs, so the figure previewed is the
  // figure posted. Two implementations of "which band applies" is exactly how
  // a voucher comes to show one total and post another.
  /* How many base units one entered unit is, for a line naming a pack. The
     same figure the engine resolves, read off the item the picker already
     carries — so the preview cannot price on one factor while the posting
     uses another. */
  const factorOf = (l: Line) => {
    if (!l.uomId) return 1;
    const p = (byId(l.itemId)?.packs ?? []).find((x) => x.uomId === l.uomId);
    return p ? Number(p.factor) || 1 : 1;
  };
  /** The pieces a line takes off the shelf, its free ones too. */
  const takesOf = (l: Line) => ((Number(l.qty) || 0) + freeQty(l)) * factorOf(l);
  const ownHeld = (l: Line) => (l.orderLineId ? heldByOrder.get(l.orderLineId) ?? 0 : 0);
  /** What one line may take: the goods its order holds, and what nobody holds and no other line here took. */
  const availFor = (l: Line) => {
    const others = lines.reduce((s, x) => (x !== l && x.itemId === l.itemId ? s + Math.max(0, takesOf(x) - ownHeld(x)) : s), 0);
    return Math.min(onHandHere(l.itemId), ownHeld(l) + Math.max(0, availHere(l.itemId) - others));
  };
  /** The quantity in the item's own unit — what stock and bands are about. */
  const baseQtyOf = (l: Line) => (Number(l.qty) || 0) * factorOf(l);

  const chargedLines = lines.filter((l) => l.itemId && !l.allFree && Number(l.qty) > 0);

  /* Offers and the member's tier (0271), with the same rules the engine
     posts with. Run once for what the lines earn free, then again with those
     free units claimed: units that earned a free item take no other offer. */
  /* An invoice billing a sales order or a delivery bills the order's terms
     (2026-12-13): no offers, member discount or free items on top. Points
     are still earned. Same rule as the engine. */
  const billsOrder = atCost || !!matchedDeliveryId || lines.some((l) => l.sourceLineId || l.orderLineId);
  const member = !billsOrder && customer?.tier_rank != null ? { rank: Number(customer.tier_rank) } : null;
  const memberPct = billsOrder ? 0 : Number(customer?.tier_pct ?? 0);
  const offerList = billsOrder ? [] : promotions;
  const offerLines = chargedLines.map((l) => ({
    itemId: l.itemId, itemGroupId: byId(l.itemId)?.item_group_id ?? null,
    qty: baseQtyOf(l), unitPrice: (Number(l.unitPrice) || 0) / factorOf(l), free: false,
  }));
  const earned = applyOffers(offerLines, offerList, member).suggestions;
  const offerRun = applyOffers([...offerLines, ...earned.map((e) => ({ itemId: e.itemId, itemGroupId: null, qty: e.qty, unitPrice: 0, free: true, claim: e.offerId }))],
    offerList, member);
  const freeByItem = new Map(earned.map((e) => [e.itemId, { name: e.offerName, offerId: e.offerId, qty: e.qty }]));
  /** Earned free items not on any line: they go on the invoice as lines of their own. */
  const freeElsewhere = earned.filter((e) => !chargedLines.some((l) => l.itemId === e.itemId));

  const pricing = priceLines(
    chargedLines.map((l, i) => ({
      itemId: l.itemId,
      itemGroupId: byId(l.itemId)?.item_group_id ?? null,
      qty: Number(l.qty) || 0,
      // A quantity band counts stock, not packaging: five cartons of
      // twenty-four earns a hundred-unit band and five pieces does not.
      baseQty: baseQtyOf(l),
      unitPrice: Number(l.unitPrice) || 0,
      discountPct: Number(l.discountPct) || 0,
      discountAmount: l.discountMode === "AMT" ? Number(l.discountAmt) || 0 : null,
      offerAmount: offerRun.lines[i]?.amount ?? 0, offerId: offerRun.lines[i]?.offerId ?? null,
      memberPct,
    })),
    atCost ? [] : volumeDiscounts ?? [],
    // Rounded the same way the posting will round it. Previewing at four
    // decimal places and posting at whole kyat is how a voucher comes to show
    // one total and post another by half a unit.
    currencyScale,
    voucherKind === "pct" ? { pct: Number(voucherValue) || 0 } : { amount: Number(voucherValue) || 0 },
  );
  // As the posted invoice shows them: line and volume discounts, then the invoice-wide share.
  const itemDiscountTotal = pricing.lines.reduce((s, p) => s + p.itemDiscountAmount + p.volumeDiscountAmount, 0);
  const voucherTotal = pricing.lines.reduce((s, p) => s + p.invoiceDiscountAmount, 0);
  const offerTotal = pricing.lines.reduce((s, p) => s + p.offerDiscountAmount, 0);
  const memberTotal = pricing.lines.reduce((s, p) => s + p.memberDiscountAmount, 0);
  const pricedFor = new Map(chargedLines.map((l, i) => [l.key, pricing.lines[i]]));
  /* A line's own discounts (2026-12-13): typed, volume band, offer, member
     tier. The voucher and the invoice band show once, in the summary. */
  const ownDisc = (l: Line) => {
    const p = pricedFor.get(l.key);
    return p ? p.itemDiscountAmount + p.volumeDiscountAmount + p.offerDiscountAmount + p.memberDiscountAmount : discountOn(l);
  };
  const ownWhy = (l: Line) => {
    const p = pricedFor.get(l.key);
    if (!p) return "";
    const offer = offerRun.lines[chargedLines.indexOf(l)]?.offerName;
    return [p.itemDiscountAmount > 0 ? `${l.discountMode === "AMT" ? pctOf(l) : Number(l.discountPct) || 0}%` : null,
      p.volumeDiscountAmount > 0 ? "Volume" : null,
      p.offerDiscountAmount > 0 ? (offer ?? "Offer") : null,
      p.memberDiscountAmount > 0 ? `Member ${p.memberDiscountPct}%` : null].filter(Boolean).join(" · ");
  };
  // The Discount column shows only once a line has one.
  const anyDisc = lines.some((l) => ownDisc(l) > 0.005);
  const cols = anyDisc ? 7 : 6;

  const goodsTotal = pricing.total;

  /* Commercial tax. One code for the whole invoice rather than per line:
     that is how a Myanmar trader charges it, and a per-line override can
     come later without changing what is stored — the engine already keeps
     the code on each line. */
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

  // The same split the engine does, so the voucher cannot preview one figure
  // and post another: exclusive adds on top, inclusive comes back out.
  const r = (n: number) => {
    const f = Math.pow(10, currencyScale);
    return Math.round(n * f) / f;
  };
  const taxOnGoods = taxRate === 0 ? 0
    : inclusive ? r(goodsTotal - r(goodsTotal / (1 + taxRate / 100)))
    : r((goodsTotal * taxRate) / 100);
  const goodsNet = inclusive ? r(goodsTotal - taxOnGoods) : goodsTotal;
  // Carriage charged to the customer. It is part of what they owe — so it
  // belongs in the total, the cash-in sync and the balance — but it is
  // credited to delivery income rather than to sales, which is why it is
  // shown separately rather than folded silently into the goods.
  const deliveryFee = Number(fee) || 0;
  // What the customer owes: the goods net of tax, the tax, and the carriage.
  // Carriage is outside the tax for now — it is income earned for
  // delivering, and taxing it needs its own code on the header.
  const total = r(goodsNet + taxOnGoods + deliveryFee);
  // Taking payment by method needs one set up here; without any, one row into an account.
  const tenderRows = payChannels.length > 0 ? tenders : tenders.slice(0, 1);
  const toTake = Math.max(0, r(total - tenderRows.reduce((s, t) => s + (Number(t.amount) || 0), 0)));
  const amountOf = (t: TenderRow) => (t.amount === null ? toTake : Number(t.amount) || 0);
  const cashAmount = paymentType === "CASH" ? r(tenderRows.reduce((s, t) => s + amountOf(t), 0)) : 0;
  const balance = r(total - cashAmount);
  const goodsToPay = r(total - deliveryFee);
  const onlyFeeNow = paymentType === "CASH" && deliveryFee > 0 && goodsToPay > 0 && tenderRows.length === 1 && cashAmount === deliveryFee;
  /* An advance this customer paid earlier (2026-11-25): offered in a popup on
     posting, to pay what the sale leaves owing. Not for cash on delivery,
     which is owed only when handed over. */
  const advAvail = paymentType === "COD" ? 0 : Number(advances[customerId] ?? 0);
  const advUse = r(Math.min(advAvail, Math.max(0, balance)));
  const [advAnswer, setAdvAnswer] = useState<"" | "1" | "0">("");
  const [askAdvance, setAskAdvance] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => { setAdvAnswer(""); }, [customerId]);
  const postWith = (answer: "1" | "0") => {
    flushSync(() => { setAdvAnswer(answer); setAskAdvance(false); });
    formRef.current?.requestSubmit();
  };

  /* What this customer may owe, and what this sale would add to it. Only the
     part left owing counts: cash at the counter extends no credit, which is
     why a customer already over their limit can still buy for cash. */
  const [overLimitOk, setOverLimitOk] = useState(false);
  const [overLimitWhy, setOverLimitWhy] = useState("");
  const standing = customerCredit.find((c) => c.partner_id === customerId) ?? null;
  const creditLimit = standing ? Number(standing.credit_limit) : null;
  const exposure = standing ? Number(standing.exposure) : 0;
  const onAccount = Math.max(0, total - cashAmount);
  // Goods this invoice bills off a delivery are in the exposure already.
  const addsToCredit = Math.max(0, onAccount - Number(openDeliveries.find((d) => d.id === matchedDeliveryId)?.exposed ?? 0));
  const wouldOwe = exposure + addsToCredit;
  const overLimit = creditLimit !== null && addsToCredit > 0 && wouldOwe > creditLimit;
  const totalFree = lines.reduce((s, l) => s + freeQty(l) + (l.allFree ? Number(l.qty) || 0 : 0), 0);
  // Nothing here is sold. An order's own free goods stay with the order.
  const onlyFree = lines.some((l) => l.allFree) && lines.every((l) => !l.itemId || (l.allFree && !l.orderId));
  // A gift, which belongs on Give free. Transport the customer pays for is still billed here.
  const giftOnly = onlyFree && deliveryFee === 0;
  const router = useRouter();
  const [askGift, setAskGift] = useState(false);
  const askedGift = useRef(false);
  /** Everything typed goes along to Give free, which checks it against its own lists. */
  const goGiveFree = () => {
    const start: GiveStart = {
      customerId, locationId, send: fulfilMode !== "counter" && !theirs,
      why: focReasons.find((x) => x.id === lines.find((l) => l.allFree)?.focReasonId)?.code ?? "",
      goods: lines.filter((l) => l.itemId).map((l) => {
        const item = items.find((i) => i.id === l.itemId);
        return { itemId: l.itemId, unit: item?.packs?.find((p) => p.uomId === l.uomId)?.code ?? item?.uom_code ?? "", qty: Number(l.qty) || 0, serials: (l.serials ?? []).map((x) => x.serial) };
      }),
    };
    sessionStorage.setItem(GIVE_START, JSON.stringify(start));
    router.push("/inventory/give-free");
  };
  const totalBeforeDiscount = r(lines.reduce((s, l) => s + beforeDiscount(l), 0));
  const totalDiscount = r(lines.reduce((s, l) => s + discountOn(l), 0));

  // Cash on delivery is due when it is delivered: the invoice date.
  useEffect(() => {
    if (paymentType === "COD") setDueDate(docDate);
  }, [paymentType, docDate]);
  // Cash on delivery goes out with our driver: not "customer takes now".
  useEffect(() => {
    if (paymentType === "COD" && fulfilment && fulfilMode === "counter") chooseFulfilMode("send");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paymentType]);

  // Discount is netted into the unit price. Trade discount posts nothing of
  // its own — only settlement discount gets an account.
  //
  // Free units go on as separate zero-price lines carrying the promotion
  // reason, so their cost lands in promotion expense instead of COGS.
  const splitFor = (itemId: string, owned = availHere(itemId)): OwnershipSplit => ({
    owned,
    consigned: (ownership ?? [])
      .filter((o) => o.item_id === itemId && o.location_id === locationId)
      .map((o) => ({
        consignorId: o.consignor_id, code: o.consignor_code,
        name: o.consignor_name, qty: Number(o.qty),
      })),
  });
  const anyConsigned = (ownership ?? []).some((o) => o.location_id === locationId);
  /** A new line follows the shop's rule (0262): a consignor's units first when they have some
   *  here, unless the shop sells its own first and has them. Phones stay the shop's own. */
  const defaultSource = (itemId: string): string => {
    if (atCost || items.find((i) => i.id === itemId)?.tracks_serial) return "OWNED";
    const split = splitFor(itemId);
    const c = split.consigned.find((x) => x.qty > 0);
    if (!c || (consignmentFirst === "OWN" && split.owned > 0)) return "OWNED";
    return c.consignorId;
  };

  const imeiShort = toDeliver || matchedDeliveryId ? [] : lines.filter((l) =>
    l.itemId && Number(l.qty) > 0 && items.find((i) => i.id === l.itemId)?.tracks_serial
    && (l.serials ?? []).length !== Number(l.qty));

  /* The batches each line takes. Only where the goods leave with this invoice:
     sent later, they are chosen on the delivery. */
  const tb = useTranslations("batchPicker");
  const batchPlans = batchPlan(toDeliver || matchedDeliveryId ? [] : lines
    .filter((l) => l.itemId && Number(l.qty) > 0 && l.source === "OWNED" && byId(l.itemId)?.tracks_batch && !byId(l.itemId)?.tracks_serial)
    .map((l) => ({ key: l.key, itemId: l.itemId, need: (Number(l.qty) + freeQty(l)) * factorOf(l), chosen: l.batches })),
    (id) => batchesHere(pickLayers, id, locationId, today));

  /* Sold at purchase price (0295): what each line costs is asked of the server
     whenever what leaves changes, and put on the line. Posting works the same
     prices out again and refuses the sale if they moved. */
  const costAsk = !atCost ? "" : JSON.stringify(lines.filter((l) => l.itemId && Number(l.qty) > 0 && byId(l.itemId)?.is_stocked)
    .map((l) => { const picks = batchPlans.picks(l.key); return { key: l.key, itemId: l.itemId, qty: Number(l.qty), uomId: l.uomId || null,
      serials: (l.serials ?? []).map((x) => x.serial), ...(picks.length ? { batches: takePicks(picks, Number(l.qty) * factorOf(l)) } : {}) }; }));
  const costKey = costAsk && costAsk !== "[]" ? `${customerId}|${locationId}|${costAsk}` : "";
  const [costFor, setCostFor] = useState<{ key: string; error?: string }>({ key: "" });
  const [costAgain, setCostAgain] = useState(0);
  // Refused at posting because the cost moved: ask again.
  useEffect(() => { if (state && "error" in state) setCostAgain((n) => n + 1); }, [state]);
  useEffect(() => {
    if (!costKey) return;
    let live = true;
    const wait = setTimeout(async () => {
      const asked = JSON.parse(costAsk) as { key: number; itemId: string; qty: number }[];
      const got = await atCostPricesAction(customerId, locationId, asked).catch(() => ({ error: "The purchase prices could not be read. Check the connection and change a quantity to try again." }));
      if (!live) return;
      if ("prices" in got) {
        const at = new Map(asked.map((a, i) => [a.key, got.prices[i]]));
        setLines((ls) => ls.map((l) => (at.has(l.key) ? { ...l, unitPrice: at.get(l.key) == null ? "" : String(at.get(l.key)) } : l)));
      }
      setCostFor({ key: costKey, error: "error" in got ? got.error : undefined });
    }, 300);
    return () => { live = false; clearTimeout(wait); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [costKey, costAgain]);
  const costWaiting = !!costKey && costFor.key !== costKey;
  const costError = costKey && costFor.key === costKey ? costFor.error : undefined;

  const payload = JSON.stringify(
    lines
      .filter((l) => l.itemId && Number(l.qty) > 0)
      .flatMap((l) => {
        const picks = batchPlans.picks(l.key);
        /** So many pieces of the line's batches, for each part it posts as. */
        const part = (n: number) => (picks.length ? { batches: takePicks(picks, n) } : {});
        const qty = Number(l.qty);
        // The list price and the discount typed against it, rather than one
        // netted figure — the engine applies the bands and records which part
        // of the reduction came from where.
        // Whose goods. Only meaningful when this invoice takes the stock now
        // — a deliver-later invoice moves nothing, and the delivery raised
        // against it later is where the pool is chosen.
        const pool = toDeliver
          ? {}
          : {
              source: l.source === "OWNED" ? "OWNED" : "CONSIGNMENT",
              consignorId: l.source === "OWNED" ? null : l.source,
            };
        const paid = {
          itemId: l.itemId, qty,
          // Whatever unit the line names. A free carton is a carton, so the
          // giveaway lines below carry it too.
          uomId: l.uomId || null,
          unitPrice: Number(l.unitPrice) || 0,
          discountPct: Number(l.discountPct) || 0,
          // The engine derives the rate from this where it is given, so the
          // posted line records both however the typist thought about it.
          discountAmount: l.discountMode === "AMT" ? Number(l.discountAmt) || 0 : null,
          taxCodeId: taxCodeId || null,
          ...((l.serials ?? []).length ? { serials: (l.serials ?? []).map((x) => x.serial) } : {}),
          // Which delivery line this bills, so the engine can hold it to what
          // went out. Free lines carry no source: a giveaway is not part of
          // what the delivery is owed billing for.
          // Whichever this line came from — a delivery line, or the order
          // line the voucher was filled from. Never both.
          ...(l.sourceLineId || l.orderLineId
            ? { sourceLineId: l.sourceLineId ?? l.orderLineId }
            : {}),
          ...pool,
          ...part(qty * factorOf(l)),
        };
        if (l.allFree) return [{ ...paid, unitPrice: 0, discountPct: 0, discountAmount: null, focReasonId: l.focReasonId || promoReason?.id || focReasons[0]?.id }];
        // Kept as two lines when both apply, because they are two different
        // events with two different reasons — a promotion the customer
        // triggered, and a giveaway someone decided on. Merging them would
        // put the whole cost against one reason and lose the other.
        const earnedNow = earnedFree(l);
        const given = givenFree(l);
        const out: unknown[] = [paid];
        const offerReason = promoReason?.id ?? focReasons[0]?.id;
        if (earnedNow > 0 && offerReason) {
          // In the item's own unit: an offer counts units of stock (0271).
          out.push({ itemId: l.itemId, qty: freeByItem.get(l.itemId)!.qty, unitPrice: 0, uomId: null,
                     focReasonId: offerReason, promotionId: freeByItem.get(l.itemId)!.offerId, ...pool,
                     ...part(freeByItem.get(l.itemId)!.qty) });
        }
        if (given > 0) {
          const reason = l.focReasonId || promoReason?.id;
          if (reason) out.push({ itemId: l.itemId, qty: given, unitPrice: 0,
                                 uomId: l.uomId || null,
                                 focReasonId: reason, ...pool, ...part(given * factorOf(l)) });
        }
        return out;
      })
      .concat(freeElsewhere.flatMap((e) => {
        const reason = promoReason?.id ?? focReasons[0]?.id;
        return reason ? [{ itemId: e.itemId, qty: e.qty, unitPrice: 0, uomId: null, focReasonId: reason, promotionId: e.offerId,
                           ...(toDeliver ? {} : { source: "OWNED", consignorId: null }) }] : [];
      }))
  );

  // Availability must cover the free units too — they leave the warehouse.
  // Billed to go later counts too: what is sold has to be here (owner,
  // 2026-12-30). A matched delivery already moved it.
  const leaving = matchedDeliveryId ? [] : lines.filter((l) => l.itemId && byId(l.itemId)?.is_stocked);
  /* There, but held for an order or an invoice waiting to go out: not this
     sale's to take (owner, 2026-12-27). Posting refuses it as well. */
  const promised: Shortfall[] = takesReserved(leaving.map((l) => ({ itemId: l.itemId, need: takesOf(l), orderLineId: l.orderLineId })), heldByOrder,
    (id) => ({ onHand: onHandHere(id), reserved: onHandHere(id) - (freeByStock.get(id) ?? 0) })).map((s) => {
    const item = byId(s.itemId)!, used = new Set(leaving.map((l) => l.orderLineId));
    return { itemCode: item.code, itemName: item.name, uomCode: item.uom_code, required: s.required, recorded: s.available,
      holders: (awaiting ?? []).filter((a) => a.item_id === s.itemId && heldByOrder.has(a.order_line_id) && !used.has(a.order_line_id)).map((a) => a.doc_no) };
  });
  // Every line of a product together, in its own unit: five cartons is a
  // hundred and twenty pieces, and two lines of 100 want 200.
  const takenOf = (itemId: string) => leaving.reduce((s, l) => (l.itemId === itemId ? s + takesOf(l) : s), 0);
  const shortages = leaving.filter((l, i) => leaving.findIndex((x) => x.itemId === l.itemId) === i && takenOf(l.itemId) > onHandHere(l.itemId));

  /** How many more of it this invoice needs than it may take here. */
  const missingOf = (itemId: string) => Math.max(0, takenOf(itemId) - onHandHere(itemId), ...promised.filter((p) => p.itemCode === byId(itemId)?.code).map((p) => p.required - p.recorded));

  const askFirst = promised.length > 0 ? () => setAskPromised(true) : null;

  const customerInvoices = useMemo(
    () => openInvoices.filter((i) => i.partner_id === customerId),
    [openInvoices, customerId]
  );
  const customerOwes = customerInvoices.reduce((s, i) => s + Number(i.outstanding), 0);

  const cashTooMuch = cashAmount > total;

  /**
   * Saving a draft, and remembering which row it became.
   *
   * The id comes back from the first save and rides along on the next one,
   * so pressing Save twice updates one draft instead of leaving a trail of
   * half-written copies.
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
    lines, customerId, locationId, reference, docDate, dueDate,
    paymentType, tenders, toDeliver, fee, fulfilMode: fulfilMode === "match" ? "counter" : fulfilMode, collector,
    voucherValue, voucherKind, printContents,
  });

  return (
    <>
      {/* The heading, drawn here rather than by the page so the price level
        this invoice is priced at can sit beside its status. */}
    {heading && (
      <DocHeading {...heading} badges={<>
          {atCost ? <span className="pill atcost-pill">At purchase price</span> : activeLevel && levelsHere.length > 1 ? (
              <select className="levelpick" value={activeLevelId ?? ""} aria-label="Price level for this invoice"
                title={levelOverride ? "Changed for this invoice — the customer's own level is the default"
                  : "The customer's price level"}
                onChange={(e) => chooseLevel(e.target.value)}>
                {levelsHere.map((l) => (
                  <option key={l.id} value={l.id}>{levelName(l)}</option>
                ))}
              </select>
            ) : activeLevel && (
              <span className="pill ok" title="Prices suggested at this level">
                {levelName(activeLevel)}
              </span>
            )}
      </>}>{heading.help}</DocHeading>
    )}
    <form ref={formRef} action={formAction} className={`form wide docsheet waved${atCost ? " atcost" : ""}`}>
      <input type="hidden" name="use_advance" value={advAnswer === "1" ? "1" : ""} />
      {/* One submission, one posting. Generated when this form mounts, so a
          double-click or a resent request carries the same key and is handed
          the document the first one posted; a new form is a new key. */}
      <input type="hidden" name="idempotency_key" value={attemptKey} />


      {/* What the editor holds, for a draft to put back. Separate from the
          `lines` field below, which is the posting payload and has already
          thrown away everything only the editor cares about. */}
      {saveDraft && (
        <>
          <input type="hidden" name="draft_id" value={draftId} />
          <input type="hidden" name="draft_doc_type" value="SALES_INVOICE" />
          <input type="hidden" name="draft_state" value={draftState} />
        </>
      )}

      {state && "error" in state && <div className="alert">{state.error}</div>}
      {draftResult && "error" in draftResult && (
        <div className="alert">{draftResult.error}</div>
      )}

      <input type="hidden" name="lines" value={payload} />
      <input type="hidden" name="payment_type" value={paymentType} />
      {lines.some((l) => baskets.includes(l.itemId)) && <input type="hidden" name="print_contents" value={printContents ? "1" : ""} />}
      {/* What filled the prices, carried so the posted invoice can say it.
          Not what will be charged — that is on each line. */}
      {activeLevelId && !atCost && (
        <input type="hidden" name="price_level_id" value={activeLevelId} />
      )}

      <div className="card doc-meta doc-info">
        <div className="card-head"><h2>Invoice details</h2></div>
        <div className="card-body">
          {/* The five things every invoice is about, on one line; the rest
              folded away until somebody needs it. */}
          <div className="doc-fields">
            <div className="field">
              <label htmlFor="partner_id"><User size={13} aria-hidden="true" />Customer</label>
              <PartnerPicker
                partners={customers as never}
                value={customerId}
                onPick={pickCustomer}
              />
              {atCost && <span className="hint atcost-hint">Sold at purchase price. The price fills in by itself; profit is 0.</span>}
              {/* From the customer's record (0271): the tier prices this bill. */}
              {!atCost && customer?.tier_name && (
                <span className="hint">
                  Member · {customer.tier_name}{customer.member_card_id ? ` · card ${customer.member_card_id}` : ""}
                  {memberPct > 0 ? ` · ${memberPct}% off` : ""}{billsOrder ? " · bills the order's terms, no member discount" : ""}
                </span>
              )}
            </div>
            <div className="field">
              <label htmlFor="doc_date"><CalendarDays size={13} aria-hidden="true" />Invoice date</label>
              <input id="doc_date" name="doc_date" type="date" value={docDate}
                onChange={(e) => setDocDate(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="location_id"><Warehouse size={13} aria-hidden="true" />Warehouse</label>
              <WarehouseSelect locations={locations} id="location_id" name="location_id" value={locationId}
                onChange={(e) => changeLocation(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="payment_select"><Wallet size={13} aria-hidden="true" />Payment</label>
              <select id="payment_select" value={paymentType}
                onChange={(e) => setPaymentType(e.target.value as "CASH" | "CREDIT" | "COD")}>
                <option value="CREDIT">Credit</option>
                <option value="CASH">Cash</option>
                {/* Paid at the door, so only where goods can be dispatched. */}
                {fulfilment && !atCost && <option value="COD" disabled={fulfilMode === "match"}>Cash on delivery</option>}
              </select>
            </div>
            <div className="field">
              <label htmlFor="due_date"><CalendarClock size={13} aria-hidden="true" />Due date</label>
              <input id="due_date" name="due_date" type="date" value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                disabled={balance <= 0} required={balance > 0} />
            </div>
          </div>
          <div className="doc-info-foot">
          <details className="moredetails">
            <summary>Additional details <span className="page-sub">(salesman, reference, remark)</span></summary>
            <div className="row">
            <div className="field">
              <label htmlFor="salesman_id"><UserCheck size={13} aria-hidden="true" />Salesman</label>
              <select id="salesman_id" name="salesman_id" defaultValue="">
                <option value="">None</option>
                {salesmen.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} · {s.name}{Number(s.commission_pct) > 0 ? ` (${Number(s.commission_pct)}%)` : ""}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="reference"><Hash size={13} aria-hidden="true" />Ref / order ID</label>
              <input id="reference" name="reference" type="text"
                     value={reference} onChange={(e) => setReference(e.target.value)}
                     placeholder="Sales order, customer PO or phone order" />
              {initialDeliveryId && reference && (
                <span className="hint">
                  The order this delivery came from. Type over it for a customer&rsquo;s own PO.
                </span>
              )}
            </div>
            <div className="field span-2">
              <label htmlFor="memo"><StickyNote size={13} aria-hidden="true" />Remark</label>
              <input id="memo" name="memo" type="text" placeholder="Optional — English or Myanmar" />
            </div>
            </div>
          </details>
          <span className="doc-info-aside">
              {nextInvoiceNo && (
                <span className="m" style={{ color: "var(--muted)" }}>No. {nextInvoiceNo}</span>
              )}
          </span>
          </div>
        </div>
      </div>

      {/* Above the lines, because the situation is decided before the items
          are typed — and worded as the situation rather than the mechanism.
          Somebody billing a sale knows whether the goods have gone; they do
          not necessarily know what a delivery document is. */}
      {fulfilment && (
      <div className="card receive-mode doc-info">
        <div className="card-body">
          <div className="receive-row">
            <span className="receive-q" id="fulfil-q">Fulfilment</span>
          <div className="segmented" role="radiogroup" aria-labelledby="fulfil-q">
            {([
              {
                key: "counter" as const,
                icon: <ShoppingBag size={18} aria-hidden="true" />,
                title: "Customer takes now",
                lead: paymentType === "COD" ? "Not for cash on delivery: it is paid at the door." : "Counter sale or pickup. Goods leave immediately.",
                // Not "no delivery document" — one is always written for
                // stocked goods, because it is what records the stock leaving
                // and draws the cost. What is true is that nobody has to make
                // it, and somebody who read that there was none would go
                // looking for the SI… number and not understand it.
                note: "No delivery step, and no transport charge",
                disabled: paymentType === "COD",
              },
              {
                key: "send" as const,
                icon: <Truck size={18} aria-hidden="true" />,
                title: "Send now",
                lead: "The goods leave now, on our truck or the customer's own transport.",
                note: "You can charge for carrying it",
                disabled: false,
              },
              {
                key: "later" as const,
                icon: <Clock size={18} aria-hidden="true" />,
                title: "Send later",
                lead: "Save the request now; the goods stay in the warehouse.",
                note: atCost ? "Not at purchase price: the goods leave with the invoice" : "It leaves when you send it from the invoice",
                disabled: atCost,
              },
              {
                key: "match" as const,
                icon: <PackageCheck size={18} aria-hidden="true" />,
                title: "Already delivered",
                lead: "Bill a delivery that has already gone out.",
                note: customerId
                  ? openDeliveries.length > 0
                    ? `${openDeliveries.length} deliver${openDeliveries.length === 1 ? "y" : "ies"} waiting on an invoice`
                    : "Nothing for this customer is waiting on an invoice"
                  : "Choose a customer first",
                disabled: atCost || paymentType === "COD" || !customerId || openDeliveries.length === 0,
              },
            ]).map((m) => (
              <button
                key={m.key}
                type="button"
                role="radio"
                aria-checked={fulfilMode === m.key}
                className={`seg${fulfilMode === m.key ? " on" : ""}`}
                disabled={m.disabled}
                title={m.disabled ? m.note : `${m.lead} ${m.note}`}
                onClick={() => chooseFulfilMode(m.key)}
              >
                {m.icon} {m.title}
              </button>
            ))}
          </div>
          </div>

          {/* What the choice just made will do, in the three terms somebody
              posting cares about: the stock, the paperwork, and the money.
              It restates the card deliberately — this is the one decision on
              the screen that cannot be undone by editing, and a line that
              confirms it after the click is read where a card read before it
              was chosen is not. */}
          <div className="fulfil-says receive-explain">
            <Check size={15} aria-hidden="true" />
            <div>
              <strong>
                {fulfilMode === "counter" ? "Customer takes now"
                  : fulfilMode === "send" ? "Send now"
                  : fulfilMode === "later" ? "Send later"
                  : "Already delivered"} selected
              </strong>
              <ul>
                <li>
                  {fulfilMode === "later"
                    ? "The goods stay in the warehouse until you send them from the invoice."
                    : fulfilMode === "match"
                      ? "Stock already left with that delivery — nothing moves again."
                      : fulfilMode === "send"
                        ? `The goods leave the warehouse ${theirs ? "on the customer's own transport" : `with ${carrierName ?? "the driver or courier named below"}`} when this posts.`
                        : "The goods leave with the customer when this posts."}
                </li>
                <li>
                  {fulfilMode === "match"
                    ? "The delivery's own transport charge is billed here."
                    : fulfilMode === "counter"
                      ? "No transport charge — nobody carried the goods."
                      : "A transport charge can be added below."}
                </li>
                <li>
                  {paymentType === "COD"
                    ? "Nothing is owed or earned until the customer pays at the door and takes it. Until then it stays company stock, out of sale."
                    : fulfilMode === "later"
                    ? "The customer owes it from now; the sale and its cost are posted when the goods are delivered."
                    : fulfilMode === "match"
                      ? "Revenue posts now; the cost was taken by the delivery."
                      : fulfilMode === "send"
                        ? theirs ? "The sale and its cost post now: the goods are the customer's as soon as they leave."
                          : "The customer owes it from now. The sale and its cost post when someone presses Delivered; until then the goods are on the way."
                        : "A delivery is recorded for you — no separate step."}
                </li>
              </ul>
            </div>
          </div>

          {/* Under the choice it belongs to. In the header row it was a field
              somebody scrolled past on the way to the lines. */}
          {fulfilMode === "match" && (deliveries?.length ?? 0) > 0 && (
            <div className="field" style={{ marginTop: "1rem", maxWidth: "32rem" }}>
              <label htmlFor="delivery_id">Which delivery</label>
              <select id="delivery_id" name="delivery_id" value={matchedDeliveryId}
                onChange={(e) => matchDelivery(e.target.value)} disabled={!customerId}>
                <option value="" data-hint>
                  {customerId ? "Choose the delivery this bills" : "Choose a customer first"}
                </option>
                {openDeliveries.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.doc_no} · {String(d.doc_date).slice(0, 10)} · {d.lines.length} line{d.lines.length === 1 ? "" : "s"}
                  </option>
                ))}
              </select>
              <span className="hint">
                {matchedDeliveryId
                  ? "Lines filled from it, and held to what actually went out"
                  : "For stock that already left and just needs its invoice"}
              </span>
            </div>
          )}

          {fulfilMode === "later" && <input type="hidden" name="to_deliver" value="on" />}
          <input type="hidden" name="fulfil" value={fulfilMode} />

          {/* Only where it is a warning. Under "already gone" the customer's
              waiting deliveries are the point, not a mistake. */}
          {fulfilMode !== "match" && openDeliveries.length > 0 && (atCost || paymentType === "COD") && (
            <div className="alert" style={{ marginTop: "0.75rem" }}>
              {customer?.name ?? "This customer"} already ha{openDeliveries.length === 1 ? "s" : "ve"}{" "}
              {openDeliveries.length} deliver{openDeliveries.length === 1 ? "y" : "ies"} waiting for an
              invoice. If this sale is for stock that already left, bill that
              delivery instead — otherwise{" "}
              {fulfilMode === "later" ? "this creates yet another one waiting" : "the same stock leaves twice"}.
            </div>
          )}
        </div>
      </div>
      )}

      <div className="card">
        <div className="card-head">
          <h2><Package size={18} aria-hidden="true" /> Items</h2>
          {lines.some((l) => l.sourceLineId || l.orderLineId) && (
            <label className="billpart">
              <input type="checkbox" checked={billPart}
                     onChange={(e) => billWholeDelivery(e.target.checked)} />
              {lines.some((l) => l.orderLineId)
                ? "Invoice part of the order"
                : "Bill only part of what went out"}
            </label>
          )}
          {!matchedDeliveryId && <button type="button" className="ghost tiny" onClick={() => document.getElementById("add-items-search")?.focus()}><Plus size={15} aria-hidden="true" /> Add item</button>}
        </div>
        {billPart && (
          <p className="hint" style={{ padding: "0 1rem 0.5rem" }}>
            Reduce a quantity to bill less than was delivered. Whatever is left
            stays on the delivery, waiting for the next invoice — it is not
            written off.
          </p>
        )}
        {/* Billed outside its order, the same goods can leave twice: once with
            this invoice, once when somebody delivers the order. */}
        <AwaitingOrders lines={theirOrders} sales backTo="/sales/new" onUse={fillFromOrder} usedOrderId={fromOrderId}
          moved={fulfilment && !atCost && paymentType !== "COD" ? openDeliveries.map((d) => ({
            id: d.id, docNo: d.doc_no,
            what: d.lines.map((l) => { const it = byId(l.itemId); return countOf(l.qty, it?.packs?.find((p) => p.uomId === l.uomId)?.code ?? it?.uom_code, it?.name ?? ""); }),
          })) : []}
          onUseMoved={(id) => (id ? matchDelivery(id) : chooseFulfilMode("counter"))} usedMovedId={matchedDeliveryId} />
        {!matchedDeliveryId && (
          // Not a <form>: it sits inside the voucher's own form, and a nested
          // form is dropped by the browser — Enter would post the voucher.
          <>
            <AddItemsBar items={items} categories={categories}
              onAdd={(picks: Pick[]) => picks.forEach((p) => addProduct(p.itemId, p.qty, p.uomId ?? null))}
              onEnter={toDeliver ? undefined : scanUnit} available={availHere} stockToggle units="line"
              title="Add items from available stock" sub="Tick several, set how many, add them together" />
            {scanMsg && <p className="hint low" role="status" style={{ padding: "0 16px" }}>{scanMsg}</p>}
          </>
        )}
        <div className="tablewrap">
          <table className="linetable vlines vgrid">
            <thead>
              <tr>
                <th className="vc-no">No.</th>
                <th>Item</th>
                <th className="r vc-qty">Qty</th>
                <th className="r vc-price">Unit price{currency ? ` (${currency})` : ""}</th>
                {anyDisc && <th className="r vc-disc">Discount</th>}
                <th className="r">Amount{currency ? ` (${currency})` : ""}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && (
                <tr><td colSpan={cols} className="page-sub" style={{ padding: "18px 12px", textAlign: "center" }}>
                  No items yet — search above, scan a barcode, or Browse / Add multiple.
                </td></tr>
              )}
              {lines.flatMap((l, i) => {
                const item = byId(l.itemId);
                const free = freeQty(l);
                const short = !matchedDeliveryId && item?.is_stocked
                  && takesOf(l) > availFor(l);
                const promo = promoFor(l.itemId);
                const bp = batchPlans.of(l.key);

                /* Why these units are free, which is not always a promotion.
                   Free quantity has two sources — earned from a buy-N-get-M
                   band, and typed on the line by whoever is selling — and the
                   second is independent of any promotion, as givenFree says.
                   This read `promo!.code`, asserting a promotion the line
                   need not have: typing a free quantity against an item with
                   no band made it null, and the whole voucher screen died
                   with "Application error" the moment the number was
                   entered. */
                const freeBadge =
                  earnedFree(l) > 0 && promo
                    ? promo.name
                    : (focReasons.find((r) => r.id === l.focReasonId)?.name ?? "Free");

                const freeRow =
                  free > 0 && item ? (
                    <tr key={`${l.key}-free`} className="vline-free">
                      <td className="vc-no" />
                      <td className="vc-item">
                        <span className="vfree">
                          <span className="vfree-elbow" aria-hidden="true" />
                          <span className="vfree-chip">Free item</span>
                          {item.photo && <span className="vthumb sm"><img src={item.photo} alt="" /></span>}
                          <span>
                            <span className="vname" title={item.name}>{item.model ?? item.name}</span>
                            <span className="vcode">{item.code} (Free · {freeBadge})</span>
                          </span>
                        </span>
                      </td>
                      <td className="r vc-qty" data-label="Qty">{fmt(free)} <LineUnit item={item} uomId={l.uomId} /></td>
                      <td className="r vc-price" data-label="Unit price">0<PerUnit item={item} uomId={l.uomId} /></td>
                      {anyDisc && <td className="r vc-disc" data-label="Discount"><span className="subline">&ndash;</span></td>}
                      <td className="r vamount vc-amt" data-label="Amount">0</td>
                      <td className="vc-act" />
                    </tr>
                  ) : null;

                const parts = asVariant(item?.variant) ?? [];
                const picking = !item;
                const serials = l.serials ?? [];
                const q = Number(l.qty) || 0;
                const tracked = !!item?.tracks_serial && !toDeliver && !matchedDeliveryId;
                const imeiDone = tracked && q > 0 && serials.length === q;
                const showInline = tracked && q === 1 && serials.length === 1 && !imeiOpen.includes(l.key);
                // Billing a delivery of phones: which of them. All ticked by
                // default; billing part means unticking the ones not billed,
                // and the quantity follows the ticks.
                const delivered = matchedDeliveryId ? l.deliveredSerials ?? [] : [];
                const toggleDelivered = (sn: string) => {
                  const on = new Set(serials.map((x) => x.serial));
                  if (on.has(sn)) on.delete(sn); else on.add(sn);
                  const next = delivered.filter((x) => on.has(x)).map((serial) => ({ serial }));
                  setLine(l.key, { serials: next, qty: String(next.length) });
                };

                return [
                  <tr key={l.key} className="vline">
                    <td className="vc-no">{i + 1}</td>
                    <td className="vc-item">
                      {l.orderLineId ? (
                        <span className="vprod" title="On the order — change it there">
                          {item?.photo && <span className="vthumb"><img src={item.photo} alt="" /></span>}
                          <span>
                            <span className="vname" title={[item?.model ?? item?.name ?? "", ...parts.map((x) => x.o)].join(" · ")}>{item?.model ?? item?.name ?? "—"}
                              {parts.length > 0 && <span className="vopts-in"> {parts.map((x) => x.o).join(" · ")}</span>}</span>
                            {item?.code && <span className="vcode">{item.code}</span>}
                            {parts.length === 0 && <span className="vopts">On the order</span>}
                          </span>
                        </span>
                      ) : picking ? (
                        <div className="vpick">
                          <ItemPicker
                            mode="sales"
                            available={availHere}
                            items={items}
                            categories={categories}
                            uoms={uoms}
                            value={l.itemId}
                            onPick={(id) => pickItem(l.key, id)}
                            onCreated={addItem}
                          />
                        </div>
                      ) : (
                        <span className="vprod">
                          {item.photo && <span className="vthumb"><img src={item.photo} alt="" /></span>}
                          <span>
                            {/* Model and its options read as one name: iPhone 16 128 GB · CH/A · Green. */}
                            <span className="vname-row">
                              <span className="vname" title={[item.model ?? item.name, ...parts.map((x) => x.o)].join(" · ")}>{item.model ?? item.name}
                                {parts.length > 0 && <span className="vopts-in"> {parts.map((x) => x.o).join(" · ")}</span>}</span>
                              <Link href={`/items/${item.id}`} target="_blank" rel="noopener noreferrer" className="vopen"
                                title={`Open ${item.code} in a new tab`} aria-label={`Open item ${item.code} in a new tab`}>
                                <ExternalLink size={13} aria-hidden="true" />
                              </Link>
                            </span>
                            <span className="vcode">{item.code}{l.allFree && ` (Free · ${freeBadge})`}</span>
                            <span className={`vavail${short ? " short" : ""}`}>
                              {item.is_stocked ? `${fmt(availFor(l))} available` : "Service"}
                            </span>
                          </span>
                        </span>
                      )}
                      {/* These are the goods an open order is waiting for. */}
                      <AlreadyAwaited
                        lines={l.orderLineId ? [] : awaited.filter((a) => a.item_id === l.itemId)}
                        sales
                        backTo="/sales/new"
                      />
                    </td>
                    <td className="narrow vc-qty" data-label="Qty">
                      <input type="number" min="0" step="any" value={l.qty} aria-label="Quantity"
                        max={(l.sourceLineId || l.orderLineId) && billPart
                          ? l.sourceQty : undefined}
                        readOnly={(!!(l.sourceLineId || l.orderLineId) && !billPart) || delivered.length > 0}
                        title={l.sourceLineId ? "Delivered quantity — billed as it went out" : undefined}
                        style={l.sourceLineId && !billPart
                          ? { background: "var(--line-soft)", cursor: "not-allowed" }
                          : undefined}
                        onChange={(e) => setLine(l.key, { qty: e.target.value })} />
                      <LineUnit item={item} uomId={l.uomId} />
                      {l.sourceLineId && billPart
                       && Number(l.qty) < Number(l.sourceQty) - 0.0001 && (
                        <span className="qtyleft">
                          {fmt(Number(l.sourceQty) - Number(l.qty))} left to bill
                        </span>
                      )}
                    </td>
                    <td className="narrow vc-price" data-label="Unit price">
                      <MoneyInput min="0" value={l.unitPrice} aria-label="Unit price"
                        readOnly={l.allFree || l.agreedPrice != null || (atCost && !!item?.is_stocked)}
                        title={l.allFree ? "Given free" : l.agreedPrice != null
                          ? `Agreed on ${l.orderNo ?? "the order"}`
                          : atCost && item?.is_stocked ? "What it cost you" : undefined}
                        style={l.allFree || l.agreedPrice != null || (atCost && item?.is_stocked)
                          ? { background: "var(--line-soft)", cursor: "not-allowed" }
                          : undefined}
                        onChange={(e) => setLine(l.key, { unitPrice: e.target.value })} />
                      <PerUnit item={item} uomId={l.uomId} />
                    </td>
                    {anyDisc && (
                      <td className="r vc-disc" data-label="Discount">
                        {ownDisc(l) > 0.005 ? (
                          <button type="button" className="vdisc" onClick={() => setEditKey(l.key)} title="See or change the discount">
                            <span>&minus;{fmt(r(ownDisc(l)))}</span>
                            <small>{ownWhy(l)}</small>
                          </button>
                        ) : <span className="subline">&ndash;</span>}
                      </td>
                    )}
                    <td className="r vamount vc-amt" data-label="Amount">{fmt(r(beforeDiscount(l) - ownDisc(l)))}</td>
                    <td className="tight vc-act">
                      {/* Everything a line can carry beyond the four figures —
                          the pack it is sold in, whose stock it is, units given
                          free — kept out of the row until it is wanted. */}
                      <div className="line-acts">
                      <button type="button" className="vicon line-edit" aria-label={`Edit line ${i + 1}`} title="Edit line"
                        onClick={() => setEditKey(l.key)}><Pencil size={15} /></button>
                      <LineRemove onClick={() => removeLine(l.key)} />
                      </div>
                    </td>
                  </tr>,
                  tracked ? (
                    <tr key={`${l.key}-imei`} className="vline-sub">
                      <td className="vc-no" />
                      <td colSpan={cols - 1}>
                        {showInline ? (
                          <span className="vimei">
                            IMEI: <span className="m">{serials[0].serial}</span>
                            <button type="button" className="vicon" aria-label="Copy IMEI"
                              onClick={() => navigator.clipboard?.writeText(serials[0].serial)}><Copy size={14} /></button>
                            <span className="vsep">|</span>
                            <button type="button" className="linkish" onClick={() => toggleImei(l.key)}>Change</button>
                          </span>
                        ) : (
                          <>
                            {/* Once every phone is named the panel folds to one line;
                                until then it is open, and is its own summary. */}
                            {imeiDone && !imeiOpen.includes(l.key) && (
                              <button type="button" className="vimei-sum ok" aria-expanded={false} onClick={() => toggleImei(l.key)}>
                                <Check size={14} aria-hidden="true" />
                                <span className="m vimei-list">{serials.map((s) => s.serial).join(", ")}</span>
                                <span className="linkish">Edit</span>
                              </button>
                            )}
                            {(imeiOpen.includes(l.key) || !imeiDone) && (
                              <SerialEntry
                                label="IMEIs"
                                qty={q}
                                value={serials}
                                suggestions={shelf[`${l.itemId}@${locationId}`]}
                                onChange={(v) => setLine(l.key, { serials: v, qty: String(v.length) })}
                                onDone={imeiOpen.includes(l.key) ? () => toggleImei(l.key) : undefined}
                              />
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  ) : null,
                  item && baskets.includes(l.itemId) && lines.findIndex((x) => x.itemId === l.itemId) === i ? (
                    <tr key={`${l.key}-basket`} className="vline-sub">
                      <td className="vc-no" />
                      <td colSpan={cols - 1}>
                        <BasketLine key={l.itemId} id={l.itemId} name={item.model ?? item.name} locationId={locationId} short={missingOf(l.itemId)} print={printContents} onPrint={setPrintContents} />
                      </td>
                    </tr>
                  ) : null,
                  bp ? (
                    <tr key={`${l.key}-batch`} className="vline-sub">
                      <td className="vc-no" />
                      <td colSpan={cols - 1}>
                        <BatchLine name={item?.model ?? item?.name ?? ""} need={(Number(l.qty) + free) * factorOf(l)} {...bp}
                          packs={item ? packsOf(item).map((p) => ({ code: p.code, factor: p.factor })) : []} base={item?.uom_code ?? ""}
                          onChoose={(batches) => setLine(l.key, { batches })} />
                      </td>
                    </tr>
                  ) : null,
                  delivered.length > 0 ? (
                    <tr key={`${l.key}-billed`} className="vline-sub">
                      <td className="vc-no" />
                      <td colSpan={cols - 1}>
                        <fieldset className="vbilled">
                          <legend>{billPart ? "Phones billed" : `${delivered.length} phone${delivered.length === 1 ? "" : "s"} billed`}</legend>
                          {delivered.map((sn) => (
                            <label key={sn} className="vbilled-imei">
                              <input type="checkbox" checked={serials.some((x) => x.serial === sn)}
                                disabled={!billPart} onChange={() => toggleDelivered(sn)} />
                              <span className="m">{sn}</span>
                            </label>
                          ))}
                        </fieldset>
                      </td>
                    </tr>
                  ) : null,
                  freeRow,
                ];
              })}
            </tbody>
          </table>
        </div>
        {/* Edit line: what a line carries beyond quantity and price, each
            behind its own tick so the table shows it only when it is there. */}
        {(() => {
          const l = lines.find((x) => x.key === editKey);
          if (!l) return null;
          const n = lines.indexOf(l) + 1;
          const item = byId(l.itemId);
          const parts = asVariant(item?.variant) ?? [];
          const disc = l.hasDiscount ?? discountOn(l) > 0;
          const freeOn = l.hasFree ?? (l.allFree || givenFree(l) > 0);
          const freeUnit = (l.uomId && item?.packs?.find((p) => p.uomId === l.uomId)?.code) || item?.uom_code;
          // An order's or a delivery's line keeps its agreed price: only extra units can be free on it.
          const canAllFree = !l.sourceLineId && !l.orderLineId && l.agreedPrice == null && focReasons.length > 0;
          const freeReason = l.focReasonId || (promoReason?.id ?? focReasons[0]?.id ?? "");
          const wholeFree: Partial<Line> = { hasFree: true, allFree: true, focReasonId: freeReason, unitPrice: "0", focQty: "",
            hasDiscount: false, discountPct: "", discountAmt: "" };
          // Charged again: back to the list price.
          const charged: Partial<Line> = l.allFree ? { allFree: false, unitPrice: String(priceFor(l.itemId, l.uomId) || "") } : {};
          const pct = (l.discountMode ?? "PCT") === "PCT";
          const promo = promoFor(l.itemId);
          // Every unit of the product at once, each its own line. Another document's line, or a phone, keeps its one unit.
          const plain = (x: Line) => !x.sourceLineId && !x.orderLineId && x.agreedPrice == null && !!x.allFree === !!l.allFree;
          const own = item && !item.tracks_serial && (item.packs ?? []).length > 0 && plain(l) ? linesOfItem(lines, l.itemId, plain) : [];
          const inUse = own.filter((x) => Number(x.qty) > 0);
          const setUnits = (uomId: string, qty: string, done: boolean) => {
            const next = withUnitQty(lines, own, uomId, qty, done);
            if (!next) {
              const price = l.allFree ? 0 : priceFor(l.itemId, uomId || null);
              const line: Line = { key: Math.max(...lines.map((x) => x.key)) + 1, itemId: l.itemId, qty, uomId: uomId || undefined,
                unitPrice: l.allFree ? "0" : price > 0 ? String(price) : "", discountPct: "", focQty: "", source: defaultSource(l.itemId),
                focReasonId: l.allFree ? l.focReasonId : "", ...(l.allFree ? { allFree: true, hasFree: true } : {}) };
              setLines(together([...lines, line], l.itemId, plain));
              return;
            }
            setLines(next);
            if (!next.some((x) => x.key === l.key)) setEditKey(own.find((x) => x !== l && Number(x.qty) > 0)?.key ?? null);
          };
          const close = () => {
            setEditKey(null);
            if (inUse.length > 0 && inUse.length < own.length) setLines(lines.filter((x) => !own.includes(x) || Number(x.qty) > 0));
            if (giftOnly && !askedGift.current) { askedGift.current = true; setAskGift(true); }
          };
          return (
            <div className="le-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
              <div className="le" role="dialog" aria-modal="true" aria-labelledby="le-title"
                onKeyDown={(e) => {
                  if (e.key === "Escape") close();
                  // Inside the voucher's form: Enter here must not post it.
                  if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") { e.preventDefault(); close(); }
                }}>
                <header className="le-head">
                  <div>
                    <span className="le-eyebrow">Line {n}</span>
                    <h2 id="le-title">{item?.model ?? item?.name ?? "Item"}{parts.length > 0 && <span className="vopts-in"> {parts.map((x) => x.o).join(" · ")}</span>}</h2>
                    {item?.code && <span className="vcode">{item.code}</span>}
                  </div>
                  <button type="button" className="le-x" aria-label="Close" onClick={close}><X size={18} /></button>
                </header>

                <div className="le-body">
                  <div className="le-grid">
                    {own.length > 0 ? <div className="le-field le-units">Quantity and unit price{currency ? ` (${currency})` : ""}
                      <UnitSteppers base={{ code: item!.uom_code }} packs={packsOf(item!)} label={item!.name} qty={(u) => unitQty(own, u)} onSet={setUnits}
                        beside={(u, code) => {
                          const x = own.find((y) => (y.uomId || "") === u);
                          return x ? <><MoneyInput min="0" value={x.unitPrice} readOnly={x.allFree || (atCost && !!item?.is_stocked)} aria-label={`Unit price, ${code}`}
                              onChange={(e) => setLine(x.key, { unitPrice: e.target.value })} /><span className="ust-amt">{fmt(amount(x))}</span></>
                            : <><span className="ust-off">{l.allFree ? 0 : fmt(priceFor(l.itemId, u || null))}</span><span className="ust-amt" /></>;
                        }} />
                    </div> : <>
                    <label className="le-field">Quantity
                      <input type="number" min="0" step="any" value={l.qty} readOnly={!!(l.sourceLineId || l.orderLineId) && !billPart}
                        onChange={(e) => setLine(l.key, { qty: e.target.value })} />
                    </label>
                    <label className="le-field">Unit price{currency ? ` (${currency})` : ""}
                      <MoneyInput min="0" value={l.unitPrice} readOnly={l.allFree || l.agreedPrice != null || (atCost && !!item?.is_stocked)}
                        onChange={(e) => setLine(l.key, { unitPrice: e.target.value })} />
                    </label>
                    {item && (item.packs ?? []).length > 0 && (
                      <div className="le-field">Unit
                        <UnitToggle
                          base={{ uomId: item.base_uom_id ?? "", code: item.uom_code }}
                          packs={packsOf(item)}
                          value={l.uomId ?? ""}
                          onChange={(id: string | null) => setLine(l.key, {
                            uomId: id ?? undefined,
                            // An agreed price stays; a suggested one follows the unit.
                            ...(l.allFree || l.agreedPrice != null ? {} : {
                              unitPrice: String(priceFor(l.itemId, id) || priceInUnit(packsOf(item), l.uomId, id, Number(l.unitPrice) || 0)) }),
                          })}
                          disabled={!!l.sourceLineId || l.agreedPrice != null}
                          label={`Unit for ${item.code}`}
                          qty={Number(l.qty) || 0}
                        />
                      </div>
                    )}
                    </>}
                    {(item?.packs ?? []).length > 0 && (
                      <div className="le-field le-units">How its units fit
                        <PackLadder base={item!.uom_code} packs={packsOf(item!).map((p) => ({ code: p.code, factor: p.factor, price: l.allFree ? 0 : priceFor(l.itemId, p.uomId) || null }))} />
                      </div>
                    )}
                  </div>

                  {!atCost && <>{inUse.length > 1 && (
                    <div className="ust-for">Discount and free goods for
                      <div className="segmented" role="radiogroup" aria-label="Discount and free goods for">
                        {inUse.map((x) => <button key={x.key} type="button" role="radio" aria-checked={x === l} className={`seg${x === l ? " on" : ""}`} onClick={() => setEditKey(x.key)}>
                          {packsOf(item!).find((p) => p.uomId === x.uomId)?.code ?? item!.uom_code}</button>)}
                      </div>
                    </div>
                  )}{!l.allFree && <section className="le-sec">
                    <label className="le-check">
                      <input type="checkbox" checked={disc}
                        onChange={(e) => setLine(l.key, e.target.checked
                          ? { hasDiscount: true, discountMode: l.discountMode ?? "PCT" }
                          : { hasDiscount: false, discountPct: "", discountAmt: "" })} />
                      <span><strong>This item has a discount</strong><small>Taken off this line before the invoice total.</small></span>
                    </label>
                    {disc && (
                      <div className="le-sub">
                        <div className="segmented" role="radiogroup" aria-label="Discount by">
                          <button type="button" role="radio" aria-checked={pct} className={`seg${pct ? " on" : ""}`}
                            onClick={() => setLine(l.key, { discountMode: "PCT" })}>Percentage</button>
                          <button type="button" role="radio" aria-checked={!pct} className={`seg${!pct ? " on" : ""}`}
                            onClick={() => setLine(l.key, { discountMode: "AMT" })}>Amount{currency ? ` (${currency})` : ""}</button>
                        </div>
                        <label className="le-field le-affix">{pct ? "Percent off" : "Amount off"}
                          <span className="le-input">
                            {pct
                              ? <input type="number" min="0" max="100" step="any" value={l.discountPct} placeholder="0" autoFocus
                                  onChange={(e) => setLine(l.key, { discountPct: e.target.value })} />
                              : <MoneyInput min="0" value={l.discountAmt ?? ""} placeholder="0" autoFocus
                                  onChange={(e) => setLine(l.key, { discountAmt: e.target.value })} />}
                            <span className="le-unit">{pct ? "%" : currency || ""}</span>
                          </span>
                        </label>
                        {discountOn(l) > 0 && (
                          <p className="le-note">&minus;{fmt(discountOn(l))}{pct ? "" : ` · ${pctOf(l)}%`} · line comes to {fmt(amount(l))}</p>
                        )}
                      </div>
                    )}
                  </section>}

                  <section className="le-sec">
                    <label className="le-check">
                      <input type="checkbox" checked={freeOn}
                        onChange={(e) => setLine(l.key, !e.target.checked ? { ...charged, hasFree: false, focQty: "" }
                          : canAllFree ? wholeFree : { hasFree: true, focReasonId: freeReason })} />
                      <span><strong>Give free (FOC)</strong><small>Price 0. What it cost you goes to cost of sales, with the rest of this sale.</small></span>
                    </label>
                    {freeOn && (
                      <div className="le-sub">
                        {canAllFree && (
                          <div className="segmented" role="radiogroup" aria-label="What is free">
                            <button type="button" role="radio" aria-checked={!!l.allFree} className={`seg${l.allFree ? " on" : ""}`}
                              onClick={() => setLine(l.key, wholeFree)}>This whole line</button>
                            <button type="button" role="radio" aria-checked={!l.allFree} className={`seg${l.allFree ? "" : " on"}`}
                              onClick={() => setLine(l.key, charged)}>Extra units on top</button>
                          </div>
                        )}
                        {l.allFree
                          ? <p className="le-note">{fmt(Number(l.qty) || 0)} {freeUnit} free at 0 per {freeUnit}. Nothing is charged for this line.</p>
                          : <label className="le-field le-narrow le-affix">Free quantity
                              <span className="le-input">
                                <input type="number" min="0" step="any" value={l.focQty} placeholder="0" autoFocus
                                  onChange={(e) => setLine(l.key, { focQty: e.target.value })} />
                                <span className="le-unit">{freeUnit}</span>
                              </span>
                            </label>}
                        <fieldset className="le-reasons">
                          <legend>Why free</legend>
                          {focReasons.map((r) => (
                            <label key={r.id} className={`le-reason${l.focReasonId === r.id ? " on" : ""}`}>
                              <input type="radio" name={`le-reason-${l.key}`} checked={l.focReasonId === r.id}
                                onChange={() => setLine(l.key, { focReasonId: r.id })} />
                              {r.name}
                            </label>
                          ))}
                        </fieldset>
                      </div>
                    )}
                    {!l.allFree && discountOn(l) > 0 && givenFree(l) > 0 && (
                      <BothNote paid={`${fmt(Number(l.qty) || 0)} ${freeUnit}`} off={pct ? `${l.discountPct}%` : `${fmt(discountOn(l))}${currency ? ` ${currency}` : ""}`}
                        free={`${fmt(givenFree(l))} ${freeUnit}`}
                        onNoDiscount={() => setLine(l.key, { hasDiscount: false, discountPct: "", discountAmt: "" })} onNoFree={() => setLine(l.key, { hasFree: false, focQty: "" })} />
                    )}
                    {item?.is_stocked && !toDeliver && !matchedDeliveryId
                      && takesOf(l) > availFor(l) && (
                      <p className="le-warn">
                        Only {fmt(availFor(l))} available here: {fmt(Number(l.qty) || 0)} {l.allFree ? "free" : "billed"}
                        {freeQty(l) > 0 ? ` + ${fmt(freeQty(l))} free` : ""} needs {fmt(takesOf(l))}.
                      </p>
                    )}
                    {earnedFree(l) > 0 && promo && (
                      <p className="le-note">{promo.name} adds {fmt(earnedFree(l))} free on its own.</p>
                    )}
                    {/* Offers and the member's tier on this line (0271): here, not as table columns. */}
                    {(() => {
                      const pl = pricedFor.get(l.key);
                      if (!pl || (pl.offerDiscountAmount <= 0 && pl.memberDiscountAmount <= 0)) return null;
                      const name = offerRun.lines[chargedLines.indexOf(l)]?.offerName;
                      return (
                        <dl className="le-perks">
                          {pl.offerDiscountAmount > 0 && <><dt>Offer{name ? `: ${name}` : ""}</dt><dd>&minus;{fmt(r(pl.offerDiscountAmount))}</dd></>}
                          {pl.memberDiscountAmount > 0 && <><dt>{customer?.tier_name ?? "Member"} {pl.memberDiscountPct}%</dt><dd>&minus;{fmt(r(pl.memberDiscountAmount))}</dd></>}
                          <dt><b>Charged</b></dt><dd><b>{fmt(r(pl.net))}</b></dd>
                        </dl>
                      );
                    })()}
                  </section></>}

                  {!atCost && !toDeliver && !matchedDeliveryId && anyConsigned && item?.is_stocked && (
                    <section className="le-sec">
                      <span className="le-label">Stock source</span>
                      {(() => {
                          if (!l.itemId || !item?.is_stocked)
                            return <span style={{ color: "var(--muted)" }}>—</span>;
                          const split = splitFor(l.itemId, availFor(l));
                          if (split.consigned.length === 0) {
                            return (
                              <span className="sourcebtn" style={{ cursor: "default", border: 0 }}>
                                <span className="pooldot owned" /> Company-owned
                              </span>
                            );
                          }
                          const pools = poolsFor(split);
                          const chosen = pools.find((p) => p.key === l.source) ?? pools[0];
                          return (
                            <button type="button" className="sourcebtn"
                                    onClick={() => setSourceFor(l.key)}>
                              <span className={`pooldot ${l.source === "OWNED" ? "owned" : "consigned"}`} />
                              <span>{chosen.label.replace("Consignment — ", "")}</span>
                              <span className="avail">{chosen.qty}</span>
                            </button>
                          );
                        })()}
                    </section>
                  )}
                </div>

                <footer className="le-foot">
                  <button type="button" className="btn ghost danger" onClick={() => { removeLine(l.key); close(); }}>Remove line</button>
                  <button type="button" className="btn" onClick={close}>Done</button>
                </footer>
              </div>
            </div>
          );
        })()}
        {onlyFree && (
          <div className="card-body">
            <span className="hint">
              {giftOnly ? <>Everything here is free, so nothing is sold yet.</>
                : <>The goods are free and this invoice bills only the transport. What the goods cost goes to the reason, not to this sale.</>}
            </span>
          </div>
        )}
        {totalFree > 0 && !onlyFree && (
          <div className="card-body">
            <span className="hint">
              {fmt(totalFree)} free unit{totalFree === 1 ? "" : "s"}: nothing is charged, and what
              {totalFree === 1 ? " it" : " they"} cost you goes to cost of sales.
            </span>
          </div>
        )}
      </div>

      <div className="grid2">
        <div className="card paycard">
          <div className="card-head">
            <h2>Payment</h2>
            <span className={`pill ${paymentType === "CASH" && balance <= 0 ? "ok" : "info"}`}>{paymentType === "CASH" ? (balance > 0 ? "Part paid" : "Cash") : paymentType === "COD" ? "Cash on delivery" : "Credit"}</span>
          </div>
          <div className="card-body">
            {(fulfilment || paymentType === "COD") && <div className="row">
              {(fulfilMode === "send" || fulfilMode === "later") && (
                <div className="field">
                  <label htmlFor="collector">Delivered by{fulfilMode === "send" ? " *" : ""}</label>
                  <select id="collector" name="collector" value={collector === "PICKUP" && !theirs ? "" : collector} onChange={(e) => setCollector(e.target.value)}
                    required={fulfilMode === "send"}>
                    <option value="" data-hint>{fulfilMode === "later" ? "Decide when sending" : "Choose…"}</option>
                    {drivers.length > 0 && <optgroup label="Our drivers">{drivers.map((d) => <option key={d.id} value={`D:${d.id}`}>{d.name}</option>)}</optgroup>}
                    {couriers.length > 0 && <optgroup label="Courier companies">{couriers.map((c) => <option key={c.id} value={`C:${c.id}`}>{c.name}</option>)}</optgroup>}
                    {paymentType !== "COD" && fulfilMode === "send" && <option value="PICKUP">Customer&apos;s own transport</option>}
                  </select>
                  <span className="hint">{theirs
                    ? "The customer collects it or sends their own transport, so it is theirs as it leaves."
                    : paymentType !== "COD"
                    ? "Who carries it. Nothing is collected at the door: the customer pays on the invoice's terms."
                    : courier
                    ? "The courier collects and pays in later, under its fee arrangement."
                    : driver ? "The driver hands the cash in to the shop till."
                    : drivers.length + couriers.length === 0 ? "Add drivers under Receivables → Driver cash → Manage drivers, or a partner with Courier ticked."
                    : "One of our drivers, or a courier company."}</span>
                </div>
              )}
              {(() => {
                // A counter sale carries nothing anywhere, so there is no charge to ask
                // about; cash on delivery always goes out with the driver.
                const noCharge = paymentType !== "COD" && (fulfilMode === "counter" || fulfilMode === "match");
                return (
              <div className="field">
                <label htmlFor="delivery_fee">Transport charge to customer</label>
                <MoneyInput id="delivery_fee" name="delivery_fee" min="0"
                  value={noCharge ? "" : fee} onChange={(e) => { if (onlyFeeNow) setTender(tenderRows[0].key, { amount: e.target.value }); setFee(e.target.value); }}
                  placeholder="0" disabled={noCharge} />
                <span className="hint">
                  {paymentType === "COD"
                    ? "What the customer pays for bringing it. Delivery income when the goods are delivered and paid, not before."
                    : fulfilMode === "counter"
                    ? "Nobody carried the goods — the customer took them away."
                    : fulfilMode === "match"
                      ? "Whatever that delivery charged is billed here already."
                      : "Charged for carrying the goods to the customer. Credited to delivery income, not sales, so margin on the products stays honest."}
                </span>
              </div>
                );
              })()}
            </div>}

            {/* Transport paid on the spot and the goods on account: one invoice, part of it paid. */}
            {deliveryFee > 0 && goodsToPay > 0 && paymentType !== "COD" && (
              <div className="paynow">
                <span className="le-label">What is paid now?</span>
                <div className="segmented" role="radiogroup" aria-label="What is paid now?">
                  <button type="button" role="radio" aria-checked={paymentType === "CREDIT"} className={`seg${paymentType === "CREDIT" ? " on" : ""}`}
                    onClick={() => setPaymentType("CREDIT")}>Nothing</button>
                  <button type="button" role="radio" aria-checked={onlyFeeNow} className={`seg${onlyFeeNow ? " on" : ""}`}
                    onClick={() => { setPaymentType("CASH"); setTenders([{ ...tenderRows[0], amount: String(deliveryFee) }]); }}>Only the transport</button>
                  <button type="button" role="radio" aria-checked={paymentType === "CASH" && balance === 0} className={`seg${paymentType === "CASH" && balance === 0 ? " on" : ""}`}
                    onClick={() => { setPaymentType("CASH"); setTenders([{ ...tenderRows[0], amount: null }]); }}>Everything</button>
                </div>
              </div>
            )}
            {paymentType === "COD" ? (
              /* Cash on delivery: nothing is taken now. The driver collects the
                 total at the door; Collected on the invoice posts the receipt. */
              <div className="paycard-note">
                <p>{carrierName ? <strong>{carrierName}</strong> : "The driver or courier"} collects <strong>{fmt(total)}</strong> from{" "}
                  <strong>{customer?.name ?? "the customer"}</strong> at the door. Nothing is owed until then, and the goods are
                  given to them only when it is paid in full: choose <strong>Paid and delivered</strong> on the invoice.
                  {courier ? " The courier then owes it until it pays in, less its fee." : " The driver then hands the cash in to the till."}</p>
              </div>
            ) : paymentType === "CREDIT" ? (
              /* On credit: nothing to fill in. The whole amount goes on the
                 customer's account, due when the header says. */
              <div className="paycard-note">
                <p>The full amount goes on <strong>{customer?.name ?? "the customer"}</strong>&rsquo;s account
                  {dueDate ? <>, due <strong>{day(dueDate)}</strong></> : ""}. Nothing is taken now.
                  Taking part of it now? Choose <strong>Cash</strong> above and type the amount.</p>
                {advAvail > 0 && <p className="adv-onaccount"><Wallet size={14} aria-hidden="true" /> {customer?.name} has <strong>{fmt(advAvail)}</strong> paid in advance. Posting asks whether to use it.</p>}
              </div>
            ) : (
              /* Paid now: in full, or part of it with the rest on account; by one method or several. */
              <div className="tenders">
                <input type="hidden" name="tenders" value={JSON.stringify(payChannels.length > 0
                  ? tenderRows.filter((t) => amountOf(t) > 0).map((t) => ({
                      channelId: payChannelOf(t).id, amount: amountOf(t),
                      reference: payChannelOf(t).kind === "CASH" ? "" : t.reference,
                      accountId: payChannelOf(t).kind === "BANK" ? t.accountId : "",
                    })) : [])} />
                {tenderRows.map((t, i) => {
                  const ch = payChannels.length > 0 ? payChannelOf(t) : null;
                  return (
                    <div className="tender" key={t.key}>
                      <div className="field">
                        <label htmlFor={`tender_by_${t.key}`}>{ch ? "Paid by" : "Into account"}</label>
                        {ch ? (
                          <select id={`tender_by_${t.key}`} value={ch.id}
                            onChange={(e) => setTender(t.key, { channelId: e.target.value, accountId: "", reference: "" })}>
                            {payChannels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                          </select>
                        ) : (
                          <select id={`tender_by_${t.key}`} name="cash_account_id" defaultValue={cashAccounts[0]?.id ?? ""}>
                            {cashAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
                          </select>
                        )}
                        {ch && ch.kind !== "BANK" && <span className="hint">Into {ch.accountName}</span>}
                      </div>
                      <div className="field">
                        <label htmlFor={`tender_amt_${t.key}`}>Amount taken now</label>
                        <MoneyInput id={`tender_amt_${t.key}`} name={ch ? undefined : "cash_in"} min="0"
                          required value={t.amount ?? String(toTake)} onChange={(e) => setTender(t.key, { amount: e.target.value })} />
                      </div>
                      {tenderRows.length > 1 ? (
                        <button type="button" className="ghost tiny tender-x" aria-label={`Remove payment ${i + 1}`}
                          onClick={() => setTenders(tenders.filter((x) => x.key !== t.key))}><X size={14} aria-hidden="true" /></button>
                      ) : <span />}
                      {/* Bank: which of the shop's bank accounts it went into. */}
                      {ch?.kind === "BANK" && (ch.accounts?.length ?? 0) > 0 && (
                        <div className="field">
                          <label htmlFor={`tender_acc_${t.key}`}>Into bank account</label>
                          <select id={`tender_acc_${t.key}`} value={t.accountId || (ch.accountId ?? "")}
                            onChange={(e) => setTender(t.key, { accountId: e.target.value })}>
                            {ch.accounts!.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
                          </select>
                        </div>
                      )}
                      {ch && ch.kind !== "CASH" && amountOf(t) > 0 && (
                        <div className="field">
                          <label htmlFor={`tender_ref_${t.key}`}>Transaction ID</label>
                          <input id={`tender_ref_${t.key}`} maxLength={80} autoComplete="off" required={ch.requiresReference}
                            value={t.reference} onChange={(e) => setTender(t.key, { reference: e.target.value })} />
                        </div>
                      )}
                    </div>
                  );
                })}
                {payChannels.length > 0 && tenderRows.length < 10 && (
                  <button type="button" className="ghost tiny" onClick={addTender}>
                    <Plus size={14} aria-hidden="true" /> Add payment method</button>
                )}
              </div>
            )}

            <div className="paycard-balance">
              <span>{balance > 0 ? `Owed on account${dueDate && paymentType === "CASH" ? `, due ${day(dueDate)}` : ""}`
                : balance < 0 ? "More than the invoice by" : "Nothing owed"}</span>
              <strong className={balance === 0 ? "clear" : "owed"}>{fmt(Math.abs(balance))}</strong>
            </div>
          </div>
        </div>

        {/* The summary, as a two-column grid rather than a row of inline
            spans. The spans were the bug: every label sat immediately after
            whatever figure preceded it, so "Commercial tax" moved along the
            row each time a number grew or shrank a digit. Labels belong in a
            column that does not depend on what is beside them. */}
        <div className="card">
          <div className="card-head"><h2>Invoice summary</h2>
            <span className="page-sub">{currency}</span>
          </div>
          <div className="card-body">
            {/* The posted invoice's rows, in its order (2026-12-02), so the
                bill reads the same before and after posting. */}
            <dl className="summary vsum">
              <dt>Invoice Total <span className="vsum-note">{chargedLines.length} item{chargedLines.length === 1 ? "" : "s"}</span></dt>
              <dd>{fmt(totalBeforeDiscount)}</dd>

              <dt>Item Discount</dt>
              <dd className={itemDiscountTotal > 0 ? "less" : undefined}>{itemDiscountTotal > 0 ? <>&minus;{fmt(r(itemDiscountTotal))}</> : "0"}</dd>

              {(offerTotal > 0 || freeElsewhere.length > 0) && <>
                <dt>Offers{freeElsewhere.length > 0 && <span className="vsum-note">
                  {freeElsewhere.map((e) => `${fmt(e.qty)} × ${byId(e.itemId)?.name ?? "item"} free`).join(", ")}</span>}</dt>
                <dd className={offerTotal > 0 ? "less" : undefined}>{offerTotal > 0 ? <>&minus;{fmt(r(offerTotal))}</> : "0"}</dd>
              </>}

              {!atCost && <><dt className="vsum-entry">
                <label htmlFor="voucher_discount">Voucher Discount</label>
                <span className="disc-entry">
                  <MoneyInput id="voucher_discount" min="0" placeholder="0"
                    value={voucherValue} onChange={(e) => setVoucherValue(e.target.value)} />
                  <select value={voucherKind} aria-label="Voucher discount as" onChange={(e) => setVoucherKind(e.target.value as "amt" | "pct")}>
                    <option value="amt">{currency}</option>
                    <option value="pct">%</option>
                  </select>
                </span>
                <input type="hidden" name="voucher_discount" value={voucherValue} />
                <input type="hidden" name="voucher_discount_kind" value={voucherKind} />
              </dt>
              <dd className={voucherTotal > 0 ? "less" : undefined}>{voucherTotal > 0 ? <>&minus;{fmt(r(voucherTotal))}</> : "0"}</dd></>}

              <dt>Member Discount{customer?.tier_name && memberPct > 0 && <span className="vsum-note">{customer.tier_name} {memberPct}%</span>}</dt>
              <dd className={memberTotal > 0 ? "less" : undefined}>{memberTotal > 0 ? <>&minus;{fmt(r(memberTotal))}</> : "0"}</dd>

              <dt>Delivery Amount</dt>
              <dd>{fmt(deliveryFee)}</dd>

              {taxable.length > 0 && (
                <>
                  <dt>
                    <label htmlFor="ct">Commercial tax <span className="vsum-note">on goods</span></label>
                    <select id="ct" value={taxCodeId} aria-label="Commercial tax"
                            onChange={(e) => setTaxCodeId(e.target.value)}>
                      {zeroRated && <option value={zeroRated.id}>None</option>}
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
                    <label className="check">
                      <input type="checkbox" name="price_includes_tax" checked={inclusive}
                             onChange={(e) => setInclusive(e.target.checked)} />
                      Prices include tax
                    </label>
                  </dt>
                  <dd />
                </>
              )}

              {taxable.length === 0 && <><dt>Commercial tax <span className="vsum-note">No tax on this sale</span></dt><dd>0</dd></>}

              <dt className="grand">Net Amount</dt>
              <dd className="grand">{fmt(total)}</dd>

              {/* What has been paid, under what is owed. */}
              <dt>Advance Pay {advAvail > 0 && <span className="vsum-note">{fmt(advAvail)} available, asked on posting</span>}</dt>
              <dd>{advAnswer === "1" ? fmt(advUse) : "0"}</dd>

              <dt>Paid Amount <span className="vsum-note">from Payment</span></dt>
              <dd>{fmt(cashAmount)}</dd>

              <dt>Balance due</dt>
              <dd>{fmt(Math.max(0, r(total - cashAmount - (advAnswer === "1" ? advUse : 0))))}</dd>
            </dl>
          </div>
        </div>
      </div>

      {/* Its own row. Payment and the summary are the pair answering "what
          does the customer owe, and how are they paying it"; the voucher's
          history is a different question and was being squeezed into a
          third column of a two-column grid. */}
      <section>
        <div className="card">
          {/* Two tabs, the tab names the heading: what this customer
              already owes, and what promotions are running. */}
          <div className="card-head vtabs-head">
            <div className="vtabs" role="tablist" aria-label="Voucher information">
              <button type="button" role="tab" aria-selected={tab === "invoices"} className={tab === "invoices" ? "on" : ""}
                onClick={() => setTab("invoices")}>Invoices <span className="vtabs-n">{customerInvoices.length}</span></button>
              <button type="button" role="tab" aria-selected={tab === "promotions"} className={tab === "promotions" ? "on" : ""}
                onClick={() => setTab("promotions")}>Promotions <span className="vtabs-n">{promotions.length}</span></button>
            </div>
            {tab === "invoices" && customerInvoices.length > 0 && (
              <span className="page-sub">Already owes <strong className="num">{fmt(customerOwes)}</strong></span>
            )}
          </div>

          {tab === "invoices" ? (
            <div className="tablewrap vtabs-body">
              <table>
                <thead>
                  <tr><th>Invoice</th><th>Due</th><th className="r">Outstanding</th><th>Age</th></tr>
                </thead>
                <tbody>
                  {customerInvoices.map((i) => (
                    <tr key={i.document_id}>
                      <td className="code">{i.doc_no}</td>
                      <td className="code">{day(i.due_date)}</td>
                      <td className="r">{fmt(Number(i.outstanding))}</td>
                      <td>
                        <span className={`pill ${i.aging_bucket === "CURRENT" ? "ok" : "overdue"}`}>
                          {i.aging_bucket === "CURRENT" ? "Current" : i.aging_bucket}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {customerInvoices.length === 0 && (
                    <tr><td colSpan={4} className="empty">
                      {customerId ? "Nothing outstanding for this customer" : "Choose a customer"}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="tablewrap vtabs-body">
              <table>
                <thead>
                  <tr><th>Code</th><th>Promotion</th><th>Applies to</th><th className="r">Benefit</th></tr>
                </thead>
                <tbody>
                  {promotions.map((p) => (
                    <tr key={p.id}>
                      <td className="code">{p.code}</td>
                      <td className="wrap">{p.name}</td>
                      <td>{p.kind === "BUNDLE" ? "Bundle" : p.item_code ?? p.group_name ?? "All items"}{p.members_only ? " · members" : ""}</td>
                      <td className="r">
                        {p.kind === "PCT_OFF" ? `${Number(p.discount_pct)}%`
                          : p.kind === "AMOUNT_OFF" ? `−${fmt(Number(p.amount_off))} each`
                          : p.kind === "BUNDLE" ? fmt(Number(p.bundle_price))
                          : `${Number(p.buy_qty)}+${Number(p.free_qty)}`}
                      </td>
                    </tr>
                  ))}
                  {promotions.length === 0 && (
                    <tr><td colSpan={4} className="empty">No active promotions</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

        </div>
      </section>

      {/* The prices on this bill came from an order, and are held to it. Said
          once under the table rather than repeated on every line, and it
          offers the way to change them rather than only naming the rule. */}
      {agreedFrom && agreedFrom.orderId && (
        <p className="hint" style={{ marginTop: "0.5rem" }}>
          Prices are the ones {agreedFrom.orderNo} agreed. To change what the
          customer is charged,{" "}
          <Link href={backHere(agreedFrom.orderId)}>
            correct the agreed price on {agreedFrom.orderNo}
          </Link>{" "}
          — it carries into this bill, and both keep their number with the
          reason on the record.
        </p>
      )}

      {costError && shortages.length === 0 && <div className="alert">{costError}</div>}
      {shortages.length > 0 && atCost && (
        <div className="alert">
          <strong>Not enough stock</strong> of {shortages.map((l) => byId(l.itemId)?.code).join(", ")}. The price is what the goods cost,
          so they have to be in stock first: lower the quantity, or receive them.
        </div>
      )}
      {shortages.length > 0 && !atCost && (
        <div className="alert">
          <strong>Not enough stock</strong> of{" "}
          {shortages.map((l) => `${byId(l.itemId)?.code} (${fmt(takenOf(l.itemId))} needed, ${fmt(Math.max(0, onHandHere(l.itemId)))} here)`).join(", ")}.
          Lower the quantity, <Link href="/purchases/receive">receive the goods</Link>, or{" "}
          <Link href="/inventory/transfer/new">transfer them here</Link> first.
          {shortages.some((l) => baskets.includes(l.itemId)) && <> Whoever looks after stock can bundle more on the <Link href="/inventory/baskets">Gift baskets</Link> page.</>}
          {fulfilment && <> To promise goods that have not come yet, make a <Link href="/sales/orders/new">sales order</Link>.</>}
        </div>
      )}

      {cashTooMuch && (
        <div className="alert">The payments add up to {fmt(-balance)} more than the invoice total. Lower one of them.</div>
      )}

      {/* The customer's standing, stated before it is a problem rather than
          only when posting refuses. A limit nobody can see until they are
          stopped by it teaches nothing. */}
      {standing && !overLimit && onAccount > 0 && (
        <div className="hintbar">
          {customer?.name} may owe {fmt(creditLimit as number)}. Owed now{" "}
          {fmt(exposure)}
          {Number(standing.unbilled_deliveries) > 0 && (
            <> (including {fmt(Number(standing.unbilled_deliveries))} delivered, not yet billed)</>
          )}
          ; this sale leaves {fmt(wouldOwe)} — {fmt((creditLimit as number) - wouldOwe)} to spare.
        </div>
      )}

      {overLimit && !overLimitOk && (
        <div className="alert">
          <strong>Over the credit limit.</strong> {customer?.name} may owe{" "}
          {fmt(creditLimit as number)} and already owes {fmt(exposure)}
          {Number(standing?.unbilled_deliveries ?? 0) > 0 && (
            <> (including {fmt(Number(standing?.unbilled_deliveries ?? 0))} delivered and unbilled)</>
          )}
          . On account this sale adds {fmt(addsToCredit)}, leaving{" "}
          {fmt(wouldOwe)} — {fmt(wouldOwe - (creditLimit as number))} over.
          <div style={{ marginTop: "0.6rem" }}>
            Take payment now to bring it under, or approve going over:{" "}
            <button type="button" className="ghost tiny"
                    onClick={() => setOverLimitOk(true)}>
              Approve and say why
            </button>
          </div>
        </div>
      )}

      {overLimit && overLimitOk && (
        <div className="alert">
          <strong>Approved:</strong> this sale takes {customer?.name} past their
          limit, to {fmt(wouldOwe)} against {fmt(creditLimit as number)}.
          <div className="field" style={{ marginTop: "0.6rem" }}>
            <label htmlFor="credit_override_reason">Why is it allowed?</label>
            <input
              id="credit_override_reason"
              name="credit_override_reason"
              type="text"
              value={overLimitWhy}
              onChange={(e) => setOverLimitWhy(e.target.value)}
              placeholder="Owner approved — cheque collected on delivery"
            />
            <span className="hint">
              Kept on the invoice for good. Posting refuses an approval with no reason.
            </span>
          </div>
          <button type="button" className="ghost tiny" onClick={() => setOverLimitOk(false)}>
            Undo
          </button>
        </div>
      )}

      {overLimit && overLimitOk && (
        <input type="hidden" name="allow_over_credit_limit" value="true" />
      )}


      {sourceFor !== null && (() => {
        const line = lines.find((x) => x.key === sourceFor);
        const item = line ? byId(line.itemId) : null;
        return (
          <StockSourceDialog
            open
            itemLabel={item ? `${item.code} · ${item.name}` : "item"}
            pools={poolsFor(line ? splitFor(line.itemId, availFor(line)) : undefined)}
            value={line?.source ?? "OWNED"}
            onPick={(key) => setLine(sourceFor, { source: key })}
            onClose={() => setSourceFor(null)}
          />
        );
      })()}

      <AdvanceDialog
        open={askAdvance}
        title={<>{customer?.name} has {fmt(advAvail)} paid in advance</>}
        rows={[
          { label: "This invoice leaves owing", amount: balance },
          { label: `Advance on account for ${customer?.name ?? "the customer"}`, amount: advAvail },
          { label: "Use the advance now", amount: advUse, strong: true },
          { label: "Still owed after", amount: r(balance - advUse) },
        ]}
        note={<>The advance pays {fmt(advUse)} of this invoice{advAvail - advUse > 0.005 ? <>; {fmt(advAvail - advUse)} stays on account for the next one</> : ""}. No money moves: it was received already.</>}
        primary="Use advance and post"
        onPrimary={() => postWith("1")}
        secondary="Post without it"
        onSecondary={() => postWith("0")}
        onCancel={() => setAskAdvance(false)}
      />

      <GiftDialog open={askGift} canGive={canGiveFree} transport={fulfilment} onGive={goGiveFree} onStay={() => setAskGift(false)} />

      <ReservedDialog
        open={askPromised}
        shortfalls={promised}
        onCancel={() => setAskPromised(false)}
      />

      {imeiShort.length > 0 && (
        <p className="hint low" role="status">
          Choose the IMEI of each phone before posting:{" "}
          {imeiShort.map((l) => `${items.find((i) => i.id === l.itemId)?.code} ${(l.serials ?? []).length}/${l.qty}`).join(", ")}
        </p>
      )}
      {total === 0 && !onlyFree && lines.some((l) => l.allFree) && lines.every((l) => !l.itemId || l.allFree) && (
        <p className="hint low" role="status">
          Every line is free, so there is nothing to invoice. Add an item that is charged
          {fulfilment && <>, or give the goods on <Link href="/sales/deliver/new">a new delivery</Link></>}.
        </p>
      )}
      {batchPlans.short.length > 0 && (
        <p className="hint low" role="status">{tb("blocked", { items: batchPlans.short.map((l) => byId(l.itemId)?.code).join(", ") })}</p>
      )}
      {/* The document's commands, at the foot and kept in view — the same
          place on every purchase and sales document. */}
      <div className="actions form-commit">
        <button
          type={giftOnly || askFirst || (advUse > 0 && !advAnswer) ? "button" : "submit"}
          onClick={
            giftOnly ? () => setAskGift(true)
              : askFirst ? askFirst
              : advUse > 0 && !advAnswer ? () => setAskAdvance(true)
              : undefined
          }
          disabled={pending || (!giftOnly && (total === 0 || cashTooMuch || imeiShort.length > 0 || batchPlans.short.length > 0
            || costWaiting || !!costError || shortages.length > 0))}>
          {pending ? "Posting…" : costWaiting ? "Reading purchase prices…" : "Post invoice"}
        </button>
        {saveDraft && (
          <button type="submit" formAction={draftFormAction} className="btn ghost"
                  formNoValidate disabled={savingDraft || pending}>
            {savingDraft ? "Saving…" : draftId ? "Update draft" : "Save as draft"}
          </button>
        )}
        {saveDraft && draftId && <DraftDelete draftId={draftId} />}
        <span className="page-sub">
          {lines.filter((l) => l.itemId).length} item{lines.filter((l) => l.itemId).length === 1 ? "" : "s"}
          {lines.some((l) => (l.serials ?? []).length) && ` · ${lines.reduce((n, l) => n + (l.serials ?? []).length, 0)} phones selected`}
          {savedAt && <span style={{ color: "var(--ok)" }}> · Draft saved {savedAt}</span>}
        </span>
      </div>
    </form>
    </>
  );
}
