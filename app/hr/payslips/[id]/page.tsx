import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePermission, can } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { sql } from "@/lib/db";
import { slip, openAdvances, slipWorking } from "@/lib/hr";
import { kyat, isEarning, isEmployerCost } from "@/lib/hr-calc";
import { saveSlipAction } from "@/lib/hr-actions";
import { SlipForm } from "@/components/hr-forms";
import { PrintButton } from "@/components/print-button";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { Badge } from "@/components/hr3-view";

export const metadata = { title: "Payslip" };

const MONTH = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * A payslip: editable while its run is a draft, with how payroll worked it
 * out beside it; then a printable record. No public link: it needs salaries
 * permission and the branch. Look: the Astryx preview (.hr3).
 */
export default async function PayslipPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission("hr.salary.view");
  const co = user.companyId;
  const s = await slip(co, (await params).id);
  const seen = await seenLocations();
  if (!s || (seen && !seen.includes(s.branch_id))) notFound();
  const draft = s.run_status === "DRAFT";
  const [[company], [branch], working] = await Promise.all([
    sql`select name from company where id = ${co}`, sql`select name from location where id = ${s.branch_id}`,
    draft ? slipWorking(co, s) : Promise.resolve(null),
  ]);
  const editable = draft && can(user, "hr.payroll.prepare");
  const advances = editable ? await openAdvances([s.employee_id]) : [];
  const earnings = s.lines.filter((l) => isEarning(l.kind));
  const deductions = s.lines.filter((l) => !isEarning(l.kind) && !isEmployerCost(l.kind));
  const employer = s.lines.filter((l) => isEmployerCost(l.kind));
  const status = draft ? "Draft" : s.journal_status !== "POSTED" ? "Reversed"
    : Number(s.paid) >= Number(s.net) ? "Paid" : Number(s.paid) > 0 ? `Partly paid (${kyat(s.paid)})` : "Unpaid";
  const tone = draft ? "waiting" : status === "Paid" ? "approved" : status === "Reversed" ? "rejected" : "";
  const period = s.period_start.slice(0, 7) === s.period_end.slice(0, 7) && s.period_start.endsWith("-01") ? MONTH(s.period_start) : `${s.period_start} to ${s.period_end}`;

  const row = (l: { label: string; amount: string }, i: number) => {
    const [title, ...rest] = l.label.split(" · ");
    return <div key={i} className="hr3-pay"><span><b>{title}</b>{rest.length > 0 && <small>{rest.join(" · ")}</small>}</span><span className="num r">{kyat(l.amount)}</span></div>;
  };

  return (
    <div className="hr3">
      <div className="noprint"><Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Payroll", href: "/hr/payroll" },
        { label: s.run_no, href: `/hr/payroll/${s.run_id}` }, { label: s.employee_code }]} /></div>
      <header className="hr3-head">
        <div className="hr3-who">
          <span className="hr3-av" style={{ width: 44, height: 44, fontSize: 15 }} aria-hidden="true">{s.employee_name.split(/\s+/).slice(0, 2).map((w) => w[0]).join("")}</span>
          <span><h1 style={{ margin: 0 }}>{s.employee_name}</h1><span className="hr3-kicker">{company.name} · {s.run_no} · {period} · {branch.name}{s.position ? ` · ${s.position}` : ""}</span></span>
        </div>
        <div className="hr3-actions noprint"><Badge label={status} tone={tone} />{!draft && <PrintButton />}</div>
      </header>

      <div className={working ? "hr3-slip" : ""}>
        {editable ? (
          <section className="hr3-card hr3-pad hr3-slipform">
            <SlipForm action={saveSlipAction} slipId={s.id}
              lines={s.lines.map((l) => ({ kind: l.kind, label: l.label, amount: l.amount, advance_id: l.advance_id }))}
              advances={advances.map((a) => ({ id: a.id, advance_no: a.advance_no, outstanding: a.outstanding }))} />
          </section>
        ) : (
          <section className="hr3-card">
            <div className="hr3-cardhead"><h2>Pay</h2><span className="hr3-muted">MMK</span></div>
            <div className="hr3-pay-sec">Earnings</div>
            {earnings.map(row)}
            <div className="hr3-pay"><span className="hr3-muted">Gross pay</span><span className="num r"><b>{kyat(s.gross)}</b></span></div>
            <div className="hr3-pay-sec">Deductions</div>
            {deductions.length ? deductions.map(row) : <div className="hr3-pay"><span className="hr3-muted">None</span><span /></div>}
            <div className="hr3-total"><span>Net pay</span><b>{kyat(s.net)}</b></div>
            {employer.length > 0 && (
              <div className="hr3-pay muted">
                <span><b>{employer.map((l) => l.label).join(", ")}</b><small>paid by the company on top · not taken from pay</small></span>
                <span className="num r">{kyat(employer.reduce((t, l) => t + Number(l.amount), 0))}</span>
              </div>
            )}
          </section>
        )}

        {working && (
          <section className="hr3-card">
            <div className="hr3-cardhead"><h2>How it&rsquo;s worked out</h2>{!working.matches && <Badge label="Changed since" tone="waiting" />}</div>
            <div className="hr3-calc">
              {working.steps.map(([l, v]) => <div key={l} className="hr3-calc-r"><span>{l}</span><b className="num">{v}</b></div>)}
            </div>
            <div className="hr3-cardfoot">
              {working.matches
                ? "From attendance and HR settings for this period. Change any amount on the left; this stays as worked out."
                : "The payslip no longer matches this: an amount was edited, or attendance, leave or overtime changed after it was prepared. Prepare the payroll again to take the changes, or keep your edits."}
            </div>
          </section>
        )}
      </div>

      {draft && !editable && <p className="hr3-muted">This payroll is still a draft.</p>}
      <p className="noprint"><Link href={`/hr/payroll/${s.run_id}`} className="fa-jlink">Back to {s.run_no}</Link></p>
    </div>
  );
}
