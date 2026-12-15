import Link from "next/link";
import { todayLocal } from "@/lib/format";
import { requirePermission } from "@/lib/auth";
import { sql } from "@/lib/db";
import { onlyMyLocations, seenLocations } from "@/lib/branch-scope";
import { getBranches } from "@/lib/queries";
import { hundiAgents } from "@/lib/hundi";
import { giveToHundiAction, hundiReturnedAction } from "@/lib/hundi-actions";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { HelpHint } from "@/components/help-hint";
import { HundiForm } from "@/components/hundi-form";

/** The hand-over and money-back pages: the same docsheet, two directions. */
export async function HundiFormPage({ mode, agent }: { mode: "give" | "back"; agent?: string }) {
  const user = await requirePermission("accounting.post");
  const [agents, branches, accounts] = await Promise.all([
    seenLocations().then((seen) => hundiAgents(user.companyId, seen)),
    getBranches(user.companyId).then((b) => onlyMyLocations(b as unknown as { id: string; code: string; name: string }[])),
    sql`select id, code, name from account
         where company_id = ${user.companyId} and is_active and is_postable and is_cash_account and currency is null
         order by is_bank_account, code` as unknown as Promise<{ id: string; code: string; name: string }[]>,
  ]);
  const give = mode === "give";
  const title = give ? "Hand money to an agent" : "Money back from an agent";
  // Only agents still holding something can give money back.
  const pick = give ? agents : agents.filter((a) => a.held > 0.005 || a.owed < -0.005);

  return (
    <div className="ie">
      <Breadcrumbs trail={[{ label: "Payables", href: "/payables" }, { label: "Hundi agents", href: "/payables/hundi" }, { label: give ? "Hand over" : "Money back" }]} />
      <header className="ie-title">
        <h1>{title} <HelpHint label={`About ${title.toLowerCase()}`}>{give
          ? <>The kyat stays yours until the agent pays a supplier: it is held in Hundi Advance under the agent&rsquo;s name. If you owed the agent for a supplier it paid first, this clears that before anything is held. A fee the agent keeps goes to Bank Charges.</>
          : <>Kyat the agent did not use, coming back into your cash or bank. It can be no more than the agent holds for you.</>}</HelpHint></h1>
      </header>
      {pick.length === 0 ? (
        <p className="page-sub">{give
          ? <>No hundi agent yet. <Link href="/partners/new?role=hundi" style={{ color: "var(--link)" }}>Add one</Link> first.</>
          : "No agent is holding money for you right now."}</p>
      ) : (
        <HundiForm mode={mode} action={give ? giveToHundiAction : hundiReturnedAction}
          agents={pick.map((a) => ({ id: a.id, name: a.name, held: a.held, owed: a.owed }))}
          accounts={accounts.map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }))}
          branches={branches.map((b) => ({ id: b.id, label: `${b.code} · ${b.name}` }))}
          initialAgentId={agent} today={todayLocal()} />
      )}
    </div>
  );
}
