import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { can } from "@/lib/auth-core";
import { getCompany } from "@/lib/queries";
import { todayLocal } from "@/lib/format";
import { isUuid } from "@/lib/input";
import { crmOnly } from "@/lib/features";
import { sql } from "@/lib/db";
import { crmSettings, customerFacts, timeline, openInvoices } from "@/lib/crm";
import { Av, CustomerActions, PauseToggle, PinEdit, NewFollowUp, StatementButton } from "@/components/crm-ui";
import { KIND_LABEL, dayLabel, money, METHOD_LABEL } from "../../shared";
import { FactsRow, TimelineList } from "../../parts";

/**
 * One customer in the follow-up space (0254): the facts, the note everyone
 * reads before calling, the whole story (ERP documents beside calls and
 * promises), and what is planned next. Edits to the customer itself stay on
 * the ERP's customer record.
 */
export default async function CrmCustomer({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ show?: string }> }) {
  const [{ id }, { show }, company, user] = await Promise.all([params, searchParams, getCompany(), currentUser()]);
  if (!company || !user || !isUuid(id)) notFound();
  const co = company.id;
  const s = await crmSettings(co);
  const [[c], rows, fus, promise, money_, invs] = await Promise.all([
    customerFacts(co, [id], s.default_terms),
    timeline(co, id, 80),
    sql`select f.id, f.kind, f.due_date::text, f.reason, u.name as owner from crm_followup f left join app_user u on u.id = f.owner_user_id
         where f.company_id = ${co} and f.partner_id = ${id} and f.done_at is null order by f.due_date`,
    sql`select amount::float, due_date::text from crm_promise where company_id = ${co} and partner_id = ${id} and status = 'OPEN' order by created_at desc limit 1`,
    sql`select amount::float, method, reference, received_at from crm_payment where company_id = ${co} and partner_id = ${id} and status = 'WAITING' order by received_at`,
    openInvoices(co, id, s.default_terms),
  ]);
  if (!c) notFound();
  const today = todayLocal();
  const F: [string, string, (k: string) => boolean][] = [
    ["all", "All", () => true], ["contact", "Calls & chats", (k) => ["call", "viber", "messenger", "visit", "promise"].includes(k)],
    ["sales", "Sales", (k) => ["sales_invoice", "sales_return", "credit_note"].includes(k)], ["money", "Payments", (k) => ["customer_receipt", "money"].includes(k)], ["note", "Notes", (k) => k === "note"],
  ];
  const filter = F.find((x) => x[0] === show) ?? F[0];
  const first = fus[0] as { id: string; reason: string | null } | undefined;
  const statement = { town: [c.township, c.region].filter(Boolean).join(", ") || null, shop: s.statement_name ?? company.name, payTo: s.pay_to, today, invoices: invs };
  const cc = { id: c.id, name: c.name, phone: c.phone, owes: c.owes, overdue: c.overdue, oldest: c.oldest };

  return (
    <div className="crx-page">
      <div className="crx-cust-h">
        <Av name={c.name} big />
        <div>
          <h1>{c.name}</h1>
          <p>{c.code}{c.name_my ? ` · ${c.name_my}` : ""}{c.township ? ` · ${c.township}` : ""}{c.region ? `, ${c.region}` : ""}{c.phone ? ` · ${c.phone}` : ""} · Owner <b>{c.owner ?? "nobody yet"}</b></p>
        </div>
        <PauseToggle partnerId={c.id} paused={!!c.paused_at} />
        <Link href={`/partners/${c.id}`} className="crx-btn ghost sm">Customer record</Link>
      </div>
      <div className="crx-cust-grid">
        <div className="crx-cust-main">
          {c.paused_at && <div className="crx-why gr"><span className="crx-pill gr">Paused</span><span>{c.pause_note ?? "Can’t reach"}. No reminders; left out of overdue totals and visits until you resume. Nothing is written off.</span></div>}
          <PinEdit partnerId={c.id} pin={c.pin} />
          <FactsRow f={c} rate={s.usd_rate} />
          <div className="crx-filter crx-seg">{F.map(([k, l]) => <Link key={k} scroll={false} href={k === "all" ? `/crm/c/${c.id}` : `/crm/c/${c.id}?show=${k}`} className={filter[0] === k ? "on" : ""}>{l}</Link>)}</div>
          <TimelineList rows={rows.filter((r) => filter[2](r.kind))} title="Timeline" />
        </div>
        <aside className="crx-side">
          <CustomerActions c={cc} today={today} followUp={first} compact statement={statement} />
          <div className="crx-box">
            <span className="crx-lab">Next follow-up</span>
            {(fus as any[]).length === 0 && <div className="crx-nf"><b>None set</b><small>This customer shows in “No next follow-up”.</small></div>}
            {(fus as any[]).map((f) => <div key={f.id} className="crx-nf"><span><span className={`crx-pill ${KIND_LABEL[f.kind]?.[1] ?? "gr"}`}>{KIND_LABEL[f.kind]?.[0]}</span> <b>{dayLabel(today, f.due_date)}</b></span><small>{f.reason ?? ""}{f.owner ? ` · ${f.owner}` : ""}</small></div>)}
            <NewFollowUp partnerId={c.id} today={today} />
          </div>
          <div className="crx-box">
            <span className="crx-lab">Open promise</span>
            {promise[0] ? <div className="crx-nf"><b>{money(promise[0].amount)} by {dayLabel(today, promise[0].due_date)}</b><small>Checked against receipts after that day</small></div> : <div className="crx-nf"><small>None open</small></div>}
          </div>
          {(money_ as any[]).length > 0 && (
            <div className="crx-box">
              <span className="crx-lab">Money waiting for a check</span>
              {(money_ as any[]).map((m, i) => <div key={i} className="crx-nf"><b>{money(m.amount)}</b><small>{METHOD_LABEL[m.method]}{m.reference ? ` · ${m.reference}` : ""}</small></div>)}
            </div>
          )}
          <div className="crx-box">
            <span className="crx-lab">Send</span>
            <StatementButton c={cc} st={statement} />
          </div>
          <div className="crx-box">
            <span className="crx-lab">{crmOnly(company) ? "Records" : "In the ERP"}</span>
            <Link className="crx-row-l" href={`/partners/${c.id}`}>Customer record <span>→</span></Link>
            {!crmOnly(company) && can(user, "sales.view") && <Link className="crx-row-l" href={`/receivables?partner=${c.id}`}>Open invoices <span>→</span></Link>}
            {!crmOnly(company) && can(user, "sales.post") && <Link className="crx-row-l" href={`/receivables/receive?partner=${c.id}`}>Receive a payment <span>→</span></Link>}
          </div>
        </aside>
      </div>
    </div>
  );
}
