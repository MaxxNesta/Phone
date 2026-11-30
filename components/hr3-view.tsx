import { STATUS_LABEL, FLAG_LABEL, hhmm, hours, type Day, type DayStatus } from "@/lib/attendance-calc";

/** Server-rendered pieces of the HR pages' look (.hr3 in globals.css). */

const DAY_CLS: Record<DayStatus, string> = {
  PRESENT: "present", LATE: "late", WORKING: "in", INCOMPLETE: "incomplete", ABSENT: "absent",
  DUE: "", NOT_IN: "", UPCOMING: "", OFF: "", HOLIDAY: "holiday", LEAVE: "leave",
};

export function DayBadge({ day }: { day: Pick<Day, "status" | "late"> }) {
  if (day.status === "UPCOMING") return null;
  const late = day.late ? ` ${hours(day.late)}` : "";
  const label = day.status === "LATE" ? `Late${late}` : day.status === "WORKING" && day.late ? `In · late${late}` : STATUS_LABEL[day.status];
  return <span className={`hr3-badge ${DAY_CLS[day.status]}`}>{label}</span>;
}

export function Badge({ label, tone = "" }: { label: string; tone?: string }) {
  return <span className={`hr3-badge ${tone}`}>{label}</span>;
}

export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

export function Who({ name, sub, small }: { name: string; sub?: string | null; small?: boolean }) {
  return (
    <span className="hr3-who">
      <span className={`hr3-av${small ? " sm" : ""}`} aria-hidden="true">{initials(name)}</span>
      <span><b>{name}</b>{sub && <small>{sub}</small>}</span>
    </span>
  );
}

export function Bar({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return <div className="hr3-bar" role="meter" aria-valuenow={value} aria-valuemax={max}><i style={{ width: `${pct}%` }} /></div>;
}

/** Notes for a day: flags, holiday or leave name. */
export function dayNote(d: Day) {
  const flags = d.flags.filter((f) => f !== "MANUAL").map((f) => FLAG_LABEL[f]);
  return { flags, plain: [d.flags.includes("MANUAL") ? "Corrected" : "", d.holiday ?? "", d.leave ?? ""].filter(Boolean).join(" · ") };
}

const WD = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const dayLabel = (d: string) => `${WD[new Date(`${d}T00:00:00Z`).getUTCDay() || 7]} ${Number(d.slice(8))}`;

/** One ruled row per day, newest first, up to today. */
export function DayRows({ days, today }: { days: Day[]; today: string }) {
  return (
    <div>
      {days.filter((d) => d.day <= today).reverse().map((d) => {
        const n = dayNote(d);
        return (
          <div key={d.day} className={`hr3-day${d.day === today ? " today" : ""}${!d.scheduled && d.in == null ? " dim" : ""}`}>
            <b>{dayLabel(d.day)}</b>
            <span><DayBadge day={d} /></span>
            <span className="num">{d.in == null ? "—" : `${hhmm(d.in)} – ${d.out != null ? `${hhmm(d.out)}${d.out >= 1440 ? " +1" : ""}` : "now"}`}</span>
            <span className="num"><b>{hours(d.worked)}</b>{d.over ? <span className="hr3-muted"> +{hours(d.over)}</span> : null}</span>
            <span className="hr3-muted">{n.flags.length ? <span className="hr3-flag">{n.flags.join(" · ")}</span> : null}{n.flags.length && n.plain ? " · " : ""}{n.plain}</span>
          </div>
        );
      })}
    </div>
  );
}
