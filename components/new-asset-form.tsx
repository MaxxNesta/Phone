import { sql } from "@/lib/db";
import { faCategories, faBranches, nextAssetCode } from "@/lib/fixed-assets";
import { seenBranches } from "@/lib/branch-scope";
import { saveAsset } from "@/lib/fa-actions";
import { unregisteredPurchases } from "@/lib/fa-reconcile";
import { AssetForm } from "@/components/asset-form";

/**
 * A blank asset form with its categories, branches and next code: Add asset, and the empty Asset Register.
 * With fromLine (Bought, not registered yet) it starts from that purchase: its subcategory, date,
 * cost left to register, quantity and a note, and saving links the purchase line.
 */
export async function NewAssetForm({ co, heading = true, fromLine }: { co: string; heading?: boolean; fromLine?: string }) {
  const [categories, branches, code, [setting], [company], [line]] = await Promise.all([
    faCategories(co), faBranches(co).then(seenBranches), nextAssetCode(co),
    sql`select start_convention from fa_setting where company_id = ${co}`,
    sql`select name from company where id = ${co}`,
    fromLine && /^[0-9a-f-]{36}$/i.test(fromLine) ? unregisteredPurchases(co, { lineId: fromLine }) : Promise.resolve([]),
  ]);
  const active = categories.filter((c) => c.is_active);
  // From a purchase, only the subcategories on its asset account fit.
  const fits = line ? active.filter((c) => c.asset_account.startsWith(`${line.accountCode} ·`)) : active;
  const remaining = line ? String(Number(line.remaining)) : "";
  const branchId = line?.branchId && branches.some((b) => b.id === line.branchId) ? line.branchId
    : branches.length === 1 ? branches[0].id : "";
  return (
    <AssetForm action={saveAsset} companyName={company.name} pinned={false} companyConvention={setting?.start_convention ?? "SAME_MONTH"} heading={heading}
      categories={(fits.length ? fits : active).map((c) => ({ ...c, accounts: `${c.asset_account} · ${c.accum_account} · ${c.expense_account}` }))}
      branches={branches}
      fromPurchase={line ? { lineId: line.lineId, docNo: line.docNo, docId: line.docId, date: line.date, partner: line.partner,
        what: line.what, qty: line.qty, account: `${line.accountCode} ${line.accountName}`, remaining } : null}
      value={{ code, name: "", category_id: fits.length === 1 && line ? fits[0].id : "", branch_id: branchId, site: "", serial_no: "",
               notes: line ? [line.what && `${line.what}${line.qty && line.qty > 1 ? ` × ${line.qty}` : ""}`, [line.docNo, line.partner].filter(Boolean).join(", ")].filter(Boolean).join(" — ") : "",
               acquisition_date: line?.date ?? "", in_service_date: line?.date ?? "", acquisition_cost: remaining, residual_value: "0",
               useful_life_months: "", start_convention: "", posting_branch_id: "", status: "DRAFT",
               quantity: line?.qty && line.qty >= 1 && Number.isInteger(line.qty) ? String(line.qty) : "1",
               depreciation_start: "", opening_accumulated: "", opening_through: "" }} />
  );
}
