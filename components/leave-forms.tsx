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

export function DecideLeave({ action, id, label, compact }: { action: Action; id: string; label: string; compact?: boolean }) {
  const { submit, pending, alert } = useAct(action, "Saved");
  if (compact) return (
    <form className="att-decide hrx-decide" onSubmit={submit}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" name="decision" value="REJECT" className="hrx-round" aria-label="Reject" disabled={pending}><X size={14} aria-hidden="true" /></button>
      <button type="submit" name="decision" value="APPROVE" className="hrx-round ink" aria-label={label} title={label} disabled={pending}><Check size={14} aria-hidden="true" /></button>
      {alert}
    </form>
  );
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

// ------------------------------------------------- the preview's ask form --

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const iso = (y: number, m: number, d: number) => `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/**
 * A month grid that picks a first and last day, in the shape of the Astryx
 * Calendar (range mode): Monday first, days before min disabled, days off
 * greyed, holidays dotted.
 */
export function RangeCalendar({ from, to, onChange, min, workDays, holidays, today }: {
  from: string; to: string; onChange: (from: string, to: string) => void; min?: string;
  workDays: number[] | null; holidays: Set<string>; today: string;
}) {
  const [view, setView] = useState(() => ({ y: Number(from.slice(0, 4)), m: Number(from.slice(5, 7)) - 1 }));
  const [picking, setPicking] = useState(false);
  const first = new Date(Date.UTC(view.y, view.m, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate();
  const work = workDays ?? [1, 2, 3, 4, 5, 6];
  const move = (n: number) => setView((v) => { const d = new Date(Date.UTC(v.y, v.m + n, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() }; });
  const pick = (d: string) => {
    if (!picking || d < from) { onChange(d, d); setPicking(true); }
    else { onChange(from, d); setPicking(false); }
  };
  return (
    <div className="rc">
      <div className="rc-head">
        <button type="button" className="hr3-btn ghost sm" onClick={() => move(-1)} aria-label="Previous month">‹</button>
        <b>{MONTHS[view.m]} {view.y}</b>
        <button type="button" className="hr3-btn ghost sm" onClick={() => move(1)} aria-label="Next month">›</button>
      </div>
      <div className="rc-grid">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((w) => <span key={w} className="rc-wd">{w}</span>)}
        {Array.from({ length: lead }, (_, i) => <span key={`x${i}`} className="rc-d out" />)}
        {Array.from({ length: count }, (_, i) => {
          const d = iso(view.y, view.m, i + 1);
          const wd = ((lead + i) % 7) + 1;
          const inRange = d >= from && d <= to;
          const cls = ["rc-d", !work.includes(wd) ? "off" : "", holidays.has(d) ? "hol" : "", d === today ? "today" : "",
            inRange && d === from ? "first" : "", inRange && d === to ? "last" : "", inRange && d !== from && d !== to ? "mid" : ""].filter(Boolean).join(" ");
          return <button key={d} type="button" className={cls} disabled={!!min && d < min} onClick={() => pick(d)} aria-pressed={inRange}><span>{i + 1}</span></button>;
        })}
      </div>
    </div>
  );
}

const shortDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** Ask for leave (or, with employees, record it as HR): calendar on the left, choices and the count on the right. */
export function LeaveAsk({ action, types, workDays, holidays, today, employees, min }: {
  action: Action; types: TypeOpt[]; workDays: number[] | null; holidays: string[]; today: string;
  employees?: { id: string; label: string }[]; min?: string;
}) {
  const { submit, pending, alert } = useAct(action, employees ? "Leave recorded" : "Leave requested", true);
  const [typeId, setTypeId] = useState(types[0]?.id ?? "");
  const [from, setFrom] = useState(today), [to, setTo] = useState(today);
  const [part, setPart] = useState<"FULL" | "AM" | "PM">("FULL");
  const hol = useMemo(() => new Set(holidays), [holidays]);
  const t = types.find((x) => x.id === typeId);
  const single = from === to;
  const usePart = single && t?.half_days ? part : "FULL";
  const days = t ? leaveDays({ from, to, part: usePart, counts: t.counts, workDays, holidays: hol }) : 0;
  const over = t?.left != null && days > t.left;
  const span = single ? shortDate(from) : `${shortDate(from)} – ${shortDate(to)}`;
  return (
    <form onSubmit={submit}>
      <input type="hidden" name="leave_type_id" value={typeId} />
      <input type="hidden" name="start_date" value={from} />
      <input type="hidden" name="end_date" value={to} />
      <input type="hidden" name="part" value={usePart} />
      <div className="hr3-askbody">
        <RangeCalendar from={from} to={to} onChange={(f, l) => { setFrom(f); setTo(l); }} min={min} workDays={workDays} holidays={hol} today={today} />
        <div className="hr3-askside">
          {employees && (<><span>Employee</span>
            <select name="employee_id" required defaultValue="" className="hr3-input"><option value="">Choose…</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}</select></>)}
          <span>Type</span>
          <div className="hr3-seg" role="radiogroup" aria-label="Type of leave">
            {types.map((x) => (
              <button key={x.id} type="button" role="radio" aria-checked={x.id === typeId} className={x.id === typeId ? "on" : ""} onClick={() => setTypeId(x.id)}>
                {x.name.replace(/ leave$/i, "")}
              </button>
            ))}
          </div>
          {single && t?.half_days && (<><span>Day</span>
            <div className="hr3-seg fill" role="radiogroup" aria-label="Part of the day">
              {([["FULL", "Whole day"], ["AM", "Morning"], ["PM", "Afternoon"]] as const).map(([v, l]) => (
                <button key={v} type="button" role="radio" aria-checked={part === v} className={part === v ? "on" : ""} onClick={() => setPart(v)}>{l}</button>
              ))}
            </div></>)}
          <span>Reason <small className="hr3-muted">(optional)</small></span>
          <input name="reason" maxLength={300} className="hr3-input" />
          {alert}
          <div className="hr3-sum">
            <div>
              <b className={over ? "over" : ""}>{days > 0 ? `${fmt(days)}${t?.counts === "CALENDAR" ? " (calendar)" : ""}` : "No working days picked"}</b>
              <div className="hr3-muted">{span}{t?.left != null && !employees ? ` · ${over ? `only ${fmt(t.left)} left` : `leaves ${fmt(t.left - days)} of ${t.name.toLowerCase()}`}` : ""}</div>
            </div>
            <button type="submit" className="hr3-btn primary lg" disabled={pending || days <= 0 || over}>
              {pending ? "Sending…" : employees ? `Record ${days > 0 ? fmt(days) : "leave"}` : `Ask for ${days > 0 ? fmt(days) : "leave"}`}
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}
