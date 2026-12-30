import { getTranslations } from "next-intl/server";
import { todayLocal } from "@/lib/format";
import { requirePermission } from "@/lib/auth";
import { onlyMyLocations, seenLocations } from "@/lib/branch-scope";
import { getBranches } from "@/lib/queries";
import { moneyAccounts } from "@/lib/courier-payables";
import { codCouriers, courierParcels } from "@/lib/cod-couriers";
import { collectText } from "@/lib/cod";
import { remitCourierAction } from "@/lib/courier-actions";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { HelpHint } from "@/components/help-hint";
import { CodRemitForm } from "@/components/cod-remit-form";

export async function generateMetadata() {
  return { title: (await getTranslations("codRemitForm"))("title") };
}

export default async function CourierPayIn({ searchParams }: { searchParams: Promise<{ courier?: string }> }) {
  const user = await requirePermission("sales.post");
  const [t, nav, { courier }, seen] = await Promise.all([getTranslations("codRemitForm"), getTranslations("nav"), searchParams, seenLocations()]);
  const [couriers, parcels, branches, accounts] = await Promise.all([
    codCouriers(user.companyId, seen),
    courierParcels(user.companyId, null, seen),
    getBranches(user.companyId).then((b) => onlyMyLocations(b as unknown as { id: string; code: string; name: string }[])),
    moneyAccounts(user.companyId),
  ]);
  const owing = couriers.filter((c) => c.held > 0.005 || c.outCount > 0);

  return (
    <div className="ie">
      <Breadcrumbs trail={[{ label: nav("delivery"), href: "/sales/deliver/parcels" }, { label: nav("codCouriers"), href: "/receivables/couriers" }, { label: t("title") }]} />
      <header className="ie-title">
        <h1>{t("title")} <HelpHint label={t("title")}>{t("help")}</HelpHint></h1>
      </header>
      {owing.length === 0 ? (
        <p className="page-sub">{t("nobody")}</p>
      ) : (
        <CodRemitForm
          action={remitCourierAction}
          couriers={owing.map((c) => ({ id: c.id, name: c.name, held: c.held, feeMode: c.feeMode }))}
          parcels={parcels.map((p) => ({ id: p.id, courierId: p.collector!.id, no: p.no, invoiceNo: p.invoiceNo, date: p.date,
            customer: p.customer, invoiceId: p.invoiceId, goods: p.goods, extras: p.extras, deposit: p.deposit,
            note: collectText(p).replace(/^Collect /, ""), branchId: p.branchId }))}
          branches={branches.map((b) => ({ id: b.id, label: `${b.code} · ${b.name}` }))}
          accounts={accounts.map((a) => ({ id: a.id, label: `${a.code} · ${a.name}` }))}
          initialCourierId={courier}
          today={todayLocal()}
        />
      )}
    </div>
  );
}
