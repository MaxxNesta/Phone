"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import {
  LayoutDashboard, ShoppingCart, Package, BookOpen, Landmark, Boxes, Truck, ScanLine, Users, BarChart3, Settings,
  Smartphone, FileText, PieChart, Briefcase, Handshake, Map as MapIcon, Wrench,
} from "lucide-react";
import { NavLink } from "@/app/nav";
import { setSidebarCollapsed, useSidebarCollapsed } from "@/components/sidebar-collapse";
import type { NavSection } from "@/lib/nav-tree";
import { placeOf, sectionHolds } from "@/lib/nav-match";
import { NavBadge } from "@/components/nav-badge";

const ICON: Record<string, React.ComponentType<{ size?: number }>> = {
  dashboard: LayoutDashboard, till: ScanLine, repairs: Wrench, sales: ShoppingCart, products: Smartphone, inventory: Boxes, purchases: Package,
  partners: Users, accounting: BookOpen, equity: PieChart, assets: Landmark, hr: Briefcase, reports: BarChart3, delivery: Truck, map: MapIcon, crm: Handshake,
  settings: Settings, documents: FileText,
};

/**
 * The sidebar (2026-12-06): built from lib/nav-tree.ts, two levels at most —
 * a section and its pages, with quiet headings between groups — and one
 * section open at a time: the one you are in, unless you open another.
 * Same icons, sizes and weights as before; on a rail of icons, clicking one
 * opens the rail at that section.
 * `waiting` puts a number beside a page (its href); a closed section shows its pages' total.
 */
export function SideNav({ sections, waiting = {} }: { sections: NavSection[]; waiting?: Record<string, { n: number; label: string }> }) {
  const path = usePathname() ?? "/";
  const here = placeOf(sections, path)?.section.key ?? sections.find((s) => sectionHolds(s, path))?.key ?? "";
  const [open, setOpen] = useState(here);
  const collapsed = useSidebarCollapsed();
  // Moving to another section opens it (and closes the rest).
  useEffect(() => { if (here) setOpen(here); }, [here]);

  return (
    <>
      {sections.map((s) => {
        const Icon = ICON[s.icon] ?? FileText;
        if (s.href) {
          return (
            <NavLink key={s.key} href={s.href} exact={s.href === "/" || !s.matchPrefix} match={s.matchPrefix}>
              <Icon size={15} /> <span className="navlink-text">{s.label}</span>
            </NavLink>
          );
        }
        const isOpen = open === s.key;
        const due = s.groups.flatMap((g) => g.items.flatMap((it) => waiting[it.href] ?? []));
        return (
          <div key={s.key} className="navgroup">
            <button type="button" className="navhead" aria-expanded={isOpen} data-inside={here === s.key}
              title={collapsed ? s.label : undefined}
              onClick={() => {
                if (collapsed) { setSidebarCollapsed(false); setOpen(s.key); return; }
                setOpen(isOpen ? "" : s.key);
              }}>
              <span className="navhead-label"><Icon size={15} /><span className="navhead-text">{s.label}</span></span>
              {due.length > 0 && (!isOpen || collapsed) && <NavBadge n={due.reduce((t, d) => t + d.n, 0)} label={due.filter((d) => d.n).map((d) => d.label).join(", ")} />}
              <span className="navcaret" data-open={isOpen}>›</span>
            </button>
            {/* Always rendered, shown by data-open (see app/nav.tsx NavGroup: phones need the links reachable). */}
            <div className="navitems" data-open={isOpen}>
              {s.groups.flatMap((g, gi) => [
                ...(g.label ? [<span key={`h${gi}`} className="navgrouphead">{g.label}</span>] : []),
                ...g.items.map((it) => <NavLink key={it.href} href={it.href} exact={it.exact}>{it.label}{waiting[it.href] && <NavBadge {...waiting[it.href]} />}</NavLink>),
              ])}
            </div>
          </div>
        );
      })}
    </>
  );
}
