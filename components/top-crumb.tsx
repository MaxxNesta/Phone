"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";
import { ChevronRight } from "lucide-react";
import type { NavSection } from "@/lib/nav-tree";
import { placeOf } from "@/lib/nav-match";

/**
 * The one breadcrumb (2026-12-06): in the top bar, read off the menu, so it
 * names a page exactly as the sidebar does, in the sidebar's language. A page
 * that is not in the menu — one invoice, one customer — says which list it
 * belongs to and what it is with <TrailEnd>, and the trail runs through that
 * list. Pages no longer write their own.
 */

type Step = { label: string; href?: string };
type End = { parent?: string; steps: Step[] } | null;

let end: End = null;
const listeners = new Set<() => void>();
const setEnd = (e: End) => { end = e; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/**
 * A page's last steps in the top bar: the list it belongs to (`parent`, a menu
 * href) and what it is ("DS20261205014"). Renders nothing where it is used.
 */
export function TrailEnd({ parent, steps }: { parent?: string; steps: Step[] }) {
  const key = JSON.stringify({ parent, steps });
  useEffect(() => {
    setEnd(JSON.parse(key));
    return () => setEnd(null);
  }, [key]);
  return null;
}

/** The spaces with their own menus (HR, Logistics) and the till say where they are themselves. */
const OWN_FRAME = ["/hr", "/logistics", "/pos", "/driver"];

export function TopCrumb({ sections, home }: { sections: NavSection[]; home: string }) {
  const path = usePathname() ?? "/";
  const query = useSearchParams();
  const stored = useSyncExternalStore(subscribe, () => end, () => null);
  if (OWN_FRAME.some((p) => path === p || path.startsWith(p + "/"))) return <span />;

  // A page that is itself in the menu is named by the menu, whatever trail it hands over.
  const self = placeOf(sections, path, query);
  const tail = self?.exact ? null : stored;
  const [parentPath, parentQuery] = (tail?.parent ?? "").split("?");
  const at = tail?.parent ? placeOf(sections, parentPath, new URLSearchParams(parentQuery ?? "")) ?? self : self;
  const steps: Step[] = [];
  if (at) {
    const first = at.section.href ?? at.section.groups[0]?.items[0]?.href;
    steps.push({ label: at.section.label, href: first });
    if (at.group?.label && at.group.label !== at.item?.label) steps.push({ label: at.group.label });
    if (at.item && at.item.label !== at.section.label) steps.push({ label: at.item.label, href: at.item.href });
  }
  void home;
  if (tail) steps.push(...tail.steps);
  // The last step is where you are: not a link.
  if (steps.length) steps[steps.length - 1] = { label: steps[steps.length - 1].label };
  // The same place twice in a row (a section whose first page is itself) reads once.
  const shown = steps.filter((s, i) => i === 0 || s.label !== steps[i - 1].label);

  return (
    <nav className="topcrumb" aria-label="Breadcrumb">
      <ol>
        {shown.map((s, i) => (
          <li key={`${s.label}-${i}`}>
            {i > 0 && <ChevronRight size={12} aria-hidden="true" className="topcrumb-sep" />}
            {s.href ? <Link href={s.href}>{s.label}</Link> : <span aria-current={i === shown.length - 1 ? "page" : undefined}>{s.label}</span>}
          </li>
        ))}
      </ol>
    </nav>
  );
}
