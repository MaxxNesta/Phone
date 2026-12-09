import Link from "next/link";
import localFont from "next/font/local";
import { currentUser } from "@/lib/auth";
import { can, homeFor } from "@/lib/auth-core";
import { getCompany } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { crmOnly } from "@/lib/features";
import { HrTopNav } from "@/components/hr-topnav";
import { ShellUser } from "@/components/shell-user";
import { CrmOffline } from "@/components/crm-offline";

// Served from app/fonts (README there), not fetched from Google at build time.
const outfit = localFont({ src: "../fonts/outfit-latin-wght-normal.woff2", weight: "100 900", variable: "--font-outfit", display: "swap" });

/**
 * Customer follow-up (0254), its own space like HR and Logistics: the HR
 * shell (.hrx-*) in the owner's chosen look (app/crm.css, .crx): pale
 * blue-grey glass, round buttons, black pills, blue and coral. The ERP
 * chrome hides itself while the shell shows (body:has(.hrx-shell)).
 */
export default async function CrmLayout({ children }: { children: React.ReactNode }) {
  const [company, user] = await Promise.all([getCompany(), currentUser()]);
  if (!user || !company || !hasModule(company, "crm")) return children;
  const items = [
    { href: "/crm", label: "Journey", exact: true },
    { href: "/crm/today", label: "My follow-ups" },
    { href: "/crm/lists", label: "Lists" },
    { href: "/crm/visits", label: "Visits" },
    ...(can(user, "crm.manage") && crmOnly(company) ? [{ href: "/crm/import", label: "Import" }] : []),
    ...(crmOnly(company) ? [{ href: "/partners?role=customer", label: "Customers" }] : []),
    ...(can(user, "crm.manage") ? [{ href: "/crm/team", label: "Team" }, { href: "/crm/settings", label: "Settings" }] : []),
  ];
  return (
    <div className={`hrx-shell crx ${outfit.variable}`}>
      <header className="hrx-top noprint">
        <Link href="/crm" className="hrx-brand crx-brand" title={company.name}>
          <span className="crx-mark" aria-hidden="true"><i /><i /><i /></span>
          <span className="crx-brand-t"><b>CRM</b><small>{company.name}</small></span>
        </Link>
        <HrTopNav items={items} label="CRM" />
        <div className="hrx-right">
          <CrmOffline />
          {!crmOnly(company) && <Link href={homeFor(user)} className="hrx-back">ERP</Link>}
          <ShellUser compact />
        </div>
      </header>
      <main className="hrx-main">{children}</main>
    </div>
  );
}
