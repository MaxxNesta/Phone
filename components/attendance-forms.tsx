"use client";

import { startTransition, useActionState, useEffect, useState } from "react";
import { LogIn, LogOut, MapPin, MapPinOff, LocateFixed, Check, X, Trash2 } from "lucide-react";
import type { ActionResult } from "@/lib/actions";
import { useNotice } from "@/components/toast";

type Action = (p: unknown, fd: FormData) => Promise<ActionResult>;

/** Action state, toast, error banner; submitted by hand so a refusal keeps what was typed. */
function useAct(action: Action, ok?: string, reset = false) {
  const [state, formAction, pending] = useActionState<ActionResult | null, FormData>(action as never, null);
  useNotice(state, ok ? { ok } : {});
  const alert = state && "error" in state ? <div className="alert" role="alert">{state.error}</div> : null;
  const submit = (e: React.FormEvent<HTMLFormElement>, extra?: Record<string, string>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form, (e.nativeEvent as SubmitEvent).submitter);
    for (const [k, v] of Object.entries(extra ?? {})) fd.set(k, v);
    startTransition(() => formAction(fd));
    if (reset) setTimeout(() => form.reset(), 0);
  };
  return { submit, pending, alert, state };
}

// ---------------------------------------------------------------- punch --

type Fix = { lat: number; lng: number; accuracy: number } | null;
type GeoState = "asking" | "ok" | "denied" | "unavailable";

/**
 * Clock in or out, with the browser's position. The position is asked for
 * when the page opens so the button is ready; if it is refused, the punch
 * still goes through and is flagged for the manager.
 */
export function PunchCard({ action, isIn, since, site, mode }: {
  action: Action; isIn: boolean; since: string | null;
  site: { lat: number; lng: number; radius: number } | null; mode: "SITE" | "ANYWHERE";
}) {
  // The toast names what was sent, not what the page shows once it has re-rendered.
  const [sent, setSent] = useState<"IN" | "OUT">("IN");
  const { submit, pending, alert } = useAct(action, sent === "IN" ? "Clocked in" : "Clocked out");
  const [fix, setFix] = useState<Fix>(null);
  const [geo, setGeo] = useState<GeoState>("asking");
  const [clock, setClock] = useState("");

  useEffect(() => {
    const tick = () => setClock(new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }));
    tick();
    const t = setInterval(tick, 10_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!("geolocation" in navigator)) { setGeo("unavailable"); return; }
    const id = navigator.geolocation.watchPosition(
      (p) => { setFix({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }); setGeo("ok"); },
      (e) => setGeo(e.code === e.PERMISSION_DENIED ? "denied" : "unavailable"),
      { enableHighAccuracy: true, maximumAge: 30_000, timeout: 20_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, []);

  let where: { ok: boolean; text: string };
  if (geo === "asking") where = { ok: true, text: "Finding your location…" };
  else if (geo !== "ok" || !fix) where = { ok: false, text: geo === "denied" ? "Location is blocked in this browser. You can still clock in; it will be flagged." : "Location unavailable. You can still clock in; it will be flagged." };
  else if (mode === "ANYWHERE") where = { ok: true, text: `Location recorded (±${Math.round(fix.accuracy)} m)` };
  else if (!site) where = { ok: true, text: "Location recorded. This branch has no pin set yet." };
  else {
    const d = metres(fix.lat, fix.lng, site.lat, site.lng);
    where = d <= site.radius
      ? { ok: true, text: `At the branch · ${d} m from the pin` }
      : { ok: false, text: `Not at the branch · ${d.toLocaleString()} m from the pin (allowed ${site.radius} m). It will be flagged.` };
  }

  return (
    <form className="att-punch" onSubmit={(e) => { setSent(isIn ? "OUT" : "IN"); submit(e, fix ? { lat: String(fix.lat), lng: String(fix.lng), accuracy: String(fix.accuracy) } : {}); }}>
      <input type="hidden" name="kind" value={isIn ? "OUT" : "IN"} />
      <div className="att-clock">
        <strong>{clock || "—"}</strong>
        <span>{isIn ? `Clocked in since ${since}` : "Not clocked in"}</span>
      </div>
      <button type="submit" className={`ie-btn primary att-punch-btn${isIn ? " out" : ""}`} disabled={pending}>
        {isIn ? <LogOut size={18} aria-hidden="true" /> : <LogIn size={18} aria-hidden="true" />}
        {pending ? "Saving…" : isIn ? "Clock out" : "Clock in"}
      </button>
      <p className={`att-where${where.ok ? "" : " warn"}`}>
        {where.ok ? <MapPin size={15} aria-hidden="true" /> : <MapPinOff size={15} aria-hidden="true" />} {where.text}
      </p>
      {alert}
    </form>
  );
}

function metres(lat1: number, lng1: number, lat2: number, lng2: number) {
  const r = 6_371_000, rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
  return Math.round(2 * r * Math.asin(Math.sqrt(a)));
}

// ---------------------------------------------------------- corrections --

/** Ask to set a day's times; for a manager correcting someone else, it applies at once. */
export function CorrectionForm({ action, employeeId, today, day, applies }: {
  action: Action; employeeId?: string; today: string; day?: string; applies: boolean;
}) {
  const { submit, pending, alert } = useAct(action, applies ? "Day corrected" : "Request sent", true);
  return (
    <form className="att-correct" onSubmit={(e) => submit(e)}>
      {employeeId && <input type="hidden" name="employee_id" value={employeeId} />}
      <div className="ie-grid4">
        <label className="ie-field"><span>Day</span><input type="date" name="day" max={today} defaultValue={day ?? today} required /></label>
        <label className="ie-field"><span>Clock in</span><input type="time" name="in_time" /></label>
        <label className="ie-field"><span>Clock out</span><input type="time" name="out_time" /></label>
        <label className="ie-field"><span>Reason</span><input name="reason" required maxLength={300} placeholder="Forgot to clock out" /></label>
      </div>
      {alert}
      <div className="att-row-end">
        <span className="fa-muted">Leave a time blank to keep it as it is. An out time before the in time is the next morning.</span>
        <button type="submit" className="ie-btn primary" disabled={pending}>{pending ? "Saving…" : applies ? "Correct the day" : "Send request"}</button>
      </div>
    </form>
  );
}

export function DecideButtons({ action, id, compact }: { action: Action; id: string; compact?: boolean }) {
  const { submit, pending, alert } = useAct(action, "Saved");
  if (compact) return (
    <form className="att-decide hrx-decide" onSubmit={(e) => submit(e)}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" name="decision" value="REJECTED" className="hrx-round" aria-label="Reject" disabled={pending}><X size={14} aria-hidden="true" /></button>
      <button type="submit" name="decision" value="APPROVED" className="hrx-round ink" aria-label="Approve" disabled={pending}><Check size={14} aria-hidden="true" /></button>
      {alert}
    </form>
  );
  return (
    <form className="att-decide" onSubmit={(e) => submit(e)}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" name="decision" value="APPROVED" className="ie-btn primary sm" disabled={pending}><Check size={14} aria-hidden="true" /> Approve</button>
      <button type="submit" name="decision" value="REJECTED" className="ie-btn sm" disabled={pending}><X size={14} aria-hidden="true" /> Reject</button>
      {alert}
    </form>
  );
}

export function CancelButton({ action, id }: { action: Action; id: string }) {
  const { submit, pending } = useAct(action, "Request cancelled");
  return (
    <form onSubmit={(e) => submit(e)}><input type="hidden" name="id" value={id} />
      <button type="submit" className="ie-btn sm" disabled={pending}>Cancel</button></form>
  );
}

// ---------------------------------------------------------------- setup --

const DAYS = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [7, "Sun"]] as const;

export type ShiftValue = { id?: string; code: string; name: string; start_time: string; end_time: string; grace: number; brk: number; days: number[]; is_default: boolean; is_active: boolean };

export function ShiftForm({ action, value }: { action: Action; value: ShiftValue }) {
  const { submit, pending, alert } = useAct(action, "Shift saved", !value.id);
  const v = value;
  return (
    <form className="att-shift" onSubmit={(e) => submit(e)}>
      {v.id && <input type="hidden" name="id" value={v.id} />}
      <div className="ie-grid4">
        <label className="ie-field"><span>Code</span><input name="code" defaultValue={v.code} required className="mono" style={{ textTransform: "uppercase" }} /></label>
        <label className="ie-field"><span>Name</span><input name="name" defaultValue={v.name} required /></label>
        <label className="ie-field"><span>Starts</span><input type="time" name="start_time" defaultValue={v.start_time} required /></label>
        <label className="ie-field"><span>Ends</span><input type="time" name="end_time" defaultValue={v.end_time} required /></label>
        <label className="ie-field"><span>Late after (minutes)</span><input type="number" name="grace_minutes" min={0} max={240} defaultValue={v.grace} /></label>
        <label className="ie-field"><span>Break (minutes)</span><input type="number" name="break_minutes" min={0} max={480} defaultValue={v.brk} /></label>
      </div>
      <fieldset className="att-days">
        <legend>Working days</legend>
        {DAYS.map(([n, l]) => (
          <label key={n}><input type="checkbox" name="work_days" value={n} defaultChecked={v.days.includes(n)} /> {l}</label>
        ))}
        <label className="att-default"><input type="checkbox" name="is_default" defaultChecked={v.is_default} /> Default for staff with no shift</label>
        {v.id && <label><input type="checkbox" name="is_active" value="off" defaultChecked={!v.is_active} /> Retired</label>}
      </fieldset>
      {alert}
      <div className="att-row-end"><span />
        <button type="submit" className="ie-btn primary" disabled={pending}>{pending ? "Saving…" : v.id ? "Save shift" : "Add shift"}</button></div>
    </form>
  );
}

export function HolidayForm({ action }: { action: Action }) {
  const { submit, pending, alert } = useAct(action, "Holiday saved", true);
  return (
    <form className="att-inline" onSubmit={(e) => submit(e)}>
      <label className="ie-field"><span>Date</span><input type="date" name="day" required /></label>
      <label className="ie-field"><span>Name</span><input name="name" required placeholder="Thingyan" /></label>
      <button type="submit" className="ie-btn primary" disabled={pending}>Add</button>
      {alert}
    </form>
  );
}

export function AttendanceFromForm({ action, value }: { action: Action; value: string | null }) {
  const { submit, pending, alert } = useAct(action, "Saved");
  return (
    <form className="att-inline" onSubmit={(e) => submit(e)}>
      <label className="ie-field"><span>Attendance starts</span><input type="date" name="attendance_from" defaultValue={value ?? ""} required /></label>
      <button type="submit" className="ie-btn primary" disabled={pending}>Save</button>
      {alert}
    </form>
  );
}

export function DeleteHoliday({ action, id }: { action: Action; id: string }) {
  const { submit, pending } = useAct(action, "Holiday removed");
  return (
    <form onSubmit={(e) => submit(e)}><input type="hidden" name="id" value={id} />
      <button type="submit" className="ie-btn sm" aria-label="Remove holiday" disabled={pending}><Trash2 size={14} aria-hidden="true" /></button></form>
  );
}

/** A branch's pin: typed, pasted from a map, or taken from where this device is now. */
export function SiteForm({ action, id, lat, lng, radius }: { action: Action; id: string; lat: string | null; lng: string | null; radius: number | null }) {
  const { submit, pending, alert } = useAct(action, "Branch location saved");
  const [la, setLa] = useState(lat ?? ""), [ln, setLn] = useState(lng ?? "");
  const [finding, setFinding] = useState(false);
  const here = () => {
    if (!("geolocation" in navigator)) return;
    setFinding(true);
    navigator.geolocation.getCurrentPosition(
      (p) => { setLa(p.coords.latitude.toFixed(6)); setLn(p.coords.longitude.toFixed(6)); setFinding(false); },
      () => setFinding(false), { enableHighAccuracy: true, timeout: 20_000 });
  };
  return (
    <form className="att-inline" onSubmit={(e) => submit(e)}>
      <input type="hidden" name="id" value={id} />
      <label className="ie-field"><span>Latitude</span><input name="lat" value={la} onChange={(e) => setLa(e.target.value)} inputMode="decimal" placeholder="16.8409" /></label>
      <label className="ie-field"><span>Longitude</span><input name="lng" value={ln} onChange={(e) => setLn(e.target.value)} inputMode="decimal" placeholder="96.1735" /></label>
      <label className="ie-field att-radius"><span>Radius (m)</span><input type="number" name="radius" min={20} max={5000} defaultValue={radius ?? 100} /></label>
      <button type="button" className="ie-btn" onClick={here} disabled={finding}><LocateFixed size={15} aria-hidden="true" /> {finding ? "Finding…" : "Use where I am"}</button>
      <button type="submit" className="ie-btn primary" disabled={pending}>Save</button>
      {alert}
    </form>
  );
}

// --------------------------------------------------------------- overtime --

export function OvertimeForm({ action, today }: { action: Action; today: string }) {
  const { submit, pending, alert } = useAct(action, "Overtime requested", true);
  return (
    <form className="att-correct" onSubmit={(e) => submit(e)}>
      <div className="ie-grid4">
        <label className="ie-field"><span>Day</span><input type="date" name="day" max={today} defaultValue={today} required /></label>
        <label className="ie-field"><span>Hours</span><input type="number" name="hours" min={0} max={24} defaultValue={1} /></label>
        <label className="ie-field"><span>Minutes</span><input type="number" name="minutes" min={0} max={59} step={5} defaultValue={0} /></label>
        <label className="ie-field"><span>Reason <small className="fa-muted">(optional)</small></span><input name="reason" maxLength={300} placeholder="Stock count after closing" /></label>
      </div>
      {alert}
      <div className="att-row-end"><span className="fa-muted">Paid once your manager approves it.</span>
        <button type="submit" className="ie-btn primary" disabled={pending}>{pending ? "Sending…" : "Ask for overtime"}</button></div>
    </form>
  );
}

/** One click on the month sheet: approve the time a person worked past their shift as overtime. */
export function ApproveOvertime({ action, employeeId, day, minutes, label }: { action: Action; employeeId: string; day: string; minutes: number; label: string }) {
  const { submit, pending, alert } = useAct(action, "Overtime approved");
  return (
    <form onSubmit={(e) => submit(e)} style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
      <input type="hidden" name="employee_id" value={employeeId} /><input type="hidden" name="day" value={day} />
      <input type="hidden" name="minutes" value={minutes} /><input type="hidden" name="reason" value="Worked past the shift end" />
      <button type="submit" className="ie-btn sm" disabled={pending}>Pay {label} overtime</button>{alert}
    </form>
  );
}
