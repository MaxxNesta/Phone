import Link from "next/link";
import { Check, Plus } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { requirePermission } from "@/lib/auth";
import { seenLocations, seenRows } from "@/lib/branch-scope";
import { money, shortDate, sql } from "@/lib/db";
import { getCompany, getOpenSalesOrders, getStockByLocation, getOpenDeliveries } from "@/lib/queries";
import { createDelivery } from "@/lib/actions";
import { deliveryBoard } from "@/lib/delivery-board";
import { deliveredWeek, deliveryHistory, HISTORY_LIMIT } from "@/lib/delivery-history";
import { boardTools } from "@/lib/delivery-tools";
import { soldAs } from "@/lib/pack-split";
import { FulfillOrderForm } from "@/components/fulfill-order-form";
import { DataTable, type DataRow } from "@/components/data-table";
import { DeliveryHistory } from "@/components/delivery-history";
import { GoodsChips, ParcelBox } from "@/components/delivery-ui";
import { ErpBackCrumb, ErpPageHead } from "@/components/erp-worklist";
import { GoodsCell } from "@/components/goods-cell";
import { HelpHint } from "@/components/help-hint";
import { ParcelTable } from "@/components/parcel-table";
import { PartnerCell } from "@/components/balance-hero";
import { SendDialog } from "@/components/send-goods";

const toTime = (v: unknown) => (v ? new Date(v as string).getTime() : 0);

/**
 * What left the warehouse for a customer, and the three ways goods, orders
 * and invoices can disagree: an order not delivered, an invoice not
 * delivered, a delivery not invoiced. Each opens its own list (?open=).
 */
export default async function Deliver({
  searchParams,
}: {
  searchParams: Promise<{ order?: string; open?: string }>;
}) {
  const { order, open } = await searchParams;
  const user = await requirePermission("sales.view");
  const [t, b, g, tc, locale, company, seen] = await Promise.all([
    getTranslations("salesDeliver"), getTranslations("deliveriesBoard"), getTranslations("deliveryBoard"), getTranslations("common"), getLocale(), getCompany(), seenLocations(),
  ]);
  if (!company) return <div className="empty">{tc("noCompany")}</div>;
  const openLines = await seenRows(await getOpenSalesOrders(company.id) as never);

  const orders = new Map<string, {
    orderId: string; orderNo: string; partnerId: string; partnerName: string;
    locationId: string; locationCode: string | null; locationName: string | null;
    dueDate: string | null;
    lines: { lineId: string; itemId: string; itemCode: string; itemName: string;
             uomCode: string; remainingQty: number;
             enteredUom: string | null; conversionFactor: number }[];
  }>();
  for (const r of openLines as any[]) {
    if (!orders.has(r.order_id)) {
      orders.set(r.order_id, {
        orderId: r.order_id, orderNo: r.order_no, partnerId: r.partner_id,
        partnerName: r.partner_name, locationId: r.location_id,
        locationCode: r.location_code ?? null, locationName: r.location_name ?? null,
        dueDate: r.due_date ? String(r.due_date) : null,
        lines: [],
      });
    }
    orders.get(r.order_id)!.lines.push({
      lineId: r.line_id, itemId: r.item_id, itemCode: r.item_code, itemName: r.item_name,
      uomCode: r.uom_code, remainingQty: Number(r.remaining_qty),
      enteredUom: r.entered_uom_code ?? null, conversionFactor: Number(r.conversion_factor ?? 1),
    });
  }

  /**
   * One order asked for by name — from its own document page, or from the row
   * above. The reader has already chosen; showing them the worklist again and
   * making them find it is the step this removes.
   */
  const chosen = order ? orders.get(order) : undefined;

  if (order) {
    const [stockByLocation, focReasons] = await Promise.all([
      getStockByLocation(company.id).then((r) => seenRows(r as never)),
      // Why units might leave free — a delivery can carry a giveaway alongside
      // what was ordered, and the reason decides where its cost lands.
      sql`select id, code, name from foc_reason
           where company_id = ${company.id} and applies_to = 'SALE' order by code`,
    ]);
    return (
      <div className="erp-page">
        <ErpBackCrumb
          listHref="/sales/deliver"
          listLabel={t("deliveries")}
          doc={chosen ? { id: chosen.orderId, docNo: chosen.orderNo } : null}
          here={t("deliverGoods")}
        />

        {chosen ? (
          <>
            <ErpPageHead
              eyebrow={t("sales")}
              title={t("deliverAgainst", { no: chosen.orderNo })}
              lead={`${t("chosenLead", { partner: chosen.partnerName, n: chosen.lines.length })}${
                chosen.locationName ? ` · ${chosen.locationName}` : ""}`}
              action={
                orders.size > 1 ? (
                  <Link href="/sales/deliver" className="erp-hbtn">
                    {t("allOpenOrders", { n: orders.size })}
                  </Link>
                ) : null
              }
            />
            <FulfillOrderForm
              kind="sales"
              defaultOpen
              orderId={chosen.orderId}
              orderNo={chosen.orderNo}
              partnerName={chosen.partnerName}
              partnerId={chosen.partnerId}
              locationId={chosen.locationId}
              lines={chosen.lines}
              action={createDelivery}
              stockByLocation={stockByLocation as never}
              focReasons={focReasons as never}
            />
          </>
        ) : (
          <div className="empty">
            {t("nothingLeft")}{" "}
            <Link href="/sales/deliver" style={{ color: "var(--link)" }}>
              {t("seeOpen")}
            </Link>
          </div>
        )}
      </div>
    );
  }

  const [board, stillToBill, tools] = await Promise.all([
    deliveryBoard(company.id, seen),
    // What each delivery still has to bill, read off the same function the
    // invoice form offers from — and which counts an invoice naming the
    // delivery as well as a delivery line naming the invoice. Either bills it.
    getOpenDeliveries(company.id, null) as unknown as Promise<{ id: string }[]>,
    boardTools(user),
  ]);
  const waiting = board.filter((r) => r.stage === "WAITING").sort((x, y) => x.date.localeCompare(y.date));
  const road = new Set(board.flatMap((r) => (r.kind === "DELIVERY" && (r.stage === "ROAD" || r.stage === "RETRY") ? [r.id!] : [])));
  const [week, history] = await Promise.all([
    deliveredWeek(company.id, seen, [...road]),
    deliveryHistory(company.id, seen, { road, unbilled: new Set(stillToBill.map((d) => d.id)), part: new Set([...waiting.map((r) => r.invoiceId!), ...orders.keys()]) }),
  ]);
  const unbilled = history.filter((d) => d.marks.includes("UNBILLED")).length;
  const currency = String(company.base_currency);
  // Left the shop and nobody has said it arrived: no sale is posted until somebody does (0300).
  const notReceived = board.filter((r) => r.stage === "ROAD" || r.stage === "RETRY").length;
  const view = open === "orders" || open === "undelivered" || open === "uninvoiced" ? open : null;
  const next = waiting[0];
  const most = Math.max(1, ...week.map((d) => d.value));
  const checks = [
    { n: orders.size, href: "/sales/deliver?open=orders", ok: b("ordersOk"), not: b("ordersOpen", { n: orders.size }) },
    { n: waiting.length, href: "/sales/deliver?open=undelivered", ok: b("invoicesOk"), not: b("invoicesOpen", { n: waiting.length }) },
    { n: unbilled, href: "/sales/deliver?open=uninvoiced", ok: b("billedOk"), not: b("billedOpen", { n: unbilled }) },
    { n: notReceived, href: "/sales/deliver/parcels", ok: b("receivedOk"), not: b("receivedOpen", { n: notReceived }) },
  ];

  const awaiting: DataRow[] = [...orders.values()].map((o) => ({
    key: o.orderId,
    searchText: [o.orderNo, o.partnerName, o.locationName, ...o.lines.map((l) => l.itemName)].filter(Boolean).join(" "),
    facet: { warehouse: o.locationCode ?? "" },
    sort: { partner_name: o.partnerName ?? "", order_no: o.orderNo, due_date: toTime(o.dueDate) },
    node: (
      <tr>
        <td><PartnerCell id={o.partnerId ?? o.orderId} name={o.partnerName ?? "—"} code={null} /></td>
        <td className="code"><Link href={`/documents/${o.orderId}`} className="dv-no">{o.orderNo}</Link></td>
        <td>{o.dueDate ? shortDate(o.dueDate) : "—"}</td>
        <td className="wrap">{o.locationName ?? o.locationCode ?? "—"}</td>
        <td className="wrap">
          <GoodsCell goods={o.lines.map((l) => ({ item: l.itemName, counted: soldAs(l.remainingQty, { pack: l.enteredUom, factor: l.conversionFactor, base: l.uomCode }) }))} />
        </td>
        <td className="tight">{tools.canPost && <Link href={`/sales/deliver?order=${o.orderId}`} className="dv-go">{t("deliverGoods")}</Link>}</td>
      </tr>
    ),
  }));
  const warehouses = [...new Map([...orders.values()].filter((o) => o.locationCode).map((o) => [o.locationCode!, o.locationName ?? o.locationCode!]))]
    .map(([value, label]) => ({ value, label }));

  return (
    <div className="dv">
      <div className="pl-top">
        <div className="page-head">
          <span className="eyebrow">{b("lead", { n: history.filter((d) => d.stage !== "VOID").length, waiting: waiting.length })}</span>
          <h1>{b("title")}</h1><HelpHint label={b("title")}>{b("help")}</HelpHint>
        </div>
        <span className="iv-head-acts">
          <Link href="/sales/deliver/parcels" className="pl-ghost ci-btn">{b("parcelsOut")}</Link>
          <Link href="/sales/deliver/new" className="pl-export"><Plus size={15} aria-hidden="true" /> {b("newDelivery")}</Link>
        </span>
      </div>

      <div className="dv-top">
        <section className="dv-card dv-next">
          <div className="dv-next-head">
            <div><h2>{b("toDeliver", { n: waiting.length })}</h2><p>{next ? b("toDeliverSub", { date: shortDate(next.date) }) : b("noneSub")}</p></div>
            <ParcelBox size={72} />
          </div>
          {next && (
            <>
              <dl>
                <div><dt>{next.customer}</dt><dd>{next.money.collect || next.money.owed ? `${money(next.money.collect || next.money.owed)} ${currency}` : b("alreadyPaid")}</dd></div>
                <div><dt><GoodsChips goods={next.goods} t={g} /></dt><dd><Link href={`/documents/${next.invoiceId}`}>{next.invoiceNo}</Link></dd></div>
              </dl>
              {tools.canPost && <SendDialog cod={next.kind === "COD"} invoiceId={next.invoiceId!} invoiceNo={next.invoiceNo!} lines={next.send!.lines} drivers={tools.drivers} couriers={tools.couriers}
                defaultBy={next.send!.by} today={tools.today} className="dv-send" label={b("deliverNow")} />}
              {waiting.length > 1 && <Link className="dv-more" href="/sales/deliver?open=undelivered">{b("seeWaiting", { n: waiting.length })}</Link>}
            </>
          )}
        </section>
        <section className="dv-card">
          <h2>{money(week.reduce((s, d) => s + d.value, 0))} <small>{currency}</small></h2>
          <p>{b("weekSub", { n: week.reduce((s, d) => s + d.n, 0) })}</p>
          <ol className="dv-week">
            {week.map((d, i) => (
              <li key={d.date} title={`${shortDate(d.date)}: ${money(d.value)} ${currency}, ${d.n}`}>
                <span aria-hidden="true"><i style={{ height: `${d.value > 0 ? Math.max(6, (d.value / most) * 100) : 0}%` }} /></span>
                <small className={i === 6 ? "on" : ""}>{i === 6 ? b("today") : new Date(d.date).toLocaleDateString(locale === "my" ? "my-MM" : "en-GB", { weekday: "short", timeZone: "UTC" })}</small>
                <span className="sr-only">{money(d.value)} {currency}</span>
              </li>
            ))}
          </ol>
        </section>
        <section className="dv-card">
          <h2>{b("toMatch", { n: checks.reduce((s, c) => s + c.n, 0) })}</h2>
          <p>{b("toMatchSub")}</p>
          <ul className="dv-checks">
            {checks.map((c) => (
              <li key={c.href}>{c.n ? <Link href={c.href} className={view && c.href.endsWith(view) ? "on" : ""}><i className="not" aria-hidden="true">!</i>{c.not}</Link>
                : <span><i aria-hidden="true"><Check size={13} strokeWidth={3} /></i>{c.ok}</span>}</li>
            ))}
          </ul>
        </section>
      </div>

      {view && <p className="dv-backall"><Link href="/sales/deliver">{b("backAll")}</Link></p>}

      {view === "orders" ? (
        <section className="pl-main bal2 dv-list">
          <div className="pl-head"><div><h2>{b("ordersTitle")}</h2><p>{b("ordersSub")}</p></div></div>
          <DataTable tableClassName="pl-table dv-table" rows={awaiting} emptyLabel={b("ordersOk")} searchPlaceholder={t("searchOrders")} defaultSort={{ key: "due_date", dir: "asc" }}
            filters={[{ key: "warehouse", allLabel: t("allWarehouses"), options: warehouses }]}
            columns={[
              { key: "partner_name", label: t("colCustomer"), sortable: true }, { key: "order_no", label: t("colSalesOrder"), sortable: true }, { key: "due_date", label: t("colPromisedBy"), sortable: true },
              { key: "warehouse", label: t("colWarehouse") }, { key: "remaining", label: t("colRemaining") }, { key: "action", label: "" },
            ]} />
        </section>
      ) : view === "undelivered" ? (
        <ParcelTable rows={waiting} tools={tools} title={b("waitingTitle")} sub={b("waitingSub")} />
      ) : (
        <DeliveryHistory key={view ?? "all"} rows={history} currency={currency} mark={view === "uninvoiced" ? "UNBILLED" : undefined}
          sub={history.length < HISTORY_LIMIT ? b("historySub", { n: history.length }) : b("historyLatest", { n: history.length })} />
      )}
    </div>
  );
}
