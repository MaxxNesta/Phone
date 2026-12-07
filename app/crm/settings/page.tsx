import { currentUser } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { crmSettings } from "@/lib/crm";
import { SettingsForm, HolidayEditor } from "@/components/crm-ui";
import { todayLocal } from "@/lib/format";

/** Settings for the follow-up space (0254, managers). */
export default async function CrmSettings() {
  const [company, user] = await Promise.all([getCompany(), currentUser()]);
  if (!company || !user) return null;
  const s = await crmSettings(company.id);
  return (
    <div className="crx-page">
      <header className="crx-title"><h1>Settings</h1><p>When follow-ups are made by themselves, the credit term for customers without one, today’s dollar rate, what the statement picture says, and holidays.</p></header>
      <div className="crx-two">
        <section className="crx-card"><SettingsForm steps={s.steps} terms={s.default_terms} rate={s.usd_rate} statementName={s.statement_name} payTo={s.pay_to} sundayOff={s.sunday_off} shop={company.name} /></section>
        <section className="crx-card">
          <div className="crx-card-h"><b>What happens by itself</b></div>
          <p className="crx-fine">When a customer’s oldest unpaid invoice is {s.steps.join(", ")} days late, a follow-up is made for the customer’s owner. Nothing is ever sent to the customer by itself — staff decide.</p><br />
          <p className="crx-fine">A promise is checked against receipts after its day. Not paid in full: a “Broken promise” follow-up the next morning.</p><br />
          <p className="crx-fine">A customer who has bought three times or more and is quiet for twice their usual gap (at least 30 days) gets a “Slipping” follow-up, once a month at most.</p><br />
          <p className="crx-fine">Customers paused as can’t-reach get none of these, and are left out of overdue totals and visits.</p><br />
          <p className="crx-fine">On a holiday{s.sunday_off ? " or a Sunday" : ""} none of this runs: it happens on the next working day. Follow-ups you set for a holiday move to the next working day, and promises are checked then, counting anything paid in between.</p>
        </section>
      </div>
      <section className="crx-card">
        <div className="crx-card-h"><b>Holidays</b><small className="crx-sub">Fixed dates can be added in one go; Thingyan and the full-moon days come from each year’s government notice.</small></div>
        <HolidayEditor holidays={s.holidays} today={todayLocal()} />
      </section>
    </div>
  );
}
