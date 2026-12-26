import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { getCompany, getPendingDeliveries } from "@/lib/queries";
import { hasModule } from "@/lib/plans";
import { can } from "@/lib/auth-core";
import { codAwaitingDispatch, collectTotal } from "@/lib/cod";
import { carriedOut, goodsOn, type Carried } from "@/lib/delivery-slip";
import { money } from "@/lib/db";
import { FigureCard } from "@/components/figure-card";
import { GoodsCell } from "@/components/goods-cell";
import { HelpHint } from "@/components/help-hint";
import { DataTable, type DataRow } from "@/components/data-table";
import type { Goods } from "@/lib/pack-split";
import { getTranslations } from "next-intl/server";

export async function generateMetadata() {
  const t = await getTranslations("salesDeliverParcels");
  return { title: t("title") };
}

const TABS = [["out"], ["waiting"], ["retry"], ["returning"]] as const;
type Tab = (typeof TABS)[number][0];

const day = (d: string) => new Date(d).toLocaleDateString("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" });
/** Each state's tone; its words are under salesDeliverParcels.state. */
const STATE: Record<Carried["state"], string> = { OUT: "info", NOT_HOME: "warn", REFUSED: "warn", DONE: "ok" };

/**
 * Every parcel and delivery not yet in the customer's hands or back on the
 * shelf (0233), with what the carrier is to do at the door, and the
 * invoices still waiting to go out. Each row opens the invoice, where the
 * actions are, and the slip to print.
 */
export default async function ParcelsOut({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const user = await requirePermission("sales.view");
  const t = await getTranslations("salesDeliverParcels");
  const asked = (await searchParams).tab;
  const tab: Tab = TABS.some(([k]) => k === asked) ? asked as Tab : "out";
  const seen = await seenLocations();
  const mine = (loc: string | null) => !seen || (!!loc && seen.includes(loc));
  const [carried, codWaiting, pending, company] = await Promise.all([
    carriedOut(user.companyId), codAwaitingDispatch(user.companyId), getPendingDeliveries(user.companyId), getCompany(),
  ]);
  // Many stops for one driver: a trip (Logistics, in Standard and up).
  const trips = hasModule(company as never, "logistics") && can(user, "settings.manage");
  const out = carried.filter((c) => mine(c.warehouseId));
  const byTab = {
    out: out.filter((c) => c.state === "OUT"),
    retry: out.filter((c) => c.state === "NOT_HOME"),
    returning: out.filter((c) => c.state === "REFUSED"),
  };
  const waiting = [
    ...codWaiting.filter((w) => mine(w.warehouseId)).map((w) => ({ id: w.id, no: w.no, date: w.date, customer: w.customer, goods: w.goods, terms: "Cash on delivery", carrier: w.carrier })),
    ...(pending as { id: string; doc_no: string; doc_date: string; partner_name: string; goods: Goods[]; location_id: string; ar_on_handover: boolean }[])
      .filter((p) => !p.ar_on_handover && mine(p.location_id))
      .map((p) => ({ id: p.id, no: p.doc_no, date: String(p.doc_date), customer: p.partner_name, goods: p.goods, terms: "Credit", carrier: null })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const count: Record<Tab, number> = { out: byTab.out.length, waiting: waiting.length, retry: byTab.retry.length, returning: byTab.returning.length };

  const goods = await goodsOn(out.map((c) => c.id));
  // Cash still to come in at the door: everything out or to be tried again. What was refused collects nothing.
  const toCollect = collectTotal([...byTab.out, ...byTab.retry].flatMap((c) => c.parcel ? [c.parcel] : []));

  const carriedRows: DataRow[] = tab === "waiting" ? [] : byTab[tab].map((c) => ({
    key: c.id,
    searchText: [c.no, c.invoiceNo, c.customer, c.carrier, ...(goods.get(c.id) ?? []).map((g) => g.item), c.parcel?.lines.flatMap((l) => l.serials).join(" ")].filter(Boolean).join(" "),
    sort: { date: c.date, customer: c.customer, carrier: c.carrier ?? "" },
    node: (
      <tr>
        <td className="code">{c.no}<div className="subline">{day(c.date)}</div></td>
        <td>{c.customer}{c.phone && <div className="subline">{c.phone}</div>}</td>
        <td className="code">{c.invoiceId ? <Link href={`/documents/${c.invoiceId}`} style={{ color: "var(--link)" }}>{c.invoiceNo}</Link> : "—"}</td>
        <td className="wrap"><GoodsCell goods={goods.get(c.id) ?? []} /></td>
        <td>{c.carrier ?? <span className="subline">{t("notAssigned")}</span>}</td>
        <td><span className={`pill ${STATE[c.state]}`}>{t(`state.${c.state}`)}</span>
          {c.parcel?.lastReason && <div className="subline">{c.parcel.lastReason}{c.parcel.retryOn ? t("retryOn", { date: String(c.parcel.retryOn) }) : ""}</div>}</td>
        <td className="wrap"><strong>{c.instruction}</strong></td>
        <td className="tight">
          <Link href={`/sales/deliver/slip/${c.id}`} className="btn tiny ghost">{t("slip")}</Link>{" "}
          <Link href={`/documents/${c.invoiceId ?? c.id}`} className="btn tiny">{t("open")}</Link>
        </td>
      </tr>
    ),
  }));
  const waitingRows: DataRow[] = waiting.map((w) => ({
    key: w.id,
    searchText: [w.no, w.customer, w.terms, w.carrier, ...w.goods.map((g) => g.item)].filter(Boolean).join(" "),
    sort: { date: w.date, customer: w.customer },
    node: (
      <tr>
        <td className="code"><Link href={`/documents/${w.id}`} style={{ color: "var(--link)" }}>{w.no}</Link><div className="subline">{day(w.date)}</div></td>
        <td>{w.customer}</td>
        <td><span className="pill">{w.terms === "Credit" ? t("credit") : t("cod")}</span></td>
        <td className="wrap"><GoodsCell goods={w.goods} /></td>
        <td>{w.carrier ?? <span className="subline">{t("chooseAtDispatch")}</span>}</td>
        <td className="tight"><Link href={w.terms === "Credit" ? "/sales/deliver?only=undelivered" : `/documents/${w.id}`} className="btn tiny">{t("dispatch")}</Link></td>
      </tr>
    ),
  }));

  const waitingNow = tab === "waiting";
  return (
    <>
      <div className="page-head">
        <h1>{t("title")}</h1>
        <HelpHint label={t("title")}>{t("lead")}</HelpHint>
        <span className="actions">
          <Link href="/sales/deliver" className="btn ghost">{t("deliveries")}</Link>
          {trips && <Link href="/logistics/trips/new" className="btn">{t("planTrip")}</Link>}
        </span>
      </div>

      <FigureCard label={t("collectAtDoor")} big={money(toCollect)} unit={String(company?.base_currency ?? "MMK")} tilesLabel={t("parcels")}
        facts={[
          { label: t("withDrivers"), value: String(out.filter((c) => c.parcel?.collector?.kind !== "COURIER").length) },
          { label: t("withCouriers"), value: String(out.filter((c) => c.parcel?.collector?.kind === "COURIER").length) },
        ]}
        tiles={TABS.map(([k]) => ({ href: k === "out" ? "/sales/deliver/parcels" : `/sales/deliver/parcels?tab=${k}`, label: t(`tab.${k}`), n: count[k],
          on: k === tab, tone: k === "out" ? undefined : "warn" as const }))} />

      <section>
        <div className="card">
          <div className="card-head">
            <span className="headwith"><h2>{t(`tab.${tab}`)}</h2>
              <HelpHint label={t(`tab.${tab}`)}>{waitingNow ? t("waitingLead") : tab === "returning" ? t("leadReturning") : tab === "retry" ? t("leadRetry") : t("leadOut")}</HelpHint></span>
          </div>
          {waitingNow ? (
            <DataTable rows={waitingRows} emptyLabel={t("nothingWaiting")} searchPlaceholder={t("searchWaiting")}
              defaultSort={{ key: "date", dir: "asc" }}
              columns={[{ key: "date", label: t("colInvoice"), sortable: true }, { key: "customer", label: t("colCustomer"), sortable: true },
                { key: "terms", label: t("colPayment") }, { key: "goods", label: t("colToGo") }, { key: "carrier", label: t("colCarriedBy") }, { key: "a", label: "" }]} />
          ) : (
            <DataTable rows={carriedRows} emptyLabel={t("nothingHere")} searchPlaceholder={t("searchParcels")}
              defaultSort={{ key: "date", dir: "asc" }}
              columns={[{ key: "date", label: t("colParcel"), sortable: true }, { key: "customer", label: t("colCustomer"), sortable: true },
                { key: "invoice", label: t("colInvoice") }, { key: "goods", label: t("colGoods") }, { key: "carrier", label: t("colCarriedBy"), sortable: true }, { key: "state", label: t("colStatus") },
                { key: "do", label: t("colAtDoor") }, { key: "a", label: "" }]} />
          )}
        </div>
      </section>
    </>
  );
}
