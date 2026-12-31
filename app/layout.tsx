import type { Metadata } from "next";
import { AccessBanner } from "@/components/access-banner";
import { TopBar } from "@/components/top-bar";
import { PlanMark } from "@/components/plan-mark";
import { DeniedDialog } from "@/components/denied-dialog";
import { Assistant } from "@/components/assistant";
// Served from app/fonts, not downloaded from Google at build time (see app/fonts/README.md).
import localFont from "next/font/local";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import "flag-icons/css/flag-icons.min.css";
import "./globals.css";
import "./logistics.css";
import "./executive.css";
import "./crm.css";
import "./fixed-assets.css";
import "./branches.css";
import "./stock-count.css";
import "./consignment.css";
import "./unit-space.css";
import "./give-out.css";
import "./gift-baskets.css";
import "./repairs.css";
import "./stock-ledger.css";
import "./cash-reminder.css";
import "./motion.css";
import "./user-edit.css";
import Link from "next/link";
import { getCompany } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { SideNav } from "@/components/side-nav";
import { NewDayRefresh } from "@/components/nav-badge";
import { cashWaiting } from "@/lib/cash-waiting";
import { ordersAndDeliveriesOn } from "@/lib/features";
import { can } from "@/lib/auth-core";
import { TopCrumb } from "@/components/top-crumb";
import { CommandBox } from "@/components/command-box";
import { buildNav } from "@/lib/nav-tree";
import { MobileNav } from "@/components/mobile-nav";
import { ShellUser } from "@/components/shell-user";
import { linkedEmployee } from "@/lib/hr-shell";
import { SidebarCollapse } from "@/components/sidebar-collapse";
import { Toast } from "@/components/toast";
import { headers } from "next/headers";
import { currentUser } from "@/lib/auth";
import { DatePickerFix } from "@/components/date-picker-fix";
import { NavTracker } from "@/components/back-link";
import { NavWake } from "@/components/nav-wake";
import { Motion } from "@/components/motion";
import { Analytics } from "@vercel/analytics/next";

// One face for the whole product, chosen for the thing an ERP does most:
// show a column of numbers.
//
// The house face was DM Sans, which was right for the dashboard's headline
// figures and wrong for everything under them — it ships no tabular
// numerals at all. Measured at 16px its digits run from 5.00px for "1" to
// 10.95px for "0", and font-variant-numeric: tabular-nums does nothing
// because the feature is not in the font. A column of amounts set in it
// cannot line up, whatever CSS asks for.
//
// Inter has them, and switches on with tabular-nums (measured: digit width
// spread 0.000). It was drawn for user interfaces at small sizes, which is
// what a forty-row ledger is. Plex Sans would have been free — it is
// already loaded and its figures are uniform by default — but it reads as a
// different product, and the point here was to keep one look.
//
// Inter was replaced by Geist (2026-10-19, owner's choice): it keeps the
// tabular figures that make a column of amounts line up, and gives the app a
// cleaner, more current face.
//
// Myanmar still falls through to Noto: Geist has no Burmese glyphs, and a
// name in Burmese must not silently lose its shapes to a fallback.
const geist = localFont({
  src: "./fonts/geist-latin-wght-normal.woff2",
  weight: "100 900",
  variable: "--font-ui",
  display: "swap",
});

// Inter carries no Myanmar glyphs, so every name_my field would fall through
// to whatever the OS happened to ship — Myanmar Text on Windows, Myanmar
// Sangam MN on macOS, something else on a phone. Different machine, different
// rendering, and none of them matched the Latin face's weight or x-height. Loading this
// explicitly is what makes Burmese look deliberate rather than accidental.
const notoMyanmar = localFont({
  src: [
    { path: "./fonts/noto-sans-myanmar-myanmar-300-normal.woff2", weight: "300" },
    { path: "./fonts/noto-sans-myanmar-myanmar-400-normal.woff2", weight: "400" },
    { path: "./fonts/noto-sans-myanmar-myanmar-500-normal.woff2", weight: "500" },
    { path: "./fonts/noto-sans-myanmar-myanmar-600-normal.woff2", weight: "600" },
  ],
  variable: "--font-myanmar",
  display: "swap",
});

// The tab names the company, not the software: a shop's staff and customers
// see this, and "Retail" describes how it was set up, not who it is.
export async function generateMetadata(): Promise<Metadata> {
  const company = await getCompany().catch(() => null);
  return {
    title: company?.name ? String(company.name) : "ERP",
    description: "Point of sale, stock and accounting",
  };
}

export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  let company: Awaited<ReturnType<typeof getCompany>> = null;
  let dbError: string | null = null;

  // Sign-in and first-run screens draw without the application around them.
  const h = await headers();
  const path = h.get("x-pathname") ?? "";
  // The middleware's Content-Security-Policy runs only scripts carrying this.
  const nonce = h.get("x-nonce") ?? undefined;
  // /driver is the driver phone's page: no ERP frame and no session (it signs with the phone's key).
  const bare = path === "/login" || path.startsWith("/setup") || path === "/driver";

  // Asked together: the user lookup shares the request's cached company, so
  // neither waits on the other beyond that one query.
  const [companyResult, userResult] = await Promise.allSettled([
    getCompany(),
    bare ? Promise.resolve(null) : currentUser(),
  ]);
  if (companyResult.status === "fulfilled") company = companyResult.value;
  else dbError = companyResult.reason instanceof Error ? companyResult.reason.message : String(companyResult.reason);
  const user = bare || dbError || userResult.status === "rejected" ? null : userResult.value;
  // My leave shows for a login linked to an active employee; My attendance if they also clock in (one indexed lookup).
  // Late cash on delivery, for whoever can receive it.
  const [linked, late] = await Promise.all([
    user && hasModule(company, "hr") ? linkedEmployee(user.id) : null,
    user && company && ordersAndDeliveriesOn(company) && hasModule(company, "sales") && can(user, "sales.post") ? cashWaiting(user.companyId) : null,
  ]);
  const clocksIn = Boolean(linked && linked.clock_in !== "NONE");
  // The interface language: English, or Myanmar laid over it (i18n/request.ts).
  const locale = await getLocale();
  const words = await getMessages();
  // Sign-in sends only the words it draws (components/toast.tsx, app/error.tsx). All of
  // them made it a 350 KB page: on a phone React began before the end of it had come, and drew it twice.
  const messages = path === "/login" ? { common: words.common, error: words.error } : words;
  const n = await getTranslations("nav");
  const nEn = await getTranslations({ locale: "en", namespace: "nav" });
  const sh = await getTranslations("shell");

  // The menu, once: the sidebar, the breadcrumb and Ctrl K read it (lib/nav-tree.ts).
  const nav = buildNav({ company, user, linked: Boolean(linked), t: (k) => n(k as never), en: (k) => nEn(k as never) });

  const waiting = late ? {
    "/receivables/drivers": { n: late.drivers.length, label: n("lateDrivers", { n: late.drivers.length }) },
    "/receivables/couriers": { n: late.couriers.length, label: n("lateCouriers", { n: late.couriers.length }) },
  } : undefined;

  if (bare) {
    return (
      <html lang={locale} className={`${geist.variable} ${notoMyanmar.variable}`}>
        <body><NextIntlClientProvider locale={locale} messages={messages}><main className="bare">{children}</main><Toast /></NextIntlClientProvider><NavWake /><Motion /><Analytics /></body>
      </html>
    );
  }

  return (
    <html lang={locale} className={`${geist.variable} ${notoMyanmar.variable}`}>
      <body>
        <NextIntlClientProvider locale={locale} messages={messages}>
        {/* Before first paint, so a rail somebody collapsed yesterday does not
            flash open and shove the page sideways on the way in. The effect in
            SidebarCollapse runs after paint, which is too late to prevent that
            — this is the same reason a theme preference is read here. */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html:
              "try{if(localStorage.getItem('navCollapsed')==='true')"
              + "document.body.dataset.navCollapsed='true'}catch(e){}"
              // The till hides the sidebar behind its menu button (pos-nav.tsx):
              // said before paint too, so the rail never flashes open over it.
              + "if(location.pathname==='/pos'){document.body.dataset.pos='true';document.body.dataset.navCollapsed='false'}",
          }}
        />
        <DatePickerFix />
        <Motion />
        <NavTracker />
        <div className="shell">
          <MobileNav
            title={company?.name ?? sh("appName")}
            subtitle={company?.base_currency ?? sh("notSetUp")}
            waiting={Object.values(waiting ?? {}).filter((w) => w.n).map((w) => w.label).join(", ") || undefined}
          />
          <nav className="sidebar" id="sidebar">
            <div className="brand">
              <span className="brand-name">
                {company?.name ?? sh("appName")}
                {company && <PlanMark plan={company.company_plan} />}
              </span>
              <span className="brand-sub">{company?.base_currency ?? sh("notSetUp")}</span>
            </div>

            <SidebarCollapse />

            <SideNav sections={nav.sections} waiting={waiting} />
            {waiting && <NewDayRefresh />}

          </nav>

          <main className="main">
            {user && (
              <TopBar>
                <TopCrumb sections={nav.sections} home={n("dashboard")} />
                <CommandBox sections={nav.sections} actions={nav.actions} labels={{
                  placeholder: sh("jumpPlaceholder"), records: sh("jumpRecords"), pages: sh("jumpPages"), actions: sh("jumpActions"),
                  recent: sh("jumpRecent"), none: sh("jumpNone"), searchAll: sh("jumpSearchAll"), cancel: sh("jumpCancel"),
                }} />
                <span className="topbar-end"><ShellUser /></span>
              </TopBar>
            )}
            {user && <DeniedDialog />}
            {user && hasModule(company, "ai_assistant") && <Assistant ready={!!process.env.DEEPSEEK_API_KEY} letter={String(company?.name ?? "").trim().charAt(0).toUpperCase() || "A"} />}
            <div className="inner">
              {user && company && <AccessBanner until={company.access_until} status={company.access_status} />}
              {dbError ? (
                <div className="card">
                  <div className="card-head"><h2>{sh("dbUnavailableTitle")}</h2></div>
                  <div className="card-body">
                    <p className="page-sub">{sh("dbUnavailableBody")}</p>
                    <p className="m" style={{ color: "var(--bad)", marginTop: "0.75rem" }}>{dbError}</p>
                  </div>
                </div>
              ) : !company ? (
                <div className="card">
                  <div className="card-head"><h2>{sh("emptyTitle")}</h2></div>
                  <div className="card-body">
                    <p className="page-sub">{sh("emptyBody")}</p>
                    <div className="actions" style={{ marginTop: "1rem" }}>
                      <Link href="/setup" className="btn">{sh("setUpCompany")}</Link>
                    </div>
                  </div>
                </div>
              ) : (
                children
              )}
            </div>
          </main>
        </div>
        <Toast />
        </NextIntlClientProvider>
        <NavWake /><Analytics />
      </body>
    </html>
  );
}
