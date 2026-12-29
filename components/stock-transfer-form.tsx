"use client";
import { StatusBanner } from "@/components/status-banner";
import { WarehouseSelect } from "@/components/warehouse-select";

import { Fragment, useActionState, useEffect, useMemo, useState } from "react";
import { TrackMode } from "./track-mode";
import { SerialEntry, type ScannedSerial } from "./serial-entry";
import { NegativeStockConfirm, type Shortfall } from "./negative-stock-confirm";
import type { ActionResult, PickerItem } from "@/lib/actions";
import { ItemPicker } from "./item-picker";
import { AddItemsBar, type Pick } from "./add-items-bar";
import { useTranslations } from "next-intl";
import { LineRemove } from "./line-remove";
import { useNotice } from "@/components/toast";
import { HelpHint } from "./help-hint";
import { Warehouse as WarehouseIcon, ArrowRightLeft, CalendarDays, Clock, Hash } from "lucide-react";

type Item = PickerItem;
type Node = { id: string; code: string; segment: string; name: string; parent_id: string | null };
type Location = { id: string; code: string; name: string; is_quarantine?: boolean; branch_id?: string };
type StockRow = { item_id: string; location_id: string; qty_on_hand: string };
type Line = { key: number; itemId: string; qty: string; uomId?: string; serials?: ScannedSerial[]; withSerials?: boolean };

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

/**
 * Moves stock between two of the company's own warehouses. No partner, no
 * price — it leaves the source at whatever it was already carried at and
 * reopens at the destination at that same cost, so the company-wide total
 * never moves, only which location holds it.
 */
export function StockTransferForm({
  action,
  items: initialItems,
  locations,
  toLocations,
  stockByLocation,
  shelfSerials = [],
  today,
  categories,
  uoms,
}: {
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  items: Item[];
  locations: Location[];
  /** Where stock may go: any branch. `locations` is where it may come from. */
  toLocations?: Location[];
  stockByLocation: StockRow[];
  /** Handsets on each shelf, so a phone line offers the IMEIs that can move. */
  shelfSerials?: { item_id: string; location_id: string; imei: string }[];
  today: string;
  categories: Node[];
  uoms: { id: string; code: string; name: string }[];
}) {
  const t = useTranslations("inventory");
  const c = useTranslations("common");
  const w = useTranslations("transferWay");
  // One key per form: a double click or a retried request posts once.
  const [attemptKey] = useState(() => crypto.randomUUID());
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    action as never,
    null
  );
  useNotice(state);

  const [items, setItems] = useState<Item[]>(initialItems);
  const addItem = (i: Item) => setItems((xs) => [...xs, i]);

  const [lines, setLines] = useState<Line[]>([]);
  const [fromLocationId, setFromLocationId] = useState(locations[0]?.id ?? "");
  const destinations = toLocations ?? locations;
  const [toLocationId, setToLocationId] = useState(
    destinations.find((l) => l.id !== locations[0]?.id)?.id ?? destinations[0]?.id ?? "");
  const [docDate, setDocDate] = useState(today);
  const [receivedTime, setReceivedTime] = useState("");

  useEffect(() => {
    setReceivedTime(new Date().toTimeString().slice(0, 5));
  }, []);

  const byId = (id: string) => items.find((i) => i.id === id);
  const packsOf = (l: Line) => (named(l) ? [] : byId(l.itemId)?.packs ?? []);
  /** The line in pieces, whatever unit it is typed in. */
  const pieces = (l: Line) => (Number(l.qty) || 0) * Number(packsOf(l).find((p) => p.uomId === l.uomId)?.factor ?? 1);
  /** Names every unit: always for IMEI and SERIAL items, by choice for OPTIONAL ones. */
  const named = (l: Line): boolean => !!byId(l.itemId)?.tracks_serial || (byId(l.itemId)?.identity === "OPTIONAL" && !!l.withSerials);

  const onHandAtFrom = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of stockByLocation) if (r.location_id === fromLocationId) m.set(r.item_id, Number(r.qty_on_hand));
    return m;
  }, [stockByLocation, fromLocationId]);
  const availableHere = (itemId: string) => onHandAtFrom.get(itemId) ?? 0;

  function setLine(key: number, patch: Partial<Line>) {
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  function pickItem(key: number, itemId: string) {
    setLine(key, { itemId });
  }

  /** Search, scan or browse adds here, as it does on invoices and receipts. */
  function addPicks(picks: Pick[]) {
    setLines((ls) => {
      let next = [...ls];
      for (const p of picks) {
        const at = next.find((l) => l.itemId === p.itemId && !l.uomId);
        if (at) { next = next.map((l) => l === at ? { ...l, qty: String((Number(l.qty) || 0) + p.qty) } : l); continue; }
        const blank = next.find((l) => !l.itemId);
        next = blank ? next.map((l) => l === blank ? { ...l, itemId: p.itemId, qty: String(p.qty) } : l)
          : [...next, { key: Math.max(0, ...next.map((l) => l.key)) + 1, itemId: p.itemId, qty: String(p.qty) }];
      }
      return next;
    });
  }

  const addLine = () =>
    setLines((ls) => [...ls, { key: Math.max(0, ...ls.map((l) => l.key)) + 1, itemId: "", qty: "" }]);

  const removeLine = (key: number) =>
    setLines((ls) => ls.filter((l) => l.key !== key));

  const payload = JSON.stringify(
    lines
      .filter((l) => l.itemId && Number(l.qty) > 0)
      .map((l) => ({ itemId: l.itemId, qty: Number(l.qty), uomId: packsOf(l).some((p) => p.uomId === l.uomId) ? l.uomId : null, serials: (named(l) ? l.serials ?? [] : []).map((x) => x.serial) }))
  );
  const serialShort = lines.some((l) => named(l) && Number(l.qty) > 0
    && (l.serials?.length ?? 0) !== Number(l.qty));

  const sameLocation = fromLocationId && toLocationId && fromLocationId === toLocationId;
  // Quarantine at either end is a statement — released after a check, or
  // held because something is wrong — so the description becomes its reason.
  const releasing = !!locations.find((l) => l.id === fromLocationId)?.is_quarantine;
  const holding = !!destinations.find((l) => l.id === toLocationId)?.is_quarantine;
  // To another branch the goods wait on the way until that branch counts them in (lib/transfers.ts sendTransfer).
  const source = locations.find((l) => l.id === fromLocationId), target = destinations.find((l) => l.id === toLocationId);
  const waits = !!source && !!target && !releasing && !holding && source.branch_id !== target.branch_id;

  const [negativeConfirmed, setNegativeConfirmed] = useState(false);
  // The engine requires a reason alongside the confirmation. Confirming
  // without one used to post; now it is refused, and a form that offered the
  // confirmation and not the reason could not complete the move at all.
  const [negativeReason, setNegativeReason] = useState("");
  const [askNegative, setAskNegative] = useState(false);

  const shortages = lines.filter((l) => {
    if (!l.itemId) return false;
    const item = byId(l.itemId);
    return item?.is_stocked && pieces(l) > availableHere(l.itemId);
  });

  return (
    <form action={formAction} className="form wide docsheet rtn">
      <input type="hidden" name="idempotency_key" value={attemptKey} />
      <input type="hidden" name="lines" value={payload} />

      <div className="rtn-layout">
      <div className="rtn-main">
      {state && "error" in state && <div className="alert">{state.error}</div>}

      <div className="card doc-info">
        <div className="card-head"><h2>{t("tr.fromTo")}</h2></div>
        <div className="card-body">
          <div className="doc-fields">
            <div className="field">
              <label htmlFor="from_location_id"><WarehouseIcon size={13} aria-hidden="true" />{t("tr.fromWarehouse")}</label>
              <WarehouseSelect locations={locations} id="from_location_id" name="from_location_id" value={fromLocationId}
                onChange={(e) => setFromLocationId(e.target.value)} required />
            </div>

            <div className="field">
              <label htmlFor="to_location_id"><ArrowRightLeft size={13} aria-hidden="true" />{t("tr.toWarehouse")}</label>
              <WarehouseSelect locations={destinations} id="to_location_id" name="to_location_id" value={toLocationId}
                onChange={(e) => setToLocationId(e.target.value)} required />
            </div>

            <div className="field">
              <label htmlFor="doc_date"><CalendarDays size={13} aria-hidden="true" />{c("date")}</label>
              <input id="doc_date" name="doc_date" type="date" value={docDate}
                onChange={(e) => setDocDate(e.target.value)} required />
            </div>

            <div className="field">
              <label htmlFor="received_time"><Clock size={13} aria-hidden="true" />{t("time")}
                <HelpHint label={t("time")}>{t("tr.timeHint")}</HelpHint>
              </label>
              <input id="received_time" name="received_time" type="time" value={receivedTime}
                onChange={(e) => setReceivedTime(e.target.value)} />
            </div>

            <div className="field">
              <label htmlFor="reference"><Hash size={13} aria-hidden="true" />{t("reference")}</label>
              <input id="reference" name="reference" type="text" placeholder={t("tr.referencePlaceholder")} />
            </div>
          </div>

          {sameLocation && <div className="alert" style={{ marginTop: "0.75rem" }}>{t("tr.twoDifferent")}</div>}
          {!sameLocation && (releasing || holding) && (
            <StatusBanner tone={releasing ? "info" : "warn"} className="mt-banner"
              title={releasing ? t("tr.releaseTitle") : t("tr.intoQuarantineTitle")}
              description={releasing ? t("tr.releaseHint") : t("tr.intoQuarantineHint")} />
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-head"><h2>{t("lines")}</h2></div>

        <AddItemsBar items={items} categories={categories} onAdd={addPicks}
          available={availableHere} stockToggle title={t("tr.addItems")} sub={t("addItemsSub")} />

        <div className="tablewrap">
          <table className="linetable">
            <thead>
              <tr>
                <th>{t("item")}</th><th className="r">{t("tr.availableHere")}</th>
                <th className="r vc-qty">{t("tr.qtyToMove")}</th><th />
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && (
                <tr><td colSpan={4} className="page-sub line-empty">No items yet. Search above, scan a barcode, or use Browse / Add multiple.</td></tr>
              )}
              {lines.map((l) => {
                const item = byId(l.itemId);
                const short = item?.is_stocked && pieces(l) > availableHere(l.itemId);
                return (
                  <Fragment key={l.key}>
                  <tr>
                    <td style={{ minWidth: 240 }}>
                      {item ? (
                        <>
                          <div className="line-item-name">{item.name}</div>
                          <span className="subline">{item.code}</span>
                        </>
                      ) : "—"}
                    </td>
                    <td className="r" style={{ color: short ? "var(--bad)" : undefined }}>
                      {item ? (item.is_stocked ? fmt(availableHere(item.id)) : t("service")) : "—"}
                    </td>
                    <td className="narrow">
                      <input type="number" min="0" step="any" value={l.qty}
                        onChange={(e) => setLine(l.key, { qty: e.target.value })}
                        aria-label={c("quantity")} />
                      {packsOf(l).length > 0 && (
                        <select value={l.uomId ?? ""} aria-label={w("countUnit")} onChange={(e) => setLine(l.key, { uomId: e.target.value || undefined })}>
                          <option value="">{item?.uom_code}</option>
                          {packsOf(l).map((p) => <option key={p.uomId} value={p.uomId}>{p.code} · {p.factor}</option>)}
                        </select>
                      )}
                    </td>
                    <td className="tight">
                      <LineRemove onClick={() => removeLine(l.key)} label={t("removeLine")} />
                    </td>
                  </tr>
                  {item?.identity === "OPTIONAL" && (
                    <tr className="batchrow">
                      <td colSpan={4}>
                        <TrackMode code={item.code} on={!!l.withSerials} onChange={(on) => setLine(l.key, { withSerials: on })} />
                      </td>
                    </tr>
                  )}
                  {item && named(l) && (
                    <tr className="batchrow">
                      <td colSpan={4}>
                        <SerialEntry
                          label={t("tr.serialLabel", { code: item.code })}
                          qty={Number(l.qty) || 0}
                          value={l.serials ?? []}
                          suggestions={shelfSerials
                            .filter((u) => u.item_id === item.id && u.location_id === fromLocationId)
                            .map((u) => u.imei)}
                          onChange={(v) => setLine(l.key, {
                            serials: v,
                            ...(!(Number(l.qty) > 0) || Number(l.qty) === (l.serials?.length ?? 0)
                              ? { qty: String(v.length) } : {}),
                          })}
                        />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {shortages.length > 0 && !negativeConfirmed && (
        <div className="alert">
          <strong>{t("tr.insufficient")}</strong>{" "}
          {t("tr.insufficientBody", { codes: shortages.map((l) => byId(l.itemId)?.code).join(", ") })}
        </div>
      )}

      {shortages.length > 0 && negativeConfirmed && (
        <div className="alert">
          <strong>{t("tr.confirmed")}</strong> {t("tr.confirmedBody")}{" "}
          <button type="button" className="ghost tiny"
                  onClick={() => setNegativeConfirmed(false)}>{t("undo")}</button>
          {/* Required by the engine, so it is asked here rather than refused
              after the fact. A confirmation without a reason records that
              somebody clicked, not what they knew. */}
          <div className="field" style={{ marginTop: "0.5rem" }}>
            <label htmlFor="neg_reason">{t("tr.whyShort")}</label>
            <input id="neg_reason" type="text" required
                   placeholder={t("tr.whyShortPlaceholder")}
                   value={negativeReason}
                   onChange={(e) => setNegativeReason(e.target.value)} />
          </div>
        </div>
      )}

      {negativeConfirmed && (
        <input type="hidden" name="negative_stock_reason" value={negativeReason} />
      )}
      {negativeConfirmed && (
        <input type="hidden" name="allow_negative_stock" value="true" />
      )}

      <NegativeStockConfirm
        open={askNegative}
        shortfalls={shortages.map((l): Shortfall => {
          const item = byId(l.itemId);
          return {
            itemCode: item?.code ?? "",
            itemName: item?.name ?? "",
            uomCode: item?.uom_code ?? "",
            required: pieces(l),
            recorded: availableHere(l.itemId),
          };
        })}
        onCancel={() => setAskNegative(false)}
        onConfirm={() => { setNegativeConfirmed(true); setAskNegative(false); }}
      />

      <div className="card">
        <div className="card-head"><h2><label htmlFor="memo">{c("note")}</label></h2></div>
        <textarea id="memo" name="memo" rows={2} className="rtn-note" required={releasing || holding}
          placeholder={releasing ? t("tr.releaseHint") : holding ? t("tr.intoQuarantineHint") : t("tr.notePlaceholder")} />
      </div>
      </div>

      <aside className="rtn-side">
        <section className="rtn-sec">
        <h2 className="rtn-side-title">{t("tr.summary")}</h2>
        <div className="rtn-total">
          <span>{t("tr.unitsMoving")}</span>
          <strong>{fmt(lines.reduce((s, l) => s + (l.itemId ? pieces(l) : 0), 0))}</strong>
        </div>
        <dl className="rtn-facts">
          <dt>{t("tr.fromWarehouse")}</dt><dd>{locations.find((l) => l.id === fromLocationId)?.name ?? "—"}</dd>
          <dt>{t("tr.toWarehouse")}</dt><dd>{destinations.find((l) => l.id === toLocationId)?.name ?? "—"}</dd>
          <dt>{t("lines")}</dt><dd>{lines.filter((l) => l.itemId && Number(l.qty) > 0).length}</dd>
        </dl>
        {serialShort && <span className="low" role="status">{t("tr.oneImeiPerHandset")}</span>}
        <button className="rtn-post"
          type={shortages.length > 0 && !negativeConfirmed ? "button" : "submit"}
          onClick={
            shortages.length > 0 && !negativeConfirmed
              ? () => setAskNegative(true)
              : undefined
          }
          disabled={
            (shortages.length > 0 && negativeConfirmed && !negativeReason.trim()) ||
            pending || Boolean(sameLocation) || serialShort ||
            lines.every((l) => !l.itemId || Number(l.qty) <= 0)
          }
        >
          {pending ? t("posting") : waits ? w("send", { to: target.name }) : t("tr.post")}
        </button>
        <span className="page-sub">
          {waits ? w("goes", { from: source.name, to: target.name }) : t("tr.postNote")}
        </span>
        </section>
      </aside>
      </div>
    </form>
  );
}
