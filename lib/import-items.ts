import { checkSpreadsheet, checkRowCount } from "./upload-limits";
/**
 * Reading and checking an item spreadsheet.
 *
 * Everything here is pure: it takes text and existing master data and returns
 * a verdict. Nothing in this file writes. That is the point — the preview a
 * user confirms has to be produced by the same code that later performs the
 * import, and it cannot be if producing the preview has side effects.
 *
 * The rule throughout: the spreadsheet is input, the ERP is the source of
 * truth. The file may say "Beverages"; whether that is a category is the
 * database's answer, not the file's. Nothing here creates master data, and a
 * row naming a category, brand or unit that does not exist is an error rather
 * than an invitation to invent one — two spellings of the same category is
 * exactly the mess an importer is supposed to prevent.
 *
 * The Stock ID column is the item's own piece of its code. The database
 * composes the full code as the category's code followed by that piece — a
 * Beverages category coded 001 and a sheet saying Item001 make 001Item001 —
 * and maintains it by trigger, so `code` is never written directly here. Left
 * blank, the next number in that category is used instead.
 *
 * This sheet answers one question: **what items does this company deal in?**
 * It does not carry quantity, cost or warehouse, because none of those are
 * properties of an item. How many there are is the result of goods receipts,
 * deliveries, transfers and adjustments; what they cost is the FIFO layer a
 * receipt created. An item that has never been received is a perfectly good
 * item with no stock — so the two are imported separately, and opening stock
 * is entered as the stock document it actually is.
 */

import { composeItemCode, modelItemCode, optionLabel, MODEL_CODE } from "./item-code";
import { nameSplitter, squash } from "./variant-names";

export const IMPORT_COLUMNS = [
  "No", "Barcode", "Stock ID", "Stock Name", "Short Name", "Category", "Sub Category", "Brand", "Unit",
  "Selling price", "Model", "Model Code",
] as const;

/*
 * Variants. A row with a Model is one variant of that model; rows with the
 * same Model in the same category are one product, made the way the product
 * form makes it. The options come from columns headed with the company's own
 * variant attributes (Storage, Color, Size…), matched by name or code; an
 * option must already exist under Settings → Variants, as a category must.
 * A model already in the catalogue gets the new variants; a variant already
 * there (same options) is left alone.
 */

/**
 * Columns a row cannot do without. "No" is a convenience for the reader,
 * "Brand" and "Selling price" are genuinely optional.
 *
 * Neither identifier is here. A barcode belongs to the goods and plenty of
 * goods have none — loose rice, own-packed sacks, anything sold by weight,
 * and every service — so requiring one made those items unimportable. A Stock
 * ID is ours and can always be assigned. What a row cannot do without is
 * *one of the two*, which is a rule about rows rather than about columns and
 * is enforced as such below.
 */
const REQUIRED_COLUMNS = ["Stock Name", "Category", "Unit"];

/** At least one of these must be a column, or no row can carry an identifier. */
const IDENTIFIER_COLUMNS = ["Barcode", "Stock ID"];

/**
 * What other systems call our columns.
 *
 * A customer arriving from an incumbent system has a spreadsheet already, and
 * its headings are whatever that system called them. Rejecting the file until
 * they are renamed is a chore that teaches nothing — the file is right, the
 * words differ. These are the names those columns actually carry in the wild:
 * "UOM" for Unit, "Item Group" for Category, "Product Name" for Stock Name.
 *
 * An alias is only consulted when the real column is absent, and taking one
 * is always said out loud in the warnings. Reading somebody's "Description"
 * column as the item's name without telling them is how an import quietly
 * does the wrong thing to four hundred rows.
 */
const HEADER_ALIASES: Record<string, string[]> = {
  "Stock ID": ["item code", "stock code", "product code", "sku", "item no", "item number", "code"],
  "Stock Name": ["item name", "product name", "name", "item", "product", "description", "အမည်"],
  "Short Name": ["short", "shortname", "short description"],
  "Barcode": ["bar code", "ean", "upc", "gtin", "barcode no", "alcode", "al code", "alias code"],
  "Category": ["item group", "product group", "item category", "group", "class", "calss"],
  "Sub Category": ["sub group", "subcategory", "sub-category", "item sub group", "sub item group"],
  "Brand": ["make", "manufacturer"],
  "Unit": ["uom", "unit of measure", "base unit", "stock uom", "base uom"],
  "Selling price": ["price", "sale price", "sales price", "unit price", "rate",
                    "standard rate", "mrp", "retail price"],
};

/** The barcode printed on a box is 8 to 14 digits (EAN, UPC, GTIN). */
const PRINTED = /^\d{8,14}$/;

/**
 * A shop's list often heads its own item codes "Barcode" (IN001, U00013). Kept
 * as a barcode the product gets a made-up code and nobody finds it by the one
 * on their sheet (owner, 2026-12-23), so where the sheet has no item code of
 * its own, a value that is not a printed barcode is the Item code. A number
 * another product already has for its code (each branch numbered its own list)
 * stays this one's barcode.
 */
export function codesUnderBarcode(rows: string[][], items: { code: string; name: string }[] = []): { rows: string[][]; note?: string } {
  const head = rows[0] ?? [], bar = head.indexOf("Barcode"), id = head.indexOf("Stock ID");
  if (bar < 0 || (id >= 0 && rows.slice(1).some((r) => (r[id] ?? "").trim()))) return { rows };
  const nameAt = head.indexOf("Stock Name"), nameOf = new Map(items.map((i) => [norm(i.code), squash(i.name)]));
  const own = (r: string[]) => {
    const v = (r[bar] ?? "").trim(), theirs = nameOf.get(norm(v));
    return Boolean(v) && !PRINTED.test(v) && !scientificNotation(v) && (theirs === undefined || theirs === squash(r[nameAt] ?? ""));
  };
  const codes = rows.slice(1).filter(own).map((r) => r[bar].trim());
  if (!codes.length) return { rows };
  const at = id >= 0 ? id : head.length;
  return {
    rows: rows.map((r, i) => {
      const next = Array.from({ length: Math.max(head.length, at + 1) }, (_, k) => r[k] ?? "");
      if (i === 0) next[at] = "Stock ID";
      else if (own(next)) { next[at] = next[bar].trim(); next[bar] = ""; }
      return next;
    }),
    note: `The Barcode column holds your own item codes (${codes.slice(0, 3).join(", ")}${codes.length > 3 ? "…" : ""}), so they are read as the Item code.`,
  };
}

/**
 * Headings the fixed names above leave open (2026-12-16), for the column
 * matcher (lib/ai-columns.ts) to fill: our columns the sheet does not have
 * under our name or an alias, and the sheet's columns nobody claimed. A
 * variant column (Storage, Color…) is claimed by its name and never offered.
 * Null when nothing is open, so the template's own sheet costs no call.
 */
/** What each column means, for the column matcher: a cost column is not a selling price. */
export const COLUMN_MEANING: Record<string, string> = {
  "Barcode": "Barcode (EAN/UPC printed on the box)",
  "Stock ID": "Stock ID (the shop's item code)",
  "Stock Name": "Stock Name (item name or description)",
  "Short Name": "Short Name (a short label beside the full name, optional)",
  "Category": "Category (item group)",
  "Sub Category": "Sub Category",
  "Brand": "Brand",
  "Unit": "Unit (PCS, box…)",
  "Selling price": "Selling price (what a customer pays; never a cost or purchase price)",
  "Model": "Model (the product a variant row belongs to, e.g. iPhone 17)",
  "Model Code": "Model Code (code of that model)",
};

export function openHeadings(header: string[], attributes: { name: string; code: string }[] = []) {
  const ours = new Set(IMPORT_COLUMNS.map(norm));
  const alias = new Map(Object.entries(HEADER_ALIASES).flatMap(([t, l]) => l.map((a) => [norm(a), t] as const)));
  const taken = new Set(attributes.flatMap((a) => [norm(a.name), norm(a.code)]));
  const present = new Set<string>();
  for (const h of header) { const n = norm(h); if (ours.has(n)) present.add(n); else if (alias.has(n)) present.add(norm(alias.get(n)!)); }
  // Model and Model Code turn rows into variants, so they are read only under their own names, never guessed.
  const wanted = IMPORT_COLUMNS.filter((c) => c !== "No" && c !== "Model" && c !== "Model Code" && !present.has(norm(c)));
  const spare = header.map((h, i) => ({ h, i })).filter(({ h }) => h.trim() && !ours.has(norm(h)) && !alias.has(norm(h)) && !taken.has(norm(h))).map(({ i }) => i);
  return wanted.length && spare.length ? { wanted, spare } : null;
}

/**
 * Headings sent back from the preview, checked before they replace the
 * sheet's own: one per column, each either the sheet's heading or one of
 * ours, none of ours twice. What the person approved is what runs.
 */
export function withHeadings(rows: string[][], headings: unknown): string[][] {
  const header = rows[0] ?? [];
  const ok = Array.isArray(headings) && headings.length === header.length
    && headings.every((h, i) => typeof h === "string" && (h === header[i] || (IMPORT_COLUMNS as readonly string[]).includes(h)))
    && new Set(headings.filter((h, i) => h !== header[i])).size === headings.filter((h, i) => h !== header[i]).length;
  if (!ok) throw new Error("The column choices from the preview do not fit this file. Upload it again.");
  return [headings as string[], ...rows.slice(1)];
}

export type MasterData = {
  items: { id: string; code: string; serial: string; name: string; barcode: string | null;
           item_group_id: string; brand_id: string | null; base_uom_id: string;
           parent_item_id?: string | null; code_is_manual?: boolean; /** Deleted from the lists but kept for its history. */ hidden?: boolean }[];
  categories: { id: string; code: string; name: string; parent_id: string | null; identity?: string | null }[];
  brands: { id: string; code: string; name: string }[];
  uoms: { id: string; code: string; name: string }[];
  attributes?: { id: string; code: string; name: string; sort_order: number; identities: string[] | null }[];
  options?: { id: string; attribute_id: string; code: string; name: string; physical_value: string }[];
  /** Which options each existing variant carries. */
  variantOptions?: { item_id: string; option_id: string }[];
};

/**
 * A name the sheet uses that the master data does not have yet, and which the
 * user can register from the preview rather than by leaving to go and type it
 * somewhere else.
 *
 * `similarTo` is the point of interest. A name close to one already
 * registered is usually the same thing spelled differently — "Coca Cola"
 * where "Coca-Cola" exists — and registering it makes two of them, each with
 * a share of the sales. The importer cannot tell which was meant, so it
 * refuses to decide and says what it noticed instead.
 */
export type Registrable = {
  kind: "brand" | "category" | "subcategory" | "option";
  name: string;
  /** For a sub category: the category it will be created under. For an option: its attribute (Memory, Storage). */
  parent?: string;
  /** For a category: how its products are tracked, as guessed from its name; the screen lets it be changed. */
  identity?: "IMEI" | "SERIAL" | "NONE";
  /** An existing name close enough that this one may be a duplicate of it. */
  similarTo?: string;
  /** Sheet rows asking for it, so the user can go and look. */
  rows: number[];
};

export type Issue = {
  row: number; column?: string; message: string;
  /** A heading read as one of our columns: shown with the column, not as a warning. */
  readAs?: string;
  /** Said already by the row's own "existing" mark; the screen does not list it again. */
  repeats?: boolean;
  /** Cleared by registering a name from the list of missing ones, not by changing the row. */
  register?: boolean;
};

/**
 * One item the file describes. There is exactly one row per item now — with
 * no warehouse column there is nothing to repeat a barcode for, so a second
 * appearance is a duplicate rather than a second balance.
 */
export type PlannedRow = {
  row: number;
  barcode: string;
  name: string;
  /** The sheet's Short column, kept beside the name (0284); null when blank. */
  shortName?: string | null;
  itemId: string | null;        // set when the barcode matches an existing item
  isNew: boolean;
  /** Numbers the sheet gives further pieces of this phone: kept as its other barcodes. */
  otherCodes?: string[];
  /** An accessory in a category tracked by IMEI or serial: counted all the same. */
  counted?: boolean;
  /** Matches a hidden product: importing shows it again, at the sheet's price and brand. */
  hidden?: boolean;
  categoryId: string;
  /** How each unit is told apart, from its category as the product form does: IMEI, SERIAL, OPTIONAL or NONE. */
  identity: string;
  brandId: string | null;
  uomId: string;
  /**
   * The item's own piece of the code — what the Stock ID column holds, or the
   * next number in the category when it was left blank. `code` is this
   * appended to the category's code, exactly as the database composes it, so
   * the preview shows the identifier the item will actually carry.
   */
  serial: string;
  code: string;
  /** The code is the serial as written (a typed or model-numbered code), not category + serial. */
  codeIsManual?: boolean;
  serialAssigned: boolean;      // true when the sheet did not say
  /** Set on a Model row: the product it is a variant of, and its options. */
  model?: {
    key: string; name: string;
    /** The model already in the catalogue, or null when this import makes it. */
    parentId: string | null; parentSerial: string; parentManual: boolean;
    optionIds: string[]; attributeIds: string[]; nameIsCustom: boolean;
  };
  /**
   * What this item sells for, if the sheet said. Written to the first price
   * level exactly as the new-item form writes it, so an imported catalogue
   * arrives priced instead of arriving as eight hundred blanks nobody can
   * fill in from any screen.
   *
   * Null where the column is absent or the cell is empty — an item with no
   * price is legitimate, and is what every imported item was until now.
   */
  salePrice: number | null;
  // Carried for the preview, so the screen can show what the file means
  // without looking anything up a second time.
  unitName: string;
  categoryName: string;
  subCategoryName: string | null;
  brandName: string | null;
};

export type ImportPlan = {
  rows: PlannedRow[];
  /**
   * Categories, sub categories and brands the file names that do not exist
   * here, in the order they first appear. Reported apart from the errors
   * because these have an obvious remedy — register them — and a list of
   * names is what that remedy needs, where a list of failing row numbers is
   * not. Categories come before the sub categories that hang off them, so
   * registering the list in order always has a parent to attach to.
   */
  missing: Registrable[];
  errors: Issue[];
  warnings: Issue[];
  summary: { rows: number; newItems: number; existingItems: number; /** Rows that are another piece of a phone on the sheet. */ samePhones?: number };
};

/* ------------------------------------------------ an old system's report -- */

const ourName = (h: string) => IMPORT_COLUMNS.find((c) => norm(c) === norm(h));
const aliasTarget = (h: string) =>
  Object.entries(HEADER_ALIASES).find(([, list]) => list.some((a) => norm(a) === norm(h)))?.[0];

/**
 * A sheet as an old system's item report prints it (2026-12-17, owner's
 * sample): title lines above the headings, and items grouped under heading
 * rows, the category and then its sub category, each alone in one cell.
 * Read into the plain sheet planImport checks: the headings row first, our
 * names where an alias was used (said out loud, as planImport would say it),
 * and the group headings moved into Category and Sub Category columns.
 * A plain sheet comes back as it went in, so reading the result again
 * changes nothing; that is what lets the screen send back what it previewed.
 */
export function readItemReport(rowsIn: string[][], master: Pick<MasterData, "categories">,
  /** One-cell rows' text and look (font, or Excel's style class on a paste), in order, when the source has them. */
  headingLooks?: [string, string][],
  /** The heading row of the last paste: one category copied from the middle of a report has none of its own. */
  lastHeader?: string[]): { rows: string[][]; notes: Issue[]; pastedHeader?: string[] } {
  const notes: Issue[] = [];
  const known = (r: string[]) => r.filter((c) => c.trim() && (ourName(c) || aliasTarget(c))).length;
  const found = rowsIn.slice(0, 20).findIndex((r) => known(r) >= 2);
  let pastedHeader: string[] | undefined;
  if (found === -1 && lastHeader && known(lastHeader) >= 2) {
    rowsIn = [lastHeader, ...rowsIn];
    notes.push({ row: 1, message: `No heading row in this paste: read with the columns of the last paste (${lastHeader.filter((h) => h.trim()).slice(0, 6).join(", ")}…).` });
  } else if (found >= 0) pastedHeader = rowsIn[found];
  const start = Math.max(0, found);
  if (start > 0) notes.push({ row: 1, message: `The first ${start} row${start === 1 ? " is" : "s are"} above the headings and not read.` });

  // An alias becomes our name only where exactly one heading claims a column
  // the sheet lacks; two claims are left for planImport to ask about.
  const raw = (rowsIn[start] ?? []).map((h) => h.trim());
  const header = raw.map((h) => ourName(h) ?? h);
  // The old system's Class is our category and its Category our sub category (owner 2026-12-19).
  const classAt = raw.findIndex((h) => ["class", "calss"].includes(norm(h)));   // "Calss": their own sheet's spelling
  if (classAt >= 0 && header.includes("Category") && !header.includes("Sub Category")) {
    notes.push({ row: 1, column: raw[header.indexOf("Category")], message: `"Category" is being read as Sub Category.`, readAs: "Sub Category" });
    header[header.indexOf("Category")] = "Sub Category";
    notes.push({ row: 1, column: raw[classAt], message: `"${raw[classAt]}" is being read as Category.`, readAs: "Category" });
    header[classAt] = "Category";
  }
  const claims = new Map<string, number[]>();
  raw.forEach((h, i) => {
    const t = ourName(h) ? undefined : aliasTarget(h);
    if (t && !header.includes(t)) claims.set(t, [...(claims.get(t) ?? []), i]);
  });
  for (const [t, at] of claims) {
    if (at.length > 1) continue;
    notes.push({ row: 1, column: raw[at[0]], message: `"${raw[at[0]]}" is being read as ${t}.`, readAs: t });
    header[at[0]] = t;
  }

  const body = rowsIn.slice(start + 1);
  const nameAt = header.indexOf("Stock Name");
  // A heading row: one cell filled, and not the name (an item with only a name is still an item).
  const heading = (r: string[]) => {
    const filled = r.flatMap((c, i) => (c.trim() ? [i] : []));
    return filled.length === 1 && filled[0] !== nameAt ? r[filled[0]].trim() : null;
  };
  if (header.includes("Category") || header.includes("Sub Category") || !body.some((r) => heading(r) !== null)) {
    return { rows: [header, ...body], notes, pastedHeader };
  }

  const roots = new Set(master.categories.filter((c) => !c.parent_id).flatMap((c) => [norm(c.name), norm(c.code)]));
  const rows: string[][] = [[...header, "Category", "Sub Category"]];
  /** Names already known as sub categories: of this shop, or read so far in this report. */
  const subNames = new Set(master.categories.filter((c) => c.parent_id).map((c) => norm(c.name)));
  let category = "", sub = "", run: string[] = [];
  const cats = new Set<string>(), subs = new Set<string>();
  // The report's own formatting says which heading is which (bold black category, blue sub
  // category): with exactly two looks among the headings, the first one seen is the category's.
  // Matched to the headings by text, in order, so a title line or a stray row costs nothing.
  let at = 0;
  const looks = body.map((r) => {
    const h = heading(r);
    if (h === null || !headingLooks?.length) return null;
    const same = (t: string) => t.replace(/\s+/g, " ").trim() === h.replace(/\s+/g, " ");
    while (at < headingLooks.length && !same(headingLooks[at][0])) at++;
    return at < headingLooks.length ? headingLooks[at++][1] : null;
  });
  const distinct = [...new Set(looks.filter((l): l is string => l !== null))];
  const categoryLook = distinct.length === 2 ? looks.find((l) => l !== null)! : null;
  let runLooks: (string | null)[] = [];

  for (const [i, r] of body.entries()) {
    const h = heading(r);
    if (h !== null) { run.push(h); runLooks.push(looks[i]); continue; }
    if (run.length) {
      if (categoryLook && runLooks.every((l) => l !== null)) {
        run.forEach((x, k) => { if (runLooks[k] === categoryLook) { category = x; sub = ""; } else sub = x; });
      }
      // Without that: two headings together are a category and its sub category. One alone
      // is a category this shop already has (or the first), else the next sub
      // category of the one above.
      // A sub category with no rows of its own ("Cover38000" just above "Glass10000") is not a new category.
      else if (run.length > 1 && !(category && subNames.has(norm(run[0])) && !roots.has(norm(run[0])))) { category = run[0]; sub = run[run.length - 1]; }
      else if (run.length > 1) sub = run[run.length - 1];
      else if (!category || roots.has(norm(run[0]))) { category = run[0]; sub = ""; }
      else sub = run[0];
      // A sub category named like its category ("Acessories" over "Acessories") adds nothing: the rows sit in the category.
      if (norm(sub) === norm(category)) sub = "";
      run = []; runLooks = [];
      cats.add(category); if (sub) { subs.add(`${category}|${sub}`); subNames.add(norm(sub)); }
    }
    rows.push([...header.map((_, i) => r[i] ?? ""), category, sub]);
  }
  notes.push({ row: 1, message: `Category and Sub Category are read from the report's heading rows: ${cats.size} categor${cats.size === 1 ? "y" : "ies"}, ${subs.size} sub categor${subs.size === 1 ? "y" : "ies"}.` + (categoryLook ? " Category and sub category told apart by the report's own formatting." : "") });
  return { rows, notes, pastedHeader };
}

/** What the AI may fill from a product's name, and only where the sheet left it blank. */
/**
 * Products one paste may carry (owner 2026-12-17): one category at a time, or a few small ones
 * together, keeps each check short and each mistake easy to find. The biggest category in the
 * owner's old list has about 1,200 rows.
 */
export const PASTE_MAX = 1500;

export const AI_FIELDS = ["Category", "Sub Category", "Brand"] as const;

/**
 * Each product name, once, whose Category, Sub Category or Brand is blank,
 * with what its row does say, for the AI to fit the rest to (2026-12-17).
 * The sheet must already carry our headings (readItemReport's rows).
 */
export function aiFillTargets(rows: string[][]): { name: string; known: Record<string, string> }[] {
  const header = rows[0] ?? [];
  const nameAt = header.indexOf("Stock Name");
  if (nameAt < 0) return [];
  const out = new Map<string, Record<string, string>>();
  for (const r of rows.slice(1)) {
    const name = (r[nameAt] ?? "").trim();
    if (!name || out.has(name)) continue;
    const known = Object.fromEntries(AI_FIELDS.map((f) => [f, (r[header.indexOf(f)] ?? "").trim()]));
    if (AI_FIELDS.some((f) => !known[f])) out.set(name, known);
  }
  return [...out].map(([name, known]) => ({ name, known }));
}

/* ------------------------------------------------------------------ CSV -- */

/**
 * A CSV reader that understands quoting, because a name like
 * "Coca-Cola 300ml, 6-pack" is ordinary and splitting on commas would tear it
 * in half and shift every later column by one — silently, into the wrong
 * field, which is worse than failing.
 */
export function parseCsv(text: string): string[][] {
  checkSpreadsheet(text, "csv");
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let quoted = false;

  const src = text.replace(/^﻿/, "");   // Excel writes a BOM

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }   // "" is a literal quote
        else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"') { quoted = true; continue; }
    if (c === ",") { row.push(field); field = ""; continue; }
    if (c === "\r") continue;
    if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
    field += c;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  checkRowCount(rows);

  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

/* ----------------------------------------------------------- validation -- */

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Excel turns a long barcode into a float and shows it as 8.85123E+12. The
 * damage is done before the file reaches us: 8851234567890 and
 * 8851234567891 both render that way, so the digits that told them apart are
 * gone and no amount of parsing brings them back. Guessing would silently
 * merge two products into one, so this refuses instead and says what to fix.
 */
function scientificNotation(v: string): boolean {
  return /^\d+(\.\d+)?[eE][+-]?\d+$/.test(v.trim());
}

/** Edit distance, capped — only used to decide whether to offer a suggestion. */
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 4) return 99;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const cur = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1, cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length];
}

/**
 * The nearest existing name to what the sheet said, when there is an obvious
 * one. "Category Beverages not found" tells a user their file is wrong;
 * "did you mean Beverage?" tells them what to change, which is the difference
 * between an error they can act on and one they have to go hunting for.
 */
/** How a new category's products are probably tracked, from its name; the import screen lets it be changed. */
export const ACCESSORY = /cover|case|glass|film|charger|charging|cable|adapter|holder|stand(?!ard)|strap|sticker|pouch|earphone|headphone|microphone|headset|earbud|speaker|power ?bank|battery|lens|selfie|tripod|keyboard|acc?essor|spare|repair|service|ကြိုး|ကာဗာ|မှန်|နားကြပ်|အားသွင်း/i;
export function guessTracking(name: string): "IMEI" | "SERIAL" | "NONE" {
  if (ACCESSORY.test(name)) return "NONE";
  if (/phone|mobile|ဖုန်း/i.test(name)) return "IMEI";
  if (/tablet|ipad|\bpad\b|laptop|macbook|notebook|watch/i.test(name)) return "SERIAL";
  return "NONE";
}

/** A phone, as a price list writes one: a memory size in the name ("8+256", "512gb") at a phone's price. */
const PHONE_PRICE = 300_000;
const MEMORY = /\d{1,2}\s*(?:gb)?\s*[+/]\s*\d{2,4}|\b\d{2,4}\s*gb\b|\b[12]\s*tb\b/i;

/**
 * Tracking for a category of this sheet: from its name, and where the name
 * says nothing ("Infinix", "1"), IMEI when most of its products read as phones
 * (owner, 2026-12-23: over 300,000 is a phone). Price alone is not enough, a
 * laptop costs more, and a phone category is IMEI however cheap the phone.
 */
export function guessCategoryTracking(category: string, rows: string[][]): "IMEI" | "SERIAL" | "NONE" {
  const byName = guessTracking(category);
  const head = rows[0] ?? [], cat = head.indexOf("Category"), name = head.indexOf("Stock Name"), price = head.indexOf("Selling price");
  if (byName !== "NONE" || cat < 0 || name < 0 || price < 0) return byName;
  const mine = rows.slice(1).filter((r) => norm(r[cat] ?? "") === norm(category));
  const phones = mine.filter((r) => MEMORY.test(r[name] ?? "") && Number((r[price] ?? "").replace(/[^0-9.]/g, "")) >= PHONE_PRICE);
  return phones.length * 2 > mine.length ? "IMEI" : "NONE";
}

function suggest(typed: string, candidates: { name: string }[]): string | null {
  const t = norm(typed);
  if (!t) return null;
  let best: { name: string; d: number } | null = null;
  // Edits allowed grow with length: three letters apart is a typo in "Accessories" but
  // another brand altogether between "OPPO" and "Apple", or "HP" and "DJI".
  const allowed = (n: number) => (n >= 12 ? 3 : n >= 8 ? 2 : n >= 5 ? 1 : 0);
  for (const c of candidates) {
    const n = norm(c.name), d = distance(t, n);
    if (d <= allowed(Math.min(t.length, n.length)) && (!best || d < best.d)) best = { name: c.name, d };
  }
  if (best) return best.name;

  // Nothing close by spelling. "Soft Drink" is several edits from "Soft
  // Drinks & Water" and no containment match either, but it is obviously the
  // same thing — so fall back to the first word. Requiring the FIRST word
  // rather than any word is what keeps this honest: "Nowhere Drinks" shares
  // "drinks" with every drinks category and must not be answered with
  // whichever one happens to sort first.
  const firstWord = t.split(/\s+/)[0];
  if (firstWord.length >= 3) {
    const sameStart = candidates.find((c) => norm(c.name).split(/\s+/)[0] === firstWord);
    if (sameStart) return sameStart.name;
  }

  const partial = candidates.find((c) => { const n = norm(c.name); return Math.min(n.length, t.length) >= 4 && (n.includes(t) || t.includes(n)); });
  return partial ? partial.name : null;
}

const didYouMean = (typed: string, candidates: { name: string }[]) => {
  const s = suggest(typed, candidates);
  return s ? ` Did you mean "${s}"?` : "";
};

const empty = (errors: Issue[], warnings: Issue[] = []): ImportPlan => ({
  rows: [], missing: [], errors, warnings,
  summary: { rows: 0, newItems: 0, existingItems: 0 },
});

export function planImport(rowsIn: string[][], master: MasterData): ImportPlan {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const rows: PlannedRow[] = [];

  if (rowsIn.length === 0) return empty([{ row: 0, message: "The file is empty." }]);

  // ---- header -------------------------------------------------------------
  const header = rowsIn[0].map((h) => h.trim());
  const indexOf = new Map<string, number>();
  header.forEach((h, i) => indexOf.set(norm(h), i));

  // ---- headings this sheet calls something else ---------------------------
  const canonical = new Set(IMPORT_COLUMNS.map((c) => norm(c)));
  const aliasOf = new Map<string, string>();
  for (const [name, list] of Object.entries(HEADER_ALIASES)) {
    for (const a of list) aliasOf.set(norm(a), name);
  }

  // Headings that are not one of ours, in the order they appear.
  const unknownHeadings = header.filter((h) => h && !canonical.has(norm(h)));

  // Which unknown headings lay claim to which of our columns. Collected before
  // any is accepted, because two headings claiming one column is a question
  // rather than a race.
  const claims = new Map<string, string[]>();
  for (const h of unknownHeadings) {
    const target = aliasOf.get(norm(h));
    if (!target) continue;
    if (indexOf.has(norm(target))) continue;   // the real column is here; the alias is not needed
    claims.set(target, [...(claims.get(target) ?? []), h]);
  }

  for (const [target, headings] of claims) {
    if (headings.length > 1) {
      return empty([{
        row: 1,
        message:
          `"${headings.join('" and "')}" both look like the ${target} column, and only one of `
          + `them can be it. Rename or remove the one that is not.`,
      }], warnings);
    }
    indexOf.set(norm(target), header.indexOf(headings[0]));
    warnings.push({
      row: 1,
      column: headings[0],
      message: `"${headings[0]}" is being read as ${target}.`,
      readAs: target,
    });
  }

  const missingColumns = REQUIRED_COLUMNS.filter((c) => !indexOf.has(norm(c)));
  if (missingColumns.length > 0) {
    const spare = unknownHeadings.filter((h) => !aliasOf.has(norm(h)));
    const hint = missingColumns
      .map((c) => {
        const near = suggest(c, spare.map((h) => ({ name: h })));
        return near ? `"${near}" may be your ${c} column` : null;
      })
      .filter(Boolean);
    return empty([{
      row: 1,
      message:
        `Missing column${missingColumns.length === 1 ? "" : "s"}: ${missingColumns.join(", ")}.`
        + (hint.length > 0
            ? ` ${hint.join("; ")} — rename the heading and upload again.`
            : ""),
    }], warnings);
  }

  if (IDENTIFIER_COLUMNS.every((c) => !indexOf.has(norm(c)))) {
    return empty([{
      row: 1,
      message:
        "The sheet needs a Barcode column or an Item code column — without one there is "
        + "nothing to tell an item apart from another, or to match a row against an item "
        + "already here. Either will do, and a row may use whichever it has.",
    }], warnings);
  }

  // A sheet still carrying the old stock columns is worth naming rather than
  // ignoring: whoever filled it in meant those numbers to land somewhere, and
  // silently dropping them would look like they had.
  for (const stale of ["Qty", "Unit Cost", "Location", "Pur Price", "Purchase Price"]) {
    if (indexOf.has(norm(stale))) {
      warnings.push({
        row: 1, column: stale,
        message:
          `"${stale}" is ignored — this sheet sets up items only. Quantity, cost and ` +
          `warehouse come from stock documents (goods receipt, or a stock adjustment ` +
          `for opening balances), not from the item master.`,
      });
    }
  }

  const col = (name: string) => indexOf.get(norm(name))!;
  const cell = (r: string[], name: string) => (r[col(name)] ?? "").trim();
  const has = (name: string) => indexOf.has(norm(name));

  // ---- lookups, by both code and name so either spelling in the sheet works
  const byNameOrCode = <T extends { id: string; code: string; name: string }>(list: T[]) => {
    const m = new Map<string, T>();
    for (const x of list) { m.set(norm(x.name), x); m.set(norm(x.code), x); }
    return m;
  };
  // Categories nest exactly two deep (Category -> Sub category, enforced in
  // createCategory), so the two levels are indexed separately. A flat "any
  // group by name" map cannot tell a category from a sub category, and two
  // sub categories called "Soft Drinks" under different parents are different
  // things that such a map would collapse into one.
  const rootCategories = byNameOrCode(master.categories.filter((c) => !c.parent_id));
  const childrenOf = (parentId: string) =>
    byNameOrCode(master.categories.filter((c) => c.parent_id === parentId));
  const brands = byNameOrCode(master.brands);
  const uoms = byNameOrCode(master.uoms);
  const itemByBarcode = new Map(
    master.items.filter((i) => i.barcode).map((i) => [i.barcode!.trim(), i])
  );
  const itemByCode = new Map(master.items.map((i) => [norm(i.code), i]));

  // ---- variants: which columns are options, and what is already there -----
  const attributes = master.attributes ?? [];
  const attrRank = new Map(attributes.map((a, i) => [a.id, i]));
  const optionCols = attributes
    .filter((a) => !canonical.has(norm(a.name)) && !canonical.has(norm(a.code)))
    .map((a) => ({ a, at: indexOf.get(norm(a.name)) ?? indexOf.get(norm(a.code)) }))
    .filter((c): c is { a: (typeof attributes)[number]; at: number } => c.at !== undefined);
  const optionsOf = new Map<string, Map<string, NonNullable<MasterData["options"]>[number]>>();
  for (const o of master.options ?? []) {
    const m = optionsOf.get(o.attribute_id) ?? new Map();
    // Spaces ignored too: a sheet says 256GB where the option is called 256 GB.
    for (const k of [o.name, o.code, o.physical_value]) if (k) { m.set(norm(k), o); m.set(norm(k).replace(/\s+/g, ""), o); }
    optionsOf.set(o.attribute_id, m);
  }
  const optionById = new Map((master.options ?? []).map((o) => [o.id, o]));

  // A name read as model + options (lib/variant-names.ts), so reports group by model, storage and colour.
  const splitName = nameSplitter(attributes, master.options ?? []);
  const modelSpelling = new Map<string, string>();
  const parentIds = new Set(master.items.map((i) => i.parent_item_id).filter(Boolean));
  /** Catalogue spellings, which a sheet never overrides. */
  const fixedSpelling = new Set<string>();
  // "iPhone 17 Pro Max" over "iphone 17 promax" or "IPHONE 17 PRO MAX": mixed case, then more words.
  const neat = (t: string) => (/[a-z]/.test(t) && /[A-Z]/.test(t) ? 100 : 0) + t.split(" ").length;
  const spell = (groupId: string, model: string) => {
    const k = `${groupId}|${squash(model)}`;
    if (!modelSpelling.has(k)) {
      const known = master.items.find((i) => parentIds.has(i.id) && i.item_group_id === groupId && squash(i.name) === squash(model));
      if (known) fixedSpelling.add(k);
      modelSpelling.set(k, known?.name ?? model);
    } else if (!fixedSpelling.has(k) && neat(model) > neat(modelSpelling.get(k)!)) modelSpelling.set(k, model);
    return modelSpelling.get(k)!;
  };
  const derive = !has("Model") && optionCols.length === 0;
  const comboKey = (ids: string[]) => [...ids].sort().join("+");
  const optionsByItem = new Map<string, string[]>();
  for (const v of master.variantOptions ?? []) optionsByItem.set(v.item_id, [...(optionsByItem.get(v.item_id) ?? []), v.option_id]);
  /** Existing variants by model and options: parent id + combo -> the variant. */
  const existingVariant = new Map<string, MasterData["items"][number]>();
  for (const i of master.items) {
    if (i.parent_item_id) existingVariant.set(`${i.parent_item_id}|${comboKey(optionsByItem.get(i.id) ?? [])}`, i);
  }
  /** Models seen in this file, by category + model name. */
  const models = new Map<string, { parentId: string | null; parentSerial: string; parentManual: boolean;
                                   parentCode: string; next: number; combos: Map<string, number> }>();
  const nextModelNumber = new Map<string, number>();
  const takeModelCode = (prefix: string): string => {
    let n = nextModelNumber.get(prefix) ?? (master.items
      .map((i) => i.code.toUpperCase())
      .filter((c) => c.startsWith(prefix) && /^[0-9]{1,12}$/.test(c.slice(prefix.length)))
      .reduce((max, c) => Math.max(max, Number(c.slice(prefix.length))), 0) + 1);
    let code = modelItemCode(prefix, n);
    while (itemByCode.has(norm(code)) || seenCode.has(norm(code))) code = modelItemCode(prefix, ++n);
    nextModelNumber.set(prefix, n + 1);
    return code;
  };

  /**
   * The next free number in a category, for rows that name no Stock ID.
   *
   * Counted here rather than left to the database so the preview can show the
   * code the item will carry instead of a blank. Only all-digit serials are
   * considered, matching what the importer has always done — a serial of
   * "Item001" is not a number and must not push the counter past it.
   */
  const nextSerial = new Map<string, number>();
  const takeNextSerial = (categoryId: string, categoryCode: string): string => {
    let n = nextSerial.get(categoryId);
    if (n === undefined) {
      n = master.items
        .filter((i) => i.item_group_id === categoryId && /^[0-9]+$/.test(i.serial ?? ""))
        .reduce((max, i) => Math.max(max, Number(i.serial)), 0) + 1;
    }
    // Step over anything already spoken for, whether by an item in the
    // database or by a Stock ID typed further up this same file. A number
    // nobody asked for must not be the thing that fails the import.
    let serial = String(n).padStart(3, "0");
    while (itemByCode.has(norm(composeItemCode(categoryCode, serial))) ||
           seenCode.has(norm(composeItemCode(categoryCode, serial)))) {
      n++;
      serial = String(n).padStart(3, "0");
    }
    nextSerial.set(categoryId, n + 1);
    return serial;
  };

  /**
   * One entry per distinct missing name, carrying every row that asked for
   * it. Collected rather than pushed straight into errors so the same name on
   * two hundred rows is one thing to register, not two hundred failures.
   */
  const missing: Registrable[] = [];
  const noteMissing = (
    kind: Registrable["kind"], name: string, row: number,
    candidates: { name: string }[], parent?: string
  ) => {
    const found = missing.find(
      (m) => m.kind === kind && norm(m.name) === norm(name) && norm(m.parent ?? "") === norm(parent ?? "")
    );
    if (found) { found.rows.push(row); return; }
    missing.push({
      kind, name, parent,
      similarTo: suggest(name, candidates) ?? undefined,
      rows: [row],
    });
  };

  // A phone's RAM + storage as shops here write them, read as the Memory and Storage options whatever the
  // category's tracking: "X5c(4+64)", "Note14(8+256)Stable", "A16 8/128", "8 and 128",
  // "8GB 256GB", "Redmi 13 8 256", "(512)", "256GB".
  // A size alone: up to 24 GB is RAM (no phone has more), 32 GB and up or TB is storage; a bare number in
  // brackets counts only as a storage size (an "(11)" is more likely a screen). Not set up yet: listed to register.
  const memAttr = attributes.find((a) => a.code === "MEM") ?? attributes.find((a) => /memory|\bram\b/i.test(a.name));
  const stoAttr = attributes.find((a) => a.code === "STO") ?? attributes.find((a) => /storage/i.test(a.name));
  const optionByValue = (attributeId: string, value: string) => (master.options ?? []).find((o) => o.attribute_id === attributeId
    && (o.physical_value === value || norm(o.name).replace(/\s+/g, "") === value));
  // Between RAM and storage: + / & "and", or nothing but a space when both say GB ("8GB 128GB").
  const BETWEEN = String.raw`\s*(?:(?:gb)?\s*(?:[+/&]|and\b)|gb[\s,]+)\s*`;
  const SIZE = String.raw`(\d{2,4}|[12]\s*tb?)\s*(?:gb)?`;
  const PAIR = new RegExp(String.raw`\(\s*(\d{1,2})${BETWEEN}${SIZE}\s*([^)]*)\)|(?<![a-z0-9.])(\d{1,2})${BETWEEN}${SIZE}(?![a-z0-9])`, "i");
  // Two bare numbers at the end, "Redmi 13 8 256", "X6C 6 128": only after a word with a digit in it, so
  // "iPhone 16 256" is not read as 16 GB RAM.
  const TAIL = /(?<=\S*\d\S*\s+)(\d{1,2})\s+(\d{2,4}|[12]\s*tb)\s*$/i;
  const RAM_SIZES = [1, 2, 3, 4, 6, 8, 12, 16, 24], STORAGE_SIZES = [32, 64, 128, 256, 512];
  const ONE = /\(\s*(\d{1,4})\s*(gb|tb)?\s*\)|(?<![a-z0-9.])(\d{1,4})\s*(gb|tb)(?![a-z0-9])/i;
  const sizesIn = (text: string) => {
    const p = PAIR.exec(text);
    if (p) {
      const ram = Number(p[1] ?? p[4]), st = p[2] ?? p[5], tb = /t/i.test(st), sto = parseInt(st);
      if (ram >= 1 && ram <= 24 && (tb || (sto >= 16 && sto > ram))) return { m: p, keep: p[3] ?? "", ram, sto, tb };
    }
    const t = TAIL.exec(text);
    if (t && RAM_SIZES.includes(Number(t[1])) && (/t/i.test(t[2]) || STORAGE_SIZES.includes(parseInt(t[2]))))
      return { m: t, keep: "", ram: Number(t[1]), sto: parseInt(t[2]), tb: /t/i.test(t[2]) };
    // One standard storage size last, "iPhone 16 256": storage, the model keeps its number.
    const last = /(?<=\S\s+)(\d{2,3})\s*$/.exec(text);
    if (last && STORAGE_SIZES.includes(Number(last[1]))) return { m: last, keep: "", ram: 0, sto: Number(last[1]), tb: false };
    const o = ONE.exec(text);
    if (!o) return null;
    const n = Number(o[1] ?? o[3]), unit = (o[2] ?? o[4] ?? "").toLowerCase();
    if (unit === "tb") return n >= 1 && n <= 2 ? { m: o, keep: "", ram: 0, sto: n, tb: true } : null;
    if (!unit) return STORAGE_SIZES.includes(n) ? { m: o, keep: "", ram: 0, sto: n, tb: false } : null;
    return n >= 1 && n <= 24 ? { m: o, keep: "", ram: n, sto: 0, tb: false }
      : n >= 32 && n <= 1024 ? { m: o, keep: "", ram: 0, sto: n, tb: false } : null;
  };
  const ramStorage = (text: string, rowNo: number, identity: string): { model: string; options: NonNullable<MasterData["options"]> } | "missing" | null => {
    // Sizes this shop does not offer for products tracked this way: "Note60(8+256)" stays one plain product, it is not refused.
    if ([memAttr, stoAttr].some((a) => a?.identities && !a.identities.includes(identity))) return null;
    const s = memAttr && stoAttr ? sizesIn(text) : null;
    if (!s || !memAttr || !stoAttr) return null;
    const want = [
      ...(s.ram ? [{ a: memAttr, value: `${s.ram}gb`, label: `${s.ram} GB` }] : []),
      ...(s.sto ? [{ a: stoAttr, value: `${s.sto}${s.tb ? "tb" : "gb"}`, label: `${s.sto} ${s.tb ? "TB" : "GB"}` }] : []),
    ];
    const found = want.map((w) => optionByValue(w.a.id, w.value));
    want.forEach((w, k) => {
      if (found[k]) return;
      noteMissing("option", w.label, rowNo, [], w.a.name);
      errors.push({ row: rowNo, column: w.a.name, register: true,
        message: `${w.a.name} "${w.label}" is not one of the ${w.a.name} options yet. Add it below.` });
    });
    if (found.some((o) => !o)) return "missing";
    const model = `${text.slice(0, s.m.index)} ${s.keep} ${text.slice(s.m.index + s.m[0].length)}`.replace(/\s+/g, " ").trim();
    if (!model) return null;
    // Colour, SIM and the like still read from what is left: "X6C(6+128) Green".
    const rest = splitName(model, identity);
    const options = found as NonNullable<MasterData["options"]>;
    return rest ? { model: rest.model, options: [...options, ...rest.options.filter((o) => !options.some((f) => f.attribute_id === o.attribute_id))] }
      : { model, options };
  };

  /** Rows that are a phone already on the sheet. */
  let same = 0;
  const seenBarcode = new Map<string, number>();
  const seenCode = new Map<string, number>();
  // The same name twice in one category is two products an old system kept apart
  // (own codes, own prices), not one variant twice: those rows stay plain items.
  const nameKey = (r: string[]) => `${norm(cell(r, "Category"))}|${norm(has("Sub Category") ? cell(r, "Sub Category") : "")}|${squash(cell(r, "Stock Name"))}`;
  // Phones are another matter (owner, 2026-12-23): a list with a number per handset names one phone on many rows.
  // At one price they are one product, each piece told apart by its IMEI; the numbers after the first are its other barcodes.
  const priceOf = (r: string[]) => (has("Selling price") ? cell(r, "Selling price").replace(/[^0-9.]/g, "") : "");
  const byUnit = (r: string[]) => (rootCategories.get(norm(cell(r, "Category")))?.identity || "NONE") !== "NONE" && !(ACCESSORY.test(cell(r, "Stock Name")) && !MEMORY.test(cell(r, "Stock Name")));
  const nameCount = new Map<string, Set<string>>();
  if (derive) for (let i = 1; i < rowsIn.length; i++) { const k = nameKey(rowsIn[i]); nameCount.set(k, (nameCount.get(k) ?? new Set()).add(byUnit(rowsIn[i]) ? priceOf(rowsIn[i]) : `row ${i}`)); }
  const firstOf = new Map<string, number>();

  for (let i = 1; i < rowsIn.length; i++) {
    const r = rowsIn[i];
    const rowNo = i + 1;                       // 1-based, counting the header
    // Counted rather than searched for. Asking "does this row have an error?"
    // by scanning every error found so far is quadratic, and a 5,000-row file
    // with a systematic mistake — one wrong column name, say — is precisely
    // the case where every row fails and the scan is longest.
    const errorsBefore = errors.length;
    const add = (message: string, column?: string, register?: boolean) => errors.push({ row: rowNo, column, message, ...(register ? { register } : {}) });

    const barcode = cell(r, "Barcode");
    const stockId = has("Stock ID") ? cell(r, "Stock ID") : "";
    let name = cell(r, "Stock Name");
    const shortName = (has("Short Name") ? cell(r, "Short Name") : "") || null;
    const categoryText = cell(r, "Category");
    const subText = has("Sub Category") ? cell(r, "Sub Category") : "";
    const brandText = has("Brand") ? cell(r, "Brand") : "";
    const unitText = cell(r, "Unit");
    const priceText = has("Selling price") ? cell(r, "Selling price") : "";
    const modelCodeText = has("Model Code") ? cell(r, "Model Code").toUpperCase() : "";
    // A row already here (by barcode or its exact code) stays as it is; only new names are read apart.
    const rowGroup = (() => { const c = rootCategories.get(norm(categoryText)); return (subText && c ? childrenOf(c.id).get(norm(subText)) : undefined) ?? c; })();
    // Tracked as its type (the top category) says, as on the product form: Phones › Honor is an IMEI phone.
    // A cover or a charger kept among the phones is still only counted.
    const typed = rootCategories.get(norm(categoryText))?.identity || "NONE";
    const counted = typed !== "NONE" && ACCESSORY.test(name) && !MEMORY.test(name);
    const tracking = counted ? "NONE" : typed;
    const phoneKey = derive && name && tracking !== "NONE" ? `${nameKey(r)}|${priceOf(r)}` : "";
    const first = firstOf.has(phoneKey) ? rows.find((x) => x.row === firstOf.get(phoneKey)) : undefined;
    const ownCode = stockId || barcode;
    if (first && ownCode && !(barcode && itemByBarcode.has(barcode)) && !(stockId && itemByCode.has(norm(stockId)) && norm(itemByCode.get(norm(stockId))!.name) === norm(name))) {
      if (ownCode !== first.barcode && norm(ownCode) !== norm(first.code)) (first.otherCodes ??= []).push(ownCode);
      warnings.push({ row: rowNo, repeats: true, message: `The same phone as row ${first.row}: one product, told apart by IMEI. ${ownCode} is kept as another barcode of it.` });
      same++;
      continue;
    }
    if (phoneKey && !firstOf.has(phoneKey)) firstOf.set(phoneKey, rowNo);
    const repeated = derive && (nameCount.get(nameKey(r))?.size ?? 0) > 1;
    const readable = derive && !repeated && name && rowGroup && !(barcode && itemByBarcode.has(barcode)) && !(stockId && (itemByCode.has(norm(stockId)) || itemByBarcode.has(stockId)));
    const rs = readable ? ramStorage(name, rowNo, tracking) : null;
    const split = rs ? (rs === "missing" ? null : rs) : readable ? splitName(name, tracking) : null;
    const modelText = has("Model") ? cell(r, "Model")
      : split ? spell(rowGroup!.id, split.model) : "";

    // ---- the identifier ---------------------------------------------------
    // One of the two, not both. Which one is the company's business: a tin of
    // milk has a barcode from the factory and probably no code of its own; a
    // sack of rice packed here has a code and no barcode at all.
    // A Model row is told apart by its model and options instead.
    if (!barcode && !stockId && !modelText) {
      add("This row has neither a Barcode nor an Item code.", "Stock ID");
    }

    // ---- barcode ----------------------------------------------------------
    if (barcode && scientificNotation(barcode)) {
      add(
        `Barcode reads "${barcode}" — Excel has stored it as a number and lost digits. ` +
        `Format the Barcode column as Text and re-enter it.`, "Barcode"
      );
    } else if (barcode && !/^[0-9A-Za-z._-]+$/.test(barcode)) {
      add(`Barcode "${barcode}" contains characters that are not allowed.`, "Barcode");
    }

    // The old system names some products by their code alone: they go in under it (owner 2026-12-17).
    if (!name && !modelText && stockId) {
      name = stockId;
      warnings.push({ row: rowNo, column: "Stock Name", message: `No name: named ${stockId}, its code. Rename it later.` });
    } else if (!name && !modelText) add("Stock Name is empty.", "Stock Name");

    // ---- stock id ---------------------------------------------------------
    // Kept narrow deliberately. This becomes part of the item's code, which is
    // printed on documents, typed into search boxes and sorted on — a space or
    // a comma in it turns into a code nobody can type back.
    if (stockId && !/^[0-9A-Za-z._\/-]+$/.test(stockId)) {
      add(`Item code "${stockId}" has characters that are not allowed. Use letters, digits and . - _ /`, "Stock ID");
    }

    // ---- category and sub category ----------------------------------------
    // Neither is invented silently. A name that is not registered is an error
    // AND an offer: the preview lists it so it can be created deliberately,
    // which is the difference between adding a category and acquiring three
    // spellings of one.
    const roots = master.categories.filter((c) => !c.parent_id);
    const category = rootCategories.get(norm(categoryText));
    if (!categoryText) {
      add("Category is empty. Every item belongs to one.", "Category");
    } else if (!category) {
      noteMissing("category", categoryText, rowNo, roots);
      add(`Category "${categoryText}" is not registered yet.` + didYouMean(categoryText, roots), "Category", true);
    }

    let sub: MasterData["categories"][number] | undefined;
    if (subText) {
      if (category) {
        const siblings = master.categories.filter((c) => c.parent_id === category.id);
        sub = childrenOf(category.id).get(norm(subText));
        if (!sub) {
          noteMissing("subcategory", subText, rowNo, siblings, category.name);
          add(`Sub category "${subText}" is not registered under "${category.name}".` +
              didYouMean(subText, siblings),
              "Sub Category", true);
        }
      } else if (categoryText) {
        // The parent is missing too. Record the sub against the category the
        // sheet names, so registering both in order still attaches correctly.
        noteMissing("subcategory", subText, rowNo, [], categoryText);
      }
    }

    // The item is filed against the leaf: the sub category when there is one,
    // the category otherwise. That is also the group whose code goes in front
    // of the Stock ID, because fn_set_item_code reads the group the item
    // actually points at.
    const group = sub ?? category;

    let brandId: string | null = null;
    let brandName: string | null = null;
    if (brandText) {
      const brand = brands.get(norm(brandText));
      if (!brand) {
        noteMissing("brand", brandText, rowNo, master.brands);
        add(`Brand "${brandText}" is not registered yet.` + didYouMean(brandText, master.brands), "Brand", true);
      }
      else { brandId = brand.id; brandName = brand.name; }
    } else {
      warnings.push({ row: rowNo, column: "Brand", message: "Brand is blank." });
    }

    // Blank means pieces, the unit nearly every product is counted in.
    const pcs = uoms.get(norm("PCS"));
    const uom = unitText ? uoms.get(norm(unitText)) : pcs;
    if (!unitText && pcs) {
      warnings.push({ row: rowNo, column: "Unit", message: "Unit is blank: counted in PCS." });
    }
    else if (!unitText) {
      add("Unit is empty.", "Unit");
    }
    else if (!uom) {
      add(`Unit "${unitText}" is not a unit of measure here.` + didYouMean(unitText, master.uoms) +
          ` Add it under Units first.`, "Unit");
    }

    // ---- selling price ----------------------------------------------------
    // Commas stripped because a spreadsheet writes 1,200 and means one number.
    // Refused rather than rounded or ignored: a price is the one field here
    // that turns into money on an invoice.
    let salePrice: number | null = null;
    if (priceText) {
      // An old report prints the currency after the figure: "18000 K", "18,000 Ks".
      const n = Number(priceText.replace(/,/g, "").replace(/\s*(k|ks|kyat|kyats|mmk|ကျပ်)\.?$/i, ""));
      if (!Number.isFinite(n)) {
        add(`Selling price "${priceText}" is not a number.`, "Selling price");
      } else if (n < 0) {
        add(`Selling price "${priceText}" is below zero.`, "Selling price");
      } else if (n > 0) {
        salePrice = n;
      }
    }

    // ---- a variant of a model ----------------------------------------------
    if (modelText) {
      if (modelCodeText && !MODEL_CODE.test(modelCodeText)) {
        add(`Model Code "${modelCodeText}" may hold only letters, digits, dot, dash, underscore and slash.`, "Model Code");
      }
      // Its options, one per option column the row fills in.
      const picked: NonNullable<MasterData["options"]>[number][] = split ? [...split.options] : [];
      for (const { a, at } of optionCols) {
        const v = (r[at] ?? "").trim();
        if (!v) continue;
        const o = optionsOf.get(a.id)?.get(norm(v)) ?? optionsOf.get(a.id)?.get(norm(v).replace(/\s+/g, ""));
        if (!o) {
          const known = [...new Set(optionsOf.get(a.id)?.values() ?? [])];
          add(`${a.name} "${v}" is not one of the ${a.name} options.` + didYouMean(v, known) +
              ` Add it under Settings → Variants first.`, a.name);
        } else picked.push(o);
      }
      if (picked.length === 0 && errors.length === errorsBefore) {
        add(`Model "${modelText}" names no options. Fill in at least one option column ` +
            `(${optionCols.map((c) => c.a.name).join(", ") || "none on this sheet; add a column headed with an option such as Color"}).`, "Model");
      }
      if (errors.length > errorsBefore || !group || !uom) continue;

      const ordered = [...picked].sort((x, y) => (attrRank.get(x.attribute_id) ?? 0) - (attrRank.get(y.attribute_id) ?? 0));
      const optionIds = ordered.map((o) => o.id);
      const attributeIds = ordered.map((o) => o.attribute_id);
      const attrOf = (id: string) => attributes.find((a) => a.id === id)!;
      // A cellular iPad has an IMEI where the Wi-Fi one has only a serial, as on the form.
      const identity = (tracking === "SERIAL" && ordered.some((o) => /cellular/i.test(o.name))) ? "IMEI" : tracking;
      const off = attributeIds.map(attrOf).find((a) => a.identities && !a.identities.includes(identity));
      if (off) { add(`${off.name} is not offered for products tracked by ${identity}.`, off.name); continue; }

      // The model: from earlier in this file, from the catalogue, or new.
      const key = `${group.id}|${squash(modelText)}`;
      let m = models.get(key);
      if (!m) {
        const parent = master.items.find((i) => !i.parent_item_id && i.item_group_id === group.id && squash(i.name) === squash(modelText)
          && master.items.some((c) => c.parent_item_id === i.id));
        if (parent) {
          m = { parentId: parent.id, parentSerial: parent.serial, parentManual: Boolean(parent.code_is_manual), parentCode: parent.code, next: 0, combos: new Map() };
        } else {
          const manual = Boolean(modelCodeText);
          const pSerial = manual ? modelCodeText : takeNextSerial(group.id, group.code);
          const pCode = manual ? modelCodeText : composeItemCode(group.code, pSerial);
          if (itemByCode.has(norm(pCode)) || seenCode.has(norm(pCode))) {
            add(`Model Code ${pCode} is already an item's code. Use another Model Code.`, "Model Code"); continue;
          }
          seenCode.set(norm(pCode), rowNo);
          m = { parentId: null, parentSerial: pSerial, parentManual: manual, parentCode: pCode, next: 0, combos: new Map() };
        }
        models.set(key, m);
      }
      const ck = comboKey(optionIds);
      const label = ordered.map((o) => optionLabel(attrOf(o.attribute_id).name, o.name)).join(" / ");
      if (m.combos.has(ck)) {
        add(`${modelText} ${label} is already on row ${m.combos.get(ck)}.` + (tracking === "NONE" ? ""
          : " It is one product however many you have: leave this row out, and enter each one's " + (tracking === "IMEI" ? "IMEI" : "serial number") + " with the stock."), "Model"); continue;
      }
      m.combos.set(ck, rowNo);
      const existingV = (barcode ? itemByBarcode.get(barcode) : undefined)
        ?? (m.parentId ? existingVariant.get(`${m.parentId}|${ck}`) : undefined);
      if (existingV) {
        warnings.push({ row: rowNo, repeats: existingV.hidden,
          message: existingV.hidden ? `${existingV.name} is hidden and will be shown again.` : `${existingV.name} already exists and is left as it is.` });
      }
      // Its code: typed, numbered under the model code, or the model's code and the options'.
      let vSerial: string, vManual = true;
      if (existingV) { vSerial = existingV.serial; vManual = Boolean(existingV.code_is_manual); }
      else if (stockId) vSerial = stockId.toUpperCase();
      else if (modelCodeText) vSerial = takeModelCode(modelCodeText);
      else vSerial = `${m.parentCode}-${ordered.map((o) => o.code).join("-")}`.toUpperCase();
      const vCode = existingV ? existingV.code : vManual ? vSerial : composeItemCode(group.code, vSerial);
      if (!existingV) {
        const taken = itemByCode.get(norm(vCode));
        const clash = seenCode.get(norm(vCode));
        if (taken || clash) {
          add(`The code ${vCode} is already ${taken ? `"${taken.name}"'s` : `on row ${clash}`}. Give this variant an Item code.`, "Stock ID");
          continue;
        }
        seenCode.set(norm(vCode), rowNo);
      }
      if (barcode) {
        const seen = seenBarcode.get(barcode);
        if (seen) { add(`Barcode ${barcode} is already on row ${seen}.`, "Barcode"); continue; }
        seenBarcode.set(barcode, rowNo);
      }
      // A phone already here under another number: this sheet's number finds it too.
      const own = stockId || barcode;
      rows.push({
        ...(existingV && own && own !== existingV.barcode && norm(own) !== norm(existingV.code) ? { otherCodes: [own] } : {}),
        row: rowNo, barcode, // The name as typed ("17Promax(512gb)"): the model and options are read from it, the name is left alone.
        name: existingV?.name ?? (name || `${modelText} ${label}`), shortName,
        itemId: existingV?.id ?? null, isNew: !existingV, hidden: existingV?.hidden, counted,
        categoryId: group.id, identity, brandId, uomId: uom.id,
        serial: vSerial, code: vCode, codeIsManual: vManual, serialAssigned: !stockId, salePrice,
        unitName: uom.name, categoryName: category ? category.name : group.name,
        subCategoryName: sub ? sub.name : null, brandName,
        model: { key, name: modelText, parentId: m.parentId, parentSerial: m.parentSerial, parentManual: m.parentManual,
                 optionIds, attributeIds, nameIsCustom: Boolean(name) },
      });
      continue;
    }

    // ---- the item this row refers to --------------------------------------
    // Barcode first, because it is the identifier the trade already agrees on
    // and cannot be two items at once. Falling back to the code the Stock ID
    // composes is what lets a barcode-less catalogue be re-imported without
    // making a second copy of everything: both are unique per company, so
    // either is a sound key, and a row carrying only one still matches.
    const byCodeKey = !barcode && stockId && group ? norm(composeItemCode(group.code, stockId)) : null;
    // A code saved as a barcode by an earlier import is that product; where the
    // code is one product's and the barcode another's, the name says which.
    const asCode = !barcode && stockId ? itemByCode.get(norm(stockId)) : undefined, asBar = !barcode && stockId ? itemByBarcode.get(stockId) : undefined;
    const existing = (barcode ? itemByBarcode.get(barcode) : undefined)
      ?? (asCode && asBar && norm(asCode.name) !== norm(name) && norm(asBar.name) === norm(name) ? asBar : asCode ?? asBar)
      ?? (byCodeKey ? itemByCode.get(byCodeKey) : undefined);

    if (existing) {
      const named = barcode ? `Barcode ${barcode}` : `Item code ${stockId}${group ? ` in ${group.name}` : ""}`;
      if (norm(existing.name) !== norm(name) && name) {
        add(
          `${named} already belongs to "${existing.name}"${existing.hidden ? ", a hidden product" : ""}. ` +
          `Correct the sheet, or rename the item first if it really has changed.`, "Stock Name"
        );
      } else {
        warnings.push({
          row: rowNo,
          message: existing.hidden ? `${named} is hidden — "${existing.name}" will be shown again.` : `${named} already exists — "${existing.name}" is left as it is.`,
          repeats: true,
        });
      }
    }

    // ---- the file disagreeing with itself ---------------------------------
    // One row per item, so a repeated barcode is a duplicate rather than a
    // second balance somewhere. Refused rather than merged: which of the two
    // rows was meant is not something to guess at.
    if (barcode) {
      const seen = seenBarcode.get(barcode);
      if (seen) {
        add(`Barcode ${barcode} is already on row ${seen}.`, "Barcode");
      } else {
        seenBarcode.set(barcode, rowNo);
      }
    }
    // The same check for the other identifier. A sheet with no barcodes would
    // otherwise be free to list one item twice, and the two rows would only
    // collide later on the code they compose.

    // A Stock ID that disagrees with an item already carrying that barcode is
    // worth saying out loud. The item is left alone either way — an import
    // does not renumber a catalogue — but silently ignoring the column the
    // user just filled in would be its own kind of wrong.
    if (existing && stockId && norm(existing.serial ?? "") !== norm(stockId)) {
      warnings.push({
        row: rowNo, column: "Stock ID",
        message: `"${existing.name}" already has the Item code ${existing.serial} ` +
                 `(code ${existing.code}). The sheet says ${stockId}; the existing one is kept.`,
      });
    }

    if (errors.length > errorsBefore) continue;

    // ---- the code this row will carry -------------------------------------
    // Composed exactly as fn_set_item_code does it — the category's code
    // followed by the item's own piece — so what the preview shows is what the
    // database will store, not an approximation of it.
    const assigned = !stockId;
    const serial = existing
      ? (existing.serial ?? "")
      : (stockId || takeNextSerial(group!.id, group!.code));
    // A Stock ID typed in the sheet is the code, kept as the shop knows it (2026-12-16,
    // owner); a blank one is numbered under the category's code.
    const code = existing ? existing.code : stockId ? stockId.toUpperCase() : composeItemCode(group!.code, serial);

    // Two rows landing on one code, or a code an item already has. Both are
    // refused rather than resolved: the unique constraint would abort the
    // whole import at the very end, and a row number now is worth more than a
    // constraint violation after four hundred rows have been read.
    if (!existing) {
      const key = norm(code);
      const clash = seenCode.get(key);
      const taken = itemByCode.get(key);
      if (clash) {
        add(`Item code ${serial} in ${group!.name} makes the code ${code}, ` +
            `which row ${clash} already takes.`, "Stock ID");
      } else if (taken) {
        add(`Item code ${serial} in ${group!.name} makes the code ${code}, ` +
            `which already belongs to "${taken.name}".`, "Stock ID");
      } else {
        seenCode.set(key, rowNo);
      }
    }

    if (errors.length > errorsBefore) continue;

    rows.push({
      row: rowNo,
      barcode,
      name,
      shortName,
      itemId: existing?.id ?? null,
      isNew: !existing,
      hidden: existing?.hidden,
      counted,
      categoryId: group!.id,
      identity: tracking,
      brandId,
      uomId: uom!.id,
      serial,
      code,
      codeIsManual: !existing && Boolean(stockId),
      serialAssigned: assigned,
      salePrice,
      unitName: uom!.name,
      categoryName: category ? category.name : group!.name,
      subCategoryName: sub ? sub.name : null,
      brandName,
    });
  }

  // A model read from names takes the neatest spelling seen in the whole file, earlier rows too.
  for (const r of rows) {
    if (!r.model) continue;
    const best = modelSpelling.get(`${r.categoryId}|${squash(r.model.name)}`);
    if (best && best !== r.model.name) {
      if (!r.model.nameIsCustom && r.name.startsWith(r.model.name)) r.name = best + r.name.slice(r.model.name.length);
      r.model.name = best;
    }
  }

  // Categories before the sub categories that hang off them, so registering
  // the list top to bottom always has a parent to attach to.
  const order = { category: 0, subcategory: 1, brand: 2, option: 3 } as const;
  missing.sort((a, b) => order[a.kind] - order[b.kind]);
  for (const m of missing) if (m.kind === "category") m.identity = guessTracking(m.name);

  return {
    rows,
    missing,
    errors,
    warnings,
    summary: {
      rows: Math.max(0, rowsIn.length - 1),
      newItems: rows.filter((r) => r.isNew).length,
      existingItems: rows.filter((r) => !r.isNew).length,
      samePhones: same,
    },
  };
}
