import { shortDate } from "@/lib/format";
import { seenLocations } from "@/lib/branch-scope";
import Link from "next/link";
import { AlertTriangle, Check, ArrowRight } from "lucide-react";
import { redirect } from "next/navigation";
import { currentUser, can, seesMainDashboard, homeFor } from "@/lib/auth";
import { fxRevaluationDue } from "@/lib/fx-actions";
import { StatusBanner } from "@/components/status-banner";
import { getCompany, getDocuments, getHealth, salesLast30 } from "@/lib/queries";
import { serialTrackingOn } from "@/lib/features";
import { planIncludes } from "@/lib/plans";
import { retailDashboard } from "@/lib/phone";
import { money } from "@/lib/format";
import { compact } from "@/components/stat";
import { phonesByWeek, monthPace, collected30 } from "@/lib/dashboard";
import { overdue as overdueOpen } from "@/lib/section-hub";
import { SalesProfitChart, PhonesWeeks } from "@/components/dashboard-charts";
import { getLocale, getTranslations } from "next-intl/server";

/* Badge per document type in Recent activity: calm tints, one per kind of work. */
const TYPE_MARK: Record<string, { short: string; tint: string }> = {
  GOODS_RECEIPT: { short: "GR", tint: "#7C70D8" },
  PURCHASE_ORDER: { short: "PO", tint: "#7C70D8" },
  PURCHASE_INVOICE: { short: "PI", tint: "#7C70D8" },
  SUPPLIER_PAYMENT: { short: "PAY", tint: "#3F8F66" },
  SALES_ORDER: { short: "SO", tint: "#B07A4A" },
  DELIVERY: { short: "DO", tint: "#B07A4A" },
  SALES_INVOICE: { short: "SI", tint: "#B07A4A" },
  CUSTOMER_RECEIPT: { short: "REC", tint: "#3F8F66" },
  CUSTOMER_REFUND: { short: "RF", tint: "var(--bad)" },
  SUPPLIER_REFUND: { short: "SRF", tint: "#3F8F66" },
  STOCK_TRANSFER: { short: "TR", tint: "var(--muted)" },
  STOCK_ADJUSTMENT: { short: "ADJ", tint: "var(--muted)" },
};

const since = (at: string | null, on: string,
  t: Awaited<ReturnType<typeof getTranslations<"dashboard">>>, dateLocale: string) => {
  const ms = at ? new Date(at).getTime() : new Date(on).getTime();
  const mins = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (mins < 1) return t("justNow");
  if (mins < 60) return t("minAgo", { n: mins });
  const hours = Math.round(mins / 60);
  if (hours < 24) return t("hoursAgo", { n: hours });
  return new Date(on).toLocaleDateString(dateLocale, { timeZone: "UTC", day: "numeric", month: "short" });
};

/** The document types the dashboard names; anything else is said as its code. */
const DOC_TYPES = new Set(["GOODS_RECEIPT", "PURCHASE_ORDER", "PURCHASE_INVOICE", "SUPPLIER_PAYMENT",
  "SALES_ORDER", "DELIVERY", "SALES_INVOICE", "CUSTOMER_RECEIPT", "STOCK_TRANSFER", "STOCK_ADJUSTMENT"]);

const MODEL_TINT = ["#7C70D8", "#A99FEA", "#8CC5A6", "#EFC9A4", "#E4E1DA"];
const greeting = () => {
  const h = Number(new Date().toLocaleString("en-GB", { hour: "2-digit", hour12: false, timeZone: "Asia/Yangon" }));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
};

/**
 * The main dashboard (redesigned 2026-12-05, owner): how the business is
 * doing, in big plain numbers on white cards with calm accents (lavender,
 * sage, sand) and one black card a row. Today's sales against yesterday;
 * gross profit with a margin meter whose scale grows with it; this month
 * against the same days of last month; sales and gross profit over 30 or 60
 * days with customers a day underneath; phones sold a week; top models; one
 * thing worth a look; how much of the last 30 days is collected; low stock
 * and stock figures; the ledger checking itself; and the latest documents.
 */
export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await currentUser();
  if (!user) return null;
  const t = await getTranslations("dashboard");
  // Dates in the reader's language: Burmese month names and digits under Myanmar.
  const dateLocale = (await getLocale()) === "my" ? "my-MM" : "en-GB";
  const sp = await searchParams;
  const { denied } = sp;
  // The whole-business view is the owner's and manager's; everyone else
  // starts on the overview of their own work, carrying any refusal with them.
  if (!seesMainDashboard(user) || (user.seat && user.seat !== "package")) redirect(`${homeFor(user)}${denied ? `?denied=${encodeURIComponent(denied)}` : ""}`);
  // Starter keeps the dashboard but not the accounting checks (lib/plans.ts).
  const company = await getCompany();
  const serials = serialTrackingOn(company);
  const advanced = !company || planIncludes(company.plan, "dashboard_advanced");
  // Low-stock alerts: Standard and Advanced (2026-11-25).
  const lowAlerts = !company || planIncludes(company.plan, "low_stock_alerts");
  const co = user.companyId;
  const locs = await seenLocations();
  const [d, recentDocs, health, perf, weeks, pace, coll, late] = await Promise.all([
    retailDashboard(co, locs, serials),
    getDocuments(co, undefined, undefined, 6, locs, true),
    advanced ? getHealth(co) : null,
    salesLast30(co, locs),
    phonesByWeek(co, locs, serials),
    monthPace(co, locs),
    collected30(co, locs),
    overdueOpen(co, "SALES_INVOICE", locs),
  ]);
  const recent = recentDocs as unknown as {
    id: string; doc_type: string; doc_no: string | null; partner_name: string | null;
    gross_total: number | string; posted_at: string | null; posting_date: string;
  }[];
  const seeCost = can(user, "cost.view");

  // The ledger checking itself: each line is a query that finds breaks, so
  // "fine" here means the query found none, not that nobody looked.
  const checks = !health ? [] : [
    { label: "Trial balance", ok: health.trialBalance === 0,
      value: health.trialBalance === 0 ? "Balanced" : `Off by MMK ${money(health.trialBalance)}` },
    { label: "Journal integrity", ok: health.unbalanced === 0,
      value: `${health.unbalanced} unbalanced entr${health.unbalanced === 1 ? "y" : "ies"}` },
    { label: "Inventory ↔ GL", ok: health.inventoryBreaks === 0,
      value: health.inventoryBreaks === 0 ? `Reconciled · MMK ${compact(d.stock.value)}`
        : `${health.inventoryBreaks} break${health.inventoryBreaks === 1 ? "" : "s"}` },
  ];
  const healthy = checks.every((c) => c.ok);

  const change = d.yesterday.revenue > 0 ? Math.round(((d.today.revenue - d.yesterday.revenue) / d.yesterday.revenue) * 100) : null;
  const gp = d.today.revenue - d.today.cost;
  const margin = d.today.revenue ? (gp / d.today.revenue) * 100 : 0;
  const monthMargin = Number(d.month?.revenue) ? ((Number(d.month.revenue) - Number(d.month.cost ?? 0)) / Number(d.month.revenue)) * 100 : null;
  // The margin meter's scale grows with the margin: 20% until it is passed, then the next ten.
  const scale = Math.max(20, Math.ceil((Math.max(margin, monthMargin ?? 0) + 0.0001) / 10) * 10);
  const paceChange = pace.before > 0.005 ? Math.round((pace.now / pace.before - 1) * 100) : null;
  const collectedPct = coll.invoiced > 0.005 ? Math.round(((coll.invoiced - coll.owed) / coll.invoiced) * 100) : null;
  const rows = perf.rows as { day: string; revenue: number; profit: number; customers: number }[];
  const dmax = Math.max(1, ...rows.map((r) => Number(r.revenue)));
  const wmax = Math.max(1, ...pace.weeks.map((w) => w.v));
  const date = new Date().toLocaleDateString(dateLocale, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Yangon" });
  const modelsTotal = d.topModels.reduce((t: number, m: any) => t + Number(m.revenue), 0);
  const models = (d.topModels as unknown as { model: string; sold: number; revenue: number }[]).slice(0, 4);
  const othersV = Math.max(0, modelsTotal - models.reduce((t, m) => t + Number(m.revenue), 0));
  const unitWord = serials ? "Phones" : "Units";

  // One thing worth a look, by rule, most pressing first.
  const lastPrev = Number(perf.before.revenue), lastNow = Number(perf.now.revenue);
  const look = d.bad.length > 0
    ? { title: "Serial numbers and stock disagree", text: d.bad.map((b: any) => t("mismatchItem", { name: b.name, serials: b.serials, onHand: b.on_hand })).join("; "), links: [["Stock", "/items/stock"]] }
    : late.n > 0
      ? { title: lastPrev > 0 && lastNow > lastPrev ? "Sales are up, collections are not" : "Money is waiting to be collected",
          text: `${money(late.v)} MMK is past due on ${late.n} ${late.n === 1 ? "invoice" : "invoices"}, the oldest ${late.oldest} days. ${lastPrev > 0 ? `The last 30 days sold ${Math.abs(Math.round((lastNow / lastPrev - 1) * 100))}% ${lastNow >= lastPrev ? "more" : "less"} than the 30 before.` : ""}`,
          links: [["Overdue invoices", "/sales/invoices?status=OVERDUE"], ["Receivables", "/receivables"]] }
      : d.aged > 0
        ? { title: `${d.aged} ${serials ? (d.aged === 1 ? "phone" : "phones") : "units"} unsold for 90 days`, text: "Stock that has not moved in three months ties up money; a price or a transfer may move it.", links: [["Stock aging", "/reports/phone-stock"]] }
        : { title: "Nothing pressing", text: "No invoice is past due and no stock has sat unsold for 90 days.", links: [] };

  // Month-end exchange revaluation not run yet for last month (0223).
  const fxDue = can(user, "accounting.post") ? await fxRevaluationDue().catch(() => null) : null;

  return (
    <div className="db">
      <header className="db-head">
        <div>
          <span className="db-date">⚡ {date}</span>
          <h1>{greeting()}{user.name ? `, ${user.name.split(/\s+/)[0]}` : ""}</h1>
        </div>
        <div className="db-tools">
          <Link href="/sales" className="db-pill">Sales</Link>
          <Link href="/purchases" className="db-pill">Purchases</Link>
          {can(user, "pos.sell") && <Link href="/pos" className="db-black">Open POS</Link>}
        </div>
      </header>
      {fxDue && (
        <StatusBanner tone="warn" title={t("fxDue", { d: shortDate(fxDue.periodEnd) })}
          actions={<Link href={`/finance/fx-revaluation?period=${fxDue.periodEnd}`} className="btn tiny">{t("fxDueLink")}</Link>} />
      )}

      <section className="db-row1">
        <article className="db-card db-dark">
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{t("todaysSales")}<span className="db-big-r">{money(d.today.revenue)}<small>MMK</small></span></div>
          <div className="db-sub-r">{change !== null && <em className={change >= 0 ? "up" : "dn"}>{change >= 0 ? "↑" : "↓"} {Math.abs(change)}%</em>} {change === null ? t("noSalesYesterday") : "on yesterday"} · {d.today.phones} {serials ? "phones" : "units"}</div>
          <div className="db-matrix" role="img" aria-label="Sales, last 30 days">
            {rows.map((s, i) => (
              <span key={s.day} className={i === rows.length - 1 ? "today" : undefined} title={`${s.day}: ${money(s.revenue)}`}>
                {Array.from({ length: 8 }, (_, j) => <i key={j} className={j < Math.round((Number(s.revenue) / dmax) * 8) ? "on" : undefined} />)}
              </span>
            ))}
          </div>
          <div className="db-axis-d"><span>30 days ago</span><span>Today</span></div>
        </article>

        {seeCost ? (
          <article className="db-card">
            <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{t("grossProfit")} today</div>
            <div className="db-bignum">{money(gp)}<small>MMK</small></div>
            <div className="db-meter-row"><span className="db-up">{margin.toFixed(1)}% margin</span>{monthMargin !== null && <span><b>{monthMargin.toFixed(1)}%</b> this month</span>}</div>
            <div className="db-meter" role="img" aria-label={`Margin ${margin.toFixed(1)}% on a scale of ${scale}%`}>
              {Array.from({ length: 40 }, (_, i) => <i key={i} className={i < Math.round((Math.max(0, margin) / scale) * 40) ? "on" : undefined} />)}
            </div>
            <div className="db-axis-d light"><span>0%</span><span>Margin, out of {scale}%</span><span>{scale}%</span></div>
          </article>
        ) : (
          <article className="db-card">
            <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{t(serials ? "phonesSold" : "unitsSold")} today</div>
            <div className="db-bignum">{d.today.phones.toLocaleString("en-US")}</div>
            <div className="db-meter-row"><span>{t("yesterday", { n: d.yesterday.phones })}</span></div>
          </article>
        )}

        <article className="db-card">
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>This month so far</div>
          <div className="db-bignum">{money(pace.now)}<small>MMK</small></div>
          <div className="db-meter-row">
            {paceChange !== null ? <span className={paceChange >= 0 ? "db-up" : "db-dn"}>{paceChange >= 0 ? "↑" : "↓"} {Math.abs(paceChange)}% on the same days last month</span> : <span />}
            <span><b>{pace.sales.toLocaleString("en-US")}</b> sales</span>
          </div>
          <div className="db-weeks">{pace.weeks.map((w, i) => (
            <span key={w.week} className={i === pace.weeks.length - 1 ? "now" : undefined} title={`Week of ${w.week}: ${money(w.v)}`}>
              <i style={{ height: `${Math.max(6, (w.v / wmax) * 100)}%` }} />
              <small>{new Date(`${w.week}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" })}</small>
            </span>
          ))}</div>
        </article>
      </section>

      <section className="db-row2">
        <SalesProfitChart now={rows} before={perf.prevRows as typeof rows} showProfit={seeCost}
          reportHref={!company || planIncludes(company.plan, "sales_report") ? `/sales/reports?from=${perf.from}&to=${perf.to}` : null} />
        <article className="db-card">
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{unitWord} sold</div>
          <div className="db-bignum">{weeks.reduce((t, w) => t + w.n, 0).toLocaleString("en-US")}<span className="db-sm">in 8 weeks</span></div>
          <PhonesWeeks weeks={weeks} label={unitWord} />
        </article>
      </section>

      <section className="db-row3">
        <article className="db-card">
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{t("topModels")} · {t("last30")}</div>
          {models.length === 0 ? <p className="db-empty">{t(serials ? "noPhonesSold" : "nothingSold")}</p> : (
            <>
              <div className="db-leg2">
                {models.map((m, i) => <span key={m.model} title={`${m.model}: ${m.sold} sold`}><i style={{ background: MODEL_TINT[i] }} /><span className="db-leg-n">{m.model}</span><b>{Math.round((Number(m.revenue) / Math.max(1, modelsTotal)) * 100)}%</b></span>)}
                {othersV > 0.5 && <span><i style={{ background: MODEL_TINT[4] }} /><span className="db-leg-n">Others</span><b>{Math.round((othersV / modelsTotal) * 100)}%</b></span>}
              </div>
              <div className="db-bar" aria-hidden="true">
                {models.map((m, i) => <i key={m.model} style={{ flexGrow: Number(m.revenue), background: MODEL_TINT[i] }} />)}
                {othersV > 0.5 && <i style={{ flexGrow: othersV, background: MODEL_TINT[4] }} />}
              </div>
              <small className="db-foot">Share of sales value over the last 30 days</small>
            </>
          )}
        </article>

        <article className="db-card">
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>Worth a look</div>
          <div className="db-note">
            <b>{look.title}</b>
            <p>{look.text}</p>
            {look.links.length > 0 && <span className="db-chips">{look.links.map(([l, h]) => <Link key={h} href={h}>{l}</Link>)}</span>}
          </div>
        </article>

        <article className="db-card db-dark">
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>Collected · last 30 days</div>
          <div className="db-gauge">
            <svg viewBox="0 0 200 110" aria-hidden="true">
              {Array.from({ length: 41 }, (_, i) => {
                const a = Math.PI * (1 - i / 40), r1 = 80, r2 = i % 5 === 0 ? 92 : 88;
                return <line key={i} x1={100 + r1 * Math.cos(a)} y1={100 - r1 * Math.sin(a)} x2={100 + r2 * Math.cos(a)} y2={100 - r2 * Math.sin(a)}
                  stroke={collectedPct !== null && i / 40 <= collectedPct / 100 ? "#B9B0F0" : "rgba(255,255,255,.16)"} strokeWidth="2" />;
              })}
            </svg>
            <span><b>{collectedPct === null ? "—" : `${collectedPct}%`}</b><small>{collectedPct === null ? "nothing invoiced in 30 days" : "of what was invoiced"}</small></span>
          </div>
          <Link href="/receivables" className="db-sub-r center db-dark-link">{money(d.ar.owed)} MMK owed by {d.ar.customers} {d.ar.customers === 1 ? "customer" : "customers"} ↗</Link>
        </article>
      </section>

      <section className={`db-row4${health ? "" : " one"}`}>
        {health && (
          <article className="db-card">
            <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>Accounting health
              <span className={`db-health-pill ${healthy ? "ok" : "bad"}`}>{healthy ? <Check size={13} aria-hidden="true" /> : <AlertTriangle size={13} aria-hidden="true" />} {healthy ? t("healthy") : t("needsAttention")}</span>
            </div>
            <p className="db-foot">Automated checks between the operational ledgers and the general ledger</p>
            <div className="db-health">
              {checks.map((c) => (
                <div key={c.label} className={`db-health-item${c.ok ? "" : " bad"}`}>
                  <span className="db-health-mark" aria-hidden="true">{c.ok ? <Check size={14} /> : <AlertTriangle size={14} />}</span>
                  <span><small>{c.label}</small><b>{c.value}</b></span>
                </div>
              ))}
            </div>
          </article>
        )}
        <article className="db-card">
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>Stock{lowAlerts && <Link href="/items/stock#low-stock" className="db-link">{t("viewAll")} ↗</Link>}</div>
          <div className="db-stockfig">
            {seeCost && <Link href="/inventory"><small>{t("inventoryValue")}</small><b>{compact(d.stock.value)}</b></Link>}
            <Link href="/reports/phone-stock"><small>{t(serials ? "agedPhones" : "agedStock")}</small><b className={d.aged ? "warn" : undefined}>{d.aged}</b></Link>
            {serials && <Link href="/inventory/warranty?ending=30"><small>{t("warrantiesEnding")}</small><b>{d.ending}</b></Link>}
          </div>
          {lowAlerts && (d.low.length === 0 ? <p className="db-empty">{t("nothingLow")}</p>
            : (d.low as { item_id: string; item_name: string; qty_on_hand: string; min_qty: string | null }[]).map((l) => {
              const left = Number(l.qty_on_hand), at = Number(l.min_qty ?? 0);
              return (
                <div key={l.item_id} className="db-low">
                  <span><b>{l.item_name}</b>{at > 0 && <small>{t("reorderAt", { n: at })}</small>}</span>
                  <em className={left <= 0 ? "out" : undefined}>{left <= 0 ? "None left" : t("left", { n: left })}</em>
                </div>
              );
            }))}
        </article>
      </section>

      <article className="db-card">
        <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{t("recentActivity")}
          <Link href="/documents" className="db-link">{t("viewAllDocs")} <ArrowRight size={13} style={{ verticalAlign: "-2px" }} /></Link></div>
        {recent.length === 0 ? <p className="db-empty">{t("nothingPosted")}</p> : (
          <div className="db-activity">
            {recent.map((r) => {
              const mark = TYPE_MARK[r.doc_type] ?? { short: "DOC", tint: "var(--muted)" };
              return (
                <Link key={r.id} href={`/documents/${r.id}`} className="db-act">
                  <span className="db-act-mark" style={{ color: mark.tint, background: `color-mix(in srgb, ${mark.tint} 12%, var(--surface))` }}>{mark.short}</span>
                  <span className="db-act-t">
                    <b>{r.doc_no ?? "—"}</b>
                    <small>{DOC_TYPES.has(r.doc_type) ? t(`docType.${r.doc_type}`) : r.doc_type.toLowerCase().replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())}{r.partner_name ? ` · ${r.partner_name}` : ""}</small>
                  </span>
                  <span className="db-act-r"><b>{money(r.gross_total)}</b><small>{since(r.posted_at, r.posting_date, t, dateLocale)}</small></span>
                </Link>
              );
            })}
          </div>
        )}
      </article>
    </div>
  );
}
