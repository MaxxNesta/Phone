// The asset register import's review and save, shared by the Import button (lib/fa-actions.ts
// importAssets, which adds the permission checks) and load scripts, so both save exactly alike.
import { sql } from "./db";
import { todayLocal } from "@/lib/format";
import { syncUnits } from "./fa-units-db";
import { reviewRows, type DraftRow, type ReviewedRow } from "./fa-import";
import type { Convention } from "./fa-engine";

export type AssetImportInput = { drafts: DraftRow[]; subMap: Record<string, string>; branchId: string | null; year: number };

/**
 * The review the page showed, run again against the database. Only rows that
 * are included and need nothing more are taken; the rest come back as skipped.
 */
export async function reviewAssetImport(co: string, input: AssetImportInput) {
  const [cats, branches, existing, [setting]] = await Promise.all([
    sql`select c.id, c.name, (select h.name from account a join account h on h.id = a.parent_id where a.id = c.asset_account_id) as "group"
           from fa_category c where c.company_id = ${co} and c.is_active`,
    sql`select id, name from location where company_id = ${co} and parent_id is null and is_active`,
    sql`select code, name, acquisition_cost::float as cost, to_char(acquisition_date, 'YYYY-MM-DD') as acquired from fixed_asset where company_id = ${co}`,
    sql`select start_convention from fa_setting where company_id = ${co}`,
  ]);
  const drafts = (input.drafts ?? []).slice(0, 2000);
  const rows = reviewRows(drafts, { categories: cats as never, branches: branches as never, existing: existing as never, subMap: input.subMap ?? {},
    branchId: input.branchId, convention: (setting?.start_convention ?? "SAME_MONTH") as Convention, year: input.year, nbvMonth: null });
  const skipped = rows.filter((r) => !r.include || r.status === "attention")
    .map((r) => ({ line: r.line, name: r.name, reason: !r.include ? "Left out" : r.issues.filter((i) => i.level === "attention").map((i) => i.text).join(" ") }));
  const take = rows.filter((r) => r.include && r.status !== "attention");
  return { rows, take, skipped };
}

/**
 * The reviewed rows saved as active assets, codes FA-0001 on. Each schedule
 * comes from the engine; no purchase, payment or depreciation journal is posted.
 * createdBy is the person who imported, or null for a script.
 */
export async function saveAssetImport(co: string, createdBy: string | null, take: ReviewedRow[]) {
  const today = todayLocal();
  const imported: { line: number; code: string; id: string; name: string }[] = [];
  if (take.length) await sql.begin(async (tx) => {
    // The next codes, read once under the transaction; then every asset and every event in one statement each.
    const [mx] = await tx`select coalesce(max(substring(code from '^FA-(\\d+)$')::int), 0) as n from fixed_asset where company_id = ${co}`;
    const first = Number(mx.n);
    const assets = take.map((r, i) => ({
      company_id: co, code: `FA-${String(first + i + 1).padStart(4, "0")}`, name: r.name.slice(0, 200), category_id: r.category!.id,
      branch_id: r.branchId, notes: r.notes || null, acquisition_date: r.acquired, in_service_date: r.inService ?? r.acquired,
      acquisition_cost: r.cost!.toFixed(4), residual_value: r.residual.toFixed(4), useful_life_months: r.life, status: "ACTIVE",
      created_by: createdBy, quantity: (r.qty ?? 1).toFixed(4), depreciation_start: r.start ? r.start + "-01" : null,
      opening_accumulated: r.opening ? r.opening.toFixed(4) : null,
      opening_through: r.opening && r.openingThrough ? r.openingThrough + "-01" : null,
      source_ref: `Import ${today} · row ${r.no || r.line}`,
    }));
    const made = await tx`insert into fixed_asset ${tx(assets)} returning id, code`;
    const idOf = new Map((made as any[]).map((m) => [m.code as string, m.id as string]));
    const events = take.flatMap((r, i) => {
      const id = idOf.get(assets[i].code)!;
      return [
        { company_id: co, asset_id: id, event_type: "CREATED", event_date: r.acquired, to_branch_id: r.branchId, created_by: createdBy,
          detail: tx.json({ cost: r.cost, life: r.life, imported: true, row: r.no || r.line }) },
        { company_id: co, asset_id: id, event_type: "ACTIVATED", event_date: assets[i].in_service_date, to_branch_id: null, created_by: createdBy,
          detail: tx.json({ imported: true }) },
      ];
    });
    await tx`insert into fa_event ${tx(events)}`;
    await syncUnits(tx, co, [...idOf.values()]);
    take.forEach((r, i) => imported.push({ line: r.line, code: assets[i].code, id: idOf.get(assets[i].code)!, name: r.name }));
  });
  return imported;
}
