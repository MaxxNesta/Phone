import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { requirePermission, can } from "@/lib/auth";
import { branchLocations, reportBranches } from "@/lib/branch-scope";
import { BranchScope } from "@/components/branch-scope";
import { BranchFilter } from "@/components/branch-filter";
import { ExpiryBands } from "@/components/expiry-bands";
import { EXPIRY_BANDS } from "@/lib/expiry-bands";
import { ExpiryPill } from "@/components/expiry-pill";
import { DataTable, type DataRow } from "@/components/data-table";
import { getCompany, getExpiryBands, getExpiringStock } from "@/lib/queries";
import { unitPacksOn } from "@/lib/features";
import { packsOfItems } from "@/lib/item-packs";
import { packSplit } from "@/lib/pack-split";
import { money, qty, shortDate } from "@/lib/format";

export const metadata = { title: "Stock expiry" };

const options = (names: (string | null)[]) => [...new Set(names.filter((n): n is string => Boolean(n)))].sort().map((n) => ({ value: n, label: n }));

/**
 * Every batch on the shelf that has an expiry date, soonest first: how much is
 * left of it, what it cost, and the receipt and purchase invoice it came in on.
 * The bands above narrow the list (?band=); the Stock page links here by
 * product (?q=).
 */
export default async function ExpiryReport({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requirePermission("reports.view");
  if (!unitPacksOn(await getCompany())) notFound();
  const seeCost = can(user, "cost.view");
  const sp = await searchParams;
  const t = await getTranslations("expiryReport");
  const c = await getTranslations("common");
  const locs = await branchLocations(sp.branch);
  const band = EXPIRY_BANDS.find((b) => b.band === sp.band)?.band ?? null;
  const [bands, lots, branches] = await Promise.all([
    getExpiryBands(user.companyId, locs), getExpiringStock(user.companyId, locs, band), reportBranches(),
  ]);
  const packs = await packsOfItems([...new Set(lots.map((l) => l.item_id))]);
  /** This page with one choice changed. */
  const href = (patch: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ branch: sp.branch, band: band ?? undefined, ...patch })) if (v) q.set(k, v);
    return `/reports/expiry${q.size ? `?${q}` : ""}`;
  };

  const rows: DataRow[] = lots.map((l) => {
    const p = packs.get(l.item_id);
    const base = p?.base ?? "";
    const inPacks = packSplit(l.qty, p?.packs ?? [], base);
    const pieces = `${qty(l.qty)} ${base}`;
    return {
      key: l.lot_id,
      searchText: [l.code, l.name, l.batch_no, l.receipt_no, l.supplier, l.warehouse, l.first_inside, ...l.bills.map((b) => b.no)].filter(Boolean).join(" ").toLowerCase(),
      facet: { category: l.category, supplier: l.supplier ?? "", warehouse: l.warehouse },
      sort: { name: l.name, expiry: l.days_left, left: l.qty, ...(seeCost ? { value: l.value } : {}), received: l.received ?? "", supplier: l.supplier ?? "" },
      csv: {
        name: l.name, code: l.code, batch: l.batch_no ?? "", expiry: l.expiry_date, days: l.days_left, left: l.qty, unit: base, packs: inPacks ?? "",
        ...(seeCost ? { value: Math.round(l.value) } : {}), received: l.receipt_no ?? "", receivedOn: l.received ?? "",
        bill: l.bills.map((b) => b.no).join(", "), supplier: l.supplier ?? "", warehouse: l.warehouse,
      },
      node: (
        <tr>
          <td className="wrap"><Link href={`/items/${l.item_id}`}>{l.name}</Link><div className="subline">{l.code} · {l.category}</div>
            {l.first_inside && <div className="subline">{t("firstInside", { names: l.first_inside })}</div>}</td>
          <td>{l.batch_no ?? "—"}</td>
          <td className="nowrap"><ExpiryPill days={l.days_left} date={l.expiry_date} /></td>
          <td className="r nowrap">{inPacks ?? pieces}{inPacks && <div className="subline">= {pieces}</div>}</td>
          {seeCost && <td className="r">{money(l.value)}</td>}
          <td className="nowrap">{l.receipt_id ? <Link href={`/documents/${l.receipt_id}`}>{l.receipt_no}</Link> : "—"}
            {l.receipt_type && <div className="subline">{t.has(`type.${l.receipt_type}`) ? t(`type.${l.receipt_type}`) : t("type.OTHER")}{l.received && ` · ${shortDate(l.received)}`}</div>}</td>
          <td className="nowrap">{l.bills.length ? l.bills.map((b) => <div key={b.id}><Link href={`/documents/${b.id}`}>{b.no}</Link></div>) : "—"}</td>
          <td className="wrap">{l.supplier ?? "—"}</td>
          <td>{l.warehouse}</td>
        </tr>
      ),
    };
  });

  return (
    <>
      <div className="page-head hero">
        <h1>{t("title")}</h1>
        <BranchScope />
        <p className="page-sub">{t("sub")}</p>
      </div>
      {branches.length > 1 && <div className="pl-strip-bar"><BranchFilter branches={branches} value={sp.branch} allLabel={t("allBranches")} /></div>}
      <ExpiryBands bands={bands as never} seeCost={seeCost} on={band} href={(b) => href({ band: b === band ? undefined : b })} />
      <section>
        <div className="card">
          <div className="card-head">
            <h2>{band ? t("batchesIn", { band: t(`band.${band}`) }) : t("batches")}</h2>
            {band && <Link className="btn ghost" href={href({ band: undefined })}>{t("showAll")}</Link>}
          </div>
          <DataTable
            key={`${band}|${sp.branch ?? ""}|${sp.q ?? ""}`}
            rows={rows}
            initialQuery={sp.q}
            emptyLabel={t("empty")}
            searchPlaceholder={t("search")}
            defaultSort={{ key: "expiry", dir: "asc" }}
            defaultPageSize={50}
            storageKey="expiry1"
            csvFilename="stock-expiry.csv"
            csvExtra={[{ key: "code", label: "Item code" }, { key: "days", label: t("days") }, { key: "unit", label: t("unit") }, { key: "packs", label: t("inPacks") }, { key: "receivedOn", label: t("receivedOn") }]}
            filters={[
              { key: "category", allLabel: t("allCategories"), label: c("category"), options: options(lots.map((l) => l.category)) },
              { key: "supplier", allLabel: t("allSuppliers"), label: t("supplier"), options: options(lots.map((l) => l.supplier)) },
              { key: "warehouse", allLabel: t("allWarehouses"), label: t("warehouse"), options: options(lots.map((l) => l.warehouse)) },
            ]}
            columns={[
              { key: "name", label: c("product"), sortable: true },
              { key: "batch", label: t("batch") },
              { key: "expiry", label: t("expiry"), sortable: true },
              { key: "left", label: t("left"), sortable: true, align: "r" },
              ...(seeCost ? [{ key: "value", label: t("value"), sortable: true, align: "r" as const }] : []),
              { key: "received", label: t("receivedAs"), sortable: true },
              { key: "bill", label: t("bill") },
              { key: "supplier", label: t("supplier"), sortable: true },
              { key: "warehouse", label: t("warehouse") },
            ]}
          />
        </div>
      </section>
    </>
  );
}
