import { BranchScope } from "@/components/branch-scope";
import { seenLocations } from "@/lib/branch-scope";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePermission, can } from "@/lib/auth";
import { phoneStock, phoneStockFacets, phoneStockGrouped, stripCost, serialKpis } from "@/lib/phone";
import { ImeiGroups, type ImeiGroupRow } from "@/components/imei-groups";
import { Boxes, PackageCheck, Lock, ShoppingBag, Search, Recycle } from "lucide-react";
import { PAGE_SIZE } from "@/lib/paging";
import { Pager } from "@/components/pager";
import { HelpHint } from "@/components/help-hint";
import { AutoApply } from "@/components/auto-apply";
import { ImeiTable, type ImeiRow } from "@/components/imei-inventory";
import { getTranslations } from "next-intl/server";
import { sql } from "@/lib/db";
import { CustomerScope } from "@/components/customer-scope";

export async function generateMetadata() {
  const tm = await getTranslations("inventoryPhones");
  return { title: tm("title") };
}

const STATUSES = ["IN_STOCK", "QUARANTINE", "OUT_FOR_DELIVERY", "ON_THE_WAY", "RESERVED", "REPAIR", "SOLD", "RETURNED_TO_SUPPLIER", "WRITTEN_OFF"];

type Search = Record<string, string | undefined>;

/**
 * Every named unit, with what it cost and what it sells at. One page of rows
 * comes from the database at a time; a row opens the drawer, which loads
 * that unit's detail only then.
 */
export default async function PhoneStock({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requirePermission("inventory.view");
  const t = await getTranslations("inventory");
  const c = await getTranslations("common");
  const tx = await getTranslations("inventoryPhones");
  const label = (s: string) => (t.has(`status.${s}`) ? t(`status.${s}`) : s);
  const sp = await searchParams;
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1);
  const f = {
    q: sp.q || undefined, locationId: sp.location || undefined, brand: sp.brand || undefined,
    model: sp.model || undefined, storage: sp.storage || undefined, colour: sp.colour || undefined,
    // In stock unless asked otherwise: what is on the shelf is the usual question.
    // A search is about one phone, wherever it is now; browsing is about the shelf.
    status: sp.status === "ALL" ? undefined : (sp.status || (sp.q ? undefined : "IN_STOCK")),
    supplierId: sp.supplier || undefined,
    // The customer page's "Phones bought" link: every unit sold to them.
    customerId: sp.customer && /^[0-9a-f-]{36}$/i.test(sp.customer) ? sp.customer : undefined,
    condition: (sp.condition === "NEW" || sp.condition === "USED" ? sp.condition : undefined) as "NEW" | "USED" | undefined,
    locs: await seenLocations(),
  };
  const showCost = can(user, "cost.view");
  // By model (one grouped query) unless a search or ?view=list asks for the units themselves.
  const byModel = sp.view !== "list" && !sp.q;
  const [rows, facets, k, grouped] = await Promise.all([
    byModel ? Promise.resolve(Object.assign([], { total: 0 })) : phoneStock(user.companyId, { ...f, page, size: PAGE_SIZE }),
    phoneStockFacets(user.companyId), serialKpis(user.companyId),
    byModel ? phoneStockGrouped(user.companyId, f) : Promise.resolve([])]);
  const multiBrand = facets.brands.length > 1;
  const manyWarehouses = facets.locations.filter((l: any) => l.is_stock_location).length > 1;
  const units = stripCost(rows as unknown as Record<string, any>[], showCost);
  // A scanned IMEI that names one phone opens that phone.
  const exact = sp.q ? units.filter((u: any) => u.imei === sp.q!.trim() || u.imei2 === sp.q!.trim()) : [];
  if (exact.length === 1 && rows.total === 1) redirect(`/inventory/phones?unit=${exact[0].serial_id}&tab=overview`);

  const total = rows.total;
  const [soldTo] = f.customerId
    ? await sql`select name from business_partner where id = ${f.customerId} and company_id = ${user.companyId}` as unknown as { name: string }[]
    : [];
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pg = { page: Math.min(page, pages), pages, total,
    from: total ? (Math.min(page, pages) - 1) * PAGE_SIZE + 1 : 0,
    to: Math.min(Math.min(page, pages) * PAGE_SIZE, total) };

  const select = (name: string, all: string, options: { v: string; l: string }[], current?: string) => (
    <select name={name} defaultValue={current ?? ""} aria-label={all} className={`dt-filter${current ? " dt-filter-on" : ""}`}>
      <option value="">{all}</option>
      {options.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
    </select>
  );
  const share = (n: number) => (k.total ? n / k.total : 0);
  const kpi = (icon: React.ReactNode, name: string, value: number, of?: number) => (
    <div className="imei-kpi">
      <span className="imei-kpi-ico">{icon}</span>
      <span className="imei-kpi-body">
        <span className="imei-kpi-label">{name}</span>
        <span className="imei-kpi-value">{value.toLocaleString("en-US")}</span>
      </span>
      {of !== undefined && (
        <span className="imei-kpi-share" title={tx("shareOfAll", { pct: (of * 100).toFixed(1) })}>
          {(of * 100).toFixed(1)}%
          <span className="imei-kpi-bar"><span style={{ width: `${Math.min(100, of * 100)}%` }} /></span>
        </span>
      )}
    </div>
  );

  return (
    <>
      <div className="page-head">
        <h1>{tx("title")} <HelpHint label={tx("aboutLabel")}>{tx("aboutText")}</HelpHint></h1>
        <BranchScope />
        {can(user, "inventory.manage") && (
          <div className="head-actions"><Link className="btn" href="/purchases/receive/new">{t("ph.receive")}</Link></div>
        )}
      </div>

      {soldTo && f.customerId && <CustomerScope id={f.customerId} name={soldTo.name} what={tx("soldTo")} clearHref="/inventory/phones" />}

      {/* One card for the headline figures, with the status as tiles that filter (2026-12-04). */}
      {/* The shop-wide stock figures say nothing about one customer, so they step aside when the list is theirs. */}
      {!f.customerId && (
      <section className="card ax-top">
        <div className="ax-sum">
          <div className="ax-sum-main">
            <span className="page-sub">{tx("onHand")}</span>
            <span className="ax-big">{(k.available + k.reserved + k.quarantine).toLocaleString("en-US")}<small>{tx("units")}</small></span>
          </div>
          <div className="ax-facts">
            {k.available_used > 0 && <span><small>{tx("secondhandInStock")}</small><b>{k.available_used.toLocaleString("en-US")}</b></span>}
            <span><small>{tx("soldAllTime")}</small><b>{k.sold.toLocaleString("en-US")}</b></span>
            <span><small>{tx("allImeis")}</small><b>{k.total.toLocaleString("en-US")}</b></span>
          </div>
        </div>
        <nav className="stk-tiles" aria-label={c("status")}>
          {([["IN_STOCK", label("IN_STOCK"), k.available], ["RESERVED", label("RESERVED"), k.reserved],
             ...(k.quarantine > 0 ? [["QUARANTINE", label("QUARANTINE"), k.quarantine] as const] : []),
             ["SOLD", label("SOLD"), k.sold], ["ALL", tx("allStatuses"), k.total]] as const).map(([key, text, n]) => {
            const q = new URLSearchParams();
            for (const [kk, vv] of Object.entries(sp)) if (vv && !["status", "page", "unit", "tab"].includes(kk)) q.set(kk, vv);
            q.set("status", key);
            const current = sp.status ?? (sp.q ? "ALL" : "IN_STOCK");
            return (
              <Link key={key} scroll={false} href={`/inventory/phones?${q}`} aria-current={current === key || undefined}
                    className={`stk-tile${current === key ? " on" : ""}${key === "QUARANTINE" ? " bad" : ""}`}>
                <span>{text}</span><b>{Number(n).toLocaleString("en-US")}</b>
              </Link>
            );
          })}
        </nav>
      </section>
      )}

      <div className="card imei-card">
        <form method="get" className="imei-bar">
          <label className="dt-search imei-search">
            <Search size={15} aria-hidden="true" />
            <input name="q" type="search" defaultValue={sp.q ?? ""} data-live autoComplete="off"
              placeholder={tx("searchPh")} aria-label={tx("searchAria")} />
          </label>
          {multiBrand && select("brand", tx("allBrands"), facets.brands.map((v) => ({ v, l: v })), sp.brand)}
          {select("model", tx("allModels"), facets.models.map((v) => ({ v, l: v })), sp.model)}
          {facets.storages.length > 0 && select("storage", tx("allStorage"), facets.storages.map((v) => ({ v, l: v })), sp.storage)}
          {facets.colours.length > 0 && select("colour", tx("allColours"), facets.colours.map((v) => ({ v, l: v })), sp.colour)}
          <select name="status" defaultValue={sp.status ?? (sp.q ? "ALL" : "IN_STOCK")} aria-label={c("status")}
            className={`dt-filter${(sp.status ?? "IN_STOCK") !== "ALL" ? " dt-filter-on" : ""}`}>
            <option value="ALL">{tx("allStatuses")}</option>
            {STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
          </select>
          {select("condition", tx("newAndUsed"), [{ v: "NEW", l: tx("new") }, { v: "USED", l: tx("used") }], sp.condition)}
          {manyWarehouses && select("location", tx("allLocations"), facets.locations.map((l: any) => ({ v: l.id, l: l.name })), sp.location)}
          {facets.suppliers.length > 1 && select("supplier", tx("allSuppliers"), facets.suppliers.map((s: any) => ({ v: s.id, l: s.name })), sp.supplier)}
          {byModel ? null : <input type="hidden" name="view" value="list" />}
          {f.customerId && <input type="hidden" name="customer" value={f.customerId} />}
          <AutoApply />
          <button className="btn ghost" data-apply>{c("filterBtn")}</button>
          <span className="dt-spacer" />
          <div className="seg" role="group" aria-label={tx("view")}>
            {([["model", tx("byModel")], ["list", tx("list")]] as const).map(([key, text]) => {
              const q = new URLSearchParams();
              for (const [kk, vv] of Object.entries(sp)) if (vv && !["view", "page", "unit", "tab"].includes(kk)) q.set(kk, vv);
              if (key === "list") q.set("view", "list");
              const on = (key === "model") === byModel;
              return <Link key={key} scroll={false} data-active={on} aria-current={on || undefined} href={`/inventory/phones${q.size ? `?${q}` : ""}`}>{text}</Link>;
            })}
          </div>
        </form>

        {byModel ? (
          <ImeiGroups rows={stripCost(grouped as unknown as Record<string, any>[], showCost) as unknown as ImeiGroupRow[]} showCost={showCost}
            listQuery={(() => {
              const q = new URLSearchParams();
              for (const [kk, vv] of Object.entries(sp)) if (vv && !["view", "page", "unit", "tab", "q"].includes(kk)) q.set(kk, vv);
              q.set("view", "list"); if (!sp.status) q.set("status", "IN_STOCK");
              return q.toString();
            })()} />
        ) : (
          <>
            <ImeiTable rows={units as unknown as ImeiRow[]} showCost={showCost} showLocation={manyWarehouses}
              emptyLabel={t("ph.noMatch")} />
            <Pager p={pg} params={sp} />
          </>
        )}
      </div>
    </>
  );
}
