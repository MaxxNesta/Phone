import type { DataRow } from "@/components/data-table";
import { money } from "@/lib/format";

const dayLong = (s: string) => new Date(`${s}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });

/**
 * A heading row before each day's invoices (2026-12-05), with what that day
 * comes to across the whole list, not just the page on screen. Only while the
 * list is in date order: sorted by anything else, days are not together.
 * A <th>, so hiding the first column (which hides every row's first <td>)
 * leaves the heading in place.
 */
export function withDayHeads(
  rows: DataRow[], dateOf: Map<string, string>, totals: Map<string, { n: number; total: number; owed: number }>,
  cols: number, nouns: [string, string], owedWord: string,
): DataRow[] {
  const out: DataRow[] = [];
  let last = "";
  for (const r of rows) {
    const d = dateOf.get(r.key) ?? "";
    if (d && d !== last) {
      const t = totals.get(d) ?? { n: 0, total: 0, owed: 0 };
      out.push({
        key: `day-${d}`, searchText: "",
        node: (
          <tr className="iv-day">
            <th colSpan={cols} scope="colgroup">
              <span className="iv-day-in">
                <b>{dayLong(d)}</b>
                <span>{t.n} {t.n === 1 ? nouns[0] : nouns[1]} · {money(t.total)}{t.owed > 0.005 ? ` · ${money(t.owed)} ${owedWord}` : ""}</span>
              </span>
            </th>
          </tr>
        ),
      });
      last = d;
    }
    out.push(r);
  }
  return out;
}
