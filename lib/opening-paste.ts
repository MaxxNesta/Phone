import { asciiDigits, parseAmount, parseDate } from "./crm-paste";
import { shapeFinder, type SplitAttribute, type SplitOption } from "./variant-names";

/**
 * Reading an Excel paste into the opening screen (2026-12-11). Pure, so it
 * runs in the browser and in scripts/check-opening-paste.mts alike. Columns
 * are fixed and said on screen; a header row is skipped because its amount
 * is not a number. Tabs (what Excel copies) split columns, or commas when a
 * row has no tab.
 */

type Named = { id: string; code: string; name: string; barcode?: string | null; /** Its other barcodes (0272). */ barcodes?: string[] };
export type PasteError = { line: number; text: string };

const cells = (row: string) =>
  (row.includes("\t") ? row.split("\t") : row.split(",")).map((c) => c.trim());
const key = (s: string) => asciiDigits(s).trim().toLowerCase().replace(/\s+/g, " ");

/** "1,250,000", "-50,000", "(50,000)" → { amount, negative }; null when not an amount. */
export function signedAmount(s: string | undefined): { amount: number; negative: boolean } | null {
  let t = String(s ?? "").trim();
  let negative = false;
  if (/^\(.*\)$/.test(t)) { negative = true; t = t.slice(1, -1); }
  if (t.startsWith("-")) { negative = true; t = t.slice(1); }
  const amount = parseAmount(t);
  return amount == null ? null : { amount, negative };
}

/**
 * Code first, then name. A name two records share is not guessed (2026-12-13):
 * the caller gets the matches back as choices and the row waits for a person.
 */
function finder<T extends Named>(list: T[]) {
  const byCode = new Map<string, T>(); const byName = new Map<string, T[]>();
  for (const x of list) {
    byCode.set(key(x.code), x);
    const k = key(x.name); byName.set(k, [...(byName.get(k) ?? []), x]);
  }
  return (s: string): { hit?: T; choices?: T[] } => {
    const c = byCode.get(key(s)); if (c) return { hit: c };
    const n = byName.get(key(s)) ?? [];
    return n.length === 1 ? { hit: n[0] } : n.length ? { choices: n } : {};
  };
}

/**
 * A product by its item code, then its barcode, and by name only on a row that
 * has nothing else (owner, 2026-12-23: the code decides, not the name). One
 * product's code can be another's barcode, where two branches numbered their
 * own lists: the row's name settles that, and only that.
 */
function itemFinder<T extends Named>(list: T[]) {
  const byName = finder(list);
  const byCode = new Map(list.map((x) => [key(x.code), x])), byBar = new Map(list.flatMap((x) => [x.barcode, ...(x.barcodes ?? [])].filter(Boolean).map((b) => [key(b!), x] as const)));
  const same = (a: string, b: string) => key(a).replace(/\s/g, "") === key(b).replace(/\s/g, "");
  return (s: string, name = ""): { hit?: T; choices?: T[] } => {
    const both = [...new Set([byCode.get(key(s)), byBar.get(key(s))].filter((x): x is T => Boolean(x)))];
    if (both.length > 1) { const named = both.filter((x) => same(x.name, name)); return named.length === 1 ? { hit: named[0] } : { choices: both }; }
    if (!both.length) return byName(s);
    // Another branch's list can use a number this product already has: where the row names a different product here, a person decides.
    const other = name && !same(both[0].name, name) ? list.filter((x) => same(x.name, name)) : [];
    return other.length ? { choices: [both[0], ...other] } : { hit: both[0] };
  };
}

/** "Sale Price", "Selling Price", spaces aside; never "Sale Total Amount". */
const SALE = /^(unit)?(sales?|selling|retail)\.?price$|^ရောင်း(စျေး|ဈေး)(နှုန်း)?$/i;
/** A price level of the opening's branch besides the sale price (0306): its column is named after it, "Wholesale" or "Wholesale Price". */
export type SheetLevel = { id: string; name: string };
const bare = (s: string) => String(s ?? "").replace(/[\s\u200b-\u200d._()-]+/g, "").toLowerCase().replace(/(price|(စျေး|ဈေး)(နှုန်း)?)$/, "");
/** What the level's column is called on the screen. */
export const levelHeading = (name: string) => (/(price|စျေး|ဈေး|စျေးနှုန်း|ဈေးနှုန်း)$/i.test(name.trim()) ? name.trim() : `${name.trim()} price`);
/** Each level's column in a heading row, -1 where the sheet has none. */
const levelsIn = (head: string[], levels: SheetLevel[]) => levels.map((l) => head.findIndex((c) => bare(c) !== "" && bare(c) === bare(l.name)));
/** Headings of a shop's own stock sheet, English or Myanmar, spaces and joiners aside. */
const HEAD: [keyof StockHead, RegExp][] = [
  ["code", /^(item|stock|product)?(code|id|no\.?)$|^sku$/], ["barcode", /^barcode(no\.?)?$|^al(ias)?code$|^ean$|^upc$/],
  ["name", /^(item|stock|product)?name$|^description$|^item$|^product$|^အမည်$/], ["qty", /^qty$|^quantity$|^balance$|^onhand$|^အရေအတွက်$/],
  ["cost", /^(unit)?cost(price)?$|^pur(chase)?\.?price$|^ဝယ်(စျေး|ဈေး)(နှုန်း)?$/], ["imei", /^imei\(?1?\)?$/], ["imei2", /^imei\(?2\)?$/],
  ["serial", /^serial(no\.?|number)?$/], ["warehouse", /^warehouse(code)?$/], ["sale", SALE]];
type StockHead = { code?: number; barcode?: number; name?: number; qty?: number; cost?: number; imei?: number; imei2?: number; serial?: number; warehouse?: number; sale?: number };
/** The columns of the stock paste, in the order parseStockPaste reads them. */
export const STOCK_COLUMNS = ["Item code", "Quantity", "Unit cost", "IMEI", "IMEI 2", "Serial number", "Warehouse code", "Item name", "Selling price"];

/**
 * A sheet with an Item code or Barcode heading and a quantity, put in the
 * order the stock paste reads, no guessing. The code is the item code, or the
 * barcode on a row without one. Null when its headings do not say.
 */
export function stockByHeadings(list: string[][], levels: SheetLevel[] = []): { text: string; sources: (string | null)[]; unused: string[] } | null {
  const plain = (s: string) => String(s ?? "").replace(/[\s\u200b-\u200d_-]+/g, "").toLowerCase();
  for (let h = 0; h < Math.min(list.length, 20); h++) {
    const at: StockHead = {}, prices = levelsIn(list[h], levels);
    // "No" alone is a row number, never the item's code.
    list[h].forEach((c, i) => { const f = plain(c) === "no" || plain(c) === "no." || prices.includes(i) ? undefined : HEAD.find(([k, re]) => at[k] === undefined && re.test(plain(c))); if (f) at[f[0]] = i; });
    if ((at.code === undefined && at.barcode === undefined) || at.qty === undefined) continue;
    const get = (r: string[], i?: number) => (i === undefined ? "" : String(r[i] ?? "").replace(/[\t\r\n]+/g, " ").trim());
    const order = [undefined, at.qty, at.cost, at.imei, at.imei2, at.serial, at.warehouse, at.name, at.sale, ...prices.map((i) => (i < 0 ? undefined : i))];
    const said = (i?: number) => (i === undefined ? null : get(list[h], i));
    const text = list.slice(h + 1).filter((r) => r.some((c) => String(c ?? "").trim()))
      .map((r) => order.map((i, k) => (k ? get(r, i) : get(r, at.code) || get(r, at.barcode))).join("\t")).join("\n");
    const used = new Set([...Object.values(at), ...prices]);
    return { text, sources: order.map((i, k) => (k ? said(i) : [said(at.code), said(at.barcode)].filter(Boolean).join(" or "))),
      unused: list[h].filter((c, i) => String(c ?? "").trim() && !used.has(i)).map((c) => String(c).trim()) };
  }
  return null;
}

/** A branch or warehouse: rare enough to refuse a shared name with the codes to use. */
function place(find: ReturnType<typeof finder>, s: string, what: string): { id?: string; error?: string } {
  if (!s) return {};
  const r = find(s);
  if (r.hit) return { id: r.hit.id };
  if (r.choices) return { error: `${what} “${s}” is the name of ${r.choices.length}: use the code (${r.choices.map((x) => x.code).join(", ")})` };
  return { error: `no ${what} “${s}”` };
}

function rows(text: string) {
  return text.split(/\r?\n/).map((r, i) => ({ line: i + 1, c: cells(r) }))
    .filter((r) => r.c.some(Boolean));
}

export type PastedPartner = {
  partnerId: string; reference: string; invoiceDate: string; dueDate: string;
  amount: string; advance: boolean; locationId: string;
  /** The name matched more than one: partnerId stays blank until one of these is chosen. */
  choices?: string[];
};

/**
 * Customer or supplier: code or name | their invoice no. | invoice date |
 * due date | amount | branch code (optional). A negative amount, or one in
 * brackets, is money they paid in advance (for a supplier: we paid them).
 */
export function parsePartnerPaste(text: string, partners: Named[], branches: Named[], defaultBranch: string) {
  const find = finder(partners); const branch = finder(branches);
  const out: PastedPartner[] = []; const errors: PasteError[] = [];
  for (const { line, c } of rows(text)) {
    const [who = "", ref = "", inv = "", due = "", amt = "", br = ""] = c;
    const a = signedAmount(amt);
    if (!a) { if (line === 1) continue; errors.push({ line, text: `amount “${amt}” is not a number` }); continue; }
    const p = find(who);
    if (!p.hit && !p.choices) { errors.push({ line, text: `no customer or supplier “${who}”` }); continue; }
    const invoiceDate = inv ? parseDate(inv) : "";
    if (invoiceDate == null) { errors.push({ line, text: `invoice date “${inv}” is not a date (day/month/year)` }); continue; }
    const dueDate = due ? parseDate(due) : "";
    if (dueDate == null) { errors.push({ line, text: `due date “${due}” is not a date (day/month/year)` }); continue; }
    const b = place(branch, br, "branch");
    if (b.error) { errors.push({ line, text: b.error }); continue; }
    out.push({ partnerId: p.hit?.id ?? "", reference: ref, invoiceDate, dueDate, amount: String(a.amount),
      advance: a.negative, locationId: b.id ?? defaultBranch,
      ...(p.choices ? { choices: p.choices.map((x) => x.id) } : {}) });
  }
  return { rows: out, errors };
}

export type PastedStock = { itemId: string; locationId: string; qty: string; unitCost: string;
  phones?: { serial: string; imei2: string; cost: string }[];
  /** The sheet's selling price, when it has one: the branch's price, never part of the stock value. */
  salePrice?: string;
  /** Its prices at the branch's other levels, by level id (0306). */
  levelPrices?: Record<string, string>;
  /** The name matched more than one item: itemId stays blank until one is chosen. */
  choices?: string[] };

/** A selling price above zero, or nothing: a blank or unreadable one never holds the stock row back. */
const sold = (s?: string) => { const a = parseAmount(s ?? ""); return a && a > 0 ? { salePrice: String(a) } : {}; };
/** The same for the branch's other price levels. */
const soldAt = (levels: SheetLevel[], cell: (i: number) => string | undefined) => {
  const at = levels.flatMap((l, i) => { const a = parseAmount(cell(i) ?? ""); return a && a > 0 ? [[l.id, String(a)]] : []; });
  return at.length ? { levelPrices: Object.fromEntries(at) as Record<string, string> } : {};
};
/** Every IMEI-looking number in a cell: one, or several the old system joined with commas. */
const numbersIn = (s: string) => s.split(/[\s,;/]+/).filter(Boolean);
/** A row holding only IMEIs or serial numbers: the units of the item row above it. */
function imeiOnly(c: string[]): { serial: string; imei2: string }[] | null {
  // Only the IMEI or Serial number columns filled: serial numbers (iPads, watches) are not all digits.
  if (!c[0] && !c[1] && !c[2] && (c[3] || c[5]) && !c.slice(6).some(Boolean)) {
    // Serial numbers can hold a "/" (Xiaomi's 79057/66T303472): split on spaces, commas and semicolons only.
    if (!c[3]) return c[5].split(/[\s,;]+/).filter(Boolean).map((serial) => ({ serial, imei2: "" }));
    const list = numbersIn(c[3]);
    return list.length === 1 && c[4] ? [{ serial: list[0], imei2: c[4] }] : list.map((serial) => ({ serial, imei2: "" }));
  }
  const all = c.flatMap(numbersIn);
  if (!all.length || !all.every((x) => /^\d{14,17}$/.test(x))) return null;
  // One in the IMEI column and one in IMEI 2: the same phone's two numbers.
  if (all.length === 2 && /^\d+$/.test(c[3] ?? "") && /^\d+$/.test(c[4] ?? "")) return [{ serial: c[3], imei2: c[4] }];
  return all.map((serial) => ({ serial, imei2: "" }));
}

/**
 * Stock: item code (or barcode) | quantity | unit cost | IMEI | IMEI 2 | serial number |
 * warehouse code (optional) | item name (optional, only to settle a code two products share) | selling price (optional) | one price for each of `levels` (optional). The serial number is the unit's when it has no
 * IMEI (Wi-Fi tablets, watches, Macs; owner 2026-12-19). A phone is one row per handset with its IMEI (quantity 1 or
 * blank), or one item row with its quantity and the IMEIs on the rows under
 * it (2026-12-16, the old system's layout; several to a cell is fine). The
 * quantity must match the IMEIs counted. Rows of the same phone and warehouse
 * become one line. Codes and IMEIs with no quantity or cost anywhere are an
 * IMEI list whose headings were not copied: read as one, never as new stock.
 */
export function parseStockPaste(text: string, items: (Named & { tracks_serial?: boolean })[], locations: Named[], defaultLoc: string,
  variants?: { attributes: SplitAttribute[]; options: SplitOption[] }, levels: SheetLevel[] = []) {
  // Code, then name; then the name's shape, so "iphone 17 promax blue 128 gb"
  // finds "iPhone 17 Pro Max 128 GB / Blue" (2026-12-16, lib/variant-names.ts).
  const exact = itemFinder(items); const loc = finder(locations);
  const shaped = variants ? shapeFinder(items, variants.attributes, variants.options) : null;
  const find = (s: string, name = "") => { const r = exact(s, name); return r.hit || r.choices || !shaped ? r : shaped(s); };
  const imeiList = imeiListColumns(rows(text));
  if (imeiList) return { rows: [] as PastedStock[], ...parseImeiList(rows(text), imeiList, find) };
  const report = reportColumns(rows(text), levels);
  if (report) return parseStockReport(rows(text), report, find, defaultLoc, levels);
  if (codesNotFirst(rows(text), items)) return { rows: [] as PastedStock[], errors: rows(text).map(({ line }, _, all) => ({ line, text: noHeadingRow(all.map((r) => r.c)) ? NEED_HEADINGS : OTHER_ORDER })) };
  const bare = bareImeiList(rows(text));
  if (bare) return { rows: [] as PastedStock[], ...parseImeiList(bare, { code: 0, imei: 3, imei2: 4, sn: 5, desc: 7 }, find, true) };
  const out: PastedStock[] = []; const errors: PasteError[] = [];
  const phones = new Map<string, PastedStock>();
  // Each item row with the IMEI-only rows under it.
  const groups: { line: number; c: string[]; under: { line: number; list: { serial: string; imei2: string }[] }[] }[] = [];
  for (const { line, c } of rows(text)) {
    const f0 = find(c[0] ?? "", c[7]);
    const listed = !f0.hit && !f0.choices ? imeiOnly(c) : null;
    if (listed) {
      const g = groups[groups.length - 1];
      if (g) g.under.push({ line, list: listed });
      else errors.push({ line, text: "IMEIs with no item row above them" });
      continue;
    }
    groups.push({ line, c, under: [] });
  }
  for (const { line, c, under } of groups) {
    const fail = (text: string) => { errors.push({ line, text }); for (const u of under) errors.push({ line: u.line, text: "an IMEI of the item row above" }); };
    const [code = "", qty = "", cost = "", imeiCol = "", imei2 = "", sn = "", wh = "", named = "", sale = ""] = c;
    const prices = { ...sold(sale), ...soldAt(levels, (i) => c[9 + i]) };
    // shortcut: a serial beside an IMEI is not kept (the IMEI names the phone); add device serials when wanted.
    const imei = imeiCol || sn.replace(/\s/g, "");
    const r = find(code, named); const it = r.hit;
    const unitCost = cost ? parseAmount(cost) : 0;
    if (!it && !r.choices) { if (line === 1 && !under.length && !parseAmount(qty)) continue; fail(code ? `“${code}”${named ? ` (${named})` : ""} is not in Products yet, as an item code or a barcode: add it there first, then paste again` : "no item code or name on this row"); continue; }
    if (unitCost == null) { fail(`cost “${cost}” is not a number`); continue; }
    const w = place(loc, wh, "warehouse");
    if (w.error) { fail(w.error); continue; }
    const locationId = w.id ?? defaultLoc;
    const choice = r.choices ? { choices: r.choices.map((x) => x.id) } : {};
    const list = [...(imei ? [{ serial: imei, imei2 }] : []), ...under.flatMap((u) => u.list)];
    // Not yet chosen: IMEIs on or under the row say it is a phone.
    if (it ? it.tracks_serial : list.length) {
      if (!list.length) {
        // A quantity with no IMEIs yet: that many empty places, filled by scanning or an IMEI list before posting (owner 2026-12-19).
        const q = parseAmount(qty);
        if (!q) { fail(`${it!.code} is tracked by IMEI: give its quantity, or list its IMEIs under it`); continue; }
        out.push({ itemId: it!.id, locationId, qty: String(q), unitCost: String(unitCost),
          phones: Array.from({ length: Math.min(5000, Math.floor(q)) }, () => ({ serial: "", imei2: "", cost: "" })), ...prices });
        continue;
      }
      const said = qty ? parseAmount(qty) : null;
      if (said != null && said !== list.length) { fail(`${code}: quantity ${said} but ${list.length} IMEI${list.length === 1 ? "" : "s"}`); continue; }
      const k = `${it?.id ?? `?${key(code)}`}|${locationId}`;
      const row = phones.get(k) ?? { itemId: it?.id ?? "", locationId, qty: "0", unitCost: String(unitCost), phones: [], ...choice, ...prices };
      if (!phones.has(k)) { phones.set(k, row); out.push(row); }
      // The row's cost is the first phone's; a phone that differs keeps its own.
      for (const p of list) row.phones!.push({ ...p, cost: String(unitCost) === row.unitCost ? "" : String(unitCost) });
      row.qty = String(Number(row.qty) + list.length);
      continue;
    }
    if (under.length) { fail(`${it!.code} is not tracked by IMEI, but IMEIs are listed under it`); continue; }
    const q = parseAmount(qty);
    if (!q) { fail(`quantity “${qty}” is not a number`); continue; }
    out.push({ itemId: it?.id ?? "", locationId, qty: String(q), unitCost: String(unitCost), ...choice, ...prices });
  }
  return { ...addTogether(out), errors: errors.sort((x, y) => x.line - y.line) };
}

/**
 * One sheet often lists a product on several rows, one a handset or a carton
 * (owner 2026-12-23): their quantities are added. A different cost keeps its
 * own row, so the value is exact; phones stay one row in the sheet's order,
 * each at its own cost, for the IMEI list that follows.
 */
function addTogether(list: PastedStock[]): { rows: PastedStock[]; joined: number } {
  const first = new Map<string, PastedStock>();
  const rows = list.filter((r) => {
    if (!r.itemId) return true;   // still to be chosen by a person
    const k = [r.itemId, r.locationId, r.phones ? "phones" : Number(r.unitCost)].join("|"), to = first.get(k);
    if (!to) { first.set(k, r); return true; }
    to.salePrice ??= r.salePrice;
    if (r.levelPrices) to.levelPrices = { ...r.levelPrices, ...to.levelPrices };
    to.qty = String(Number((Number(to.qty) + Number(r.qty)).toFixed(4)));
    if (r.phones) to.phones!.push(...r.phones.map((p) => { const cost = p.cost || r.unitCost; return { ...p, cost: Number(cost) === Number(to.unitCost) ? "" : cost }; }));
    return false;
  });
  return { rows, joined: list.length - rows.length };
}

type Waiting = { itemId: string; locationId: string; unitCost: string; qty?: string; choices?: string[]; phones?: { serial: string }[] };

/**
 * Pasted stock against the list already on the screen, so a sheet pasted twice
 * adds nothing twice. One product at two costs is two lines, and a sheet pasted
 * in parts can end between them (owner 2026-12-24): a line is skipped only when
 * the product is there at the same cost, or with no cost yet. A phone has one
 * line whatever its costs. `atOther`: added beside a line at another cost.
 * A row still waiting for a person's choice is there already when the same row
 * waits on the list (three pastes made nine of three, 2026-12-24).
 */
export function newStockRows<T extends { itemId: string; locationId: string; unitCost: string }>(
  current: Waiting[], pasted: (T & Waiting)[], isPhone: (itemId: string) => boolean) {
  const costs = new Map<string, Set<number>>();
  const place = (x: { itemId: string; locationId: string }) => `${x.itemId}|${x.locationId}`;
  const cost = (x: { unitCost: string }) => parseAmount(x.unitCost) ?? 0;
  for (const x of current) if (x.itemId) costs.set(place(x), (costs.get(place(x)) ?? new Set()).add(cost(x)));
  const waits = (x: Waiting) => JSON.stringify([x.choices, x.locationId, Number(x.qty), cost(x), x.phones?.map((p) => p.serial)]);
  const waiting = new Set(current.filter((x) => x.choices).map(waits));
  const add: T[] = [], skipped: T[] = [], atOther: T[] = [];
  for (const x of pasted) {
    if (x.choices && waiting.has(waits(x))) { skipped.push(x); continue; }
    const here = x.itemId ? costs.get(place(x)) : undefined;
    if (!here) add.push(x);
    else if (isPhone(x.itemId) || here.has(0) || here.has(cost(x))) skipped.push(x);
    else { add.push(x); atOther.push(x); }
  }
  return { add, skipped, atOther };
}

type Place = { serial: string; imei2: string; cost: string };
/**
 * The empty places a phone's line has lost: the sheet says 6 and the line holds
 * fewer (Nantaw's tablets stood at 0, and pasting the sheet again skipped them,
 * 2026-12-25). Each comes back at the cost the sheet gives it.
 */
export function placesToPutBack(have: Place[], unitCost: string, sheet: { unitCost: string; phones?: Place[] }): Place[] {
  const line = parseAmount(unitCost) ?? 0;
  const left = (sheet.phones ?? []).map((p) => parseAmount(p.cost || sheet.unitCost) ?? 0);
  const short = left.length - have.length;
  for (const p of have) { const i = left.indexOf(p.cost.trim() ? parseAmount(p.cost) ?? 0 : line); if (i >= 0) left.splice(i, 1); }
  return short > 0 ? left.slice(0, short).map((c) => ({ serial: "", imei2: "", cost: c === line ? "" : String(c) })) : [];
}

/**
 * A stock sheet read by its own headings (the Stock Status report, the IMEI
 * list): Match columns and Upload hand it over as it is, since forcing it into
 * the five plain columns would lose what it means (an IMEI list would add stock).
 */
export function stockSheetAsIs(text: string): "imeis" | "stock" | null {
  const list = rows(text);
  return imeiListColumns(list) ? "imeis" : reportColumns(list) ? "stock" : null;
}

/**
 * The stock list and the IMEI list among a workbook's tabs. Several stock tabs
 * (Nantaw: Original, Check, and Service Class, a part of it): the fullest, or
 * one about as full that has selling prices.
 */
export function openingTabs<T extends { text: string }>(tabs: T[]): { stock?: T; imeis?: T } {
  const read = tabs.map((tab) => { const list = rows(tab.text); return { tab, n: list.length, imeis: !!imeiListColumns(list), stock: reportColumns(list) }; });
  const stock = read.filter((x) => !x.imeis && x.stock).sort((a, b) => b.n - a.n);
  const full = stock.filter((x) => x.n >= stock[0].n * 0.9);
  return { stock: (full.find((x) => x.stock!.sale >= 0) ?? full[0])?.tab, imeis: read.find((x) => x.imeis)?.tab };
}

/** One handset of a pasted IMEI list, for a phone already on the stock step. */
export type PastedImei = { line: number; itemId: string; code: string; serial: string; imei2: string;
  /** A serial number: from its own column, or typed in the IMEI one (an IMEI has no letters; Nantaw's tablets, 2026-12-25). */
  bySerial?: boolean;
  /** The row's code and name are different products (itemId is the code's), or a name alone fits several (itemId blank). */
  choices?: string[] };

/**
 * The product an IMEI goes to: the stock list was read first, so the one of its
 * choices already there, and the code's when several are (owner 2026-12-23: the
 * code decides). Blank when only a shared name is known.
 */
export function imeiProduct(p: PastedImei, here: Set<string>): string {
  const on = p.choices?.filter((id) => here.has(id)) ?? [];
  return on.length === 1 ? on[0] : p.itemId;
}

export const NEED_HEADINGS = "The heading row is missing, so the columns cannot be told apart. Copy or upload the sheet again with its heading row (No, Code, Description, …), or put the columns in the order shown and press Add these rows";
const OTHER_ORDER = "The columns are in another order: press Match columns";

/** The sheet starts with figures: its headings were not copied. A guess would take the row number for the quantity (2026-12-24). */
export function noHeadingRow(list: string[][]): boolean {
  return list.length > 0 && list.slice(0, 3).every((r) => r.some((c) => /^[.,/\s-]*\d[\d.,/\s-]*$/.test(asciiDigits(String(c ?? "")))));
}

/** Rows in the sheet's own columns with no heading row: most hold a product's code, and not in the first column. */
function codesNotFirst(list: { c: string[] }[], items: Named[]) {
  const codes = new Set(items.flatMap((x) => [x.code, x.barcode, ...(x.barcodes ?? [])]).filter(Boolean).map((x) => key(x!)));
  const at: number[] = [];
  for (const { c } of list) c.forEach((x, i) => { if (x && codes.has(key(x))) at[i] = (at[i] ?? 0) + 1; });
  return at.some((k, i) => i > 0 && k * 2 > list.length && k > (at[0] ?? 0));
}

/** Codes with IMEIs or serial numbers and nothing else, in our columns: no quantity, cost or warehouse on any row. */
function bareImeiList(all: { line: number; c: string[] }[]) {
  // A heading row in front is no handset.
  const list = all.filter((r, i) => i || !/[^\d.,\s]/.test(`${r.c[1] ?? ""}${r.c[2] ?? ""}`));
  return list.some(({ c }) => c[3] || c[5]) && list.every(({ c }) => c[0] && !c[1] && !c[2] && !c[6] && !imeiOnly(c)) ? list : null;
}

/**
 * A handset list (Artharwaddy, 2026-12-19): Code … IMEI (1) … IMEI (2), one row a
 * phone, known by its headings. No quantity or cost column: those make it the
 * ordinary stock paste, whose IMEI column adds stock.
 */
function imeiListColumns(list: { c: string[] }[]) {
  for (const { c } of list.slice(0, 40)) {
    const at = (re: RegExp) => c.findIndex((x) => re.test(x));
    const code = at(/^code$/i), imei = at(/^imei\s*\(?1?\)?$/i), imei2 = at(/^imei\s*\(?2\)?$/i);
    if (code < 0 || imei < 0 || c.some((x) => /^(qty|quantity|balance|cost|unit cost|pur\.?\s*price)$/i.test(x))) continue;
    return { code, imei, imei2, desc: at(/^description$/i), sn: at(/^serial\s*(no\.?|number|#)?$/i) };
  }
  return null;
}

/** The handsets of an IMEI list; they fill the empty IMEI places of phones already pasted, never add stock. */
function parseImeiList(list: { line: number; c: string[] }[], at: NonNullable<ReturnType<typeof imeiListColumns>>,
  find: (s: string, name?: string) => { hit?: Named & { tracks_serial?: boolean }; choices?: (Named & { tracks_serial?: boolean })[] }, started = false) {
  const imeis: PastedImei[] = []; const errors: PasteError[] = [];
  for (const { line, c } of list) {
    const code = c[at.code] ?? "";
    if (/^code$/i.test(code)) { started = true; continue; }
    if (!started || !code) continue;
    // No IMEI: the Serial Number column (iPads, watches). shortcut: a serial beside an IMEI is not kept, add it when wanted.
    const serial = ((c[at.imei] ?? "") || (at.sn >= 0 ? c[at.sn] ?? "" : "")).replace(/\s/g, "");
    const imei2 = at.imei2 >= 0 ? (c[at.imei2] ?? "").replace(/\s/g, "") : "";
    if (!serial) { errors.push({ line, text: `${code}: no IMEI or serial number on this row yet` }); continue; }
    const r = find(code, at.desc >= 0 ? c[at.desc] : "");
    const all = r.hit ? [r.hit] : r.choices ?? [], phones = all.filter((x) => x.tracks_serial);
    if (!all.length) { errors.push({ line, text: `“${code}” is not in Products yet` }); continue; }
    if (!phones.length) { errors.push({ line, text: `${all[0].code} is not tracked by IMEI` }); continue; }
    const own = r.hit ?? phones.find((x) => key(x.code) === key(code)) ?? phones.find((x) => [x.barcode, ...(x.barcodes ?? [])].some((b) => b && key(b) === key(code)));
    imeis.push({ line, itemId: own?.id ?? "", code: own?.code ?? code, serial, imei2, ...(c[at.imei]?.trim() && !/[a-z]/i.test(serial) ? {} : { bySerial: true }),
      ...(phones.length > 1 ? { choices: phones.map((x) => x.id) } : {}) });
  }
  return { imeis, errors };
}

/** The old system's Stock Status report, known by its heading row: Code … Balance … Pur. Price. */
function reportColumns(list: { c: string[] }[], levels: SheetLevel[] = []) {
  for (const { c } of list.slice(0, 40)) {
    const at = (re: RegExp) => c.findIndex((x) => re.test(x));
    // "Balance" is the report's own word; a plain Code | Qty | Cost sheet keeps the fixed columns (and its IMEI rows).
    const code = at(/^code$/i), qty = at(/^balance$/i);
    const prices = levelsIn(c, levels);
    if (code >= 0 && qty >= 0 && code !== qty) return { code, qty, cost: at(/^(pur\.?\s*price|purchase price|unit cost|cost)$/i), desc: at(/^description$/i),
      sale: c.findIndex((x, i) => !prices.includes(i) && SALE.test(x.replace(/\s+/g, ""))), prices };
  }
  return null;
}

/**
 * The report pasted as it is (owner 2026-12-17: thousands of products): read
 * by its headings, the Class / Category lines, repeated heading rows and Total
 * lines passed over. Balance is the quantity, Pur. Price the unit cost. A
 * phone comes with one empty IMEI place per handset, to scan before posting.
 */
function parseStockReport(list: { line: number; c: string[] }[], at: NonNullable<ReturnType<typeof reportColumns>>,
  find: (s: string, name?: string) => { hit?: Named & { tracks_serial?: boolean }; choices?: Named[] }, defaultLoc: string, levels: SheetLevel[]) {
  const out: PastedStock[] = []; const errors: PasteError[] = [];
  let started = false;
  for (const { line, c } of list) {
    const code = c[at.code] ?? "";
    if (/^code$/i.test(code)) { started = true; continue; }
    if (!started || !code || /^(class|category)\s*:/i.test(code) || /total$/i.test(code)) continue;
    const zero = (t = "") => /^-?[0.,\s]*$/.test(t.trim());
    if (zero(c[at.qty])) continue;   // nothing on hand
    const q = signedAmount(c[at.qty]);
    if (!q) { errors.push({ line, text: `${code}: balance “${c[at.qty] ?? ""}” is not a number` }); continue; }
    if (q.negative) { errors.push({ line, text: `${code}: balance is below zero; count it and enter what is there` }); continue; }
    const r = find(code, at.desc >= 0 ? c[at.desc] : "");
    if (!r.hit && !r.choices) { errors.push({ line, text: `“${code}” is not in Products yet, as an item code or a barcode: import products first, then paste again` }); continue; }
    const costText = at.cost >= 0 ? c[at.cost] ?? "" : "";
    const cost = zero(costText) ? 0 : parseAmount(costText);
    if (cost == null) { errors.push({ line, text: `${code}: cost “${costText}” is not a number` }); continue; }
    const phones = r.hit?.tracks_serial
      ? Array.from({ length: Math.min(5000, Math.floor(q.amount)) }, () => ({ serial: "", imei2: "", cost: "" })) : undefined;
    out.push({ itemId: r.hit?.id ?? "", locationId: defaultLoc, qty: String(q.amount), unitCost: String(cost),
      ...(phones ? { phones } : {}), ...(at.sale >= 0 ? sold(c[at.sale]) : {}), ...soldAt(levels, (i) => c[at.prices[i]]), ...(r.choices ? { choices: r.choices.map((x) => x.id) } : {}) });
  }
  return { ...addTogether(out), errors };
}

export type PastedAccount = { accountId: string; debit: string; credit: string; locationId: string };

/** Other balances: account code | debit | credit | branch code (optional). elsewhere: code → why it opens in another step. */
export function parseAccountPaste(text: string, accounts: Named[], branches: Named[], defaultBranch: string, elsewhere?: Map<string, string>) {
  const byCode = new Map(accounts.map((a) => [key(a.code), a]));
  const branch = finder(branches);
  const out: PastedAccount[] = []; const errors: PasteError[] = [];
  for (const { line, c } of rows(text)) {
    const [code = "", dr = "", cr = "", br = ""] = c;
    const a = byCode.get(key(code));
    if (!a) {
      if (line === 1) continue;
      const why = elsewhere?.get(key(code));
      errors.push({ line, text: why ? `${code}: ${why}` : `no account “${code}” you can open here` }); continue;
    }
    const d = dr ? parseAmount(dr) : 0; const k = cr ? parseAmount(cr) : 0;
    if (d == null || k == null || (!d && !k) || (d && k)) { errors.push({ line, text: "give a debit or a credit, not both" }); continue; }
    const b = place(branch, br, "branch");
    if (b.error) { errors.push({ line, text: b.error }); continue; }
    out.push({ accountId: a.id, debit: d ? String(d) : "", credit: k ? String(k) : "", locationId: b.id ?? defaultBranch });
  }
  return { rows: out, errors };
}

export type PastedHundi = { partnerId: string; amount: string; owe: boolean; locationId: string; choices?: string[] };

/**
 * Hundi agents (0282): agent code or name | amount | branch code (optional).
 * A positive amount the agent holds for the shop; negative, or in brackets,
 * the shop owes the agent.
 */
export function parseHundiPaste(text: string, agents: Named[], branches: Named[], defaultBranch: string, what = "hundi agent") {
  const find = finder(agents); const branch = finder(branches);
  const out: PastedHundi[] = []; const errors: PasteError[] = [];
  for (const { line, c } of rows(text)) {
    const [who = "", amt = "", br = ""] = c;
    const a = signedAmount(amt);
    if (!a) { if (line === 1) continue; errors.push({ line, text: `amount “${amt}” is not a number` }); continue; }
    const p = find(who);
    if (!p.hit && !p.choices) { errors.push({ line, text: `no ${what} “${who}”` }); continue; }
    const b = place(branch, br, "branch");
    if (b.error) { errors.push({ line, text: b.error }); continue; }
    out.push({ partnerId: p.hit?.id ?? "", amount: String(a.amount), owe: a.negative, locationId: b.id ?? defaultBranch,
      ...(p.choices ? { choices: p.choices.map((x) => x.id) } : {}) });
  }
  return { rows: out, errors };
}
