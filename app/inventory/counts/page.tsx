import Link from "next/link";
import { sql } from "@/lib/db";
import { requirePermission, can } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { listCounts } from "@/lib/stock-count";
import { StartCount } from "@/components/stock-count";
import { BranchScope } from "@/components/branch-scope";

export const metadata = { title: "Stock counts" };

/**
 * Stock counts (0261): start one, carry on with an open one, or open a sent
 * one to settle its difference. A count posts nothing; the documents that
 * settle it do (app/inventory/counts/[id]).
 */
const STATUS: Record<string, [string, string]> = { OPEN: ["Counting", "bl"], SENT: ["To settle", "warn"], CLOSED: ["Closed", "ok"] };
const when = (d: string | Date) => new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const short = (v: number) => (Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : Math.abs(v) >= 1e3 ? `${Math.round(v / 1e3)}K` : String(Math.round(v)));

export default async function StockCounts() {
  const user = await requirePermission("inventory.count");
  const locs = await seenLocations();
  const seeCost = can(user, "cost.view");
  const [locations, groups, counts] = await Promise.all([
    sql`select id, name from location where company_id = ${user.companyId} and is_stock_location and is_active
          and (${locs}::uuid[] is null or id = any(${locs}::uuid[])) order by is_quarantine, code` as unknown as Promise<{ id: string; name: string }[]>,
    sql`select id, name from item_group where company_id = ${user.companyId} and parent_id is null and is_active
          and exists (select 1 from item i where i.company_id = ${user.companyId} and i.is_active
                       and i.item_group_id in (select g.id from item_group g where g.id = item_group.id or g.parent_id = item_group.id))
        order by name` as unknown as Promise<{ id: string; name: string }[]>,
    listCounts(user.companyId, locs) as unknown as Promise<any[]>,
  ]);
  const open = counts.filter((c) => c.status === "OPEN");

  return (
    <div className="stc stc-page wide">
      <header className="stc-head">
        <div><h1>Stock counts</h1>
          <p>Scan every box on the shelf; see what is missing and what should not be there. A manager settles the difference.</p></div>
        <BranchScope />
      </header>
      <div className="stc-two">
        <div className="stc-col">
          {open.length > 0 && (
            <section className="stc-card">
              <div className="stc-card-h"><b>Counting now</b><small>Join from any phone; every scan says who</small></div>
              {open.map((c) => (
                <Link key={c.id} href={`/inventory/counts/${c.id}`} className="stc-row link">
                  <span><b>{c.count_no} · {c.scope}</b><small>{c.location_name} · started {when(c.started_at)} by {c.started_by ?? "—"} · {c.scans} scans{c.people > 1 ? ` · ${c.people} people` : ""}</small></span>
                  <em className="stc-pill bl">Continue</em>
                </Link>))}
            </section>)}
          {locations.length ? <StartCount locations={locations} groups={groups} canManage={can(user, "inventory.manage")} />
            : <section className="stc-card"><p className="stc-empty">No warehouse in your branch to count.</p></section>}
        </div>
        <section className="stc-card stc-col">
          <div className="stc-card-h"><b>All counts</b><small>{counts.length} so far</small></div>
          {counts.length === 0 && <p className="stc-empty">No counts yet. Start one, scan, and the difference shows here.</p>}
          {counts.map((c) => {
            const [label, tone] = STATUS[c.status];
            return (
              <Link key={c.id} href={`/inventory/counts/${c.id}`} className="stc-row link">
                <span><b>{c.count_no} · {c.scope}</b>
                  <small>{c.location_name} · {when(c.started_at)} · {c.started_by ?? "—"}{c.blind ? " · blind" : ""}
                    {c.status !== "OPEN" && ` · ${c.differences ? `${c.differences} difference${c.differences === 1 ? "" : "s"}` : "no differences"}`}
                    {seeCost && c.status !== "OPEN" && c.value ? ` · ${c.value < 0 ? "−" : "+"}${short(Math.abs(c.value))} MMK` : ""}</small></span>
                <em className={`stc-pill ${tone}`}>{label}{c.status === "SENT" && c.to_settle ? ` · ${c.to_settle}` : ""}</em>
              </Link>);
          })}
        </section>
      </div>
    </div>
  );
}
