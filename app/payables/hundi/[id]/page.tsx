import Link from "next/link";
import { notFound } from "next/navigation";
import { sql, money } from "@/lib/db";
import { requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { can } from "@/lib/auth-core";
import { hundiMovements, type HundiMovement } from "@/lib/hundi";
import { hundiPosition } from "@/lib/hundi-position";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { HelpHint } from "@/components/help-hint";

export const metadata = { title: "Hundi agent" };

const day = (d: string) => new Date(d).toLocaleDateString("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });
const sides = (net: number) => ({ held: Math.max(0, net), owed: Math.max(0, -net) });

/** What one movement was, in the agent's terms. */
function what(m: HundiMovement) {
  if (m.docType === "SUPPLIER_PAYMENT") return `Paid ${m.supplier ?? "a supplier"}`;
  if (m.docType === "CASH_VOUCHER" || m.docType === "BANK_VOUCHER") return m.amount >= 0 ? "Handed over" : "Money back";
  return m.memo ?? "Journal";
}

/** One hundi agent: every hand-over, supplier it paid and money back, with the running position. */
export default async function HundiAgentPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission("accounting.view");
  const { id } = await params;
  const [agent] = await sql`
    select id, code, name, phone from business_partner where id = ${id} and company_id = ${user.companyId} and is_hundi`;
  if (!agent) notFound();
  const all = await hundiMovements(user.companyId, id, await seenLocations());
  // A voided document and its void cancel out: leave both out and run the position over the rest.
  let run = 0;
  const moves = all.filter((m) => m.status !== "REVERSED" && !m.reversal).map((m) => ({ ...m, balance: (run += m.amount) }));
  const voided = all.length - moves.length;
  const live = moves;
  const given = live.filter((m) => m.amount > 0).reduce((s, m) => s + m.amount, 0);
  const paid = live.filter((m) => m.docType === "SUPPLIER_PAYMENT").reduce((s, m) => s - m.amount, 0);
  const back = live.filter((m) => m.amount < 0 && m.docType !== "SUPPLIER_PAYMENT").reduce((s, m) => s - m.amount, 0);
  const now = moves.at(-1)?.balance ?? 0;
  const post = can(user, "accounting.post");

  return (
    <div className="ie">
      <Breadcrumbs trail={[{ label: "Payables", href: "/payables" }, { label: "Hundi agents", href: "/payables/hundi" }, { label: agent.name }]} />
      <header className="ie-title" style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <h1>{agent.name} <HelpHint label="About this agent">Every movement on Hundi Advance and Hundi Payable under {agent.name}. Handed over adds to what the agent holds; a supplier it paid and money back take from it. Below zero, you owe the agent.</HelpHint></h1>
        <span className="page-sub">{[agent.code, agent.phone].filter(Boolean).join(" · ")}</span>
        {post && (
          <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
            {now > 0.005 && <Link href={`/payables/hundi/back?agent=${agent.id}`} className="btn ghost">Money back</Link>}
            <Link href={`/payables/hundi/give?agent=${agent.id}`} className="btn">Hand over</Link>
          </span>
        )}
      </header>

      <div className="kpis">
        <div className="kpi"><span className="kpi-label">{now < -0.005 ? "You owe" : "Holds for you"}</span><span className="kpi-value">{money(Math.abs(now))}</span><span className="kpi-note">{hundiPosition(sides(now))}</span></div>
        <div className="kpi"><span className="kpi-label">Handed over</span><span className="kpi-value">{money(given)}</span><span className="kpi-note">fees not included</span></div>
        <div className="kpi"><span className="kpi-label">Paid to suppliers</span><span className="kpi-value">{money(paid)}</span><span className="kpi-note">{live.filter((m) => m.docType === "SUPPLIER_PAYMENT").length} payments</span></div>
        <div className="kpi"><span className="kpi-label">Money back</span><span className="kpi-value">{money(back)}</span></div>
      </div>

      <section className="card">
        <div className="card-head"><h2>Movements</h2><span className="page-sub">oldest first{voided > 0 ? ` · ${voided / 2} voided ${voided === 2 ? "document" : "documents"} left out` : ""}</span></div>
        <div className="tablewrap">
          <table>
            <thead><tr><th>Date</th><th>Document</th><th>What</th><th className="r">In</th><th className="r">Out</th><th className="r">Position</th></tr></thead>
            <tbody>
              {moves.map((m) => (
                  <tr key={m.id}>
                    <td>{day(m.date)}</td>
                    <td className="code">{m.docId ? <Link href={`/documents/${m.docId}`} style={{ color: "var(--link)" }}>{m.docNo}</Link> : "—"}{m.reference && <div className="subline">{m.reference}</div>}</td>
                    <td>{what(m)}</td>
                    <td className="r">{m.amount > 0.005 ? money(m.amount) : ""}</td>
                    <td className="r">{m.amount < -0.005 ? money(-m.amount) : ""}</td>
                    <td className="r"><strong>{m.balance < -0.005 ? `owe ${money(-m.balance)}` : money(m.balance)}</strong></td>
                  </tr>
              ))}
              {moves.length === 0 && <tr><td colSpan={6} className="empty">Nothing handed to {agent.name} yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
