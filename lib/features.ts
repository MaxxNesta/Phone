/**
 * What a company has switched on (0200: company.features). Set per company by
 * the provider — scripts/set-package.mjs now, the console later — never a
 * constant here and never by the shop itself: they are extras it pays for
 * (owner, 2026-12-31), so no screen or action sets one. One codebase serves
 * phone shops, counter shops and distributors alike.
 *
 *   serialTracking    IMEI and serial numbers. Absent means on: every shop so
 *                     far sells phones. Off hides the IMEI menus, the product
 *                     tracking choice and the phone tiles; products are then
 *                     counted, not named.
 *   ordersDeliveries  Sales orders, deliveries and deliver-later. Absent means
 *                     the old rule: on for a wholesale company, off at retail.
 *                     Off: every invoice hands the goods over itself. Both post
 *                     correctly (0178; scripts/check-delivery-entries.mjs).
 */
export type CompanyFeatures = { serial_tracking?: boolean; orders_deliveries?: boolean; unit_packs?: boolean; hr_only?: boolean; crm_only?: boolean; consignment?: boolean; hundi?: boolean; wht?: boolean; repairs?: boolean; repairs_at?: Record<string, string | null> };
type HasFeatures = { retail_mode?: boolean | null; features?: CompanyFeatures | null } | null | undefined;

export function serialTrackingOn(company: HasFeatures) {
  return company?.features?.serial_tracking ?? true;
}

/* Spare parts (0213) are no longer a switch (2026-11-24): part numbers are on
   for every company; a phone shop simply leaves them empty. */

/**
 * Packs and unit conversion (2026-11-24). Absent: on for a wholesale company,
 * off at retail. Off, every product has its one unit: v_item_pack (0307)
 * answers with no packs, and those set before come back when it is on again.
 */
export function unitPacksOn(company: HasFeatures) {
  return company?.features?.unit_packs ?? !company?.retail_mode;
}

/**
 * HR sold on its own (2026-12-01): the company has the HR area only, so there
 * is no ERP to go back to. Set per company like the other switches.
 */
export function hrOnly(company: HasFeatures) {
  return company?.features?.hr_only === true;
}

/**
 * Customer follow-up sold on its own (2026-12-07, owner): the shop keeps its
 * sales elsewhere and pastes its invoices and payments in. No products, stock,
 * till or purchases: only the follow-up space, customers and the documents the
 * pastes made. Set per company by the provider, like hr_only.
 */
export function crmOnly(company: HasFeatures) {
  return company?.features?.crm_only === true;
}
/** What a CRM-only shop may open; anything else goes to /crm. */
const CRM_ONLY_OPEN = ["/crm", "/partners", "/documents", "/settings/users", "/reports/audit", "/login", "/setup", "/api"];

/**
 * Consignment (2026-12-08): goods suppliers leave with the shop, paid for as
 * they sell. Absent means the old rule: on for a wholesale company, off at
 * retail; a retail shop that takes consigned accessories switches it on.
 */
export function consignmentOn(company: HasFeatures) {
  return company?.features?.consignment ?? !company?.retail_mode;
}

/**
 * Hundi agents (0282) are hidden unless a shop is switched on (2026-12-21,
 * owner): Other receivables and payables cover most people a shop owes or
 * lends to. Off hides the menu, the pages, the partner role, "Paid by: Hundi
 * agent" and the opening step; the ledger rules stay, so a shop switched on
 * later finds its accounts as they were.
 */
export function hundiOn(company: HasFeatures) {
  return company?.features?.hundi === true;
}

/**
 * Withholding tax a customer keeps back (0292). Off by default (owner,
 * 2026-12-22): most shops are never paid with tax withheld, so Receive
 * payment shows no such box until the provider turns it on for the shop.
 */
export function whtOn(company: HasFeatures) {
  return company?.features?.wht === true;
}

/** Repairs (0304): phones taken in, repaired and handed back. Off until the provider turns it on for a shop with a service counter. */
export function repairsOn(company: HasFeatures) {
  return company?.features?.repairs === true;
}
/**
 * Whether this branch takes phones in (0305). `repairs_at` names the branches that do, each with the
 * warehouse its parts come from (null: only its own shelf). None named: every branch. No branch asked
 * about: a person who works across all of them.
 */
export function repairsHere(company: HasFeatures, branchId: string | null | undefined) {
  const at = company?.features?.repairs_at;
  return repairsOn(company) && (!branchId || !at || !Object.keys(at).length || branchId in at);
}

export function ordersAndDeliveriesOn(company: HasFeatures) {
  return company?.features?.orders_deliveries ?? !company?.retail_mode;
}

/** What this shop does not have on, in words, so the assistant gives no steps for it. */
export const switchedOff = (company: HasFeatures) => ([
  [ordersAndDeliveriesOn, "sales orders, deliveries, drivers, couriers, picking lists and cash on delivery (every sale hands the goods over at once)"],
  [unitPacksOn, "packs, cartons and Open & pack"], [serialTrackingOn, "IMEI and serial tracking, trade-in and buying secondhand"],
  [consignmentOn, "consignment"], [repairsOn, "repairs"], [hundiOn, "hundi agents"], [whtOn, "withholding tax (WHT)"],
] as const).filter(([on]) => !on(company)).map(([, words]) => words);

/**
 * Sign-in, as a developer switch (2026-11-10). Off while the owner tests:
 * everyone acts as the owner, an administrator. Turn it on when the owner
 * says "ready" — change the constant and redeploy.
 *
 * Once on, it fails closed: a missing or mistyped environment variable can no
 * longer switch sign-in off in production. Only a run outside production
 * (local, test suites) may switch it off, and only on purpose, with
 * AUTH_DISABLED=true. AUTH_REQUIRED=true still turns it on while this is off,
 * for testing the signed-in app (scripts/check-http-roles.mjs).
 *
 * Before turning it on: the owner sets their own password in Settings → Users
 * while sign-in is still off, so the first sign-in is theirs.
 *
 * STATUS (2026-11-10): sign-in is TESTED and works; it is OFF ON PURPOSE so
 * the owner can test without accounts. Not forgotten, not broken.
 *   tested   scripts/check-http-roles.mjs, 53 checks against a production
 *            build with sign-in on: every role, branch and cost restriction,
 *            refused document URLs and exports; scripts/test-sign-in-rule.mjs
 *            (fails closed in every combination); scripts/test-price-guard.mjs.
 *   turn on  when the owner says "ready": set this to true and redeploy.
 */
// ON since 2026-11-14 (owner's go-ahead). Test accounts with known passwords
// for DEV: scripts/test-accounts.mjs (re-run it to reset them).
export const SIGN_IN_REQUIRED = true;

/**
 * Pages that exist only where a shop's switch is on (2026-12-05, owner: "make
 * sure it is enforced, not just hidden"). The menu has always hidden them;
 * this is the door (middleware.ts) that refuses them too, so a link, a
 * bookmark or a typed address cannot reach a page the shop has switched off.
 * Returns where to send the person instead, or null when the page is on.
 */
const SWITCHED: { prefix: string; on: (c: HasFeatures) => boolean; home: string }[] = [
  { prefix: "/sales/orders", on: ordersAndDeliveriesOn, home: "/sales" },
  { prefix: "/sales/deliver", on: ordersAndDeliveriesOn, home: "/sales" },
  { prefix: "/receivables/drivers", on: ordersAndDeliveriesOn, home: "/receivables" },
  { prefix: "/receivables/couriers", on: ordersAndDeliveriesOn, home: "/receivables" },
  { prefix: "/finance/shipped-not-invoiced", on: ordersAndDeliveriesOn, home: "/" },
  { prefix: "/sales/consignment", on: consignmentOn, home: "/sales" },
  { prefix: "/inventory/consignment", on: consignmentOn, home: "/inventory" },
  { prefix: "/payables/hundi", on: hundiOn, home: "/payables" },
  { prefix: "/inventory/open-pack", on: unitPacksOn, home: "/inventory" },
  { prefix: "/repairs", on: repairsOn, home: "/sales" },
  { prefix: "/sales/service", on: repairsOn, home: "/sales" },
];
export function switchRefusal(path: string, company: HasFeatures): string | null {
  if (crmOnly(company) && !CRM_ONLY_OPEN.some((p) => path === p || path.startsWith(p + "/"))) return "/crm";
  const gate = SWITCHED.find((s) => path === s.prefix || path.startsWith(s.prefix + "/"));
  return gate && !gate.on(company) ? gate.home : null;
}
