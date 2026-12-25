import { useTranslations } from "next-intl";
import { shortDate } from "@/lib/format";

/** How long goods have left, in words and colour, with a line of what it is about under it. */
export function ExpiryPill({ days, date, more = 0, note }: { days: number; date: string; more?: number; note?: string }) {
  const t = useTranslations("itemsStock");
  return (
    <span className="stk-exp">
      <span><span className={`inv-status ${days < 0 ? "out" : days <= 90 ? "low" : "ok"}`} data-near={days >= 0 && days <= 30 || undefined}>
        {days < 0 ? t("expiredAgo", { n: -days }) : days === 0 ? t("expiresToday") : t("daysLeft", { n: days })}
      </span>{more > 0 && <span className="uq"> {t("moreDates", { n: more })}</span>}</span>
      <span className="subline">{shortDate(date)}{note && <> · {note}</>}</span>
    </span>
  );
}
