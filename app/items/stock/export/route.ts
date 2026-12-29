import { todayLocal } from "@/lib/format";
import { requirePermission, can } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { seenLocations } from "@/lib/branch-scope";
import { loadStockPosition } from "@/lib/stock-position";
import { stockWorkbook, openingStockRows, byCode, type OpeningRow } from "@/lib/stock-export-workbook";
import { asVariant } from "@/components/variant-tags";

/**
 * Stock position as an Excel workbook: every row the page's warehouse, stock,
 * search and filters match, by item code, not only the page on screen. Read by
 * the same loadStockPosition as the page, so the two always agree. Cost,
 * value and the Opening format sheet only for someone who may see cost.
 */
export async function GET(req: Request) {
  const user = await requirePermission("inventory.view");
  const seeCost = can(user, "cost.view");
  const company = await getCompany();
  if (!company) return new Response("No company", { status: 404 });
  const sp = Object.fromEntries(new URL(req.url).searchParams) as Record<string, string | undefined>;
  const { matched, warehousesOf, anyConsigned, selectedLocationId, reorderableLocations, wholeCompany } = await loadStockPosition(company, sp, seeCost);

  const STATUS = { IN: "In stock", LOW: "Low stock", OUT: "Out of stock" } as const;
  const rows = matched.map(({ i }) => ({
    code: i.code, product: i.model,
    variant: (asVariant(i.variant) ?? []).map((v) => `${v.a} ${v.o}`).join(" / "),
    category: i.parent_group_name ?? i.group_name, subcategory: i.parent_group_name ? i.group_name : "",
    brand: i.brand_name ?? "", unit: i.uom_code,
    warehouses: warehousesOf(i.id).map((w) => `${w.code} ${w.onHand}`).join("; "),
    onHand: i.onHand, consigned: i.consignedQty, reserved: i.reservedQty, available: Math.max(0, i.available), short: Math.max(0, -i.available), incoming: i.incomingQty, wayIn: i.wayIn, wayOut: i.wayOut,
    avgCost: seeCost && i.onHand > 0 ? Math.round(i.valueOnHand / i.onHand) : null,
    // The last supplier bill; goods with none yet, such as opening stock, at their average cost.
    lastPurchase: !seeCost ? null : i.last_purchase_price != null ? Math.round(Number(i.last_purchase_price))
      : i.onHand > 0 ? Math.round(i.valueOnHand / i.onHand) : null,
    salePrice: i.sale_price != null ? Number(i.sale_price) : null,
    value: seeCost ? Math.round(i.valueOnHand) : 0,
    status: STATUS[i.status],
  })).sort(byCode);

  // The Opening format sheet: owned stock of the same products and warehouse,
  // a phone per row with its own IMEI and cost, anything else per warehouse at its average.
  let opening: OpeningRow[] | null = null;
  if (seeCost) {
    const ids = matched.map(({ i }) => i.id);
    const mine = await seenLocations();
    const at = selectedLocationId === "all" ? null : selectedLocationId;
    opening = await openingStockRows(company.id, ids, at, mine);
  }

  const codes = new Set(matched.flatMap(({ i }) => warehousesOf(i.id).map((w) => w.code)));
  const onlyWarehouse = codes.size === 1 ? [...codes][0] : null;

  const where = selectedLocationId === "all" ? "All warehouses"
    : (() => { const l = reorderableLocations.find((x) => x.id === selectedLocationId); return l ? `${l.code} · ${l.name}` : "One warehouse"; })();
  const body = await stockWorkbook({
    company: company.name, currency: company.base_currency, scope: where, search: sp.q?.trim() || null,
    rows, seeCost, anyConsigned, opening, onlyWarehouse, wholeCompany,
  });
  return new Response(body, {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="stock-position-${todayLocal()}.xlsx"`,
    },
  });
}
