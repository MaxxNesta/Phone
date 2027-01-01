import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { DataTable, type DataRow } from "@/components/data-table";
import { RankBars, RoundBars, type BRow } from "@/components/sales-report-charts";
import { money } from "@/lib/format";
import type { ServiceSales as Sales } from "@/lib/queries";
import { DAMAGE } from "@/lib/repair-rules";

/** The sales report's By service tab: what was repaired and which services were sold, with the parts they used. */
export async function ServiceSales({ data, seeCost, currency, when, file }: { data: Sales; seeCost: boolean; currency: string; when: string; file: string }) {
  const [t, d] = await Promise.all([getTranslations("serviceSales"), getTranslations("repairs.damage")]);
  const list = data.rows.map((r) => {
    const total = r.fee + r.parts, profit = total - r.cost;
    return { ...r, title: r.name ?? (DAMAGE.filter((x) => r.kinds.includes(x)).map((x) => d(x)).join(", ") || t("otherRepair")), total, profit, margin: total > 0 ? (profit / total) * 100 : null };
  });
  const sum = (k: "times" | "fee" | "parts" | "total" | "cost" | "profit") => list.reduce((s, r) => s + r[k], 0), top = (k: "parts" | "cost" | "profit") => list.slice(0, 8).map((r) => r[k]);
  const bars: BRow[] = list.map((r) => ({ key: r.key, name: r.title, sub: "", qty: r.times, revenue: r.total, cost: seeCost ? r.cost : 0, margin: seeCost ? r.profit : 0, marginPct: seeCost ? r.margin : null, discount: 0, invoices: r.times, href: null }));
  const table: DataRow[] = list.map((r) => ({
    key: r.key, searchText: r.title.toLowerCase(),
    sort: { name: r.title.toLowerCase(), times: r.times, fee: r.fee, parts: r.parts, total: r.total, ...(seeCost ? { cost: r.cost, profit: r.profit, margin: r.margin ?? -1e9 } : {}) },
    csv: { name: r.title, times: r.times, fee: r.fee, parts: r.parts, total: r.total, ...(seeCost ? { cost: r.cost, profit: r.profit, margin: r.margin?.toFixed(2) ?? "" } : {}) },
    node: <tr>
      <td className="wrap salesname">{r.title}</td>
      <td className="r">{money(r.times)}</td>
      <td className="r">{money(r.fee)}</td>
      <td className="r sx-sub">{r.parts ? money(r.parts) : "—"}</td>
      <td className="r"><strong>{money(r.total)}</strong></td>
      {seeCost && <><td className="r sx-sub">{r.cost ? money(r.cost) : "—"}</td>
        <td className="r" style={{ color: r.profit < 0 ? "var(--bad)" : undefined }}>{money(r.profit)}</td>
        <td className="r">{r.margin === null ? "—" : `${r.margin.toFixed(1)}%`}</td></>}
    </tr>,
  }));
  const right = { sortable: true, align: "r" as const };
  return <>
    <section className="sx-kpis">
      <div className="pl-dark sx-hero"><span className="sx-hk">{t("fees")}</span><b>{money(sum("fee"))}<small>{currency}</small></b><span className="sx-hs">{t("timesSold", { n: money(sum("times")), count: sum("times") })}</span></div>
      <div className="sx-k"><small>{t("parts")}</small><b>{money(sum("parts"))}</b><span>{t("partsNote")}</span><RoundBars v={top("parts")} /></div>
      {seeCost && <><div className="sx-k"><small>{t("cost")}</small><b>{money(sum("cost"))}</b><span>{t("costNote")}</span><RoundBars v={top("cost")} /></div>
        <div className="sx-k"><small>{t("profit")}</small><b>{money(sum("profit"))}</b><span>{t("profitNote")}</span><RoundBars v={top("profit")} /></div></>}
    </section>
    {data.shared.map((s) => {
      const { phone, service } = s, earned = s.fee + s.parts - s.used - (s.allCost - s.usedCost), extra = earned - s.fee;
      return <section key={service + phone} className="sx-card">
        <div className="sx-cardhead"><div><h2>{t("between", { phone, service })}</h2><p>{t("betweenNote", { phone, service })} <Link href="/sales/service">{t("salesAndPayments")}</Link></p></div></div>
        <div className="sx-kpis eq">
          <div className="sx-k"><small>{t("soldTo", { phone, service })}</small><b>{money(s.sold)}</b><span>{t(s.owes < -0.005 ? "aheadNow" : "owesNow", { service, n: money(Math.abs(s.owes)) })}</span></div>
          {seeCost && <><div className="sx-k"><small>{t("earned", { shop: phone })}</small><b>{money(s.sold - s.cost)}</b><span>{t("phoneNote", { n: money(s.sold), cost: money(s.cost) })}</span></div>
            {s.seen && <div className="sx-k"><small>{t("earned", { shop: service })}</small><b>{money(earned)}</b><span>{t(extra < 0 ? "serviceLess" : "serviceNote", { fee: money(s.fee), extra: money(Math.abs(extra)) })}</span></div>}</>}
        </div>
        {s.unpriced > 0 && <p className="sx-hint">{t("unpriced", { n: money(s.unpriced), phone })} <Link href="/items/prices">{t("priceLevels")}</Link></p>}
      </section>;
    })}
    {list.length > 1 && <RankBars rows={bars} title={t("most")} seeCost={seeCost} note={when} />}
    <section className="sx-card">
      <div className="sx-cardhead"><div><h2>{t("every")}</h2><p>{t("where")}</p></div></div>
      <DataTable rows={table} tableClassName="pl-table sx-table" emptyLabel={t("empty")} searchPlaceholder={t("search")} defaultSort={{ key: "total", dir: "desc" }} defaultPageSize={20} csvFilename={file}
        columns={[{ key: "name", label: t("service"), sortable: true }, { key: "times", label: t("times"), ...right }, { key: "fee", label: t("fee"), ...right }, { key: "parts", label: t("partsCol"), ...right }, { key: "total", label: t("total"), ...right },
          ...(seeCost ? [{ key: "cost", label: t("cost"), ...right }, { key: "profit", label: t("profit"), ...right }, { key: "margin", label: t("margin"), ...right }] : [])]} />
    </section>
    {data.people.some((p) => p.name) && <section className="sx-card">
      <div className="sx-cardhead"><div><h2>{t("who")}</h2></div></div>
      <DataTable tableClassName="pl-table sx-table" emptyLabel={t("empty")} searchPlaceholder={t("searchWho")} defaultSort={{ key: "fee", dir: "desc" }} csvFilename={file.replace(/\.csv$/, "-technicians.csv")}
        rows={data.people.map((p) => ({ key: p.name ?? "", searchText: (p.name ?? "").toLowerCase(), sort: { name: (p.name ?? "").toLowerCase(), times: p.times, fee: p.fee, parts: p.parts, total: p.fee + p.parts },
          csv: { name: p.name ?? t("noName"), times: p.times, fee: p.fee, parts: p.parts, total: p.fee + p.parts },
          node: <tr><td className="wrap salesname">{p.name ?? t("noName")}</td><td className="r">{money(p.times)}</td><td className="r">{money(p.fee)}</td><td className="r sx-sub">{p.parts ? money(p.parts) : "—"}</td><td className="r"><strong>{money(p.fee + p.parts)}</strong></td></tr> }))}
        columns={[{ key: "name", label: t("technician"), sortable: true }, { key: "times", label: t("phones"), ...right }, { key: "fee", label: t("repairFees"), ...right }, { key: "parts", label: t("partsCol"), ...right }, { key: "total", label: t("total"), ...right }]} />
    </section>}
  </>;
}
