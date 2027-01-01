"use client";

import { Fragment, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useActionState } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { ArrowUpRight, Check, ChevronLeft, ChevronRight, Landmark, Sparkles, TriangleAlert, Upload } from "lucide-react";
import { money } from "@/lib/format";
import type { ActionResult } from "@/lib/actions";
import { checkOpeningPrices, openingImeisTaken, saveOpeningDraft } from "@/lib/actions";
import type { PriceTo } from "@/lib/opening-prices";
import { imeiProblem } from "@/lib/imei";
import { notify, useNotice } from "@/components/toast";
import { PartnerPicker } from "@/components/partner-picker";
import { AddItemsBar, type Pick } from "@/components/add-items-bar";
import type { PickerItem } from "@/lib/actions";
import { parseAccountPaste, parseHundiPaste, parsePartnerPaste, STOCK_COLUMNS, levelHeading, type SheetLevel, stockByHeadings, newStockRows, placesToPutBack, imeiProduct, parseStockPaste, stockSheetAsIs, type PasteError, type PastedImei } from "@/lib/opening-paste";
import type { SplitAttribute, SplitOption } from "@/lib/variant-names";
import { matchPasteColumns } from "@/lib/column-match-actions";
import { assetAtCutover, monthLabel, openingThrough, type OpeningAsset } from "@/lib/opening-assets";
import { ImportResult, NumberChoice, type ImportOutcome, type NumberedBy, type NumberQuestion } from "@/components/import-result";
import { MissingNumbers, type EmptyPlace } from "@/components/missing-numbers";
import { pasteProblems, type Grow } from "@/lib/paste-problems";
import { trackProductsBy } from "@/lib/actions";
import { openingDraftKey, type OpeningFormPart } from "@/components/opening-draft-clear";
import { MoneyInput } from "./money-input";

/** What one paste did: refused rows, and those skipped because they are on the list already. */
type PasteResult = PasteError[] | { errors: PasteError[]; added: number; existed?: number; /** Said in the result popup. */ notes?: string[];
  /** The list covered most phones, so the places still empty are worth offering. */
  offerFill?: boolean;
  /** Products whose numbers are not what they are tracked by; the rows left in the box are added again after the answer. */
  ask?: { rows: NumberQuestion[]; run: (picked: Map<string, NumberedBy>) => Promise<string | null> } };

type Item = { id: string; code: string; name: string; barcode?: string | null; barcodes?: string[]; is_stocked?: boolean; tracks_serial?: boolean; identity?: string };
type Named = { id: string; code: string; name: string; phone?: string | null; township?: string | null; barcode?: string | null };
type Account = Named & { account_type: string; is_control: boolean; subledger?: string | null; currency?: string | null };

type StockRow = {
  key: number; itemId: string; locationId: string; qty: string; unitCost: string;
  /** For a phone: one entry per handset; a blank cost uses the unit cost. */
  phones?: Phone[];
  /** Drafts saved before 2026-12-12 kept the handsets as text. */
  units?: string;
  /** Pasted by a name two items share: the ones to choose from. */
  choices?: string[];
  /** The sheet's selling price: saved as the branch's price when the opening posts. */
  salePrice?: string;
  /** The same at the branch's other price levels, by level id (0306). */
  levelPrices?: Record<string, string>;
};
type Phone = { serial: string; imei2: string; cost: string };
type PartnerRow = {
  key: number; partnerId: string; reference: string; amount: string; dueDate: string;
  /** The date on their invoice; with no due date, it plus their credit days is the due date. */
  invoiceDate: string;
  /** A deposit they paid us (or we paid the supplier), not a debt. */
  advance: boolean;
  /** The branch that made the sale, or bought the goods. */
  locationId: string;
  /** Pasted by a name two customers or suppliers share: the ones to choose from. */
  choices?: string[];
};
type AccountRow = {
  key: number; accountId: string; debit: string; credit: string; locationId: string;
  /** For a foreign cash account (0249): the yuan or dollars themselves. */
  fc?: string;
};
/** Hundi agents (0282): what one held for the shop, or was owed. */
type HundiRow = { key: number; partnerId: string; amount: string; owe: boolean; locationId: string; choices?: string[] };
/** This year's result before the start date, one figure into retained earnings (owner, 2026-12-11). */
type Profit = { kind: "profit" | "loss"; amount: string; locationId: string };

type OpeningUnit = { serial: string; imei2: string | null; unitCost: number | null };

/**
 * One handset per line: "IMEI", "IMEI cost" or "IMEI IMEI2 cost", separated
 * by spaces, commas or the tabs a spreadsheet copy carries. A second column
 * that is long is an IMEI 2; a short one is a cost.
 */
function parseUnits(text: string): OpeningUnit[] {
  const out: OpeningUnit[] = [];
  for (const row of text.split(/\r?\n/)) {
    const c = row.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
    if (!c.length) continue;
    const num = (v?: string) => (v && /^[\d.]+$/.test(v) ? Number(v) : null);
    if (c.length === 1) out.push({ serial: c[0], imei2: null, unitCost: null });
    else if (c.length === 2) {
      const looksImei = c[1].replace(/\D/g, "").length >= 14;
      out.push(looksImei ? { serial: c[0], imei2: c[1], unitCost: null }
                         : { serial: c[0], imei2: null, unitCost: num(c[1]) });
    } else out.push({ serial: c[0], imei2: c[1], unitCost: num(c[2]) });
  }
  return out;
}

const toPhones = (text: string): Phone[] =>
  parseUnits(text).map((u) => ({ serial: u.serial, imei2: u.imei2 ?? "", cost: u.unitCost == null ? "" : String(u.unitCost) }));
/**
 * Phones pasted from a spreadsheet: one per row, columns split only where
 * Excel splits them (tabs), so a space typed inside an IMEI is never read as
 * a cost. Columns: IMEI, then IMEI 2 or cost, then cost.
 */
const pastePhones = (text: string): Phone[] => text.split(/\r?\n/).flatMap((row) => {
  const c = row.split("\t").map((x) => x.replace(/\s/g, ""));
  if (!c[0]) return [];
  const long = (v = "") => v.replace(/\D/g, "").length >= 14;
  const cost = (v = "") => (/^[\d.,]+$/.test(v) ? v.replace(/,/g, "") : "");
  return [long(c[1]) ? { serial: c[0], imei2: c[1], cost: cost(c[2]) } : { serial: c[0], imei2: "", cost: cost(c[1]) }];
});
const phonesOf = (r: StockRow): Phone[] => r.phones ?? (r.units ? toPhones(r.units) : []);
/** Item code, the barcode where it has another, and the name. */
const itemLabel = (i?: Item) => (i ? [i.code, i.barcode !== i.code && i.barcode, i.name].filter(Boolean).join(" · ") : "");

/** A phone row shows one IMEI place per unit of its quantity: blanks until scanned. */
const slotsOf = (r: StockRow): Phone[] => {
  const list = phonesOf(r);
  const want = Math.min(5000, Math.max(0, Math.floor(n(r.qty))));
  return list.length >= want ? list : [...list, ...Array.from({ length: want - list.length }, () => ({ serial: "", imei2: "", cost: "" }))];
};
/** Long lists fold away past this many phones, leaving the ones with a problem in view. */
const FOLD_AT = 10;
/** More stock rows than this: only those that need a person are shown at first. */
const BIG_STOCK = 150;

const n = (v: string | undefined) => {
  const x = Number(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(x) ? x : 0;
};
const addDays = (d: string, days: number) => {
  const t = new Date(`${d}T00:00:00Z`);
  if (Number.isNaN(t.getTime())) return d;
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
};
const nice = (d: string) => {
  const t = new Date(`${d}T00:00:00Z`);
  return Number.isNaN(t.getTime()) ? d
    : t.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
};

/**
 * Paste rows from Excel, or upload the sheet. A sheet in its own column order
 * is put into ours first (lib/ai-columns.ts) and shown as a preview whose cells
 * can be edited, copied out to fix in Excel, or closed to upload again. Good
 * rows join the table; the ones that could not be read stay with the reason,
 * so fixing them and pressing again adds only those.
 */
function PasteArea({ columns, onAdd, done, also, asIs, quiet = [], fill, levels = [] }: {
  /** The branch's other price levels: their columns come after the stock ones. */
  levels?: SheetLevel[];
  /** Phones on the list with no number yet, and the form that takes them. */
  fill?: { count: number; codes: string[]; open: () => void };
  /** Columns read when present but not asked for here. */
  quiet?: string[];
  /** Other layouts this box reads as they are, said under its columns. */
  also?: React.ReactNode;
  /** Sheets the server recognises by their headings go straight in, never through the AI match. */
  asIs?: "stock";
  /** The errors, or with them how many rows went in, when lines and rows differ (a report's headings and totals). */
  columns: string[]; onAdd: (text: string, grow?: Grow) => PasteResult; done: () => void;
}) {
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  /** Asked before the outcome is shown: which products have an IMEI, a serial number or neither. */
  const [ask, setAsk] = useState<{ rows: NumberQuestion[]; done: (picked: Map<string, NumberedBy>) => Promise<string | null> } | null>(null);
  const [text, setText] = useState("");
  const textNow = text;
  const [errors, setErrors] = useState<PasteError[]>([]);
  const [matching, setMatching] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  /** Where each column came from in the sheet, and the sheet's columns left out. */
  const [found, setFound] = useState<{ sources: (string | null)[]; unused: string[] } | null>(null);
  const [preview, setPreview] = useState(false);
  const [copied, setCopied] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const grid = useMemo(() => text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.split("\t")), [text]);
  const write = (g: string[][]) => setText(g.map((r) => columns.map((_, j) => r[j] ?? "").join("\t")).join("\n"));
  const close = () => { setText(""); setPreview(false); setNote(null); setFound(null); setErrors([]); };
  const match = async (from: { file?: File; text?: string }) => {
    const fd = new FormData();
    fd.set("columns", JSON.stringify(columns));
    if (asIs) fd.set("asIs", asIs);
    if (from.file) fd.set("file", from.file); else fd.set("text", from.text ?? "");
    setMatching(true); setNote(null); setErrors([]);
    try {
      const r = await matchPasteColumns(fd);
      if (r.error) setOutcome(refused(r.error));
      else if (r.asIs) {
        setText(r.text ?? "");
        let stock: ImportOutcome | undefined;
        // The IMEI tab fills the places the stock tab has just made: read once the screen holds them.
        flushSync(() => { stock = addRows(r.text ?? ""); });
        if (r.imeis && stock) addRows(r.imeis, { ...stock, title: r.tabs?.join(" and ") ?? "" });
      }
      else { setText(r.text ?? ""); setFound({ sources: r.sources ?? [], unused: r.unused ?? [] }); setPreview(true);
        setNote(r.noHeadings ? { ok: false, text: "No heading row was found, so the columns were matched by what is in them. Check each column before adding, or Close and copy again from the heading row." } : null); }
    } catch {
      setOutcome(refused("The file could not be read", "Try again, save it in Excel as .xlsx, or copy the rows and paste them here."));
    } finally { setMatching(false); }
  };
  /** The screen's reader as of now: the popup's fix adds rows after others went in, and must not start from the list before them. */
  const latestAdd = useRef(onAdd);
  useEffect(() => { latestAdd.current = onAdd; });
  /** The stock tab's outcome behind the box's rows, when a workbook gave both. */
  const tabBefore = useRef<ImportOutcome | undefined>(undefined);
  /** `again`: the rows left over are added a second time, so the figures go on from the first; `grow` makes places for rows that have none. */
  const addRows = (text = textNow, stockTab?: ImportOutcome, again?: { added: number; existed?: number; grow?: Grow }) => {
    tabBefore.current = stockTab;
    const before = text.split(/\r?\n/).filter((l) => l.trim()).length;
    const res = latestAdd.current(text, again?.grow);
    const errs = Array.isArray(res) ? res : res.errors;
    const existed = again ? again.existed ?? 0 : Array.isArray(res) ? 0 : res.existed ?? 0;
    const bad = new Set(errs.map((x) => x.line));
    const lines = text.split(/\r?\n/);
    // A sheet read by its headings keeps its heading row above the rows left to fix, or they would be read as plain columns.
    const head = asIs && bad.size && stockSheetAsIs(text) ? lines.findIndex((l) => /(^|\t)\s*code\s*(\t|$)/i.test(l)) : -1;
    const left = lines.filter((_, i) => bad.has(i + 1) || i === head).join("\n");
    const n = (again?.added ?? 0) + (Array.isArray(res) ? Math.max(0, before - errs.length) : res.added);
    setText(left);
    setErrors(errs.map((x, i) => ({ line: i + 1, text: x.text })));
    const question = Array.isArray(res) || again?.grow ? undefined : res.ask;
    // Said in the middle of the screen every time, even with nothing to do (owner 2026-12-19).
    const out: ImportOutcome = {
      title: stockTab ? `Read from the tabs ${stockTab.title}` : n ? `${n.toLocaleString("en-US")} row${n === 1 ? "" : "s"} added` : errs.length ? "Nothing was added" : existed ? "Already on the list" : "Nothing was added",
      added: n, addedLabel: "added",
      existed, existedLabel: "already on the list, not added again",
      ...(stockTab ? { addedLabel: "IMEI and serial numbers filled in", existedLabel: "numbers already on the list" } : {}),
      failed: errs.length + (stockTab?.failed ?? 0), failedLabel: stockTab ? "not added" : "not added, left in the box to fix", problems: [...pasteProblems(errs), ...(stockTab?.problems ?? [])], reasons: [
        ...(stockTab ? [`Stock: ${(stockTab.added ?? 0).toLocaleString("en-US")} added, ${(stockTab.existed ?? 0).toLocaleString("en-US")} already on the list, ${(stockTab.failed ?? 0).toLocaleString("en-US")} not added`, ...(stockTab.reasons ?? [])] : []),
        ...(Array.isArray(res) ? [] : res.notes ?? [])],
      offerFill: !Array.isArray(res) && res.offerFill,
    };
    if (question?.rows.length) setAsk({ rows: question.rows, done: async (picked) => {
      const e = await question.run(picked);
      if (e) return e;
      setAsk(null);
      // The numbers left in the box go in now; the popup says the whole sheet's figures, not just theirs.
      if ([...picked.values()].includes("SERIAL") && left) addRows(left, stockTab, { added: n, existed });
      return null;
    } });
    setOutcome(out);
    return out;
  };
  /** A sheet pasted with its own headings: its columns are put in order and shown first, never read by position. */
  const add = () => {
    const known = !preview && asIs && !stockSheetAsIs(text) ? stockByHeadings(text.split(/\r?\n/).filter((l) => l.trim()).map((l) => (l.includes("\t") ? l.split("\t") : l.split(","))), levels) : null;
    if (!known) return addRows();
    setText(known.text); setFound({ sources: known.sources, unused: known.unused }); setNote(null); setErrors([]); setPreview(true);
  };
  /** A file or sheet that could not be read at all. */
  const refused = (text: string, fix?: string): ImportOutcome => ({ title: "Nothing was added", added: 0, addedLabel: "added",
    problems: fix ? [{ what: text, fix, rows: [], count: 1 }] : pasteProblems([{ line: 1, text }]).map((p) => ({ ...p, rows: [] })) });
  const finish = () => {
    setOutcome(null);
    if (!errors.length) { setPreview(false); setNote(null); setFound(null); done(); }
  };
  const SHOWN = 300;
  const isMoney = (c: string) => /^(Amount|Debit|Credit|Unit cost|Selling price)/.test(c) || levels.some((l) => levelHeading(l.name) === c);
  // Only the columns the sheet filled, or a person has typed into: the rest would be choices with nothing in them.
  const shownCols = columns.map((c, i) => ({ c, i }))
    .filter(({ i }) => !found || found.sources[i] || grid.some((r) => (r[i] ?? "").trim()));
  return (
    <div className="ob-paste">
      {ask ? <NumberChoice rows={ask.rows} onDone={ask.done} onClose={() => setAsk(null)} /> : <ImportResult outcome={outcome} onClose={finish}
        fill={fill && { ...fill, open: () => { finish(); fill.open(); } }}
        onGrow={(grow) => addRows(textNow, tabBefore.current, { added: outcome?.added ?? 0, existed: outcome?.existed, grow })} />}
      {!preview && (
        <div className="ob-cols">
          {columns.map((c, i) => quiet.includes(c) ? null : <span key={c}><i>{String.fromCharCode(65 + i)}</i>{c}</span>)}
        </div>
      )}
      {!preview && also && <p className="page-sub" style={{ margin: "0.25rem 0 0.5rem" }}>{also}</p>}
      {preview ? (
        <div className="tablewrap ob-preview">
          <table className="ob-table">
            <thead>
              <tr>
                <th className="tight">#</th>
                {shownCols.map(({ c, i }) => (
                  // Quantity is a few digits and money a dozen: the room goes to names and IMEIs.
                  <th key={c} className={/^Quantity/.test(c) ? "ob-qty" : isMoney(c) ? "ob-money" : undefined}>
                    {c}{found?.sources[i] && <span className="ob-from">from {found.sources[i]}</span>}
                  </th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {grid.slice(0, SHOWN).map((r, ri) => (
                <Fragment key={ri}>
                  <tr>
                    <td className="tight page-sub">{ri + 1}</td>
                    {shownCols.map(({ c, i: ci }) => (
                      <td key={c}>
                        {(() => {
                          const cell = {
                            value: r[ci] ?? "", "aria-label": `Row ${ri + 1} ${c}`, "aria-invalid": Boolean(errors[ri]) || undefined,
                            onChange: (e: React.ChangeEvent<HTMLInputElement>) => write(grid.map((x, i) => (i !== ri ? x : columns.map((_, j) => (j === ci ? e.target.value.replace(/[\t\r\n]/g, " ") : x[j] ?? ""))))),
                          };
                          // Money columns with commas; codes, IMEIs and quantities as typed.
                          return isMoney(c) ? <MoneyInput {...cell} className="r" />
                            : <input {...cell} className={/^Quantity/.test(c) ? "r" : undefined} inputMode={/^Quantity/.test(c) ? "decimal" : undefined} />;
                        })()}
                      </td>
                    ))}
                    <td><button type="button" className="ghost tiny" aria-label={`Remove row ${ri + 1}`} onClick={() => write(grid.filter((_, i) => i !== ri))}>×</button></td>
                  </tr>
                  {errors[ri] && <tr className="ob-phone"><td /><td colSpan={shownCols.length + 1} className="ob-phone-dup">{errors[ri].text}</td></tr>}
                </Fragment>
              ))}
            </tbody>
          </table>
          {grid.length > SHOWN && <p className="page-sub">The first {SHOWN} of {grid.length} rows are shown; all {grid.length} are added.</p>}
          {grid.length === 0 && <p className="page-sub">No rows left.</p>}
        </div>
      ) : (
        <textarea rows={8} value={text} aria-label="Rows pasted from Excel"
                  placeholder="Copy the rows in Excel and paste them here, or upload the file. Any column order: Match columns puts them in the order above."
                  onChange={(e) => { setText(e.target.value); setNote(null); }} />
      )}
      {preview && found && (
        <div className="ob-found" role="status">
          <span><Check size={14} aria-hidden="true" /> {grid.length} row{grid.length === 1 ? "" : "s"} read · check them, then add</span>
          {found.unused.length > 0 && <span className="page-sub">Left out: {found.unused.join(", ")}</span>}
        </div>
      )}
      {note && <p className="alert" role="status" style={{ margin: "0.5rem 0 0" }}>{note.text}</p>}
      <div className="ob-paste-actions">
        <input ref={fileRef} type="file" accept=".xlsx,.csv" hidden aria-label="Excel or CSV file"
               onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) match({ file: f }); }} />
        <button type="button" className="ghost" disabled={matching} onClick={() => fileRef.current?.click()}>
          <Upload size={14} aria-hidden="true" /> {matching ? "Reading…" : preview ? "Upload again" : "Upload Excel or CSV"}
        </button>
        {!preview && (
          <button type="button" className="ghost" disabled={matching || !text.trim()} onClick={() => match({ text })}
                  title="Pasted with headings in another order? This puts the columns in the order above.">
            <Sparkles size={14} aria-hidden="true" /> Match columns
          </button>
        )}
        {preview && (
          <>
            <button type="button" className="ghost" disabled={!grid.length} title="Copy these rows with their headings, to fix in Excel and paste back"
                    onClick={() => navigator.clipboard?.writeText([columns.join("\t"), text].join("\n")).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
              {copied ? "Copied" : "Copy"}
            </button>
            <button type="button" className="ghost" onClick={close}>Close</button>
          </>
        )}
        <button type="button" disabled={!text.trim()} onClick={add}>Add {preview && grid.length ? `${grid.length} ` : "these "}row{grid.length === 1 ? "" : "s"}</button>
        <span className="page-sub">Dates day/month/year. Nothing is posted until the last step.</span>
      </div>
      {errors.length > 0 && !outcome && (
        <p className="ob-left" role="status">
          {errors.length.toLocaleString("en-US")} row{errors.length === 1 ? "" : "s"} left {preview ? "above" : "in the box"} to fix
          <button type="button" className="ghost tiny" onClick={() => setOutcome({ title: `${errors.length.toLocaleString("en-US")} row${errors.length === 1 ? "" : "s"} to fix`, added: 0, addedLabel: "added", problems: pasteProblems(errors) })}>What to do</button>
        </p>
      )}
    </div>
  );
}

const STEPS = ["Start date", "Stock", "Customers", "Suppliers", "Hundi agents", "Other receivables & payables", "Fixed assets", "Cash, bank & others", "Review & post"] as const;
const REVIEW = STEPS.length - 1;

/** 75,972,075 → 75.97M; 480,000 → 480K (as on the Fixed Assets overview). */
const short = (v: number) => v >= 1e6 ? { v: (v / 1e6).toFixed(2), u: "M" } : v >= 1e3 ? { v: (v / 1e3).toFixed(v >= 1e5 ? 0 : 1), u: "K" } : { v: String(Math.round(v)), u: "" };

/** A notched figure card with its arrow in the corner, from the Fixed Assets overview. */
function FaCard({ href, label, tone, children }: { href: string; label: string; tone?: "warn"; children: React.ReactNode }) {
  return (
    <div className={`fpx-cell${tone ? ` ${tone}` : ""}`}>
      <Link href={href} className="fpx-card">{children}</Link>
      <Link href={href} className="fpx-go" aria-label={label}><ArrowUpRight size={15} aria-hidden="true" /></Link>
    </div>
  );
}
/** The steps each part of an opening shows (0287): stock alone, everything else, or debts added later. */
const PART_STEPS: Record<OpeningFormPart, readonly (typeof STEPS)[number][]> = {
  ALL: STEPS,
  STOCK: ["Start date", "Stock", "Review & post"],
  BALANCES: STEPS.filter((t) => t !== "Stock"),
  ADD: ["Customers", "Suppliers", "Review & post"],
};

/**
 * The cutover, as guided steps (2026-12-11, owner chose proposal A).
 *
 * One step on screen at a time, with the opening position beside it the whole
 * way: the remainder that lands in Opening Balance Equity has to move as rows
 * are typed, or it is not a check. Nothing is saved to the database until it
 * is posted — a half-entered cutover there would be a second truth about what
 * the company owned — but the entries are kept in this browser, so closing the
 * tab halfway through a long stock list loses nothing.
 */
export function OpeningSetup({
  action, items, categories, locations, branches, customers, suppliers, accounts, today, consignmentHref, fa, early = [], restore = null, agents = [], people = [], variants, levels = [], fiscalYears, accountRoles,
  branchId = null, canPost = true, serverDraft = null, part = "ALL", fixedCutover = null, sharedCutover = null, postedStock = null,
}: {
  /** The branch's price levels besides the sale price: each is a column its sheet may have (0306). */
  levels?: SheetLevel[];
  /** Which part of the opening this screen posts (0287); ADD adds debts to a posted balances opening. */
  part?: OpeningFormPart;
  /** The start date already set by the other part, or by the posted opening being added to. */
  fixedCutover?: string | null;
  /** The start date in the other part's saved draft: both parts of a branch keep one date. */
  sharedCutover?: string | null;
  /** The stock already posted in the stock opening, shown beside the balances. */
  postedStock?: number | null;
  /** The branch this opening is for (0285); null for a shop with one branch. */
  branchId?: string | null;
  /** A branch admin prepares and saves; the owner or a company-wide admin posts. */
  canPost?: boolean;
  /** The branch's shared draft, when one was saved. */
  serverDraft?: { draft: unknown; savedAt: string } | null;
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  items: Item[];
  /** For the search bar's filters. */
  categories: { id: string; name: string; parent_id: string | null }[];
  /** Stock locations — where the goods are. */
  locations: Named[];
  /** Branches — where the money is. */
  branches: Named[];
  customers: Named[];
  suppliers: Named[];
  accounts: Account[];
  today: string;
  /** Where consigned goods are received, when consignment is on for this shop. */
  consignmentHref?: string | null;
  /** The asset register, when the Fixed Assets module is on. */
  fa?: { assets: OpeningAsset[]; drafts: { id: string; code: string; name: string }[]; accounts: string[] } | null;
  /** The earliest posted documents (up to 50), oldest first: none may fall before the start date. */
  early?: { id: string; doc_no: string; date: string; memo: string }[];
  /** The entries of an undone opening, used when this browser holds no draft. */
  restore?: unknown;
  /** Hundi agents, for their opening balances. */
  agents?: Named[];
  /** Non-trade partners (0290), for other receivables and payables. */
  people?: Named[];
  /** The shop's variant options, so a pasted name finds its product by shape. */
  variants?: { attributes: SplitAttribute[]; options: SplitOption[] };
  /** The fiscal years, so a start date whose day before has none is said at once, not at Post. */
  fiscalYears?: { start: string; end: string }[];
  /** The system account roles that are set (OPENING_BALANCE_EQUITY…), for the same reason. */
  accountRoles?: string[];
}) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action as never, null);
  useNotice(state);

  const firstBranch = branches[0]?.id ?? "";
  // Real warehouses: quarantine and transit bins are not where opening stock is counted.
  const shelves = locations.filter((l) => !(l as { is_quarantine?: boolean }).is_quarantine && !(l as { is_transit?: boolean }).is_transit);
  const firstLoc = shelves[0]?.id ?? locations[0]?.id ?? "";
  const draftKey = openingDraftKey(branchId, part);
  const inPart = (t: (typeof STEPS)[number]) => PART_STEPS[part].includes(t);
  // What this part posts: stock; customers and suppliers; the rest (hundi, assets, money, profit).
  const wantStock = inPart("Stock"), wantDebts = inPart("Customers"), wantRest = inPart("Cash, bank & others");
  const firstStep = STEPS.indexOf(PART_STEPS[part][0]);
  /** Where a pasted stock list goes when its rows name no warehouse: one branch's sheet at a time. */
  const [pasteLoc, setPasteLoc] = useState("");
  const blankStock = (key: number): StockRow => ({ key, itemId: "", locationId: firstLoc, qty: "", unitCost: "" });
  const blankPartner = (key: number): PartnerRow => ({ key, partnerId: "", reference: "", amount: "", dueDate: "",
    invoiceDate: "", advance: false, locationId: firstBranch });
  const blankAccount = (key: number): AccountRow => ({ key, accountId: "", debit: "", credit: "", locationId: firstBranch });
  const blankHundi = (key: number): HundiRow => ({ key, partnerId: "", amount: "", owe: false, locationId: firstBranch });

  const [step, setStep] = useState(firstStep);
  const [mode, setMode] = useState<"rows" | "paste">("rows");
  const [confirming, setConfirming] = useState(false);
  /** Invoice no. and dates per row (for ageing): off by default, a balance per customer is the usual opening (owner, 2026-12-16). */
  const [invoiceDetail, setInvoiceDetail] = useState(false);
  // The usual cutover is the first of a month: its own trading then follows in full.
  const [cutover, setCutover] = useState(fixedCutover ?? sharedCutover ?? today.slice(0, 8) + "01");
  const [stock, setStock] = useState<StockRow[]>([blankStock(1)]);
  const [receivables, setReceivables] = useState<PartnerRow[]>([blankPartner(1)]);
  const [payables, setPayables] = useState<PartnerRow[]>([blankPartner(1)]);
  const [others, setOthers] = useState<AccountRow[]>([blankAccount(1)]);
  const [hundi, setHundi] = useState<HundiRow[]>([blankHundi(1)]);
  // Other receivables and payables (0290): the same row as a hundi agent's, a person in place of the agent.
  const [nonTrade, setNonTrade] = useState<HundiRow[]>([blankHundi(1)]);
  const [profit, setProfit] = useState<Profit>({ kind: "profit", amount: "", locationId: firstBranch });
  const [restored, setRestored] = useState(false);
  /** The category whose assets are listed on the fixed assets step: one at a time, none to start. */
  const [faOpen, setFaOpen] = useState<string | null>(null);
  const loaded = useRef(false);

  // The draft in this browser: read once after mounting (never during render,
  // or the server's page and the browser's would disagree), saved on change.
  useEffect(() => {
    // Once: a second run (React's dev double mount) would read back the blank rows saved in between.
    if (loaded.current) return;
    try {
      const d = JSON.parse(localStorage.getItem(draftKey) ?? "null") ?? serverDraft?.draft ?? restore;
      if (d && typeof d === "object") {
        if (d.cutover && !fixedCutover && !sharedCutover) setCutover(d.cutover);
        if (d.stock?.length) setStock((d.stock as StockRow[]).map((r) => (r.units && !r.phones ? { ...r, phones: toPhones(r.units), units: undefined } : r)));
        if (d.receivables?.length) setReceivables(d.receivables);
        if (d.payables?.length) setPayables(d.payables);
        if (d.others?.length) setOthers(d.others);
        if (d.hundi?.length) setHundi(d.hundi);
        if (d.nonTrade?.length) setNonTrade(d.nonTrade);
        if (d.profit) setProfit(d.profit);
        setRestored(true);
      }
    } catch { /* a broken draft is ignored */ }
    loaded.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once on mount
  }, []);
  useEffect(() => {
    if (!loaded.current) return;
    try {
      localStorage.setItem(draftKey, JSON.stringify({ cutover, stock, receivables, payables, others, hundi, nonTrade, profit }));
      setRestored(true);
    } catch { /* storage full or off: the screen still works */ }
  }, [cutover, stock, receivables, payables, others, hundi, nonTrade, profit]);
  const startOver = () => {
    localStorage.removeItem(draftKey);
    loaded.current = false;
    setStock([blankStock(1)]); setReceivables([blankPartner(1)]); setPayables([blankPartner(1)]);
    setOthers([blankAccount(1)]); setHundi([blankHundi(1)]); setNonTrade([blankHundi(1)]); setProfit({ kind: "profit", amount: "", locationId: firstBranch });
    setCutover(fixedCutover ?? sharedCutover ?? today.slice(0, 8) + "01");
    setRestored(false); setStep(firstStep);
    setTimeout(() => { loaded.current = true; }, 0);
  };

  // Only what a subledger does not own: stock, customers and suppliers have their own steps.
  // Fixed asset accounts too, when the register brings them in.
  const openable = accounts.filter((a) => !a.is_control && !a.subledger && !fa?.accounts.includes(a.id));
  // The accounts other steps own, each with where its balance goes instead.
  const elsewhere = new Map<string, string>(accounts.flatMap((a): [string, string][] => (
    fa?.accounts.includes(a.id) ? [[a.code.trim().toLowerCase(), "a fixed asset account. Its balance comes from the asset register, in the Fixed assets step"]]
    : a.is_control || a.subledger ? [[a.code.trim().toLowerCase(), "opened in its own step (stock, customers or suppliers), not here"]]
    : [])));
  const stocked = items.filter((i) => i.is_stocked !== false);
  // A map, not a search: a pasted report is thousands of rows, each asking several times a render.
  const itemById = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const itemOf = (id: string) => itemById.get(id);
  const accountOf = (id: string) => accounts.find((a) => a.id === id);
  /** Products just switched from the popup (IMEI, serial number, none); the page's own list catches up on the next load. */
  const trackedNow = useRef(new Map<string, NumberedBy>());
  const isPhone = (id: string) => (trackedNow.current.has(id) ? trackedNow.current.get(id) !== "NONE" : Boolean(itemOf(id)?.tracks_serial));
  const needsImei = (id: string) => (trackedNow.current.get(id) ?? itemOf(id)?.identity) === "IMEI";

  const rowValue = (r: StockRow) => isPhone(r.itemId)
    ? phonesOf(r).filter((p) => p.serial.trim()).reduce((s, p) => s + (p.cost.trim() ? n(p.cost) : n(r.unitCost)), 0)
    : n(r.qty) * n(r.unitCost);
  const stockRows = stock.filter((r) => r.itemId && n(r.qty) > 0);
  const stockValue = useMemo(() => stockRows.reduce((s, r) => s + rowValue(r), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stock, items]);
  const zeroQty = stock.filter((r) => r.itemId && n(r.qty) <= 0).map((r) => itemOf(r.itemId)?.code ?? "");
  const phones = stockRows.filter((r) => isPhone(r.itemId));
  const phoneQty = phones.reduce((s, r) => s + n(r.qty), 0);
  /** Phones with no number yet, frozen when the form opens so a place does not move while its number is typed. */
  const [filling, setFilling] = useState<EmptyPlace[] | null>(null);
  const emptyPlaces = (rs: StockRow[]): EmptyPlace[] => {
    const held = rs.filter((r) => r.itemId && isPhone(r.itemId) && n(r.qty) > 0);
    const some = new Set(held.filter((r) => phonesOf(r).some((p) => p.serial.trim())).map((r) => r.itemId));
    return held.flatMap((r) => slotsOf(r).flatMap((p, index) => (p.serial.trim() ? [] : [{ row: r.key, index, itemId: r.itemId,
      code: itemOf(r.itemId)?.code ?? "", name: itemOf(r.itemId)?.name ?? "", imei: needsImei(r.itemId), cost: p.cost.trim() || r.unitCost, none: !some.has(r.itemId) }])));
  };
  const openFill = () => setFilling(emptyPlaces(stock));
  /** Changes how products are told apart; a counted one keeps its quantity and loses its empty places. */
  const trackBy = async (ids: string[], to: NumberedBy): Promise<string | null> => {
    const res = await trackProductsBy(ids, to);
    if ("error" in res) return res.error;
    for (const id of res.ids) trackedNow.current.set(id, to);
    flushSync(() => setStock((rs) => rs.map((x) => (trackedNow.current.get(x.itemId) === "NONE" ? { ...x, phones: undefined, units: undefined } : x))));
    return null;
  };
  const phoneUnits = phones.reduce((s, r) => s + phonesOf(r).filter((p) => p.serial.trim()).length, 0);
  // Every IMEI on the step, with the items it is under: the same handset twice is refused.
  // IMEI 2 counts too: a second SIM's number is the same handset.
  const imeiAt = new Map<string, string[]>();
  let imeiBad = 0;
  for (const r of stock) if (isPhone(r.itemId)) for (const p of phonesOf(r)) for (const v of [p.serial.trim(), p.imei2.trim()]) {
    if (!v) continue;
    imeiAt.set(v, [...(imeiAt.get(v) ?? []), itemOf(r.itemId)?.code ?? ""]);
    if (needsImei(r.itemId) && imeiProblem(v)) imeiBad++;
  }
  // Already recorded in the books, by the rule the opening posts with: asked
  // as the list settles, so a clash shows while typing, not at Post.
  const imeiKey = [...imeiAt.keys()].sort().join("\n");
  const [taken, setTaken] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!imeiKey) { setTaken(new Set()); return; }
    const t = setTimeout(() => { openingImeisTaken(imeiKey.split("\n")).then((r) => setTaken(new Set(r))).catch(() => {}); }, 600);
    return () => clearTimeout(t);
  }, [imeiKey]);
  const imeiTaken = [...imeiAt.keys()].filter((k) => taken.has(k)).length;
  const [unfolded, setUnfolded] = useState<Set<number>>(new Set());
  /**
   * A long stock list (a pasted report) shows only the rows that need a
   * person: IMEIs to scan, no cost, no item. Which rows those are is taken
   * when the list changes length, so a row being typed into stays in view.
   */
  const stockNeeds = (r: StockRow) => !r.itemId || Boolean(r.choices) || !n(r.qty)
    || (isPhone(r.itemId) ? slotsOf(r).some((p) => !p.serial.trim()) : !n(r.unitCost));
  const [needAt, setNeedAt] = useState<{ len: number; keys: Set<number> } | null>(null);
  if (stock.length > BIG_STOCK && needAt?.len !== stock.length) setNeedAt({ len: stock.length, keys: new Set(stock.filter(stockNeeds).map((r) => r.key)) });
  const [allStock, setAllStock] = useState(false);
  const shownStock = stock.length > BIG_STOCK && !allStock && needAt ? stock.filter((r) => needAt.keys.has(r.key)) : stock;
  const noCost = phones.reduce((c, r) => c + phonesOf(r).filter((p) => p.serial.trim() && !(p.cost.trim() ? n(p.cost) : n(r.unitCost))).length, 0);
  const imeiTwice = [...imeiAt.values()].filter((v) => v.length > 1).length;

  // An advance counts against the side it sits on: a customer's deposit is
  // money we owe back, a supplier prepayment money owed to us.
  const live = (rs: PartnerRow[]) => rs.filter((r) => r.partnerId && n(r.amount));
  const signed = (r: PartnerRow) => (r.advance ? -1 : 1) * n(r.amount);
  const arTotal = live(receivables).reduce((s, r) => s + signed(r), 0);
  const apTotal = live(payables).reduce((s, r) => s + signed(r), 0);
  const otherRows = others.filter((r) => r.accountId && (n(r.debit) || n(r.credit)));
  const othersNet = otherRows.reduce((s, r) => s + n(r.debit) - n(r.credit), 0);
  const profitNet = n(profit.amount) ? (profit.kind === "profit" ? 1 : -1) * n(profit.amount) : 0;
  // Held by an agent is the shop's money (an asset); owed to one, a debt.
  const hundiRows = hundi.filter((r) => r.partnerId && n(r.amount));
  const hundiNet = hundiRows.reduce((s, r) => s + (r.owe ? -1 : 1) * n(r.amount), 0);
  // Owed by a person is an asset (Other Receivables); owed to one, a debt (Other Payables).
  const ntRows = nonTrade.filter((r) => r.partnerId && n(r.amount));
  const ntNet = ntRows.reduce((s, r) => s + (r.owe ? -1 : 1) * n(r.amount), 0);

  // Assets less debts less what is already explained (capital, loans, this
  // year's profit). What is left goes to Opening Balance Equity — stated, not
  // absorbed, because a remainder nobody looked at is how a cutover quietly
  // swallows a mistake.
  const faThrough = openingThrough(cutover);
  const faRows = (fa?.assets ?? []).map((a) => ({ a, at: assetAtCutover(a, cutover) }));
  const faIn = faRows.flatMap((r) => (r.at.kind === "in" ? [{ a: r.a, acc: r.at.accumulated }] : []));
  const faProblems = faRows.flatMap((r) => (r.at.kind === "problem" ? [{ a: r.a, problem: r.at.problem }] : []));
  const faLater = faRows.flatMap((r) => (r.at.kind === "later" ? [r.a] : []));
  const faCost = faIn.reduce((s, r) => s + r.a.cost, 0);
  const faAcc = faIn.reduce((s, r) => s + r.acc, 0);
  const faNbv = faCost - faAcc;
  const faDrafts = fa?.drafts ?? [];

  // The stock part stands alone; the balances count the stock already posted beside them.
  const stockHere = wantStock ? stockValue : part === "BALANCES" ? postedStock ?? 0 : 0;
  const unexplained = stockHere + (wantDebts ? arTotal - apTotal : 0) + (wantRest ? faNbv + othersNet + hundiNet + ntNet - profitNet : 0);

  const asAt = addDays(cutover, -1);
  const lateCut = addDays(cutover, -30);
  const late = live(receivables).filter((r) => !r.advance && r.dueDate && r.dueDate < lateCut).length;
  const dupesIn = (rs: PartnerRow[]) => {
    let c = 0; const seen = new Set<string>();
    for (const r of live(rs)) {
      if (r.advance || !r.reference.trim()) continue;
      const k = `${r.partnerId}|${r.reference.trim().toLowerCase()}`;
      if (seen.has(k)) c += 1; else seen.add(k);
    }
    return c;
  };
  // The rest of what the posting refuses, said on the step it belongs to.
  const lateInvoice = (rs: PartnerRow[]) => live(rs).filter((r) => !r.advance && r.invoiceDate && r.invoiceDate > asAt).length;
  const nobody = (rs: PartnerRow[]) => rs.filter((r) => !r.partnerId && !r.choices?.length && n(r.amount)).length;
  const hasRole = (r: string) => !accountRoles || accountRoles.includes(r);
  const noYear = Boolean(fiscalYears) && /^\d{4}-\d{2}-\d{2}$/.test(asAt) && !fiscalYears!.some((y) => y.start <= asAt && asAt <= y.end);
  // A draft kept from before the register was used can still hold one.
  const faTyped = otherRows.filter((r) => fa?.accounts.includes(r.accountId)).length;
  const fcMissing = otherRows.filter((r) => accountOf(r.accountId)?.currency && !(n(r.fc) > 0)).length;
  // The same rule the posting enforces: opening figures sit on the day before
  // the start, so a posted document dated earlier would be counted twice.
  const before = early.filter((d) => d.date < cutover);
  const beforeNote = before.length > 0 && (
    <>
      {before.length === early.length && early.length >= 50 ? "50 or more" : before.length} posted
      document{before.length === 1 ? " is" : "s are"} dated before {nice(cutover)}:{" "}
      {before.slice(0, 3).map((d, i) => (
        <span key={d.id}>{i > 0 && ", "}<Link href={`/documents/${d.id}`}>{d.doc_no}</Link> ({nice(d.date)}{d.memo ? `, ${d.memo}` : ""})</span>
      ))}
      {before.length > 3 && ` and ${before.length - 3} more`}.
      {" "}{before.length === 1 ? "It" : "They"} would count twice next to the opening figures. Choose a start date on or before {nice(before[0].date)}.
    </>
  );

  const lineCount = (wantStock ? stockRows.length : 0) + (wantDebts ? live(receivables).length + live(payables).length : 0)
    + (wantRest ? faIn.length + otherRows.length + hundiRows.length + ntRows.length + (profitNet ? 1 : 0) : 0);

  // Each part sends only its own lines and keeps only its own draft (0287).
  // The sheet's selling prices, one per product, checked against what the branch charges when the review opens.
  // One per product and price level; the sale price has no level id.
  const sheetPrices = useMemo(() => {
    const first = new Map<string, { itemId: string; price: number; levelId?: string }>();
    for (const r of wantStock ? stock.filter((x) => x.itemId && n(x.qty) > 0) : []) {
      for (const [levelId, v] of [["", r.salePrice] as const, ...Object.entries(r.levelPrices ?? {})]) {
        if (n(v) > 0 && !first.has(`${r.itemId}|${levelId}`)) first.set(`${r.itemId}|${levelId}`, { itemId: r.itemId, price: n(v), ...(levelId ? { levelId } : {}) });
      }
    }
    return [...first.values()];
  }, [stock, wantStock]);
  const [priceCheck, setPriceCheck] = useState<Awaited<ReturnType<typeof checkOpeningPrices>> | "failed">(null);
  const [priceTo, setPriceTo] = useState<PriceTo | null>(null);
  const checkPrices = step === REVIEW && sheetPrices.length > 0;
  useEffect(() => {
    if (!checkPrices) return;
    let off = false;
    setPriceCheck(null);
    checkOpeningPrices(branchId, sheetPrices).then((r) => {
      if (off) return;
      setPriceCheck(r ?? "failed"); setPriceTo((was) => (r ? (was && r.to.includes(was) ? was : r.to[0]) : "NONE"));
    }).catch(() => { if (!off) { setPriceCheck("failed"); setPriceTo("NONE"); } });
    return () => { off = true; };
  }, [checkPrices, sheetPrices, branchId]);
  const payload = {
    prices: sheetPrices.length && priceTo && priceTo !== "NONE" ? { to: priceTo, list: sheetPrices } : null,
    part: part === "ADD" ? undefined : part,
    cutoverDate: cutover,
    stock: (wantStock ? stockRows : []).map((r) => ({
      itemId: r.itemId, locationId: r.locationId, qty: n(r.qty), unitCost: n(r.unitCost),
      units: isPhone(r.itemId)
        ? phonesOf(r).filter((p) => p.serial.trim()).map((p) => ({ serial: p.serial.trim(), imei2: p.imei2.trim() || null, unitCost: p.cost.trim() ? n(p.cost) : null }))
        : undefined,
    })),
    receivables: (wantDebts ? live(receivables) : []).map((r) => ({
      partnerId: r.partnerId, reference: r.reference, amount: n(r.amount),
      dueDate: r.advance ? null : r.dueDate || null, invoiceDate: r.advance ? null : r.invoiceDate || null,
      advance: r.advance, locationId: r.locationId || null,
    })),
    payables: (wantDebts ? live(payables) : []).map((r) => ({
      partnerId: r.partnerId, reference: r.reference, amount: n(r.amount),
      dueDate: r.advance ? null : r.dueDate || null, invoiceDate: r.advance ? null : r.invoiceDate || null,
      advance: r.advance, locationId: r.locationId || null,
    })),
    accounts: (wantRest ? otherRows : []).map((r) => ({
      accountId: r.accountId, amount: n(r.debit) - n(r.credit),
      fcAmount: accountOf(r.accountId)?.currency ? n(r.fc) : null,
      locationId: r.locationId || null,
    })),
    hundi: (wantRest ? hundiRows : []).map((r) => ({ agentId: r.partnerId, amount: (r.owe ? -1 : 1) * n(r.amount), locationId: r.locationId || firstBranch })),
    nonTrade: (wantRest ? ntRows : []).map((r) => ({ partnerId: r.partnerId, amount: (r.owe ? -1 : 1) * n(r.amount), locationId: r.locationId || firstBranch })),
    profitToDate: wantRest && profitNet ? { amount: profitNet, locationId: profit.locationId || firstBranch } : null,
    fixedAssets: wantRest && faIn.length > 0,
    // Kept on the batch, so an undone opening comes back as it was typed.
    draft: part === "STOCK" ? { cutover, stock }
      : part === "BALANCES" ? { cutover, receivables, payables, others, hundi, nonTrade, profit }
      : part === "ADD" ? { receivables: live(receivables), payables: live(payables) }
      : { cutover, stock, receivables, payables, others, hundi, nonTrade, profit },
    branchId,
  };
  // Saved for the owner (0285): the branch admin's entries, seen from any computer.
  const [saving, startSave] = useTransition();
  const [savedNote, setSavedNote] = useState(serverDraft?.savedAt ? `Draft saved ${serverDraft.savedAt}` : "");
  const saveDraft = () => branchId && (part === "STOCK" || part === "BALANCES") && startSave(async () => {
    const r = await saveOpeningDraft(branchId, payload.draft, part);
    setSavedNote(r.ok ? `Draft saved ${r.savedAt}${canPost ? "" : ". The owner can review and post it."}` : r.error);
  });

  const add = <T,>(set: React.Dispatch<React.SetStateAction<T[]>>, blank: (k: number) => T) =>
    set((rs) => [...rs, blank(Math.max(0, ...rs.map((r) => (r as { key: number }).key)) + 1)]);
  const drop = <T extends { key: number }>(set: React.Dispatch<React.SetStateAction<T[]>>, key: number) =>
    set((rs) => (rs.length <= 1 ? rs : rs.filter((r) => r.key !== key)));
  /** Pasted rows go after the typed ones, and take the place of untouched blanks. */
  const merge = <T extends { key: number }>(
    set: React.Dispatch<React.SetStateAction<T[]>>, blank: (r: T) => boolean, fresh: Omit<T, "key">[],
  ) => set((rs) => {
    let k = Math.max(0, ...rs.map((r) => r.key));
    const next = [...rs.filter((r) => !blank(r)), ...fresh.map((f) => ({ ...f, key: ++k }) as T)];
    return next.length ? next : rs;
  });
  /** merge, minus rows already on the list (same key): pasting a sheet twice adds nothing twice. Returns how many were skipped. */
  const mergeNew = <T extends { key: number }>(
    set: React.Dispatch<React.SetStateAction<T[]>>, current: T[], blank: (r: T) => boolean, fresh: Omit<T, "key">[],
    keyOf: (r: Omit<T, "key">) => string,
  ) => {
    const have = new Set(current.filter((r) => !blank(r)).map(keyOf).filter(Boolean));
    const take = fresh.filter((f) => { const k = keyOf(f); if (!k) return true; if (have.has(k)) return false; have.add(k); return true; });
    merge(set, blank, take);
    return { added: take.length, existed: fresh.length - take.length };
  };
  const update = <T extends { key: number }>(set: React.Dispatch<React.SetStateAction<T[]>>, key: number, patch: Partial<T>) =>
    set((rs) => rs.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  /** A pasted row whose name matched several: only those, each with what tells them apart. */
  const choose = (ids: string[], list: Named[], what: string, pick: (id: string) => void) => {
    const opts = ids.map((id) => list.find((x) => x.id === id)).filter(Boolean) as Named[];
    return (
      <select className="ob-choose" value="" aria-label={`Choose which ${what}`} title={`${opts.length} share this name: choose by code. Pasting the sheet with its Item code column needs no choosing.`}
              onChange={(e) => e.target.value && pick(e.target.value)}>
        <option value="" data-hint>Choose which {opts[0]?.name ?? what}…</option>
        {opts.map((x) => (
          <option key={x.id} value={x.id}>{[x.code, x.barcode !== x.code && x.barcode, x.name, x.township, x.phone].filter(Boolean).join(" · ")}</option>
        ))}
      </select>
    );
  };

  // Hundi agents only where the shop has some (owner, 2026-12-16): a shop without them never sees the step.
  const shown = STEPS.map((_, i) => i).filter((i) => inPart(STEPS[i]) && (STEPS[i] !== "Hundi agents" || agents.length > 0 || hundiRows.length > 0));
  const stepName = (i: number) => (i === REVIEW && part === "ADD" ? "Review & add" : STEPS[i]);
  const prev = shown[shown.indexOf(step) - 1], next = shown[shown.indexOf(step) + 1];
  const go = (i: number) => { setStep(i); setMode("rows"); setConfirming(false); };
  const many = branches.length > 1;
  const branchSelect = (value: string, onChange: (v: string) => void) => (
    <select value={value} aria-label="Branch" onChange={(e) => onChange(e.target.value)}>
      {branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
    </select>
  );

  const rowsNote = (count: number, total: number, word = "row") =>
    count ? `${count} ${word}${count === 1 ? "" : "s"} · ${money(total)}` : "Not started";
  const stepNote = [
    `${nice(cutover)} · figures as at ${nice(asAt)}`,
    stockRows.length
      ? `${stockRows.length} item${stockRows.length === 1 ? "" : "s"}${phoneQty ? ` · ${phoneQty} phones` : ""} · ${money(stockValue)}`
      : "Not started",
    rowsNote(live(receivables).length, arTotal),
    rowsNote(live(payables).length, apTotal),
    agents.length ? rowsNote(hundiRows.length, hundiNet) : "No agents",
    people.length ? rowsNote(ntRows.length, ntNet) : "Nobody marked Non-trade",
    !fa ? "Module off" : faIn.length ? `${faIn.length} asset${faIn.length === 1 ? "" : "s"} · ${money(faNbv)}` : "None registered",
    rowsNote(otherRows.length + (profitNet ? 1 : 0), othersNet - profitNet, "line"),
    part === "ADD" ? `Dated ${nice(asAt)}` : "Posted once",
  ];
  const stepDone = [true, stockRows.length > 0, live(receivables).length > 0, live(payables).length > 0, hundiRows.length > 0, ntRows.length > 0,
    faIn.length > 0 && faProblems.length === 0, otherRows.length > 0 || profitNet !== 0, false];

  // Pasted by a shared name: nothing is guessed, a person picks (2026-12-13).

  /** step: the step it belongs to, which shows it at the top and is marked in the list of steps. */
  type Check = { tone: "ok" | "warn" | "bad" | "todo"; text: React.ReactNode; step?: number };
  const S = (t: (typeof STEPS)[number]) => STEPS.indexOf(t);
  const s_ = (k: number) => (k === 1 ? "" : "s");
  const partnerChecks = (rs: PartnerRow[], who: "Customer" | "Supplier", role: string): (Check | null)[] => {
    const step = S(who === "Customer" ? "Customers" : "Suppliers"), w = who.toLowerCase();
    const un = rs.filter((r) => r.choices?.length).length, d = dupesIn(rs), li = lateInvoice(rs), nb = nobody(rs);
    return [
      un ? { tone: "bad", step, text: `${un} pasted row${un === 1 ? " needs" : "s need"} a choice: the name belongs to more than one ${w}` } : null,
      d ? { tone: "bad", step, text: `${d} invoice${d === 1 ? " is" : "s are"} entered twice for the same ${w}` } : null,
      li ? { tone: "bad", step, text: `${li} invoice date${li === 1 ? " is" : "s are"} after ${nice(asAt)}: an opening invoice is dated on or before it` } : null,
      nb ? { tone: "warn", step, text: `${nb} row${nb === 1 ? " has" : "s have"} an amount but no ${w}, and will be left out` } : null,
      live(rs).some((r) => r.advance) && !hasRole(role)
        ? { tone: "bad", step, text: <>No {w} advances account is set, for the deposits. Set it under <Link href="/settings/accounts">Settings</Link>.</> } : null,
    ];
  };
  const stockUnchosen = stock.filter((r) => r.choices?.length).length;
  const hundiUnchosen = hundi.filter((r) => r.choices?.length).length;
  const ntUnchosen = nonTrade.filter((r) => r.choices?.length).length;
  const checks: Check[] = [
    beforeNote ? { tone: "bad", step: 0, text: beforeNote } : null,
    noYear ? { tone: "bad", step: 0, text: <>No fiscal year covers {nice(asAt)}, the day the opening figures sit on. Open one under <Link href="/finance/year-end">Year end</Link>, or choose another start date.</> } : null,
    !hasRole("OPENING_BALANCE_EQUITY") ? { tone: "bad", step: 0, text: <>No Opening Balance Equity account is set. Set it under <Link href="/settings/accounts">Settings</Link>.</> } : null,
    stockUnchosen ? { tone: "bad", step: S("Stock"), text: `${stockUnchosen} pasted row${stockUnchosen === 1 ? " needs" : "s need"} a choice: the sheet's code and name are different items, or items share the name. Choose the item on each red row, or remove it with ×` } : null,
    phoneQty === 0 ? null
      : phoneUnits === phoneQty ? { tone: "ok", step: S("Stock"), text: `Every phone has its IMEI or serial number (${phoneUnits} of ${phoneQty})` }
      : { tone: "bad", step: S("Stock"), text: <>{phoneQty - phoneUnits} phone{s_(phoneQty - phoneUnits)} still {phoneQty - phoneUnits === 1 ? "needs" : "need"} an IMEI or serial number ({phoneUnits} of {phoneQty}) {" "}<button type="button" className="ghost tiny ob-fill" onClick={openFill}>Fill in the numbers</button></> },
    zeroQty.length ? { tone: "warn", step: S("Stock"), text: `${zeroQty.slice(0, 5).join(", ")}${zeroQty.length > 5 ? ` and ${zeroQty.length - 5} more` : ""}: on the list with no quantity, so left out of the opening. Type the quantity, paste the stock sheet again, or remove the row with ×` } : null,
    noCost ? { tone: "warn", step: S("Stock"), text: `${noCost} phone${noCost === 1 ? " has" : "s have"} no cost: give a unit cost or the phone's own` } : null,
    imeiTwice ? { tone: "bad", step: S("Stock"), text: `${imeiTwice} IMEI${imeiTwice === 1 ? " is" : "s are"} entered twice` } : null,
    imeiTaken ? { tone: "bad", step: S("Stock"), text: `${imeiTaken} IMEI${imeiTaken === 1 ? " is" : "s are"} already recorded in the system` } : null,
    imeiBad ? { tone: "bad", step: S("Stock"), text: `${imeiBad} IMEI${imeiBad === 1 ? " is" : "s are"} not 15 digits` } : null,
    ...partnerChecks(receivables, "Customer", "CUSTOMER_ADVANCE"),
    ...partnerChecks(payables, "Supplier", "SUPPLIER_ADVANCE"),
    hundiUnchosen ? { tone: "bad", step: S("Hundi agents"), text: `${hundiUnchosen} pasted row${hundiUnchosen === 1 ? " needs" : "s need"} a choice: the name belongs to more than one agent` } : null,
    hundiRows.length && !(hasRole("HUNDI_ADVANCE") && hasRole("HUNDI_PAYABLE"))
      ? { tone: "bad", step: S("Hundi agents"), text: <>No Hundi Advance or Hundi Payable account is set. Set them under <Link href="/settings/accounts">Settings</Link>.</> } : null,
    ntUnchosen ? { tone: "bad", step: S("Other receivables & payables"), text: `${ntUnchosen} pasted row${ntUnchosen === 1 ? " needs" : "s need"} a choice: the name belongs to more than one person` } : null,
    ntRows.length && !(hasRole("NON_TRADE_RECEIVABLE") && hasRole("NON_TRADE_PAYABLE"))
      ? { tone: "bad", step: S("Other receivables & payables"), text: <>No Other Receivables or Other Payables account is set. Set them under <Link href="/settings/accounts">Settings</Link>.</> } : null,
    faTyped ? { tone: "bad", step: S("Cash, bank & others"), text: `${faTyped} line${faTyped === 1 ? " is a" : "s are"} fixed asset account${faTyped === 1 ? "" : "s"}: the asset register brings those in (Fixed assets step). Take ${faTyped === 1 ? "it" : "them"} out here` } : null,
    fcMissing ? { tone: "bad", step: S("Cash, bank & others"), text: `${fcMissing} foreign cash line${fcMissing === 1 ? " needs" : "s need"} the foreign amount` } : null,
    profitNet && !hasRole("RETAINED_EARNINGS")
      ? { tone: "bad", step: S("Cash, bank & others"), text: <>No retained earnings account is set, for this year&rsquo;s profit. Set it under <Link href="/settings/accounts">Settings</Link>.</> } : null,
    faProblems.length ? { tone: "bad", step: S("Fixed assets"), text: `${faProblems.length} fixed asset${faProblems.length === 1 ? " has" : "s have"} depreciation past ${monthLabel(faThrough)}` } : null,
    faDrafts.length ? { tone: "warn", step: S("Fixed assets"), text: `${faDrafts.length} draft asset${faDrafts.length === 1 ? " is" : "s are"} left out until activated` } : null,
    late ? { tone: "warn", step: S("Customers"), text: `${late} customer debt${late === 1 ? " is" : "s are"} over 30 days late on ${nice(asAt)}` } : null,
    !live(payables).length && part !== "ADD" ? { tone: "todo", step: S("Suppliers"), text: "No supplier balances yet" } : null,
    !otherRows.length ? { tone: "todo", step: S("Cash, bank & others"), text: "No cash or bank balances yet" } : null,
    Math.abs(unexplained) >= 1 && (otherRows.length || profitNet)
      ? { tone: "warn", step: S("Cash, bank & others"), text: <>{money(Math.abs(unexplained))} of net worth is not explained. Add capital and this year&rsquo;s profit.</> }
      : null,
    { tone: "todo", step: S("Stock"), text: <>Count stock as at {nice(asAt)}. Add back items sold since, leave out items bought since.</> },
    { tone: "todo", step: S("Stock"), text: "Include phones away from the shop: at a supplier for warranty, with a courier, and trade-ins." },
    consignmentHref ? { tone: "todo", step: S("Stock"), text: <>Other people&rsquo;s goods are not your stock. Record them as a <Link href={consignmentHref}>consignment receipt</Link> dated {nice(cutover)}.</> } : null,
  ].filter((c): c is Check => Boolean(c) && (c!.step == null || shown.includes(c!.step)));
  const blocking = checks.some((c) => c.tone === "bad");
  const badAt = STEPS.map((_, i) => checks.filter((c) => c.step === i && c.tone === "bad").length);
  const here = checks.filter((c) => c.step === step && (c.tone === "bad" || c.tone === "warn"));

  const detail = invoiceDetail || [...receivables, ...payables].some((r) => r.reference || r.invoiceDate || r.dueDate);
  const partnerStep = (who: "Customer" | "Supplier") => {
    const isC = who === "Customer";
    // Lump sum or invoice by invoice (owner, 2026-12-16: handle both). Invoices
    // already typed keep "Each invoice" on: hiding them would hide figures.
    const detailSwitch = (
      <div className="ob-pad" style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", paddingBottom: 0 }}>
        <div className="ob-seg" role="radiogroup" aria-label="How balances are entered">
          {([[false, `Lump sum per ${who.toLowerCase()}`], [true, "Each invoice"]] as const).map(([v, label]) => (
            <button key={label} type="button" role="radio" aria-checked={detail === v} className={detail === v ? "on" : ""}
                    disabled={!v && detail && !invoiceDetail} title={!v && detail && !invoiceDetail ? "Some rows have invoice details" : undefined}
                    onClick={() => setInvoiceDetail(v)}>{label}</button>
          ))}
        </div>
        <span className="page-sub">{detail
          ? "Invoice no., invoice date and due date per row, so ageing starts right."
          : `One balance per ${who.toLowerCase()}. Choose Each invoice to age them by invoice dates.`}</span>
      </div>
    );
    const rows = isC ? receivables : payables;
    const set = isC ? setReceivables : setPayables;
    const list = isC ? customers : suppliers;
    const owes = isC ? "Owes you" : "You owe";
    const ahead = isC ? "Paid you in advance" : "You paid in advance";
    if (mode === "paste") {
      return (
        <>
        {detailSwitch}
        <PasteArea done={() => setMode("rows")} key={detail ? "detail" : "plain"}
          columns={detail
            ? [`${who} code or name`, "Invoice no.", "Invoice date", "Due date", "Amount (negative for advance)", ...(many ? ["Branch code"] : [])]
            : [`${who} code or name`, "Amount (negative for advance)", ...(many ? ["Branch code"] : [])]}
          onAdd={(text) => {
            // Balance only: the same reader, with the invoice columns left blank.
            const full = detail ? text : text.split(/\r?\n/).map((l) => {
              const c = l.includes("\t") ? l.split("\t") : l.split(",");
              return l.trim() ? [c[0] ?? "", "", "", "", c[1] ?? "", c[2] ?? ""].join("\t") : l;
            }).join("\n");
            const r = parsePartnerPaste(full, list, branches, firstBranch);
            const m = mergeNew(set, isC ? receivables : payables, (x) => !x.partnerId && !x.choices, r.rows,
              (x) => x.partnerId ? [x.partnerId, x.reference.trim().toLowerCase(), x.amount, x.locationId].join("|") : "");
            return { errors: r.errors, ...m };
          }} />
        </>
      );
    }
    return (
      <>
      {detailSwitch}
      <div className="tablewrap">
        <table className="ob-table">
          <thead>
            <tr>
              <th>{who}</th><th>Kind</th>{detail && <><th title="The number in your old books">Invoice no.</th><th>Invoice date</th><th>Due date</th></>}
              {many && <th>Branch</th>}
              <th className="r">Amount</th><th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const lateRow = isC && !r.advance && r.dueDate && r.dueDate < lateCut;
              return (
                <tr key={r.key}>
                  <td className="ob-wide">
                    {r.choices ? choose(r.choices, list, who.toLowerCase(),
                      (id) => update(set, r.key, { partnerId: id, choices: undefined })) : <>
                    {/* Type a name, code or phone: hundreds of customers do not fit a dropdown. */}
                    <PartnerPicker partners={list} value={r.partnerId} required={false}
                      id={`ob-${isC ? "c" : "s"}-${r.key}`} name={`ob_${isC ? "c" : "s"}_${r.key}`}
                      placeholder={`Type a ${who.toLowerCase()} name, code or phone…`}
                      onPick={(id) => update(set, r.key, { partnerId: id })} />
                    </>}
                  </td>
                  <td className="ob-kind">
                    <select value={r.advance ? "1" : ""} aria-label="Kind" className={r.advance ? "ob-adv" : undefined}
                            onChange={(e) => update(set, r.key, { advance: e.target.value === "1" })}>
                      <option value="">{owes}</option>
                      <option value="1">{ahead}</option>
                    </select>
                  </td>
                  {detail && <><td>
                    <input type="text" value={r.reference} aria-label="Invoice no." title="The number in your old books"
                           placeholder={r.advance ? "optional" : "e.g. INV-8842"}
                           onChange={(e) => update(set, r.key, { reference: e.target.value })} />
                  </td>
                  <td>
                    <input type="date" value={r.invoiceDate} disabled={r.advance} max={asAt} aria-label="Invoice date"
                           onChange={(e) => update(set, r.key, { invoiceDate: e.target.value })} />
                  </td>
                  <td>
                    <input type="date" value={r.dueDate} disabled={r.advance} aria-label="Due date"
                           title="No due date: invoice date plus their credit days"
                           onChange={(e) => update(set, r.key, { dueDate: e.target.value })} />
                    {lateRow && <span className="ob-late">late on {nice(asAt)}</span>}
                  </td></>}
                  {many && <td>{branchSelect(r.locationId, (v) => update(set, r.key, { locationId: v }))}</td>}
                  <td className="r ob-num">
                    <MoneyInput value={r.amount} aria-label="Amount" className="r"
                           onChange={(e) => update(set, r.key, { amount: e.target.value })} />
                  </td>
                  <td><button type="button" className="ghost tiny" aria-label="Remove row" onClick={() => drop(set, r.key)}>×</button></td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={(many ? 3 : 2) + (detail ? 3 : 0)}>
                <button type="button" className="ghost tiny" onClick={() => add(set, blankPartner)}>+ Add {who.toLowerCase()}</button>
              </td>
              <td className="r m">{money(isC ? arTotal : apTotal)}</td><td />
            </tr>
          </tfoot>
        </table>
      </div>
      </>
    );
  };

  const hundiStep = () => {
    if (!agents.length) {
      return (
        <div className="ob-pad">
          <p className="hint">No hundi agent yet. Add each agent who holds money for you, or whom you owe, then come back. None? Skip this step.</p>
          <div className="ob-fa-acts"><Link className="btn ghost" href="/partners/new?role=hundi">Add agent</Link></div>
        </div>
      );
    }
    if (mode === "paste") {
      return (
        <PasteArea done={() => setMode("rows")}
          columns={["Agent code or name", "Amount (negative if you owe the agent)", ...(many ? ["Branch code"] : [])]}
          onAdd={(text) => {
            const r = parseHundiPaste(text, agents, branches, firstBranch);
            const m = mergeNew(setHundi, hundi, (x) => !x.partnerId && !x.choices, r.rows,
              (x) => x.partnerId ? [x.partnerId, x.amount, x.owe, x.locationId].join("|") : "");
            return { errors: r.errors, ...m };
          }} />
      );
    }
    return (
      <div className="tablewrap">
        <table className="ob-table">
          <thead>
            <tr><th>Agent</th><th>Kind</th>{many && <th>Branch</th>}<th className="r">Amount</th><th /></tr>
          </thead>
          <tbody>
            {hundi.map((r) => (
              <tr key={r.key}>
                <td className="ob-wide">
                  {r.choices ? choose(r.choices, agents, "agent", (id) => update(setHundi, r.key, { partnerId: id, choices: undefined })) : (
                    <select value={r.partnerId} aria-label="Agent" onChange={(e) => update(setHundi, r.key, { partnerId: e.target.value })}>
                      <option value="" data-hint>Choose an agent…</option>
                      {agents.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
                    </select>
                  )}
                </td>
                <td className="ob-kind">
                  <select value={r.owe ? "1" : ""} aria-label="Kind" className={r.owe ? "ob-adv" : undefined}
                          onChange={(e) => update(setHundi, r.key, { owe: e.target.value === "1" })}>
                    <option value="">Holds for you</option>
                    <option value="1">You owe the agent</option>
                  </select>
                </td>
                {many && <td>{branchSelect(r.locationId, (v) => update(setHundi, r.key, { locationId: v }))}</td>}
                <td className="r ob-num">
                  <MoneyInput value={r.amount} aria-label="Amount" className="r"
                         onChange={(e) => update(setHundi, r.key, { amount: e.target.value })} />
                </td>
                <td><button type="button" className="ghost tiny" aria-label="Remove row" onClick={() => drop(setHundi, r.key)}>×</button></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={many ? 3 : 2}>
                <button type="button" className="ghost tiny" onClick={() => add(setHundi, blankHundi)}>+ Add agent</button>
              </td>
              <td className="r m">{money(hundiNet)}</td><td />
            </tr>
          </tfoot>
        </table>
      </div>
    );
  };

  // Other receivables and payables (0290): one row per person, owed either way.
  const nonTradeStep = () => {
    if (!people.length) {
      return (
        <div className="ob-pad">
          <p className="hint">Nobody is marked Non-trade yet. Add each person who owes you, or whom you owe, outside buying and selling (a loan, a deposit, a bill they paid for you), then come back. None? Skip this step.</p>
          <div className="ob-fa-acts"><Link className="btn ghost" href="/partners/new?role=non-trade">Add person</Link></div>
        </div>
      );
    }
    if (mode === "paste") {
      return (
        <PasteArea done={() => setMode("rows")}
          columns={["Partner code or name", "Amount (negative if you owe them)", ...(many ? ["Branch code"] : [])]}
          onAdd={(text) => {
            const r = parseHundiPaste(text, people, branches, firstBranch, "Non-trade partner");
            const m = mergeNew(setNonTrade, nonTrade, (x) => !x.partnerId && !x.choices, r.rows,
              (x) => x.partnerId ? [x.partnerId, x.amount, x.owe, x.locationId].join("|") : "");
            return { errors: r.errors, ...m };
          }} />
      );
    }
    return (
      <div className="tablewrap">
        <table className="ob-table">
          <thead>
            <tr><th>Person</th><th>Kind</th>{many && <th>Branch</th>}<th className="r">Amount</th><th /></tr>
          </thead>
          <tbody>
            {nonTrade.map((r) => (
              <tr key={r.key}>
                <td className="ob-wide">
                  {r.choices ? choose(r.choices, people, "person", (id) => update(setNonTrade, r.key, { partnerId: id, choices: undefined })) : (
                    <select value={r.partnerId} aria-label="Person" onChange={(e) => update(setNonTrade, r.key, { partnerId: e.target.value })}>
                      <option value="" data-hint>Choose a person…</option>
                      {people.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}
                    </select>
                  )}
                </td>
                <td className="ob-kind">
                  <select value={r.owe ? "1" : ""} aria-label="Kind" className={r.owe ? "ob-adv" : undefined}
                          onChange={(e) => update(setNonTrade, r.key, { owe: e.target.value === "1" })}>
                    <option value="">Owes you</option>
                    <option value="1">You owe them</option>
                  </select>
                </td>
                {many && <td>{branchSelect(r.locationId, (v) => update(setNonTrade, r.key, { locationId: v }))}</td>}
                <td className="r ob-num">
                  <MoneyInput value={r.amount} aria-label="Amount" className="r"
                         onChange={(e) => update(setNonTrade, r.key, { amount: e.target.value })} />
                </td>
                <td><button type="button" className="ghost tiny" aria-label="Remove row" onClick={() => drop(setNonTrade, r.key)}>×</button></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={many ? 3 : 2}>
                <button type="button" className="ghost tiny" onClick={() => add(setNonTrade, blankHundi)}>+ Add person</button>
              </td>
              <td className="r m">{money(ntNet)}</td><td />
            </tr>
          </tfoot>
        </table>
      </div>
    );
  };

  const faStep = () => {
    if (!fa) {
      return <div className="ob-pad"><p className="hint">Fixed Assets is not on for this shop. Enter asset balances under Cash, bank &amp; others.</p></div>;
    }
    const through = monthLabel(faThrough);
    if (faRows.length === 0 && faDrafts.length === 0) {
      return (
        <div className="ob-pad ob-fa-empty">
          <span className="fpx-ring"><Landmark size={18} aria-hidden="true" /></span>
          <strong>No assets registered yet</strong>
          <p className="hint">Register each asset with what it cost and its depreciation before {nice(cutover)}. They then come in here by themselves. No fixed assets? Skip this step.</p>
          <div className="ob-fa-acts">
            <Link className="btn" href="/fixed-assets/new">Add asset</Link>
            <Link className="btn ghost" href="/fixed-assets/import">Import from Excel</Link>
          </div>
        </div>
      );
    }
    const groupOf = (a: OpeningAsset) => `${a.categoryId}|${a.branchId}`;
    const groups = new Map<string, { key: string; category: string; branch: string; n: number; cost: number; acc: number }>();
    for (const { a, acc } of faIn) {
      const k = groupOf(a);
      const g = groups.get(k) ?? { key: k, category: a.category, branch: a.branch, n: 0, cost: 0, acc: 0 };
      g.n += 1; g.cost += a.cost; g.acc += acc;
      groups.set(k, g);
    }
    const nbv = short(faNbv), cost = short(faCost), dep = short(faAcc);
    const open = faOpen ? groups.get(faOpen) ?? null : null;
    const look = faProblems.length + faDrafts.length;
    return (
      <div className="fpx ob-fa">
        <section className="fpx-figs ob-fa-figs" aria-label="Fixed assets in the opening">
          <div className="fpx-cell hero">
            <Link href="/fixed-assets/register" className="fpx-card">
              <span>
                <span className="fpx-ico"><Landmark size={16} aria-hidden="true" /></span>
                <span className="fpx-label">Net book value</span>
              </span>
              <span>
                <b className="fpx-big">{nbv.v}<small>{nbv.u}</small></b>
                <span className="fpx-sub">MMK · {money(faNbv)}</span>
                <span className="fpx-sub">On {nice(asAt)}</span>
              </span>
            </Link>
            <Link href="/fixed-assets/register" className="fpx-go" aria-label="Open the asset register"><ArrowUpRight size={15} aria-hidden="true" /></Link>
          </div>
          <FaCard href="/fixed-assets/register" label="Open the asset register">
            <span className="fpx-label">Bought before {nice(cutover)}</span>
            <span><b className="fpx-num">{faIn.length}</b>
              <span className="fpx-sub">{groups.size} group{groups.size === 1 ? "" : "s"}{faLater.length ? ` · ${faLater.length} bought from ${nice(cutover)} on, not in this opening` : ""}</span></span>
          </FaCard>
          <FaCard href="/fixed-assets/register" label="Open the asset register">
            <span className="fpx-label">Cost</span>
            <span><b className="fpx-num">{cost.v}</b><small>{cost.u}</small><span className="fpx-sub">MMK · {money(faCost)}</span></span>
          </FaCard>
          <FaCard href="/fixed-assets/reports" label="Open depreciation reports">
            <span className="fpx-label">Accumulated depreciation</span>
            <span><b className="fpx-num">{dep.v}</b><small>{dep.u}</small><span className="fpx-sub">MMK · {money(faAcc)} · to {through}</span></span>
          </FaCard>
          <FaCard href="/fixed-assets/register" label="Assets that need a look" tone={look ? "warn" : undefined}>
            <span className="fpx-label">Need a look</span>
            <span className="fpx-row"><b className="fpx-num">{look}</b>
              {look === 0 ? <span className="fpx-ok">All clear</span> : <span className="fpx-sub">{faProblems.length} to correct · {faDrafts.length} draft</span>}</span>
          </FaCard>
        </section>

        {groups.size > 0 && (
          <div className="fa-mgr-grid ob-fa-groups">
            {[...groups.values()].map((g) => (
              <button key={g.key} type="button" className={`fa-mgr-card${faOpen === g.key ? " on" : ""}`}
                      aria-expanded={faOpen === g.key} onClick={() => setFaOpen((o) => (o === g.key ? null : g.key))}>
                <span className="ob-fa-cat">{g.category}{many ? ` · ${g.branch}` : ""}</span>
                <strong>{money(g.cost - g.acc)}</strong>
                <small>Cost {money(g.cost)} · accumulated depreciation {money(g.acc)}</small>
                <span className="fa-pill posted">{g.n} asset{g.n === 1 ? "" : "s"} · {faOpen === g.key ? "hide" : "show"}</span>
              </button>
            ))}
          </div>
        )}

        {(faProblems.length > 0 || faDrafts.length > 0 || faLater.length > 0) && (
          <ul className="ob-fa-issues">
            {faProblems.map(({ a, problem }) => (
              <li key={a.id} className="bad"><Link href={`/fixed-assets/${a.id}`}>{a.code} · {a.name}</Link>: {problem}. Correct it in the register.</li>
            ))}
            {faDrafts.map((d) => (
              <li key={d.id}><Link href={`/fixed-assets/${d.id}`}>{d.code} · {d.name}</Link> is a draft. Give it a date in service and activate it to bring it in.</li>
            ))}
            {faLater.length > 0 && (
              <li>Not in this opening, because the register says {faLater.length === 1 ? "it was" : "they were"} bought on or after {nice(cutover)}:{" "}
                {faLater.map((a, i) => <span key={a.id}>{i > 0 && ", "}<Link href={`/fixed-assets/${a.id}/edit`}>{a.code} · {a.name}</Link> ({nice(a.acquired)})</span>)}.
                If the shop already had {faLater.length === 1 ? "it" : "one of them"} before that day, open it and correct the bought date. If not, post its purchase.</li>
            )}
          </ul>
        )}

        {open && (
          <div className="tablewrap">
            <table className="ob-table ob-fa-table">
              <thead>
                <tr><th>{open.category}{many ? ` · ${open.branch}` : ""}</th><th>Worked out from</th>
                  <th className="r">Cost</th><th className="r">Accumulated depreciation</th><th className="r">Book value</th></tr>
              </thead>
              <tbody>
                {faIn.filter(({ a }) => groupOf(a) === open.key).map(({ a, acc }) => {
                  const after = a.months.filter(([m]) => m <= faThrough).length;
                  const how = a.carried
                    ? `Your figure to ${monthLabel(a.carried.through)}${after ? ` + ${after} month${after === 1 ? "" : "s"}` : ""}`
                    : after ? `${after} month${after === 1 ? "" : "s"} by its schedule` : "Starts after the opening";
                  return (
                    <tr key={a.id}>
                      <td><Link href={`/fixed-assets/${a.id}`} className="ob-fa-name">{a.code}</Link> {a.name}</td>
                      <td className="ob-fa-how">{how}</td>
                      <td className="r m">{money(a.cost)}</td>
                      <td className="r m">{money(acc)}</td>
                      <td className="r m">{money(a.cost - acc)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr><td colSpan={2}>{open.n} asset{open.n === 1 ? "" : "s"}, each linked on posting</td>
                  <td className="r m">{money(open.cost)}</td><td className="r m">{money(open.acc)}</td><td className="r m">{money(open.cost - open.acc)}</td></tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
    );
  };

  const body = () => {
    switch (STEPS[step]) {
      case "Start date": return (
        <div className="ob-pad">
          <div className="field" style={{ maxWidth: 320 }}>
            <label htmlFor="cutover">Start trading in this system on</label>
            <input id="cutover" type="date" value={cutover} required readOnly={Boolean(fixedCutover)} aria-readonly={Boolean(fixedCutover)}
                   onChange={(e) => !fixedCutover && setCutover(e.target.value)} />
            <span className="hint">
              {fixedCutover
                ? <>Set by the {part === "BALANCES" ? "stock" : "balances"} opening, already posted: both parts start on the same day.</>
                : sharedCutover && branchId && part !== "ALL"
                ? <>The same date as the {part === "STOCK" ? "balances" : "stock"} draft: one start date per branch. Changing it here moves both when you save the draft.</>
                : <>Usually the 1st of the month. Opening figures are as at {nice(asAt)}.</>}{" "}
              Enter sales and purchases from {nice(cutover)} as usual.
            </span>
          </div>
          <ul className="ob-list">
            {wantStock && <li><strong>Stock:</strong> items on hand on {nice(asAt)} at cost, each phone with its IMEI.</li>}
            {wantDebts && <li><strong>Customers:</strong> what each owes you, or paid you in advance. Invoice by invoice if you want ageing.</li>}
            {wantDebts && <li><strong>Suppliers:</strong> what you owe each, or paid in advance. Bill by bill if you want ageing.</li>}
            {shown.includes(STEPS.indexOf("Hundi agents")) && <li><strong>Hundi agents:</strong> money an agent holds for you, or what you owe one.</li>}
            {wantRest && <li><strong>Other receivables & payables:</strong> money a person owes you or you owe them outside buying and selling: loans, deposits, bills they paid for you.</li>}
            {wantRest && <li><strong>Cash, bank & others:</strong> cash, bank and wallet balances, loans, capital, fixed assets and this year&rsquo;s profit so far.</li>}
          </ul>
          {part === "STOCK" && <p className="hint">Customers, suppliers, money and fixed assets go in the balances opening, posted on its own.</p>}
          {part === "BALANCES" && <p className="hint">Stock goes in the stock opening, posted on its own.</p>}
        </div>
      );
      case "Stock":
        if (mode === "paste") {
          return (
            <>
            {shelves.length > 1 && (
              <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap", marginBottom: "0.75rem" }}>
                <span>Paste into warehouse</span>
                <select value={pasteLoc || firstLoc} onChange={(e) => setPasteLoc(e.target.value)} style={{ width: "auto" }}>
                  {shelves.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
                </select>
                <span className="page-sub">Each branch&rsquo;s sheet on its own. A Warehouse code column overrides this.</span>
              </label>
            )}
            <PasteArea done={() => setMode("rows")} asIs="stock"
              also={<><strong>Easiest: upload the Excel file.</strong> Its stock and IMEI tabs are read together. Pasting works too, <strong>with the heading row</strong>: the old system&rsquo;s <strong>Stock Status report</strong> (Code … Balance … Pur. Price … Sale Price) first, then the <strong>IMEI list</strong> (Code … Serial Number, IMEI (1), IMEI (2)), which fills the phones&rsquo; empty IMEI places and adds no stock.</>}
              columns={[...STOCK_COLUMNS, ...levels.map((l) => levelHeading(l.name))]} levels={levels} quiet={shelves.length > 1 ? [] : ["Warehouse code"]}
              fill={{ count: phoneQty - phoneUnits, codes: phones.filter((r) => slotsOf(r).some((p) => !p.serial.trim())).map((r) => itemOf(r.itemId)?.code ?? "").filter((c, i, all) => all.indexOf(c) === i), open: openFill }}
              onAdd={(text, grow) => {
                const r = parseStockPaste(text, stocked, locations, pasteLoc || firstLoc, variants, levels);
                const imeis = (r as { imeis?: PastedImei[] }).imeis;
                if (imeis) {
                  // An IMEI list fills the empty places of phones already here (the chosen warehouse first); it never adds stock.
                  const loc = pasteLoc || firstLoc; let errors = [...r.errors];
                  const next = stock.map((x) => ({ ...x }));
                  // Each IMEI already in a place, and whose it is: the same handset again is "already there", not a mistake.
                  const seen = new Map(next.flatMap((x) => phonesOf(x).map((p) => [p.serial.trim(), x.itemId] as const)).filter(([s]) => s));
                  const open = (x: StockRow) => slotsOf(x).some((p) => !p.serial.trim() && !p.imei2.trim());
                  const serialOnly = new Map<string, { n: number; sample: string }>();
                  let filled = 0, existed = 0;
                  /** One more empty place on the product's line, and one more in its quantity. */
                  const addPlace = (itemId: string) => {
                    const row = next.find((x) => x.itemId === itemId && x.locationId === loc) ?? next.find((x) => x.itemId === itemId);
                    if (row) { row.phones = [...slotsOf(row), { serial: "", imei2: "", cost: "" }]; row.units = undefined; row.qty = String(row.phones.length); }
                    return row;
                  };
                  const here = new Set(stock.map((x) => x.itemId)), odd = new Set<string>();
                  for (const read of imeis) {
                    const p = { ...read, itemId: imeiProduct(read, here) };
                    if (!p.itemId) { errors.push({ line: p.line, text: `“${p.code}” is the name of ${p.choices?.length} items: use the item code` }); continue; }
                    p.code = itemOf(p.itemId)?.code ?? p.code;
                    const owner = seen.get(p.serial);
                    if (owner === p.itemId) { existed++; continue; }
                    if (owner) { errors.push({ line: p.line, text: `${p.serial} is already on the list under ${itemOf(owner)?.code ?? "another item"}` }); continue; }
                    if (!here.has(p.itemId)) { errors.push({ line: p.line, text: `${p.code}: not on the stock list yet, so its number has nowhere to go. Paste the stock sheet (Code, Balance, Pur. Price) first; lines already here are not added twice` }); continue; }
                    // A Wi-Fi tablet's serial in an IMEI-tracked product: it cannot post as an IMEI; the popup offers the switch.
                    if (p.bySerial && needsImei(p.itemId)) { serialOnly.set(p.itemId, { n: (serialOnly.get(p.itemId)?.n ?? 0) + 1, sample: serialOnly.get(p.itemId)?.sample ?? p.serial }); errors.push({ line: p.line, text: `${p.code}: has a serial number, not an IMEI, but the product is tracked by IMEI` }); continue; }
                    let row = next.find((x) => x.itemId === p.itemId && x.locationId === loc && open(x)) ?? next.find((x) => x.itemId === p.itemId && open(x));
                    if (!row && grow === "given") row = addPlace(p.itemId);
                    if (!row) { errors.push({ line: p.line, text: `${p.code}: no empty place left for this number` }); continue; }
                    const slots = slotsOf(row), i = slots.findIndex((q) => !q.serial.trim() && !q.imei2.trim());
                    slots[i] = { ...slots[i], serial: p.serial, imei2: p.imei2 };
                    row.phones = slots; row.units = undefined;
                    seen.set(p.serial, p.itemId); filled++;
                    if (p.choices && read.itemId === p.itemId) odd.add(p.code);
                  }
                  // A row with no number is no mistake when its product has an empty place (the form asks for it),
                  // or a number the sheet does not have: somebody typed it here already, and it must not be counted twice.
                  const given = new Set(imeis.map((x) => x.serial)), waiting = new Map<string, number>();
                  for (const x of next) if (isPhone(x.itemId)) waiting.set(x.itemId, (waiting.get(x.itemId) ?? 0) + slotsOf(x).filter((q) => !given.has(q.serial.trim())).length);
                  errors = errors.flatMap((e) => {
                    const code = /^(\S+): no IMEI or serial number on this row/.exec(e.text)?.[1].toLowerCase();
                    const item = code && stocked.find((i) => i.code.toLowerCase() === code);
                    if (!item || !isPhone(item.id)) return [e];
                    if (!here.has(item.id)) return [{ ...e, text: `${item.code}: not on the stock list yet` }];
                    const free = waiting.get(item.id) ?? 0;
                    if (free) { waiting.set(item.id, free - 1); return []; }
                    if (grow !== "blank") return [e];
                    addPlace(item.id); filled++;
                    return [];
                  });
                  setStock(next);
                  // Products the list has no number for: asked only once it covers most phones, so half a list is not a hundred questions.
                  const held = next.filter((x) => x.itemId && isPhone(x.itemId) && n(x.qty) > 0);
                  const places = held.reduce((t, x) => t + slotsOf(x).length, 0), numbered = held.reduce((t, x) => t + phonesOf(x).filter((p) => p.serial.trim()).length, 0);
                  const listed = [...serialOnly.values()].reduce((t, x) => t + x.n, 0);
                  const qtyOf = (id: string) => held.filter((x) => x.itemId === id).reduce((t, x) => t + n(x.qty), 0);
                  const most = (numbered + listed) * 2 >= places;
                  const none = !most ? [] : [...new Set(held.map((x) => x.itemId))]
                    .filter((id) => !serialOnly.has(id) && !held.some((x) => x.itemId === id && phonesOf(x).some((p) => p.serial.trim() || p.imei2.trim())));
                  const question = (id: string, found = 0, sample?: string): NumberQuestion => ({ id, code: itemOf(id)?.code ?? "", name: itemOf(id)?.name ?? "", qty: qtyOf(id), found, sample, now: needsImei(id) ? "IMEI" : "SERIAL" });
                  const rows = [...[...serialOnly].map(([id, x]) => question(id, x.n, x.sample)), ...none.map((id) => question(id))];
                  return { errors: errors.sort((x, y) => x.line - y.line), added: filled, existed, offerFill: most,
                    notes: odd.size ? [`${[...odd].slice(0, 5).join(", ")}${odd.size > 5 ? ` and ${odd.size - 5} more` : ""}: the name on the sheet is another product's, so the item code was used`] : [],
                    ask: rows.length ? {
                      rows,
                      run: async (picked) => {
                        for (const to of ["IMEI", "SERIAL", "NONE"] as const) {
                          const ids = rows.filter((x) => picked.get(x.id) === to && x.now !== to).map((x) => x.id);
                          if (!ids.length) continue;
                          const e = await trackBy(ids, to);
                          if (e) return e;
                        }
                        return null;
                      },
                    } : undefined };
                }
                const { add: fresh, skipped, atOther } = newStockRows(stock, r.rows, isPhone);
                merge(setStock, (x) => !x.itemId && !x.choices, fresh);
                // A phone already here with fewer places than the sheet says gets the missing ones back.
                const back = new Map<number, Phone[]>();
                for (const x of skipped) {
                  const lines = x.phones ? stock.filter((s) => s.itemId === x.itemId && s.locationId === x.locationId) : [];
                  if (!lines.length) continue;
                  const more = placesToPutBack(lines.flatMap((s) => slotsOf(s).map((p) => ({ ...p, cost: p.cost.trim() || s.unitCost }))), lines[0].unitCost, x);
                  if (more.length) back.set(lines[0].key, more);
                }
                if (back.size) setStock((rs) => rs.map((x) => {
                  const more = back.get(x.key);
                  if (!more) return x;
                  const phones = [...slotsOf(x), ...more];
                  return { ...x, phones, units: undefined, qty: String(phones.length) };
                }));
                // A row already there from before its selling price was read takes it now; nothing else on it changes.
                const price = new Map(skipped.filter((x) => x.itemId && (x.salePrice || x.levelPrices)).map((x) => [x.itemId, x]));
                if (price.size) setStock((rs) => rs.map((x) => { const p = price.get(x.itemId); return p ? { ...x, salePrice: x.salePrice || p.salePrice, levelPrices: p.levelPrices || x.levelPrices ? { ...p.levelPrices, ...x.levelPrices } : undefined } : x; }));
                const priced = r.rows.reduce((t, x) => t + (x.salePrice ? 1 : 0) + Object.keys(x.levelPrices ?? {}).length, 0);
                const joined = (r as { joined?: number }).joined ?? 0;
                const codes = (rs: { itemId: string }[]) => {
                  const c = [...new Set(rs.map((x) => itemOf(x.itemId)?.code ?? "a row waiting for its choice"))];
                  return `${c.slice(0, 3).join(", ")}${c.length > 3 ? ` and ${(c.length - 3).toLocaleString("en-US")} more` : ""}`;
                };
                return { errors: r.errors, added: fresh.length, existed: skipped.length, notes: [
                  back.size ? `${codes(stock.filter((x) => back.has(x.key)))}: ${[...back.values()].reduce((t, m) => t + m.length, 0)} missing IMEI places put back, as the sheet's quantity says. The IMEI list fills them` : "",
                  priced ? `${priced.toLocaleString("en-US")} selling price${s_(priced)} read. Check them on the last step, before you post` : "",
                  joined && fresh.length ? `${joined.toLocaleString("en-US")} repeated row${s_(joined)} added to the same product's quantity` : "",
                  atOther.length ? `${codes(atOther)}: already on the list at another cost, so added as another line. If the cost was corrected here, remove the extra line` : "",
                  skipped.length ? `${codes(skipped)}: already on the list. To add more, change the quantity there` : "",
                ].filter(Boolean) };
              }} />
            </>
          );
        }
        return (
          <>
          <AddItemsBar title="Add items" items={stocked as unknown as PickerItem[]} categories={categories}
            onAdd={(picks: Pick[]) => merge(setStock, (x) => !x.itemId && !x.choices,
              picks.map((p) => ({ itemId: p.itemId, locationId: firstLoc, qty: String(p.qty), unitCost: "" })))} />
          {stock.length > BIG_STOCK && (
            <div className="ob-found" role="status">
              <span>
                {stock.length.toLocaleString("en-US")} rows · {money(stockRows.reduce((t, r) => t + rowValue(r), 0))}
                {!allStock && ` · showing the ${shownStock.length.toLocaleString("en-US")} that need you: IMEIs to scan, no cost or no item`}
              </span>
              <button type="button" className="ghost tiny"
                      onClick={() => { setAllStock(!allStock); setNeedAt(null); }}>
                {allStock ? "Show only those" : `Show all ${stock.length.toLocaleString("en-US")}`}
              </button>
            </div>
          )}
          <div className="tablewrap">
            <table className="ob-table">
              <thead>
                <tr>
                  <th>Item</th>{shelves.length > 1 && <th>Warehouse</th>}
                  <th className="r ob-qty">Quantity</th><th className="r ob-money">Unit cost</th><th className="r ob-money">Value</th><th />
                </tr>
              </thead>
              <tbody>
                {shownStock.map((r) => (
                  <Fragment key={r.key}>
                    <tr>
                      <td className="ob-wide">
                        {r.choices ? choose(r.choices, stocked, "item",
                          (id) => update(setStock, r.key, { itemId: id, choices: undefined })) :
                        r.itemId && stock.length > BIG_STOCK ? <span>{itemLabel(itemOf(r.itemId))}</span> :
                        <select value={r.itemId} aria-label="Item" onChange={(e) => update(setStock, r.key, { itemId: e.target.value })}>
                          <option value="" data-hint>Choose an item…</option>
                          {stocked.map((i) => <option key={i.id} value={i.id}>{itemLabel(i)}</option>)}
                        </select>}
                      </td>
                      {shelves.length > 1 && (
                        <td>
                          <select value={r.locationId} aria-label="Warehouse" onChange={(e) => update(setStock, r.key, { locationId: e.target.value })}>
                            {locations.map((l) => <option key={l.id} value={l.id}>{l.code} · {l.name}</option>)}
                          </select>
                        </td>
                      )}
                      <td className="r">
                        <input type="number" step={isPhone(r.itemId) ? 1 : "any"} min="0" value={r.qty} aria-label="Quantity" className="r"
                               title={isPhone(r.itemId) ? "One IMEI place per phone" : undefined}
                               onChange={(e) => {
                                 if (!isPhone(r.itemId)) { update(setStock, r.key, { qty: e.target.value }); return; }
                                 // Fewer: only empty places go; a typed IMEI is removed with its ×.
                                 const want = Math.min(5000, Math.max(0, Math.floor(n(e.target.value))));
                                 const list = slotsOf(r);
                                 let keep = list.length;
                                 while (keep > want && !list[keep - 1].serial.trim() && !list[keep - 1].imei2.trim()) keep--;
                                 update(setStock, r.key, { phones: list.slice(0, keep), units: undefined, qty: e.target.value === "" ? "" : String(Math.max(want, keep)) });
                               }} />
                      </td>
                      <td className="r">
                        <MoneyInput value={r.unitCost} aria-label="Unit cost" className="r"
                               onChange={(e) => update(setStock, r.key, { unitCost: e.target.value })} />
                      </td>
                      <td className="r m">{money(rowValue(r))}</td>
                      <td><button type="button" className="ghost tiny" aria-label="Remove row" onClick={() => drop(setStock, r.key)}>×</button></td>
                    </tr>
                    {isPhone(r.itemId) && (() => {
                      const list = slotsOf(r);
                      // Tracked by serial number (Wi-Fi tablet, watch): its places say so, with no IMEI 2.
                      const bySerial = !needsImei(r.itemId);
                      const span = shelves.length > 1 ? 2 : 1;
                      // The quantity is the number of places, filled or not.
                      const put = (next: Phone[]) => update(setStock, r.key, { phones: next, units: undefined, qty: String(next.length) });
                      const edit = (i: number, patch: Partial<Phone>) => put(list.map((p, j) => (j === i ? { ...p, ...patch } : p)));
                      // A scan fills the next empty place first, then adds one.
                      const addPhones = (more: Phone[]) => {
                        if (!more.length) return;
                        const next = [...list];
                        for (const m of more) {
                          const gap = next.findIndex((p) => !p.serial.trim() && !p.imei2.trim());
                          if (gap >= 0) next[gap] = m; else next.push(m);
                        }
                        put(next);
                      };
                      const problem = (v: string) => {
                        const k = v.trim();
                        if (!k) return null;
                        const at = imeiAt.get(k) ?? [];
                        if (at.length > 1) return `Entered twice${new Set(at).size > 1 ? `: also under ${[...new Set(at)].filter((c) => c !== itemOf(r.itemId)?.code).join(", ")}` : " in this item"}`;
                        if (taken.has(k)) return "Already recorded in the system";
                        return needsImei(r.itemId) ? imeiProblem(k) : null;
                      };
                      const filled = list.filter((p) => p.serial.trim()).length;
                      const folded = list.length > FOLD_AT && !unfolded.has(r.key);
                      // Folded: the phones with a problem, and the last few scanned.
                      const lastFilled = list.map((p, i) => (p.serial.trim() ? i : -1)).filter((i) => i >= 0).slice(-3);
                      const shown = list.map((p, i) => ({ p, i })).filter(({ p, i }) =>
                        !folded || problem(p.serial) || problem(p.imei2) || lastFilled.includes(i));
                      const fold = (open: boolean) => setUnfolded((u) => { const x = new Set(u); if (open) x.add(r.key); else x.delete(r.key); return x; });
                      return (
                        <>
                          {list.length > FOLD_AT && (
                            <tr className="ob-phone ob-phone-sum">
                              <td colSpan={span + 4}>
                                <span>{filled} of {list.length} {bySerial ? "serial numbers" : "IMEIs"} entered{filled < list.length ? ` · ${list.length - filled} to scan` : ""}</span>
                                <button type="button" className="ghost tiny" onClick={() => fold(folded)}>{folded ? `Show all ${list.length}` : "Show fewer"}</button>
                              </td>
                            </tr>
                          )}
                          {shown.map(({ p, i }) => {
                            const why = problem(p.serial), why2 = problem(p.imei2);
                            const word = bySerial ? "Serial number" : "IMEI";
                            return (
                              <tr key={i} className="ob-phone">
                                <td colSpan={span}>
                                  <div className="ob-phone-ids">
                                    <span className="ob-phone-n" aria-hidden="true">{i + 1}</span>
                                    <input value={p.serial} inputMode={bySerial ? "text" : "numeric"} placeholder={word} aria-label={`Unit ${i + 1} ${word}`}
                                      aria-invalid={Boolean(why) || undefined} onChange={(e) => edit(i, { serial: e.target.value.replace(/\s/g, "") })} />
                                    {/* A serial-number product (Wi-Fi tablet, watch) has no second SIM. */}
                                    {!bySerial && <input value={p.imei2} inputMode="numeric" placeholder="IMEI 2 (dual SIM)" aria-label={`Phone ${i + 1} IMEI 2`}
                                      aria-invalid={Boolean(why2) || undefined} onChange={(e) => edit(i, { imei2: e.target.value.replace(/\s/g, "") })} />}
                                  </div>
                                  {why && <span className="ob-phone-dup">{why}</span>}
                                  {why2 && <span className="ob-phone-dup">IMEI 2: {why2}</span>}
                                </td>
                                <td />
                                <td className="r">
                                  <MoneyInput value={p.cost} className="r" aria-label={`Phone ${i + 1} cost`}
                                    placeholder={r.unitCost ? money(n(r.unitCost)) : "Cost"} onChange={(e) => edit(i, { cost: e.target.value })} />
                                </td>
                                <td className="r m">{p.serial.trim() ? money(p.cost.trim() ? n(p.cost) : n(r.unitCost)) : ""}</td>
                                <td><button type="button" className="ghost tiny" aria-label={`Remove phone ${i + 1}`} onClick={() => put(list.filter((_, j) => j !== i))}>×</button></td>
                              </tr>
                            );
                          })}
                          <tr className="ob-phone ob-phone-add">
                            <td colSpan={span}>
                              <input placeholder={bySerial ? (list.length ? "Scan or type the next serial number, then Enter" : "Scan or type a serial number, then Enter")
                                : list.length ? "Scan or type the next IMEI, then Enter" : "Scan or type an IMEI, then Enter"}
                                aria-label={bySerial ? "Add a unit by serial number" : "Add a phone by IMEI"} inputMode={bySerial ? "text" : "numeric"}
                                onKeyDown={(e) => {
                                  if (e.key !== "Enter") return;
                                  e.preventDefault();
                                  // A scan or a typed number is one IMEI, spaces and all removed.
                                  const serial = e.currentTarget.value.replace(/\s/g, "");
                                  if (serial) addPhones([{ serial, imei2: "", cost: "" }]);
                                  e.currentTarget.value = "";
                                }}
                                onPaste={(e) => {
                                  const text = e.clipboardData.getData("text");
                                  if (!/[\r\n\t]/.test(text.trim())) return;
                                  e.preventDefault(); addPhones(pastePhones(text));
                                }} />
                            </td>
                            <td colSpan={3} className="ob-phone-hint">Paste a column of IMEIs to add them all. A phone with no cost of its own uses the unit cost.</td>
                          </tr>
                        </>
                      );
                    })()}
                  </Fragment>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={shelves.length > 1 ? 4 : 3}>
                    <button type="button" className="ghost tiny" onClick={() => add(setStock, blankStock)}>+ Add item</button>
                  </td>
                  <td className="r m">{money(stockValue)}</td><td />
                </tr>
              </tfoot>
            </table>
          </div>
          </>
        );
      case "Customers": return partnerStep("Customer");
      case "Suppliers": return partnerStep("Supplier");
      case "Hundi agents": return hundiStep();
      case "Other receivables & payables": return nonTradeStep();
      case "Fixed assets": return faStep();
      case "Cash, bank & others":
        if (mode === "paste") {
          return (
            <PasteArea done={() => setMode("rows")}
              columns={["Account code", "Debit", "Credit", ...(many ? ["Branch code"] : [])]}
              onAdd={(text) => {
                const r = parseAccountPaste(text, openable, branches, firstBranch, elsewhere);
                const m = mergeNew(setOthers, others, (x) => !x.accountId, r.rows,
                  (x) => x.accountId ? [x.accountId, x.debit, x.credit, x.locationId].join("|") : "");
                return { errors: r.errors, ...m };
              }} />
          );
        }
        return (
          <>
            <div className="tablewrap">
              <table className="ob-table">
                <thead>
                  <tr>
                    <th>Account</th>{many && <th>Branch</th>}
                    <th className="r">Foreign money</th><th className="r">Debit</th><th className="r">Credit</th><th />
                  </tr>
                </thead>
                <tbody>
                  {others.map((r) => {
                    const cur = accountOf(r.accountId)?.currency;
                    return (
                      <tr key={r.key}>
                        <td className="ob-wide">
                          <select value={r.accountId} aria-label="Account" onChange={(e) => update(setOthers, r.key, { accountId: e.target.value, fc: "" })}>
                            <option value="" data-hint>Choose an account…</option>
                            {openable.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}{a.currency ? ` (${a.currency})` : ""}</option>)}
                          </select>
                        </td>
                        {many && <td>{branchSelect(r.locationId, (v) => update(setOthers, r.key, { locationId: v }))}</td>}
                        <td className="r">
                          {cur ? (
                            <span className="ob-fc">
                              <MoneyInput value={r.fc ?? ""} aria-label={`${cur} on hand`} className="r"
                                     onChange={(e) => update(setOthers, r.key, { fc: e.target.value })} />
                              <span>{cur}</span>
                            </span>
                          ) : null}
                        </td>
                        <td className="r">
                          <MoneyInput value={r.debit} aria-label={cur ? "Kyat it cost" : "Debit"} className="r"
                                 placeholder={cur ? "kyat cost" : undefined}
                                 onChange={(e) => update(setOthers, r.key, { debit: e.target.value, credit: "" })} />
                        </td>
                        <td className="r">
                          <MoneyInput value={r.credit} aria-label="Credit" className="r" disabled={Boolean(cur)}
                                 onChange={(e) => update(setOthers, r.key, { credit: e.target.value, debit: "" })} />
                        </td>
                        <td><button type="button" className="ghost tiny" aria-label="Remove row" onClick={() => drop(setOthers, r.key)}>×</button></td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={many ? 3 : 2}>
                      <button type="button" className="ghost tiny" onClick={() => add(setOthers, blankAccount)}>+ Add account</button>
                    </td>
                    <td className="r m" colSpan={2}>{money(othersNet)}</td><td />
                  </tr>
                </tfoot>
              </table>
            </div>
            <div className="ob-profit">
              <div>
                <strong>This year&rsquo;s profit before {nice(cutover)}</strong>
                <span className="hint">From your old books, posted to retained earnings. Leave empty if you start on the first day of the financial year.</span>
              </div>
              <div className="ob-profit-in">
                <div className="ob-seg" role="radiogroup" aria-label="Profit or loss">
                  {(["profit", "loss"] as const).map((k) => (
                    <button key={k} type="button" role="radio" aria-checked={profit.kind === k}
                            className={profit.kind === k ? "on" : ""}
                            onClick={() => setProfit((p) => ({ ...p, kind: k }))}>{k === "profit" ? "Profit" : "Loss"}</button>
                  ))}
                </div>
                <MoneyInput value={profit.amount} aria-label="Profit this year so far" className="r"
                       onChange={(e) => setProfit((p) => ({ ...p, amount: e.target.value }))} />
                {many && branchSelect(profit.locationId, (v) => setProfit((p) => ({ ...p, locationId: v })))}
              </div>
            </div>
          </>
        );
      default: return (
        <div className="ob-pad">
          {beforeNote && <div className="alert" role="status" style={{ marginBottom: "0.75rem" }}><TriangleAlert size={15} aria-hidden="true" /><div>{beforeNote}</div></div>}
          <dl className="ob-review">
            {wantStock && <><dt>Stock</dt><dd>{stockRows.length} lines{phoneQty ? ` · ${phoneQty} phones` : ""}</dd><dd className="m">{money(stockValue)}</dd></>}
            {part === "BALANCES" && postedStock != null && <><dt>Stock, posted in the stock opening</dt><dd>already in</dd><dd className="m">{money(postedStock)}</dd></>}
            {wantDebts && <><dt>Customers owe you, less deposits</dt><dd>{live(receivables).length} rows</dd><dd className="m">{money(arTotal)}</dd>
            <dt>You owe suppliers, less prepayments</dt><dd>{live(payables).length} rows</dd><dd className="m">{apTotal ? `(${money(apTotal)})` : money(0)}</dd></>}
            {wantRest && faIn.length > 0 && <><dt>Fixed assets, cost less depreciation</dt><dd>{faIn.length} asset{faIn.length === 1 ? "" : "s"}, linked</dd><dd className="m">{money(faNbv)}</dd></>}
            {wantRest && hundiRows.length > 0 && <><dt>Hundi agents, held less owed</dt><dd>{hundiRows.length} agent{hundiRows.length === 1 ? "" : "s"}</dd><dd className="m">{money(hundiNet)}</dd></>}
            {wantRest && ntRows.length > 0 && <><dt>Other receivables less other payables</dt><dd>{ntRows.length} {ntRows.length === 1 ? "person" : "people"}</dd><dd className="m">{money(ntNet)}</dd></>}
            {wantRest && <><dt>Cash, bank & others, net</dt><dd>{otherRows.length} lines</dd><dd className="m">{money(othersNet)}</dd></>}
            {wantRest && profitNet !== 0 && <><dt>This year&rsquo;s {profitNet > 0 ? "profit" : "loss"} so far</dt><dd>retained earnings</dd><dd className="m">({money(profitNet)})</dd></>}
            <dt className="ob-total">{part === "ADD" ? "Added to Opening Balance Equity" : "Unexplained net worth (Opening Balance Equity)"}</dt><dd className="ob-total" /><dd className="m ob-total">{money(unexplained)}</dd>
          </dl>
          <p className="hint">
            {part === "ADD"
              ? <>Added to the posted opening, dated {nice(asAt)} like the rest of it. Customer and supplier balances change at once.</>
              : <>Posted on {nice(asAt)}. It is not counted as sales or purchases.
                After posting, no document can be dated before {nice(cutover)}.</>}
          </p>
          {sheetPrices.length > 0 && (
            <div className="ob-prices">
              <strong>Selling prices on your sheet</strong>
              {priceCheck === null ? <p className="hint" role="status">Checking {sheetPrices.length.toLocaleString("en-US")} prices…</p>
              : priceCheck === "failed" ? <p className="hint" role="status">The prices could not be checked, so they will not be saved. Open another step and come back to try again, or set them in Price levels after posting.</p>
              : priceCheck.changes.length === 0 && !priceCheck.to.some((t) => priceCheck.saves[t]) ? <p className="hint" role="status">All {sheetPrices.length.toLocaleString("en-US")} are what {priceCheck.branch} charges now. Nothing to change.</p>
              : (
                <>
                  <p className="hint">{priceCheck.changes.length.toLocaleString("en-US")} of {sheetPrices.length.toLocaleString("en-US")} differ from what {priceCheck.branch} charges now.
                    {priceTo && priceTo !== "NONE" && <> Posting fills {priceCheck.saves[priceTo].toLocaleString("en-US")} price{s_(priceCheck.saves[priceTo])} in Price levels{priceTo === "OWN" ? ` for ${priceCheck.branch}` : ""}.</>}</p>
                  {priceCheck.to.length > 1 ? (
                    <label>Save them to{" "}
                      <select value={priceTo ?? ""} onChange={(e) => setPriceTo(e.target.value as PriceTo)}>
                        {priceCheck.to.map((t) => (
                          <option key={t} value={t}>
                            {t === "OWN" ? `${priceCheck.branch}’s own prices (other branches keep theirs)`
                              : t === "SALE" ? (priceCheck.to.includes("OWN") ? "The company’s prices (also changes branches without their own)" : many || branchId ? `${priceCheck.branch}’s prices (branches with no price of their own sell at them too)` : "Price levels") : "Nowhere: keep the prices as they are"}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : <p className="hint">Only a company-wide administrator saves selling prices: they are kept with this draft for when one posts it.</p>}
                  {priceCheck.changes.length > 0 && <details>
                    <summary>{priceCheck.changes.length === 1 ? "See the price" : `See the ${priceCheck.changes.length.toLocaleString("en-US")} prices, biggest difference first`}</summary>
                    <div className="tablewrap ob-preview">
                      <table className="ob-table">
                        <thead><tr><th>Item</th>{levels.length > 0 && <th>Price level</th>}<th className="r">Now</th><th className="r">Your sheet</th></tr></thead>
                        <tbody>
                          {priceCheck.changes.slice(0, 300).map((c) => (
                            <tr key={`${c.itemId}|${c.level}`}><td>{c.code} · {c.name}</td>{levels.length > 0 && <td>{c.level}</td>}<td className="r m">{c.now == null ? "No price" : money(c.now)}</td><td className="r m">{money(c.price)}</td></tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {priceCheck.changes.length > 300 && <p className="page-sub">The first 300 are shown.</p>}
                  </details>}
                </>
              )}
            </div>
          )}
          {confirming && (
            <div className="alert" style={{ marginTop: "0.75rem" }}>
              <TriangleAlert size={15} aria-hidden="true" />
              <div>
                <strong>{part === "ADD" ? "Added balances join the posted opening." : `You can post ${partName} only once.`}</strong>
                <div className="hint" style={{ marginTop: "0.25rem" }}>
                  {lineCount} line{lineCount === 1 ? "" : "s"} will be posted on {nice(asAt)}. To correct a figure later,
                  {part === "ADD" ? " void the document it created, or undo the whole balances opening." : " reverse the document it created."}
                </div>
              </div>
            </div>
          )}
        </div>
      );
    }
  };

  const heads: [string, string][] = [
    ["Start date", "The first day you use this system."],
    ["Stock", `Items on hand on ${nice(asAt)}, at cost.`],
    ["Customers", `What each customer owes you, or paid in advance, as at ${nice(asAt)}.`],
    ["Suppliers", `What you owe each supplier, or paid in advance, as at ${nice(asAt)}.`],
    ["Hundi agents", `Kyat each agent held for you, or you owed it, as at ${nice(asAt)}. One row per agent.`],
    ["Other receivables & payables", `What each person owed you, or you owed them, outside buying and selling, as at ${nice(asAt)}. One row per person.`],
    ["Fixed assets", `From the asset register: cost and depreciation to the end of ${monthLabel(faThrough)}.`],
    ["Cash, bank & others", `Cash, bank, wallets, loans and capital${fa ? ". Fixed assets come from the asset register, in their own step" : ", and fixed assets"}, as at ${nice(asAt)}.`],
    [stepName(REVIEW), part === "ADD" ? "Check the balances being added, then add them." : "Check these totals against your old books, then post."],
  ];
  const partName = part === "STOCK" ? "the stock opening" : part === "BALANCES" ? "the balances opening" : "opening balances";
  const canPaste = (["Stock", "Customers", "Suppliers", "Cash, bank & others"] as string[]).includes(STEPS[step])
    || (STEPS[step] === "Hundi agents" && agents.length > 0) || (STEPS[step] === "Other receivables & payables" && people.length > 0);

  return (
    <form
      action={formAction}
      className="ob"
      /* Enter in a field must not walk past the confirmation: the button is the only way in. */
      onSubmit={(e) => { if (!(step === REVIEW && confirming)) e.preventDefault(); }}
    >
      <input type="hidden" name="payload" value={JSON.stringify(payload)} />

      <nav className="ob-steps" aria-label="Opening steps">
        {shown.map((i, n) => { const t = stepName(i); return (
          <button key={t} type="button" className={`ob-step${i === step ? " on" : ""}${badAt[i] && i !== step ? " bad" : stepDone[i] && i !== step ? " done" : ""}`}
                  aria-current={i === step ? "step" : undefined} onClick={() => go(i)}>
            <span className="ob-n">{badAt[i] && i !== step ? "!" : stepDone[i] && i !== step ? <Check size={13} aria-hidden="true" /> : n + 1}</span>
            <span className="ob-st"><span className="ob-t">{t}</span>
              <span className="ob-s">{badAt[i] ? `${badAt[i]} to fix · ` : ""}{stepNote[i]}</span></span>
          </button>
        ); })}
      </nav>

      <section className="ob-main">
        <div className="ob-head">
          <div>
            <h2>{heads[step][0]}</h2>
            <p className="page-sub">{heads[step][1]}</p>
          </div>
          {canPaste && (
            <div className="ob-seg" role="tablist" aria-label="How to enter">
              <button type="button" role="tab" aria-selected={mode === "rows"} className={mode === "rows" ? "on" : ""}
                      onClick={() => setMode("rows")}>Rows</button>
              <button type="button" role="tab" aria-selected={mode === "paste"} className={mode === "paste" ? "on" : ""}
                      onClick={() => setMode("paste")}>Paste from Excel</button>
            </div>
          )}
        </div>
        {state && "error" in state && <div className="alert ob-alert">{state.error}</div>}
        {here.length > 0 && (
          <ul className="ob-checks ob-here" aria-live="polite">
            {here.map((c, i) => <li key={i} className={`ob-${c.tone}`}><span className="ob-dot" aria-hidden="true" /><span>{c.text}</span></li>)}
          </ul>
        )}
        {filling && (
          <MissingNumbers key={filling.map((p) => `${p.row}:${p.index}`).join()} places={filling} used={imeiAt} onClose={() => setFilling(null)}
            onNone={async (id) => {
              const e = await trackBy([id], "NONE");
              if (!e) setFilling((f) => { const left = f?.filter((p) => p.itemId !== id); return left?.length ? left : null; });
              return e;
            }}
            onSave={(done, more) => {
              const next = stock.map((r) => {
                const mine = done.filter((d) => d.row === r.key);
                if (!mine.length) return r;
                const phones = slotsOf(r).map((p, i) => { const d = mine.find((x) => x.index === i); return d ? { ...p, serial: d.serial } : p; });
                return { ...r, phones, units: undefined };
              });
              setStock(next);
              const left = emptyPlaces(next);
              setFilling(more && left.length ? left : null);
              notify("success", `${done.length.toLocaleString("en-US")} number${s_(done.length)} added${left.length ? `, ${left.length.toLocaleString("en-US")} still to fill in` : ". Every phone has its number"}`);
            }} />
        )}
        <div className="ob-body">{body()}</div>
        <div className="ob-foot">
          {prev != null && (
            <button type="button" className="ghost" onClick={() => go(prev)}>
              <ChevronLeft size={15} aria-hidden="true" /> {stepName(prev)}
            </button>
          )}
          {(STEPS[step] === "Customers" || STEPS[step] === "Suppliers") && detail && <span className="page-sub">No due date: invoice date plus their credit days.</span>}
          <span style={{ flex: 1 }} />
          {branchId && part !== "ADD" && (
            <>
              {savedNote && <span className="page-sub" role="status">{savedNote}</span>}
              <button type="button" className="ghost" disabled={saving} onClick={saveDraft}>{saving ? "Saving…" : canPost ? "Save draft" : "Save draft for the owner"}</button>
            </>
          )}
          {step === REVIEW && !canPost ? (
            <span className="page-sub">The owner posts {part === "ADD" ? "added balances" : "this branch&rsquo;s opening"}.</span>
          ) : step < REVIEW ? (
            <button type="button" onClick={() => go(next ?? REVIEW)}>
              Next: {stepName(next ?? REVIEW)} <ChevronRight size={15} aria-hidden="true" />
            </button>
          ) : confirming ? (
            <>
              <button type="button" className="ghost" disabled={pending} onClick={() => setConfirming(false)}>Go back and check</button>
              <button type="submit" disabled={pending || lineCount === 0 || blocking || (checkPrices && !priceCheck)}>
                {pending ? "Posting…" : part === "ADD" ? "Confirm and add" : "Confirm and post"}
              </button>
            </>
          ) : (
            <button type="button" disabled={lineCount === 0 || blocking} onClick={() => setConfirming(true)}
                    title={blocking ? "Fix the red items in Before you post first" : undefined}>
              {part === "ADD" ? `Add ${lineCount} balance${lineCount === 1 ? "" : "s"}`
                : `Post ${part === "STOCK" ? "stock opening" : part === "BALANCES" ? "balances opening" : "opening balances"} (${lineCount} line${lineCount === 1 ? "" : "s"})`}
            </button>
          )}
        </div>
      </section>

      <aside className="ob-rail">
        <div className="ob-card">
          <h3>{part === "ADD" ? "Being added" : "Opening position"}</h3>
          {wantStock && <div className="ob-line"><span>Stock</span><span>{money(stockValue)}</span></div>}
          {part === "BALANCES" && (
            <div className="ob-line ob-muted"><span>Stock{postedStock != null ? " (posted already)" : " (its own opening)"}</span><span>{postedStock != null ? money(postedStock) : "—"}</span></div>
          )}
          {wantDebts && <div className="ob-line"><span>Customers owe</span><span>{money(arTotal)}</span></div>}
          {wantDebts && <div className="ob-line"><span>You owe suppliers</span><span>{apTotal ? `(${money(apTotal)})` : money(0)}</span></div>}
          {wantRest && fa && <div className="ob-line"><span>Fixed assets</span><span>{money(faNbv)}</span></div>}
          {wantRest && (agents.length > 0 || hundiRows.length > 0) && <div className="ob-line"><span>Hundi agents</span><span>{hundiNet < 0 ? `(${money(-hundiNet)})` : money(hundiNet)}</span></div>}
          {wantRest && (people.length > 0 || ntRows.length > 0) && <div className="ob-line"><span>Other receivables & payables</span><span>{ntNet < 0 ? `(${money(-ntNet)})` : money(ntNet)}</span></div>}
          {wantRest && <div className="ob-line"><span>Cash, bank & others</span><span>{money(othersNet)}</span></div>}
          {wantRest && profitNet !== 0 && <div className="ob-line"><span>Profit so far</span><span>({money(profitNet)})</span></div>}
          <div className="ob-eq">
            <span className="page-sub">{part === "ADD" ? "To Opening Balance Equity" : "Unexplained net worth"}</span>
            <div className="ob-big">{money(unexplained)}</div>
            <span className="page-sub">
              {part === "STOCK" ? "Posted to Opening Balance Equity. The balances opening explains it with capital and this year’s profit."
                : part === "ADD" ? "Each balance is posted against Opening Balance Equity, as the opening was."
                : "Posted to Opening Balance Equity. Add capital and this year’s profit until this is 0."}
            </span>
          </div>
        </div>
        <div className="ob-card">
          <h3>Before you post</h3>
          <ul className="ob-checks">
            {checks.map((c, i) => <li key={i} className={`ob-${c.tone}`}><span className="ob-dot" aria-hidden="true" /><span>{c.text}</span></li>)}
          </ul>
          {restored && (
            <p className="page-sub ob-draft">
              Your entries are kept in this browser until posted.{" "}
              <button type="button" className="ghost tiny" onClick={startOver}>Start over</button>
            </p>
          )}
        </div>
      </aside>
    </form>
  );
}
