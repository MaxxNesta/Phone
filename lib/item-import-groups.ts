// The import's category step, shared by the Products → Import page (lib/actions.ts)
// and load scripts, so a script adds categories and codes exactly as the page does.
import { sql } from "./db";
import { stockMoved } from "./category-tracking";
import { serialTrackingOn } from "./features";
import { guessCategoryTracking, planImport, type MasterData } from "./import-items";

export type Track = "IMEI" | "SERIAL" | "NONE";
export type NewGroup = { kind: "category" | "subcategory" | "option"; name: string; parent?: string; identity?: Track; existingParent?: boolean };

/** A category already here that the sheet uses, and how its products are tracked. */
export type UsedCategory = { id: string; name: string; rows: number;
  /** As chosen on this screen, else as the category is set. */ identity: Track | "OPTIONAL";
  /** As the category is set now. */ was: Track | "OPTIONAL"; /** What its name and products suggest. */ guess: Track;
  /** Set to the guess, nobody having chosen yet. */ auto: boolean };

/**
 * The existing categories the sheet names, first seen first. One that is only
 * counted but holds phones starts at IMEI, unless the shop already keeps
 * counted stock in it: that was somebody's choice.
 */
function usedCategories(rows: string[][], roots: MasterData["categories"], tracking: Record<string, Track>, counted: Set<string>): UsedCategory[] {
  const at = (rows[0] ?? []).indexOf("Category");
  if (at < 0) return [];
  const byName = new Map(roots.map((r) => [r.name.trim().toLowerCase(), r]));
  const out = new Map<string, UsedCategory>();
  for (const r of rows.slice(1)) {
    const c = byName.get((r[at] ?? "").trim().toLowerCase());
    if (!c) continue;
    const was = (c.identity ?? "NONE") as UsedCategory["was"];
    let u = out.get(c.id);
    if (!u) {
      const guess = guessCategoryTracking(c.name, rows);
      const auto = !tracking[c.name] && was === "NONE" && guess !== "NONE" && !counted.has(c.id);
      out.set(c.id, u = { id: c.id, name: c.name, rows: 0, identity: tracking[c.name] ?? (auto ? guess : was), was, guess, auto });
    }
    u.rows++;
  }
  return [...out.values()];
}

/** A tracking choice per new category, as the screen sent it. */
export function readTracking(v: unknown): Record<string, Track> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).slice(0, 500)
    .filter((e): e is [string, Track] => e[1] === "IMEI" || e[1] === "SERIAL" || e[1] === "NONE"));
}

/**
 * The plan with the categories and sub categories the sheet names but this
 * shop lacks pencilled in, so the preview shows their rows and codes; the
 * import adds them (owner 2026-12-17: the old system's layout is known, so
 * its headings are the categories). A name a letter or two off one already
 * here is not pencilled in: it stays on the list to ask about.
 */
export async function planWithNewGroups(co: string, rows: string[][], master: MasterData, tracking: Record<string, Track>) {
  // A category already here is planned as tracked by what was chosen for it on this screen.
  const counted = new Set((await sql`
    select distinct coalesce(g.parent_id, g.id) as id from item i join item_group g on g.id = i.item_group_id
     where i.company_id = ${co} and i.identity = 'NONE' and ${stockMoved(sql`i.id`)}`).map((r) => r.id as string));
  // Serial numbers switched off (0200): every category stays as it is, nothing to choose.
  const [shop] = await sql`select features from company where id = ${co}`;
  const serials = serialTrackingOn(shop as never);
  const used = serials ? usedCategories(rows, master.categories.filter((c) => !c.parent_id), tracking, counted) : [];
  master = { ...master, categories: master.categories.map((c) => ({ ...c, identity: used.find((u) => u.id === c.id)?.identity ?? c.identity })) };
  const first = planImport(rows, master);
  const roots = master.categories.filter((c) => !c.parent_id);
  const low = (x?: string) => (x ?? "").trim().toLowerCase();
  const cats = first.missing.filter((m) => m.kind === "category" && !m.similarTo);
  const subs = first.missing.filter((m) => m.kind === "subcategory" && !m.similarTo && m.parent
    && (cats.some((c) => low(c.name) === low(m.parent)) || roots.some((r) => low(r.name) === low(m.parent))));
  // A RAM or storage size ("6 GB" under Memory) cannot be a misspelling of another, so it is added too.
  const sizes = (p: typeof first) => p.missing.filter((m) => m.kind === "option" && (master.attributes ?? []).some((a) => low(a.name) === low(m.parent)));
  if (!cats.length && !subs.length && !sizes(first).length) return { plan: first, newGroups: [] as NewGroup[], entries: [] as MissingEntry[], used };

  // Codes made as addMasterData will make them, so the preview shows the codes the items get.
  const taken = new Set((await sql`select segment from item_group where company_id = ${co}`).map((r) => r.segment as string));
  const added: MasterData["categories"] = [];
  const newGroups: NewGroup[] = [];
  cats.forEach((m, i) => {
    const identity = serials ? tracking[m.name] ?? guessCategoryTracking(m.name, rows) : "NONE";
    added.push({ id: `new:c${i}`, code: freeCode(m.name, "CAT", taken), name: m.name, parent_id: null, identity });
    newGroups.push({ kind: "category", name: m.name, identity });
  });
  subs.forEach((m, i) => {
    const parent = [...roots, ...added].find((r) => !r.parent_id && low(r.name) === low(m.parent))!;
    added.push({ id: `new:s${i}`, code: parent.code + freeCode(m.name, "CAT", taken), name: m.name, parent_id: parent.id });
    newGroups.push({ kind: "subcategory", name: m.name, parent: parent.name, existingParent: !parent.id.startsWith("new:") });
  });
  const withGroups = { ...master, categories: [...master.categories, ...added] };
  // Sizes read again once the new categories exist: a new IMEI category is what makes "X6C(6+128)" a phone with 6 GB.
  const opts = sizes(cats.length || subs.length ? planImport(rows, withGroups) : first);
  const options = opts.map((m, i) => {
    newGroups.push({ kind: "option", name: m.name, parent: m.parent });
    const tb = /^(\d+)\s*tb$/i.exec(m.name), gb = /^(\d+)\s*gb$/i.exec(m.name);
    return { id: `new:o${i}`, attribute_id: (master.attributes ?? []).find((a) => low(a.name) === low(m.parent))!.id,
             code: tb ? `${tb[1]}T` : gb ? gb[1] : m.name, name: m.name, physical_value: low(m.name).replace(/\s+/g, "") };
  });
  const plan = planImport(rows, { ...withGroups, options: [...(master.options ?? []), ...options] });
  const entries: MissingEntry[] = newGroups.map((g) => ({ kind: g.kind, name: g.name, parent: g.parent, identity: g.identity }));
  return { plan, newGroups, entries, used };
}

export type MissingEntry = {
  kind: "brand" | "category" | "subcategory" | "option";
  name: string;
  /** For a sub category: the name of the category it belongs under. For an option: its attribute's name. */
  parent?: string;
  /** For a category: how its products are tracked. */
  identity?: string;
};

/** A generated code: letters and digits so it stays typeable, a numeric suffix settling the rare collision. */
export function freeCode(name: string, fallback: string, taken: Set<string>) {
  const base = name.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || fallback;
  let code = base;
  for (let i = 2; taken.has(code); i++) code = `${base.slice(0, 12 - String(i).length)}${i}`;
  taken.add(code);
  return code;
}

/** Names from an import added, categories before their sub categories; the caller checks permission. */
export async function addMasterData(co: string, entries: MissingEntry[]): Promise<number> {
    const [brandCodes, segments, [shop]] = await Promise.all([
      sql`select code from brand where company_id = ${co}`,
      sql`select segment from item_group where company_id = ${co}`,
      sql`select features from company where id = ${co}`,
    ]);
    const taken = {
      brand: new Set(brandCodes.map((r) => r.code as string)),
      item_group: new Set(segments.map((r) => r.segment as string)),
    };
    const codeFor = async (
      _tx: typeof sql, table: "brand" | "item_group", _column: "code" | "segment",
      name: string, fallback: string
    ) => freeCode(name, fallback, taken[table]);

    const order = { category: 0, subcategory: 1, brand: 2, option: 3 } as const;
    const wanted = entries
      .filter((e) => e.name?.trim())
      .map((e) => ({ ...e, name: e.name.trim(), parent: e.parent?.trim() }))
      .sort((a, b) => order[a.kind] - order[b.kind]);
    if (wanted.length === 0) return 0;

    let created = 0;
    await sql.begin(async (tx) => {
      for (const e of wanted) {
        if (e.kind === "brand") {
          const [existing] = await tx`
            select id from brand where company_id = ${co} and lower(name) = ${e.name.toLowerCase()}`;
          if (existing) continue;   // added by someone else since the preview
          const code = await codeFor(tx as never, "brand", "code", e.name, "BRAND");
          await tx`insert into brand (company_id, code, name) values (${co}, ${code}, ${e.name})`;
          created++;
          continue;
        }

        if (e.kind === "option") {
          // "4 GB" under Memory, "1 TB" under Storage: code as the Variants page writes them (8, 1T).
          const [attr] = await tx`select id from variant_attribute where company_id = ${co} and lower(name) = ${(e.parent ?? "").toLowerCase()}`;
          if (!attr) throw new Error(`"${e.parent}" is not one of the variant attributes, so "${e.name}" cannot go under it`);
          const [existing] = await tx`select id from variant_option where attribute_id = ${attr.id} and lower(name) = ${e.name.toLowerCase()}`;
          if (existing) continue;
          const tb = /^(\d+)\s*tb$/i.exec(e.name), gb = /^(\d+)\s*gb$/i.exec(e.name);
          const code = tb ? `${tb[1]}T` : gb ? gb[1] : e.name.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "OPT";
          await tx`
            insert into variant_option (company_id, attribute_id, code, name, sort_order)
            values (${co}, ${attr.id}, ${code}, ${e.name},
                    coalesce((select max(sort_order) + 1 from variant_option where attribute_id = ${attr.id}), 0))`;
          // A list of sizes stays in size order (4 GB before 8 GB, 1 TB after 512 GB); any other list keeps its own.
          await tx`
            with s as (select id, regexp_match(name, '^([0-9]+) *(GB|TB)$', 'i') m from variant_option where attribute_id = ${attr.id}),
                 r as (select id, row_number() over (order by (m[1])::int * case when upper(m[2]) = 'TB' then 1024 else 1 end) - 1 rn from s)
            update variant_option o set sort_order = r.rn from r
             where o.id = r.id and not exists (select 1 from s where m is null)`;
          created++;
          continue;
        }

        let parentId: string | null = null;
        if (e.kind === "subcategory") {
          if (!e.parent) throw new Error(`"${e.name}" needs the category it belongs under`);
          const [parent] = await tx`
            select id from item_group
             where company_id = ${co} and parent_id is null
               and lower(name) = ${e.parent.toLowerCase()}`;
          if (!parent) {
            // Either the category was not in this batch, or it failed. Saying
            // so beats creating a second root category with the sub's name.
            throw new Error(`Category "${e.parent}" does not exist, so "${e.name}" cannot go under it`);
          }
          parentId = parent.id;
        }

        const [existing] = await tx`
          select id from item_group
           where company_id = ${co} and lower(name) = ${e.name.toLowerCase()}
             and parent_id is not distinct from ${parentId}`;
        if (existing) continue;

        const segment = await codeFor(tx as never, "item_group", "segment", e.name, "CAT");
        // Composed the same way createCategory does it. A trigger maintains
        // `code` from the parent chain and this segment, but the composed
        // value is written here too so the row is right the moment it exists.
        const [composed] = await tx`
          select fn_compose_group_code(${parentId}::uuid, ${segment}) as code`;
        await tx`
          insert into item_group (company_id, parent_id, segment, code, name, identity)
          values (${co}, ${parentId}, ${segment}, ${composed.code}, ${e.name},
                  ${serialTrackingOn(shop as never) && e.kind === "category" && ["IMEI", "SERIAL", "OPTIONAL"].includes(e.identity ?? "") ? e.identity! : "NONE"})`;
        created++;
      }
    });
    return created;
}
