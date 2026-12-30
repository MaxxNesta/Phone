import Link from "next/link";
import {
  ScanLine, FileText, ShoppingCart, HandCoins, Undo2, Repeat, PenLine, Truck, PackageCheck, AlertTriangle, Wallet,
  CalendarClock, Tag, Boxes, BarChart3, BadgePercent, RotateCcw,
} from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { requirePermission, can } from "@/lib/auth";
import { seenLocations, scopedBranch } from "@/lib/branch-scope";
import { salesOverview } from "@/lib/overviews";
import { salesHub } from "@/lib/section-hub";
import { serialTrackingOn, ordersAndDeliveriesOn, switchRefusal } from "@/lib/features";
import { money } from "@/lib/format";
import { getCompany } from "@/lib/queries";
import { pathRefusal, type Plan } from "@/lib/plans";
import { SectionHome, type HomeAction, type HomePage, type HomeWaiting } from "@/components/section-home";

export async function generateMetadata() {
  const t = await getTranslations("sales");
  return { title: t("title") };
}

const short = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};
const SWATCH = ["var(--blue)", "#7A6FE0", "#C9C2F0", "#9FE3B9", "#F8D9C2", "#D6E2F4"];

/**
 * The Sales menu's home (2026-12-05, owner): what to start, what is waiting,
 * today at the till, and every page of Sales with where it stands. How the
 * business is doing is the main dashboard's; this is where the selling starts.
 */
export default async function SalesHome() {
  const user = await requirePermission("sales.view");
  const t = await getTranslations("sales");
  const dateLocale = (await getLocale()) === "my" ? "my-MM" : "en-GB";
  const locs = await seenLocations();
  const company = await getCompany();
  const serials = serialTrackingOn(company);
  const cod = Boolean(company && ordersAndDeliveriesOn(company));
  const [d, h] = await Promise.all([
    salesOverview(user.companyId, locs, serials),
    salesHub(user.companyId, locs, { branch: await scopedBranch(null), cod }),
  ]);
  // What the package does not include is not offered (the door would refuse it anyway).
  // What the package or the shop's switches leave out is not offered: the same rules the door (middleware.ts) refuses by.
  const open = (href: string) => !company || (!pathRefusal(href.split("?")[0], { plan: company.plan as Plan, modules: company.modules ?? null }, user.seatPlan ?? null)
    && !switchRefusal(href.split("?")[0], company));
  const day = new Date(`${d.today}T00:00:00Z`).toLocaleDateString(dateLocale, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const takings = d.takings.reduce((s, x) => s + x.revenue, 0);
  const c = (t: string) => h.counts.get(t) ?? { all: 0, month: 0 };

  const actions: HomeAction[] = [
    ...(can(user, "pos.sell") ? [{ icon: <ScanLine size={18} />, label: t("newSaleTill"), sub: t("openPos"), href: "/pos", main: true }] : []),
    { icon: <FileText size={18} />, label: t("salesInvoice"), sub: t("onAccountOrCash"), href: "/sales/new" },
    { icon: <ShoppingCart size={18} />, label: t("salesOrder"), sub: t("promiseGoods"), href: "/sales/orders/new" },
    { icon: <HandCoins size={18} />, label: t("receivePayment"), sub: t("againstInvoices"), href: "/receivables/receive" },
    { icon: <Undo2 size={18} />, label: t("return"), sub: t("goodsBack"), href: "/sales/returns/new" },
    ...(serials ? [{ icon: <Repeat size={18} />, label: t("tradeIn"), sub: t("buyUsed"), href: "/sales/trade-in/new" }] : []),
  ].filter((a) => open(a.href));

  const waiting: HomeWaiting[] = [
    { icon: <PenLine size={16} />, label: t("drafts"), n: h.drafts.n, v: h.drafts.n ? short(h.drafts.v) : undefined, note: t("savedNotPosted"), href: "/sales/invoices?status=DRAFT" },
    { icon: <Truck size={16} />, label: company?.retail_mode ? t("ordersToInvoice") : t("ordersToDeliver"), n: h.orders.n, v: h.orders.n ? short(h.orders.v) : undefined,
      note: h.orders.late ? t("pastNeededBy", { n: h.orders.late }) : t("nonePast"), tone: h.orders.late ? "warn" : undefined, href: "/sales/orders?status=OPEN" },
    ...(cod ? [{ icon: <PackageCheck size={16} />, label: t("codOut"), n: h.cod.n, v: h.cod.n ? short(h.cod.v) : undefined, note: t("withDrivers"), href: "/receivables/couriers" }] : []),
    { icon: <AlertTriangle size={16} />, label: t("overdue"), n: h.overdue.n, v: h.overdue.n ? short(h.overdue.v) : undefined,
      note: h.overdue.n ? t("oldestDays", { n: h.overdue.oldest }) : t("nothingPastDue"), tone: h.overdue.n ? "bad" : undefined, href: "/sales/invoices?status=OVERDUE" },
    { icon: <CalendarClock size={16} />, label: t("due7"), n: h.due.n, v: h.due.n ? short(h.due.v) : undefined, note: t("remind"), href: "/receivables" },
    { icon: <Wallet size={16} />, label: t("advances"), n: h.advances.n, v: h.advances.n ? short(h.advances.v) : undefined, note: t("moneyOnAccount"), href: "/receivables/advances" },
  ].filter((w) => open(w.href)) as HomeWaiting[];

  const pages: HomePage[] = [
    { icon: <FileText size={16} />, label: t("salesInvoices"), sub: t("thisMonthN", { n: c("SALES_INVOICE").month.toLocaleString("en-US") }), figure: c("SALES_INVOICE").all.toLocaleString("en-US"), href: "/sales/invoices" },
    { icon: <ShoppingCart size={16} />, label: t("salesOrders"), sub: t("thisMonthN", { n: String(h.orders.month) }), figure: t("nOpen", { n: String(h.orders.n) }), href: "/sales/orders" },
    ...(!company?.retail_mode ? [{ icon: <Truck size={16} />, label: t("deliveries"), sub: t("thisMonth"), figure: c("DELIVERY").month.toLocaleString("en-US"), href: "/sales/deliver" }] : []),
    { icon: <Undo2 size={16} />, label: t("returns"), sub: t("thisMonth"), figure: c("SALES_RETURN").month.toLocaleString("en-US"), href: "/sales/returns" },
    { icon: <Tag size={16} />, label: t("creditNotes"), sub: t("thisMonth"), figure: c("CREDIT_NOTE").month.toLocaleString("en-US"), href: "/sales/credit-notes" },
    { icon: <RotateCcw size={16} />, label: t("refunds"), sub: t("thisMonth"), figure: c("CUSTOMER_REFUND").month.toLocaleString("en-US"), href: "/documents?f_type=CUSTOMER_REFUND" },
    { icon: <Boxes size={16} />, label: t("consignment"), sub: t("consignmentSub"), href: "/sales/consignment" },
    { icon: <BadgePercent size={16} />, label: t("discountsGiven"), sub: t("discountsSub"), href: "/sales/discounts-given" },
    { icon: <BarChart3 size={16} />, label: t("salesReports"), sub: t("reportsSub"), href: "/sales/reports" },
  ].filter((p) => open(p.href));

  const side = (
    <section className="pl-dark hb-till">
      <span className="pl-dark-k">{t("atTill")}</span>
      <span className="pl-bignum">{money(takings)}<small>MMK</small></span>
      <span className="pl-dark-s">{t("tillLine", { sales: t("nSales", { n: d.kpi.sales }), items: serials ? t("nPhones", { n: d.kpi.phones }) : t("nUnits", { n: d.kpi.phones }) })}</span>
      {takings > 0.005 ? (
        <>
          <div className="hb-split" aria-hidden="true">{d.takings.map((t, i) => <i key={t.id} style={{ flexGrow: t.revenue, background: SWATCH[i % SWATCH.length] }} />)}</div>
          <div className="hb-till-rows">{d.takings.map((t, i) => (
            <span key={t.id}><i style={{ background: SWATCH[i % SWATCH.length] }} />{t.name}<b>{money(t.revenue)}</b></span>
          ))}</div>
        </>
      ) : <p className="hb-quiet">{t("nothingToday")}</p>}
      <div className="hb-till-acts">
        <Link href="/finance/cash-detail" className="iv-dark-btn">{t("cashBook")}</Link>
        <Link href={`/sales/invoices?dp=today`} className="hb-ghost">{t("todaysSales")}</Link>
      </div>
    </section>
  );

  return (
    <SectionHome eyebrow={day} title={t("title")}
      sub={t("sub")}
      headLinks={<Link href="/" className="pl-ghost ci-btn">{t("dashboard")}</Link>}
      actions={actions} waiting={waiting} side={side} pages={pages} />
  );
}
