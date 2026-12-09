import localFont from "next/font/local";
import { hhmm, type Day } from "@/lib/attendance-calc";

/**
 * The employee's own pages on the website (/hr/me, /hr/me/leave) in the staff
 * app's look (2026-12-01): cream-sage ground, soft cards, hatched remainders,
 * honey only on the clock button. Styles: .me3 in globals.css.
 */
// Served from app/fonts (README there), not fetched from Google at build time.
export const jakarta = localFont({ src: "../app/fonts/plus-jakarta-sans-latin-wght-normal.woff2", weight: "100 900", variable: "--font-jakarta", display: "swap" });

/** Leave types cycle through these, as in the app. */
export const TINTS = ["salmon", "peri", "honey", "purple", "sage"] as const;

/** A bar: the coloured part, hatching for the rest. */
export function Hatch({ value, max, tint = "sage" }: { value: number; max: number; tint?: string }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return <div className="me3-hatch" role="meter" aria-valuenow={value} aria-valuemax={max}><i className={`t-${tint}`} style={{ width: `${pct}%` }} /></div>;
}

/** Half-circle gauge with the share in the middle. */
export function Gauge({ pct }: { pct: number }) {
  const p = Math.max(0, Math.min(1, pct)), r = 52, cx = 64, cy = 64;
  const at = (t: number) => [cx + r * Math.cos(Math.PI * (1 - t)), cy - r * Math.sin(Math.PI * (1 - t))];
  const [sx, sy] = at(0), [ex, ey] = at(p), [fx, fy] = at(1);
  return (
    <div className="me3-gauge">
      <svg viewBox="0 0 128 70" aria-hidden="true">
        <path d={`M ${sx} ${sy} A ${r} ${r} 0 0 1 ${fx} ${fy}`} className="track" />
        {p > 0 && <path d={`M ${sx} ${sy} A ${r} ${r} 0 0 1 ${ex} ${ey}`} className="fill" />}
      </svg>
      <b>{Math.round(p * 100)}%</b>
    </div>
  );
}

const WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** The week as bars on hatched tracks, 0–10 h; hover a bar for its time. Holidays pink, with the word. */
export function WeekBars({ days, from, today }: { days: Day[]; from: string; today: string }) {
  const by = new Map(days.map((d) => [d.day, d]));
  return (
    <div className="me3-week">
      <div className="me3-axis" aria-hidden="true">{[10, 8, 6, 4, 2, 0].map((t) => <span key={t}>{String(t).padStart(2, "0")}h</span>)}</div>
      {WD.map((label, i) => {
        const k = new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
        const d = by.get(k), m = d?.worked ?? 0;
        return (
          <div key={k} className={`me3-col${k > today ? " future" : ""}${k === today ? " today" : ""}`}>
            <div className="me3-track" tabIndex={m > 0 ? 0 : -1} aria-label={`${label} ${Math.floor(m / 60)}h ${m % 60}m`}>
              {d?.holiday ? <i className="hol"><span>Holiday</span></i>
                : m > 0 ? <i className="bar" style={{ height: `${Math.max(5, Math.min(100, (m / 600) * 100))}%` }}><em>{Math.floor(m / 60)}:{String(m % 60).padStart(2, "0")}h</em></i> : null}
            </div>
            <span>{label}</span>
          </div>
        );
      })}
    </div>
  );
}

/** Check In · Check Out · Working Hrs, the three figures on the today card. */
export function Trio({ day }: { day: Day | undefined }) {
  const w = day?.worked ?? 0;
  return (
    <div className="me3-trio">
      <div><b className={day?.late ? "late" : ""}>{day?.in != null ? hhmm(day.in) : "--:--"}</b><span>Check In</span></div>
      <div><b>{day?.out != null ? hhmm(day.out) : "--:--"}</b><span>Check Out</span></div>
      <div><b>{String(Math.floor(w / 60)).padStart(2, "0")}:{String(w % 60).padStart(2, "0")}</b><span>Working Hrs</span></div>
    </div>
  );
}

/** One leave type: what is left, the bar, used of total. */
export function LeaveCard({ name, left, entitled, taken, waiting, tint }: {
  name: string; left: number | null; entitled: number | null; taken: number; waiting: number; tint: string;
}) {
  const f = (n: number) => (n % 1 ? n.toFixed(1) : String(n));
  return (
    <section className="me3-card me3-leave">
      <span className="me3-sub">{name.replace(/ leave$/i, "")}</span>
      {entitled == null
        ? <><strong>No limit</strong><span className="me3-sub">{f(taken)} taken</span></>
        : <><strong>{f(left ?? 0)}<small>Available</small></strong>
          <Hatch value={left ?? 0} max={entitled} tint={tint} />
          <span className="me3-sub">{f(taken)} Used / {f(entitled)} Total{waiting ? ` · ${f(waiting)} waiting` : ""}</span></>}
    </section>
  );
}
