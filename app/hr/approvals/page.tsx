import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { approvalsFor } from "@/lib/approvals";
import { decideCorrection, decideOvertime } from "@/lib/attendance-actions";
import { decideLeave } from "@/lib/leave-actions";
import { DecideButtons } from "@/components/attendance-forms";
import { DecideLeave } from "@/components/leave-forms";
import { Who } from "@/components/hr3-view";

export const metadata = { title: "Waiting for you" };

const SHOW: [string, string, string | null][] = [["all", "All", null], ["fix", "Fixes", "FIX"], ["overtime", "Overtime", "OVERTIME"], ["leave", "Leave", "LEAVE"]];

/**
 * Waiting for you (2026-11-30): day fixes, overtime and leave this person may
 * decide, in one list — what the manager sees first on the phone app. Open to
 * any signed-in user; each row is checked again when decided.
 */
export default async function Approvals({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const user = await requireUser();
  const all = await approvalsFor(user, await seenLocations());
  const wanted = (await searchParams).show;
  const show = SHOW.find((s) => s[0] === wanted) ?? SHOW[0];
  const list = show[2] ? all.filter((a) => a.kind === show[2]) : all;

  return (
    <div className="hr3">
      <header className="hr3-head">
        <div><div className="hr3-kicker">Fixes, overtime and leave</div><h1>Waiting for you</h1></div>
        <nav className="hr3-seg" aria-label="Show">
          {SHOW.map(([k, l, kind]) => {
            const n = kind ? all.filter((a) => a.kind === kind).length : all.length;
            return <Link key={k} href={k === "all" ? "/hr/approvals" : `/hr/approvals?show=${k}`} className={show[0] === k ? "on" : ""} aria-current={show[0] === k ? "page" : undefined}>{l} <span className="num">{n}</span></Link>;
          })}
        </nav>
      </header>

      <section className="hr3-card">
        {list.length === 0 && <div className="hr3-row"><span className="hr3-muted">Nothing waiting{show[2] ? " here" : ""}. Decided requests stay on each person&rsquo;s month sheet and the Leave page.</span></div>}
        {list.map((a) => (
          <div key={`${a.kind}${a.id}`} className="hr3-req">
            <Who name={a.name} sub={`${a.detail}${a.step ? ` · ${a.step}` : ""}`} />
            <div style={{ minWidth: 0 }}>
              <Link href={`/hr/attendance/${a.employeeId}`} style={{ color: "inherit", fontWeight: 600 }}>{a.title}</Link>
              <div className="hr3-muted">{a.reason ?? "No reason given"}</div>
            </div>
            {a.kind === "FIX" ? <DecideButtons action={decideCorrection} id={a.id} />
              : a.kind === "OVERTIME" ? <DecideButtons action={decideOvertime} id={a.id} />
              : <DecideLeave action={decideLeave} id={a.id} label={a.hrStep ? "Approve" : "Approve, send to HR"} />}
          </div>
        ))}
      </section>
    </div>
  );
}
