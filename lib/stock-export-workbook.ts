/**
 * The stock and products workbooks: the official-report look of the invoice
 * export (lib/invoice-export-workbook.ts) — a title block, a black header bar,
 * totals — and, for someone who may see cost, a second sheet in the opening
 * stock paste's own columns, so it pastes straight into Opening.
 */
import { todayLocal } from "./format";
import { underBranch } from "./branch-sql";
import { sql } from "./db";

const DARK = "FF1D1D1F", SOFT = "FFF2F2F7", RULE = "FFD1D1D6", MUTED = "FF6E6E73";
const fmtDate = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

export type StockSheetRow = {
  code: string; product: string; variant: string; category: string; subcategory: string; brand: string; unit: string;
  warehouses: string; onHand: number; consigned: number; reserved: number; available: number; short: number; incoming: number; wayIn: number; wayOut: number;
  avgCost: number | null; lastPurchase: number | null; salePrice: number | null; value: number; status: string;
};
/** One line of the opening stock paste: item code | quantity | unit cost | IMEI | IMEI 2 | serial number | warehouse code. */
export type OpeningRow = [code: string, qty: number, unitCost: number, imei: string, imei2: string, serial: string, warehouse: string];
export const OPENING_HEAD = ["Item code", "Quantity", "Unit cost", "IMEI", "IMEI 2", "Serial number", "Warehouse code"];

/** Excel's default font has no Myanmar letters: a cell with any gets one that does. */
const MY = /[\u1000-\u109F\uAA60-\uAA7F]/;
function myanmar(cell: { value: unknown; font?: Record<string, unknown> }) {
  if (typeof cell.value === "string" && MY.test(cell.value)) cell.font = { ...(cell.font ?? {}), name: "Myanmar Text" };
}

/** What the Purchase price column holds, said under the title of both files. */
export const PURCHASE_NOTE = "purchase price is the last supplier bill, or average cost when there is none";

export type SheetCol<R> = { h: string; w: number; v: (r: R) => string | number | null; num?: boolean; sum?: boolean };
/** Item codes A to Z, with A2 before A10. */
export const byCode = (a: { code: string }, b: { code: string }) => a.code.localeCompare(b.code, "en", { numeric: true });

/** One report sheet: title block, black header bar, striped rows, ruled-off totals. The first column is the row number. */
function reportSheet<R>(ws: import("exceljs").Worksheet, o: { company: string; title: string; sub: string; cols: SheetCol<R>[]; rows: R[]; freeze: number }) {
  const { cols } = o;
  // Item codes are never cut off: that column is as wide as its longest code.
  ws.columns = cols.map((c) => ({ width: c.h !== "Item code" ? c.w
    : Math.min(32, o.rows.reduce((w, r) => Math.max(w, String(c.v(r) ?? "").length + 3), c.w)) }));
  const n = cols.length;
  // Text right after a figure steps in a little, so the two do not touch.
  const indent = cols.map((c, i) => (!c.num && i > 1 && cols[i - 1].num ? 1 : 0));

  // The title block, as on the invoice report.
  const t = ws.addRow([o.company]); t.font = { bold: true, size: 15 };
  const t2 = ws.addRow([o.title]); t2.font = { bold: true, size: 12 };
  const sub = ws.addRow([o.sub]);
  sub.font = { color: { argb: MUTED } };
  ws.addRow([]);

  const head = ws.addRow(cols.map((c) => c.h));
  head.height = 26;
  head.eachCell((c, i) => {
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: DARK } };
    c.font = { bold: true, color: { argb: "FFFFFFFF" } };
    c.alignment = { vertical: "middle", horizontal: cols[i - 1].num ? "right" : "left", indent: indent[i - 1], wrapText: true };
  });
  const first = head.number + 1;

  o.rows.forEach((r, k) => {
    const row = ws.addRow(cols.map((c, i) => (i === 0 ? k + 1 : c.v(r) ?? "")));
    cols.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      if (c.num) { cell.numFmt = "#,##0"; cell.alignment = { horizontal: "right" }; }
      else if (indent[i]) cell.alignment = { horizontal: "left", indent: 1 };
      cell.border = { bottom: { style: "hair", color: { argb: RULE } } };
      if (!c.num) myanmar(cell);
    });
    row.getCell(1).font = { color: { argb: MUTED } };
    if (k % 2 === 1) row.eachCell({ includeEmpty: true }, (c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: SOFT } }; });
  });

  // Totals: what the columns add up to, ruled off like the report's balance.
  const last = ws.lastRow?.number ?? first;
  const total = ws.addRow(cols.map((c, i) => {
    if (i === 1) return "Total";
    if (!c.sum) return "";
    let s = 0; for (const r of o.rows) s += Number(c.v(r) ?? 0);
    return Math.round(s);
  }));
  total.font = { bold: true };
  cols.forEach((c, i) => {
    const cell = total.getCell(i + 1);
    if (c.num) { cell.numFmt = "#,##0"; cell.alignment = { horizontal: "right" }; }
    cell.border = { top: { style: "thin", color: { argb: DARK } }, bottom: { style: "double", color: { argb: DARK } } };
  });

  ws.views = [{ state: "frozen", ySplit: head.number, xSplit: o.freeze }];
  if (o.rows.length) ws.autoFilter = { from: { row: head.number, column: 1 }, to: { row: last, column: n } };
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${head.number}:${head.number}` };
  ws.headerFooter = { oddFooter: `&L${o.company} · ${o.title}&RPage &P of &N` };
}

export async function stockWorkbook(o: {
  company: string; currency: string; scope: string; search: string | null;
  rows: StockSheetRow[]; seeCost: boolean; anyConsigned: boolean; opening: OpeningRow[] | null;
  /** Set when every row sits in this one warehouse: its column then says nothing and is left out. */
  onlyWarehouse?: string | null;
  /** Every branch is in the figures. */
  wholeCompany?: boolean;
}): Promise<ArrayBuffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Stock");
  const cur = o.currency;

  // Which columns, in order: money ones only for someone who may see cost.
  const cols: SheetCol<StockSheetRow>[] = [
    { h: "No", w: 6, v: () => null },
    { h: "Item code", w: 14, v: (r) => r.code },
    { h: "Product", w: 34, v: (r) => r.product },
    { h: "Variant", w: 18, v: (r) => r.variant },
    { h: "Category", w: 20, v: (r) => r.category },
    { h: "Subcategory", w: 20, v: (r) => r.subcategory },
    { h: "Brand", w: 12, v: (r) => r.brand },
    { h: "Unit", w: 7, v: (r) => r.unit },
    ...(o.onlyWarehouse ? [] : [{ h: "Warehouses", w: 20, v: (r: StockSheetRow) => r.warehouses }]),
    { h: "On hand", w: 11, v: (r) => r.onHand, num: true, sum: true },
    ...(o.anyConsigned ? [{ h: "Consigned", w: 12, v: (r: StockSheetRow) => r.consigned, num: true, sum: true }] : []),
    { h: "Reserved", w: 12, v: (r) => r.reserved, num: true, sum: true },
    { h: "Available", w: 12, v: (r) => r.available, num: true, sum: true },
    ...(o.rows.some((r) => r.short) ? [{ h: "Short for orders", w: 14, v: (r: StockSheetRow) => r.short, num: true, sum: true }] : []),
    { h: "Incoming", w: 12, v: (r) => r.incoming, num: true, sum: true },
    // Between branches: only on a sheet that has some, one column when every branch is in view.
    ...(o.rows.some((r) => r.wayIn || r.wayOut) ? [
      ...(o.wholeCompany ? [] : [{ h: "Coming in", w: 12, v: (r: StockSheetRow) => r.wayIn, num: true, sum: true }]),
      { h: o.wholeCompany ? "On the way" : "Sent, on the way", w: 15, v: (r: StockSheetRow) => r.wayOut, num: true, sum: true },
    ] : []),
    ...(o.seeCost ? [
      { h: "Avg cost", w: 13, v: (r: StockSheetRow) => r.avgCost, num: true },
      { h: "Purchase price", w: 15, v: (r: StockSheetRow) => r.lastPurchase, num: true },
    ] : []),
    { h: "Sale price", w: 13, v: (r) => r.salePrice, num: true },
    ...(o.seeCost ? [{ h: "Value at cost", w: 16, v: (r: StockSheetRow) => r.value, num: true, sum: true }] : []),
    { h: "Value at sale price", w: 19, v: (r) => (r.salePrice != null ? r.salePrice * r.onHand : null), num: true, sum: true },
    { h: "Status", w: 12, v: (r) => r.status },
  ];
  const whereNote = o.onlyWarehouse && !o.scope.startsWith(o.onlyWarehouse) ? ` · all in ${o.onlyWarehouse}` : "";
  reportSheet(ws, {
    company: o.company, title: "Stock position", cols, rows: o.rows, freeze: 3,
    sub: `${o.scope}${whereNote}${o.search ? ` · search “${o.search}”` : ""} · ${o.rows.length.toLocaleString("en-US")} products · figures in ${cur}${o.seeCost ? ` · ${PURCHASE_NOTE}` : ""} · exported ${fmtDate(todayLocal())}`,
  });

  if (o.opening) {
    // Exactly the opening paste's columns, no title block: select all, copy, paste into Opening → Stock.
    const op = wb.addWorksheet("Opening format");
    op.columns = [{ width: 16 }, { width: 10 }, { width: 14 }, { width: 18 }, { width: 18 }, { width: 18 }, { width: 16 }];
    // One warehouse only: leave its column out; the paste puts such rows in the branch being opened.
    const width = new Set(o.opening.map((r) => r[6])).size > 1 ? 7 : 6;
    const h = op.addRow(OPENING_HEAD.slice(0, width));
    h.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: DARK } }; c.font = { bold: true, color: { argb: "FFFFFFFF" } }; });
    for (const r of o.opening) {
      const row = op.addRow(r.slice(0, width));
      // Whole numbers without a trailing dot; a fraction to two places.
      [2, 3].forEach((i) => { row.getCell(i).numFmt = Number.isInteger(row.getCell(i).value) ? "#,##0" : "#,##0.00"; });
      // IMEIs as text, or Excel turns 15 digits into 3.5E+14.
      [4, 5, 6].forEach((i) => { row.getCell(i).numFmt = "@"; });
    }
    op.views = [{ state: "frozen", ySplit: 1 }];
  }

  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

/** The stock ledger (Stock movements, By item) in the same look: opening to closing, pieces and cost. */
export async function ledgerWorkbook<R>(o: { company: string; sub: string; cols: SheetCol<R>[]; rows: R[] }): Promise<ArrayBuffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  reportSheet(wb.addWorksheet("Stock ledger"), {
    company: o.company, title: "Stock ledger", cols: [{ h: "No", w: 6, v: () => null }, ...o.cols], rows: o.rows, freeze: 3,
    sub: `${o.sub} · exported ${fmtDate(todayLocal())}`,
  });
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

/** All products in the same look; which columns, and in what order, is the page's Export choice. */
export async function productsWorkbook<R>(o: { company: string; sub: string; cols: SheetCol<R>[]; rows: R[] }): Promise<ArrayBuffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  reportSheet(wb.addWorksheet("Products"), {
    company: o.company, title: "Products", cols: [{ h: "No", w: 6, v: () => null }, ...o.cols], rows: o.rows, freeze: 2,
    sub: `${o.sub} · exported ${fmtDate(todayLocal())}`,
  });
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

/**
 * Owned stock of these products in the opening paste's columns: a phone per
 * row with its own IMEI and cost, anything else per warehouse at its average.
 * `at` is a warehouse (its quarantine bin included) or null for all; `mine`
 * the branch scope, null for every branch.
 */
export async function openingStockRows(companyId: string, ids: string[], at: string | null, mine: string[] | null): Promise<OpeningRow[]> {
  const [plain, units] = await Promise.all([
    sql`select i.code, l.code as wh, v.qty_on_hand::float as qty, v.value_on_hand::float as val
          from v_stock_on_hand v join item i on i.id = v.item_id join location l on l.id = v.location_id
         where v.company_id = ${companyId} and v.item_id = any(${ids}) and not i.tracks_serial and v.qty_on_hand > 0
           ${at ? sql`and ${underBranch(sql`v.location_id`, at)}` : sql``}
           and (${mine}::uuid[] is null or v.location_id = any(${mine}))
         order by i.code, l.code`,
    sql`select i.code, l.code as wh, s.unit_cost::float as cost, s.imei, coalesce(s.imei2, '') as imei2,
               coalesce(s.device_serial, '') as device_serial, i.identity
          from v_stock_serial s join item i on i.id = s.item_id join location l on l.id = s.location_id
         where s.company_id = ${companyId} and s.item_id = any(${ids}) and s.status = 'IN_STOCK'
           ${at ? sql`and ${underBranch(sql`s.location_id`, at)}` : sql``}
           and (${mine}::uuid[] is null or s.location_id = any(${mine}))
         order by i.code, l.code, s.imei`,
  ]);
  return [
    ...plain.map((r) => [r.code, r.qty, Math.round((r.val / r.qty) * 100) / 100, "", "", "", r.wh] as OpeningRow),
    // Two decimals: the opening paste refuses more, so a large stock can be a few kyat off in total.
    // An IMEI phone's number goes under IMEI; a unit known by serial alone under Serial number.
    ...units.map((r) => (r.identity === "IMEI"
      ? [r.code, 1, r.cost, r.imei, r.imei2, "", r.wh]
      : [r.code, 1, r.cost, "", "", r.imei, r.wh]) as OpeningRow),
  ].sort((a, b) => a[0].localeCompare(b[0]) || a[6].localeCompare(b[6]));
}
