"use client";
import { WarehouseSelect } from "@/components/warehouse-select";

import { useActionState, useEffect, useRef, useState } from "react";
import { TrackMode } from "./track-mode";
import { SerialEntry, type ScannedSerial } from "./serial-entry";
import type { ActionResult, PickerItem } from "@/lib/actions";
import { linesOfItem, together, unitQty, withUnitQty } from "@/lib/unit-lines";
import { LineUnit, UnitSteppers, UnitToggle, UnitSteps, PerUnit, NextCost, priceInUnit, startLine, packsOf } from "./unit-toggle";
import { ItemPicker } from "./item-picker";
import { AddItemsBar, type Pick } from "./add-items-bar";
import { PartnerPicker } from "./partner-picker";
import { RefundFields, type RefundState } from "./refund-fields";
import { saleStillOwed } from "@/lib/actions";
import { MoneyPreviewDialog } from "./money-preview";
import { previewSalesReturn } from "@/lib/actions";
import type { Channel } from "@/lib/payment-channels";
import type { MoneyPreview } from "@/lib/refund";
import { LineRemove } from "./line-remove";
import { packSplit } from "@/lib/pack-split";
import { useNotice } from "@/components/toast";
import { useTranslations } from "next-intl";
import { Copy, Plus, Building2, User, Warehouse as WarehouseIcon, FileText, CalendarDays, Clock, Hash, ShieldAlert,
  PackageCheck, ClipboardList, XCircle, AlertTriangle, CheckCircle2 } from "lucide-react";
import { HelpHint } from "@/components/help-hint";
import { MoneyInput } from "./money-input";

type Item = PickerItem;
type Node = { id: string; code: string; segment: string; name: string; parent_id: string | null };
type Partner = { id: string; code: string; name: string };
type Location = { id: string; code: string; name: string };
type Line = { key: number; itemId: string; qty: string; unitPrice: string; uomId?: string | null; serials?: ScannedSerial[]; withSerials?: boolean;
  /** The receipt line these units go back against: refused on arrival (D-P7). */
  sourceLineId?: string | null;
  /** Where this line's units came from, when sent back from a receipt:
   *  "Rejected at receipt · <reason>" or "Reported bad · <reason>". */
  origin?: string | null;
  /** How many of them this line may send back: its own units in quarantine. */
  available?: number | null };
type SalesDoc = { id: string; doc_type: string; doc_no: string; doc_date: Date | string;
  partner_id: string; rates?: Record<string, number>;
  /** A purchase made in a foreign currency, and its rate. */
  currency?: string; exchange_rate?: number };

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
// postgres.js sends `date` columns over as Date objects, not strings.
const fmtDate = (d: Date | string) => (typeof d === "string" ? d : d.toISOString()).slice(0, 10);

/**
 * The inverse of an invoice, in every sense that matters for the UI: a
 * sales return brings stock IN (no on-hand check — the opposite of a sale),
 * a purchase return sends stock OUT (on-hand check applies — the opposite
 * of a purchase). Reusing InvoiceForm's shortage logic as-is would check
 * the wrong direction for both.
 */
export function ReturnForm({
  kind,
  action,
  partners,
  items: initialItems,
  locations,
  today,
  categories,
  uoms,
  salesDocs,
  prefill,
  serialPool = [],
  channels,
  stockByLocation,
}: {
  /**
   * Stock per item per location. A supplier return takes goods off one shelf
   * — quarantine, often (0218) — so what is short is short there, not across
   * the company. Without it the company-wide figure is used, as before.
   */
  stockByLocation?: { item_id: string; location_id: string; qty_on_hand: string | number }[];
  /** Customer returns: payment methods by location, for paying money back now. */
  channels?: Record<string, Channel[]>;
  kind: "sales" | "purchase";
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  partners: Partner[];
  items: Item[];
  locations: Location[];
  today: string;
  categories: Node[];
  uoms: { id: string; code: string; name: string }[];
  salesDocs?: SalesDoc[];
  /**
   * Handsets this return could name: for a customer return, the ones out with
   * each customer and the sale they left on; for a supplier return, the ones
   * on each shelf and who supplied them. Offered for one-tap entry.
   */
  serialPool?: { item_id: string; imei: string; partner_id: string;
                 document_id: string | null; location_id: string | null }[];
  /**
   * Arrived here from a goods receipt being cancelled because the goods went
   * back. Everything this return needs is already on that receipt, so it is
   * carried across rather than asked for again.
   */
  prefill?: {
    sourceDocumentId: string; docNo: string; partnerId: string; locationId: string;
    lines: { itemId: string; qty: string; unitPrice: string; uomId?: string | null; serials?: ScannedSerial[]; sourceLineId?: string | null;
             origin?: string | null; available?: number | null }[];
    /** Why these goods go back, when the page knows: a refusal's fault. */
    memo?: string | null;
    /** Sales returns: the goods come back faulty, and this is what is wrong. */
    faulty?: string | null;
    /** The warranty claim this return answers (0221); it records the return. */
    claimId?: string | null;
    /** Sent back from a receipt's defects: what that receipt holds, for the sidebar. */
    receipt?: { docNo: string; orderNo: string | null; ordered: number; received: number;
                rejected: number; found: number; replace: boolean } | null;
  } | null;
}) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    action as never,
    null
  );
  useNotice(state);
  const tx = useTranslations("returnForm");

  /** See the hidden field below. */
  const [attemptKey] = useState(() => crypto.randomUUID());

  const [items, setItems] = useState<Item[]>(initialItems);
  const addItem = (i: Item) => setItems((xs) => [...xs, i]);

  const [lines, setLines] = useState<Line[]>(() =>
    prefill && prefill.lines.length > 0
      // Pieces waiting in quarantine start in the biggest unit that counts them whole.
      ? prefill.lines.map((l, i) => {
          const packs = l.uomId || l.serials?.length ? [] : packsOf(initialItems.find((x) => x.id === l.itemId));
          const n = Number(l.qty) || 0;
          const big = packs.filter((p) => p.factor > 1 && n > 0 && Number.isInteger(n / p.factor)).sort((a, b) => b.factor - a.factor)[0];
          return { key: i + 1, ...l, ...(big ? { uomId: big.uomId, qty: String(n / big.factor),
            unitPrice: String(priceInUnit(packs, null, big.uomId, Number(l.unitPrice) || 0)) } : {}) };
        })
      : []);
  const [partnerId, setPartnerId] = useState(prefill?.partnerId ?? "");
  const [locationId, setLocationId] = useState(prefill?.locationId || locations[0]?.id || "");
  const [docDate, setDocDate] = useState(today);
  const [sourceDocumentId, setSourceDocumentId] = useState(prefill?.sourceDocumentId ?? "");
  const [faulty, setFaulty] = useState(!!prefill?.faulty);
  const [receivedTime, setReceivedTime] = useState("");
  // Money back: kept as credit on the customer, or paid out now.
  const [refundMode, setRefundMode] = useState<"credit" | "now">("credit");
  const [refund, setRefund] = useState<RefundState>({ channelId: "", amount: "", reference: "" });
  // The review: what the posting will do, from a rolled-back dry run.
  const formRef = useRef<HTMLFormElement>(null);
  const confirmed = useRef(false);
  const [review, setReview] = useState<MoneyPreview | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  // IMEI panels opened again after every phone on the line was named.
  const [imeiOpen, setImeiOpen] = useState<number[]>([]);
  const toggleImei = (key: number) => setImeiOpen((ks) => (ks.includes(key) ? ks.filter((k) => k !== key) : [...ks, key]));
  // A refusal from the real posting closes the review so the reason shows.
  useEffect(() => { if (state && "error" in state) setReview(null); }, [state]);

  useEffect(() => {
    setReceivedTime(new Date().toTimeString().slice(0, 5));
  }, []);

  const isSales = kind === "sales";
  const methods = (channels?.[locationId] ?? []);
  const cashMethod = methods.find((c) => c.kind === "CASH" && c.accountId);
  const byId = (id: string) => items.find((i) => i.id === id);
  /** Names every unit: always for IMEI and SERIAL items, by choice for OPTIONAL ones. */
  const named = (l: Line): boolean => !!byId(l.itemId)?.tracks_serial || (byId(l.itemId)?.identity === "OPTIONAL" && !!l.withSerials);
  const returnableDocs = (salesDocs ?? []).filter((d) => d.partner_id === partnerId);
  const sourceDoc = returnableDocs.find((d) => d.id === sourceDocumentId);
  /** The purchase was in yuan (or another currency): prices are entered in it. */
  const sourceFc = !isSales && sourceDoc?.currency && sourceDoc.currency !== "MMK"
    ? sourceDoc.currency : null;
  const sourceIsReceipt = sourceDoc?.doc_type === "GOODS_RECEIPT";

  /**
   * A return against a receipt is priced by that receipt, because what it
   * has to do is clear an accrual of a known size — return a hundred units
   * that arrived at 500 and 50,000 comes off, whatever anyone types. The
   * engine derives it either way; showing something else here would be the
   * screen promising a figure the engine will not post.
   */
  const receiptRate = (itemId: string): number | null => {
    if (!sourceIsReceipt) return null;
    const r0 = sourceDoc?.rates?.[itemId];
    // Shown in the purchase's own currency; the engine prices it by the
    // receipt either way.
    const r = r0 != null && sourceFc ? Math.round((r0 / (sourceDoc!.exchange_rate ?? 1)) * 10000) / 10000 : r0;
    return r === undefined || r === null ? null : Number(r);
  };

  function setLine(key: number, patch: Partial<Line>) {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function pickItem(key: number, itemId: string) {
    const item = byId(itemId);
    const fromReceipt = receiptRate(itemId);
    if (fromReceipt !== null) {
      setLine(key, { itemId, uomId: null, unitPrice: String(fromReceipt) });
      return;
    }
    const price = !item ? "" : isSales ? item.sale_price : item.next_cost;
    setLine(key, { itemId, uomId: null, unitPrice: Number(price) > 0 ? String(Number(price)) : "" });
  }

  // Switching the source re-prices what is already on the form. On a prefilled
  // return this runs once on mount and arrives at the figures already there —
  // both come from the receipt's own rate, which is the point.
  // Picking
  // receipt after the lines were entered is the ordinary way round, and
  // leaving yesterday's next_cost sitting in a locked field would be worse
  // than leaving it editable.
  /** What the chosen sale still has owing: a return on an unpaid bill pays nothing out. */
  const [owed, setOwed] = useState<number | null>(null);
  useEffect(() => {
    setOwed(null);
    if (!isSales || !sourceDocumentId) return;
    let live = true;
    saleStillOwed(sourceDocumentId).then((v) => { if (live) setOwed(v); }).catch(() => {});
    return () => { live = false; };
  }, [isSales, sourceDocumentId]);

  useEffect(() => {
    setLines((ls) => ls.map((l) => {
      const fromReceipt = l.itemId ? receiptRate(l.itemId) : null;
      // The receipt's rate is a piece's; the line may be in boxes.
      return fromReceipt === null ? l : { ...l, unitPrice: String(priceInUnit(packsOf(byId(l.itemId)), null, l.uomId, fromReceipt)) };
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceDocumentId]);

  const addLine = () =>
    setLines((ls) => [...ls, { key: Math.max(0, ...ls.map((l) => l.key)) + 1, itemId: "", qty: "", unitPrice: "" }]);

  /** Search, scan or browse adds here, priced the way picking a line is. */
  function addPicks(picks: Pick[]) {
    setLines((ls) => {
      let next = [...ls];
      for (const p of picks) {
        const item = byId(p.itemId);
        const rate = receiptRate(p.itemId);
        const st = startLine(item, rate !== null ? rate : Number(!item ? 0 : isSales ? item.sale_price : item.next_cost) || 0, { uomId: p.uomId });
        const at = next.find((l) => l.itemId === p.itemId && (l.uomId || null) === st.uomId);
        if (at) { next = next.map((l) => l === at ? { ...l, qty: String((Number(l.qty) || 0) + p.qty) } : l); continue; }
        const fill = { itemId: p.itemId, qty: String(p.qty), unitPrice: st.price > 0 ? String(st.price) : "", uomId: st.uomId };
        const blank = next.find((l) => !l.itemId);
        next = blank ? next.map((l) => l === blank ? { ...l, ...fill } : l)
          : [...next, { key: Math.max(0, ...next.map((l) => l.key)) + 1, ...fill }];
      }
      return next;
    });
  }

  // Against a receipt or from quarantine, a line sends back its own units only.
  const plain = (l: Line) => !l.sourceLineId && l.available == null && !named(l);
  /** A product's units are typed side by side on its first line; each unit is still a line of its own. */
  const setUnits = (itemId: string, uomId: string, qty: string, done: boolean) => {
    const next = withUnitQty(lines, linesOfItem(lines, itemId, plain), uomId, qty, done);
    if (next) { setLines(next); return; }
    addPicks([{ itemId, qty: Number(qty), uomId: uomId || null }]);
    setLines((ls) => together(ls, itemId, plain));
  };

  const removeLine = (key: number) =>
    setLines((ls) => ls.filter((l) => l.key !== key));

  /** The quantity in the item's own unit, for comparing with stock. */
  const baseQty = (l: Line) => (Number(l.qty) || 0)
    * Number((byId(l.itemId)?.packs ?? []).find((p) => p.uomId === l.uomId)?.factor ?? 1);
  /** A shelf count in the item's units: "3 BOX · 4 PCS", or the plain number. */
  const inUnits = (item: Item, qty: number) => packSplit(qty, packsOf(item), item.uom_code) ?? fmt(qty);
  const amount = (l: Line) => (Number(l.qty) || 0) * (Number(l.unitPrice) || 0);
  const total = lines.reduce((s, l) => s + amount(l), 0);
  /* Against a sale: the most a refund can pay out is what this return takes
     the invoice below zero. Unpaid, that is nothing, so "Refund now" is not
     offered and nobody hands cash back on a bill never paid. */
  const refundable = isSales && sourceDocumentId && owed !== null
    ? Math.max(0, Math.round((total - owed) * 100) / 100) : null;
  const noRefund = refundable === 0;
  useEffect(() => {
    if (noRefund && refundMode === "now") setRefundMode("credit");
  }, [noRefund, refundMode]);

  const payload = JSON.stringify(
    lines
      .filter((l) => l.itemId && Number(l.qty) > 0)
      .map((l) => ({ itemId: l.itemId, qty: Number(l.qty), unitPrice: Number(l.unitPrice) || 0, uomId: l.uomId || null,
                     serials: (named(l) ? l.serials ?? [] : []).map((x) => x.serial),
                     sourceLineId: l.sourceLineId ?? null }))
  );
  const units = lines.reduce((t, l) => t + (l.itemId ? baseQty(l) : 0), 0);
  const blocked = lines.reduce((t, l) => t + (l.itemId && l.origin ? baseQty(l) : 0), 0);
  const receipt = prefill?.receipt ?? null;
  const serialShort = lines.some((l) => named(l) && Number(l.qty) > 0
    && (l.serials?.length ?? 0) !== Number(l.qty));

  // Only a purchase return removes stock — a sales return adds it, so
  // there's nothing to run short of.
  const onHand = (item: Item) => stockByLocation
    ? stockByLocation.filter((r) => r.item_id === item.id && r.location_id === locationId)
        .reduce((t, r) => t + Number(r.qty_on_hand), 0)
    : Number(item.on_hand);
  const shortages = lines.filter((l) => {
    if (isSales || !l.itemId) return false;
    const item = byId(l.itemId);
    return item?.is_stocked && baseQty(l) > onHand(item);
  });

  const openReview = async () => {
    if (!formRef.current) return;
    setReviewing(true);
    setReviewError(null);
    try {
      const r = await previewSalesReturn(new FormData(formRef.current));
      if ("error" in r) setReviewError(r.error);
      else setReview(r.preview);
    } finally {
      setReviewing(false);
    }
  };

  // A return filled from a receipt or claim needs no product search; it stays
  // one click away for anything else going back.
  const [adding, setAdding] = useState(!prefill || prefill.lines.length === 0);
  const unitLines = lines.filter((l) => { const it = byId(l.itemId); return !!it && (named(l) || it.identity === "OPTIONAL" || !!l.origin); });

  return (
    <form action={formAction} className="form wide docsheet rtn" ref={formRef}
      onSubmit={(e) => {
        // A customer return is reviewed before it posts; the confirm button
        // submits again with the review behind it.
        if (isSales && !confirmed.current) { e.preventDefault(); void openReview(); }
        confirmed.current = false;
      }}>
      {/* One submission, one posting. Generated when this form mounts, so a
          double-click or a resent request carries the same key and is handed
          the document the first one posted; a new form is a new key. */}
      <input type="hidden" name="idempotency_key" value={attemptKey} />
      <input type="hidden" name="lines" value={payload} />

      <div className="rtn-layout">
      <div className="rtn-main">
      {state && "error" in state && <div className="alert">{state.error}</div>}
      {reviewError && <div className="alert">{reviewError}</div>}

      <div className="card doc-info">
        <div className="card-head"><h2>{tx("returnDetails")}</h2></div>
        <div className="card-body">
          <div className="doc-fields">
            <div className="field">
              <label htmlFor="partner_id">{isSales ? <User size={13} aria-hidden="true" /> : <Building2 size={13} aria-hidden="true" />}{isSales ? tx("customer") : tx("supplier")}</label>
              <PartnerPicker
                partners={partners as never}
                value={partnerId}
                onPick={(id) => { setPartnerId(id); setSourceDocumentId(""); }}
              />
            </div>

            <div className="field">
              <label htmlFor="location_id"><WarehouseIcon size={13} aria-hidden="true" />{tx("warehouse")}</label>
              {/* The receipt's own warehouse where there is one: goods that
                  came into Mandalay go back from Mandalay, and asking again
                  invites picking the wrong shelf. */}
              <WarehouseSelect locations={locations} id="location_id" name="location_id" required
                      value={locationId} onChange={(e) => setLocationId(e.target.value)} />
            </div>

            <div className="field">
              <label htmlFor="source_document_id"><FileText size={13} aria-hidden="true" />{tx("returnAgainst")}
                <HelpHint label={tx("againstHelpLabel")}>
                  {/* What is returned against decides what the return gives
                      back, not only what it costs. A bill means the supplier
                      owes a credit; a receipt they never billed means the
                      accrual for goods we no longer have comes off instead. */}
                  {!sourceDocumentId
                    ? isSales
                      ? tx("helpBlankSales")
                      : tx("helpBlankPurchase")
                    : isSales
                      ? tx("helpSales")
                      : sourceIsReceipt
                        ? tx("helpReceipt")
                        : tx("helpBill")}
                </HelpHint>
              </label>
              <select id="source_document_id" name="source_document_id" value={sourceDocumentId}
                onChange={(e) => setSourceDocumentId(e.target.value)} disabled={!partnerId}>
                <option value="" data-hint>
                  {!partnerId
                    ? (isSales ? tx("chooseCustomerFirst") : tx("chooseSupplierFirst"))
                    : isSales
                      ? tx("notOnInvoice")
                      : tx("notAgainst")}
                </option>
                {returnableDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.doc_no} ·{" "}
                    {d.doc_type === "DELIVERY" ? tx("typeDelivery")
                      : d.doc_type === "GOODS_RECEIPT" ? tx("typeReceipt")
                      : tx("typeInvoice")} · {fmtDate(d.doc_date)}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="doc_date"><CalendarDays size={13} aria-hidden="true" />{tx("date")}</label>
              <input id="doc_date" name="doc_date" type="date" value={docDate}
                onChange={(e) => setDocDate(e.target.value)} required />
            </div>

            {isSales && (
              <div className="field">
                <label htmlFor="received_time"><Clock size={13} aria-hidden="true" />{tx("time")}
                  <HelpHint label={tx("whyTime")}>{tx("whyTimeHint")}</HelpHint>
                </label>
                <input id="received_time" name="received_time" type="time" value={receivedTime}
                  onChange={(e) => setReceivedTime(e.target.value)} />
              </div>
            )}

            <div className="field">
              <label htmlFor="reference"><Hash size={13} aria-hidden="true" />{tx("reference")}</label>
              <input id="reference" name="reference" type="text"
                placeholder={isSales ? tx("refPhSales") : tx("refPhPurchase")} />
            </div>

            {/* A faulty phone does not go back on the shelf (D-P7): it waits in
                the branch's quarantine for the supplier or a write-off. */}
            {isSales && (
              <div className="field span-all">
                <label htmlFor="faulty"><ShieldAlert size={13} aria-hidden="true" />{tx("condition")}</label>
                <label className="check" style={{ fontWeight: 400 }}>
                  <input id="faulty" type="checkbox" name="faulty" checked={faulty}
                    onChange={(e) => setFaulty(e.target.checked)} /> {tx("faulty")}
                </label>
                {faulty && (
                  <input type="text" name="faulty_reason" required placeholder={tx("faultyPh")}
                    aria-label={tx("whatWrong")} defaultValue={prefill?.faulty ?? undefined} />
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h2>{tx("lines")}</h2></div>

        {adding ? (
          <AddItemsBar items={items} categories={categories} onAdd={addPicks}
            stockToggle={!isSales} units="line" title={isSales ? tx("addBarSales") : tx("addBarPurchase")}
            sub={tx("addBarSub")} />
        ) : (
          <div className="rtn-filled">
            <span>{tx("filledFrom", { src: prefill?.docNo || (prefill?.claimId ? tx("theClaim") : tx("theSource")) })}</span>
            <button type="button" className="linkish" onClick={() => setAdding(true)}><Plus size={14} aria-hidden="true" /> {tx("addProduct")}</button>
          </div>
        )}

        <div className="tablewrap">
          <table className="linetable">
            <thead>
              <tr>
                <th>{tx("colItem")}</th>
                <th className="r">{isSales ? tx("colRefCost") : tx("colOnHand")}</th>
                <th className="r vc-qty">{tx("colQty")}</th>
                <th className="r vc-price">{tx("colUnitPrice")}{sourceFc ? ` (${sourceFc})` : ""}</th>
                <th className="r">{tx("colAmount")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && (
                <tr><td colSpan={6} className="page-sub line-empty">{tx("noItems")}</td></tr>
              )}
              {lines.map((l) => {
                const item = byId(l.itemId);
                const side = item && packsOf(item).length > 0 && plain(l) ? linesOfItem(lines, l.itemId, plain) : [];
                const short = !isSales && item?.is_stocked && baseQty(l) > onHand(item);
                const n = l.serials?.length ?? 0;

                return (
                  <tr key={l.key}>
                    <td style={{ minWidth: 150 }}>
                      {item ? (
                        <div className="rtn-item">
                          {item.photo && <span className="vthumb sm"><img src={item.photo} alt="" /></span>}
                          <span>
                            <div className="line-item-name">{item.name}</div>
                            <span className="subline">
                              {item.code}
                              {named(l) && <> · <span className={n > 0 && n === (Number(l.qty) || 0) ? undefined : "low"}>{tx("imeiCount", { n })}</span></>}
                            </span>
                            <UnitSteps packs={item.packs} base={item.uom_code} />
                          </span>
                        </div>
                      ) : "—"}
                    </td>
                    <td className="r">
                      {!item ? (
                        "—"
                      ) : isSales ? <NextCost item={item} uomId={l.uomId} /> : l.available != null ? (
                        // Sent back from a receipt: this line's own units, not the
                        // whole bin's stock repeated on every line.
                        <span>{inUnits(item, l.available)}<span className="subline" style={{ display: "block" }}>{tx("blocked")}</span></span>
                      ) : (
                        <span style={{ color: short ? "var(--bad)" : undefined }}>
                          {item.is_stocked ? inUnits(item, onHand(item)) : tx("service")}
                        </span>
                      )}
                    </td>
                    <td className="narrow">
                      <span className="rtn-qty">
                        {side[0] === l ? <UnitSteppers base={{ code: item!.uom_code }} packs={packsOf(item)} label={item!.name} qty={(u) => unitQty(side, u)}
                            onSet={(u, q, done) => setUnits(l.itemId, u, q, done)} />
                          : side.length > 0 ? <span className="ust-more">{l.qty} <LineUnit item={item} uomId={l.uomId} /></span>
                          : <input type="number" min="0" step="any" value={l.qty}
                          onChange={(e) => setLine(l.key, { qty: e.target.value })}
                          aria-label={tx("quantity")} />}
                        {side.length === 0 && item && (item.packs ?? []).length > 0 && (
                          <UnitToggle dropdown base={{ uomId: item.base_uom_id ?? "", code: item.uom_code }} packs={packsOf(item)}
                            value={l.uomId ?? ""} label={tx("unitFor", { code: item.code })}
                            onChange={(id) => setLine(l.key, { uomId: id,
                              unitPrice: String(priceInUnit(packsOf(item), l.uomId, id, Number(l.unitPrice) || 0,
                                isSales && !sourceDocumentId ? Number(item.sale_price) || null : null)) })} />
                        )}
                      </span>
                    </td>
                    <td className="narrow">
                      <MoneyInput min="0" value={l.unitPrice}
                        onChange={(e) => setLine(l.key, { unitPrice: e.target.value })}
                        readOnly={l.itemId ? receiptRate(l.itemId) !== null : false}
                        title={l.itemId && receiptRate(l.itemId) !== null
                          ? tx("pricedByReceipt")
                          : undefined}
                        aria-label={tx("colUnitPrice")} />
                      <PerUnit item={item} uomId={l.uomId} />
                    </td>
                    <td className="r">{fmt(amount(l))}</td>
                    <td className="tight">
                      <LineRemove onClick={() => removeLine(l.key)} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="totalbar">
          <span style={{ color: "var(--muted)" }}>{tx("total")}</span>
          <span className="big">
            {fmt(total)} {sourceFc ?? "MMK"}
            {sourceFc && sourceDoc?.exchange_rate && (
              <span className="subline" style={{ display: "block" }}>
                {tx("atRate", { amount: fmt(total * sourceDoc.exchange_rate), rate: sourceDoc.exchange_rate.toLocaleString("en-US") })}
              </span>
            )}
          </span>
        </div>
      </div>

      {/* Each handset going back: where it came from, why, and its IMEI. One
          row each; the IMEI entry opens under its row. */}
      {unitLines.length > 0 && (
        <div className="card">
          <div className="card-head"><h2>{isSales ? tx("comingBack") : tx("goingBack")}</h2></div>
          <div className="rtn-units">
            {unitLines.map((l) => {
              const item = byId(l.itemId)!;
              const serials = l.serials ?? [];
              const q = Number(l.qty) || 0;
              const done = q > 0 && serials.length === q;
              const open = imeiOpen.includes(l.key);
              const [what, ...why] = (l.origin ?? "").split(" · ");
              return (
                <div key={l.key} className="rtn-unit">
                  <div className="rtn-unit-row">
                    <strong className="rtn-unit-code">{item.code}</strong>
                    <span className="rtn-unit-why">
                      {l.origin ? <>{what}{why.length > 0 && <span className="page-sub"> · {why.join(" · ")}</span>}</> : <span className="page-sub">{item.name}</span>}
                    </span>
                    {named(l) && done && !open && (
                      <span className="rtn-unit-imei">
                        {serials.map((x) => (
                          <span key={x.serial} className="vimei">
                            IMEI <span className="m">{x.serial}</span>
                            <button type="button" className="vicon" aria-label={tx("copyImei", { imei: x.serial })}
                              onClick={() => navigator.clipboard?.writeText(x.serial)}><Copy size={14} /></button>
                          </span>
                        ))}
                        <button type="button" className="linkish" onClick={() => toggleImei(l.key)}>{tx("change")}</button>
                      </span>
                    )}
                  </div>
                  {item.identity === "OPTIONAL" && (
                    <TrackMode code={item.code} on={!!l.withSerials} onChange={(on) => setLine(l.key, { withSerials: on })} />
                  )}
                  {named(l) && (!done || open) && (
                    <SerialEntry
                      label="IMEIs"
                      qty={q}
                      value={serials}
                      suggestions={serialPool
                        .filter((u) => u.item_id === item.id && u.partner_id === partnerId
                          && (!isSales || !sourceDocumentId || u.document_id === sourceDocumentId)
                          && (isSales || !locationId || u.location_id === locationId))
                        .map((u) => u.imei)}
                      onChange={(v) => setLine(l.key, {
                        serials: v,
                        ...(!(Number(l.qty) > 0) || Number(l.qty) === (l.serials?.length ?? 0)
                          ? { qty: String(v.length) } : {}),
                      })}
                      onDone={open ? () => toggleImei(l.key) : undefined}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {isSales && (
        <div className="card">
          <div className="card-head">
            <h2>{tx("moneyBack")}</h2>
          </div>
          <div className="card-body pos-stack">
            <div className="rtn-radios" role="radiogroup" aria-label={tx("moneyBack")}>
              <label className="rtn-radio">
                <input type="radio" name="refund_mode" checked={refundMode === "credit"} onChange={() => setRefundMode("credit")} />
                <span><b>{tx("keepCredit")}</b><small>{tx("keepCreditHint")}</small></span>
              </label>
              <label className={`rtn-radio${methods.every((c) => !c.accountId) || noRefund ? " off" : ""}`}>
                <input type="radio" name="refund_mode" checked={refundMode === "now"}
                  disabled={methods.every((c) => !c.accountId) || noRefund}
                  onChange={() => {
                    setRefundMode("now");
                    setRefund((r) => ({ ...r, channelId: r.channelId || cashMethod?.id || "", amount: r.amount || String((refundable ?? total) || "") }));
                  }} />
                <span><b>{tx("refundNow")}</b><small>{tx("refundNowHint")}</small></span>
              </label>
            </div>
            <input type="hidden" name="refund" value={refundMode} />
            {refundMode === "credit" ? (
              // The radio already says where the value goes; against an invoice
              // there is more to say.
              sourceDocumentId ? (
                <span className="hint">
                  {noRefund && owed !== null
                    ? tx("unpaidHint", { doc: sourceDoc?.doc_no ?? "", owed: Math.round(owed).toLocaleString("en-US") })
                    : refundable !== null && refundable < total
                      ? tx("partRefundHint", { max: Math.round(refundable).toLocaleString("en-US") })
                      : tx("creditHint")}
                </span>
              ) : null
            ) : (
              <RefundFields channels={methods} value={refund} onChange={setRefund} />
            )}
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-head"><h2><label htmlFor="memo">{tx("note")}</label></h2></div>
        <textarea id="memo" name="memo" rows={2} className="rtn-note" placeholder={tx("notePh")}
          defaultValue={prefill?.memo ?? undefined} />
        {prefill?.claimId && <input type="hidden" name="claim_id" value={prefill.claimId} />}
      </div>
      </div>

      {/* The right column: the document the goods came in on, then what this
          return does and the button that posts it. */}
      <aside className="rtn-side">
        {receipt && (
          <section className="rtn-sec">
            <h2 className="rtn-side-title">{tx("sourceDoc")}</h2>
            <div className="rtn-docs">
              <span><FileText size={14} aria-hidden="true" />{receipt.docNo}</span>
              {receipt.orderNo && <span><ClipboardList size={14} aria-hidden="true" />{receipt.orderNo}</span>}
            </div>
            <ul className="rtn-counts">
              {receipt.ordered > 0 && <li><ClipboardList size={15} aria-hidden="true" /><span>{tx("ordered")}</span><b>{fmt(receipt.ordered)}</b></li>}
              <li><PackageCheck size={15} aria-hidden="true" /><span>{tx("received")}</span><b>{fmt(receipt.received)}</b></li>
              <li className="bad"><XCircle size={15} aria-hidden="true" /><span>{tx("rejectedAtReceipt")}</span><b>{fmt(receipt.rejected)}</b></li>
              <li className="bad"><AlertTriangle size={15} aria-hidden="true" /><span>{tx("defectiveAfter")}</span><b>{fmt(receipt.found)}</b></li>
              <li className="good"><CheckCircle2 size={15} aria-hidden="true" /><span>{tx("goodInStock")}</span><b>{fmt(Math.max(0, receipt.received - receipt.rejected - receipt.found))}</b></li>
            </ul>
          </section>
        )}

        <section className="rtn-sec">
          <h2 className="rtn-side-title">{tx("returnSummary")}</h2>
          <div className="rtn-total">
            <span>{tx("returnTotal")}</span>
            <strong>{fmt(total)} {sourceFc ?? "MMK"}</strong>
          </div>
          <dl className="rtn-facts">
            <dt>{tx("against")}</dt>
            <dd>{sourceDoc ? sourceDoc.doc_no : tx("noDocument")}</dd>
            <dt>{isSales ? tx("unitsComing") : tx("unitsGoing")}</dt>
            <dd>{fmt(units)}{blocked > 0 ? tx("blockedN", { n: fmt(blocked) }) : ""}</dd>
            {isSales ? (
              <>
                <dt>{tx("stockIn")}</dt><dd>{faulty ? tx("quarantine") : tx("backOnShelf")}</dd>
                <dt>{tx("moneyBack")}</dt><dd>{refundMode === "credit" ? tx("keptCredit") : tx("refundedNow")}</dd>
              </>
            ) : (
              <>
                <dt>{tx("stockOut")}</dt><dd>{tx("atCost", { amount: fmt(total) })}</dd>
                {sourceIsReceipt
                  ? <><dt>{tx("accrualCleared")}</dt><dd>{tx("rni", { amount: fmt(total) })}</dd></>
                  : sourceDoc ? <><dt>{tx("supplierOwes")}</dt><dd>{tx("less", { amount: fmt(total) })}</dd></> : null}
                {receipt?.replace && receipt.orderNo && units > 0 && <><dt>{tx("replacements")}</dt><dd>{tx("waitsFor", { order: receipt.orderNo, n: fmt(units) })}</dd></>}
              </>
            )}
          </dl>
          {shortages.length > 0 && (
            <div className="alert">
              {tx("notEnough", { codes: shortages.map((l) => byId(l.itemId)?.code).join(", ") })}
            </div>
          )}
          {serialShort && <span className="low" role="status">{tx("nameImei")}</span>}
          <button type="submit" className="rtn-post" disabled={pending || reviewing || total === 0 || shortages.length > 0 || serialShort}>
            {pending ? tx("posting") : reviewing ? tx("checking") : isSales ? tx("reviewReturn") : tx("postPurchaseReturn")}
          </button>
          <span className="page-sub">
            {isSales
              ? tx("salesNote")
              : tx("purchaseNote")}
          </span>
        </section>
      </aside>
      </div>
      {review && (
        <MoneyPreviewDialog preview={review} busy={pending}
          title={review.refund ? tx("reviewReturnRefund") : tx("reviewReturn")}
          confirmLabel={review.refund ? tx("postReturnRefund") : tx("postReturn")}
          onClose={() => setReview(null)}
          onConfirm={() => { confirmed.current = true; formRef.current?.requestSubmit(); }} />
      )}
    </form>
  );
}
