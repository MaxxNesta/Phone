"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { PackageOpen } from "lucide-react";
import type { StockRowItem } from "@/components/stock-row";
import { stockCost, type StockCost } from "@/lib/stock-detail";
import { heldUnits, packSplit, unitsText } from "@/lib/pack-split";

const n = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });
const mmk = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 0 });
/** More of one unit than this is a drawing and a number, not a wall of boxes. */
const DRAWN = 30;

/**
 * The opened Stock row of a shop that trades in packs (owner's reference,
 * 2026-12-27): the shelf drawn unit by unit, where it is, and what each unit
 * cost. Open & pack is the only button.
 */
export function StockShelf({ item, canConvert }: { item: StockRowItem; canConvert: boolean }) {
  const t = useTranslations("stockShelf"), tu = useTranslations("openPack");
  const base = item.uomCode;
  const units = [...item.packs].sort((a, b) => b.factor - a.factor);
  const now = item.units ?? { [base]: item.onHand };
  // Everything on hand that cannot be sold: reserved, defective in quarantine, or on the way to another warehouse.
  const quarantined = item.quarantineInOnHand ? item.quarantineQty ?? 0 : 0;
  const held = heldUnits(item.onHand - Math.max(0, item.available), now, item.packs, base);
  const cost = item.onHand > 0 ? item.valueOnHand / item.onHand : null;
  const lines = [...units, { code: base, factor: 1 }];

  return (
    <div className="shelf">
      <div className="shelf-cols">
        <section>
          <h3>{t("onShelf")}
            <span className="shelf-key"><i className="free" />{t("available")}<i className="held" />{item.quarantineInOnHand && item.wayOut > 0 ? t("reservedOrWay") : quarantined > 0 ? t("reservedOrDefective") : t("reserved")}</span>
          </h3>
          {item.onHand <= 0 ? <p>{t("empty")}</p> : lines.map((u, i) => {
            const have = now[u.code] ?? 0;
            if (have <= 0 && u.code !== base) return null;
            const inner = lines[i + 1];
            const part = held.part === u.code ? 1 : 0;
            const taken = held.units[u.code] ?? 0;
            return (
              <div key={u.code} className="shelf-line">
                <div className="shelf-n"><b>{n(have)}</b> {u.code}<small>{inner ? t("holds", { n: n(u.factor / inner.factor), unit: inner.code }) : units.length ? t("loose") : ""}</small></div>
                <Drawn size={inner ? Math.min(i, 2) : 3} cells={inner ? u.factor / inner.factor : 0} free={have - taken - part} part={part} held={taken}
                  label={[`${n(have - taken - part)} ${u.code} ${t("available")}`, taken > 0 && `${n(taken)} ${u.code} ${t("reserved")}`, part > 0 && t("part", { unit: u.code })].filter(Boolean).join(", ")} />
              </div>
            );
          })}
          {item.available < 0 && <p><b className="free-short">{t("short", { n: packSplit(-item.available, item.packs, base) ?? `${n(-item.available)} ${base}` })}.</b> {t("shortHint")}</p>}
        </section>

        <section>
          <h3>{t("where")}</h3>
          {item.warehouses.length === 0 ? <p>{t("nowhere")}</p> : item.warehouses.map((w) => (
            <div key={w.locationId} className="shelf-row"><span>{w.name || w.code}</span>
              <span>{w.units ? unitsText(w.units, item.packs, base) : packSplit(w.onHand, item.packs, base) ?? `${n(w.onHand)} ${base}`}
                {w.consigned > 0 && <small>{t("consigned", { n: n(w.consigned), unit: base })}</small>}</span></div>
          ))}
          {!item.wholeCompany && item.wayIn > 0 && <p><Link href="/inventory/transfer?state=OPEN">{t("comingIn", { n: packSplit(item.wayIn, item.packs, base) ?? `${n(item.wayIn)} ${base}` })}</Link></p>}
          {!item.quarantineInOnHand && item.wayOut > 0 && <p><Link href="/inventory/transfer?state=OPEN">{t("sentOut", { n: packSplit(item.wayOut, item.packs, base) ?? `${n(item.wayOut)} ${base}` })}</Link></p>}
          {item.incomingQty > 0 && <p>{t("onOrder", { n: packSplit(item.incomingQty, item.packs, base) ?? `${n(item.incomingQty)} ${base}` })}</p>}
        </section>

        {item.showCost && (
          <section>
            <h3>{t("avgCost")}</h3>
            {cost === null ? <p>—</p> : lines.map((u) => (
              <div key={u.code} className="shelf-row"><span>1 {u.code}</span><span>{mmk(cost * u.factor)} MMK</span></div>
            ))}
            <LastReceipt itemId={item.id} unit={base} />
          </section>
        )}
      </div>

      {item.tracksBatch && item.batches.length > 0 && (
        <section className="shelf-batches">
          <h3>{t("batches")}</h3>
          <table className="stk-table">
            <thead><tr><th>{t("batch")}</th><th>{t("warehouse")}</th>{item.tracksExpiry && <th>{t("expires")}</th>}<th className="r">{t("onHand")}</th></tr></thead>
            <tbody>{item.batches.map((b, i) => (
              <tr key={`${b.batchNo}-${b.locationCode}-${i}`}>
                <td className="code">{b.batchNo ?? "—"}</td><td className="code">{b.locationCode}</td>
                {item.tracksExpiry && <td className="code">{b.expiryDate ?? "—"}</td>}
                <td className="r">{packSplit(b.qty, item.packs, base) ?? `${n(b.qty)} ${base}`}</td>
              </tr>
            ))}</tbody>
          </table>
        </section>
      )}

      <footer>
        {canConvert && item.packs.length > 0 && item.onHand > 0 && (
          <Link href={`/inventory/open-pack?item=${item.id}`} className="btn shelf-open"><PackageOpen size={16} aria-hidden="true" /> {tu("title")}</Link>
        )}
        <span className="shelf-links">
          <Link href={`/items/${item.id}`}>{t("openProduct")}</Link>
          <Link href={`/inventory/movements?item=${item.id}`}>{t("movements")}</Link>
        </span>
      </footer>
    </div>
  );
}

/** One unit's stock as pictures: solid is available, dashed is reserved, half and half is a pack with some of it reserved. */
function Drawn({ size, cells, free, part, held, label }: { size: number; cells: number; free: number; part: number; held: number; label: string }) {
  const each = Number.isInteger(free) && Number.isInteger(held) && free >= 0 && free + part + held <= DRAWN;
  const kinds = ([["free", free], ["part", part], ["held", held]] as const).filter(([, k]) => k > 0);
  return (
    <div className="shelf-draw" data-size={size} role="img" aria-label={label}>
      {kinds.map(([kind, k]) => each ? Array.from({ length: k }, (_, i) => <Unit key={kind + i} kind={kind} cells={cells} />)
        : <span key={kind} className="shelf-many"><Unit kind={kind} cells={cells} /> × {n(k)}</span>)}
    </div>
  );
}

/** A box with what it holds inside it, up to a dozen; more than that is drawn as six. */
function Unit({ kind, cells }: { kind: "free" | "part" | "held"; cells: number }) {
  if (kind === "part") return <span className="shelf-part"><Unit kind="held" cells={cells} /><Unit kind="free" cells={cells} /></span>;
  if (!cells) return <svg className={`shelf-u ${kind}`} viewBox="0 0 16 16" aria-hidden="true"><circle className="o" cx="8" cy="8" r="7" /></svg>;
  const count = Number.isInteger(cells) && cells >= 2 && cells <= 12 ? cells : 6;
  const cols = count <= 4 ? 2 : count <= 9 ? 3 : 4, rows = Math.ceil(count / cols);
  const w = (26 - (cols - 1) * 2) / cols, h = (26 - (rows - 1) * 2) / rows;
  return (
    <svg className={`shelf-u ${kind}`} viewBox="0 0 36 36" aria-hidden="true">
      <rect className="o" x="1" y="1" width="34" height="34" rx="7" />
      {Array.from({ length: count }, (_, i) => (
        <rect key={i} className="c" x={5 + (i % cols) * (w + 2)} y={5 + Math.floor(i / cols) * (h + 2)} width={w} height={h} rx="1.5" />
      ))}
    </svg>
  );
}

/** Where the latest cost came from, on one line: purchase price, carriage and the rest, and the receipt. */
function LastReceipt({ itemId, unit }: { itemId: string; unit: string }) {
  const t = useTranslations("stockShelf");
  const [c, set] = useState<StockCost | null>(null);
  useEffect(() => {
    let live = true;
    stockCost(itemId).then((r) => { if (live) set(r); }).catch(() => {});
    return () => { live = false; };
  }, [itemId]);
  if (!c) return null;
  const sum = c.landed.length ? `${mmk(c.unitCost)} ${c.landed.map((l) => `+ ${l.type} ${mmk(l.perUnit)}`).join(" ")} = ${mmk(c.totalUnitCost)}` : mmk(c.totalUnitCost);
  return <p>{t("lastReceipt")} <Link href={`/documents/${c.receiptId}`}>{c.receiptNo ?? c.receiptDate}</Link>: {sum} / {unit}</p>;
}
