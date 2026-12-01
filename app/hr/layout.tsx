import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { currentUser } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { hrNavItems, backToErp } from "@/lib/hr-nav";
import { linkedEmployee } from "@/lib/hr-shell";
import { HrTopNav } from "@/components/hr-topnav";
import { ShellUser } from "@/components/shell-user";
import { jakarta } from "@/components/me3-view";

/**
 * HR is its own space (2026-12-01): a top menu instead of the ERP sidebar,
 * the same whether HR is sold alone or inside the ERP. It is HR's own layout
 * (not a branch of the root one) so it is drawn on every way in, a link
 * clicked in the ERP included, and goes when you leave; while it shows, the
 * ERP's chrome is hidden (globals.css, body:has(.hrx-shell)). "Back" only for
 * someone with work outside HR (lib/hr-nav.ts). The user, company and linked
 * employee are the request's cached lookups: no extra queries.
 */
export default async function HrLayout({ children }: { children: React.ReactNode }) {
  const [company, user] = await Promise.all([getCompany(), currentUser()]);
  if (!user || !company || !hasModule(company, "hr")) return children;
  const [linked, n] = await Promise.all([linkedEmployee(user.id), getTranslations("nav")]);
  const back = backToErp(user, company);
  return (
    <div className={`hrx-shell ${jakarta.variable}`}>
      <header className="hrx-top noprint">
        <Link href="/hr" className="hrx-brand" aria-label={`${company.name} ${n("hrShort")}`} title={company.name}>
          <span className="hrx-mark" aria-hidden="true">M</span>
          <span className="hrx-brand-hr" aria-hidden="true">{n("hrShort")}</span>
        </Link>
        <HrTopNav items={hrNavItems(user, linked, (k) => n(k as never))} label={n("hrPayroll")} />
        <div className="hrx-right">
          {back && <Link href={back} className="hrx-back" aria-label={n("backToErp")} title={n("backToErp")}>{n("back")}</Link>}
          <ShellUser compact />
        </div>
      </header>
      <main className="hrx-main">{children}</main>
    </div>
  );
}
