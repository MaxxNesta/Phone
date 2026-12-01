import Link from "next/link";
import { Pencil, Plus, Users } from "lucide-react";
import { requirePermission, can } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { departments } from "@/lib/hr-org";
import { departmentIcon } from "@/lib/hr-org-icons";
import { saveDepartment, deleteDepartment, savePosition, deletePosition } from "@/lib/hr-org-actions";
import { DepartmentIcon } from "@/components/department-icon";
import { DepartmentForm, PositionForm } from "@/components/hr-org-forms";
import { DeleteButton } from "@/components/confirm-delete";
import { Breadcrumbs } from "@/components/breadcrumbs";

export const metadata = { title: "Departments" };

const TINT = ["peri", "salmon", "honey", "sage"];
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/**
 * Departments as cards (2026-12-01): icon, active headcount, positions with
 * theirs, and a link to the staff list filtered to the department. Edit
 * opens inside the card. Two queries for the whole page (lib/hr-org.ts).
 */
export default async function Departments() {
  const user = await requirePermission("hr.employees.view");
  const edit = can(user, "hr.employees.edit");
  const { list, unplaced, noDepartment } = await departments(user.companyId, await seenLocations());
  const names = list.map((d) => d.name);
  const total = list.reduce((t, d) => t + d.active, 0);
  const biggest = Math.max(1, ...list.map((d) => d.active));

  return (
    <div className="hr3">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Employees", href: "/hr/employees" }, { label: "Departments" }]} />
      <header className="hr3-head">
        <div><div className="hr3-kicker">{list.length} department{list.length === 1 ? "" : "s"} · {people(total)}</div><h1>Departments</h1></div>
        <Link href="/hr/employees" className="hr3-btn"><Users size={15} aria-hidden="true" /> All employees</Link>
      </header>

      <div className="hrd-grid">
        {list.map((d, i) => {
          const icon = departmentIcon(d.name, d.icon);
          const tint = TINT[i % TINT.length];
          return (
            <article key={d.id} className="hrx-card hrd-card">
              <div className="hrd-top">
                <span className={`hrd-icon ${tint}`}><DepartmentIcon icon={icon} size={22} /></span>
                <Link href={`/hr/employees?department=${encodeURIComponent(d.name)}`} className="hrx-go" aria-label={`See ${d.name} employees`}>↗</Link>
              </div>
              <div>
                <h2 className="hrd-name">{d.name}</h2>
                <div className="hrd-count"><b>{d.active}</b><span>{d.active === 1 ? "person" : "people"}{d.staff > d.active ? ` · ${d.staff - d.active} inactive` : ""}</span></div>
              </div>
              <div className={`hrd-bar ${tint}`} aria-hidden="true"><i style={{ width: `${(d.active / biggest) * 100}%` }} /></div>
              <div className="hrd-pos">
                {d.positions.length === 0 && <span className="hrx-sub">No positions yet</span>}
                {d.positions.map((p) => (
                  <Link key={p.id} href={`/hr/employees?department=${encodeURIComponent(d.name)}&q=${encodeURIComponent(p.name)}`} className="hrd-chip">
                    {p.name}<em>{p.staff}</em>
                  </Link>
                ))}
              </div>
              {edit && (
                <details className="hrd-edit">
                  <summary><Pencil size={13} aria-hidden="true" /> Edit</summary>
                  <div className="hrd-panel">
                    <DepartmentForm action={saveDepartment} value={{ id: d.id, name: d.name, icon }} />
                    <div className="hrd-sub">Positions</div>
                    {d.positions.map((p) => (
                      <div key={p.id} className="hrd-pos-row">
                        <PositionForm action={savePosition} value={p} department={d.name} departments={names} />
                        {p.staff === 0 && <DeleteButton action={deletePosition} title={`Remove the position ${p.name}?`} label="Remove" className="hr3-btn ghost"><input type="hidden" name="id" value={p.id} /></DeleteButton>}
                      </div>
                    ))}
                    <PositionForm action={savePosition} department={d.name} departments={names} />
                    {d.staff === 0
                      ? <DeleteButton action={deleteDepartment} title={`Remove ${d.name}?`} detail="Its positions stay, without a department." label="Remove department" className="hr3-btn ghost"><input type="hidden" name="id" value={d.id} /></DeleteButton>
                      : <span className="hrx-sub">To remove {d.name}, move its {people(d.staff)} first.</span>}
                  </div>
                </details>
              )}
            </article>
          );
        })}

        {edit && (
          <article className="hrx-card hrd-card hrd-new">
            <details className="hrd-edit" open={list.length === 0}>
              <summary className="hrd-add"><span className="hrd-icon"><Plus size={22} aria-hidden="true" /></span><b>New department</b><span className="hrx-sub">Sales, Service, Accounts…</span></summary>
              <div className="hrd-panel"><DepartmentForm action={saveDepartment} /></div>
            </details>
          </article>
        )}
      </div>

      {(unplaced.length > 0 || noDepartment > 0) && (
        <section className="hrx-card">
          <div className="hrx-cardhead"><span>Not in a department</span></div>
          {noDepartment > 0 && <p className="hrx-sub" style={{ margin: 0 }}>{people(noDepartment)} without a department. Set it on their page, or in the employee import.</p>}
          {unplaced.length > 0 && (
            <div className="hrd-pos">
              {unplaced.map((p) => edit
                ? <div key={p.id} className="hrd-pos-row"><PositionForm action={savePosition} value={p} department={null} departments={names} />
                    {p.staff === 0 && <DeleteButton action={deletePosition} title={`Remove the position ${p.name}?`} label="Remove" className="hr3-btn ghost"><input type="hidden" name="id" value={p.id} /></DeleteButton>}</div>
                : <span key={p.id} className="hrd-chip">{p.name}<em>{p.staff}</em></span>)}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
