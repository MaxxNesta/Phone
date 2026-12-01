import Link from "next/link";
import { Gift, Gavel, Hourglass } from "lucide-react";
import { HelpHint } from "@/components/help-hint";
import { requirePermission, can } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { sql } from "@/lib/db";
import { todayLocal } from "@/lib/format";
import { bonusFines } from "@/lib/hr-org";
import { saveBonusFine, deleteBonusFine } from "@/lib/hr-org-actions";
import { kyat } from "@/lib/hr-calc";
import { BonusFineForm } from "@/components/hr-org-forms";
import { DeleteButton } from "@/components/confirm-delete";
import { DataTable, type DataRow } from "@/components/data-table";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { KpiCard } from "@/components/kpi-card";

export const metadata = { title: "Bonuses & fines" };

/**
 * Bonuses and fines given to one person on a day (2026-12-01). Payroll
 * prepared for that day puts each on the payslip as its own line; until a
 * posted payroll has paid one, it can be changed or removed here.
 */
export default async function BonusesFines({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  const user = await requirePermission("hr.salary.view");
  const co = user.companyId, seen = await seenLocations();
  const edit = can(user, "hr.salary.edit");
  const { edit: editId } = await searchParams;
  const [rows, employees] = await Promise.all([
    bonusFines(co, seen),
    edit ? sql`select id, code, full_name as name from employee where company_id = ${co} and status = 'ACTIVE'
                ${seen ? sql`and branch_id = any(${seen}::uuid[])` : sql``} order by code` : Promise.resolve([]),
  ]);
  const editing = editId ? rows.find((r) => r.id === editId && !r.run_posted) : undefined;
  const today = todayLocal(), month = today.slice(0, 7);
  const thisMonth = rows.filter((r) => r.day.startsWith(month));
  const sum = (list: typeof rows, k: "BONUS" | "FINE") => list.filter((r) => r.kind === k).reduce((t, r) => t + Number(r.amount), 0);
  const waiting = rows.filter((r) => !r.run_posted);

  const data: DataRow[] = rows.map((r) => {
    const state = r.run_posted ? "PAID" : r.run_id ? "DRAFT" : "WAITING";
    return {
      key: r.id,
      searchText: [r.employee_code, r.employee_name, r.reason, r.run_no].filter(Boolean).join(" ").toLowerCase(),
      facet: { kind: r.kind, state },
      sort: { day: r.day, employee: r.employee_name, amount: Number(r.amount), kind: r.kind },
      csv: { day: r.day, employee: `${r.employee_code} ${r.employee_name}`, kind: r.kind === "BONUS" ? "Bonus" : "Fine", amount: r.amount,
             reason: r.reason, payroll: r.run_no ?? "", by: r.created_by_name ?? "" },
      node: (
        <tr key={r.id}>
          <td className="nowrap">{r.day}</td>
          <td className="wrap"><Link href={`/hr/employees/${r.employee_id}`} className="fa-jlink">{r.employee_code}</Link> {r.employee_name}</td>
          <td><span className={`hr3-badge ${r.kind === "BONUS" ? "approved" : "late"}`}>{r.kind === "BONUS" ? "Bonus" : "Fine"}</span></td>
          <td className="wrap">{r.reason}</td>
          <td className="r"><strong>{r.kind === "FINE" ? "−" : ""}{kyat(r.amount)}</strong></td>
          <td>{r.run_no ? <Link href={`/hr/payroll/${r.run_id}`}>{r.run_no}</Link> : <span className="hrx-sub">Next payroll</span>}{r.run_no && !r.run_posted && <span className="hrx-sub"> · draft</span>}</td>
          <td>{r.created_by_name ?? "—"}</td>
          <td className="r nowrap">
            {edit && !r.run_posted && (
              <span className="hrb-row-actions">
                <Link href={`/hr/bonuses?edit=${r.id}`} className="hr3-btn ghost">Edit</Link>
                <DeleteButton action={deleteBonusFine} title={`Remove ${r.kind === "BONUS" ? "the bonus" : "the fine"} for ${r.employee_name}?`} detail={`${r.reason} · ${kyat(r.amount)} on ${r.day}`} label="Remove" className="hr3-btn ghost">
                  <input type="hidden" name="id" value={r.id} />
                </DeleteButton>
              </span>
            )}
          </td>
        </tr>
      ),
    };
  });

  return (
    <div className="hr3">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Bonuses & fines" }]} />
      <header className="hr3-head">
        <div><div className="hr3-kicker">HR &amp; Payroll</div>
          <h1>Bonuses &amp; fines <HelpHint label="About bonuses and fines">Given to one person on a day. Payroll for that day adds each to the payslip as its own line. Late deductions and the perfect attendance bonus are worked out from attendance by the rules in Settings.</HelpHint></h1></div>
        {can(user, "settings.manage") && <Link href="/hr/settings" className="hr3-btn">Late &amp; attendance rules</Link>}
      </header>

      <div className="kpis kpis-tiled kpis-compact fa-kpis">
        <KpiCard icon={<Gift size={16} aria-hidden="true" />} label="Bonuses this month" value={kyat(sum(thisMonth, "BONUS"))} hint="Bonuses dated this month, paid or not." />
        <KpiCard icon={<Gavel size={16} aria-hidden="true" />} label="Fines this month" value={kyat(sum(thisMonth, "FINE"))} hint="Fines dated this month, taken or not." />
        <KpiCard icon={<Hourglass size={16} aria-hidden="true" />} label="Not paid yet" value={waiting.length} hint="Waiting for a posted payroll; these can still change." />
      </div>

      {edit && (
        <section className="hr3-card hr3-pad">
          <div className="hr3-cardhead" style={{ padding: 0, marginBottom: 12 }}><h2>{editing ? `Change ${editing.kind === "BONUS" ? "bonus" : "fine"} for ${editing.employee_name}` : "Give a bonus or a fine"}</h2></div>
          <BonusFineForm key={editing?.id ?? "new"} action={saveBonusFine} employees={employees as never} today={today}
            value={editing ? { id: editing.id, employee_id: editing.employee_id, kind: editing.kind, day: editing.day, amount: editing.amount, reason: editing.reason } : undefined} />
        </section>
      )}

      <section className="card">
        {rows.length === 0 ? (
          <div className="fa-empty"><strong>No bonuses or fines yet</strong><span>Give one above; it reaches the payslip when that month&apos;s payroll is prepared.</span></div>
        ) : (
          <DataTable
            rows={data}
            storageKey="hr-bonuses"
            csvFilename="bonuses-fines.csv"
            searchPlaceholder="Search name, ID, reason…"
            defaultSort={{ key: "day", dir: "desc" }}
            filters={[
              { key: "kind", allLabel: "Bonuses and fines", label: "Kind", options: [{ value: "BONUS", label: "Bonuses" }, { value: "FINE", label: "Fines" }] },
              { key: "state", allLabel: "Any payroll", label: "Payroll", options: [{ value: "WAITING", label: "Next payroll" }, { value: "DRAFT", label: "In a draft" }, { value: "PAID", label: "Paid" }] },
            ]}
            columns={[
              { key: "day", label: "Date", sortable: true },
              { key: "employee", label: "Employee", sortable: true },
              { key: "kind", label: "Kind", sortable: true },
              { key: "reason", label: "What for" },
              { key: "amount", label: "Amount", sortable: true, align: "r" },
              { key: "payroll", label: "Payroll" },
              { key: "by", label: "Given by" },
              { key: "actions", label: "" },
            ]}
          />
        )}
      </section>
    </div>
  );
}
