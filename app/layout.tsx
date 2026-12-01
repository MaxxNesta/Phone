import type { Metadata } from "next";
import { AccessBanner } from "@/components/access-banner";
import { TopSearch } from "@/components/top-search";
import { PlanMark } from "@/components/plan-mark";
import { DeniedDialog } from "@/components/denied-dialog";
import { previewRole } from "@/lib/preview-actions";
import { PREVIEW_ROLE_COOKIE, previewAllowed } from "@/lib/auth";
import { cookies } from "next/headers";
import { sql } from "@/lib/db";
import { Noto_Sans_Myanmar, Geist } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { ordersAndDeliveriesOn, serialTrackingOn } from "@/lib/features";
import { LanguageSwitcher } from "@/components/language-switcher";
import "flag-icons/css/flag-icons.min.css";
import "./globals.css";
import Link from "next/link";
import { getCompany } from "@/lib/queries";
import { planIncludes, hasModule } from "@/lib/plans";
import { NavLink, NavGroup, NavSubGroup } from "./nav";
import { HrTopNav } from "@/components/hr-topnav";
import { hrNavItems, backToErp } from "@/lib/hr-nav";
import { jakarta } from "@/components/me3-view";
import { MobileNav } from "@/components/mobile-nav";
import { SidebarCollapse } from "@/components/sidebar-collapse";
import { Toast } from "@/components/toast";
import {
  LayoutDashboard, ShoppingCart, Package, BookOpen, Landmark, Boxes, Truck, ScanLine, Users, BarChart3, Settings,
  Smartphone, FileText, PieChart, Briefcase,
} from "lucide-react";
import { headers } from "next/headers";
import { currentUser, can, authRequired, seesMainDashboard, type Permission } from "@/lib/auth";
import { signOut } from "@/lib/auth-actions";
import { DatePickerFix } from "@/components/date-picker-fix";
import { NavTracker } from "@/components/back-link";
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
const geist = Geist({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
  variable: "--font-ui",
  display: "swap",
});

// Inter carries no Myanmar glyphs, so every name_my field would fall through
// to whatever the OS happened to ship — Myanmar Text on Windows, Myanmar
// Sangam MN on macOS, something else on a phone. Different machine, different
// rendering, and none of them matched the Latin face's weight or x-height. Loading this
// explicitly is what makes Burmese look deliberate rather than accidental.
const notoMyanmar = Noto_Sans_Myanmar({
  subsets: ["myanmar"],
  weight: ["300", "400", "500", "600"],
  variable: "--font-myanmar",
  display: "swap",
});

// The tab names the company, not the software: a shop's staff and customers
// see this, and "Retail" describes how it was set up, not who it is.
export async function generateMetadata(): Promise<Metadata> {
  const company = await getCompany().catch(() => null);
  return {
    title: company?.name ? String(company.name) : "ERP",
    description: "Point of sale, IMEI stock and accounting",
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
  const bare = path === "/login" || path.startsWith("/setup");

  // Asked together: the user lookup shares the request's cached company, so
  // neither waits on the other beyond that one query.
  const [companyResult, userResult] = await Promise.allSettled([
    getCompany(),
    bare ? Promise.resolve(null) : currentUser(),
  ]);
  if (companyResult.status === "fulfilled") company = companyResult.value;
  else dbError = companyResult.reason instanceof Error ? companyResult.reason.message : String(companyResult.reason);
  const user = bare || dbError || userResult.status === "rejected" ? null : userResult.value;
  const may = (p: Permission) => can(user, p);
  // My leave shows for a login linked to an active employee; My attendance if they also clock in (one indexed lookup).
  const [linked] = user && hasModule(company, "hr")
    ? await sql`select clock_in, exists (select 1 from employee r where r.manager_id = employee.id and r.status = 'ACTIVE') as manages
                  from employee where user_id = ${user.id} and status = 'ACTIVE'`.catch(() => [])
    : [];
  const clocksIn = Boolean(linked && linked.clock_in !== "NONE");
  const previewing = Boolean(user && previewAllowed() && (await cookies()).get(PREVIEW_ROLE_COOKIE)?.value);
  const previewBranchName = previewing && user?.branchId
    ? ((await sql`select name from location where id = ${user.branchId}`)[0]?.name as string | undefined) : undefined;
  // The interface language: English, or Myanmar laid over it (i18n/request.ts).
  const locale = await getLocale();
  const messages = await getMessages();
  const n = await getTranslations("nav");
  const sh = await getTranslations("shell");
  const roleT = await getTranslations("roles");
  // Distribution screens (orders, deliveries, routes) only in the trading flow.
  const wholesale = company ? !company.retail_mode : false;
  // Per-company switches (company.features, lib/features.ts).
  const deliveries = ordersAndDeliveriesOn(company);
  // IMEI and serial numbers: off for a shop that counts its stock rather than naming each unit.
  const serials = serialTrackingOn(company);

  if (bare) {
    return (
      <html lang={locale} className={`${geist.variable} ${notoMyanmar.variable}`}>
        <body><NextIntlClientProvider locale={locale} messages={messages}><main className="bare">{children}</main><Toast /></NextIntlClientProvider><Analytics /></body>
      </html>
    );
  }

  const userMenu = user && (
    <details className="usermenu">
      <summary aria-label={`${user.name}, ${roleT(user.role)}`}>{user.initials}</summary>
      <div className="usermenu-pop">
        <strong>{user.name}</strong>
        <span>{roleT(user.role)}</span>
        {authRequired()
          ? <form action={signOut}><button className="linkish">{sh("signOut")}</button></form>
          : <span>{sh("signInOff")}</span>}
      </div>
    </details>
  );
  const previewBar = previewing && user && (
    <form action={previewRole} className="preview-bar">
      <span>Viewing as <strong>{roleT(user.role)}</strong>{" · "}{user.branchId ? (previewBranchName ?? "one branch") : "all branches"}</span>
      <button type="submit" className="btn tiny">Stop</button>
    </form>
  );

  // HR is its own space (2026-12-01): a top menu instead of the sidebar, the
  // same whether HR is sold alone or inside the ERP; "Back to ERP" only for
  // someone with work outside HR (lib/hr-nav.ts). No extra queries: the menu
  // reads the role and the linked employee looked up above.
  if (user && company && hasModule(company, "hr") && (path === "/hr" || path.startsWith("/hr/"))) {
    const back = backToErp(user, company);
    return (
      <html lang={locale} className={`${geist.variable} ${notoMyanmar.variable} ${jakarta.variable}`}>
        <body className="hrx-body">
          <NextIntlClientProvider locale={locale} messages={messages}>
          <DatePickerFix />
          <NavTracker />
          <div className="hrx-shell">
            <header className="hrx-top noprint">
              <Link href="/hr" className="hrx-brand">
                <span className="hrx-mark" aria-hidden="true">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M12 3v18M5 8c3 0 7 1 7 5M19 8c-3 0-7 1-7 5" /></svg>
                </span>
                <span className="hrx-brand-name">{company.name}</span>
                <span className="hrx-brand-hr">{n("hrShort")}</span>
              </Link>
              <HrTopNav items={hrNavItems(user, linked as { clock_in: string; manages: boolean } | undefined, (k) => n(k as never))} label={n("hrPayroll")} />
              <div className="hrx-right">
                {back && <Link href={back} className="hrx-back">{n("backToErp")}</Link>}
                {previewBar}
                <LanguageSwitcher />
                {userMenu}
              </div>
            </header>
            <DeniedDialog />
            <main className="hrx-main">
              <AccessBanner until={company.access_until} status={company.access_status} />
              {children}
            </main>
          </div>
          <Toast />
          </NextIntlClientProvider>
          <Analytics />
        </body>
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
        <NavTracker />
        <div className="shell">
          <MobileNav
            title={company?.name ?? sh("appName")}
            subtitle={company?.base_currency ?? sh("notSetUp")}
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

            {seesMainDashboard(user) && <NavLink href="/" exact><LayoutDashboard size={15} /> <span className="navlink-text">{n("dashboard")}</span></NavLink>}

            {may("pos.sell") && hasModule(company, "sales") && <NavLink href="/pos"><ScanLine size={15} /> <span className="navlink-text">{n("counterSale")}</span></NavLink>}

            {may("sales.view") && hasModule(company, "sales") && (
              <NavGroup label={n("salesHistory")} icon={<ShoppingCart size={15} />} match={["/sales", "/receivables"]}
                except={["/sales/discounts-given", "/sales/reports", "/sales/deliver", "/receivables/drivers", "/receivables/couriers"]}>
                <NavLink href="/sales" exact>{n("salesOverview")}</NavLink>
                <NavLink href="/sales/invoices" exact>{n("salesInvoices")}</NavLink>
                {deliveries && <NavLink href="/sales/orders" exact>{n("salesOrders")}</NavLink>}
                {wholesale && <NavLink href="/sales/consignment">{n("consignmentSale")}</NavLink>}
                <NavLink href="/sales/returns" exact>{n("customerReturns")}</NavLink>
                <NavLink href="/sales/credit-notes" exact>{n("creditNotes")}</NavLink>
                <NavLink href="/sales/trade-in/new">{n("tradeIn")}</NavLink>
                <NavLink href="/sales/discounts" exact>{n("volumeDiscounts")}</NavLink>
                <NavLink href="/receivables" exact>{n("receivables")}</NavLink>
                <NavLink href="/receivables/advances">{n("customerAdvances")}</NavLink>
                <NavLink href="/receivables/receive">{n("receivePayment")}</NavLink>
              </NavGroup>
            )}

            {may("items.manage") && (
              <NavGroup label={n("products")} icon={<Smartphone size={15} />} match={["/products", "/items"]}
                except={["/items/categories", "/items/subcategories", "/items/brands", "/items/attributes",
                         "/items/units", "/items/purchasing", "/items/stock"]}>
                <NavLink href="/products" exact>{n("allProducts")}</NavLink>
                <NavLink href="/items/prices">{n("priceLevels")}</NavLink>
              </NavGroup>
            )}

            {may("inventory.view") && hasModule(company, "inventory") && (
              <NavGroup label={n("inventory")} icon={<Boxes size={15} />} match={["/inventory", "/items/stock"]}>
                <NavLink href="/inventory" exact>{n("summary")}</NavLink>
                <NavLink href="/items/stock">{n("stock")}</NavLink>
                {serials && <NavLink href="/inventory/phones">{n("imeiTracking")}</NavLink>}
                {may("inventory.manage") && (company?.warehouses ?? 0) > 1 && <NavLink href="/inventory/transfer">{n("stockTransfers")}</NavLink>}
                {may("inventory.manage") && <NavLink href="/inventory/adjustments">{n("stockCount")}</NavLink>}
                {serials && <NavLink href="/inventory/warranty">{n("warrantyLookup")}</NavLink>}
                <NavLink href="/inventory/movements">{n("stockMovements")}</NavLink>
                {company && planIncludes(company.plan, "replenishment") && <NavLink href="/inventory/replenishment">{n("replenishment")}</NavLink>}
                <NavLink href="/inventory/negative-stock">{n("negativeStock")}</NavLink>
                {wholesale && <NavLink href="/inventory/consignment" exact>{n("consignment")}</NavLink>}
              </NavGroup>
            )}

            {may("purchase.view") && hasModule(company, "purchases") && (
              <NavGroup label={n("purchases")} icon={<Package size={15} />} match={["/purchases", "/payables"]}
                except={["/purchases/discounts-received", "/purchases/supplier-performance"]}>
                <NavLink href="/purchases" exact>{n("purchasesOverview")}</NavLink>
                <NavLink href="/purchases/orders" exact>{n("purchaseOrders")}</NavLink>
                <NavLink href="/purchases/receive" exact>{n("goodsReceipts")}</NavLink>
                <NavLink href="/purchases/received-not-invoiced">{n("receivedNotInvoiced")}</NavLink>
                <NavLink href="/purchases/invoices" exact>{n("purchaseInvoices")}</NavLink>
                <NavLink href="/purchases/returns" exact>{n("supplierReturns")}</NavLink>
                <NavLink href="/purchases/debit-notes" exact>{n("debitNotes")}</NavLink>
                <NavLink href="/purchases/secondhand/new">{n("buySecondhand")}</NavLink>
                {may("cost.view") && hasModule(company, "landed_cost") && <NavLink href="/purchases/landed-costs">{n("landedCosts")}</NavLink>}
                {may("cost.view") && hasModule(company, "landed_cost") && <NavLink href="/purchases/landed-cost-clearing">{n("landedCostClearing")}</NavLink>}
                {may("accounting.view") && <NavLink href="/payables" exact>{n("payables")}</NavLink>}
                {may("accounting.view") && <NavLink href="/payables/advances">{n("supplierAdvances")}</NavLink>}
                {may("accounting.post") && <NavLink href="/payables/pay">{n("paySupplier")}</NavLink>}
              </NavGroup>
            )}

            <NavGroup label={n("partners")} icon={<Users size={15} />} match={["/partners"]}>
              <NavLink href="/partners?role=customer">{n("customers")}</NavLink>
              <NavLink href="/partners?role=supplier">{n("suppliers")}</NavLink>
              <NavLink href="/partners/categories" exact>{n("partnerCategories")}</NavLink>
            </NavGroup>

            {may("accounting.view") && hasModule(company, "accounting") && (
              <NavGroup label={n("accounting")} icon={<BookOpen size={15} />} match={["/finance", "/ledger"]} except={["/finance/aging"]}>
                <NavSubGroup label={n("cashBank")} match={[
                  "/finance/cash-detail", "/finance/bank-detail", "/finance/cash-receipt",
                  "/finance/cash-payment", "/finance/bank-receipt", "/finance/bank-payment",
                  "/finance/transfer", "/finance/bank-reconciliation", "/finance/payments",
                ]}>
                  <NavLink href="/finance/cash-detail" sub>{n("cashBook")}</NavLink>
                  <NavLink href="/finance/bank-detail" sub>{n("bankBook")}</NavLink>
                  <NavLink href="/finance/cash-receipt" sub>{n("cashReceipt")}</NavLink>
                  <NavLink href="/finance/cash-payment" sub>{n("cashPayment")}</NavLink>
                  <NavLink href="/finance/bank-receipt" sub>{n("bankReceipt")}</NavLink>
                  <NavLink href="/finance/bank-payment" sub>{n("bankPayment")}</NavLink>
                  <NavLink href="/finance/bank-reconciliation" sub>{n("bankReconciliation")}</NavLink>
                  <NavLink href="/finance/payments" sub>{n("paymentsReceived")}</NavLink>
                  <NavLink href="/finance/transfer" sub>{n("interbranchTransfer")}</NavLink>
                </NavSubGroup>
                <NavSubGroup label={n("transactions")} match={["/finance/journal", "/finance/opening", "/finance/year-end", "/finance/fx-revaluation"]}>
                  <NavLink href="/finance/journal" sub>{n("journalVoucher")}</NavLink>
                  <NavLink href="/finance/fx-revaluation" sub>{n("fxRevaluation")}</NavLink>
                  <NavLink href="/finance/year-end" sub>{n("yearEnd")}</NavLink>
                  <NavLink href="/finance/opening" sub>{n("openingBalances")}</NavLink>
                </NavSubGroup>
                <NavSubGroup label={n("ledgers")} match={["/finance/general-ledger", "/ledger"]}>
                  <NavLink href="/finance/general-ledger" sub>{n("generalLedger")}</NavLink>
                  <NavLink href="/ledger" sub>{n("trialBalance")}</NavLink>
                </NavSubGroup>
                {company && planIncludes(company.plan, "financial_statements") && (
                <NavSubGroup label={n("financialReports")} match={[
                  "/finance/income-statement", "/finance/balance-sheet", "/finance/cash-flow",
                  "/finance/inventory-cogs",
                ]}>
                  <NavLink href="/finance/income-statement" sub>{n("incomeStatement")}</NavLink>
                  <NavLink href="/finance/balance-sheet" sub>{n("balanceSheet")}</NavLink>
                  <NavLink href="/finance/cash-flow" sub>{n("cashFlow")}</NavLink>
                  {hasModule(company, "equity") && <NavLink href="/equity/statement" sub>{n("changesInEquity")}</NavLink>}
                  <NavLink href="/finance/inventory-cogs" sub>{n("inventoryCogs")}</NavLink>
                </NavSubGroup>
                )}
                {deliveries && <NavLink href="/finance/shipped-not-invoiced">{n("shippedNotInvoiced")}</NavLink>}
              </NavGroup>
            )}

            {/* Who owns the company: its own group, not a corner of the ledger. */}
            {may("accounting.view") && hasModule(company, "equity") && (
              // One entry: the page's four tabs are its navigation.
              <NavLink href="/equity/shareholders" match="/equity"><PieChart size={15} /> <span className="navlink-text">{n("equity")}</span></NavLink>
            )}

            {/* The asset subledger: it feeds the ledger above, through its journals. */}
            {may("accounting.view") && hasModule(company, "fixed_assets") && (
              <NavGroup label={n("fixedAssets")} icon={<Landmark size={15} />} match={["/fixed-assets"]}>
                <NavLink href="/fixed-assets" exact>{n("faOverview")}</NavLink>
                <NavLink href="/fixed-assets/register">{n("assetRegister")}</NavLink>
                <NavLink href="/fixed-assets/calendar">{n("depCalendar")}</NavLink>
                <NavLink href="/fixed-assets/moves">{n("faMoves")}</NavLink>
                <NavLink href="/fixed-assets/reconcile">{n("faReconcile")}</NavLink>
                <NavLink href="/fixed-assets/reports">{n("faReports")}</NavLink>
                <NavLink href="/fixed-assets/settings">{n("faSettings")}</NavLink>
              </NavGroup>
            )}

            {(linked || may("hr.employees.view") || may("hr.advances") || may("hr.salary.view") || may("hr.payroll.accounting") || may("hr.attendance.view")) && hasModule(company, "hr") && (
              // HR opens as its own space with its own menu (lib/hr-nav.ts).
              <NavLink href="/hr" match="/hr">
                <Briefcase size={15} /> <span className="navlink-text">{n("hrPayroll")}</span>
              </NavLink>
            )}

            {/* Reports are views: everything read rather than done, grouped by area.
                The statutory statements stay with Accounting, beside the books. */}
            {may("reports.view") && (hasModule(company, "sales") || hasModule(company, "inventory") || hasModule(company, "purchases") || hasModule(company, "accounting")) && (
              <NavGroup label={n("reports")} icon={<BarChart3 size={15} />}
                match={["/reports", "/sales/reports", "/sales/discounts-given", "/purchases/discounts-received",
                        "/purchases/supplier-performance", "/finance/aging"]}>
                {may("accounting.view") && hasModule(company, "management") && (
                  <NavSubGroup label={n("dashboards")} match={["/reports/executive"]}>
                    <NavLink href="/reports/executive" sub>{n("executiveDashboard")}</NavLink>
                  </NavSubGroup>
                )}
                {hasModule(company, "sales") && (
                  <NavSubGroup label={n("salesReports")} match={["/reports/phone-sales", "/sales/reports", "/sales/discounts-given", "/reports/price-history"]}>
                    <NavLink href="/reports/phone-sales" sub>{n("salesMargin")}</NavLink>
                    {company && planIncludes(company.plan, "sales_report") && <NavLink href="/sales/reports" sub>{n("salesReportDetailed")}</NavLink>}
                    {may("sales.view") && <NavLink href="/sales/discounts-given" sub>{n("discountsGiven")}</NavLink>}
                    {company && planIncludes(company.plan, "price_history") && <NavLink href="/reports/price-history" sub>{n("priceHistory")}</NavLink>}
                  </NavSubGroup>
                )}
                {hasModule(company, "purchases") && may("purchase.view") && (
                  <NavSubGroup label={n("purchasingReports")} match={["/purchases/discounts-received", "/purchases/supplier-performance", "/reports/supply-chain"]}>
                    <NavLink href="/purchases/discounts-received" sub>{n("discountsReceived")}</NavLink>
                    {company && planIncludes(company.plan, "supplier_performance") && <NavLink href="/purchases/supplier-performance" sub>{n("supplierPerformance")}</NavLink>}
                    {company && planIncludes(company.plan, "supply_chain") && <NavLink href="/reports/supply-chain" sub>{n("supplyChain")}</NavLink>}
                  </NavSubGroup>
                )}
                {hasModule(company, "inventory") && company && planIncludes(company.plan, "inventory_aging") && (
                  <NavSubGroup label={n("inventoryReports")} match={["/reports/phone-stock"]}>
                    <NavLink href="/reports/phone-stock" sub>{n("stockAging")}</NavLink>
                  </NavSubGroup>
                )}
                {may("accounting.view") && hasModule(company, "accounting") && company
                  && (planIncludes(company.plan, "ar_ap_aging") || planIncludes(company.plan, "financial_ratios")) && (
                  <NavSubGroup label={n("financeReports")} match={["/finance/aging", "/reports/financial-ratios"]}>
                    {planIncludes(company.plan, "ar_ap_aging") && <NavLink href="/finance/aging" sub>{n("arApAging")}</NavLink>}
                    {planIncludes(company.plan, "financial_ratios") && <NavLink href="/reports/financial-ratios" sub>{n("financialRatios")}</NavLink>}
                  </NavSubGroup>
                )}
                {may("accounting.view") && (
                  <NavSubGroup label={n("auditReports")} match={["/reports/voids"]}>
                    <NavLink href="/reports/voids" sub>{n("voidsCorrections")}</NavLink>
                  </NavSubGroup>
                )}
              </NavGroup>
            )}

            {/* Everything about goods going out to customers, in one place (2026-11-24):
                what is out and what to collect, recording deliveries, the money
                drivers and couriers hold, and who drives. Shown wherever the
                shop delivers (the per-shop orders & deliveries switch); trips,
                routes and vehicles come with the Logistics add-on. */}
            {deliveries && may("sales.view") && hasModule(company, "sales") && (
              <NavGroup label={n("delivery")} icon={<Truck size={15} />}
                match={["/sales/deliver", "/logistics", "/receivables/drivers", "/receivables/couriers"]}>
                <NavLink href="/sales/deliver/parcels">{n("parcelsOut")}</NavLink>
                <NavLink href="/sales/deliver" exact>{n("deliveries")}</NavLink>
                <NavLink href="/receivables/drivers">{n("driverCash")}</NavLink>
                <NavLink href="/receivables/couriers">{n("codCouriers")}</NavLink>
                {may("settings.manage") && hasModule(company, "logistics") && <>
                  <NavLink href="/logistics/trips" exact>{n("deliveryTrips")}</NavLink>
                  <NavLink href="/logistics/routes" exact>{n("routes")}</NavLink>
                  <NavLink href="/logistics/vehicles" exact>{n("vehicles")}</NavLink>
                </>}
                {may("settings.manage") && <NavLink href="/logistics/drivers" exact>{n("drivers")}</NavLink>}
              </NavGroup>
            )}

            {(may("settings.manage") || may("receipts.manage")) && (
              <NavGroup label={n("settings")} icon={<Settings size={15} />} match={[
                "/warehouses", "/salespersons", "/settings", "/items/categories", "/items/subcategories",
                "/items/brands", "/items/attributes", "/items/units", "/items/purchasing",
              ]}>
                {/* Set once, read everywhere: the lists the rest of the app
                    is built from, grouped the way the iPhone's Settings is. */}
                {may("items.manage") && (
                  <NavSubGroup label={n("catalogue")} match={["/items/categories", "/items/subcategories", "/items/brands",
                    "/items/attributes", "/items/units", "/items/purchasing", "/items/import"]}>
                    <NavLink href="/items/categories" sub>{n("categories")}</NavLink>
                    <NavLink href="/items/subcategories" sub>{n("subCategories")}</NavLink>
                    <NavLink href="/items/brands" sub>{n("brands")}</NavLink>
                    <NavLink href="/items/attributes" sub>{n("variants")}</NavLink>
                    <NavLink href="/items/units" sub>{n("units")}</NavLink>
                    {/* Purchasing terms live on each supplier now (Partners → Suppliers → panel). */}
                    <NavLink href="/items/import" sub>{n("importItems")}</NavLink>
                  </NavSubGroup>
                )}
                <NavSubGroup label={n("posSettings")} match={["/settings/receipt-templates"]}>
                  <NavLink href="/settings/receipt-templates" sub>{n("receiptTemplates")}</NavLink>
                </NavSubGroup>
                {may("settings.manage") && (<>
                <NavSubGroup label={n("company")} match={["/warehouses", "/salespersons"]}>
                  <NavLink href="/warehouses" sub>{n("branchesWarehouses")}</NavLink>
                  <NavLink href="/salespersons" sub>{n("salespersons")}</NavLink>
                </NavSubGroup>
                <NavSubGroup label={n("purchasing")} match={["/settings/landed-cost-types", "/settings/landed-cost-templates", "/settings/supplier-discounts"]}>
                  {hasModule(company, "landed_cost") && <NavLink href="/settings/landed-cost-types" sub>{n("landedCostTypes")}</NavLink>}
                  {hasModule(company, "landed_cost") && <NavLink href="/settings/landed-cost-templates" sub>{n("landedCostTemplates")}</NavLink>}
                  <NavLink href="/settings/supplier-discounts" sub>{n("supplierDiscounts")}</NavLink>
                </NavSubGroup>
                <NavSubGroup label={n("accounting")} match={["/settings/accounts", "/settings/tax-codes", "/settings/currencies", "/settings/payment-methods"]}>
                  <NavLink href="/settings/accounts" sub>{n("chartOfAccounts")}</NavLink>
                  <NavLink href="/settings/tax-codes" sub>{n("taxCodes")}</NavLink>
                  <NavLink href="/settings/currencies" sub>{n("currencies")}</NavLink>
                  <NavLink href="/settings/payment-methods" sub>{n("paymentMethods")}</NavLink>
                </NavSubGroup>
                <NavSubGroup label={n("account")} match={["/settings/plan", "/settings/users"]}>
                  <NavLink href="/settings/plan" sub>{n("package")}</NavLink>
                  {may("users.manage") && <NavLink href="/settings/users" sub>{n("users")}</NavLink>}
                </NavSubGroup>
                </>)}
              </NavGroup>
            )}

            {/* Every document type at once: package seats only; a module seat stays in its module. */}
            {(!company?.seat || company.seat === "package") && <NavLink href="/documents" exact><FileText size={15} /> <span className="navlink-text">{n("allDocuments")}</span></NavLink>}

          </nav>

          <main className="main">
            {user && (
              <header className="topbar noprint">
                <TopSearch placeholder={sh(serials ? "searchPlaceholder" : "searchPlaceholderNoSerial")} label={sh("searchLabel")} />
                {previewBar}
                <LanguageSwitcher />
                {userMenu}
              </header>
            )}
            {user && <DeniedDialog />}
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
        <Analytics />
      </body>
    </html>
  );
}
