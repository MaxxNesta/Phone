import { qty } from "@/lib/format";
import { getTranslations } from "next-intl/server";

/**
 * How much of a receipt went back.
 *
 * Not a posting status: the receipt posted, and the goods did arrive. What
 * changed afterwards is that some or all of them left again, and that is
 * invisible in "POSTED" — a receipt for a hundred units that were all sent
 * back reads exactly like one whose goods are on the shelf.
 */
export async function ReturnedBadge({
  received, returned, state,
}: { received: number; returned: number; state: "NONE" | "SOME" | "ALL" }) {
  const t = await getTranslations("returnedBadge");
  if (state === "NONE") return <span className="pill returned-none">{t("none")}</span>;

  return (
    <span className={`pill ${state === "ALL" ? "returned-all" : "returned-some"}`}>
      {state === "ALL" ? t("all") : t("some")}
      {" · "}
      {t("xOfY", { a: qty(returned), b: qty(received) })}
    </span>
  );
}
