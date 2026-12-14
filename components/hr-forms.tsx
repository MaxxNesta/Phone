"use client";

import { Fragment, startTransition, useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import type { ActionResult } from "@/lib/actions";
import { useNotice } from "@/components/toast";

type Action = (p: unknown, fd: FormData) => Promise<ActionResult>;
type Opt = { id: string; code?: string; name: string };
const label = (o: Opt) => (o.code ? `${o.code} · ${o.name}` : o.name);

/** The FA forms' wiring: action state, the toast, and the error banner. */
export function useForm(action: Action, ok?: string, confirmFirst?: string) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action as never, null);
  useNotice(state, ok ? { ok } : {});
  const alert = state && "error" in state ? <div className="alert" role="alert">{state.error}</div> : null;
  // Submitted by hand rather than through action=, which resets every field
  // once the action returns: a refused save would wipe what was typed.
  const onSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (confirmFirst && !confirm(confirmFirst)) return;
    const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(() => formAction(fd));
  };
  return { onSubmit, pending, alert };
}
const Key = () => { const [k] = useState(() => crypto.randomUUID()); return <input type="hidden" name="idempotency_key" value={k} />; };
const Money = ({ name, value, required, max }: { name: string; value?: string; required?: boolean; max?: string }) => (
  <span className="ie-money"><i>MMK</i><input name={name} defaultValue={value} inputMode="decimal" required={required} placeholder={max ? `up to ${max}` : undefined} /></span>
);
const Pick = ({ name, list, value, required, empty = "Choose…" }: { name: string; list: Opt[]; value?: string | null; required?: boolean; empty?: string }) => (
  <select name={name} defaultValue={value ?? ""} required={required}>
    <option value="">{empty}</option>{list.map((o) => <option key={o.id} value={o.id}>{label(o)}</option>)}
  </select>
);

/**
 * A list to pick from, with "+ New …" at the end for one not on it yet (2026-12-14):
 * the typed name is saved with the employee and joins the list, as the import does.
 * A plain text box with suggestions hid the list until something was typed.
 */
const NEW = "__new__";
function PickOrNew({ name, options, value, onChange, noun }: { name: string; options: string[]; value: string; onChange: (v: string) => void; noun: string }) {
  const listed = options.includes(value) || value === "";
  const [typing, setTyping] = useState(!listed);
  return typing ? (
    <span className="hrf-new">
      <input name={name} value={value} onChange={(e) => onChange(e.target.value)} placeholder={`New ${noun}`} autoComplete="off" autoFocus={listed} />
      {options.length > 0 && <button type="button" className="ghost tiny" onClick={() => { setTyping(false); onChange(""); }}>Pick from the list</button>}
    </span>
  ) : (
    <select name={name} value={value} onChange={(e) => { if (e.target.value === NEW) { setTyping(true); onChange(""); } else onChange(e.target.value); }}>
      <option value="">{options.length ? "None" : `No ${noun}s yet`}</option>
      {options.map((o) => <option key={o} value={o}>{o}</option>)}
      <option value={NEW}>+ New {noun}…</option>
    </select>
  );
}

// ------------------------------------------------------------ employees --

export type EmployeeValue = {
  id?: string; code: string; full_name: string; phone: string | null; branch_id: string; department: string | null; position: string | null;
  joined_on: string | null; birth_date?: string | null; status: string; pay_method: string; bank_name: string | null; bank_account_name: string | null;
  bank_account_no: string | null; notes: string | null; user_id: string | null;
  shift_id?: string | null; clock_in?: string; manager_id?: string | null; ssb_enrolled?: boolean; ssb_no?: string | null;
};

/**
 * Add or edit an employee (2026-12-01, the HR area's look): one sheet in
 * sections, no boxes. The fields, their names and what the server receives
 * are as before: the choices are radio pills carrying the same values the
 * selects did, and bank details still show only to someone who may see pay.
 */
export function EmployeeForm({ action, value, branches, logins, showBank, shifts = [], managers = [], org }: {
  action: Action; value: EmployeeValue; branches: Opt[]; logins: Opt[]; showBank: boolean;
  shifts?: Opt[]; managers?: Opt[]; org?: { departments: string[]; positions: { name: string; department: string | null }[] };
}) {
  const { onSubmit, pending, alert } = useForm(action);
  const [pay, setPay] = useState(value.pay_method);
  const [clock, setClock] = useState(value.clock_in ?? "SITE");
  const [name, setName] = useState(value.full_name);
  const [dept, setDept] = useState(value.department ?? "");
  const [pos, setPos] = useState(value.position ?? "");
  // Positions of the chosen department first; any position when none is chosen.
  const positions = [...new Set((org?.positions ?? []).filter((p) => !dept || !p.department || p.department === dept).map((p) => p.name))];
  const v = value;
  const words = name.trim().split(/\s+/).filter(Boolean);
  const ini = words.length ? words.slice(0, 2).map((w) => w[0]).join("").toUpperCase() : "+";
  const CLOCK: Record<string, string> = {
    SITE: "Clocks in at the branch by GPS. Far from the branch is allowed but flagged for the manager.",
    ANYWHERE: "Drivers and reps: the location is saved, never flagged.",
    NONE: "Not on attendance: no clock-in, and payroll pays the full month.",
  };
  return (
    <form onSubmit={onSubmit} className="hrf">
      {v.id && <input type="hidden" name="id" value={v.id} />}
      <input type="hidden" name="attendance_fields" value="1" />
      <header className="hrf-head">
        <h1>{v.id ? "Edit employee" : "Add employee"}</h1>
        <p>{v.id ? `${v.code} · changes are saved with your name and the time.` : "Only the name and the branch are needed now. This does not create a login."}</p>
      </header>
      {alert}
      <div className="hrf-body">
        <aside className="hrf-aside">
          <div className="hrf-id">
            <span className="hrf-av" aria-hidden="true">{ini}</span>
            <b>{name.trim() || "New employee"}</b>
            <span>{v.id ? v.code : "Employee ID given automatically"}</span>
          </div>
          {!v.id && (
            <div className="hrf-next">
              <b>After saving</b>
              <span>Set the salary</span>
              <span>Check leave days (company defaults apply)</span>
              <span>Connect their phone for clock-in</span>
              <span>A website login, only for office staff</span>
            </div>
          )}
        </aside>

        <div className="hrf-sheet">
          <section className="hrf-sec">
            <div className="hrf-intro"><h2>Profile</h2><p>Who they are.</p></div>
            <div className="hrf-fields">
              <label className="hrf-f"><span>Full name <em>required</em></span><input name="full_name" defaultValue={v.full_name} required maxLength={200} autoFocus={!v.id} onInput={(e) => setName(e.currentTarget.value)} /></label>
              <label className="hrf-f"><span>Phone</span><input name="phone" defaultValue={v.phone ?? ""} inputMode="tel" /></label>
              <label className="hrf-f"><span>Employee ID</span>
                <input name="code" defaultValue={v.code} className="mono" style={{ textTransform: "uppercase" }} disabled={Boolean(v.id)} placeholder={v.id ? undefined : "Blank for the next number"} /></label>
              <label className="hrf-f"><span>Joining date</span><input type="date" name="joined_on" defaultValue={v.joined_on ?? ""} /></label>
              <label className="hrf-f"><span>Birthday <small>for the dashboard</small></span><input type="date" name="birth_date" defaultValue={v.birth_date ?? ""} /></label>
            </div>
          </section>

          <section className="hrf-sec">
            <div className="hrf-intro"><h2>Work</h2><p>Where they work, and who approves their requests first.</p></div>
            <div className="hrf-fields">
              <label className="hrf-f"><span>Branch <em>required</em></span><Pick name="branch_id" list={branches} value={v.branch_id} required /></label>
              <label className="hrf-f"><span>Line manager <small>approves first</small></span><Pick name="manager_id" list={managers.filter((m) => m.id !== v.id)} value={v.manager_id} empty="None" /></label>
              <div className="hrf-f"><span>Department <small><Link href="/hr/employees/departments" target="_blank">Manage departments</Link></small></span>
                <PickOrNew name="department" noun="department" options={org?.departments ?? []} value={dept} onChange={(d) => { setDept(d); setPos(""); }} /></div>
              <div className="hrf-f"><span>Position</span>
                <PickOrNew key={dept} name="position" noun="position" options={positions} value={pos} onChange={setPos} /></div>
              <fieldset className="hrf-f">
                <legend>Status</legend>
                <div className="hrf-pills">
                  {[["ACTIVE", "Active"], ["INACTIVE", "Inactive"]].map(([val, l]) => (
                    <label key={val}><input type="radio" name="status" value={val} defaultChecked={v.status === val} /><span>{l}</span></label>
                  ))}
                </div>
              </fieldset>
            </div>
          </section>

          <section className="hrf-sec">
            <div className="hrf-intro"><h2>Attendance &amp; SSB</h2><p>How they clock in, and Social Security.</p></div>
            <div className="hrf-fields">
              <fieldset className="hrf-f wide">
                <legend>Clock-in</legend>
                <div className="hrf-pills">
                  {[["SITE", "At the branch"], ["ANYWHERE", "Anywhere"], ["NONE", "Not on attendance"]].map(([val, l]) => (
                    <label key={val}><input type="radio" name="clock_in" value={val} checked={clock === val} onChange={() => setClock(val)} /><span>{l}</span></label>
                  ))}
                </div>
                <small className="hrf-hint">{CLOCK[clock]}</small>
              </fieldset>
              <label className="hrf-f"><span>Shift</span><Pick name="shift_id" list={shifts} value={v.shift_id} empty="The default shift" /></label>
              <label className="hrf-f"><span>SSB card number <small>optional</small></span><input name="ssb_no" defaultValue={v.ssb_no ?? ""} /></label>
              <label className="hrf-switch wide">
                <input type="checkbox" role="switch" name="ssb_enrolled" defaultChecked={v.ssb_enrolled !== false} />
                <span className="hrf-track" aria-hidden="true"><i /></span>
                <span><b>In Social Security (SSB)</b><small>Contributions follow the rates in pay settings.</small></span>
              </label>
            </div>
          </section>

          <section className="hrf-sec">
            <div className="hrf-intro"><h2>Payment</h2><p>How their salary is paid. The amount is set on their page.</p></div>
            <div className="hrf-fields">
              <fieldset className="hrf-f wide">
                <legend>Paid by</legend>
                <div className="hrf-pills">
                  {[["CASH", "Cash"], ["BANK", "Bank transfer"]].map(([val, l]) => (
                    <label key={val}><input type="radio" name="pay_method" value={val} checked={pay === val} onChange={() => setPay(val)} /><span>{l}</span></label>
                  ))}
                </div>
              </fieldset>
              {showBank && pay === "BANK" && <>
                <label className="hrf-f"><span>Bank</span><input name="bank_name" defaultValue={v.bank_name ?? ""} /></label>
                <label className="hrf-f"><span>Account name</span><input name="bank_account_name" defaultValue={v.bank_account_name ?? ""} /></label>
                <label className="hrf-f"><span>Account number</span><input name="bank_account_no" defaultValue={v.bank_account_no ?? ""} className="mono" /></label>
              </>}
              {!showBank && <p className="hrf-hint wide">Bank details are kept with salaries; only someone who may see salaries can view or change them.</p>}
            </div>
          </section>

          <section className="hrf-sec">
            <div className="hrf-intro"><h2>Login &amp; notes</h2><p>Most staff only need the phone app, not a login.</p></div>
            <div className="hrf-fields">
              <label className="hrf-f"><span>Linked login <small>optional</small></span><Pick name="user_id" list={logins} value={v.user_id} empty="None" /></label>
              <label className="hrf-f wide"><span>Notes</span><textarea name="notes" rows={3} defaultValue={v.notes ?? ""} placeholder="Anything worth keeping with the record" /></label>
            </div>
          </section>

          <footer className="hrf-foot">
            <span>Saved with your name and the time.</span>
            <Link className="hrf-btn" href={v.id ? `/hr/employees/${v.id}` : "/hr/employees"}>Cancel</Link>
            <button type="submit" className="hrf-btn ink" disabled={pending}>{pending ? "Saving…" : "Save employee"}</button>
          </footer>
        </div>
      </div>
    </form>
  );
}

export function SalaryForm({ action, employeeId, latest, today }: {
  action: Action; employeeId: string; today: string;
  latest: { basic: string; allowances: { name: string; amount: string }[] } | null;
}) {
  const { onSubmit, pending, alert } = useForm(action);
  const [rows, setRows] = useState(latest?.allowances.length ? latest.allowances : [{ name: "", amount: "" }]);
  return (
    <form onSubmit={onSubmit} className="fas-form">
      <input type="hidden" name="employee_id" value={employeeId} />
      {alert}
      <div className="ie-grid3">
        <label className="ie-field"><span>Effective from</span><input type="date" name="effective_from" defaultValue={today} required /></label>
        <label className="ie-field"><span>Basic monthly salary</span><Money name="basic" value={latest ? String(Number(latest.basic)) : ""} required /></label>
        <label className="ie-field"><span>Notes</span><input name="notes" /></label>
      </div>
      <table className="ie-table">
        <thead><tr><th>Recurring allowance</th><th className="r">Amount (MMK)</th><th /></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i}>
            <td><input name="allowance_name" defaultValue={r.name} placeholder="e.g. Transport" aria-label="Allowance name" /></td>
            <td className="r"><input name="allowance_amount" defaultValue={r.amount ? String(Number(r.amount)) : ""} inputMode="decimal" aria-label="Allowance amount" /></td>
            <td><button type="button" className="linkish" onClick={() => setRows(rows.filter((_, k) => k !== i))} aria-label="Remove allowance"><Trash2 size={14} /></button></td>
          </tr>))}</tbody>
      </table>
      <p className="ie-note">A change starts from its date and leaves earlier settings, and posted payslips, as they were.</p>
      <div className="fa-head-actions">
        <button type="button" className="ie-btn" onClick={() => setRows([...rows, { name: "", amount: "" }])}><Plus size={14} aria-hidden="true" /> Add allowance</button>
        <button className="ie-btn primary" disabled={pending}>{pending ? "Saving…" : "Save salary settings"}</button>
      </div>
    </form>
  );
}

// ------------------------------------------------------------- advances --

export function AdvanceForm({ action, employees, money, today, employeeId }: {
  action: Action; employees: Opt[]; money: Opt[]; today: string; employeeId?: string;
}) {
  const { onSubmit, pending, alert } = useForm(action);
  const [method, setMethod] = useState("FULL");
  return (
    <form onSubmit={onSubmit} className="ie-form">
      <Key />
      <header className="ie-title"><h1>Salary advance</h1><p>Money paid to an employee now, recovered from later payrolls.</p></header>
      {alert}
      <div className="ie-main">
        <section className="ie-card">
          <h3>Advance</h3>
          <div className="ie-grid3">
            <label className="ie-field"><span>Employee</span><Pick name="employee_id" list={employees} value={employeeId} required /></label>
            <label className="ie-field"><span>Date</span><input type="date" name="advance_date" defaultValue={today} required /></label>
            <label className="ie-field"><span>Amount</span><Money name="amount" required /></label>
          </div>
          <div className="ie-grid3" style={{ marginTop: "var(--s2)" }}>
            <label className="ie-field"><span>Paid from</span><Pick name="money_account_id" list={money} required /></label>
            <label className="ie-field"><span>Reference</span><input name="reference" /></label>
            <label className="ie-field"><span>Note</span><input name="note" /></label>
          </div>
        </section>
        <section className="ie-card">
          <h3>Recovery</h3>
          <div className="ie-grid3">
            <label className="ie-field"><span>Recover</span>
              <select name="recovery_method" value={method} onChange={(e) => setMethod(e.target.value)}>
                <option value="FULL">In full, in one payroll</option>
                <option value="FIXED">A fixed amount each payroll</option>
                <option value="MANUAL">Manually, as decided on each payroll</option>
              </select></label>
            {method === "FIXED" && <label className="ie-field"><span>Each payroll</span><Money name="recovery_amount" required /></label>}
            <label className="ie-field"><span>From payroll month</span><input type="month" name="first_period" defaultValue={today.slice(0, 7)} required /></label>
          </div>
          <p className="ie-note">Payroll suggests the recovery; it can be changed on the draft payslip, and never takes more than is outstanding.</p>
        </section>
      </div>
      <footer className="ie-bar">
        <Link className="ie-btn" href="/hr/advances"><ArrowLeft size={15} aria-hidden="true" /> Back</Link>
        <span className="ie-bar-note" />
        <button type="submit" className="ie-btn primary" disabled={pending}>{pending ? "Posting…" : "Pay advance"}</button>
      </footer>
    </form>
  );
}

export function RepayForm({ action, advanceId, money, today, outstanding }: { action: Action; advanceId: string; money: Opt[]; today: string; outstanding: string }) {
  const { onSubmit, pending, alert } = useForm(action);
  return (
    <form onSubmit={onSubmit} className="fas-form">
      <Key /><input type="hidden" name="advance_id" value={advanceId} />
      {alert}
      <label className="ie-field"><span>Date</span><input type="date" name="date" defaultValue={today} required /></label>
      <label className="ie-field"><span>Amount</span><Money name="amount" required max={outstanding} /></label>
      <label className="ie-field"><span>Paid into</span><Pick name="money_account_id" list={money} required /></label>
      <div><button className="ie-btn primary" disabled={pending}>{pending ? "Posting…" : "Record repayment"}</button></div>
    </form>
  );
}

// -------------------------------------------------------------- payroll --

export function RunForm({ action, branches, period }: { action: Action; branches: Opt[]; period: { start: string; end: string } }) {
  const { onSubmit, pending, alert } = useForm(action);
  return (
    <form onSubmit={onSubmit} className="ie-form">
      <header className="ie-title"><h1>New payroll</h1><p>A draft per branch, filled from each employee&apos;s salary settings and open advances.</p></header>
      {alert}
      <div className="ie-main">
        <section className="ie-card">
          <h3>Period</h3>
          <div className="ie-grid4">
            <label className="ie-field"><span>Period start</span><input type="date" name="period_start" defaultValue={period.start} required /></label>
            <label className="ie-field"><span>Period end</span><input type="date" name="period_end" defaultValue={period.end} required /></label>
            <label className="ie-field"><span>Posting date</span><input type="date" name="posting_date" defaultValue={period.end} required /></label>
            <label className="ie-field"><span>Kind</span>
              <select name="kind" defaultValue="REGULAR"><option value="REGULAR">Regular monthly</option><option value="SUPPLEMENTARY">Supplementary (bonus, correction)</option></select></label>
          </div>
          <div className="ie-grid3" style={{ marginTop: "var(--s2)" }}>
            <label className="ie-field"><span>Branch</span>
              <select name="branch_id" defaultValue={branches.length === 1 ? branches[0].id : "ALL"} required>
                {branches.length > 1 && <option value="ALL">All my branches (one run each)</option>}
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select></label>
            <label className="ie-field"><span>Notes</span><input name="notes" /></label>
          </div>
          <p className="ie-note">Active employees with salary settings are included; remove anyone on the draft. Nothing is prorated: adjust joiners and leavers on their payslip. A regular run leaves out anyone already in a regular run for this period.</p>
        </section>
      </div>
      <footer className="ie-bar">
        <Link className="ie-btn" href="/hr/payroll"><ArrowLeft size={15} aria-hidden="true" /> Back</Link>
        <span className="ie-bar-note" />
        <button type="submit" className="ie-btn primary" disabled={pending}>{pending ? "Preparing…" : "Prepare draft"}</button>
      </footer>
    </form>
  );
}

type SlipLine = { kind: string; label: string; amount: string; advance_id: string | null };
const EARN_KINDS = [["BASIC", "Basic salary"], ["OVERTIME", "Overtime"], ["COMMISSION", "Commission"]] as const;
const DED_KINDS = [["LATE", "Late arrivals"], ["TAX", "Income tax"], ["STATUTORY", "Employee contribution"]] as const;
/** Kinds a payslip can hold several of, each with its own description. */
const MULTI = ["ALLOWANCE", "BONUS", "FINE"] as const;
type Multi = (typeof MULTI)[number];

/** A draft payslip: every amount editable, totals as you type, net never below zero. */
export function SlipForm({ action, slipId, lines, advances }: {
  action: Action; slipId: string; lines: SlipLine[];
  advances: { id: string; advance_no: string; outstanding: string }[];
}) {
  const { onSubmit, pending, alert } = useForm(action);
  const one = (k: string) => lines.find((l) => l.kind === k);
  const [multi, setMulti] = useState(() => Object.fromEntries(MULTI.map((m) => [m, lines.filter((l) => l.kind === m).map((l) => ({ label: l.label, amount: l.amount }))])) as Record<Multi, { label: string; amount: string }[]>);
  const add = (m: Multi) => setMulti({ ...multi, [m]: [...multi[m], { label: "", amount: "" }] });
  const count = MULTI.reduce((t, m) => t + multi[m].length, 0);
  const [tot, setTot] = useState({ gross: 0, ded: 0 });
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (ref.current) recalc(ref.current); }, [count]);
  const recalc = (f: HTMLFormElement) => {
    const fd = new FormData(f), k = fd.getAll("kind").map(String), a = fd.getAll("amount").map((x) => Number(String(x).replace(/,/g, "")) || 0);
    const earn = new Set(["BASIC", "ALLOWANCE", "OVERTIME", "COMMISSION", "BONUS", "OTHER_EARNING"]);
    // The employer's SSB is the company's cost: neither gross nor a deduction.
    setTot({ gross: k.reduce((t, x, i) => t + (earn.has(x) ? a[i] : 0), 0), ded: k.reduce((t, x, i) => t + (earn.has(x) || x === "EMPLOYER_SSB" ? 0 : a[i]), 0) });
  };
  const n = (s?: string) => (s ? String(Number(s)) : "");
  const row = (kind: string, text: React.ReactNode, amt: string, extra?: { label?: string; editLabel?: boolean; advance?: string; max?: string }) => (
    <tr key={kind + (extra?.advance ?? "") + (extra?.label ?? "")}>
      <td>{extra?.editLabel
        ? <input name="label" defaultValue={extra.label} aria-label="Description"
          placeholder={kind === "ALLOWANCE" ? "Allowance name" : kind === "BONUS" ? "Bonus: what for" : kind === "FINE" ? "Fine: what for" : kind === "OTHER_EARNING" ? "Other earning: describe" : "Other deduction: describe"} />
        : <><input type="hidden" name="label" value={extra?.label ?? ""} />{text}</>}
        <input type="hidden" name="kind" value={kind} /><input type="hidden" name="advance_id" value={extra?.advance ?? ""} /></td>
      <td className="r"><input name="amount" defaultValue={amt} inputMode="decimal" placeholder={extra?.max ? `up to ${Number(extra.max).toLocaleString("en-US")}` : "0"} aria-label="Amount" /></td>
    </tr>
  );
  const fmt = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return (
    <form onSubmit={onSubmit} className="fas-form" onInput={(e) => recalc(e.currentTarget)} ref={ref}>
      <input type="hidden" name="slip_id" value={slipId} />
      {alert}
      <div className="fa-grid">
        <table className="ie-table">
          <thead><tr><th>Earnings</th><th className="r">MMK</th></tr></thead>
          <tbody>
            {row("BASIC", one("BASIC")?.label ?? "Basic salary", n(one("BASIC")?.amount), { label: one("BASIC")?.label })}
            {multi.ALLOWANCE.map((a, i) => <Fragment key={`al${i}`}>{row("ALLOWANCE", null, n(a.amount), { label: a.label, editLabel: true })}</Fragment>)}
            {EARN_KINDS.slice(1).map(([k, t]) => row(k, one(k)?.label ?? t, n(one(k)?.amount), { label: one(k)?.label }))}
            {multi.BONUS.map((a, i) => <Fragment key={`bo${i}`}>{row("BONUS", null, n(a.amount), { label: a.label, editLabel: true })}</Fragment>)}
            {row("OTHER_EARNING", null, n(one("OTHER_EARNING")?.amount), { label: one("OTHER_EARNING")?.label ?? "", editLabel: true })}
          </tbody>
          <tfoot><tr><th>Gross pay</th><th className="r">{fmt(tot.gross)}</th></tr></tfoot>
        </table>
        <table className="ie-table">
          <thead><tr><th>Deductions</th><th className="r">MMK</th></tr></thead>
          <tbody>
            {advances.map((a) => row("ADVANCE", `Advance ${a.advance_no}`, n(lines.find((l) => l.advance_id === a.id)?.amount),
              { label: `Advance ${a.advance_no}`, advance: a.id, max: a.outstanding }))}
            {DED_KINDS.map(([k, t]) => row(k, one(k)?.label ?? t, n(one(k)?.amount), { label: one(k)?.label }))}
            {multi.FINE.map((a, i) => <Fragment key={`fi${i}`}>{row("FINE", null, n(a.amount), { label: a.label, editLabel: true })}</Fragment>)}
            {row("OTHER_DEDUCTION", null, n(one("OTHER_DEDUCTION")?.amount), { label: one("OTHER_DEDUCTION")?.label ?? "", editLabel: true })}
          </tbody>
          <tfoot>
            <tr><th>Total deductions</th><th className="r">{fmt(tot.ded)}</th></tr>
            <tr><th>Net pay</th><th className="r" style={{ color: tot.gross - tot.ded < 0 ? "var(--bad)" : undefined }}>{fmt(tot.gross - tot.ded)}</th></tr>
          </tfoot>
        </table>
      </div>
      {one("EMPLOYER_SSB") && (
        <table className="ie-table" style={{ marginTop: "var(--s3)" }}>
          <thead><tr><th>Company&apos;s cost (not taken from pay)</th><th className="r">MMK</th></tr></thead>
          <tbody>{row("EMPLOYER_SSB", one("EMPLOYER_SSB")!.label, n(one("EMPLOYER_SSB")?.amount), { label: one("EMPLOYER_SSB")!.label })}</tbody>
        </table>
      )}
      <p className="ie-note">Unpaid days, approved overtime, late arrivals, perfect attendance, bonuses and fines given in the period, and SSB are worked out when the payroll is prepared (rules in Settings); change any amount here. Income tax is entered by hand. An advance can be recovered up to what is outstanding.</p>
      <div className="fa-head-actions">
        <button type="button" className="ie-btn" onClick={() => add("ALLOWANCE")}><Plus size={14} aria-hidden="true" /> Allowance</button>
        <button type="button" className="ie-btn" onClick={() => add("BONUS")}><Plus size={14} aria-hidden="true" /> Bonus</button>
        <button type="button" className="ie-btn" onClick={() => add("FINE")}><Plus size={14} aria-hidden="true" /> Fine</button>
        <button className="ie-btn primary" disabled={pending}>{pending ? "Saving…" : "Save payslip"}</button>
      </div>
    </form>
  );
}

export function PostRunForm({ action, runId }: { action: Action; runId: string }) {
  const { onSubmit, pending, alert } = useForm(action, undefined, "Post this payroll to the ledger? Payslips are then fixed.");
  return (
    <form onSubmit={onSubmit}>
      <input type="hidden" name="run_id" value={runId} />{alert}
      <button className="ie-btn primary" disabled={pending}>{pending ? "Posting…" : "Post payroll"}</button>
    </form>
  );
}

/**
 * Pays the run. A batch by default: everything unpaid, one voucher whose
 * total and "Salary payment" are all the books show. Paying chosen employees
 * separately (the table's checkboxes, form="hr-pay") is for payroll users
 * only and warns first: such a voucher's amount is that person's net pay.
 */
export function PayForm({ action, runId, money, today, due, canSplit }: {
  action: Action; runId: string; money: Opt[]; today: string; due: string; canSplit: boolean;
}) {
  const [split, setSplit] = useState(false);
  const { onSubmit, pending, alert } = useForm(action, undefined, split
    ? "Pay the ticked employees separately? A payment for one employee shows their net salary as the voucher amount in the cash or bank book. Its details are restricted to payroll users."
    : undefined);
  return (
    <form id="hr-pay" onSubmit={onSubmit} className="fas-form">
      <Key /><input type="hidden" name="run_id" value={runId} /><input type="hidden" name="mode" value={split ? "individual" : "batch"} />
      {alert}
      <label className="ie-field"><span>Payment date</span><input type="date" name="date" defaultValue={today} required /></label>
      <label className="ie-field"><span>Paid from</span><Pick name="money_account_id" list={money} required /></label>
      {canSplit && (
        <label className="ie-field" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} />
          <span>Pay the employees ticked in the table separately</span>
        </label>
      )}
      {split
        ? <div className="alert" role="note">An individual payment&apos;s amount may reveal the employee&apos;s net salary to anyone who reads the cash or bank book. Its voucher and journal open only for payroll users.</div>
        : <p className="ie-note">Pays everything unpaid ({due} MMK) as one batch voucher. The cash or bank book shows only &ldquo;Salary payment&rdquo; and the batch total.</p>}
      <div><button className="ie-btn primary" disabled={pending}>{pending ? "Posting…" : split ? "Pay ticked employees" : "Pay batch"}</button></div>
    </form>
  );
}

export function ReverseRunForm({ action, runId }: { action: Action; runId: string }) {
  const { onSubmit, pending, alert } = useForm(action, undefined, "Reverse this payroll? Its journal is voided and its advance recoveries stop counting.");
  return (
    <form onSubmit={onSubmit} className="fas-form">
      <input type="hidden" name="run_id" value={runId} />{alert}
      <label className="ie-field"><span>Reason</span><input name="reason" required /></label>
      <div><button className="ie-btn" disabled={pending}>{pending ? "Reversing…" : "Reverse payroll"}</button></div>
    </form>
  );
}

// ------------------------------------------------------------- settings --

const SETTINGS: [string, string, string][] = [
  ["advance_account_id", "Employee Salary Advance", "asset"], ["payable_account_id", "Salary Payable", "liability"],
  ["basic_account_id", "Basic salary expense", "expense"], ["allowance_account_id", "Allowances expense", "expense"],
  ["overtime_account_id", "Overtime expense", "expense"], ["commission_account_id", "Commission expense", "expense"],
  ["bonus_account_id", "Bonus expense", "expense"], ["other_earning_account_id", "Other earnings expense", "expense"],
  ["tax_account_id", "Income tax withheld (payable)", "liability"], ["statutory_account_id", "Employee contributions (payable)", "liability"],
  ["other_deduction_account_id", "Other deductions, lates & fines", "any"],
  ["employer_ssb_account_id", "Employer SSB expense", "expense"],
];

export function HrSettingsForm({ action, value, accounts }: {
  action: Action; value: Record<string, string | null>; accounts: (Opt & { type: string })[];
}) {
  const { onSubmit, pending, alert } = useForm(action, "Settings saved.");
  const of = (t: string) => accounts.filter((a) => t === "any" ? a.type !== "EXPENSE" : a.type === t.toUpperCase());
  return (
    <form onSubmit={onSubmit} className="fas-form">
      {alert}
      <div className="ie-grid3">
        {SETTINGS.map(([k, l, t]) => (
          <label key={k} className="ie-field"><span>{l}</span><Pick name={k} list={of(t)} value={value[k]} empty="Not set" /></label>
        ))}
      </div>
      <p className="ie-note">Payroll runs monthly. Accounts are chosen from your chart; none are created. A payroll will not post while an account it needs is not set.</p>
      <div><button className="ie-btn primary" disabled={pending}>{pending ? "Saving…" : "Save settings"}</button></div>
    </form>
  );
}

/** How payroll reads attendance, and SSB: one row per setting, as the Astryx preview (#settings). */
export function PaySettingsForm({ action, value }: { action: Action; value: Record<string, unknown> }) {
  const { onSubmit, pending, alert } = useForm(action, "Settings saved.");
  const v = value;
  const [ssb, setSsb] = useState(Boolean(v.ssb_enabled));
  const [basis, setBasis] = useState(String(v.day_rate_basis ?? "MONTH_30"));
  const [emp, setEmp] = useState(String(Number(v.ssb_employee_pct ?? 2))), [er, setEr] = useState(String(Number(v.ssb_employer_pct ?? 3)));
  const [cap, setCap] = useState(v.ssb_wage_cap == null ? "" : Number(v.ssb_wage_cap).toLocaleString("en-US"));
  const [late, setLate] = useState(String(v.late_mode ?? "OFF"));
  const [lateAmt, setLateAmt] = useState(v.late_amount == null ? "" : String(Number(v.late_amount)));
  const [lateFree, setLateFree] = useState(String(Number(v.late_free ?? 0)));
  const [every, setEvery] = useState(String(Number(v.late_every ?? 3))), [part, setPart] = useState(String(Number(v.late_days ?? 0.5)));
  const lateEx = (() => {
    const a = Number(lateAmt.replace(/,/g, "")) || 0, free = Number(lateFree) || 0, paid = Math.max(0, 5 - free);
    if (late === "PER_TIME") return `Late 5 times: ${paid} × ${a.toLocaleString("en-US")} = ${(paid * a).toLocaleString("en-US")}`;
    if (late === "PER_MINUTE") return `Late 5 times, 15 min each: ${paid * 15} min × ${a.toLocaleString("en-US")} = ${(paid * 15 * a).toLocaleString("en-US")}`;
    if (late === "PER_LATES") { const u = Math.floor(paid / Math.max(1, Number(every) || 1)); return `Late 5 times: ${u} × ${part === "1" ? "a day" : "half a day"} of pay`; }
    return "";
  })();
  const capN = Number(cap.replace(/,/g, "")) || null;
  const ex = capN ? Math.max(capN * 1.5, 100000) : 450000, base = capN && ex > capN ? capN : ex;
  const k = (n: number) => Math.round(n).toLocaleString("en-US");
  const sw = (name: string, label: string, checked?: boolean, onChange?: (c: boolean) => void) => (
    <label className="hr3-switch"><input type="checkbox" name={name} {...(onChange ? { checked, onChange: (e) => onChange(e.target.checked) } : { defaultChecked: checked })} /><i />{label}</label>
  );
  return (
    <form onSubmit={onSubmit}>
      {alert}
      <div className="hr3-cardhead"><h2>Pay from attendance</h2></div>
      <input type="hidden" name="day_rate_basis" value={basis} />
      <div className="hr3-set"><div><b>Day rate</b><small>What one day of basic is worth; the hour rate is this ÷ the shift&apos;s hours.</small></div>
        <div className="hr3-seg" role="radiogroup" aria-label="Day rate">
          {[["MONTH_30", "Basic ÷ 30"], ["WORKING_DAYS", "÷ working days"]].map(([val, l]) => (
            <button key={val} type="button" role="radio" aria-checked={basis === val} className={basis === val ? "on" : ""} onClick={() => setBasis(val)}>{l}</button>
          ))}
        </div></div>
      <div className="hr3-set"><div><b>Overtime pays</b><small>Times the hour rate, for approved overtime.</small></div>
        <span><input className="short" name="overtime_multiplier" inputMode="decimal" defaultValue={String(Number(v.overtime_multiplier ?? 2))} aria-label="Overtime multiple" /> ×</span></div>
      <div className="hr3-set"><div><b>Absent days come off basic</b><small>Working days with no clock-in and no leave.</small></div>{sw("deduct_absence", "", v.deduct_absence !== false)}</div>
      <div className="hr3-set"><div><b>Unpaid leave comes off basic</b><small>Approved leave of an unpaid type.</small></div>{sw("deduct_unpaid_leave", "", v.deduct_unpaid_leave !== false)}</div>

      <div className="hr3-cardhead" style={{ borderTop: "1px solid var(--line)" }}><h2>Late arrivals</h2></div>
      <input type="hidden" name="late_mode" value={late} />
      <div className="hr3-set"><div><b>Late costs</b><small>Late means after the shift&apos;s grace minutes (Attendance setup).</small></div>
        <div className="hr3-seg" role="radiogroup" aria-label="Late costs">
          {[["OFF", "Nothing"], ["PER_TIME", "Each time"], ["PER_MINUTE", "Per minute"], ["PER_LATES", "Every few lates"]].map(([val, l]) => (
            <button key={val} type="button" role="radio" aria-checked={late === val} className={late === val ? "on" : ""} onClick={() => setLate(val)}>{l}</button>
          ))}
        </div></div>
      <div className={late === "OFF" ? "hr3-off" : ""}>
        {(late === "PER_TIME" || late === "PER_MINUTE") && (
          <div className="hr3-set"><div><b>{late === "PER_TIME" ? "Amount each time" : "Amount per minute late"}</b><small>Kyat taken from pay.</small></div>
            <input className="short" name="late_amount" inputMode="decimal" value={lateAmt} onChange={(e) => setLateAmt(e.target.value)} aria-label="Late amount" /></div>
        )}
        {late === "PER_LATES" && (
          <div className="hr3-set"><div><b>Every</b><small>So many lates in a month cost part of a day&apos;s pay (the day rate above).</small></div>
            <span className="hr3-inline">
              <input className="short" name="late_every" inputMode="numeric" value={every} onChange={(e) => setEvery(e.target.value)} aria-label="Lates" /> lates =
              <span className="hr3-seg" role="radiogroup" aria-label="Part of a day">
                {[["0.5", "½ day"], ["1", "1 day"]].map(([val, l]) => <button key={val} type="button" role="radio" aria-checked={part === val} className={part === val ? "on" : ""} onClick={() => setPart(val)}>{l}</button>)}
              </span>
              <input type="hidden" name="late_days" value={part} />
            </span></div>
        )}
        <div className="hr3-set"><div><b>Free lates each month</b><small>The first ones cost nothing.</small></div>
          <input className="short" name="late_free" inputMode="numeric" value={lateFree} onChange={(e) => setLateFree(e.target.value)} aria-label="Free lates" /></div>
        {lateEx && <div className="hr3-set"><div><b>Example</b><small>Shown on the payslip as its own line; change it there if needed.</small></div><b className="num">{lateEx}</b></div>}
      </div>

      <div className="hr3-cardhead" style={{ borderTop: "1px solid var(--line)" }}><h2>Perfect attendance bonus</h2></div>
      <div className="hr3-set"><div><b>Bonus</b><small>Paid to staff on attendance with no absent day and no unpaid leave in the month. Blank for none.</small></div>
        <input name="perfect_bonus" inputMode="decimal" defaultValue={v.perfect_bonus == null || Number(v.perfect_bonus) === 0 ? "" : Number(v.perfect_bonus).toLocaleString("en-US")} placeholder="No bonus" aria-label="Perfect attendance bonus" /></div>
      <div className="hr3-set"><div><b>Lates allowed</b><small>More lates than this and the bonus is not paid.</small></div>
        <input className="short" name="perfect_max_late" inputMode="numeric" defaultValue={String(Number(v.perfect_max_late ?? 0))} aria-label="Lates allowed" /></div>
      <div className="hr3-set"><div><b>Paid leave keeps the bonus</b><small>Off: any day on leave loses it.</small></div>{sw("perfect_leave_ok", "", v.perfect_leave_ok !== false)}</div>

      <div className="hr3-cardhead" style={{ borderTop: "1px solid var(--line)" }}><h2>Social Security (SSB)</h2>{sw("ssb_enabled", ssb ? "On" : "Off", ssb, setSsb)}</div>
      <div className={ssb ? "" : "hr3-off"}>
        <div className="hr3-set"><div><b>Employee share</b><small>Taken from pay.</small></div><span><input className="short" name="ssb_employee_pct" inputMode="decimal" value={emp} onChange={(e) => setEmp(e.target.value)} aria-label="Employee share" /> %</span></div>
        <div className="hr3-set"><div><b>Employer share</b><small>Paid by the company on top; set its expense account below.</small></div><span><input className="short" name="ssb_employer_pct" inputMode="decimal" value={er} onChange={(e) => setEr(e.target.value)} aria-label="Employer share" /> %</span></div>
        <div className="hr3-set"><div><b>Wage cap</b><small>Wages above this are not counted. Blank for none.</small></div><input name="ssb_wage_cap" inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} placeholder="No cap" aria-label="Wage cap" /></div>
        <div className="hr3-set"><div><b>Example</b><small>A {k(ex)} wage pays on {k(base)}.</small></div><b className="num">{k(base * (Number(emp) || 0) / 100)} + {k(base * (Number(er) || 0) / 100)}</b></div>
      </div>
      <div className="hr3-cardfoot" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <span>Check the SSB rates and cap with the Social Security Board. Each employee can be left out on their page. These apply to payroll prepared from now on.</span>
        <button className="hr3-btn primary" disabled={pending}>{pending ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}
