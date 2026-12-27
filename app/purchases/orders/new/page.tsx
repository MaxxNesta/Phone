import { seenRows } from "@/lib/branch-scope";
import { todayLocal } from "@/lib/format";
import { getFormData, createPurchaseOrder, saveInvoiceDraft } from "@/lib/actions";
import { allCategories } from "@/lib/tree";
import { sql } from "@/lib/db";
import { getUntouchedOpenOrders, getDocumentDraft, getCompany } from "@/lib/queries";
import { OrderForm } from "@/components/order-form";
import { ErpCrumbs } from "@/components/erp-worklist";
import { DocHeading } from "@/components/doc-heading";
import { HelpHint } from "@/components/help-hint";

export default async function NewPurchaseOrder({
  searchParams,
}: {
  searchParams: Promise<{ draft?: string }>;
}) {
  const { draft: draftId } = await searchParams;
  const d = await getFormData();
  // The layout already read the company; this is that same cached read.
  const co = await getCompany();
  if (!co) return <div className="empty">No company found.</div>;
  const categories = await allCategories(co.id);
  const awaiting = await seenRows(await getUntouchedOpenOrders(co.id, "PURCHASE_ORDER"));
  const today = todayLocal();

  // Resuming an unfinished order. Gone meanwhile means a blank form, not an
  // error — the work is lost either way and a dead end helps nobody.
  const draftRow = draftId ? await getDocumentDraft(co.id, draftId) : null;
  const draft = draftRow
    ? {
        id: draftRow.id as string,
        state: String((draftRow.payload as Record<string, unknown>)?.draft_state ?? ""),
      }
    : null;

  if (d.suppliers.length === 0 || categories.length === 0 || d.locations.length === 0) {
    return (
      <>
        <ErpCrumbs steps={[
          { label: "Purchase orders", href: "/purchases/orders" },
          { label: "New purchase order" },
        ]} />
        <div className="page-head">
          <h1>New purchase order</h1>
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
      <DocHeading back={{ href: "/purchases/orders", label: "Back to purchase orders" }}
        trail={[{ label: "Purchase orders", href: "/purchases/orders" }]}
        title="New purchase order" status={draft ? "Draft" : "New"}>
        <HelpHint>
          A commitment to the supplier. Receive against it later — stock
          arrives and cost posts only on goods receipt, never here.
        </HelpHint>
      </DocHeading>

      <OrderForm
        kind="purchase"
        action={createPurchaseOrder}
        saveDraft={saveInvoiceDraft}
        draft={draft}
        partners={d.suppliers as never}
        items={d.items as never}
        locations={d.locations as never}
        categories={categories}
        uoms={d.uoms as never}
        today={today}
        awaiting={awaiting}
        fx={d.fx}
      />
    </>
  );
}
