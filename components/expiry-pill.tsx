import { useTranslations } from "next-intl";
import { shortDate } from "@/lib/format";

const look = (days: number) => ({
  className: `inv-status ${days < 0 ? "out" : days <= 90 ? "low" : "ok"}`, "data-near": (days >= 0 && days <= 30) || undefined,
});

/** The shelf-life band alone, named as the bands card and the expiry report name it. */
export function ExpiryBandPill({ days }: { days: number }) {
  const t = useTranslations("inventory");
  const band = days < 0 ? "EXPIRED" : days <= 30 ? "D0_30" : days <= 60 ? "D31_60" : days <= 90 ? "D61_90" : "OVER_90";
  return <span className="stk-exp"><span {...look(days)}>{t(`life.${band}`)}</span></span>;
}

/** How long goods have left, in words and colour, with the date under it. */
export function ExpiryPill({ days, date }: { days: number; date: string }) {
  const t = useTranslations("itemsStock");
  return (
    <span className="stk-exp">
      <span {...look(days)}>
        {days < 0 ? t("expiredAgo", { n: -days }) : days === 0 ? t("expiresToday") : t("daysLeft", { n: days })}
      </span>
      <span className="subline">{shortDate(date)}</span>
    </span>
  );
}
