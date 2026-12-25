import { useTranslations } from "next-intl";
import { shortDate } from "@/lib/format";
import { EXPIRY_BANDS } from "@/lib/expiry-bands";

const pct = (share: number) => (share < 0.01 ? "<1%" : share > 0.99 && share < 1 ? "99%" : `${Math.round(share * 100)}%`);

/** One product's stock as a shelf-life bar, with the share in its worst band under it. */
export function ExpiryBar({ shares }: { shares: { band: string; share: number }[] }) {
  const t = useTranslations("inventory");
  const words = (b: { band: string; share: number }) => `${pct(b.share)} ${t(`life.${b.band}` as "life.EXPIRED")}`;
  const all = shares.map(words).join(" · ");
  const worst = EXPIRY_BANDS.find((b) => b.band === shares[0].band)!;
  return (
    <span className="exp-bar" title={all}>
      <span className="exp-bar-track" role="img" aria-label={all}>
        {shares.map((s) => <span key={s.band} style={{ width: `${s.share * 100}%`, background: EXPIRY_BANDS.find((b) => b.band === s.band)!.colour }} />)}
      </span>
      <span className="exp-bar-say"><b style={{ color: worst.ink }}>{pct(shares[0].share)}</b> {t(`life.${shares[0].band}` as "life.EXPIRED")}</span>
    </span>
  );
}

/** How long goods have left, in words and colour, with the date under it. */
export function ExpiryPill({ days, date }: { days: number; date: string }) {
  const t = useTranslations("itemsStock");
  return (
    <span className="stk-exp">
      <span className={`inv-status ${days < 0 ? "out" : days <= 90 ? "low" : "ok"}`} data-near={(days >= 0 && days <= 30) || undefined}>
        {days < 0 ? t("expiredAgo", { n: -days }) : days === 0 ? t("expiresToday") : t("daysLeft", { n: days })}
      </span>
      <span className="subline">{shortDate(date)}</span>
    </span>
  );
}
