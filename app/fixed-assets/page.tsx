import Link from "next/link";
import { HelpHint } from "@/components/help-hint";
import { canPostFa } from "@/lib/fa-access";
import { Landmark, AlertTriangle, Plus, ArrowRight, ArrowUpRight, Package } from "lucide-react";
import { requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { faOverview } from "@/lib/fa-overview";
import { unregisteredPurchases } from "@/lib/fa-reconcile";
import { Breadcrumbs } from "@/components/breadcrumbs";

export const metadata = { title: "Fixed Assets" };

const kyat = (u: bigint) => Number(u / 10_000n).toLocaleString("en-US");
/** 75,972,075 → 75.97M; 480,000 → 480K. */
const short = (n: number) => n >= 1e6 ? { v: (n / 1e6).toFixed(2), u: "M" } : n >= 1e3 ? { v: (n / 1e3).toFixed(n >= 1e5 ? 0 : 1), u: "K" } : { v: String(Math.round(n)), u: "" };
const shortU = (u: bigint) => short(Number(u / 10_000n));
const monthName = (m: string, style: "short" | "long" = "short") =>
  new Date(`${m}-01T00:00:00Z`).toLocaleString("en-GB", { month: style, timeZone: "UTC" });
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const SOURCE: Record<string, string> = { PURCHASE_INVOICE: "on credit", CASH_VOUCHER: "cash", BANK_VOUCHER: "bank", JOURNAL_VOUCHER: "journal" };

/** A card with a notched corner and its round arrow sitting in the notch. */
function Notch({ href, label, title, tone, children }: { href: string; label: string; title?: string; tone?: "warn" | "bad" | "blue"; children: React.ReactNode }) {
  return (
    <div className={`fpx-cell${tone ? ` ${tone}` : ""}`} title={title}>
      <Link href={href} className="fpx-card">{children}</Link>
      <Link href={href} className="fpx-go" aria-label={label}><ArrowUpRight size={15} aria-hidden="true" /></Link>
    </div>
  );
}

/**
 * The asset subledger at a glance: what is held, what it cost, what the
 * ledger has written off, what is due and what would stop it posting. Every
 * figure is read from the register and the posted journals.
 *
 * Portfolio look (2026-12-10, owner): notched cards with their arrow in the
 * corner, a warm hero for net book value, and a dark panel with a raised tab
 * for purchases on an asset account that no asset is registered for yet.
 */
export default async function FixedAssetsOverview() {
  const user = await requirePermission("accounting.view");
  const seen = await seenLocations();
  const [o, bought] = await Promise.all([faOverview(user.companyId, seen), unregisteredPurchases(user.companyId, { branches: seen, limit: 50 })]);
  const peak = o.trend.reduce((m, t) => (t.posted + t.planned > m ? t.posted + t.planned : m), 1n);
  const poster = canPostFa(user);
  const boughtTotal = bought.reduce((t, b) => t + Number(b.remaining), 0);
  const nbv = shortU(o.nbv), month = shortU(o.thisMonth), pending = shortU(o.pending.amount), acc = shortU(o.accumulated), bt = short(boughtTotal);

  return (
    <div className="fa fpx">
      <Breadcrumbs trail={[{ label: "Fixed Assets" }, { label: "Overview" }]} />
      <div className="fpx-head">
        <h1>Fixed Assets <span>· {monthName(o.now, "long")} {o.now.slice(0, 4)}</span>
          <HelpHint label="About Fixed Assets">The shop&apos;s assets, their depreciation and what the ledger carries for them.</HelpHint></h1>
        {poster && <Link className="fpx-black" href="/fixed-assets/new"><Plus size={15} aria-hidden="true" /> Add asset</Link>}
      </div>

      <section className="fpx-figs" aria-label="Figures">
        <div className="fpx-cell hero" title="Cost less accumulated depreciation.">
          <Link href="/fixed-assets/register" className="fpx-card">
            <span>
              <span className="fpx-ico"><Landmark size={16} aria-hidden="true" /></span>
              <span className="fpx-label">Net book value</span>
            </span>
            <span>
              <b className="fpx-big">{nbv.v}<small>{nbv.u}</small></b>
              <span className="fpx-sub">MMK · {kyat(o.nbv)}</span>
              <span className="fpx-sub">Cost {kyat(o.cost)} · {o.counts.active} in service</span>
            </span>
          </Link>
          <Link href="/fixed-assets/register" className="fpx-go" aria-label="Open the asset register"><ArrowUpRight size={15} aria-hidden="true" /></Link>
        </div>

        <Notch href="/fixed-assets/register" label="Open the asset register" title={`${o.counts.active} active · ${o.counts.draft} draft · ${o.counts.disposed} disposed.`}>
          <span className="fpx-label">Registered assets</span>
          <span><b className="fpx-num">{o.counts.total}</b>
            <span className="fpx-sub">{o.counts.active} active · {o.counts.draft} draft · {o.counts.disposed} disposed</span></span>
        </Notch>
        <Notch href="/fixed-assets/calendar" label="Open the depreciation calendar" title="This month's charge for the active assets, posted or planned.">
          <span className="fpx-label">{monthName(o.now, "long")} depreciation</span>
          <span className="fpx-row"><span><b className="fpx-num">{month.v}</b><small>{month.u}</small><span className="fpx-sub">MMK · {kyat(o.thisMonth)}</span></span>
            <span className="fpx-bars" aria-hidden="true">{o.trend.slice(-8).map((t) => (
              <i key={t.month} style={{ height: `${Math.max(12, Number(((t.posted + t.planned) * 100n) / peak))}%` }} />))}</span></span>
        </Notch>
        <Notch href="/fixed-assets/calendar" label="Review and post depreciation" tone={o.pending.amount > 0n ? "warn" : undefined}
          title={`Due up to this month and not yet on the ledger, across ${o.pending.assets} assets.`}>
          <span className="fpx-label">Pending depreciation</span>
          <span><b className="fpx-num">{pending.v}</b><small>{pending.u}</small>
            <span className="fpx-sub">{kyat(o.pending.amount)} MMK · {o.pending.assets} assets</span></span>
        </Notch>
        <Notch href="/fixed-assets/reports" label="Open depreciation reports" title="Everything the ledger carries for them: posted runs, linked history and corrections.">
          <span className="fpx-label">Accumulated depreciation</span>
          <span><b className="fpx-num">{acc.v}</b><small>{acc.u}</small><span className="fpx-sub">MMK · {kyat(o.accumulated)}</span></span>
        </Notch>
        <Notch href={o.exceptionCount > 0 ? "#exceptions" : "/fixed-assets/settings"} label="Posting exceptions" tone={o.exceptionCount > 0 ? "bad" : undefined}
          title="A category whose accounts cannot be posted to, a run that failed, or an asset not on the books yet.">
          <span className="fpx-label">Posting exceptions</span>
          <span className="fpx-row"><b className="fpx-num">{o.exceptionCount}</b>
            {o.exceptionCount === 0 ? <span className="fpx-ok">All clear</span> : <span className="fpx-bad">Needs a look</span>}</span>
        </Notch>
        <Notch href={bought.length ? "#bought" : "/fixed-assets/reconcile"} label="Bought, not registered yet" tone="blue"
          title="Purchases posted to an asset account with no asset registered for them.">
          <span className="fpx-label">Bought, not registered</span>
          <span><b className="fpx-num">{bought.length}</b><span className="fpx-sub">{bought.length ? `${boughtTotal.toLocaleString("en-US")} MMK waiting` : "Nothing waiting"}</span></span>
        </Notch>
      </section>

      {o.exceptionCount > 0 && (
        <section className="fa-alert" id="exceptions">
          <AlertTriangle size={16} aria-hidden="true" />
          <div>
            {o.exceptions.mapping.map((m) => (
              <p key={m.id}><strong>{m.name}</strong>: account {m.bad.join(", ")} is inactive or not postable, so its depreciation cannot post.</p>
            ))}
            {o.exceptions.failed.map((f) => (
              <p key={f.id}><strong>{f.branch} · {f.month}</strong>: the run failed{f.error ? `: ${f.error}` : ""}.</p>
            ))}
            {o.offBooks.map((a) => (
              <p key={a.id}><Link href={`/fixed-assets/${a.id}`}><strong>{a.code} · {a.name}</strong></Link>: not on the books yet, so its depreciation cannot post.
                Post its opening balance (Accounting &gt; Opening balances &gt; Fixed assets) or link its purchase in Journal Reconciliation.</p>
            ))}
          </div>
        </section>
      )}

      {bought.length > 0 && (
        <section className="fpx-dark" id="bought" aria-labelledby="fpx-bought-h">
          <div className="fpx-tab">
            <h2 id="fpx-bought-h">Bought, not registered yet</h2>
            <span>{bought.length} purchase{bought.length === 1 ? "" : "s"} · {bt.v}{bt.u} MMK</span>
          </div>
          <div className="fpx-dark-side">
            <p>Purchases posted to an asset account with no asset behind them: bills on credit and cash or bank vouchers. Register one and it links itself.</p>
            <p>Already registered? Link the purchase to its asset in Journal Reconciliation instead.</p>
            <Link href="/fixed-assets/reconcile">Journal Reconciliation <ArrowUpRight size={13} aria-hidden="true" /></Link>
          </div>
          <div className="fpx-buys">
            {bought.slice(0, 6).map((b, i) => {
              const amt = short(Number(b.remaining));
              const go = poster ? `/fixed-assets/new?line=${b.lineId}` : `/fixed-assets/reconcile?line=${b.lineId}`;
              return (
                <div key={b.lineId} className={`fpx-cell fpx-buy t${i % 3}`}>
                  <Link href={go} className="fpx-card">
                    <span className="fpx-buy-what">
                      <span className="fpx-ring"><Package size={15} aria-hidden="true" /></span>
                      <span><b>{b.what ?? b.accountName}{b.qty && b.qty > 1 ? ` × ${b.qty}` : ""}</b><small>{b.accountCode} {b.accountName}</small></span>
                    </span>
                    <span className="fpx-buy-nums">
                      <span><small>Amount</small><b className="fpx-mid">{amt.v}<small>{amt.u}</small></b></span>
                      <span><small>From</small><b>{b.docNo ?? "Journal"}</b><small>{[SOURCE[b.docType ?? ""] ?? null, day(b.date), b.partner].filter(Boolean).join(" · ")}</small></span>
                    </span>
                  </Link>
                  <Link href={go} className="fpx-go" aria-label={`${poster ? "Register" : "Reconcile"} ${b.what ?? b.accountName}`}><ArrowUpRight size={15} aria-hidden="true" /></Link>
                </div>
              );
            })}
            {bought.length > 6 && <Link className="fpx-more" href="/fixed-assets/reconcile">+{bought.length - 6} more in Journal Reconciliation <ArrowRight size={13} aria-hidden="true" /></Link>}
          </div>
        </section>
      )}

      {o.branches.length > 0 && (
        <section className="fpx-panel fa-mgr">
          <div className="fa-panel-head">
            <div>
              <h2>Company Depreciation Manager</h2>
              <span className="fa-muted">{o.branches.length > 1 ? "All assets · all branches" : "Your branch"} · monthly depreciation, {monthName(o.now, "long")}</span>
            </div>
            <Link className="ie-link" href="/fixed-assets/calendar">Calendar <ArrowRight size={13} aria-hidden="true" /></Link>
          </div>
          <div className="fa-mgr-grid">
            {o.branches.map((b) => (
              <Link key={b.branchId} className="fa-mgr-card" href={`/fixed-assets/calendar?branch=${b.branchId}`}>
                <span className="fa-mgr-name">{b.branch}</span>
                <strong>{kyat(b.amount)}</strong>
                <small>MMK / month · {b.assets} asset{b.assets === 1 ? "" : "s"}</small>
                <span className={`fa-pill ${b.posted >= b.amount ? "posted" : b.posted > 0n ? "partial" : "ready"}`}>
                  {b.posted >= b.amount ? "Posted" : b.posted > 0n ? "Partly posted" : "Ready to post"}</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <div className="fa-grid">
        <section className="fpx-panel fa-panel">
          <div className="fa-panel-head">
            <h2>Depreciation, last 12 months</h2>
            <span className="fa-legend"><i className="posted" /> Posted <i className="planned" /> Not yet posted</span>
          </div>
          <div className="fa-trend" role="img" aria-label="Monthly depreciation, posted and not yet posted">
            {o.trend.map((t) => {
              const h = (v: bigint) => `${Number((v * 1000n) / peak) / 10}%`;
              return (
                <div key={t.month} className="fa-trend-col" title={`${monthName(t.month, "long")}: ${kyat(t.posted)} posted, ${kyat(t.planned)} not yet`}>
                  <span className="fa-trend-bar">
                    <span className="planned" style={{ height: h(t.planned) }} />
                    <span className="posted" style={{ height: h(t.posted) }} />
                  </span>
                  <small>{monthName(t.month)}</small>
                </div>
              );
            })}
          </div>
        </section>

        <section className="fpx-panel fa-panel">
          <div className="fa-panel-head">
            <h2>By category</h2>
            <Link className="ie-link" href="/fixed-assets/register">Asset register <ArrowRight size={13} aria-hidden="true" /></Link>
          </div>
          {o.categories.length === 0 ? (
            <p className="fa-muted">No assets in service yet.</p>
          ) : (
            <div className="fpx-scroll"><table className="ie-table">
              <thead><tr><th>Category</th><th className="r">Assets</th><th className="r">Cost</th><th className="r">Accum.</th><th className="r">NBV</th></tr></thead>
              <tbody>{o.categories.map((c) => (
                <tr key={c.name}>
                  <td>{c.name}{c.assetClass === "INTANGIBLE" && <span className="fa-muted"> · Amortised</span>}</td>
                  <td className="r">{c.n}</td><td className="r">{kyat(c.cost)}</td>
                  <td className="r">{kyat(c.accumulated)}</td><td className="r"><strong>{kyat(c.cost - c.accumulated)}</strong></td>
                </tr>))}
              </tbody>
            </table></div>
          )}
        </section>
      </div>
    </div>
  );
}
