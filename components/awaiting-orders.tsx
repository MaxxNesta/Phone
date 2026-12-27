"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { qty, shortDate, todayLocal } from "@/lib/format";
import type { AwaitingLine } from "@/lib/queries";

/** Goods that already moved and wait for their invoice: a delivery, or a goods receipt. */
export type MovedGoods = { id: string; docNo: string; what: string[] };

/**
 * What this partner already ordered, as cards above the lines (owner's design,
 * 2026-12-27). On an invoice, choosing one fills the lines from it; on
 * a form that places orders it is only a reminder, so the same goods are not
 * ordered twice. Nothing here blocks: two orders to one supplier are ordinary.
 *
 * Radio buttons: an invoice bills one order, or one delivery or receipt. The
 * chosen one is taken off by clicking it again.
 */
export function AwaitingOrders({
  lines, sales, backTo, onUse, usedOrderId, moved = [], onUseMoved, usedMovedId,
}: {
  lines: AwaitingLine[];
  sales: boolean;
  /** Where the reader is, so a document opened from here leads back to the half-typed form. */
  backTo?: string;
  /** Fill the form from this order, or null to take it off again. Omitted on the forms that place orders. */
  onUse?: (orderId: string | null) => void;
  usedOrderId?: string | null;
  moved?: MovedGoods[];
  onUseMoved?: (id: string | null) => void;
  usedMovedId?: string | null;
}) {
  const t = useTranslations("openOrders");
  if (lines.length === 0 && moved.length === 0) return null;

  const orders: (MovedGoods & { due: string | null })[] = [];
  for (const l of lines) {
    let o = orders.find((x) => x.id === l.order_id);
    if (!o) orders.push(o = { id: l.order_id, docNo: l.doc_no, due: l.due_date, what: [] });
    o.what.push(countOf(l.bill_qty, l.bill_uom_code ?? l.uom_code, l.item_name));
  }
  const today = todayLocal();
  const when = (due: string | null) => {
    if (!due) return <small>{t("noDate")}</small>;
    const late = Math.round((Date.parse(today) - Date.parse(due)) / 86400000);
    return late > 0 ? <small className="late">{t("late", { n: late })}</small>
      : <small>{late === 0 ? t("today") : t("by", { date: shortDate(due) })}</small>;
  };
  const side = sales ? "sales" : "purchase";

  const card = (c: MovedGoods, right: React.ReactNode, on: boolean, pick?: (id: string | null) => void) => {
    const body = (<>
      <span>
        <b>{c.what[0]}{c.what.length > 1 && <em> {t("more", { n: c.what.length - 1 })}</em>}</b>
        <Link href={`/documents/${c.id}${backTo ? `?back=${encodeURIComponent(backTo)}` : ""}`}>{c.docNo}</Link>
      </span>
      {right}
    </>);
    return pick
      ? <label key={c.id} className={`oo-card${on ? " on" : ""}`} title={c.what.join("\n")}>
          <input type="radio" name="fill_from" checked={on} onChange={() => pick(c.id)} onClick={() => { if (on) pick(null); }} />{body}
        </label>
      : <div key={c.id} className="oo-card" title={c.what.join("\n")}>{body}</div>;
  };

  return (
    <section className="oo" aria-label={t(onUse ? "title" : `${side}Title`)}>
      <div className="oo-head">
        <strong>{t(onUse ? "title" : `${side}Title`)}</strong>
        <span>{t(onUse ? `${side}Tick` : `${side}Check`)}</span>
      </div>
      <div className="oo-cards">
        {orders.map((o) => card(o, when(o.due), o.id === usedOrderId, onUse))}
        {moved.map((m) => card(m, <small>{t(sales ? "delivered" : "received")}</small>, m.id === usedMovedId, onUseMoved))}
      </div>
    </section>
  );
}

/** "2 × iPhone 17", "3 CTN × Mama": a plain piece needs no unit. */
export function countOf(n: number, unit: string | null | undefined, item: string) {
  return `${qty(n)}${unit && unit !== "PCS" ? ` ${unit}` : ""} × ${item}`;
}

/**
 * The same warning, narrowed to one line of the new order.
 *
 * The banner says this supplier is owed goods; this says the goods on the
 * line being typed are the goods already coming. That is the sentence that
 * actually stops the duplicate, and it belongs against the line, not in a
 * paragraph above it.
 */
export function AlreadyAwaited({
  lines, sales, backTo,
}: { lines: AwaitingLine[]; sales: boolean; backTo?: string }) {
  if (lines.length === 0) return null;

  const total = lines.reduce((t, l) => t + l.outstanding, 0);
  const where = [...new Map(lines.map((l) => [l.order_id, l.doc_no])).entries()];

  return (
    <span className="awaiting-line">
      {qty(total)} {lines[0].uom_code} already{" "}
      {sales ? "promised" : "on order"} —{" "}
      {where.map(([id, docNo], i) => (
        <span key={id}>
          {i > 0 && ", "}
          <Link href={`/documents/${id}${backTo ? `?back=${encodeURIComponent(backTo)}` : ""}`}>
            {docNo}
          </Link>
        </span>
      ))}
    </span>
  );
}
