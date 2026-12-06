"use client";

import { usePathname } from "next/navigation";

/**
 * The ERP's top bar — breadcrumb, Ctrl K, language and you — everywhere but
 * the places with a frame of their own (owner, 2026-12-06): the till, which
 * hides the sidebar too and has its own menu, and HR and Logistics, which have
 * their own menus. Decided here because the root layout is not drawn again
 * when moving between pages.
 */
const OWN_FRAME = ["/pos", "/hr", "/logistics", "/driver"];

export function TopBar({ children }: { children: React.ReactNode }) {
  const path = usePathname() ?? "/";
  if (OWN_FRAME.some((p) => path === p || path.startsWith(p + "/"))) return null;
  return <header className="topbar noprint">{children}</header>;
}
