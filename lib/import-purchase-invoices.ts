/**
 * Reading the old system's purchase-invoice report.
 *
 * The report is printed, not tabulated: each invoice is a block of
 * "Label : value" header rows, a line table with the IMEIs on the row under
 * each line, and a totals block (printed twice). Cells shift between
 * blocks because the report merges them, so values are read by label and by
 * order — the first three numbers after a description are qty, price and
 * amount — never by column position.
 *
 *   Docid : s126010003   InvoiceNo :   Date : 02/01/2026
 *   Supplier : China     Payment : Credit
 *   Location : Main Store  Remark : 29.12.25 purchase
 *   Code  Description  Qty  Pur.price  Amount  Type  Remark
 *   IPZ003  IPhone 17 (256GB) ZA/A - Black  4.00  3,772,989.00  15,091,956.00  1142310  Count :4
 *   354630185148539, 354630185378847, …
 *   Invoice Total 11.00 50,387,932.00 …
 *
 * Pure: text in, a verdict out. The review and the posting both run it, so
 * what was approved is what is written.
 */

export type SourceLine = {
  code: string; description: string; qty: number; unitPrice: number; amount: number;
  remark: string | null; count: number | null; serials: string[];
  /**
   * The "Type" column of the old sales report, when it holds a number: the
   * discount per unit typed with the pencil (2026-12-02). Used only when the
   * lines' qty × it adds up to the invoice's Item Discount.
   */
  discountEach?: number | null;
};

export type SourceInvoice = {
  /** Row in the sheet the invoice's Docid sits on, for messages. */
  row: number;
  oldRef: string; supplierInvoiceNo: string | null; rawDate: string;
  /** The other party: the supplier on a purchase report, the customer on a sales one. */
  supplier: string; payment: string | null; location: string; remark: string | null;
  /** Sales reports: who sold it, as the old system printed it. */
  salesman: string | null;
  lines: SourceLine[];
  totals: {
    qty: number | null; invoiceTotal: number | null; itemDiscount: number; voucherDiscount: number;
    /** This app's own export (2026-12-13): till offers and the member tier. Always 0 in the old reports. */
    offers: number; memberDiscount: number;
    advancePay: number; paidAmount: number; netTotal: number | null; currency: string; exchangeRate: number;
  };
};

const NUM = /^-?[\d,]+(\.\d+)?$/;
const num = (s: string) => Number(s.replace(/,/g, ""));
const isNum = (s: string) => NUM.test(s.trim());
const key = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

/** Header labels the report prints; pasted, they may come without their colon. */
const KNOWN = /^(docid|invoiceno|date|supplier|customer|membercard|salesmen|payment|location|remark)$/;
const LABEL = /^([A-Za-z_. ]+?)\s*:\s*(.*)$/;
const isLabel = (c: string) => LABEL.test(c) || KNOWN.test(key(c));

/** "Label : value" pairs on a header row; a value may sit in the next cell. */
function labelled(cells: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < cells.length; i++) {
    const m = cells[i].match(LABEL) ?? (KNOWN.test(key(cells[i])) ? [cells[i], cells[i], ""] : null);
    if (!m) continue;
    let v = m[2].trim();
    if (!v && i + 1 < cells.length && cells[i + 1] && !isLabel(cells[i + 1])) v = cells[++i].trim();
    out[key(m[1])] = v;
  }
  return out;
}

/** Cells copied from Excel: tabs between cells; a quoted cell may hold tabs, newlines or "". */
export function parseTsv(text: string): string[][] {
  return rejoin(splitTsv(text));
}

/** The cells as pasted, rows exactly as the line breaks give them (the item import reads these). */
export function splitTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === "\t") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Where a row of the report begins: a header label, the line table's head, a total, a serial list. */
/** The labels of the line table's head. */
const HEAD = /^(code|description|qty|purprice|saleprice|price|amount|type|remark)$/;

const ROW_START = /^(docid|supplier|customer|location|code|description|invoicetotal|itemdiscount|offers|memberdiscount|voucherdiscount|advancepay|paidamount|nettotal|netamount)$/;

/**
 * A paste that arrived as one long line — tabs between the cells, no breaks
 * between the rows, as some viewers copy a report — is cut back into rows
 * where the report's rows begin. A paste with its breaks intact is returned
 * as it came.
 */
function rejoin(rows: string[][]): string[][] {
  const long = rows.filter((r) => r.filter((c) => c.trim()).length > 0);
  if (long.length > 2) return rows;
  const cells = long.flat();
  const starts = cells.filter((c) => ROW_START.test(key(c.split(":")[0]))).length;
  if (starts < 2) return rows;
  const out: string[][] = [];
  let cur: string[] = [];
  let inHead = false;
  const cut = () => { if (cur.some((c) => c.trim())) out.push(cur); cur = []; inHead = false; };
  const serials = (t: string) => /^\d{8,}(\s*,\s*\d{8,})*$/.test(t);
  for (const c of cells) {
    const t = c.trim();
    const label = key(t.split(":")[0]);
    // The line table's head ends where its labels do: the next cell starts the first line.
    if (inHead && t && !HEAD.test(key(t))) cut();
    // A header label, a total, the head and a list of serials each start a row; "Count :N"
    // and a list of serials stand on rows of their own, where the line above takes them.
    if (t && (ROW_START.test(label) || serials(t) || /^count\s*:/i.test(t))) cut();
    if (t && /^(code|description)$/.test(label) && !cur.some((x) => x.trim())) inHead = true;
    cur.push(c);
    if (/^count\s*:/i.test(t) || serials(t)) cut();
  }
  cut();
  return out;
}

const isDocid = (cells: string[]) => /^docid/.test(key((cells.find((c) => c.trim()) ?? "").split(":")[0]));

/** Where each invoice starts (its Docid row) and ends (the last filled row before the next), 0-based. */
export function invoiceBlocks(rows: string[][]): { start: number; end: number; ref: string }[] {
  const out: { start: number; end: number; ref: string }[] = [];
  rows.forEach((r, i) => {
    if (isDocid(r)) out.push({ start: i, end: i, ref: labelled(r.map((c) => c.trim())).docid ?? "" });
    else if (out.length && r.some((c) => c.trim())) out[out.length - 1].end = i;
  });
  return out;
}

/** An item line has qty, price and amount after its code and description. */
const isItemLine = (filled: string[]) => filled.slice(2).filter(isNum).length >= 3;

/** The row under a line: its IMEIs, or a Mac's serials (C02XK0ABJGH5) — every token a code. */
function serialTokens(cells: string[]): string[] | null {
  const tokens = cells.join(",").split(/[,\s;]+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => /^[A-Za-z0-9][A-Za-z0-9-]{3,}$/.test(t)) ? tokens : null;
}

export function parsePurchaseReport(rows: string[][]): SourceInvoice[] {
  const out: SourceInvoice[] = [];
  let cur: SourceInvoice | null = null;
  let mode: "head" | "lines" | "totals" = "head";
  const seen = new Set<string>();

  rows.forEach((raw, i) => {
    const cells = raw.map((c) => (c ?? "").trim());
    const filled = cells.filter(Boolean);
    if (filled.length === 0) return;
    // "Supplier : China" and "Supplier :" both start with the label "supplier".
    const first = key(filled[0].split(":")[0]);

    if (isDocid(cells)) {
      const kv = labelled(cells);
      cur = {
        row: i + 1, oldRef: kv.docid ?? "", supplierInvoiceNo: kv.invoiceno || null, rawDate: kv.date ?? "",
        // Payment usually sits on the next row; this app's export puts it on this one.
        supplier: "", payment: kv.payment || null, location: "", remark: null, salesman: null, lines: [],
        totals: { qty: null, invoiceTotal: null, itemDiscount: 0, voucherDiscount: 0, offers: 0, memberDiscount: 0, advancePay: 0,
                  paidAmount: 0, netTotal: null, currency: "MMK", exchangeRate: 1 },
      };
      out.push(cur); mode = "head"; seen.clear();
      return;
    }
    if (!cur) return;
    const inv: SourceInvoice = cur;

    if (mode === "head" && /^(supplier|customer|membercard|salesmen|location|payment|remark)$/.test(first)) {
      const kv = labelled(cells);
      if (kv.supplier !== undefined) inv.supplier = kv.supplier;
      if (kv.customer !== undefined) inv.supplier = kv.customer;
      if (kv.salesmen !== undefined) inv.salesman = kv.salesmen || null;
      if (kv.payment !== undefined) inv.payment = kv.payment || null;
      if (kv.location !== undefined) inv.location = kv.location;
      if (kv.remark !== undefined) inv.remark = kv.remark || null;
      return;
    }
    // The line table's head; copied without column A it starts at "Description".
    if (first === "code" || (first === "description" && filled.some((c) => key(c) === "qty"))) { mode = "lines"; return; }

    // A totals row reads by its label wherever the label sits: the old report
    // puts it first ("Invoice Total 5.00 17,530,000.00"), this app's own export
    // under the amounts ("5 | Invoice Total | 17,530,000"). Its figures are the
    // numbers around it, those before the label first.
    const labelAt = filled.findIndex((c) => !isNum(c));
    const tLabel = labelAt >= 0 ? key(filled[labelAt]) : "";
    if (first === "invoicetotal" || tLabel === "invoicetotal" || mode === "totals") {
      mode = "totals";
      const label = tLabel;
      if (seen.has(label)) return; // the report prints the totals block twice
      seen.add(label);
      const nums = [...filled.slice(0, labelAt), ...filled.slice(labelAt + 1)].filter(isNum).map(num);
      const t = inv.totals;
      if (label === "invoicetotal") { t.qty = nums[0] ?? null; t.invoiceTotal = nums[1] ?? null; }
      else if (label === "itemdiscount") t.itemDiscount = nums[0] ?? 0;
      else if (label === "offers") t.offers = nums[0] ?? 0;
      else if (label === "memberdiscount") t.memberDiscount = nums[0] ?? 0;
      else if (label === "voucherdiscount") {
        t.voucherDiscount = nums[0] ?? 0;
        // "Voucher Discount 0.00 K 50,387,932.00 1.00": the currency, its amount, the rate.
        const c = filled.findIndex((x) => /^[A-Za-z$]{1,3}$/.test(x));
        if (c > 0) {
          t.currency = filled[c] === "K" ? "MMK" : filled[c].toUpperCase();
          const after = filled.slice(c + 1).filter(isNum).map(num);
          if (after[1] !== undefined) t.exchangeRate = after[1];
        }
      }
      else if (label === "advancepay") t.advancePay = nums[0] ?? 0;
      else if (label === "paidamount") t.paidAmount = nums[0] ?? 0;
      else if (label === "nettotal" || label === "netamount") t.netTotal = nums[0] ?? null;
      return;
    }

    if (mode !== "lines") return;
    // "Count :2" on a row of its own (the sales report): how many serials the line above carries.
    const counted = filled.length === 1 && filled[0].match(/^count\s*:\s*(\d+)/i);
    if (counted) {
      const last = inv.lines[inv.lines.length - 1];
      if (last) last.count = Number(counted[1]);
      return;
    }
    const serials = isItemLine(filled) ? null : serialTokens(filled);
    if (serials) {
      const last = inv.lines[inv.lines.length - 1];
      if (last) last.serials.push(...serials);
      return;
    }
    // An item line: code, description, then qty, price, amount; what follows is remark and "Count :N".
    // Copied without the Code column, a line starts at its description: the code is then unknown
    // and the item is found by its exact name.
    const noCode = filled.length > 1 && isNum(filled[1]);
    const [code, description = "", ...rest] = noCode ? ["", ...filled] : filled;
    const nums: number[] = [];
    const extra: string[] = [];
    let count: number | null = null;
    for (const c of rest) {
      const m = c.match(/^count\s*:\s*(\d+)/i);
      if (m) count = Number(m[1]);
      else if (nums.length < 3 && isNum(c)) nums.push(num(c));
      else extra.push(c);
    }
    inv.lines.push({
      code, description, qty: nums[0] ?? 0, unitPrice: nums[1] ?? 0, amount: nums[2] ?? 0,
      remark: extra.join(" ") || null, count, serials: [],
      discountEach: extra.length && isNum(extra[0]) ? num(extra[0]) : null,
    });
  });
  return out;
}

/** The report writes day first (02/01/2026 is 2 January); Excel may hand over YYYY-MM-DD. */
export function reportDate(raw: string): string | null {
  const v = raw.trim();
  let y: number, m: number, d: number;
  const iso = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  const dmy = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (iso) [y, m, d] = [+iso[1], +iso[2], +iso[3]];
  else if (dmy) [y, m, d] = [+dmy[3], +dmy[2], +dmy[1]];
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/** The IMEI check digit. A serial that is not 15 digits (a MacBook's) is not held to it. */
export function luhnOk(s: string): boolean {
  let sum = 0;
  for (let i = 0; i < s.length; i++) {
    let d = Number(s[s.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

// --------------------------------------------------------------- plan ----

/**
 * The first day this ERP keeps the books. A bill dated before it — goods
 * bought in December, still arriving — posts on this day, with its own date
 * kept on the bill as a note.
 * ponytail: a constant for the one company; a company setting when there is a second.
 */
export const ERP_START = "2026-01-01";

export type PurchaseImportMaster = {
  suppliers: { id: string; code: string; name: string; payment_terms_days: number | null }[];
  locations: { id: string; code: string; name: string }[];
  /** Inactive items too, so a file naming one is told so rather than told it does not exist. */
  items: { id: string; code: string; name: string; is_active: boolean; tracks_serial: boolean; identity: "IMEI" | "SERIAL" | "OPTIONAL" | "NONE" }[];
  /** Cash and bank accounts a paid bill may be paid from. */
  payAccounts: { id: string; code: string; name: string }[];
  /** The reason a supplier's free line posts under (FOC Received), when one is set up. */
  supplierFocId: string | null;
  /** Old ids this file names that are already posted here, or held as a history record. */
  known: { ref: string; doc_no: string; kind: "POSTED" | "HISTORY" }[];
  /** IMEIs this file names that sit on a history record. */
  historySerials: string[];
  /** Units already in the system with a serial this file names, and the item each is. */
  stockSerials: { serial: string; item_code: string }[];
};

/** The reviewer's choices: a match per source name, and the account any money paid now leaves from. */
export type Mapping = { suppliers: Record<string, string>; locations: Record<string, string>; payAccount?: string | null };

/** How a source name met the ERP: exactly, by a guess the user should confirm, or not at all. */
export type Match = { source: string; id: string | null; how: "exact" | "guess" | "none" };

export type Issue = { level: "error" | "review"; field: string; message: string };

export type PlannedLine = SourceLine & {
  itemId: string | null; itemName: string | null; tracksSerial: boolean; identity: string | null;
  /** Free from the supplier: priced at nothing on the report, received at zero cost. */
  free: boolean;
};

export type PlannedInvoice = {
  row: number; oldRef: string; supplierInvoiceNo: string | null;
  date: string | null; rawDate: string; payment: string | null; remark: string | null;
  /** The day it posts: its own date, or the ERP start for a bill from before it. */
  postDate: string | null;
  supplier: Match; location: Match;
  lines: PlannedLine[];
  totals: SourceInvoice["totals"] & { lines: number };
  /** Everything but the supplier, warehouse and payment account, which the reviewer may still choose. */
  issues: Issue[];
  /** Already posted here (or kept as history) under this old id: never posted again. */
  already: { docNo: string; kind: "POSTED" | "HISTORY" } | null;
};

export const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

export function match(source: string, list: { id: string; code: string; name: string }[], chosen?: string): Match {
  if (chosen && list.some((x) => x.id === chosen)) return { source, id: chosen, how: "exact" };
  const s = norm(source);
  if (!s) return { source, id: null, how: "none" };
  const exact = list.find((x) => norm(x.name) === s || norm(x.code) === s);
  if (exact) return { source, id: exact.id, how: "exact" };
  // "Main Store" → "Main Warehouse": a shared first word is a guess, shown for confirming.
  const word = s.split(" ")[0];
  const guess = list.find((x) => norm(x.name).split(" ")[0] === word) ?? list.find((x) => norm(x.name).includes(s));
  return guess ? { source, id: guess.id, how: "guess" } : { source, id: null, how: "none" };
}

/** What the bill comes to after its discounts: the figure the posting will carry. */
export const netOf = (p: { totals: PlannedInvoice["totals"] }) =>
  (p.totals.invoiceTotal ?? p.totals.lines) - p.totals.itemDiscount - p.totals.offers - p.totals.memberDiscount - p.totals.voucherDiscount;

type Item = PurchaseImportMaster["items"][number];

/**
 * One side's own rules, for the checker both imports share. Everything else —
 * the old id, the date, each line's item, quantity, amount and serials, the
 * totals, discounts, free lines, payment and currency — is checked the same
 * way for a bill and a sale, so a fix to one is a fix to both.
 */
export type ImportSide = {
  /** Who the invoice is with: suppliers for a bill, customers for a sale. */
  parties: { id: string; code: string; name: string }[];
  items: Item[];
  known: { ref: string; doc_no: string; kind: "POSTED" | "HISTORY" }[];
  /** The reason a free line posts under, and what to call it when there is none. */
  focId: string | null;
  noFoc: string;
  /** A foreign-currency invoice: posted at its rate (a bill), or refused (a sale). */
  foreign: (currency: string, rate: number) => Issue;
  /** What a discount on the report becomes when it posts. */
  discount: (t: SourceInvoice["totals"]) => string | null;
  /** The side's own check of one serial, beyond its shape and repeats. */
  serial: (x: string, it: Item | undefined, at: { postDate: string | null; locationId: string | null },
           err: (message: string) => void, review: (message: string) => void) => void;
  remark?: (s: SourceInvoice) => string | null;
};

export function planInvoices(source: SourceInvoice[], side: ImportSide, mapping: Mapping, locations: PurchaseImportMaster["locations"]): PlannedInvoice[] {
  const items = new Map(side.items.map((i) => [norm(i.code), i]));
  const byName = new Map(side.items.map((i) => [norm(i.name), i]));
  const known = new Map(side.known.map((k) => [norm(k.ref), k]));
  // Where each IMEI first appears in this file, so a repeat names both invoices.
  const firstSeen = new Map<string, string>();
  const refCount = new Map<string, number>();
  for (const s of source) if (s.oldRef) refCount.set(norm(s.oldRef), (refCount.get(norm(s.oldRef)) ?? 0) + 1);

  return source.map((s, idx) => {
    const issues: Issue[] = [];
    const err = (field: string, message: string) => issues.push({ level: "error", field, message });
    const review = (field: string, message: string) => issues.push({ level: "review", field, message });
    const label = s.oldRef || `Invoice ${idx + 1}`;

    // An invoice typed in today needs no old id; one from the old system keeps it, once.
    if (!s.oldRef) review("Docid", "No old document ID — nothing will stop this invoice being posted again from another file.");
    else if (refCount.get(norm(s.oldRef))! > 1) err("Docid", `${s.oldRef} appears more than once in this file.`);
    const date = reportDate(s.rawDate);
    if (!date) err("Date", s.rawDate ? `"${s.rawDate}" is not a date.` : "The invoice has no date.");
    else if (date < ERP_START) review("Date", `Dated before the company start: posts on ${ERP_START}, with its own date kept on the invoice as a note.`);
    const postDate = date && date < ERP_START ? ERP_START : date;
    if (s.lines.length === 0) err("Products", "No product lines were found under this invoice.");
    const location = match(s.location, locations, mapping.locations[s.location]);
    const locationId = resolved(location, mapping.locations);

    const lines: PlannedLine[] = s.lines.map((l0, n) => {
      const it = l0.code ? items.get(norm(l0.code)) : byName.get(norm(l0.description));
      const l = l0.code || !it ? l0 : { ...l0, code: it.code };
      const at = `Line ${n + 1} (${l.code || l.description})`;
      if (!it) err(at, l.code ? `No item is coded ${l.code} in the catalogue. Add it, then upload again.`
        : `No code was copied, and no item is named "${l.description}". Copy column A too — the codes are there.`);
      else if (!it.is_active) err(at, `${it.code} is inactive. Reactivate it before posting.`);
      if (!(l.qty > 0)) err(at, "Quantity must be more than zero.");
      if (Math.abs(l.qty * l.unitPrice - l.amount) > Math.max(1, l.amount * 1e-6))
        err(at, `${l.qty} × ${fmt(l.unitPrice)} is not the amount ${fmt(l.amount)}.`);
      if (l.count !== null && l.count !== l.serials.length)
        review(at, `The report counts ${l.count} serials; ${l.serials.length} were read.`);
      const kind = it?.identity === "SERIAL" ? "serial numbers" : "IMEIs";
      if (it?.tracks_serial && l.serials.length !== l.qty)
        err(at, `${l.qty} units need ${l.qty} ${kind}; ${l.serials.length} found.`);
      if (it?.identity === "OPTIONAL" && l.serials.length > l.qty)
        err(at, `${l.serials.length} serials for ${l.qty} units.`);
      if (it?.identity === "NONE" && l.serials.length > 0)
        review(at, `${it.code} carries no serial; its ${l.serials.length} will be kept as a note.`);
      const dupInLine = l.serials.filter((x, k) => l.serials.indexOf(x) !== k);
      if (dupInLine.length) err(at, `${dupInLine[0]} appears twice on this line.`);
      if (it?.identity !== "NONE") for (const x of new Set(l.serials)) {
        if (it?.identity === "IMEI" && /^\d{16}$/.test(x)) {
          // The IMEISV: same first 14 digits, a software version in place of the check digit.
          const body = x.slice(0, 14);
          const imei = [...Array(10).keys()].map((d) => body + d).find(luhnOk);
          err(at, `${x} is the 16-digit IMEISV, not the IMEI${imei ? `: use ${imei}` : ""}.`);
        } else if (it?.identity === "IMEI" && !/^\d{15}$/.test(x)) err(at, `${x} is not an IMEI — an IMEI is 15 digits.`);
        else if (/^\d{15}$/.test(x) && !luhnOk(x)) review(at, `IMEI ${x} fails its check digit — a typo in the old system?`);
        const other = firstSeen.get(x);
        if (other && other !== label) err(at, `${x} is also on ${other} in this file.`);
        else firstSeen.set(x, label);
        side.serial(x, it, { postDate, locationId }, (m) => err(at, m), (m) => review(at, m));
      }
      // A line at nothing is free: the supplier's FOC on a bill, a giveaway on a sale.
      const free = l.qty > 0 && l.unitPrice === 0 && l.amount === 0;
      if (free && !side.focId) err(at, side.noFoc);
      return { ...l, itemId: it?.id ?? null, itemName: it?.name ?? null, tracksSerial: !!it?.tracks_serial, identity: it?.identity ?? null, free };
    });

    const lineTotal = s.lines.reduce((a, l) => a + l.amount, 0);
    const t = s.totals;
    if (t.invoiceTotal !== null && Math.abs(t.invoiceTotal - lineTotal) > 1)
      err("Invoice total", `Lines add up to ${fmt(lineTotal)}; the report's total is ${fmt(t.invoiceTotal)}.`);
    const net = (t.invoiceTotal ?? lineTotal) - t.itemDiscount - t.offers - t.memberDiscount - t.voucherDiscount;
    if (t.netTotal !== null && Math.abs(t.netTotal - net) > 1)
      err("Net total", `Total less discounts is ${fmt(net)}; the report says ${fmt(t.netTotal)}.`);
    if (net < -1) err("Discount", `The discounts (${fmt(t.itemDiscount + t.voucherDiscount)}) are more than the invoice.`);
    const said = side.discount(t);
    if (said) review("Discount", said);
    if (t.paidAmount > net + 1) err("Paid amount", `${fmt(t.paidAmount)} paid is more than the invoice's ${fmt(net)}.`);
    if (t.advancePay > 0)
      review("Advance pay", `${fmt(t.advancePay)} was settled from an advance in the old system. It is not applied here — apply the advance to this invoice after posting.`);
    if (/^c(a)?sh/i.test(s.payment ?? "") && t.paidAmount === 0)
      review("Payment", "Marked Cash, but the report shows nothing paid. It posts as owing; record the payment separately.");
    if (t.currency !== "MMK") issues.push(side.foreign(t.currency, t.exchangeRate));

    const k = s.oldRef ? known.get(norm(s.oldRef)) : undefined;
    return {
      row: s.row, oldRef: s.oldRef, supplierInvoiceNo: s.supplierInvoiceNo, date, rawDate: s.rawDate, postDate,
      payment: s.payment, remark: side.remark ? side.remark(s) : s.remark,
      supplier: match(s.supplier, side.parties, mapping.suppliers[s.supplier]),
      location, lines, totals: { ...t, lines: lineTotal }, issues,
      already: k ? { docNo: k.doc_no, kind: k.kind } : null,
    };
  });
}

/** A bill: each unit arrives once, and a free line is the supplier's FOC at zero cost. */
export function planPurchaseImport(source: SourceInvoice[], master: PurchaseImportMaster, mapping: Mapping): PlannedInvoice[] {
  const historySerials = new Set(master.historySerials);
  const stock = new Map(master.stockSerials.map((x) => [x.serial, x.item_code]));
  return planInvoices(source, {
    parties: master.suppliers, items: master.items, known: master.known,
    focId: master.supplierFocId,
    noFoc: "Free from the supplier, but no supplier FOC reason is set up to post it under.",
    foreign: (c, rate) => ({ level: "review", field: "Currency", message: `In ${c} at ${rate}.` }),
    discount: (t) => t.itemDiscount > 0
      ? `The report gives item discounts only as a total (${fmt(t.itemDiscount)}); it posts as a discount on the whole bill.` : null,
    serial: (x, it, _at, err, review) => {
      const held = stock.get(x);
      // A unit arrives once: receiving one already here would put it on the shelf twice.
      if (held) err(`${x} is already in the system${held !== it?.code ? ` as ${held}` : ""} — it has been received before.`);
      if (historySerials.has(x)) review(`${x} is on a history record imported earlier.`);
    },
  }, mapping, master.locations);
}

/** The ERP record a source name resolves to: the reviewer's choice, else an exact match. A guess counts only once chosen. */
export const resolved = (m: Match, chosen: Record<string, string>) =>
  chosen[m.source] ?? (m.how === "exact" ? m.id : null);

export type Status = "imported" | "blocked" | "unmapped" | "review" | "ready";

/** Ready to post, needing a look or a choice, or blocked. */
export function invoiceStatus(p: PlannedInvoice, chosen: Mapping): Status {
  if (p.already) return "imported";
  if (p.issues.some((i) => i.level === "error")) return "blocked";
  if (!resolved(p.supplier, chosen.suppliers) || !resolved(p.location, chosen.locations)) return "unmapped";
  if (p.totals.paidAmount > 0 && !chosen.payAccount) return "unmapped";
  return p.issues.length ? "review" : "ready";
}
