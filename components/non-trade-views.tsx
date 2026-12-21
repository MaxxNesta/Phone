import Link from "next/link";
import { notFound } from "next/navigation";
import { todayLocal } from "@/lib/format";
import { money, sql } from "@/lib/db";
import { requirePermission } from "@/lib/auth";
import { can } from "@/lib/auth-core";
import { branchLocations, onlyMyLocations, reportBranches, seenLocations } from "@/lib/branch-scope";
import { getBranches } from "@/lib/queries";
import { nonTradeMovements, nonTradePeople, recordableAccounts } from "@/lib/non-trade";
import { nonTradeAction } from "@/lib/non-trade-actions";
import { PartnerTabs } from "@/components/partner-tabs";
import { BranchScope } from "@/components/branch-scope";
import { BranchFilter } from "@/components/branch-filter";
import { BalanceHero, PartnerCell } from "@/components/balance-hero";
import { DataTable, type DataRow } from "@/components/data-table";
import { HelpHint } from "@/components/help-hint";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { NonTradeForm, type NonTradeKind } from "@/components/non-trade-form";
import { positionText } from "@/lib/hundi-position";

/**
 * Other receivables and payables (0290): one list of Non-trade people, shown
 * as the Other tab of Receivables (what they owe us) and of Payables (what we
 * owe them), the same tabs and strip as the customer and supplier lists.
 */
type Side = "receivables" | "payables";
const day = (d: string) => new Date(d).toLocaleDateString("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });
const dash = (n: number) => (n > 0.005 ? money(n) : "—");

export async function NonTradeList({ side, sp }: { side: Side; sp: { show?: string; branch?: string } }) {
  const user = await requirePermission("accounting.view");
  const recv = side === "receivables";
  const [people, branches] = await Promise.all([branchLocations(sp.branch).then((l) => nonTradePeople(user.companyId, l)), reportBranches()]);
  // Net per person: one owing and owed at once (after a void) counts once, on its side.
  const all = people.map((p) => ({ ...p, net: p.receivable - p.payable }));
  const owesUs = all.filter((p) => p.net > 0.005), weOwe = all.filter((p) => p.net < -0.005);
  const show = sp.show === "all" ? "all" : sp.show === "owes" ? "owes" : sp.show === "owed" ? "owed" : recv ? "owes" : "owed";
  const list = show === "all" ? all : show === "owes" ? owesUs : weOwe;
  const post = can(user, "accounting.post");
  const base = `/${side}/other`;
  const keep = (v: string) => { const q = new URLSearchParams(); if (sp.branch) q.set("branch", sp.branch); q.set("show", v); return `${base}?${q}`; };
  const totalOwes = owesUs.reduce((s, p) => s + p.net, 0), totalOwed = weOwe.reduce((s, p) => s - p.net, 0);
  const entry = (kind: NonTradeKind, id?: string) => `${base}/new?kind=${kind}${id ? `&person=${id}` : ""}`;

  const rows: DataRow[] = list.map((p) => ({
    key: p.id,
    searchText: [p.name, p.code, p.phone].filter(Boolean).join(" "),
    sort: { name: p.name, owes: Math.max(0, p.net), owed: Math.max(0, -p.net), last: p.lastMoved ?? "" },
    node: (
      <tr>
        <td className="wrap"><Link href={`${base}/${p.id}`}><PartnerCell id={p.id} name={p.name} code={p.code} /></Link></td>
        <td className="r">{dash(p.net)}</td>
        <td className="r">{dash(-p.net)}</td>
        <td>{p.lastMoved ? day(p.lastMoved) : <span className="page-sub">Never</span>}</td>
        <td className="tight" style={{ whiteSpace: "nowrap" }}>
          {post && (p.net > 0.005
            ? <Link href={entry("receive", p.id)} className="btn tiny">Receive</Link>
            : p.net < -0.005 ? <Link href={entry("pay", p.id)} className="btn tiny">Pay</Link> : null)}{" "}
          <Link href={`${base}/${p.id}`} className="btn ghost tiny">Statement</Link>
        </td>
      </tr>
    ),
  }));

  return (
    <>
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">{owesUs.length} owe you · you owe {weOwe.length}</span>
          <h1>{recv ? "Receivables" : "Payables"}</h1>
          <BranchScope />
          <HelpHint>
            Money owed either way outside buying and selling: a loan to someone, a deposit, a bill a person paid for the shop.
            Each person is a partner marked Non-trade; what they owe is in Other Receivables and what you owe them in Other
            Payables, under their name. Paying someone clears what you owe them first; money from them clears what they owe first.
            Courier and carriage charges stay in Payable (Other), under {recv ? "Payables" : "the tab before this one"}.
          </HelpHint>
        </div>
        <PartnerTabs side={recv ? "CUSTOMER" : "SUPPLIER"} active="other" />
      </div>

      <div className="pl-strip-bar">
        <BranchFilter branches={branches} value={sp.branch} />
        {post && (
          <span className="pl-seg pl-exp pl-acts" style={{ marginLeft: "auto" }}>
            {recv ? <>
              <Link href={entry("receive")} className="pl-export">Receive money</Link>
              <Link href={entry("pay")} className="pl-ghost">Lend or pay out</Link>
              <Link href={entry("they-owe")} className="pl-ghost">Record owed to you</Link>
            </> : <>
              <Link href={entry("pay")} className="pl-export">Pay</Link>
              <Link href={entry("receive")} className="pl-ghost">Borrow or receive</Link>
              <Link href={entry("we-owe")} className="pl-ghost">Record you owe</Link>
            </>}
          </span>
        )}
      </div>

      <BalanceHero counted={false} noun="person" nouns="people" label={recv ? "Others owe us" : "We owe others"} total={recv ? totalOwes : totalOwed}
        bars={(recv ? owesUs : weOwe).map((p) => ({ id: p.id, name: p.name, code: p.code, v: Math.abs(p.net), n: 0 }))}
        cards={[
          recv ? { label: "We owe others", value: totalOwed, note: `${weOwe.length} ${weOwe.length === 1 ? "person" : "people"}`, href: "/payables/other" }
               : { label: "Others owe us", value: totalOwes, note: `${owesUs.length} ${owesUs.length === 1 ? "person" : "people"}`, href: "/receivables/other" },
          { label: "Net", value: Math.abs(totalOwes - totalOwed), tone: "plain", note: totalOwes >= totalOwed ? "owed to you overall" : "you owe overall" },
          { label: "People", value: all.length, tone: "plain", note: "Add a person", href: "/partners/new?role=non-trade" },
        ]} />

      <section className="pl-main bal2">
        <div className="pl-head">
          <div><h2>People</h2><p>Non-trade partners · open a row for the statement</p></div>
          <nav className="bal2-chips" aria-label="Show">
            {([["owes", "Owe you", owesUs.length], ["owed", "You owe", weOwe.length], ["all", "All", all.length]] as const).map(([v, label, n]) => (
              <Link key={v} href={keep(v)} className={show === v ? "on" : ""} aria-current={show === v ? "page" : undefined}>{label}<small>{n}</small></Link>
            ))}
          </nav>
        </div>
        <DataTable tableClassName="pl-table" rows={rows}
          emptyLabel={all.length ? "Nobody on this side right now" : "No Non-trade partner yet. Add a partner with Non-trade ticked."}
          searchPlaceholder="Search people…"
          defaultSort={{ key: recv ? "owes" : "owed", dir: "desc" }}
          columns={[
            { key: "name", label: "Person", sortable: true },
            { key: "owes", label: "Owes you", sortable: true, align: "r" },
            { key: "owed", label: "You owe", sortable: true, align: "r" },
            { key: "last", label: "Last movement", sortable: true },
            { key: "actions", label: "" },
          ]}
          footer={<tr><td>Total</td><td className="r">{money(list.reduce((s, p) => s + Math.max(0, p.net), 0))}</td>
            <td className="r">{money(list.reduce((s, p) => s + Math.max(0, -p.net), 0))}</td><td colSpan={2} /></tr>} />
      </section>
    </>
  );
}

/** What one movement was, in the person's terms. */
function what(m: { docType: string | null; amount: number; memo: string | null }) {
  if (m.docType === "CASH_VOUCHER" || m.docType === "BANK_VOUCHER") return m.amount >= 0 ? "Paid to them" : "Received from them";
  if (m.docType === "OPENING_BALANCE") return "Opening balance";
  return m.memo ?? (m.amount >= 0 ? "Owed by them" : "Owed to them");
}

/** One person: every movement with the running position, voided pairs left out. */
export async function NonTradePerson({ side, id }: { side: Side; id: string }) {
  const user = await requirePermission("accounting.view");
  const [p] = await sql`select id, code, name, phone from business_partner where id = ${id} and company_id = ${user.companyId} and is_non_trade`;
  if (!p) notFound();
  const all = await nonTradeMovements(user.companyId, id, await seenLocations());
  let run = 0;
  const moves = all.filter((m) => m.status !== "REVERSED" && !m.reversal).map((m) => ({ ...m, balance: (run += m.amount) }));
  const voided = all.length - moves.length;
  const now = moves.at(-1)?.balance ?? 0;
  const post = can(user, "accounting.post");
  const base = `/${side}/other`;
  const recv = side === "receivables";

  return (
    <div className="ie">
      <Breadcrumbs trail={[{ label: recv ? "Receivables" : "Payables", href: `/${side}` }, { label: recv ? "Other receivables" : "Other payables", href: base }, { label: p.name }]} />
      <header className="ie-title" style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <h1>{p.name} <HelpHint label="About this statement">Every movement on Other Receivables and Other Payables under {p.name}. Paid to them and amounts they came to owe add to what they owe you; money from them and amounts you came to owe take from it. Below zero, you owe them.</HelpHint></h1>
        <span className="page-sub">{[p.code, p.phone].filter(Boolean).join(" · ")}</span>
        {post && (
          <span style={{ marginLeft: "auto", display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Link href={`${base}/new?kind=receive&person=${p.id}`} className={`btn${now > 0.005 ? "" : " ghost"}`}>Receive</Link>
            <Link href={`${base}/new?kind=pay&person=${p.id}`} className={`btn${now < -0.005 ? "" : " ghost"}`}>Pay</Link>
            <Link href={`${base}/new?kind=they-owe&person=${p.id}`} className="btn ghost">Record owed to you</Link>
            <Link href={`${base}/new?kind=we-owe&person=${p.id}`} className="btn ghost">Record you owe</Link>
          </span>
        )}
      </header>

      <div className="kpis">
        <div className="kpi"><span className="kpi-label">{now < -0.005 ? "You owe" : "Owes you"}</span><span className="kpi-value">{money(Math.abs(now))}</span><span className="kpi-note">{positionText(now)}</span></div>
        <div className="kpi"><span className="kpi-label">Movements</span><span className="kpi-value">{moves.length}</span>{voided > 0 && <span className="kpi-note">{voided / 2} voided left out</span>}</div>
      </div>

      <section className="card">
        <div className="card-head"><h2>Statement</h2><span className="page-sub">oldest first</span></div>
        <div className="tablewrap">
          <table>
            <thead><tr><th>Date</th><th>Document</th><th>What</th><th className="r">Owes you more</th><th className="r">Owes you less</th><th className="r">Position</th></tr></thead>
            <tbody>
              {moves.map((m) => (
                <tr key={m.id}>
                  <td>{day(m.date)}</td>
                  <td className="code">{m.docId ? <Link href={`/documents/${m.docId}`} style={{ color: "var(--link)" }}>{m.docNo}</Link> : "—"}{m.reference && <div className="subline">{m.reference}</div>}</td>
                  <td>{what(m)}</td>
                  <td className="r">{m.amount > 0.005 ? money(m.amount) : ""}</td>
                  <td className="r">{m.amount < -0.005 ? money(-m.amount) : ""}</td>
                  <td className="r"><strong>{m.balance < -0.005 ? `you owe ${money(-m.balance)}` : money(m.balance)}</strong></td>
                </tr>
              ))}
              {moves.length === 0 && <tr><td colSpan={6} className="empty">Nothing recorded with {p.name} yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

const TITLES: Record<NonTradeKind, string> = {
  pay: "Pay a person", receive: "Receive from a person", "they-owe": "Record an amount owed to you", "we-owe": "Record an amount you owe",
};

/** The entry page: one docsheet, four kinds. */
export async function NonTradeEntry({ side, kind, person }: { side: Side; kind: string; person?: string }) {
  const user = await requirePermission("accounting.post");
  const k = (Object.keys(TITLES) as NonTradeKind[]).includes(kind as NonTradeKind) ? kind as NonTradeKind : side === "receivables" ? "receive" : "pay";
  const money_ = k === "pay" || k === "receive";
  const [people, branches, accounts] = await Promise.all([
    seenLocations().then((seen) => nonTradePeople(user.companyId, seen)),
    getBranches(user.companyId).then((b) => onlyMyLocations(b as unknown as { id: string; code: string; name: string }[])),
    money_
      ? sql`select id, code, name from account where company_id = ${user.companyId} and is_active and is_postable and is_cash_account and currency is null
             order by is_bank_account, code` as unknown as Promise<{ id: string; code: string; name: string }[]>
      : recordableAccounts(user.companyId),
  ]);
  const base = `/${side}/other`;
  return (
    <div className="ie">
      <Breadcrumbs trail={[{ label: side === "receivables" ? "Receivables" : "Payables", href: `/${side}` },
        { label: side === "receivables" ? "Other receivables" : "Other payables", href: base }, { label: TITLES[k] }]} />
      <header className="ie-title"><h1>{TITLES[k]}</h1></header>
      {people.length === 0 ? (
        <p className="page-sub">No Non-trade partner yet. <Link href="/partners/new?role=non-trade" style={{ color: "var(--link)" }}>Add one</Link> first.</p>
      ) : (
        <NonTradeForm action={nonTradeAction} kind={k} back={side}
          people={people.map((p) => ({ id: p.id, name: p.name, net: p.receivable - p.payable }))}
          accounts={accounts.map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }))}
          branches={branches.map((b) => ({ id: b.id, label: `${b.code} · ${b.name}` }))}
          initialPersonId={person} today={todayLocal()} />
      )}
    </div>
  );
}
