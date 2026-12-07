/**
 * Working days for the follow-up space (0257): the owner's holidays (date
 * ranges) and, if chosen, Sundays. Pure, so the server and the screens agree.
 */
export type Holiday = { from: string; to: string; name: string };

const day = (d: string) => new Date(`${d}T00:00:00Z`);
const iso = (t: Date) => t.toISOString().slice(0, 10);

export function holidayOn(d: string, holidays: Holiday[], sundayOff: boolean): string | null {
  const h = holidays.find((x) => x.from <= d && d <= (x.to || x.from));
  if (h) return h.name;
  return sundayOff && day(d).getUTCDay() === 0 ? "Sunday" : null;
}

/** The day itself, or the first working day after it (looks a year ahead at most). */
export function nextWorkingDay(d: string, holidays: Holiday[], sundayOff: boolean): string {
  let t = day(d);
  for (let i = 0; i < 366 && holidayOn(iso(t), holidays, sundayOff); i++) t = new Date(t.getTime() + 86_400_000);
  return iso(t);
}

/** Holidays as typed in Settings, cleaned: valid dates, from ≤ to, a name, sorted. */
export function cleanHolidays(raw: unknown): Holiday[] {
  if (!Array.isArray(raw)) return [];
  const D = /^\d{4}-\d{2}-\d{2}$/;
  return raw.slice(0, 200).flatMap((x) => {
    const from = String((x as Holiday)?.from ?? ""), to = String((x as Holiday)?.to || from), name = String((x as Holiday)?.name ?? "").trim().slice(0, 80);
    if (!D.test(from) || !D.test(to) || to < from || !name) return [];
    return [{ from, to, name }];
  }).sort((a, b) => (a.from < b.from ? -1 : 1));
}
