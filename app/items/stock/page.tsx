import { planIncludes } from "@/lib/plans";
import { BranchScope } from "@/components/branch-scope";
import { scopedBranch, seenRows } from "@/lib/branch-scope";
import Link from "next/link";
import { Download } from "lucide-react";
import { Boxes, PackageCheck, TrendingDown, AlertTriangle, HandCoins } from "lucide-react";
import { money, qty, shortDate } from "@/lib/db";
import { getCompany } from "@/lib/queries";
import { createReorderPoint, deleteReorderPoint } from "@/lib/actions";
import { loadStockPosition } from "@/lib/stock-position";
import { unitPacksOn } from "@/lib/features";
import { packsOfItems, packUnits, onHandInUnits } from "@/lib/item-packs";
import { opensPath } from "@/lib/nav-tree";
import { type DataRow } from "@/components/data-table";
import { StockTable, ParamSelect } from "@/components/stock-table";
import { UnitScope, UnitChoice } from "@/components/unit-stock";
import { HelpHint } from "@/components/help-hint";
import { StockRow, type StockRowItem } from "@/components/stock-row";
import { VariantStock } from "@/components/variant-stock";
import { StockMatrix } from "@/components/stock-matrix";
import { ExpiryBands } from "@/components/expiry-bands";
import { AddReorderPointForm } from "@/components/reorder-point-form";
import { ReorderPointRow } from "@/components/reorder-point-row";
import { getTranslations } from "next-intl/server";
import { PackageLocked } from "@/components/package-locked";
import { currentUser, can } from "@/lib/auth";


export default async function Stock({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const { zeros, group, product } = sp;
  const t = await getTranslations("inventory");
  const c = await getTranslations("common");
  const tx = await getTranslations("itemsStock");
  const dt = await getTranslations("dataTable");
  const showZeros = zeros === "1";
  const company = await getCompany();
  if (!company) return <div className="empty">{c("noCompany")}</div>;
  // Cost and value only for those who may see cost: left out of the data, not just the columns.
  const user = await currentUser();
  const seeCost = can(user, "cost.view");
  // Low-stock alerts and reorder points: Standard and Advanced (2026-11-25).
  const { incoming, reserved, alerts, lowStock, points, setByHand, reorderPoints, reorderableLocations, selectedLocationId, allLocations, visible, totalValue, totalOnHand, warehousesOf, photoSrcOf, batchesByItem, anyConsigned, multiBrand, stocked, matched, chosen, sortKey, sortDir, hasVariants, views, mode, variantStock, expiryBands, shelfLife, expiringSoon, wholeCompany, showWay, ...position } = await loadStockPosition(company, sp, seeCost);
  // Units and expiry columns belong to a shop that trades in packs (unit_packs); a phone shop keeps its page as it was.
  const inPacks = unitPacksOn(company);
  const anyExpiry = inPacks && position.anyExpiry;
  const anyWay = stocked.some((i) => i.wayIn || i.wayOut);
  const STATUS = { IN: tx("inStock"), LOW: c("lowStock"), OUT: c("outOfStock") } as const;
  // Every matching row, in this sort, not just the page: the export reads the same filters.
  const exportQs = new URLSearchParams(Object.entries(sp).filter(([k, v]) => v && k !== "page" && k !== "size") as [string, string][]).toString();
  const pageSize = [10, 20, 50, 100].includes(Number(sp.size)) ? Number(sp.size) : 50;
  const pageCount = Math.max(1, Math.ceil(matched.length / pageSize));
  const pageNo = Math.min(pageCount, Math.max(1, Math.floor(Number(sp.page)) || 1));
  const pageRows = matched.slice((pageNo - 1) * pageSize, pageNo * pageSize);

  const packs = await packsOfItems(matched.map(({ i }) => i.id));
  // A column per pack, biggest first, and one for what is loose in the product's own unit, where the shop trades in packs.
  const unitColumns = inPacks ? packUnits(packs) : [];
  const shelfAt = new Map<string, { units: Record<string, number>; qty: number }>();
  const inUnits = unitColumns.length ? await onHandInUnits(pageRows.map(({ i }) => ({ id: i.id, qty: i.onHand })), packs, (loc) => allLocations || loc === selectedLocationId,
    (item, loc, units, n) => shelfAt.set(`${item} ${loc}`, { units, qty: n })) : null;
  const canReport = inPacks && opensPath("/reports/expiry", user, company);
  const STOCK_COLUMNS = (anyConsigned ? 10 : 9) - (inPacks ? 1 : 0) + unitColumns.length + (anyExpiry ? 1 : 0);
  const rows: DataRow[] = pageRows.map(({ i, consignors, variant, searchText, facet, sort }) => {
    const category = i.parent_group_name ? `${i.parent_group_name} / ${i.group_name}` : i.group_name;
    const rowItem: StockRowItem = {
      id: i.id, code: i.code, name: i.name, nameMy: i.name_my, model: i.model,
      itemGroupId: i.item_group_id, category, uomCode: i.uom_code, packs: packs.get(i.id)?.packs ?? [],
      units: inUnits?.get(i.id) ?? null,
      barcode: i.barcode, brandName: i.brand_name,
      onHand: i.onHand, consignedQty: i.consignedQty, reservedQty: i.reservedQty, available: i.available,
      quarantineQty: i.quarantineQty, quarantineInOnHand: i.quarantineInOnHand,
      wayIn: i.wayIn, wayOut: i.wayOut, wholeCompany, inBaskets: i.inBaskets,
      incomingQty: i.incomingQty, projected: i.projected, valueOnHand: i.valueOnHand, showCost: seeCost,
      lastCost: seeCost ? i.last_purchase_price : null, lastCostDocNo: seeCost ? i.last_purchase_doc_no : null,
      lastCostDocId: seeCost ? i.last_purchase_document_id : null,
      lastCostDate: seeCost && i.last_purchase_date ? shortDate(i.last_purchase_date) : null,
      consignors, warehouses: warehousesOf(i.id).map((w) => {
        const at = shelfAt.get(`${i.id} ${w.locationId}`);
        return { ...w, units: at && Math.abs(at.qty - w.onHand) < 0.001 ? at.units : null };
      }), shelfLife: shelfLife(i.id, i.onHand), expiryHref: canReport ? `/reports/expiry?q=${encodeURIComponent(i.code)}` : null, variant, photoSrc: photoSrcOf(i),
      tracksBatch: !!i.tracks_batch, tracksExpiry: !!i.tracks_batch && !!i.tracks_expiry,
      tracksSerial: !!i.tracks_serial || i.identity === "OPTIONAL", status: i.status,
      batches: (batchesByItem.get(i.id) ?? []).map((b) => ({
        locationCode: b.location_code, batchNo: b.batch_no, expiryDate: b.expiry_date,
        daysLeft: b.days_left === null ? null : Number(b.days_left), qty: Number(b.qty),
      })),
    };
    return {
      key: i.id, searchText, facet, sort,
      node: <StockRow item={rowItem} columnCount={STOCK_COLUMNS} unitColumns={unitColumns} showExpiry={anyExpiry} showConsigned={anyConsigned} showStatus={!inPacks} canConvert={inPacks && can(user, "inventory.manage")} />,
    };
  });

  // Reorder figures name their unit in a shop that trades in packs.
  const uomOf = new Map(inPacks ? stocked.map((i) => [i.id, i.uom_code] as const) : []);
  const inBase = (id: string) => uomOf.has(id) ? <span className="uq"> {uomOf.get(id)}</span> : null;

  const facetOptions = (vals: (string | null)[]) =>
    [...new Set(vals.filter((v): v is string => !!v))].sort().map((v) => ({ value: v, label: v }));
  const keep = {
    location: allLocations ? undefined : selectedLocationId,
    zeros: showZeros ? "1" : undefined,
    view: mode === "list" ? undefined : mode,
  };

  const scopeControls = (
    <>
      {reorderableLocations.length > 1 && (
        <ParamSelect param="location" label={c("warehouse")} keep={keep}
          value={allLocations ? "" : selectedLocationId}
          options={[{ value: "", label: t("stk.allWarehouses") },
                    ...reorderableLocations.map((l) => ({ value: l.id, label: l.name || l.code }))]} />
      )}
      <ParamSelect param="zeros" label={tx("stock")} keep={keep} value={showZeros ? "1" : ""}
        options={[{ value: "", label: tx("inStock") }, { value: "1", label: tx("allItems") }]} />
      <UnitChoice />
    </>
  );
  const viewSwitch = hasVariants && (
    <div className="seg" role="group" aria-label={tx("view")}>
      {([["list", t("stk.viewList")], ["grouped", t("stk.viewGrouped")],
         ["matrix", t("stk.viewMatrix")]] as const).map(([key, label]) => {
        if (key !== "list" && !views) return <PackageLocked key={key} feature="stock_views" label={label} className="seg-locked" />;
        const q = new URLSearchParams();
        if (!allLocations) q.set("location", selectedLocationId);
        if (showZeros) q.set("zeros", "1");
        if (key !== "list") q.set("view", key);
        const qs = q.toString();
        return (
          <Link key={key} scroll={false} data-active={mode === key} aria-current={mode === key || undefined}
                href={`/items/stock${qs ? `?${qs}` : ""}`}>{label}</Link>
        );
      })}
    </div>
  );

  const kpi = (icon: React.ReactNode, tone: string, label: string, value: React.ReactNode, hint: string, bad = false) => (
    <div className="kpi">
      {/* One quiet colour for every mark: the figure is what stands out, not its icon. */}
      <span className="kpi-icon" data-tone={tone} style={{ color: "var(--ink)", background: "var(--line-soft)" }}>
        {icon}
      </span>
      <span className="kpi-body">
        <span className="kpi-label">{label} <HelpHint label={label}>{hint}</HelpHint></span>
        <span className="kpi-value" style={{ color: bad ? "var(--bad)" : undefined }}>{value}</span>
      </span>
    </div>
  );

  return (
    <>
      <div className="page-head">
        <h1>{t("stk.title")}</h1>
        <BranchScope />
      </div>

      {/* One card for the headline figures, with the status as tiles that filter the list (2026-12-04). */}
      <section className="card ax-top">
        <div className="ax-sum">
          <div className="ax-sum-main">
            <span className="page-sub">{seeCost ? t("stk.stockValue") : tx("unitsOnHand")}{allLocations ? "" : t("stk.atThisWarehouse")}</span>
            <span className="ax-big">{seeCost ? money(totalValue) : qty(totalOnHand)}<small>{seeCost ? "MMK" : tx("units")}</small></span>
          </div>
          <div className="ax-facts">
            {seeCost && <span><small>{tx("unitsOnHand")}</small><b>{qty(totalOnHand)}</b></span>}
            <span><small>{t("stk.incoming")} <HelpHint label={t("stk.incoming")}>{t("stk.incomingPairs", { n: incoming.length })}</HelpHint></small><b>{qty(stocked.reduce((s2, i) => s2 + i.incomingQty, 0))}</b></span>
            {showWay && (wholeCompany ? [["onWay", "wayOut"] as const] : [["comingIn", "wayIn"], ["sentOut", "wayOut"]] as const).map(([label, k]) => (
              <span key={label}><small>{tx(label)} <HelpHint label={tx(label)}>{tx(`${label}Hint`)}</HelpHint></small>
                <b><Link href="/inventory/transfer?state=OPEN" className="inv-factlink">{qty(stocked.reduce((s2, i) => s2 + i[k], 0))}</Link></b></span>
            ))}
            <span><small>{t("stk.reserved")} <HelpHint label={t("stk.reserved")}>{t("stk.reservedPairs", { n: reserved.length })}</HelpHint></small><b>{qty(stocked.reduce((s2, i) => s2 + i.reservedQty, 0))}</b></span>
            <span><small>{t("stk.consigned")}</small><b><Link href="/inventory/consignment" className="inv-factlink">{qty(stocked.reduce((s2, i) => s2 + i.consignedQty, 0))}</Link></b></span>
          </div>
        </div>
        <nav className="stk-tiles" aria-label={tx("show")}>
          {([["", tx("allItems"), stocked.filter((i) => i.onHand !== 0).length],
             ["IN", STATUS.IN, stocked.filter((i) => i.status === "IN" && i.onHand !== 0).length],
             ...(alerts ? [["LOW", STATUS.LOW, stocked.filter((i) => i.status === "LOW").length] as const] : []),
             ["OUT", STATUS.OUT, stocked.filter((i) => i.status === "OUT").length],
             ...(anyWay ? [["WAY", tx("onWay"), stocked.filter((i) => i.wayIn || i.wayOut).length] as const] : []),
             ...(anyExpiry ? [["SOON", tx("expSoon"), expiringSoon] as const] : [])] as const).map(([key, label, n]) => {
            const q = new URLSearchParams();
            if (!allLocations) q.set("location", selectedLocationId);
            if (key === "OUT" || (key === "" && showZeros)) q.set("zeros", "1");
            if (key) q.set(key === "SOON" ? "f_expiry" : key === "WAY" ? "f_way" : "f_status", key);
            const on = mode === "list" && (key === "SOON" ? chosen.expiry === "SOON" : key === "WAY" ? chosen.way === "WAY"
              : (chosen.status ?? "") === key && !(key === "" && (chosen.expiry || chosen.way)));
            return (
              <Link key={key || "all"} scroll={false} href={`/items/stock${q.size ? `?${q}` : ""}`}
                    className={`stk-tile${on ? " on" : ""}${key === "OUT" && n > 0 ? " bad" : (key === "LOW" || key === "SOON") && n > 0 ? " warn" : ""}`}
                    aria-current={on || undefined}>
                <span>{label}</span><b>{n.toLocaleString("en-US")}</b>
              </Link>
            );
          })}
        </nav>
      </section>

      {mode === "list" && (
      <UnitScope units={unitColumns}><section>
        <div className="card">
          <div className="card-head">
            <h2>{t("stk.position")}</h2>
            <span className="page-sub">
              {t("stk.itemsInStock", { n: visible.length })} · {tx("nUnits", { n: qty(totalOnHand) })}
              {!allLocations && ` · ${reorderableLocations.find((l) => l.id === selectedLocationId)?.name ?? ""}`}
            </span>
            <span className="dt-spacer" />
            <a className="btn ghost inv-export" href={`/items/stock/export${exportQs ? `?${exportQs}` : ""}`}>
              <Download size={15} aria-hidden="true" /> {dt("export")}
            </a>
          </div>
          <StockTable
            rows={rows}
            emptyLabel={showZeros ? t("stk.noStockedItems") : t("stk.nothingInStock")}
            searchPlaceholder={tx("searchPh")}
            defaultSort={{ key: "name", dir: "asc" }}
            server={{ total: matched.length, page: pageNo, pageSize, q: sp.q ?? "",
                      sort: sp.sort ? { key: sortKey, dir: sortDir } : null, filters: chosen }}
            toolbarStart={scopeControls}
            toolbarEnd={viewSwitch}
            filters={[
              { key: "status", allLabel: tx("allStatus"), label: c("status"),
                options: ((alerts ? ["IN", "LOW", "OUT"] : ["IN", "OUT"]) as ("IN" | "LOW" | "OUT")[]).map((s) => ({ value: s, label: STATUS[s] })) },
              ...(anyExpiry ? [{ key: "expiry", allLabel: tx("allExpiry"), label: tx("expiry"),
                options: [{ value: "SOON", label: tx("expSoon") }, { value: "D90", label: tx("exp90") }, { value: "OVER", label: tx("expOver") }] }] : []),
              ...(anyWay ? [{ key: "way", allLabel: tx("anyPlace"), label: tx("onWay"), more: true, options: [{ value: "WAY", label: tx("onWay") }] }] : []),
              { key: "category", allLabel: tx("allCategories"), label: c("category"), more: true,
                options: facetOptions(visible.map((i) => i.parent_group_name ?? i.group_name)) },
              ...(multiBrand ? [{ key: "brand", allLabel: tx("allBrands"), label: c("brand"), more: true,
                options: facetOptions(visible.map((i) => i.brand_name)) }] : []),
              ...(anyConsigned ? [{ key: "ownership", allLabel: tx("allOwnership"), label: t("stk.colOwnership"), more: true,
                options: [{ value: "owned", label: t("stk.companyOwned") }, { value: "consigned", label: t("stk.consignment") }] }] : []),
            ]}
            columns={[
              { key: "expand", label: "" },
              { key: "code", label: "Item code", sortable: true },
              { key: "name", label: c("product"), sortable: true },
              ...unitColumns.map((code) => ({ key: `uom:${code}`, label: code, align: "r" as const })),
              unitColumns.length ? { key: "loose", label: tx("loose"), align: "r" as const }
                : { key: "onHand", label: t("onHand"), sortable: true, align: "r" as const },
              ...(anyConsigned
                ? [{ key: "consignedQty", label: t("stk.consigned"), sortable: true, align: "r" as const }]
                : []),
              { key: "reservedQty", label: t("stk.reserved"), sortable: true, align: "r" },
              { key: "available", label: t("stk.colAvailable"), sortable: true, align: "r" },
              ...(seeCost ? [{ key: "avg_cost", label: tx("avgCost"), sortable: true, align: "r" as const },
                { key: "value_on_hand", label: t("stk.colValue"), sortable: true, align: "r" as const }] : []),
              ...(anyExpiry ? [{ key: "expiry", label: tx("expiry"), sortable: true }] : []),
              ...(inPacks ? [] : [{ key: "status", label: c("status"), sortable: true }]),
            ]}
            footerCells={{
              span: <>{t("stk.totalValue")}{!allLocations ? t("stk.atThisWarehouse") : ""}</>,
              cells: { onHand: qty(totalOnHand), ...(seeCost ? { value_on_hand: money(totalValue) } : {}) },
            }}
          />
        </div>
      </section></UnitScope>
      )}

      {mode !== "list" && (
        <div className="dt-bar">{scopeControls}<span className="dt-spacer" />{viewSwitch}</div>
      )}

      {mode === "grouped" && (
        <VariantStock
          rows={showZeros ? variantStock : variantStock.filter((r) => Number(r.qty_on_hand) !== 0)}
          groupBy={group}
          showValue={seeCost}
          basePath="/items/stock"
          keep={{ location: allLocations ? undefined : selectedLocationId,
                  zeros: showZeros ? "1" : undefined, view: "grouped" }}
        />
      )}

      {mode === "matrix" && (
        <StockMatrix
          rows={variantStock}
          productId={product}
          basePath="/items/stock"
          keep={{ location: allLocations ? undefined : selectedLocationId,
                  zeros: showZeros ? "1" : undefined }}
        />
      )}

      {/* Only for a company that actually holds perishable stock. */}
      {expiryBands.length > 0 && <ExpiryBands bands={expiryBands} seeCost={seeCost}
        {...(canReport ? { report: "/reports/expiry", href: (b: string) => `/reports/expiry?band=${b}` } : {})} />}

      {alerts && <div className="grid2 stk-below">
        <div className="card">
          <div className="card-head">
            <span className="headwith"><h2 id="low-stock">{t("stk.lowTitle")}</h2>
              <HelpHint label={t("stk.lowTitle")}>{t("stk.lowSub")}</HelpHint></span>
          </div>
          {lowStock.length === 0 ? <div className="empty">{tx("nothingLow")}</div> : (
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>{t("item")}</th><th>{c("warehouse")}</th><th>{c("status")}</th>
                    <th className="r">{t("onHand")}</th><th className="r">{t("stk.reorderPoint")}</th>
                  </tr>
                </thead>
                <tbody>
                  {lowStock.map((r) => (
                    <tr key={`${r.item_id}-${r.location_id}`}>
                      <td className="wrap">{r.item_name}<span className="subline code"> · {r.item_code}</span></td>
                      <td className="code">{r.location_code}</td>
                      <td>
                        <span className={`pill ${r.reason === "out_of_stock" ? "overdue" : "warn"}`}>
                          {r.reason === "out_of_stock" ? t("stk.outOfStock") : t("stk.belowReorder")}
                        </span>
                      </td>
                      <td className="r" style={{ color: Number(r.qty_on_hand) <= 0 ? "var(--bad)" : undefined }}>
                        {qty(r.qty_on_hand)}{inBase(r.item_id)}
                      </td>
                      <td className="r">{r.min_qty !== null ? <>{qty(r.min_qty)}{inBase(r.item_id)}</> : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-head">
            <span className="headwith"><h2>{t("stk.reorderPoints")}</h2><HelpHint label={t("stk.reorderPoints")}>
              {t("stk.floorNote")}{planIncludes(company.plan, "replenishment") && <> <Link href="/inventory/replenishment">{t("stk.floorLink")} →</Link></>}
            </HelpHint></span>
            <span className="page-sub">{t("stk.nPlanned", { n: points.length, m: setByHand })}</span>
            <span className="dt-spacer" />
            <AddReorderPointForm
              action={createReorderPoint}
              locations={reorderableLocations}
              count={reorderPoints.length}
            />
          </div>
          {points.length === 0 ? <div className="empty">{t("stk.noPoints")}</div> : (
            <div className="tablewrap rp-points">
              <table>
                <thead>
                  <tr>
                    <th>{c("code")}</th><th>{t("item")}</th><th>{t("stk.source")}</th>
                    <th className="r">{t("stk.reorderPoint")}</th><th className="r">{t("stk.maxQty")}</th><th />
                  </tr>
                </thead>
                <tbody>
                  {points.map((p) => (
                    <ReorderPointRow key={p.item_id} point={{ ...p, uom: uomOf.get(p.item_id) }} saveAction={createReorderPoint} deleteAction={deleteReorderPoint} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>}
    </>
  );
}
