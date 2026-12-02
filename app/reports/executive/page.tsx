import { ExecMarkets } from "@/components/exec-markets";
import { getMarkets } from "@/lib/markets";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { getCompany, getHealth } from "@/lib/queries";
import { currentUser } from "@/lib/auth";
import { homeFor } from "@/lib/auth-core";
import { seenLocations } from "@/lib/branch-scope";
import { hasModule, planIncludes } from "@/lib/plans";
import { money } from "@/lib/format";
import { resolvePeriod } from "@/lib/period";
import { executiveData, type Pl } from "@/lib/executive";
import { getRatioOverview } from "@/lib/financial-ratios";
import { ExecRatios } from "@/components/exec-ratios";
import { Suspense } from "react";
import { staleClearing, CLEARING_STALE_DAYS } from "@/lib/landed-cost-queries";
import { ExecTabs } from "@/components/exec-tabs";
import { ExecSankey } from "@/components/exec-sankey";
import { ShellUser } from "@/components/shell-user";
import { jakarta } from "@/components/me3-view";
import { ExecPaneSkeleton } from "@/components/exec-skeleton";
import { TickRing, DotGrid, MonthColumns, MonthStrip, BusyDots, TrackBar, CashCycle, dayScale } from "@/components/exec-space";

/** Three significant figures, as the big numbers read: 3.21B, 56.6M, 368M. */
const short = (n: number) => { const a = Math.abs(n), u = a >= 1e9 ? [1e9, "B"] as const : a >= 1e6 ? [1e6, "M"] as const : a >= 1e4 ? [1e3, "K"] as const : null;
  const v = u ? n / u[0] : 0; return u ? `${Math.abs(v) >= 999.5 ? v.toFixed(0) : v.toPrecision(3)}${u[1]}` : Math.round(n).toLocaleString("en-US"); };

const gp = (p: Pl) => p.rev - p.cogs;
const net = (p: Pl) => p.rev - p.cogs - p.exp;
const pctOf = (part: number, whole: number) => (whole ? (part / whole) * 100 : null);
const pct = (part: number, whole: number) => { const v = pctOf(part, whole); return v == null ? "—" : `${v.toFixed(1)}%`; };
const clamp = (v: number) => Math.max(0, Math.min(100, v));
/** The change on the period before, as a chip: "+27%", "−21%". */
function change(now: number, before: number) {
  if (!before) return null;
  const c = ((now - before) / Math.abs(before)) * 100;
  return { up: c >= 0, text: `${c >= 0 ? "+" : "−"}${Math.abs(c).toFixed(0)}%` };
}
const monthShort = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });
const monthLong = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

const TABS = [["overview", "Overview"], ["profit", "Profit"], ["cash", "Working capital"], ["branches", "Branches"], ["markets", "Markets"], ["ratios", "Ratios"]] as const;
type Tab = (typeof TABS)[number][0];
const SPANS = [["1m", "1M"], ["3m", "3M"], ["6m", "6M"], ["12m", "12M"]] as const;
const DAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const hourName = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "am" : "pm"}`;

/**
 * The owner's page (Management Reports add-on), as a space of its own like HR
 * and Logistics (2026-12-02): the space shell in cobalt (app/executive.css),
 * the ERP chrome hidden while it shows. Is the business making money, where
 * is the cash, what is owed both ways, which branch carries it, where it sold,
 * how the ratios read. Profit is the general ledger's, so it agrees with the
 * income statement. One loader, its queries in parallel, none per row; the
 * markets map and the ratios stream in behind the rest.
 */
export default async function Executive({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const [company, user] = await Promise.all([getCompany(), currentUser()]);
  if (!company) return <div className="empty">No company found.</div>;
  const n = await getTranslations("nav");

  const brand = (
    <Link href="/reports/executive" className="hrx-brand" aria-label={`${company.name} Executive`} title={company.name}>
      <span className="hrx-mark" aria-hidden="true">M</span>
      <span className="hrx-brand-hr" aria-hidden="true">Executive</span>
    </Link>
  );
  const right = (
    <>
      <Link href={user ? homeFor(user) : "/"} className="hrx-back" aria-label={n("backToErp")} title={n("backToErp")}>{n("back")}</Link>
      <ShellUser compact />
    </>
  );
  const shell = (body: React.ReactNode) => <div className={`hrx-shell exc ${jakarta.variable}`}>{body}</div>;
  const notice = (text: string) => shell(<>
    <header className="hrx-top noprint">{brand}<div className="hrx-right">{right}</div></header>
    <main className="hrx-main"><section className="hrx-hello"><div><h1>Executive</h1><p className="ex-sub">{text}</p></div></section></main>
  </>);
  if (!hasModule(company, "management")) {
    return notice("Management Reports is an add-on for the Standard and Advanced packages. Turn it on under Settings, Package and modules.");
  }
  // Company totals are everyone's figures: shown only to someone who sees every branch.
  if (await seenLocations()) return notice("This page covers the whole company, so it needs access to every branch.");

  const tab: Tab = TABS.find(([k]) => k === sp.tab)?.[0] ?? "overview";
  const period = resolvePeriod(sp.p ?? "1m");
  const landed = hasModule(company, "landed_cost");
  const [d, health, clearing] = await Promise.all([executiveData(company.id, period.from, period.to), getHealth(company.id),
    landed ? staleClearing(company.id) : Promise.resolve({ n: 0, total: 0 })]);

  const P = d.now, rev = P.rev, g = gp(P), nt = net(P);
  const gm = pctOf(g, rev), nm = pctOf(nt, rev);
  const onTime = d.ar > 0 ? 100 * (1 - d.arOverdue / d.ar) : 100;
  const cover = d.ap > 0 ? d.cash / d.ap : null;
  const growth = d.before.rev ? ((rev - d.before.rev) / d.before.rev) * 100 : null;
  const scores = [
    { label: "Gross margin", score: clamp(((gm ?? 0) / 40) * 100) },
    { label: "Net margin", score: clamp(((nm ?? 0) / 20) * 100) },
    { label: "Growth", score: growth == null ? 50 : clamp(50 + growth) },
    { label: "Cash cover", score: cover == null ? (d.cash > 0 ? 100 : 50) : clamp((cover / 1.5) * 100) },
    { label: "Collections", score: clamp(onTime) },
    { label: "Stock turn", score: d.days.dio == null ? 50 : clamp(((180 - d.days.dio) / 150) * 100) },
  ];
  const health100 = Math.round(scores.reduce((t, s) => t + s.score, 0) / scores.length);
  const healthWord = health100 >= 70 ? "healthy" : health100 >= 40 ? "fair" : "weak";

  type Issue = { href: string; chip: string; tone: "bad" | "wait"; label: string; value?: string };
  const issues = [
    d.arOverdueN > 0 && { href: "/finance/aging", chip: "Overdue", tone: "bad", label: `${d.arOverdueN} invoice${d.arOverdueN === 1 ? "" : "s"} overdue`, value: short(d.arOverdue) },
    d.apDue7 > 0 && { href: "/payables", chip: "7 days", tone: "wait", label: "Due to suppliers", value: short(d.apDue7) },
    d.negativeLines > 0 && { href: "/inventory/negative-stock", chip: "Stock", tone: "bad", label: `${d.negativeLines} line${d.negativeLines === 1 ? "" : "s"} below zero` },
    health.trialBalance !== 0 && { href: "/ledger", chip: "Books", tone: "bad", label: "Trial balance off", value: money(health.trialBalance) },
    health.unbalanced > 0 && { href: "/finance/journal", chip: "Books", tone: "bad", label: `${health.unbalanced} entr${health.unbalanced === 1 ? "y" : "ies"} unbalanced` },
    clearing.n > 0 && { href: "/purchases/landed-cost-clearing", chip: `${CLEARING_STALE_DAYS}+ days`, tone: "wait", label: "Import bills in clearing", value: short(clearing.total) },
    health.inventoryBreaks > 0 && { href: "/finance/inventory-cogs", chip: "Stock", tone: "bad", label: `Stock and ledger differ in ${health.inventoryBreaks} place${health.inventoryBreaks === 1 ? "" : "s"}` },
  ].filter(Boolean) as Issue[];
  const attention = (
    <div className="ex-issues">
      {issues.length === 0
        ? <div className="ex-issue"><span className="hrx-chip ok">OK</span><span>Books balance, nothing overdue</span></div>
        : issues.map((i) => (
          <Link key={i.label} href={i.href} className="ex-issue"><span className={`hrx-chip ${i.tone}`}>{i.chip}</span><span>{i.label}</span>{i.value && <b>{i.value}</b>}</Link>
        ))}
    </div>
  );

  const rc = change(rev, d.before.rev), gc = change(g, gp(d.before));
  const chip = (c: { up: boolean; text: string } | null) => c ? <em className={c.up ? undefined : "down"}>{c.text}</em> : null;
  const head = (value: React.ReactNode, label: string, extra?: React.ReactNode) => <div><b>{value}{extra}</b><span>{label}</span></div>;
  const hello = (title: React.ReactNode, sub: React.ReactNode, heads: React.ReactNode) => (
    <section className="hrx-hello ex-hello">
      <div><h1>{title}</h1><p className="ex-sub">{sub}</p></div>
      <div className="hrx-heads">{heads}</div>
    </section>
  );
  const card = (title: React.ReactNode, aside: React.ReactNode, body: React.ReactNode, cls = "") => (
    <article className={`hrx-card ${cls}`}>
      <div className="hrx-cardhead"><span className="hrx-h2">{title}</span>{aside != null && <span className="hrx-sub">{aside}</span>}</div>
      {body}
    </article>
  );

  const trend = d.trend;
  const inPeriod = (m: string) => m >= period.from.slice(0, 7) && m < period.to.slice(0, 7);
  const traded = [...trend].reverse().filter((m) => m.rev || m.cogs || m.exp);
  const profitTable = traded.length === 0 ? <p className="hrx-sub">No trade in the last 12 months.</p> : (
    <div className="ex-tablewrap"><table className="ex-table">
      <thead><tr><th>Month</th><th className="r">Revenue</th><th className="r">Gross profit</th><th className="r">Margin</th><th className="r">Net profit</th></tr></thead>
      <tbody>{traded.slice(0, 12).map((m) => (
        <tr key={m.month}><td>{monthLong(m.month)}</td><td className="r">{short(m.rev)}</td><td className="r">{short(gp(m))}</td>
          <td className="r">{pct(gp(m), m.rev)}</td><td className={`r${net(m) < 0 ? " neg" : ""}`}>{short(net(m))}</td></tr>
      ))}</tbody>
    </table></div>
  );

  // ---------------------------------------------------------------- Overview
  const top = Math.max(0, ...d.hours.map((h) => h.sales));
  const peaks = d.hours.filter((h) => h.sales === top && top > 0);
  const totalSales = d.hours.reduce((t, h) => t + h.sales, 0);
  const overview = (
    <>
      {hello(
        rev === 0 ? <>No sales in {period.phrase}</>
          : nt >= 0 ? <><strong>{short(nt)}</strong> profit {period.sentence}</>
          : <><strong className="neg">{short(-nt)}</strong> lost {period.sentence}</>,
        rev === 0 ? "Nothing was posted in this period" : nt >= 0 ? `${nm!.toFixed(1)} kyat kept from every 100 sold` : `After ${short(P.exp)} of expenses`,
        <>{head(short(rev), "Revenue", chip(rc))}{head(short(g), "Gross profit", chip(gc))}{head(short(d.cash), "Cash and bank")}{head(short(d.ar), "Customers owe")}</>,
      )}
      <div className="ex-grid4">
        <article className="hrx-card ex-hero">
          <div className="hrx-cardhead"><span className="hrx-h2">{nt >= 0 ? "Net profit" : "Net loss"}</span>
            <Link href="/finance/income-statement" className="hrx-go" aria-label="Open the income statement">↗</Link></div>
          <div className="ex-big">{short(Math.abs(nt)).replace(/[A-Z]$/, "")}<span>{short(Math.abs(nt)).match(/[A-Z]$/)?.[0] ?? ""} MMK</span></div>
          <div className="ex-chips"><span>Margin {nm == null ? "—" : `${nm.toFixed(1)}%`}</span><span>Expenses {short(P.exp)}</span></div>
          <MonthStrip months={trend.map((m) => ({ label: monthShort(m.month), v: net(m), now: inPeriod(m.month), title: `${monthLong(m.month)}: ${short(net(m))}` }))} />
        </article>
        {card("Business health", "out of 100", <>
          <TickRing value={health100} max={100}><b>{health100}</b><span>{healthWord}</span></TickRing>
          <div className="ex-scores">{scores.map((s) => <div key={s.label}>{s.label} <b>{Math.round(s.score)}</b></div>)}</div>
        </>)}
        {card("Revenue and gross profit", "12 months", <>
          <div className="ex-legend"><span><i />Revenue <b>{short(rev)}</b></span><span><i className="b" />Gross profit <b>{short(g)}</b></span></div>
          <MonthColumns months={trend.map((m) => ({ label: monthShort(m.month).slice(0, 1), a: m.rev, b: gp(m), title: `${monthLong(m.month)}: ${short(m.rev)} / ${short(gp(m))}` }))} />
        </>)}
        {card("Needs attention", issues.length || null, attention)}
      </div>
      <div className="ex-split">
        {card("When the shop is busy", "Weekday × hour", <>
          <BusyDots cells={d.hours} />
          {totalSales > 0 && <div className="ex-chips light"><span>{totalSales} sales</span>
            {peaks.length === 1 && <><span>Peak {DAY_SHORT[peaks[0].dow - 1]} {hourName(peaks[0].hour)}</span><span>{top} in that hour</span></>}</div>}
        </>)}
        <div className="ex-side">
          {card("Margins and cover", null, <div className="ex-bars">
            <TrackBar label="Gross margin" value={gm == null ? "—" : `${gm.toFixed(1)}%`} share={(gm ?? 0) / 40} />
            <TrackBar label="Net margin" value={nm == null ? "—" : `${nm.toFixed(1)}%`} share={(nm ?? 0) / 20} />
            <TrackBar label="Paid on time" value={d.ar > 0 ? `${onTime.toFixed(0)}%` : "—"} share={onTime / 100} />
            <TrackBar label="Cash cover" value={cover == null ? "—" : `${cover.toFixed(2)}×`} share={(cover ?? 0) / Math.max(2, Math.ceil((cover ?? 0) * 1.25 * 2) / 2)} />
          </div>)}
          {card("Profit by month", "MMK", profitTable)}
        </div>
      </div>
    </>
  );

  // ------------------------------------------------------------------ Profit
  const keptDots = rev > 0 ? Math.max(0, Math.round(((nm ?? 0) / 100) * 200)) : 0;
  const expDots = rev > 0 ? Math.min(200 - keptDots, Math.round((P.exp / rev) * 200)) : 0;
  const costDots = 200 - keptDots - expDots;
  const shown = d.expenses.slice(0, 4), otherExp = P.exp - shown.reduce((t, e) => t + e.amount, 0);
  const expRows = [...shown.map((e) => ({ name: e.name, v: e.amount })), ...(otherExp > 0.5 ? [{ name: "Other expenses", v: otherExp }] : [])];
  const expMax = Math.max(0, ...expRows.map((e) => e.v));
  const profit = (
    <>
      {hello(
        rev === 0 ? <>No sales in {period.phrase}</> : nt >= 0 ? <><strong>{short(nt)}</strong> kept from {short(rev)} sold</> : <><strong className="neg">{short(-nt)}</strong> lost on {short(rev)} sold</>,
        rev === 0 ? "Nothing was posted in this period" : `${Math.round((P.cogs / rev) * 100)} of every 100 kyat pays for the goods`,
        <>{head(short(rev), "Revenue")}{head(short(g), "Gross profit", gm == null ? null : <em>{gm.toFixed(1)}%</em>)}{head(short(P.exp), "Expenses")}
          {head(short(nt), nt >= 0 ? "Net profit" : "Net loss", nm == null ? null : <em className={nt < 0 ? "down" : undefined}>{nm.toFixed(1)}%</em>)}</>,
      )}
      <div className="ex-grid3">
        <article className="hrx-card ex-hero">
          <div className="hrx-cardhead"><span className="hrx-h2">Every 100 kyat sold</span><span className="hrx-sub">one dot = 0.5 kyat</span></div>
          {rev > 0 ? <DotGrid cost={costDots} exp={expDots} kept={keptDots} /> : <p className="hrx-sub">No sales yet.</p>}
          <div className="ex-key"><span><i className="cost" />Cost {rev ? ((P.cogs / rev) * 100).toFixed(1) : "—"}</span>
            <span><i className="exp" />Expenses {rev ? ((P.exp / rev) * 100).toFixed(1) : "—"}</span>
            <span><i className="keep" />{nt >= 0 ? "Kept" : "Lost"} {nm == null ? "—" : Math.abs(nm).toFixed(1)}</span></div>
        </article>
        {card("Where the money went", period.label, <>
          <ExecSankey rev={rev} cogs={P.cogs} exp={P.exp} />
          <div className="ex-key light"><span><i className="keep" />Kept</span><span><i className="out" />Paid out</span></div>
        </>, "span2")}
      </div>
      <div className="ex-grid2p">
        {card("Largest expenses", short(P.exp), expRows.length === 0 ? <p className="hrx-sub">No expenses were posted in this period.</p>
          : <div className="ex-bars">{expRows.map((e) => <TrackBar key={e.name} label={e.name} value={short(e.v)} share={expMax ? e.v / expMax : 0} />)}</div>)}
        {card("Profit by month", "MMK", <>
          {profitTable}
          <p className="ex-links"><Link href="/finance/income-statement">Income statement</Link>{planIncludes(company.plan, "financial_ratios") && <Link href="/reports/financial-ratios">Financial ratios</Link>}</p>
        </>)}
      </div>
    </>
  );

  // --------------------------------------------------------- Working capital
  const { dso, dio, dpo, ccc } = d.days;
  const scale = dayScale(dso, dio, dpo);
  const coverMax = Math.max(2, Math.ceil((cover ?? 0) * 1.25 * 2) / 2);
  const owedMax = Math.max(d.ar, d.ap);
  const cash = (
    <>
      {hello(
        ccc == null ? <>Not enough trading yet</> : Math.round(ccc) === 0 ? <>Cash comes back <strong>as it goes out</strong></>
          : ccc > 0 ? <>Cash is tied up for <strong>{Math.round(ccc)} days</strong></> : <>Suppliers carry the stock <strong>{Math.round(-ccc)} days</strong></>,
        ccc == null ? "The cash cycle needs three months of sales and purchases" : ccc >= 0 ? "From paying for stock to being paid for it" : "Customers pay before the suppliers are paid",
        <>{head(short(d.ar), "Customers owe")}{head(short(d.ap), "We owe suppliers")}{head(short(d.stock), "Stock")}{head(short(d.cash), "Cash and bank")}</>,
      )}
      <div className="ex-grid3">
        <article className="hrx-card ex-hero span2">
          <div className="hrx-cardhead"><span className="hrx-h2">The cash cycle</span><span className="hrx-sub">last 3 months&apos; pace</span></div>
          {dso != null && dio != null && dpo != null ? <>
            <CashCycle dio={dio} dso={dso} dpo={dpo} />
            <div className="ex-chips"><span>{Math.round(dio)} + {Math.round(dso)} − {Math.round(dpo)} = {Math.round(ccc ?? 0)} days</span></div>
          </> : <p className="ex-hero-sub">There is not enough trading yet to measure how long cash is tied up.</p>}
        </article>
        {card("Owed both ways", null, <>
          <div className="ex-bars">
            <TrackBar label="Customers owe us" value={short(d.ar)} share={owedMax ? d.ar / owedMax : 0} />
            <TrackBar label="We owe suppliers" value={short(d.ap)} share={owedMax ? d.ap / owedMax : 0} tone="bad" />
          </div>
          {attention}
        </>)}
      </div>
      <div className="ex-grid4 ex-rings">
        {card("Customers pay in", `of ${scale} days`, <TickRing small ticks={48} value={dso ?? 0} max={scale}><b>{dso == null ? "—" : Math.round(dso)}</b><span>days</span></TickRing>)}
        {card("Stock sits for", `of ${scale} days`, <TickRing small ticks={48} value={dio ?? 0} max={scale}><b>{dio == null ? "—" : Math.round(dio)}</b><span>days</span></TickRing>)}
        {card("We pay in", `of ${scale} days`, <TickRing small ticks={48} value={dpo ?? 0} max={scale}><b>{dpo == null ? "—" : Math.round(dpo)}</b><span>days</span></TickRing>)}
        {card("Cash cover", `of ${coverMax}×`, <TickRing small ticks={48} value={cover ?? 0} max={coverMax}><b className="long">{cover == null ? "—" : `${cover.toFixed(2)}×`}</b><span>of payables</span></TickRing>)}
      </div>
    </>
  );

  // ---------------------------------------------------------------- Branches
  const brs = [...d.branches].sort((a, b) => b.pl.rev - a.pl.rev);
  const lead = brs[0];
  const unassigned = d.unassigned && (d.unassigned.rev || d.unassigned.exp) ? d.unassigned : null;
  const branchFacts = (b: { pl: Pl; stock: number }) => (
    <div className="ex-tablewrap"><table className="ex-table"><tbody>
      <tr><td>Revenue</td><td className="r">{money(b.pl.rev)}</td></tr>
      <tr><td>Gross profit</td><td className="r">{money(gp(b.pl))}</td></tr>
      <tr><td>Margin</td><td className="r">{pct(gp(b.pl), b.pl.rev)}</td></tr>
      <tr><td>Net profit</td><td className={`r${net(b.pl) < 0 ? " neg" : ""}`}>{money(net(b.pl))}</td></tr>
      <tr><td>Stock</td><td className="r">{money(b.stock)}</td></tr>
    </tbody></table></div>
  );
  const branchHero = (b: (typeof brs)[number]) => (
    <article className="hrx-card ex-hero">
      <div className="hrx-cardhead"><span className="hrx-h2">{b.name}</span><span className="hrx-sub">{b.code}</span></div>
      <div className="ex-big">{short(b.pl.rev).replace(/[A-Z]$/, "")}<span>{short(b.pl.rev).match(/[A-Z]$/)?.[0] ?? ""} revenue</span></div>
      <div className="ex-htrack"><i style={{ width: `${rev ? Math.min(100, (b.pl.rev / rev) * 100) : 0}%` }} /></div>
      <p className="ex-hero-sub">{rev ? `${Math.round((b.pl.rev / rev) * 100)}% of company sales` : "No sales in this period"}</p>
    </article>
  );
  const branches = brs.length <= 1 ? (
    <>
      {hello(<>One branch carries <strong>all sales</strong></>, `${lead?.name ?? "No branch"}, ${period.label}`,
        <>{head(brs.length, "Branches")}{head(short(rev), "Revenue")}{head(short(nt), "Net profit")}{head(short(d.stock), "Stock")}</>)}
      {lead && <div className="ex-grid2b">{branchHero(lead)}{card(lead.name, "MMK", branchFacts(lead))}</div>}
    </>
  ) : (
    <>
      {hello(<><strong>{lead.name}</strong> brings in {rev ? Math.round((lead.pl.rev / rev) * 100) : 0}% of sales</>, `${brs.length} branches, ${period.label}`,
        <>{head(brs.length, "Branches")}{head(short(rev), "Revenue")}{head(short(nt), "Net profit")}{head(short(d.stock), "Stock")}</>)}
      <div className="ex-grid2b">
        {branchHero(lead)}
        {card("Side by side", "MMK", (
          <div className="ex-tablewrap"><table className="ex-table">
            <thead><tr><th>Branch</th><th className="r">Revenue</th><th className="r">Margin</th><th className="r">Net</th><th className="r">Stock</th></tr></thead>
            <tbody>
              {brs.map((b) => <tr key={b.id}><td>{b.name}</td><td className="r">{short(b.pl.rev)}</td><td className="r">{pct(gp(b.pl), b.pl.rev)}</td>
                <td className={`r${net(b.pl) < 0 ? " neg" : ""}`}>{short(net(b.pl))}</td><td className="r">{short(b.stock)}</td></tr>)}
              {unassigned && <tr className="quiet"><td>Company-wide</td><td className="r">{short(unassigned.rev)}</td><td className="r" /><td className="r">{short(net(unassigned))}</td><td className="r" /></tr>}
            </tbody>
            <tfoot><tr><td>Company</td><td className="r">{short(rev)}</td><td className="r">{pct(g, rev)}</td><td className={`r${nt < 0 ? " neg" : ""}`}>{short(nt)}</td><td className="r">{short(d.stock)}</td></tr></tfoot>
          </table></div>
        ))}
      </div>
      <div className="ex-grid2p even">
        {card("Revenue by branch", period.label, <div className="ex-bars">{brs.map((b) => <TrackBar key={b.id} label={b.name} value={short(b.pl.rev)} share={lead.pl.rev ? b.pl.rev / lead.pl.rev : 0} />)}</div>)}
        {card("Net profit by branch", period.label, (() => {
          const m = Math.max(0, ...brs.map((b) => Math.abs(net(b.pl))));
          return <div className="ex-bars">{[...brs].sort((a, b) => net(b.pl) - net(a.pl)).map((b) => <TrackBar key={b.id} label={b.name} value={short(net(b.pl))} share={m ? Math.abs(net(b.pl)) / m : 0} tone={net(b.pl) < 0 ? "bad" : undefined} />)}</div>;
        })())}
      </div>
    </>
  );

  return shell(
    <ExecTabs brand={brand} right={right} initial={tab} period={period.key}
      spans={SPANS.map(([key, label]) => ({ key, label }))}
      tabs={[
        { id: "overview", label: "Overview", content: overview },
        { id: "profit", label: "Profit", content: profit },
        { id: "cash", label: "Working capital", content: cash },
        { id: "branches", label: "Branches", content: branches },
        { id: "markets", label: "Markets", content: (
          /* Where the money came from, on a map: streamed in like the ratios. Its own
             component (the township fly-in) inside .xd for its tokens, re-skinned in CSS. */
          <div className="xd ex-mk">
            <Suspense fallback={<ExecPaneSkeleton kind="map" label="Drawing the map" />}>
              <MarketsPane co={company.id} from={period.from} to={period.to} label={period.label} />
            </Suspense>
          </div>
        ) },
        { id: "ratios", label: "Ratios", content: (
          /* The ratios read the whole ledger once (balances need every line
             since the start), so they stream in after the rest of the page. */
          <Suspense fallback={<ExecPaneSkeleton kind="ratios" label="Reading the ledger for the ratios" />}>
            <RatiosPane co={company.id} from={period.from} to={period.to} phrase={period.phrase} fullReport={planIncludes(company.plan, "financial_ratios")} />
          </Suspense>
        ) },
      ]}
    />,
  );
}

async function MarketsPane({ co, from, to, label }: { co: string; from: string; to: string; label: string }) {
  return <ExecMarkets data={await getMarkets(co, from, to)} period={label} />;
}

async function RatiosPane({ co, from, to, phrase, fullReport }: { co: string; from: string; to: string; phrase: string; fullReport: boolean }) {
  const r = await getRatioOverview(co, from, to);
  return <ExecRatios now={r.current} before={r.previous} months={r.months} from={from} to={to} phrase={phrase} fullReport={fullReport}
    spanMonths={Math.round((Date.parse(to) - Date.parse(from)) / (30.44 * 86_400_000))} />;
}
