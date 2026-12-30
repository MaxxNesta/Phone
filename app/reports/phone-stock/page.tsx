import Link from "next/link";
import { branchOfLocations } from "@/lib/branch-sql";
import { Settings, Smartphone, AlertTriangle, TrendingUp } from "lucide-react";
import { BranchScope } from "@/components/branch-scope";
import { seenLocations } from "@/lib/branch-scope";
import { requirePermission, can } from "@/lib/auth";
import { sql } from "@/lib/db";
import { agingReport, bucketRanges } from "@/lib/aging";
import { money } from "@/lib/format";
import { StockAgingBoard } from "@/components/stock-aging-board";
import { UnitScope } from "@/components/unit-stock";
import { packsOfItems, packUnits } from "@/lib/item-packs";
import { unitPacksOn } from "@/lib/features";
import { getCompany } from "@/lib/queries";

export const metadata = { title: "Inventory Aging" };

const n0 = (v: number) => Math.round(v).toLocaleString("en-US");

/**
 * How long the stock on hand has waited, and, separately, how fast it sells.
 *
 * Age is when each unit was received, sorted into the shop's own four groups
 * (Settings). Pace is days of stock at the 90-day selling rate. They are two
 * answers: a phone received last week that has not sold is fresh and slow.
 */
export default async function InventoryAging({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requirePermission("reports.view");
  const seeCost = can(user, "cost.view");
  const co = user.companyId;
  const locs = await seenLocations();

  const [report, groups, branches] = await Promise.all([
    agingReport(co, locs, { groupId: sp.category || undefined, branchId: sp.branch || undefined }),
    sql`select id, name from item_group where company_id = ${co} and parent_id is null order by name`,
    sql`select distinct br.branch_id as id, br.branch_name as name
          from location l join ${branchOfLocations(co)} br on br.id = l.id
         where l.company_id = ${co} and l.is_stock_location and l.is_active
           ${locs ? sql`and l.id = any(${locs})` : sql``} order by 2`,
  ]);
  const { rows, rules, pace } = report;
  const labels = rules.labels;
  const ranges = bucketRanges(rules.thresholds);

  const oldUnits = rows.reduce((s, r) => s + r.units4[3], 0);
  const oldValue = rows.reduce((s, r) => s + r.value4[3], 0);
  const multiBranch = branches.length > 1;
  const inPacks = unitPacksOn(await getCompany());
  const packs = inPacks ? await packsOfItems([...new Set(rows.map((r) => r.id))]) : null;
  const units = packs ? packUnits(packs) : [];
  const each = (id: string) => packs?.get(id)?.base ?? "units";

  // Three plain sentences the table would take a minute to say.
  const slowest = [...rows].filter((r) => r.units > 0).sort((a, b) => b.avgAge - a.avgAge)[0];
  const healthy = [...rows].filter((r) => r.pace === "FAST").sort((a, b) => b.sold30 - a.sold30)[0];
  const insights = [
    slowest && slowest.avgAge > rules.thresholds[1] && {
      icon: <Smartphone size={18} aria-hidden="true" />,
      text: <><strong>{n0(slowest.units)} {each(slowest.id)} of {slowest.model}</strong>{slowest.variant ? ` (${slowest.variant})` : ""} have been held for an average of <strong>{slowest.avgAge} days</strong>, with {n0(slowest.sold30)} sold in the past 30 days.</>,
      href: `/items/${slowest.id}`,
    },
    healthy && {
      icon: <TrendingUp size={18} aria-hidden="true" />,
      text: <><strong>{healthy.model}</strong> shows healthy turnover: average age <strong>{healthy.avgAge} days</strong>, {n0(healthy.sold30)} sold in the last 30 days.</>,
      href: `/items/${healthy.id}`,
    },
    oldUnits > 0 && {
      icon: <AlertTriangle size={18} aria-hidden="true" />,
      text: <><strong>{inPacks ? `${new Set(rows.filter((r) => r.units4[3] > 0).map((r) => r.id)).size} products` : `${n0(oldUnits)} units`}{seeCost ? ` (${money(oldValue)} MMK)` : ""}</strong> {inPacks ? "hold stock that is" : "are"} {labels[3].toLowerCase()}, over {rules.thresholds[2]} days. Consider a promotion or a price change.</>,
      href: `/reports/phone-stock`,
    },
  ].filter(Boolean) as { icon: React.ReactNode; text: React.ReactNode; href: string }[];

  // Cost goes to the browser only for those who may see it.
  const boardRows = rows.map((r) => ({
    key: r.key, id: r.id, code: r.code, model: r.model, variant: r.variant, brand: r.brand, category: r.category,
    branch: r.branch, units: r.units, value: seeCost ? r.value : 0, units4: r.units4, value4: seeCost ? r.value4 : [0, 0, 0, 0],
    avgAge: r.avgAge, oldest: r.oldest, sold30: r.sold30, sold90: r.sold90, pace: r.pace, cover: r.cover,
    thresholds: r.thresholds, ...(packs?.get(r.id) ?? {}), lots: r.lots.map((l) => ({ ...l, value: seeCost ? l.value : 0 })),
  }));
  return (
    <>
      <div className="page-head hero">
        <h1>Inventory Aging</h1>
        <BranchScope />
        <p className="page-sub">How long your current stock has been held, and how quickly it sells.</p>
        {can(user, "inventory.manage") && (
          <div className="head-actions">
            <Link className="btn ghost" href="/reports/phone-stock/settings"><Settings size={15} aria-hidden="true" /> Settings</Link>
          </div>
        )}
      </div>

      <UnitScope units={units} start={units[0]}><StockAgingBoard inPacks={inPacks} rows={boardRows} labels={labels} ranges={ranges} seeCost={seeCost} pace={pace} multiBranch={multiBranch}
        categories={(groups as any[]).map((g) => ({ id: String(g.id), name: String(g.name) }))}
        branches={(branches as any[]).map((b) => ({ id: String(b.id), name: String(b.name) }))}
        category={sp.category ?? ""} branch={sp.branch ?? ""} /></UnitScope>

      {insights.length > 0 && (
        <section className="card ag-insights">
          <h2>Key insights</h2>
          <div>
            {insights.map((i, k) => (
              <Link key={k} href={i.href} className="ag-insight">
                <span className="ag-insight-ico">{i.icon}</span><span>{i.text}</span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
