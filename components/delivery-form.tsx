"use client";
import { WarehouseSelect } from "@/components/warehouse-select";

import { useActionState, useEffect, useState } from "react";
import type { ActionResult, PickerItem } from "@/lib/actions";
import { ItemPicker } from "./item-picker";
import { AddItemsBar, type Pick } from "./add-items-bar";
import { NegativeStockConfirm, type Shortfall } from "./negative-stock-confirm";
import { StockSourceDialog, poolsFor, type OwnershipSplit } from "./stock-source";
import { PartnerPicker } from "./partner-picker";
import { LineRemove } from "./line-remove";
import { UnitToggle } from "./unit-toggle";
import { useNotice } from "@/components/toast";
import { useTranslations } from "next-intl";
import { HelpHint } from "@/components/help-hint";
import { User, Warehouse as WarehouseIcon, CalendarDays, ClipboardList, Hash, StickyNote, Package, Plus } from "lucide-react";

type Node = { id: string; code: string; segment: string; name: string; parent_id: string | null };
type Uom = { id: string; code: string; name: string };
type Partner = { id: string; code: string; name: string };
type Location = { id: string; code: string; name: string };
type StockRow = { item_id: string; location_id: string; qty_on_hand: string };
type FocReason = { id: string; code: string; name: string };
type OpenOrderLine = {
  order_id: string; order_no: string; partner_id: string; location_id: string;
  line_id: string; item_id: string; item_code: string; item_name: string;
  remaining_qty: string;
  pack_uom_id?: string | null; conversion_factor?: string | number | null;
};

type Line = {
  key: number; itemId: string; qty: string;
  /** The unit both quantities are in. Empty is the item's own. */
  uomId?: string;
  focQty: string; focReasonId: string;
  /** "OWNED" or a consignor's id. Which shelf these goods actually came off
   *  — the warehouse cannot tell you, and the accounts differ entirely. */
  source: string;
  /** Set when the line came from an order, so the delivery credits that line. */
  sourceLineId?: string | null;
};

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 4 });

/**
 * A delivery raised on its own.
 *
 * Goods leave for reasons that have no invoice and no order behind them —
 * stock dropped at a shop to be billed at month end, samples given to a
 * customer, promotional stock. Requiring an order or an invoice to move them
 * would mean inventing a document describing a sale that did not happen, in
 * order to record goods that did leave.
 *
 * So the source order is optional, and left blank the delivery simply stands
 * on its own. Choosing one prefills what it still owes and credits the
 * delivery to those lines, which is what keeps an order's outstanding
 * quantity right.
 */
export function DeliveryForm({
  action, customers, items: initialItems, locations, categories, uoms,
  stockByLocation, focReasons, openOrders, today, ownership = [],
  pickLayers = [],
}: {
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  customers: Partner[];
  items: PickerItem[];
  /** Open layers in the order the engine draws them, so the form can say
   *  which batches a quantity would take. */
  pickLayers?: {
    item_id: string; location_id: string;
    batch_no: string | null; expiry_date: string | null; qty: string;
  }[];
  locations: Location[];
  categories: Node[];
  uoms: Uom[];
  stockByLocation: StockRow[];
  focReasons: FocReason[];
  openOrders: OpenOrderLine[];
  today: string;
  /** Consigned stock on hand, per item, warehouse and consignor. */
  ownership?: {
    item_id: string; location_id: string; consignor_id: string;
    consignor_code: string; consignor_name: string; qty: string;
  }[];
}) {
  const t = useTranslations("deliveryForm");
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    action as never, null
  );
  useNotice(state);

  /** See the hidden field below. */
  const [attemptKey] = useState(() => crypto.randomUUID());

  const [items, setItems] = useState(initialItems);
  const [partnerId, setPartnerId] = useState("");
  const [locationId, setLocationId] = useState(locations[0]?.id ?? "");

  /**
   * Which lots a quantity would take, worked out the way the engine will.
   *
   * Same order, same arithmetic: earliest expiry first, untracked layers
   * before dated ones. A preview ordered any other way would show the picker
   * one batch and hand the customer another, which is worse than showing
   * nothing at all.
   */
  const drawFor = (itemId: string, want: number) => {
    let left = want;
    const taken: { batch: string | null; expiry: string | null; qty: number }[] = [];
    for (const lot of (pickLayers ?? []).filter(
      (p) => p.item_id === itemId && p.location_id === locationId)) {
      if (left <= 0.0001) break;
      const take = Math.min(left, Number(lot.qty));
      taken.push({ batch: lot.batch_no, expiry: lot.expiry_date, qty: take });
      left -= take;
    }
    return { taken, short: left > 0.0001 ? left : 0 };
  };
  const [orderId, setOrderId] = useState("");
  const [lines, setLines] = useState<Line[]>([
    { key: 1, itemId: "", qty: "", focQty: "", focReasonId: "", source: "OWNED" },
  ]);
  const [negativeConfirmed, setNegativeConfirmed] = useState(false);
  // The engine requires a reason alongside the confirmation. Confirming
  // without one used to post; now it is refused, and a form that offered the
  // confirmation and not the reason could not complete the move at all.
  const [negativeReason, setNegativeReason] = useState("");
  const [askNegative, setAskNegative] = useState(false);

  const byId = (id: string) => items.find((i) => i.id === id);
  const setLine = (key: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const addLine = () =>
    setLines((ls) => [...ls, {
      key: Math.max(0, ...ls.map((l) => l.key)) + 1,
      itemId: "", qty: "", focQty: "", focReasonId: "", source: "OWNED",
    }]);
  const removeLine = (key: number) =>
    setLines((ls) => (ls.length === 1 ? [{ key: key + 1, itemId: "", qty: "", focQty: "", focReasonId: "", source: "OWNED" }] : ls.filter((l) => l.key !== key)));
  /** Search, scan or browse adds here, as on invoices and receipts. */
  function addPicks(picks: Pick[]) {
    setLines((ls) => {
      let next = [...ls];
      for (const p of picks) {
        const unit = p.uomId ?? "";
        const at = next.find((l) => l.itemId === p.itemId && (l.uomId ?? "") === unit);
        if (at) { next = next.map((l) => l === at ? { ...l, qty: String((Number(l.qty) || 0) + p.qty) } : l); continue; }
        const blank = next.find((l) => !l.itemId);
        next = blank ? next.map((l) => l === blank ? { ...l, itemId: p.itemId, uomId: unit, qty: String(p.qty) } : l)
          : [...next, { key: Math.max(0, ...next.map((l) => l.key)) + 1, itemId: p.itemId, uomId: unit, qty: String(p.qty), focQty: "", focReasonId: "", source: "OWNED" }];
      }
      return next;
    });
  }

  const onHandHere = (itemId: string) =>
    Number(stockByLocation.find((r) => r.item_id === itemId && r.location_id === locationId)
      ?.qty_on_hand ?? 0);

  /** Orders still owing goods to the customer chosen, newest grouping first. */
  const ordersFor = Array.from(
    openOrders
      .filter((o) => !partnerId || o.partner_id === partnerId)
      .reduce((m, o) => {
        if (!m.has(o.order_id)) m.set(o.order_id, { no: o.order_no, lines: [] as OpenOrderLine[] });
        m.get(o.order_id)!.lines.push(o);
        return m;
      }, new Map<string, { no: string; lines: OpenOrderLine[] }>())
  );

  /** Picking an order fills in what it still owes, and credits each line to
   *  the order line it satisfies — otherwise the order never closes. */
  function pickOrder(id: string) {
    setOrderId(id);
    const found = ordersFor.find(([oid]) => oid === id);
    if (!found) return;
    const [, o] = found;
    setPartnerId(o.lines[0].partner_id);
    setLocationId(o.lines[0].location_id);
    setLines(o.lines.map((l, i) => {
      // In the order's unit when what is left makes whole packs of it.
      const packs = Number(l.remaining_qty) / (Number(l.conversion_factor) || 1);
      const whole = !!l.pack_uom_id && Math.abs(packs - Math.round(packs)) < 0.000001;
      return {
        key: i + 1, itemId: l.item_id, uomId: whole ? l.pack_uom_id! : "",
        qty: String(whole ? Math.round(packs) : Number(l.remaining_qty)),
        focQty: "", focReasonId: "", source: "OWNED", sourceLineId: l.line_id,
      };
    }));
  }

  // What each item has on hand at the chosen warehouse, split by owner. The
  // owned figure comes from the same stock map the shortage check uses, so
  // the two can never disagree about how much is ours.
  const splitFor = (itemId: string): OwnershipSplit => ({
    owned: Number(
      stockByLocation.find((s) => s.item_id === itemId && s.location_id === locationId)
        ?.qty_on_hand ?? 0),
    consigned: ownership
      .filter((o) => o.item_id === itemId && o.location_id === locationId)
      .map((o) => ({
        consignorId: o.consignor_id, code: o.consignor_code,
        name: o.consignor_name, qty: Number(o.qty),
      })),
  });

  const [sourceFor, setSourceFor] = useState<number | null>(null);

  const packsOf = (itemId: string) => (byId(itemId)?.packs ?? []).map((p) => ({ uomId: p.uomId, code: p.code, factor: Number(p.factor) }));
  const factorOf = (l: Line) => packsOf(l.itemId).find((p) => p.uomId === l.uomId)?.factor ?? 1;
  /** In the item's own unit, as the shelf is counted. */
  const issuing = (l: Line) => ((Number(l.qty) || 0) + (Number(l.focQty) || 0)) * factorOf(l);

  // Only owned stock can be issued short. Consigned stock is somebody else's
  // and the negative-stock confirmation does not apply to it: you cannot
  // decide on their behalf that goods they own are on the shelf, so the
  // engine refuses it outright and the form says so before it is tried.
  const shortages = lines.filter((l) => {
    if (!l.itemId || l.source !== "OWNED") return false;
    return byId(l.itemId)?.is_stocked && issuing(l) > onHandHere(l.itemId);
  });
  const overConsigned = lines.filter((l) => {
    if (!l.itemId || l.source === "OWNED") return false;
    const have = splitFor(l.itemId).consigned
      .find((c) => c.consignorId === l.source)?.qty ?? 0;
    return issuing(l) > have;
  });
  const shortfalls: Shortfall[] = shortages.map((l) => {
    const item = byId(l.itemId);
    return {
      itemCode: item?.code ?? "", itemName: item?.name ?? "", uomCode: item?.uom_code ?? "",
      required: issuing(l), recorded: onHandHere(l.itemId),
    };
  });
  const shortfallKey = shortfalls.map((s) => `${s.itemCode}:${s.required}:${s.recorded}`).join("|");
  useEffect(() => { setNegativeConfirmed(false); }, [shortfallKey]);

  /* No default reason, deliberately.
     This used to fill in focReasons[0] the moment a free quantity was
     typed. The list is ordered by code, so the first one is "Damaged or
     expired" — and its cost goes to Inventory Adjustment. Anyone giving
     stock away without opening the dropdown booked it as damage: on
     pilot, three promotional units at 15,000 each went to 5300 as 45,000
     of write-off, and nothing on screen said so.
     The reason decides which expense carries the cost, so it is the
     person's to give, not the form's to guess. */

  // Charged and free go as separate lines, the free one carrying its reason,
  // so its cost lands in that expense instead of cost of sales.
  const payload = JSON.stringify(
    lines.flatMap((l) => {
      const out: unknown[] = [];
      if (l.itemId && Number(l.qty) > 0) {
        out.push({
          itemId: l.itemId, qty: Number(l.qty), uomId: l.uomId || null, sourceLineId: l.sourceLineId ?? null,
          source: l.source === "OWNED" ? "OWNED" : "CONSIGNMENT",
          consignorId: l.source === "OWNED" ? null : l.source,
        });
      }
      if (l.itemId && Number(l.focQty) > 0) {
        out.push({
          itemId: l.itemId, qty: Number(l.focQty), uomId: l.uomId || null,
          // Flagged as well as reasoned, so the server can tell a free line
          // that lost its reason from an ordinary one.
          free: true,
          focReasonId: l.focReasonId || null,
          sourceLineId: null,
          source: l.source === "OWNED" ? "OWNED" : "CONSIGNMENT",
          consignorId: l.source === "OWNED" ? null : l.source,
        });
      }
      return out;
    })
  );

  const nothingToPost = lines.every((l) => !l.itemId || issuing(l) <= 0);

  /* A free line with no reason cannot be costed anywhere, and guessing is
     what put a giveaway into the write-off account. Named here rather than
     refused by the engine after the fact. */
  const unexplainedFree = lines.filter(
    (l) => l.itemId && Number(l.focQty) > 0 && !l.focReasonId);

  return (
    /* wide, like every other voucher. This one was the only line-entry
       form left at the 760px .form cap, which is what squeezed its
       columns until the free-reason select ran under Remove. */
    <form action={formAction} className="form wide docsheet">
      {/* One submission, one posting. Generated when this form mounts, so a
          double-click or a resent request carries the same key and is handed
          the document the first one posted; a new form is a new key. */}
      <input type="hidden" name="idempotency_key" value={attemptKey} />

      <input type="hidden" name="lines" value={payload} />
      <input type="hidden" name="source_document_id" value={orderId} />
      {negativeConfirmed && <input type="hidden" name="allow_negative_stock" value="true" />}
      {negativeConfirmed && (
        <input type="hidden" name="negative_stock_reason" value={negativeReason} />
      )}

      {state && "error" in state && <div className="alert">{state.error}</div>}

      <div className="card doc-info">
        <div className="card-head"><h2>{t("details")}</h2></div>
        <div className="card-body">
          <div className="doc-fields cols-4">
            <div className="field">
              <label htmlFor="partner_id"><User size={13} aria-hidden="true" />{t("customer")}</label>
              <PartnerPicker
                partners={customers as never}
                value={partnerId}
                placeholder={t("typeCustomer")}
                onPick={(id) => { setPartnerId(id); setOrderId(""); }}
              />
            </div>
            <div className="field">
              <label htmlFor="location_id"><WarehouseIcon size={13} aria-hidden="true" />{t("fromWarehouse")}</label>
              <WarehouseSelect locations={locations} id="location_id" name="location_id" value={locationId} required
                      onChange={(e) => setLocationId(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="doc_date"><CalendarDays size={13} aria-hidden="true" />{t("date")}</label>
              <input id="doc_date" name="doc_date" type="date" defaultValue={today} required />
            </div>
            {/* Optional on purpose. Blank is the ordinary case for this screen:
                goods leaving with nothing raised beforehand. */}
            <div className="field">
              <label htmlFor="order"><ClipboardList size={13} aria-hidden="true" />{t("againstOrder")}
                <HelpHint label={t("orderHelpLabel")}>
                  {t("orderHelp")}
                </HelpHint>
              </label>
              <select id="order" value={orderId} onChange={(e) => pickOrder(e.target.value)}>
                <option value="">{t("noneOrder")}</option>
                {ordersFor.map(([id, o]) => (
                  <option key={id} value={id}>{o.no}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="doc-info-foot">
          <details className="moredetails">
            <summary>{t("additional")} <span className="page-sub">{t("refNote")}</span></summary>
            <div className="row">
              <div className="field">
                <label htmlFor="reference"><Hash size={13} aria-hidden="true" />{t("reference")}</label>
                <input id="reference" name="reference" type="text" placeholder={t("refPlaceholder")} />
              </div>
              <div className="field span-2">
                <label htmlFor="memo"><StickyNote size={13} aria-hidden="true" />{t("note")}</label>
                <input id="memo" name="memo" type="text" placeholder={t("notePlaceholder")} />
              </div>
            </div>
          </details>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2><Package size={18} aria-hidden="true" /> {t("items")}</h2>
          <button type="button" className="ghost tiny" onClick={addLine}><Plus size={15} aria-hidden="true" /> {t("addItem")}</button>
        </div>
        <AddItemsBar items={items} categories={categories} onAdd={addPicks}
          available={onHandHere} stockToggle title={t("addTitle")}
          sub={t("addSub")} />
        <div className="tablewrap">
          {/* linetable, like every other voucher's line table: this one was
              a bare <table>, so the column sizing the others get never
              applied and the free-reason select ran under the Remove
              button. */}
          <table className="linetable">
            <thead>
              <tr>
                <th>{t("colItem")}</th>
                <th>{t("colSource")}</th>
                <th className="r">{t("colOnHand")}</th>
                <th className="r">{t("colDeliver")}</th>
                <th>{t("colUnit")}</th>
                {focReasons.length > 0 && <th className="r">{t("colFree")}</th>}
                <th />
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const item = byId(l.itemId);
                const short = item?.is_stocked && issuing(l) > onHandHere(l.itemId);
                return (
                  <tr key={l.key}>
                    <td style={{ minWidth: 240 }}>
                      <ItemPicker
                        mode="sales" items={items} categories={categories} uoms={uoms}
                        value={l.itemId}
                        onPick={(id) => setLine(l.key, { itemId: id, uomId: "" })}
                        onCreated={(it) => { setItems((xs) => [...xs, it]); }}
                      />
                    </td>
                    {/* Which shelf. Only asked where there is a choice: an
                        item nobody has consigned to you has one pool, and a
                        picker offering one option is a question with one
                        answer. */}
                    <td style={{ minWidth: 190 }}>
                      {(() => {
                        if (!l.itemId || !item?.is_stocked) return <span style={{ color: "var(--muted)" }}>—</span>;
                        const split = splitFor(l.itemId);
                        if (split.consigned.length === 0) {
                          return (
                            <span className="sourcebtn" style={{ cursor: "default", border: 0 }}>
                              <span className="pooldot owned" /> {t("companyOwned")}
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
                            <span className="avail">{t("pcs", { n: String(chosen.qty) })}</span>
                          </button>
                        );
                      })()}
                    </td>
                    <td className="r" style={{ color: short ? "var(--bad)" : undefined }}>
                      {!item ? "—" : item.is_stocked
                        ? fmt(l.source === "OWNED"
                            ? onHandHere(item.id)
                            : (splitFor(item.id).consigned.find((c) => c.consignorId === l.source)?.qty ?? 0))
                        : t("service")}
                    </td>
                    <td className="narrow">
                      <input type="number" min="0" step="any" value={l.qty} aria-label={t("deliverQty")}
                             onChange={(e) => setLine(l.key, { qty: e.target.value })} />
                    </td>
                    <td>
                      {item && (
                        <UnitToggle base={{ uomId: item.base_uom_id ?? "", code: item.uom_code }} packs={packsOf(item.id)}
                          value={l.uomId ?? ""} onChange={(id) => setLine(l.key, { uomId: id ?? "" })}
                          label={t("unitFor", { code: item.code })} qty={(Number(l.qty) || 0) + (Number(l.focQty) || 0)} />
                      )}
                    </td>
                    {focReasons.length > 0 && (
                      <td className="focqty">
                        <input type="number" min="0" step="any" value={l.focQty} placeholder="0"
                               aria-label={t("freeQty")}
                               onChange={(e) => setLine(l.key, { focQty: e.target.value })} />
                        {Number(l.focQty) > 0 && (
                          <select value={l.focReasonId} aria-label={t("reasonFree")}
                                  required
                                  style={{ marginTop: "0.2rem",
                                           borderColor: l.focReasonId ? undefined : "var(--bad)" }}
                                  onChange={(e) => setLine(l.key, { focReasonId: e.target.value })}>
                            {/* Empty and first, so the reason is chosen
                                rather than inherited from whichever one
                                happens to sort first. */}
                            <option value="">{t("whyFree")}</option>
                            {focReasons.map((r) => (
                              <option key={r.id} value={r.id}>{r.name}</option>
                            ))}
                          </select>
                        )}
                      </td>
                    )}
                    <td className="tight">
                      <LineRemove onClick={() => removeLine(l.key)} />
                    </td>
                  </tr>
                );
              })}
              {/* What each tracked line would actually take off the shelf.
                  Shown before posting because the picker is the person who
                  has to find it, and "24 of B-SHORT" is a different errand
                  from "24 units". */}
              {lines.filter((l) => byId(l.itemId)?.tracks_batch && issuing(l) > 0).map((l) => {
                const item = byId(l.itemId)!;
                const { taken, short } = drawFor(l.itemId, issuing(l));
                return (
                  <tr key={`draw-${l.key}`} className="batchrow">
                    <td colSpan={focReasons.length > 0 ? 7 : 6}>
                      <span className="batchrow-label">{t("willTake", { code: item.code })}</span>
                      {taken.length === 0 ? (
                        <span className="hint">{t("nothingHere")}</span>
                      ) : (
                        taken.map((x, i) => (
                          <span key={i} className="batchtrail-item">
                            <span className="code">{x.batch ?? t("noBatch")}</span>{" "}
                            {fmt(x.qty)}
                            {x.expiry && <span className="batchtrail-exp">{t("expires", { date: x.expiry })}</span>}
                          </span>
                        ))
                      )}
                      {short > 0 && (
                        <span className="hint" style={{ color: "var(--bad)" }}>
                          {t("shortOf", { n: fmt(short) })}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {shortages.length > 0 && !negativeConfirmed && (
        <div className="alert">
          {t.rich("insufficient", { codes: shortages.map((l) => byId(l.itemId)?.code).join(", "), b: (c) => <strong>{c}</strong> })}
        </div>
      )}
      {shortages.length > 0 && negativeConfirmed && (
        <div className="alert">
          {t.rich("confirmed", { b: (c) => <strong>{c}</strong> })}{" "}
          <button type="button" className="ghost tiny"
                  onClick={() => setNegativeConfirmed(false)}>{t("undo")}</button>
          {/* Required by the engine, so it is asked here rather than refused
              after the fact. A confirmation without a reason records that
              somebody clicked, not what they knew. */}
          <div className="field" style={{ marginTop: "0.5rem" }}>
            <label htmlFor="neg_reason">{t("whyShort")}</label>
            <input id="neg_reason" type="text" required
                   placeholder={t("whyPlaceholder")}
                   value={negativeReason}
                   onChange={(e) => setNegativeReason(e.target.value)} />
          </div>
        </div>
      )}

      {sourceFor !== null && (() => {
        const line = lines.find((x) => x.key === sourceFor);
        const item = line ? byId(line.itemId) : null;
        return (
          <StockSourceDialog
            open
            itemLabel={item ? `${item.code} · ${item.name}` : t("item")}
            pools={poolsFor(line ? splitFor(line.itemId) : undefined)}
            value={line?.source ?? "OWNED"}
            onPick={(key) => setLine(sourceFor, { source: key })}
            onClose={() => setSourceFor(null)}
          />
        );
      })()}

      <NegativeStockConfirm
        open={askNegative} shortfalls={shortfalls}
        onCancel={() => setAskNegative(false)}
        onConfirm={() => { setNegativeConfirmed(true); setAskNegative(false); }}
      />


      {unexplainedFree.length > 0 && (
        <div className="alert">
          {t.rich("sayWhyFree", { codes: unexplainedFree.map((l) => byId(l.itemId)?.code).join(", "), b: (c) => <strong>{c}</strong> })}
        </div>
      )}

      {overConsigned.length > 0 && (
        <div className="alert">
          {t("overConsigned")}
        </div>
      )}

      <div className="actions form-commit">
        <button
          type={shortages.length > 0 && !negativeConfirmed ? "button" : "submit"}
          onClick={shortages.length > 0 && !negativeConfirmed
            ? () => setAskNegative(true) : undefined}
          disabled={pending || !partnerId || nothingToPost || overConsigned.length > 0
            || unexplainedFree.length > 0
            || (shortages.length > 0 && negativeConfirmed && !negativeReason.trim())}>
          {pending ? t("posting") : t("post")}
        </button>
        <span className="page-sub">
          {lines.some((l) => l.source !== "OWNED")
            ? t("consignedNote")
            : t("ownedNote")}
        </span>
      </div>
    </form>
  );
}
