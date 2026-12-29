import { todayLocal } from "@/lib/format";
import { getCompany, getReservedQty } from "@/lib/queries";
import Link from "next/link";
import { getFormData, createStockTransfer } from "@/lib/actions";
import { allCategories } from "@/lib/tree";
import { sql } from "@/lib/db";
import { StockTransferForm } from "@/components/stock-transfer-form";
import { ErpCrumbs } from "@/components/erp-worklist";
import { DocHeading } from "@/components/doc-heading";
import { HelpHint } from "@/components/help-hint";
import { getTranslations } from "next-intl/server";
import { can, currentUser } from "@/lib/auth";
import { seenRows } from "@/lib/branch-scope";

export default async function NewStockTransfer() {
  const t = await getTranslations("inventory");
  const c = await getTranslations("common");
  const n = await getTranslations("nav");
  const d = await getFormData();
  // The layout already read the company; this is that same cached read.
  const co = await getCompany();
  if (!co) return <div className="empty">{c("noCompany")}</div>;
  const categories = await allCategories(co.id);
  const today = todayLocal();
  // What it costs is sent only to somebody who may see cost, and only for the warehouses they send from.
  const seeCost = can(await currentUser(), "cost.view");
  const shelfCosts = seeCost ? await seenRows((await sql`
    select item_id, location_id, json_agg(json_build_array(qty_remaining, unit_cost) order by received_date, created_at) as lots
      from v_stock_lot_open where company_id = ${co.id} and qty_remaining > 0 group by item_id, location_id`) as never) : undefined;

  // One warehouse is enough when it has a quarantine bin to move faulty stock into.
  const tooFew = d.allLocations.length + d.quarantineLocations.length < 2;
  if (categories.length === 0 || tooFew) {
    return (
      <>
        <ErpCrumbs steps={[
          { label: n("inventory") },
          { label: t("tr.title") },
        ]} />
        <div className="page-head">
          <h1>{t("tr.title")}</h1>
        </div>
        <div className="alert">
          {categories.length === 0 && <div>{t("noCategoriesFirst")}</div>}
          {tooFew && <div>{t("tr.needTwo")}</div>}
        </div>
      </>
    );
  }

  return (
    <>
      {/* The heading every new document has (returns, adjustments). */}
      <DocHeading
        back={{ href: "/inventory/transfer", label: t("pastTransfers") }}
        trail={[{ label: t("pastTransfers"), href: "/inventory/transfer" }]}
        title={t("tr.title")} status="New">
        <HelpHint>
          {t("tr.help")}{" "}
          <Link href="/inventory/transfer" style={{ color: "var(--link)" }}>
            {t("pastTransfers")}
          </Link>
        </HelpHint>
      </DocHeading>

      <StockTransferForm
        action={createStockTransfer}
        items={d.items as never}
        // Quarantine (0218) is offered at both ends: stock goes in when found
        // faulty and comes out when released. The engine asks for a reason.
        locations={[...d.locations, ...d.quarantineLocations] as never}
        toLocations={[...d.allLocations, ...d.quarantineLocations] as never}
        stockByLocation={d.stockByLocation as never}
        reserved={await seenRows(await getReservedQty(co.id) as never) as never}
        shelfSerials={await seenRows((await sql`
          select item_id, location_id, imei ${seeCost ? sql`, unit_cost::float as cost` : sql``} from v_stock_serial
           where company_id = ${co.id} and status = 'IN_STOCK' order by imei`) as never) as never}
        shelfCosts={shelfCosts as never}
        categories={categories}
        uoms={d.uoms as never}
        today={today}
      />
    </>
  );
}
