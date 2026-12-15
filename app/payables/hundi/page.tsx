import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { can } from "@/lib/auth-core";
import { money } from "@/lib/db";
import { hundiAgents } from "@/lib/hundi";
import { HelpHint } from "@/components/help-hint";
import { DataTable, type DataRow } from "@/components/data-table";

export const metadata = { title: "Hundi agents" };

const day = (d: string) => new Date(d).toLocaleDateString("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });
const amount = (n: number) => (n > 0.005 ? money(n) : "—");

/**
 * Hundi agents (0282): what each holds for the shop (Hundi Advance) and what
 * the shop owes each (Hundi Payable). Hand-over and money back are their own
 * pages; an agent paying a supplier is a supplier payment "Paid by" the agent.
 */
export default async function HundiAgents() {
  const user = await requirePermission("accounting.view");
  const agents = await hundiAgents(user.companyId, await seenLocations());
  // Net per agent, so one holding and owed at once (after a void) counts once.
  const net = agents.map((a) => a.held - a.owed);
  const held = net.reduce((s, n) => s + Math.max(0, n), 0);
  const owed = net.reduce((s, n) => s + Math.max(0, -n), 0);
  const holding = net.filter((n) => n > 0.005).length;
  const owing = net.filter((n) => n < -0.005).length;
  const post = can(user, "accounting.post");

  const rows: DataRow[] = agents.map((a, i) => ({
    key: a.id,
    searchText: [a.name, a.code, a.phone].filter(Boolean).join(" "),
    sort: { name: a.name, held: Math.max(0, net[i]), owed: Math.max(0, -net[i]), last: a.lastMoved ?? "" },
    node: (
      <tr>
        <td>
          <Link href={`/payables/hundi/${a.id}`} style={{ color: "var(--link)", fontWeight: 500 }}>{a.name}</Link>
          <div className="subline">{a.code}{a.phone ? ` · ${a.phone}` : ""}</div>
        </td>
        <td className="r">{amount(net[i])}</td>
        <td className="r">{net[i] < -0.005 ? <strong>{money(-net[i])}</strong> : "—"}</td>
        <td>{a.lastMoved ? day(a.lastMoved) : <span className="page-sub">Never</span>}</td>
        <td className="tight" style={{ whiteSpace: "nowrap" }}>
          {post && <Link href={`/payables/hundi/give?agent=${a.id}`} className="btn tiny">Hand over</Link>}{" "}
          {post && net[i] > 0.005 && <Link href={`/payables/hundi/back?agent=${a.id}`} className="btn tiny ghost">Money back</Link>}
        </td>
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
        {post && (
          <div className="head-actions"><Link href="/payables/hundi/give" className="btn">Hand over</Link></div>
        )}
      </div>

      <div className="kpis">
        <div className="kpi">
          <span className="kpi-label">Held by agents</span>
          <span className="kpi-value">{money(held)}</span>
          <span className="kpi-note">{holding} {holding === 1 ? "agent" : "agents"} · yours, not yet paid to suppliers</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Owed to agents</span>
          <span className="kpi-value">{money(owed)}</span>
          <span className="kpi-note">{owing} {owing === 1 ? "agent" : "agents"} · paid suppliers before you paid them</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Agents</span>
          <span className="kpi-value">{agents.length}</span>
          <span className="kpi-note"><Link href="/partners/new?role=hundi" style={{ color: "var(--link)" }}>Add agent</Link></span>
        </div>
      </div>

      <section className="card">
        <div className="card-head">
          <h2>Agents</h2>
          {post && (
            <span className="actions">
              <Link href="/payables/pay" className="btn ghost">Agent paid a supplier</Link>
              <Link href="/payables/hundi/back" className="btn ghost">Money back</Link>
            </span>
          )}
        </div>
        <DataTable
          rows={rows}
          emptyLabel="No hundi agent yet. Add a partner with Hundi agent ticked."
          searchPlaceholder="Search agents…"
          defaultSort={{ key: "held", dir: "desc" }}
          columns={[
            { key: "name", label: "Agent", sortable: true },
            { key: "held", label: "Holds for you", sortable: true, align: "r" },
            { key: "owed", label: "You owe", sortable: true, align: "r" },
            { key: "last", label: "Last movement", sortable: true },
            { key: "actions", label: "" },
          ]}
        />
      </section>
    </>
  );
}
