import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { currentUser } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { homeFor } from "@/lib/auth-core";
import { logisticsNavItems } from "@/lib/logistics-nav";
import { HrTopNav } from "@/components/hr-topnav";
import { ShellUser } from "@/components/shell-user";
import { jakarta } from "@/components/me3-view";

/**
 * Logistics is its own space (2026-12-01), drawn like HR (app/hr/layout.tsx):
 * a top pill menu in place of the ERP sidebar, the HR shapes in the owner's
 * Graphite colours (.hrx-shell.lgx, app/logistics.css). The ERP chrome hides
 * itself while the shell shows (body:has(.hrx-shell)).
 */
export default async function LogisticsLayout({ children }: { children: React.ReactNode }) {
  const [company, user] = await Promise.all([getCompany(), currentUser()]);
  if (!user || !company) return children;
  const n = await getTranslations("nav");
  const name = n(hasModule(company, "logistics") ? "logistics" : "drivers");
  return (
    <div className={`hrx-shell lgx ${jakarta.variable}`}>
      <header className="hrx-top noprint">
        <Link href="/logistics" className="hrx-brand" aria-label={`${company.name} ${name}`} title={company.name}>
          <span className="hrx-mark" aria-hidden="true">M</span>
          <span className="hrx-brand-hr" aria-hidden="true">{name}</span>
        </Link>
        <HrTopNav items={logisticsNavItems(user, hasModule(company, "logistics"), (k) => n(k as never))} label={name} />
        <div className="hrx-right">
          <Link href={homeFor(user)} className="hrx-back" aria-label={n("backToErp")} title={n("backToErp")}>{n("back")}</Link>
          <ShellUser compact />
        </div>
      </header>
      <main className="hrx-main">{children}</main>
    </div>
  );
}
