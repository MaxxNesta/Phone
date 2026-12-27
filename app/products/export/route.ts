import { requirePermission, can } from "@/lib/auth";
import { todayLocal } from "@/lib/format";
import { getCompany } from "@/lib/queries";
import { productList, EXPORT_COLUMNS } from "@/lib/products";
import { productsWorkbook, byCode, PURCHASE_NOTE, type SheetCol } from "@/lib/stock-export-workbook";

const TRACK: Record<string, string> = { IMEI: "IMEI", SERIAL: "Serial", OPTIONAL: "Optional serial", NONE: "Quantity" };
const STATUS: Record<string, string> = { HEALTHY: "In stock", LOW: "Low stock", OUT: "Out of stock" };

type Row = Awaited<ReturnType<typeof productList>>["list"][number];
const money = (v: unknown) => (v == null ? null : Math.round(Number(v)));

/** How each column is written; the order and the choice are the page's Export menu. */
const CELL: Record<(typeof EXPORT_COLUMNS)[number]["key"], Omit<SheetCol<Row>, "h">> = {
  code: { w: 14, v: (r) => r.code },
  product: { w: 34, v: (r) => r.model },
  variant: { w: 18, v: (r) => r.variant ?? "" },
  category: { w: 20, v: (r) => r.top_category ?? "" },
  subcategory: { w: 20, v: (r) => (r.category !== r.top_category ? r.category ?? "" : "") },
  brand: { w: 14, v: (r) => r.brand ?? "" },
  tracking: { w: 12, v: (r) => TRACK[r.identity] ?? r.identity ?? "" },
  price: { w: 13, num: true, v: (r) => money(r.price) },
  last_price: { w: 15, num: true, v: (r) => money(r.last_price) },
  on_hand: { w: 11, num: true, sum: true, v: (r) => Number(r.qty) },
  available: { w: 12, num: true, sum: true, v: (r) => Number(r.available) },
  status: { w: 13, v: (r) => STATUS[r.status] ?? r.status },
  last_purchase: { w: 15, v: (r) => (r.last_bought ? new Date(r.last_bought).toISOString().slice(0, 10) : "") },
};

/** All products as an Excel workbook, item code A to Z: the page's filters, the columns chosen in Export. */
export async function GET(req: Request) {
  const user = await requirePermission("items.manage");
  const company = await getCompany();
  if (!company) return new Response("No company", { status: 404 });
  const sp = Object.fromEntries(new URL(req.url).searchParams) as Record<string, string>;
  const { list, levels } = await productList(user.companyId, sp);
  const seeCost = can(user, "cost.view");

  const all: (SheetCol<Row> & { key: string })[] = EXPORT_COLUMNS.filter((c) => seeCost || c.key !== "last_price")
    .flatMap((c) => [
      { key: c.key, h: c.label, ...CELL[c.key] },
      ...(c.key === "price" ? levels.map((l) => ({ key: `level:${l.id}`, h: l.name, w: 13, num: true, v: (r: Row) => money(r.levels[l.id]) })) : []),
    ]);
  // In the order Export listed them.
  const chosen = (sp.cols ?? "").split(",").map((k) => all.find((c) => c.key === k)).filter((c) => !!c);
  const cols = chosen.length ? chosen : all;

  const body = await productsWorkbook<Row>({
    company: company.name, cols, rows: [...list].sort(byCode),
    sub: [`${list.length.toLocaleString("en-US")} products`, ...(sp.q?.trim() ? [`search “${sp.q.trim()}”`] : []),
      `figures in ${company.base_currency}`, ...(cols.some((c) => c.key === "last_price") ? [PURCHASE_NOTE] : [])].join(" · "),
  });
  return new Response(body, {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="products-${todayLocal()}.xlsx"`,
    },
  });
}
