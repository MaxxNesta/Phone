"use client";
import { DraftDelete } from "@/components/draft-delete";
import { WarehouseSelect } from "@/components/warehouse-select";

import Link from "next/link";
import { Fragment, useActionState, useEffect, useRef, useState } from "react";
import { OffOrderConfirm } from "./off-order-confirm";
import { CarriageSection } from "./carriage-section";
import type { ActionResult, PickerItem } from "@/lib/actions";
import { serialsOnFile } from "@/lib/actions";
import { ItemPicker } from "./item-picker";
import { asVariant } from "@/components/variant-tags";
import { PartnerPicker } from "./partner-picker";
import { MaybeSamePurchase } from "./same-purchase";
import { UnitsRow, rowsProblem, type UnitRow, type UnitMode, type OnFile } from "./imei-panel";
import { AddItemsBar, type Pick } from "./add-items-bar";
import { TrackMode } from "./track-mode";
import { DocHeading } from "./doc-heading";
import { Building2, Package, Plus, ChevronDown, CalendarDays, Clock, Hash, StickyNote, Warehouse, ExternalLink, AlertTriangle, Pencil, X } from "lucide-react";
import { CurrencyRate, useFxSwitch, convertPrice, type FxOption } from "./currency-rate";
import type { GrirCollisionLine } from "@/lib/queries";
import { LineRemove } from "./line-remove";
import { linesOfItem, together, unitQty, withUnitQty } from "@/lib/unit-lines";
import { LineUnit, UnitSteppers, PerUnit, UnitSteps, priceInUnit, startLine, packsOf } from "./unit-toggle";
import { PackLadder } from "./pack-sizes";
import { BadGoods, BadGoodsTag, factorOf, partsText, type Bad } from "./bad-goods";
import { unitParts } from "@/lib/pack-split";
import { Flagged } from "./cell-flag";
import { useNotice } from "@/components/toast";
import { useTranslations } from "next-intl";
import { MoneyInput } from "./money-input";

type Item = PickerItem;
type Node = { id: string; code: string; segment: string; name: string; parent_id: string | null };
type Partner = {
  id: string; code: string; name: string; currency?: string | null;
  company_name?: string | null; address?: string | null; phone?: string | null;
  township?: string | null; region?: string | null; payment_terms_days?: number | null;
};
/** A purchase order being received: its supplier, and what is still owed. */
export type OrderToReceive = {
  id: string; docNo: string; partnerId: string; locationId: string | null;
  /** What the order was placed in; the receipt prices in the same. */
  currency?: string; rate?: number;
  lines: { lineId: string; itemId: string; qty: number; uomId?: string | null; unitCost: number }[];
};
type Location = { id: string; code: string; name: string };
type Line = {
  key: number; itemId: string; qty: string; unitCost: string;
  /** Which unit the quantity is in. Empty means the item's own unit. */
  uomId?: string;
  /** The lot these goods arrived under, for an item that tracks batches. */
  batchNo?: string;
  expiryDate?: string;
  /**
   * The invoice line this one fulfils, when the receipt is matched to a bill.
   * Recorded rather than re-derived: without it, which line a shipment came
   * off is a guess made later from item and order, and a line the invoice
   * never billed is indistinguishable from one it did.
   */
  sourceLineId?: string | null;
  /** The order line behind the bill line, where the bill came from an order. */
  orderLineId?: string | null;
  /** The handsets in the box, for an item tracked by IMEI. */
  serials?: UnitRow[];
  /** Optional tracking: this receipt records a serial for every unit. */
  withSerials?: boolean;
  /**
   * Some of what arrived is refused (docs/06 D-P7): broken, wrong model,
   * missing parts. Still received — the order counts it as arrived — but
   * posted as its own line into the branch's quarantine, where nothing can
   * sell it, until a return sends it back. `serials` are the refused IMEIs,
   * picked from this line's; `qty` is in pieces, whatever unit the line is in.
   */
  reject?: Bad;
  /** What the purchase order still owes on this line, when receiving one. */
  ordered?: number;
  /** Units the supplier sent free, on top of those paid for, in the line's unit. */
  hasFree?: boolean; focQty?: string;
};
type MatchLine = {
  lineId: string; itemId: string; itemCode: string; itemName: string;
  qty: number; unitPrice: number;
  /** The order line this bill line was raised from, where there was one. */
  orderLineId?: string | null;
};
type OpenDoc = {
  id: string; doc_no: string; doc_date: string; partner_id: string;
  /** The warehouse the bill names, so goods answering it arrive there. */
  location_id?: string | null;
  lines: MatchLine[];
};

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

/**
 * Stock arriving with no purchase order behind it — goods that showed up,
 * or a PO placed outside this system. Posts real inventory now, at whatever
 * cost is entered; the supplier's bill is a separate document, whenever it
 * arrives.
 */
/** Not an invoice id, so it cannot collide with one. */
const NONE = "__none__";

const shortDate = (v: unknown) =>
  v ? new Date(String(v)).toLocaleDateString("en-GB",
    { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }) : "";

export function ReceiptForm({
  action, carriage = true,
  suppliers,
  items: initialItems,
  locations,
  today,
  categories,
  uoms,
  purchaseInvoices,
  openOrders,
  collisions = {},
  initialInvoiceId,
  fx,
  saveDraft,
  draft, supplierFocId = null,
  order,
  paidFrom,
}: {
  /** The landed cost module: without it, no carriage section. */
  carriage?: boolean;
  /** Cash and bank accounts a courier can be paid from on the spot. */
  paidFrom?: { id: string; label: string }[];
  /** Receiving a purchase order: its lines arrive filled in, against it. */
  order?: OrderToReceive | null;
  /** Keeps a half-scanned receipt; nothing moves until it posts. */
  saveDraft?: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  /** The reason goods are recorded as free from a supplier; without it the form does not offer it. */
  supplierFocId?: string | null;
  /** A receipt draft being resumed. */
  draft?: { id: string; state: string } | null;
  /** Currencies and their latest rates, for goods bought abroad. */
  fx?: { base: string; options: FxOption[] };
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  suppliers: Partner[];
  items: Item[];
  locations: Location[];
  today: string;
  categories: Node[];
  uoms: { id: string; code: string; name: string }[];
  /** Open (unmatched) purchase invoices this receipt can match against — the bill arrived first. */
  purchaseInvoices?: OpenDoc[];
  /**
   * Open purchase orders per supplier id: goods this supplier already owes.
   * A receipt raised here names no order, so the order stays at nothing
   * received however much arrives — and then reads as overdue with the goods
   * on the shelf. The form cannot fix that afterwards; it can only ask now.
   */
  /** Goods waiting on a bill and a bill waiting on goods, keyed by supplier.
   *  See getGrirCollisions. */
  collisions?: Record<string, GrirCollisionLine[]>;
  openOrders?: Record<string, {
    orderId: string; orderNo: string;
    lines: { itemId: string; itemCode: string; qty: number }[];
  }[]>;
  /** Arrived via "Create goods receipt" on a specific invoice's own page — match it immediately. */
  initialInvoiceId?: string;
}) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    action as never,
    null
  );
  useNotice(state);
  const tx = useTranslations("receiptForm");
  const tb = useTranslations("badGoods");

  /** See the hidden field below. */
  const [attemptKey] = useState(() => crypto.randomUUID());

  const [items, setItems] = useState<Item[]>(initialItems);
  const addItem = (i: Item) => setItems((xs) => [...xs, i]);

  // A resumed draft: the editor as it was left. A matched bill is not put
  // back — it may have been received since — so it is chosen again.
  const [saved] = useState(() => {
    try { return draft?.state ? JSON.parse(draft.state) : null; } catch { return null; }
  });
  const [lines, setLines] = useState<Line[]>(saved?.lines?.length ? saved.lines
    : order ? order.lines.map((l, i) => ({
        key: i + 1, itemId: l.itemId, qty: String(l.qty), unitCost: l.unitCost ? String(l.unitCost) : "",
        ...(l.uomId ? { uomId: l.uomId } : {}), sourceLineId: l.lineId, ordered: l.qty }))
    : []);
  const [partnerId, setPartnerId] = useState<string>(saved?.partnerId ?? order?.partnerId ?? "");
  /** The line whose IMEIs are open below the table. */
  const [imeiKey, setImeiKey] = useState<number | null>(null);
  /** The line open in the Edit line popup: refuse units. A wrong product is removed and added again. */
  const [editKey, setEditKey] = useState<number | null>(null);
  /** The line whose "some arrived bad" popup is open. */
  const [badKey, setBadKey] = useState<number | null>(null);
  const base = fx?.base ?? "MMK";
  const orderFx = order?.currency && order.currency !== base ? order : null;
  const [currency, setCurrency] = useState<string>(saved?.currency ?? orderFx?.currency ?? base);
  const [rate, setRate] = useState<string>(saved?.rate ?? (orderFx ? String(orderFx.rate) : ""));
  const foreign = currency !== base;
  const fxSwitch = useFxSwitch(base, currency, rate, (c, r) => { setCurrency(c); setRate(r); },
    (f) => setLines((ls) => ls.map((l) => ({ ...l, unitCost: convertPrice(l.unitCost, f) }))));
  const [docDate, setDocDate] = useState<string>(saved?.docDate ?? today);
  const [draftId, setDraftId] = useState(draft?.id ?? "");
  const [draftResult, draftAction, savingDraft] = useActionState<ActionResult | null, FormData>(
    (saveDraft ?? (async () => ({ ok: true } as ActionResult))) as never, null);
  useNotice(draftResult);
  useEffect(() => {
    if (draftResult && "ok" in draftResult && draftResult.draftId) setDraftId(draftResult.draftId);
  }, [draftResult]);
  const [receivedTime, setReceivedTime] = useState("");
  const [matchedPiId, setMatchedPiId] = useState("");
  const [locationId, setLocationId] = useState<string>(
    saved?.locationId ?? order?.locationId ?? locations[0]?.id ?? "");
  // Chose "not matched" deliberately, as opposed to not having answered yet.
  // Only distinguishable while more than one invoice is waiting; with one it
  // is picked for you and this is how you say no to it.
  const [unmatched, setUnmatched] = useState(false);
  const [autoMatched, setAutoMatched] = useState(false);

  // Set client-side, after mount, so the server-rendered markup and the
  // first client render match — "now" would differ between the two.
  useEffect(() => {
    setReceivedTime(new Date().toTimeString().slice(0, 5));
  }, []);

  const byId = (id: string) => items.find((i) => i.id === id);
  /** Every unit on this line gets a serial: always for IMEI and SERIAL items, by choice for OPTIONAL ones. */
  const named = (l: Line) => !!byId(l.itemId)?.tracks_serial || (byId(l.itemId)?.identity === "OPTIONAL" && !!l.withSerials);
  const openInvoices = (purchaseInvoices ?? []).filter((d) => d.partner_id === partnerId);
  const waitingOrders = partnerId ? (openOrders?.[partnerId] ?? []) : [];

  /**
   * Halves of the same purchase, left over from a bill that came before the
   * goods. Shown whatever is matched: matching this receipt to that bill is
   * one of the ways the double happens, so suppressing it then would silence
   * the warning in the case it was written for.
   */
  const sameTwice = partnerId ? (collisions?.[partnerId] ?? []) : [];
  const matchedPi = openInvoices.find((d) => d.id === matchedPiId) ?? null;

  function fillFrom(pi: OpenDoc) {
    setLines(
      pi.lines.map((l, idx) => ({
        key: idx + 1,
        itemId: l.itemId,
        qty: String(l.qty),
        unitCost: String(l.unitPrice),
        sourceLineId: l.lineId,
      }))
    );
  }

  function matchInvoice(id: string, auto = false) {
    setMatchedPiId(id);
    setUnmatched(false);
    setAutoMatched(auto);
    const pi = openInvoices.find((d) => d.id === id);
    if (!pi) return;
    fillFrom(pi);
    // The bill names a warehouse; goods answering it arrive there. Asking
    // again is asking a question already answered on the screen.
    if (pi.location_id) setLocationId(pi.location_id);
  }

  /**
   * Stop matching — either the supplier changed, or these goods really are
   * arriving without an invoice. Lines that came from an invoice go with it:
   * leaving another supplier's items sitting in the table is how a receipt
   * gets posted for goods nobody sent.
   */
  function clearMatch(hadMatch: boolean) {
    setMatchedPiId("");
    setAutoMatched(false);
    if (hadMatch) setLines([{ key: 1, itemId: "", qty: "", unitCost: "", sourceLineId: null }]);
  }

  // Arrived from a specific invoice's own page — its supplier isn't chosen
  // yet at this point, so this searches the full list rather than
  // openInvoices (which only exists once a supplier is picked).
  useEffect(() => {
    if (!initialInvoiceId) return;
    const pi = (purchaseInvoices ?? []).find((d) => d.id === initialInvoiceId);
    if (!pi) return;
    setPartnerId(pi.partner_id);
    setMatchedPiId(pi.id);
    fillFrom(pi);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialInvoiceId]);

  /**
   * One invoice waiting on goods from this supplier is not a question.
   *
   * The form used to open on "Not matched", printed directly above a list
   * containing the very invoice these goods were for, and wait to be told
   * what it already knew. Two invoices is a real question and is still
   * asked; one is answered.
   */
  useEffect(() => {
    if (initialInvoiceId || order) return;
    if (!partnerId) return;
    if (matchedPiId && openInvoices.some((d) => d.id === matchedPiId)) return;
    const hadMatch = matchedPiId !== "";
    if (openInvoices.length === 1) matchInvoice(openInvoices[0].id, true);
    else { clearMatch(hadMatch); setUnmatched(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partnerId, purchaseInvoices]);

  function setLine(key: number, patch: Partial<Line>) {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function pickItem(key: number, itemId: string) {
    const item = byId(itemId);
    // A line the bill covers takes the bill's price; anything else falls back
    // to the item's last cost, and answers no invoice line.
    const billedLine = matchedPi?.lines.find((pl) => pl.itemId === itemId);
    const cost = billedLine ? billedLine.unitPrice : item ? Number(item.next_cost) : 0;
    setLine(key, {
      itemId,
      unitCost: cost > 0 ? String(cost) : "",
      sourceLineId: billedLine?.lineId ?? null,
    });
  }


  /**
   * From the search or the catalogue. Against an order, an item comes back as
   * its order line — still owed, at the order's cost, linked so the receipt
   * answers it. Otherwise it is priced as picking it on a line would be.
   */
  function addPicks(picks: Pick[]) {
    setLines((ls) => {
      let next = [...ls];
      for (const p of picks) {
        const ol = order?.lines.find((x) => x.itemId === p.itemId);
        const billed = matchedPi?.lines.find((pl) => pl.itemId === p.itemId);
        const item = byId(p.itemId);
        const st = !ol && !billed && item ? startLine(item, Number(item.next_cost) || 0, { uomId: p.uomId, buying: true }) : null;
        // A box and a loose piece are two lines; against an order or a bill the unit is the document's.
        const at = next.find((l) => l.itemId === p.itemId && (!st || (l.uomId || null) === st.uomId));
        if (at) { next = next.map((l) => l === at ? { ...l, qty: String((Number(l.qty) || 0) + p.qty) } : l); continue; }
        const cost = ol ? ol.unitCost : billed ? billed.unitPrice : st ? st.price : 0;
        const fill: Partial<Line> = {
          itemId: p.itemId, qty: String(p.qty), unitCost: cost > 0 ? String(cost) : "",
          ...(ol?.uomId || st?.uomId ? { uomId: ol?.uomId || st?.uomId || undefined } : {}),
          sourceLineId: ol?.lineId ?? billed?.lineId ?? null, ...(ol ? { ordered: ol.qty } : {}),
        };
        const blank = next.find((l) => !l.itemId);
        next = blank ? next.map((l) => l === blank ? { ...l, ...fill } as Line : l)
          : [...next, { key: Math.max(0, ...next.map((l) => l.key)) + 1, ...fill } as Line];
      }
      return next;
    });
  }
  // An order's or a bill's goods come in that document's unit.
  const plain = (l: Line) => !order && !matchedPi && !l.sourceLineId && !named(l);
  /** A product's units are typed side by side on its first line; each unit is still a line of its own. */
  const setUnits = (itemId: string, uomId: string, qty: string, done: boolean) => {
    const next = withUnitQty(lines, linesOfItem(lines, itemId, plain), uomId, qty, done);
    if (next) { setLines(next); return; }
    addPicks([{ itemId, qty: Number(qty), uomId: uomId || (byId(itemId)?.base_uom_id ?? null) }]);
    setLines((ls) => together(ls, itemId, plain));
  };

  // Against an order, the search and catalogue offer the order's lines not
  // already on this receipt — a line removed can be brought back, at what is owed.
  const offered = order
    ? items.filter((i) => order.lines.some((l) => l.itemId === i.id) && !lines.some((l) => l.itemId === i.id))
    : items;

  const removeLine = (key: number) =>
    setLines((ls) => ls.filter((l) => l.key !== key));

  // Per entered unit: five cartons at 12,000 is sixty thousand, whatever a
  // carton holds. The pieces are the engine's business, not this total's.
  const amount = (l: Line) => (Number(l.qty) || 0) * (Number(l.unitCost) || 0);
  /** Matched to a bill, the bill already says what came free. */
  const freeOf = (l: Line) => (supplierFocId && !matchedPi && l.hasFree ? Math.max(0, Number(l.focQty) || 0) : 0);
  const arriving = (l: Line) => (Number(l.qty) || 0) + freeOf(l);
  const total = lines.reduce((s, l) => s + amount(l), 0);

  // A line with goods on it and nothing in the cost column. It posts — a
  // supplier's free sample really does arrive at nothing — but it puts stock
  // on the shelf that the balance sheet says is worth nothing, and the FIFO
  // layer it creates will charge a later sale nothing for it. Worth saying
  // out loud rather than discovering in a margin report.
  const freeLines = lines.filter(
    (l) => l.itemId && Number(l.qty) > 0 && !(Number(l.unitCost) > 0));

  // A matched receipt can carry a line the invoice never billed — someone
  // adds an item that turned up in the same delivery. It posts, and it should:
  // the goods arrived. But its value is not settling anything, and rolled into
  // one total it reads as though it were. 7,040 received against a bill for
  // 70,000 was 7,000 of the billed item and 40 of an item nobody had billed.
  const unbilled = matchedPi
    ? lines.filter((l) => l.itemId && !matchedPi.lines.some((pl) => pl.itemId === l.itemId))
    : [];
  const unbilledValue = unbilled.reduce((s, l) => s + amount(l), 0);


  /** Pieces on a line: 3 boxes of 30 is 90. */
  const pieces = (l: Line) => (Number(l.qty) || 0) * factorOf(packsOf(byId(l.itemId)), l.uomId);
  /** How many pieces of a line are refused, by IMEI where it has them. */
  const rejectedQty = (l: Line) => !l.reject ? 0
    : named(l) ? l.reject.serials.filter((sn) => (l.serials ?? []).some((u) => u.serial.trim() === sn)).length
    : Math.max(0, Number(l.reject.qty) || 0);
  /** So many pieces of a line in whole units: 84 off a line of boxes is 2 boxes and 4 packets, each at its share of the cost. */
  const inUnits = (l: Line, count: number) => {
    const packs = packsOf(byId(l.itemId)), f = factorOf(packs, l.uomId);
    return unitParts(count, packs, f).map((x) => ({
      qty: x.qty, uomId: x.pack?.uomId ?? null,
      unitCost: Math.round(((Number(l.unitCost) || 0) / f) * (x.pack?.factor ?? 1) * 10000) / 10000,
    }));
  };
  /** The supplier takes the bad ones back now: the line keeps the good ones only, and the remarks say so. */
  function takenBack(l: Line, bad: Bad) {
    const item = byId(l.itemId);
    const gone = new Set(bad.serials);
    const left = inUnits(l, pieces(l) - bad.qty);
    setLines((ls) => ls.flatMap((x) => x.key !== l.key ? [x] : left.map((u, i) => ({
      ...x, key: i === 0 ? x.key : Math.max(0, ...ls.map((y) => y.key)) + i,
      qty: String(u.qty), uomId: u.uomId ?? undefined, unitCost: l.unitCost ? String(u.unitCost) : "", reject: undefined,
      serials: x.serials?.filter((r) => !gone.has(r.serial.trim())),
      ...(i > 0 ? { ordered: undefined, hasFree: false, focQty: "" } : {}),
    }))));
    const note = document.getElementById("memo") as HTMLInputElement | null;
    if (note) note.value = [note.value.trim(), tb("memo", {
      qty: partsText(bad.qty, packsOf(item), item?.uom_code ?? "", factorOf(packsOf(item), l.uomId)), code: item?.code ?? "", reason: bad.reason })].filter(Boolean).join(" ");
  }
  const payload = JSON.stringify(
    lines
      .filter((l) => l.itemId && arriving(l) > 0)
      .flatMap((l) => {
        const all = (named(l) ? l.serials ?? [] : []).filter((x) => x.serial.trim());
        const refused = new Set(l.reject && named(l) ? l.reject.serials : []);
        const rej = rejectedQty(l);
        // The free ones are the last named that are not refused.
        const good = all.filter((x) => !refused.has(x.serial.trim())), freeRows = freeOf(l) > 0 ? good.slice(-freeOf(l)) : [];
        const units = all.filter((x) => !freeRows.includes(x));
        const common = {
          itemId: l.itemId, unitCost: Number(l.unitCost) || 0,
          uomId: l.uomId || null,
          sourceLineId: l.sourceLineId ?? null,
          batchNo: l.batchNo?.trim() || null,
          expiryDate: l.expiryDate || null,
        };
        const part = (u: { qty: number; uomId?: string | null; unitCost?: number }, rows: typeof units, rejected: Bad | null) => ({
          ...common, ...u,
          serials: rows.map((x) => x.serial.trim()),
          unitDetails: rows.filter((x) => x.imei2?.trim() || x.deviceSerial?.trim())
            .map((x) => ({ serial: x.serial.trim(), imei2: x.imei2?.trim() || null, deviceSerial: x.deviceSerial?.trim() || null })),
          ...(rejected ? { rejected: { reason: rejected.reason.trim(), outcome: rejected.outcome } } : {}),
        });
        const free = freeOf(l) > 0 ? [{ ...part({ qty: freeOf(l), unitCost: 0 }, freeRows, null), focReasonId: supplierFocId, sourceLineId: null }] : [];
        if (!(Number(l.qty) > 0)) return free;
        // Nine to the shelf and one to quarantine: two lines answering the
        // same order or bill line, so the order still counts ten arrived.
        // Counted in whole units: 3 boxes with a bad packet is 2 boxes and 4 packets, and 1 packet.
        if (!l.reject || rej === 0) return [part({ qty: Number(l.qty) }, units, null), ...free];
        return [
          ...inUnits(l, pieces(l) - rej).map((u) => part(u, units.filter((x) => !refused.has(x.serial.trim())), null)),
          ...inUnits(l, rej).map((u) => part(u, units.filter((x) => refused.has(x.serial.trim())), l.reject!)),
          ...free,
        ];
      })
  );

  // A phone line whose IMEI count is not its quantity cannot post; saying so
  // here saves a round trip to be told.
  const entered = (l: Line) => (l.serials ?? []).filter((x) => x.serial.trim()).length;
  // IMEI for phones and cellular devices; a serial number for Macs, AirPods
  // and Wi-Fi iPads.
  const modeOf = (l: Line): UnitMode => (byId(l.itemId)?.identity === "IMEI" ? "IMEI" : "SERIAL");
  // Every IMEI and serial on the receipt, checked against the books as it is
  // scanned: a phone already received is flagged on its row, not at Post.
  const [onFile, setOnFile] = useState<OnFile>({});
  const serialKey = [...new Set(lines.flatMap((l) => (l.serials ?? [])
    .flatMap((u) => [u.serial, u.imei2 ?? "", u.deviceSerial ?? ""]))
    .map((x) => x.trim()).filter((x) => x.length >= 5))].sort().join(",");
  useEffect(() => {
    if (!serialKey) { setOnFile({}); return; }
    const t = setTimeout(() => { serialsOnFile(serialKey.split(",")).then(setOnFile).catch(() => {}); }, 300);
    return () => clearTimeout(t);
  }, [serialKey]);
  const serialShort = lines.filter((l) => named(l) && arriving(l) > 0
    && (entered(l) !== arriving(l) || rowsProblem(l.serials ?? [], modeOf(l), onFile)));
  const tracked = lines.filter((l) => named(l) && arriving(l) > 0);
  // A refusal says how many, what is wrong and what the supplier is to do.
  const rejectIncomplete = lines.filter((l) => l.reject && l.itemId && (
    rejectedQty(l) === 0 || rejectedQty(l) > pieces(l) || !l.reject.reason.trim() || !l.reject.outcome));
  // Why the courier charge, if switched on, is not ready to post.
  const [carriageBlock, setCarriageBlock] = useState<string | null>(null);
  const imeiLine = tracked.find((l) => l.key === imeiKey) ?? tracked[0] ?? null;
  const supplier = suppliers.find((s) => s.id === partnerId) ?? null;
  const units = lines.reduce((s, l) => s + (l.itemId ? arriving(l) : 0), 0);
  const baseTotal = foreign && !matchedPi && Number(rate) > 0 ? total * Number(rate) : total;
  /** Only when something on the receipt has a number of its own: a carton of soap has no IMEI. */
  const numbered = lines.some((l) => { const i = byId(l.itemId); return !!i?.tracks_serial || i?.identity === "OPTIONAL"; });
  const lineCols = 8 + (order ? 1 : 0) + (matchedPi ? 1 : 0) - (numbered ? 0 : 1);

  // Received against an order but not on it: posts, but the order counts
  // only what it ordered, so it is asked about once before posting.
  const offOrder = order
    ? lines.filter((l) => l.itemId && Number(l.qty) > 0 && !order.lines.some((ol) => ol.itemId === l.itemId))
    : [];
  const [askOffOrder, setAskOffOrder] = useState(false);
  const offOrderOk = useRef(false);
  const postRef = useRef<HTMLButtonElement>(null);

  return (
    <>
      {/* The document's own heading: what it is and where it stands. Its two
        commands sit in the bar at the foot, as on every purchase document. */}
    <DocHeading
      back={order
        ? { href: `/documents/${order.id}`, label: tx("backTo", { doc: order.docNo }) }
        : { href: "/purchases/receive", label: tx("backToGr") }}
      trail={[
        { label: tx("goodsReceipts"), href: "/purchases/receive" },
        ...(order ? [{ label: order.docNo, href: `/documents/${order.id}` }] : []),
      ]}
      title={tx("goodsReceipt")} status={draftId ? tx("stDraft") : tx("stNew")} />
    <form action={formAction} className="form wide gr docsheet waved">
      {/* One submission, one posting. Generated when this form mounts, so a
          double-click or a resent request carries the same key and is handed
          the document the first one posted; a new form is a new key. */}
      <input type="hidden" name="idempotency_key" value={attemptKey} />
      <input type="hidden" name="lines" value={payload} />
      <input type="hidden" name="source_document_id" value={matchedPiId || order?.id || ""} />
      {saveDraft && (
        <>
          <input type="hidden" name="draft_id" value={draftId} />
          {order && <input type="hidden" name="draft_order_id" value={order.id} />}
          <input type="hidden" name="draft_state"
            value={JSON.stringify({ lines: lines.map((l) => ({ ...l, sourceLineId: order ? l.sourceLineId : null })),
              partnerId, currency, rate, docDate, locationId })} />
        </>
      )}



      {state && "error" in state && <div className="alert">{state.error}</div>}
      {draftResult && "error" in draftResult && <div className="alert">{draftResult.error}</div>}
      {draftResult && "ok" in draftResult && !savingDraft && (
        <div className="hint" role="status">{tx("draftSaved")}</div>
      )}

      <div className="card doc-info">
          <div className="card-head"><h2>{tx("receiptDetails")}</h2></div>
          <div className="card-body">
            <div className="doc-fields">
              <div className="field">
                <label htmlFor="partner_id"><Building2 size={13} aria-hidden="true" />{tx("supplier")}</label>
                {order ? (
                  <>
                    <input type="hidden" name="partner_id" value={partnerId} />
                    <input type="text" value={supplier?.name ?? ""} readOnly aria-label={tx("supplier")} />
                  </>
                ) : (
                  <PartnerPicker
                    partners={suppliers as never}
                    value={partnerId}
                    placeholder={tx("typeSupplier")}
                    onPick={(id) => {
                      // Their invoice, and the lines it filled in, belong to the
                      // old supplier. Both go.
                      clearMatch(matchedPiId !== "");
                      setUnmatched(false);
                      setPartnerId(id);
                      // Their currency, at the latest rate on file.
                      const cur = suppliers.find((s) => s.id === id)?.currency || base;
                      fxSwitch.change(cur, cur === base ? "" : String(fx?.options.find((o) => o.code === cur)?.rate ?? ""));
                    }}
                  />
                )}
              </div>
              <div className="field">
                <label htmlFor="location_id"><Warehouse size={13} aria-hidden="true" />{tx("warehouse")}</label>
                <WarehouseSelect locations={locations} id="location_id" name="location_id" value={locationId}
                        onChange={(e) => setLocationId(e.target.value)} required />
              </div>
              <div className="field">
                <label htmlFor="doc_date"><CalendarDays size={13} aria-hidden="true" />{tx("grDate")}</label>
                <input id="doc_date" name="doc_date" type="date" value={docDate}
                  onChange={(e) => setDocDate(e.target.value)} required />
              </div>
              <div className="field">
                <label htmlFor="received_time"><Clock size={13} aria-hidden="true" />{tx("time")}</label>
                <input id="received_time" name="received_time" type="time" value={receivedTime}
                  onChange={(e) => setReceivedTime(e.target.value)} />
              </div>
              {fx && !matchedPi && (
                <CurrencyRate options={fx.options} base={base} currency={currency} rate={rate}
                  date={docDate} pricesIn={fxSwitch.pricesIn}
                  onChange={fxSwitch.change} />
              )}
            </div>
            <div className="doc-info-foot">
            <details className="moredetails" open={!!order || undefined}>
              <summary>{tx("additional")} <span className="page-sub">{tx("additionalSub")}</span></summary>
              <div className="row">
                <div className="field">
                  <label htmlFor="reference"><Hash size={13} aria-hidden="true" />{tx("reference")}</label>
                  <input id="reference" name="reference" type="text"
                    defaultValue={order ? `Against ${order.docNo}` : ""} placeholder={tx("referencePh")} />
                </div>
                <div className="field span-2">
                  <label htmlFor="memo"><StickyNote size={13} aria-hidden="true" />{tx("remarks")}</label>
                  <input id="memo" name="memo" type="text" placeholder={tx("remarksPh")} />
                </div>
              </div>
            </details>
            </div>
            {/* Who the goods are from, in one line once a supplier is chosen —
                not a card standing empty until then. */}
            {supplier && (
              <p className="doc-supplier">
                <Building2 size={15} aria-hidden="true" />
                <span>
                  <strong>{supplier.name}</strong>
                  {[supplier.phone, [supplier.township, supplier.region].filter(Boolean).join(", "),
                    supplier.payment_terms_days != null ? tx("dayTerms", { n: supplier.payment_terms_days }) : null,
                    supplier.currency || base]
                    .filter(Boolean).map((x) => ` · ${x}`).join("")}
                </span>
                <Link href={`/partners/${supplier.id}`} className="linkish">{tx("viewSupplier")}</Link>
              </p>
            )}
          </div>

      </div>

      <MaybeSamePurchase lines={sameTwice} />

      {!order && partnerId && openInvoices.length > 0 && (
        <div className="card">
          <div className="card-head"><h2>{tx("supplierInvoice")}</h2></div>
          <div className="card-body">
            <div className="field">
              <label htmlFor="source_document_id">{tx("matchInvoice")}</label>
            <select id="source_document_id"
              value={matchedPiId || (unmatched ? NONE : "")}
              onChange={(e) => {
                if (e.target.value === NONE) {
                  clearMatch(matchedPiId !== "");
                  setUnmatched(true);
                } else if (e.target.value) {
                  matchInvoice(e.target.value);
                } else {
                  clearMatch(matchedPiId !== "");
                }
              }}
              disabled={!partnerId}>
              {/* An unanswered option only where there is a question. With no
                  supplier, or none of theirs waiting, it says which of those
                  it is; with several waiting it asks. With one waiting there
                  is nothing to ask, so the invoice itself is what shows, and
                  arriving without one moves to the bottom where a deliberate
                  answer belongs. */}
              {!partnerId && <option value="" data-hint>{tx("chooseSupplierFirst")}</option>}
              {partnerId && openInvoices.length === 0 && (
                <option value="">{tx("noInvoiceWaiting")}</option>
              )}
              {partnerId && openInvoices.length > 1 && !matchedPiId && !unmatched && (
                <option value="">{tx("whichInvoice")}</option>
              )}
              {openInvoices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.doc_no} · {shortDate(d.doc_date)} · {tx("lines", { n: d.lines.length })}
                </option>
              ))}
              {partnerId && openInvoices.length > 0 && (
                <option value={NONE}>{tx("notMatched")}</option>
              )}
            </select>
            <span className="hint">
              {matchedPi
                ? autoMatched
                  ? tx("hintAuto", { doc: matchedPi.doc_no })
                  : tx("hintFilled")
                : openInvoices.length > 0
                  ? tx("hintWaiting", { n: openInvoices.length })
                  : partnerId
                    ? tx("hintNothing")
                    : tx("hintNoSupplier")}
            </span>
          </div>
        </div>
      </div>
      )}

      <div className="card">
        <div className="card-head">
          <h2><Package size={18} aria-hidden="true" /> {tx("items")}</h2>
          <span className="actions">
            {matchedPi && <span className="page-sub">{tx("filledFrom", { doc: matchedPi.doc_no })}</span>}
            {!order && waitingOrders.length > 0 && (
              <details className="gr-frompo">
                <summary className="btn ghost">{tx("addFromPo")} <ChevronDown size={14} aria-hidden="true" /></summary>
                <div className="gr-frompo-menu">
                  {waitingOrders.map((o) => (
                    <Link key={o.orderId} href={`/purchases/receive/new?order=${o.orderId}`}>
                      <strong>{o.orderNo}</strong>
                      <span className="subline">{o.lines.map((l) => `${l.itemCode} ${fmt(l.qty)}`).join(", ")}</span>
                    </Link>
                  ))}
                </div>
              </details>
            )}
            <button type="button" className="ghost tiny" onClick={() => document.getElementById("add-items-search")?.focus()}><Plus size={15} aria-hidden="true" /> {tx("addItem")}</button>
          </span>
        </div>
        {!order && waitingOrders.length > 0 && (
          <p className="hint" style={{ padding: "10px 16px 0", margin: 0 }}>
            {tx("openPoHint", { n: waitingOrders.length })}
          </p>
        )}
        <AddItemsBar items={offered} categories={categories} onAdd={addPicks}
          units={order ? "fixed" : matchedPi ? "piece" : "buying"}
          create={order ? undefined : { categories, uoms, onCreated: addItem }}
          available={order ? (id) => order.lines.filter((l) => l.itemId === id).reduce((t, l) => t + l.qty, 0) : undefined}
          availLabel={order ? tx("outstanding") : undefined}
          empty={order ? tx("everyLineOn") : undefined}
          title={order ? tx("outstandingFrom", { doc: order.docNo }) : tx("addBarTitle")}
          sub={order ? tx("addBarSubPo") : tx("addBarSub")} />

        <div className="tablewrap">
          <table className="linetable grlines vgrid">
            <thead>
              <tr>
                <th className="vc-no">{tx("colNo")}</th>
                <th>{tx("colItem")}</th>
                {order && <th className="r">{tx("colOrdered")}</th>}
                {matchedPi && <th className="r">{tx("colBilled")}</th>}
                <th className="r vc-qty">{tx("colReceiveQty")}</th>
                <th>{tx("colUnit")}</th>
                <th className="r vc-price">{tx("colUnitCost")}{foreign && !matchedPi ? ` (${currency})` : ""}</th>
                {numbered && <th>{tx("colImei")}</th>}
                <th className="r">{tx("colSubtotal")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && (
                <tr><td colSpan={lineCols} className="page-sub" style={{ padding: "18px 12px", textAlign: "center" }}>
                  {tx("noItems")}
                </td></tr>
              )}
              {lines.map((l, idx) => {
                const item = byId(l.itemId);
                const side = item && packsOf(item).length > 0 && plain(l) ? linesOfItem(lines, l.itemId, plain) : [];
                const billedLine = matchedPi?.lines.find(
                  (pl) => pl.lineId === l.sourceLineId || pl.itemId === l.itemId);
                const qtyMismatch = matchedPi && billedLine && Math.abs(Number(l.qty) * (packsOf(item).find((p) => p.uomId === l.uomId)?.factor ?? 1) - billedLine.qty) > 0.0001;
                const picking = !l.itemId;
                const n = entered(l);
                const q = arriving(l);
                return (
                  <Fragment key={l.key}>
                    <tr className={imeiLine?.key === l.key ? "gr-current" : undefined}>
                      <td className="vc-no">{idx + 1}</td>
                      <td className="vc-item">
                        {item && !picking ? (
                          <span className="vprod">
                            <span>
                              {(() => {
                                const v = asVariant(item.variant) ?? [];
                                return (
                                  <span className="vname-row">
                                    <span className="vname" title={item.model && v.length ? [item.model, ...v.map((x) => x.o)].join(" · ") : item.name}>{item.model && v.length ? item.model : item.name}
                                      {item.model && v.length > 0 && <span className="vopts-in"> {v.map((x) => x.o).join(" · ")}</span>}</span>
                                    <Link href={`/items/${item.id}`} target="_blank" rel="noopener noreferrer" className="vopen"
                                      title={tx("openInTab", { code: item.code })} aria-label={tx("openItemInTab", { code: item.code })}>
                                      <ExternalLink size={13} aria-hidden="true" />
                                    </Link>
                                  </span>
                                );
                              })()}
                              <span className="vcode">{item.code}</span>
                              {pieces(l) > 0 && (
                                <BadGoodsTag onClick={() => setBadKey(l.key)} stale={rejectIncomplete.includes(l)}
                                  text={l.reject ? partsText(rejectedQty(l), packsOf(item), item.uom_code, factorOf(packsOf(item), l.uomId)) : null} />
                              )}
                            </span>
                          </span>
                        ) : (
                          <span className="subline">{tx("chooseBelow")}</span>
                        )}
                      </td>
                      {order && <td className="r">{l.ordered != null ? fmt(l.ordered) : "—"}</td>}
                      {matchedPi && (
                        <td className="r" style={{ color: qtyMismatch || (l.itemId && !billedLine) ? "var(--warn)" : undefined }}>
                          {billedLine ? fmt(billedLine.qty)
                            : l.itemId ? <span className="subline" style={{ color: "inherit" }}>{tx("notOnBill")}</span>
                              : "—"}
                        </td>
                      )}
                      {side.length > 0 ? <td colSpan={2} className="ust-cell">
                        {side[0] === l ? <UnitSteppers base={{ code: item!.uom_code }} packs={packsOf(item)} label={item!.name} qty={(u) => unitQty(side, u)}
                            onSet={(u, q, done) => setUnits(l.itemId, u, q, done)} />
                          : <span className="ust-more">{l.qty} <LineUnit item={item} uomId={l.uomId} /></span>}
                      </td> : <>
                      <td className="narrow qtycell">
                        <Flagged note={qtyMismatch && tx("qtyMismatch", { qty: fmt(billedLine!.qty), doc: matchedPi!.doc_no })}>
                          <input type="number" min="0" step="any" value={l.qty}
                            onChange={(e) => setLine(l.key, { qty: e.target.value })}
                            aria-label={tx("receiveQty")} />
                        </Flagged>
                      </td>
                      {/* Which unit this quantity is in. Only where the item
                          has packs — one option is a question already answered. */}
                      <td className="narrow unitcell">
                        {(item?.packs ?? []).length > 0 ? (
                          <select value={l.uomId ?? ""} onChange={(e) => setLine(l.key, {
                              uomId: e.target.value,
                              ...(!l.unitCost ? {} : {
                                unitCost: String(priceInUnit(packsOf(item), l.uomId, e.target.value || null, Number(l.unitCost) || 0)) }),
                            })}
                            aria-label={tx("unitFor", { code: item?.code ?? tx("line") })}>
                            <option value="">{item?.uom_code}</option>
                            {(item?.packs ?? []).map((p) => (
                              <option key={p.uomId} value={p.uomId}>{p.code} ({Number(p.factor)})</option>
                            ))}
                          </select>
                        ) : (
                          <span className="subline">{item?.uom_code ?? "—"}</span>
                        )}
                        <UnitSteps packs={item?.packs} base={item?.uom_code} />
                      </td></>}
                      <td className="narrow pricecell">
                        {/* The bill is the cost of these goods, so it is not
                            typed over here. Quantity stays the receiver's to
                            state: what arrived is what arrived. */}
                        <Flagged note={freeLines.includes(l) && !billedLine && tx("needsCost")}>
                          <MoneyInput min="0" value={l.unitCost}
                            onChange={(e) => setLine(l.key, { unitCost: e.target.value })}
                            aria-label={tx("unitCost")} placeholder={tx("costPh")}
                            readOnly={!!billedLine}
                            title={billedLine ? tx("billedAt", { price: fmt(billedLine.unitPrice), doc: matchedPi?.doc_no ?? "" }) : undefined}
                            style={billedLine ? { background: "var(--ground)", cursor: "not-allowed" } : undefined} />
                        </Flagged>
                        <PerUnit item={item} uomId={l.uomId} />
                      </td>
                      {numbered && <td>
                        {item?.identity === "OPTIONAL" && (
                          <TrackMode code={item.code} on={!!l.withSerials} note={false}
                            onChange={(on) => { setLine(l.key, { withSerials: on }); if (on) setImeiKey(l.key); }} />
                        )}
                        {named(l) ? (
                          <span className="gr-imei">
                            <span className={`pill ${q > 0 && n === q && !rowsProblem(l.serials ?? [], modeOf(l), onFile) ? "ok" : "warn"}`}
                              title={n < q ? tx("stillToEnter", { n: q - n }) : undefined}>
                              {tx("entered", { n, q })}
                            </span>
                          </span>
                        ) : item?.variant && item.identity !== "OPTIONAL" ? (
                          <Link href={`/items/${item.id}`} target="_blank" className="subline">{tx("notTracked")}</Link>
                        ) : (
                          <span className="subline">—</span>
                        )}
                      </td>}
                      <td className="r">
                        {fmt(amount(l))}
                        {foreign && !matchedPi && Number(rate) > 0 && fxSwitch.pricesIn === currency && amount(l) > 0 && (
                          <span className="subline" style={{ display: "block" }}>≈ {fmt(amount(l) * Number(rate))} {base}</span>
                        )}
                      </td>
                      <td className="tight vc-act">
                        <div className="line-acts">
                          {item && ((item.packs ?? []).length > 0 || (supplierFocId && !matchedPi)) && <button type="button" className="vicon line-edit" aria-label={tx("editLineN", { n: idx + 1 })} title={tx("editLine")}
                            onClick={() => setEditKey(l.key)}><Pencil size={15} /></button>}
                          <LineRemove onClick={() => removeLine(l.key)} />
                        </div>
                      </td>
                    </tr>
                    {/* Free units, as the purchase invoice shows them: on top of those paid for. */}
                    {freeOf(l) > 0 && item && (
                      <tr className="vline-free">
                        <td className="vc-no" />
                        <td colSpan={order ? 2 : 1}>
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
                        <td><span className="subline">{(item.packs ?? []).find((p) => p.uomId === l.uomId)?.code ?? item.uom_code}</span></td>
                        <td className="r">0</td>
                        {numbered && <td />}
                        <td className="r">0</td>
                        <td />
                      </tr>
                    )}
                    {/* The units under their line, where the sales invoice puts
                        the IMEIs it sells: open until every one is named. */}
                    {named(l) && (
                      <UnitsRow colSpan={lineCols} title={item?.name ?? ""} qty={q} rows={l.serials ?? []}
                        onChange={(rows) => setLine(l.key, { serials: rows })} mode={modeOf(l)} onFile={onFile} />
                    )}
                    {picking && (
                      <tr className="gr-pickrow">
                        <td colSpan={lineCols}>
                          <div className="gr-pick">
                            <ItemPicker
                              mode="purchase"
                              items={items}
                              categories={categories}
                              uoms={uoms}
                              value={l.itemId}
                              onPick={(id) => pickItem(l.key, id)}
                              onCreated={addItem}
                            />
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {/* The lot, for items that keep one. On its own row beneath the
                  line rather than as two more columns: only some items need
                  it, and widening every receipt for the few that do would
                  squeeze the quantities and costs on all the rest. */}
              {lines.filter((l) => byId(l.itemId)?.tracks_batch).map((l) => {
                const item = byId(l.itemId)!;
                return (
                  <tr key={`batch-${l.key}`} className="batchrow">
                    <td colSpan={lineCols}>
                      <span className="batchrow-label">
                        {tx("whichLot", { code: item.code })}
                      </span>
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
                          {tx("expiredOn")}
                        </span>
                      ) : (
                        <span className="hint">
                          {item.tracks_expiry
                            ? tx("bothRequired")
                            : tx("requiredRecall")}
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
          return l && item ? (
            <BadGoods name={item.name} arrived={pieces(l)} unit={factorOf(packsOf(item), l.uomId)} packs={packsOf(item)} base={item.uom_code}
              serials={named(l) ? (l.serials ?? []).map((u) => u.serial.trim()).filter(Boolean) : null} value={l.reject}
              onSave={(bad) => setLine(l.key, { reject: bad ?? undefined })} onTakenBack={(bad) => takenBack(l, bad)} onClose={() => setBadKey(null)} />
          ) : null;
        })()}
        {(() => {
          const l = lines.find((x) => x.key === editKey);
          if (!l) return null;
          const item = byId(l.itemId);
          const close = () => setEditKey(null);
          return (
            <div className="le-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
              <div className="le" role="dialog" aria-modal="true" aria-labelledby="le-title"
                onKeyDown={(e) => {
                  if (e.key === "Escape") close();
                  // Inside the receipt's form: Enter here must not post it.
                  if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") { e.preventDefault(); close(); }
                }}>
                <header className="le-head">
                  <div>
                    <span className="le-eyebrow">{tx("lineN", { n: lines.indexOf(l) + 1 })}</span>
                    <h2 id="le-title">{item?.name ?? tx("item")}</h2>
                    {item?.code && <span className="vcode">{item.code}</span>}
                  </div>
                  <button type="button" className="le-x" aria-label={tx("close")} onClick={close}><X size={18} /></button>
                </header>
                <div className="le-body">
                  {(item?.packs ?? []).length > 0 && (
                    <div className="le-field">{tx("unitsOfItem")}
                      <PackLadder base={item!.uom_code} packs={packsOf(item).map((p) => ({ code: p.code, factor: p.factor }))} />
                    </div>
                  )}
                  {supplierFocId && !matchedPi && (
                    <section className="le-sec">
                      <label className="le-check">
                        <input type="checkbox" checked={!!l.hasFree}
                          onChange={(e) => setLine(l.key, e.target.checked ? { hasFree: true } : { hasFree: false, focQty: "" })} />
                        <span><strong>{tx("freeUnits")}</strong><small>{tx("freeUnitsHint")}</small></span>
                      </label>
                      {l.hasFree && (
                        <div className="le-sub">
                          <label className="le-field le-narrow">{tx("freeQty")}
                            <input type="number" min="0" step="any" value={l.focQty ?? ""} placeholder="0" autoFocus
                              onChange={(e) => setLine(l.key, { focQty: e.target.value })} />
                          </label>
                          {freeOf(l) > 0 && amount(l) > 0 && (
                            <p className="le-note">{tx("freeEach", { units: fmt(arriving(l)), amount: fmt(amount(l)), each: fmt(Math.round((amount(l) / arriving(l)) * 100) / 100) })}</p>
                          )}
                          {freeOf(l) > 0 && named(l) && (
                            <p className="le-note">{tx("freeNumbers", { n: fmt(arriving(l)), paid: fmt(Number(l.qty) || 0), free: fmt(freeOf(l)) })}</p>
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

      {carriage && (
        <CarriageSection couriers={suppliers} base={base} paidFrom={paidFrom ?? []}
          goods={lines.filter((l) => l.itemId && arriving(l) > 0).map((l) => ({ itemId: l.itemId, qty: arriving(l) * factorOf(packsOf(byId(l.itemId)), l.uomId),
            base: byId(l.itemId)?.uom_code, packs: packsOf(byId(l.itemId)) }))}
          onBlocked={setCarriageBlock} />
      )}

      {matchedPi && (
        <div className="hint" style={{ marginBottom: "0.75rem" }}>
          {tx.rich("costFromBill", {
            doc: matchedPi.doc_no,
            fix: (c) => <Link href={`/documents/${matchedPi.id}`} style={{ color: "var(--link)" }}>{c}</Link>,
          })}
        </div>
      )}



      <div className="gr-bottom">
        <div />

        <div className="gr-side">
          <div className="card">
            <div className="card-head"><h2>{tx("summary")}{foreign && !matchedPi ? ` (${currency})` : ` (${base})`}</h2></div>
            <div className="card-body">
              <dl className="gr-sum">
                <dt>{tx("sumLines")}</dt><dd>{lines.filter((l) => l.itemId).length}</dd>
                <dt>{tx("sumUnits")}</dt><dd>{fmt(units)}</dd>
                {matchedPi && unbilledValue > 0 && (
                  <><dt>{tx("notOn", { doc: matchedPi.doc_no })}</dt><dd>{fmt(unbilledValue)}</dd></>
                )}
              </dl>
              <div className="gr-total">
                <span>{tx("total")}</span>
                <span>
                  {fmt(total)}
                  {foreign && !matchedPi && Number(rate) > 0 && (
                    <span className="subline" style={{ display: "block", textAlign: "right" }}>
                      {tx("atRate", { amount: fmt(baseTotal), base, rate: Number(rate).toLocaleString("en-US") })}
                    </span>
                  )}
                </span>
              </div>
            </div>
          </div>

          <details className="card gr-preview">
            <summary className="card-head">
              <h2>{tx("postingPreview")}</h2>
              <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <div className="card-body">
              <table>
                <thead><tr><th>{tx("account")}</th><th className="r">{tx("debit")}</th><th className="r">{tx("credit")}</th></tr></thead>
                <tbody>
                  <tr><td>{tx("inventory")}</td><td className="r">{fmt(baseTotal)}</td><td /></tr>
                  <tr><td>{tx("grir")}{matchedPi ? tx("clears", { doc: matchedPi.doc_no }) : ""}</td><td /><td className="r">{fmt(baseTotal)}</td></tr>
                </tbody>
              </table>
              <p className="subline" style={{ marginTop: 8 }}>
                {tx("previewNote")}
              </p>
            </div>
          </details>
        </div>
      </div>

      <div className="actions form-commit">
        {(serialShort.length > 0 || carriageBlock || rejectIncomplete.length > 0) && (
          <span className="commit-hint" role="status">
            {serialShort.length > 0 ? tx("needImei")
              : rejectIncomplete.length > 0 ? tx("needRefusal")
              : carriageBlock}
          </span>
        )}
        <button type="submit" ref={postRef} disabled={pending || (total === 0 && !lines.some((l) => freeOf(l) > 0)) || serialShort.length > 0 || !!carriageBlock || rejectIncomplete.length > 0}
          onClick={(e) => {
            if (offOrder.length > 0 && !offOrderOk.current) { e.preventDefault(); setAskOffOrder(true); }
          }}>
          {pending ? tx("posting") : tx("postGr")}
        </button>
        {saveDraft && (
          <button type="submit" formAction={draftAction} formNoValidate className="btn ghost"
            disabled={savingDraft || pending}>
            {savingDraft ? tx("saving") : draftId ? tx("updateDraft") : tx("saveAsDraft")}
          </button>
        )}
        {saveDraft && draftId && <DraftDelete draftId={draftId} />}
        {order && (
          <OffOrderConfirm open={askOffOrder} orderNo={order.docNo}
            lines={offOrder.map((l) => ({ name: byId(l.itemId)?.name ?? tx("item"), qty: Number(l.qty) }))}
            onCancel={() => setAskOffOrder(false)}
            onConfirm={() => { setAskOffOrder(false); offOrderOk.current = true; postRef.current?.click(); offOrderOk.current = false; }} />
        )}
      </div>
    </form>
    </>
  );
}
