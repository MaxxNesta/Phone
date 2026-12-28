import { getLocale, getTranslations } from "next-intl/server";
import { requirePermission } from "@/lib/auth";
import { can } from "@/lib/auth-core";
import { myLocations, seenLocations } from "@/lib/branch-scope";
import { pickBoard } from "@/lib/pick-list";
import { getCompany } from "@/lib/queries";
import { HelpHint } from "@/components/help-hint";
import { PickingLists } from "@/components/picking-lists";
import en from "@/messages/en.json";
import my from "@/messages/my.json";

export async function generateMetadata() {
  return { title: (await getTranslations("pickLists"))("title") };
}

/**
 * The paper between the invoices and the shelf (owner, 2026-12-28): invoices
 * chosen on the left, their goods added up on the right, each product once.
 */
export default async function PickingListsPage({ searchParams }: { searchParams: Promise<{ list?: string; print?: string }> }) {
  const user = await requirePermission("sales.view");
  const [t, { list, print }, company, seen, mine, locale] = await Promise.all([getTranslations("pickLists"), searchParams, getCompany(), seenLocations(), myLocations(), getLocale()]);
  const board = await pickBoard(user.companyId, seen, list);
  return (
    <div className="dv">
      <div className="pl-top noprint">
        <div className="page-head"><h1>{t("title")}</h1><HelpHint label={t("title")}>{t("help")}</HelpHint></div>
      </div>
      <PickingLists board={board} company={String(company?.name ?? "")} words={{ en: en.pickLists.paper, my: my.pickLists.paper }}
        first={locale === "my" ? "my" : "en"} canPrint={can(user, "sales.post")} mine={mine && [...mine]} printNow={print === "1"} />
    </div>
  );
}
