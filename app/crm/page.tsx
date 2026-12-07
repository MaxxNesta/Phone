import Link from "next/link";
import { after } from "next/server";
import { CheckCheck, MoreHorizontal } from "lucide-react";
import { currentUser } from "@/lib/auth";
import { can } from "@/lib/auth-core";
import { getCompany } from "@/lib/queries";
import { todayLocal } from "@/lib/format";
import { refreshCrm, crmSettings, customerFacts, openFollowUps, paymentsToCheck, weekOutcomes, holidayToday, type Facts } from "@/lib/crm";
import { nextWorkingDay } from "@/lib/crm-days";
import { crmOnly } from "@/lib/features";
import { Av, LogButton, CheckButtons } from "@/components/crm-ui";
import { KIND_LABEL, short, money, dayLabel, METHOD_LABEL } from "./shared";

/**
 * The collection journey (0254): everyone who owes money, from due this week
 * to the last collection step, moving along by themselves as days pass and
 * receipts are posted. Below: today's follow-ups, this month's promises, and
 * money collectors recorded that waits for a check.
 */
export default async function CrmJourney() {
  const [company, user] = await Promise.all([getCompany(), currentUser()]);
  if (!company || !user) return null;
  const co = company.id;
  after(() => refreshCrm(co));
  const today = todayLocal();
  const s = await crmSettings(co);
  const [facts, fus, waiting, out, hol] = await Promise.all([customerFacts(co, undefined, s.default_terms), openFollowUps(co, null), paymentsToCheck(co), weekOutcomes(co), holidayToday(co, s)]);
  const resume = hol.holiday ? nextWorkingDay(today, s.holidays, s.sunday_off) : null;
  const live = facts.filter((f) => !f.paused_at);
  const paused = facts.filter((f) => f.paused_at && f.owes > 0).length;
  const in7 = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
  const [s1, s2, s3] = [s.steps[0] ?? 1, s.steps[1] ?? 15, s.steps[2] ?? 30];
  const cols: { title: string; note: string; rows: Facts[] }[] = [
    { title: "Due this week", note: "Not late yet", rows: live.filter((f) => f.overdue <= 0.5 && f.next_due && f.next_due <= in7).sort((a, b) => (a.next_due! < b.next_due! ? -1 : 1)) },
    { title: `${s1}–${s2 - 1} days late`, note: "Step 1 · owner", rows: live.filter((f) => (f.oldest ?? 0) >= s1 && (f.oldest ?? 0) < s2) },
    { title: `${s2}–${s3 - 1} days late`, note: "Step 2 · owner", rows: live.filter((f) => (f.oldest ?? 0) >= s2 && (f.oldest ?? 0) < s3) },
    { title: `${s3}+ days late`, note: "Step 3 · owner + manager", rows: live.filter((f) => (f.oldest ?? 0) >= s3) },
  ];
  for (const c of cols.slice(1)) c.rows.sort((a, b) => b.overdue - a.overdue);
  const overdue = live.reduce((a, f) => a + f.overdue, 0);
  const owing = live.filter((f) => f.overdue > 0.5).length;
  const byId = new Map(facts.map((f) => [f.id, f]));
  const fuFor = new Map<string, { id: string; reason: string | null }>();
  for (const f of fus) if (!fuFor.has(f.partner_id)) fuFor.set(f.partner_id, { id: f.id, reason: f.reason });
  const perOwner = new Map<string, { name: string; n: number; late: number }>();
  const unowned = fus.filter((f) => !f.owner).length;
  for (const f of fus) {
    if (!f.owner) continue;
    const k = f.owner;
    const x = perOwner.get(k) ?? { name: k, n: 0, late: 0 };
    x.n++; if (f.due_date < today) x.late++;
    perOwner.set(k, x);
  }
  const todays = fus.filter((f) => f.due_date <= today).slice(0, 8);
  const recent = (f: Facts) => !!f.last_contact && Date.now() - Date.parse(f.last_contact) < 3 * 86_400_000;
  const MAX = 6;
  const outs: [string, number, boolean?][] = [["Broken promise", out.broken, true], ["Promise kept", out.kept], ["Promised to pay", out.promised], ["No answer", out.no_answer], ["Will order", out.will_order], ["Payments seen", out.seen]];
  const len = Math.PI * 62;

  return (
    <div className="crx-page">
      <header className="crx-title">
        <h1>Collection journey</h1>
        <p>Everyone who owes you, from due this week to {s3}+ days late. Customers move along by themselves as days pass and payments come in.</p>
      </header>

      {hol.holiday && resume && <div className="crx-why gr crx-holbar"><span className="crx-pill gr">{hol.holiday}</span><span>No reminders or new follow-ups today. They resume {dayLabel(today, resume) === "Tomorrow" ? "tomorrow" : `on ${dayLabel(today, resume)}`}; promises due over the holiday are checked then, counting anything paid in between.</span></div>}

      <section className="crx-board">
        <div className="crx-bar">
          <span className="crx-bar-t"><b>Overdue money · {short(overdue)}</b><small>{owing} customers{paused ? ` · ${paused} paused left out` : ""}</small></span>
          <div className="crx-team" aria-label="Open follow-ups per person">
            {[...perOwner.values()].slice(0, 6).map((p) => (
              <span key={p.name} className="crx-face" title={`${p.name}: ${p.n} open, ${p.late} late`}><Av name={p.name} /><i className={p.late ? "co" : "bl"}>{p.n}</i></span>
            ))}
            {perOwner.size > 0 && <span className="crx-team-l">Open follow-ups<br />per person</span>}
            {unowned > 0 && <Link href="/crm/lists?l=owe" className="crx-team-l crx-link">{unowned} follow-ups have no owner.<br />Give customers an owner in Lists →</Link>}
          </div>
          <Link href="/crm/lists" className="crx-btn ghost sm">All lists</Link>
        </div>
        <div className="crx-cols">
          {cols.map((c) => (
            <div key={c.title} className="crx-colwrap">
              <div className="crx-col">
                {c.rows.slice(0, MAX).map((f) => (
                  <div key={f.id} className={`crx-row${(f.oldest ?? 0) >= s3 || fuFor.has(f.id) ? " strong" : ""}`}>
                    <Link href={`/crm/c/${f.id}`} className="crx-open"><Av name={f.name} /><span><b>{f.name}</b>
                      <small>{c.title === "Due this week" ? `${short(f.owes)} due ${dayLabel(today, f.next_due!)}` : `${short(f.overdue)} · ${f.oldest} days${f.last_contact ? "" : " · never contacted"}`}</small></span></Link>
                    {recent(f) ? <span className="crx-done" title="Contacted in the last 3 days"><CheckCheck size={15} /></span> : <span className="crx-done off" title="Not contacted lately"><MoreHorizontal size={15} /></span>}
                    <LogButton c={{ id: f.id, name: f.name, phone: f.phone, owes: f.owes, overdue: f.overdue, oldest: f.oldest }} today={today} followUp={fuFor.get(f.id)} />
                  </div>
                ))}
                {c.rows.length > MAX && <Link className="crx-more" href="/crm/lists?l=owe">+ {c.rows.length - MAX} more</Link>}
                {c.rows.length === 0 && <p className="crx-empty">Nobody here.</p>}
              </div>
              <span className="crx-cap">{c.title}<small>{c.note} · {c.rows.length}</small></span>
            </div>
          ))}
          <div className="crx-colwrap out">
            <div className="crx-grid">{outs.map(([l, n, dark]) => <div key={l} className={`crx-out${dark ? " dark" : ""}`}><b>{n}</b><span>{l}</span></div>)}</div>
            <span className="crx-cap">This week<small>From logged contacts, promises and checks</small></span>
          </div>
        </div>
      </section>

      <div className="crx-two">
        <section className="crx-card">
          <div className="crx-card-h"><b>Today’s follow-ups</b><Link href="/crm/today" className="crx-link">Open my follow-ups →</Link></div>
          {todays.length === 0 ? <p className="crx-empty">Nothing due today.</p> : (
            <table className="crx-table">
              <thead><tr><th>Customer</th><th>Why</th><th>Due</th><th className="n">Overdue</th><th>Owner</th></tr></thead>
              <tbody>{todays.map((f) => { const c = byId.get(f.partner_id); return (
                <tr key={f.id}>
                  <td><Link href={`/crm/c/${f.partner_id}`} className="crx-name">{c?.name ?? "Customer"}</Link></td>
                  <td><span className={`crx-pill ${KIND_LABEL[f.kind]?.[1] ?? "gr"}`}>{KIND_LABEL[f.kind]?.[0] ?? f.kind}</span></td>
                  <td>{f.due_date < today ? <span className="bad">{dayLabel(today, f.due_date)}</span> : "Today"}</td>
                  <td className="n">{c && c.overdue > 0.5 ? money(c.overdue) : "—"}</td>
                  <td>{f.owner ?? <span className="crx-sub">Nobody yet</span>}</td>
                </tr>); })}</tbody>
            </table>
          )}
        </section>
        <div className="crx-stack">
          <section className="crx-card">
            <div className="crx-card-h"><b>Promises this month</b></div>
            <div className="crx-gauges">
              {([["Kept", out.kept_m, "bl"], ["Broken", out.broken_m, "co"]] as const).map(([l, v, tone]) => (
                <figure key={l} className="crx-gauge">
                  <svg viewBox="0 0 160 96" aria-label={`${l}: ${v} of ${out.kept_m + out.broken_m}`}>
                    <path d="M18 86 A62 62 0 0 1 142 86" className="g0" />
                    {v > 0 && <path d="M18 86 A62 62 0 0 1 142 86" className={`g1 ${tone}`} strokeDasharray={`${(len * v) / Math.max(out.kept_m + out.broken_m, 1)} ${len}`} />}
                    <text x="80" y="80">{v}</text>
                  </svg>
                  <figcaption><span className={`crx-pill ${tone}`}>{l}</span><small>of {out.kept_m + out.broken_m} settled</small></figcaption>
                </figure>
              ))}
            </div>
            <p className="crx-fine c">Checked against receipts after each promised day.</p>
          </section>
          {(waiting.length > 0 || can(user, "crm.payments.check")) && (
            <section className="crx-card">
              <div className="crx-card-h"><b>Payments to check {waiting.length > 0 && <i className="crx-n">{waiting.length}</i>}</b><small className="crx-sub">Seen in the account?</small></div>
              {waiting.length === 0 && <p className="crx-empty">Nothing waiting.</p>}
              {waiting.map((w) => (
                <div key={w.id} className="crx-chk">
                  <span className="crx-chk-t"><b>{w.name}</b><small>{METHOD_LABEL[w.method] ?? w.method}{w.reference ? ` · ${w.reference}` : ""} · {w.by ?? ""}</small></span>
                  <em>{money(w.amount)}</em>
                  {can(user, "crm.payments.check") && <CheckButtons id={w.id} partnerId={w.partner_id} standalone={crmOnly(company)} />}
                </div>
              ))}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
