"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { HrNavItem } from "@/lib/hr-nav";

/** The HR area's pill menu; the page you are on is the dark pill. */
export function HrTopNav({ items, label }: { items: HrNavItem[]; label: string }) {
  const path = usePathname();
  return (
    <nav className="hrx-nav" aria-label={label}>
      {items.map((i) => {
        const on = i.exact ? path === i.href : path === i.href || path.startsWith(i.href + "/");
        return <Link key={i.href} href={i.href} className={on ? "on" : undefined} aria-current={on ? "page" : undefined}>{i.label}</Link>;
      })}
    </nav>
  );
}
