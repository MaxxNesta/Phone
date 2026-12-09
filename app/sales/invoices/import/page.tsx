import Link from "next/link";
import { requirePermission } from "@/lib/auth";
import { HelpHint } from "@/components/help-hint";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PurchaseImport } from "@/components/purchase-import";
import { getTranslations } from "next-intl/server";

export async function generateMetadata() {
  const t = await getTranslations("salesInvoicesImport");
  return { title: t("title") };
}

export default async function ImportSalesInvoices() {
  await requirePermission("sales.post");
  const t = await getTranslations("salesInvoicesImport");
  return (
    <>
      <Breadcrumbs trail={[{ label: t("salesInvoices"), href: "/sales/invoices" }, { label: t("import") }]} />
      <div className="page-head">
        <h1>{t("heading")}</h1>
        <HelpHint>{t("help")}</HelpHint>
      </div>
      <div className="actions">
        <Link href="/sales/invoices" className="btn ghost">{t("salesInvoices")}</Link>
      </div>
      <PurchaseImport side="sales" />
    </>
  );
}
