import { sql } from "./db";
import { byShelf, packsOfItems, shelfEvents } from "./item-packs";
import { shelfUnits, unitsText } from "./pack-split";
import { DISPLAY_TZ } from "./format";

export type Conversion = {
  id: string; kind: "OPEN" | "PACK"; item_id: string; item_code: string; item_name: string; location: string;
  day: string; at: string; who: string | null;
  /** What left the shelf and what it became: "1 BOX", "5 PKT". */
  from: string; to: string;
  /** The whole shelf before and after. */
  before: string; after: string;
};
export type ConversionFilter = { kind: "OPEN" | "PACK" | null; q: string | null; locs: string[] | null; from: string; to: string; item?: string };

const where = (co: string, f: ConversionFilter) => sql`
  u.company_id = ${co} and u.created_at >= (${f.from}::date)::timestamp at time zone ${DISPLAY_TZ}
  and u.created_at < (${f.to}::date + 1)::timestamp at time zone ${DISPLAY_TZ}
  ${f.locs ? sql`and u.location_id = any(${f.locs})` : sql``}
  ${f.item ? sql`and u.item_id = ${f.item}` : sql``}
  ${f.q ? sql`and (i.code || ' ' || i.name) ilike ${`%${f.q.replace(/[\\%_]/g, "\\$&")}%`}` : sql``}`;

/** How often units were opened and packed in the window, and on how many products. */
export async function conversionTotals(co: string, f: ConversionFilter) {
  const [r] = await sql`
    select count(*) filter (where u.kind = 'OPEN')::int as opened, count(*) filter (where u.kind = 'PACK')::int as packed,
           count(distinct u.item_id)::int as products
      from unit_conversion u join item i on i.id = u.item_id where ${where(co, f)}`;
  return r as unknown as { opened: number; packed: number; products: number };
}

/** Units opened and packed by hand, newest first, a page at a time. Before and after are replayed, never stored. */
export async function conversionList(co: string, f: ConversionFilter, limit: number, offset: number): Promise<Conversion[]> {
  const rows = await sql`
    select u.id, u.kind, u.qty::float as qty, u.item_id, u.location_id, i.code as item_code, i.name as item_name, l.name as location,
           (u.created_at at time zone ${DISPLAY_TZ})::date::text as day, to_char(u.created_at at time zone ${DISPLAY_TZ}, 'HH24:MI') as at,
           w.name as who, x.code as unit, y.code as into_unit
      from unit_conversion u join item i on i.id = u.item_id join location l on l.id = u.location_id
      join uom x on x.id = u.unit_id left join uom y on y.id = u.into_unit_id left join app_user w on w.id = u.created_by
     where ${where(co, f)} ${f.kind ? sql`and u.kind = ${f.kind}` : sql``}
     order by u.created_at desc, u.id limit ${limit} offset ${offset}`;
  const ids = [...new Set(rows.map((r) => r.item_id as string))];
  const [packs, events] = await Promise.all([packsOfItems(ids), shelfEvents(ids)]);
  const steps = new Map<string, Pick<Conversion, "from" | "to" | "before" | "after">>();
  for (const shelf of byShelf(events).values()) {
    const { base, packs: ps } = packs.get(shelf[0].item_id)!;
    const say = (c: Record<string, number>) => unitsText(c, ps, base);
    shelfUnits(shelf, ps, base, (e, before, after) => {
      if (e.kind === "MOVE") return;
      const moved = (sign: number) => Object.fromEntries([...ps.map((p) => p.code), base]
        .map((c) => [c, Math.max(0, sign * ((after[c] ?? 0) - (before[c] ?? 0)))]).filter(([, n]) => n));
      steps.set(e.id, { from: say(moved(-1)), to: say(moved(1)), before: say(before), after: say(after) });
    });
  }
  return rows.map((r) => {
    const s = steps.get(r.id as string);
    // A pack resized since cannot be replayed: say what was asked for.
    const own = `${(r.qty as number).toLocaleString("en-US")} ${r.unit}`;
    const plain = r.kind === "OPEN" ? { from: own, to: r.into_unit } : { from: "", to: own };
    return { ...r, ...(s && s.before !== s.after ? s : { ...plain, before: "", after: "" }) };
  }) as unknown as Conversion[];
}
