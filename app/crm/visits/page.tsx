import Link from "next/link";
import { currentUser } from "@/lib/auth";
import { getCompany } from "@/lib/queries";
import { crmSettings, customerFacts } from "@/lib/crm";
import { Av } from "@/components/crm-ui";
import { short, ago } from "../shared";

/**
 * Collection visits (0254): overdue customers by region and township, for a
 * collector's trip. Customers paused as can't-reach are shown greyed and
 * left out of the totals.
 */
export default async function CrmVisits() {
  const [company, user] = await Promise.all([getCompany(), currentUser()]);
  if (!company || !user) return null;
  const s = await crmSettings(company.id);
  const due = (await customerFacts(company.id, undefined, s.default_terms)).filter((f) => f.overdue > 0.5);
  const regions = new Map<string, typeof due>();
  for (const f of due) { const k = f.region ?? "No region"; regions.set(k, [...(regions.get(k) ?? []), f]); }
  const sorted = [...regions.entries()].sort((a, b) => b[1].reduce((x, f) => x + f.overdue, 0) - a[1].reduce((x, f) => x + f.overdue, 0));
  const live = due.filter((f) => !f.paused_at);
  return (
    <div className="crx-page">
      <header className="crx-title-row"><div className="crx-title"><h1>Collection visits</h1><p>Overdue customers by region and township, for a collector’s trip. Customers you can’t reach right now are greyed out.</p></div>
        <span className="crx-bar-t"><b>{live.length} stops · {short(live.reduce((a, f) => a + f.overdue, 0))}</b><small>to collect</small></span></header>
      <div className="crx-route">
        {sorted.map(([rg, cs]) => (
          <section key={rg} className="crx-card">
            <div className="crx-card-h"><b>{rg}</b><small className="crx-sub">{cs.length} · {short(cs.filter((f) => !f.paused_at).reduce((a, f) => a + f.overdue, 0))} overdue</small></div>
            {cs.sort((a, b) => (a.township ?? "").localeCompare(b.township ?? "") || b.overdue - a.overdue).map((f) => (
              <Link key={f.id} href={`/crm/c/${f.id}`} className={`crx-stop crx-name${f.paused_at ? " off" : ""}`}>
                <Av name={f.name} /><span><b>{f.name}</b><small>{f.township ?? "—"} · {f.paused_at ? "paused — can’t reach" : `last contact ${ago(f.last_contact).toLowerCase()}`}</small></span>
                <em className={f.paused_at ? "" : "bad"}>{short(f.overdue)}</em>
              </Link>))}
          </section>))}
        {sorted.length === 0 && <p className="crx-empty">Nobody is overdue.</p>}
      </div>
    </div>
  );
}
