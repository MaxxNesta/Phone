import type { NavGroup, NavItem, NavSection } from "./nav-tree";

/** Whether a section holds this path — the old NavGroup rule: in `match`, not in `except`. */
export function sectionHolds(s: NavSection, path: string): boolean {
  if (s.href) return s.matchPrefix ? path === s.matchPrefix || path.startsWith(s.matchPrefix + "/") : path === s.href;
  return s.match.some((m) => path === m || path.startsWith(m + "/"))
    && !(s.except ?? []).some((m) => path === m || path.startsWith(m + "/"));
}

export type Place = { section: NavSection; group?: NavGroup; item?: NavItem; exact: boolean };

/**
 * Where a path sits in the menu: the entry for the page itself, else the
 * deepest entry above it, else just its section. A link with a query
 * (Customers, Suppliers) wins only when the query matches too.
 */
export function placeOf(sections: NavSection[], path: string, query?: URLSearchParams | null): Place | null {
  let best: Place | null = null;
  let score = -1;
  for (const section of sections) {
    for (const group of section.groups) {
      for (const item of group.items) {
        const [p, q] = item.href.split("?");
        const wanted = new URLSearchParams(q ?? "");
        const queryOk = [...wanted].every(([k, v]) => query?.get(k) === v);
        let s = -1;
        if (path === p) s = 10_000 + p.length + (q ? (queryOk ? 50 : -60) : 0);
        else if (p !== "/" && path.startsWith(p + "/")) s = p.length + (q ? (queryOk ? 5 : -1) : 0);
        if (s > score && sectionHolds(section, path)) { score = s; best = { section, group, item, exact: path === p }; }
        else if (s > score && path === p) { score = s; best = { section, group, item, exact: true }; }
      }
    }
    if (section.href && sectionHolds(section, path) && score < 0) { best = { section, exact: path === section.href }; score = 0; }
  }
  if (best) return best;
  const section = sections.find((s) => !s.href && sectionHolds(s, path));
  return section ? { section, exact: false } : null;
}
