"use client";

import { useActionState, useState } from "react";
import type { ActionResult } from "@/lib/actions";
import { CheckCircle2, CircleAlert, Eye, Plus, X } from "lucide-react";
import { PrintableDocument } from "@/components/printable-document";
import { AccountCombo } from "@/components/account-combo";
import type { VoucherCopy } from "@/lib/queries";
import { useNotice } from "@/components/toast";

type Account = {
  id: string; code: string; name: string; name_my?: string | null; parent_id: string | null;
  account_type: string; is_control: boolean;
  is_cash_account: boolean; is_bank_account: boolean;
};
/** Every account including section headings, for resolving an account's group. */
type TreeNode = {
  id: string; code: string; name: string; parent_id: string | null; is_postable?: boolean;
};
type Branch = { id: string; code: string; name: string };

type Row = { key: number; accountId: string; debit: string; credit: string; memo: string; partnerId?: string };
/** A cash or bank voucher's other side: one or more accounts, each its own amount. */
type SRow = { key: number; accountId: string; amount: string; memo: string; partnerId?: string };
type Person = { id: string; code: string; name: string };

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
/** The person choice for a lump sum on Other Receivables or Other Payables: no name. */
const LUMP = "none";

/**
 * Cash book, bank book and journal are the same voucher with different
 * defaults. Cash and bank fix one side to a till or bank account and ask
 * only for the other; the journal leaves both open.
 */
export function VoucherForm({
  kind,
  accountTree = [],
  action,
  accounts,
  branches,
  moneyAccounts,
  today,
  nextNo,
  presetDirection,
  companyName,
  initial,
  fromStatement,
  people = [],
  personAccounts = [],
}: {
  kind: "cash" | "bank" | "journal";
  action: (prev: unknown, fd: FormData) => Promise<ActionResult>;
  accounts: Account[];
  accountTree?: TreeNode[];
  branches: Branch[];
  moneyAccounts: Account[];
  today: string;
  nextNo: string;
  /** For the preview, which is the document rather than a picture of it. */
  companyName: string;
  /** Locks the direction and hides the toggle — a receipt is always in, a payment always out. */
  presetDirection?: "in" | "out";
  /** Copied from a posted voucher: its lines and narration, a new date and number. */
  initial?: VoucherCopy;
  /** Raised from a bank statement line: its date and reference, and the line to match once posted. */
  fromStatement?: { lineId: string; date: string; reference: string };
  /** Non-trade partners (0290): the person a line on Other Receivables or Other Payables is with. */
  people?: Person[];
  /** Those two accounts: a line on either asks for the person. */
  personAccounts?: string[];
}) {
  // One key per form: a double click or a retried request posts once.
  const [attemptKey] = useState(() => crypto.randomUUID());
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(
    action as never,
    null
  );
  useNotice(state);

  const simple = kind !== "journal";

  // Simple mode: one money account, a direction, and the other side.
  const [moneyId, setMoneyId] = useState(
    moneyAccounts.some((a) => a.id === initial?.moneyId) ? initial!.moneyId! : moneyAccounts[0]?.id ?? "");
  const [direction, setDirection] = useState<"in" | "out">(presetDirection ?? "out");
  // Several things paid from one till in one voucher (electricity, tea,
  // transport): one money line for the total, one line per account.
  const [sRows, setSRows] = useState<SRow[]>(() => {
    const from = simple ? (initial?.lines ?? []).map((l, i) => ({ key: i + 1, accountId: l.accountId,
      amount: l.amount ? String(Math.abs(l.amount)) : "", memo: l.memo, partnerId: l.partnerId ?? (l.amount && personAccounts.includes(l.accountId) ? LUMP : "") })) : [];
    return from.length ? from : [{ key: 1, accountId: "", amount: "", memo: "" }];
  });

  // Journal mode: free rows.
  const [preview, setPreview] = useState(false);
  // Controlled so the preview can show what is actually in them. They were
  // uncontrolled, which is fine for a form that only ever posts.
  const [docDate, setDocDate] = useState(fromStatement?.date ?? today);
  const [reference, setReference] = useState(fromStatement?.reference ?? "");
  const [narration, setNarration] = useState(initial?.memo ?? "");
  const [rows, setRows] = useState<Row[]>(() => {
    const from = !simple ? (initial?.lines ?? []).map((l, i) => ({ key: i + 1, accountId: l.accountId,
      debit: l.amount > 0 ? String(l.amount) : "", credit: l.amount < 0 ? String(-l.amount) : "", memo: l.memo, partnerId: l.partnerId ?? (l.amount && personAccounts.includes(l.accountId) ? LUMP : "") })) : [];
    return from.length >= 2 ? from : [
      { key: 1, accountId: "", debit: "", credit: "", memo: "" },
      { key: 2, accountId: "", debit: "", credit: "", memo: "" },
    ];
  });

  // Control accounts belong to their subledger; the database refuses them on
  // a manual entry, so they are not offered.
  const postable = accounts.filter((a) => !a.is_control);

  // The chart, headings included, so the picker draws it indented the way
  // Master data does.
  const tree: TreeNode[] = accountTree.length ? accountTree : accounts;

  const setRow = (key: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const addRow = () =>
    setRows((rs) => [...rs, { key: Math.max(0, ...rs.map((r) => r.key)) + 1, accountId: "", debit: "", credit: "", memo: "" }]);

  // At the minimum a line is emptied rather than removed (2026-12-13): a
  // wrongly picked account must still be undoable. A fresh key resets its picker.
  const removeRow = (key: number) =>
    setRows((rs) => (rs.length <= 2
      ? rs.map((r) => (r.key === key ? { key: Math.max(0, ...rs.map((x) => x.key)) + 1, accountId: "", debit: "", credit: "", memo: "" } : r))
      : rs.filter((r) => r.key !== key)));
  const blankRow = (r: Row) => !r.accountId && !r.debit && !r.credit && !r.memo;

  const setSRow = (key: number, patch: Partial<SRow>) =>
    setSRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const addSRow = () =>
    setSRows((rs) => [...rs, { key: Math.max(0, ...rs.map((r) => r.key)) + 1, accountId: "", amount: "", memo: "" }]);
  const removeSRow = (key: number) =>
    setSRows((rs) => (rs.length <= 1
      ? [{ key: Math.max(0, ...rs.map((x) => x.key)) + 1, accountId: "", amount: "", memo: "" }]
      : rs.filter((r) => r.key !== key)));
  const blankSRow = (r: SRow) => !r.accountId && !r.amount && !r.memo;

  /* A line on Other Receivables or Other Payables is with one person (0290),
     or a lump sum with no name (2026-12-22): chosen either way, never skipped. */
  const asksPerson = (accountId: string) => personAccounts.includes(accountId);
  const personOf = (r: { accountId: string; partnerId?: string }) => (asksPerson(r.accountId) && r.partnerId && r.partnerId !== LUMP ? r.partnerId : null);
  const unchosen = (r: { accountId: string; partnerId?: string }) => asksPerson(r.accountId) && people.length > 0 && !r.partnerId;
  const personPick = (r: { key: number; accountId: string; partnerId?: string }, set: (key: number, patch: { partnerId: string }) => void) =>
    asksPerson(r.accountId) && (people.length ? (
      <select className="vperson" value={r.partnerId ?? ""} aria-label="Person" required onChange={(e) => set(r.key, { partnerId: e.target.value })}>
        <option value="" disabled>Whose? Choose the person…</option>
        <option value={LUMP}>No name (lump sum)</option>
        {people.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.code}</option>)}
      </select>
    ) : <span className="hint">A lump sum with no name. To keep it per person, add people under Partners with Non-trade ticked.</span>);

  // The other side, line by line; the money account takes the total.
  const sLines = sRows
    .filter((r) => r.accountId && r.accountId !== moneyId && (Number(r.amount) || 0) > 0)
    .map((r) => ({ accountId: r.accountId, amount: (direction === "in" ? -1 : 1) * Number(r.amount), memo: r.memo || null, partnerId: personOf(r) }));
  const sTotal = sLines.reduce((t, l) => t + Math.abs(l.amount), 0);

  const lines = simple
    ? sLines.length && moneyId
      ? direction === "in"
        ? [{ accountId: moneyId, amount: sTotal, memo: null }, ...sLines]
        : [...sLines, { accountId: moneyId, amount: -sTotal, memo: null }]
      : []
    : rows
        .filter((r) => r.accountId && (Number(r.debit) || Number(r.credit)))
        .map((r) => ({
          accountId: r.accountId,
          amount: (Number(r.debit) || 0) - (Number(r.credit) || 0),
          memo: r.memo || null,
          partnerId: personOf(r),
        }));

  const totalDr = lines.filter((l) => l.amount > 0).reduce((s, l) => s + l.amount, 0);
  const totalCr = lines.filter((l) => l.amount < 0).reduce((s, l) => s - l.amount, 0);
  const diff = totalDr - totalCr;
  const accountName = (id: string) => {
    const a = accounts.find((x) => x.id === id);
    return a ? `${a.code} · ${a.name}` : "—";
  };

  const noPerson = simple
    ? sRows.some((r) => r.accountId && (Number(r.amount) || 0) > 0 && unchosen(r))
    : rows.some((r) => r.accountId && ((Number(r.debit) || 0) || (Number(r.credit) || 0)) && unchosen(r));
  const ready = lines.length >= 2 && Math.abs(diff) < 0.0001 && !noPerson;

  const moneyLabel = kind === "cash" ? "Cash account" : "Bank account";

  return (
    <form action={formAction} className="form wide docsheet vhair">
      <input type="hidden" name="idempotency_key" value={attemptKey} />
      {state && "error" in state && <div className="alert">{state.error}</div>}
      <input type="hidden" name="lines" value={JSON.stringify(lines)} />
      {fromStatement && <input type="hidden" name="statement_line_id" value={fromStatement.lineId} />}

      <div className="card doc-meta">
        <div className="card-head">
          <span className="m" style={{ color: "var(--muted)" }}>
            No. {nextNo}{(fromStatement || initial?.lines.some((l) => l.amount)) && <span className="pill" style={{ marginLeft: 8 }}>{fromStatement ? "From the bank statement" : "Copied"}</span>}
          </span>
          <span className="pill draft">Unposted</span>
        </div>
        <div className="card-body">
          <div className="row vhead">
            <div className="field">
              <label htmlFor="doc_date">Date</label>
              <input id="doc_date" name="doc_date" type="date" value={docDate}
                     onChange={(e) => setDocDate(e.target.value)} required />
              {/* Said, not refused. Dating September's depreciation the 30th
                  on the 2nd is correct practice, so the form cannot treat a
                  date ahead of today as a mistake — but it can say what the
                  reader is about to get, because a document that reads POSTED
                  before its own date has confused somebody at least once. ISO
                  dates compare correctly as strings. */}
              {docDate > today && (
                <span className="hint" style={{ color: "var(--warn)" }}>
                  Dated ahead of today. It posts now, and no report dated
                  before then will include it.
                </span>
              )}
            </div>

            {branches.length > 1 ? (
              <div className="field">
                <label htmlFor="location_id">Branch</label>
                {/* "None" was an option, and taking it put the voucher in
                    the company total and in no branch, so the branches
                    stopped adding up to the company with nothing on any
                    screen saying why. Money moves somewhere. */}
                <select id="location_id" name="location_id" required
                  defaultValue={branches.some((b) => b.id === initial?.locationId) ? initial!.locationId : ""}>
                  <option value="" disabled>Choose a branch</option>
                  {branches.map((l) => (
                    <option key={l.id} value={l.id}>{l.code} · {l.name}</option>
                  ))}
                </select>
                <span className="hint">Which branch this happened at</span>
              </div>
            ) : branches.length === 1 ? (
              <div className="field">
                <label htmlFor="location_id">Branch</label>
                <input type="hidden" name="location_id" value={branches[0].id} />
                <div className="staticfield">{branches[0].code} · {branches[0].name}</div>
                <span className="hint">The only branch, so every line goes here</span>
              </div>
            ) : null}

            <div className="field">
              <label htmlFor="reference">Reference</label>
              <input id="reference" name="reference" type="text" value={reference}
                     onChange={(e) => setReference(e.target.value)}
                     placeholder="Voucher or cheque no." />
            </div>
            {kind === "journal" && (
              <div className="field">
                <label aria-hidden="true">&nbsp;</label>
                {/* Period-end adjustments sit apart in the trial balance: the
                    unadjusted version leaves them out, the adjusted adds them. */}
                <label className="check" title="Accruals (unpaid wages), deferrals, prepaid write-offs, depreciation">
                  <input type="checkbox" name="is_adjusting" /> Adjusting entry
                </label>
                <span className="hint">Accrual, deferral or prepaid write-off at period end</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {simple ? (
        <div className="card">
          <div className="card-head"><h2>Movement</h2></div>
          <div className="card-body">
            <div className="row vhead">
              <div className="field">
                <label htmlFor="money">{moneyLabel}</label>
                <select id="money" value={moneyId} onChange={(e) => setMoneyId(e.target.value)}>
                  {moneyAccounts.map((a) => (
                    <option key={a.id} value={a.id}>{a.code} · {a.name}</option>
                  ))}
                </select>
              </div>

              {!presetDirection && (
                <div className="field">
                  <label htmlFor="direction">Direction</label>
                  <select id="direction" value={direction}
                    onChange={(e) => setDirection(e.target.value as "in" | "out")}>
                    <option value="out">Paid out</option>
                    <option value="in">Received in</option>
                  </select>
                  <span className="hint">
                    {direction === "out" ? "Money leaves this account" : "Money arrives in this account"}
                  </span>
                </div>
              )}
            </div>
          </div>
          <div className="card-head">
            <h2>{direction === "out" ? "Paid for" : "Received from"}</h2>
            <button type="button" className="ghost tiny" onClick={addSRow}>
              <Plus size={13} aria-hidden="true" /> Add line
            </button>
          </div>
          <div className="tablewrap">
            <table className="linetable">
              <thead>
                <tr><th>Account</th><th>Line description</th><th className="r">Amount</th><th /></tr>
              </thead>
              <tbody>
                {sRows.map((r, i) => (
                  <tr key={r.key}>
                    <td style={{ minWidth: 280 }}>
                      <AccountCombo accounts={postable} tree={tree} value={r.accountId} exclude={moneyId}
                        id={i === 0 ? "other" : undefined} ariaLabel="Account" required={i === 0}
                        onPick={(id) => setSRow(r.key, { accountId: id })} />
                      {personPick(r, setSRow)}
                    </td>
                    <td>
                      <input type="text" value={r.memo} aria-label="Description"
                        placeholder="What it was for"
                        onChange={(e) => setSRow(r.key, { memo: e.target.value })} />
                    </td>
                    <td className="narrow">
                      <input type="number" min="0" step="any" value={r.amount} aria-label="Amount"
                        className="amt" placeholder="0" id={i === 0 ? "amount" : undefined}
                        onChange={(e) => setSRow(r.key, { amount: e.target.value })} />
                    </td>
                    <td className="tight">
                      <button type="button" className="ghost tiny" aria-label="Remove line"
                        onClick={() => removeSRow(r.key)} disabled={sRows.length <= 1 && blankSRow(r)}
                        title={sRows.length <= 1 ? "Clear this line" : "Remove this line"}>×</button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2} className="r">{direction === "out" ? "Total paid" : "Total received"}</td>
                  <td className="r"><span className="tot">{fmt(sTotal)}</span></td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      ) : (
        <div className="card">
          <div className="card-head">
            <h2>Lines</h2>
            <button type="button" className="ghost tiny" onClick={addRow}>
              <Plus size={13} aria-hidden="true" /> Add line
            </button>
          </div>
          <div className="tablewrap">
            <table className="linetable">
              <thead>
                <tr>
                  <th>Account</th><th>Line description</th>
                  <th className="r">Debit</th><th className="r">Credit</th><th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key}>
                    <td style={{ minWidth: 240 }}>
                      <AccountCombo accounts={postable} tree={tree} value={r.accountId} ariaLabel="Account"
                        onPick={(id) => setRow(r.key, { accountId: id })} />
                      {personPick(r, setRow)}
                    </td>
                    <td>
                      <input type="text" value={r.memo}
                        onChange={(e) => setRow(r.key, { memo: e.target.value })} aria-label="Description" />
                    </td>
                    <td className="narrow">
                      <input type="number" min="0" step="any" value={r.debit} aria-label="Debit"
                        className="amt dr" placeholder="0"
                        onChange={(e) => setRow(r.key, { debit: e.target.value, credit: "" })} />
                    </td>
                    <td className="narrow">
                      <input type="number" min="0" step="any" value={r.credit} aria-label="Credit"
                        className="amt cr" placeholder="0"
                        onChange={(e) => setRow(r.key, { credit: e.target.value, debit: "" })} />
                    </td>
                    <td className="tight">
                      <button type="button" className="ghost tiny" aria-label="Remove line"
                        onClick={() => removeRow(r.key)} disabled={rows.length <= 2 && blankRow(r)}
                        title={rows.length <= 2 ? "Clear this line" : "Remove this line"}>×</button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2} className="r">Total debit / credit</td>
                  <td className="r"><span className="tot dr">{fmt(totalDr)}</span></td>
                  <td className="r"><span className="tot cr">{fmt(totalCr)}</span></td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      <div className="field vnarr">
        <label htmlFor="memo">Journal narration</label>
        <textarea id="memo" name="memo" rows={1} value={narration}
                  onChange={(e) => setNarration(e.target.value)}
                  placeholder="What this voucher is for — English or Myanmar" />
      </div>

      {/* What the paper will say, before it is paper. The same component the
          printed document uses, so a preview cannot drift from the thing it
          previews — it is not a mock-up of the voucher, it is the voucher. */}
      {preview && (
        <div className="previewback" onClick={() => setPreview(false)}>
          <div className="previewbody" onClick={(e) => e.stopPropagation()}>
            <div className="actions previewbar">
              <strong>Preview</strong>
              <span className="page-sub">Not posted yet</span>
              <button type="button" className="ghost tiny" style={{ marginLeft: "auto" }}
                      onClick={() => setPreview(false)}>
                <X size={13} aria-hidden="true" /> Close
              </button>
            </div>
            <PrintableDocument doc={{
              company: { name: companyName, currency: "MMK" },
              title: kind === "cash" ? "Cash voucher"
                   : kind === "bank" ? "Bank voucher" : "Journal voucher",
              docNo: nextNo,
              status: "UNPOSTED",
              date: new Date(docDate || today).toLocaleDateString("en-GB",
                { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" }),
              reference: reference || null,
              memo: narration || null,
              entries: lines.map((l) => ({
                account: accountName(l.accountId) + ("partnerId" in l && l.partnerId ? ` · ${people.find((p) => p.id === l.partnerId)?.name ?? ""}` : ""),
                description: ("memo" in l ? l.memo : null) ?? null,
                debit: l.amount > 0 ? l.amount : 0,
                credit: l.amount < 0 ? -l.amount : 0,
              })),
              totals: [{ label: "Total", value: totalDr, strong: true }],
              signatures: kind === "journal"
                ? ["Prepared by", "Approved by"]
                : ["Prepared by", "Received by", "Approved by"],
            }} />
          </div>
        </div>
      )}

      <div className="actions form-commit">
        <span className={`balancestate ${ready ? "ok" : "wait"}`}>
          {ready ? <CheckCircle2 size={17} aria-hidden="true" />
                 : <CircleAlert size={17} aria-hidden="true" />}
          <strong>
            {ready ? "Balanced · ready to post"
                   : noPerson ? "Choose the person, or No name, on each Other Receivables or Other Payables line"
                   : simple ? "Fill in the account and amount"
                            : "The two sides do not agree yet"}
          </strong>
          {!simple && (
            <span className="page-sub">
              Difference {fmt(Math.abs(diff))}
            </span>
          )}
        </span>
        <button type="button" className="ghost" disabled={lines.length === 0}
                style={{ marginLeft: "auto" }} onClick={() => setPreview(true)}>
          <Eye size={14} aria-hidden="true" /> Preview posting
        </button>
        <button type="submit" disabled={pending || !ready}>
          {pending ? "Posting…" : ready ? `Post ${fmt(totalDr)}` : "Post voucher"}
        </button>
      </div>
    </form>
  );
}
