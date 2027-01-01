"use client";

import { linesOfItem, unitQty, withUnitQty } from "@/lib/unit-lines";
import { LineUnit, UnitSteppers, priceInUnit, startLine, type Pack } from "./unit-toggle";
import { TillNet, TILL_NET_FAIL } from "./till-net";
import { Fragment, useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import {
  ScanLine, X, Minus, Plus, Trash2, Gift, ChevronDown, ShoppingCart, SlidersHorizontal,
  Store, TriangleAlert, Smartphone, Tablet, Laptop, Watch, Headphones, Fan, CreditCard, Wrench, Package,
} from "lucide-react";
import { tillGet, tillSet, nextTillNo, QUEUE_EVENT } from "@/lib/till-store";
import { lookupKeys } from "@/lib/imei";
import type { ReceiptData } from "@/lib/receipt-config";
import { posReceiptKitAction, type ReceiptKit, posSearchAction, posUnitsAction, posUnitsHereAction, posPostSale, posReceiptAction, tillConsigned, posCustomerAction, posGiftCardAction, type PosSale } from "@/lib/pos-actions";
import { applyOffers, type Offer } from "@/lib/offers";
import type { ConsignedHere } from "@/lib/consignment-rule";
import type { ReceiptView } from "@/lib/receipt";
import { PosSaleDone } from "./pos-sale-done";
import { PosNavToggle } from "./pos-nav";
import { PosFilters } from "./pos-filters";
import { PosUnitPicker, PosAddedConfirm } from "./pos-unit-picker";
import type { SellableItem, ScannedUnit } from "@/lib/phone";
import { money } from "@/lib/format";
import { priceLines, type VolumeBand } from "@/lib/discount";
import { postedAmount, tender, splitTender, fmtCents, exactText, quickAmounts } from "@/lib/pos-cash";
import type { Channel } from "@/lib/payment-channels";
import {
  computeFacets, filterItems, reconcile, emptySelection, clearFilters, cardState, variantLine, SHELF_LIMIT,
  type Selection,
} from "@/lib/pos-facets";
import { useTranslations } from "next-intl";
import { scans } from "@/lib/barcode";
import { MoneyInput } from "./money-input";

type Loc = { id: string; name: string; branch: string | null };
type Opt = { id: string; name: string; code?: string; tier?: string | null };
/** A picked customer as the till sees them (0271): tier, points, their price level's prices. */
type Member = Awaited<ReturnType<typeof posCustomerAction>>;
type Tax = { id: string; code: string; name: string; rate: number };
/** One channel for the whole sale, several (split), or nothing now (on account). */
type Mode = "PAY" | "CREDIT" | "SPLIT";
type SplitRow = { channelId: string; amount: string; reference: string };

type Line = {
  key: string; itemId: string; name: string; variant: string | null; photo: string | null;
  tracksSerial: boolean; serial: string | null; qty: number; onHand: number;
  unitPrice: number; discountPct: number; taxCodeId: string; warrantyMonths: number | null;
  unitCost?: number;
  /** For a quantity discount band scoped to a category. */
  itemGroupId: string | null;
  /** Given free: not charged, still leaves the shelf. The reason says why. */
  focReasonId: string | null;
  /** The unit sold in (a can, a foot) and what the item offers; none for a phone. */
  uomId?: string | null;
  packs?: Pack[];
  base?: { uomId: string; code: string };
  listPrice?: number | null;
  /** A consignor's units (0262): whose, and why the line goes against the shop's rule. */
  consignorId?: string | null;
  owner?: string | null;
  sourceReason?: string;
  /** The price before any customer level (0271), to go back to; and whether the cashier typed one. */
  retailPrice?: number;
  manualPrice?: boolean;
  /** A free item claimed under a buy-and-get offer (0271). */
  promotionId?: string | null;
};
/** Stock units in one of the line's unit: 1 unless it is sold in a pack. */
const facOf = (l: Line) => (l.uomId ? l.packs?.find((p) => p.uomId === l.uomId)?.factor ?? 1 : 1);

const newKey = () => crypto.randomUUID();
/** What kind of thing a card is, by its type, for a product with no photo. */
const TYPE_ICON: [RegExp, typeof Package][] = [
  [/phone/i, Smartphone], [/ipad|tablet/i, Tablet], [/mac|laptop|notebook/i, Laptop], [/watch/i, Watch],
  [/earbud|audio|airpod|headphone|speaker/i, Headphones], [/fan/i, Fan], [/sim/i, CreditCard], [/service|charge/i, Wrench],
];
const typeIcon = (type: string | null) => {
  const Icon = TYPE_ICON.find(([re]) => re.test(type ?? ""))?.[1] ?? Package;
  return <Icon size={22} strokeWidth={1.6} />;
};
const maskImei = (s: string) => (s.length > 8 ? `${s.slice(0, 4)}•••••${s.slice(-3)}` : s);
/** Cards drawn at a time: a shelf of thousands is not thousands of nodes. */
const PAGE = 30;

export function PosTill(props: {
  /** Who is at the till: a sale kept offline is sent only by them. */
  cashierId: string; cashierName: string;
  locations: Loc[]; customers: Opt[]; salesmen: Opt[]; taxCodes: Tax[];
  /** Active payment channels, keyed by stock location, as its branch maps them. */
  channels: Record<string, Channel[]>;
  focReasons: Opt[];
  /** Discount bands in force today, the ones the server will apply. */
  volumeDiscounts: VolumeBand[];
  /** Offers in force today (0271); the server applies the same ones. */
  offers: Offer[];
  showCost: boolean; discountCeiling: number | null; defaultSalesman: string | null;
}) {
  const noTax = props.taxCodes.find((t) => t.code === "NONE")?.id ?? props.taxCodes[0]?.id ?? "";
  const defaultFoc = props.focReasons.find((r) => /promo/i.test(r.name))?.id ?? props.focReasons[0]?.id ?? null;

  const [locationId, setLocationId] = useState(props.locations[0]?.id ?? "");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<SellableItem[]>([]);
  const tr = useTranslations("pos");
  const tq = useTranslations("posTill");
  const [loaded, setLoaded] = useState(false);
  // Browse filters: the category, and whatever its variants offer.
  const [sel, setSel] = useState<Selection>(emptySelection);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [shownCount, setShownCount] = useState(PAGE);
  const [picking, setPicking] = useState<{ item: SellableItem; units: ScannedUnit[] } | null>(null);
  // Units just put on the sale from the picker: the confirmation shows them.
  const [added, setAdded] = useState<{ item: SellableItem; imeis: string[] } | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  /** The voucher discount on the whole sale, opened from the slip. */
  const [voucher, setVoucher] = useState<{ open: boolean; kind: "pct" | "amt"; value: string }>({ open: false, kind: "pct", value: "" });
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [partnerId, setPartnerId] = useState("");
  // The picked customer's membership and level prices (0271), and the points and cards paying part of the sale.
  const [member, setMember] = useState<Member>(null);
  const [usePoints, setUsePoints] = useState(false);
  const [cards, setCards] = useState<{ code: string; amount: number; balance: number }[]>([]);
  const [cardEntry, setCardEntry] = useState<{ open: boolean; code: string; busy: boolean }>({ open: false, code: "", busy: false });
  /** A buy-and-get offer whose free unit is being picked from the IMEI picker. */
  const [pendingOffer, setPendingOffer] = useState<string | null>(null);
  const [salesmanId, setSalesmanId] = useState(props.defaultSalesman ?? "");
  const [inclusive, setInclusive] = useState(true);
  const [mode, setMode] = useState<Mode>("PAY");
  const [channelId, setChannelId] = useState("");
  const [reference, setReference] = useState("");
  const [bankAccount, setBankAccount] = useState("");
  const [received, setReceived] = useState("");
  const [split, setSplit] = useState<SplitRow[]>([]);
  // The channels this location's branch takes; cash first, the default. Bank
  // asks which bank account, defaulting to the method's own.
  const channels = props.channels[locationId] ?? [];
  const usable = channels.filter((c) => c.accountId);
  const cashChannel = usable.find((c) => c.kind === "CASH");
  const channel = usable.find((c) => c.id === channelId) ?? cashChannel ?? usable[0];
  const byId = (id: string) => channels.find((c) => c.id === id);
  const freshSplit = (): SplitRow[] => [
    { channelId: cashChannel?.id ?? usable[0]?.id ?? "", amount: "", reference: "" },
    { channelId: usable.find((c) => c.kind !== "CASH")?.id ?? usable[0]?.id ?? "", amount: "", reference: "" },
  ];
  const [message, setMessage] = useState<{ kind: "error" | "ok"; text: string; id?: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  // The sale just posted, with its receipt, while the popup is open.
  const [done, setDone] = useState<{ view: ReceiptView; logoUrl: string | null } | null>(null);
  const [attempt, setAttempt] = useState(newKey);
  const [busy, start] = useTransition();
  // True only while a sale is being posted (busy is also true while the shelf loads).
  const [saving, setSaving] = useState(false);
  const scan = useRef<HTMLInputElement>(null);
  // Set the instant Complete sale is pressed, before React has re-rendered
  // with the button disabled: a second click in that gap must not post again.
  const posting = useRef(false);
  const searched = useRef(false);

  const taxRate = (id: string) => props.taxCodes.find((t) => t.id === id)?.rate ?? 0;
  /** Consigned units on this shelf, per item, with whose go first (0262). */
  const [consigned, setConsigned] = useState<Record<string, ConsignedHere[]>>({});

  // Every unit on the shelf here, for scanning and picking without internet.
  const shelfUnits = useRef<(ScannedUnit & { device_serial?: string | null })[]>([]);
  // The whole shelf at this location, once: filtering never asks the server again.
  // Each load is kept on this computer; without internet the last one is sold from.
  const loadShelf = async () => {
    const key = `shelf:${locationId}`;
    try {
      const [r, c, u] = await Promise.all([posSearchAction(locationId, ""), tillConsigned(locationId).catch(() => ({})), posUnitsHereAction(locationId)]);
      setConsigned(c);
      setItems(r.items);
      shelfUnits.current = u;
      // Never with costs: whoever uses this computer next could read them.
      void tillSet(key, { items: r.items, consigned: c, units: u.map(({ unit_cost: _c, ...rest }) => rest), at: Date.now() });
      // The receipt it prints, kept for a sale made offline; the logo with it (app/pos/sw).
      posReceiptKitAction(locationId).then((k) => {
        void tillSet(`receipt:${locationId}`, k);
        if (k.logoUrl) void fetch(k.logoUrl).catch(() => {});
      }).catch(() => {});
    } catch {
      dispatchEvent(new Event(TILL_NET_FAIL));
      const kept = await tillGet<{ items: SellableItem[]; consigned: Record<string, ConsignedHere[]>; units: typeof shelfUnits.current; at: number }>(key);
      if (kept) {
        setConsigned(kept.consigned);
        setItems(kept.items);
        shelfUnits.current = kept.units;
        flash("ok", tr("net.keptShelf", { time: new Date(kept.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) }));
      } else flash("error", tr("net.noShelf"));
    }
    setLoaded(true);
    searched.current = false;
  };
  useEffect(() => {
    setLoaded(false);
    start(async () => { await loadShelf(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationId]);

  // A scanner types where the cursor is: if the cashier has clicked away from
  // the search box, the first character brings them back to it.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest("input, textarea, select, [contenteditable]") || t.closest("[role=dialog]"))) return;
      scan.current?.focus();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);

  // ------------------------------------------------------------ browsing --
  const eff = useMemo(() => ({ ...sel, q }), [sel, q]);
  // On the shelf counts the consignor's units too (0262); the shop's own stays on items.
  const shelf = useMemo(() => items.map((i) => {
    const t = (consigned[i.id] ?? []).reduce((a, c) => a + c.qty, 0);
    return t ? { ...i, on_hand: i.on_hand + t } : i;
  }), [items, consigned]);
  const facets = useMemo(() => computeFacets(shelf, eff), [shelf, eff]);
  const shown = useMemo(() => filterItems(shelf, eff), [shelf, eff]);
  const truncated = items.length >= SHELF_LIMIT;
  // The chosen category stays on the bar even when nothing in it matches now.
  const pills = sel.type && !facets.types.some((t) => t.type === sel.type)
    ? [...facets.types, { type: sel.type, count: 0 }] : facets.types;

  const pickType = (type: string) => {
    setSel((s) => reconcile(items, { ...s, type }));
    setShownCount(PAGE);
  };
  const setFilters = (s: Selection) => { setSel(s); setShownCount(PAGE); };

  // --------------------------------------------------------------- offers --
  // The same offer rules the server posts with (lib/offers.ts, 0271).
  const offerRun = useMemo(() => applyOffers(lines.map((l) => ({
    itemId: l.itemId, itemGroupId: l.itemGroupId, qty: l.qty * facOf(l), unitPrice: l.unitPrice / facOf(l),
    free: !!l.focReasonId, claim: l.promotionId ?? null,
  })), props.offers, member?.tier ? { rank: member.tier.rank } : null), [lines, props.offers, member]);

  /** The price a line sells at for this customer: their level's, else the shop's. */
  const priceFor = (itemId: string, retail: number) => member?.prices?.[itemId] ?? retail;
  // A customer picked or cleared: their tier, points and level prices, and the lines repriced.
  useEffect(() => {
    let live = true;
    setUsePoints(false);
    (partnerId ? posCustomerAction(partnerId, locationId) : Promise.resolve(null)).then((m) => {
      if (!live) return;
      setMember(m);
      setLines((ls) => ls.map((l) => (l.focReasonId || l.manualPrice || l.uomId ? l
        : { ...l, unitPrice: m?.prices?.[l.itemId] ?? l.retailPrice ?? l.unitPrice })));
    }).catch(() => live && setMember(null));
    return () => { live = false; };
  }, [partnerId, locationId]);

  // --------------------------------------------------------------- totals --
  // Priced with the same function and bands the server posts with, so the
  // amount taken at the counter is the amount the invoice asks for — a
  // volume discount the till did not know about would overcharge the cash.
  const totals = useMemo(() => {
    let sub = 0, disc = 0, net = 0, tax = 0, cost = 0, freeValue = 0, freeQty = 0, units = 0;
    const charged = lines.filter((l) => !l.focReasonId);
    const v = voucher.open ? Math.max(0, Number(voucher.value) || 0) : 0;
    const priced = priceLines(charged.map((l) => ({
      itemId: l.itemId, itemGroupId: l.itemGroupId, qty: l.qty, baseQty: l.qty,
      unitPrice: l.unitPrice, discountPct: l.discountPct, discountAmount: null,
      offerAmount: offerRun.lines[lines.indexOf(l)]?.amount ?? 0, offerId: offerRun.lines[lines.indexOf(l)]?.offerId ?? null,
      memberPct: member?.tier?.discountPct ?? 0,
    })), props.volumeDiscounts, 0, voucher.kind === "pct" ? { pct: v } : { amount: v });
    let volume = 0, offer = 0, memberOff = 0;
    const offerNames = new Set<string>();
    const earned = new Set<string>();
    for (const l of lines) {
      units += l.qty;
      cost += (l.unitCost ?? 0) * l.qty;
      if (l.focReasonId) { freeValue += l.qty * l.unitPrice; freeQty += l.qty; }
    }
    charged.forEach((l, i) => {
      const p = priced.lines[i];
      sub += p.gross; disc += p.itemDiscountAmount;
      offer += p.offerDiscountAmount; memberOff += p.memberDiscountAmount;
      if (p.offerDiscountAmount > 0) offerNames.add(offerRun.lines[lines.indexOf(l)]?.offerName ?? "");
      volume += p.volumeDiscountAmount + p.invoiceDiscountAmount;
      if (p.volumeDiscountName) earned.add(`${p.volumeDiscountName} ${p.volumeDiscountPct}%`);
      const r = taxRate(l.taxCodeId) / 100;
      const lineNet = inclusive ? p.net / (1 + r) : p.net;
      net += lineNet; tax += inclusive ? p.net - lineNet : p.net * r;
    });
    if (priced.invoiceBand) earned.add(`${priced.invoiceBand.name} ${Number(priced.invoiceBand.discount_pct)}%`);
    // The voucher sits in the lines' invoice-wide share with any band; shown on its own row.
    volume -= priced.voucher;
    const afterLines = sub - disc - offer - memberOff - volume;
    return { sub, disc, volume, offer, memberOff, offerNames: [...offerNames].filter(Boolean).join(", "),
             voucher: priced.voucher, voucherPct: afterLines > 0 ? (priced.voucher / afterLines) * 100 : 0,
             earned: [...earned].join(", "), net, tax, total: net + tax,
             cost, freeValue, freeQty, units, priced: priced.lines };
  }, [lines, inclusive, props.taxCodes, props.volumeDiscounts, voucher, offerRun, member]);

  // Points and gift cards pay first (0271); the payment method takes what is left.
  const cardsPaid = cards.reduce((s, c) => s + c.amount, 0);
  const pointsPaid = usePoints && member?.tier ? Math.max(0, Math.min(Math.floor(member.points), Math.floor(totals.total - cardsPaid))) : 0;
  const due = Math.max(0, totals.total - cardsPaid - pointsPaid);

  const flash = (kind: "error" | "ok", text: string, id?: string) => setMessage({ kind, text, id });

  // ---------------------------------------------------------------- cart --
  const unitLine = (u: ScannedUnit, item?: SellableItem): Line => ({
    key: newKey(), itemId: u.item_id, name: item?.model ?? u.item_name, variant: (item && variantLine(item)) || null,
    photo: item?.photo ?? null, tracksSerial: true, serial: u.imei, qty: 1, onHand: 1,
    unitPrice: priceFor(u.item_id, item?.price ?? 0), retailPrice: item?.price ?? 0, discountPct: 0, taxCodeId: noTax, itemGroupId: item?.item_group_id ?? null,
    warrantyMonths: item?.warranty_months ?? null, unitCost: u.unit_cost, focReasonId: null,
  });
  /** Units picked for a buy-and-get offer go on free, under the offer. */
  const freeUnder = (ls: Line[], offerId: string | null) => (offerId
    ? ls.map((l) => ({ ...l, focReasonId: defaultFoc, promotionId: offerId })) : ls);
  /** Why a unit cannot go on this sale, or null: the checks every way of adding a unit shares. */
  const unitProblem = (u: ScannedUnit, taken: Set<string>): string | null => {
    if (taken.has(u.imei)) return tr("unitOnSale", { imei: u.imei });
    if (u.status !== "IN_STOCK") return tr("unitStatus", { imei: u.imei, status: u.status.toLowerCase().replace(/_/g, " ") });
    if (u.location_id !== locationId) return tr("unitElsewhere", { imei: u.imei, location: u.location_name });
    return null;
  };

  // One scanned unit goes straight on.
  const addUnit = (u: ScannedUnit, item?: SellableItem) => {
    const why = unitProblem(u, new Set(lines.map((l) => l.serial ?? "")));
    if (why) return flash("error", why);
    setLines((ls) => [...ls, ...freeUnder([unitLine(u, item)], pendingOffer)]);
    setPendingOffer(null);
    setPicking(null);
    setMessage(null);
    scan.current?.focus();
  };

  // Several chosen in the picker: each is checked as a scanned one would be.
  const addUnits = (picked: ScannedUnit[], item: SellableItem) => {
    const taken = new Set(lines.map((l) => l.serial ?? ""));
    const ok: ScannedUnit[] = [], bad: string[] = [];
    for (const u of picked) {
      const why = unitProblem(u, taken);
      if (why) bad.push(why); else { ok.push(u); taken.add(u.imei); }
    }
    if (ok.length > 0) setLines((ls) => [...ls, ...freeUnder(ok.map((u) => unitLine(u, item)), pendingOffer)]);
    setPendingOffer(null);
    setPicking(null);
    if (bad.length > 0) flash("error", bad.length > 1 ? tr("andMore", { first: bad[0], n: bad.length - 1 }) : bad[0]);
    else setMessage(null);
    if (ok.length > 0) setAdded({ item, imeis: ok.map((u) => u.imei) });
    else scan.current?.focus();
  };

  const addItem = async (item: SellableItem, uomId: string | null = null) => {
    if (item.tracks_serial) {
      const units = (await posUnitsAction(item.id, locationId).catch(() => shelfUnits.current.filter((u) => u.item_id === item.id)))
        .filter((u) => u.status === "IN_STOCK" && !lines.some((l) => l.serial === u.imei));
      setPicking({ item, units });
      return;
    }
    setLines((ls) => {
      // Whose units (0262): the consignor's first unless the shop or their
      // agreement says the shop's own; the other owner once the first runs out.
      const ownStock = item.is_stocked === false ? 9999 : (items.find((x) => x.id === item.id)?.on_hand ?? item.on_hand);
      const inCart = (cid: string | null) => ls.filter((l) => l.itemId === item.id && !l.focReasonId && (l.consignorId ?? null) === cid)
        .reduce((a, l) => a + l.qty * fac(l), 0);
      const c = (consigned[item.id] ?? [])[0];
      const theirLeft = c ? c.qty - inCart(c.consignorId) : 0;
      const ownLeft = ownStock - inCart(null);
      const owner = c && theirLeft > 0 && (c.first === "CONSIGNOR" || ownLeft <= 0) ? c : null;
      const cid = owner?.consignorId ?? null;
      // A box and a loose piece of the same product are two lines; so are the shop's and a consignor's.
      const same = ls.find((l) => l.itemId === item.id && !l.tracksSerial && !l.focReasonId && (l.uomId ?? null) === uomId && (l.consignorId ?? null) === cid);
      if (same) return ls.map((l) => (l === same ? { ...l, qty: Math.min(l.qty + 1, Math.max(l.onHand / fac(l), 1)) } : l));
      const st = startLine(item, priceFor(item.id, item.price ?? 0), { uomId });
      return [...ls, {
        key: newKey(), itemId: item.id, name: item.model, variant: variantLine(item) || null, photo: item.photo,
        consignorId: cid, owner: owner?.name ?? null,
        // A service has no stock: any quantity may be sold.
        tracksSerial: false, serial: null, qty: 1, onHand: owner ? owner.qty : ownStock,
        unitPrice: st.price, retailPrice: item.price ?? 0, discountPct: 0, taxCodeId: noTax, itemGroupId: item.item_group_id,
        warrantyMonths: item.warranty_months, focReasonId: null,
        ...((item.packs ?? []).length ? { packs: item.packs, base: { uomId: item.base_uom_id, code: item.uom_code },
                                          listPrice: item.price, uomId: st.uomId } : {}),
      }];
    });
    setMessage(null);
  };

  // Enter: an exact IMEI, serial, barcode or SKU goes straight onto the sale, whatever
  // filters are on. Anything else is just words, which already narrow the
  // shelf as they are typed — unless the shelf was too big to load whole.
  const search = (term: string) => start(async () => {
    const t = term.trim();
    if (!t) return;
    // Without internet: the units and products kept on this computer.
    const r = await posSearchAction(locationId, t).catch(() => {
      dispatchEvent(new Event(TILL_NET_FAIL));
      const keys = lookupKeys(t);
      return { units: shelfUnits.current.filter((u) => keys.includes(u.imei) || (!!u.imei2 && keys.includes(u.imei2)) || u.device_serial === t), items };
    });
    if (r.units.length === 1) {
      const unit = r.units[0];
      addUnit(unit, r.items.find((i) => i.id === unit.item_id) ?? items.find((i) => i.id === unit.item_id));
      setQ("");
      return;
    }
    if (r.units.length === 0 && /^\d{14,16}$/.test(t)) {
      flash("error", tr("noUnit", { imei: t }));
      return;
    }
    // A barcode or SKU code naming exactly one product adds it.
    const lower = t.toLowerCase();
    const flat = t.replace(/[^A-Za-z0-9]/g, "").toLowerCase();
    const byBarcode = r.items.filter((i) => scans(i, t) || i.code.toLowerCase() === lower
      || (flat.length >= 3 && (i.parts ?? []).includes(flat)));
    if (byBarcode.length === 1) { await addItem(byBarcode[0]); setQ(""); return; }
    // A box's own barcode adds one box (0214).
    const packed = r.items.find((i) => (i.packs ?? []).some((p) => p.barcode === t));
    if (packed) { await addItem(packed, (packed.packs ?? []).find((p) => p.barcode === t)!.uomId); setQ(""); return; }
    if (truncated) { setItems(r.items); searched.current = true; }
  });

  const typed = (v: string) => {
    setQ(v);
    setShownCount(PAGE);
    // Words cleared after a server search of a big shelf: the whole shelf again.
    if (!v && searched.current) start(async () => { await loadShelf(); });
  };

  /** The free item an offer earned (0271): straight on, or picked by IMEI. */
  const addFree = (s: { offerId: string; itemId: string; qty: number }) => {
    const item = items.find((i) => i.id === s.itemId);
    if (!item) return flash("error", tr("offerItemMissing"));
    if (item.tracks_serial) { setPendingOffer(s.offerId); void addItem(item); return; }
    setLines((ls) => [...ls, {
      key: newKey(), itemId: item.id, name: item.model, variant: variantLine(item) || null, photo: item.photo,
      tracksSerial: false, serial: null, qty: s.qty, onHand: item.is_stocked === false ? 9999 : item.on_hand,
      unitPrice: item.price ?? 0, retailPrice: item.price ?? 0, discountPct: 0, taxCodeId: noTax, itemGroupId: item.item_group_id,
      warrantyMonths: item.warranty_months, focReasonId: defaultFoc, promotionId: s.offerId,
    }]);
  };

  const another = (itemId: string) => { const it = items.find((i) => i.id === itemId); if (it) void addItem(it); };

  const setLine = (key: string, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const removeLine = (key: string) => setLines((ls) => ls.filter((l) => l.key !== key));
  const fac = facOf;
  const step = (l: Line, by: number) => {
    const next = l.qty + by;
    if (next <= 0) return removeLine(l.key);
    setLine(l.key, { qty: Math.min(next, Math.max(l.onHand / fac(l), 1)) });
  };
  /** One product's units side by side on its first line, never more than the shelf holds. */
  const sideOf = (l: Line) => linesOfItem(lines, l.itemId, (x) => !!x.packs && !x.tracksSerial && !x.focReasonId && (x.consignorId ?? null) === (l.consignorId ?? null));
  const room = (l: Line, side: Line[], uomId: string) => Math.floor((l.onHand - side.reduce((t, x) => t + ((x.uomId ?? "") === uomId ? 0 : x.qty * fac(x)), 0))
    / (l.packs?.find((p) => p.uomId === uomId)?.factor ?? 1) + 1e-6);
  const setUnits = (l: Line, side: Line[], uomId: string, typed: string, done: boolean) => {
    const qty = String(Math.max(0, Math.min(Math.floor(Number(typed) || 0), room(l, side, uomId))));
    const next = withUnitQty(lines, side, uomId, qty, done);
    if (next) { setLines(done && qty === "0" && side.length === 1 ? lines.filter((x) => x !== side[0]) : next); return; }
    const line: Line = { ...l, key: newKey(), qty: Number(qty), uomId: uomId || null, discountPct: 0, manualPrice: undefined,
      unitPrice: priceInUnit(l.packs!, l.uomId, uomId || null, l.unitPrice, l.listPrice ?? null) };
    const at = lines.indexOf(side[side.length - 1]) + 1;
    setLines([...lines.slice(0, at), line, ...lines.slice(at)]);
  };
  const clearCart = () => {
    if (!confirmClear) { setConfirmClear(true); window.setTimeout(() => setConfirmClear(false), 3500); return; }
    setLines([]); setVoucher({ open: false, kind: "pct", value: "" }); setEditing(null); setOpen(new Set()); setConfirmClear(false); setMessage(null);
    setCards([]); setUsePoints(false);
    scan.current?.focus();
  };

  const chargedOf = (l: Line) => (l.focReasonId ? 0 : l.qty * l.unitPrice * (1 - l.discountPct / 100));
  const groups = useMemo(() => {
    const m = new Map<string, Line[]>();
    for (const l of lines) {
      // Units of one product show their own lines: only phones, one line each, are folded.
      const k = l.packs?.length && !l.tracksSerial ? l.key : `${l.itemId}:${l.focReasonId ? "free" : "paid"}`;
      m.set(k, [...(m.get(k) ?? []), l]);
    }
    return [...m.entries()].map(([key, ls]) => ({ key, lines: ls }));
  }, [lines]);

  const payments = (): PosSale["payments"] => {
    // The sale's own total, whatever cash was handed over: change is not booked.
    const total = postedAmount(due);
    switch (mode) {
      case "PAY": return channel ? [{ channelId: channel.id, amount: total, reference: reference.trim() || null,
        accountId: channel.kind === "BANK" ? bankAccount || channel.accountId : null }] : [];
      case "CREDIT": return [];
      // Cash posts only what is still due; the rest of it is change.
      case "SPLIT": return split
        .map((p, i) => ({ channelId: p.channelId, amount: splitCalc.postedCents[i] / 100, reference: p.reference.trim() || null }))
        .filter((p) => p.amount > 0);
    }
  };

  const customerName = props.customers.find((c) => c.id === partnerId)?.name ?? tr("walkIn");
  const splitCalc = useMemo(
    () => splitTender(due, split.map((p) => ({ cash: byId(p.channelId)?.kind === "CASH", amount: p.amount }))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [due, split, channels]);
  const payingCash = mode === "PAY" && channel?.kind === "CASH";
  const tend = useMemo(() => tender(due, received), [due, received]);
  // Change comes from cash only, never from a wallet or card.
  const change = payingCash ? tend.changeCents : mode === "SPLIT" ? splitCalc.changeCents : 0;

  // What stops Complete sale, said in words — each is a check the server also
  // makes; the till says it first.
  const issues = useMemo(() => {
    const out: string[] = [];
    if (lines.length === 0) return out;
    const unpriced = lines.filter((l) => !l.focReasonId && !(l.unitPrice > 0));
    if (unpriced.length > 0) {
      out.push(tr("needPrice", { names: [...new Set(unpriced.map((l) => l.name))].join(", ") }));
    }
    if (props.discountCeiling != null && totals.voucherPct > props.discountCeiling + 1e-9) {
      out.push(tr("voucherCeiling", { pct: props.discountCeiling }));
    }
    if (mode === "CREDIT" && !partnerId) out.push(tr("creditNeedsCustomer"));
    if (mode === "PAY") {
      if (!channel) out.push(tr("tender.noChannels"));
      else if (channel.requiresReference && !reference.trim()) out.push(tr("tender.referenceRequired", { name: channel.name }));
    }
    if (mode === "SPLIT") {
      if (splitCalc.overCents > 0) out.push(tr("tender.overpaid"));
      else if (!partnerId && splitCalc.remainingCents > 0) out.push(tr("walkInPaysFull"));
      split.forEach((p, i) => {
        const c = byId(p.channelId);
        if (splitCalc.postedCents[i] > 0 && c?.requiresReference && !p.reference.trim()) {
          out.push(tr("tender.referenceRequired", { name: c.name }));
        }
      });
    }
    if (offerRun.problem) out.push(offerRun.problem);
    if (cardsPaid > totals.total + 0.005) out.push(tr("cardsOver"));
    if (payingCash && tend.invalid) out.push(tr("cashInvalid"));
    else if (payingCash && tend.shortCents > 0) out.push(tr("cashShort", { amount: fmtCents(tend.shortCents) }));
    return [...new Set(out)];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, mode, partnerId, splitCalc, tend, totals.total, totals.voucherPct, props.discountCeiling, tr, channel, reference, split, payingCash, offerRun, cardsPaid]);

  const post = () => {
    if (posting.current || issues.length > 0 || lines.length === 0) return;
    posting.current = true;
    setSaving(true);
    start(async () => {
      try {
        setMessage(null);
        const sale: PosSale = {
          locationId, partnerId: partnerId || null, salesmanId: salesmanId || null,
          priceIncludesTax: inclusive, memo: null,
          attempt,
          lines: lines.map((l) => ({
            itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice, discountPct: l.focReasonId ? 0 : l.discountPct, uomId: l.uomId ?? null,
            taxCodeId: l.taxCodeId || null, serials: l.serial ? [l.serial] : [], warrantyMonths: l.warrantyMonths,
            focReasonId: l.focReasonId, promotionId: l.focReasonId ? l.promotionId ?? null : null,
            consignorId: l.consignorId ?? null, sourceReason: l.sourceReason?.trim() || null,
          })),
          points: pointsPaid > 0 ? pointsPaid : null,
          giftCards: cards.map((c) => ({ code: c.code, amount: c.amount })),
          voucher: totals.voucher > 0 ? (voucher.kind === "pct" ? { pct: Number(voucher.value) } : { amount: Number(voucher.value) }) : null,
          payments: payments(),
        };
        const r = await posPostSale(sale).catch(() => null);
        // No answer: kept on this computer under the same attempt key, and sent
        // when the line is back. If it did reach the server, sending it again
        // is answered with that sale, so it is never posted twice.
        if (!r) {
          dispatchEvent(new Event(TILL_NET_FAIL));
          // Points, gift cards and credit need balances only the server holds.
          const paid = sale.payments.reduce((a, p) => a + Math.round(p.amount * 100), 0);
          if (mode === "CREDIT" || pointsPaid > 0 || cards.length > 0 || paid < Math.round(postedAmount(due) * 100)) return flash("error", tr("offline.notAllowed"));
          const no = await nextTillNo();
          const key = `outbox:${attempt}`;
          const kept = no && await tillSet(key, {
            key, no, at: Date.now(), total: postedAmount(due), customer: customerName, state: "waiting", owner: props.cashierId,
            sale: { ...sale, offline: { soldAt: new Date().toISOString(), no, tierKnown: !!member, cashierId: props.cashierId } },
          });
          if (!kept) return flash("error", tr("noConnection"));
          dispatchEvent(new Event(QUEUE_EVENT));
          // What it sold leaves the shelf this till sells from offline, here and on the computer.
          const soldImeis = new Set(lines.map((l) => l.serial).filter(Boolean));
          const less = new Map<string, number>();
          for (const l of lines) if (!l.consignorId) less.set(l.itemId, (less.get(l.itemId) ?? 0) + l.qty * fac(l));
          const nextItems = items.map((i) => (less.has(i.id) ? { ...i, on_hand: i.on_hand - less.get(i.id)! } : i));
          shelfUnits.current = shelfUnits.current.filter((u) => !soldImeis.has(u.imei));
          setItems(nextItems);
          const shelf = await tillGet<Record<string, unknown>>(`shelf:${locationId}`);
          if (shelf) void tillSet(`shelf:${locationId}`, { ...shelf, items: nextItems, units: shelfUnits.current.map(({ unit_cost: _c, ...u }) => u) });
          flash("ok", tr("offline.saved", { no }));
          // The shop's own receipt, numbered by the till, from the layout kept here.
          const kit = await tillGet<ReceiptKit>(`receipt:${locationId}`);
          if (kit) setDone({ view: { ...kit, data: offlineReceipt(no, sale.payments) }, logoUrl: kit.logoUrl });
          resetSale();
          return;
        }
        if (!r.ok) {
          if (r.newAttempt) setAttempt(newKey());
          return flash("error", r.error);
        }
        // The popup is the confirmation. If the receipt cannot be read back the
        // sale still stands, so fall back to the line at the top rather than say nothing.
        const receipt = await posReceiptAction(r.id).catch(() => null);
        // The template may say not to open the sheet: the line at the top, with
        // its print link, is the confirmation then.
        if (receipt && receipt.view.config.general.showAfterSale) setDone(receipt);
        else flash("ok", tr("salePosted", { no: r.docNo }), r.id);
        resetSale();
        await loadShelf().catch(() => {});
      } finally {
        posting.current = false;
        setSaving(false);
      }
    });
  };

  /**
   * The receipt of a sale kept offline, read from the cart the way
   * lib/receipt.ts › getReceipt reads a posted sale, so the slip matches the
   * one the server would print. Numbered by the till (T…), not the server.
   */
  const offlineReceipt = (no: string, paidWith: PosSale["payments"]): ReceiptData => {
    const now = new Date();
    const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const until = (months: number) => { const d = new Date(now); d.setMonth(d.getMonth() + months); return d.toISOString().slice(0, 10); };
    const charged = lines.filter((l) => !l.focReasonId);
    const paid = paidWith.map((p) => ({ name: byId(p.channelId)?.name ?? "", amount: p.amount }));
    let discount = 0, voucherOff = 0;
    const rows = lines.map((l, i) => {
      const at = charged.indexOf(l), p = at >= 0 ? totals.priced[at] : null;
      const r = taxRate(l.taxCodeId) / 100;
      if (p) { discount += p.itemDiscountAmount + p.volumeDiscountAmount + p.offerDiscountAmount + p.memberDiscountAmount; voucherOff += p.invoiceDiscountAmount; }
      return {
        lineNo: i + 1, productName: l.name, itemName: l.name, variant: l.variant,
        qty: l.qty, unit: l.packs?.length ? l.packs.find((u) => u.uomId === l.uomId)?.code ?? l.base?.code : null,
        unitPrice: l.unitPrice, discountPct: l.focReasonId ? 0 : l.discountPct,
        // Before the voucher, as the server's slip shows it.
        amount: p ? (p.net + p.invoiceDiscountAmount) * (inclusive ? 1 : 1 + r) : 0,
        imeis: l.serial ? [l.serial] : [], warrantyMonths: l.warrantyMonths ?? null,
        warrantyEnd: l.warrantyMonths ? until(l.warrantyMonths) : null,
        freeReason: l.focReasonId ? props.focReasons.find((f) => f.id === l.focReasonId)?.name ?? "Free" : null,
        perks: p ? [p.offerDiscountAmount > 0.005 ? offerRun.lines[i]?.offerName ?? "Offer" : null,
          p.memberDiscountAmount > 0.005 ? `Member ${member?.tier?.discountPct ?? 0}%` : null].filter(Boolean).join(" · ") || null : null,
      };
    });
    return {
      docNo: no, version: 1, status: "POSTED", date,
      time: now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
      customer: customerName, salesman: props.salesmen.find((s) => s.id === salesmanId)?.name ?? null, cashier: props.cashierName,
      paymentMethod: [...new Set(paid.map((p) => p.name))].join(" + "),
      net: totals.net, tax: totals.tax, total: totals.total,
      subtotal: totals.sub, discount, voucher: voucherOff,
      freeCount: totals.freeQty, freeValue: totals.freeValue,
      lines: rows, paid, onAccount: 0,
    };
  };

  /** A clean till for the next customer. */
  const resetSale = () => {
    setLines([]);
    setVoucher({ open: false, kind: "pct", value: "" });
    setEditing(null);
    setOpen(new Set());
    setPartnerId("");
    setCards([]);
    setUsePoints(false);
    setMode("PAY");
    setChannelId("");
    setReference("");
    setReceived("");
    setSplit([]);
    setAttempt(newKey());
    scan.current?.focus();
  };

  const closeDone = () => { setDone(null); scan.current?.focus(); };
  const here = props.locations.find((l) => l.id === locationId) ?? props.locations[0];

  // ------------------------------------------------------------ rendering --
  /** Whose units a line takes (0262): a tap switches owner; against the shop's rule it asks why. */
  const ownerChip = (l: Line) => {
    const c = (consigned[l.itemId] ?? [])[0];
    const ownStock = items.find((i) => i.id === l.itemId)?.on_hand ?? 0;
    const preferred = c.first === "CONSIGNOR" ? c.consignorId : null;
    const off = (l.consignorId ?? null) !== preferred;
    const toggle = () => setLines((ls) => ls.map((x) => (x.key !== l.key ? x : x.consignorId
      ? { ...x, consignorId: null, owner: null, onHand: ownStock, qty: Math.min(x.qty, Math.max(ownStock, 1)) }
      : { ...x, consignorId: c.consignorId, owner: c.name, onHand: c.qty, qty: Math.min(x.qty, Math.max(c.qty, 1)) })));
    return (
      <div className="pos3-owner">
        <button type="button" onClick={toggle} className={l.consignorId ? "theirs" : "own"} title={tr("ownSwitch")}>
          {l.consignorId ? tr("ownTheirs", { name: l.owner ?? c.name, n: c.qty }) : tr("ownOwn", { n: ownStock })}<span aria-hidden="true"> ⇄</span>
        </button>
        {off && <input value={l.sourceReason ?? ""} maxLength={200} aria-label={tr("ownWhyLabel")} placeholder={tr("ownWhy")}
          onChange={(e) => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, sourceReason: e.target.value } : x)))} />}
      </div>
    );
  };

  const renderLine = (l: Line) => {
    const side = l.packs?.length && l.base && !l.tracksSerial && !l.focReasonId ? sideOf(l) : [];
    const charged = chargedOf(l);
    const isOpen = editing === l.key;
    const noPrice = !l.focReasonId && !(l.unitPrice > 0);
    return (
      <div className={`pos3-line${l.focReasonId ? " free" : ""}`} key={l.key}>
        {l.photo && <span className="pos3-line-img"><img src={l.photo} alt="" /></span>}
        <div className="pos3-line-main">
          <div className="pos3-line-top">
            <div>
              <div className="pos3-line-name">{l.name}</div>
              <div className="pos3-line-sub">
                {[l.variant, l.serial ? `IMEI ${maskImei(l.serial)}` : null].filter(Boolean).join(" · ")}
              </div>
              {!l.tracksSerial && (consigned[l.itemId] ?? []).length > 0 && ownerChip(l)}
            </div>
            <button type="button" className="pos3-bin" aria-label={tr("remove", { name: `${l.name}${l.serial ? ` ${l.serial}` : ""}` })}
              onClick={() => removeLine(l.key)}><Trash2 size={15} /></button>
          </div>
          <div className="pos3-line-row">
            {l.tracksSerial ? (
              <span className="pos3-qty-one">{tr("oneUnit")}</span>
            ) : side[0] === l ? (
              <UnitSteppers base={l.base!} packs={l.packs!} label={l.name} qty={(u) => unitQty(side, u)} max={(u) => room(l, side, u)}
                onSet={(u, q, done) => setUnits(l, side, u, q, done)} />
            ) : side.length > 0 ? (
              <span className="ust-more">{l.qty} <LineUnit item={{ packs: l.packs!, uom_code: l.base!.code }} uomId={l.uomId} /></span>
            ) : (
              <span className="pos3-stepper" role="group" aria-label={tr("qtyOf", { name: l.name })}>
                <button type="button" aria-label={tr("oneLess")} onClick={() => step(l, -1)}><Minus size={13} /></button>
                <span aria-live="polite">{l.qty}</span>
                <button type="button" aria-label={tr("oneMore")} onClick={() => step(l, 1)}
                  disabled={(l.qty + 1) * fac(l) > l.onHand}><Plus size={13} /></button>
              </span>
            )}
            <span className="pos3-line-price">
              {side[0] === l && side.length > 1 && <span className="ust-more pos3-line-of">{l.qty} <LineUnit item={{ packs: l.packs!, uom_code: l.base!.code }} uomId={l.uomId} /></span>}
              {l.focReasonId ? (
                <><s>{money(l.qty * l.unitPrice)}</s> <strong className="pos3-free">{tr("free")}</strong></>
              ) : noPrice ? (
                <strong className="pos3-nopr">{tr("noPrice")}</strong>
              ) : (
                <>{l.discountPct > 0 && <s>{money(l.qty * l.unitPrice)}</s>} <strong>{money(charged)}</strong></>
              )}
            </span>
          </div>
          {side.length === 0 && !!l.packs?.length && <div className="pos3-line-unit"><LineUnit item={{ packs: l.packs, uom_code: l.base?.code }} uomId={l.uomId} /></div>}
          <div className="pos3-line-tools">
            <button type="button" className={`pos3-tool${l.focReasonId ? " on" : ""}`}
              disabled={props.focReasons.length === 0} aria-pressed={!!l.focReasonId}
              onClick={() => setLine(l.key, { focReasonId: l.focReasonId ? null : defaultFoc })}>
              <Gift size={13} aria-hidden="true" /> {l.focReasonId ? tr("freeShort") : tr("makeFree")}
            </button>
            <button type="button" className="pos3-tool" aria-expanded={isOpen}
              onClick={() => setEditing(isOpen ? null : l.key)}>
              {noPrice ? tr("setPrice") : tr("edit")} <ChevronDown size={13} aria-hidden="true" />
            </button>
            {l.tracksSerial && (
              <button type="button" className="pos3-tool" onClick={() => another(l.itemId)}>
                <Plus size={13} aria-hidden="true" /> {tr("addAnother")}
              </button>
            )}
          </div>
          {l.focReasonId && (
            <select className="pos3-reason" aria-label={tr("whyFree")} value={l.focReasonId}
              onChange={(e) => setLine(l.key, { focReasonId: e.target.value })}>
              {props.focReasons.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          )}
          {isOpen && (
            <div className="pos3-edit">
              {l.serial && <span className="pos3-edit-imei">IMEI <span className="m">{l.serial}</span></span>}
              {l.packs && (
                <label>{tq("qty")}<input type="number" min={0} step="any" value={l.qty}
                  onChange={(e) => setLine(l.key, { qty: Number(e.target.value) || 0 })} /></label>
              )}
              <label>{tr("price")}<MoneyInput min={0} value={l.unitPrice} autoFocus={noPrice}
                onChange={(e) => setLine(l.key, { unitPrice: Number(e.target.value) || 0, manualPrice: true })} /></label>
              {!l.focReasonId && (
                <label>{tr("discountPct")}<input type="number" min={0} max={props.discountCeiling ?? 100} value={l.discountPct}
                  onChange={(e) => setLine(l.key, { discountPct: Number(e.target.value) || 0 })} /></label>
              )}
              <label>{tr("tax")}<select value={l.taxCodeId} onChange={(e) => setLine(l.key, { taxCodeId: e.target.value })}>
                {props.taxCodes.map((t) => <option key={t.id} value={t.id}>{t.code}</option>)}
              </select></label>
              <label>{tr("warrantyMo")}<input type="number" min={0} value={l.warrantyMonths ?? ""}
                onChange={(e) => setLine(l.key, { warrantyMonths: e.target.value === "" ? null : Number(e.target.value) })} /></label>
              {props.showCost && l.unitCost != null && (
                <span className="subline pos3-edit-wide">{tr("margin", { amount: money(charged - l.unitCost * l.qty) })}</span>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  /** One IMEI inside a grouped entry: its own price, free flag and removal. */
  const renderUnitRow = (l: Line, n: number, base: Line) => {
    const charged = chargedOf(l);
    const isOpen = editing === l.key;
    const noPrice = !l.focReasonId && !(l.unitPrice > 0);
    // The price is said only where it differs from the entry's own, so the IMEI keeps its room.
    const oddPrice = !!l.focReasonId || noPrice || l.discountPct > 0 || l.unitPrice !== base.unitPrice;
    return (
      <div className={`pos3-urow${l.focReasonId ? " free" : ""}`} key={l.key}>
        <div className="pos3-urow-main">
          <span className="pos3-urow-n">{n}</span>
          <span className="m pos3-urow-imei">{l.serial}</span>
          {oddPrice && (
            <span className="pos3-urow-price">
              {l.focReasonId ? <strong className="pos3-free">{tr("free")}</strong>
                : noPrice ? <strong className="pos3-nopr">{tr("noPrice")}</strong>
                : <>{l.discountPct > 0 && <s>{money(l.unitPrice)}</s>} {money(charged)}</>}
            </span>
          )}
          <button type="button" className={`pos3-icon${l.focReasonId ? " on" : ""}`} aria-pressed={!!l.focReasonId}
            aria-label={l.focReasonId ? tr("makeChargeable", { imei: l.serial ?? "" }) : tr("giveFree", { imei: l.serial ?? "" })} title={l.focReasonId ? tr("freeTapToCharge") : tr("makeFree")}
            disabled={props.focReasons.length === 0}
            onClick={() => setLine(l.key, { focReasonId: l.focReasonId ? null : defaultFoc })}><Gift size={14} /></button>
          <button type="button" className="pos3-icon" aria-expanded={isOpen} aria-label={tr("editPriceOf", { imei: l.serial ?? "" })} title={tr("edit")}
            onClick={() => setEditing(isOpen ? null : l.key)}><ChevronDown size={14} className={isOpen ? "up" : ""} /></button>
          <button type="button" className="pos3-icon bad" aria-label={tr("remove", { name: l.serial ?? "" })} title={tr("removeImei")}
            onClick={() => removeLine(l.key)}><X size={14} /></button>
        </div>
        {l.focReasonId && (
          <select className="pos3-reason" aria-label={tr("whyFree")} value={l.focReasonId}
            onChange={(e) => setLine(l.key, { focReasonId: e.target.value })}>
            {props.focReasons.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        )}
        {isOpen && (
          <div className="pos3-edit">
            <label>{tr("price")}<MoneyInput min={0} value={l.unitPrice} autoFocus={noPrice}
              onChange={(e) => setLine(l.key, { unitPrice: Number(e.target.value) || 0, manualPrice: true })} /></label>
            {!l.focReasonId && (
              <label>{tr("discountPct")}<input type="number" min={0} max={props.discountCeiling ?? 100} value={l.discountPct}
                onChange={(e) => setLine(l.key, { discountPct: Number(e.target.value) || 0 })} /></label>
            )}
            <label>{tr("tax")}<select value={l.taxCodeId} onChange={(e) => setLine(l.key, { taxCodeId: e.target.value })}>
              {props.taxCodes.map((x) => <option key={x.id} value={x.id}>{x.code}</option>)}
            </select></label>
            <label>{tr("warrantyMo")}<input type="number" min={0} value={l.warrantyMonths ?? ""}
              onChange={(e) => setLine(l.key, { warrantyMonths: e.target.value === "" ? null : Number(e.target.value) })} /></label>
            {props.showCost && l.unitCost != null && (
              <span className="subline pos3-edit-wide">{tr("margin", { amount: money(charged - l.unitCost) })}</span>
            )}
          </div>
        )}
      </div>
    );
  };

  const quick = useMemo(() => quickAmounts(tend.dueCents), [tend.dueCents]);

  return (
    <div className="pos3-page">
      {done && <PosSaleDone view={done.view} logoUrl={done.logoUrl} onClose={closeDone} />}
      {picking && (
        <PosUnitPicker item={picking.item} units={picking.units}
          onAdd={(picked) => addUnits(picked, picking.item)}
          onClose={() => { setPicking(null); scan.current?.focus(); }} />
      )}
      {added && (
        <PosAddedConfirm item={added.item} imeis={added.imeis} cartUnits={totals.units}
          onContinue={() => { setAdded(null); scan.current?.focus(); }}
          onViewCart={() => { setAdded(null); document.getElementById("pos-cart")?.scrollIntoView({ behavior: "smooth", block: "start" }); }} />
      )}

      <div className="pos3-top">
        <div className="page-head hero">
          <h1 className="pos-title"><PosNavToggle />{tr("title")}</h1>
        </div>
        <TillNet userId={props.cashierId} />
        {/* Where the sale is made: chosen when there are several, shown when
              a cashier has only their own branch, so the till always says where. */}
          <label className="pos3-branch">
            <Store size={20} aria-hidden="true" />
            <span className="pos3-branch-text">
              <b>{here?.branch ?? here?.name}</b>
              <small>{here?.branch ? here.name : tr("sellingFrom")}</small>
            </span>
            {props.locations.length > 1 && (
              <>
                <ChevronDown size={16} aria-hidden="true" />
                <select aria-label={tr("sellingFrom")} value={locationId}
                  onChange={(e) => { setLocationId(e.target.value); setPicking(null); }}>
                  {props.locations.map((l) => (
                    <option key={l.id} value={l.id}>{l.branch ? `${l.branch} · ${l.name}` : l.name}</option>
                  ))}
                </select>
              </>
            )}
          </label>
      </div>

      <div className="pos3">
        <section className="pos3-shelf" aria-label={tr("products")}>
          {message && (
            <div className={message.kind === "error" ? "alert" : "alert ok"} role={message.kind === "error" ? "alert" : "status"}>
              {message.text}
              {message.id && <> · <Link href={`/pos/receipt/${message.id}`} target="_blank">{tr("printReceipt")}</Link></>}
            </div>
          )}

          <div className="pos3-searchrow">
            <form className="pos3-search" onSubmit={(e) => { e.preventDefault(); search(q); }} role="search">
              <ScanLine size={22} aria-hidden="true" />
              <input ref={scan} autoFocus value={q} onChange={(e) => typed(e.target.value)} autoComplete="off"
                inputMode="search" enterKeyHint="search"
                placeholder={tr("searchPlaceholder")}
                aria-label={tr("searchLabel")} />
              {q && (
                <button type="button" className="pos3-x" aria-label={tr("clearSearch")} onClick={() => { typed(""); scan.current?.focus(); }}>
                  <X size={16} />
                </button>
              )}
            </form>
            <div className="pos3-bar-right">
              <button type="button" className="pos3-filter-btn" aria-expanded={filtersOpen} aria-controls="pos3-filters"
                onClick={() => setFiltersOpen((o) => !o)}>
                <SlidersHorizontal size={16} aria-hidden="true" /> {tr("filters")}
                {facets.active > 0 && <span className="pf-count">{facets.active}</span>}
              </button>
              <label className="pos3-instock">
                <input type="checkbox" role="switch" checked={sel.inStockOnly} onChange={(e) => setFilters({ ...sel, inStockOnly: e.target.checked })} />
                {tr("inStockOnly")}
              </label>
            </div>
          </div>

          <div className="pos3-bar">
            <div className="pos3-pills" role="group" aria-label={tr("category")}>
              <button type="button" className="pos3-pill" aria-pressed={!sel.type} onClick={() => pickType("")}>{tr("allTypes")}</button>
              {pills.map((t) => (
                <button type="button" key={t.type} className="pos3-pill" aria-pressed={sel.type === t.type}
                  onClick={() => pickType(t.type)}>{t.type}</button>
              ))}
            </div>
          </div>

          <div className={`pos3-work${filtersOpen ? " with-filters" : ""}`}>
            {filtersOpen && (
              <div id="pos3-filters" className="pos3-filter-col">
                <PosFilters facets={facets} sel={sel} total={shown.length} onChange={setFilters} onType={pickType} />
              </div>
            )}

            <div className="pos3-results">
              <p className="pos3-count" aria-live="polite">
                {loaded ? tr("productCount", { n: shown.length }) : tr("loading")}
                {truncated && tr("truncated", { n: SHELF_LIMIT.toLocaleString() })}
              </p>
              <div className="pos3-grid">
                {shown.slice(0, shownCount).map((i) => {
                  const inCart = lines.filter((l) => l.itemId === i.id).reduce((s, l) => s + l.qty, 0);
                  const st = cardState(i);
                  return (
                    // The whole card adds it (or opens the IMEI picker): one large
                    // target, no separate button to aim for.
                    <button type="button" key={i.id} className={`pos3-card ${st}${i.photo ? "" : " nophoto"}`}
                      onClick={() => addItem(i)} disabled={st === "out"}
                      aria-label={tr(i.tracks_serial ? "selectUnitOf" : "addName", { name: `${i.model}${variantLine(i) ? ` ${variantLine(i)}` : ""}` })}>
                      {i.photo ? (
                        <span className="pos3-img"><img src={i.photo} alt="" loading="lazy" decoding="async" /></span>
                      ) : (
                        <span className="pos3-img pos3-tile" aria-hidden="true">{typeIcon(i.type)}</span>
                      )}
                      {inCart > 0 && <span className="pos3-badge" aria-label={tr("inCart", { n: inCart })}>{inCart}</span>}
                      <span className="pos3-info">
                        <span className="pos3-name">{i.model}</span>
                        {variantLine(i) && <span className="pos3-sub">{variantLine(i)}</span>}
                        <span className="pos3-meta">
                          {i.price != null && i.price > 0
                            ? <span className="pos3-price">{money(i.price)} <small>MMK</small></span>
                            : <span className="pos3-price none"><TriangleAlert size={13} aria-hidden="true" /> {tr("noPriceSet")}</span>}
                          <span className={`pos3-stock ${st}`}>{st === "service" ? tr("service") : st === "out" ? tr("outOfStock") : tr("left", { n: i.on_hand })}</span>
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {loaded && shown.length === 0 && (
                <div className="pos3-nothing">
                  <p>{items.length === 0 ? tr("nothingStocked") : tr("noMatch")}</p>
                  {items.length > 0 && (
                    <button type="button" className="pos3-link" onClick={() => { setQ(""); setSel(clearFilters({ ...emptySelection(), inStockOnly: false })); }}>
                      {tr("clearAll")}
                    </button>
                  )}
                </div>
              )}
              {shown.length > shownCount && (
                <button type="button" className="pos3-showmore" onClick={() => setShownCount((n) => n + PAGE)}>
                  {tr("showMore", { n: shown.length - shownCount })}
                </button>
              )}
            </div>
          </div>
        </section>

        <aside className="pos3-cart" id="pos-cart" aria-label={tr("currentSale")}>
          <div className="pos3-cart-head">
            <h2><ShoppingCart size={18} aria-hidden="true" /> {tr("currentSale")}</h2>
            <span className="subline">{tr("items", { n: totals.units })}</span>
            {lines.length > 0 && (
              <button type="button" className={`pos3-clear${confirmClear ? " sure" : ""}`} onClick={clearCart}>
                {confirmClear ? tr("clearAllQ") : tr("clear")}
              </button>
            )}
          </div>
          <select aria-label={tr("customer")} value={partnerId} onChange={(e) => setPartnerId(e.target.value)} className="pos3-customer">
            <option value="">{tr("walkIn")}</option>
            {props.customers.map((c) => <option key={c.id} value={c.id}>{c.tier ? `${c.name} · ${c.tier}` : c.name}</option>)}
          </select>
          {member?.tier && (
            <div className="pos3-member" role="status">
              <div className="pos3-member-top"><b>{member.tier.name}</b>
                <span>{[member.card, tr("pointsHeld", { n: money(member.points / (member.pointValue || 1)) }),
                  member.tier.discountPct > 0 ? tr("tierOff", { pct: member.tier.discountPct }) : null].filter(Boolean).join(" · ")}</span></div>
              {member.next && <>
                <span className="pos3-member-bar"><i style={{ width: `${Math.min(100, (member.spent / member.next.at) * 100)}%` }} /></span>
                <small>{tr("toNextTier", { amount: money(member.next.at - member.spent), name: member.next.name })}</small>
              </>}
            </div>
          )}

          {/* Lines, the slip, payment and options scroll together; only the
              warnings and Complete sale stay pinned, so a long sale never
              squeezes its own lines into a strip. */}
          <div className="pos3-scroll">
          <div className="pos3-lines">
            {lines.length === 0 && (
              <div className="pos3-empty">
                <ScanLine size={28} aria-hidden="true" />
                <span>{tr("emptyCart")}</span>
              </div>
            )}
            {groups.map((g) => {
              if (g.lines.length === 1) return renderLine(g.lines[0]);
              const first = g.lines[0];
              const isOpen = open.has(g.key);
              const total = g.lines.reduce((s, l) => s + chargedOf(l), 0);
              const qty = g.lines.reduce((s, l) => s + l.qty, 0);
              const missing = g.lines.some((l) => !l.focReasonId && !(l.unitPrice > 0));
              return (
                <div className={`pos3-group${first.focReasonId ? " free" : ""}`} key={g.key}>
                  <button type="button" className="pos3-group-head" aria-expanded={isOpen}
                    onClick={() => setOpen((o) => { const n = new Set(o); if (n.has(g.key)) n.delete(g.key); else n.add(g.key); return n; })}>
                    {first.photo && <span className="pos3-line-img"><img src={first.photo} alt="" /></span>}
                    <span className="pos3-group-text">
                      <span className="pos3-line-name">{first.name}</span>
                      {first.variant && <span className="pos3-line-sub">{first.variant}</span>}
                      <span className="pos3-line-sub">
                        {tr("units", { n: qty })}{first.focReasonId ? tr("complimentary") : ""} · {isOpen ? tr("hideImeis") : tr("showImeis")}
                      </span>
                    </span>
                    <span className="pos3-group-total">
                      {first.focReasonId ? <strong className="pos3-free">{tr("free")}</strong>
                        : missing ? <strong className="pos3-nopr">{tr("noPrice")}</strong> : <strong>{money(total)}</strong>}
                      <ChevronDown size={15} aria-hidden="true" className={isOpen ? "up" : ""} />
                    </span>
                  </button>
                  {isOpen && (
                    <div className="pos3-group-body">
                      <div className="pos3-group-sum"><span>{tr("unitsImeis", { n: qty })}</span><strong>{first.focReasonId ? tr("free") : money(total)}</strong></div>
                      {g.lines.map((l, n) => renderUnitRow(l, n + 1, first))}
                      <button type="button" className="pos3-another" onClick={() => another(first.itemId)}>
                        <Plus size={14} aria-hidden="true" /> {tr("addAnotherImei")}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {offerRun.suggestions.length > 0 && (
            <div className="pos3-offers">
              {offerRun.suggestions.map((sg) => {
                const it = items.find((i) => i.id === sg.itemId);
                return (
                  <button type="button" key={sg.offerId + sg.itemId} className="pos3-offer" onClick={() => addFree(sg)}>
                    <Gift size={14} aria-hidden="true" /> {tr("offerAdd", { n: sg.qty, name: it?.model ?? tr("theFreeItem"), offer: sg.offerName })}
                  </button>);
              })}
            </div>
          )}

          <dl className="pos3-slip">
            <dt>{tr("subtotal", { n: totals.units })}</dt><dd>{money(totals.sub)} <small>MMK</small></dd>
            {totals.disc > 0 && <><dt>{tr("discount")}</dt><dd className="neg">−{money(totals.disc)}</dd></>}
            {totals.offer > 0 && <><dt title={totals.offerNames}>{tr("offers")} <small>{totals.offerNames}</small></dt><dd className="neg">−{money(totals.offer)}</dd></>}
            {totals.memberOff > 0 && member?.tier && <><dt>{tr("memberOff", { name: member.tier.name, pct: member.tier.discountPct })}</dt><dd className="neg">−{money(totals.memberOff)}</dd></>}
            {totals.volume > 0 && (
              <><dt title={totals.earned}>{tr("volumeDiscount")} <small>{totals.earned}</small></dt>
                <dd className="neg">−{money(totals.volume)}</dd></>
            )}
            {lines.length > 0 && (voucher.open ? (
              <>
                <dt className="pos3-voucher">
                  <label htmlFor="pos-voucher">{tr("voucherDiscount")}</label>
                  <span className="pos3-voucher-entry">
                    <MoneyInput id="pos-voucher" min={0} max={voucher.kind === "pct" ? 100 : undefined}
                      value={voucher.value} placeholder="0" autoFocus
                      onChange={(e) => setVoucher((v) => ({ ...v, value: e.target.value }))} />
                    <span className="pos3-voucher-kind" role="group" aria-label={tr("voucherAs")}>
                      {(["pct", "amt"] as const).map((k) => (
                        <button key={k} type="button" aria-pressed={voucher.kind === k}
                          onClick={() => setVoucher((v) => ({ ...v, kind: k }))}>{k === "pct" ? "%" : "MMK"}</button>
                      ))}
                    </span>
                    <button type="button" className="pos3-voucher-x" aria-label={tr("voucherRemove")}
                      onClick={() => setVoucher({ open: false, kind: "pct", value: "" })}>×</button>
                  </span>
                </dt>
                <dd className="neg">{totals.voucher > 0 ? `−${money(totals.voucher)}` : "0"}</dd>
              </>
            ) : (
              <><dt><button type="button" className="pos3-voucher-add" onClick={() => setVoucher((v) => ({ ...v, open: true }))}>+ {tr("voucherDiscount")}</button></dt><dd /></>
            ))}
            {totals.freeQty > 0 && (
              <><dt>{tr("freeItems", { n: totals.freeQty })}</dt><dd className="subline">{tr("notCharged", { amount: money(totals.freeValue) })}</dd></>
            )}
            {totals.tax > 0 && <><dt>{inclusive ? tr("taxIncl") : tr("tax")}</dt><dd>{money(totals.tax)}</dd></>}
            <dt className="grand">{tr("total")}</dt><dd className="grand">{money(totals.total)} <small>MMK</small></dd>
            {lines.length > 0 && member?.tier && member.points >= 1 && (
              <><dt><label className="pos3-usepts"><input type="checkbox" checked={usePoints} onChange={(e) => setUsePoints(e.target.checked)} />
                {tr("usePoints", { n: money(member.points / (member.pointValue || 1)) })}</label></dt>
                <dd className="neg">{pointsPaid > 0 ? `−${money(pointsPaid)}` : ""}</dd></>
            )}
            {cards.map((c) => (
              <Fragment key={c.code}><dt>{tr("giftCardPaid", { code: c.code })} <small>{tr("cardLeft", { n: money(c.balance - c.amount) })}</small></dt>
                <dd className="neg">−{money(c.amount)} <button type="button" className="pos3-voucher-x" aria-label={tr("cardRemove", { code: c.code })}
                  onClick={() => setCards((cs) => cs.filter((x) => x.code !== c.code))}>×</button></dd></Fragment>
            ))}
            {lines.length > 0 && (cardEntry.open ? (
              <><dt className="pos3-voucher"><label htmlFor="pos-card">{tr("giftCard")}</label>
                <span className="pos3-voucher-entry">
                  <input id="pos-card" value={cardEntry.code} placeholder="GC-…" autoFocus autoComplete="off" maxLength={24}
                    onChange={(e) => setCardEntry((c) => ({ ...c, code: e.target.value }))} />
                  <button type="button" className="pos3-card-go" disabled={cardEntry.busy || cardEntry.code.trim().length < 4}
                    onClick={async () => {
                      const code = cardEntry.code.trim();
                      if (cards.some((x) => x.code.toUpperCase() === code.toUpperCase())) return;
                      setCardEntry((c) => ({ ...c, busy: true }));
                      const r = await posGiftCardAction(code).catch(() => null);
                      setCardEntry({ open: false, code: "", busy: false });
                      if (!r) return flash("error", tr("cardUnknown", { code }));
                      if (r.status !== "ACTIVE" || r.balance <= 0) return flash("error", tr("cardNotUsable", { code: r.code, status: r.status.toLowerCase() }));
                      const take = Math.min(r.balance, Math.max(0, totals.total - cardsPaid - pointsPaid));
                      if (take > 0) setCards((cs) => [...cs, { code: r.code, amount: take, balance: r.balance }]);
                    }}>{tr("cardUse")}</button>
                  <button type="button" className="pos3-voucher-x" aria-label={tr("cardCancel")} onClick={() => setCardEntry({ open: false, code: "", busy: false })}>×</button>
                </span></dt><dd /></>
            ) : (
              <><dt><button type="button" className="pos3-voucher-add" onClick={() => setCardEntry({ open: true, code: "", busy: false })}>+ {tr("giftCard")}</button></dt><dd /></>
            ))}
            {due !== totals.total && <><dt className="grand">{tr("toPay")}</dt><dd className="grand">{money(due)} <small>MMK</small></dd></>}
            {props.showCost && lines.length > 0 && <><dt>{tr("grossProfit")}</dt><dd>{money(totals.net - totals.cost)}</dd></>}
          </dl>

          {mode !== "SPLIT" && (
            <div className="pos-paywith">
              <span className="pos-paywith-label">{tr("paymentMethod")}</span>
              <div className="paymodes paychannels" role="group" aria-label={tr("paymentMethod")}>
                {channels.map((c) => (
                  <button type="button" key={c.id} className="paymode" data-kind={c.kind}
                    aria-pressed={mode === "PAY" && channel?.id === c.id}
                    disabled={!c.accountId} title={c.accountId ? c.name : tr("tender.channelUnmapped", { name: c.name })}
                    onClick={() => { setMode("PAY"); setChannelId(c.id); setReference(""); setBankAccount(""); }}>
                    {c.name}
                  </button>
                ))}
                <button type="button" className="paymode" data-kind="CREDIT" aria-pressed={mode === "CREDIT"}
                  onClick={() => setMode("CREDIT")}>
                  {tr("mode.CREDIT")}
                </button>
              </div>
            </div>
          )}
          {payingCash && (
            <div className="pos3-cash">
              <label htmlFor="pos-received">{tr("cashReceived")}</label>
              <div className="pos3-money">
                <MoneyInput id="pos-received" min={0} value={received}
                  placeholder={tend.dueCents > 0 ? exactText(tend.dueCents) : "0"}
                  onChange={(e) => setReceived(e.target.value)} />
                <span>MMK</span>
              </div>
              {quick.length > 0 && (
                <div className="pos3-chips" role="group" aria-label={tr("quickAmounts")}>
                  {quick.map((c, i) => (
                    <button type="button" key={c} onClick={() => setReceived(exactText(c))}>{i === 0 ? tr("exact") : fmtCents(c)}</button>
                  ))}
                </div>
              )}
            </div>
          )}
          {mode === "PAY" && channel && channel.kind !== "CASH" && (
            <div className="pos3-cash">
              {channel.kind === "BANK" && (channel.accounts?.length ?? 0) > 1 && <>
                <label htmlFor="pos-bank">{tr("tender.bankAccount")}</label>
                <select id="pos-bank" value={bankAccount || channel.accountId || ""} onChange={(e) => setBankAccount(e.target.value)}>
                  {channel.accounts!.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
                </select>
              </>}
              <label htmlFor="pos-ref">
                {tr("tender.reference")}{channel.requiresReference ? "" : ` (${tr("tender.optional")})`}
              </label>
              <input id="pos-ref" value={reference} autoFocus autoComplete="off" maxLength={80}
                placeholder={tr("tender.referenceHint", { name: channel.name })}
                onChange={(e) => setReference(e.target.value)} />
              {channel.merchantNumber && (
                <p className="hint">{tr("tender.payTo", { name: channel.merchantName ?? channel.name, number: channel.merchantNumber })}</p>
              )}
            </div>
          )}
          {mode === "CREDIT" && (
            <p className="hint">{partnerId ? tr("onAccount", { name: customerName }) : tr("creditNeedsCustomer")}</p>
          )}
          {mode === "SPLIT" && (
            <div className="pos-pay">
              {split.map((p, i) => {
                const c = byId(p.channelId);
                return (
                  <div className="pos-pay-row" key={i}>
                    <select aria-label={tr("tender.method")} value={p.channelId}
                      onChange={(e) => setSplit((ps) => ps.map((x, j) => (j === i ? { ...x, channelId: e.target.value, reference: "" } : x)))}>
                      {usable.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                    </select>
                    <MoneyInput min={0} aria-label={tr("amount")} value={p.amount} className="pos-num"
                      placeholder={i === split.length - 1 && splitCalc.remainingCents > 0 ? exactText(splitCalc.remainingCents) : "0"}
                      onChange={(e) => setSplit((ps) => ps.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
                    {c && c.kind !== "CASH" && (
                      <input aria-label={tr("tender.reference")} value={p.reference} maxLength={80} className="pos-ref"
                        placeholder={c.requiresReference ? tr("tender.reference") : tr("tender.optional")}
                        onChange={(e) => setSplit((ps) => ps.map((x, j) => (j === i ? { ...x, reference: e.target.value } : x)))} />
                    )}
                    {split.length > 2 && (
                      <button type="button" className="pos-pay-x" aria-label={tr("tender.removeRow")}
                        onClick={() => setSplit((ps) => ps.filter((_, j) => j !== i))}><X size={14} aria-hidden="true" /></button>
                    )}
                  </div>
                );
              })}
              <button type="button" className="linkish"
                onClick={() => setSplit((ps) => [...ps, { channelId: usable[0]?.id ?? "", amount: "", reference: "" }])}>
                {tr("addTender")}
              </button>
              <dl className="pos-pay-sum">
                <dt>{tr("total")}</dt><dd>{fmtCents(splitCalc.dueCents)}</dd>
                <dt>{tr("tender.paid")}</dt><dd>{fmtCents(splitCalc.paidCents)}</dd>
                <dt>{tr("tender.remaining")}</dt><dd className={splitCalc.remainingCents > 0 ? "due" : ""}>{fmtCents(splitCalc.remainingCents)}</dd>
              </dl>
              {splitCalc.remainingCents > 0 && partnerId && (
                <p className="hint">{tr("goesOnAccount", { amount: money(splitCalc.remainingCents / 100) })}</p>
              )}
            </div>
          )}
          {change > 0 && (
            <div className="pos3-change" role="status"><span>{tr("changeToReturn")}</span><strong>{fmtCents(change)} MMK</strong></div>
          )}
          <div className="pos3-more">
            <button type="button" className="linkish" disabled={usable.length === 0}
              onClick={() => { if (mode === "SPLIT") setMode("PAY"); else { setSplit(freshSplit()); setMode("SPLIT"); } }}>
              {mode === "SPLIT" ? tr("singlePayment") : tr("splitPayment")}
            </button>
            <details>
              <summary className="linkish">{tr("moreOptions")}</summary>
              <div className="pos-stack">
                <div className="field">
                  <label htmlFor="pos-sm">{tr("salesperson")}</label>
                  <select id="pos-sm" value={salesmanId} onChange={(e) => setSalesmanId(e.target.value)}>
                    <option value="">—</option>
                    {props.salesmen.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </div>
                <label className="pos-check">
                  <input type="checkbox" checked={inclusive} onChange={(e) => setInclusive(e.target.checked)} />
                  {tr("pricesIncludeTax")}
                </label>
                {props.discountCeiling != null && (
                  <p className="hint">{tr("discountCeiling", { pct: props.discountCeiling })}</p>
                )}
                <Link href="/pos/shift" className="linkish">{tr("shiftClose")}</Link>
              </div>
            </details>
          </div>

          </div>
          <div className="pos3-foot">
          {issues.length > 0 && (
            <ul className="pos3-issues" role="status">
              {issues.map((t) => <li key={t}><TriangleAlert size={14} aria-hidden="true" /> {t}</li>)}
            </ul>
          )}
          {/* The total on its own line, the action beside it, as the till reads. */}
          <div className="pos3-totalbar">
            <div className="pos3-totalfig">
              <span>{tr("total")}{change > 0 ? ` · ${tr("changeToReturn")} ${fmtCents(change)}` : ""}</span>
              <strong>{money(due)} MMK</strong>
            </div>
            <button type="button" className="complete" disabled={saving || lines.length === 0 || issues.length > 0} onClick={post}
              aria-label={tr("complete", { amount: money(totals.total) })}>
              {saving ? tr("posting") : tr("completeShort")}
            </button>
          </div>
          </div>
        </aside>
      </div>

      {lines.length > 0 && (
        <a className="pos3-mobilebar" href="#pos-cart"
          onClick={(e) => { e.preventDefault(); document.getElementById("pos-cart")?.scrollIntoView({ behavior: "smooth", block: "start" }); }}>
          <ShoppingCart size={18} aria-hidden="true" />
          <span>{tr("viewCart", { n: totals.units })}</span>
          <strong>{money(totals.total)} MMK</strong>
        </a>
      )}
    </div>
  );
}
