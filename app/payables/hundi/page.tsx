import Link from "next/link";
import { todayLocal } from "@/lib/format";
import { requirePermission } from "@/lib/auth";
import { can } from "@/lib/auth-core";
import { sql, money } from "@/lib/db";
import { onlyMyLocations } from "@/lib/branch-scope";
import { getBranches } from "@/lib/queries";
import { hundiAgents } from "@/lib/hundi";
import { giveToHundiAction, hundiReturnedAction } from "@/lib/hundi-actions";
import { HelpHint } from "@/components/help-hint";
import { DataTable, type DataRow } from "@/components/data-table";
import { HundiForm } from "@/components/hundi-form";
import { hundiPosition } from "@/lib/hundi-position";

export const metadata = { title: "Hundi agents" };

const day = (d: string) => new Date(d).toLocaleDateString("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });

/**
 * Hundi agents (0282): what each holds for the shop (Hundi Advance) and what
 * the shop owes each (Hundi Payable), with the two forms that move money to
 * and from them. An agent paying a supplier is a supplier payment, "Paid by"
 * the agent.
 */
export default async function HundiAgents({ searchParams }: { searchParams: Promise<{ agent?: string }> }) {
  const user = await requirePermission("accounting.view");
  const { agent } = await searchParams;
  const [agents, branches, accounts] = await Promise.all([
    hundiAgents(user.companyId),
    getBranches(user.companyId).then((b) => onlyMyLocations(b as unknown as { id: string; code: string; name: string }[])),
    sql`select id, code, name from account
         where company_id = ${user.companyId} and is_active and is_postable and is_cash_account and currency is null
         order by is_bank_account, code` as unknown as Promise<{ id: string; code: string; name: string }[]>,
  ]);
  const held = agents.reduce((s, a) => s + Math.max(0, a.held - a.owed), 0);
  const owed = agents.reduce((s, a) => s + Math.max(0, a.owed - a.held), 0);
  const post = can(user, "accounting.post");
  const opts = {
    agents: agents.map((a) => ({ id: a.id, name: a.name, held: a.held, owed: a.owed })),
    accounts: accounts.map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` })),
    branches: branches.map((b) => ({ id: b.id, label: b.name })),
    initialAgentId: agent, today: todayLocal(),
  };

  const rows: DataRow[] = agents.map((a) => ({
    key: a.id,
    searchText: [a.name, a.code, a.phone].filter(Boolean).join(" "),
    sort: { name: a.name, net: a.held - a.owed, last: a.lastMoved ?? "" },
    node: (
      <tr>
        <td>
          <Link href={`/partners/${a.id}`} style={{ color: "var(--link)" }}>{a.name}</Link>
          <div className="subline">{a.code}{a.phone ? ` · ${a.phone}` : ""}</div>
        </td>
        <td className="r"><strong>{hundiPosition(a)}</strong></td>
        <td>{a.lastMoved ? day(a.lastMoved) : "—"}</td>
        <td className="tight">{post && <Link href={`/payables/hundi?agent=${a.id}#give`} className="btn tiny ghost">Hand over</Link>}</td>
      </tr>
    ),
  }));

  return (
    <>
      <div className="page-head">
        <h1>Hundi agents</h1>
        <HelpHint>
          Kyat handed to a hundi agent stays yours until the agent pays your supplier: it is held in Hundi Advance
          under the agent&rsquo;s name. When the agent confirms a payment, record it as a supplier payment and choose
          Paid by: Hundi agent; the supplier&rsquo;s bill is paid from what the agent holds. If the agent paid more
          than it held, the rest is owed to it in Hundi Payable, and the next hand-over clears that first.
        </HelpHint>
      </div>

      <div className="kpis">
        <div className="kpi">
          <span className="kpi-label">Held by agents</span>
          <span className="kpi-value">{money(held)}</span>
          <span className="kpi-note">yours, not yet paid to suppliers</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Owed to agents</span>
          <span className="kpi-value">{money(owed)}</span>
          <span className="kpi-note">they paid before you gave them the money</span>
        </div>
      </div>

      <section>
        <div className="card">
          <div className="card-head">
            <h2>Agents</h2>
            <span className="actions">
              <Link href="/partners/new?role=hundi" className="btn ghost">Add agent</Link>
              {post && <Link href="/payables/pay" className="btn ghost">Agent paid a supplier</Link>}
            </span>
          </div>
          <DataTable
            rows={rows}
            emptyLabel="No hundi agent yet. Add a partner with Hundi agent ticked."
            searchPlaceholder="Search agents…"
            defaultSort={{ key: "net", dir: "desc" }}
            columns={[
              { key: "name", label: "Agent", sortable: true },
              { key: "net", label: "Position", sortable: true, align: "r" },
              { key: "last", label: "Last movement", sortable: true },
              { key: "actions", label: "" },
            ]}
          />
        </div>
      </section>

      {post && agents.length > 0 && (
        <>
          <section id="give">
            <div className="card">
              <div className="card-head"><h2>Hand money to an agent</h2></div>
              <div className="card-body"><HundiForm mode="give" action={giveToHundiAction} {...opts} /></div>
            </div>
          </section>
          <section>
            <div className="card">
              <div className="card-head"><h2>Money back from an agent</h2></div>
              <div className="card-body"><HundiForm mode="back" action={hundiReturnedAction} {...opts} /></div>
            </div>
          </section>
        </>
      )}
    </>
  );
}
