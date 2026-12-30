import { shortDate, todayLocal } from "@/lib/format";
import { seenLocations } from "@/lib/branch-scope";
import Link from "next/link";
import { AlertTriangle, Check, ArrowRight } from "lucide-react";
import { redirect } from "next/navigation";
import { currentUser, can, seesMainDashboard, homeFor } from "@/lib/auth";
import { fxRevaluationDue } from "@/lib/fx-actions";
import { StatusBanner } from "@/components/status-banner";
import { CashReminder } from "@/components/cash-reminder";
import { cashWaiting } from "@/lib/cash-waiting";
import { getCompany, getDocuments, getHealth, locScope, salesLast30 } from "@/lib/queries";
import { ordersAndDeliveriesOn, serialTrackingOn } from "@/lib/features";
import { planIncludes } from "@/lib/plans";
import { retailDashboard } from "@/lib/phone";
import { money } from "@/lib/format";
import { compact } from "@/components/stat";
import { notDeliveredTotal } from "@/lib/earned-sales";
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
  STOCK_ADJUSTMENT: { short: "ADJ", tint: "var(--muted)" }, FREE_GOODS: { short: "FREE", tint: "var(--muted)" },
  BASKET_MADE: { short: "GB", tint: "var(--muted)" }, BASKET_OPENED: { short: "GU", tint: "var(--muted)" },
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
  "SALES_ORDER", "DELIVERY", "SALES_INVOICE", "CUSTOMER_RECEIPT", "STOCK_TRANSFER", "STOCK_ADJUSTMENT", "FREE_GOODS", "BASKET_MADE", "BASKET_OPENED"]);

const MODEL_TINT = ["#7C70D8", "#A99FEA", "#8CC5A6", "#EFC9A4", "#E4E1DA"];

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
  const tx = await getTranslations("home");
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
  const [d, recentDocs, health, perf, weeks, pace, coll, late, waiting] = await Promise.all([
    retailDashboard(co, locs, serials),
    getDocuments(co, undefined, 6, locs, true),
    advanced ? getHealth(co) : null,
    salesLast30(co, locs),
    phonesByWeek(co, locs, serials),
    monthPace(co, locs),
    collected30(co, locs),
    overdueOpen(co, "SALES_INVOICE", locs),
    notDeliveredTotal(co, todayLocal(), locScope(locs) as never),
  ]);
  const recent = recentDocs as unknown as {
    id: string; doc_type: string; doc_no: string | null; partner_name: string | null;
    gross_total: number | string; posted_at: string | null; posting_date: string;
  }[];
  const seeCost = can(user, "cost.view");

  // The ledger checking itself: each line is a query that finds breaks, so
  // "fine" here means the query found none, not that nobody looked.
  const checks = !health ? [] : [
    { label: tx("trialBalance"), ok: health.trialBalance === 0,
      value: health.trialBalance === 0 ? tx("balanced") : tx("offBy", { amount: money(health.trialBalance) }) },
    { label: tx("journalIntegrity"), ok: health.unbalanced === 0,
      value: tx("unbalanced", { n: health.unbalanced }) },
    { label: tx("inventoryGl"), ok: health.inventoryBreaks === 0,
      value: health.inventoryBreaks === 0 ? tx("reconciled", { amount: compact(d.stock.value) })
        : tx("breaks", { n: health.inventoryBreaks }) },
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
  const unitWord = serials ? tx("phones") : tx("units");

  // One thing worth a look, by rule, most pressing first.
  const lastPrev = Number(perf.before.revenue), lastNow = Number(perf.now.revenue);
  const look = d.bad.length > 0
    ? { title: tx("lookSerialsTitle"), text: d.bad.map((b: any) => t("mismatchItem", { name: b.name, serials: b.serials, onHand: b.on_hand })).join("; "), links: [[tx("stock"), "/items/stock"]] }
    : late.n > 0
      ? { title: lastPrev > 0 && lastNow > lastPrev ? tx("lookSalesUp") : tx("lookMoneyWaiting"),
          text: `${tx("lookPastDue", { amount: money(late.v), n: late.n, days: late.oldest })} ${lastPrev > 0 ? (lastNow >= lastPrev ? tx("lookMore", { pct: Math.abs(Math.round((lastNow / lastPrev - 1) * 100)) }) : tx("lookLess", { pct: Math.abs(Math.round((lastNow / lastPrev - 1) * 100)) })) : ""}`,
          links: [[tx("overdueInvoices"), "/sales/invoices?status=OVERDUE"], [tx("receivables"), "/receivables"]] }
      : d.aged > 0
        ? { title: serials ? tx("lookAgedPhones", { n: d.aged }) : tx("lookAgedUnits", { n: d.aged }), text: tx("lookAgedText"), links: [[tx("stockAging"), "/reports/phone-stock"]] }
        : { title: tx("lookNothing"), text: tx("lookNothingText"), links: [] };

  // Month-end exchange revaluation not run yet for last month (0223).
  const fxDue = can(user, "accounting.post") ? await fxRevaluationDue().catch(() => null) : null;

  return (
    <div className="db">
      <header className="db-head">
        {/* No greeting here: the welcome island says hello after sign-in (owner, 2026-12-19). */}
        <h1 className="db-date">{date}</h1>
        <div className="db-tools">
          <Link href="/sales" className="db-pill">{tx("sales")}</Link>
          <Link href="/purchases" className="db-pill">{tx("purchases")}</Link>
          {can(user, "pos.sell") && <Link href="/pos" className="db-black">{tx("openPos")}</Link>}
        </div>
      </header>
      {fxDue && (
        <StatusBanner tone="warn" title={t("fxDue", { d: shortDate(fxDue.periodEnd) })}
          actions={<Link href={`/finance/fx-revaluation?period=${fxDue.periodEnd}`} className="btn tiny">{t("fxDueLink")}</Link>} />
      )}

      {company && ordersAndDeliveriesOn(company) && can(user, "sales.post") && <CashReminder waiting={await cashWaiting(co)} />}

      <section className="db-row1">
        <article className="db-card db-dark">
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{t("todaysSales")}<span className="db-big-r">{money(d.today.revenue)}<small>MMK</small></span></div>
          <div className="db-sub-r">{change !== null && <em className={change >= 0 ? "up" : "dn"}>{change >= 0 ? "↑" : "↓"} {Math.abs(change)}%</em>} {change === null ? t("noSalesYesterday") : tx("onYesterday")} · {serials ? tx("nPhones", { n: d.today.phones }) : tx("nUnits", { n: d.today.phones })}</div>
          {waiting > 0 && <Link href="/sales/deliver/parcels" className="db-sub-r db-dark-link">{tx("notDelivered", { amount: money(waiting) })} ↗</Link>}
          <div className="db-matrix" role="img" aria-label={tx("salesLast30")}>
            {rows.map((s, i) => (
              <span key={s.day} className={i === rows.length - 1 ? "today" : undefined} title={`${s.day}: ${money(s.revenue)}`}>
                {Array.from({ length: 8 }, (_, j) => <i key={j} className={j < Math.round((Number(s.revenue) / dmax) * 8) ? "on" : ""} />)}
              </span>
            ))}
          </div>
          <div className="db-axis-d"><span>{tx("daysAgo30")}</span><span>{tx("today")}</span></div>
        </article>

        {seeCost ? (
          <article className="db-card">
            <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{tx("grossProfitToday")}</div>
            <div className="db-bignum">{money(gp)}<small>MMK</small></div>
            <div className="db-meter-row"><span className="db-up">{tx("margin", { pct: margin.toFixed(1) })}</span>{monthMargin !== null && <span>{tx.rich("thisMonthMargin", { pct: monthMargin.toFixed(1), b: (ch) => <b>{ch}</b> })}</span>}</div>
            <div className="db-meter" role="img" aria-label={tx("marginAria", { pct: margin.toFixed(1), scale })}>
              {Array.from({ length: 40 }, (_, i) => <i key={i} className={i < Math.round((Math.max(0, margin) / scale) * 40) ? "on" : ""} />)}
            </div>
            <div className="db-axis-d light"><span>0%</span><span>{tx("marginOutOf", { scale })}</span><span>{scale}%</span></div>
          </article>
        ) : (
          <article className="db-card">
            <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{serials ? tx("phonesSoldToday") : tx("unitsSoldToday")}</div>
            <div className="db-bignum">{d.today.phones.toLocaleString("en-US")}</div>
            <div className="db-meter-row"><span>{t("yesterday", { n: d.yesterday.phones })}</span></div>
          </article>
        )}

        <article className="db-card">
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{tx("monthSoFar")}</div>
          <div className="db-bignum">{money(pace.now)}<small>MMK</small></div>
          <div className="db-meter-row">
            {paceChange !== null ? <span className={paceChange >= 0 ? "db-up" : "db-dn"}>{paceChange >= 0 ? "↑" : "↓"} {tx("onSameDays", { pct: Math.abs(paceChange) })}</span> : <span />}
            <span>{tx.rich("nSales", { n: pace.sales.toLocaleString("en-US"), b: (ch) => <b>{ch}</b> })}</span>
          </div>
          <div className="db-weeks">{pace.weeks.map((w, i) => (
            <span key={w.week} className={i === pace.weeks.length - 1 ? "now" : undefined} title={tx("weekOf", { week: w.week, amount: money(w.v) })}>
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
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{serials ? tx("phonesSold") : tx("unitsSold")}</div>
          <div className="db-bignum">{weeks.reduce((t, w) => t + w.n, 0).toLocaleString("en-US")}<span className="db-sm">{tx("in8Weeks")}</span></div>
          <PhonesWeeks weeks={weeks} label={unitWord} />
        </article>
      </section>

      <section className="db-row3">
        <article className="db-card">
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{t("topModels")} · {t("last30")}</div>
          {models.length === 0 ? <p className="db-empty">{t(serials ? "noPhonesSold" : "nothingSold")}</p> : (
            <>
              <div className="db-leg2">
                {models.map((m, i) => <span key={m.model} title={tx("modelSold", { model: m.model, n: m.sold })}><i style={{ background: MODEL_TINT[i] }} /><span className="db-leg-n">{m.model}</span><b>{Math.round((Number(m.revenue) / Math.max(1, modelsTotal)) * 100)}%</b></span>)}
                {othersV > 0.5 && <span><i style={{ background: MODEL_TINT[4] }} /><span className="db-leg-n">{tx("others")}</span><b>{Math.round((othersV / modelsTotal) * 100)}%</b></span>}
              </div>
              <div className="db-bar" aria-hidden="true">
                {models.map((m, i) => <i key={m.model} style={{ flexGrow: Number(m.revenue), background: MODEL_TINT[i] }} />)}
                {othersV > 0.5 && <i style={{ flexGrow: othersV, background: MODEL_TINT[4] }} />}
              </div>
              <small className="db-foot">{tx("shareFoot")}</small>
            </>
          )}
        </article>

        <article className="db-card">
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{tx("worthALook")}</div>
          <div className="db-note">
            <b>{look.title}</b>
            <p>{look.text}</p>
            {look.links.length > 0 && <span className="db-chips">{look.links.map(([l, h]) => <Link key={h} href={h}>{l}</Link>)}</span>}
          </div>
        </article>

        <article className="db-card db-dark">
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{tx("collected30")}</div>
          <div className="db-gauge">
            <svg viewBox="0 0 200 110" aria-hidden="true">
              {Array.from({ length: 41 }, (_, i) => {
                const a = Math.PI * (1 - i / 40), r1 = 80, r2 = i % 5 === 0 ? 92 : 88;
                return <line key={i} x1={100 + r1 * Math.cos(a)} y1={100 - r1 * Math.sin(a)} x2={100 + r2 * Math.cos(a)} y2={100 - r2 * Math.sin(a)}
                  stroke={collectedPct !== null && i / 40 <= collectedPct / 100 ? "#B9B0F0" : "rgba(255,255,255,.16)"} strokeWidth="2" />;
              })}
            </svg>
            <span><b>{collectedPct === null ? "—" : `${collectedPct}%`}</b><small>{collectedPct === null ? tx("nothingInvoiced") : tx("ofInvoiced")}</small></span>
          </div>
          <Link href="/receivables" className="db-sub-r center db-dark-link">{tx("owedBy", { amount: money(d.ar.owed), n: d.ar.customers })} ↗</Link>
        </article>
      </section>

      <section className={`db-row4${health ? "" : " one"}`}>
        {health && (
          <article className="db-card">
            <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{tx("accountingHealth")}
              <span className={`db-health-pill ${healthy ? "ok" : "bad"}`}>{healthy ? <Check size={13} aria-hidden="true" /> : <AlertTriangle size={13} aria-hidden="true" />} {healthy ? t("healthy") : t("needsAttention")}</span>
              {can(user, "accounting.view") && <Link href="/finance/health" className="db-link">{t("viewAll")} ↗</Link>}
            </div>
            <p className="db-foot">{tx("healthFoot")}</p>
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
          <div className="db-card-h"><span className="db-tag" aria-hidden="true">◎</span>{tx("stock")}{lowAlerts && <Link href="/items/stock#low-stock" className="db-link">{t("viewAll")} ↗</Link>}</div>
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
                  <em className={left <= 0 ? "out" : undefined}>{left <= 0 ? tx("noneLeft") : t("left", { n: left })}</em>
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
