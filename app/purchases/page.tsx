import Link from "next/link";
import {
  FileText, ShoppingCart, PackageOpen, HandCoins, Undo2, Ship, PenLine, Package, FileClock, AlertTriangle, CalendarClock,
  TrendingDown, Tag, Smartphone, BarChart3, Wallet, Receipt,
} from "lucide-react";
import { getLocale } from "next-intl/server";
import { requirePermission, can } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { purchasesOverview } from "@/lib/overviews";
import { purchasesHub } from "@/lib/section-hub";
import { serialTrackingOn, switchRefusal } from "@/lib/features";
import { money } from "@/lib/format";
import { getCompany } from "@/lib/queries";
import { lowStockHref, pathRefusal, planIncludes, type Plan } from "@/lib/plans";
import { SectionHome, type HomeAction, type HomePage, type HomeWaiting } from "@/components/section-home";

export const metadata = { title: "Purchases" };

const short = (n: number) => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : a >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n));
};
const SWATCH = ["var(--blue)", "#7A6FE0", "#C9C2F0", "#9FE3B9", "#F8D9C2"];

/**
 * The Purchases menu's home (2026-12-05, owner): what to start, what is
 * waiting, this month's buying, and every page of Purchases with where it
 * stands. What is owed to suppliers shows only to those who may see payables
 * (accounting), low stock only to those who may see inventory.
 */
export default async function PurchasesHome() {
  const user = await requirePermission("purchase.view");
  const dateLocale = (await getLocale()) === "my" ? "my-MM" : "en-GB";
  const company = await getCompany();
  const see = { payables: can(user, "accounting.view"),
                stock: can(user, "inventory.view") && (!company || planIncludes(company.plan, "low_stock_alerts")) };
  const serials = serialTrackingOn(company);
  const locs = await seenLocations();
  const [d, h] = await Promise.all([
    purchasesOverview(user.companyId, locs, see, serials),
    purchasesHub(user.companyId, locs, see),
  ]);
  // What the package or the shop's switches leave out is not offered: the same rules the door (middleware.ts) refuses by.
  const open = (href: string) => !company || (!pathRefusal(href.split("?")[0], { plan: company.plan as Plan, modules: company.modules ?? null }, user.seatPlan ?? null)
    && !switchRefusal(href.split("?")[0], company));
  const month = new Date(`${d.today}T00:00:00Z`).toLocaleDateString(dateLocale, { month: "long", year: "numeric", timeZone: "UTC" });
  const day = new Date(`${d.today}T00:00:00Z`).toLocaleDateString(dateLocale, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const c = (t: string) => h.counts.get(t) ?? { all: 0, month: 0 };
  const lowHref = company ? lowStockHref(company.plan) : "/items/stock";
  const others = Math.max(0, d.month.spend - d.top.reduce((t, s) => t + s.spend, 0));
  const parts = [...d.top.slice(0, 4).map((s) => ({ name: s.name, v: s.spend })), ...(others > 0.005 ? [{ name: "Others", v: others + d.top.slice(4).reduce((t, s) => t + s.spend, 0) }] : [])];

  const actions: HomeAction[] = [
    ...(can(user, "purchase.post") ? [
      { icon: <FileText size={18} />, label: "Purchase invoice", sub: "A supplier bill", href: "/purchases/new", main: true },
      { icon: <ShoppingCart size={18} />, label: "Purchase order", sub: "Order goods ahead", href: "/purchases/orders/new" },
      { icon: <PackageOpen size={18} />, label: "Receive goods", sub: "Against an order or none", href: "/purchases/receive/new" },
    ] : []),
    ...(see.payables ? [{ icon: <HandCoins size={18} />, label: "Pay supplier", sub: "Against bills or ahead", href: "/payables/pay" }] : []),
    ...(can(user, "purchase.post") ? [
      { icon: <Undo2 size={18} />, label: "Return to supplier", sub: "Goods back to a supplier", href: "/purchases/returns/new" },
      { icon: <Ship size={18} />, label: "Landed cost", sub: "Carriage and costs in", href: "/purchases/landed-costs/new" },
    ] : []),
  ].filter((a) => open(a.href));

  const waiting: HomeWaiting[] = [
    { icon: <PenLine size={16} />, label: "Drafts to finish", n: h.drafts.n, v: h.drafts.n ? short(h.drafts.v) : undefined, note: "Saved, not posted", href: "/purchases/invoices?status=DRAFT" },
    { icon: <Package size={16} />, label: "Orders to receive", n: h.orders.n, v: h.orders.n ? short(h.orders.v) : undefined,
      note: h.orders.late ? `${h.orders.late} past ${h.orders.late === 1 ? "its" : "their"} needed-by date` : "None past needed-by", tone: h.orders.late ? ("warn" as const) : undefined, href: "/purchases/orders?status=OPEN" },
    { icon: <FileClock size={16} />, label: "Received, not billed", n: h.unbilled.n, v: h.unbilled.n ? short(h.unbilled.v) : undefined, note: "Goods in, waiting for the bill", href: "/purchases/received-not-invoiced" },
    ...(see.payables ? [
      { icon: <AlertTriangle size={16} />, label: "Overdue to pay", n: h.overdue.n, v: h.overdue.n ? short(h.overdue.v) : undefined,
        note: h.overdue.n ? `Oldest ${h.overdue.oldest} days` : "Nothing past due", tone: h.overdue.n ? ("bad" as const) : undefined, href: "/purchases/invoices?status=OVERDUE" },
      { icon: <CalendarClock size={16} />, label: "Due in 7 days", n: h.due.n, v: h.due.n ? short(h.due.v) : undefined, note: "Plan the cash", href: "/payables" },
    ] : []),
    ...(see.stock ? [{ icon: <TrendingDown size={16} />, label: "Running low", n: d.low.length, note: d.low[0] ? `${d.low[0].name}: ${d.low[0].left_} left` : "Nothing low", tone: d.low.length ? ("warn" as const) : undefined, href: lowHref }] : []),
  ].filter((w) => open(w.href));

  const pages: HomePage[] = [
    { icon: <FileText size={16} />, label: "Purchase invoices", sub: `${c("PURCHASE_INVOICE").month.toLocaleString("en-US")} this month`, figure: c("PURCHASE_INVOICE").all.toLocaleString("en-US"), href: "/purchases/invoices" },
    { icon: <ShoppingCart size={16} />, label: "Purchase orders", sub: `${h.orders.month} this month`, figure: `${h.orders.n} open`, href: "/purchases/orders" },
    { icon: <PackageOpen size={16} />, label: "Goods received", sub: `${c("GOODS_RECEIPT").month.toLocaleString("en-US")} this month`, figure: `${h.unbilled.n} unbilled`, href: "/purchases/receive" },
    { icon: <Ship size={16} />, label: "Landed costs", sub: "this month", figure: c("LANDED_COST").month.toLocaleString("en-US"), href: "/purchases/landed-costs" },
    { icon: <Undo2 size={16} />, label: "Returns", sub: "this month", figure: c("PURCHASE_RETURN").month.toLocaleString("en-US"), href: "/purchases/returns" },
    { icon: <Tag size={16} />, label: "Debit notes", sub: "this month", figure: c("DEBIT_NOTE").month.toLocaleString("en-US"), href: "/purchases/debit-notes" },
    { icon: <Receipt size={16} />, label: "Discounts received", sub: "From suppliers", href: "/purchases/discounts-received" },
    ...(serials ? [{ icon: <Smartphone size={16} />, label: "Buy secondhand", sub: "A used phone from a person", href: "/purchases/secondhand/new" }] : []),
    { icon: <BarChart3 size={16} />, label: "Supplier performance", sub: "On time, price, returns", href: "/purchases/supplier-performance" },
    ...(see.payables ? [{ icon: <Wallet size={16} />, label: "Supplier advances", sub: "Paid ahead", href: "/payables/advances" }] : []),
  ].filter((p) => open(p.href));

  const side = (
    <section className="pl-dark hb-till">
      <span className="pl-dark-k">Buying in {month}</span>
      <span className="pl-bignum">{money(d.month.spend)}<small>MMK</small></span>
      <span className="pl-dark-s">{d.month.invoices} {d.month.invoices === 1 ? "bill" : "bills"} · by supplier</span>
      {d.month.spend > 0.005 ? (
        <>
          <div className="hb-split" aria-hidden="true">{parts.map((p, i) => <i key={p.name} style={{ flexGrow: p.v, background: SWATCH[i % SWATCH.length] }} />)}</div>
          <div className="hb-till-rows">{parts.map((p, i) => (
            <span key={p.name}><i style={{ background: SWATCH[i % SWATCH.length] }} />{p.name}<b>{short(p.v)}</b></span>
          ))}</div>
        </>
      ) : <p className="hb-quiet">No bills yet this month.</p>}
      <div className="hb-till-acts">
        {see.payables && <Link href="/payables" className="iv-dark-btn">Payables</Link>}
        <Link href="/purchases/invoices?dp=month" className="hb-ghost">This month&apos;s bills</Link>
      </div>
    </section>
  );

  return (
    <SectionHome eyebrow={day} title="Purchases"
      sub="What to start, what is waiting, and where everything in Purchases is. How the business is doing lives on the dashboard."
      headLinks={<Link href="/" className="pl-ghost ci-btn">Dashboard</Link>}
      actions={actions} waiting={waiting} side={side} pages={pages} />
  );
}
