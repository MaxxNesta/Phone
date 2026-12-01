import { can, type SessionUser } from "@/lib/auth-core";
import type { HrNavItem } from "@/lib/hr-nav";

/**
 * Logistics' own menu (2026-12-01), the HR space's pattern: a top pill menu
 * instead of the ERP sidebar. Every page here needs settings.manage today
 * (lib/auth-core.ts PAGE_PERMISSIONS "/logistics"), so the menu is all or
 * nothing; trips, routes and vehicles also need the Logistics module.
 */
export function logisticsNavItems(user: Pick<SessionUser, "role"> | null, withModule: boolean, n: (k: string) => string): HrNavItem[] {
  if (!can(user, "settings.manage")) return [];
  return [
    { href: "/logistics", label: n("dashboard"), exact: true },
    ...(withModule ? [
      { href: "/logistics/live", label: n("liveMap") },
      { href: "/logistics/plan", label: n("routePlanner") },
      { href: "/logistics/trips", label: n("deliveryTrips") },
      { href: "/logistics/routes", label: n("routes") },
      { href: "/logistics/vehicles", label: n("vehicles") },
    ] : []),
    { href: "/logistics/drivers", label: n("drivers") },
  ];
}
