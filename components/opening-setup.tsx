"use client";

import { Fragment, useMemo, useState } from "react";
import { useActionState } from "react";
import { Boxes, Building2, CalendarDays, Landmark, TriangleAlert, Users, Wallet } from "lucide-react";
import { money } from "@/lib/format";
import type { ActionResult } from "@/lib/actions";
import { useNotice } from "@/components/toast";
import { parseAccountPaste, parsePartnerPaste, parseStockPaste, type PasteError } from "@/lib/opening-paste";

type Item = { id: string; code: string; name: string; is_stocked?: boolean; tracks_serial?: boolean };
type Named = { id: string; code: string; name: string };
type Account = Named & { account_type: string; is_control: boolean; subledger?: string | null };

type StockRow = {
  key: number; itemId: string; locationId: string; qty: string; unitCost: string;
  /** For a phone: one handset per line, pasted or scanned. */
  units?: string;
};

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
type PartnerRow = {
  key: number; partnerId: string; reference: string; amount: string; dueDate: string;
  /** The date on their invoice; with no due date, it plus their credit days is the due date. */
  invoiceDate: string;
  /** A deposit they paid us (or we paid the supplier), not a debt. */
  advance: boolean;
  /**
   * The branch that made the sale, or bought the goods. An opening debt had
   * no branch either — so a receivable settled later credited a branch that
   * had never been shown owing it.
   */
  locationId: string;
};
type AccountRow = {
  key: number; accountId: string; debit: string; credit: string;
  /**
   * Which branch this opening balance belongs to. Opening balances carried no
   * branch at all, which is how a company's opening cash ended up in the
   * company total and in none of its branches — the branch reports then added
   * up to less than the company with nothing saying why. The till is at a
   * branch on the day you start, the same as it is every day after.
   */
  locationId: string;
};

/**
 * Paste rows from Excel under a section. Good rows join the table; the lines
 * that could not be read stay in the box with the reason, so fixing them and
 * pressing again adds only those.
 */
function PasteBox({ columns, onAdd }: { columns: string; onAdd: (text: string) => PasteError[] }) {
  const [text, setText] = useState("");
  const [errors, setErrors] = useState<PasteError[]>([]);
  return (
    <details className="opening-paste">
      <summary>Paste from Excel</summary>
      <div className="serialentry">
        <span className="hint">Columns, in this order: {columns}. A header row is fine.</span>
        <textarea rows={5} value={text} aria-label="Rows pasted from Excel"
                  onChange={(e) => setText(e.target.value)} />
        <div className="actions">
          <button type="button" className="ghost tiny" disabled={!text.trim()} onClick={() => {
            const errs = onAdd(text);
            const bad = new Set(errs.map((x) => x.line));
            setText(text.split(/\r?\n/).filter((_, i) => bad.has(i + 1)).join("\n"));
            setErrors(errs.map((x, i) => ({ line: i + 1, text: `${x.text}` })));
          }}>Add these rows</button>
        </div>
        {errors.length > 0 && (
          <div className="alert" role="status">
            <div>
              <strong>{errors.length} row{errors.length === 1 ? "" : "s"} not added</strong> — left in the box above:
              <ul style={{ margin: "0.25rem 0 0 1rem" }}>
                {errors.slice(0, 12).map((x) => <li key={x.line}>Row {x.line}: {x.text}</li>)}
              </ul>
            </div>
          </div>
        )}
      </div>
    </details>
  );
}

const n = (v: string) => {
  const x = Number(String(v).replace(/,/g, ""));
  return Number.isFinite(x) ? x : 0;
};

/**
 * The cutover: what the business already had on the day it started using
 * this system.
 *
 * One page rather than six, though the steps are numbered as steps. The last
 * one is "check that it reconciles", and you cannot check a total against
 * figures on five screens you have already left — the remainder at the foot
 * has to move as the rows above it are typed, or it is not a check.
 *
 * Nothing is saved until it is posted. A half-entered cutover sitting in the
 * database as a draft is a second source of truth about what the company
 * owned, and the whole point of a batch is that there is exactly one.
 */
export function OpeningSetup({
  action, items, locations, branches, customers, suppliers, accounts, today,
}: {
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  items: Item[];
  /** Stock locations — where the goods are. */
  locations: Named[];
  /** Branches — where the money is. */
  branches: Named[];
  customers: Named[];
  suppliers: Named[];
  accounts: Account[];
  today: string;
}) {
  /** Second press, not second thought: the confirm step this screen needs. */
  const [confirming, setConfirming] = useState(false);
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    action as never, null,
  );
  useNotice(state);

  // The usual cutover is the first of a month: the month's own trading is
  // then entered in full after it.
  const [cutover, setCutover] = useState(today.slice(0, 8) + "01");
  const [stock, setStock] = useState<StockRow[]>([
    { key: 1, itemId: "", locationId: locations[0]?.id ?? "", qty: "", unitCost: "" },
  ]);
  const [receivables, setReceivables] = useState<PartnerRow[]>([
    { key: 1, partnerId: "", reference: "", amount: "", dueDate: "", invoiceDate: "",
      advance: false, locationId: branches[0]?.id ?? "" },
  ]);
  const [payables, setPayables] = useState<PartnerRow[]>([
    { key: 1, partnerId: "", reference: "", amount: "", dueDate: "", invoiceDate: "",
      advance: false, locationId: branches[0]?.id ?? "" },
  ]);
  const [others, setOthers] = useState<AccountRow[]>([
    { key: 1, accountId: "", debit: "", credit: "", locationId: branches[0]?.id ?? "" },
  ]);

  // Only what a subledger does not own. Stock, receivables and payables have
  // their own steps, and entering them here as well is exactly the double
  // count this screen exists to prevent.
  const openable = accounts.filter((a) => !a.is_control && !a.subledger);
  const stocked = items.filter((i) => i.is_stocked !== false);

  const isPhone = (id: string) => Boolean(items.find((i) => i.id === id)?.tracks_serial);
  const rowValue = (r: StockRow) => isPhone(r.itemId)
    ? parseUnits(r.units ?? "").reduce((s, u) => s + (u.unitCost ?? n(r.unitCost)), 0)
    : n(r.qty) * n(r.unitCost);
  const stockValue = useMemo(
    () => stock.reduce((s, r) => s + (r.itemId ? rowValue(r) : 0), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stock, items]);
  // An advance counts against the side it sits on: a customer's deposit is
  // money we owe back, a supplier prepayment money owed to us.
  const signed = (r: PartnerRow) => (r.partnerId ? (r.advance ? -1 : 1) * n(r.amount) : 0);
  const arTotal = useMemo(() => receivables.reduce((s, r) => s + signed(r), 0), [receivables]);
  const apTotal = useMemo(() => payables.reduce((s, r) => s + signed(r), 0), [payables]);
  const othersNet = useMemo(
    () => others.reduce((s, r) => s + (r.accountId ? n(r.debit) - n(r.credit) : 0), 0), [others]);

  // Everything entered, netted. What is left goes to Opening Balance Equity —
  // stated rather than absorbed, because a remainder nobody looked at is how
  // a cutover quietly swallows a mistake.
  const entered = stockValue + arTotal - apTotal + othersNet;
  const toEquity = -entered;

  const rows = stock.filter((r) => r.itemId && n(r.qty) > 0).length
    + receivables.filter((r) => r.partnerId && n(r.amount)).length
    + payables.filter((r) => r.partnerId && n(r.amount)).length
    + others.filter((r) => r.accountId && (n(r.debit) || n(r.credit))).length;

  const payload = {
    cutoverDate: cutover,
    stock: stock.filter((r) => r.itemId && n(r.qty) > 0).map((r) => ({
      itemId: r.itemId, locationId: r.locationId, qty: n(r.qty), unitCost: n(r.unitCost),
      units: isPhone(r.itemId) ? parseUnits(r.units ?? "") : undefined,
    })),
    receivables: receivables.filter((r) => r.partnerId && n(r.amount)).map((r) => ({
      partnerId: r.partnerId, reference: r.reference, amount: n(r.amount),
      dueDate: r.dueDate || null, invoiceDate: r.invoiceDate || null, advance: r.advance,
      locationId: r.locationId || null,
    })),
    payables: payables.filter((r) => r.partnerId && n(r.amount)).map((r) => ({
      partnerId: r.partnerId, reference: r.reference, amount: n(r.amount),
      dueDate: r.dueDate || null, invoiceDate: r.invoiceDate || null, advance: r.advance,
      locationId: r.locationId || null,
    })),
    accounts: others.filter((r) => r.accountId && (n(r.debit) || n(r.credit))).map((r) => ({
      accountId: r.accountId, amount: n(r.debit) - n(r.credit),
      locationId: r.locationId || null,
    })),
  };

  const add = <T,>(set: React.Dispatch<React.SetStateAction<T[]>>, blank: (k: number) => T) =>
    set((rs) => [...rs, blank(Math.max(0, ...rs.map((r) => (r as { key: number }).key)) + 1)]);
  const drop = <T extends { key: number }>(
    set: React.Dispatch<React.SetStateAction<T[]>>, key: number,
  ) => set((rs) => (rs.length <= 1 ? rs : rs.filter((r) => r.key !== key)));

  /** Pasted rows go after the typed ones, and take the place of untouched blanks. */
  const merge = <T extends { key: number }>(
    set: React.Dispatch<React.SetStateAction<T[]>>, blank: (r: T) => boolean, fresh: Omit<T, "key">[],
  ) => set((rs) => {
    let k = Math.max(0, ...rs.map((r) => r.key));
    const next = [...rs.filter((r) => !blank(r)), ...fresh.map((f) => ({ ...f, key: ++k }) as T)];
    return next.length ? next : rs;
  });
  const firstBranch = branches[0]?.id ?? "";
  const pasteStock = (text: string) => {
    const r = parseStockPaste(text, stocked, locations, locations[0]?.id ?? "");
    merge(setStock, (x) => !x.itemId, r.rows);
    return r.errors;
  };
  const pastePartners = (set: React.Dispatch<React.SetStateAction<PartnerRow[]>>, list: Named[]) => (text: string) => {
    const r = parsePartnerPaste(text, list, branches, firstBranch);
    merge(set, (x) => !x.partnerId, r.rows);
    return r.errors;
  };
  const pasteAccounts = (text: string) => {
    const r = parseAccountPaste(text, openable, branches, firstBranch);
    merge(setOthers, (x) => !x.accountId, r.rows);
    return r.errors;
  };

  const step = (no: number, icon: React.ReactNode, title: string, hint: string) => (
    <div className="card-head">
      <h2><span className="stepno">{no}</span> {icon} {title}</h2>
      <span className="page-sub">{hint}</span>
    </div>
  );

  return (
    <form
      action={formAction}
      className="form wide"
      /* Enter in a field must not walk past the confirmation. The button is
         the only way in, and this is what makes that true rather than
         merely apparent. */
      onSubmit={(e) => { if (!confirming) e.preventDefault(); }}
    >
      {state && "error" in state && <div className="alert">{state.error}</div>}
      <input type="hidden" name="payload" value={JSON.stringify(payload)} />

      <section>
        <div className="card">
          {step(1, <CalendarDays size={14} aria-hidden="true" />, "Starting date",
            "The day you begin using this system")}
          <div className="card-body">
            <div className="row">
              <div className="field">
                <label htmlFor="cutover">Start trading in this system on</label>
                <input id="cutover" type="date" value={cutover} required
                       onChange={(e) => setCutover(e.target.value)} />
                <span className="hint">
                  Opening figures are dated the day before, so they are what was
                  true when you started rather than competing with day one&rsquo;s
                  own transactions.
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section>
        <div className="card">
          {step(2, <Boxes size={14} aria-hidden="true" />, "Opening stock",
            "What is on the shelf, and what it cost you")}
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Item</th>{locations.length > 1 && <th>Warehouse</th>}
                  <th className="r">Quantity</th><th className="r">Unit cost</th>
                  <th className="r">Value</th><th />
                </tr>
              </thead>
              <tbody>
                {stock.map((r) => (
                  <Fragment key={r.key}>
                  <tr>
                    <td>
                      <select value={r.itemId} onChange={(e) => setStock((rs) =>
                        rs.map((x) => x.key === r.key ? { ...x, itemId: e.target.value } : x))}>
                        <option value="">Choose an item…</option>
                        {stocked.map((i) => (
                          <option key={i.id} value={i.id}>{i.code} · {i.name}</option>
                        ))}
                      </select>
                    </td>
                    {/* One warehouse: every row opens there, nothing to choose. */}
                    {locations.length > 1 && <td>
                      <select value={r.locationId} onChange={(e) => setStock((rs) =>
                        rs.map((x) => x.key === r.key ? { ...x, locationId: e.target.value } : x))}>
                        {locations.map((l) => (
                          <option key={l.id} value={l.id}>{l.code} · {l.name}</option>
                        ))}
                      </select>
                    </td>}
                    <td><input type="number" step="any" value={r.qty} onChange={(e) => setStock((rs) =>
                      rs.map((x) => x.key === r.key ? { ...x, qty: e.target.value } : x))} /></td>
                    <td><input type="number" step="any" value={r.unitCost} onChange={(e) => setStock((rs) =>
                      rs.map((x) => x.key === r.key ? { ...x, unitCost: e.target.value } : x))} /></td>
                    <td className="r m">{money(rowValue(r))}</td>
                    <td>
                      <button type="button" className="ghost tiny"
                              onClick={() => drop(setStock, r.key)}>×</button>
                    </td>
                  </tr>
                  {isPhone(r.itemId) && (() => {
                    const units = parseUnits(r.units ?? "");
                    const dupes = units.length - new Set(units.map((u) => u.serial)).size;
                    return (
                      <tr className="batchrow">
                        <td colSpan={locations.length > 1 ? 6 : 5}>
                          <div className="serialentry">
                            <div className="serialentry-head">
                              <span>Handsets — one per line: IMEI, or IMEI cost, or IMEI IMEI2 cost</span>
                              <span className={units.length !== n(r.qty) || dupes ? "low" : "ok-qty"}>
                                {units.length} of {n(r.qty) || 0}{dupes ? ` · ${dupes} repeated` : ""}
                              </span>
                            </div>
                            <textarea rows={4} value={r.units ?? ""} aria-label="Handsets, one per line"
                              placeholder={"356789012345678 1450000\n356789012345686 356789012345694 1500000"}
                              onChange={(e) => {
                                const v = e.target.value;
                                setStock((rs) => rs.map((x) => x.key === r.key
                                  ? { ...x, units: v, qty: String(parseUnits(v).length) } : x));
                              }} />
                            <span className="hint">
                              A unit with no cost takes the unit cost above. Paste straight from a spreadsheet.
                            </span>
                          </div>
                        </td>
                      </tr>
                    );
                  })()}
                  </Fragment>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={locations.length > 1 ? 4 : 3}>
                    <button type="button" className="ghost tiny" onClick={() =>
                      add(setStock, (k) => ({ key: k, itemId: "", locationId: locations[0]?.id ?? "", qty: "", unitCost: "" }))}>
                      Add item
                    </button>
                  </td>
                  <td className="r">{money(stockValue)}</td><td />
                </tr>
              </tfoot>
            </table>
          </div>
          <PasteBox onAdd={pasteStock}
            columns={`item code, quantity, unit cost, IMEI, IMEI 2${locations.length > 1 ? ", warehouse code" : ""}. A phone is one row per handset with its IMEI`} />
        </div>
      </section>

      {[
        { no: 3, title: "Customer balances", icon: <Users size={14} aria-hidden="true" />,
          hint: "Unpaid invoices customers still owe you, and deposits they paid ahead",
          rows: receivables, set: setReceivables, partners: customers, who: "Customer",
          owes: "Owes you", ahead: "Paid you in advance" },
        { no: 4, title: "Supplier balances", icon: <Building2 size={14} aria-hidden="true" />,
          hint: "Unpaid bills you still owe suppliers, and money you paid them ahead",
          rows: payables, set: setPayables, partners: suppliers, who: "Supplier",
          owes: "You owe", ahead: "You paid in advance" },
      ].map((s) => (
        <section key={s.no}>
          <div className="card">
            {step(s.no, s.icon, s.title, s.hint)}
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>{s.who}</th><th>Kind</th><th>Their invoice number</th>
                    <th>Invoice date</th><th>Due date</th>
                    {branches.length > 1 && <th>Branch</th>}
                    <th className="r">Amount</th><th />
                  </tr>
                </thead>
                <tbody>
                  {s.rows.map((r) => (
                    <tr key={r.key}>
                      <td>
                        <select value={r.partnerId} onChange={(e) => s.set((rs) =>
                          rs.map((x) => x.key === r.key ? { ...x, partnerId: e.target.value } : x))}>
                          <option value="">Choose…</option>
                          {s.partners.map((p) => (
                            <option key={p.id} value={p.id}>{p.code} · {p.name}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <select value={r.advance ? "1" : ""} aria-label="Kind" onChange={(e) => s.set((rs) =>
                          rs.map((x) => x.key === r.key ? { ...x, advance: e.target.value === "1" } : x))}>
                          <option value="">{s.owes}</option>
                          <option value="1">{s.ahead}</option>
                        </select>
                      </td>
                      <td>
                        <input type="text" value={r.reference} placeholder={r.advance ? "optional" : "e.g. INV-8842"}
                               onChange={(e) => s.set((rs) =>
                                 rs.map((x) => x.key === r.key ? { ...x, reference: e.target.value } : x))} />
                      </td>
                      <td>
                        <input type="date" value={r.invoiceDate} disabled={r.advance} max={cutover}
                               aria-label="Invoice date" onChange={(e) => s.set((rs) =>
                          rs.map((x) => x.key === r.key ? { ...x, invoiceDate: e.target.value } : x))} />
                      </td>
                      <td>
                        <input type="date" value={r.dueDate} disabled={r.advance}
                               aria-label="Due date" title="Left empty: invoice date plus their credit days"
                               onChange={(e) => s.set((rs) =>
                          rs.map((x) => x.key === r.key ? { ...x, dueDate: e.target.value } : x))} />
                      </td>
                      {branches.length > 1 && (
                        <td>
                          <select value={r.locationId} onChange={(e) => s.set((rs) =>
                            rs.map((x) => x.key === r.key ? { ...x, locationId: e.target.value } : x))}>
                            {branches.map((b) => (
                              <option key={b.id} value={b.id}>{b.code} · {b.name}</option>
                            ))}
                          </select>
                        </td>
                      )}
                      <td>
                        <input type="number" step="any" value={r.amount} onChange={(e) => s.set((rs) =>
                          rs.map((x) => x.key === r.key ? { ...x, amount: e.target.value } : x))} />
                      </td>
                      <td>
                        <button type="button" className="ghost tiny"
                                onClick={() => drop(s.set, r.key)}>×</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={branches.length > 1 ? 6 : 5}>
                      <button type="button" className="ghost tiny" onClick={() =>
                        add(s.set, (k) => ({ key: k, partnerId: "", reference: "", amount: "",
                                            dueDate: "", invoiceDate: "", advance: false,
                                            locationId: branches[0]?.id ?? "" }))}>
                        Add {s.who.toLowerCase()}
                      </button>
                    </td>
                    <td className="r">{money(s.no === 3 ? arTotal : apTotal)}</td><td />
                  </tr>
                </tfoot>
              </table>
            </div>
            <PasteBox onAdd={pastePartners(s.set, s.partners)}
              columns={`${s.who.toLowerCase()} code or name, their invoice number, invoice date, due date, amount${branches.length > 1 ? ", branch code" : ""}. A minus amount is ${s.ahead.toLowerCase()}; dates day/month/year`} />
          </div>
        </section>
      ))}

      <section>
        <div className="card">
          {step(5, <Wallet size={14} aria-hidden="true" />, "Other balances",
            "Cash, bank, loans, capital — everything a subledger does not own")}
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Account</th>
                  {branches.length > 1 && <th>Branch</th>}
                  <th className="r">Debit</th><th className="r">Credit</th><th />
                </tr>
              </thead>
              <tbody>
                {others.map((r) => (
                  <tr key={r.key}>
                    <td>
                      <select value={r.accountId} onChange={(e) => setOthers((rs) =>
                        rs.map((x) => x.key === r.key ? { ...x, accountId: e.target.value } : x))}>
                        <option value="">Choose an account…</option>
                        {openable.map((a) => (
                          <option key={a.id} value={a.id}>{a.code} · {a.name}</option>
                        ))}
                      </select>
                    </td>
                    {branches.length > 1 && (
                      <td>
                        <select value={r.locationId} onChange={(e) => setOthers((rs) =>
                          rs.map((x) => x.key === r.key ? { ...x, locationId: e.target.value } : x))}>
                          {branches.map((b) => (
                            <option key={b.id} value={b.id}>{b.code} · {b.name}</option>
                          ))}
                        </select>
                      </td>
                    )}
                    <td><input type="number" step="any" value={r.debit} onChange={(e) => setOthers((rs) =>
                      rs.map((x) => x.key === r.key ? { ...x, debit: e.target.value, credit: "" } : x))} /></td>
                    <td><input type="number" step="any" value={r.credit} onChange={(e) => setOthers((rs) =>
                      rs.map((x) => x.key === r.key ? { ...x, credit: e.target.value, debit: "" } : x))} /></td>
                    <td>
                      <button type="button" className="ghost tiny"
                              onClick={() => drop(setOthers, r.key)}>×</button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>
                    <button type="button" className="ghost tiny" onClick={() =>
                      add(setOthers, (k) => ({ key: k, accountId: "", debit: "", credit: "",
                                               locationId: branches[0]?.id ?? "" }))}>
                      Add account
                    </button>
                  </td>
                  <td className="r" colSpan={branches.length > 1 ? 3 : 2}>{money(othersNet)}</td><td />
                </tr>
              </tfoot>
            </table>
          </div>
  <PasteBox onAdd={pasteAccounts}
            columns={`account code, debit, credit${branches.length > 1 ? ", branch code" : ""}`} />
        </div>
      </section>

      <section>
        <div className="card">
          {step(6, <Landmark size={14} aria-hidden="true" />, "Review and post",
            "What this will write, and what balances it")}
          <div className="card-body">
            <dl className="kv">
              <dt>Opening stock</dt><dd className="r">{money(stockValue)}</dd>
              <dt>Customers owe you, less their deposits</dt><dd className="r">{money(arTotal)}</dd>
              <dt>You owe suppliers, less what you paid ahead</dt><dd className="r">({money(apTotal)})</dd>
              <dt>Other balances, net</dt><dd className="r">{money(othersNet)}</dd>
              <dt><strong>Balancing entry to Opening Balance Equity</strong></dt>
              <dd className="r"><strong>{money(toEquity)}</strong></dd>
            </dl>
            <p className="hint" style={{ marginTop: "0.5rem" }}>
              Everything above is balanced against Opening Balance Equity, which
              nets to nil once the whole position is in. Nothing here touches
              sales, cost of sales or GR/IR: none of it was earned or bought in
              this system, and a cutover that moved those accounts would report
              last year&rsquo;s trading as this year&rsquo;s.
            </p>
          </div>
        </div>
      </section>

      {/* Asked before, not explained after.
          A company opens its books once: the engine refuses a second batch,
          and a posted one cannot be edited — only reversed document by
          document, which for a cutover means unwinding stock layers, customer
          debts and supplier debts one at a time. That is a different day's
          work from fixing a typo, and the screen that lets somebody start it
          with one click should say so first. */}
      {confirming && (
        <div className="alert" style={{ marginBottom: "0.75rem" }}>
          <TriangleAlert size={15} aria-hidden="true" />
          <div>
            <strong>This is posted once, and cannot be edited afterwards.</strong>
            <div className="hint" style={{ marginTop: "0.25rem" }}>
              {rows} line{rows === 1 ? "" : "s"} will post as at {cutover}, writing
              opening stock, what customers owe, what you owe suppliers and the
              balancing entry to Opening Balance Equity. A company gets one
              opening batch, so there is no second attempt: putting it right
              afterwards means reversing each document it wrote, not re-opening
              this screen. Check the figures above before confirming.
            </div>
          </div>
        </div>
      )}

      <div className="actions form-commit">
        {confirming ? (
          <>
            <button type="submit" disabled={pending || rows === 0}>
              {pending ? "Posting…" : "Yes — post the opening balances"}
            </button>
            <button type="button" className="ghost" disabled={pending}
                    onClick={() => setConfirming(false)}>
              Go back and check
            </button>
          </>
        ) : (
          <button type="button" disabled={rows === 0} onClick={() => setConfirming(true)}>
            {`Post opening balances (${rows} line${rows === 1 ? "" : "s"})`}
          </button>
        )}
        <span className="page-sub">
          Posted once. A company can have one opening batch, so this cannot be
          entered twice by accident.
        </span>
      </div>
    </form>
  );
}
