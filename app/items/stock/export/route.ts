import { todayLocal } from "@/lib/format";
import { csvCell } from "@/lib/csv";
import { requirePermission, can } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { loadStockPosition } from "@/lib/stock-position";
import { asVariant } from "@/components/variant-tags";

/**
 * Stock position as a CSV: every row the page's warehouse, stock, search and
 * filters match, in its sort, not only the page on screen. Read by the same
 * loadStockPosition as the page, so the two always agree. Cost and value only
 * for someone who may see them.
 */
export async function GET(req: Request) {
  const user = await requirePermission("inventory.view");
  const seeCost = can(user, "cost.view");
  const company = await getCompany();
  if (!company) return new Response("No company", { status: 404 });
  const sp = Object.fromEntries(new URL(req.url).searchParams) as Record<string, string | undefined>;
  const { matched, warehousesOf, anyConsigned } = await loadStockPosition(company, sp, seeCost);

  const STATUS = { IN: "In stock", LOW: "Low stock", OUT: "Out of stock" } as const;
  const head = ["Code", "Product", "Variant", "Category", "Brand", "Unit", "Warehouses", "On hand",
    ...(anyConsigned ? ["Consigned"] : []), "Reserved", "Available", "Incoming",
    ...(seeCost ? ["Avg cost (MMK)", "Stock value (MMK)", "Last purchase price (MMK)"] : []), "Status"];
  const lines = matched.map(({ i }) => [
    i.code, i.model, (asVariant(i.variant) ?? []).map((v) => `${v.a} ${v.o}`).join(" / "),
    i.parent_group_name ? `${i.parent_group_name} / ${i.group_name}` : i.group_name,
    i.brand_name ?? "", i.uom_code,
    warehousesOf(i.id).map((w) => `${w.code} ${w.onHand}`).join("; "),
    i.onHand, ...(anyConsigned ? [i.consignedQty] : []), i.reservedQty, i.available, i.incomingQty,
    ...(seeCost ? [i.onHand > 0 ? Math.round(i.valueOnHand / i.onHand) : "", Math.round(i.valueOnHand),
                   i.last_purchase_price != null ? Math.round(Number(i.last_purchase_price)) : ""] : []),
    STATUS[i.status],
  ].map(csvCell).join(","));
  // A BOM, so Excel opens Myanmar names as UTF-8.
  const body = "﻿" + [head.join(","), ...lines].join("\n") + "\n";
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="stock-position-${todayLocal()}.csv"`,
    },
  });
}
