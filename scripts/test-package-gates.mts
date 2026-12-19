// The package door (lib/plans.ts pathRefusal, used by middleware.ts): which
// addresses each package and add-on opens. No database.
//   npx tsx scripts/test-package-gates.mts
import { pathRefusal, hasModule } from "../lib/plans.ts";

let failed = 0;
const check = (name: string, got: string | null, want: string | null) => {
  const pass = got === want;
  if (!pass) failed++;
  console.log(`  ${pass ? "PASS" : "FAIL"}  ${name}${pass ? "" : `  (got ${got}, want ${want})`}`);
};
const essential = { plan: "STARTER" as const, modules: ["sales", "purchases", "inventory", "accounting"] };
const standard = { plan: "BUSINESS" as const, modules: ["sales", "purchases", "inventory", "accounting"] };
const advanced = { plan: "ENTERPRISE" as const, modules: ["sales", "purchases", "inventory", "accounting", "hr", "fixed_assets", "landed_cost", "management", "ai_assistant"] };

console.log("Essential:");
check("income statement refused", pathRefusal("/finance/income-statement", essential, null), "package:financial_statements");
check("its export refused too", pathRefusal("/finance/income-statement/export", essential, null), "package:financial_statements");
check("AR/AP aging refused", pathRefusal("/finance/aging", essential, null), "package:ar_ap_aging");
check("inventory aging refused", pathRefusal("/reports/phone-stock", essential, null), "package:inventory_aging");
check("detailed sales report refused", pathRefusal("/sales/reports", essential, null), "package:sales_report");
check("equity refused as a package feature", pathRefusal("/equity/shareholders", essential, null), "package:equity");
check("fixed assets refused as a package feature, not an add-on", pathRefusal("/fixed-assets", essential, null), "package:fixed_assets");
check("an Essential shop cannot buy its way in: still the package", pathRefusal("/fixed-assets/register", { ...essential, modules: [...essential.modules, "fixed_assets"] }, null), "package:fixed_assets");
check("receivables open", pathRefusal("/receivables", essential, null), null);
check("sales history open (not /sales/reports)", pathRefusal("/sales", essential, null), null);
check("a look-alike path is not caught", pathRefusal("/finance/aging-notes", essential, null), null);
console.log("Standard:");
check("income statement open", pathRefusal("/finance/income-statement", standard, null), null);
check("equity open", pathRefusal("/equity", standard, null), null);
check("fixed assets open with no add-on bought (2026-12-09)", pathRefusal("/fixed-assets", standard, null), null);
check("fixed asset register open", pathRefusal("/fixed-assets/register", standard, null), null);
check("price history refused", pathRefusal("/reports/price-history", standard, null), "package:price_history");
check("HR refused without the add-on", pathRefusal("/hr/payroll", standard, null), "addon:hr");
check("assistant API refused without the add-on", pathRefusal("/api/assistant", standard, null), "addon:ai_assistant");
console.log("Advanced with add-ons:");
check("price history open", pathRefusal("/reports/price-history", advanced, null), null);
check("HR open", pathRefusal("/hr", advanced, null), null);
check("fixed assets open on Advanced without the old add-on", pathRefusal("/fixed-assets", { ...advanced, modules: advanced.modules.filter((m) => m !== "fixed_assets") }, null), null);
check("an Essential seat in an Advanced shop: statements refused", pathRefusal("/finance/balance-sheet", advanced, "STARTER"), "package:financial_statements");
check("an Essential seat keeps the shop's add-ons", pathRefusal("/hr", advanced, "STARTER"), null);

// A shop can switch off a module its package includes (features.<module> = false).
check("Advanced has Logistics by default", hasModule({ plan: "ENTERPRISE", modules: [] }, "logistics"), true);
check("a shop can switch Logistics off", hasModule({ plan: "ENTERPRISE", modules: [], features: { logistics: false } }, "logistics"), false);
check("switching Logistics off leaves Equity", hasModule({ plan: "ENTERPRISE", modules: [], features: { logistics: false } }, "equity"), true);
check("switched off, Fixed Assets pages are refused", pathRefusal("/fixed-assets", { plan: "ENTERPRISE", modules: [], features: { fixed_assets: false } }, null), "package:fixed_assets");

// Add-ons bought for some branches only: a reader at another branch has none, the package's own modules stay.
check("a branch without the add-ons has no AI assistant", hasModule({ plan: "ENTERPRISE", modules: ["ai_assistant"], addons_off: true }, "ai_assistant"), false);
check("a branch without the add-ons keeps Equity", hasModule({ plan: "ENTERPRISE", modules: ["ai_assistant"], addons_off: true }, "equity"), true);
check("a branch without the add-ons keeps Sales", hasModule({ plan: "ENTERPRISE", modules: ["ai_assistant"], addons_off: true }, "sales"), true);
check("the branch with the add-ons has AI", hasModule({ plan: "ENTERPRISE", modules: ["ai_assistant"], addons_off: false }, "ai_assistant"), true);

console.log(failed ? `\n${failed} FAILED` : "\nAll passed.");
process.exit(failed ? 1 : 0);
