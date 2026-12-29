import type { ReactNode } from "react";
import { useTranslations } from "next-intl";

const plain = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** What can still be promised. Never a minus: when orders ask for more than is there it is 0, with what is short under it. */
export function FreeQty({ n, show = plain, say = plain }: { n: number; show?: (n: number) => ReactNode; say?: (n: number) => string }) {
  const t = useTranslations("stockShelf");
  return <>{show(Math.max(0, n))}{n < 0 && <div className="subline free-short" title={t("shortHint")}>{t("short", { n: say(-n) })}</div>}</>;
}
