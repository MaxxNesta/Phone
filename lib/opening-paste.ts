import { asciiDigits, parseAmount, parseDate } from "./crm-paste";

/**
 * Reading an Excel paste into the opening screen (2026-12-11). Pure, so it
 * runs in the browser and in scripts/check-opening-paste.mts alike. Columns
 * are fixed and said on screen; a header row is skipped because its amount
 * is not a number. Tabs (what Excel copies) split columns, or commas when a
 * row has no tab.
 */

type Named = { id: string; code: string; name: string };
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

/**
 * Stock: item code | quantity | unit cost | IMEI | IMEI 2 | warehouse code
 * (optional). A phone is one row per handset with its IMEI (quantity 1 or
 * blank); rows of the same phone and warehouse become one line.
 */
export function parseStockPaste(text: string, items: (Named & { tracks_serial?: boolean })[], locations: Named[], defaultLoc: string) {
  const find = finder(items); const loc = finder(locations);
  const out: PastedStock[] = []; const errors: PasteError[] = [];
  const phones = new Map<string, PastedStock>();
  for (const { line, c } of rows(text)) {
    const [code = "", qty = "", cost = "", imei = "", imei2 = "", wh = ""] = c;
    const r = find(code); const it = r.hit;
    const unitCost = cost ? parseAmount(cost) : 0;
    if (!it && !r.choices) { if (line === 1) continue; errors.push({ line, text: `no item “${code}”` }); continue; }
    if (unitCost == null) { errors.push({ line, text: `cost “${cost}” is not a number` }); continue; }
    const w = place(loc, wh, "warehouse");
    if (w.error) { errors.push({ line, text: w.error }); continue; }
    const locationId = w.id ?? defaultLoc;
    const choice = r.choices ? { choices: r.choices.map((x) => x.id) } : {};
    // Not yet chosen: an IMEI on the row says it is a phone.
    if (it ? it.tracks_serial : imei) {
      if (!imei) { errors.push({ line, text: `${it!.code} is tracked by IMEI: give one row per phone with its IMEI` }); continue; }
      const k = `${it?.id ?? `?${key(code)}`}|${locationId}`;
      const row = phones.get(k) ?? { itemId: it?.id ?? "", locationId, qty: "0", unitCost: String(unitCost), phones: [], ...choice };
      if (!phones.has(k)) { phones.set(k, row); out.push(row); }
      // The row's cost is the first phone's; a phone that differs keeps its own.
      row.phones!.push({ serial: imei, imei2, cost: String(unitCost) === row.unitCost ? "" : String(unitCost) });
      row.qty = String(Number(row.qty) + 1);
      continue;
    }
    const q = parseAmount(qty);
    if (!q) { errors.push({ line, text: `quantity “${qty}” is not a number` }); continue; }
    out.push({ itemId: it?.id ?? "", locationId, qty: String(q), unitCost: String(unitCost), ...choice });
  }
  return { rows: out, errors };
}

export type PastedAccount = { accountId: string; debit: string; credit: string; locationId: string };

/** Other balances: account code | debit | credit | branch code (optional). */
export function parseAccountPaste(text: string, accounts: Named[], branches: Named[], defaultBranch: string) {
  const byCode = new Map(accounts.map((a) => [key(a.code), a]));
  const branch = finder(branches);
  const out: PastedAccount[] = []; const errors: PasteError[] = [];
  for (const { line, c } of rows(text)) {
    const [code = "", dr = "", cr = "", br = ""] = c;
    const a = byCode.get(key(code));
    if (!a) { if (line === 1) continue; errors.push({ line, text: `no account “${code}” you can open here` }); continue; }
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
export function parseHundiPaste(text: string, agents: Named[], branches: Named[], defaultBranch: string) {
  const find = finder(agents); const branch = finder(branches);
  const out: PastedHundi[] = []; const errors: PasteError[] = [];
  for (const { line, c } of rows(text)) {
    const [who = "", amt = "", br = ""] = c;
    const a = signedAmount(amt);
    if (!a) { if (line === 1) continue; errors.push({ line, text: `amount “${amt}” is not a number` }); continue; }
    const p = find(who);
    if (!p.hit && !p.choices) { errors.push({ line, text: `no hundi agent “${who}”` }); continue; }
    const b = place(branch, br, "branch");
    if (b.error) { errors.push({ line, text: b.error }); continue; }
    out.push({ partnerId: p.hit?.id ?? "", amount: String(a.amount), owe: a.negative, locationId: b.id ?? defaultBranch,
      ...(p.choices ? { choices: p.choices.map((x) => x.id) } : {}) });
  }
  return { rows: out, errors };
}
