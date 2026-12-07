import { currentUser } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { teamWeek } from "@/lib/crm";
import { phonesOf } from "@/lib/crm-phone";
import { Av, PhoneConnect, RevokePhone } from "@/components/crm-ui";
import { money, ago } from "../shared";

/**
 * The team (0254, managers): who is keeping up this week, and the phones
 * signed in by QR, as HR connects staff phones. Owners are changed on Lists.
 */
export default async function CrmTeam() {
  const [company, user] = await Promise.all([getCompany(), currentUser()]);
  if (!company || !user) return null;
  const [team, phones] = await Promise.all([teamWeek(company.id), phonesOf(company.id)]);
  const tot = team.reduce((a, t) => ({ done: a.done + t.done, late: a.late + t.late, kept: a.kept + t.kept, broken: a.broken + t.broken, contacts: a.contacts + t.contacts }), { done: 0, late: 0, kept: 0, broken: 0, contacts: 0 });
  return (
    <div className="crx-page">
      <header className="crx-title"><h1>Team · this week</h1><p>Follow-ups done and late, contacts logged and promises this month, per person. Connect a phone to sign someone in by QR.</p></header>
      <div className="crx-kpis">
        <div><small>Follow-ups done</small><b>{tot.done}</b><span>{tot.late} late</span></div>
        <div><small>Contacts logged</small><b>{tot.contacts}</b><span>calls, chats, visits</span></div>
        <div><small>Promises kept this month</small><b>{tot.kept}/{tot.kept + tot.broken}</b><span className={tot.broken ? "bad" : ""}>{tot.broken} broken</span></div>
        <div><small>Phones connected</small><b>{phones.length}</b><span>signed in by QR</span></div>
      </div>
      <section className="crx-card">
        <table className="crx-table">
          <thead><tr><th>Person</th><th className="n">Customers</th><th className="n">Done</th><th className="n">Late</th><th className="n hide-sm">Contacts</th><th className="n hide-sm">Kept</th><th className="n">Overdue in their book</th><th>Phones</th></tr></thead>
          <tbody>{team.map((t) => { const mine = phones.filter((p) => p.user_id === t.id); return (
            <tr key={t.id}>
              <td><span className="crx-who"><Av name={t.name} /><b>{t.name}</b></span></td>
              <td className="n">{t.customers}</td><td className="n">{t.done}</td><td className={`n${t.late ? " bad" : ""}`}>{t.late}</td>
              <td className="n hide-sm">{t.contacts}</td><td className="n hide-sm">{t.kept}/{t.kept + t.broken}</td><td className="n">{money(t.overdue)}</td>
              <td>{mine.map((p) => <div key={p.id} className="crx-sub">{p.name} · {ago(p.last_seen_at ?? p.created_at)} <RevokePhone id={p.id} /></div>)}<PhoneConnect userId={t.id} name={t.name} /></td>
            </tr>); })}</tbody>
        </table>
      </section>
    </div>
  );
}
