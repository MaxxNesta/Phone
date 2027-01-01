import { can, permissionForPath, seesMainDashboard, type Permission, type SessionUser } from "./auth-core";
import { hasModule, pathRefusal, planIncludes, type Plan } from "./plans";
import { consignmentOn, hundiOn, ordersAndDeliveriesOn, repairsHere, serialTrackingOn, switchRefusal, unitPacksOn } from "./features";
import type { getCompany } from "./queries";

/**
 * The menu, once (2026-12-06, nav redesign): the sidebar, the top bar's
 * breadcrumb and the Ctrl K box all read this list, so a page is named the
 * same everywhere and nothing is offered that the door would refuse. Every
 * entry passes the middleware's own rules last — permissionForPath, the
 * package (pathRefusal) and the shop's switches (switchRefusal) — on top of
 * the conditions the old sidebar had.
 *
 * Two levels at most: a section, and its pages, with quiet headings between
 * groups of pages. Places only: making something new (a receipt, a payment,
 * a trade-in) is an action, offered on the section homes and in Ctrl K.
 */

export type NavItem = { label: string; en: string; href: string; exact?: boolean };
export type NavGroup = { label?: string; en?: string; items: NavItem[] };
export type NavSection = {
  key: string; label: string; en: string; icon: string;
  /** A section with no pages under it is a single link. */
  href?: string;
  /** Lit anywhere under this path (a single link whose page has its own tabs). */
  matchPrefix?: string;
  match: string[]; except?: string[];
  groups: NavGroup[];
};
export type NavAction = { label: string; en: string; href: string; section: string };

type T = (key: string) => string;
type Company = NonNullable<Awaited<ReturnType<typeof getCompany>>>;

/** The door's own answer for a link: the same three checks the middleware makes (permission, package, switches). */
export function opensPath(href: string, user: SessionUser | null, company: Company | null) {
  const path = href.split("?")[0];
  const need = permissionForPath(path);
  if (need && !can(user, need)) return false;
  if (company && pathRefusal(path, { plan: company.plan as Plan, modules: company.modules ?? null, features: company.features ?? null }, user?.seatPlan ?? null)) return false;
  if (company && switchRefusal(path, company)) return false;
  return true;
}

export function buildNav({ company, user, linked, t, en }: {
  company: Company | null; user: SessionUser | null; linked: boolean; t: T; en: T;
}): { sections: NavSection[]; actions: NavAction[] } {
  const may = (p: Permission) => can(user, p);
  const mod = (m: Parameters<typeof hasModule>[1]) => hasModule(company, m);
  const plan = (f: Parameters<typeof planIncludes>[1]) => Boolean(company && planIncludes(company.plan as Plan, f));
  const wholesale = company ? !company.retail_mode : false;
  const deliveries = ordersAndDeliveriesOn(company);
  const serials = serialTrackingOn(company);

  const opens = (href: string) => opensPath(href, user, company);
  const it = (key: string, href: string, exact?: boolean): NavItem | null => ({ label: t(key), en: en(key), href, exact });
  const when = (ok: unknown, item: NavItem | null) => (ok ? item : null);
  const group = (key: string | null, items: (NavItem | null)[]): NavGroup => ({
    label: key ? t(key) : undefined, en: key ? en(key) : undefined,
    items: items.filter((x): x is NavItem => Boolean(x) && opens(x!.href)),
  });

  const raw: (NavSection | null)[] = [
    seesMainDashboard(user) ? { key: "dashboard", label: t("dashboard"), en: en("dashboard"), icon: "dashboard", href: "/", match: [], groups: [] } : null,
    may("pos.sell") && mod("sales") ? { key: "counterSale", label: t("counterSale"), en: en("counterSale"), icon: "till", href: "/pos", match: [], groups: [] } : null,

    // A phone shop's service counter (0304): its own place, like the POS, and only for the branch that has one (0305).
    may("sales.view") && mod("sales") && repairsHere(company, user?.seesAllBranches ? null : user?.branchId) ? { key: "repairs", label: t("repairs"), en: en("repairs"), icon: "repairs", href: "/repairs", matchPrefix: "/repairs", match: [], groups: [] } : null,

    may("sales.view") && mod("sales") ? {
      key: "sales", label: t("salesHistory"), en: en("salesHistory"), icon: "sales", match: ["/sales", "/receivables"],
      except: ["/sales/discounts-given", "/sales/reports", "/sales/deliver", "/receivables/drivers", "/receivables/couriers", "/receivables/other"],
      groups: [
        group(null, [it("salesOverview", "/sales", true), it("salesInvoices", "/sales/invoices", true),
          // Only for the shop that sells the parts and the Service branch that buys them (0309).
          when(company?.parts_branches?.length && (user?.seesAllBranches || !user?.branchId || company.parts_branches.includes(user.branchId)), it("partsForService", "/sales/service")),
          when(deliveries, it("salesOrders", "/sales/orders", true)), when(wholesale, it("consignmentSale", "/sales/consignment")),
          it("customerReturns", "/sales/returns", true), it("creditNotes", "/sales/credit-notes", true), it("volumeDiscounts", "/sales/discounts", true)]),
        group("receivables", [it("receivables", "/receivables", true), it("customerAdvances", "/receivables/advances")]),
        // Retail add-ons (0271): offers, members, gift cards, the till's shift close.
        group("retail", [it("promotions", "/sales/promotions"), it("members", "/sales/members"),
          it("giftCards", "/sales/gift-cards"), when(may("pos.sell"), it("shiftClose", "/pos/shift")),
          // Only while something waits for a manager; the page itself stays open by its address.
          when(may("documents.void") && company?.offline_to_check, it("offlineSales", "/sales/offline-sales"))]),
      ],
    } : null,

    may("items.manage") ? {
      key: "products", label: t("products"), en: en("products"), icon: "products", match: ["/products", "/items"],
      except: ["/items/categories", "/items/subcategories", "/items/brands", "/items/attributes", "/items/units", "/items/purchasing", "/items/stock", "/items/import"],
      groups: [group(null, [it("allProducts", "/products", true), it("priceLevels", "/items/prices"), it("printLabels", "/items/labels")])],
    } : null,

    may("inventory.view") && mod("inventory") ? {
      key: "inventory", label: t("inventory"), en: en("inventory"), icon: "inventory", match: ["/inventory", "/items/stock"],
      groups: [
        group(null, [it("summary", "/inventory", true), it("stock", "/items/stock"), when(serials, it("imeiTracking", "/inventory/phones")),
          it("stockMovements", "/inventory/movements"), when(unitPacksOn(company), it("openPack", "/inventory/open-pack")),
          it("giftBaskets", "/inventory/baskets")]),
        // One warehouse too: its faulty stock moves into its quarantine bin and out again.
        group("stockWork", [when(may("inventory.manage") && (company?.warehouses ?? 0) > 0, it("stockTransfers", "/inventory/transfer")),
          when(may("inventory.count"), it("stockCounts", "/inventory/counts")),
          when(may("inventory.manage"), it("stockCount", "/inventory/adjustments")),
          when(may("inventory.manage"), it("giveFree", "/inventory/give-free")),
          when(plan("replenishment"), it("replenishment", "/inventory/replenishment"))]),
        group("checks", [when(serials, it("warrantyLookup", "/inventory/warranty")), it("negativeStock", "/inventory/negative-stock"),
          when(consignmentOn(company), it("consignment", "/inventory/consignment", true))]),
      ],
    } : null,

    may("purchase.view") && mod("purchases") ? {
      key: "purchases", label: t("purchases"), en: en("purchases"), icon: "purchases", match: ["/purchases", "/payables"],
      except: ["/purchases/discounts-received", "/purchases/supplier-performance", "/payables/other"],
      groups: [
        group(null, [it("purchasesOverview", "/purchases", true), it("purchaseInvoices", "/purchases/invoices", true), it("purchaseOrders", "/purchases/orders", true),
          it("goodsReceipts", "/purchases/receive", true), it("receivedNotInvoiced", "/purchases/received-not-invoiced"),
          it("supplierReturns", "/purchases/returns", true), it("debitNotes", "/purchases/debit-notes", true)]),
        group("landedCosts", [when(may("cost.view") && mod("landed_cost"), it("landedCosts", "/purchases/landed-costs")),
          when(may("cost.view") && mod("landed_cost"), it("landedCostClearing", "/purchases/landed-cost-clearing"))]),
        group("payables", [when(may("accounting.view"), it("payables", "/payables", true)), when(may("accounting.view"), it("supplierAdvances", "/payables/advances")),
          when(may("accounting.view") && hundiOn(company), it("hundiAgents", "/payables/hundi"))]),
      ],
    } : null,

    {
      key: "partners", label: t("partners"), en: en("partners"), icon: "partners", match: ["/partners"],
      groups: [group(null, [it("customers", "/partners?role=customer"), it("suppliers", "/partners?role=supplier"),
        // People with a loan, a deposit or a claim: private to whoever keeps the books.
        when(may("accounting.view") && mod("accounting"), it("nonTrade", "/partners?role=non-trade")), it("partnerCategories", "/partners/categories", true)])],
    },

    may("accounting.view") && mod("accounting") ? {
      key: "accounting", label: t("accounting"), en: en("accounting"), icon: "accounting", match: ["/finance", "/ledger", "/receivables/other", "/payables/other"], except: ["/finance/aging"],
      groups: [
        group("cashBank", [it("cashBook", "/finance/cash-detail", true), it("bankBook", "/finance/bank-detail", true),
          it("bankReconciliation", "/finance/bank-reconciliation", true), it("interbranchTransfer", "/finance/transfer", true)]),
        // Loans, deposits, bills someone paid for the shop (0290): not sales or purchases, so only here (owner, 2026-12-22).
        group("nonTrade", [it("otherReceivables", "/receivables/other"), it("otherPayables", "/payables/other")]),
        group("ledgers", [it("generalLedger", "/finance/general-ledger", true), it("trialBalance", "/ledger", true), it("journalVoucher", "/finance/journal", true), it("booksHealth", "/finance/health"),
          when(deliveries, it("shippedNotInvoiced", "/finance/shipped-not-invoiced"))]),
        group("financialReports", plan("financial_statements") ? [it("incomeStatement", "/finance/income-statement", true), it("balanceSheet", "/finance/balance-sheet", true),
          it("cashFlow", "/finance/cash-flow", true), when(mod("equity"), it("changesInEquity", "/equity/statement", true)), it("inventoryCogs", "/finance/inventory-cogs", true)] : []),
        group("yearEnd", [it("fxRevaluation", "/finance/fx-revaluation", true), it("yearEnd", "/finance/year-end", true), it("openingBalances", "/finance/opening", true)]),
      ],
    } : null,

    may("accounting.view") && mod("equity") ? { key: "equity", label: t("equity"), en: en("equity"), icon: "equity", href: "/equity/shareholders", matchPrefix: "/equity", match: [], groups: [] } : null,

    may("accounting.view") && mod("fixed_assets") ? {
      key: "fixedAssets", label: t("fixedAssets"), en: en("fixedAssets"), icon: "assets", match: ["/fixed-assets"],
      groups: [group(null, [it("faOverview", "/fixed-assets", true), it("assetRegister", "/fixed-assets/register"), it("depCalendar", "/fixed-assets/calendar"),
        it("faMoves", "/fixed-assets/moves"), it("faReconcile", "/fixed-assets/reconcile"), it("faReports", "/fixed-assets/reports"), it("faSettings", "/fixed-assets/settings"), it("faGuide", "/fixed-assets/guide")])],
    } : null,

    (linked || may("hr.employees.view") || may("hr.advances") || may("hr.salary.view") || may("hr.payroll.accounting") || may("hr.attendance.view")) && mod("hr")
      ? { key: "hr", label: t("hrPayroll"), en: en("hrPayroll"), icon: "hr", href: "/hr", matchPrefix: "/hr", match: [], groups: [] } : null,

    may("reports.view") && (mod("sales") || mod("inventory") || mod("purchases") || mod("accounting")) ? {
      key: "reports", label: t("reports"), en: en("reports"), icon: "reports",
      match: ["/reports", "/sales/reports", "/sales/discounts-given", "/purchases/discounts-received", "/purchases/supplier-performance", "/finance/aging"],
      groups: [
        group("dashboards", [when(may("accounting.view") && mod("management"), it("executiveDashboard", "/reports/executive"))]),
        group("salesReports", mod("sales") ? [it("salesMargin", "/reports/phone-sales"), when(plan("sales_report"), it("salesReportDetailed", "/sales/reports")),
          when(may("sales.view"), it("discountsGiven", "/sales/discounts-given")), when(plan("price_history"), it("priceHistory", "/reports/price-history"))] : []),
        group("purchasingReports", mod("purchases") && may("purchase.view") ? [it("discountsReceived", "/purchases/discounts-received"),
          when(plan("supplier_performance"), it("supplierPerformance", "/purchases/supplier-performance")), when(plan("supply_chain"), it("supplyChain", "/reports/supply-chain"))] : []),
        group("inventoryReports", mod("inventory") && plan("inventory_aging") ? [it("stockAging", "/reports/phone-stock"), when(unitPacksOn(company), it("stockExpiry", "/reports/expiry"))] : []),
        group("financeReports", may("accounting.view") && mod("accounting") ? [when(plan("ar_ap_aging"), it("arApAging", "/finance/aging")),
          when(plan("financial_ratios"), it("financialRatios", "/reports/financial-ratios"))] : []),
        group("auditReports", [when(may("users.manage"), it("auditTrail", "/reports/audit")), when(may("accounting.view"), it("voidsCorrections", "/reports/voids"))]),
        group("aiReports", [when(mod("ai_assistant"), it("questionLog", "/reports/assistant"))]),
      ],
    } : null,

    deliveries && may("sales.view") && mod("sales") ? {
      key: "delivery", label: t("delivery"), en: en("delivery"), icon: "delivery", match: ["/sales/deliver", "/receivables/drivers", "/receivables/couriers"],
      groups: [group(null, [it("pickingLists", "/sales/deliver/picking"), it("parcelsOut", "/sales/deliver/parcels"), it("deliveries", "/sales/deliver", true), it("driverCash", "/receivables/drivers"), it("codCouriers", "/receivables/couriers"), it("carriers", "/sales/deliver/carriers")])],
    } : null,

    // Trips & map (the Logistics add-on): an extension. Delivery works without it.
    may("settings.manage") && mod("logistics")
      ? { key: "logistics", label: t("logistics"), en: en("logistics"), icon: "map", href: "/logistics", matchPrefix: "/logistics", match: [], groups: [] } : null,

    may("crm.use") && mod("crm")
      ? { key: "crm", label: t("crm"), en: en("crm"), icon: "crm", href: "/crm", matchPrefix: "/crm", match: [], groups: [] } : null,

    may("settings.manage") || may("receipts.manage") ? {
      key: "settings", label: t("settings"), en: en("settings"), icon: "settings",
      match: ["/warehouses", "/salespersons", "/settings", "/items/categories", "/items/subcategories", "/items/brands", "/items/attributes", "/items/units", "/items/purchasing", "/items/import"],
      groups: [
        group("catalogue", may("items.manage") ? [it("categories", "/items/categories"), it("subCategories", "/items/subcategories"), it("brands", "/items/brands"),
          it("variants", "/items/attributes"), it("units", "/items/units"), it("importItems", "/items/import")] : []),
        group("posSettings", [it("receiptTemplates", "/settings/receipt-templates")]),
        group("company", may("settings.manage") ? [it("branchesWarehouses", "/warehouses"), it("salespersons", "/salespersons")] : []),
        group("purchasing", may("settings.manage") ? [when(mod("landed_cost"), it("landedCostTypes", "/settings/landed-cost-types")),
          when(mod("landed_cost"), it("landedCostTemplates", "/settings/landed-cost-templates")), it("supplierDiscounts", "/settings/supplier-discounts")] : []),
        group("accounting", may("settings.manage") ? [it("chartOfAccounts", "/settings/accounts"), it("taxCodes", "/settings/tax-codes"),
          it("currencies", "/settings/currencies"), it("paymentMethods", "/settings/payment-methods")] : []),
        group("account", [when(may("settings.manage"), it("package", "/settings/plan")), when(may("users.manage"), it("users", "/settings/users"))]),
      ],
    } : null,

    !company?.seat || company.seat === "package"
      ? { key: "documents", label: t("allDocuments"), en: en("allDocuments"), icon: "documents", href: "/documents", match: [], groups: [] } : null,
  ];

  const sections = raw.filter((s): s is NavSection => Boolean(s))
    .map((s) => ({ ...s, groups: s.groups.filter((g) => g.items.length > 0) }))
    .filter((s) => (s.href ? opens(s.href) : s.groups.length > 0));

  // Making something: in Ctrl K (and on the section homes), never in the sidebar.
  const A = (label: string, enLabel: string, href: string, section: string): NavAction => ({ label, en: enLabel, href, section });
  const k = (key: string) => [t(key), en(key)] as const;
  const actions = [
    A(...k("counterSale"), "/pos", "sales"),
    A("New sales invoice", "New sales invoice", "/sales/new", "sales"),
    A("New sales order", "New sales order", "/sales/orders/new", "sales"),
    A(...k("takeInRepair"), "/repairs/new", "repairs"),
    A(...k("receivePayment"), "/receivables/receive", "sales"),
    A("New customer return", "New customer return", "/sales/returns/new", "sales"),
    ...(serials ? [A(...k("tradeIn"), "/sales/trade-in/new", "sales")] : []),
    A("New purchase invoice", "New purchase invoice", "/purchases/new", "purchases"),
    A("New purchase order", "New purchase order", "/purchases/orders/new", "purchases"),
    A("Receive goods", "Receive goods", "/purchases/receive/new", "purchases"),
    A(...k("paySupplier"), "/payables/pay", "purchases"),
    A("Return to supplier", "Return to supplier", "/purchases/returns/new", "purchases"),
    ...(serials ? [A(...k("buySecondhand"), "/purchases/secondhand/new", "purchases")] : []),
    A("New landed cost", "New landed cost", "/purchases/landed-costs/new", "purchases"),
    A(...k("cashReceipt"), "/finance/cash-receipt", "accounting"),
    A(...k("cashPayment"), "/finance/cash-payment", "accounting"),
    A(...k("bankReceipt"), "/finance/bank-receipt", "accounting"),
    A(...k("bankPayment"), "/finance/bank-payment", "accounting"),
    A("New product", "New product", "/items/new", "products"),
    A("New customer or supplier", "New customer or supplier", "/partners/new", "partners"),
    A("New stock count", "New stock count", "/inventory/counts", "inventory"),
    A("New stock adjustment", "New stock adjustment", "/inventory/adjustments", "inventory"),
    A("Give goods free", "Give goods free", "/inventory/give-free", "inventory"),
  ].filter((a) => opens(a.href)
    // An action belongs to a section the person has; the door checks the rest.
    && (a.section === "partners" || sections.some((s) => s.key === a.section || (a.section === "sales" && s.key === "counterSale"))));
  return { sections, actions };
}
