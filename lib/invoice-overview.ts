/**
 * The figures above the sales and purchase invoice lists (2026-12-05): worked
 * out from the rows the page already loaded and matched (period, search and
 * filters, every status), so they can never disagree with the list. No query.
 */
export type OvRow = {
  date: string; total: number; owed: number; overdue: boolean; late: number;
  partner_id: string | null; partner_name: string; channel?: string; display: string;
};
export type Bucket = { from: string; to: string; label: string; n: number; total: number; owed: number; od: number; odN: number };
export type Overview = {
  unit: "day" | "week" | "month";
  buckets: Bucket[];
  groups: { name: string; n: number; pct: number | null }[];
  count: number; total: number; owed: number; overdue: number; overdueN: number; openN: number; oldest: number;
  top: { id: string; name: string; n: number; total: number; owed: number }[];
  mix: { status: string; n: number; total: number }[];
  channels: { channel: string; n: number; total: number }[];
};

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const dayLabel = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
const dayLong = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
export const isoWeek = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  return Math.ceil(((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / DAY + 1) / 7);
};

/**
 * The bars a period is drawn with (2026-12-05): a day each up to about two
 * months, a week each up to half a year, else a month each. `window` is the
 * [from, to) the period means in UTC-midnight ms; null or open-ended reads the
 * dates' own span, and a period running past the last date stops at today.
 */
export function periodSlots(dateList: string[], window: [number, number] | null) {
  const dates = [...dateList].sort();
  let a = window && Number.isFinite(window[0]) ? window[0] : dates.length ? Date.parse(`${dates[0]}T00:00:00Z`) : NaN;
  let b = window && Number.isFinite(window[1]) ? window[1] - DAY : dates.length ? Date.parse(`${dates[dates.length - 1]}T00:00:00Z`) : NaN;
  if (dates.length && Number.isFinite(b)) b = Math.max(Math.min(b, Date.now()), Date.parse(`${dates[dates.length - 1]}T00:00:00Z`));
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) { a = NaN; b = NaN; }
  const span = Number.isFinite(a) ? Math.round((b - a) / DAY) + 1 : 0;
  const unit: "day" | "week" | "month" = span <= 62 ? "day" : span <= 186 ? "week" : "month";
  const keyOf = (d: string) => (unit === "day" ? d : unit === "week" ? `${d.slice(0, 4)}-${isoWeek(d)}` : d.slice(0, 7));
  const slots: { from: string; to: string; label: string }[] = [];
  for (let t = a, i = 0; span && i < span; t += DAY, i++) {
    const d = iso(t), last = slots[slots.length - 1];
    if (last && keyOf(last.from) === keyOf(d)) last.to = d; else slots.push({ from: d, to: d, label: "" });
  }
  for (const sl of slots) sl.label = sl.from === sl.to ? dayLong(sl.from)
    : unit === "month" ? new Date(`${sl.from}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", month: "long", year: "numeric" })
    : `${dayLabel(sl.from)} – ${dayLabel(sl.to)}`;
  return { unit, slots, keyOf };
}

/** `window` is the [from, to) the period means, in UTC-midnight ms; null or open-ended reads the rows' own span. */
export function overview(rows: OvRow[], window: [number, number] | null, statuses: string[]): Overview {
  const sum = (rs: OvRow[], f: (r: OvRow) => number) => rs.reduce((t, r) => t + f(r), 0);
  const { unit, slots, keyOf } = periodSlots(rows.map((r) => r.date), window);
  const buckets: Bucket[] = slots.map((sl) => ({ ...sl, n: 0, total: 0, owed: 0, od: 0, odN: 0 }));
  const at = new Map(buckets.map((bk) => [keyOf(bk.from), bk]));
  for (const r of rows) { const bk = at.get(keyOf(r.date)); if (bk) { bk.n++; bk.total += r.total; bk.owed += r.owed; if (r.overdue) { bk.od += r.owed; bk.odN++; } } }

  // Above the bars, each week's (or month's) share collected.
  const groups: Overview["groups"] = [];
  if (unit !== "month") {
    const gk = (bk: Bucket) => (unit === "day" ? `${bk.from.slice(0, 4)}-${isoWeek(bk.from)}` : bk.from.slice(0, 7));
    let cur: { k: string; from: string; to: string; n: number; t: number; o: number } | null = null;
    const flush = () => { if (cur) groups.push({
      name: unit === "day" ? (cur.from === cur.to ? dayLabel(cur.from) : cur.from.slice(0, 7) === cur.to.slice(0, 7) ? `${Number(cur.from.slice(8))}–${dayLabel(cur.to)}` : dayLabel(cur.from))
        : new Date(`${cur.from}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", month: "short" }),
      n: cur.n, pct: cur.t > 0.005 ? Math.round(((cur.t - cur.o) / cur.t) * 100) : null }); };
    for (const bk of buckets) {
      if (cur && cur.k === gk(bk)) { cur.to = bk.to; cur.n++; cur.t += bk.total; cur.o += bk.owed; }
      else { flush(); cur = { k: gk(bk), from: bk.from, to: bk.to, n: 1, t: bk.total, o: bk.owed }; }
    }
    flush();
  }

  const byWho = new Map<string, { id: string; name: string; n: number; total: number; owed: number }>();
  for (const r of rows) {
    if (!r.partner_id) continue;
    const g = byWho.get(r.partner_id) ?? { id: r.partner_id, name: r.partner_name, n: 0, total: 0, owed: 0 };
    g.n++; g.total += r.total; g.owed += r.owed; byWho.set(r.partner_id, g);
  }
  const chan = new Map<string, { channel: string; n: number; total: number }>();
  for (const r of rows) if (r.channel) { const c = chan.get(r.channel) ?? { channel: r.channel, n: 0, total: 0 }; c.n++; c.total += r.total; chan.set(r.channel, c); }
  const late = rows.filter((r) => r.overdue);

  return {
    unit, buckets, groups,
    count: rows.length, total: sum(rows, (r) => r.total), owed: sum(rows, (r) => r.owed),
    overdue: sum(late, (r) => r.owed), overdueN: late.length, openN: rows.filter((r) => r.owed > 0.005).length,
    oldest: Math.max(0, ...rows.map((r) => r.late)),
    top: [...byWho.values()].sort((x, y) => y.total - x.total).slice(0, 5),
    mix: statuses.map((s) => { const rs = rows.filter((r) => r.display === s); return { status: s, n: rs.length, total: sum(rs, (r) => r.total) }; }),
    channels: [...chan.values()].sort((x, y) => y.total - x.total),
  };
}

/** Words for the period a list is showing, for the line under the title. */
export function periodWords(preset: string, from?: string, to?: string): string {
  switch (preset) {
    case "today": return "today";
    case "yesterday": return "yesterday";
    case "7d": return "in the last 7 days";
    case "30d": return "in the last 30 days";
    case "month": return "this month";
    case "lastmonth": return "last month";
    case "year": return "this year";
    case "lastyear": return "last year";
    case "custom": return from && to ? `from ${dayLabel(from)} to ${dayLabel(to)}` : from ? `since ${dayLabel(from)}` : to ? `until ${dayLabel(to)}` : "";
    default: return "";
  }
}

/** What "the period before" is called, for the comparison. */
export function previousWords(preset: string): string {
  return preset === "today" || preset === "yesterday" ? "the day before"
    : preset === "month" || preset === "lastmonth" ? "the month before"
    : preset === "year" || preset === "lastyear" ? "the year before"
    : "the period before";
}

/** The ?pick= a bar writes ("2026-02-01_2026-02-07"), as two days; null when absent or not two days. */
export function parsePick(v: string | undefined): { from: string; to: string } | null {
  const m = /^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/.exec(v ?? "");
  return m ? { from: m[1], to: m[2] } : null;
}
