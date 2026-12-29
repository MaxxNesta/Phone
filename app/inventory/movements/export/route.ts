import { requirePermission, can } from "@/lib/auth";
import { todayLocal } from "@/lib/format";
import { isUuid } from "@/lib/input";
import { branchLocations } from "@/lib/branch-scope";
import { getCompany } from "@/lib/queries";
import { costEach, oddCost, stockLedger, type LedgerItem } from "@/lib/movements";
import { byCode, ledgerWorkbook, type SheetCol } from "@/lib/stock-export-workbook";
import { sql } from "@/lib/db";

const isDay = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** The stock ledger as an Excel workbook: the page's dates, branch, category and tab, item code A to Z. */
export async function GET(req: Request) {
  const user = await requirePermission("inventory.view");
  const company = await getCompany();
  if (!company) return new Response("No company", { status: 404 });
  const sp = new URL(req.url).searchParams;
  const from = sp.get("from"), to = sp.get("to");
  if (!isDay(from) || !isDay(to)) return new Response("Choose the dates first", { status: 400 });
  const branch = isUuid(sp.get("branch") ?? "") ? sp.get("branch") : null, category = isUuid(sp.get("category") ?? "") ? sp.get("category") : null;
  const seeCost = can(user, "cost.view"), show = sp.get("show");
  const [all, [place]] = await Promise.all([
    stockLedger(user.companyId, { from, to, categoryId: category, locs: await branchLocations(branch) }),
    branch ? sql`select name from location where id = ${branch} and company_id = ${user.companyId}` : Promise.resolve([]),
  ]);
  const rows = all.filter((r) => show === "moved" ? r.moved : show === "still" ? !r.moved : show === "cost" && seeCost ? oddCost(r) : true).sort(byCode);

  type Col = SheetCol<LedgerItem>;
  const pair = (h: string, of: (r: LedgerItem) => { q: number; v: number }, sign = 1): Col[] => [
    { h, w: 11, num: true, sum: true, v: (r) => of(r).q * sign },
    ...(seeCost ? [{ h: `${h} value`, w: 16, num: true, sum: true, v: (r: LedgerItem) => Math.round(of(r).v * sign) }] : []),
  ];
  const cols: Col[] = [
    { h: "Item code", w: 14, v: (r) => r.code },
    { h: "Product", w: 36, v: (r) => r.name },
    { h: "Category", w: 20, v: (r) => r.category },
    { h: "Brand", w: 12, v: (r) => r.brand },
    { h: "Unit", w: 7, v: (r) => r.unit },
    ...(seeCost ? [{ h: "Cost each", w: 13, num: true, v: (r: LedgerItem) => { const c = costEach(r); return c === null ? null : Math.round(c * 100) / 100; } }] : []),
    ...pair("Opening", (r) => r.open), ...pair("Purchase", (r) => r.buy), ...pair("Sold at cost", (r) => r.sold, -1), ...pair("Adjust", (r) => r.adjust),
    ...(rows.some((r) => r.move.q || r.move.v) ? pair("Transfer", (r) => r.move) : []),
    ...pair("Closing", (r) => r.close),
  ];
  const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const body = await ledgerWorkbook<LedgerItem>({
    company: company.name, cols, rows,
    sub: [`${day(from)} to ${day(to)}`, (place?.name as string | undefined) ?? "All branches", `${rows.length.toLocaleString("en-US")} items`,
      ...(seeCost ? [`figures in ${company.base_currency}`] : [])].join(" · "),
  });
  return new Response(body, {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="stock-ledger-${from}-to-${to}-${todayLocal()}.xlsx"`,
    },
  });
}
