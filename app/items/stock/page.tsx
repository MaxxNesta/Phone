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
import { packsOfItems, lotsOfItems } from "@/lib/item-packs";
import { unitCounts, type LotLeft } from "@/lib/pack-split";
import { type DataRow } from "@/components/data-table";
import { StockTable, ParamSelect } from "@/components/stock-table";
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
  const seeCost = can(await currentUser(), "cost.view");
  // Low-stock alerts and reorder points: Standard and Advanced (2026-11-25).
  const { incoming, reserved, alerts, lowStock, points, setByHand, reorderPoints, reorderableLocations, selectedLocationId, allLocations, visible, totalValue, totalOnHand, warehousesOf, photoSrcOf, batchesByItem, anyConsigned, multiBrand, stocked, matched, chosen, sortKey, sortDir, hasVariants, views, mode, variantStock, expiryBands } = await loadStockPosition(company, sp, seeCost);
  const STATUS = { IN: tx("inStock"), LOW: c("lowStock"), OUT: c("outOfStock") } as const;
  // Every matching row, in this sort, not just the page: the export reads the same filters.
  const exportQs = new URLSearchParams(Object.entries(sp).filter(([k, v]) => v && k !== "page" && k !== "size") as [string, string][]).toString();
  const pageSize = [10, 20, 50, 100].includes(Number(sp.size)) ? Number(sp.size) : 50;
  const pageCount = Math.max(1, Math.ceil(matched.length / pageSize));
  const pageNo = Math.min(pageCount, Math.max(1, Math.floor(Number(sp.page)) || 1));
  const pageRows = matched.slice((pageNo - 1) * pageSize, pageNo * pageSize);

  const packs = await packsOfItems(matched.map(({ i }) => i.id));
  // A column per unit, biggest pack first and the piece last, where the shop buys and sells in packs.
  const size = new Map<string, number>();
  for (const { packs: ps } of packs.values()) for (const p of ps) size.set(p.code, Math.max(size.get(p.code) ?? 0, p.factor));
  const unitColumns = unitPacksOn(company) && size.size > 0
    ? [...[...size].sort((a, b) => b[1] - a[1]).map(([code]) => code), ...new Set(matched.map(({ i }) => i.uom_code))]
        .filter((code, n, all) => all.indexOf(code) === n) : [];
  const lots = new Map<string, LotLeft[]>();
  if (unitColumns.length) for (const l of await seenRows(await lotsOfItems(pageRows.filter(({ i }) => packs.has(i.id)).map(({ i }) => i.id)))) {
    if (allLocations || l.location_id === selectedLocationId) lots.set(l.item_id, [...(lots.get(l.item_id) ?? []), l]);
  }
  /** Read from the purchases while they account for all of it; stock sold ahead of its receipt is split from the total. */
  const inUnits = (id: string, onHand: number, base: string) => {
    const own = lots.get(id) ?? [];
    const all = Math.abs(own.reduce((s, l) => s + l.qty, 0) - onHand) < 0.001;
    return unitCounts(all ? own : [{ qty: onHand, factor: null }], packs.get(id)?.packs ?? [], base);
  };
  const STOCK_COLUMNS = (anyConsigned ? 10 : 9) + unitColumns.length;
  const rows: DataRow[] = pageRows.map(({ i, consignors, variant, searchText, facet, sort }) => {
    const category = i.parent_group_name ? `${i.parent_group_name} / ${i.group_name}` : i.group_name;
    const rowItem: StockRowItem = {
      id: i.id, code: i.code, name: i.name, nameMy: i.name_my, model: i.model,
      itemGroupId: i.item_group_id, category, uomCode: i.uom_code, packs: packs.get(i.id)?.packs ?? [],
      units: unitColumns.length ? inUnits(i.id, i.onHand, i.uom_code) : null,
      barcode: i.barcode, brandName: i.brand_name,
      onHand: i.onHand, consignedQty: i.consignedQty, reservedQty: i.reservedQty, available: i.available,
      quarantineQty: i.quarantineQty, quarantineInOnHand: i.quarantineInOnHand,
      incomingQty: i.incomingQty, projected: i.projected, valueOnHand: i.valueOnHand, showCost: seeCost,
      lastCost: seeCost ? i.last_purchase_price : null, lastCostDocNo: seeCost ? i.last_purchase_doc_no : null,
      lastCostDocId: seeCost ? i.last_purchase_document_id : null,
      lastCostDate: seeCost && i.last_purchase_date ? shortDate(i.last_purchase_date) : null,
      consignors, warehouses: warehousesOf(i.id), variant, photoSrc: photoSrcOf(i),
      tracksBatch: !!i.tracks_batch, tracksExpiry: !!i.tracks_batch && !!i.tracks_expiry,
      tracksSerial: !!i.tracks_serial || i.identity === "OPTIONAL", status: i.status,
      batches: (batchesByItem.get(i.id) ?? []).map((b) => ({
        locationCode: b.location_code, batchNo: b.batch_no, expiryDate: b.expiry_date,
        daysLeft: b.days_left === null ? null : Number(b.days_left), qty: Number(b.qty),
      })),
    };
    return {
      key: i.id, searchText, facet, sort,
      node: <StockRow item={rowItem} columnCount={STOCK_COLUMNS} unitColumns={unitColumns} showConsigned={anyConsigned} />,
    };
  });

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
            <span><small>{t("stk.reserved")} <HelpHint label={t("stk.reserved")}>{t("stk.reservedPairs", { n: reserved.length })}</HelpHint></small><b>{qty(stocked.reduce((s2, i) => s2 + i.reservedQty, 0))}</b></span>
            <span><small>{t("stk.consigned")}</small><b><Link href="/inventory/consignment" className="inv-factlink">{qty(stocked.reduce((s2, i) => s2 + i.consignedQty, 0))}</Link></b></span>
          </div>
        </div>
        <nav className="stk-tiles" aria-label={tx("show")}>
          {([["", tx("allItems"), stocked.filter((i) => i.onHand !== 0).length],
             ["IN", STATUS.IN, stocked.filter((i) => i.status === "IN" && i.onHand !== 0).length],
             ...(alerts ? [["LOW", STATUS.LOW, stocked.filter((i) => i.status === "LOW").length] as const] : []),
             ["OUT", STATUS.OUT, stocked.filter((i) => i.status === "OUT").length]] as const).map(([key, label, n]) => {
            const q = new URLSearchParams();
            if (!allLocations) q.set("location", selectedLocationId);
            if (key === "OUT" || (key === "" && showZeros)) q.set("zeros", "1");
            if (key) q.set("f_status", key);
            const on = mode === "list" && (chosen.status ?? "") === key;
            return (
              <Link key={key || "all"} scroll={false} href={`/items/stock${q.size ? `?${q}` : ""}`}
                    className={`stk-tile${on ? " on" : ""}${key === "OUT" && n > 0 ? " bad" : key === "LOW" && n > 0 ? " warn" : ""}`}
                    aria-current={on || undefined}>
                <span>{label}</span><b>{n.toLocaleString("en-US")}</b>
              </Link>
            );
          })}
        </nav>
      </section>

      {mode === "list" && (
      <section>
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
              { key: "onHand", label: t("onHand"), sortable: true, align: "r" },
              ...(anyConsigned
                ? [{ key: "consignedQty", label: t("stk.consigned"), sortable: true, align: "r" as const }]
                : []),
              { key: "reservedQty", label: t("stk.reserved"), sortable: true, align: "r" },
              { key: "available", label: t("stk.colAvailable"), sortable: true, align: "r" },
              ...(seeCost ? [{ key: "avg_cost", label: tx("avgCost"), sortable: true, align: "r" as const },
                { key: "value_on_hand", label: t("stk.colValue"), sortable: true, align: "r" as const }] : []),
              { key: "status", label: c("status"), sortable: true },
            ]}
            footerCells={{
              span: <>{t("stk.totalValue")}{!allLocations ? t("stk.atThisWarehouse") : ""}</>,
              cells: { onHand: qty(totalOnHand), ...(seeCost ? { value_on_hand: money(totalValue) } : {}) },
            }}
          />
        </div>
      </section>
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
      {expiryBands.length > 0 && <ExpiryBands bands={expiryBands} />}

      {alerts && <div className="grid2 stk-below">
        <div className="card">
          <div className="card-head">
            <h2 id="low-stock">{t("stk.lowTitle")}</h2>
            <span className="page-sub">{t("stk.lowSub")}</span>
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
                        {qty(r.qty_on_hand)}
                      </td>
                      <td className="r">{r.min_qty !== null ? qty(r.min_qty) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-head">
            <h2>{t("stk.reorderPoints")}</h2>
            <span className="page-sub">{t("stk.nPlanned", { n: points.length, m: setByHand })}</span>
            <span className="page-sub" style={{ flexBasis: "100%" }}>
              {t("stk.floorNote")}{planIncludes(company.plan, "replenishment") && <> <Link href="/inventory/replenishment">{t("stk.floorLink")} →</Link></>}
            </span>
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
                    <ReorderPointRow key={p.item_id} point={p} saveAction={createReorderPoint} deleteAction={deleteReorderPoint} />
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
