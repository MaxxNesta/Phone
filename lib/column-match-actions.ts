"use server";
import { requirePermission } from "./auth";
import { PAYLOAD_MAX, str } from "./input";
import { xlsxSheets, xlsxToRows } from "./read-spreadsheet";
import { parseCsv } from "./import-items";
import { checkRowCount } from "./upload-limits";
import { applyMatch, matchColumns } from "./ai-columns";
import { requireFaPoster } from "./fa-access";
import { FA_COLUMNS, FA_OPTIONAL, findHeader } from "./fa-import";
import { NEED_HEADINGS, noHeadingRow, openingTabs, STOCK_COLUMNS, stockByHeadings, stockSheetAsIs } from "./opening-paste";

/** sources: for each of our columns, the sheet heading it came from (null when the sheet has none); unused: the sheet's other headings. */
/** asIs: a sheet the screen reads by its own headings, returned untouched (no AI). */
type Result = { text?: string; sources?: (string | null)[]; unused?: string[]; error?: string; asIs?: boolean; /** The same workbook's IMEI list, on a tab of its own. */ imeis?: string; tabs?: string[]; /** The sheet had no heading row: the columns are a guess. */ noHeadings?: boolean };

/**
 * A sheet (an uploaded .xlsx/.csv, or rows pasted with their headings) turned
 * into the opening screen's paste text, columns in the order the screen asks
 * for. Nothing is saved: the screen's own paste checks read the result.
 */
export async function matchPasteColumns(fd: FormData): Promise<Result> {
  await requirePermission("accounting.post");
  try {
    const targets = JSON.parse(str(fd, "columns") || "[]");
    if (!Array.isArray(targets) || !targets.length || targets.length > 30 || !targets.every((t) => typeof t === "string" && t.length < 80)) {
      return { error: "The screen sent no column list." };
    }
    // A workbook with the stock list and the IMEI list on two tabs: both, so neither is forgotten or pasted first (owner 2026-12-26).
    const file = fd.get("file");
    if (str(fd, "asIs") === "stock" && file instanceof File && /\.xlsx$/i.test(file.name)) {
      const tabs = (await xlsxSheets(Buffer.from(await file.arrayBuffer()).toString("base64"))).map((s) => ({ ...s, text: tsv(s.rows) }));
      const { stock, imeis } = openingTabs(tabs);
      if (stock && imeis) {
        checkRowCount(stock.rows); checkRowCount(imeis.rows);
        return { text: stock.text, imeis: imeis.text, tabs: [stock.name, imeis.name], asIs: true };
      }
    }
    const rows = await sheetRows(fd);
    if (!rows.length) return { error: "The sheet is empty." };
    if (str(fd, "asIs") === "stock") {
      const text = tsv(rows);
      if (stockSheetAsIs(text)) return { text, asIs: true };
      // After the stock columns: one for each other price level of the branch (0306).
      const known = stockByHeadings(rows, targets.slice(STOCK_COLUMNS.length).map((name) => ({ id: name, name })));
      if (known) return known;
      if (noHeadingRow(rows)) return { error: NEED_HEADINGS };
      // The model is told what a code is, or a sheet with both gives it the name.
      return await matched(targets.map((t) => (t === "Item code" ? "Item code: the short code that names one product (A0051, IN001), often headed Code or Barcode; the product name only if the sheet has no code at all" : t)), rows);
    }
    return await matched(targets, rows);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** The uploaded .xlsx/.csv, or the pasted text (tabs or commas), as rows with something in them. */
async function sheetRows(fd: FormData): Promise<string[][]> {
  const file = fd.get("file");
  let rows: string[][];
  if (file instanceof File && file.size > 0) {
    const buf = Buffer.from(await file.arrayBuffer());
    rows = /\.xlsx$/i.test(file.name) ? await xlsxToRows(buf.toString("base64"))
      : /\.csv$/i.test(file.name) ? parseCsv(buf.toString("utf8").replace(/^\uFEFF/, ""))
      : (() => { throw new Error("Upload a .xlsx or .csv file."); })();
  } else {
    // A pasted sheet is as big as an uploaded one (PAYLOAD_MAX.file), not a 2,000-character remark.
    rows = str(fd, "text", PAYLOAD_MAX.file).split(/\r?\n/).filter((l) => l.trim())
      .map((l) => (l.includes("\t") ? l.split("\t") : l.split(",")).map((c) => c.trim()));
  }
  rows = rows.filter((r) => r.some((c) => String(c ?? "").trim()));
  checkRowCount(rows);
  return rows;
}

/** The model's match applied: the rows in our order, and where each of our columns came from. */
async function matched(targets: string[], rows: string[][]): Promise<Result> {
  const m = await matchColumns(targets, rows);
  const head = m.headerRow ? rows[0] : [];
  const letter = (i: number) => String.fromCharCode(65 + (i % 26));
  const used = new Set(m.pick.filter((i): i is number => i !== null));
  const width = Math.max(...rows.slice(0, 6).map((r) => r.length));
  const ignored = Array.from({ length: width }, (_, i) => i).filter((i) => !used.has(i))
    .map((i) => head[i]?.trim() || `column ${letter(i)}`);
  const sources = m.pick.map((i) => (i === null ? null : head[i]?.trim() || `column ${letter(i)}`));
  return { text: applyMatch(rows, m), sources, unused: ignored, noHeadings: !m.headerRow };
}

const tsv = (rows: string[][]) => rows.map((r) => r.map((c) => String(c ?? "").replace(/[\t\r\n]+/g, " ")).join("\t")).join("\n");

/**
 * The asset register (Fixed Assets › Import), uploaded or pasted. A sheet
 * whose headings the import already knows comes back as it is, no model
 * asked. Otherwise the model matches its columns to the register's, and the
 * rows come back under the register's own headings, so the import reads them
 * the usual way. Without a key, the sheet comes back as it is and the screen
 * says which headings it is missing.
 */
export async function matchRegisterColumns(fd: FormData): Promise<Result> {
  await requireFaPoster();
  try {
    let rows = await sheetRows(fd);
    if (!rows.length) return { error: "The sheet is empty." };
    const h = findHeader(rows);
    if ((h && !h.wrong.length) || !process.env.DEEPSEEK_API_KEY) return { text: tsv(rows) };
    // Title lines above the headings ("Asset Register 2026"): start where the widest rows begin.
    const filled = (r: string[]) => r.filter((c) => String(c ?? "").trim()).length;
    const widest = Math.max(...rows.slice(0, 15).map(filled));
    rows = rows.slice(Math.max(0, rows.findIndex((r) => filled(r) >= widest * 0.6)));
    const heads = [...FA_COLUMNS.map((c) => c.header), ...FA_OPTIONAL];
    const r = await matched(heads, rows);
    return r.text === undefined ? r : { ...r, text: `${heads.join("\t")}\n${r.text}` };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
