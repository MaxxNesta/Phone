import { todayLocal } from "@/lib/format";
import { getCompany, rejectedOnReceipt } from "@/lib/queries";
import Link from "next/link";
import { getFormData, createStockAdjustment } from "@/lib/actions";
import { allCategories } from "@/lib/tree";
import { sql } from "@/lib/db";
import { AdjustmentForm } from "@/components/adjustment-form";
import { ErpCrumbs } from "@/components/erp-worklist";
import { DocHeading } from "@/components/doc-heading";
import { HelpHint } from "@/components/help-hint";
import { OutOrCount } from "@/components/give-out-head";
import { getTranslations } from "next-intl/server";

export default async function NewStockAdjustment({
  searchParams,
}: {
  searchParams?: Promise<{ writeoff?: string; count?: string; kind?: string }>;
}) {
  const { writeoff, count, kind } = (await searchParams) ?? {};
  const t = await getTranslations("inventory");
  const c = await getTranslations("common");
  const n = await getTranslations("nav");
  const d = await getFormData();
  // The layout already read the company; this is that same cached read.
  const co = await getCompany();
  if (!co) return <div className="empty">{c("noCompany")}</div>;
  const categories = await allCategories(co.id);
  const today = todayLocal();

  /**
   * Opened from a goods receipt's defects (Path B): the units still in
   * quarantine that the supplier will neither take back nor credit, written
   * off from the bin they sit in, each line naming the receipt line it came
   * in on so the receipt can say what became of it.
   */
  const prefill = writeoff ? await (async () => {
    const [gr] = await sql`
      select id, doc_no from document
       where id = ${writeoff} and company_id = ${co.id} and doc_type = 'GOODS_RECEIPT' and status = 'POSTED'`;
    if (!gr) return null;
    const rows = (await rejectedOnReceipt(gr.id)) as any[];
    const held = rows.map((r) => {
      const us = r.units as any[];
      const serials = us.filter((u) => u.stillHeld).map((u) => String(u.imei));
      const qty = us.length ? serials.length
        : Math.max(0, Number(r.qty) - Number(r.returned) - Number(r.written_off ?? 0));
      return { r, serials, qty };
    }).filter((x) => x.qty > 0);
    if (held.length === 0) return null;
    // One adjustment is one bin: the first one holding these units.
    const bin = String(held[0].r.location_id);
    const here = held.filter((x) => String(x.r.location_id) === bin);
    const why = (src: string) => [...new Set(here.filter((x) => x.r.source === src).map((x) => String(x.r.reject_reason)))];
    return {
      docNo: String(gr.doc_no),
      locationId: bin,
      lines: here.map((x) => ({
        itemId: String(x.r.item_id), qty: String(-x.qty), sourceLineId: String(x.r.line_id),
        // What these units came in at: the cost the write-off takes off stock.
        cost: Number(x.r.piece_cost),
        serials: x.serials.map((serial) => ({ serial })),
        origin: `${x.r.source === "FOUND" ? "Reported bad" : "Rejected at receipt"} · ${String(x.r.reject_reason)}`,
      })),
      memo: [
        ...why("REFUSED").map((r) => `Rejected at receipt: ${r}.`),
        ...why("FOUND").map((r) => `Reported bad: ${r}.`),
      ].join(" ") + ` (${gr.doc_no}) Written off: the supplier will not take it back or credit it.`,
    };
  })() : null;

  /**
   * Opened from a stock count (0261): its differences still to settle, for
   * this kind. A count adjustment takes the lost and adds the found (Adjust
   * Amount); a write-off takes the damaged (Inventory Damage). Phones go
   * one line per product with their IMEIs; quantities as they were counted.
   */
  const fromCount = !prefill && count && /^[0-9a-f-]{36}$/i.test(count) ? await (async () => {
    const [sc] = await sql`select id, count_no, location_id from stock_count where id = ${count} and company_id = ${co.id} and status = 'SENT'`;
    if (!sc) return null;
    const damage = kind === "damage";
    const rows = await sql`
      select x.item_id, x.serial, x.qty::float as qty, x.unit_cost::float as cost, x.reason
        from stock_count_line x
       where x.count_id = ${sc.id} and x.item_id is not null and x.resolved_document_id is null and x.handled_at is null
         and ${damage ? sql`x.reason = 'DAMAGED'` : sql`(x.reason = 'LOST' or (x.reason = 'FOUND' and x.booked_at is null))`}
       order by x.item_id, x.serial`;
    if (rows.length === 0) return null;
    type L = { itemId: string; qty: number; serials: { serial: string }[]; cost: number; n: number; origin: string };
    const lines = new Map<string, L>();
    for (const r of rows as any[]) {
      const k = `${r.item_id}:${r.qty < 0 ? "-" : "+"}`;
      const l: L = lines.get(k) ?? { itemId: r.item_id, qty: 0, serials: [], cost: 0, n: 0,
        origin: `${sc.count_no} · ${r.reason === "LOST" ? "Lost or stolen" : r.reason === "DAMAGED" ? "Damaged" : "Found on the shelf"}` };
      l.qty += Number(r.qty);
      if (r.serial) l.serials.push({ serial: r.serial });
      if (r.cost != null) { l.cost += Number(r.cost); l.n += 1; }
      lines.set(k, l);
    }
    return {
      docNo: String(sc.count_no), locationId: String(sc.location_id), countId: String(sc.id), countKind: (damage ? "damage" : "count") as "damage" | "count",
      reason: (damage ? "DAMAGE" : "COUNT") as "DAMAGE" | "COUNT", reference: String(sc.count_no),
      memo: damage ? `Damaged stock found at count ${sc.count_no}.` : `Differences found at count ${sc.count_no}.`,
      lines: [...lines.values()].map((l) => ({ itemId: l.itemId, qty: String(l.qty), sourceLineId: "", serials: l.serials, origin: l.origin,
        cost: l.n ? l.cost / l.n : 0 })),
    };
  })() : null;

  if (categories.length === 0 || d.locations.length === 0) {
    return (
      <>
        <ErpCrumbs steps={[
          { label: n("inventory") },
          { label: t("adj.title") },
        ]} />
        <div className="page-head">
          <h1>{t("adj.title")}</h1>
        </div>
        <div className="alert">
          {categories.length === 0 && <div>{t("noCategoriesFirst")}</div>}
          {d.locations.length === 0 && <div>{t("noLocation")}</div>}
        </div>
      </>
    );
  }

  return (
    <>
      <DocHeading
        back={writeoff && prefill
          ? { href: `/documents/${writeoff}`, label: `Back to ${prefill.docNo}` }
          : fromCount ? { href: `/inventory/counts/${fromCount.countId}`, label: `Back to ${fromCount.docNo}` }
          : { href: "/inventory/adjustments", label: t("pastAdjustments") }}
        trail={[{ label: t("pastAdjustments"), href: "/inventory/adjustments" },
                ...(writeoff && prefill ? [{ label: prefill.docNo, href: `/documents/${writeoff}` }] : [])]}
        title={prefill || fromCount?.reason === "DAMAGE" ? t("adj.writeOffTitle") : t("adj.title")} status="New">
        <HelpHint>
          {t("adj.help")}{" "}
          <Link href="/inventory/adjustments" style={{ color: "var(--link)" }}>
            {t("pastAdjustments")}
          </Link>
        </HelpHint>
      </DocHeading>
      {/* Opened from a receipt or a stock count, the choice is already made. */}
      {!prefill && !fromCount && <div className="gv"><OutOrCount on="count" /></div>}

      <AdjustmentForm
        action={createStockAdjustment}
        items={d.items as never}
        // Defective stock is written off from quarantine, so its bins are offered too.
        locations={[...d.locations, ...d.quarantineLocations] as never}
        stockByLocation={d.stockByLocation as never}
        shelfSerials={await sql`
          select item_id, location_id, imei from v_stock_serial
           where status = 'IN_STOCK' order by imei` as never}
        categories={categories}
        uoms={d.uoms as never}
        today={today}
        prefill={prefill ?? fromCount}
      />
    </>
  );
}
