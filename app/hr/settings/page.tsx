import { requirePermission } from "@/lib/auth";
import { hrSettings, hrAccounts } from "@/lib/hr";
import { saveHrSettings, savePaySettings } from "@/lib/hr-actions";
import { KIND_ACCOUNT } from "@/lib/hr-calc";
import { HrSettingsForm, PaySettingsForm } from "@/components/hr-forms";
import { Breadcrumbs } from "@/components/breadcrumbs";

export const metadata = { title: "HR & Payroll Settings" };

/** Pay rules and SSB first (what people change), then the accounts payroll posts to. Look: the Astryx preview (.hr3). */
export default async function HrSettings() {
  const user = await requirePermission("settings.manage");
  const co = user.companyId;
  const [value, accounts] = await Promise.all([hrSettings(co), hrAccounts(co)]);
  const keys = [...new Set([...Object.values(KIND_ACCOUNT), "payable_account_id"])];
  const set = keys.filter((k) => value[k]).length;
  return (
    <div className="hr3">
      <Breadcrumbs trail={[{ label: "HR & Payroll", href: "/hr" }, { label: "Settings" }]} />
      <header className="hr3-head"><div><div className="hr3-kicker">HR &amp; Payroll</div><h1>Pay settings</h1></div></header>
      <section className="hr3-card"><PaySettingsForm action={savePaySettings} value={value} /></section>
      <section className="hr3-card">
        <div className="hr3-cardhead"><h2>Accounts</h2><span className="hr3-muted">{set} of {keys.length} set · where advances, payroll and withholdings post</span></div>
        <div className="hr3-pad" style={{ paddingTop: 0 }}><HrSettingsForm action={saveHrSettings} value={value} accounts={accounts} /></div>
      </section>
    </div>
  );
}
