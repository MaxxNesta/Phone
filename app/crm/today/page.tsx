import Link from "next/link";
import { after } from "next/server";
import { currentUser } from "@/lib/auth";
import { can } from "@/lib/auth-core";
import { getCompany } from "@/lib/queries";
import { todayLocal } from "@/lib/format";
import { refreshCrm, crmSettings, customerFacts, openFollowUps, timeline, crmPeople, openInvoices } from "@/lib/crm";
import { Av, CustomerActions, FollowUpTools, PinEdit } from "@/components/crm-ui";
import { KIND_LABEL, dayLabel } from "../shared";
import { FactsRow, TimelineList } from "../parts";

/**
 * My follow-ups (0254): the home of the space. Overdue first, then today,
 * then what is coming; pick one and the customer opens beside it with the
 * reason, the pinned note, the money and one-tap Call, Viber and Messenger.
 * Logging a contact closes the follow-up and asks for the next one.
 */
export default async function CrmToday({ searchParams }: { searchParams: Promise<{ f?: string; who?: string }> }) {
  const [company, user, p] = await Promise.all([getCompany(), currentUser(), searchParams]);
  if (!company || !user) return null;
  const co = company.id;
  after(() => refreshCrm(co));
  const today = todayLocal();
  const manage = can(user, "crm.manage");
  const everyone = manage && p.who === "all";
  const s = await crmSettings(co);
  const [fus, people] = await Promise.all([openFollowUps(co, everyone ? null : user.id), crmPeople(co)]);
  const ids = [...new Set(fus.map((f) => f.partner_id))];
  const facts = ids.length ? await customerFacts(co, ids, s.default_terms) : [];
  const byId = new Map(facts.map((f) => [f.id, f]));
  const cur = fus.find((f) => f.id === p.f) ?? fus[0];
  const c = cur ? byId.get(cur.partner_id) : undefined;
  const [tl, invs] = c ? await Promise.all([timeline(co, c.id, 5), openInvoices(co, c.id, s.default_terms)]) : [[], []];
  const statement = c ? { town: [c.township, c.region].filter(Boolean).join(", ") || null, shop: s.statement_name ?? company.name, payTo: s.pay_to, today, invoices: invs } : undefined;
  const groups: [string, typeof fus][] = [
    ["Overdue", fus.filter((f) => f.due_date < today)], ["Today", fus.filter((f) => f.due_date === today)], ["Coming up", fus.filter((f) => f.due_date > today)],
  ];
  const href = (id: string) => `/crm/today?f=${id}${everyone ? "&who=all" : ""}`;
  const first = user.name.split(" ")[0];

  return (
    <div className={`crx-today${p.f ? " has-f" : ""}`}>
      <section className="crx-inbox">
        <div className="crx-inbox-h">
          <div><h1>Hello, {first}</h1><p>{groups[0][1].length} overdue · {groups[1][1].length} for today · {groups[2][1].length} coming up</p></div>
          {manage && <nav className="crx-seg"><Link href="/crm/today" className={!everyone ? "on" : ""}>Mine</Link><Link href="/crm/today?who=all" className={everyone ? "on" : ""}>Everyone</Link></nav>}
        </div>
        {groups.map(([g, list]) => list.length > 0 && (
          <div key={g}>
            <span className={`crx-g${g === "Overdue" ? " bad" : ""}`}>{g} · {list.length}</span>
            {list.slice(0, 60).map((f) => { const x = byId.get(f.partner_id); return (
              <Link key={f.id} href={href(f.id)} className={`crx-task${cur?.id === f.id ? " on" : ""}`}>
                <Av name={x?.name ?? "?"} />
                <span className="crx-task-t"><b>{x?.name ?? "Customer"}</b><small>{f.reason ?? KIND_LABEL[f.kind]?.[0]}</small></span>
                <span className="crx-task-r"><span className={`crx-pill ${KIND_LABEL[f.kind]?.[1] ?? "gr"}`}>{KIND_LABEL[f.kind]?.[0] ?? f.kind}</span>
                  <small className={f.due_date < today ? "bad" : ""}>{dayLabel(today, f.due_date)}{everyone ? ` · ${f.owner ?? "nobody"}` : ""}</small></span>
              </Link>); })}
          </div>
        ))}
        {fus.length === 0 && <div className="crx-empty"><b>All done.</b> Nothing to follow up. <Link className="crx-link" href="/crm/lists">Find customers to call in Lists →</Link></div>}
      </section>

      {cur && c && (
        <section className="crx-focus" key={cur.id}>
          <div className="crx-focus-h">
            <Av name={c.name} big />
            <div><h2>{c.name}</h2><p>{c.code}{c.township ? ` · ${c.township}` : ""}{c.region ? `, ${c.region}` : ""}{c.phone ? ` · ${c.phone}` : ""}</p></div>
            <Link href={`/crm/c/${c.id}`} className="crx-link">Open customer →</Link>
          </div>
          <div className={`crx-why ${KIND_LABEL[cur.kind]?.[1] ?? "gr"}`}><span className={`crx-pill ${KIND_LABEL[cur.kind]?.[1] ?? "gr"}`}>{KIND_LABEL[cur.kind]?.[0]}</span><span>{cur.reason ?? "Follow up"}</span></div>
          <PinEdit partnerId={c.id} pin={c.pin} />
          <FactsRow f={c} rate={s.usd_rate} />
          <CustomerActions c={{ id: c.id, name: c.name, phone: c.phone, owes: c.owes, overdue: c.overdue, oldest: c.oldest }} today={today} followUp={{ id: cur.id, reason: cur.reason }} statement={statement} />
          <FollowUpTools id={cur.id} people={people} canGive={manage} />
          <TimelineList rows={tl} title="Recent" compact />
        </section>
      )}
    </div>
  );
}
