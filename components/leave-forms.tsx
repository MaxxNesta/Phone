"use client";

import { startTransition, useActionState, useMemo, useState } from "react";
import { Check, X, Send } from "lucide-react";
import type { ActionResult } from "@/lib/actions";
import { useNotice } from "@/components/toast";
import { leaveDays } from "@/lib/attendance-calc";

type Action = (p: unknown, fd: FormData) => Promise<ActionResult>;

function useAct(action: Action, ok: string, reset = false) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action as never, null);
  useNotice(state, { ok });
  const alert = state && "error" in state ? <div className="alert" role="alert">{state.error}</div> : null;
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(() => formAction(fd));
    if (reset) setTimeout(() => form.reset(), 0);
  };
  return { submit, pending, alert };
}

export type TypeOpt = { id: string; name: string; counts: "WORKDAYS" | "CALENDAR"; half_days: boolean; left: number | null };
const fmt = (n: number) => `${n % 1 ? n.toFixed(1) : n} day${n === 1 ? "" : "s"}`;

/**
 * Ask for leave (or, with employees, record it for someone as HR). The day
 * count shown is worked out the way the server does: working days less
 * holidays, or every day for calendar-day types.
 */
export function LeaveForm({ action, types, workDays, holidays, today, employees, minDate }: {
  action: Action; types: TypeOpt[]; workDays: number[] | null; holidays: string[]; today: string;
  employees?: { id: string; label: string }[]; minDate?: string;
}) {
  const { submit, pending, alert } = useAct(action, employees ? "Leave recorded" : "Leave requested", true);
  const [typeId, setTypeId] = useState(types[0]?.id ?? "");
  const [from, setFrom] = useState(today), [to, setTo] = useState(today), [part, setPart] = useState<"FULL" | "AM" | "PM">("FULL");
  const t = types.find((x) => x.id === typeId);
  const single = from === to;
  const hol = useMemo(() => new Set(holidays), [holidays]);
  const days = t && from && to >= from ? leaveDays({ from, to, part: single ? part : "FULL", counts: t.counts, workDays, holidays: hol }) : 0;
  const over = t?.left != null && days > t.left;
  return (
    <form className="lv-form" onSubmit={submit}>
      <div className="ie-grid4">
        {employees && (
          <label className="ie-field"><span>Employee</span>
            <select name="employee_id" required defaultValue=""><option value="">Choose…</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}</select></label>
        )}
        <label className="ie-field"><span>Type</span>
          <select name="leave_type_id" value={typeId} onChange={(e) => setTypeId(e.target.value)} required>
            {types.map((x) => <option key={x.id} value={x.id}>{x.name}{x.left != null && !employees ? ` · ${fmt(x.left)} left` : ""}</option>)}
          </select></label>
        <label className="ie-field"><span>From</span><input type="date" name="start_date" value={from} min={minDate}
          onChange={(e) => { setFrom(e.target.value); if (e.target.value > to) setTo(e.target.value); }} required /></label>
        <label className="ie-field"><span>To</span><input type="date" name="end_date" value={to} min={from} onChange={(e) => setTo(e.target.value)} required /></label>
        {single && t?.half_days && (
          <label className="ie-field"><span>Day</span>
            <select name="part" value={part} onChange={(e) => setPart(e.target.value as "FULL")}>
              <option value="FULL">Whole day</option><option value="AM">Morning only</option><option value="PM">Afternoon only</option>
            </select></label>
        )}
        <label className="ie-field lv-reason"><span>Reason <small className="fa-muted">(optional)</small></span><input name="reason" maxLength={300} /></label>
      </div>
      {alert}
      <div className="att-row-end">
        <span className={over ? "lv-over" : "fa-muted"}>
          {days > 0 ? `${fmt(days)}${t?.counts === "CALENDAR" ? " (calendar days)" : ""}` : "No working days in those dates"}
          {over && ` — only ${fmt(t!.left!)} left`}
        </span>
        <button type="submit" className="ie-btn primary" disabled={pending || days <= 0}>
          <Send size={15} aria-hidden="true" /> {pending ? "Sending…" : employees ? "Record leave" : `Ask for ${days > 0 ? fmt(days) : "leave"}`}
        </button>
      </div>
    </form>
  );
}

export function DecideLeave({ action, id, label }: { action: Action; id: string; label: string }) {
  const { submit, pending, alert } = useAct(action, "Saved");
  return (
    <form className="att-decide" onSubmit={submit}>
      <input type="hidden" name="id" value={id} />
      <input name="note" placeholder="Note (optional)" className="lv-note" maxLength={300} />
      <button type="submit" name="decision" value="APPROVE" className="ie-btn primary sm" disabled={pending}><Check size={14} aria-hidden="true" /> {label}</button>
      <button type="submit" name="decision" value="REJECT" className="ie-btn sm" disabled={pending}><X size={14} aria-hidden="true" /> Reject</button>
      {alert}
    </form>
  );
}

export function CancelLeave({ action, id }: { action: Action; id: string }) {
  const { submit, pending, alert } = useAct(action, "Leave cancelled");
  return (
    <form onSubmit={(e) => { if (!confirm("Cancel this leave?")) { e.preventDefault(); return; } submit(e); }}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" className="ie-btn sm" disabled={pending}>Cancel</button>{alert}
    </form>
  );
}

export type LeaveTypeValue = { id?: string; code: string; name: string; days_per_year: string | null; paid: boolean; counts: string; half_days: boolean; min_service_months: number; seq: number; is_active: boolean };

export function LeaveTypeForm({ action, value }: { action: Action; value: LeaveTypeValue }) {
  const v = value;
  const { submit, pending, alert } = useAct(action, "Leave type saved", !v.id);
  const [counts, setCounts] = useState(v.counts);
  return (
    <form className="att-shift" onSubmit={submit}>
      {v.id && <input type="hidden" name="id" value={v.id} />}
      <div className="ie-grid4">
        <label className="ie-field"><span>Code</span><input name="code" defaultValue={v.code} required className="mono" style={{ textTransform: "uppercase" }} /></label>
        <label className="ie-field"><span>Name</span><input name="name" defaultValue={v.name} required /></label>
        <label className="ie-field"><span>Days a year <small className="fa-muted">(blank: no limit)</small></span><input name="days_per_year" inputMode="decimal" defaultValue={v.days_per_year ?? ""} /></label>
        <label className="ie-field"><span>Service needed (months)</span><input type="number" name="min_service_months" min={0} max={600} defaultValue={v.min_service_months} /></label>
        <label className="ie-field"><span>Counts</span>
          <select name="counts" value={counts} onChange={(e) => setCounts(e.target.value)}>
            <option value="WORKDAYS">Working days only</option><option value="CALENDAR">Every day (calendar)</option></select></label>
        <label className="ie-field"><span>Order</span><input type="number" name="seq" defaultValue={v.seq} /></label>
      </div>
      <fieldset className="att-days">
        <label><input type="checkbox" name="paid" defaultChecked={v.paid} /> Paid</label>
        {counts === "WORKDAYS" && <label><input type="checkbox" name="half_days" defaultChecked={v.half_days} /> Half days allowed</label>}
        {v.id && <label><input type="checkbox" name="retired" defaultChecked={!v.is_active} /> Retired</label>}
      </fieldset>
      {alert}
      <div className="att-row-end"><span /><button type="submit" className="ie-btn primary" disabled={pending}>{pending ? "Saving…" : v.id ? "Save" : "Add leave type"}</button></div>
    </form>
  );
}

/** One cell of the balances grid: a person's days of one type for the year. Blank = the type's days. */
export function EntitlementCell({ action, employeeId, typeId, year, own, days, fallback }: {
  action: Action; employeeId: string; typeId: string; year: number; own: boolean; days: number | null; fallback: number | null;
}) {
  const { submit, pending, alert } = useAct(action, "Days saved");
  return (
    <form className="lv-cell" onSubmit={submit}>
      <input type="hidden" name="employee_id" value={employeeId} /><input type="hidden" name="leave_type_id" value={typeId} /><input type="hidden" name="year" value={year} />
      <input name="days" inputMode="decimal" defaultValue={own && days != null ? String(days) : ""} placeholder={fallback == null ? "—" : String(fallback)}
        className={own ? "lv-own" : ""} aria-label="Days this year" disabled={pending}
        onBlur={(e) => { const f = e.currentTarget.form; if (f && e.currentTarget.value !== e.currentTarget.defaultValue) f.requestSubmit(); }} />
      {alert}
    </form>
  );
}
