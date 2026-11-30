/**
 * What a day of punches comes to (2026-11-30). Pure: no database, no clock —
 * the caller passes "today" and the time now, so the same punches always give
 * the same answer and the check in scripts/check-attendance.mts can run it.
 *
 * Times are minutes after local midnight. A session is an IN and the OUT that
 * follows it within MAX_SESSION; it belongs to the day of its IN, so a night
 * shift's OUT after midnight still closes the night before.
 */

export const MAX_SESSION_MIN = 20 * 60;

export type Shift = {
  id: string; code: string; name: string;
  start: number; end: number; grace: number; brk: number;
  /** ISO weekdays, Monday 1 to Sunday 7. */
  days: number[];
};

export type Punch = {
  id: string; kind: "IN" | "OUT";
  /** Epoch milliseconds, for order and length. */
  ms: number;
  /** Local date and minutes after local midnight. */
  day: string; min: number;
  source: "APP" | "WEB" | "MANUAL";
  inside: boolean | null; mocked: boolean; hasPosition: boolean;
};

export type DayStatus =
  | "PRESENT" | "LATE" | "WORKING" | "INCOMPLETE" | "ABSENT"
  | "DUE" | "NOT_IN" | "UPCOMING" | "OFF" | "HOLIDAY" | "LEAVE";

export type Flag = "OUTSIDE" | "NO_POSITION" | "MOCKED" | "OUT_WITHOUT_IN" | "MANUAL";

export type Day = {
  day: string; weekday: number; scheduled: boolean; holiday: string | null; leave: string | null;
  status: DayStatus;
  /** First IN and last OUT, minutes after this day's midnight (an OUT after midnight is above 1440). */
  in: number | null; out: number | null;
  worked: number; late: number; early: number; over: number;
  flags: Flag[];
};

export const STATUS_LABEL: Record<DayStatus, string> = {
  PRESENT: "Present", LATE: "Late", WORKING: "In now", INCOMPLETE: "No clock-out", ABSENT: "Absent",
  DUE: "Not due yet", NOT_IN: "Not in yet", UPCOMING: "", OFF: "Day off", HOLIDAY: "Holiday", LEAVE: "On leave",
};
export const FLAG_LABEL: Record<Flag, string> = {
  OUTSIDE: "Outside the branch", NO_POSITION: "No location", MOCKED: "Fake location",
  OUT_WITHOUT_IN: "Out without in", MANUAL: "Corrected",
};

/** ISO weekday of a YYYY-MM-DD date. */
export function weekday(day: string): number {
  const d = new Date(`${day}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** "08:30" ↔ 510. */
export const toMin = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
export const hhmm = (min: number | null) => {
  if (min == null) return "—";
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
/** 450 → "7h 30m". */
export const hours = (min: number) =>
  min <= 0 ? "—" : min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ""}`;

const shiftLength = (s: Shift) => (s.end - s.start + 1440) % 1440;

type Session = { inP: Punch; outP: Punch | null };

/** Pairs each IN with the OUT that follows it; an OUT with no open IN stands alone. */
function sessions(punches: Punch[]) {
  const sorted = [...punches].sort((a, b) => a.ms - b.ms);
  const out: Session[] = [];
  const strays: Punch[] = [];
  let open: Session | null = null;
  for (const p of sorted) {
    if (p.kind === "IN") {
      if (open) out.push(open);            // the earlier IN never clocked out
      open = { inP: p, outP: null };
    } else if (open && p.ms - open.inP.ms <= MAX_SESSION_MIN * 60_000) {
      open.outP = p; out.push(open); open = null;
    } else {
      if (open) { out.push(open); open = null; }
      strays.push(p);
    }
  }
  if (open) out.push(open);
  return { sessions: out, strays };
}

export function computeDays(opts: {
  from: string; to: string; today: string; nowMin: number; nowMs: number;
  shift: Shift | null; punches: Punch[];
  holidays: Map<string, string>; leave?: Map<string, string>;
}): Day[] {
  const { shift, today, nowMin } = opts;
  const { sessions: all, strays } = sessions(opts.punches);
  const byDay = new Map<string, Session[]>();
  for (const s of all) byDay.set(s.inP.day, [...(byDay.get(s.inP.day) ?? []), s]);
  const strayDay = new Map<string, Punch[]>();
  for (const p of strays) strayDay.set(p.day, [...(strayDay.get(p.day) ?? []), p]);

  return daysBetween(opts.from, opts.to).map((day): Day => {
    const wd = weekday(day);
    const holiday = opts.holidays.get(day) ?? null;
    const leave = opts.leave?.get(day) ?? null;
    const scheduled = !!shift && shift.days.includes(wd) && !holiday;
    const list = byDay.get(day) ?? [];
    const punches = [...list.flatMap((s) => (s.outP ? [s.inP, s.outP] : [s.inP])), ...(strayDay.get(day) ?? [])];
    const flags = new Set<Flag>();
    for (const p of punches) {
      if (p.mocked) flags.add("MOCKED");
      if (p.source === "MANUAL") flags.add("MANUAL");
      else if (p.inside === false) flags.add("OUTSIDE");
      else if (!p.hasPosition) flags.add("NO_POSITION");
    }
    if (strayDay.has(day)) flags.add("OUT_WITHOUT_IN");

    const first = list[0];
    const last = list[list.length - 1];
    const inMin = first ? first.inP.min : null;
    const closed = list.filter((s) => s.outP);
    const lastOut = last?.outP ?? null;
    // An OUT after midnight is counted from this day's midnight: 01:30 next day is 1530.
    const midnight = first ? first.inP.ms - first.inP.min * 60_000 : 0;
    const outMin = lastOut ? Math.round((lastOut.ms - midnight) / 60_000) : null;
    let worked = closed.reduce((t, s) => t + Math.round((s.outP!.ms - s.inP.ms) / 60_000), 0);
    // ponytail: no break punches yet — one long session has the shift's break taken off.
    // Add break-out/break-in punches if a shop wants breaks measured.
    if (shift && closed.length === 1 && shift.brk > 0 && worked >= 5 * 60) worked -= shift.brk;

    let late = 0, early = 0, over = 0;
    if (shift && inMin != null && scheduled) {
      const lateBy = inMin - shift.start;
      late = lateBy > shift.grace ? lateBy : 0;
      if (outMin != null && lastOut) {
        const expectedEnd = shift.start + shiftLength(shift);
        early = Math.max(0, expectedEnd - outMin);
        over = Math.max(0, outMin - expectedEnd);
      }
    }

    let status: DayStatus;
    if (list.length) {
      const openNow = !last.outP;
      status = openNow ? (opts.nowMs - last.inP.ms <= MAX_SESSION_MIN * 60_000 ? "WORKING" : "INCOMPLETE")
        : late > 0 ? "LATE" : "PRESENT";
    } else if (holiday) status = "HOLIDAY";
    else if (!scheduled) status = "OFF";
    else if (leave) status = "LEAVE";
    else if (day > today) status = "UPCOMING";
    else if (day < today) status = "ABSENT";
    else if (nowMin <= shift!.start + shift!.grace) status = "DUE";
    else if (nowMin < shift!.start + shiftLength(shift!)) status = "NOT_IN";
    else status = "ABSENT";

    return { day, weekday: wd, scheduled, holiday, leave, status, in: inMin, out: outMin, worked, late, early, over, flags: [...flags] };
  });
}

/** The month's figures for the top of a sheet, counted up to today. */
export function summarise(days: Day[], today: string) {
  const past = days.filter((d) => d.day <= today);
  const workDays = past.filter((d) => d.scheduled);
  const attended = past.filter((d) => d.in != null);
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  return {
    workDays: workDays.length,
    present: workDays.filter((d) => d.in != null).length,
    absent: past.filter((d) => d.status === "ABSENT").length,
    late: past.filter((d) => d.status === "LATE").length,
    leave: past.filter((d) => d.status === "LEAVE").length,
    incomplete: past.filter((d) => d.status === "INCOMPLETE").length,
    flagged: past.filter((d) => d.flags.some((f) => f !== "MANUAL")).length,
    avgIn: avg(attended.map((d) => d.in!)),
    avgOut: avg(attended.filter((d) => d.out != null).map((d) => d.out!)),
    worked: past.reduce((t, d) => t + d.worked, 0),
    over: past.reduce((t, d) => t + d.over, 0),
  };
}

/** Metres between two points on the earth. */
export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const r = 6_371_000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * r * Math.asin(Math.sqrt(a)));
}

/**
 * How many days a leave request takes. WORKDAYS: the person's working days
 * (their shift's weekdays; Monday to Saturday with no shift), less holidays.
 * CALENDAR: every day. A half day is 0.5.
 */
export function leaveDays(opts: {
  from: string; to: string; part: "FULL" | "AM" | "PM"; counts: "WORKDAYS" | "CALENDAR";
  workDays: number[] | null; holidays: Set<string>;
}): number {
  if (opts.to < opts.from) return 0;
  const days = daysBetween(opts.from, opts.to);
  const work = opts.workDays ?? [1, 2, 3, 4, 5, 6];
  const n = opts.counts === "CALENDAR" ? days.length
    : days.filter((d) => work.includes(weekday(d)) && !opts.holidays.has(d)).length;
  return opts.part === "FULL" ? n : n * 0.5;
}
