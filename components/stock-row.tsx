"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ChevronRight, Users } from "lucide-react";
import { type VariantPart } from "@/components/variant-tags";
import { stockUnits, stockMoves, stockCost, type StockUnit, type StockMove, type StockCost } from "@/lib/stock-detail";
import type { PackSize } from "@/lib/pack-split";
import { ExpiryBar } from "@/components/expiry-pill";
import { UnitStock, UnitQty, UnitCost } from "@/components/unit-stock";
import { StockShelf } from "@/components/stock-shelf";
import { FreeQty } from "@/components/free-qty";
import { packSplit } from "@/lib/pack-split";

/**
 * One sellable item's stock position — a variant, or an item that has none —
 * with its detail folded underneath in four tabs.
 *
 * The line carries what is read at a glance: on hand, spoken for, available,
 * what it cost and what it is worth. Variant details and the warehouse
 * breakdown are already on the page; the units by IMEI and the recent
 * movements are asked for when their tab is opened, one item at a time.
 */

export type StockWarehouseRow = {
  locationId: string; code: string; name: string;
  onHand: number;
  /** Held here but owned by a consignor. Never part of onHand. */
  consigned: number;
  reserved: number;
  /** False for quarantine and goods on the way: on hand, never for sale. */
  sellable: boolean;
  /** On hand here per unit; null where the shop has no packs or the movements do not add up. */
  units?: Record<string, number> | null;
};

export type StockRowItem = {
  id: string; code: string; name: string; nameMy: string | null;
  /** The product it is a configuration of; its own name for a plain item. */
  model: string;
  itemGroupId: string; category: string; uomCode: string;
  /** What a box or a pack of it holds, in pieces. */
  packs: PackSize[];
  /** On hand per unit, as it was bought; null where the page shows no unit columns. */
  units: Record<string, number> | null;
  /** The expiry report on this product; null for a person who may not open it. */
  expiryHref: string | null;
  /** Its shares by shelf life, worst first; empty when nothing here has a date. */
  shelfLife: { band: string; share: number }[];
  barcode: string | null; brandName: string | null;
  onHand: number; consignedQty: number; reservedQty: number; available: number;
  incomingQty: number; projected: number; valueOnHand: number;
  /** Defective, held in a quarantine bin (0218): stock, never available. */
  quarantineQty?: number;
  /** On the way between warehouses (0300): coming to what is in view, and sent out from it. */
  wayIn: number; wayOut: number;
  /** Inside gift baskets on hand, in pieces: beside onHand, never part of it. */
  inBaskets: number;
  /** Every branch is in view, so in and out are the same goods. */
  wholeCompany: boolean;
  /** Whether onHand already includes it (all warehouses) or it sits beside it (one warehouse). */
  quarantineInOnHand?: boolean;
  /** Off for a role without cost.view: the server sends no cost or value, and none is drawn. */
  showCost: boolean;
  lastCost: string | null; lastCostDocNo: string | null; lastCostDocId: string | null; lastCostDate: string | null;
  /** Empty when this item carries no consigned stock. */
  consignors: string[];
  warehouses: StockWarehouseRow[];
  batches: { locationCode: string; batchNo: string | null; expiryDate: string | null; daysLeft: number | null; qty: number }[];
  tracksBatch: boolean; tracksExpiry: boolean;
  /** IMEI or serial: its units have names. */
  tracksSerial: boolean;
  /** Which storage, colour and region. Null for an item with no variants. */
  variant: VariantPart[] | null;
  photoSrc: string | null;
  status: "IN" | "LOW" | "OUT";
};

const money = (v: string | number | null | undefined) =>
  Number(v ?? 0).toLocaleString("en-US", { maximumFractionDigits: 0 });
const qty = (v: number) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 });
const DASH = "—";
const EXPIRING_DAYS = 90;
const DOC: Record<string, string> = {
  GOODS_RECEIPT: "Goods receipt", SALES_INVOICE: "Sale", DELIVERY: "Delivery", STOCK_TRANSFER: "Transfer",
  STOCK_ADJUSTMENT: "Adjustment", SALES_RETURN: "Customer return", PURCHASE_RETURN: "Return to supplier",
  OPENING_BALANCE: "Opening balance", BASKET_MADE: "Gift baskets bundled", BASKET_OPENED: "Gift baskets unbundled",
};

export function StockStatus({ s }: { s: StockRowItem["status"] }) {
  return <span className={`inv-status ${s === "IN" ? "ok" : s === "LOW" ? "low" : "out"}`}>
    {s === "IN" ? "In stock" : s === "LOW" ? "Low stock" : "Out of stock"}
  </span>;
}

export function StockRow({ item, columnCount, unitColumns, showExpiry, showConsigned, showStatus, canConvert }:
  { item: StockRowItem; columnCount: number; unitColumns: string[]; showExpiry: boolean; showConsigned: boolean; showStatus: boolean; canConvert: boolean }) {
  const t = useTranslations("itemsStock");
  const quarantine = (item.quarantineQty ?? 0) > 0 && (
    <div className="subline" title="Defective units held in the quarantine bin. Not available for sale.">
      {item.quarantineInOnHand ? "incl. " : "+ "}{qty(item.quarantineQty ?? 0)} in quarantine
    </div>
  );
  const way = [
    item.wayOut > 0 && `${item.quarantineInOnHand ? "incl. " : ""}${qty(item.wayOut)} ${item.wholeCompany ? "on the way" : "sent out"}`,
    !item.wholeCompany && item.wayIn > 0 && `+ ${qty(item.wayIn)} coming in`,
  ].filter(Boolean).map((text) => <div key={text as string} className="subline stk-way" title="On the way between warehouses. Nobody can sell it until it is counted in.">{text}</div>);
  const nextExpiry = item.shelfLife.length > 0 && <ExpiryBar shares={item.shelfLife} />;
  const inUnit = (n: number) => <UnitQty qty={n} packs={item.packs} base={item.uomCode} />;
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"details" | "warehouses" | "units" | "moves">("details");
  const parts = item.variant ?? [];
  // A shop that trades in packs sees the shelf drawn; units with IMEIs keep their list.
  const shelf = !showStatus && !item.tracksSerial;
  const avg = item.onHand > 0 ? item.valueOnHand / item.onHand : null;

  return (
    <>
      <tr className={`stockrow${open ? " is-open" : ""}${shelf ? " has-shelf" : ""}`} data-open={open || undefined}>
        <td className="expandcell">
          <button type="button" className="rowexpand" aria-expanded={open}
            aria-label={`${open ? "Hide" : "Show"} details of ${item.name}`} onClick={() => setOpen(!open)}>
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </td>
        <td className="code" title={item.code}>{item.code}</td>
        <td className="wrap">
          <button type="button" className="stk-prod" onClick={() => setOpen(!open)}>
            {item.photoSrc && (
              // eslint-disable-next-line @next/next/no-img-element
              <img className="stk-thumb" src={item.photoSrc} alt="" />
            )}
            <span>
              <strong className="clamp2">{item.model}</strong>
              {/* Without a status column only what needs doing something about is said. */}
              {!showStatus && item.status !== "IN" && <StockStatus s={item.status} />}
              <span className="stk-sub">
                {parts.length ? parts.map((p) => p.o).join(" · ") : item.category}
                {item.consignors.length > 0 && <> · <Users size={11} aria-hidden="true" /> consigned</>}
              </span>
            </span>
          </button>
        </td>
        {/* On hand: a figure per unit where the shop trades in packs, one figure where it does not. */}
        {unitColumns.map((code) => (
          <td key={code} className={`r stk-unitcol stk-onhand${code !== item.uomCode && item.units?.[code] ? "" : " stk-none"}`}>{code !== item.uomCode && item.units?.[code] ? qty(item.units[code]) : DASH}</td>
        ))}
        <td className={`r stk-onhand${unitColumns.length > 0 ? " stk-qtycol" : ""}${unitColumns.length > 0 && !item.units?.[item.uomCode] ? " stk-none" : ""}`}>
          {unitColumns.length === 0 ? inUnit(item.onHand)
            : item.units?.[item.uomCode] ? <>{qty(item.units[item.uomCode])} <span className="uq">{item.uomCode}</span></> : DASH}
          {quarantine}{way}
          {item.inBaskets > 0 && <div className="subline stk-way" title={t("inBasketsHint")}>{t("inBaskets", { n: qty(item.inBaskets) })}</div>}
        </td>
        {showConsigned && (
          <td className="r">{item.consignedQty > 0
            ? <Link href="/inventory/consignment" style={{ color: "var(--link)" }}>{qty(item.consignedQty)}</Link> : DASH}</td>
        )}
        <td className={unitColumns.length > 0 ? "r stk-qtycol" : "r"} style={{ color: item.reservedQty > 0 ? "var(--warn)" : undefined }}>
          {item.reservedQty > 0 ? inUnit(item.reservedQty) : DASH}
        </td>
        <td className={unitColumns.length > 0 ? "r stk-qtycol" : "r"} style={{ fontWeight: 600 }}><FreeQty n={item.available} show={inUnit} say={(n) => packSplit(n, item.packs, item.uomCode) ?? `${qty(n)} ${item.uomCode}`} /></td>
        {item.showCost && <td className="r">{avg === null ? DASH : <UnitCost cost={avg} packs={item.packs} base={item.uomCode} />}</td>}
        {item.showCost && <td className="r">{money(item.valueOnHand)}</td>}
        {showExpiry && <td>{!nextExpiry ? DASH : item.expiryHref ? <Link href={item.expiryHref} className="stk-explink">{nextExpiry}</Link> : nextExpiry}</td>}
        {showStatus && <td><StockStatus s={item.status} /></td>}
      </tr>

      {open && shelf && (
        <tr className="stockdetail-row">
          <td colSpan={columnCount}><StockShelf item={item} canConvert={canConvert} /></td>
        </tr>
      )}
      {open && !shelf && (
        <tr className="stockdetail-row">
          <td colSpan={columnCount}>
            {/* One band with a tab switch, no boxes inside it (owner, 2026-12-04). */}
            <div className="stk-bar">
              <div className="segmented" role="tablist" aria-label={`Details of ${item.name}`}>
                {([["details", "Overview"],
                   ...(item.tracksSerial ? [["units", `${item.uomCode === "PCS" ? "IMEIs" : "IMEI / serial"} · ${qty(item.onHand)}`]] : []),
                   ["warehouses", "Where it is"], ["moves", "History"]] as [typeof tab, string][]).map(([k, label]) => (
                  <button key={k} type="button" role="tab" aria-selected={tab === k}
                    className={tab === k ? "seg on" : "seg"} onClick={() => setTab(k)}>{label}</button>
                ))}
              </div>
              <Link href={`/items/${item.id}`} className="stk-open">Open product</Link>
            </div>
            {tab === "details" && <Details item={item} parts={parts} avg={avg} />}
            {tab === "warehouses" && <>
              <Warehouses item={item} wide />
              <UnitStock qty={item.onHand} packs={item.packs} base={item.uomCode} labels={{ unit: "Unit", size: "Holds", left: "On hand in this unit" }} />
              {item.incomingQty > 0 && (
                <p className="hint">{qty(item.incomingQty)} on order · {qty(item.projected)} projected once it arrives.</p>
              )}
            </>}
            {tab === "units" && <Units itemId={item.id} />}
            {tab === "moves" && <Moves itemId={item.id} />}
          </td>
        </tr>
      )}
    </>
  );
}

function Details({ item, parts, avg }: { item: StockRowItem; parts: VariantPart[]; avg: number | null }) {
  const expired = item.batches.filter((b) => b.daysLeft !== null && b.daysLeft < 0).length;
  const soon = item.batches.filter((b) => b.daysLeft !== null && b.daysLeft >= 0 && b.daysLeft <= EXPIRING_DAYS).length;
  return (
    <div className="stk-detail">
      <section>
        <h3>Product</h3>
        <div className="stk-prodline">
          {item.photoSrc && (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="stk-photo" src={item.photoSrc} alt="" />
          )}
          <span><strong>{item.model}</strong>
            {parts.length > 0 && <span className="stk-opts">{parts.map((p) => <span key={p.a} title={p.a}>{p.o}</span>)}</span>}</span>
        </div>
        <dl className="stk-kv">
          <div><dt>Item code</dt><dd className="code">{item.code}</dd></div>
          <div><dt>Barcode</dt><dd className="code">{item.barcode ?? DASH}</dd></div>
          <div><dt>Category</dt><dd>{item.category}</dd></div>
          {item.brandName && <div><dt>Brand</dt><dd>{item.brandName}</dd></div>}
          {item.consignors.length > 0 && <div><dt>Consignor</dt><dd>{item.consignors.join(", ")}</dd></div>}
        </dl>
      </section>
      {item.showCost && <section>
        <h3>What one unit cost (MMK)</h3>
        <CostInfo item={item} avg={avg} />
        {item.consignors.length > 0 && <p className="hint">Consigned units are not the shop&apos;s stock and carry no value here.</p>}
      </section>}
      {/* Units on hand, reserved and available are the row's own columns; this keeps only what they don't say. */}
      {(item.showCost || (item.quarantineQty ?? 0) > 0 || item.incomingQty > 0) && <section>
        <h3>{item.showCost ? "Stock value" : "On hand"}</h3>
        {item.showCost && <span className="stk-big">{money(item.valueOnHand)}<small>MMK</small></span>}
        {(item.quarantineQty ?? 0) > 0 && <p className="hint">{qty(item.quarantineQty ?? 0)} in quarantine, not for sale.</p>}
        {item.incomingQty > 0 && <p className="hint">{qty(item.incomingQty)} on order · {qty(item.projected)} once it arrives.</p>}
      </section>}
      {item.tracksBatch && (
        <section className="wide">
          <h3>Batches on hand
            {soon > 0 && <span className="pill warn" style={{ marginLeft: 8 }}>{soon} expiring</span>}
            {expired > 0 && <span className="pill overdue" style={{ marginLeft: 6 }}>{expired} expired</span>}
          </h3>
          {item.batches.length === 0 ? <p className="hint">Nothing batched yet.</p> : (
            <table className="stk-table">
              <thead><tr><th>Batch</th><th>Warehouse</th>{item.tracksExpiry && <th>Expires</th>}<th className="r">On hand</th></tr></thead>
              <tbody>
                {item.batches.map((b, i) => (
                  <tr key={`${b.batchNo}-${b.locationCode}-${i}`}>
                    <td className="code">{b.batchNo ?? DASH}</td><td className="code">{b.locationCode}</td>
                    {item.tracksExpiry && <td className="code">{b.expiryDate ?? DASH}</td>}
                    <td className="r">{qty(b.qty)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}

/**
 * Average cost and stock value from the page, then the latest receipt's unit
 * built up: supplier price in its currency, the rate, kyat, each landed cost
 * per unit, and the total a unit of that receipt cost.
 */
function CostInfo({ item, avg }: { item: StockRowItem; avg: number | null }) {
  const s = useOnce<StockCost | null>(() => stockCost(item.id));
  const c = s.data;
  const foreign = !!c && c.currency !== "MMK";
  return (
    <>
      <dl className="stk-kv">
        {s.error && <div className="hint" style={{ color: "var(--bad)" }}>{s.error}</div>}
        {!s.data && !s.error && s.data !== null && <div className="hint">Loading…</div>}
        {c && (
          <>
            {foreign && <div><dt>Supplier price</dt><dd className="r">{c.currency} {c.fcUnitPrice.toLocaleString("en-US", { maximumFractionDigits: 2 })}
              <span className="subline"> × {c.rate.toLocaleString("en-US", { maximumFractionDigits: 4 })}</span></dd></div>}
            <div><dt>Purchase price</dt><dd className="r">{money(c.unitCost)}</dd></div>
            {c.landed.map((l) => (
              <div key={l.type}><dt>+ {l.type}</dt><dd className="r">{money(l.perUnit)}</dd></div>
            ))}
            <div className="total"><dt>Unit cost</dt><dd className="r">{money(c.totalUnitCost)}</dd></div>
          </>
        )}
        {s.data === null && <div className="total"><dt>Average cost</dt><dd className="r">{avg === null ? DASH : money(avg)}</dd></div>}
      </dl>
      {c && (
        <p className="stk-foot">From <Link href={`/documents/${c.receiptId}`}>{c.receiptNo ?? DASH}</Link> · {c.receiptDate}
          {avg !== null && (Math.round(avg) === Math.round(c.totalUnitCost)
            ? " · same as the average on hand"
            : <> · average on hand <strong>{money(avg)}</strong></>)}</p>
      )}
    </>
  );
}

function Warehouses({ item, wide = false }: { item: StockRowItem; wide?: boolean }) {
  const anyConsigned = item.warehouses.some((w) => w.consigned > 0);
  if (item.warehouses.length === 0) return <p className="hint">Not held in any warehouse.</p>;
  return (
    <table className={`stk-table${wide ? " wide" : ""}`}>
      <thead>
        <tr><th>Warehouse</th><th className="r">On hand</th>{anyConsigned && <th className="r">Consigned</th>}
          <th className="r">Reserved</th><th className="r">Available</th></tr>
      </thead>
      <tbody>
        {item.warehouses.map((w) => (
          <tr key={w.locationId}>
            <td>{w.name || w.code}</td><td className="r">{qty(w.onHand)}</td>
            {anyConsigned && <td className="r">{w.consigned > 0 ? qty(w.consigned) : DASH}</td>}
            <td className="r">{w.reserved > 0 ? qty(w.reserved) : DASH}</td>
            <td className="r">{w.sellable ? <FreeQty n={w.onHand - w.reserved} /> : DASH}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr><td>Total</td><td className="r">{qty(item.onHand)}</td>{anyConsigned && <td className="r">{qty(item.consignedQty)}</td>}
          <td className="r">{item.reservedQty > 0 ? qty(item.reservedQty) : DASH}</td><td className="r"><FreeQty n={item.available} /></td></tr>
      </tfoot>
    </table>
  );
}

/** One tab's rows, fetched the first time it is shown. */
function useOnce<T>(load: () => Promise<T>) {
  const [s, set] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    let live = true;
    load().then((data) => live && set({ data })).catch((e) => live && set({ error: String(e?.message ?? e) }));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return s;
}

function Units({ itemId }: { itemId: string }) {
  const s = useOnce<StockUnit[]>(() => stockUnits(itemId));
  if (s.error) return <p className="hint" style={{ color: "var(--bad)" }}>{s.error}</p>;
  if (!s.data) return <p className="hint">Loading…</p>;
  if (s.data.length === 0) return <p className="hint">No units on hand.</p>;
  const cost = s.data.some((u) => u.unitCost !== null);
  return (
    <table className="stk-table wide">
      <thead><tr><th>IMEI / serial</th><th>Warehouse</th><th>Status</th><th>Received</th>{cost && <th className="r">Unit cost</th>}</tr></thead>
      <tbody>
        {s.data.map((u) => (
          <tr key={u.id}>
            <td className="code"><Link href={`/imei/${u.id}`}>{u.imei}</Link>{u.imei2 && <span className="subline"> · {u.imei2}</span>}</td>
            <td>{u.location ?? DASH}</td>
            <td>{u.status === "IN_STOCK" ? <span className="inv-status ok">On shelf</span>
              : <span className="inv-status low">{u.status.replace(/_/g, " ").toLowerCase()}</span>}</td>
            <td>{u.receivedId ? <Link href={`/documents/${u.receivedId}`}>{u.receivedOn}</Link> : (u.receivedOn ?? DASH)}
              {u.receivedDate && <span className="subline"> · {u.receivedDate}</span>}</td>
            {cost && <td className="r">{u.unitCost === null ? DASH : money(u.unitCost)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Moves({ itemId }: { itemId: string }) {
  const s = useOnce<StockMove[]>(() => stockMoves(itemId));
  if (s.error) return <p className="hint" style={{ color: "var(--bad)" }}>{s.error}</p>;
  if (!s.data) return <p className="hint">Loading…</p>;
  if (s.data.length === 0) return <p className="hint">Nothing has moved yet.</p>;
  return (
    <table className="stk-table wide">
      <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th>Warehouse</th><th className="r">Qty</th></tr></thead>
      <tbody>
        {s.data.map((m) => (
          <tr key={m.id}>
            <td>{m.date}</td><td>{m.docType ? DOC[m.docType] ?? m.docType.replace(/_/g, " ").toLowerCase() : DASH}</td>
            <td>{m.documentId ? <Link href={`/documents/${m.documentId}`}>{m.docNo ?? DASH}</Link> : DASH}</td>
            <td>{m.location}</td>
            <td className={`r ${m.qty > 0 ? "ok-qty" : "bad"}`}>{m.qty > 0 ? `+${qty(m.qty)}` : qty(m.qty)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
