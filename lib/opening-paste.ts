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

/** Headings of a shop's own stock sheet, English or Myanmar, spaces and joiners aside. */
const HEAD: [keyof StockHead, RegExp][] = [
  ["code", /^(item|stock|product)?(code|id|no\.?)$|^sku$/], ["barcode", /^barcode(no\.?)?$|^al(ias)?code$|^ean$|^upc$/],
  ["name", /^(item|stock|product)?name$|^description$|^item$|^product$|^အမည်$/], ["qty", /^qty$|^quantity$|^balance$|^onhand$|^အရေအတွက်$/],
  ["cost", /^(unit)?cost(price)?$|^pur(chase)?\.?price$|^ဝယ်(စျေး|ဈေး)(နှုန်း)?$/], ["imei", /^imei\(?1?\)?$/], ["imei2", /^imei\(?2\)?$/],
  ["serial", /^serial(no\.?|number)?$/], ["warehouse", /^warehouse(code)?$/]];
type StockHead = { code?: number; barcode?: number; name?: number; qty?: number; cost?: number; imei?: number; imei2?: number; serial?: number; warehouse?: number };
/** The columns of the stock paste, in the order parseStockPaste reads them. */
export const STOCK_COLUMNS = ["Item code", "Quantity", "Unit cost", "IMEI", "IMEI 2", "Serial number", "Warehouse code", "Item name"];

/**
 * A sheet with an Item code or Barcode heading and a quantity, put in the
 * order the stock paste reads, no guessing. The code is the item code, or the
 * barcode on a row without one. Null when its headings do not say.
 */
export function stockByHeadings(list: string[][]): { text: string; sources: (string | null)[]; unused: string[] } | null {
  const plain = (s: string) => String(s ?? "").replace(/[\s\u200b-\u200d_-]+/g, "").toLowerCase();
  for (let h = 0; h < Math.min(list.length, 20); h++) {
    const at: StockHead = {};
    // "No" alone is a row number, never the item's code.
    list[h].forEach((c, i) => { const f = plain(c) === "no" || plain(c) === "no." ? undefined : HEAD.find(([k, re]) => at[k] === undefined && re.test(plain(c))); if (f) at[f[0]] = i; });
    if ((at.code === undefined && at.barcode === undefined) || at.qty === undefined) continue;
    const get = (r: string[], i?: number) => (i === undefined ? "" : String(r[i] ?? "").replace(/[\t\r\n]+/g, " ").trim());
    const order = [undefined, at.qty, at.cost, at.imei, at.imei2, at.serial, at.warehouse, at.name];
    const said = (i?: number) => (i === undefined ? null : get(list[h], i));
    const text = list.slice(h + 1).filter((r) => r.some((c) => String(c ?? "").trim()))
      .map((r) => order.map((i, k) => (k ? get(r, i) : get(r, at.code) || get(r, at.barcode))).join("\t")).join("\n");
    const used = new Set(Object.values(at));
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
  /** The name matched more than one item: itemId stays blank until one is chosen. */
  choices?: string[] };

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
 * warehouse code (optional) | item name (optional, only to settle a code two products share). The serial number is the unit's when it has no
 * IMEI (Wi-Fi tablets, watches, Macs; owner 2026-12-19). A phone is one row per handset with its IMEI (quantity 1 or
 * blank), or one item row with its quantity and the IMEIs on the rows under
 * it (2026-12-16, the old system's layout; several to a cell is fine). The
 * quantity must match the IMEIs counted. Rows of the same phone and warehouse
 * become one line.
 */
export function parseStockPaste(text: string, items: (Named & { tracks_serial?: boolean })[], locations: Named[], defaultLoc: string,
  variants?: { attributes: SplitAttribute[]; options: SplitOption[] }) {
  // Code, then name; then the name's shape, so "iphone 17 promax blue 128 gb"
  // finds "iPhone 17 Pro Max 128 GB / Blue" (2026-12-16, lib/variant-names.ts).
  const exact = itemFinder(items); const loc = finder(locations);
  const shaped = variants ? shapeFinder(items, variants.attributes, variants.options) : null;
  const find = (s: string, name = "") => { const r = exact(s, name); return r.hit || r.choices || !shaped ? r : shaped(s); };
  const imeiList = imeiListColumns(rows(text));
  if (imeiList) return { rows: [] as PastedStock[], ...parseImeiList(rows(text), imeiList, find) };
  const report = reportColumns(rows(text));
  if (report) return parseStockReport(rows(text), report, find, defaultLoc);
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
    const [code = "", qty = "", cost = "", imeiCol = "", imei2 = "", sn = "", wh = "", named = ""] = c;
    // shortcut: a serial beside an IMEI is not kept (the IMEI names the phone); add device serials when wanted.
    const imei = imeiCol || sn.replace(/\s/g, "");
    const r = find(code, named); const it = r.hit;
    const unitCost = cost ? parseAmount(cost) : 0;
    if (!it && !r.choices) { if (line === 1 && !under.length) continue; fail(code ? `“${code}”${named ? ` (${named})` : ""} is not in Products yet, as an item code or a barcode: add it there first, then paste again` : "no item code or name on this row"); continue; }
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
          phones: Array.from({ length: Math.min(5000, Math.floor(q)) }, () => ({ serial: "", imei2: "", cost: "" })) });
        continue;
      }
      const said = qty ? parseAmount(qty) : null;
      if (said != null && said !== list.length) { fail(`${code}: quantity ${said} but ${list.length} IMEI${list.length === 1 ? "" : "s"}`); continue; }
      const k = `${it?.id ?? `?${key(code)}`}|${locationId}`;
      const row = phones.get(k) ?? { itemId: it?.id ?? "", locationId, qty: "0", unitCost: String(unitCost), phones: [], ...choice };
      if (!phones.has(k)) { phones.set(k, row); out.push(row); }
      // The row's cost is the first phone's; a phone that differs keeps its own.
      for (const p of list) row.phones!.push({ ...p, cost: String(unitCost) === row.unitCost ? "" : String(unitCost) });
      row.qty = String(Number(row.qty) + list.length);
      continue;
    }
    if (under.length) { fail(`${it!.code} is not tracked by IMEI, but IMEIs are listed under it`); continue; }
    const q = parseAmount(qty);
    if (!q) { fail(`quantity “${qty}” is not a number`); continue; }
    out.push({ itemId: it?.id ?? "", locationId, qty: String(q), unitCost: String(unitCost), ...choice });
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
    to.qty = String(Number((Number(to.qty) + Number(r.qty)).toFixed(4)));
    if (r.phones) to.phones!.push(...r.phones.map((p) => { const cost = p.cost || r.unitCost; return { ...p, cost: Number(cost) === Number(to.unitCost) ? "" : cost }; }));
    return false;
  });
  return { rows, joined: list.length - rows.length };
}

/**
 * Pasted stock against the list already on the screen, so a sheet pasted twice
 * adds nothing twice. One product at two costs is two lines, and a sheet pasted
 * in parts can end between them (owner 2026-12-24): a line is skipped only when
 * the product is there at the same cost, or with no cost yet. A phone has one
 * line whatever its costs. `atOther`: added beside a line at another cost.
 */
export function newStockRows<T extends { itemId: string; locationId: string; unitCost: string }>(
  current: { itemId: string; locationId: string; unitCost: string }[], pasted: T[], isPhone: (itemId: string) => boolean) {
  const costs = new Map<string, Set<number>>();
  const place = (x: { itemId: string; locationId: string }) => `${x.itemId}|${x.locationId}`;
  const cost = (x: { unitCost: string }) => parseAmount(x.unitCost) ?? 0;
  for (const x of current) if (x.itemId) costs.set(place(x), (costs.get(place(x)) ?? new Set()).add(cost(x)));
  const add: T[] = [], skipped: T[] = [], atOther: T[] = [];
  for (const x of pasted) {
    const here = x.itemId ? costs.get(place(x)) : undefined;
    if (!here) add.push(x);
    else if (isPhone(x.itemId) || here.has(0) || here.has(cost(x))) skipped.push(x);
    else { add.push(x); atOther.push(x); }
  }
  return { add, skipped, atOther };
}

/**
 * A stock sheet read by its own headings (the Stock Status report, the IMEI
 * list): Match columns and Upload hand it over as it is, since forcing it into
 * the five plain columns would lose what it means (an IMEI list would add stock).
 */
export function stockSheetAsIs(text: string): boolean {
  const list = rows(text);
  return !!(imeiListColumns(list) || reportColumns(list));
}

/** One handset of a pasted IMEI list, for a phone already on the stock step. */
export type PastedImei = { line: number; itemId: string; code: string; serial: string; imei2: string;
  /** Taken from the Serial Number column: the row has no IMEI. */
  bySerial?: boolean };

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
  find: (s: string, name?: string) => { hit?: Named & { tracks_serial?: boolean }; choices?: Named[] }) {
  const imeis: PastedImei[] = []; const errors: PasteError[] = [];
  let started = false;
  for (const { line, c } of list) {
    const code = c[at.code] ?? "";
    if (/^code$/i.test(code)) { started = true; continue; }
    if (!started || !code) continue;
    // No IMEI: the Serial Number column (iPads, watches). shortcut: a serial beside an IMEI is not kept, add it when wanted.
    const serial = ((c[at.imei] ?? "") || (at.sn >= 0 ? c[at.sn] ?? "" : "")).replace(/\s/g, "");
    const imei2 = at.imei2 >= 0 ? (c[at.imei2] ?? "").replace(/\s/g, "") : "";
    if (!serial) { errors.push({ line, text: `${code}: no IMEI or serial number on this row yet` }); continue; }
    const r = find(code, at.desc >= 0 ? c[at.desc] : "");
    if (!r.hit) { errors.push({ line, text: r.choices ? `“${code}” is the name of ${r.choices.length} items: use the code` : `“${code}” is not in Products yet` }); continue; }
    if (!r.hit.tracks_serial) { errors.push({ line, text: `${r.hit.code} is not tracked by IMEI` }); continue; }
    imeis.push({ line, itemId: r.hit.id, code: r.hit.code, serial, imei2, ...(c[at.imei]?.trim() ? {} : { bySerial: true }) });
  }
  return { imeis, errors };
}

/** The old system's Stock Status report, known by its heading row: Code … Balance … Pur. Price. */
function reportColumns(list: { c: string[] }[]) {
  for (const { c } of list.slice(0, 40)) {
    const at = (re: RegExp) => c.findIndex((x) => re.test(x));
    // "Balance" is the report's own word; a plain Code | Qty | Cost sheet keeps the fixed columns (and its IMEI rows).
    const code = at(/^code$/i), qty = at(/^balance$/i);
    if (code >= 0 && qty >= 0 && code !== qty) return { code, qty, cost: at(/^(pur\.?\s*price|purchase price|unit cost|cost)$/i), desc: at(/^description$/i) };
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
  find: (s: string, name?: string) => { hit?: Named & { tracks_serial?: boolean }; choices?: Named[] }, defaultLoc: string) {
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
      ...(phones ? { phones } : {}), ...(r.choices ? { choices: r.choices.map((x) => x.id) } : {}) });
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
