import Link from "next/link";
import { currentUser } from "@/lib/auth";
import { can } from "@/lib/auth-core";
import { getCompany } from "@/lib/queries";
import { todayLocal } from "@/lib/format";
import { sql } from "@/lib/db";
import { crmSettings, customerFacts, openFollowUps, crmPeople, type Facts } from "@/lib/crm";
import { Av, ListPicker } from "@/components/crm-ui";
import { money, ago, short } from "../shared";

/**
 * Fixed lists (0254), worked out from invoices, receipts and contacts, so
 * there is nothing to keep up to date. A manager can make follow-ups for
 * everyone on a list, or change who looks after them.
 */
export default async function CrmLists({ searchParams }: { searchParams: Promise<{ l?: string }> }) {
  const [company, user, p] = await Promise.all([getCompany(), currentUser(), searchParams]);
  if (!company || !user) return null;
  const co = company.id;
  const today = todayLocal();
  const s = await crmSettings(co);
  const [facts, fus, people, promised] = await Promise.all([
    customerFacts(co, undefined, s.default_terms), openFollowUps(co, null), crmPeople(co),
    sql`select partner_id from crm_promise where company_id = ${co} and status = 'OPEN' and due_date <= fn_shop_today()`,
  ]);
  const withNext = new Set(fus.map((f) => f.partner_id));
  const dueNow = new Set((promised as any[]).map((r) => r.partner_id as string));
  const days = (d: string | Date | null) => (d ? Math.floor((Date.parse(today) - new Date(d).getTime()) / 86_400_000) : Infinity);
  const live = (f: Facts) => !f.paused_at;
  const big = [...facts].sort((a, b) => b.bought_prev_90 - a.bought_prev_90).slice(0, Math.max(5, Math.ceil(facts.length / 5))).map((f) => f.id);
  const LISTS: [string, string, string, (f: Facts) => boolean][] = [
    ["owe", "Owes and overdue", "Money past its due date", (f) => live(f) && f.overdue > 0.5],
    ["prom", "Promise due", "Said they would pay by today", (f) => dueNow.has(f.id)],
    ["broken", "Broken promises", "Promised, then didn’t pay", (f) => live(f) && f.broken > 0],
    ["nonext", "No next follow-up", "Owe money, nothing planned", (f) => live(f) && f.owes > 0.5 && !withNext.has(f.id)],
    ["nocontact", "Not contacted in 30 days", "Owe money or bought this year", (f) => live(f) && days(f.last_contact) > 30 && (f.owes > 0.5 || days(f.last_bought) < 365)],
    ["quiet", "Not bought in 60 days", "Used to buy, gone quiet", (f) => live(f) && days(f.last_bought) >= 60 && days(f.last_bought) < 730],
    ["slip", "Top customers slipping", "Big buyers buying half or less", (f) => live(f) && big.includes(f.id) && f.bought_prev_90 > 0 && f.bought_90 < f.bought_prev_90 / 2],
    ["paused", "Paused — can’t reach", "Lines down, moved, not answering", (f) => !!f.paused_at],
  ];
  const cur = LISTS.find((l) => l[0] === p.l) ?? LISTS[0];
  const rows = facts.filter(cur[3]).sort((a, b) => b.overdue - a.overdue || b.owes - a.owes);
  return (
    <div className="crx-page">
      <header className="crx-title"><h1>Lists</h1><p>Worked out from invoices, payments and contacts — nothing to keep up to date.</p></header>
      <div className="crx-lists">
        <nav className="crx-listnav">{LISTS.map(([k, n, d, f]) => <Link key={k} href={`/crm/lists?l=${k}`} className={cur[0] === k ? "on" : ""}><span><b>{n}</b><small>{d}</small></span><i>{facts.filter(f).length}</i></Link>)}</nav>
        <section className="crx-card">
          <div className="crx-card-h"><b>{cur[1]} · {rows.length}</b><small className="crx-sub">{short(rows.reduce((a, f) => a + f.overdue, 0))} overdue</small></div>
          <ListPicker ids={rows.map((r) => r.id)} people={people} canManage={can(user, "crm.manage")}>
            {rows.length === 0 ? <p className="crx-empty">Nobody on this list.</p> : (
              <table className="crx-table">
                <thead><tr>{can(user, "crm.manage") && <th />}<th>Customer</th><th className="hide-sm">Owner</th><th className="n">Owes</th><th className="n">Overdue</th><th className="hide-sm">Last bought</th><th>Last contact</th></tr></thead>
                <tbody>{rows.slice(0, 300).map((f) => (
                  <tr key={f.id}>
                    {can(user, "crm.manage") && <td><input type="checkbox" name="pick" value={f.id} aria-label={`Pick ${f.name}`} /></td>}
                    <td><Link href={`/crm/c/${f.id}`} className="crx-who crx-name"><Av name={f.name} /><span>{f.name}<small>{f.code}{f.township ? ` · ${f.township}` : ""}</small></span></Link></td>
                    <td className="hide-sm">{f.owner ?? <span className="crx-sub">—</span>}</td>
                    <td className="n">{f.owes > 0.5 ? money(f.owes) : "—"}</td>
                    <td className="n">{f.overdue > 0.5 ? <span className="bad">{money(f.overdue)} <small>· {f.oldest}d</small></span> : "—"}</td>
                    <td className="hide-sm">{ago(f.last_bought)}</td><td>{ago(f.last_contact)}</td>
                  </tr>))}</tbody>
              </table>
            )}
            {rows.length > 300 && <p className="crx-fine">Showing the first 300.</p>}
          </ListPicker>
        </section>
      </div>
    </div>
  );
}
