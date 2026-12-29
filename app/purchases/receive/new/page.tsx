import { seenLocations, seenRows } from "@/lib/branch-scope";
import { hasModule } from "@/lib/plans";
import { todayLocal } from "@/lib/format";
import { getFormData, createGoodsReceipt, saveReceiptDraft } from "@/lib/actions";
import {
  getOpenPurchaseInvoices, inOrderUnit, getOpenPurchaseOrders, getGrirCollisions,
  getBillReceiptContext, getRelatedDocuments, getDocumentDraft,
  getReceiptDraftForOrder, getCompany } from "@/lib/queries";
import { ReceiveAgainstBill } from "@/components/receive-against-bill";
import { RelatedDocumentsPanel } from "@/components/related-documents";
import { allCategories } from "@/lib/tree";
import { sql } from "@/lib/db";
import { ReceiptForm } from "@/components/receipt-form";
import { moneyAccounts } from "@/lib/courier-payables";
import { ErpCrumbs } from "@/components/erp-worklist";
import { HelpHint } from "@/components/help-hint";

export default async function NewGoodsReceipt({
  searchParams,
}: {
  searchParams: Promise<{ match_invoice_id?: string; draft?: string; order?: string }>;
}) {
  const { match_invoice_id, draft: draftId, order: orderId } = await searchParams;
  const d = await getFormData();
  // The layout already read the company; this is that same cached read.
  const co = await getCompany();
  if (!co) return <div className="empty">No company found.</div>;

  /**
   * A bill was chosen before this page opened, so the page is about that
   * bill: what it still awaits, the order behind it, and what receiving a
   * given quantity would do to each. The general form below is for goods
   * that arrived with nothing waiting for them, and asking "which invoice?"
   * as its first question when the answer is already known was the source of
   * most of what made this screen hard to read.
   */
  if (match_invoice_id) {
    const bill = await getBillReceiptContext(co.id, match_invoice_id);
    const seen = await seenLocations();
    if (bill && (!seen || seen.includes(bill.locationId as string))) {
      const related = await getRelatedDocuments(bill.id);
      const orderId = bill.lines.find((l) => l.orderId)?.orderId ?? null;
      const now = new Date().toTimeString().slice(0, 5);
      return (
        <ReceiveAgainstBill
          action={createGoodsReceipt}
          bill={bill as never}
          locations={d.locations as never}
          today={todayLocal()}
          now={now}
          related={<RelatedDocumentsPanel related={related} />}
          backHref={orderId ? `/documents/${orderId}` : `/documents/${bill.id}`}
          backLabel={orderId ? "Back to order" : "Back to bill"}
        />
      );
    }
  }
  const categories = await allCategories(co.id);
  const [paidFrom, [foc]] = await Promise.all([moneyAccounts(co.id),
    sql`select id from foc_reason where company_id = ${co.id} and applies_to = 'PURCHASE' order by code limit 1`]);
  const draftRow = draftId ? await getDocumentDraft(co.id, draftId) : null;
  const purchaseInvoices = await seenRows(await getOpenPurchaseInvoices(co.id) as never) as unknown as Awaited<ReturnType<typeof getOpenPurchaseInvoices>>;

  // Goods waiting on a bill and a bill waiting on goods for the same items:
  // halves of one purchase that never found each other. Keyed by supplier, so
  // the form can say it the moment one is chosen.
  const collisionRows = await getGrirCollisions(co.id);
  const collisions: Record<string, typeof collisionRows> = {};
  for (const r of collisionRows) (collisions[r.partner_id] ??= []).push(r);

  // Open order lines, per supplier, so the form can say "these goods look
  // like they answer PO20260902002" before someone records them as arriving
  // from nowhere. A receipt that names no order leaves that order at zero
  // received for good: nothing in the record connects the two, and guessing
  // by item afterwards would close the wrong order as readily as the right
  // one. So it is asked here, while the answer is still known.
  const openOrders = await seenRows(await getOpenPurchaseOrders(co.id) as never) as unknown as Array<{
    order_id: string; order_no: string; partner_id: string;
    item_id: string; item_code: string; remaining_qty: string;
  }>;
  const ordersBySupplier = new Map<string, {
    orderId: string; orderNo: string; lines: { itemId: string; itemCode: string; qty: number }[];
  }[]>();
  for (const r of openOrders) {
    const list = ordersBySupplier.get(r.partner_id) ?? [];
    let order = list.find((o) => o.orderId === r.order_id);
    if (!order) { order = { orderId: r.order_id, orderNo: r.order_no, lines: [] }; list.push(order); }
    order.lines.push({ itemId: r.item_id, itemCode: r.item_code, qty: Number(r.remaining_qty) });
    ordersBySupplier.set(r.partner_id, list);
  }
  const today = todayLocal();

  // Receiving a purchase order: its open lines, at the price it was ordered.
  const orderRows = orderId ? (openOrders as unknown as Array<{
    order_id: string; order_no: string; partner_id: string; location_id: string | null;
    line_id: string; item_id: string; remaining_qty: string; expected_price: string | null;
    currency: string; exchange_rate: string; pack_uom_id: string | null; conversion_factor: string | null;
  }>).filter((r) => r.order_id === orderId && Number(r.remaining_qty) > 0) : [];
  const toReceive = orderRows.length ? {
    id: orderRows[0].order_id, docNo: orderRows[0].order_no, partnerId: orderRows[0].partner_id,
    locationId: orderRows[0].location_id,
    currency: orderRows[0].currency, rate: Number(orderRows[0].exchange_rate),
    // Ten cartons ordered are ten cartons to receive, at the carton price; a broken carton is in pieces.
    lines: orderRows.map((r) => {
      const left = inOrderUnit(Number(r.remaining_qty), r.pack_uom_id, Number(r.conversion_factor) || 1, Number(r.expected_price ?? 0));
      return { lineId: r.line_id, itemId: r.item_id, qty: left.qty, uomId: left.uomId, unitCost: left.orderPrice ?? 0 };
    }),
  } : null;
  // A half-scanned receipt for this order comes back as it was left.
  const orderDraft = toReceive && !draftRow ? await getReceiptDraftForOrder(co.id, toReceive.id) : null;

  if (d.suppliers.length === 0 || categories.length === 0 || d.locations.length === 0) {
    return (
      <>
        <ErpCrumbs steps={[
          { label: "Goods receipts", href: "/purchases/receive" },
          { label: "Receive goods" },
        ]} />
        <div className="page-head">
          <h1>Receive goods</h1>
        </div>
        <div className="alert">
          {d.suppliers.length === 0 && <div>No suppliers yet — add one first.</div>}
          {categories.length === 0 && <div>No categories yet — add one first.</div>}
          {d.locations.length === 0 && <div>No stock location is set up.</div>}
        </div>
      </>
    );
  }

  return (
    <>
      <ReceiptForm
        key={toReceive?.id ?? "free"}
        carriage={hasModule(co, "landed_cost")}
        order={toReceive}
        action={createGoodsReceipt}
        suppliers={d.suppliers as never}
        // Fixed assets and services never enter a warehouse; the engine refuses them here.
        items={d.items.filter((i) => i.is_stocked) as never}
        locations={d.locations as never}
        categories={categories}
        uoms={d.uoms as never}
        today={today}
        purchaseInvoices={purchaseInvoices as never}
        openOrders={Object.fromEntries(ordersBySupplier)}
        collisions={collisions}
        initialInvoiceId={match_invoice_id}
        fx={d.fx}
        paidFrom={paidFrom.map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }))}
        saveDraft={saveReceiptDraft}
        supplierFocId={(foc?.id as string | undefined) ?? null}
        draft={draftRow?.doc_type === "GOODS_RECEIPT" ? {
          id: draftRow.id as string,
          state: String((draftRow.payload as Record<string, unknown>)?.draft_state ?? ""),
        } : orderDraft}
      />
    </>
  );
}
