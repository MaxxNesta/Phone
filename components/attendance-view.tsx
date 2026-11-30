import Link from "next/link";
import { STATUS_LABEL, FLAG_LABEL, hhmm, hours, type Day, type DayStatus } from "@/lib/attendance-calc";

/** Server-rendered pieces shared by the attendance pages. */

const PILL: Record<DayStatus, string> = {
  PRESENT: "posted", LATE: "due", WORKING: "ready", INCOMPLETE: "exception", ABSENT: "exception",
  DUE: "none", NOT_IN: "partial", UPCOMING: "none", OFF: "none", HOLIDAY: "planned", LEAVE: "planned",
};

export function StatusPill({ status, late }: { status: DayStatus; late?: number }) {
  if (status === "UPCOMING") return null;
  return <span className={`fa-pill ${PILL[status]}`}>{STATUS_LABEL[status]}{status === "LATE" && late ? ` ${hours(late)}` : status === "WORKING" && late ? ` · late ${hours(late)}` : ""}</span>;
}

export function Flags({ day }: { day: Day }) {
  if (!day.flags.length) return null;
  return <span className="att-flags">{day.flags.map((f) => <span key={f} className={`att-flag ${f === "MANUAL" ? "info" : ""}`}>{FLAG_LABEL[f]}</span>)}</span>;
}

const WD = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const short = (d: string) => `${WD[new Date(`${d}T00:00:00Z`).getUTCDay() || 7]} ${Number(d.slice(8))}`;

/** One row per day: the employee's month sheet and "My attendance" use the same table. */
export function DayTable({ days, today, action }: { days: Day[]; today: string; action?: (d: Day) => React.ReactNode }) {
  return (
    <div className="tablewrap">
      <table className="att-days-table">
        <thead><tr><th>Day</th><th>Status</th><th className="r">In</th><th className="r">Out</th><th className="r">Worked</th><th className="r">Late</th><th className="r">Overtime</th><th>Notes</th>{action && <th />}</tr></thead>
        <tbody>
          {days.filter((d) => d.day <= today).reverse().map((d) => (
            <tr key={d.day} className={d.day === today ? "att-today" : !d.scheduled && d.in == null ? "att-off" : ""}>
              <td className="nowrap">{short(d.day)}</td>
              <td><StatusPill status={d.status} late={d.late} />{d.holiday && d.in != null && <span className="fa-muted"> · {d.holiday}</span>}</td>
              <td className="r num">{hhmm(d.in)}</td>
              <td className="r num">{d.out != null ? `${hhmm(d.out)}${d.out >= 1440 ? " +1" : ""}` : "—"}</td>
              <td className="r num">{hours(d.worked)}</td>
              <td className="r num">{d.late ? hours(d.late) : "—"}</td>
              <td className="r num">{d.over ? hours(d.over) : "—"}</td>
              <td><Flags day={d} />{d.holiday && d.in == null && <span className="fa-muted">{d.holiday}</span>}{d.leave && <span className="fa-muted">{d.leave}</span>}</td>
              {action && <td className="r">{action(d)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Previous / this / next month links for a sheet. */
export function MonthNav({ month, base }: { month: string; base: string }) {
  const [y, m] = month.split("-").map(Number);
  const shift = (n: number) => { const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };
  const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const sep = base.includes("?") ? "&" : "?";
  return (
    <div className="att-monthnav">
      <Link className="ie-btn sm" href={`${base}${sep}month=${shift(-1)}`}>‹</Link>
      <strong>{label}</strong>
      <Link className="ie-btn sm" href={`${base}${sep}month=${shift(1)}`}>›</Link>
    </div>
  );
}

/** The first and last day of a YYYY-MM month. */
export function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

export function CorrectionStatus({ status, by }: { status: string; by: string | null }) {
  const cls = status === "APPROVED" ? "posted" : status === "PENDING" ? "due" : "none";
  const label = status === "PENDING" ? "Waiting" : status.charAt(0) + status.slice(1).toLowerCase();
  return <><span className={`fa-pill ${cls}`}>{label}</span>{by && status !== "PENDING" && <div className="subline">by {by}</div>}</>;
}
