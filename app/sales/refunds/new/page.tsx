import { todayLocal } from "@/lib/format";
import { requirePermission } from "@/lib/auth";
import { seenLocations } from "@/lib/branch-scope";
import { getRefundableReturns } from "@/lib/queries";
import { createCustomerRefund } from "@/lib/actions";
import { channelsAt } from "@/lib/payment-channels";
import { RefundForm } from "@/components/refund-form";
import { ErpCrumbs } from "@/components/erp-worklist";
import { HelpHint } from "@/components/help-hint";
import { getTranslations } from "next-intl/server";

export async function generateMetadata() {
  const t = await getTranslations("salesRefundsNew");
  return { title: t("title") };
}

export default async function NewRefund({ searchParams }: { searchParams: Promise<{ return?: string }> }) {
  const user = await requirePermission("sales.return");
  const t = await getTranslations("salesRefundsNew");
  const { return: returnId } = await searchParams;
  const rows = (await getRefundableReturns(user.companyId, await seenLocations()))
    .filter((r) => Number(r.refundable) > 0.5 || r.id === returnId);
  const locations = [...new Set(rows.map((r) => r.location_id as string).filter(Boolean))];
  const channels = Object.fromEntries(await Promise.all(locations.map(async (l) => [l, await channelsAt(user.companyId, l)])));
  const today = todayLocal();

  return (
    <>
      <ErpCrumbs steps={[{ label: t("customerReturns"), href: "/sales/returns" }, { label: t("refund") }]} />
      <div className="page-head">
        <h1>{t("title")}</h1>
        <HelpHint>
          {t("help")}
        </HelpHint>
      </div>
      <RefundForm action={createCustomerRefund} returns={rows as never} channels={channels}
        today={today} initialReturnId={returnId} />
    </>
  );
}
